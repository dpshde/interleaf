package tui

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/store"
)

func TestTUIOfflineBrowseVerifyAddAndSource(t *testing.T) {
	dir := t.TempDir()
	leafPath := filepath.Join(dir, "study.leaf")
	seed := `title "Morning Study"
v11n eng
by human:dylan
date 2026-12-17

@ROM.8.28
  mark gold "all things work together for good" #providence
  note "Echoes Genesis 50:20." [by ai:study-helper]

@GEN.1
  read 2026-12-17 [plan "Bible in a Year"]
`
	if err := os.WriteFile(leafPath, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	st := store.NewLocalStore(leafPath)
	m := New(st)
	m.width = 110
	m.height = 30

	// Execute initial load synchronously
	msg := m.loadCmd("")()
	next, _ := m.Update(msg)
	m = next.(Model)

	view := m.View()
	if !strings.Contains(view, "INTERLEAF") || !strings.Contains(view, "Morning Study") || !strings.Contains(view, "1 proposed") {
		t.Fatalf("unexpected initial TUI view:\n%s", view)
	}

	// Switch to tab 6 (Proposed) and verify the AI proposal with 'v'
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'6'}})
	m = next.(Model)
	if len(m.filtered) != 1 || !m.filtered[0].IsProposed() {
		t.Fatalf("expected 1 proposed artifact in Proposed tab, got %d", len(m.filtered))
	}

	next, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'v'}})
	m = next.(Model)
	if cmd == nil {
		t.Fatal("expected verify command")
	}
	next, _ = m.Update(cmd())
	m = next.(Model)
	if m.doc.Summary().Proposed != 0 || m.doc.Summary().Verified != 1 {
		t.Fatalf("expected verified AI proposal persisted, got %+v", m.doc.Summary())
	}

	// Confirm original by ai:* attribution preserved on disk
	diskBytes, err := os.ReadFile(leafPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(diskBytes), "by ai:study-helper, verified human:dylan") {
		t.Fatalf("expected strict blame verification on disk, got:\n%s", string(diskBytes))
	}

	// Toggle Raw Source view ('s')
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'s'}})
	m = next.(Model)
	if m.activeTab != TabSource || !strings.Contains(m.View(), "@ROM.8.28") {
		t.Fatalf("expected source view, got tab=%v", m.activeTab)
	}

	// Narrow terminal resize should render cleanly without panicking
	next, _ = m.Update(tea.WindowSizeMsg{Width: 64, Height: 20})
	m = next.(Model)
	_ = m.View()
}
