package editor

import (
	"context"
	"strings"
	"sync"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
)

type liveWatchEventMsg struct {
	gen    uint64
	reload bool
	status string
}

type liveRefreshResultMsg struct {
	gen     uint64
	raw     string
	doc     *leaf.Document
	changed bool
	err     error
	manual  bool
}

// watchHub coordinates a single active `store.Watch` goroutine for the editor,
// coalescing rapid pokes/status updates without dropping reload signals and
// cleanly cancelling/restarting across `Ctrl+O` Space switches and exit.
type watchHub struct {
	mu         sync.Mutex
	cancel     context.CancelFunc
	gen        uint64
	needReload bool
	hasStatus  bool
	status     string
	closed     bool
	wake       chan struct{}
}

func newWatchHub() *watchHub {
	return &watchHub{wake: make(chan struct{}, 1)}
}

func (h *watchHub) signalLocked() {
	select {
	case h.wake <- struct{}{}:
	default:
	}
}

// start cancels any prior watcher, advances the generation tag, and launches
// `st.Watch` for the newly active store.
func (h *watchHub) start(st store.Store) uint64 {
	h.mu.Lock()
	if h.cancel != nil {
		h.cancel()
		h.cancel = nil
	}
	h.gen++
	gen := h.gen
	h.needReload = false
	h.hasStatus = false
	h.status = ""
	if h.closed || st == nil {
		h.mu.Unlock()
		return gen
	}
	ctx, cancel := context.WithCancel(context.Background())
	h.cancel = cancel
	h.mu.Unlock()

	go st.Watch(
		ctx,
		func() {
			h.mu.Lock()
			if !h.closed && h.gen == gen {
				h.needReload = true
				h.signalLocked()
			}
			h.mu.Unlock()
		},
		func(stLabel string) {
			h.mu.Lock()
			if !h.closed && h.gen == gen {
				h.status = stLabel
				h.hasStatus = true
				h.signalLocked()
			}
			h.mu.Unlock()
		},
	)
	return gen
}

func (h *watchHub) currentGen() uint64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.gen
}

// stop cancels the active watcher and unblocks any waiting Bubbletea command.
func (h *watchHub) stop() {
	h.mu.Lock()
	h.closed = true
	if h.cancel != nil {
		h.cancel()
		h.cancel = nil
	}
	h.signalLocked()
	h.mu.Unlock()
}

func (h *watchHub) waitCmd() tea.Cmd {
	return func() tea.Msg {
		for {
			h.mu.Lock()
			if h.closed {
				h.mu.Unlock()
				return nil
			}
			if h.needReload || h.hasStatus {
				ev := liveWatchEventMsg{
					gen:    h.gen,
					reload: h.needReload,
				}
				if h.hasStatus {
					ev.status = h.status
				}
				h.needReload = false
				h.hasStatus = false
				h.mu.Unlock()
				return ev
			}
			h.mu.Unlock()
			<-h.wake
		}
	}
}

func fetchLiveRefreshCmd(st store.Store, gen uint64, manual bool) tea.Cmd {
	return func() tea.Msg {
		if st == nil {
			return liveRefreshResultMsg{gen: gen, manual: manual}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, changed, err := st.Refresh(ctx)
		return liveRefreshResultMsg{
			gen:     gen,
			raw:     raw,
			doc:     doc,
			changed: changed,
			err:     err,
			manual:  manual,
		}
	}
}

func normalizeLeafText(raw string) string {
	n := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	if n == "" {
		return "\n"
	}
	if !strings.HasSuffix(n, "\n") {
		n += "\n"
	}
	return n
}

func splitLeafLines(raw string) []string {
	n := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(n, "\n")
	if len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		return []string{""}
	}
	return lines
}

func (m *Model) clampScrollPreserveView() {
	_, _, textW, _, bodyH := m.layoutMetrics()
	vrows := m.visualRows(textW)
	maxTop := maxInt(0, len(vrows)-bodyH)
	if m.topVis > maxTop {
		m.topVis = maxTop
	}
	if m.topVis < 0 {
		m.topVis = 0
	}
}

// applyRemoteUpdate integrates an incoming live `.leaf` change cleanly without
// clobbering unsaved local edits or jolting the user's scroll position:
//   - Clean buffer: swaps verbatim lines in place, preserving cursor & viewport.
//   - Dirty buffer with syntax errors or open IntelliSense: queues `pendingRemoteRaw`
//     and auto-merges as soon as the buffer becomes valid again.
//   - Dirty valid buffer: runs single-source Rust 3-way semantic merge against `baseRaw`,
//     pushes an undo snapshot, and preserves both local and remote changes.
func (m *Model) applyRemoteUpdate(remoteRaw string, manual bool) {
	if remoteRaw == "" {
		if manual {
			m.notice = "Already up to date"
			m.noticeErr = false
		}
		return
	}
	normRemote := normalizeLeafText(remoteRaw)
	normLocal := normalizeLeafText(m.source())
	if normRemote == normLocal {
		m.baseRaw = normRemote
		m.pendingRemoteRaw = ""
		if manual {
			m.notice = "Already up to date"
			m.noticeErr = false
		}
		return
	}

	// Case 1: Clean buffer — replace verbatim while preserving cursor & viewport scroll.
	if !m.dirty {
		m.lines = splitLeafLines(normRemote)
		m.baseRaw = normRemote
		m.pendingRemoteRaw = ""
		m.hasSel = false
		m.compOpen = false
		m.reparse()
		m.loadedHadEscGarbage = containsMouseEscapeGarbage(m.source())
		m.clampCursor()
		m.clampScrollPreserveView()
		if m.mode == modePretty {
			m.ensurePretty()
		}
		m.notice = "Synced live update"
		m.noticeErr = false
		return
	}

	// Case 2: Unsaved edits currently mid-sentence / syntax-invalid or IntelliSense open.
	// Defer 3-way merge cleanly until the user finishes the current syntax construct!
	if m.errorCount > 0 || (m.compOpen && !manual) {
		m.pendingRemoteRaw = normRemote
		m.notice = "Live update queued (auto-merges when valid)"
		m.noticeErr = false
		return
	}

	// Case 3: Dirty & syntax-valid — single-source Rust 3-way semantic merge!
	merged, err := leaf.MergeLeafForSync(normLocal, normRemote, m.baseRaw)
	if err != nil {
		m.pendingRemoteRaw = normRemote
		m.notice = "Live update ready — save (^S) or sync (^R) to merge"
		m.noticeErr = false
		return
	}
	normMerged := normalizeLeafText(merged.Merged)
	parsedMerged := leaf.Parse(normMerged)
	for _, d := range parsedMerged.Diagnostics {
		if d.Severity == "error" {
			m.pendingRemoteRaw = normRemote
			m.notice = "Live update ready — fix syntax then sync (^R)"
			m.noticeErr = false
			return
		}
	}

	m.pushUndo()
	m.lines = splitLeafLines(normMerged)
	m.baseRaw = normRemote
	m.pendingRemoteRaw = ""
	m.hasSel = false
	m.dirty = normMerged != normRemote
	m.reparse()
	m.clampCursor()
	m.clampScrollPreserveView()
	if m.mode == modePretty {
		m.ensurePretty()
	}
	if !m.dirty {
		m.notice = "Synced live update"
	} else {
		m.notice = "Merged live update"
	}
	m.noticeErr = false
}

// maybeFlushPendingRemote automatically merges a queued remote update the moment
// the user finishes typing a valid construct (zero errors & IntelliSense closed).
func (m *Model) maybeFlushPendingRemote() {
	if m.pendingRemoteRaw == "" || m.errorCount > 0 || m.compOpen {
		return
	}
	pending := m.pendingRemoteRaw
	m.applyRemoteUpdate(pending, false)
}
