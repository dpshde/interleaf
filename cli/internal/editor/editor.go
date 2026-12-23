package editor

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/internal/pretty"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/mattn/go-runewidth"
)

type viewMode int

const (
	modeRaw viewMode = iota
	modePretty
)

const compVisibleRows = 7

type undoSnap struct {
	lines []string
	row   int
	col   int
}

type visRow struct {
	docLine   int
	runeStart int
	runeEnd   int
	hang      int
	isFirst   bool
}

type findHit struct {
	line  int
	start int // rune start
	end   int // rune end
}

// SpaceOption represents one switchable Space in the `Ctrl+O` Spaces picker.
type SpaceOption struct {
	ID       string
	Label    string
	Detail   string
	ReadOnly bool
	Load     func(ctx context.Context) (store.Store, *leaf.Document, string, error)
}

// Options configures the Web-RAW terminal `.leaf` editor.
type Options struct {
	StartPretty bool
	Theme       string // "ink" (default) or "paper"
	ReadOnly    bool
	InitialRef  string
	SSHTag      string
	Actor       string
	Spaces      []SpaceOption
	OpenSpaces  bool
}

// Model is Interleaf's Web-RAW-inspired terminal `.leaf` editor with Matte Sumi Ink / Paper
// themes, centered soft-wrap with hanging indent, single-source Rust WASM IntelliSense
// (including common rewrites and offline BSB phrase/quote expansion), Washi Cream BSB Scripture
// Peek, inline Find, OSC 52 clipboard, Spaces switching, and a 1-key Raw <-> Pretty toggle.
type Model struct {
	st          store.Store
	label       string
	sshTag      string
	actor       string
	today       string
	readOnly    bool
	lines       []string
	row         int // 0-indexed logical line
	col         int // 0-indexed rune column on lines[row]
	hasSel      bool
	selRow      int
	selCol      int
	topVis      int // visual row scroll offset
	prettyLines []string
	prettyTop   int
	prettyDirty bool
	mode        viewMode
	paperTheme  bool
	dirty       bool
	confirmQuit bool
	notice      string
	noticeErr   bool
	width       int
	height      int
	undo        []undoSnap
	redo        []undoSnap
	diagsByLine map[int]leaf.Diagnostic
	errorCount  int
	warnCount   int
	noteBodies  []bool
	doc         *leaf.Document
	syn         syntaxStyles

	// Caret-anchored single-source Rust IntelliSense (`wasm_complete_leaf`)
	compOpen        bool
	compTitle       string
	compSearchQuery string
	compItems       []leaf.CompleteItem
	compIdx         int
	compTop         int
	compPrefixStart int // rune col on current line

	// Inline Find (`Ctrl+F`)
	findOpen  bool
	findQuery string
	findHits  []findHit
	findIdx   int

	// Floating Washi Cream BSB Scripture Peek (`F12` / `Ctrl+B` / `Alt+P`)
	peekOpen    bool
	peekPassage *bible.PulledPassage

	// Quiet Spaces Switcher (`Ctrl+O`)
	spaces      []SpaceOption
	spacesOpen  bool
	spacesIdx   int
	activeSpace string

	// Cached soft-wrap visual rows (invalidated only on buffer edit or resize)
	bufGen     uint64
	vrowsCache []visRow
	vrowsW     int
	vrowsGen   uint64

	// Save-time escape-corruption detector (tracks whether loaded file already had any)
	loadedHadEscGarbage bool

	// Live pull & single-source Rust 3-way merge state
	baseRaw          string
	pendingRemoteRaw string
	syncStatus       string
	refreshing       bool
	refreshAgain     bool
	watch            *watchHub

	// Terminal stream guards & OSC 52 output
	clipOut   io.Writer
	frameOut  *syncFrameWriter
	stopInput func()
}

// Run launches the interactive `.leaf` editor on local stdio.
func Run(st store.Store, opts Options) error {
	return RunWithIO(st, opts, os.Stdin, os.Stdout, nil)
}

// RunWithIO launches the interactive `.leaf` editor bound to arbitrary input/output streams
// (used by both local `interleaf edit --tui` and hosted `interleaf ssh-serve` PTY sessions).
func RunWithIO(st store.Store, opts Options, in io.Reader, out io.Writer, onProgram func(*tea.Program)) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	var doc *leaf.Document
	var raw string
	if st != nil {
		var err error
		doc, raw, err = st.Load(ctx)
		if err != nil {
			return err
		}
	}
	m := New(st, raw, doc, opts)

	hub := newWatchHub()
	defer hub.stop()
	m.watch = hub

	wrappedIn, stopIn := wrapTerminalInput(in)
	defer stopIn()
	wrappedOut, frameOut := wrapTerminalOutput(out, m.paperTheme)

	m.clipOut = out
	m.frameOut = frameOut
	m.stopInput = stopIn

	p := tea.NewProgram(
		m,
		tea.WithInput(wrappedIn),
		tea.WithOutput(wrappedOut),
		tea.WithAltScreen(),
		tea.WithMouseCellMotion(),
	)
	if onProgram != nil {
		onProgram(p)
	}
	_, err := p.Run()
	return err
}

// New constructs an editor Model (exported for unit tests and SSH sessions).
func New(st store.Store, raw string, doc *leaf.Document, opts Options) Model {
	normalized := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(normalized, "\n")
	if len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		lines = []string{""}
	}

	label := "study.leaf"
	if st != nil {
		info := st.Info()
		if info.Target != "" && info.Kind == store.KindLocal {
			label = filepath.Base(info.Target)
		} else if info.Label != "" {
			label = info.Label
		}
	}
	paper := strings.EqualFold(strings.TrimSpace(opts.Theme), "paper") || strings.EqualFold(strings.TrimSpace(opts.Theme), "light")
	mode := modeRaw
	if opts.StartPretty {
		mode = modePretty
	}
	actor := strings.TrimSpace(opts.Actor)
	if actor == "" {
		if envActor := strings.TrimSpace(os.Getenv("INTERLEAF_ACTOR")); envActor != "" {
			actor = envActor
		} else if u := strings.TrimSpace(os.Getenv("USER")); u != "" {
			actor = "human:" + u
		} else {
			actor = "human:reader"
		}
	}

	m := Model{
		st:          st,
		label:       label,
		sshTag:      strings.TrimSpace(opts.SSHTag),
		actor:       actor,
		today:       time.Now().Format("2006-01-02"),
		readOnly:    opts.ReadOnly,
		lines:       lines,
		mode:        mode,
		paperTheme:  paper,
		prettyDirty: true,
		width:       104,
		height:      30,
		doc:         doc,
		syn:         newSyntaxStylesFor(paper),
		diagsByLine: map[int]leaf.Diagnostic{},
		spaces:      opts.Spaces,
		spacesOpen:  opts.OpenSpaces && len(opts.Spaces) > 0,
	}
	m.reparse()
	m.baseRaw = normalizeLeafText(m.source())
	if st != nil {
		m.syncStatus = st.Info().Status
	}
	m.loadedHadEscGarbage = containsMouseEscapeGarbage(m.source())
	if opts.InitialRef != "" {
		m.jumpToRef(opts.InitialRef)
	}
	return m
}

func (m Model) Init() tea.Cmd {
	if m.watch != nil && m.st != nil {
		m.watch.start(m.st)
		return m.watch.waitCmd()
	}
	return nil
}

func (m *Model) source() string {
	return strings.Join(m.lines, "\n") + "\n"
}

func (m *Model) themeName() string {
	if m.paperTheme {
		return "paper"
	}
	return "ink"
}

func (m *Model) reparse() {
	m.bufGen++
	m.doc = leaf.Parse(m.source())
	m.diagsByLine = make(map[int]leaf.Diagnostic, len(m.doc.Diagnostics))
	m.errorCount = 0
	m.warnCount = 0
	for _, d := range m.doc.Diagnostics {
		if d.Severity == "error" {
			m.errorCount++
		} else {
			m.warnCount++
		}
		if existing, ok := m.diagsByLine[d.Line]; !ok || (existing.Severity != "error" && d.Severity == "error") {
			m.diagsByLine[d.Line] = d
		}
	}
	m.noteBodies = computeNoteBodyFlags(m.lines)
	m.prettyDirty = true
	if m.findOpen {
		m.recomputeFind()
	}
}

func computeNoteBodyFlags(lines []string) []bool {
	flags := make([]bool, len(lines))
	inNote := false
	for i, ln := range lines {
		tr := strings.TrimSpace(ln)
		ind := len(ln) - len(strings.TrimLeft(ln, " \t"))
		if tr == "" {
			flags[i] = inNote
		} else if inNote && ind >= 4 {
			flags[i] = true
		} else {
			inNote = tr == "note:" || strings.HasPrefix(tr, "note: ") || strings.HasPrefix(tr, "note: #") || strings.HasPrefix(tr, "note: [")
			flags[i] = false
		}
	}
	return flags
}

func (m *Model) ensurePretty() {
	if !m.prettyDirty && len(m.prettyLines) > 0 {
		return
	}
	rendered := pretty.Render(m.doc, pretty.Options{
		Width: maxInt(44, m.width-2),
		Theme: m.themeName(),
		Color: true,
	})
	m.prettyLines = strings.Split(strings.TrimRight(rendered, "\n"), "\n")
	m.prettyDirty = false
	m.clampPrettyScroll()
}

func (m *Model) pushUndo() {
	m.redo = nil
	cp := make([]string, len(m.lines))
	copy(cp, m.lines)
	m.undo = append(m.undo, undoSnap{lines: cp, row: m.row, col: m.col})
	if len(m.undo) > 120 {
		m.undo = m.undo[len(m.undo)-120:]
	}
}

func (m *Model) popUndo() {
	if len(m.undo) == 0 {
		return
	}
	cur := make([]string, len(m.lines))
	copy(cur, m.lines)
	m.redo = append(m.redo, undoSnap{lines: cur, row: m.row, col: m.col})
	last := m.undo[len(m.undo)-1]
	m.undo = m.undo[:len(m.undo)-1]
	m.lines = last.lines
	m.row = last.row
	m.col = last.col
	m.hasSel = false
	m.dirty = true
	m.reparse()
	m.clampCursor()
	m.ensureCursorVisible()
	m.notice = "Undo"
	m.noticeErr = false
}

func (m *Model) popRedo() {
	if len(m.redo) == 0 {
		return
	}
	cur := make([]string, len(m.lines))
	copy(cur, m.lines)
	m.undo = append(m.undo, undoSnap{lines: cur, row: m.row, col: m.col})
	last := m.redo[len(m.redo)-1]
	m.redo = m.redo[:len(m.redo)-1]
	m.lines = last.lines
	m.row = last.row
	m.col = last.col
	m.hasSel = false
	m.dirty = true
	m.reparse()
	m.clampCursor()
	m.ensureCursorVisible()
	m.notice = "Redo"
	m.noticeErr = false
}

// --- Centered Stage & Soft-Wrap Layout ---

func (m *Model) layoutMetrics() (leftM, gutterW, textW, bodyTop, bodyH int) {
	totalW := maxInt(24, m.width)
	totalH := maxInt(6, m.height)
	bodyTop = 2
	chromeH := 4
	if totalH < 6 {
		bodyTop = 1
		chromeH = 2
	}
	bodyH = maxInt(1, totalH-chromeH)
	digits := len(fmt.Sprintf("%d", maxInt(99, len(m.lines))))
	gutterW = digits + 5 // "! " + digits + " │ "
	stageW := minInt(totalW, 104)
	leftM = maxInt(0, (totalW-stageW)/2)
	textW = maxInt(12, stageW-gutterW-1)
	return
}

func leadingIndentCols(line string, textW int) int {
	cols := 0
	for _, r := range line {
		if r == ' ' {
			cols++
		} else if r == '\t' {
			cols += 2
		} else {
			break
		}
	}
	capCols := 0
	if textW > 24 {
		capCols = textW / 3
	}
	if cols > capCols {
		return capCols
	}
	return cols
}

func runeDisplayWidth(r rune) int {
	if r == '\t' {
		return 2
	}
	if r >= 0x20 && r < 0x7f {
		return 1
	}
	return runewidth.RuneWidth(r)
}

func (m *Model) buildVisualRows(textW int) []visRow {
	out := make([]visRow, 0, len(m.lines)+16)
	for li, ln := range m.lines {
		rs := []rune(ln)
		if len(rs) == 0 {
			out = append(out, visRow{docLine: li, runeStart: 0, runeEnd: 0, hang: 0, isFirst: true})
			continue
		}
		contHang := leadingIndentCols(ln, textW)
		pos := 0
		first := true
		for pos < len(rs) {
			hang := 0
			if !first {
				hang = contHang
			}
			avail := textW
			if textW > hang+8 {
				avail = textW - hang
			}
			cols := 0
			i := pos
			lastSpaceEnd := 0
			for i < len(rs) {
				w := runeDisplayWidth(rs[i])
				if cols+w > avail && i > pos {
					break
				}
				cols += w
				if rs[i] == ' ' {
					lastSpaceEnd = i + 1
				}
				i++
			}
			segEnd := i
			if i < len(rs) && lastSpaceEnd > pos && (lastSpaceEnd-pos)*2 >= (i-pos) {
				segEnd = lastSpaceEnd
			}
			if segEnd <= pos {
				segEnd = pos + 1
			}
			out = append(out, visRow{
				docLine:   li,
				runeStart: pos,
				runeEnd:   segEnd,
				hang:      hang,
				isFirst:   first,
			})
			first = false
			pos = segEnd
		}
	}
	return out
}

func displayColsRunes(rs []rune, from, to int) int {
	if to > len(rs) {
		to = len(rs)
	}
	cols := 0
	for i := from; i < to; i++ {
		cols += runeDisplayWidth(rs[i])
	}
	return cols
}

func runeAtDisplayCol(rs []rune, from, to, target int) int {
	if to > len(rs) {
		to = len(rs)
	}
	cols := 0
	for i := from; i < to; i++ {
		w := runeDisplayWidth(rs[i])
		if cols+w > target {
			return i
		}
		cols += w
	}
	return to
}

func findCaretVisRow(vrows []visRow, docLine, docCol int) int {
	lastForLine := 0
	found := false
	for i, vr := range vrows {
		if vr.docLine == docLine {
			found = true
			lastForLine = i
			isLastSeg := i+1 >= len(vrows) || vrows[i+1].docLine != docLine
			if docCol >= vr.runeStart && (docCol < vr.runeEnd || (isLastSeg && docCol <= vr.runeEnd)) {
				return i
			}
		} else if found {
			break
		}
	}
	return lastForLine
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

func (m *Model) visualRows(textW int) []visRow {
	if m.vrowsW == textW && m.vrowsGen == m.bufGen && len(m.vrowsCache) > 0 {
		return m.vrowsCache
	}
	m.vrowsCache = m.buildVisualRows(textW)
	m.vrowsW = textW
	m.vrowsGen = m.bufGen
	return m.vrowsCache
}

func (m *Model) ensureCursorVisible() {
	_, _, textW, _, bodyH := m.layoutMetrics()
	vrows := m.visualRows(textW)
	cvis := findCaretVisRow(vrows, m.row, m.col)
	if cvis < m.topVis {
		m.topVis = cvis
	} else if cvis >= m.topVis+bodyH {
		m.topVis = cvis - bodyH + 1
	}
	maxTop := maxInt(0, len(vrows)-bodyH)
	if m.topVis > maxTop {
		m.topVis = maxTop
	}
	if m.topVis < 0 {
		m.topVis = 0
	}
}

func (m *Model) clampPrettyScroll() {
	_, _, _, _, bh := m.layoutMetrics()
	maxTop := maxInt(0, len(m.prettyLines)-bh)
	if m.prettyTop < 0 {
		m.prettyTop = 0
	}
	if m.prettyTop > maxTop {
		m.prettyTop = maxTop
	}
}

// --- Selection & OSC 52 Clipboard ---

func (m *Model) selBounds() (r0, c0, r1, c1 int) {
	if !m.hasSel {
		return m.row, m.col, m.row, m.col
	}
	if m.selRow < m.row || (m.selRow == m.row && m.selCol <= m.col) {
		return m.selRow, m.selCol, m.row, m.col
	}
	return m.row, m.col, m.selRow, m.selCol
}

func (m *Model) isRuneSelected(lineIdx, runeIdx int) bool {
	if !m.hasSel {
		return false
	}
	r0, c0, r1, c1 := m.selBounds()
	if lineIdx < r0 || lineIdx > r1 {
		return false
	}
	if r0 == r1 {
		return runeIdx >= c0 && runeIdx < c1
	}
	if lineIdx == r0 {
		return runeIdx >= c0
	}
	if lineIdx == r1 {
		return runeIdx < c1
	}
	return true
}

func (m *Model) selectedText() string {
	if !m.hasSel {
		return ""
	}
	r0, c0, r1, c1 := m.selBounds()
	if r0 == r1 {
		rs := []rune(m.lines[r0])
		return string(rs[minInt(c0, len(rs)):minInt(c1, len(rs))])
	}
	var b strings.Builder
	rs0 := []rune(m.lines[r0])
	b.WriteString(string(rs0[minInt(c0, len(rs0)):]))
	for r := r0 + 1; r < r1; r++ {
		b.WriteByte('\n')
		b.WriteString(m.lines[r])
	}
	b.WriteByte('\n')
	rs1 := []rune(m.lines[r1])
	b.WriteString(string(rs1[:minInt(c1, len(rs1))]))
	return b.String()
}

func (m *Model) deleteSelectionInner() bool {
	if !m.hasSel {
		return false
	}
	r0, c0, r1, c1 := m.selBounds()
	m.hasSel = false
	if r0 == r1 && c0 == c1 {
		return false
	}
	rs0 := []rune(m.lines[r0])
	rs1 := []rune(m.lines[r1])
	merged := string(rs0[:minInt(c0, len(rs0))]) + string(rs1[minInt(c1, len(rs1)):])
	next := make([]string, 0, len(m.lines)-(r1-r0))
	next = append(next, m.lines[:r0]...)
	next = append(next, merged)
	next = append(next, m.lines[r1+1:]...)
	m.lines = next
	m.row = r0
	m.col = c0
	return true
}

func (m *Model) copyOSC52(text string) {
	if text == "" || m.clipOut == nil {
		return
	}
	enc := base64.StdEncoding.EncodeToString([]byte(text))
	_, _ = fmt.Fprintf(m.clipOut, "\x1b]52;c;%s\x07", enc)
}

func (m *Model) moveCaretTo(newRow, newCol int, shift bool) {
	if shift {
		if !m.hasSel {
			m.hasSel = true
			m.selRow = m.row
			m.selCol = m.col
		}
	} else {
		m.hasSel = false
	}
	m.row = newRow
	m.col = newCol
	m.clampCursor()
	m.ensureCursorVisible()
}

func (m *Model) jumpToRef(query string) {
	pr, ok := leaf.ParseRef(strings.TrimSpace(query))
	if !ok {
		return
	}
	target := pr.Canonical
	for pass := 0; pass < 2; pass++ {
		for i, ln := range m.lines {
			tr := strings.TrimSpace(ln)
			if !strings.HasPrefix(tr, "@") {
				continue
			}
			fields := strings.Fields(tr[1:])
			if len(fields) == 0 {
				continue
			}
			matched := false
			if pass == 0 {
				matched = leaf.RefInScope(fields[0], target)
			} else {
				matched = leaf.RefInScope(target, fields[0])
			}
			if matched {
				m.row = i
				m.col = len([]rune(ln))
				m.hasSel = false
				m.ensureCursorVisible()
				m.notice = "Jumped to " + leaf.HumanRef(target)
				m.noticeErr = false
				return
			}
		}
	}
	m.notice = leaf.HumanRef(target) + " not yet in file"
	m.noticeErr = false
}

// --- Single-Source Rust IntelliSense (`wasm_complete_leaf`) ---

func (m *Model) compWindowSize() int {
	if m.compSearchQuery != "" {
		// Each search result renders 3 lines (ref header + up to 2 wrapped verse preview lines)
		return 3
	}
	return compVisibleRows
}

func (m *Model) ensureCompVisible() {
	total := len(m.compItems)
	if total == 0 {
		m.compIdx = 0
		m.compTop = 0
		return
	}
	if m.compIdx >= total {
		m.compIdx = total - 1
	}
	if m.compIdx < 0 {
		m.compIdx = 0
	}
	win := minInt(total, m.compWindowSize())
	if m.compIdx < m.compTop {
		m.compTop = m.compIdx
	} else if m.compIdx >= m.compTop+win {
		m.compTop = m.compIdx - win + 1
	}
	maxTop := maxInt(0, total-win)
	if m.compTop > maxTop {
		m.compTop = maxTop
	}
}

func (m *Model) refreshCompletions(manual bool) {
	if m.readOnly {
		m.compOpen = false
		return
	}
	req := buildCompleteRequest(m.lines, m.row, m.col, manual, m.today, m.actor)
	res := leaf.CompleteLeaf(req)
	if len(res.Items) == 0 {
		m.compOpen = false
		m.compTitle = ""
		m.compSearchQuery = ""
		m.compItems = nil
		m.compIdx = 0
		m.compTop = 0
		return
	}
	repByte := utf16ToByteOffset(req.Text, res.Items[0].ReplaceStart)
	repRow, repCol := byteOffsetToRowRuneCol(m.lines, repByte)
	if repRow == m.row {
		m.compPrefixStart = repCol
	} else {
		m.compPrefixStart = m.col
	}
	m.compOpen = true
	m.compTitle = res.Label
	m.compSearchQuery = res.SearchQuery
	m.compItems = res.Items
	m.compIdx = 0
	m.compTop = 0
}

func (m *Model) acceptCompletion() {
	if !m.compOpen || len(m.compItems) == 0 {
		return
	}
	item := m.compItems[m.compIdx]
	m.compOpen = false
	m.compTitle = ""
	m.compSearchQuery = ""
	m.pushUndo()

	src := m.source()
	sb := utf16ToByteOffset(src, item.ReplaceStart)
	eb := utf16ToByteOffset(src, item.ReplaceEnd)
	if sb > len(src) {
		sb = len(src)
	}
	if eb < sb {
		eb = sb
	}
	if eb > len(src) {
		eb = len(src)
	}
	nextSrc := src[:sb] + item.InsertText + src[eb:]
	stripped := strings.TrimSuffix(nextSrc, "\n")
	m.lines = strings.Split(stripped, "\n")
	if len(m.lines) == 0 {
		m.lines = []string{""}
	}
	caretByte := utf16ToByteOffset(nextSrc, item.CaretOffset)
	m.row, m.col = byteOffsetToRowRuneCol(m.lines, caretByte)
	m.hasSel = false
	m.dirty = true
	m.clampCursor()
	m.reparse()
	m.ensureCursorVisible()

	if item.Chain {
		m.refreshCompletions(false)
	}
}

// --- Scripture Peek (`F12` / `Ctrl+B` / `Alt+P`) ---

func (m *Model) togglePeek() {
	if m.peekOpen {
		m.peekOpen = false
		m.peekPassage = nil
		return
	}
	ref := resolveRefUnderCaretOrBlock(m.lines, m.row, m.col)
	if ref == "" {
		m.notice = "Place cursor on or inside an @REF block to peek Scripture"
		m.noticeErr = false
		return
	}
	p, ok := bible.LookupPassage(ref)
	if !ok || len(p.Verses) == 0 {
		m.notice = "Scripture text unavailable for " + ref
		m.noticeErr = false
		return
	}
	m.peekPassage = &p
	m.peekOpen = true
	m.compOpen = false
}

// --- Inline Find (`Ctrl+F`) ---

func (m *Model) recomputeFind() {
	m.findHits = nil
	if m.findQuery == "" {
		m.findIdx = 0
		return
	}
	ql := strings.ToLower(m.findQuery)
	qRunes := utf8.RuneCountInString(m.findQuery)
	for li, ln := range m.lines {
		low := strings.ToLower(ln)
		off := 0
		for off < len(low) {
			idx := strings.Index(low[off:], ql)
			if idx < 0 {
				break
			}
			bStart := off + idx
			rStart := utf8.RuneCountInString(ln[:bStart])
			m.findHits = append(m.findHits, findHit{line: li, start: rStart, end: rStart + qRunes})
			off = bStart + maxInt(1, len(ql))
		}
	}
	if m.findIdx >= len(m.findHits) {
		m.findIdx = 0
	}
}

func (m *Model) jumpToFindHit() {
	if len(m.findHits) == 0 {
		return
	}
	h := m.findHits[m.findIdx]
	m.row = h.line
	m.col = h.end
	m.hasSel = true
	m.selRow = h.line
	m.selCol = h.start
	m.ensureCursorVisible()
}

func (m *Model) findMatchKind(lineIdx, runeIdx int) int {
	if !m.findOpen || len(m.findHits) == 0 {
		return 0
	}
	for i, h := range m.findHits {
		if h.line == lineIdx && runeIdx >= h.start && runeIdx < h.end {
			if i == m.findIdx {
				return 2
			}
			return 1
		}
	}
	return 0
}

// --- Persistence, Formatting, Theme & Spaces ---

func (m *Model) save() {
	if m.readOnly {
		m.notice = "Read-only Space"
		m.noticeErr = true
		return
	}
	if m.errorCount > 0 {
		m.notice = fmt.Sprintf("Cannot save: %d syntax error(s) — fix or Ctrl+Z to undo", m.errorCount)
		m.noticeErr = true
		return
	}
	// If a live remote update was queued while typing, merge it cleanly before pushing!
	if m.pendingRemoteRaw != "" {
		m.applyRemoteUpdate(m.pendingRemoteRaw, false)
		if m.errorCount > 0 {
			m.notice = fmt.Sprintf("Cannot save: %d syntax error(s) — fix or Ctrl+Z to undo", m.errorCount)
			m.noticeErr = true
			return
		}
	}
	src := m.source()
	if !m.loadedHadEscGarbage && containsMouseEscapeGarbage(src) {
		m.notice = "Blocked save: unexpected terminal escape text in buffer (Ctrl+Z to undo)"
		m.noticeErr = true
		return
	}
	if m.st == nil {
		m.dirty = false
		m.baseRaw = normalizeLeafText(src)
		m.pendingRemoteRaw = ""
		m.notice = "Saved"
		m.noticeErr = false
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, savedRaw, err := m.st.SaveRaw(ctx, src)
	if err != nil {
		m.notice = "Save failed: " + err.Error()
		m.noticeErr = true
		return
	}
	m.dirty = false
	m.pendingRemoteRaw = ""
	if savedRaw != "" && normalizeLeafText(savedRaw) != normalizeLeafText(src) {
		m.lines = splitLeafLines(savedRaw)
		m.baseRaw = normalizeLeafText(savedRaw)
		m.hasSel = false
		m.reparse()
		m.clampCursor()
		m.clampScrollPreserveView()
		if m.mode == modePretty {
			m.ensurePretty()
		}
		m.notice = "Saved & merged remote changes"
		m.noticeErr = false
		return
	}
	m.baseRaw = normalizeLeafText(src)
	m.notice = "Saved " + m.label
	m.noticeErr = false
}

func (m *Model) formatBuffer() {
	if m.readOnly {
		m.notice = "Read-only Space"
		m.noticeErr = true
		return
	}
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
	m.hasSel = false
	m.dirty = true
	m.reparse()
	m.clampCursor()
	m.ensureCursorVisible()
	m.notice = "Formatted canonically"
	m.noticeErr = false
}

func (m *Model) toggleMode() {
	if m.mode == modeRaw {
		m.mode = modePretty
		m.compOpen = false
		m.peekOpen = false
		m.ensurePretty()
	} else {
		m.mode = modeRaw
		m.ensureCursorVisible()
	}
	m.notice = ""
	m.noticeErr = false
}

func (m *Model) toggleTheme() {
	m.paperTheme = !m.paperTheme
	m.syn = newSyntaxStylesFor(m.paperTheme)
	if m.frameOut != nil {
		m.frameOut.SetPaper(m.paperTheme)
	}
	m.prettyDirty = true
	if m.mode == modePretty {
		m.ensurePretty()
	}
	if m.paperTheme {
		m.notice = "Paper theme (light)"
	} else {
		m.notice = "Ink theme (dark)"
	}
	m.noticeErr = false
}

func (m *Model) switchToSpace(opt SpaceOption) {
	if opt.Load == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	st, doc, raw, err := opt.Load(ctx)
	if err != nil {
		m.notice = "Open Space failed: " + err.Error()
		m.noticeErr = true
		return
	}
	normalized := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(normalized, "\n")
	if len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		lines = []string{""}
	}
	m.st = st
	m.label = opt.Label
	m.readOnly = opt.ReadOnly
	m.activeSpace = opt.ID
	m.lines = lines
	m.doc = doc
	m.row = 0
	m.col = 0
	m.topVis = 0
	m.hasSel = false
	m.dirty = false
	m.undo = nil
	m.redo = nil
	m.compOpen = false
	m.peekOpen = false
	m.spacesOpen = false
	m.reparse()
	m.baseRaw = normalizeLeafText(m.source())
	m.pendingRemoteRaw = ""
	m.refreshing = false
	m.refreshAgain = false
	if st != nil {
		m.syncStatus = st.Info().Status
	} else {
		m.syncStatus = ""
	}
	if m.watch != nil {
		m.watch.start(m.st)
	}
	m.loadedHadEscGarbage = containsMouseEscapeGarbage(m.source())
	if opt.ReadOnly {
		m.notice = "Opened " + opt.Label + " (read-only)"
	} else {
		m.notice = "Opened " + opt.Label
	}
	m.noticeErr = false
}

func (m *Model) quitCmd() tea.Cmd {
	if m.watch != nil {
		m.watch.stop()
	}
	if m.stopInput != nil {
		m.stopInput()
	}
	return tea.Quit
}

func (m *Model) scrollViewport(delta int) {
	if delta < 0 {
		if m.compOpen && len(m.compItems) > 0 {
			m.compIdx = (m.compIdx - 1 + len(m.compItems)) % len(m.compItems)
			m.ensureCompVisible()
			return
		}
		if m.mode == modePretty {
			m.prettyTop += delta
			m.clampPrettyScroll()
		} else {
			m.topVis = maxInt(0, m.topVis+delta)
		}
		return
	}
	if delta > 0 {
		if m.compOpen && len(m.compItems) > 0 {
			m.compIdx = (m.compIdx + 1) % len(m.compItems)
			m.ensureCompVisible()
			return
		}
		if m.mode == modePretty {
			m.prettyTop += delta
			m.clampPrettyScroll()
		} else {
			_, _, textW, _, bodyH := m.layoutMetrics()
			vrows := m.visualRows(textW)
			maxTop := maxInt(0, len(vrows)-bodyH)
			m.topVis = minInt(maxTop, m.topVis+delta)
		}
	}
}

// --- Bubble Tea Update ---

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case liveWatchEventMsg:
		if m.watch == nil {
			return m, nil
		}
		wait := m.watch.waitCmd()
		if msg.gen != m.watch.currentGen() {
			return m, wait
		}
		if msg.status != "" {
			m.syncStatus = msg.status
		}
		if msg.reload && m.st != nil {
			if m.refreshing {
				m.refreshAgain = true
				return m, wait
			}
			m.refreshing = true
			return m, tea.Batch(wait, fetchLiveRefreshCmd(m.st, msg.gen, false))
		}
		return m, wait

	case liveRefreshResultMsg:
		if m.watch != nil && msg.gen != m.watch.currentGen() {
			return m, nil
		}
		m.refreshing = false
		if msg.err != nil {
			if msg.manual {
				m.notice = "Sync failed: " + msg.err.Error()
				m.noticeErr = true
			} else if m.syncStatus == "Live" {
				m.syncStatus = "Reconnecting"
			}
		} else if msg.changed {
			m.applyRemoteUpdate(msg.raw, msg.manual)
		} else if msg.manual {
			if m.pendingRemoteRaw != "" {
				m.applyRemoteUpdate(m.pendingRemoteRaw, true)
			} else {
				m.notice = "Already up to date"
				m.noticeErr = false
			}
		}
		if m.refreshAgain && m.st != nil {
			m.refreshAgain = false
			m.refreshing = true
			gen := msg.gen
			if m.watch != nil {
				gen = m.watch.currentGen()
			}
			return m, fetchLiveRefreshCmd(m.st, gen, false)
		}
		return m, nil

	case tea.WindowSizeMsg:
		m.width = maxInt(24, msg.Width)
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
				m.scrollViewport(-3)
			case tea.MouseButtonWheelDown:
				m.scrollViewport(3)
			case tea.MouseButtonWheelLeft, tea.MouseButtonWheelRight:
				// Trackpad horizontal scroll: intentionally ignored so it never leaks or jumps.
			case tea.MouseButtonLeft:
				if m.mode == modeRaw {
					leftM, gutterW, textW, bodyTop, bodyH := m.layoutMetrics()
					if msg.Y >= bodyTop && msg.Y < bodyTop+bodyH {
						vrows := m.visualRows(textW)
						vi := m.topVis + (msg.Y - bodyTop)
						if vi >= 0 && vi < len(vrows) {
							vr := vrows[vi]
							textX := leftM + gutterW + vr.hang
							rel := maxInt(0, msg.X-textX)
							rs := []rune(m.lines[vr.docLine])
							newCol := runeAtDisplayCol(rs, vr.runeStart, vr.runeEnd, rel)
							m.compOpen = false
							m.peekOpen = false
							m.spacesOpen = false
							m.moveCaretTo(vr.docLine, newCol, false)
						}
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
					return m, m.quitCmd()
				}
				m.confirmQuit = false
			case "n":
				return m, m.quitCmd()
			case "esc", "ctrl+c":
				m.confirmQuit = false
				m.notice = ""
			}
			return m, nil
		}

		// Spaces Switcher modal (`Ctrl+O`)
		if m.spacesOpen {
			switch msg.String() {
			case "esc", "ctrl+o":
				m.spacesOpen = false
			case "down", "j":
				if len(m.spaces) > 0 {
					m.spacesIdx = (m.spacesIdx + 1) % len(m.spaces)
				}
			case "up", "k":
				if len(m.spaces) > 0 {
					m.spacesIdx = (m.spacesIdx - 1 + len(m.spaces)) % len(m.spaces)
				}
			case "enter":
				if m.spacesIdx >= 0 && m.spacesIdx < len(m.spaces) {
					m.switchToSpace(m.spaces[m.spacesIdx])
				}
			}
			return m, nil
		}

		key := msg.String()
		// Universal shortcuts across Raw and Pretty
		switch key {
		case "ctrl+p", "f2":
			m.toggleMode()
			return m, nil
		case "ctrl+t", "alt+t":
			m.toggleTheme()
			return m, nil
		case "ctrl+s":
			m.save()
			return m, nil
		case "ctrl+r":
			if m.st == nil {
				if m.pendingRemoteRaw != "" {
					m.applyRemoteUpdate(m.pendingRemoteRaw, true)
				} else {
					m.notice = "Already up to date"
					m.noticeErr = false
				}
				return m, nil
			}
			gen := uint64(0)
			if m.watch != nil {
				gen = m.watch.currentGen()
			}
			m.refreshing = true
			m.notice = "Syncing..."
			m.noticeErr = false
			return m, fetchLiveRefreshCmd(m.st, gen, true)
		case "ctrl+l", "alt+F":
			m.compOpen = false
			m.formatBuffer()
			if m.mode == modePretty {
				m.ensurePretty()
			}
			return m, nil
		case "ctrl+o":
			if len(m.spaces) > 0 {
				m.spacesOpen = true
				m.compOpen = false
				m.peekOpen = false
			} else {
				m.notice = "No additional Spaces available"
				m.noticeErr = false
			}
			return m, nil
		case "ctrl+q":
			if m.dirty {
				m.confirmQuit = true
				m.notice = "Unsaved changes — save? (y save · n discard · Esc cancel)"
				m.noticeErr = false
				return m, nil
			}
			return m, m.quitCmd()
		}

		if m.mode == modePretty {
			return m.updatePrettyKey(key)
		}
		return m.updateRawKey(msg)
	}
	return m, nil
}

func (m Model) updatePrettyKey(key string) (tea.Model, tea.Cmd) {
	_, _, _, _, bh := m.layoutMetrics()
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
		m.toggleTheme()
	case "q":
		if m.dirty {
			m.confirmQuit = true
			m.notice = "Unsaved changes — save? (y save · n discard · Esc cancel)"
			return m, nil
		}
		return m, m.quitCmd()
	}
	return m, nil
}

func (m Model) updateRawKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	key := msg.String()

	// Inline Find mode
	if m.findOpen {
		switch key {
		case "esc":
			m.findOpen = false
			return m, nil
		case "enter", "ctrl+g":
			if len(m.findHits) > 0 {
				m.findIdx = (m.findIdx + 1) % len(m.findHits)
				m.jumpToFindHit()
			}
			return m, nil
		case "shift+enter":
			if len(m.findHits) > 0 {
				m.findIdx = (m.findIdx - 1 + len(m.findHits)) % len(m.findHits)
				m.jumpToFindHit()
			}
			return m, nil
		case "backspace":
			rs := []rune(m.findQuery)
			if len(rs) > 0 {
				m.findQuery = string(rs[:len(rs)-1])
				m.findIdx = 0
				m.recomputeFind()
				m.jumpToFindHit()
			}
			return m, nil
		default:
			if !msg.Alt && (msg.Type == tea.KeyRunes || msg.Type == tea.KeySpace) {
				txt := string(msg.Runes)
				if msg.Type == tea.KeySpace {
					txt = " "
				}
				if !msg.Paste && m.consumeLeakedMouseFragment(txt) {
					return m, nil
				}
				txt = sanitizeInsertedText(txt, false)
				if txt != "" {
					m.findQuery += txt
					m.findIdx = 0
					m.recomputeFind()
					m.jumpToFindHit()
				}
			}
			return m, nil
		}
	}

	m.notice = ""
	m.noticeErr = false

	// Global Raw shortcuts
	switch key {
	case "ctrl+f":
		m.findOpen = true
		m.compOpen = false
		m.peekOpen = false
		m.recomputeFind()
		return m, nil
	case "f12", "ctrl+b", "alt+p":
		m.togglePeek()
		return m, nil
	case "ctrl+ ":
		m.peekOpen = false
		m.refreshCompletions(true)
		return m, nil
	case "ctrl+c":
		clip := m.lines[m.row]
		if m.hasSel {
			clip = m.selectedText()
		}
		if clip != "" {
			m.copyOSC52(clip)
			m.notice = "Copied to clipboard"
		}
		return m, nil
	case "ctrl+x":
		if m.readOnly {
			m.notice = "Read-only Space"
			m.noticeErr = true
			return m, nil
		}
		clip := m.lines[m.row]
		if m.hasSel {
			clip = m.selectedText()
		}
		m.copyOSC52(clip)
		m.pushUndo()
		if m.hasSel {
			m.deleteSelectionInner()
		} else {
			m.deleteEntireLineInner()
		}
		m.dirty = true
		m.reparse()
		m.ensureCursorVisible()
		m.notice = "Cut to clipboard"
		return m, nil
	case "ctrl+z":
		m.compOpen = false
		m.popUndo()
		return m, nil
	case "ctrl+y":
		m.compOpen = false
		m.popRedo()
		return m, nil
	case "ctrl+d":
		m.compOpen = false
		m.duplicateLine()
		return m, nil
	case "ctrl+/", "ctrl+_":
		m.compOpen = false
		m.toggleComment()
		return m, nil
	case "esc":
		if m.peekOpen {
			m.peekOpen = false
			m.peekPassage = nil
			return m, nil
		}
		if m.compOpen {
			m.compOpen = false
			m.maybeFlushPendingRemote()
			return m, nil
		}
		if m.hasSel {
			m.hasSel = false
			return m, nil
		}
		return m, nil
	}

	// IntelliSense navigation while open (arrows + PgUp/PgDn scroll; Tab & Enter accept!)
	if m.compOpen {
		switch key {
		case "down":
			if len(m.compItems) > 0 {
				m.compIdx = (m.compIdx + 1) % len(m.compItems)
				m.ensureCompVisible()
			}
			return m, nil
		case "up":
			if len(m.compItems) > 0 {
				m.compIdx = (m.compIdx - 1 + len(m.compItems)) % len(m.compItems)
				m.ensureCompVisible()
			}
			return m, nil
		case "pgdown":
			if len(m.compItems) > 0 {
				m.compIdx = minInt(len(m.compItems)-1, m.compIdx+compVisibleRows)
				m.ensureCompVisible()
			}
			return m, nil
		case "pgup":
			if len(m.compItems) > 0 {
				m.compIdx = maxInt(0, m.compIdx-compVisibleRows)
				m.ensureCompVisible()
			}
			return m, nil
		case "tab", "enter":
			m.acceptCompletion()
			m.maybeFlushPendingRemote()
			return m, nil
		}
	}

	// Move line up/down
	if key == "alt+up" {
		m.compOpen = false
		m.moveLine(-1)
		return m, nil
	}
	if key == "alt+down" {
		m.compOpen = false
		m.moveLine(1)
		return m, nil
	}

	// Navigation & Selection
	switch key {
	case "up", "shift+up":
		m.peekOpen = false
		shift := key == "shift+up"
		_, _, textW, _, _ := m.layoutMetrics()
		vrows := m.visualRows(textW)
		vi := findCaretVisRow(vrows, m.row, m.col)
		if vi > 0 {
			curVR := vrows[vi]
			prevVR := vrows[vi-1]
			colVis := curVR.hang + displayColsRunes([]rune(m.lines[curVR.docLine]), curVR.runeStart, m.col)
			relVis := maxInt(0, colVis-prevVR.hang)
			targetCol := runeAtDisplayCol([]rune(m.lines[prevVR.docLine]), prevVR.runeStart, prevVR.runeEnd, relVis)
			m.moveCaretTo(prevVR.docLine, targetCol, shift)
		}
	case "down", "shift+down":
		m.peekOpen = false
		shift := key == "shift+down"
		_, _, textW, _, _ := m.layoutMetrics()
		vrows := m.visualRows(textW)
		vi := findCaretVisRow(vrows, m.row, m.col)
		if vi+1 < len(vrows) {
			curVR := vrows[vi]
			nextVR := vrows[vi+1]
			colVis := curVR.hang + displayColsRunes([]rune(m.lines[curVR.docLine]), curVR.runeStart, m.col)
			relVis := maxInt(0, colVis-nextVR.hang)
			targetCol := runeAtDisplayCol([]rune(m.lines[nextVR.docLine]), nextVR.runeStart, nextVR.runeEnd, relVis)
			m.moveCaretTo(nextVR.docLine, targetCol, shift)
		}
	case "ctrl+up", "ctrl+shift+up":
		m.compOpen = false
		m.jumpBlock(-1, key == "ctrl+shift+up")
	case "ctrl+down", "ctrl+shift+down":
		m.compOpen = false
		m.jumpBlock(1, key == "ctrl+shift+down")
	case "left", "shift+left":
		shift := key == "shift+left"
		if m.col > 0 {
			m.moveCaretTo(m.row, m.col-1, shift)
		} else if m.row > 0 {
			nr := m.row - 1
			m.moveCaretTo(nr, len([]rune(m.lines[nr])), shift)
		}
		if m.compOpen {
			m.refreshCompletions(false)
		}
	case "right", "shift+right":
		shift := key == "shift+right"
		n := len([]rune(m.lines[m.row]))
		if m.col < n {
			m.moveCaretTo(m.row, m.col+1, shift)
		} else if m.row+1 < len(m.lines) {
			m.moveCaretTo(m.row+1, 0, shift)
		}
		if m.compOpen {
			m.refreshCompletions(false)
		}
	case "alt+left", "ctrl+left", "alt+b", "alt+shift+left", "ctrl+shift+left":
		shift := strings.Contains(key, "shift")
		if m.col > 0 {
			m.moveCaretTo(m.row, wordLeftRune(m.lines[m.row], m.col), shift)
		} else if m.row > 0 {
			nr := m.row - 1
			m.moveCaretTo(nr, len([]rune(m.lines[nr])), shift)
		}
		if m.compOpen {
			m.refreshCompletions(false)
		}
	case "alt+right", "ctrl+right", "alt+f", "alt+shift+right", "ctrl+shift+right":
		shift := strings.Contains(key, "shift")
		n := len([]rune(m.lines[m.row]))
		if m.col < n {
			m.moveCaretTo(m.row, wordRightRune(m.lines[m.row], m.col), shift)
		} else if m.row+1 < len(m.lines) {
			m.moveCaretTo(m.row+1, 0, shift)
		}
		if m.compOpen {
			m.refreshCompletions(false)
		}
	case "home", "ctrl+a", "shift+home":
		m.compOpen = false
		m.moveCaretTo(m.row, smartLineStartRune(m.lines[m.row], m.col), key == "shift+home")
	case "end", "ctrl+e", "shift+end":
		m.compOpen = false
		m.moveCaretTo(m.row, len([]rune(m.lines[m.row])), key == "shift+end")
	case "ctrl+home", "alt+<":
		m.compOpen = false
		m.moveCaretTo(0, 0, false)
	case "ctrl+end", "alt+>":
		m.compOpen = false
		last := len(m.lines) - 1
		m.moveCaretTo(last, len([]rune(m.lines[last])), false)
	case "pgup", "shift+pgup":
		m.compOpen = false
		_, _, _, _, bh := m.layoutMetrics()
		m.moveCaretTo(maxInt(0, m.row-maxInt(1, bh-2)), m.col, key == "shift+pgup")
	case "pgdown", "shift+pgdown":
		m.compOpen = false
		_, _, _, _, bh := m.layoutMetrics()
		m.moveCaretTo(minInt(len(m.lines)-1, m.row+maxInt(1, bh-2)), m.col, key == "shift+pgdown")
	case "enter":
		m.peekOpen = false
		m.compOpen = false
		m.insertNewline()
	case "backspace":
		m.peekOpen = false
		m.deleteBackward()
		m.refreshCompletions(false)
	case "alt+backspace", "ctrl+w":
		m.peekOpen = false
		m.deleteWordBack()
		m.refreshCompletions(false)
	case "ctrl+u":
		// macOS Cmd+Backspace & Ctrl+U: delete to line start, then delete empty line upward when held!
		m.peekOpen = false
		m.killToStartOrJoin()
		m.refreshCompletions(false)
	case "ctrl+k":
		m.compOpen = false
		m.killToEnd()
	case "delete":
		m.peekOpen = false
		m.deleteForward()
		m.refreshCompletions(false)
	case "tab":
		m.insertText("  ")
	case "shift+tab":
		m.unindentLine()
	default:
		// Never insert Alt-modified runes (e.g. split escape `alt+[`) or leaked SGR mouse sequences!
		if !msg.Alt && (msg.Type == tea.KeyRunes || msg.Type == tea.KeySpace) {
			txt := string(msg.Runes)
			if msg.Type == tea.KeySpace {
				txt = " "
			}
			if !msg.Paste && m.consumeLeakedMouseFragment(txt) {
				return m, nil
			}
			txt = sanitizeInsertedText(txt, msg.Paste)
			if txt != "" {
				m.peekOpen = false
				m.insertText(txt)
				m.refreshCompletions(false)
			}
		}
	}
	m.maybeFlushPendingRemote()
	return m, nil
}

var (
	// Matches full or split SGR 1006 mouse sequences (`[<65;61;20M`, `<65;61;20M`, chains thereof).
	sgrMouseTokenRe = regexp.MustCompile(`(?:\x1b)?\[?<(\d+);(\d+);(\d+)([Mm])`)
	sgrMouseOnlyRe  = regexp.MustCompile(`^(?:(?:\x1b)?\[?<\d+;\d+;\d+[Mm])+$`)
	sgrInDocRe      = regexp.MustCompile(`(?:\x1b\[<|\[<\d+;\d+;\d+[Mm])`)
)

func containsMouseEscapeGarbage(s string) bool {
	return sgrInDocRe.MatchString(s)
}

func (m *Model) consumeLeakedMouseFragment(txt string) bool {
	if txt == "" {
		return false
	}
	if strings.ContainsRune(txt, '\x1b') {
		return true
	}
	if !sgrMouseOnlyRe.MatchString(txt) {
		return false
	}
	matches := sgrMouseTokenRe.FindAllStringSubmatch(txt, -1)
	for _, sm := range matches {
		if len(sm) < 5 {
			continue
		}
		btn, err := strconv.Atoi(sm[1])
		if err != nil {
			continue
		}
		switch btn &^ 0x1c { // ignore Shift/Alt/Ctrl modifier bits
		case 64:
			m.scrollViewport(-3)
		case 65:
			m.scrollViewport(3)
		}
	}
	return true
}

func sanitizeInsertedText(txt string, allowNewlines bool) string {
	var b strings.Builder
	b.Grow(len(txt))
	for _, r := range txt {
		if r == '\r' || r == '\n' {
			if allowNewlines {
				b.WriteRune(r)
			}
			continue
		}
		if r == '\t' || (r >= 0x20 && r != 0x7f) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// --- Text Mutations ---

func (m *Model) guardWritable() bool {
	if m.readOnly {
		m.notice = "Read-only Space"
		m.noticeErr = true
		return false
	}
	return true
}

func (m *Model) insertText(txt string) {
	txt = sanitizeInsertedText(txt, true)
	if txt == "" || !m.guardWritable() {
		return
	}
	m.pushUndo()
	m.deleteSelectionInner()
	txt = strings.ReplaceAll(strings.ReplaceAll(txt, "\r\n", "\n"), "\r", "\n")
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

func maybeAutoStampDate(line, today string) string {
	tr := strings.TrimSpace(line)
	if tr == "" || today == "" || strings.Contains(tr, "date 20") || strings.Contains(tr, "date 19") {
		return line
	}
	if !strings.HasPrefix(tr, "mark ") && !strings.HasPrefix(tr, "note ") &&
		!strings.HasPrefix(tr, "xref ") && !strings.HasPrefix(tr, "read ") {
		return line
	}
	probe := leaf.Parse("v11n eng\nby human:x\n@GEN.1.1\n" + line + "\n")
	for _, d := range probe.Diagnostics {
		if d.Severity == "error" {
			return line
		}
	}
	trimmedRight := strings.TrimRight(line, " \t")
	if strings.HasSuffix(trimmedRight, "]") && !strings.HasSuffix(trimmedRight, "]]") {
		return trimmedRight[:len(trimmedRight)-1] + ", date " + today + "]"
	}
	return trimmedRight + " [date " + today + "]"
}

func (m *Model) insertNewline() {
	if !m.guardWritable() {
		return
	}
	m.pushUndo()
	m.deleteSelectionInner()
	runes := []rune(m.lines[m.row])
	before := string(runes[:m.col])
	after := string(runes[m.col:])

	stampedBefore := before
	if strings.TrimSpace(after) == "" {
		stampedBefore = maybeAutoStampDate(before, m.today)
	}

	indent := leadingSpaces(before)
	trimmed := strings.TrimSpace(before)
	if trimmed == "" && strings.TrimSpace(after) == "" {
		// Pressing Enter on an empty indented line cleanly exits the block to col 0
		stampedBefore = ""
		indent = ""
	} else if strings.HasPrefix(trimmed, "@") || strings.HasSuffix(trimmed, ":") ||
		strings.HasPrefix(trimmed, "chain ") || strings.HasPrefix(trimmed, "rule ") {
		indent += "  "
	}

	newLines := make([]string, 0, len(m.lines)+1)
	newLines = append(newLines, m.lines[:m.row]...)
	newLines = append(newLines, stampedBefore)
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
	if !m.guardWritable() {
		return
	}
	if m.hasSel {
		m.pushUndo()
		m.deleteSelectionInner()
		m.dirty = true
		m.reparse()
		m.ensureCursorVisible()
		return
	}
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
	if !m.guardWritable() {
		return
	}
	if m.hasSel {
		m.pushUndo()
		m.deleteSelectionInner()
		m.dirty = true
		m.reparse()
		m.ensureCursorVisible()
		return
	}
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

func (m *Model) deleteEntireLineInner() {
	if len(m.lines) > 1 {
		m.lines = append(m.lines[:m.row], m.lines[m.row+1:]...)
		m.clampCursor()
	} else {
		m.lines[0] = ""
		m.col = 0
	}
}

func (m *Model) unindentLine() {
	if !m.guardWritable() {
		return
	}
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
	if !m.guardWritable() {
		return
	}
	runes := []rune(m.lines[m.row])
	if m.col >= len(runes) {
		m.deleteForward()
		return
	}
	m.pushUndo()
	m.lines[m.row] = string(runes[:m.col])
	m.dirty = true
	m.reparse()
}

func (m *Model) killToStartOrJoin() {
	if !m.guardWritable() {
		return
	}
	if m.hasSel {
		m.deleteBackward()
		return
	}
	if m.col == 0 {
		if m.row > 0 {
			m.deleteBackward()
		} else if len(m.lines) > 1 && m.lines[0] == "" {
			m.deleteForward()
		}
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
	if !m.guardWritable() {
		return
	}
	if m.hasSel || m.col == 0 {
		m.deleteBackward()
		return
	}
	m.pushUndo()
	runes := []rune(m.lines[m.row])
	target := wordLeftRune(m.lines[m.row], m.col)
	m.lines[m.row] = string(runes[:target]) + string(runes[m.col:])
	m.col = target
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) moveLine(delta int) {
	if !m.guardWritable() {
		return
	}
	other := m.row + delta
	if other < 0 || other >= len(m.lines) {
		return
	}
	m.pushUndo()
	m.lines[m.row], m.lines[other] = m.lines[other], m.lines[m.row]
	m.row = other
	m.hasSel = false
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) duplicateLine() {
	if !m.guardWritable() {
		return
	}
	m.pushUndo()
	next := make([]string, 0, len(m.lines)+1)
	next = append(next, m.lines[:m.row+1]...)
	next = append(next, m.lines[m.row])
	next = append(next, m.lines[m.row+1:]...)
	m.lines = next
	m.row++
	m.hasSel = false
	m.dirty = true
	m.reparse()
	m.ensureCursorVisible()
}

func (m *Model) toggleComment() {
	if !m.guardWritable() {
		return
	}
	m.pushUndo()
	ln := m.lines[m.row]
	ws := leadingSpaces(ln)
	rest := ln[len(ws):]
	if strings.HasPrefix(rest, "# ") {
		m.lines[m.row] = ws + rest[2:]
		if m.col >= len(ws)+2 {
			m.col -= 2
		}
	} else if strings.HasPrefix(rest, "#") {
		m.lines[m.row] = ws + rest[1:]
		if m.col >= len(ws)+1 {
			m.col--
		}
	} else {
		m.lines[m.row] = ws + "# " + rest
		if m.col >= len(ws) {
			m.col += 2
		}
	}
	m.dirty = true
	m.reparse()
}

func (m *Model) jumpBlock(delta int, shift bool) {
	if delta < 0 {
		if m.row == 0 {
			m.moveCaretTo(0, 0, shift)
			return
		}
		r := m.row - 1
		for r > 0 && strings.TrimSpace(m.lines[r]) == "" {
			r--
		}
		for r > 0 {
			if strings.HasPrefix(strings.TrimSpace(m.lines[r]), "@") || strings.TrimSpace(m.lines[r-1]) == "" {
				break
			}
			r--
		}
		m.moveCaretTo(r, 0, shift)
		return
	}
	last := len(m.lines) - 1
	if m.row >= last {
		m.moveCaretTo(last, len([]rune(m.lines[last])), shift)
		return
	}
	r := m.row + 1
	for r < last && strings.TrimSpace(m.lines[r]) != "" && !strings.HasPrefix(strings.TrimSpace(m.lines[r]), "@") {
		r++
	}
	for r < last && strings.TrimSpace(m.lines[r]) == "" {
		r++
	}
	m.moveCaretTo(r, 0, shift)
}

func isWordRune(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
		r == '_' || r == '-' || r == '.' || r == '@' || r == '#'
}

func wordLeftRune(s string, pos int) int {
	rs := []rune(s)
	i := minInt(pos, len(rs))
	for i > 0 && !isWordRune(rs[i-1]) {
		i--
	}
	for i > 0 && isWordRune(rs[i-1]) {
		i--
	}
	return i
}

func wordRightRune(s string, pos int) int {
	rs := []rune(s)
	i := minInt(pos, len(rs))
	for i < len(rs) && isWordRune(rs[i]) {
		i++
	}
	for i < len(rs) && !isWordRune(rs[i]) {
		i++
	}
	return i
}

func smartLineStartRune(s string, cur int) int {
	rs := []rune(s)
	ws := 0
	for ws < len(rs) && (rs[ws] == ' ' || rs[ws] == '\t') {
		ws++
	}
	if cur == ws || ws == len(rs) {
		return 0
	}
	return ws
}

// --- Rendering (DESIGN.md Matte Sumi Ink & Paper) ---

func (m Model) View() string {
	totalW := maxInt(24, m.width)
	leftM, gutterW, textW, bodyTop, bodyH := m.layoutMetrics()
	stageW := gutterW + textW + 1
	barX := maxInt(2, leftM)
	barRight := minInt(totalW-2, leftM+stageW)
	if barRight <= barX {
		barX = 1
		barRight = totalW - 1
	}
	barSpan := maxInt(10, barRight-barX)

	barStyle := lipgloss.NewStyle().Background(m.syn.barBg)
	canvasStyle := lipgloss.NewStyle().Background(m.syn.bg)
	hairStyle := lipgloss.NewStyle().Foreground(m.syn.hairlineFg).Background(m.syn.bg)

	// 1. Top bar
	topLeft := ""
	topRight := ""
	if m.findOpen {
		cnt := ""
		if len(m.findHits) > 0 {
			cnt = fmt.Sprintf("  %d/%d", m.findIdx+1, len(m.findHits))
		} else if m.findQuery != "" {
			cnt = "  0 matches"
		}
		topLeft = m.syn.anchor.Background(m.syn.barBg).Render("Find: ") +
			m.syn.text.Background(m.syn.barBg).Render(m.findQuery) +
			m.syn.muted.Background(m.syn.barBg).Render(cnt)
		topRight = m.syn.faint.Background(m.syn.barBg).Render("Enter next  Esc close")
	} else {
		title := m.syn.text.Bold(true).Background(m.syn.barBg).Render(m.label)
		if m.dirty {
			title += m.syn.anchor.Background(m.syn.barBg).Render(" •")
		}
		if m.mode == modePretty {
			title += m.syn.ok.Background(m.syn.barBg).Render("  PRETTY")
		} else if m.readOnly {
			title += m.syn.muted.Background(m.syn.barBg).Render("  read-only")
		}
		if m.doc != nil {
			title += m.syn.muted.Background(m.syn.barBg).Render(fmt.Sprintf("  ·  %d artifacts", len(m.doc.Artifacts)))
		}
		if m.errorCount > 0 {
			eLbl := "1 error"
			if m.errorCount > 1 {
				eLbl = fmt.Sprintf("%d errors", m.errorCount)
			}
			title += m.syn.anchor.Background(m.syn.barBg).Render("  ·  " + eLbl)
		}
		topLeft = title
		lw := lipgloss.Width(topLeft)
		var hints []string
		if m.mode == modePretty {
			hints = []string{
				"^P raw  ^T theme  ^S save  q quit",
				"^P raw  ^S save  q quit",
				"q quit",
			}
		} else {
			if len(m.spaces) > 0 {
				hints = append(hints, "^O spaces  ^F find  F12 peek  ^T theme  ^S save  ^Q quit")
				hints = append(hints, "^O spaces  ^F find  ^T theme  ^S save  ^Q quit")
			}
			hints = append(hints,
				"^F find  F12 peek  ^T theme  ^L fmt  ^S save  ^Q quit",
				"^F find  ^T theme  ^S save  ^Q quit",
				"^T theme  ^S save  ^Q quit",
				"^S save  ^Q quit",
			)
		}
		for _, h := range hints {
			if lw+len(h)+2 <= barSpan {
				topRight = m.syn.faint.Background(m.syn.barBg).Render(h)
				break
			}
		}
	}
	topBar := renderBarLine(topLeft, topRight, barX, barSpan, totalW, barStyle)

	// 2. Body lines
	bodyRows := make([]string, bodyH)
	caretScreenCol := leftM + gutterW
	caretScreenRow := 0
	tokenScreenCol := leftM + gutterW

	if m.mode == modePretty {
		for i := 0; i < bodyH; i++ {
			idx := m.prettyTop + i
			txt := ""
			if idx >= 0 && idx < len(m.prettyLines) {
				txt = strings.Repeat(" ", leftM) + m.prettyLines[idx]
			}
			bodyRows[i] = padLineBg(txt, totalW, canvasStyle)
		}
	} else {
		var vrows []visRow
		if m.vrowsW == textW && m.vrowsGen == m.bufGen && len(m.vrowsCache) > 0 {
			vrows = m.vrowsCache
		} else {
			vrows = m.buildVisualRows(textW)
		}
		cvis := findCaretVisRow(vrows, m.row, m.col)
		numW := gutterW - 5

		bgRGB := parseHexColor(m.syn.bg)
		actBgRGB := parseHexColor(m.syn.activeBg)
		faintRGB := parseHexColor(m.syn.faint.GetForeground())
		anchorRGB := parseHexColor(m.syn.anchor.GetForeground())
		strongsRGB := parseHexColor(m.syn.strongs.GetForeground())
		gutterRGB := parseHexColor(m.syn.gutterRuleFg)
		gutterActRGB := parseHexColor(m.syn.gutterRuleActFg)
		hairRGB := parseHexColor(m.syn.hairlineFg)

		emptyRow := buildEmptyBodyRow(leftM, gutterW, totalW, bgRGB, hairRGB)

		for sy := 0; sy < bodyH; sy++ {
			vi := m.topVis + sy
			if vi < 0 || vi >= len(vrows) {
				bodyRows[sy] = emptyRow
				continue
			}
			vr := vrows[vi]
			isActive := vr.docLine == m.row
			rowBg := m.syn.bg
			rowBgRGB := bgRGB
			if isActive {
				rowBg = m.syn.activeBg
				rowBgRGB = actBgRGB
			}

			var lb strings.Builder
			lb.Grow(totalW + 160)
			writeBgRGB(&lb, rowBgRGB)
			if leftM > 0 {
				lb.WriteString(strings.Repeat(" ", leftM))
			}
			if vr.isFirst {
				ln1 := vr.docLine + 1
				if d, ok := m.diagsByLine[ln1]; ok {
					if d.Severity == "error" {
						writeFgBoldRGB(&lb, anchorRGB, true)
						lb.WriteByte('!')
					} else {
						writeFgBoldRGB(&lb, strongsRGB, false)
						lb.WriteString("·")
					}
				} else {
					lb.WriteByte(' ')
				}
				lb.WriteByte(' ')
				numStr := fmt.Sprintf("%*d", numW, ln1)
				if isActive {
					writeFgBoldRGB(&lb, anchorRGB, true)
				} else {
					writeFgBoldRGB(&lb, faintRGB, false)
				}
				lb.WriteString(numStr)
				lb.WriteByte(' ')
			} else {
				lb.WriteString(strings.Repeat(" ", gutterW-2))
			}
			if isActive {
				writeFgBoldRGB(&lb, gutterActRGB, false)
			} else {
				writeFgBoldRGB(&lb, gutterRGB, false)
			}
			lb.WriteString("│ ")
			if vr.hang > 0 {
				lb.WriteString(strings.Repeat(" ", vr.hang))
			}

			cursorAt := -1
			if vi == cvis {
				cursorAt = m.col
				rs := []rune(m.lines[vr.docLine])
				caretScreenCol = leftM + gutterW + vr.hang + displayColsRunes(rs, vr.runeStart, m.col)
				caretScreenRow = sy
				if m.compPrefixStart >= vr.runeStart {
					tokenScreenCol = leftM + gutterW + vr.hang + displayColsRunes(rs, vr.runeStart, m.compPrefixStart)
				} else {
					tokenScreenCol = leftM + gutterW + vr.hang
				}
			}
			inNote := vr.docLine < len(m.noteBodies) && m.noteBodies[vr.docLine]
			segText, segCols := m.renderSegment(vr, inNote, rowBg, cursorAt)
			lb.WriteString(segText)

			visW := leftM + gutterW + vr.hang + segCols
			if visW < totalW {
				lb.WriteString("\x1b[0m")
				writeBgRGB(&lb, rowBgRGB)
				lb.WriteString(strings.Repeat(" ", totalW-visW))
			}
			lb.WriteString("\x1b[0m")
			bodyRows[sy] = lb.String()
		}

		// Overlay floating cards cleanly onto bodyRows
		if m.spacesOpen && len(m.spaces) > 0 {
			m.overlaySpacesCard(bodyRows, totalW, bodyH)
		} else if m.peekOpen && m.peekPassage != nil {
			m.overlayPeekCard(bodyRows, totalW, bodyH, caretScreenCol, caretScreenRow)
		} else if m.compOpen && len(m.compItems) > 0 {
			m.overlayCompleteCard(bodyRows, totalW, bodyH, tokenScreenCol, caretScreenRow)
		}
	}

	// 3. Bottom status bar (always reserve space for right cursor position so long diagnostics never clip it!)
	pos := fmt.Sprintf("L%d:%d", m.row+1, m.col+1)
	if m.mode == modePretty {
		pos = fmt.Sprintf("%d/%d", minInt(m.prettyTop+1, maxInt(1, len(m.prettyLines))), maxInt(1, len(m.prettyLines)))
	}
	maxStatusLeft := maxInt(8, barSpan-len(pos)-2)
	statusLeft := ""
	if m.notice != "" {
		txt := truncateStr(m.notice, maxStatusLeft)
		if m.noticeErr {
			statusLeft = m.syn.anchor.Background(m.syn.barBg).Render(txt)
		} else {
			statusLeft = m.syn.ok.Background(m.syn.barBg).Render(txt)
		}
	} else if m.mode == modeRaw {
		if d, ok := m.diagsByLine[m.row+1]; ok {
			tag := m.syn.strongs.Background(m.syn.barBg).Render(d.Code)
			if d.Severity == "error" {
				tag = m.syn.anchor.Background(m.syn.barBg).Render(d.Code)
			}
			msgBudget := maxInt(4, maxStatusLeft-len(d.Code)-1)
			statusLeft = tag + barStyle.Render(" ") + m.syn.muted.Background(m.syn.barBg).Render(truncateStr(d.Message, msgBudget))
		} else if m.errorCount > 0 || m.warnCount > 0 {
			txt := truncateStr(fmt.Sprintf("%d error(s), %d warning(s)", m.errorCount, m.warnCount), maxStatusLeft)
			statusLeft = m.syn.strongs.Background(m.syn.barBg).Render(txt)
		} else {
			meta := "v11n eng · valid"
			if m.sshTag != "" && m.sshTag != "live" {
				meta += " · " + m.sshTag
			}
			var liveBadge string
			var liveBadgeW int
			switch {
			case m.pendingRemoteRaw != "":
				txt := " · ↓ update queued"
				liveBadge = m.syn.strongs.Background(m.syn.barBg).Render(txt)
				liveBadgeW = len([]rune(txt))
			case m.syncStatus == "Live":
				txt := " · ● Live"
				liveBadge = m.syn.ok.Background(m.syn.barBg).Render(txt)
				liveBadgeW = len([]rune(txt))
			case m.syncStatus == "Reconnecting" || m.syncStatus == "Connecting":
				txt := " · ○ " + m.syncStatus
				liveBadge = m.syn.muted.Background(m.syn.barBg).Render(txt)
				liveBadgeW = len([]rune(txt))
			case m.syncStatus == "Unauthorized":
				txt := " · ! session expired"
				liveBadge = m.syn.anchor.Background(m.syn.barBg).Render(txt)
				liveBadgeW = len([]rune(txt))
			case m.syncStatus == "Local":
				txt := " · Local"
				liveBadge = m.syn.faint.Background(m.syn.barBg).Render(txt)
				liveBadgeW = len([]rune(txt))
			}
			if liveBadge != "" && maxStatusLeft > liveBadgeW+8 {
				metaBudget := maxStatusLeft - liveBadgeW
				statusLeft = m.syn.faint.Background(m.syn.barBg).Render(truncateStr(meta, metaBudget)) + liveBadge
			} else {
				statusLeft = m.syn.faint.Background(m.syn.barBg).Render(truncateStr(meta, maxStatusLeft))
			}
		}
	}
	footBar := renderBarLine(statusLeft, m.syn.faint.Background(m.syn.barBg).Render(pos), barX, barSpan, totalW, barStyle)

	var out strings.Builder
	out.WriteString(topBar)
	out.WriteByte('\n')
	if bodyTop == 2 {
		out.WriteString(hairStyle.Render(strings.Repeat("─", totalW)))
		out.WriteByte('\n')
	}
	for _, r := range bodyRows {
		out.WriteString(r)
		out.WriteByte('\n')
	}
	if bodyTop == 2 {
		out.WriteString(hairStyle.Render(strings.Repeat("─", totalW)))
		out.WriteByte('\n')
	}
	out.WriteString(footBar)
	return out.String()
}

type rgbColor struct {
	r, g, b uint8
	valid   bool
}

type cellAttr struct {
	fg        rgbColor
	bg        rgbColor
	bold      bool
	italic    bool
	underline bool
}

func parseHexColor(tc lipgloss.TerminalColor) rgbColor {
	c, ok := tc.(lipgloss.Color)
	if !ok {
		return rgbColor{}
	}
	s := strings.TrimPrefix(string(c), "#")
	if len(s) != 6 {
		return rgbColor{}
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return rgbColor{}
	}
	return rgbColor{
		r:     uint8(v >> 16),
		g:     uint8((v >> 8) & 0xff),
		b:     uint8(v & 0xff),
		valid: true,
	}
}

func writeBgRGB(b *strings.Builder, c rgbColor) {
	if !c.valid {
		return
	}
	b.WriteString("\x1b[48;2;")
	b.WriteString(strconv.Itoa(int(c.r)))
	b.WriteByte(';')
	b.WriteString(strconv.Itoa(int(c.g)))
	b.WriteByte(';')
	b.WriteString(strconv.Itoa(int(c.b)))
	b.WriteByte('m')
}

func writeFgBoldRGB(b *strings.Builder, c rgbColor, bold bool) {
	b.WriteString("\x1b[")
	if bold {
		b.WriteString("1;")
	} else {
		b.WriteString("22;")
	}
	if c.valid {
		b.WriteString("38;2;")
		b.WriteString(strconv.Itoa(int(c.r)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(c.g)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(c.b)))
	}
	b.WriteByte('m')
}

func writeCellAttr(b *strings.Builder, a cellAttr) {
	b.WriteString("\x1b[0")
	if a.bold {
		b.WriteString(";1")
	}
	if a.italic {
		b.WriteString(";3")
	}
	if a.underline {
		b.WriteString(";4")
	}
	if a.fg.valid {
		b.WriteString(";38;2;")
		b.WriteString(strconv.Itoa(int(a.fg.r)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(a.fg.g)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(a.fg.b)))
	}
	if a.bg.valid {
		b.WriteString(";48;2;")
		b.WriteString(strconv.Itoa(int(a.bg.r)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(a.bg.g)))
		b.WriteByte(';')
		b.WriteString(strconv.Itoa(int(a.bg.b)))
	}
	b.WriteByte('m')
}

func buildEmptyBodyRow(leftM, gutterW, totalW int, bgRGB, hairRGB rgbColor) string {
	var lb strings.Builder
	lb.Grow(totalW + 48)
	writeBgRGB(&lb, bgRGB)
	padL := maxInt(0, leftM+gutterW-2)
	if padL > 0 {
		lb.WriteString(strings.Repeat(" ", padL))
	}
	writeFgBoldRGB(&lb, hairRGB, false)
	lb.WriteString("│")
	padR := maxInt(0, totalW-padL-1)
	if padR > 0 {
		lb.WriteString(strings.Repeat(" ", padR))
	}
	lb.WriteString("\x1b[0m")
	return lb.String()
}

// renderSegment emits run-length-coalesced 24-bit ANSI SGR spans for one visual
// row segment and returns both the rendered string and its exact display width.
func (m *Model) renderSegment(vr visRow, inNote bool, rowBg lipgloss.Color, cursorCol int) (string, int) {
	line := m.lines[vr.docLine]
	toks := tokenizeLeafLineCtx(line, inNote, m.syn)
	type cell struct {
		r    rune
		attr cellAttr
	}
	rowBgRGB := parseHexColor(rowBg)
	cells := make([]cell, 0, len(line))
	for _, tk := range toks {
		bg := rowBgRGB
		if tk.hasBg {
			bg = parseHexColor(tk.style.GetBackground())
		}
		attr := cellAttr{
			fg:        parseHexColor(tk.style.GetForeground()),
			bg:        bg,
			bold:      tk.style.GetBold(),
			italic:    tk.style.GetItalic(),
			underline: tk.style.GetUnderline(),
		}
		for _, r := range tk.text {
			cells = append(cells, cell{r: r, attr: attr})
		}
	}

	curAttr := cellAttr{
		fg: parseHexColor(m.syn.cursorFg),
		bg: parseHexColor(m.syn.cursorBg),
	}
	selBgRGB := parseHexColor(m.syn.selBg)
	matchAttr := cellAttr{
		fg: parseHexColor(m.syn.text.GetForeground()),
		bg: parseHexColor(m.syn.matchBg),
	}
	actMatchAttr := cellAttr{
		fg:   parseHexColor(m.syn.activeMatchFg),
		bg:   parseHexColor(m.syn.activeMatchBg),
		bold: true,
	}

	var b strings.Builder
	var lastAttr cellAttr
	hasAttr := false
	cols := 0

	emit := func(attr cellAttr, text string, w int) {
		if !hasAttr || attr != lastAttr {
			writeCellAttr(&b, attr)
			lastAttr = attr
			hasAttr = true
		}
		b.WriteString(text)
		cols += w
	}

	for rIdx := vr.runeStart; rIdx < vr.runeEnd && rIdx < len(cells); rIdx++ {
		c := cells[rIdx]
		ch := string(c.r)
		w := runeDisplayWidth(c.r)
		if c.r == '\t' {
			ch = "  "
		}
		attr := c.attr
		if rIdx == cursorCol {
			attr = curAttr
		} else if fm := m.findMatchKind(vr.docLine, rIdx); fm == 2 {
			attr = actMatchAttr
		} else if fm == 1 {
			attr = matchAttr
		} else if m.isRuneSelected(vr.docLine, rIdx) {
			attr.bg = selBgRGB
		}
		emit(attr, ch, w)
	}
	if cursorCol == vr.runeEnd {
		emit(curAttr, " ", 1)
	}
	return b.String(), cols
}

func (m *Model) overlayCompleteCard(rows []string, totalW, bodyH, anchorCol, caretRow int) {
	if totalW < 40 || bodyH < 6 {
		return
	}
	m.ensureCompVisible()
	total := len(m.compItems)
	isSearch := m.compSearchQuery != ""
	win := m.compWindowSize()
	itemN := minInt(total, win)
	popW := minInt(62, totalW-4)
	if isSearch {
		// Wider search popover matching Web RAW `.intellisense-pop.is-search`
		popW = minInt(74, totalW-4)
	}

	bSt := lipgloss.NewStyle().Foreground(m.syn.cardBorderFg).Background(m.syn.popBg)
	popBg := lipgloss.NewStyle().Background(m.syn.popBg)
	selBg := lipgloss.NewStyle().Background(m.syn.popSelBg)
	barBg := lipgloss.NewStyle().Background(m.syn.barBg)

	// Top border with optional context title
	topInner := strings.Repeat("─", popW-2)
	if m.compTitle != "" && popW > 14 {
		hdr := " " + truncateStr(m.compTitle, popW-8) + " "
		rem := maxInt(0, popW-2-lipgloss.Width(hdr)-1)
		topInner = "─" + hdr + strings.Repeat("─", rem)
	}
	card := make([]string, 0, itemN*3+3)
	card = append(card, bSt.Render("╭"+topInner+"╮"))

	thumbRow := 0
	if total > itemN && itemN > 1 {
		thumbRow = (m.compTop * (itemN - 1)) / (total - itemN)
	}
	lblW := 22
	if popW < 56 {
		lblW = 16
	}
	detW := maxInt(8, popW-lblW-7)

	for ci := 0; ci < itemN; ci++ {
		idx := m.compTop + ci
		it := m.compItems[idx]
		isSel := idx == m.compIdx
		bg := m.syn.popBg
		bgSt := popBg
		ind := m.syn.faint.Background(bg).Render(" ")
		if isSel {
			bg = m.syn.popSelBg
			bgSt = selBg
			ind = m.syn.anchor.Background(bg).Render("▸")
		}
		rb := bSt.Render("│")
		if total > itemN && ci == thumbRow {
			rb = m.syn.anchor.Background(m.syn.popBg).Render("┃")
		}

		// Two-line stacked verse preview card for inline `v6-Det` Scripture search results (Web RAW & iOS parity!)
		if isSearch && it.Kind == "ref" {
			innerW := popW - 4
			humanRef := leaf.HumanRef(it.Label)
			refHead := m.syn.anchor.Bold(true).Background(bg).Render("§ " + it.Label)
			if humanRef != "" && humanRef != it.Label {
				refHead += bgSt.Render("  ") + m.syn.muted.Background(bg).Render(humanRef)
			}
			headPad := padRightVisible(refHead, maxInt(4, innerW-2), bgSt)
			card = append(card, bSt.Render("│")+bgSt.Render(" ")+ind+bgSt.Render(" ")+headPad+bgSt.Render(" ")+rb)

			if it.Detail != "" && it.Detail != humanRef {
				wrapped := wrapPlainText(it.Detail, maxInt(10, innerW-2))
				maxPrev := minInt(2, len(wrapped))
				for pi := 0; pi < maxPrev; pi++ {
					pLine := wrapped[pi]
					if pi == maxPrev-1 && len(wrapped) > maxPrev {
						pLine = truncateStr(pLine, maxInt(4, innerW-3)) + "…"
					}
					prevRend := padRightVisible(m.syn.text.Background(bg).Render(truncateStr(pLine, maxInt(4, innerW-2))), maxInt(4, innerW-2), bgSt)
					card = append(card, bSt.Render("│")+bgSt.Render("   ")+prevRend+bgSt.Render(" ")+bSt.Render("│"))
				}
			}
			continue
		}

		lblSt := m.syn.text
		if sw, ok := m.syn.swatches[strings.ToLower(it.StyleName)]; ok {
			lblSt = sw
		} else if it.Kind == "ref" || it.Kind == "tag" || it.Kind == "xref" || it.Kind == "section" {
			lblSt = m.syn.anchor
		} else if it.Kind == "meta" || it.Kind == "actor" || it.Kind == "plan" || it.Kind == "date" {
			lblSt = m.syn.ok
		} else if it.Kind == "quote" || it.Kind == "strongs" {
			lblSt = m.syn.strongs
		}
		if isSel {
			lblSt = lblSt.Bold(true)
		}
		lbl := padRightVisible(lblSt.Background(bg).Render(truncateStr(it.Label, lblW)), lblW, bgSt)
		det := padRightVisible(m.syn.muted.Background(bg).Render(truncateStr(it.Detail, detW)), detW, bgSt)
		card = append(card, bSt.Render("│")+bgSt.Render(" ")+ind+bgSt.Render(" ")+lbl+bgSt.Render(" ")+det+bgSt.Render(" ")+rb)
	}

	// Micro-footer with scroll count
	cntTag := fmt.Sprintf("%d/%d", m.compIdx+1, total)
	hintTxt := truncateStr("Tab / Enter accept · ↑↓ scroll · Esc", maxInt(8, popW-len(cntTag)-5))
	gap := maxInt(1, popW-4-lipgloss.Width(hintTxt)-len(cntTag))
	footLine := bSt.Render("│") +
		barBg.Render(" ") +
		m.syn.faint.Background(m.syn.barBg).Render(hintTxt) +
		barBg.Render(strings.Repeat(" ", gap)) +
		m.syn.muted.Background(m.syn.barBg).Render(cntTag) +
		barBg.Render(" ") +
		bSt.Render("│")
	card = append(card, footLine)
	card = append(card, bSt.Render("╰"+strings.Repeat("─", popW-2)+"╯"))

	popH := len(card)
	px := maxInt(1, anchorCol-4)
	if px+popW >= totalW {
		px = maxInt(1, totalW-popW-1)
	}
	py := caretRow + 1
	if py+popH > bodyH {
		if caretRow >= popH {
			py = caretRow - popH
		} else {
			py = 0
		}
	}

	stampCardOverlay(rows, card, px, py, popW, totalW, lipgloss.NewStyle().Background(m.syn.bg))
}

func (m *Model) overlayPeekCard(rows []string, totalW, bodyH, caretCol, caretRow int) {
	if totalW < 40 || bodyH < 6 || m.peekPassage == nil {
		return
	}
	cardW := minInt(64, totalW-4)
	innerW := cardW - 4
	var pLines []string
	maxShown := minInt(5, len(m.peekPassage.Verses))
	for i := 0; i < maxShown; i++ {
		v := m.peekPassage.Verses[i]
		wrapped := wrapPlainText(fmt.Sprintf("%d %s", v.Num, v.Text), innerW)
		for _, wl := range wrapped {
			if len(pLines) < 10 {
				pLines = append(pLines, wl)
			}
		}
	}
	if len(m.peekPassage.Verses) > maxShown {
		pLines = append(pLines, fmt.Sprintf("+ %d more verses", len(m.peekPassage.Verses)-maxShown))
	}
	cardH := len(pLines) + 3

	px := minInt(maxInt(1, caretCol), maxInt(1, totalW-cardW-1))
	py := caretRow + 1
	if py+cardH > bodyH {
		if caretRow >= cardH {
			py = caretRow - cardH
		} else {
			py = 0
		}
	}

	bg := m.syn.washiCardBg
	bgSt := lipgloss.NewStyle().Background(bg)
	refSt := lipgloss.NewStyle().Bold(true).Foreground(m.syn.washiCardRef).Background(bg)
	inkSt := lipgloss.NewStyle().Foreground(m.syn.washiCardInk).Background(bg)
	softSt := lipgloss.NewStyle().Foreground(m.syn.washiCardSoft).Background(bg)
	bSt := lipgloss.NewStyle().Foreground(m.syn.washiCardRef).Background(bg)

	card := make([]string, 0, cardH)
	card = append(card, bSt.Render("╭"+strings.Repeat("─", cardW-2)+"╮"))
	badge := "BSB · Esc"
	hdr := truncateStr(m.peekPassage.HumanLabel, maxInt(8, innerW-len(badge)-2))
	gap := maxInt(1, innerW-lipgloss.Width(hdr)-len(badge))
	card = append(card, bSt.Render("│")+bgSt.Render(" ")+refSt.Render(hdr)+bgSt.Render(strings.Repeat(" ", gap))+softSt.Render(badge)+bgSt.Render(" ")+bSt.Render("│"))
	for i, pl := range pLines {
		st := inkSt
		if i == len(pLines)-1 && strings.HasPrefix(pl, "+ ") {
			st = softSt
		}
		txt := padRightVisible(st.Render(truncateStr(pl, innerW)), innerW, bgSt)
		card = append(card, bSt.Render("│")+bgSt.Render(" ")+txt+bgSt.Render(" ")+bSt.Render("│"))
	}
	card = append(card, bSt.Render("╰"+strings.Repeat("─", cardW-2)+"╯"))

	stampCardOverlay(rows, card, px, py, cardW, totalW, lipgloss.NewStyle().Background(m.syn.bg))
}

func (m *Model) overlaySpacesCard(rows []string, totalW, bodyH int) {
	if totalW < 36 || bodyH < 6 || len(m.spaces) == 0 {
		return
	}
	cardW := minInt(56, totalW-4)
	innerW := cardW - 4
	itemN := minInt(len(m.spaces), maxInt(1, bodyH-4))
	cardH := itemN + 3
	px := maxInt(1, (totalW-cardW)/2)
	py := maxInt(0, (bodyH-cardH)/2)

	bSt := lipgloss.NewStyle().Foreground(m.syn.cardBorderFg).Background(m.syn.popBg)
	popBg := lipgloss.NewStyle().Background(m.syn.popBg)
	selBg := lipgloss.NewStyle().Background(m.syn.popSelBg)

	hdr := " Spaces "
	rem := maxInt(0, cardW-3-len(hdr))
	card := make([]string, 0, cardH)
	card = append(card, bSt.Render("╭─"+hdr+strings.Repeat("─", rem)+"╮"))
	for i := 0; i < itemN; i++ {
		sp := m.spaces[i]
		isSel := i == m.spacesIdx
		bg := m.syn.popBg
		bgSt := popBg
		ind := m.syn.faint.Background(bg).Render(" ")
		if isSel {
			bg = m.syn.popSelBg
			bgSt = selBg
			ind = m.syn.anchor.Background(bg).Render("▸")
		}
		tag := "writable"
		tagSt := m.syn.ok.Background(bg)
		if sp.ReadOnly {
			tag = "read-only"
			tagSt = m.syn.faint.Background(bg)
		}
		lbl := truncateStr(sp.Label, maxInt(8, innerW-len(tag)-4))
		lblRend := m.syn.text.Bold(isSel).Background(bg).Render(lbl)
		gap := maxInt(1, innerW-2-lipgloss.Width(lblRend)-len(tag))
		card = append(card, bSt.Render("│")+bgSt.Render(" ")+ind+bgSt.Render(" ")+lblRend+bgSt.Render(strings.Repeat(" ", gap))+tagSt.Render(tag)+bgSt.Render(" ")+bSt.Render("│"))
	}
	hint := truncateStr("Enter open · ↑↓ select · Esc close", innerW)
	card = append(card, bSt.Render("│")+popBg.Render(" ")+padRightVisible(m.syn.faint.Background(m.syn.popBg).Render(hint), innerW, popBg)+popBg.Render(" ")+bSt.Render("│"))
	card = append(card, bSt.Render("╰"+strings.Repeat("─", cardW-2)+"╯"))

	stampCardOverlay(rows, card, px, py, cardW, totalW, lipgloss.NewStyle().Background(m.syn.bg))
}

func stampCardOverlay(rows, card []string, px, py, cardW, totalW int, bgSt lipgloss.Style) {
	padL := bgSt.Render(strings.Repeat(" ", maxInt(0, px)))
	padR := bgSt.Render(strings.Repeat(" ", maxInt(0, totalW-px-cardW)))
	for i, cl := range card {
		ry := py + i
		if ry >= 0 && ry < len(rows) {
			rows[ry] = padL + cl + padR
		}
	}
}

func renderBarLine(left, right string, barX, barSpan, totalW int, barSt lipgloss.Style) string {
	lw := lipgloss.Width(left)
	rw := lipgloss.Width(right)
	var mid string
	if lw+rw+2 <= barSpan {
		mid = left + barSt.Render(strings.Repeat(" ", barSpan-lw-rw)) + right
	} else {
		mid = left
	}
	padL := barSt.Render(strings.Repeat(" ", barX))
	used := barX + lipgloss.Width(mid)
	padR := ""
	if used < totalW {
		padR = barSt.Render(strings.Repeat(" ", totalW-used))
	}
	return padL + mid + padR
}

func padLineBg(s string, width int, st lipgloss.Style) string {
	w := lipgloss.Width(s)
	if w >= width {
		return s
	}
	return s + st.Render(strings.Repeat(" ", width-w))
}

func padRightVisible(s string, width int, st lipgloss.Style) string {
	w := lipgloss.Width(s)
	if w >= width {
		return s
	}
	return s + st.Render(strings.Repeat(" ", width-w))
}

func truncateStr(s string, maxW int) string {
	if maxW <= 0 {
		return ""
	}
	rs := []rune(s)
	if len(rs) <= maxW {
		return s
	}
	if maxW == 1 {
		return string(rs[:1])
	}
	return string(rs[:maxW-1]) + "…"
}

func wrapPlainText(s string, width int) []string {
	if width <= 4 {
		return []string{s}
	}
	words := strings.Fields(s)
	if len(words) == 0 {
		return nil
	}
	var out []string
	cur := words[0]
	for _, w := range words[1:] {
		if len([]rune(cur))+1+len([]rune(w)) <= width {
			cur += " " + w
		} else {
			out = append(out, cur)
			cur = w
		}
	}
	out = append(out, cur)
	return out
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
