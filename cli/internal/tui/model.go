package tui

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/leaf"
	"github.com/dpshde/interleaf/cli/internal/store"
)

type Tab int

const (
	TabAll Tab = iota
	TabMarks
	TabNotes
	TabXrefs
	TabReads
	TabProposed
	TabChains
	TabSource
)

var tabLabels = []string{"All", "Marks", "Notes", "Xrefs", "Reads", "Proposed", "Chains", "Source"}

type mode int

const (
	modeBrowse mode = iota
	modeFilter
	modeAddNote
	modeAddMark
	modeAddRead
	modeConfirmDelete
	modeHelp
)

var markStylesCycle = []string{"gold", "blue", "green", "pink", "purple", "orange", "underline"}

// Bubbletea messages
type (
	docLoadedMsg struct {
		doc    *leaf.Document
		raw    string
		notice string
		err    error
	}
	watchEventMsg struct {
		status string
		reload bool
	}
	editorDoneMsg struct {
		tmpPath string
		isTemp  bool
		err     error
	}
)

// Model is the Elm-architecture Bubbletea model for the Interleaf TUI.
type Model struct {
	st          store.Store
	styles      Styles
	doc         *leaf.Document
	raw         string
	filtered    []leaf.Artifact
	activeTab   Tab
	cursor      int
	listScroll  int
	srcScroll   int
	width       int
	height      int
	mode        mode
	queryExpr   string
	queryErr    string
	statusText  string
	syncStatus  string
	notice      string
	noticeIsErr bool

	// Composer inputs
	inputRef   textinput.Model
	inputBody  textinput.Model
	inputExtra textinput.Model
	focusField int
	markIdx    int

	// Watch event channel
	watchCtx    context.Context
	watchCancel context.CancelFunc
	watchCh     chan watchEventMsg
}

// New creates a new Bubbletea Model connected to either a LocalStore or RemoteStore.
func New(st store.Store) Model {
	refIn := textinput.New()
	refIn.Placeholder = "ROM.8.28"
	refIn.CharLimit = 40

	bodyIn := textinput.New()
	bodyIn.Placeholder = "Margin note text..."
	bodyIn.CharLimit = 400

	extraIn := textinput.New()
	extraIn.Placeholder = "#tag (optional)"
	extraIn.CharLimit = 120

	ctx, cancel := context.WithCancel(context.Background())
	info := st.Info()
	return Model{
		st:          st,
		styles:      DefaultStyles(),
		doc:         leaf.NewEmpty("", "human:reader"),
		width:       108,
		height:      30,
		syncStatus:  info.Status,
		inputRef:    refIn,
		inputBody:   bodyIn,
		inputExtra:  extraIn,
		watchCtx:    ctx,
		watchCancel: cancel,
		watchCh:     make(chan watchEventMsg, 16),
	}
}

func (m Model) Init() tea.Cmd {
	go m.st.Watch(
		m.watchCtx,
		func() {
			select {
			case m.watchCh <- watchEventMsg{reload: true}:
			default:
			}
		},
		func(st string) {
			select {
			case m.watchCh <- watchEventMsg{status: st}:
			default:
			}
		},
	)
	return tea.Batch(m.loadCmd(""), waitForWatch(m.watchCh))
}

func waitForWatch(ch <-chan watchEventMsg) tea.Cmd {
	return func() tea.Msg {
		ev, ok := <-ch
		if !ok {
			return nil
		}
		return ev
	}
}

func (m Model) loadCmd(notice string) tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.Load(ctx)
		return docLoadedMsg{doc: doc, raw: raw, notice: notice, err: err}
	}
}

func (m Model) refreshCmd() tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, changed, err := m.st.Refresh(ctx)
		if err != nil {
			return docLoadedMsg{err: err}
		}
		if !changed {
			return docLoadedMsg{notice: "Up to date (304)"}
		}
		return docLoadedMsg{doc: doc, raw: raw, notice: "Synced latest changes"}
	}
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		return m, nil

	case docLoadedMsg:
		if msg.err != nil {
			m.notice = msg.err.Error()
			m.noticeIsErr = true
			return m, nil
		}
		if msg.doc != nil {
			m.doc = msg.doc
			m.raw = msg.raw
			m.rebuildFiltered()
		}
		if msg.notice != "" {
			m.notice = msg.notice
			m.noticeIsErr = false
		}
		return m, nil

	case watchEventMsg:
		var cmds []tea.Cmd
		cmds = append(cmds, waitForWatch(m.watchCh))
		if msg.status != "" {
			m.syncStatus = msg.status
		}
		if msg.reload {
			cmds = append(cmds, m.refreshCmd())
		}
		return m, tea.Batch(cmds...)

	case editorDoneMsg:
		if msg.err != nil {
			if msg.isTemp && msg.tmpPath != "" {
				_ = os.Remove(msg.tmpPath)
			}
			m.notice = "Editor failed: " + msg.err.Error()
			m.noticeIsErr = true
			return m, nil
		}
		if msg.isTemp {
			data, err := os.ReadFile(msg.tmpPath)
			_ = os.Remove(msg.tmpPath)
			if err != nil {
				m.notice = err.Error()
				m.noticeIsErr = true
				return m, nil
			}
			edited := string(data)
			if edited == m.raw {
				m.notice = "No changes"
				m.noticeIsErr = false
				return m, nil
			}
			return m, m.saveRawCmd(edited, "Saved edits from editor")
		}
		return m, m.loadCmd("Reloaded from editor")

	case tea.KeyMsg:
		if msg.String() == "ctrl+c" {
			m.watchCancel()
			return m, tea.Quit
		}
		switch m.mode {
		case modeHelp:
			if msg.String() == "esc" || msg.String() == "?" || msg.String() == "q" || msg.String() == "enter" {
				m.mode = modeBrowse
			}
			return m, nil
		case modeConfirmDelete:
			return m.updateConfirmDelete(msg)
		case modeFilter:
			return m.updateFilter(msg)
		case modeAddNote, modeAddMark, modeAddRead:
			return m.updateComposer(msg)
		default:
			return m.updateBrowse(msg)
		}
	}
	return m, nil
}

func (m Model) updateBrowse(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "q":
		m.watchCancel()
		return m, tea.Quit
	case "?":
		m.mode = modeHelp
		return m, nil
	case "1":
		m.setTab(TabAll)
	case "2":
		m.setTab(TabMarks)
	case "3":
		m.setTab(TabNotes)
	case "4":
		m.setTab(TabXrefs)
	case "5":
		m.setTab(TabReads)
	case "6":
		m.setTab(TabProposed)
	case "7":
		m.setTab(TabChains)
	case "8", "s":
		if m.activeTab == TabSource {
			m.setTab(TabAll)
		} else {
			m.setTab(TabSource)
		}
	case "tab", "l", "right":
		m.setTab(Tab((int(m.activeTab) + 1) % len(tabLabels)))
	case "shift+tab", "h", "left":
		m.setTab(Tab((int(m.activeTab) - 1 + len(tabLabels)) % len(tabLabels)))
	case "j", "down":
		m.moveCursor(1)
	case "k", "up":
		m.moveCursor(-1)
	case "pgdown", "ctrl+d":
		m.moveCursor(10)
	case "pgup", "ctrl+u":
		m.moveCursor(-10)
	case "g":
		m.cursor = 0
		m.listScroll = 0
		m.srcScroll = 0
	case "G":
		if m.activeTab == TabSource {
			lines := strings.Count(m.raw, "\n") + 1
			m.srcScroll = maxInt(0, lines-m.bodyHeight())
		} else if n := m.currentListLen(); n > 0 {
			m.cursor = n - 1
		}
	case "/":
		m.mode = modeFilter
		m.inputBody.Placeholder = "Filter text or query (e.g. notes where ref in ROM.8)"
		m.inputBody.SetValue(m.queryExpr)
		m.inputBody.Focus()
		return m, textinput.Blink
	case "esc":
		if m.queryExpr != "" {
			m.queryExpr = ""
			m.queryErr = ""
			m.rebuildFiltered()
			m.notice = "Filter cleared"
			m.noticeIsErr = false
		}
	case "n":
		return m.openComposer(modeAddNote)
	case "m":
		return m.openComposer(modeAddMark)
	case "r":
		return m.openComposer(modeAddRead)
	case "v":
		return m.verifyFocused()
	case "d":
		if m.activeTab != TabChains && m.activeTab != TabSource && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
			m.mode = modeConfirmDelete
		}
	case "e":
		return m, m.openEditorCmd()
	case "R":
		m.notice = "Refreshing..."
		m.noticeIsErr = false
		return m, m.refreshCmd()
	}
	return m, nil
}

func (m Model) updateFilter(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "esc":
		m.mode = modeBrowse
		m.queryExpr = ""
		m.queryErr = ""
		m.inputBody.Blur()
		m.rebuildFiltered()
		return m, nil
	case "enter":
		m.queryExpr = strings.TrimSpace(m.inputBody.Value())
		m.mode = modeBrowse
		m.inputBody.Blur()
		m.rebuildFiltered()
		return m, nil
	}
	var cmd tea.Cmd
	m.inputBody, cmd = m.inputBody.Update(msg)
	m.queryExpr = strings.TrimSpace(m.inputBody.Value())
	m.rebuildFiltered()
	return m, cmd
}

func (m Model) openComposer(target mode) (tea.Model, tea.Cmd) {
	m.mode = target
	m.focusField = 0
	m.markIdx = 0
	defaultRef := ""
	if m.activeTab != TabChains && m.activeTab != TabSource && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
		defaultRef = m.filtered[m.cursor].PrimaryRef()
	}
	m.inputRef.SetValue(defaultRef)
	m.inputBody.SetValue("")
	m.inputExtra.SetValue("")

	switch target {
	case modeAddNote:
		m.inputRef.Placeholder = "ROM.8.28"
		m.inputBody.Placeholder = "Margin note text"
		m.inputExtra.Placeholder = "#tags (optional)"
	case modeAddMark:
		m.inputRef.Placeholder = "JHN.3.16"
		m.inputBody.Placeholder = "Quoted phrase (optional)"
		m.inputExtra.Placeholder = "#tags (optional)"
	case modeAddRead:
		m.inputRef.Placeholder = "GEN.1"
		m.inputBody.Placeholder = "Plan name (optional)"
		m.inputExtra.Placeholder = time.Now().Format("2006-01-02")
		m.inputExtra.SetValue(time.Now().Format("2006-01-02"))
	}

	m.inputRef.Focus()
	m.inputBody.Blur()
	m.inputExtra.Blur()
	return m, textinput.Blink
}

func (m Model) updateComposer(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "esc":
		m.mode = modeBrowse
		m.inputRef.Blur()
		m.inputBody.Blur()
		m.inputExtra.Blur()
		return m, nil
	case "tab":
		if m.mode == modeAddMark && m.focusField == 1 {
			m.markIdx = (m.markIdx + 1) % len(markStylesCycle)
			return m, nil
		}
		m.focusField = (m.focusField + 1) % 3
		m.syncComposerFocus()
		return m, nil
	case "shift+tab":
		m.focusField = (m.focusField + 2) % 3
		m.syncComposerFocus()
		return m, nil
	case "ctrl+s":
		return m.submitComposer()
	case "enter":
		if m.focusField < 2 && !(m.mode == modeAddRead && m.focusField == 1) {
			m.focusField++
			m.syncComposerFocus()
			return m, nil
		}
		return m.submitComposer()
	}

	var cmd tea.Cmd
	switch m.focusField {
	case 0:
		m.inputRef, cmd = m.inputRef.Update(msg)
	case 1:
		if m.mode == modeAddMark {
			if msg.String() == "left" || msg.String() == "h" {
				m.markIdx = (m.markIdx - 1 + len(markStylesCycle)) % len(markStylesCycle)
				return m, nil
			}
			if msg.String() == "right" || msg.String() == "l" || msg.String() == " " {
				m.markIdx = (m.markIdx + 1) % len(markStylesCycle)
				return m, nil
			}
			m.inputBody, cmd = m.inputBody.Update(msg)
		} else {
			m.inputBody, cmd = m.inputBody.Update(msg)
		}
	case 2:
		m.inputExtra, cmd = m.inputExtra.Update(msg)
	}
	return m, cmd
}

func (m *Model) syncComposerFocus() {
	m.inputRef.Blur()
	m.inputBody.Blur()
	m.inputExtra.Blur()
	switch m.focusField {
	case 0:
		m.inputRef.Focus()
	case 1:
		m.inputBody.Focus()
	case 2:
		m.inputExtra.Focus()
	}
}

func (m Model) submitComposer() (tea.Model, tea.Cmd) {
	ref := leaf.NormalizeRef(m.inputRef.Value())
	if ref == "" {
		m.notice = "Enter a passage reference (e.g. ROM.8.28)"
		m.noticeIsErr = true
		return m, nil
	}

	var stmt string
	var label string
	switch m.mode {
	case modeAddNote:
		text := strings.TrimSpace(m.inputBody.Value())
		if text == "" {
			m.notice = "Margin note text cannot be empty"
			m.noticeIsErr = true
			return m, nil
		}
		tags := formatInputTags(m.inputExtra.Value())
		if strings.Contains(text, `"`) {
			stmt = fmt.Sprintf("  note:%s\n    %s\n", tags, text)
		} else {
			stmt = fmt.Sprintf("  note %q%s\n", text, tags)
		}
		label = "Added margin note on @" + ref
	case modeAddMark:
		style := markStylesCycle[m.markIdx]
		quote := strings.TrimSpace(m.inputBody.Value())
		tags := formatInputTags(m.inputExtra.Value())
		if quote != "" {
			stmt = fmt.Sprintf("  mark %s %q%s\n", style, quote, tags)
		} else {
			stmt = fmt.Sprintf("  mark %s%s\n", style, tags)
		}
		label = fmt.Sprintf("Highlighted @%s (%s)", ref, style)
	case modeAddRead:
		date := strings.TrimSpace(m.inputExtra.Value())
		if date == "" {
			date = time.Now().Format("2006-01-02")
		}
		plan := strings.TrimSpace(m.inputBody.Value())
		if plan != "" {
			stmt = fmt.Sprintf("  read %s [plan %q]\n", date, plan)
		} else {
			stmt = fmt.Sprintf("  read %s\n", date)
		}
		label = "Logged read on @" + ref
	}

	frag := leaf.BuildFragment("", ref, stmt)
	m.mode = modeBrowse
	m.inputRef.Blur()
	m.inputBody.Blur()
	m.inputExtra.Blur()

	return m, func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.AppendFragment(ctx, frag)
		return docLoadedMsg{doc: doc, raw: raw, notice: label, err: err}
	}
}

func (m Model) verifyFocused() (tea.Model, tea.Cmd) {
	if m.activeTab == TabChains || m.activeTab == TabSource || len(m.filtered) == 0 || m.cursor >= len(m.filtered) {
		return m, nil
	}
	target := m.filtered[m.cursor]
	if !target.IsProposed() {
		m.notice = "Artifact is already verified"
		m.noticeIsErr = false
		return m, nil
	}
	actor := "human:reader"
	if m.doc != nil && m.doc.Header.By != nil && strings.HasPrefix(*m.doc.Header.By, "human:") {
		actor = *m.doc.Header.By
	}
	nextDoc, ok := leaf.VerifyArtifact(m.doc, target.ID, actor, time.Now().Format("2006-01-02"))
	if !ok {
		return m, nil
	}
	return m, func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.SaveDocument(ctx, nextDoc)
		return docLoadedMsg{
			doc:    doc,
			raw:    raw,
			notice: fmt.Sprintf("Verified @%s (preserved %s)", target.PrimaryRef(), target.Blame.By),
			err:    err,
		}
	}
}

func (m Model) updateConfirmDelete(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "y", "Y":
		m.mode = modeBrowse
		if len(m.filtered) == 0 || m.cursor >= len(m.filtered) {
			return m, nil
		}
		target := m.filtered[m.cursor]
		nextDoc, ok := leaf.DeleteArtifact(m.doc, target.ID)
		if !ok {
			return m, nil
		}
		return m, func() tea.Msg {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			doc, raw, err := m.st.SaveDocument(ctx, nextDoc)
			return docLoadedMsg{
				doc:    doc,
				raw:    raw,
				notice: fmt.Sprintf("Deleted %s on @%s", target.Kind, target.PrimaryRef()),
				err:    err,
			}
		}
	default:
		m.mode = modeBrowse
		m.notice = "Delete cancelled"
		m.noticeIsErr = false
		return m, nil
	}
}

func (m Model) saveRawCmd(raw, notice string) tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, saved, err := m.st.SaveRaw(ctx, raw)
		return docLoadedMsg{doc: doc, raw: saved, notice: notice, err: err}
	}
}

func (m Model) openEditorCmd() tea.Cmd {
	editor := strings.TrimSpace(os.Getenv("VISUAL"))
	if editor == "" {
		editor = strings.TrimSpace(os.Getenv("EDITOR"))
	}
	if editor == "" {
		editor = "vi"
	}

	if ls, ok := m.st.(*store.LocalStore); ok {
		if _, err := os.Stat(ls.Path()); os.IsNotExist(err) {
			_ = os.WriteFile(ls.Path(), []byte(m.raw), 0o644)
		}
		parts := strings.Fields(editor)
		c := exec.Command(parts[0], append(parts[1:], ls.Path())...)
		return tea.ExecProcess(c, func(err error) tea.Msg {
			return editorDoneMsg{tmpPath: ls.Path(), isTemp: false, err: err}
		})
	}

	tmp, err := os.CreateTemp("", "interleaf-*.leaf")
	if err != nil {
		return func() tea.Msg { return editorDoneMsg{err: err} }
	}
	_, _ = tmp.WriteString(m.raw)
	_ = tmp.Close()
	parts := strings.Fields(editor)
	c := exec.Command(parts[0], append(parts[1:], tmp.Name())...)
	return tea.ExecProcess(c, func(err error) tea.Msg {
		return editorDoneMsg{tmpPath: tmp.Name(), isTemp: true, err: err}
	})
}

func (m *Model) setTab(t Tab) {
	m.activeTab = t
	m.cursor = 0
	m.listScroll = 0
	m.srcScroll = 0
	m.rebuildFiltered()
}

func (m *Model) moveCursor(delta int) {
	if m.activeTab == TabSource {
		lines := strings.Count(m.raw, "\n") + 1
		maxScroll := maxInt(0, lines-m.bodyHeight())
		m.srcScroll = clampInt(m.srcScroll+delta, 0, maxScroll)
		return
	}
	n := m.currentListLen()
	if n == 0 {
		m.cursor = 0
		return
	}
	m.cursor = clampInt(m.cursor+delta, 0, n-1)
	bh := maxInt(1, m.bodyHeight()-1)
	if m.cursor < m.listScroll {
		m.listScroll = m.cursor
	} else if m.cursor >= m.listScroll+bh {
		m.listScroll = m.cursor - bh + 1
	}
}

func (m Model) currentListLen() int {
	if m.activeTab == TabChains {
		if m.doc == nil {
			return 0
		}
		return len(m.doc.Chains)
	}
	return len(m.filtered)
}

func (m *Model) rebuildFiltered() {
	m.queryErr = ""
	if m.doc == nil {
		m.filtered = nil
		return
	}
	var base []leaf.Artifact
	if m.queryExpr != "" {
		// Try structured Part II query first if it contains query syntax
		lower := strings.ToLower(m.queryExpr)
		looksLikeQuery := strings.HasPrefix(lower, "all") ||
			strings.HasPrefix(lower, "marks") ||
			strings.HasPrefix(lower, "notes") ||
			strings.HasPrefix(lower, "xrefs") ||
			strings.HasPrefix(lower, "reads") ||
			strings.HasPrefix(lower, "where ") ||
			strings.Contains(lower, " in ") ||
			strings.Contains(lower, "=") ||
			strings.Contains(lower, "~")
		if looksLikeQuery {
			res := leaf.EvaluateQuery(m.doc, m.queryExpr)
			if res.OK {
				base = res.Items
			} else {
				m.queryErr = res.Error
				base = filterSubstring(m.doc.VisibleArtifacts(), m.queryExpr)
			}
		} else {
			base = filterSubstring(m.doc.VisibleArtifacts(), m.queryExpr)
		}
	} else {
		base = m.doc.VisibleArtifacts()
	}

	out := make([]leaf.Artifact, 0, len(base))
	for _, a := range base {
		switch m.activeTab {
		case TabAll:
			out = append(out, a)
		case TabMarks:
			if a.Kind == "mark" {
				out = append(out, a)
			}
		case TabNotes:
			if a.Kind == "note" {
				out = append(out, a)
			}
		case TabXrefs:
			if a.Kind == "xref" {
				out = append(out, a)
			}
		case TabReads:
			if a.Kind == "read" {
				out = append(out, a)
			}
		case TabProposed:
			if a.IsProposed() {
				out = append(out, a)
			}
		default:
			out = append(out, a)
		}
	}
	m.filtered = out
	if m.cursor >= len(m.filtered) && len(m.filtered) > 0 {
		m.cursor = len(m.filtered) - 1
	}
	if len(m.filtered) == 0 {
		m.cursor = 0
		m.listScroll = 0
	}
}

func filterSubstring(items []leaf.Artifact, q string) []leaf.Artifact {
	needle := strings.ToLower(strings.TrimSpace(q))
	if needle == "" {
		return items
	}
	var out []leaf.Artifact
	for _, a := range items {
		hay := strings.ToLower(strings.Join([]string{
			a.PrimaryRef(),
			leaf.HumanRef(a.PrimaryRef()),
			a.To,
			a.Style,
			a.Text,
			derefPtr(a.Quote),
			derefPtr(a.Plan),
			strings.Join(a.Tags, " "),
			a.Blame.By,
			a.Date,
		}, " "))
		if strings.Contains(hay, needle) {
			out = append(out, a)
		}
	}
	return out
}

func (m Model) bodyHeight() int {
	h := m.height - 6 // header + tabs + 2 rules + footer
	if m.mode == modeAddNote || m.mode == modeAddMark || m.mode == modeAddRead {
		h -= 3
	}
	if h < 4 {
		return 4
	}
	return h
}

// --- Rendering ---

func (m Model) View() string {
	w := maxInt(48, m.width)
	var b strings.Builder

	// 1. Top Header Bar
	b.WriteString(m.renderHeader(w))
	b.WriteByte('\n')

	// 2. Tabs Bar
	b.WriteString(m.renderTabs(w))
	b.WriteByte('\n')
	b.WriteString(m.styles.Hairline.Render(strings.Repeat("─", w)))
	b.WriteByte('\n')

	// 3. Body (Help overlay, Raw Source, or Two-Pane Folded Sheet)
	bh := m.bodyHeight()
	if m.mode == modeHelp {
		b.WriteString(m.renderHelp(w, bh))
	} else if m.activeTab == TabSource {
		b.WriteString(m.renderSourcePane(w, bh))
	} else if w < 88 {
		b.WriteString(m.renderListPane(w, bh))
	} else {
		leftW := w * 44 / 100
		if leftW < 36 {
			leftW = 36
		}
		rightW := w - leftW - 3
		left := m.renderListPane(leftW, bh)
		right := m.renderDetailPane(rightW, bh)
		crease := m.styles.Hairline.Render(strings.TrimSuffix(strings.Repeat(" │ \n", bh), "\n"))
		b.WriteString(lipgloss.JoinHorizontal(lipgloss.Top, left, crease, right))
	}
	b.WriteByte('\n')

	// 4. Bottom Hairline + Composer / Footer
	b.WriteString(m.styles.Hairline.Render(strings.Repeat("─", w)))
	b.WriteByte('\n')
	b.WriteString(m.renderFooter(w))

	return b.String()
}

func (m Model) renderHeader(w int) string {
	info := m.st.Info()
	stats := m.doc.Summary()

	title := strings.TrimSpace(derefPtr(m.doc.Header.Title))
	if title == "" {
		title = info.Label
	}

	left := m.styles.Wordmark.Render("INTERLEAF") + "  " + m.styles.DocTitle.Render(title)

	var metaParts []string
	if info.Kind == store.KindLocal {
		metaParts = append(metaParts, m.styles.Muted.Render(info.Label))
		metaParts = append(metaParts, m.styles.Verified.Render("Local"))
	} else {
		metaParts = append(metaParts, m.styles.Muted.Render(fmt.Sprintf("%s · rev %d", info.Label, info.Rev)))
		stLabel := m.syncStatus
		if stLabel == "" {
			stLabel = info.Status
		}
		if stLabel == "Live" {
			metaParts = append(metaParts, m.styles.Live.Render("Live"))
		} else {
			metaParts = append(metaParts, m.styles.Guide.Render(stLabel))
		}
	}

	counts := fmt.Sprintf("%dm %dn %dx %dr", stats.Marks, stats.Notes, stats.Xrefs, stats.Reads)
	metaParts = append(metaParts, m.styles.Faint.Render(counts))
	if stats.Proposed > 0 {
		metaParts = append(metaParts, m.styles.AI.Render(fmt.Sprintf("%d proposed", stats.Proposed)))
	}
	right := strings.Join(metaParts, m.styles.Faint.Render(" · "))

	gap := w - lipgloss.Width(left) - lipgloss.Width(right)
	if gap < 2 {
		return truncatePlain(left+"  "+right, w)
	}
	return left + strings.Repeat(" ", gap) + right
}

func (m Model) renderTabs(w int) string {
	stats := m.doc.Summary()
	parts := make([]string, 0, len(tabLabels))
	for i, lbl := range tabLabels {
		label := fmt.Sprintf("%d %s", i+1, lbl)
		if Tab(i) == TabProposed && stats.Proposed > 0 {
			label = fmt.Sprintf("%d Proposed(%d)", i+1, stats.Proposed)
		}
		if Tab(i) == m.activeTab {
			parts = append(parts, m.styles.TabActive.Render(label))
		} else if Tab(i) == TabProposed && stats.Proposed > 0 {
			parts = append(parts, m.styles.AI.Padding(0, 1).Render(label))
		} else {
			parts = append(parts, m.styles.TabInactive.Render(label))
		}
	}
	line := strings.Join(parts, "")
	if m.queryExpr != "" {
		qBadge := m.styles.Guide.Render("  / " + m.queryExpr)
		line += qBadge
	}
	return lipgloss.NewStyle().MaxWidth(w).Render(line)
}

func (m Model) renderListPane(w, h int) string {
	lines := make([]string, 0, h)
	if m.activeTab == TabChains {
		if m.doc == nil || len(m.doc.Chains) == 0 {
			lines = append(lines, m.styles.Muted.Render("  No chains in this .leaf file."))
		} else {
			for i := m.listScroll; i < len(m.doc.Chains) && len(lines) < h; i++ {
				c := m.doc.Chains[i]
				selected := i == m.cursor
				bar := "  "
				if selected {
					bar = m.styles.FocusBar.Render("▎ ")
				}
				row := fmt.Sprintf("%s  %s", m.styles.Heading.Render(c.Name), m.styles.Muted.Render(strings.Join(c.Refs, " -> ")))
				row = lipgloss.NewStyle().MaxWidth(w - 2).Render(row)
				if selected {
					lines = append(lines, bar+m.styles.RowSelected.Width(w-2).Render(row))
				} else {
					lines = append(lines, bar+row)
				}
			}
		}
	} else if len(m.filtered) == 0 {
		msg := "  No study artifacts yet. Press n (note), m (mark), or r (read)."
		if m.queryExpr != "" {
			msg = "  No artifacts match \"" + m.queryExpr + "\". Press Esc to clear."
		} else if m.activeTab == TabProposed {
			msg = "  No AI-proposed artifacts awaiting verification."
		}
		lines = append(lines, m.styles.Muted.Render(msg))
	} else {
		for i := m.listScroll; i < len(m.filtered) && len(lines) < h; i++ {
			a := m.filtered[i]
			selected := i == m.cursor
			bar := "  "
			if selected {
				bar = m.styles.FocusBar.Render("▎ ")
			}
			refStr := m.styles.Ref.Render(padRight("@"+a.PrimaryRef(), 13))
			kindChip := m.renderKindChip(a)
			prov := ""
			if a.IsProposed() {
				prov = " " + m.styles.AI.Render("[proposed]")
			}
			preview := artifactPreview(a)
			avail := w - 2 - 14 - lipgloss.Width(kindChip) - lipgloss.Width(prov) - 2
			if avail < 6 {
				avail = 6
			}
			if len(preview) > avail {
				preview = preview[:maxInt(0, avail-1)] + "…"
			}
			content := fmt.Sprintf("%s %s %s%s", refStr, kindChip, m.styles.Muted.Render(preview), prov)
			if selected {
				lines = append(lines, bar+m.styles.RowSelected.Width(w-2).Render(content))
			} else {
				lines = append(lines, bar+lipgloss.NewStyle().MaxWidth(w-2).Render(content))
			}
		}
	}

	for len(lines) < h {
		lines = append(lines, strings.Repeat(" ", w))
	}
	return lipgloss.NewStyle().Width(w).Height(h).Render(strings.Join(lines[:h], "\n"))
}

func (m Model) renderKindChip(a leaf.Artifact) string {
	switch a.Kind {
	case "mark":
		return HighlightStyle(a.Style).Render(padRight(a.Style, 6))
	case "note":
		return m.styles.Body.Bold(true).Render("note  ")
	case "xref":
		return m.styles.Guide.Render("xref  ")
	case "read":
		return m.styles.Verified.Render("read  ")
	default:
		return m.styles.Muted.Render(padRight(a.Kind, 6))
	}
}

func (m Model) renderDetailPane(w, h int) string {
	var lines []string
	if m.activeTab == TabChains {
		if m.doc != nil && len(m.doc.Chains) > 0 && m.cursor < len(m.doc.Chains) {
			c := m.doc.Chains[m.cursor]
			lines = append(lines, m.styles.Heading.Render(c.Name))
			lines = append(lines, m.styles.Muted.Render("relation: "+c.Rel+"  ·  by "+c.Blame.By))
			lines = append(lines, "")
			for idx, r := range c.Refs {
				lines = append(lines, fmt.Sprintf("  %d. %s  %s", idx+1, m.styles.Ref.Render("@"+r), m.styles.Muted.Render(leaf.HumanRef(r))))
			}
		}
	} else if len(m.filtered) > 0 && m.cursor < len(m.filtered) {
		a := m.filtered[m.cursor]
		ref := a.PrimaryRef()
		lines = append(lines, m.styles.Heading.Render(leaf.HumanRef(ref))+"  "+m.styles.Ref.Render("@"+ref))
		lines = append(lines, "")

		switch a.Kind {
		case "mark":
			lines = append(lines, m.styles.Muted.Render("Highlight: ")+HighlightStyle(a.Style).Render(a.Style))
			if a.Quote != nil && *a.Quote != "" {
				lines = append(lines, "")
				for _, wl := range wrapText(`"`+*a.Quote+`"`, w-2) {
					lines = append(lines, m.styles.Quote.Render(wl))
				}
			}
			if a.TR != nil && *a.TR != "" {
				lines = append(lines, "", m.styles.Muted.Render("Translation: "+*a.TR))
			}
		case "note":
			for _, rawLine := range strings.Split(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n") {
				for _, wl := range wrapText(rawLine, w-2) {
					lines = append(lines, m.styles.Body.Render(wl))
				}
			}
		case "xref":
			arrow := "->"
			if a.Bidirectional {
				arrow = "<->"
			}
			lines = append(lines, fmt.Sprintf("%s %s %s (%s)", m.styles.Ref.Render("@"+a.From), arrow, m.styles.Ref.Render("@"+a.To), a.Rel))
			lines = append(lines, m.styles.Muted.Render(leaf.HumanRef(a.From)+" "+arrow+" "+leaf.HumanRef(a.To)))
		case "read":
			lines = append(lines, m.styles.Verified.Render("Read on "+a.Date))
			if a.Plan != nil && *a.Plan != "" {
				lines = append(lines, m.styles.Muted.Render("Plan: "+*a.Plan))
			}
			if a.TR != nil && *a.TR != "" {
				lines = append(lines, m.styles.Muted.Render("Translation: "+*a.TR))
			}
		}

		if len(a.Tags) > 0 {
			lines = append(lines, "", m.styles.Tag.Render(strings.Join(a.Tags, " ")))
		}

		// Provenance section (strict human-AI boundary per DESIGN.md)
		lines = append(lines, "", m.styles.Hairline.Render(strings.Repeat("─", minInt(w, 42))))
		if a.IsProposed() {
			lines = append(lines, m.styles.AI.Render("PROPOSED")+"  "+m.styles.Muted.Render("by "+a.Blame.By))
			lines = append(lines, m.styles.Guide.Render("Press v to verify as human (keeps original "+a.Blame.By+" credit)"))
		} else if a.Blame.VerifiedBy != nil {
			vInfo := fmt.Sprintf("verified by %s", *a.Blame.VerifiedBy)
			if a.Blame.VerifiedDate != nil && *a.Blame.VerifiedDate != "" {
				vInfo += " on " + *a.Blame.VerifiedDate
			}
			lines = append(lines, m.styles.Verified.Render("VERIFIED")+"  "+m.styles.Muted.Render("by "+a.Blame.By+" · "+vInfo))
		} else {
			dt := ""
			if a.Blame.Date != nil && *a.Blame.Date != "" {
				dt = " · " + *a.Blame.Date
			}
			lines = append(lines, m.styles.Muted.Render("Author: "+a.Blame.By+dt))
		}

		// Related cross-references touching this passage
		var rels []string
		for _, other := range m.doc.VisibleArtifacts() {
			if other.Kind == "xref" && other.ID != a.ID && (other.From == ref || other.To == ref) {
				otherTarget := other.To
				if other.To == ref {
					otherTarget = other.From
				}
				rels = append(rels, fmt.Sprintf("@%s (%s)", otherTarget, other.Rel))
			}
		}
		if len(rels) > 0 {
			lines = append(lines, "", m.styles.Muted.Render("Linked: "+strings.Join(rels, ", ")))
		}
	} else {
		lines = append(lines, m.styles.Muted.Render("Select an artifact on the left to inspect."))
	}

	if len(lines) > h {
		lines = lines[:h]
	}
	for len(lines) < h {
		lines = append(lines, "")
	}
	return lipgloss.NewStyle().Width(w).Height(h).Render(strings.Join(lines, "\n"))
}

func (m Model) renderSourcePane(w, h int) string {
	rawLines := strings.Split(strings.ReplaceAll(m.raw, "\r\n", "\n"), "\n")
	lines := make([]string, 0, h)
	for i := m.srcScroll; i < len(rawLines) && len(lines) < h; i++ {
		num := m.styles.Faint.Render(fmt.Sprintf("%4d ", i+1))
		styled := colorizeLeafLine(rawLines[i], m.styles)
		lines = append(lines, lipgloss.NewStyle().MaxWidth(w).Render(num+styled))
	}
	for len(lines) < h {
		lines = append(lines, "")
	}
	return lipgloss.NewStyle().Width(w).Height(h).Render(strings.Join(lines, "\n"))
}

func colorizeLeafLine(line string, s Styles) string {
	trimmed := strings.TrimSpace(line)
	if strings.HasPrefix(trimmed, "//") {
		return s.Faint.Render(line)
	}
	if strings.HasPrefix(trimmed, "@") {
		return s.Ref.Render(line)
	}
	if strings.HasPrefix(trimmed, "title ") || strings.HasPrefix(trimmed, "v11n ") || strings.HasPrefix(trimmed, "by ") || strings.HasPrefix(trimmed, "date ") {
		if strings.Contains(trimmed, "by ai:") {
			return s.AI.Render(line)
		}
		return s.Muted.Render(line)
	}
	if strings.Contains(line, "by ai:") && !strings.Contains(line, "verified ") {
		return s.AI.Render(line)
	}
	if strings.Contains(line, "verified ") {
		return s.Verified.Render(line)
	}
	if strings.HasPrefix(trimmed, "read ") {
		return s.Verified.Render(line)
	}
	if strings.HasPrefix(trimmed, "chain ") || strings.HasPrefix(trimmed, "rule ") {
		return s.Guide.Render(line)
	}
	return s.Body.Render(line)
}

func (m Model) renderHelp(w, h int) string {
	rows := []string{
		m.styles.Heading.Render("Interleaf TUI Keybindings"),
		"",
		"  j / k, Up / Down      Navigate artifacts or scroll raw .leaf source",
		"  1..8, Tab / Shift+Tab Switch views (All, Marks, Notes, Xrefs, Reads, Proposed, Chains, Source)",
		"  /                     Filter by text or run Part II query (e.g. notes where ref in ROM.8)",
		"  n                     Add a margin note on the focused (or new) passage",
		"  m                     Add a highlight (Tab cycles style: gold/blue/green/pink/purple/orange)",
		"  r                     Log a chapter/passage read touch",
		"  v                     Verify an AI-proposed artifact (stamps verified human:<id>, keeps by ai:*)",
		"  d                     Delete focused artifact (asks y/N)",
		"  e                     Open the .leaf file in $EDITOR (atomic local save or PUT with If-Match)",
		"  s                     Toggle raw .leaf syntax view",
		"  R                     Refresh (304 ETag check for remote, reload for local)",
		"  Esc / ? / q           Close overlay / Toggle help / Quit",
	}
	for len(rows) < h {
		rows = append(rows, "")
	}
	return lipgloss.NewStyle().Width(w).Height(h).Render(strings.Join(rows[:h], "\n"))
}

func (m Model) renderFooter(w int) string {
	switch m.mode {
	case modeFilter:
		hint := m.styles.Faint.Render("  Enter apply · Esc clear")
		return m.styles.ComposerBar.Width(w).Render(m.styles.Ref.Render("/ ") + m.inputBody.View() + hint)

	case modeConfirmDelete:
		ref := ""
		kind := ""
		if len(m.filtered) > 0 && m.cursor < len(m.filtered) {
			ref = m.filtered[m.cursor].PrimaryRef()
			kind = m.filtered[m.cursor].Kind
		}
		return m.styles.ComposerBar.Width(w).Render(
			m.styles.Error.Render(fmt.Sprintf("Delete %s on @%s? ", kind, ref)) +
				m.styles.Body.Render("[y] yes  [n] cancel"),
		)

	case modeAddNote, modeAddMark, modeAddRead:
		title := "New Margin Note"
		bodyLabel := "Note"
		extraLabel := "Tags"
		if m.mode == modeAddMark {
			title = "New Highlight (" + HighlightStyle(markStylesCycle[m.markIdx]).Render(markStylesCycle[m.markIdx]) + " · Tab cycles)"
			bodyLabel = "Quote"
			extraLabel = "Tags"
		} else if m.mode == modeAddRead {
			title = "Log Chapter Read"
			bodyLabel = "Plan"
			extraLabel = "Date"
		}
		l1 := m.styles.Heading.Render(title) + m.styles.Faint.Render("  (Tab next · Enter save · Esc cancel)")
		l2 := fmt.Sprintf("Ref: %s   %s: %s", m.inputRef.View(), bodyLabel, m.inputBody.View())
		l3 := fmt.Sprintf("%s: %s", extraLabel, m.inputExtra.View())
		return m.styles.ComposerBar.Width(w).Render(l1 + "\n" + l2 + "\n" + l3)
	}

	hints := strings.Join([]string{
		m.styles.KeyHint.Render("/") + m.styles.Muted.Render(" query"),
		m.styles.KeyHint.Render("n") + m.styles.Muted.Render(" note"),
		m.styles.KeyHint.Render("m") + m.styles.Muted.Render(" mark"),
		m.styles.KeyHint.Render("r") + m.styles.Muted.Render(" read"),
		m.styles.KeyHint.Render("v") + m.styles.Muted.Render(" verify"),
		m.styles.KeyHint.Render("e") + m.styles.Muted.Render(" edit"),
		m.styles.KeyHint.Render("s") + m.styles.Muted.Render(" source"),
		m.styles.KeyHint.Render("?") + m.styles.Muted.Render(" help"),
		m.styles.KeyHint.Render("q") + m.styles.Muted.Render(" quit"),
	}, m.styles.Faint.Render(" · "))

	if m.notice != "" {
		st := m.styles.Verified
		if m.noticeIsErr {
			st = m.styles.Error
		}
		msg := st.Render(m.notice)
		gap := w - lipgloss.Width(hints) - lipgloss.Width(msg)
		if gap >= 2 {
			return hints + strings.Repeat(" ", gap) + msg
		}
		return lipgloss.NewStyle().MaxWidth(w).Render(msg)
	}
	return lipgloss.NewStyle().MaxWidth(w).Render(hints)
}

// --- pure helpers ---

func artifactPreview(a leaf.Artifact) string {
	switch a.Kind {
	case "mark":
		if a.Quote != nil && *a.Quote != "" {
			return `"` + *a.Quote + `"`
		}
		if len(a.Tags) > 0 {
			return strings.Join(a.Tags, " ")
		}
		return leaf.HumanRef(a.Ref)
	case "note":
		first := strings.SplitN(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n", 2)[0]
		return strings.TrimSpace(strings.TrimPrefix(first, "- "))
	case "xref":
		arrow := "->"
		if a.Bidirectional {
			arrow = "<->"
		}
		return fmt.Sprintf("%s @%s (%s)", arrow, a.To, a.Rel)
	case "read":
		if a.Plan != nil && *a.Plan != "" {
			return fmt.Sprintf("%s (%s)", a.Date, *a.Plan)
		}
		return a.Date
	default:
		return a.ID
	}
}

func formatInputTags(raw string) string {
	var tags []string
	for _, tok := range strings.Fields(raw) {
		if nt := leaf.NormalizeTag(tok); nt != "" {
			tags = append(tags, nt)
		}
	}
	if len(tags) == 0 {
		return ""
	}
	return " " + strings.Join(tags, " ")
}

func wrapText(s string, width int) []string {
	if width <= 8 || len(s) <= width {
		return []string{s}
	}
	words := strings.Fields(s)
	if len(words) == 0 {
		return []string{""}
	}
	var out []string
	cur := words[0]
	for _, w := range words[1:] {
		if len(cur)+1+len(w) > width {
			out = append(out, cur)
			cur = w
		} else {
			cur += " " + w
		}
	}
	out = append(out, cur)
	return out
}

func derefPtr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func padRight(s string, n int) string {
	if len(s) >= n {
		return s
	}
	return s + strings.Repeat(" ", n-len(s))
}

func truncatePlain(s string, max int) string {
	if lipgloss.Width(s) <= max {
		return s
	}
	return lipgloss.NewStyle().MaxWidth(max).Render(s)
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

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
