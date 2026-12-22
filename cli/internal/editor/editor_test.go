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
