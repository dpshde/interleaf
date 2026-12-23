package editor

import (
	"regexp"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/leaf"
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
