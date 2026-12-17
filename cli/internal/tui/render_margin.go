package tui

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/internal/leaf"
)

type sourceDrawerMode int

const (
	sourceSplit sourceDrawerMode = iota
	sourceFull
	sourceHidden
)

var (
	reWikilink = regexp.MustCompile(`\[\[([A-Za-z0-9._:-]+)\]\]`)
	reStrongs  = regexp.MustCompile(`\b([GH]\d{3,5})\b`)
)

// renderRightLeaf renders the right interleaved study sheet:
// Top zone = calm Washi Paper Margin Leaf; Bottom zone = Matte Sumi Ink raw .leaf.
func (m Model) renderRightLeaf(w, h int) string {
	mode := m.sourceMode
	if m.activeTab == TabSource {
		mode = sourceFull
	} else if h < 18 && mode == sourceSplit {
		mode = sourceHidden
	}

	switch mode {
	case sourceFull:
		return m.renderSumiSourceZone(w, h, true)
	case sourceHidden:
		return m.renderMarginNotesZone(w, h)
	default:
		sumiH := clampInt(h*36/100, 7, 16)
		marginH := h - sumiH - 1
		if marginH < 8 {
			return m.renderMarginNotesZone(w, h)
		}
		top := m.renderMarginNotesZone(w, marginH)
		fold := RuleLine(m.pal.BgSumi, m.pal.Vermilion, "─", w, 0)
		bot := m.renderSumiSourceZone(w, sumiH, false)
		return top + "\n" + fold + "\n" + bot
	}
}

func (m Model) renderMarginNotesZone(w, h int) string {
	bg := m.pal.BgMargin
	leftPad := 3
	minRightPad := 3
	if w < 50 {
		leftPad = 1
		minRightPad = 1
	}
	avail := w - leftPad - minRightPad
	measure := minInt(62, maxInt(22, avail))

	// Masthead (3 rows aligned horizontally at 0-row seam with Scripture masthead)
	headerRows := m.renderMarginMasthead(w, leftPad, measure)
	bodyH := maxInt(2, h-len(headerRows))

	var rows []string
	activeStart, activeEnd := -1, -1

	if m.activeTab == TabChains {
		rows, activeStart, activeEnd = m.renderChainsMarginRows(w, leftPad, measure)
	} else if len(m.filtered) == 0 {
		rows = m.renderBlankMarginRows(w, leftPad, measure)
	} else {
		rows, activeStart, activeEnd = m.renderGroupedArtifactRows(w, leftPad, measure)
	}

	scroll := m.computeScriptureScroll(len(rows), bodyH, activeStart, activeEnd)
	out := make([]string, 0, h)
	out = append(out, headerRows...)
	for i := 0; i < bodyH; i++ {
		idx := scroll + i
		if idx >= 0 && idx < len(rows) {
			out = append(out, rows[idx])
		} else {
			out = append(out, FillBg(bg, w))
		}
	}
	return strings.Join(out, "\n")
}

func (m Model) renderMarginMasthead(w, leftPad, measure int) []string {
	bg := m.pal.BgMargin
	scopeLbl := bible.ChapterTitle(m.book, m.chapter)
	heading := "MARGIN LEAF"
	if m.isGlobalFilterActive() {
		scopeLbl = "All Passages"
	}
	switch m.activeTab {
	case TabMarks:
		heading = "HIGHLIGHTS"
	case TabNotes:
		heading = "MARGIN NOTES"
	case TabXrefs:
		heading = "CROSS-REFS"
	case TabReads:
		heading = "READING LOG"
	case TabProposed:
		heading = "PROPOSED REVIEW"
	case TabChains:
		heading = "STUDY CHAINS"
	}

	left := []Span{
		SB(heading, m.pal.Ink),
		S(" · "+scopeLbl, m.pal.InkSoft),
	}
	if m.queryExpr != "" {
		left = append(left, S(" · ", m.pal.InkFaint), SB("/"+m.queryExpr, m.pal.VermilionInk))
	}

	var right []Span
	if m.activeTab == TabChains && m.doc != nil {
		right = append(right, S(fmt.Sprintf("%d chains", len(m.doc.Chains)), m.pal.InkFaint))
	} else {
		cnt := len(m.filtered)
		noun := "entries"
		if cnt == 1 {
			noun = "entry"
		}
		right = append(right, S(fmt.Sprintf("%d %s", cnt, noun), m.pal.InkFaint))
	}
	if m.focusPane == paneMargin {
		right = append(right, S("  ", m.pal.InkFaint), Pill(" FOCUS ", m.pal.BgScripture, m.pal.Vermilion, true))
	}

	return []string{
		FillBg(bg, w),
		renderMeasureLR(bg, w, leftPad, measure, left, right),
		renderMeasureRule(bg, m.pal.HairlineMargin, w, leftPad, measure),
	}
}

func (m Model) renderGroupedArtifactRows(w, leftPad, measure int) ([]string, int, int) {
	bg := m.pal.BgMargin
	rightPad := maxInt(0, w-leftPad-measure)

	var rows []string
	activeStart, activeEnd := -1, -1

	curVerseRef := fmt.Sprintf("%s.%d.%d", m.book, m.chapter, m.verse)
	lastGroupRef := ""

	// Compact chapter-level reads into a single summary strip when in TabAll
	var collapsedReads []leaf.Artifact
	if m.activeTab == TabAll {
		for _, a := range m.filtered {
			if a.Kind == "read" {
				collapsedReads = append(collapsedReads, a)
			}
		}
	}
	emittedReads := false

	for idx, a := range m.filtered {
		if m.activeTab == TabAll && a.Kind == "read" && emittedReads {
			continue
		}

		ref := a.PrimaryRef()
		verseSynced := m.artifactMatchesCurrentVerse(ref, curVerseRef)
		isCursor := m.focusPane == paneMargin && idx == m.cursor

		// Emit passage group header whenever anchor reference changes
		if ref != lastGroupRef {
			if len(rows) > 0 {
				rows = append(rows, FillBg(bg, w))
			}
			lastGroupRef = ref
			hdrSpans := []Span{
				SB(leaf.HumanRef(ref), m.pal.Ink),
				S("  @"+ref, m.pal.VermilionInk),
			}
			bar := S("  ", m.pal.InkFaint)
			if verseSynced {
				bar = SB("▎ ", m.pal.Vermilion)
			}
			rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, bar, hdrSpans))
		}

		if m.activeTab == TabAll && a.Kind == "read" {
			emittedReads = true
			var parts []string
			for _, rd := range collapsedReads {
				if rd.Plan != nil && *rd.Plan != "" {
					parts = append(parts, fmt.Sprintf("%s (%s)", rd.Date, *rd.Plan))
				} else {
					parts = append(parts, rd.Date)
				}
			}
			readText := "✓ Read " + strings.Join(parts, " · ")
			for _, wl := range WrapPlainSpans(readText, measure-3, m.pal.OkGreen, false) {
				rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), wl))
			}
			continue
		}

		itemStart := len(rows)
		cardBg := bg
		if isCursor {
			cardBg = m.pal.BgMarginFoc
		} else if verseSynced && m.focusPane == paneScripture {
			cardBg = m.pal.BgMarginFoc
		}

		headBar := S("  ", m.pal.InkFaint)
		contBar := S("  ", m.pal.InkFaint)
		if isCursor {
			headBar = SB("▎ ", m.pal.Vermilion)
			contBar = SB("▎ ", m.pal.Vermilion)
		} else if a.IsProposed() {
			headBar = SB("◆ ", m.pal.AIViolet)
			if verseSynced {
				contBar = S("│ ", m.pal.Vermilion)
			} else {
				contBar = S("│ ", m.pal.AIViolet)
			}
		} else if verseSynced {
			headBar = S("│ ", m.pal.Vermilion)
			contBar = S("│ ", m.pal.Vermilion)
		}

		innerW := maxInt(16, measure-2)
		itemLines := m.formatArtifactCardLines(a, innerW)
		for li, spLine := range itemLines {
			b := contBar
			if li == 0 {
				b = headBar
			}
			rows = append(rows, renderMarginBlockLine(bg, cardBg, w, leftPad, rightPad, measure, b, spLine))
		}

		if isCursor || (m.focusPane == paneScripture && verseSynced && activeStart < 0) {
			activeStart = itemStart
			activeEnd = len(rows) - 1
		}
	}

	// Append any study chains passing through this chapter in TabAll
	if m.activeTab == TabAll && !m.isGlobalFilterActive() && m.doc != nil {
		chScope := fmt.Sprintf("%s.%d", m.book, m.chapter)
		for _, c := range m.doc.Chains {
			touches := false
			for _, r := range c.Refs {
				if leaf.RefInScope(r, chScope) {
					touches = true
					break
				}
			}
			if !touches {
				continue
			}
			if len(rows) > 0 {
				rows = append(rows, FillBg(bg, w))
			}
			hdr := []Span{
				SB("Chain · "+c.Name, m.pal.Ink),
				S("  ("+c.Rel+")", m.pal.GuideAmber),
			}
			rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), hdr))
			var chainSpans []Span
			for ri, r := range c.Refs {
				if ri > 0 {
					chainSpans = append(chainSpans, S(" → ", m.pal.InkFaint))
				}
				if leaf.RefInScope(r, chScope) {
					chainSpans = append(chainSpans, SB(leaf.HumanRef(r), m.pal.VermilionInk))
				} else {
					chainSpans = append(chainSpans, S(leaf.HumanRef(r), m.pal.InkSoft))
				}
			}
			for _, wl := range WrapStyledSpans(chainSpans, maxInt(16, measure-2)) {
				rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), wl))
			}
		}
	}

	return rows, activeStart, activeEnd
}

func (m Model) formatArtifactCardLines(a leaf.Artifact, width int) [][]Span {
	var lines [][]Span

	switch a.Kind {
	case "mark":
		hBg, hFg, ul := m.pal.HighlightColors(a.Style)
		var lead []Span
		if ul {
			lead = append(lead, Span{Text: "underline", Fg: m.pal.Ink, Underline: true, Bold: true})
		} else {
			lead = append(lead, Pill(" "+a.Style+" ", hFg, hBg, true))
		}
		if a.Quote != nil && *a.Quote != "" {
			lead = append(lead, S("  ", m.pal.InkSoft), SI("“"+*a.Quote+"”", m.pal.Ink))
		}
		for _, tag := range a.Tags {
			lead = append(lead, S(" "+tag, m.pal.VermilionInk))
		}
		lines = append(lines, WrapStyledSpans(lead, width)...)
		if a.IsProposed() || a.Blame.VerifiedBy != nil {
			lines = append(lines, m.formatProvenanceLine(a, false))
		}

	case "xref":
		arrow := "→"
		if a.Bidirectional {
			arrow = "↔"
		}
		row := []Span{
			SB(arrow+" "+leaf.HumanRef(a.To), m.pal.VermilionInk),
			S("  @"+a.To, m.pal.InkFaint),
			S(" · "+a.Rel, m.pal.GuideAmber),
		}
		lines = append(lines, WrapStyledSpans(row, width)...)
		if pp, ok := bible.LookupPassage(a.To); ok {
			excerpt := TruncateCells(pp.InlineText(), maxInt(18, width-2))
			lines = append(lines, []Span{SI("  "+excerpt, m.pal.InkSoft)})
		}
		if a.IsProposed() || a.Blame.VerifiedBy != nil {
			lines = append(lines, m.formatProvenanceLine(a, false))
		}

	case "note":
		rawLines := strings.Split(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n")
		for _, rl := range rawLines {
			trimmed := strings.TrimSpace(rl)
			if trimmed == "" {
				continue
			}
			prefix := ""
			if strings.HasPrefix(trimmed, "- ") {
				prefix = "• "
				trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, "- "))
			}
			rich := m.tokenizeNoteProse(prefix + trimmed)
			lines = append(lines, WrapStyledSpans(rich, width)...)
		}
		lines = append(lines, WrapStyledSpans(m.formatProvenanceLine(a, true), width)...)

	case "read":
		row := []Span{
			SB("✓ Read "+a.Date, m.pal.OkGreen),
		}
		if a.Plan != nil && *a.Plan != "" {
			row = append(row, S(" · "+*a.Plan, m.pal.InkSoft))
		}
		lines = append(lines, WrapStyledSpans(row, width)...)
	}

	return lines
}

func (m Model) tokenizeNoteProse(s string) []Span {
	// Highlight [[REF]] wikilinks in VermilionInk and Strong's (G2631 / H430) in GuideAmber
	var spans []Span
	last := 0
	matches := reWikilink.FindAllStringSubmatchIndex(s, -1)
	for _, loc := range matches {
		if loc[0] > last {
			spans = append(spans, m.tokenizeStrongs(s[last:loc[0]])...)
		}
		ref := s[loc[2]:loc[3]]
		spans = append(spans, SB(leaf.HumanRef(ref), m.pal.VermilionInk))
		last = loc[1]
	}
	if last < len(s) {
		spans = append(spans, m.tokenizeStrongs(s[last:])...)
	}
	return spans
}

func (m Model) tokenizeStrongs(s string) []Span {
	var spans []Span
	last := 0
	for _, loc := range reStrongs.FindAllStringIndex(s, -1) {
		if loc[0] > last {
			spans = append(spans, S(s[last:loc[0]], m.pal.Ink))
		}
		spans = append(spans, S(s[loc[0]:loc[1]], m.pal.GuideAmber))
		last = loc[1]
	}
	if last < len(s) {
		spans = append(spans, S(s[last:], m.pal.Ink))
	}
	return spans
}

func (m Model) formatProvenanceLine(a leaf.Artifact, includeHuman bool) []Span {
	var out []Span
	if a.IsProposed() {
		out = append(out,
			Pill(" PROPOSED ", m.pal.AIViolet, m.pal.AIBg, true),
			S(" "+a.Blame.By+" · press v to verify", m.pal.AIViolet),
		)
	} else if a.Blame.VerifiedBy != nil {
		out = append(out,
			Pill(" VERIFIED ", m.pal.OkGreen, m.pal.OkBg, true),
			S(" "+*a.Blame.VerifiedBy+" · by "+a.Blame.By, m.pal.InkSoft),
		)
	} else if includeHuman {
		out = append(out, S(a.Blame.By, m.pal.InkFaint))
		if a.Blame.Date != nil && *a.Blame.Date != "" {
			out = append(out, S(" · "+*a.Blame.Date, m.pal.InkFaint))
		}
	}
	for _, tag := range a.Tags {
		if len(out) > 0 {
			out = append(out, S(" ", m.pal.InkFaint))
		}
		out = append(out, S(tag, m.pal.VermilionInk))
	}
	return out
}

func (m Model) renderBlankMarginRows(w, leftPad, measure int) []string {
	bg := m.pal.BgMargin
	rightPad := maxInt(0, w-leftPad-measure)
	var rows []string

	curRef := m.selectedCanonicalRef()
	curHuman := leaf.HumanRef(curRef)

	msg := fmt.Sprintf("Blank interleaved leaf — no annotations on %s yet.", bible.ChapterTitle(m.book, m.chapter))
	if m.queryExpr != "" {
		msg = fmt.Sprintf("No annotations match “%s”. Press Esc to clear filter.", m.queryExpr)
	} else if m.activeTab == TabProposed {
		msg = "All AI-proposed annotations have been verified."
	}

	rows = append(rows, FillBg(bg, w))
	for _, wl := range WrapPlainSpans(msg, measure-2, m.pal.InkSoft, true) {
		rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), wl))
	}

	rows = append(rows, FillBg(bg, w))
	actions := []struct{ key, desc string }{
		{"n / m / x", "Add note, highlight, or cross-reference on " + curHuman},
		{"V  or  J/K", "Select a multi-verse passage range"},
		{"y / p", "Copy " + curHuman + " text / pull any verse or passage"},
		{"r", "Log " + bible.ChapterTitle(m.book, m.chapter) + " as read"},
		{"/", "Open Omnibox to jump passages or search"},
	}
	for _, act := range actions {
		sp := []Span{
			SB(act.key, m.pal.VermilionInk),
			S("  "+act.desc, m.pal.InkSoft),
		}
		rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), sp))
	}

	// Show studied passages elsewhere in the .leaf notebook so nothing feels lost!
	passages := m.studiedChaptersSummary()
	if len(passages) > 0 {
		rows = append(rows, FillBg(bg, w))
		rows = append(rows, renderMeasureRule(bg, m.pal.HairlineMargin, w, leftPad, measure))
		rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), []Span{
			SB("ELSEWHERE IN THIS .LEAF", m.pal.InkSoft),
			S("  (press / to jump)", m.pal.InkFaint),
		}))
		for _, ps := range passages {
			rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), []Span{
				SB(ps.label, m.pal.VermilionInk),
				S("  "+ps.summary, m.pal.InkSoft),
			}))
		}
	}

	return rows
}

func (m Model) renderChainsMarginRows(w, leftPad, measure int) ([]string, int, int) {
	bg := m.pal.BgMargin
	rightPad := maxInt(0, w-leftPad-measure)
	var rows []string
	activeStart, activeEnd := 0, 0

	if m.doc == nil || len(m.doc.Chains) == 0 {
		rows = append(rows, FillBg(bg, w))
		rows = append(rows, renderMarginBlockLine(bg, bg, w, leftPad, rightPad, measure, S("  ", m.pal.InkFaint), []Span{
			SI("No thematic chains defined in this .leaf file.", m.pal.InkSoft),
		}))
		return rows, 0, 0
	}

	for ci, c := range m.doc.Chains {
		if ci > 0 {
			rows = append(rows, FillBg(bg, w))
		}
		selected := ci == m.cursor
		cardBg := bg
		bar := S("  ", m.pal.InkFaint)
		if selected {
			cardBg = m.pal.BgMarginFoc
			bar = SB("▎ ", m.pal.Vermilion)
			activeStart = len(rows)
		}
		rows = append(rows, renderMarginBlockLine(bg, cardBg, w, leftPad, rightPad, measure, bar, []Span{
			SB(c.Name, m.pal.Ink),
			S("  "+c.Rel+" · "+c.Blame.By, m.pal.GuideAmber),
		}))
		for idx, r := range c.Refs {
			step := []Span{
				S(fmt.Sprintf("  %d. ", idx+1), m.pal.InkFaint),
				SB(leaf.HumanRef(r), m.pal.VermilionInk),
				S("  @"+r, m.pal.InkFaint),
			}
			rows = append(rows, renderMarginBlockLine(bg, cardBg, w, leftPad, rightPad, measure, bar, step))
		}
		if selected {
			activeEnd = len(rows) - 1
		}
	}
	return rows, activeStart, activeEnd
}

func renderMarginBlockLine(outerBg, cardBg lipgloss.Color, totalW, leftPad, rightPad, measure int, bar Span, content []Span) string {
	var row []Span
	if leftPad > 0 {
		row = append(row, Span{Text: strings.Repeat(" ", leftPad), Bg: outerBg})
	}
	bar.Bg = cardBg
	row = append(row, bar)
	barW := CellWidth(bar.Text)
	innerW := maxInt(1, measure-barW)
	trimmed := TruncateSpans(content, innerW)
	used := 0
	for _, sp := range trimmed {
		if sp.Bg == "" {
			sp.Bg = cardBg
		}
		row = append(row, sp)
		used += CellWidth(sp.Text)
	}
	if used < innerW {
		row = append(row, Span{Text: strings.Repeat(" ", innerW-used), Bg: cardBg})
	}
	if rightPad > 0 {
		row = append(row, Span{Text: strings.Repeat(" ", rightPad), Bg: outerBg})
	}
	return RenderLine(outerBg, totalW, row...)
}

// --- Matte Sumi Ink Raw .leaf Source Zone (DESIGN.md §1 & §3.A) ---

func (m Model) renderSumiSourceZone(w, h int, fullHeight bool) string {
	bg := m.pal.BgSumi
	src := m.raw
	if strings.TrimSpace(src) == "" && m.doc != nil {
		src = leaf.Format(m.doc)
	}
	rawLines := strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n")
	for len(rawLines) > 1 && rawLines[len(rawLines)-1] == "" {
		rawLines = rawLines[:len(rawLines)-1]
	}

	focusStart, focusEnd := m.focusedSourceLineRange(rawLines)

	// Header row inside Matte Sumi Ink
	info := m.st.Info()
	leftHdr := []Span{
		SB(".LEAF SOURCE", m.pal.SumiAnchor),
		S(" · "+info.Label, m.pal.SumiMuted),
	}
	if focusStart > 0 {
		if focusEnd > focusStart {
			leftHdr = append(leftHdr, S(fmt.Sprintf(" · L%02d–%02d", focusStart, focusEnd), m.pal.SumiFaint))
		} else {
			leftHdr = append(leftHdr, S(fmt.Sprintf(" · L%02d", focusStart), m.pal.SumiFaint))
		}
	}
	modeHint := "s expand · e $EDITOR"
	if fullHeight {
		modeHint = "j/k scroll · s split/hide · e $EDITOR"
	}
	rightHdr := []Span{S(modeHint, m.pal.SumiFaint)}

	out := make([]string, 0, h)
	out = append(out, RenderLR(bg, w, 2, leftHdr, rightHdr))
	if h == 1 {
		return out[0]
	}
	out = append(out, RuleLine(bg, m.pal.SumiRule, "─", w, 2))
	bodyH := h - 2
	if bodyH <= 0 {
		return strings.Join(out, "\n")
	}

	scroll := m.srcScroll
	if !fullHeight && focusStart > 0 {
		scroll = clampInt(focusStart-2, 0, maxInt(0, len(rawLines)-bodyH))
	} else {
		scroll = clampInt(scroll, 0, maxInt(0, len(rawLines)-bodyH))
	}

	for i := 0; i < bodyH; i++ {
		lineIdx := scroll + i
		if lineIdx >= len(rawLines) {
			out = append(out, FillBg(bg, w))
			continue
		}
		lineNo := lineIdx + 1
		isFocus := focusStart > 0 && lineNo >= focusStart && lineNo <= focusEnd
		rowBg := bg
		gutterMark := S("  ", m.pal.SumiFaint)
		numFg := m.pal.SumiFaint
		if isFocus {
			rowBg = m.pal.BgSumiFocus
			gutterMark = SB("▎ ", m.pal.SumiAnchor)
			numFg = m.pal.SumiAnchor
		}

		var spans []Span
		spans = append(spans, gutterMark)
		spans = append(spans, S(fmt.Sprintf("%3d  ", lineNo), numFg))
		spans = append(spans, m.tokenizeSumiLeafLine(rawLines[lineIdx])...)
		out = append(out, RenderLine(rowBg, w, spans...))
	}
	return strings.Join(out, "\n")
}

func (m Model) focusedSourceLineRange(rawLines []string) (int, int) {
	// Determine which anchor ref is currently inspected
	targetRef := fmt.Sprintf("%s.%d.%d", m.book, m.chapter, m.verse)
	var targetLine int
	if m.focusPane == paneMargin && len(m.filtered) > 0 && m.cursor < len(m.filtered) {
		a := m.filtered[m.cursor]
		targetRef = a.PrimaryRef()
		targetLine = a.Line
	}

	if targetLine > 0 && targetLine <= len(rawLines) {
		end := targetLine
		for end < len(rawLines) {
			nxt := rawLines[end]
			if strings.HasPrefix(nxt, "    ") {
				end++
			} else {
				break
			}
		}
		return targetLine, end
	}

	// Otherwise locate the `@REF` block overlapping the active reader verse
	bestStart, bestEnd := 0, 0
	for i, rl := range rawLines {
		trimmed := strings.TrimSpace(rl)
		if !strings.HasPrefix(trimmed, "@") {
			continue
		}
		fields := strings.Fields(trimmed)
		blockRef := strings.TrimPrefix(fields[0], "@")
		if m.artifactMatchesCurrentVerse(blockRef, targetRef) {
			start := i + 1
			end := start
			for end < len(rawLines) {
				nxt := rawLines[end]
				if nxt == "" || (!strings.HasPrefix(nxt, " ") && !strings.HasPrefix(nxt, "\t")) {
					break
				}
				end++
			}
			bestStart, bestEnd = start, end
			// Prefer verse-specific block over whole-chapter `@ROM.8`
			if strings.Count(blockRef, ".") >= 2 {
				break
			}
		}
	}
	return bestStart, bestEnd
}

func (m Model) tokenizeSumiLeafLine(line string) []Span {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return nil
	}
	indentLen := len(line) - len(strings.TrimLeft(line, " \t"))
	var out []Span
	if indentLen > 0 {
		out = append(out, S(line[:indentLen], m.pal.SumiFaint))
	}
	rest := line[indentLen:]

	if strings.HasPrefix(rest, "//") || strings.HasPrefix(rest, "# ") {
		return append(out, SI(rest, m.pal.SumiFaint))
	}
	if strings.HasPrefix(rest, "@") {
		return append(out, SB(rest, m.pal.SumiAnchor))
	}

	// Tokenize words, quotes, [by ai:...], verified human:..., and #tags
	i := 0
	for i < len(rest) {
		ch := rest[i]
		if ch == '"' {
			j := i + 1
			esc := false
			for j < len(rest) {
				if esc {
					esc = false
				} else if rest[j] == '\\' {
					esc = true
				} else if rest[j] == '"' {
					j++
					break
				}
				j++
			}
			out = append(out, S(rest[i:j], m.pal.SumiText))
			i = j
			continue
		}
		if ch == '[' {
			j := strings.IndexByte(rest[i:], ']')
			if j > 0 {
				block := rest[i : i+j+1]
				out = append(out, m.tokenizeBracketMeta(block)...)
				i += j + 1
				continue
			}
		}
		if ch == ' ' || ch == '\t' {
			j := i + 1
			for j < len(rest) && (rest[j] == ' ' || rest[j] == '\t') {
				j++
			}
			out = append(out, S(rest[i:j], m.pal.SumiFaint))
			i = j
			continue
		}
		j := i + 1
		for j < len(rest) && rest[j] != ' ' && rest[j] != '\t' && rest[j] != '"' && rest[j] != '[' {
			j++
		}
		tok := rest[i:j]
		switch {
		case strings.HasPrefix(tok, "#"):
			out = append(out, S(tok, m.pal.SumiAnchor))
		case strings.HasPrefix(tok, "ai:"):
			out = append(out, SB(tok, m.pal.SumiAI))
		case strings.HasPrefix(tok, "human:"):
			out = append(out, S(tok, m.pal.SumiOk))
		case tok == "mark" || tok == "note" || tok == "note:" || tok == "xref" || tok == "read" ||
			tok == "chain" || tok == "rule" || tok == "where" || tok == "title" || tok == "v11n" ||
			tok == "by" || tok == "date" || tok == "->" || tok == "<->":
			out = append(out, S(tok, m.pal.SumiMuted))
		default:
			out = append(out, S(tok, m.pal.SumiText))
		}
		i = j
	}
	return out
}

func (m Model) tokenizeBracketMeta(block string) []Span {
	inner := block[1 : len(block)-1]
	parts := strings.Split(inner, ",")
	out := []Span{S("[", m.pal.SumiFaint)}
	for idx, p := range parts {
		if idx > 0 {
			out = append(out, S(",", m.pal.SumiFaint))
		}
		trim := strings.TrimSpace(p)
		lead := p[:len(p)-len(strings.TrimLeft(p, " "))]
		if lead != "" {
			out = append(out, S(lead, m.pal.SumiFaint))
		}
		switch {
		case strings.HasPrefix(trim, "by ai:"):
			out = append(out, S("by ", m.pal.SumiMuted), SB(strings.TrimPrefix(trim, "by "), m.pal.SumiAI))
		case strings.HasPrefix(trim, "verified "):
			out = append(out, SB(trim, m.pal.SumiOk))
		default:
			out = append(out, S(trim, m.pal.SumiMuted))
		}
	}
	out = append(out, S("]", m.pal.SumiFaint))
	return out
}

type studiedPassageChip struct {
	book    string
	chapter int
	label   string
	summary string
}

func (m Model) studiedChaptersSummary() []studiedPassageChip {
	if m.doc == nil {
		return nil
	}
	type counts struct {
		book  string
		ch    int
		total int
		prop  int
	}
	var order []string
	byKey := make(map[string]*counts)
	for _, a := range m.doc.VisibleArtifacts() {
		pt, ok := bible.ParsePassage(a.PrimaryRef())
		if !ok {
			continue
		}
		if pt.Book == m.book && pt.Chapter == m.chapter {
			continue
		}
		key := fmt.Sprintf("%s.%d", pt.Book, pt.Chapter)
		c, exists := byKey[key]
		if !exists {
			c = &counts{book: pt.Book, ch: pt.Chapter}
			byKey[key] = c
			order = append(order, key)
		}
		c.total++
		if a.IsProposed() {
			c.prop++
		}
	}
	var out []studiedPassageChip
	for _, k := range order {
		c := byKey[k]
		sum := fmt.Sprintf("%d entries", c.total)
		if c.total == 1 {
			sum = "1 entry"
		}
		if c.prop > 0 {
			sum += fmt.Sprintf(" · %d proposed", c.prop)
		}
		out = append(out, studiedPassageChip{
			book:    c.book,
			chapter: c.ch,
			label:   bible.ChapterTitle(c.book, c.ch),
			summary: sum,
		})
		if len(out) >= 6 {
			break
		}
	}
	return out
}

func firstVerseOfRef(ref string) string {
	pt, ok := bible.ParsePassage(ref)
	if !ok {
		return ref
	}
	v := pt.VerseStart
	if v <= 0 {
		v = 1
	}
	return fmt.Sprintf("%s.%d.%d", pt.Book, pt.Chapter, v)
}
