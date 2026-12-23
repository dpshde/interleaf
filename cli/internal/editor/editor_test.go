package editor

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/gorilla/websocket"
)

var ansiRe = regexp.MustCompile(`\x1b\[[0-9;]*[A-Za-z]`)

func TestSyntaxHighlightTokens(t *testing.T) {
	st := newSyntaxStyles()
	cases := []struct {
		line string
		want []string
	}{
		{"@ROM.8.1-2", []string{"@ROM.8.1-2"}},
		{`  mark gold "law of the Spirit" #spirit [by ai:gemini-4-neon, verified human:dylan 2026-12-15]`, []string{"mark", "gold", `"law of the Spirit"`, "#spirit", "ai:gemini-4-neon", "verified human:dylan 2026-12-15"}},
		{`  note "See [[ROM.5.16]] (G2631)"`, []string{"note", `"See [[ROM.5.16]] (G2631)"`}},
		{"// comment line", []string{"// comment line"}},
	}
	for _, tc := range cases {
		toks := tokenizeLeafLine(tc.line, st)
		var joined strings.Builder
		for _, tk := range toks {
			joined.WriteString(tk.text)
		}
		if joined.String() != tc.line {
			t.Errorf("tokenizeLeafLine lost characters:\n  in : %q\n  out: %q", tc.line, joined.String())
		}
		for _, w := range tc.want {
			if !strings.Contains(joined.String(), w) {
				t.Errorf("missing token %q in %q", w, joined.String())
			}
		}
	}
}

func TestEditorTypingToggleAndFormat(t *testing.T) {
	seed := "title \"Study\"\nv11n eng\nby human:dylan\n\n@ROM.8.28\n  mark gold \"all things\"\n"
	m := New(nil, seed, leaf.Parse(seed), Options{})
	if m.mode != modeRaw {
		t.Fatalf("expected initial modeRaw, got %v", m.mode)
	}

	// Move to @ROM.8.28 line and press Enter -> auto-indents 2 spaces
	m.row = 4
	m.col = len(m.lines[4])
	nm, _ := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = nm.(Model)
	if m.row != 5 || m.col != 2 || m.lines[5] != "  " {
		t.Fatalf("expected smart 2-space indent after @ROM.8.28, got row=%d col=%d line=%q", m.row, m.col, m.lines[5])
	}

	// Type a note in raw mode
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(`note "Anchored in hope"`)})
	m = nm.(Model)
	if !m.dirty || !strings.Contains(m.lines[5], `note "Anchored in hope"`) {
		t.Fatalf("expected dirty line with typed note, got dirty=%v line=%q", m.dirty, m.lines[5])
	}

	// Toggle Raw -> Pretty with Ctrl+P (even with unsaved edits in buffer!)
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlP})
	m = nm.(Model)
	if m.mode != modePretty {
		t.Fatalf("expected modePretty after Ctrl+P")
	}
	prettyView := ansiRe.ReplaceAllString(m.View(), "")
	if !strings.Contains(prettyView, "PRETTY") || !strings.Contains(prettyView, "Anchored in hope") || !strings.Contains(prettyView, "Romans 8:28") {
		t.Fatalf("expected live unsaved edits and expanded BSB in Pretty view:\n%s", prettyView)
	}

	// Toggle Pretty -> Raw with Ctrl+P -> cursor preserved on line 5
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlP})
	m = nm.(Model)
	if m.mode != modeRaw || m.row != 5 {
		t.Fatalf("expected return to modeRaw at row 5, got mode=%v row=%d", m.mode, m.row)
	}

	// Undo works cleanly
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlZ})
	m = nm.(Model)
	if m.lines[5] != "  " {
		t.Fatalf("expected Ctrl+Z undo to restore line, got %q", m.lines[5])
	}
}

func TestEditorWebRawIntelliSenseCommonRewritesScrollThemePeekAndHeldDelete(t *testing.T) {
	seed := "title \"Romans 8\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold \"no condemnation\"\n"
	m := New(nil, seed, leaf.Parse(seed), Options{
		Actor: "human:dylan",
	})
	m.today = "2026-12-23"
	m.width = 120
	m.height = 32

	// 1. Common rewrite: free prose `Haggai 1 God calls them to rebuild #obedience` -> full `@HAG.1` block via Enter!
	m.lines = append(m.lines, "")
	m.row = len(m.lines) - 1
	m.col = 0
	nm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("Haggai 1 God calls them to rebuild #obedience")})
	m = nm.(Model)
	if !m.compOpen || len(m.compItems) == 0 {
		t.Fatalf("expected Rust wasm_complete_leaf IntelliSense to open for prose-to-.leaf rewrite")
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = nm.(Model)
	if !strings.Contains(m.source(), "@HAG.1\n  note: #obedience [date 2026-12-23]\n    God calls them to rebuild") {
		t.Fatalf("expected Enter to accept prose-to-.leaf rewrite, got:\n%s", m.source())
	}

	// 2. Scrollable IntelliSense via Ctrl+Space (> 7 items) + Down scrolling `compTop`
	m.lines = append(m.lines, "")
	m.row = len(m.lines) - 1
	m.col = 0
	m.refreshCompletions(true)
	if !m.compOpen || len(m.compItems) <= compVisibleRows {
		t.Fatalf("expected >%d items on manual Ctrl+Space, got %d", compVisibleRows, len(m.compItems))
	}
	for i := 0; i < 7; i++ {
		nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
		m = nm.(Model)
	}
	if m.compIdx != 7 || m.compTop != 1 {
		t.Fatalf("expected IntelliSense list to scroll (idx=7, top=1), got idx=%d top=%d", m.compIdx, m.compTop)
	}
	viewWithPop := ansiRe.ReplaceAllString(m.View(), "")
	if !strings.Contains(viewWithPop, "8/") {
		t.Fatalf("expected scroll position counter in IntelliSense popover")
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = nm.(Model)

	// 3. Inline prose ref + offline BSB quote expansion: `  note "Echoes Mat 6:33`
	m.lines[m.row] = ""
	m.col = 0
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(`  note "Echoes Mat 6:33`)})
	m = nm.(Model)
	if !m.compOpen {
		t.Fatalf("expected IntelliSense on inline Mat 6:33")
	}
	sawWL, sawQuote := false, false
	for _, it := range m.compItems {
		if strings.Contains(it.InsertText, "[[MAT.6.33]]") {
			sawWL = true
		}
		if it.Kind == "quote" && strings.Contains(strings.ToLower(it.InsertText), "kingdom") {
			sawQuote = true
		}
	}
	if !sawWL || !sawQuote {
		t.Fatalf("expected both [[MAT.6.33]] rewrite and offline BSB quote expansion, got %+v", m.compItems)
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = nm.(Model)

	// 4. Held Ctrl+U (Cmd+Backspace) clears line text then removes empty line upward
	beforeLines := len(m.lines)
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlU})
	m = nm.(Model)
	if m.col != 0 || m.lines[m.row] != "" {
		t.Fatalf("first Ctrl+U should clear to col 0, got col=%d line=%q", m.col, m.lines[m.row])
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlU})
	m = nm.(Model)
	if len(m.lines) != beforeLines-1 {
		t.Fatalf("second Ctrl+U at col 0 should remove empty line, expected %d lines got %d", beforeLines-1, len(m.lines))
	}

	// 5. F12 BSB Scripture Peek on @ROM.8.1
	m.row = 4
	m.col = 2
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyF12})
	m = nm.(Model)
	if !m.peekOpen || m.peekPassage == nil {
		t.Fatalf("expected F12 to open BSB Scripture peek on @ROM.8.1")
	}
	peekView := ansiRe.ReplaceAllString(m.View(), "")
	if !strings.Contains(peekView, "condemnation") {
		t.Fatalf("expected Romans 8:1 BSB text in floating peek card, got:\n%s", peekView)
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = nm.(Model)

	// 6. Ctrl+T toggles Ink (dark) <-> Paper (light)
	if m.paperTheme {
		t.Fatalf("expected initial Ink dark theme")
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlT})
	m = nm.(Model)
	if !m.paperTheme {
		t.Fatalf("expected Ctrl+T to switch to Paper light theme")
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlT})
	m = nm.(Model)
	if m.paperTheme {
		t.Fatalf("expected second Ctrl+T to return to Ink dark theme")
	}

	// 7. Inline offline v6-Det Scripture search inside `[[...` + wider two-line verse preview + single-source [[REF]] insert!
	m.lines = append(m.lines, "")
	m.row = len(m.lines) - 1
	m.col = 0
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(`  note "Grounded in [[no condemnation`)})
	m = nm.(Model)
	if !m.compOpen || m.compSearchQuery == "" || len(m.compItems) == 0 {
		t.Fatalf("expected offline v6-Det Scripture search IntelliSense inside [[..., got open=%v sq=%q items=%d", m.compOpen, m.compSearchQuery, len(m.compItems))
	}
	if m.compItems[0].Label != "ROM.8.1" {
		t.Fatalf("expected top v6-Det hit ROM.8.1, got %+v", m.compItems[0])
	}
	searchPopView := ansiRe.ReplaceAllString(m.View(), "")
	if !strings.Contains(searchPopView, "§ ROM.8.1") || !strings.Contains(searchPopView, "Romans 8:1") || !strings.Contains(searchPopView, "no condemnation") {
		t.Fatalf("expected wider two-line verse preview in search popover, got:\n%s", searchPopView)
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = nm.(Model)
	if !strings.Contains(m.lines[m.row], "Grounded in [[ROM.8.1]] ") || strings.Contains(m.lines[m.row], "xref ->") {
		t.Fatalf("expected Enter to insert single-source [[ROM.8.1]] link cleanly, got %q", m.lines[m.row])
	}
}

func TestAnsiInputReaderNeverSplitsFastSGRMouseBursts(t *testing.T) {
	pr, pw := io.Pipe()
	ar := newAnsiInputReaderWithTimeout(pr, 30*time.Millisecond)
	defer ar.Close()

	// Write 40 rapid SGR mouse events (> 256B Bubbletea read buffer) PLUS split sequences across writes!
	go func() {
		defer pw.Close()
		burst := strings.Repeat("\x1b[<65;140;44M", 40) // 520 bytes!
		_, _ = pw.Write([]byte(burst))
		time.Sleep(5 * time.Millisecond)
		// Split a single SGR sequence across 3 separate writes (\x1b | [<65;61; | 20M)
		_, _ = pw.Write([]byte("\x1b"))
		time.Sleep(3 * time.Millisecond)
		_, _ = pw.Write([]byte("[<65;61;"))
		time.Sleep(3 * time.Millisecond)
		_, _ = pw.Write([]byte("20M"))
		time.Sleep(3 * time.Millisecond)
		// Horizontal trackpad scroll (button 66)
		_, _ = pw.Write([]byte("\x1b[<66;80;11M"))
	}()

	var chunks [][]byte
	buf := make([]byte, 256)
	for {
		n, err := ar.Read(buf)
		if n > 0 {
			cp := make([]byte, n)
			copy(cp, buf[:n])
			chunks = append(chunks, cp)
		}
		if err != nil {
			break
		}
	}

	if len(chunks) == 0 {
		t.Fatal("expected framed chunks from ansiInputReader")
	}
	var reassembled bytes.Buffer
	for i, ch := range chunks {
		if len(ch) >= 256 {
			t.Fatalf("chunk %d exceeded Bubbletea safe frame cap: len=%d", i, len(ch))
		}
		// Every chunk MUST start with \x1b and end with M (zero torn SGR sequences!)
		if ch[0] != 0x1b || ch[len(ch)-1] != 'M' {
			t.Fatalf("chunk %d split an SGR mouse sequence! chunk=%q", i, string(ch))
		}
		reassembled.Write(ch)
	}
	if strings.Count(reassembled.String(), "\x1b[<65;140;44M") != 40 ||
		!strings.Contains(reassembled.String(), "\x1b[<65;61;20M") ||
		!strings.Contains(reassembled.String(), "\x1b[<66;80;11M") {
		t.Fatalf("unexpected reassembled stream: %q", reassembled.String())
	}
}

func TestRunWithIOFastTrackpadBurstZeroBufferCorruption(t *testing.T) {
	var seed strings.Builder
	seed.WriteString("title \"Personal\"\nv11n eng\nby human:dylan\n\n")
	for i := 1; i <= 40; i++ {
		seed.WriteString("@PSA.58.1\n  note: #route-bible\n    Line of study content number.\n\n")
	}
	orig := seed.String()
	leafPath := filepath.Join(t.TempDir(), "personal.leaf")
	if err := os.WriteFile(leafPath, []byte(orig), 0o644); err != nil {
		t.Fatalf("write seed: %v", err)
	}
	st := store.NewLocalStore(leafPath)

	pr, pw := io.Pipe()
	var out bytes.Buffer

	done := make(chan error, 1)
	go func() {
		// Launch real Bubbletea program with RunWithIO (wrapped input + syncFrameWriter)
		done <- RunWithIO(st, Options{}, pr, &out, func(p *tea.Program) {
			go func() {
				time.Sleep(30 * time.Millisecond)
				p.Send(tea.WindowSizeMsg{Width: 120, Height: 42})
				time.Sleep(15 * time.Millisecond)
				// Blast 30 rapid SGR scroll events + split scroll + horizontal scroll, then Ctrl+Q!
				_, _ = pw.Write([]byte(strings.Repeat("\x1b[<65;140;44M", 30)))
				_, _ = pw.Write([]byte("\x1b"))
				time.Sleep(3 * time.Millisecond)
				_, _ = pw.Write([]byte("[<64;140;44M\x1b[<66;80;11M"))
				time.Sleep(25 * time.Millisecond)
				// Because buffer is CLEAN (zero corruption, !dirty), a single Ctrl+Q exits cleanly!
				_, _ = pw.Write([]byte{0x11}) // Ctrl+Q
				_ = pw.Close()
			}()
		})
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("RunWithIO failed: %v", err)
		}
	case <-time.After(4 * time.Second):
		_ = pw.Close()
		t.Fatal("RunWithIO did not quit cleanly on single Ctrl+Q — buffer may have been dirtied by SGR mouse leak!")
	}

	rendered := out.String()
	if strings.Contains(rendered, "[<65;") || strings.Contains(rendered, "[<64;") || strings.Contains(rendered, "[<66;") {
		t.Fatalf("raw SGR mouse escape text leaked into rendered buffer!")
	}
	if !strings.Contains(rendered, "\x1b[?2026h") || !strings.Contains(rendered, "\x1b[?2026l") {
		t.Fatalf("expected DEC Mode 2026 synchronized frame output")
	}
	if strings.Contains(rendered, "\x1b[2K") && !strings.Contains(rendered, "\x1b[48;2;27;26;24m\x1b[2K") {
		t.Fatalf("expected Ink-colored EraseEntireLine to prevent white half-screen flashes")
	}
	after, err := os.ReadFile(leafPath)
	if err != nil || string(after) != orig {
		t.Fatalf("seed file on disk was modified!")
	}
}

func TestDefenseInDepthInputSaveAndCompactRender(t *testing.T) {
	var seed strings.Builder
	seed.WriteString("title \"Personal\"\nv11n eng\nby human:dylan\n\n")
	for i := 0; i < 60; i++ {
		seed.WriteString("@PSA.58.1\n  note: #route-bible [date 2026-08-27]\n    What is a Miktam?\n\n")
	}
	m := New(nil, seed.String(), leaf.Parse(seed.String()), Options{})
	m.width = 140
	m.height = 50
	m.ensureCursorVisible()

	// 1. Alt-modified '[' (split escape artifact) + raw SGR mouse fragments MUST NOT mutate buffer
	nm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("["), Alt: true})
	m = nm.(Model)
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("[<65;61;20M[<65;61;20M[<66;80;11M")})
	m = nm.(Model)
	if m.dirty || m.lines[0] != `title "Personal"` {
		t.Fatalf("leaked mouse/alt input mutated line 1! dirty=%v line0=%q", m.dirty, m.lines[0])
	}
	if m.topVis == 0 {
		t.Fatalf("expected leaked wheel-down SGR fragment to scroll viewport cleanly instead of mutating text")
	}

	// 2. Render payload must be compact (run-length SGR, NOT per-rune lipgloss ~150KB bloat!)
	frame := m.View()
	if len(frame) > 25_000 {
		t.Fatalf("frame output too large (%d bytes) — expected compact run-length SGR (<25KB)", len(frame))
	}

	// 3. Top bar hints and bottom L-position must remain visible even on long E009 diagnostic
	m.lines[0] = strings.Repeat("badtoken ", 25)
	m.dirty = true
	m.reparse()
	m.row = 0
	m.col = 0
	plain := ansiRe.ReplaceAllString(m.View(), "")
	viewLines := strings.Split(plain, "\n")
	if !strings.Contains(viewLines[0], "^Q quit") {
		t.Fatalf("expected top bar shortcut hint to stay visible, got %q", viewLines[0])
	}
	lastLine := viewLines[len(viewLines)-1]
	if !strings.Contains(lastLine, "L1:1") {
		t.Fatalf("expected bottom cursor position L1:1 to stay visible even with long E009, got %q", lastLine)
	}

	// 4. Save MUST refuse documents with syntax errors, and confirmQuit MUST NOT save on Enter
	m.save()
	if !m.noticeErr || !strings.Contains(m.notice, "Cannot save") {
		t.Fatalf("expected save() to refuse document with syntax errors, got notice=%q err=%v", m.notice, m.noticeErr)
	}
	nm, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlQ})
	m = nm.(Model)
	if !m.confirmQuit {
		t.Fatalf("expected confirmQuit prompt on dirty Ctrl+Q")
	}
	nm, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = nm.(Model)
	if cmd != nil || !m.confirmQuit {
		t.Fatalf("Enter on confirmQuit must NOT save or quit (only explicit y/n/Esc)")
	}
}

func TestSyncFrameWriterThemeSwitch(t *testing.T) {
	var raw bytes.Buffer
	sw := newSyncFrameWriter(&raw, false)
	_, err := sw.Write([]byte("line1\r\n\x1b[2Kline2"))
	if err != nil {
		t.Fatalf("Write failed: %v", err)
	}
	if !strings.Contains(raw.String(), "\x1b[?2026h") || !strings.Contains(raw.String(), "\x1b[48;2;27;26;24m\x1b[2K") {
		t.Fatalf("expected Ink-colored synchronized frame, got %q", raw.String())
	}

	raw.Reset()
	sw.SetPaper(true)
	_, err = sw.Write([]byte("line1\r\n\x1b[2Kline2"))
	if err != nil {
		t.Fatalf("Write paper failed: %v", err)
	}
	if !strings.Contains(raw.String(), "\x1b[48;2;247;244;234m\x1b[2K") {
		t.Fatalf("expected Paper-colored synchronized frame after SetPaper(true), got %q", raw.String())
	}
}

func TestEditorLivePullCleanDirtyMergeAndDeferredSyntax(t *testing.T) {
	var base strings.Builder
	base.WriteString("title \"Personal\"\nv11n eng\nby human:dylan\n\n")
	for i := 1; i <= 30; i++ {
		base.WriteString("@ROM.8.1\n  note \"Line item\"\n\n")
	}
	baseSrc := base.String()
	m := New(nil, baseSrc, leaf.Parse(baseSrc), Options{})
	m.width = 120
	m.height = 30
	m.topVis = 10 // User scrolled down reading!

	// 1. Clean buffer: incoming remote update replaces verbatim & preserves user's scroll position!
	remoteV2 := baseSrc + "@JHN.3.16\n  mark gold \"so loved\"\n"
	m.applyRemoteUpdate(remoteV2, false)
	if m.dirty {
		t.Fatalf("clean live pull should keep dirty=false")
	}
	if m.topVis != 10 {
		t.Fatalf("clean live pull must preserve scroll position (topVis=10), got %d", m.topVis)
	}
	if !strings.Contains(m.source(), "so loved") {
		t.Fatalf("expected remote update in buffer, got:\n%s", m.source())
	}

	// 2. Dirty valid buffer: local edit + concurrent remote edit -> single-source Rust 3-way merge!
	m.row = len(m.lines) - 1
	m.col = len([]rune(m.lines[m.row]))
	m.insertText("\n@PSA.23.1\n  note \"Local terminal thought\"")
	if !m.dirty || m.errorCount != 0 {
		t.Fatalf("expected dirty valid buffer, dirty=%v errors=%d", m.dirty, m.errorCount)
	}
	remoteV3 := remoteV2 + "\n@HEB.11.1\n  note \"Remote browser thought\"\n"
	m.applyRemoteUpdate(remoteV3, false)
	got := m.source()
	if !strings.Contains(got, "Local terminal thought") || !strings.Contains(got, "Remote browser thought") {
		t.Fatalf("expected 3-way live merge to preserve BOTH local and remote edits, got:\n%s", got)
	}
	if !m.dirty {
		t.Fatalf("expected buffer to remain dirty since local edit has not yet been pushed")
	}

	// 3. Dirty mid-typing syntax-invalid buffer: incoming remote edit MUST queue safely without clobbering,
	//    then auto-merge the instant the user completes the valid syntax!
	m.row = len(m.lines) - 1
	m.col = len([]rune(m.lines[m.row]))
	m.insertText("\n@ROM.8.28\n  note \"Unfinished")
	if m.errorCount == 0 {
		t.Fatalf("expected syntax error on unclosed quote")
	}
	remoteV4 := remoteV3 + "\n@PHP.4.6\n  note \"Be anxious for nothing\"\n"
	m.applyRemoteUpdate(remoteV4, false)
	if m.pendingRemoteRaw == "" {
		t.Fatalf("expected incoming remote update to be queued while buffer has syntax errors")
	}
	if strings.Contains(m.source(), "Be anxious for nothing") {
		t.Fatalf("must not mutate syntax-invalid in-progress buffer before user finishes line")
	}
	// Finish typing the closing quote -> maybeFlushPendingRemote auto-merges @PHP.4.6!
	nm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(`"`)})
	m = nm.(Model)
	if m.pendingRemoteRaw != "" {
		t.Fatalf("expected pendingRemoteRaw to auto-merge once syntax became valid, errorCount=%d", m.errorCount)
	}
	finalSrc := m.source()
	if !strings.Contains(finalSrc, "Unfinished") || !strings.Contains(finalSrc, "Be anxious for nothing") {
		t.Fatalf("expected auto-merged buffer to keep both completed local note and queued remote note, got:\n%s", finalSrc)
	}
}

func TestRunWithIOLiveWebSocketPokePullsRemoteChangeEndToEnd(t *testing.T) {
	var mu sync.Mutex
	curRev := 1
	curRaw := "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"Initial\"\n"
	upgrader := websocket.Upgrader{
		Subprotocols: []string{"interleaf-poke-v1"},
		CheckOrigin:  func(*http.Request) bool { return true },
	}
	wsReady := make(chan *websocket.Conn, 1)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/leaf" {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			mu.Lock()
			rev := curRev
			mu.Unlock()
			_ = conn.WriteJSON(map[string]int{"rev": rev})
			select {
			case wsReady <- conn:
			default:
			}
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		}
		mu.Lock()
		raw := curRaw
		etag := `"` + string(rune('0'+curRev)) + `"`
		mu.Unlock()
		if r.Header.Get("If-None-Match") == etag {
			w.Header().Set("ETag", etag)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("ETag", etag)
		_, _ = w.Write([]byte(raw))
	}))
	defer srv.Close()

	rs := store.NewRemoteStore(client.New(srv.URL, "sv2.u_test.secret"))
	pr, pw := io.Pipe()
	var outMu sync.Mutex
	var out bytes.Buffer
	syncOut := &lockedBuf{mu: &outMu, buf: &out}

	done := make(chan error, 1)
	go func() {
		done <- RunWithIO(rs, Options{}, pr, syncOut, func(p *tea.Program) {
			go func() {
				time.Sleep(25 * time.Millisecond)
				p.Send(tea.WindowSizeMsg{Width: 110, Height: 30})
			}()
		})
	}()

	// Wait for live WebSocket connection to come up
	var wsConn *websocket.Conn
	select {
	case wsConn = <-wsReady:
	case <-time.After(3 * time.Second):
		_ = pw.Close()
		t.Fatal("editor did not connect to interleaf-poke-v1 WebSocket")
	}

	// Simulate an edit arriving from Web/iOS and push rev=2 poke over WebSocket!
	mu.Lock()
	curRev = 2
	curRaw = "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"Initial\"\n\n@JHN.1.1\n  note \"Live from Web!\"\n"
	mu.Unlock()
	if err := wsConn.WriteJSON(map[string]int{"rev": 2}); err != nil {
		t.Fatalf("ws send poke failed: %v", err)
	}

	// Wait for "Live from Web!" to render automatically in the terminal without any keypress!
	deadline := time.Now().Add(3 * time.Second)
	found := false
	for time.Now().Before(deadline) {
		outMu.Lock()
		snap := out.String()
		outMu.Unlock()
		if strings.Contains(snap, "Live from Web!") {
			found = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	// Cleanly quit with Ctrl+Q
	_, _ = pw.Write([]byte{0x11})
	_ = pw.Close()
	_ = wsConn.Close()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("RunWithIO exited with error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("RunWithIO did not exit cleanly after Ctrl+Q")
	}

	if !found {
		outMu.Lock()
		snap := ansiRe.ReplaceAllString(out.String(), "")
		outMu.Unlock()
		t.Fatalf("live WebSocket poke did not render incoming remote change in terminal! output:\n%s", snap)
	}
}

type lockedBuf struct {
	mu  *sync.Mutex
	buf *bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}
