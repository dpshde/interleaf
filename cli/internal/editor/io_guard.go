package editor

import (
	"bytes"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"github.com/charmbracelet/x/term"
	"github.com/muesli/cancelreader"
)

const (
	// Strictly below Bubbletea v1's 256-byte read buffer so Read() NEVER causes
	// Bubbletea to slice an SGR mouse or CSI escape sequence across a 256-byte
	// boundary (which triggers Bubbletea v1.1.1's `if alt { break }` bug and
	// emits literal `[<65;x;yM` runes into the document!).
	maxAnsiChunkBytes = 200
	defaultEscTimeout = 25 * time.Millisecond
)

// ansiInputReader frames terminal input bytes on complete ANSI escape sequence
// boundaries before delivering them to Bubbletea. It coalesces split SGR mouse
// bursts (e.g. `\x1b` + `[<65;140;44M` split across PTY/TCP reads) and caps
// each chunk below Bubbletea's 256-byte internal buffer.
type ansiInputReader struct {
	cr         cancelreader.CancelReader
	escTimeout time.Duration

	mu      sync.Mutex
	buf     []byte
	err     error
	closed  bool
	notify  chan struct{}
	closeCh chan struct{}
	once    sync.Once
}

func newAnsiInputReader(r io.Reader) *ansiInputReader {
	return newAnsiInputReaderWithTimeout(r, defaultEscTimeout)
}

func newAnsiInputReaderWithTimeout(r io.Reader, escTimeout time.Duration) *ansiInputReader {
	cr, err := cancelreader.NewReader(r)
	if err != nil {
		// Fallback wrapper if platform cancelreader init ever fails
		cr = &plainCancelReader{r: r}
	}
	ar := &ansiInputReader{
		cr:         cr,
		escTimeout: escTimeout,
		notify:     make(chan struct{}, 1),
		closeCh:    make(chan struct{}),
	}
	go ar.pump()
	return ar
}

type plainCancelReader struct{ r io.Reader }

func (p *plainCancelReader) Read(b []byte) (int, error) { return p.r.Read(b) }
func (p *plainCancelReader) Cancel() bool               { return false }
func (p *plainCancelReader) Close() error               { return nil }

func (ar *ansiInputReader) pump() {
	var tmp [4096]byte
	for {
		n, err := ar.cr.Read(tmp[:])
		ar.mu.Lock()
		if n > 0 {
			ar.buf = append(ar.buf, tmp[:n]...)
		}
		if err != nil {
			ar.err = err
		}
		closed := ar.closed
		ar.mu.Unlock()

		select {
		case ar.notify <- struct{}{}:
		default:
		}
		if err != nil || closed {
			return
		}
	}
}

// Close stops reading immediately and unblocks any pending Read call.
func (ar *ansiInputReader) Close() error {
	ar.once.Do(func() {
		ar.mu.Lock()
		ar.closed = true
		ar.mu.Unlock()
		close(ar.closeCh)
		ar.cr.Cancel()
		_ = ar.cr.Close()
		select {
		case ar.notify <- struct{}{}:
		default:
		}
	})
	return nil
}

func (ar *ansiInputReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	limit := len(p)
	if limit > maxAnsiChunkBytes {
		limit = maxAnsiChunkBytes
	}

	var deadline time.Time
	var timer *time.Timer
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()

	for {
		ar.mu.Lock()
		if ar.closed {
			ar.mu.Unlock()
			return 0, io.EOF
		}

		if len(ar.buf) > 0 {
			nComplete := completeAnsiPrefixLen(ar.buf, limit)
			if nComplete > 0 {
				n := copy(p, ar.buf[:nComplete])
				ar.buf = append(ar.buf[:0], ar.buf[n:]...)
				ar.mu.Unlock()
				return n, nil
			}
			// Buffer begins with an incomplete escape sequence (e.g. lone ESC or half SGR mouse).
			// If EOF/error occurred or escTimeout expired, flush it as-is (e.g. genuine Esc keypress).
			if ar.err != nil || (!deadline.IsZero() && !time.Now().Before(deadline)) {
				n := minInt(limit, len(ar.buf))
				copy(p, ar.buf[:n])
				ar.buf = append(ar.buf[:0], ar.buf[n:]...)
				ar.mu.Unlock()
				return n, nil
			}
			if deadline.IsZero() {
				deadline = time.Now().Add(ar.escTimeout)
			}
			wait := time.Until(deadline)
			ar.mu.Unlock()
			if wait <= 0 {
				continue
			}
			if timer == nil {
				timer = time.NewTimer(wait)
			} else {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(wait)
			}
			select {
			case <-ar.notify:
			case <-timer.C:
			case <-ar.closeCh:
				return 0, io.EOF
			}
			continue
		}

		if ar.err != nil {
			err := ar.err
			ar.mu.Unlock()
			return 0, err
		}
		ar.mu.Unlock()

		// Buffer is empty; reset any escape timeout and wait for new bytes.
		deadline = time.Time{}
		select {
		case <-ar.notify:
		case <-ar.closeCh:
			return 0, io.EOF
		}
	}
}

// ansiInputFile wraps a term.File (like os.Stdin) so Bubbletea still calls
// term.MakeRaw / term.Restore on the real TTY fd while reading framed input
// through ansiInputReader. Intentionally omits Name() so Bubbletea's outer
// cancelreader delegates cleanly to our inner cancelreader.
type ansiInputFile struct {
	*ansiInputReader
	raw term.File
}

func (f *ansiInputFile) Write(p []byte) (int, error) { return f.raw.Write(p) }
func (f *ansiInputFile) Fd() uintptr                 { return f.raw.Fd() }

func wrapTerminalInput(in io.Reader) (io.Reader, func()) {
	ar := newAnsiInputReader(in)
	cleanup := func() { _ = ar.Close() }
	if tf, ok := in.(term.File); ok {
		return &ansiInputFile{ansiInputReader: ar, raw: tf}, cleanup
	}
	return ar, cleanup
}

// completeAnsiPrefixLen returns the longest prefix length <= limit of b that
// ends cleanly on a complete ANSI/UTF-8 boundary (never slicing an escape
// sequence or multi-byte UTF-8 rune in half). Returns 0 if b[0] starts an
// incomplete escape sequence that needs more bytes.
func completeAnsiPrefixLen(b []byte, limit int) int {
	if len(b) == 0 || limit <= 0 {
		return 0
	}
	pos := 0
	for pos < len(b) && pos < limit {
		if b[pos] != 0x1b {
			// Consume non-ESC byte (checking UTF-8 rune boundary if multi-byte)
			rLen := utf8SeqLen(b[pos])
			if rLen > 1 {
				if pos+rLen > len(b) {
					// Incomplete UTF-8 rune at end of buffer
					if pos > 0 {
						return pos
					}
					return 0
				}
				if pos+rLen > limit {
					if pos > 0 {
						return pos
					}
					return rLen
				}
				pos += rLen
				continue
			}
			pos++
			continue
		}

		// Starts with ESC (0x1b)
		seqLen, complete := measureEscapeSeq(b[pos:])
		if !complete {
			// Wait for more bytes if nothing complete precedes this ESC;
			// otherwise emit everything complete before this ESC right now.
			return pos
		}
		if pos+seqLen > limit {
			if pos > 0 {
				return pos
			}
			// Single sequence exceeds limit (rare, e.g. long OSC); cap at limit
			return limit
		}
		pos += seqLen
	}
	return pos
}

func utf8SeqLen(first byte) int {
	switch {
	case first < 0x80:
		return 1
	case first&0xE0 == 0xC0:
		return 2
	case first&0xF0 == 0xE0:
		return 3
	case first&0xF8 == 0xF0:
		return 4
	default:
		return 1
	}
}

// measureEscapeSeq inspects b (where b[0] == 0x1b) and returns (length, complete).
// When complete == false, more bytes may still arrive for this escape sequence.
func measureEscapeSeq(b []byte) (int, bool) {
	if len(b) < 2 {
		return 0, false
	}
	switch b[1] {
	case '[':
		// CSI sequence: ESC [ ...
		if len(b) < 3 {
			return 0, false
		}
		// X10 mouse: ESC [ M Cb Cx Cy (always 6 bytes)
		if b[2] == 'M' {
			if len(b) < 6 {
				return 0, false
			}
			return 6, true
		}
		// Standard CSI / SGR mouse (ESC [ < Cb;Cx;Cy M/m) / Bracketed paste (ESC [ 200~)
		maxScan := minInt(len(b), 64)
		for i := 2; i < maxScan; i++ {
			c := b[i]
			if c >= 0x40 && c <= 0x7e {
				return i + 1, true
			}
			// Parameter (0x30-0x3f) and intermediate (0x20-0x2f) bytes are valid CSI body
			if c < 0x20 || c > 0x3f {
				return i, true
			}
		}
		if len(b) >= 64 {
			return 64, true
		}
		return 0, false

	case 'O':
		// SS3 (application cursor / F1-F4): ESC O <final>
		if len(b) < 3 {
			return 0, false
		}
		return 3, true

	case ']':
		// OSC sequence: ESC ] ... (BEL or ST)
		maxScan := minInt(len(b), 512)
		for i := 2; i < maxScan; i++ {
			if b[i] == 0x07 {
				return i + 1, true
			}
			if b[i] == 0x1b && i+1 < maxScan && b[i+1] == '\\' {
				return i + 2, true
			}
		}
		if len(b) >= 512 {
			return 512, true
		}
		return 0, false

	case 0x1b:
		// Double-ESC (`\x1b\x1b` or Alt+sequence): emit first ESC if next is ESC+CSI
		if len(b) >= 3 && (b[2] == '[' || b[2] == 'O') {
			innerLen, complete := measureEscapeSeq(b[1:])
			if !complete {
				return 0, false
			}
			return 1 + innerLen, true
		}
		return 2, true

	default:
		// Alt+<key> 2-byte escape sequence
		return 2, true
	}
}

// --- Synchronized Atomic Frame Writer (eliminates white half-screen flashes!) ---

var (
	eraseEntireLineSeq = []byte("\x1b[2K")
	eraseDisplaySeq    = []byte("\x1b[2J")
	syncBeginSeq       = []byte("\x1b[?2026h")
	syncEndSeq         = []byte("\x1b[?2026l")
	inkEraseSeq        = []byte("\x1b[48;2;27;26;24m\x1b[2K")
	paperEraseSeq      = []byte("\x1b[48;2;247;244;234m\x1b[2K")
	inkClearSeq        = []byte("\x1b[48;2;27;26;24m\x1b[2J")
	paperClearSeq      = []byte("\x1b[48;2;247;244;234m\x1b[2J")
	crlfSeq            = []byte("\r\n")
)

// syncFrameWriter wraps terminal output so every Bubbletea frame flush:
//  1. Paints `\x1b[2K` (EraseEntireLine) with the active Interleaf canvas ground
//     (Matte Sumi Ink `#1B1A18` or Washi Paper `#F7F4EA`) instead of the terminal
//     emulator's default background (which flashes solid white on light terminals!).
//  2. Brackets the entire frame in DEC Mode 2026 Synchronized Output
//     (`\x1b[?2026h` ... `\x1b[?2026l`) written in a single Write syscall so
//     modern terminals (Rex, Ghostty, iTerm2, Kitty, WezTerm, xterm.js) paint
//     every frame atomically with zero mid-scroll tearing.
type syncFrameWriter struct {
	w     io.Writer
	paper atomic.Bool
}

func newSyncFrameWriter(w io.Writer, paper bool) *syncFrameWriter {
	sw := &syncFrameWriter{w: w}
	sw.paper.Store(paper)
	return sw
}

func (sw *syncFrameWriter) SetPaper(paper bool) {
	sw.paper.Store(paper)
}

func (sw *syncFrameWriter) Write(p []byte) (int, error) {
	hasErase := bytes.Contains(p, eraseEntireLineSeq)
	hasClear := bytes.Contains(p, eraseDisplaySeq)
	hasFrame := hasErase || hasClear || bytes.Contains(p, crlfSeq)
	if !hasFrame {
		return sw.w.Write(p)
	}

	paper := sw.paper.Load()
	body := p
	if hasErase {
		repl := inkEraseSeq
		if paper {
			repl = paperEraseSeq
		}
		body = bytes.ReplaceAll(body, eraseEntireLineSeq, repl)
	}
	if hasClear {
		repl := inkClearSeq
		if paper {
			repl = paperClearSeq
		}
		body = bytes.ReplaceAll(body, eraseDisplaySeq, repl)
	}

	frame := make([]byte, 0, len(syncBeginSeq)+len(body)+len(syncEndSeq))
	frame = append(frame, syncBeginSeq...)
	frame = append(frame, body...)
	frame = append(frame, syncEndSeq...)

	if _, err := sw.w.Write(frame); err != nil {
		return 0, err
	}
	return len(p), nil
}

// syncFrameFile preserves term.File when wrapping os.Stdout so Bubbletea's
// SIGWINCH resize detection (`term.GetSize(f.Fd())`) continues to work natively.
type syncFrameFile struct {
	*syncFrameWriter
	raw term.File
}

func (f *syncFrameFile) Read(p []byte) (int, error) { return f.raw.Read(p) }
func (f *syncFrameFile) Close() error               { return f.raw.Close() }
func (f *syncFrameFile) Fd() uintptr                { return f.raw.Fd() }

func wrapTerminalOutput(out io.Writer, paper bool) (io.Writer, *syncFrameWriter) {
	sw := newSyncFrameWriter(out, paper)
	if tf, ok := out.(term.File); ok {
		return &syncFrameFile{syncFrameWriter: sw, raw: tf}, sw
	}
	return sw, sw
}
