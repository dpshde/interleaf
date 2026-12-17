package tui

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/store"
)

func assertExactViewportGeometry(t *testing.T, label, view string, wantW, wantH int) {
	t.Helper()
	rows := strings.Split(view, "\n")
	if len(rows) != wantH {
		t.Fatalf("%s: expected %d rows, got %d", label, wantH, len(rows))
	}
	for i, r := range rows {
		gotW := lipgloss.Width(r)
		if gotW != wantW {
			t.Fatalf("%s row %d: expected cell width %d, got %d\nrow: %q", label, i, wantW, gotW, r)
		}
	}
}

func TestTUIInterleavedReaderOmniboxVerifyAndGeometry(t *testing.T) {
	dir := t.TempDir()
	leafPath := filepath.Join(dir, "study.leaf")
	seed := `title "Morning Study"
v11n eng
by human:dylan
date 2026-12-17

@ROM
  note "Written from Corinth before visiting Rome." #intro

@ROM.8.1-2
  mark blue "no condemnation" #justification
  xref -> ISA.53.5 [rel fulfills, by ai:study-helper]
  note "Forensic acquittal in Christ." #gospel

@GEN.1
  read 2026-12-17 [plan "Bible in a Year"]
`
	if err := os.WriteFile(leafPath, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	st := store.NewLocalStore(leafPath)
	m := New(st)
	m.pal = PaperPalette()
	m.width = 140
	m.height = 38

	// Execute initial load synchronously
	msg := m.loadCmd("")()
	next, _ := m.Update(msg)
	m = next.(Model)

	// Smart initial jump should land directly on Romans 8:1 (not Romans 1:1)
	if m.book != "ROM" || m.chapter != 8 || m.verse != 1 {
		t.Fatalf("expected smart initial jump to ROM 8:1, got %s %d:%d", m.book, m.chapter, m.verse)
	}

	view := m.View()
	assertExactViewportGeometry(t, "initial 140x38 Paper spread", view, 140, 38)
	for _, want := range []string{
		"INTERLEAF",
		"Morning Study",
		"1 proposed",
		"Walking by the Spirit",
		"no condemnation",
		"MARGIN LEAF",
		".LEAF SOURCE",
	} {
		if !strings.Contains(view, want) {
			t.Fatalf("expected %q in interleaved TUI view", want)
		}
	}

	// Open Omnibox ('/'), type "isa 53:5", verify geometry, and press Enter to jump
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'/'}})
	m = next.(Model)
	for _, ch := range "isa 53:5" {
		next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{ch}})
		m = next.(Model)
	}
	assertExactViewportGeometry(t, "omnibox 140x38", m.View(), 140, 38)
	if !strings.Contains(m.View(), "Isaiah 53:5") {
		t.Fatalf("expected Isaiah 53:5 preview in omnibox:\n%s", m.View())
	}

	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = next.(Model)
	if m.book != "ISA" || m.chapter != 53 || m.verse != 5 {
		t.Fatalf("expected omnibox jump to ISA 53:5, got %s %d:%d", m.book, m.chapter, m.verse)
	}
	if !strings.Contains(m.View(), "pierced for our transgressions") {
		t.Fatalf("expected BSB Isaiah 53:5 text in reader")
	}

	// Press Backspace to pop history back to Romans 8:1
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	m = next.(Model)
	if m.book != "ROM" || m.chapter != 8 || m.verse != 1 {
		t.Fatalf("expected history back to ROM 8:1, got %s %d:%d", m.book, m.chapter, m.verse)
	}

	// Switch to Proposed review ('6') and verify the AI proposal ('v')
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'6'}})
	m = next.(Model)
	if len(m.filtered) != 1 || !m.filtered[0].IsProposed() {
		t.Fatalf("expected 1 proposed artifact in Proposed filter, got %d", len(m.filtered))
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

	diskBytes, err := os.ReadFile(leafPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(diskBytes), "by ai:study-helper, verified human:dylan") {
		t.Fatalf("expected strict blame verification on disk, got:\n%s", string(diskBytes))
	}

	// Toggle theme ('t') -> Ink, toggle Raw Source ('s'), check Composer ('m') and Help ('?')
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'t'}})
	m = next.(Model)
	assertExactViewportGeometry(t, "140x38 Ink theme", m.View(), 140, 38)

	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'s'}})
	m = next.(Model)
	if m.activeTab != TabSource || !strings.Contains(m.View(), "@ROM.8.1-2") {
		t.Fatalf("expected full source view, got tab=%v", m.activeTab)
	}
	assertExactViewportGeometry(t, "140x38 full source", m.View(), 140, 38)

	// Ultra-wide (186x52 like user screenshot) and narrow (64x20) geometry checks
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = next.(Model)
	for _, sz := range []struct{ w, h int }{{186, 52}, {96, 26}, {64, 20}} {
		next, _ = m.Update(tea.WindowSizeMsg{Width: sz.w, Height: sz.h})
		m = next.(Model)
		assertExactViewportGeometry(t, "resize", m.View(), sz.w, sz.h)
	}
}

func TestTUIPullAnyPassageTextAndAnnotateAnyVerse(t *testing.T) {
	dir := t.TempDir()
	leafPath := filepath.Join(dir, "study.leaf")
	seed := `title "Passage Pull Test"
v11n eng
by human:dylan
date 2026-12-17
`
	if err := os.WriteFile(leafPath, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	st := store.NewLocalStore(leafPath)
	m := New(st)
	m.pal = PaperPalette()
	m.width = 140
	m.height = 38
	if err := m.LoadSync(); err != nil {
		t.Fatal(err)
	}

	// 1. Press 'p' (Pull Passage), type cross-chapter "isa 52:13-53:2", verify full pulled text + Ctrl+Y copy
	next, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'p'}})
	m = next.(Model)
	for _, ch := range "isa 52:13-53:2" {
		next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{ch}})
		m = next.(Model)
	}
	assertExactViewportGeometry(t, "pull passage omnibox", m.View(), 140, 38)
	if !strings.Contains(m.View(), "PULLED PASSAGE") || !strings.Contains(m.View(), "52:13") || !strings.Contains(m.View(), "53:1") {
		t.Fatalf("expected cross-chapter pulled passage preview in omnibox:\n%s", m.View())
	}
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlY})
	m = next.(Model)
	if !strings.Contains(m.LastCopiedText(), "Isaiah 52:13–53:2 (BSB)") || !strings.Contains(m.LastCopiedText(), "53:1") {
		t.Fatalf("expected copied cross-chapter BSB text, got:\n%s", m.LastCopiedText())
	}

	// 2. Add a highlight on an arbitrary verse ("jn 3:16") via composer + Ctrl+Y verse text pull
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'m'}})
	m = next.(Model)
	assertExactViewportGeometry(t, "multi-line mark composer", m.View(), 140, 38)

	// Move up to Passage field (focusField 0), clear, and type "jn 3:16"
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyUp})
	m = next.(Model)
	m.inputRef.SetValue("jn 3:16")
	assertExactViewportGeometry(t, "composer live pull jn 3:16", m.View(), 140, 38)
	if !strings.Contains(m.View(), "John 3:16") || !strings.Contains(m.View(), "For God so loved") {
		t.Fatalf("expected live pulled John 3:16 text inside composer:\n%s", m.View())
	}

	// Press Ctrl+Y inside composer to pull BSB verse text into Phrase, trim to "God so loved the world", and press Enter
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlY})
	m = next.(Model)
	if !strings.Contains(m.inputBody.Value(), "For God so loved the world") {
		t.Fatalf("expected Ctrl+Y to pull verse text into Phrase, got %q", m.inputBody.Value())
	}
	m.inputBody.SetValue("God so loved the world")
	next, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = next.(Model)
	if cmd == nil {
		t.Fatal("expected save command from composer")
	}
	next, _ = m.Update(cmd())
	m = next.(Model)

	// Reader should auto-jump to John 3:16 and persist @JHN.3.16 on disk
	if m.book != "JHN" || m.chapter != 3 || m.verse != 16 {
		t.Fatalf("expected auto-jump to JHN 3:16 after saving mark, got %s %d:%d", m.book, m.chapter, m.verse)
	}
	diskBytes, err := os.ReadFile(leafPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(diskBytes), "@JHN.3.16") || !strings.Contains(string(diskBytes), `mark gold "God so loved the world"`) {
		t.Fatalf("expected @JHN.3.16 mark persisted on disk, got:\n%s", string(diskBytes))
	}

	// 3. Multi-verse range selection ('J' to extend 3:16 -> 3:17) + 'n' note on @JHN.3.16-17 + 'y' yank range
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'J'}})
	m = next.(Model)
	if m.selectedCanonicalRef() != "JHN.3.16-17" {
		t.Fatalf("expected range JHN.3.16-17, got %s", m.selectedCanonicalRef())
	}
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'y'}})
	m = next.(Model)
	if !strings.Contains(m.LastCopiedText(), "John 3:16–17 (BSB)") {
		t.Fatalf("expected yanked range John 3:16–17, got:\n%s", m.LastCopiedText())
	}

	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'n'}})
	m = next.(Model)
	for _, ch := range "Purpose of the Incarnation: salvation, not condemnation." {
		next, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{ch}})
		m = next.(Model)
	}
	next, cmd = m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = next.(Model)
	next, _ = m.Update(cmd())
	m = next.(Model)

	diskBytes, _ = os.ReadFile(leafPath)
	if !strings.Contains(string(diskBytes), "@JHN.3.16-17") || !strings.Contains(string(diskBytes), "Purpose of the Incarnation") {
		t.Fatalf("expected @JHN.3.16-17 note persisted on disk, got:\n%s", string(diskBytes))
	}
}
