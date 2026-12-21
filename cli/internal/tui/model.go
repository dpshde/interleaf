package tui

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/atotto/clipboard"
	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/dpshde/interleaf/cli/internal/store"
)

// Tab filters the right-hand Interleaved Margin Leaf (or switches to full Source).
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

type focusPane int

const (
	paneScripture focusPane = iota
	paneMargin
)

type mode int

const (
	modeBrowse mode = iota
	modeOmnibox
	modeAddNote
	modeAddMark
	modeAddXref
	modeAddRead
	modeConfirmDelete
	modeHelp
)

var (
	markStylesCycle = []string{"gold", "blue", "green", "pink", "purple", "orange", "underline"}
	xrefRelsCycle   = []string{"parallel", "fulfills", "quotes", "alludes", "contrasts", "see"}
)

type navPoint struct {
	book    string
	chapter int
	verse   int
}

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
	pal         Palette
	doc         *leaf.Document
	raw         string
	filtered    []leaf.Artifact
	activeTab   Tab
	focusPane   focusPane
	sourceMode  sourceDrawerMode
	cursor      int
	srcScroll   int
	width       int
	height      int
	mode        mode
	queryExpr   string
	queryErr    string
	syncStatus  string
	notice      string
	noticeIsErr bool

	// Active Bible reading position & optional multi-verse range selection
	book           string
	chapter        int
	verse          int
	rangeAnchor    int // >0 when selecting a multi-verse span [min..max]
	explicitStart  bool
	didInitialJump bool
	history        []navPoint
	lastCopiedText string

	// Omnibox state
	omniInput         textinput.Model
	omniItems         []omniItem
	omniCursor        int
	omniPreviewScroll int
	omniPullMode      bool

	// Composer inputs
	inputRef   textinput.Model
	inputBody  textinput.Model
	inputExtra textinput.Model
	focusField int
	markIdx    int
	relIdx     int

	// Watch event channel
	watchCtx    context.Context
	watchCancel context.CancelFunc
	watchCh     chan watchEventMsg
}

// New creates a new Bubbletea Model connected to either a LocalStore or RemoteStore.
func New(st store.Store) Model {
	refIn := textinput.New()
	refIn.Placeholder = "ROM.8.1"
	refIn.CharLimit = 48

	bodyIn := textinput.New()
	bodyIn.Placeholder = "Margin note text..."
	bodyIn.CharLimit = 500

	extraIn := textinput.New()
	extraIn.Placeholder = "#tag (optional)"
	extraIn.CharLimit = 120

	omniIn := textinput.New()
	omniIn.Placeholder = "Jump to passage, search BSB, or query .leaf..."
	omniIn.CharLimit = 160

	ctx, cancel := context.WithCancel(context.Background())
	info := st.Info()
	return Model{
		st:         st,
		pal:        DetectInitialPalette(),
		doc:        leaf.NewEmpty("", "human:reader"),
		focusPane:  paneScripture,
		sourceMode: sourceSplit,
		book:       "GEN",
		chapter:    1,
		verse:      1,
		width:      120,
		height:     36,
		syncStatus: info.Status,
		omniInput:  omniIn,
		inputRef:   refIn,
		inputBody:  bodyIn,
		inputExtra: extraIn,
		watchCtx:   ctx,
		watchCancel: cancel,
		watchCh:    make(chan watchEventMsg, 16),
	}
}

// SetInitialPassage jumps the reader to a specific passage on launch.
func (m *Model) SetInitialPassage(pt bible.PassageTarget) {
	if pt.Book == "" || pt.Chapter <= 0 {
		return
	}
	m.book = pt.Book
	m.chapter = pt.Chapter
	if pt.VerseStart > 0 {
		m.verse = pt.VerseStart
	} else {
		m.verse = 1
	}
	m.explicitStart = true
	m.didInitialJump = true
}

// LoadSync loads the active Store synchronously for deterministic tests and snapshots.
func (m *Model) LoadSync() error {
	res := m.loadCmd("")()
	if dl, ok := res.(docLoadedMsg); ok && dl.err != nil {
		return dl.err
	}
	next, _ := m.Update(res)
	*m = next.(Model)
	return nil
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
			if !m.didInitialJump {
				m.didInitialJump = true
				m.jumpToFirstStudiedPassage()
			}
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
		if msg.isTemp && msg.tmpPath != "" {
			defer os.Remove(msg.tmpPath)
		}
		if msg.err != nil {
			m.notice = "Editor failed: " + msg.err.Error()
			m.noticeIsErr = true
			return m, nil
		}
		if msg.isTemp {
			b, err := os.ReadFile(msg.tmpPath)
			if err != nil {
				m.notice = "Read edited buffer failed: " + err.Error()
				m.noticeIsErr = true
				return m, nil
			}
			return m, m.saveRawCmd(string(b), "Saved remote .leaf from $EDITOR")
		}
		return m, m.loadCmd("Reloaded local .leaf from $EDITOR")

	case tea.KeyMsg:
		return m.handleKey(msg)
	}
	return m, nil
}

func (m *Model) jumpToFirstStudiedPassage() {
	if m.explicitStart || m.doc == nil {
		return
	}
	arts := m.doc.VisibleArtifacts()
	if len(arts) == 0 {
		return
	}
	// Prefer the first chapter- or verse-specific reference over a bare book `@ROM`
	// when a more specific chapter in the same book follows (e.g. `@ROM` -> `@ROM.8`).
	var best bible.PassageTarget
	hasBest := false
	for _, a := range arts {
		ref := a.PrimaryRef()
		pt, ok := bible.ParsePassage(ref)
		if !ok {
			continue
		}
		if !hasBest {
			best = pt
			hasBest = true
			if strings.Count(ref, ".") >= 1 {
				// If it specifies a chapter, look one step ahead for a verse in that chapter
				continue
			}
			continue
		}
		if pt.Book == best.Book {
			if strings.Count(ref, ".") >= 2 {
				best = pt
				break
			}
			if pt.Chapter > 1 {
				best = pt
			}
		} else {
			break
		}
	}
	if hasBest {
		m.book = best.Book
		m.chapter = best.Chapter
		if best.VerseStart > 0 {
			m.verse = best.VerseStart
		} else {
			m.verse = 1
		}
	}
}

func (m Model) handleKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	if msg.String() == "ctrl+c" {
		m.watchCancel()
		return m, tea.Quit
	}

	switch m.mode {
	case modeHelp:
		switch msg.String() {
		case "esc", "?", "q", "enter":
			m.mode = modeBrowse
		}
		return m, nil

	case modeOmnibox:
		return m.handleOmniboxKey(msg)

	case modeConfirmDelete:
		switch strings.ToLower(msg.String()) {
		case "y", "enter":
			m.mode = modeBrowse
			return m, m.deleteSelectedCmd()
		case "n", "esc":
			m.mode = modeBrowse
			m.notice = "Cancelled delete"
			m.noticeIsErr = false
		}
		return m, nil

	case modeAddNote, modeAddMark, modeAddXref, modeAddRead:
		return m.handleComposerKey(msg)
	}

	// Global Ctrl+K opens Omnibox from browse mode
	if msg.String() == "ctrl+k" {
		return m.openOmnibox(false), nil
	}

	switch msg.String() {
	case "q":
		m.watchCancel()
		return m, tea.Quit

	case "?":
		m.mode = modeHelp
		return m, nil

	case "esc":
		if m.rangeAnchor > 0 {
			m.rangeAnchor = 0
			m.notice = "Cleared verse range selection"
			m.noticeIsErr = false
		} else if m.activeTab == TabSource {
			m.activeTab = TabAll
			m.rebuildFiltered()
		} else if m.queryExpr != "" || m.activeTab != TabAll {
			m.queryExpr = ""
			m.queryErr = ""
			m.activeTab = TabAll
			m.rebuildFiltered()
			m.notice = "Cleared filter"
			m.noticeIsErr = false
		}
		return m, nil

	case "/":
		return m.openOmnibox(false), nil

	case "p":
		return m.openOmnibox(true), nil

	case "V":
		if m.focusPane == paneScripture {
			if m.rangeAnchor > 0 {
				m.rangeAnchor = 0
				m.notice = "Single-verse cursor"
			} else {
				m.rangeAnchor = m.verse
				m.notice = fmt.Sprintf("Range anchor at v. %d — move j/k then press n/m/x/y", m.verse)
			}
			m.noticeIsErr = false
		}
		return m, nil

	case "J", "shift+down":
		m.focusPane = paneScripture
		if m.rangeAnchor == 0 {
			m.rangeAnchor = m.verse
		}
		m.moveCursor(1)
		return m, nil

	case "K", "shift+up":
		m.focusPane = paneScripture
		if m.rangeAnchor == 0 {
			m.rangeAnchor = m.verse
		}
		m.moveCursor(-1)
		return m, nil

	case "y":
		m.yankActivePassageText()
		return m, nil

	case "tab":
		if m.activeTab == TabSource {
			m.activeTab = TabAll
			m.sourceMode = sourceSplit
			m.focusPane = paneScripture
		} else if m.focusPane == paneScripture {
			m.focusPane = paneMargin
		} else {
			m.focusPane = paneScripture
		}
		return m, nil

	case "left", "h":
		if m.focusPane == paneMargin {
			m.focusPane = paneScripture
		} else {
			m.stepChapter(-1)
		}
		return m, nil

	case "right", "l":
		if m.focusPane == paneScripture && (len(m.filtered) > 0 || m.activeTab == TabChains) {
			m.focusPane = paneMargin
		} else if m.focusPane == paneScripture {
			m.stepChapter(1)
		}
		return m, nil

	case "[", "H", ",":
		m.stepChapter(-1)
		return m, nil

	case "]", "L", ".":
		m.stepChapter(1)
		return m, nil

	case "backspace", "-":
		m.popHistory()
		return m, nil

	case "t":
		if m.pal.Mode == ThemePaper {
			m.pal = InkPalette()
		} else {
			m.pal = PaperPalette()
		}
		m.notice = "Theme: " + m.pal.Name
		m.noticeIsErr = false
		return m, nil

	case "f":
		// Cycle calm margin filters: All -> Notes -> Marks -> Xrefs -> Proposed -> Chains -> All
		switch m.activeTab {
		case TabAll:
			m.activeTab = TabNotes
		case TabNotes:
			m.activeTab = TabMarks
		case TabMarks:
			m.activeTab = TabXrefs
		case TabXrefs:
			m.activeTab = TabProposed
		case TabProposed:
			m.activeTab = TabChains
		default:
			m.activeTab = TabAll
		}
		m.cursor = 0
		m.rebuildFiltered()
		return m, nil

	case "1", "2", "3", "4", "5", "6", "7", "8":
		idx := int(msg.Runes[0] - '1')
		m.activeTab = Tab(idx)
		m.cursor = 0
		m.rebuildFiltered()
		if m.activeTab == TabProposed && len(m.filtered) > 0 {
			m.focusPane = paneMargin
			m.syncReaderToArtifact(m.filtered[0])
		} else if m.activeTab == TabChains {
			m.focusPane = paneMargin
		}
		return m, nil

	case "s":
		if m.activeTab == TabSource {
			m.activeTab = TabAll
			m.sourceMode = sourceHidden
		} else {
			switch m.sourceMode {
			case sourceSplit:
				m.activeTab = TabSource
				m.sourceMode = sourceFull
			case sourceFull:
				m.activeTab = TabAll
				m.sourceMode = sourceHidden
			default:
				m.activeTab = TabAll
				m.sourceMode = sourceSplit
			}
		}
		m.rebuildFiltered()
		return m, nil

	case "j", "down":
		m.moveCursor(1)
		return m, nil

	case "k", "up":
		m.moveCursor(-1)
		return m, nil

	case "pgdown", "ctrl+d", " ":
		m.moveCursor(8)
		return m, nil

	case "pgup", "ctrl+u":
		m.moveCursor(-8)
		return m, nil

	case "g", "home":
		m.moveToEdge(false)
		return m, nil

	case "G", "end":
		m.moveToEdge(true)
		return m, nil

	case "enter":
		m.followFocusedLink()
		return m, nil

	case "n":
		return m.openComposer(modeAddNote), nil
	case "m":
		return m.openComposer(modeAddMark), nil
	case "x":
		return m.openComposer(modeAddXref), nil
	case "r":
		return m.openComposer(modeAddRead), nil

	case "v":
		return m, m.verifySelectedCmd()

	case "d":
		if m.targetArtifactForAction() != nil {
			m.mode = modeConfirmDelete
		}
		return m, nil

	case "e":
		return m, m.openEditorCmd()

	case "R":
		m.notice = "Refreshing..."
		m.noticeIsErr = false
		return m, m.refreshCmd()
	}
	return m, nil
}

func (m Model) openOmnibox(pullMode bool) Model {
	m.mode = modeOmnibox
	m.omniPullMode = pullMode
	m.omniInput.SetValue("")
	m.omniInput.Focus()
	m.omniCursor = 0
	m.omniPreviewScroll = 0
	m.rebuildOmniItems()
	return m
}

func (m Model) handleOmniboxKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "esc", "ctrl+k":
		m.mode = modeBrowse
		m.omniPullMode = false
		m.omniInput.Blur()
		return m, nil

	case "up", "ctrl+p":
		if m.omniCursor > 0 {
			m.omniCursor--
			m.omniPreviewScroll = 0
		}
		return m, nil

	case "down":
		if m.omniCursor+1 < len(m.omniItems) {
			m.omniCursor++
			m.omniPreviewScroll = 0
		}
		return m, nil

	case "pgdown", "ctrl+d":
		m.omniPreviewScroll += 8
		return m, nil

	case "pgup", "ctrl+u":
		m.omniPreviewScroll = maxInt(0, m.omniPreviewScroll-8)
		return m, nil

	case "ctrl+y":
		if ref := m.selectedOmniTargetRef(); ref != "" {
			if pp, ok := bible.LookupPassage(ref); ok {
				m.copyPassageToClipboard(pp)
				m.mode = modeBrowse
				m.omniPullMode = false
				m.omniInput.Blur()
				return m, nil
			}
		}
		return m, nil

	case "ctrl+n":
		if ref := m.selectedOmniTargetRef(); ref != "" {
			m.omniInput.Blur()
			m.omniPullMode = false
			return m.openComposerWithRef(modeAddNote, ref), nil
		}
		return m, nil

	case "ctrl+b", "alt+m":
		if ref := m.selectedOmniTargetRef(); ref != "" {
			m.omniInput.Blur()
			m.omniPullMode = false
			return m.openComposerWithRef(modeAddMark, ref), nil
		}
		return m, nil

	case "ctrl+x":
		if ref := m.selectedOmniTargetRef(); ref != "" {
			m.omniInput.Blur()
			m.omniPullMode = false
			return m.openComposerWithRef(modeAddXref, ref), nil
		}
		return m, nil

	case "ctrl+f":
		// Pin current Omnibox query onto the Margin Leaf
		q := strings.TrimSpace(m.omniInput.Value())
		m.queryExpr = q
		m.mode = modeBrowse
		m.omniPullMode = false
		m.omniInput.Blur()
		m.rebuildFiltered()
		return m, nil

	case "enter":
		if len(m.omniItems) > 0 && m.omniCursor < len(m.omniItems) && m.omniItems[m.omniCursor].kind == omniQuerySuggest {
			suggested := m.omniItems[m.omniCursor].queryText
			m.omniInput.SetValue(suggested)
			m.omniInput.CursorEnd()
			m.omniCursor = 0
			m.omniPreviewScroll = 0
			m.rebuildOmniItems()
			return m, nil
		}
		m.mode = modeBrowse
		m.omniPullMode = false
		m.omniInput.Blur()
		if len(m.omniItems) > 0 && m.omniCursor < len(m.omniItems) {
			it := m.omniItems[m.omniCursor]
			switch it.kind {
			case omniFilterTab:
				m.activeTab = it.tab
				m.cursor = 0
				m.focusPane = paneMargin
				m.rebuildFiltered()
				if len(m.filtered) > 0 {
					m.syncReaderToArtifact(m.filtered[0])
				}
			case omniPassage, omniBibleHit:
				m.navigateTo(it.book, it.chapter, maxInt(1, it.verse))
				if it.endVerse > it.verse {
					m.rangeAnchor = it.verse
					m.verse = it.endVerse
				}
				m.focusPane = paneScripture
			case omniArtifact:
				m.navigateTo(it.book, it.chapter, maxInt(1, it.verse))
				if it.artifact != nil {
					m.selectArtifactByID(it.artifact.ID)
				}
			}
		}
		return m, nil
	}

	var cmd tea.Cmd
	prev := m.omniInput.Value()
	m.omniInput, cmd = m.omniInput.Update(msg)
	if m.omniInput.Value() != prev {
		m.omniCursor = 0
		m.omniPreviewScroll = 0
		m.rebuildOmniItems()
	}
	return m, cmd
}

func (m Model) selectedOmniTargetRef() string {
	if len(m.omniItems) > 0 && m.omniCursor < len(m.omniItems) {
		if r := m.omniItems[m.omniCursor].targetRef; r != "" {
			return r
		}
	}
	q := strings.TrimSpace(m.omniInput.Value())
	if pp, ok := bible.LookupPassage(q); ok {
		return pp.CanonicalRef
	}
	return ""
}

func (m *Model) pushHistory() {
	cur := navPoint{book: m.book, chapter: m.chapter, verse: m.verse}
	if len(m.history) > 0 && m.history[len(m.history)-1] == cur {
		return
	}
	m.history = append(m.history, cur)
	if len(m.history) > 32 {
		m.history = m.history[len(m.history)-32:]
	}
}

func (m *Model) popHistory() {
	if len(m.history) == 0 {
		return
	}
	prev := m.history[len(m.history)-1]
	m.history = m.history[:len(m.history)-1]
	m.book = prev.book
	m.chapter = prev.chapter
	m.verse = prev.verse
	m.cursor = 0
	m.rebuildFiltered()
	m.notice = "Back to " + leaf.HumanRef(fmt.Sprintf("%s.%d.%d", m.book, m.chapter, m.verse))
	m.noticeIsErr = false
}

func (m *Model) navigateTo(book string, chapter, verse int) {
	if book == "" || chapter <= 0 {
		return
	}
	m.pushHistory()
	m.book = book
	m.chapter = chapter
	ch := bible.GetChapter(book, chapter)
	maxV := 1
	if ch != nil && len(ch.Verses) > 0 {
		maxV = len(ch.Verses)
	}
	m.verse = clampInt(verse, 1, maxV)
	m.rangeAnchor = 0
	if m.activeTab == TabProposed || m.activeTab == TabChains || m.activeTab == TabSource {
		m.activeTab = TabAll
	}
	m.cursor = 0
	m.rebuildFiltered()
}

func (m *Model) stepChapter(delta int) {
	nb, nc := bible.StepChapter(m.book, m.chapter, delta)
	if nb == m.book && nc == m.chapter {
		return
	}
	m.pushHistory()
	m.book = nb
	m.chapter = nc
	m.verse = 1
	m.rangeAnchor = 0
	m.cursor = 0
	m.rebuildFiltered()
}

func (m Model) selectedVerseRange() (int, int) {
	if m.rangeAnchor <= 0 || m.rangeAnchor == m.verse {
		return m.verse, m.verse
	}
	if m.rangeAnchor < m.verse {
		return m.rangeAnchor, m.verse
	}
	return m.verse, m.rangeAnchor
}

func (m Model) selectedCanonicalRef() string {
	s, e := m.selectedVerseRange()
	if e > s {
		return fmt.Sprintf("%s.%d.%d-%d", m.book, m.chapter, s, e)
	}
	return fmt.Sprintf("%s.%d.%d", m.book, m.chapter, s)
}

// LastCopiedText returns the most recently pulled/copied passage block (useful in tests).
func (m Model) LastCopiedText() string {
	return m.lastCopiedText
}

func (m *Model) copyPassageToClipboard(pp bible.PulledPassage) {
	txt := pp.FormattedBlock()
	m.lastCopiedText = txt
	_ = clipboard.WriteAll(txt)
	if len(pp.Verses) > 1 {
		m.notice = fmt.Sprintf("Pulled & copied %s (%d verses · BSB)", pp.HumanLabel, len(pp.Verses))
	} else {
		m.notice = fmt.Sprintf("Pulled & copied %s (BSB)", pp.HumanLabel)
	}
	m.noticeIsErr = false
}

func (m *Model) yankActivePassageText() {
	targetRef := m.selectedCanonicalRef()
	if m.focusPane == paneMargin && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
		a := m.filtered[m.cursor]
		if a.Kind == "xref" && a.To != "" {
			targetRef = a.To
		} else if a.PrimaryRef() != "" {
			targetRef = a.PrimaryRef()
		}
	}
	if pp, ok := bible.LookupPassage(targetRef); ok {
		m.copyPassageToClipboard(pp)
		return
	}
	m.notice = "Could not pull text for " + targetRef
	m.noticeIsErr = true
}

func (m *Model) moveCursor(delta int) {
	if m.activeTab == TabSource {
		m.srcScroll = maxInt(0, m.srcScroll+delta)
		return
	}
	if m.focusPane == paneMargin {
		total := len(m.filtered)
		if m.activeTab == TabChains && m.doc != nil {
			total = len(m.doc.Chains)
		}
		if total == 0 {
			return
		}
		m.cursor = clampInt(m.cursor+delta, 0, total-1)
		if m.activeTab == TabChains && m.doc != nil && m.cursor < len(m.doc.Chains) {
			if len(m.doc.Chains[m.cursor].Refs) > 0 {
				if pt, ok := bible.ParsePassage(m.doc.Chains[m.cursor].Refs[0]); ok {
					m.book = pt.Book
					m.chapter = pt.Chapter
					m.verse = maxInt(1, pt.VerseStart)
				}
			}
		} else if m.cursor < len(m.filtered) {
			m.syncReaderToArtifact(m.filtered[m.cursor])
		}
		return
	}

	// Scripture page verse navigation
	ch := bible.GetChapter(m.book, m.chapter)
	if ch == nil || len(ch.Verses) == 0 {
		return
	}
	m.verse = clampInt(m.verse+delta, 1, len(ch.Verses))
}

func (m *Model) moveToEdge(end bool) {
	if m.activeTab == TabSource {
		if !end {
			m.srcScroll = 0
		} else {
			m.srcScroll = 99999
		}
		return
	}
	if m.focusPane == paneMargin {
		if !end {
			m.cursor = 0
		} else if m.activeTab == TabChains && m.doc != nil && len(m.doc.Chains) > 0 {
			m.cursor = len(m.doc.Chains) - 1
		} else if len(m.filtered) > 0 {
			m.cursor = len(m.filtered) - 1
		}
		if len(m.filtered) > 0 && m.cursor < len(m.filtered) {
			m.syncReaderToArtifact(m.filtered[m.cursor])
		}
		return
	}
	ch := bible.GetChapter(m.book, m.chapter)
	if ch == nil || len(ch.Verses) == 0 {
		return
	}
	if !end {
		m.verse = 1
	} else {
		m.verse = len(ch.Verses)
	}
}

func (m *Model) syncReaderToArtifact(a leaf.Artifact) {
	pt, ok := bible.ParsePassage(a.PrimaryRef())
	if !ok {
		return
	}
	changedChapter := pt.Book != m.book || pt.Chapter != m.chapter
	m.book = pt.Book
	m.chapter = pt.Chapter
	if pt.VerseStart > 0 {
		m.verse = pt.VerseStart
	} else if changedChapter {
		m.verse = 1
	}
}

func (m *Model) followFocusedLink() {
	if m.activeTab == TabChains && m.doc != nil && m.cursor < len(m.doc.Chains) {
		c := m.doc.Chains[m.cursor]
		if len(c.Refs) > 0 {
			if pt, ok := bible.ParsePassage(c.Refs[0]); ok {
				m.navigateTo(pt.Book, pt.Chapter, maxInt(1, pt.VerseStart))
				m.focusPane = paneScripture
			}
		}
		return
	}
	a := m.targetArtifactForAction()
	if a == nil {
		return
	}
	if a.Kind == "xref" && a.To != "" {
		if pt, ok := bible.ParsePassage(a.To); ok {
			m.navigateTo(pt.Book, pt.Chapter, maxInt(1, pt.VerseStart))
			m.notice = "Followed xref → " + pt.HumanLabel() + " (Backspace to return)"
			m.noticeIsErr = false
			return
		}
	}
	if a.Kind == "note" {
		if loc := reWikilink.FindStringSubmatch(a.Text); len(loc) >= 2 {
			if pt, ok := bible.ParsePassage(loc[1]); ok {
				m.navigateTo(pt.Book, pt.Chapter, maxInt(1, pt.VerseStart))
				m.notice = "Followed link → " + pt.HumanLabel() + " (Backspace to return)"
				m.noticeIsErr = false
				return
			}
		}
	}
	if pt, ok := bible.ParsePassage(a.PrimaryRef()); ok {
		m.navigateTo(pt.Book, pt.Chapter, maxInt(1, pt.VerseStart))
		m.focusPane = paneScripture
	}
}

func (m *Model) selectArtifactByID(id string) {
	for i, a := range m.filtered {
		if a.ID == id {
			m.cursor = i
			m.focusPane = paneMargin
			return
		}
	}
}

func (m Model) targetArtifactForAction() *leaf.Artifact {
	if m.focusPane == paneMargin && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
		a := m.filtered[m.cursor]
		return &a
	}
	// When focused on Scripture, pick an artifact overlapping the active verse
	// (prioritizing unverified AI proposals so `v` works effortlessly from the reader!).
	curVerseRef := fmt.Sprintf("%s.%d.%d", m.book, m.chapter, m.verse)
	var firstMatch *leaf.Artifact
	for i := range m.filtered {
		a := m.filtered[i]
		if m.artifactMatchesCurrentVerse(a.PrimaryRef(), curVerseRef) {
			if a.IsProposed() {
				return &a
			}
			if firstMatch == nil {
				aCopy := a
				firstMatch = &aCopy
			}
		}
	}
	if firstMatch != nil {
		return firstMatch
	}
	if len(m.filtered) == 1 {
		a := m.filtered[0]
		return &a
	}
	return nil
}

func (m Model) artifactMatchesCurrentVerse(artRef, curVerseRef string) bool {
	artRef = leaf.NormalizeRef(artRef)
	selStart, selEnd := m.selectedVerseRange()
	if selStart == selEnd && leaf.RefInScope(curVerseRef, artRef) && strings.Count(artRef, ".") >= 2 {
		return true
	}
	ch := bible.GetChapter(m.book, m.chapter)
	maxV := 200
	if ch != nil && len(ch.Verses) > 0 {
		maxV = len(ch.Verses)
	}
	vStart, vEnd, ok := verseRangeInChapter(artRef, m.book, m.chapter, maxV)
	return ok && selStart <= vEnd && selEnd >= vStart
}

// --- Composer ---

func (m Model) openComposer(target mode) Model {
	return m.openComposerWithRef(target, "")
}

func (m Model) openComposerWithRef(target mode, overrideRef string) Model {
	m.mode = target
	m.focusField = 1 // Passage is pre-filled; focus body right away (Shift+Tab / ↑ edits Passage!)

	defaultRef := overrideRef
	if defaultRef == "" {
		defaultRef = m.selectedCanonicalRef()
		if target == modeAddRead && m.rangeAnchor == 0 {
			defaultRef = fmt.Sprintf("%s.%d", m.book, m.chapter)
		} else if m.focusPane == paneMargin && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
			if r := m.filtered[m.cursor].PrimaryRef(); r != "" {
				defaultRef = r
			}
		}
	}

	m.inputRef.SetValue(defaultRef)
	m.inputRef.Placeholder = "Any verse or passage (e.g. jn 3:16, rom 8:28-30, isa 52:13-53:12)"
	m.inputBody.SetValue("")
	m.inputExtra.SetValue("")

	switch target {
	case modeAddNote:
		m.inputBody.Placeholder = "Write margin note (supports [[REF]] links · Ctrl+Y quotes verse)..."
		m.inputExtra.Placeholder = "#tag1 #tag2 (optional)"
	case modeAddMark:
		m.inputBody.Placeholder = "Exact phrase to highlight (Ctrl+Y pulls verse text, or empty = whole verse)..."
		m.inputExtra.Placeholder = "#tag (optional)"
	case modeAddXref:
		m.inputBody.Placeholder = "Target passage (e.g. ROM.5.1 or isa 53:5)..."
		m.inputExtra.Placeholder = "Relation cycles with Ctrl+R"
	case modeAddRead:
		m.inputBody.Placeholder = "Reading plan name (optional)"
		m.inputExtra.SetValue(time.Now().UTC().Format("2006-01-02"))
		m.inputExtra.Placeholder = "YYYY-MM-DD"
	}

	m.inputRef.Blur()
	m.inputBody.Focus()
	m.inputExtra.Blur()
	return m
}

func (m Model) handleComposerKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	maxFields := 3
	if m.mode == modeAddXref {
		maxFields = 2
	}

	switch msg.String() {
	case "esc":
		m.mode = modeBrowse
		m.inputRef.Blur()
		m.inputBody.Blur()
		m.inputExtra.Blur()
		return m, nil

	case "ctrl+y":
		// Pull BSB text of the composer's target passage directly into the active body field!
		if pp, ok := bible.LookupPassage(m.inputRef.Value()); ok {
			pulled := pp.InlineText()
			if m.mode == modeAddMark {
				m.inputBody.SetValue(pulled)
				m.inputBody.CursorEnd()
				m.focusField = 1
				m.syncComposerFocus()
			} else if m.mode == modeAddNote {
				cur := m.inputBody.Value()
				quote := "“" + pulled + "” "
				if cur == "" {
					m.inputBody.SetValue(quote)
				} else {
					m.inputBody.SetValue(cur + " " + quote)
				}
				m.inputBody.CursorEnd()
				m.focusField = 1
				m.syncComposerFocus()
			} else {
				m.copyPassageToClipboard(pp)
			}
		}
		return m, nil

	case "ctrl+s", "ctrl+t":
		if m.mode == modeAddMark {
			m.markIdx = (m.markIdx + 1) % len(markStylesCycle)
			return m, nil
		}
		if m.mode == modeAddXref {
			m.relIdx = (m.relIdx + 1) % len(xrefRelsCycle)
			return m, nil
		}

	case "up":
		m.focusField = (m.focusField + maxFields - 1) % maxFields
		m.syncComposerFocus()
		return m, nil

	case "down":
		m.focusField = (m.focusField + 1) % maxFields
		m.syncComposerFocus()
		return m, nil

	case "tab", "shift+tab":
		if msg.String() == "shift+tab" {
			m.focusField = (m.focusField + maxFields - 1) % maxFields
		} else {
			m.focusField = (m.focusField + 1) % maxFields
		}
		m.syncComposerFocus()
		return m, nil

	case "ctrl+r":
		if m.mode == modeAddXref {
			m.relIdx = (m.relIdx + 1) % len(xrefRelsCycle)
			return m, nil
		}

	case "enter":
		return m.submitComposer()
	}

	var cmd tea.Cmd
	switch m.focusField {
	case 0:
		m.inputRef, cmd = m.inputRef.Update(msg)
	case 1:
		m.inputBody, cmd = m.inputBody.Update(msg)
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
	rawInputRef := strings.TrimPrefix(strings.TrimSpace(m.inputRef.Value()), "@")
	var jumpedPassage *bible.PulledPassage
	rawRef := rawInputRef
	if pp, ok := bible.LookupPassage(rawInputRef); ok {
		rawRef = pp.CanonicalRef
		jumpedPassage = &pp
	} else if pt, ok := bible.ParsePassage(rawInputRef); ok {
		rawRef = pt.CanonicalRef()
	} else {
		rawRef = leaf.NormalizeRef(rawInputRef)
	}
	if rawRef == "" {
		m.notice = "Passage reference is required (e.g. ROM.8.28 or jn 3:16)"
		m.noticeIsErr = true
		return m, nil
	}
	body := strings.TrimSpace(m.inputBody.Value())
	extra := strings.TrimSpace(m.inputExtra.Value())
	tagSuffix := formatInputTags(extra)

	var fragment string
	var summary string

	switch m.mode {
	case modeAddNote:
		if body == "" {
			m.notice = "Margin note text cannot be empty"
			m.noticeIsErr = true
			return m, nil
		}
		var nb strings.Builder
		fmt.Fprintf(&nb, "@%s\n  note:%s\n", rawRef, tagSuffix)
		for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
			if strings.TrimSpace(line) == "" {
				nb.WriteByte('\n')
			} else {
				nb.WriteString("    " + line + "\n")
			}
		}
		fragment = nb.String()
		summary = "Added margin note on " + leaf.HumanRef(rawRef)

	case modeAddMark:
		style := markStylesCycle[m.markIdx]
		if body != "" {
			qQuote := strings.ReplaceAll(body, `"`, `\"`)
			fragment = fmt.Sprintf("@%s\n  mark %s \"%s\"%s\n", rawRef, style, qQuote, tagSuffix)
		} else {
			fragment = fmt.Sprintf("@%s\n  mark %s%s\n", rawRef, style, tagSuffix)
		}
		summary = fmt.Sprintf("Highlighted %s (%s)", leaf.HumanRef(rawRef), style)

	case modeAddXref:
		if body == "" {
			m.notice = "Target cross-reference passage is required"
			m.noticeIsErr = true
			return m, nil
		}
		toRef := leaf.NormalizeRef(strings.TrimPrefix(body, "@"))
		if ppTo, ok := bible.LookupPassage(body); ok {
			toRef = ppTo.CanonicalRef
		} else if pt, ok := bible.ParsePassage(body); ok {
			toRef = pt.CanonicalRef()
		}
		rel := xrefRelsCycle[m.relIdx]
		fragment = fmt.Sprintf("@%s\n  xref -> %s [rel %s]\n", rawRef, toRef, rel)
		summary = fmt.Sprintf("Linked %s → %s (%s)", leaf.HumanRef(rawRef), leaf.HumanRef(toRef), rel)

	case modeAddRead:
		dt := extra
		if dt == "" {
			dt = time.Now().UTC().Format("2006-01-02")
		}
		meta := ""
		if body != "" {
			meta = fmt.Sprintf(` [plan "%s"]`, strings.ReplaceAll(body, `"`, `\"`))
		}
		fragment = fmt.Sprintf("@%s\n  read %s%s\n", rawRef, dt, meta)
		summary = "Logged reading of " + leaf.HumanRef(rawRef)
	}

	m.mode = modeBrowse
	m.rangeAnchor = 0
	m.inputRef.Blur()
	m.inputBody.Blur()
	m.inputExtra.Blur()

	// If the user wrote an annotation on another book/chapter/verse, jump straight there!
	if jumpedPassage != nil {
		if jumpedPassage.Book != m.book || jumpedPassage.StartChapter != m.chapter {
			m.pushHistory()
			m.book = jumpedPassage.Book
			m.chapter = jumpedPassage.StartChapter
		}
		if !jumpedPassage.WholeChapter && jumpedPassage.StartVerse > 0 {
			m.verse = jumpedPassage.StartVerse
		}
	}

	return m, m.appendFragmentCmd(fragment, summary)
}

func (m Model) appendFragmentCmd(fragment, notice string) tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.AppendFragment(ctx, fragment)
		return docLoadedMsg{doc: doc, raw: raw, notice: notice, err: err}
	}
}

func (m Model) saveRawCmd(raw, notice string) tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, savedRaw, err := m.st.SaveRaw(ctx, raw)
		return docLoadedMsg{doc: doc, raw: savedRaw, notice: notice, err: err}
	}
}

func (m Model) verifySelectedCmd() tea.Cmd {
	sel := m.targetArtifactForAction()
	if sel == nil {
		return nil
	}
	if !sel.IsProposed() {
		return func() tea.Msg {
			return docLoadedMsg{notice: "Focused entry is already human-authored or verified"}
		}
	}
	actor := "human:reader"
	if m.doc.Header.By != nil && strings.HasPrefix(*m.doc.Header.By, "human:") {
		actor = *m.doc.Header.By
	}
	today := time.Now().UTC().Format("2006-01-02")
	nextDoc, ok := leaf.VerifyArtifact(m.doc, sel.ID, actor, today)
	if !ok {
		return nil
	}
	msg := fmt.Sprintf("Verified @%s (kept %s attribution)", sel.PrimaryRef(), sel.Blame.By)
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.SaveDocument(ctx, nextDoc)
		return docLoadedMsg{doc: doc, raw: raw, notice: msg, err: err}
	}
}

func (m Model) deleteSelectedCmd() tea.Cmd {
	sel := m.targetArtifactForAction()
	if sel == nil {
		return nil
	}
	nextDoc, ok := leaf.DeleteArtifact(m.doc, sel.ID)
	if !ok {
		return nil
	}
	msg := fmt.Sprintf("Deleted %s on %s", sel.Kind, leaf.HumanRef(sel.PrimaryRef()))
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		doc, raw, err := m.st.SaveDocument(ctx, nextDoc)
		return docLoadedMsg{doc: doc, raw: raw, notice: msg, err: err}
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
	parts := strings.Fields(editor)

	if ls, ok := m.st.(*store.LocalStore); ok {
		path := ls.Path()
		if _, err := os.Stat(path); os.IsNotExist(err) {
			_ = os.WriteFile(path, []byte(leaf.Format(m.doc)), 0o644)
		}
		c := exec.Command(parts[0], append(parts[1:], path)...)
		return tea.ExecProcess(c, func(err error) tea.Msg {
			return editorDoneMsg{tmpPath: path, isTemp: false, err: err}
		})
	}

	f, err := os.CreateTemp("", "interleaf-*.leaf")
	if err != nil {
		return func() tea.Msg { return editorDoneMsg{err: err} }
	}
	src := m.raw
	if strings.TrimSpace(src) == "" {
		src = leaf.Format(m.doc)
	}
	_, _ = f.WriteString(src)
	_ = f.Close()
	tmpPath := f.Name()

	c := exec.Command(parts[0], append(parts[1:], tmpPath)...)
	return tea.ExecProcess(c, func(err error) tea.Msg {
		return editorDoneMsg{tmpPath: tmpPath, isTemp: true, err: err}
	})
}

func (m Model) isGlobalFilterActive() bool {
	return m.queryExpr != "" || m.activeTab == TabProposed || m.activeTab == TabChains
}

func (m *Model) rebuildFiltered() {
	m.queryErr = ""
	if m.doc == nil {
		m.filtered = nil
		return
	}

	var base []leaf.Artifact
	if m.queryExpr != "" {
		if looksLikeLeafQuery(m.queryExpr) {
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

	chScope := fmt.Sprintf("%s.%d", m.book, m.chapter)
	globalScope := m.isGlobalFilterActive()

	out := make([]leaf.Artifact, 0, len(base))
	for _, a := range base {
		if !globalScope {
			ref := a.PrimaryRef()
			inBookIntro := ref == m.book && a.Kind == "note"
			inChap := leaf.RefInScope(ref, chScope) || crossChapterTouches(ref, m.book, m.chapter)
			if !inBookIntro && !inChap {
				continue
			}
		}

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

// --- Top-Level View Assembly ---

func (m Model) View() string {
	w := maxInt(52, m.width)
	h := maxInt(14, m.height)

	// 1. Matte Sumi Ink Header Cap + 1px Vermilion Fold Rule (2 rows)
	topCap := m.renderSumiHeader(w)
	topCrease := RuleLine(m.pal.BgSumi, m.pal.Vermilion, "─", w, 0)

	// 2. Footer / Composer Height
	footerRows := m.renderFooterRows(w)
	bodyH := maxInt(4, h-2-len(footerRows))

	// 3. Body Spread
	var body string
	if m.mode == modeHelp {
		body = m.renderHelpSheet(w, bodyH)
	} else if m.mode == modeOmnibox {
		body = m.renderOmniboxView(w, bodyH)
	} else if w < 86 {
		if m.activeTab == TabSource {
			body = m.renderSumiSourceZone(w, bodyH, true)
		} else if m.focusPane == paneMargin {
			body = m.renderRightLeaf(w, bodyH)
		} else {
			body = m.renderScriptureLeaf(w, bodyH)
		}
	} else {
		leftW := w * 52 / 100
		rightW := w - leftW - 1
		left := m.renderScriptureLeaf(leftW, bodyH)
		spine := m.renderVerticalCrease(bodyH)
		right := m.renderRightLeaf(rightW, bodyH)
		body = joinColumnsExact(left, spine, right)
	}

	return topCap + "\n" + topCrease + "\n" + body + "\n" + strings.Join(footerRows, "\n")
}

func (m Model) renderSumiHeader(w int) string {
	bg := m.pal.BgSumi
	info := m.st.Info()
	stats := m.doc.Summary()

	title := strings.TrimSpace(derefPtr(m.doc.Header.Title))
	if title == "" {
		title = info.Label
	}

	left := []Span{
		SB("INTERLEAF", m.pal.SumiAnchor),
		S("  ·  ", m.pal.SumiFaint),
		SB(title, m.pal.SumiText),
	}

	var right []Span
	if info.Kind == store.KindLocal {
		right = append(right,
			S(info.Label+" · ", m.pal.SumiMuted),
			SB("Local", m.pal.SumiOk),
		)
	} else {
		stLbl := m.syncStatus
		if stLbl == "" {
			stLbl = info.Status
		}
		stColor := m.pal.GuideAmber
		if stLbl == "Live" {
			stColor = m.pal.SumiOk
		}
		right = append(right,
			S(fmt.Sprintf("%s · rev %d · ", info.Label, info.Rev), m.pal.SumiMuted),
			SB(stLbl, stColor),
		)
	}

	totalStudy := stats.Marks + stats.Notes + stats.Xrefs
	right = append(right,
		S("  ·  ", m.pal.SumiFaint),
		S(fmt.Sprintf("%d study", totalStudy), m.pal.SumiMuted),
	)
	if stats.Proposed > 0 {
		right = append(right,
			S("  ", m.pal.SumiFaint),
			Pill(fmt.Sprintf(" %d proposed ", stats.Proposed), m.pal.BgSumi, m.pal.SumiAI, true),
		)
	}

	padX := 3
	if w < 72 {
		padX = 1
	}
	return RenderLR(bg, w, padX, left, right)
}

func (m Model) renderVerticalCrease(h int) string {
	cell := RenderLine(m.pal.BgMargin, 1, S("│", m.pal.Crease))
	rows := make([]string, h)
	for i := 0; i < h; i++ {
		rows[i] = cell
	}
	return strings.Join(rows, "\n")
}

func joinColumnsExact(left, mid, right string) string {
	lRows := strings.Split(left, "\n")
	mRows := strings.Split(mid, "\n")
	rRows := strings.Split(right, "\n")
	n := len(lRows)
	out := make([]string, n)
	for i := 0; i < n; i++ {
		var mr, rr string
		if i < len(mRows) {
			mr = mRows[i]
		}
		if i < len(rRows) {
			rr = rRows[i]
		}
		out[i] = lRows[i] + mr + rr
	}
	return strings.Join(out, "\n")
}

func (m Model) renderFooterRows(w int) []string {
	padX := 3
	if w < 72 {
		padX = 1
	}

	switch m.mode {
	case modeConfirmDelete:
		sel := m.targetArtifactForAction()
		lbl := ""
		if sel != nil {
			lbl = fmt.Sprintf("%s on %s", sel.Kind, leaf.HumanRef(sel.PrimaryRef()))
		}
		return []string{
			RuleLine(m.pal.BgSumi, m.pal.Vermilion, "─", w, 0),
			RenderLR(m.pal.BgSumi, w, padX,
				[]Span{
					SB("Delete "+lbl+"?  ", m.pal.SumiAnchor),
					SB("y", m.pal.SumiText), S(" confirm   ", m.pal.SumiMuted),
					SB("n", m.pal.SumiText), S(" cancel", m.pal.SumiMuted),
				},
				nil,
			),
		}

	case modeAddNote, modeAddMark, modeAddXref, modeAddRead:
		return m.renderComposerRows(w, padX)
	}

	rule := RuleLine(m.pal.BgFooter, m.pal.Crease, "─", w, 0)
	keys := []struct{ k, v string }{
		{"/", "omnibox"},
		{"p", "pull"},
		{"V", "range"},
		{"n", "note"},
		{"m", "mark"},
		{"x", "xref"},
		{"r", "read"},
		{"y", "copy"},
		{"v", "verify"},
		{"s", ".leaf"},
		{"?", "help"},
		{"q", "quit"},
	}
	var left []Span
	for i, kv := range keys {
		if i > 0 {
			left = append(left, S("  ", m.pal.InkFaint))
		}
		left = append(left, SB(kv.k, m.pal.Ink), S(" "+kv.v, m.pal.InkSoft))
	}

	var right []Span
	if m.notice != "" {
		col := m.pal.OkGreen
		if m.noticeIsErr {
			col = m.pal.ErrorRed
		}
		right = append(right, SB(m.notice, col))
	} else if len(m.history) > 0 {
		right = append(right, S("⌫ back · t "+m.pal.Name, m.pal.InkFaint))
	} else {
		right = append(right, S("f filter · t "+m.pal.Name, m.pal.InkFaint))
	}

	return []string{
		rule,
		RenderLR(m.pal.BgFooter, w, padX, left, right),
	}
}

func (m Model) renderComposerRows(w, padX int) []string {
	bg := m.pal.BgSumi
	innerW := maxInt(24, w-padX*2)

	title := "NEW MARGIN NOTE"
	bodyLabel := "Note   "
	extraLabel := "Tags   "
	hint := "Tab/↑↓ field · ^Y pull verse text · Enter save · Esc"

	switch m.mode {
	case modeAddMark:
		st := markStylesCycle[m.markIdx]
		title = "NEW HIGHLIGHT · " + strings.ToUpper(st)
		bodyLabel = "Phrase "
		extraLabel = "Tags   "
		hint = "^S cycle color · ^Y pull verse text · Tab/↑↓ field · Enter save · Esc"
	case modeAddXref:
		rel := xrefRelsCycle[m.relIdx]
		title = "NEW CROSS-REFERENCE · " + strings.ToUpper(rel)
		bodyLabel = "Target "
		extraLabel = ""
		hint = "^R cycle relation · Tab/↑↓ field · Enter save · Esc"
	case modeAddRead:
		title = "LOG READING"
		bodyLabel = "Plan   "
		extraLabel = "Date   "
		hint = "Tab/↑↓ field · Enter save · Esc"
	}

	pulled, hasPulled := bible.LookupPassage(m.inputRef.Value())
	leftHdr := []Span{SB(title, m.pal.SumiAnchor)}
	if hasPulled {
		leftHdr = append(leftHdr,
			S("  ·  ", m.pal.SumiFaint),
			SB(pulled.HumanLabel, m.pal.SumiText),
			S(" (@"+pulled.CanonicalRef+")", m.pal.SumiMuted),
		)
	}

	// Phrase match badge in Mark mode
	if m.mode == modeAddMark && hasPulled {
		phrase := strings.TrimSpace(m.inputBody.Value())
		if phrase == "" {
			leftHdr = append(leftHdr, S("  ·  whole-verse mark", m.pal.SumiMuted))
		} else if phraseMatchesPassage(pulled.InlineText(), phrase) {
			leftHdr = append(leftHdr, S("  ·  ", m.pal.SumiFaint), SB("✓ matches BSB", m.pal.SumiOk))
		} else {
			leftHdr = append(leftHdr, S("  ·  custom quote", m.pal.GuideAmber))
		}
	}

	rows := []string{
		RuleLine(bg, m.pal.Vermilion, "─", w, 0),
		RenderLR(bg, w, padX, leftHdr, []Span{S(hint, m.pal.SumiFaint)}),
	}

	// Live multi-line pulled BSB text for ANY verse or passage typed into Passage!
	if hasPulled {
		wrapped := WrapPlainSpans("“"+pulled.InlineText()+"”", maxInt(20, innerW-2), m.pal.SumiMuted, true)
		maxPreview := minInt(3, len(wrapped))
		for i := 0; i < maxPreview; i++ {
			lineSpans := wrapped[i]
			if i == maxPreview-1 && len(wrapped) > maxPreview {
				lineSpans = append(lineSpans, S(" …", m.pal.SumiFaint))
			}
			var r []Span
			r = append(r, S(strings.Repeat(" ", padX+2), m.pal.SumiFaint))
			r = append(r, lineSpans...)
			rows = append(rows, RenderLine(bg, w, r...))
		}
	} else if strings.TrimSpace(m.inputRef.Value()) != "" {
		rows = append(rows, RenderLine(bg, w,
			S(strings.Repeat(" ", padX+2), m.pal.SumiFaint),
			S("Type any passage reference (e.g. jn 3:16, rom 8:28-30, isa 52:13-53:12)…", m.pal.GuideAmber),
		))
	}

	// Live target passage pull when linking a cross-reference!
	if m.mode == modeAddXref && strings.TrimSpace(m.inputBody.Value()) != "" {
		if ppTo, ok := bible.LookupPassage(m.inputBody.Value()); ok {
			rows = append(rows, RenderLine(bg, w,
				S(strings.Repeat(" ", padX+2), m.pal.SumiFaint),
				SB("→ "+ppTo.HumanLabel+": ", m.pal.SumiOk),
				SI(TruncateCells(ppTo.InlineText(), maxInt(16, innerW-CellWidth(ppTo.HumanLabel)-8)), m.pal.SumiMuted),
			))
		}
	}

	rows = append(rows, RuleLine(bg, m.pal.SumiRule, "─", w, padX))

	renderField := func(idx int, label, val, placeholder string) string {
		active := m.focusField == idx
		rowBg := bg
		caret := S("  ", m.pal.SumiFaint)
		lblSpan := S(label+"  ", m.pal.SumiMuted)
		if active {
			rowBg = m.pal.BgSumiFocus
			caret = SB("▎ ", m.pal.SumiAnchor)
			lblSpan = SB(label+"  ", m.pal.SumiAnchor)
		}
		var spans []Span
		spans = append(spans, S(strings.Repeat(" ", padX), m.pal.SumiFaint), caret, lblSpan)
		if val == "" && !active {
			spans = append(spans, S(placeholder, m.pal.SumiFaint))
		} else if active {
			spans = append(spans, SB(val, m.pal.SumiText), SB("▏", m.pal.SumiAnchor))
			if val == "" {
				spans = append(spans, S(" "+placeholder, m.pal.SumiFaint))
			}
		} else {
			spans = append(spans, S(val, m.pal.SumiText))
		}
		return RenderLine(rowBg, w, spans...)
	}

	rows = append(rows, renderField(0, "Passage", m.inputRef.Value(), m.inputRef.Placeholder))
	rows = append(rows, renderField(1, bodyLabel, m.inputBody.Value(), m.inputBody.Placeholder))
	if extraLabel != "" {
		rows = append(rows, renderField(2, extraLabel, m.inputExtra.Value(), m.inputExtra.Placeholder))
	}

	return rows
}

func phraseMatchesPassage(passageText, phrase string) bool {
	_, ok := leaf.FindPhraseSpan(passageText, phrase)
	return ok
}

func (m Model) renderHelpSheet(w, h int) string {
	bg := m.pal.BgScripture
	padX := maxInt(3, (w-78)/2)
	measure := minInt(78, w-padX*2)

	entries := []struct{ section, k, desc string }{
		{"READING & NAVIGATION", "", ""},
		{"", "j / k  or  ↑ / ↓", "Step verse-by-verse (Scripture) or entry-by-entry (Margin Leaf)"},
		{"", "[ / ]  or  , / .", "Turn to previous or next Bible chapter across all 66 books"},
		{"", "Tab  or  ← / →", "Move focus between Printed Scripture (left) and Margin Leaf (right)"},
		{"", "/  or  p", "Omnibox / Pull text for any verse or passage (jn 3:16, isa 52:13-53:12)"},
		{"", "V  or  J / K", "Select a multi-verse passage span for notes, highlights, xrefs, or copy"},
		{"", "y  (or ^Y)", "Pull & copy BSB text of active verse, selected range, or xref target"},
		{"", "Enter / Backspace", "Follow cross-reference or [[REF]] link / return to previous passage"},
		{"STUDY & PROVENANCE", "", ""},
		{"", "n / m / x / r", "Add note, mark, xref, or read on any verse/passage (edit Passage field!)"},
		{"", "v", "Verify AI-proposed annotation as human (preserves original by ai:* credit)"},
		{"", "d", "Delete focused annotation (with confirmation)"},
		{"", "f  or  1–7", "Filter Margin Leaf (All, Marks, Notes, Xrefs, Reads, Proposed, Chains)"},
		{"RAW .LEAF & APPEARANCE", "", ""},
		{"", "s", "Cycle Matte Sumi Ink raw .leaf pane (Split → Full → Hidden)"},
		{"", "e", "Edit raw .leaf file directly in $EDITOR (atomic local save or remote PUT)"},
		{"", "t / R", "Toggle Paper ↔ Ink theme / manual refresh (304 ETag check on remote)"},
	}

	var rows []string
	rows = append(rows, FillBg(bg, w))
	rows = append(rows, renderMeasureLR(bg, w, padX, measure,
		[]Span{SB("INTERLEAF KEYBOARD REFERENCE", m.pal.Ink)},
		[]Span{S("Esc or ? to close", m.pal.InkFaint)},
	))
	rows = append(rows, renderMeasureRule(bg, m.pal.Vermilion, w, padX, measure))

	for _, e := range entries {
		if e.section != "" {
			rows = append(rows, FillBg(bg, w))
			rows = append(rows, renderMeasureLR(bg, w, padX, measure,
				[]Span{SB(e.section, m.pal.VermilionInk)},
				nil,
			))
			continue
		}
		keyCol := PadRightCells(e.k, 20)
		rows = append(rows, renderMeasureLR(bg, w, padX, measure,
			[]Span{
				SB(keyCol, m.pal.Ink),
				S(e.desc, m.pal.InkSoft),
			},
			nil,
		))
	}

	for len(rows) < h {
		rows = append(rows, FillBg(bg, w))
	}
	return strings.Join(rows[:h], "\n")
}

// --- pure helpers ---

func artifactPreview(a leaf.Artifact) string {
	switch a.Kind {
	case "mark":
		if a.Quote != nil && *a.Quote != "" {
			return "“" + *a.Quote + "”"
		}
		if len(a.Tags) > 0 {
			return strings.Join(a.Tags, " ")
		}
		return leaf.HumanRef(a.Ref)
	case "note":
		first := strings.SplitN(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n", 2)[0]
		return strings.TrimSpace(strings.TrimPrefix(first, "- "))
	case "xref":
		arrow := "→"
		if a.Bidirectional {
			arrow = "↔"
		}
		return fmt.Sprintf("%s %s (%s)", arrow, leaf.HumanRef(a.To), a.Rel)
	case "read":
		if a.Plan != nil && *a.Plan != "" {
			return fmt.Sprintf("Read %s (%s)", a.Date, *a.Plan)
		}
		return "Read " + a.Date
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

func derefPtr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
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
