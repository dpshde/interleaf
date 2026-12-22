package editor

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/pretty"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
)

type viewMode int

const (
	modeRaw viewMode = iota
	modePretty
)

type undoSnap struct {
	lines []string
	row   int
	col   int
}

// Options configures the built-in simple `.leaf` editor.
type Options struct {
	StartPretty bool
	Theme       string // "ink" (default) or "paper" for Pretty mode
}

// Model is a lightweight single-pane `.leaf` editor with syntax highlighting,
// live diagnostics from interleaf-core, and a 1-key Raw <-> Pretty toggle.
type Model struct {
	st          store.Store
	label       string
	lines       []string
	row         int // 0-indexed cursor line
	col         int // 0-indexed cursor rune column
	topRow      int // raw vertical scroll
	leftCol     int // raw horizontal scroll
	prettyLines []string
	prettyTop   int
	prettyDirty bool
	mode        viewMode
	theme       string
	dirty       bool
	confirmQuit bool
	notice      string
	noticeErr   bool
	width       int
	height      int
	undo        []undoSnap
	diagsByLine map[int]leaf.Diagnostic
	diagCount   int
	doc         *leaf.Document
	syn         syntaxStyles
}

// Run launches the interactive simple `.leaf` editor on `st`.
func Run(st store.Store, opts Options) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	doc, raw, err := st.Load(ctx)
	if err != nil {
		return err
	}
	m := New(st, raw, doc, opts)
	p := tea.NewProgram(m, tea.WithAltScreen(), tea.WithMouseCellMotion())
	_, err = p.Run()
	return err
}

// New constructs an editor Model (exported for unit tests).
func New(st store.Store, raw string, doc *leaf.Document, opts Options) Model {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	// Drop single trailing empty split if file ended with newline (re-added on save)
	if len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		lines = []string{""}
	}

	label := "study.leaf"
	if st != nil {
		info := st.Info()
		if info.Target != "" {
			label = filepath.Base(info.Target)
		} else if info.Label != "" {
			label = info.Label
		}
	}
	theme := strings.TrimSpace(opts.Theme)
	if theme == "" {
		theme = "ink"
	}
	mode := modeRaw
	if opts.StartPretty {
		mode = modePretty
	}

	m := Model{
		st:          st,
		label:       label,
		lines:       lines,
		mode:        mode,
		theme:       theme,
		prettyDirty: true,
		width:       90,
		height:      28,
		doc:         doc,
		syn:         newSyntaxStyles(),
		diagsByLine: map[int]leaf.Diagnostic{},
	}
	m.reparse()
	return m
}

func (m Model) Init() tea.Cmd { return nil }

func (m *Model) source() string {
	return strings.Join(m.lines, "\n") + "\n"
}

func (m *Model) reparse() {
	m.doc = leaf.Parse(m.source())
	m.diagsByLine = make(map[int]leaf.Diagnostic, len(m.doc.Diagnostics))
	m.diagCount = len(m.doc.Diagnostics)
	for _, d := range m.doc.Diagnostics {
		if existing, ok := m.diagsByLine[d.Line]; !ok || (existing.Severity != "error" && d.Severity == "error") {
			m.diagsByLine[d.Line] = d
		}
	}
	m.prettyDirty = true
}

func (m *Model) ensurePretty() {
	if !m.prettyDirty && len(m.prettyLines) > 0 {
		return
	}
	rendered := pretty.Render(m.doc, pretty.Options{
		Width: maxInt(44, m.width-2),
		Theme: m.theme,
		Color: true,
	})
	m.prettyLines = strings.Split(strings.TrimRight(rendered, "\n"), "\n")
	m.prettyDirty = false
	m.clampPrettyScroll()
}

func (m *Model) pushUndo() {
	cp := make([]string, len(m.lines))
	copy(cp, m.lines)
	m.undo = append(m.undo, undoSnap{lines: cp, row: m.row, col: m.col})
	if len(m.undo) > 100 {
		m.undo = m.undo[len(m.undo)-100:]
	}
}

func (m *Model) popUndo() {
	if len(m.undo) == 0 {
		return
	}
	last := m.undo[len(m.undo)-1]
	m.undo = m.undo[:len(m.undo)-1]
	m.lines = last.lines
	m.row = last.row
	m.col = last.col
	m.dirty = true
	m.reparse()
	m.clampCursor()
	m.ensureCursorVisible()
}

func (m *Model) bodyHeight() int {
	return maxInt(3, m.height-2) // 1 header line + 1 status line
}

func (m *Model) gutterWidth() int {
	digits := len(fmt.Sprintf("%d", maxInt(99, len(m.lines))))
	return digits + 4 // "  12  " (diag mark + line num + gap)
}

func (m *Model) clampCursor() {
	if len(m.lines) == 0 {
		m.lines = []string{""}
	}
	if m.row < 0 {
		m.row = 0
	}
	if m.row >= len(m.lines) {
		m.row = len(m.lines) - 1
	}
	n := len([]rune(m.lines[m.row]))
	if m.col < 0 {
		m.col = 0
	}
	if m.col > n {
		m.col = n
	}
}

func (m *Model) ensureCursorVisible() {
	bh := m.bodyHeight()
	if m.row < m.topRow {
		m.topRow = m.row
	}
	if m.row >= m.topRow+bh {
		m.topRow = m.row - bh + 1
	}
	if m.topRow < 0 {
		m.topRow = 0
	}
	textW := maxInt(10, m.width-m.gutterWidth())
	if m.col < m.leftCol {
		m.leftCol = m.col
	}
	if m.col >= m.leftCol+textW {
		m.leftCol = m.col - textW + 1
	}
	if m.leftCol < 0 {
		m.leftCol = 0
	}
}

func (m *Model) clampPrettyScroll() {
	maxTop := maxInt(0, len(m.prettyLines)-m.bodyHeight())
	if m.prettyTop < 0 {
		m.prettyTop = 0
	}
	if m.prettyTop > maxTop {
		m.prettyTop = maxTop
	}
}

func (m *Model) save() {
	if m.st == nil {
		m.dirty = false
		m.notice = "Saved"
		m.noticeErr = false
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if _, _, err := m.st.SaveRaw(ctx, m.source()); err != nil {
		m.notice = "Save failed: " + err.Error()
		m.noticeErr = true
		return
	}
	m.dirty = false
	m.notice = "Saved " + m.label
	m.noticeErr = false
}

func (m *Model) formatBuffer() {
	formatted := strings.TrimRight(leaf.FormatSource(m.source()), "\n")
	if formatted+"\n" == m.source() {
		m.notice = "Already formatted"
		m.noticeErr = false
		return
	}
	m.pushUndo()
	m.lines = strings.Split(formatted, "\n")
	if len(m.lines) == 0 {
		m.lines = []string{""}
	}
	m.dirty = true
	m.reparse()
	m.clampCursor()
	m.ensureCursorVisible()
	m.notice = "Formatted"
	m.noticeErr = false
}

func (m *Model) toggleMode() {
	if m.mode == modeRaw {
		m.mode = modePretty
		m.ensurePretty()
	} else {
		m.mode = modeRaw
		m.ensureCursorVisible()
	}
	m.notice = ""
	m.noticeErr = false
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = maxInt(20, msg.Width)
		m.height = maxInt(6, msg.Height)
		m.prettyDirty = true
		if m.mode == modePretty {
			m.ensurePretty()
		} else {
			m.ensureCursorVisible()
		}
		return m, nil

	case tea.MouseMsg:
		if msg.Action == tea.MouseActionPress {
			switch msg.Button {
			case tea.MouseButtonWheelUp:
				if m.mode == modePretty {
					m.prettyTop -= 3
					m.clampPrettyScroll()
				} else {
					m.topRow = maxInt(0, m.topRow-3)
				}
			case tea.MouseButtonWheelDown:
				if m.mode == modePretty {
					m.prettyTop += 3
					m.clampPrettyScroll()
				} else {
					m.topRow = minInt(maxInt(0, len(m.lines)-1), m.topRow+3)
				}
			case tea.MouseButtonLeft:
				if m.mode == modeRaw && msg.Y >= 1 && msg.Y <= m.bodyHeight() {
					targetRow := m.topRow + (msg.Y - 1)
					if targetRow >= 0 && targetRow < len(m.lines) {
						m.row = targetRow
						m.col = m.leftCol + maxInt(0, msg.X-m.gutterWidth())
						m.clampCursor()
					}
				}
			}
		}
		return m, nil

	case tea.KeyMsg:
		if m.confirmQuit {
			switch strings.ToLower(msg.String()) {
			case "y":
				m.save()
				if !m.noticeErr {
					return m, tea.Quit
				}
				m.confirmQuit = false
			case "n":
				return m, tea.Quit
			case "esc", "ctrl+c":
				m.confirmQuit = false
				m.notice = ""
			}
			return m, nil
		}

		key := msg.String()
		// Universal shortcuts across both Raw and Pretty
		switch key {
		case "ctrl+p", "f2":
			m.toggleMode()
			return m, nil
		case "ctrl+s":
			m.save()
			return m, nil
		case "ctrl+f":
			m.formatBuffer()
			if m.mode == modePretty {
				m.ensurePretty()
			}
			return m, nil
		case "ctrl+q":
			if m.dirty {
				m.confirmQuit = true
				m.notice = "Unsaved changes — save before quit? (y/n/Esc)"
				m.noticeErr = false
				return m, nil
			}
			return m, tea.Quit
		}

		if m.mode == modePretty {
			return m.updatePrettyKey(key)
		}
		return m.updateRawKey(msg)
	}
	return m, nil
}

func (m Model) updatePrettyKey(key string) (tea.Model, tea.Cmd) {
	bh := m.bodyHeight()
	switch key {
	case "tab", "i", "e", "esc":
		m.toggleMode()
	case "j", "down":
		m.prettyTop++
		m.clampPrettyScroll()
	case "k", "up":
		m.prettyTop--
		m.clampPrettyScroll()
	case " ", "pgdown", "ctrl+d":
		m.prettyTop += maxInt(1, bh/2)
		m.clampPrettyScroll()
	case "b", "pgup", "ctrl+u":
		m.prettyTop -= maxInt(1, bh/2)
		m.clampPrettyScroll()
	case "g", "home":
		m.prettyTop = 0
	case "G", "end":
		m.prettyTop = len(m.prettyLines)
		m.clampPrettyScroll()
	case "t":
		if m.theme == "paper" {
			m.theme = "ink"
		} else {
			m.theme = "paper"
		}
		m.prettyDirty = true
		m.ensurePretty()
	case "q":
		if m.dirty {
			m.confirmQuit = true
			m.notice = "Unsaved changes — save before quit? (y/n/Esc)"
			return m, nil
		}
		return m, tea.Quit
	}
	return m, nil
}

func (m Model) updateRawKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	m.notice = ""
	m.noticeErr = false
	key := msg.String()

	switch key {
	case "up":
		m.row--
		m.clampCursor()
		m.ensureCursorVisible()
	case "down":
		m.row++
		m.clampCursor()
		m.ensureCursorVisible()
	case "left":
		if m.col > 0 {
			m.col--
		} else if m.row > 0 {
			m.row--
			m.col = len([]rune(m.lines[m.row]))
		}
		m.ensureCursorVisible()
	case "right":
		n := len([]rune(m.lines[m.row]))
		if m.col < n {
			m.col++
		} else if m.row+1 < len(m.lines) {
			m.row++
			m.col = 0
		}
		m.ensureCursorVisible()
	case "home", "ctrl+a":
		m.col = 0
		m.ensureCursorVisible()
	case "end", "ctrl+e":
		m.col = len([]rune(m.lines[m.row]))
		m.ensureCursorVisible()
	case "pgup":
		m.row -= m.bodyHeight()
		m.clampCursor()
		m.ensureCursorVisible()
	case "pgdown":
		m.row += m.bodyHeight()
		m.clampCursor()
		m.ensureCursorVisible()
	case "ctrl+z":
		m.popUndo()
	case "enter":
		m.insertNewline()
	case "backspace":
		m.deleteBackward()
	case "delete":
		m.deleteForward()
	case "tab":
		m.insertText("  ")
	case "shift+tab":
		m.unindentLine()
	case "ctrl+k":
		m.killToEnd()
	case "ctrl+u":
		m.killToStart()
	case "ctrl+w":
		m.deleteWordBack()
	default:
		if msg.Type == tea.KeyRunes || msg.Type == tea.KeySpace {
			txt := string(msg.Runes)
			if msg.Type == tea.KeySpace {
				txt = " "
			}
			m.insertText(txt)
		}
	}
	return m, nil
}

func (m *Model) insertText(txt string) {
	if txt == "" {
		return
	}
	m.pushUndo()
	txt = strings.ReplaceAll(txt, "\r\n", "\n")
	txt = strings.ReplaceAll(txt, "\r", "\n")
	parts := strings.Split(txt, "\n")

	runes := []rune(m.lines[m.row])
	before := string(runes[:m.col])
	after := string(runes[m.col:])

	if len(parts) == 1 {
		m.lines[m.row] = before + parts[0] + after
		m.col += len([]rune(parts[0]))
	} else {
		newLines := make([]string, 0, len(m.lines)+len(parts)-1)
		newLines = append(newLines, m.lines[:m.row]...)
		newLines = append(newLines, before+parts[0])
		for i := 1; i < len(parts)-1; i++ {
			newLines = append(newLines, parts[i])
		}
		lastPart := parts[len(parts)-1]
		newLines = append(newLines, lastPart+after)
		newLines = append(newLines, m.lines[m.row+1:]...)
		m.lines = newLines
		m.row += len(parts) - 1
		m.col = len([]rune(lastPart))
	}

	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) insertNewline() {
	m.pushUndo()
	runes := []rune(m.lines[m.row])
	before := string(runes[:m.col])
	after := string(runes[m.col:])

	// Calm smart indent for `.leaf` blocks (`@REF`, `note:`, `chain`, `rule`)
	indent := leadingSpaces(before)
	trimmed := strings.TrimSpace(before)
	if strings.HasPrefix(trimmed, "@") || strings.HasSuffix(trimmed, ":") ||
		strings.HasPrefix(trimmed, "chain ") || strings.HasPrefix(trimmed, "rule ") {
		indent += "  "
	}

	newLines := make([]string, 0, len(m.lines)+1)
	newLines = append(newLines, m.lines[:m.row]...)
	newLines = append(newLines, before)
	newLines = append(newLines, indent+after)
	newLines = append(newLines, m.lines[m.row+1:]...)
	m.lines = newLines
	m.row++
	m.col = len([]rune(indent))
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) deleteBackward() {
	if m.col == 0 && m.row == 0 {
		return
	}
	m.pushUndo()
	if m.col > 0 {
		runes := []rune(m.lines[m.row])
		m.lines[m.row] = string(runes[:m.col-1]) + string(runes[m.col:])
		m.col--
	} else {
		prev := m.lines[m.row-1]
		cur := m.lines[m.row]
		m.col = len([]rune(prev))
		m.lines[m.row-1] = prev + cur
		m.lines = append(m.lines[:m.row], m.lines[m.row+1:]...)
		m.row--
	}
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) deleteForward() {
	runes := []rune(m.lines[m.row])
	if m.col >= len(runes) && m.row+1 >= len(m.lines) {
		return
	}
	m.pushUndo()
	if m.col < len(runes) {
		m.lines[m.row] = string(runes[:m.col]) + string(runes[m.col+1:])
	} else {
		m.lines[m.row] = m.lines[m.row] + m.lines[m.row+1]
		m.lines = append(m.lines[:m.row+1], m.lines[m.row+2:]...)
	}
	m.dirty = true
	m.reparse()
}

func (m *Model) unindentLine() {
	line := m.lines[m.row]
	remove := 0
	if strings.HasPrefix(line, "  ") {
		remove = 2
	} else if strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
		remove = 1
	}
	if remove == 0 {
		return
	}
	m.pushUndo()
	m.lines[m.row] = line[remove:]
	m.col = maxInt(0, m.col-remove)
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) killToEnd() {
	runes := []rune(m.lines[m.row])
	if m.col >= len(runes) {
		return
	}
	m.pushUndo()
	m.lines[m.row] = string(runes[:m.col])
	m.dirty = true
	m.reparse()
}

func (m *Model) killToStart() {
	if m.col == 0 {
		return
	}
	m.pushUndo()
	runes := []rune(m.lines[m.row])
	m.lines[m.row] = string(runes[m.col:])
	m.col = 0
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) deleteWordBack() {
	if m.col == 0 {
		m.deleteBackward()
		return
	}
	m.pushUndo()
	runes := []rune(m.lines[m.row])
	i := m.col
	for i > 0 && (runes[i-1] == ' ' || runes[i-1] == '\t') {
		i--
	}
	for i > 0 && runes[i-1] != ' ' && runes[i-1] != '\t' {
		i--
	}
	m.lines[m.row] = string(runes[:i]) + string(runes[m.col:])
	m.col = i
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m Model) View() string {
	var b strings.Builder
	bh := m.bodyHeight()

	// Quiet 1-line top bar
	modeBadge := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#F07867")).Render("RAW")
	if m.mode == modePretty {
		modeBadge = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#6CD09A")).Render("PRETTY")
	}
	dirtyMark := ""
	if m.dirty {
		dirtyMark = lipgloss.NewStyle().Foreground(lipgloss.Color("#E2B868")).Render(" *")
	}
	title := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#F2EDE2")).Render(m.label) + dirtyMark
	hint := m.syn.faint.Render("Ctrl+P toggle  Ctrl+S save  Ctrl+F fmt  Ctrl+Q quit")
	if m.mode == modePretty {
		hint = m.syn.faint.Render("Ctrl+P raw  t theme  Ctrl+S save  q quit")
	}
	b.WriteString(padLR(title+"  "+modeBadge, hint, m.width))
	b.WriteByte('\n')

	// Main pane
	if m.mode == modePretty {
		for i := 0; i < bh; i++ {
			idx := m.prettyTop + i
			if idx < len(m.prettyLines) {
				b.WriteString(" " + m.prettyLines[idx])
			}
			b.WriteByte('\n')
		}
	} else {
		gw := m.gutterWidth()
		digits := gw - 4
		textW := maxInt(10, m.width-gw)
		for i := 0; i < bh; i++ {
			idx := m.topRow + i
			if idx >= len(m.lines) {
				b.WriteString(m.syn.faint.Render("~"))
				b.WriteByte('\n')
				continue
			}
			lineNum := idx + 1
			diagGlyph := " "
			if d, ok := m.diagsByLine[lineNum]; ok {
				if d.Severity == "error" {
					diagGlyph = m.syn.anchor.Render("!")
				} else {
					diagGlyph = m.syn.strongs.Render("·")
				}
			}
			numStr := fmt.Sprintf("%*d", digits, lineNum)
			if idx == m.row {
				b.WriteString(diagGlyph + " " + m.syn.anchor.Render(numStr) + "  ")
				b.WriteString(renderHighlightedLine(m.lines[idx], m.leftCol, textW, m.col, m.syn))
			} else {
				b.WriteString(diagGlyph + " " + m.syn.faint.Render(numStr) + "  ")
				b.WriteString(renderHighlightedLine(m.lines[idx], m.leftCol, textW, -1, m.syn))
			}
			b.WriteByte('\n')
		}
	}

	// Quiet 1-line bottom bar (notice / line diagnostic / position)
	var statusLeft string
	if m.notice != "" {
		if m.noticeErr {
			statusLeft = m.syn.anchor.Render(m.notice)
		} else {
			statusLeft = m.syn.ok.Render(m.notice)
		}
	} else if m.mode == modeRaw {
		if d, ok := m.diagsByLine[m.row+1]; ok {
			tag := m.syn.strongs.Render(d.Code)
			if d.Severity == "error" {
				tag = m.syn.anchor.Render(d.Code)
			}
			statusLeft = tag + " " + m.syn.muted.Render(d.Message)
		} else if m.diagCount > 0 {
			statusLeft = m.syn.strongs.Render(fmt.Sprintf("%d diagnostic(s)", m.diagCount))
		}
	}
	pos := fmt.Sprintf("L%d:%d", m.row+1, m.col+1)
	if m.mode == modePretty {
		pos = fmt.Sprintf("%d/%d", minInt(m.prettyTop+1, maxInt(1, len(m.prettyLines))), maxInt(1, len(m.prettyLines)))
	}
	b.WriteString(padLR(statusLeft, m.syn.faint.Render(pos), m.width))
	return b.String()
}

func padLR(left, right string, width int) string {
	lw := lipgloss.Width(left)
	rw := lipgloss.Width(right)
	gap := width - lw - rw
	if gap < 2 {
		if lw > 0 && rw > 0 {
			return left + "  " + right
		}
		return left + right
	}
	return left + strings.Repeat(" ", gap) + right
}

func leadingSpaces(s string) string {
	i := 0
	for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
		i++
	}
	return s[:i]
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
