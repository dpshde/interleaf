package tui

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/internal/leaf"
)

type verseRenderMeta struct {
	hasHuman    bool
	hasProposed bool
	marks       []leaf.Artifact
}

type scriptureRow struct {
	verseNum int // 0 for non-verse rows (headers, headings, blank lines)
	rendered string
}

// renderScriptureLeaf renders the left printed Scripture page on Fold White / Ink.
func (m Model) renderScriptureLeaf(w, h int) string {
	bg := m.pal.BgScripture
	ch := bible.GetChapter(m.book, m.chapter)
	if ch == nil {
		empty := make([]string, h)
		for i := 0; i < h; i++ {
			empty[i] = FillBg(bg, w)
		}
		return strings.Join(empty, "\n")
	}

	// Comfortable book reading measure (max 64ch), anchored cleanly toward the
	// center spine crease on wide terminals (DESIGN.md §4 & §5).
	rightPad := 3
	minLeftPad := 3
	if w < 54 {
		rightPad = 1
		minLeftPad = 1
	}
	avail := w - minLeftPad - rightPad
	measure := minInt(64, maxInt(24, avail))
	// Anchor toward the center crease: extra margin goes primarily to outer left edge
	extra := maxInt(0, avail-measure)
	leftPad := minLeftPad + (extra * 2 / 3)
	rightPad = w - leftPad - measure

	// Index chapter study metadata per verse
	vMeta := m.indexChapterVerseMeta(ch)
	reads := m.chapterReads()

	// Fixed 3-row chapter masthead at top of the Scripture page
	headerRows := m.renderChapterMasthead(w, leftPad, measure, ch, reads)
	bodyH := maxInt(2, h-len(headerRows))

	// Build scrollable typeset Scripture lines (pure printed Scripture + inline marks)
	var content []scriptureRow
	activeStart, activeEnd := -1, -1

	for bi, blk := range ch.Blocks {
		if blk.Kind == "heading" {
			if len(content) > 0 && content[len(content)-1].verseNum != 0 {
				content = append(content, scriptureRow{verseNum: 0, rendered: FillBg(bg, w)})
			}
			hLines := WrapPlainSpans(blk.Heading, maxInt(16, measure-5), m.pal.VermilionInk, false)
			for _, hl := range hLines {
				for idx := range hl {
					hl[idx].Bold = true
				}
				var row []Span
				row = append(row, Span{Text: strings.Repeat(" ", leftPad+5)})
				row = append(row, hl...)
				content = append(content, scriptureRow{
					verseNum: 0,
					rendered: RenderLine(bg, w, row...),
				})
			}
			continue
		}

		// Paragraph or poetry block
		if bi > 0 && len(content) > 0 && ch.Blocks[bi-1].Kind != "heading" {
			content = append(content, scriptureRow{verseNum: 0, rendered: FillBg(bg, w)})
		}

		poetryIndent := 0
		if blk.Poetry {
			poetryIndent = 2
		}

		// Gutter geometry inside `measure`:
		// [marker 2ch: "▎ " / "● " / "◆ " / "  "] + [vNum 3ch: " 1 "] + [poetryIndent] + [prose]
		gutterW := 5 + poetryIndent
		proseW := maxInt(16, measure-gutterW)
		selStart, selEnd := m.selectedVerseRange()

		for _, v := range blk.Verses {
			isFocused := v.Num >= selStart && v.Num <= selEnd
			isCursorHead := v.Num == m.verse
			vm := vMeta[v.Num]

			rowBg := bg
			if isFocused {
				rowBg = m.pal.BgScriptureFoc
			}

			// Margin indicator glyph
			marker := Span{Text: "  "}
			if isFocused {
				if m.focusPane == paneScripture {
					marker = SB("▎ ", m.pal.Vermilion)
				} else {
					marker = S("▎ ", m.pal.InkFaint)
				}
			} else if vm.hasProposed {
				marker = SB("◆ ", m.pal.AIViolet)
			} else if vm.hasHuman {
				marker = S("● ", m.pal.Vermilion)
			}

			numFg := m.pal.InkFaint
			numBold := false
			if isFocused || vm.hasHuman {
				numFg = m.pal.VermilionInk
				numBold = true
			} else if vm.hasProposed {
				numFg = m.pal.AIViolet
				numBold = true
			}
			numStr := PadLeftCells(strconv.Itoa(v.Num), 2) + " "
			vNumSpan := Span{Text: numStr, Fg: numFg, Bold: numBold}

			styledVerse := m.highlightVerseSpans(v.Text, vm.marks)
			wrapped := WrapStyledSpans(styledVerse, proseW)

			startIdx := len(content)
			for li, lineSpans := range wrapped {
				var row []Span
				// Outer left paper margin stays calm BgScripture; focus wash wraps inside the reading column!
				if leftPad > 0 {
					row = append(row, Span{Text: strings.Repeat(" ", leftPad), Bg: bg})
				}
				if li == 0 {
					mSp := marker
					mSp.Bg = rowBg
					nSp := vNumSpan
					nSp.Bg = rowBg
					row = append(row, mSp, nSp)
				} else {
					if isFocused && m.focusPane == paneScripture {
						row = append(row, Span{Text: "▎ ", Fg: m.pal.Vermilion, Bg: rowBg, Bold: true})
					} else if isFocused {
						row = append(row, Span{Text: "▎ ", Fg: m.pal.InkFaint, Bg: rowBg})
					} else {
						row = append(row, Span{Text: "  ", Bg: rowBg})
					}
					row = append(row, Span{Text: "   ", Bg: rowBg})
				}
				if poetryIndent > 0 {
					row = append(row, Span{Text: strings.Repeat(" ", poetryIndent), Bg: rowBg})
				}

				usedProse := 0
				for _, sp := range lineSpans {
					if sp.Bg == "" {
						sp.Bg = rowBg
					}
					row = append(row, sp)
					usedProse += CellWidth(sp.Text)
				}
				if usedProse < proseW {
					row = append(row, Span{Text: strings.Repeat(" ", proseW-usedProse), Bg: rowBg})
				}
				if rightPad > 0 {
					row = append(row, Span{Text: strings.Repeat(" ", rightPad), Bg: bg})
				}
				content = append(content, scriptureRow{
					verseNum: v.Num,
					rendered: RenderLine(bg, w, row...),
				})
			}
			if isCursorHead {
				activeStart = startIdx
				activeEnd = len(content) - 1
			}
		}
	}

	// Compute smooth scroll window keeping active verse comfortably visible
	scroll := m.computeScriptureScroll(len(content), bodyH, activeStart, activeEnd)

	out := make([]string, 0, h)
	out = append(out, headerRows...)
	for i := 0; i < bodyH; i++ {
		idx := scroll + i
		if idx >= 0 && idx < len(content) {
			out = append(out, content[idx].rendered)
		} else {
			out = append(out, FillBg(bg, w))
		}
	}
	return strings.Join(out, "\n")
}

func (m Model) renderChapterMasthead(w, leftPad, measure int, ch *bible.Chapter, reads []leaf.Artifact) []string {
	bg := m.pal.BgScripture
	title := bible.ChapterTitle(ch.Book, ch.Num)
	prevBook, prevCh := bible.StepChapter(ch.Book, ch.Num, -1)
	nextBook, nextCh := bible.StepChapter(ch.Book, ch.Num, 1)

	selStart, selEnd := m.selectedVerseRange()
	posLbl := fmt.Sprintf("  BSB · v. %d/%d", m.verse, len(ch.Verses))
	if selEnd > selStart {
		posLbl = fmt.Sprintf("  BSB · vv. %d–%d selected", selStart, selEnd)
	}
	left := []Span{
		SB(title, m.pal.Ink),
		S(posLbl, m.pal.InkFaint),
	}

	var right []Span
	if len(reads) > 0 {
		lbl := fmt.Sprintf(" ✓ Read %d× ", len(reads))
		if len(reads) == 1 {
			lbl = " ✓ Read " + reads[0].Date + " "
		}
		right = append(right, Pill(lbl, m.pal.OkGreen, m.pal.OkBg, true))
		right = append(right, S("  ", m.pal.InkFaint))
	}
	prevLbl := shortChapterHint(ch.Book, prevBook, prevCh)
	nextLbl := shortChapterHint(ch.Book, nextBook, nextCh)
	right = append(right, S(fmt.Sprintf("[ %s · %s ]", prevLbl, nextLbl), m.pal.InkFaint))

	// Render masthead aligned to exact book measure `[leftPad .. leftPad+measure]`
	innerRow := renderMeasureLR(bg, w, leftPad, measure, left, right)
	ruleRow := renderMeasureRule(bg, m.pal.Hairline, w, leftPad, measure)

	return []string{
		FillBg(bg, w),
		innerRow,
		ruleRow,
	}
}

func shortChapterHint(curBook, targetBook string, targetCh int) string {
	if curBook == targetBook {
		return strconv.Itoa(targetCh)
	}
	if bm, ok := bible.BookByCode(targetBook); ok {
		return fmt.Sprintf("%s %d", bm.Short, targetCh)
	}
	return fmt.Sprintf("%s %d", targetBook, targetCh)
}

func renderMeasureLR(bg lipgloss.Color, totalW, leftPad, measure int, left, right []Span) string {
	rightPad := maxInt(0, totalW-leftPad-measure)
	mid := RenderLR(bg, measure, 0, left, right)
	return FillBg(bg, leftPad) + mid + FillBg(bg, rightPad)
}

func renderMeasureRule(bg, fg lipgloss.Color, totalW, leftPad, measure int) string {
	rightPad := maxInt(0, totalW-leftPad-measure)
	rule := RenderLine(bg, measure, S(strings.Repeat("─", measure), fg))
	return FillBg(bg, leftPad) + rule + FillBg(bg, rightPad)
}

func (m Model) computeScriptureScroll(totalLines, viewH, activeStart, activeEnd int) int {
	if totalLines <= viewH || activeStart < 0 {
		return 0
	}
	// Keep scroll pinned to top while the active block already fits comfortably on page 1
	if activeEnd < viewH-1 {
		return 0
	}
	ideal := activeStart - viewH/4
	if activeEnd-ideal >= viewH {
		ideal = activeEnd - viewH + 2
	}
	return clampInt(ideal, 0, maxInt(0, totalLines-viewH))
}

func (m Model) indexChapterVerseMeta(ch *bible.Chapter) map[int]verseRenderMeta {
	out := make(map[int]verseRenderMeta, len(ch.Verses))
	if m.doc == nil {
		return out
	}
	chScope := ch.Ref
	for _, a := range m.doc.VisibleArtifacts() {
		ref := a.PrimaryRef()
		if !leaf.RefInScope(ref, chScope) {
			// Also check cross-chapter span like ISA.52.13-53.12
			if !crossChapterTouches(ref, ch.Book, ch.Num) {
				continue
			}
		}
		vStart, vEnd, verseScoped := verseRangeInChapter(ref, ch.Book, ch.Num, len(ch.Verses))
		if !verseScoped {
			continue
		}
		for vn := vStart; vn <= vEnd; vn++ {
			vm := out[vn]
			if a.IsProposed() {
				vm.hasProposed = true
			} else {
				vm.hasHuman = true
			}
			if a.Kind == "mark" {
				vm.marks = append(vm.marks, a)
			}
			out[vn] = vm
		}
	}
	// Also mark verses touched by chains
	for _, c := range m.doc.Chains {
		for _, r := range c.Refs {
			vStart, vEnd, ok := verseRangeInChapter(r, ch.Book, ch.Num, len(ch.Verses))
			if !ok {
				continue
			}
			for vn := vStart; vn <= vEnd; vn++ {
				vm := out[vn]
				vm.hasHuman = true
				out[vn] = vm
			}
		}
	}
	return out
}

func crossChapterTouches(ref, book string, chNum int) bool {
	ref = leaf.NormalizeRef(ref)
	dash := strings.IndexByte(ref, '-')
	if dash <= 0 {
		return false
	}
	left := ref[:dash]
	right := ref[dash+1:]
	if !strings.Contains(right, ".") {
		return false
	}
	lp := strings.Split(left, ".")
	if len(lp) < 2 || lp[0] != book {
		return false
	}
	c1, err1 := strconv.Atoi(lp[1])
	rp := strings.Split(right, ".")
	var c2 int
	var err2 error
	if rp[0] == book && len(rp) >= 2 {
		c2, err2 = strconv.Atoi(rp[1])
	} else {
		c2, err2 = strconv.Atoi(rp[0])
	}
	if err1 != nil || err2 != nil {
		return false
	}
	return chNum >= c1 && chNum <= c2
}

// verseRangeInChapter maps an artifact ref to `[vStart, vEnd]` inside `(book, chNum)`.
// Returns `verseScoped == false` for book-level (`@ROM`) or whole-chapter (`@ROM.8`) refs.
func verseRangeInChapter(ref, book string, chNum, maxVerse int) (int, int, bool) {
	ref = leaf.NormalizeRef(ref)
	if dash := strings.IndexByte(ref, '-'); dash > 0 && strings.Contains(ref[dash+1:], ".") {
		// Cross-chapter range e.g. ISA.52.13-53.12
		left := strings.Split(ref[:dash], ".")
		right := strings.Split(ref[dash+1:], ".")
		if len(left) < 3 || left[0] != book {
			return 0, 0, false
		}
		c1, _ := strconv.Atoi(left[1])
		v1, _ := strconv.Atoi(left[2])
		c2, v2 := 0, maxVerse
		if len(right) == 2 {
			c2, _ = strconv.Atoi(right[0])
			v2, _ = strconv.Atoi(right[1])
		} else if len(right) >= 3 && right[0] == book {
			c2, _ = strconv.Atoi(right[1])
			v2, _ = strconv.Atoi(right[2])
		}
		if chNum < c1 || chNum > c2 {
			return 0, 0, false
		}
		s, e := 1, maxVerse
		if chNum == c1 {
			s = clampInt(v1, 1, maxVerse)
		}
		if chNum == c2 {
			e = clampInt(v2, s, maxVerse)
		}
		return s, e, true
	}

	parts := strings.Split(ref, ".")
	if len(parts) < 3 || parts[0] != book {
		return 0, 0, false
	}
	c, err := strconv.Atoi(parts[1])
	if err != nil || c != chNum {
		return 0, 0, false
	}
	seg := parts[2]
	if a, b, ok := strings.Cut(seg, "-"); ok {
		s, _ := strconv.Atoi(a)
		e, _ := strconv.Atoi(b)
		if s < 1 {
			s = 1
		}
		if e < s {
			e = s
		}
		if e > maxVerse {
			e = maxVerse
		}
		return s, e, true
	}
	v, err := strconv.Atoi(seg)
	if err != nil || v < 1 {
		return 0, 0, false
	}
	if v > maxVerse {
		v = maxVerse
	}
	return v, v, true
}

func (m Model) chapterReads() []leaf.Artifact {
	if m.doc == nil {
		return nil
	}
	chRef := fmt.Sprintf("%s.%d", m.book, m.chapter)
	var out []leaf.Artifact
	for _, a := range m.doc.VisibleArtifacts() {
		if a.Kind == "read" && leaf.NormalizeRef(a.Ref) == chRef {
			out = append(out, a)
		}
	}
	return out
}

// highlightVerseSpans applies inline paper highlight washes (and underlines) for
// any matching `mark` quotes inside `verseText` (normalizing smart quotes so
// ASCII `"Abba, Father!"` matches BSB's `“Abba, Father!”`).
func (m Model) highlightVerseSpans(verseText string, marks []leaf.Artifact) []Span {
	runes := []rune(verseText)
	if len(runes) == 0 {
		return nil
	}
	if len(marks) == 0 {
		return []Span{S(verseText, m.pal.Ink)}
	}

	type runeStyle struct {
		style string
	}
	styles := make([]string, len(runes))
	normVerse := normalizeMatchRunes(runes)

	for _, mk := range marks {
		if mk.Quote == nil || strings.TrimSpace(*mk.Quote) == "" {
			// Whole-verse mark
			for i := range styles {
				if styles[i] == "" {
					styles[i] = mk.Style
				}
			}
			continue
		}
		qRunes := normalizeMatchRunes([]rune(strings.TrimSpace(*mk.Quote)))
		if len(qRunes) == 0 || len(qRunes) > len(normVerse) {
			continue
		}
		for pos := 0; pos <= len(normVerse)-len(qRunes); pos++ {
			match := true
			for j := 0; j < len(qRunes); j++ {
				if normVerse[pos+j] != qRunes[j] {
					match = false
					break
				}
			}
			if match {
				for j := 0; j < len(qRunes); j++ {
					styles[pos+j] = mk.Style
				}
			}
		}
	}

	var spans []Span
	start := 0
	for start < len(runes) {
		st := styles[start]
		end := start + 1
		for end < len(runes) && styles[end] == st {
			end++
		}
		seg := string(runes[start:end])
		if st == "" {
			spans = append(spans, S(seg, m.pal.Ink))
		} else {
			hBg, hFg, ul := m.pal.HighlightColors(st)
			spans = append(spans, Span{
				Text:      seg,
				Fg:        hFg,
				Bg:        hBg,
				Underline: ul,
				Bold:      ul,
			})
		}
		start = end
	}
	return spans
}

func normalizeMatchRunes(in []rune) []rune {
	out := make([]rune, len(in))
	for i, r := range in {
		switch r {
		case '’', '‘', '`':
			out[i] = '\''
		case '“', '”':
			out[i] = '"'
		case '–', '—':
			out[i] = '-'
		default:
			out[i] = unicode.ToLower(r)
		}
	}
	return out
}

// WrapPlainSpans word-wraps plain text `s` into lines of at most `maxWidth` cells.
func WrapPlainSpans(s string, maxWidth int, fg lipgloss.Color, italic bool) [][]Span {
	return WrapStyledSpans([]Span{{Text: s, Fg: fg, Italic: italic}}, maxWidth)
}

// WrapStyledSpans word-wraps styled spans cleanly at whitespace boundaries while
// preserving inline highlight washes across wrapped lines.
func WrapStyledSpans(spans []Span, maxWidth int) [][]Span {
	if maxWidth < 8 {
		maxWidth = 8
	}
	type wordTok struct {
		space bool
		span  Span
		w     int
	}
	var toks []wordTok
	for _, sp := range spans {
		if sp.Text == "" {
			continue
		}
		runes := []rune(sp.Text)
		i := 0
		for i < len(runes) {
			isSp := runes[i] == ' ' || runes[i] == '\t'
			j := i + 1
			for j < len(runes) && (runes[j] == ' ' || runes[j] == '\t') == isSp {
				j++
			}
			seg := string(runes[i:j])
			if isSp {
				seg = " "
			}
			sub := sp
			sub.Text = seg
			toks = append(toks, wordTok{
				space: isSp,
				span:  sub,
				w:     CellWidth(seg),
			})
			i = j
		}
	}

	var lines [][]Span
	var cur []Span
	curW := 0

	flush := func() {
		// Trim trailing unhighlighted space
		if len(cur) > 0 && cur[len(cur)-1].Text == " " && cur[len(cur)-1].Bg == "" {
			cur = cur[:len(cur)-1]
		}
		lines = append(lines, coalesceSpans(cur))
		cur = nil
		curW = 0
	}

	for _, tk := range toks {
		if tk.space {
			if curW == 0 {
				continue
			}
			if curW+tk.w > maxWidth {
				flush()
				continue
			}
			cur = append(cur, tk.span)
			curW += tk.w
			continue
		}
		if tk.w > maxWidth {
			if curW > 0 {
				flush()
			}
			// Hard-break oversized token across cells
			rem := tk.span.Text
			for CellWidth(rem) > maxWidth {
				chunk := sliceCellsExact(rem, maxWidth)
				cSp := tk.span
				cSp.Text = chunk
				lines = append(lines, []Span{cSp})
				rem = strings.TrimPrefix(rem, chunk)
			}
			if rem != "" {
				cSp := tk.span
				cSp.Text = rem
				cur = append(cur, cSp)
				curW = CellWidth(rem)
			}
			continue
		}
		if curW > 0 && curW+tk.w > maxWidth {
			flush()
		}
		cur = append(cur, tk.span)
		curW += tk.w
	}
	if len(cur) > 0 || len(lines) == 0 {
		flush()
	}
	return lines
}

func sliceCellsExact(s string, maxCols int) string {
	var b strings.Builder
	w := 0
	for _, r := range s {
		rw := CellWidth(string(r))
		if w+rw > maxCols && w > 0 {
			break
		}
		b.WriteRune(r)
		w += rw
	}
	return b.String()
}

func coalesceSpans(in []Span) []Span {
	if len(in) <= 1 {
		return in
	}
	out := make([]Span, 0, len(in))
	for _, sp := range in {
		if sp.Text == "" {
			continue
		}
		if len(out) > 0 {
			last := &out[len(out)-1]
			if last.Fg == sp.Fg && last.Bg == sp.Bg && last.Bold == sp.Bold && last.Italic == sp.Italic && last.Underline == sp.Underline {
				last.Text += sp.Text
				continue
			}
		}
		out = append(out, sp)
	}
	return out
}
