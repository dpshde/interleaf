package tui

import (
	"fmt"
	"strings"

	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/leaf"
)

type omniKind int

const (
	omniPassage omniKind = iota
	omniArtifact
	omniBibleHit
	omniFilterTab
	omniQuerySuggest
)

type omniItem struct {
	kind     omniKind
	category string
	title    string
	subtitle string
	badge    string
	isAI     bool

	// Navigation & pulled passage payload
	book      string
	chapter   int
	verse     int
	endVerse  int
	targetRef string
	pulled    *bible.PulledPassage
	artifact  *leaf.Artifact
	tab       Tab
	queryText string
}

func (m *Model) rebuildOmniItems() {
	q := strings.TrimSpace(m.omniInput.Value())
	var items []omniItem

	if q == "" {
		// 1. AI Proposed review queue (if any)
		stats := m.doc.Summary()
		if stats.Proposed > 0 {
			items = append(items, omniItem{
				kind:     omniFilterTab,
				category: "TRIAGE",
				title:    fmt.Sprintf("Review AI-Proposed Annotations (%d)", stats.Proposed),
				subtitle: "Inspect and stamp human verification without erasing ai:* credit",
				badge:    "PROPOSED",
				isAI:     true,
				tab:      TabProposed,
			})
		}

		// 2. Every annotated chapter (or book intro) in this .leaf notebook
		if m.doc != nil {
			// First find the first chapter explicitly studied per book so book-level `@ROM`
			// rolls cleanly into `@ROM.8` when present instead of creating a fake `Romans 1`.
			firstChForBook := make(map[string]int)
			for _, a := range m.doc.VisibleArtifacts() {
				rawRef := a.PrimaryRef()
				if strings.Contains(rawRef, ".") {
					if pt, ok := bible.ParsePassage(rawRef); ok && firstChForBook[pt.Book] == 0 {
						firstChForBook[pt.Book] = pt.Chapter
					}
				}
			}

			type chAgg struct {
				book       string
				ch         int
				bookOnly   bool
				firstVerse int
				count      int
				prop       int
			}
			var keys []string
			byCh := make(map[string]*chAgg)
			for _, a := range m.doc.VisibleArtifacts() {
				rawRef := a.PrimaryRef()
				pt, ok := bible.ParsePassage(rawRef)
				if !ok {
					continue
				}
				bookOnly := !strings.Contains(rawRef, ".")
				targetCh := pt.Chapter
				if bookOnly {
					if fc := firstChForBook[pt.Book]; fc > 0 {
						targetCh = fc
						bookOnly = false
					}
				}
				k := fmt.Sprintf("%s.%d", pt.Book, targetCh)
				if bookOnly {
					k = pt.Book
				}
				ag, exists := byCh[k]
				if !exists {
					fv := pt.VerseStart
					if fv <= 0 {
						fv = 1
					}
					ag = &chAgg{book: pt.Book, ch: targetCh, bookOnly: bookOnly, firstVerse: fv}
					byCh[k] = ag
					keys = append(keys, k)
				} else if pt.VerseStart > 0 && ag.firstVerse == 1 {
					ag.firstVerse = pt.VerseStart
				}
				ag.count++
				if a.IsProposed() {
					ag.prop++
				}
			}
			for _, k := range keys {
				ag := byCh[k]
				sub := fmt.Sprintf("%d study entries", ag.count)
				if ag.count == 1 {
					sub = "1 study entry"
				}
				title := bible.ChapterTitle(ag.book, ag.ch)
				badge := fmt.Sprintf("@%s.%d", ag.book, ag.ch)
				if ag.bookOnly {
					title = leaf.HumanRef(ag.book) + " (Book Intro)"
					badge = "@" + ag.book
				}
				if ag.prop > 0 {
					sub += fmt.Sprintf(" · %d proposed", ag.prop)
				}
				var pulledPtr *bible.PulledPassage
				if pp, pok := bible.LookupPassage(badge); pok {
					pulledPtr = &pp
				}
				items = append(items, omniItem{
					kind:      omniPassage,
					category:  "YOUR .LEAF",
					title:     title,
					subtitle:  sub,
					badge:     badge,
					isAI:      ag.prop > 0,
					book:      ag.book,
					chapter:   ag.ch,
					verse:     ag.firstVerse,
					targetRef: strings.TrimPrefix(badge, "@"),
					pulled:    pulledPtr,
				})
			}

			if len(m.doc.Chains) > 0 {
				items = append(items, omniItem{
					kind:     omniFilterTab,
					category: "CHAINS",
					title:    fmt.Sprintf("Thematic Study Chains (%d)", len(m.doc.Chains)),
					subtitle: m.doc.Chains[0].Name + " (" + m.doc.Chains[0].Rel + ")",
					badge:    "chains",
					tab:      TabChains,
				})
			}
		}

		// 3. Classic quick-jump passages
		quick := []struct {
			book string
			ch   int
			v    int
			desc string
		}{
			{"GEN", 1, 1, "The Creation"},
			{"PSA", 23, 1, "The LORD Is My Shepherd"},
			{"ISA", 53, 1, "The Suffering Servant"},
			{"JHN", 1, 1, "The Word Became Flesh"},
			{"ROM", 8, 1, "Walking by the Spirit"},
		}
		for _, qp := range quick {
			ref := fmt.Sprintf("%s.%d", qp.book, qp.ch)
			var pulledPtr *bible.PulledPassage
			if pp, pok := bible.LookupPassage(ref); pok {
				pulledPtr = &pp
			}
			items = append(items, omniItem{
				kind:      omniPassage,
				category:  "JUMP TO SCRIPTURE",
				title:     bible.ChapterTitle(qp.book, qp.ch),
				subtitle:  qp.desc,
				badge:     ref,
				book:      qp.book,
				chapter:   qp.ch,
				verse:     qp.v,
				targetRef: ref,
				pulled:    pulledPtr,
			})
		}
	} else {
		// 1. Direct passage pull & jump ("rom 8:28-30", "isa 52:13-53:12", "jn 3:16", "ps 23")
		if pp, ok := bible.LookupPassage(q); ok {
			ppCopy := pp
			preview := pp.InlineText()
			endV := 0
			if !pp.WholeChapter && pp.StartChapter == pp.EndChapter && pp.EndVerse > pp.StartVerse {
				endV = pp.EndVerse
			}
			items = append(items, omniItem{
				kind:      omniPassage,
				category:  "PULLED PASSAGE (BSB)",
				title:     pp.HumanLabel,
				subtitle:  preview,
				badge:     "@" + pp.CanonicalRef,
				book:      pp.Book,
				chapter:   pp.StartChapter,
				verse:     maxInt(1, pp.StartVerse),
				endVerse:  endV,
				targetRef: pp.CanonicalRef,
				pulled:    &ppCopy,
			})
		}

		// 2. Match .leaf artifacts (Part II query or substring/tag)
		var structuredVerseHits []leaf.RawQueryItem
		if m.doc != nil {
			var leafMatches []leaf.Artifact
			if looksLikeLeafQuery(q) {
				res := leaf.EvaluateQuery(m.doc, q)
				if res.OK {
					if res.Target == "verses" {
						structuredVerseHits = res.Raw
					} else {
						leafMatches = res.Items
					}
					if len(res.Items) == 0 && len(res.Raw) == 0 && res.Hint != "" && res.HintQuery != "" {
						items = append(items, omniItem{
							kind:      omniQuerySuggest,
							category:  "QUERY HINT",
							title:     res.HintQuery,
							subtitle:  res.Hint,
							badge:     "try",
							queryText: res.HintQuery,
						})
					}
				} else {
					actor := ""
					if m.doc != nil && m.doc.Header.By != nil {
						actor = *m.doc.Header.By
					}
					guide := leaf.GuideQuery(q, res.Error, actor)
					for ci := 0; ci < len(guide.Chips) && ci < 3; ci++ {
						ch := guide.Chips[ci]
						items = append(items, omniItem{
							kind:      omniQuerySuggest,
							category:  "QUERY HINT",
							title:     ch.Query,
							subtitle:  guide.Message,
							badge:     guide.Tone,
							queryText: ch.Query,
						})
					}
					leafMatches = filterSubstring(m.doc.VisibleArtifacts(), q)
				}
			} else if strings.EqualFold(q, "proposed") {
				for _, a := range m.doc.VisibleArtifacts() {
					if a.IsProposed() {
						leafMatches = append(leafMatches, a)
					}
				}
			} else {
				leafMatches = filterSubstring(m.doc.VisibleArtifacts(), q)
			}

			for i := 0; i < len(leafMatches) && i < 10; i++ {
				a := leafMatches[i]
				aCopy := a
				pt, ok := bible.ParsePassage(a.PrimaryRef())
				bk, ch, vn := m.book, m.chapter, 1
				if ok {
					bk = pt.Book
					ch = pt.Chapter
					if pt.VerseStart > 0 {
						vn = pt.VerseStart
					}
				}
				badge := a.Kind
				if a.Kind == "mark" && a.Style != "" {
					badge = a.Style
				}
				if a.IsProposed() {
					badge = "PROPOSED"
				}
				var pulledPtr *bible.PulledPassage
				if pp, pok := bible.LookupPassage(a.PrimaryRef()); pok {
					pulledPtr = &pp
				}
				items = append(items, omniItem{
					kind:      omniArtifact,
					category:  "YOUR .LEAF",
					title:     leaf.HumanRef(a.PrimaryRef()),
					subtitle:  artifactPreview(a),
					badge:     badge,
					isAI:      a.IsProposed(),
					book:      bk,
					chapter:   ch,
					verse:     vn,
					targetRef: a.PrimaryRef(),
					pulled:    pulledPtr,
					artifact:  &aCopy,
				})
			}
		}

		// 3. Full-Bible BSB verse search (31,086 verses offline — structured QL or plain text)
		if len(structuredVerseHits) > 0 {
			for i := 0; i < len(structuredVerseHits) && i < 15; i++ {
				vh := structuredVerseHits[i]
				pt, ok := bible.ParsePassage(vh.Ref)
				bk, ch, vn := m.book, m.chapter, 1
				if ok {
					bk, ch = pt.Book, pt.Chapter
					if pt.VerseStart > 0 {
						vn = pt.VerseStart
					}
				}
				var pulledPtr *bible.PulledPassage
				if pp, pok := bible.LookupPassage(vh.Ref); pok {
					pulledPtr = &pp
				}
				items = append(items, omniItem{
					kind:      omniBibleHit,
					category:  "SCRIPTURE (BSB)",
					title:     leaf.HumanRef(vh.Ref),
					subtitle:  vh.Snippet,
					badge:     vh.Ref,
					book:      bk,
					chapter:   ch,
					verse:     vn,
					targetRef: vh.Ref,
					pulled:    pulledPtr,
				})
			}
		} else if len(q) >= 2 {
			verseHits := bible.SearchVerses(q, 10)
			for _, vh := range verseHits {
				var pulledPtr *bible.PulledPassage
				if pp, pok := bible.LookupPassage(vh.Ref); pok {
					pulledPtr = &pp
				}
				items = append(items, omniItem{
					kind:      omniBibleHit,
					category:  "SCRIPTURE (BSB)",
					title:     leaf.HumanRef(vh.Ref),
					subtitle:  vh.Text,
					badge:     vh.Ref,
					book:      vh.Book,
					chapter:   vh.Chapter,
					verse:     vh.Num,
					targetRef: vh.Ref,
					pulled:    pulledPtr,
				})
			}
		}
	}

	m.omniItems = items
	if m.omniCursor >= len(m.omniItems) {
		m.omniCursor = maxInt(0, len(m.omniItems)-1)
	}
}

// renderOmniboxView renders the Sumi-Capped Dual-Register Omnibox Workbench (DESIGN.md §8.3).
func (m Model) renderOmniboxView(w, h int) string {
	// 1. Sumi Ink command input bar + 1px Vermilion fold rule
	inputLeft := []Span{
		SB("❯ ", m.pal.SumiAnchor),
		SB(m.omniInput.Value(), m.pal.SumiText),
		SB("▏", m.pal.SumiAnchor),
	}
	if m.omniInput.Value() == "" {
		placeholder := "Pull any verse/passage (jn 3:16, isa 52:13-53:12), search BSB, or query .leaf…"
		if m.omniPullMode {
			placeholder = "Type any verse or passage to pull full BSB text, copy (^Y), or annotate (^N/^B/^X)…"
		}
		inputLeft = []Span{
			SB("❯ ", m.pal.SumiAnchor),
			SB("▏", m.pal.SumiAnchor),
			S(placeholder, m.pal.SumiMuted),
		}
	}
	inputRight := []Span{
		S("Enter open · ^Y copy · ^N note · ^B mark · ^X xref · Esc", m.pal.SumiFaint),
	}
	promptBar := RenderLR(m.pal.BgSumi, w, 3, inputLeft, inputRight)
	vermilionCrease := RuleLine(m.pal.BgSumi, m.pal.Vermilion, "─", w, 0)

	if h <= 3 {
		return promptBar + "\n" + vermilionCrease
	}

	bodyH := h - 2
	if w < 86 {
		return promptBar + "\n" + vermilionCrease + "\n" + m.renderOmniboxLeft(w, bodyH)
	}

	leftW := w * 56 / 100
	rightW := w - leftW - 1
	leftPane := m.renderOmniboxLeft(leftW, bodyH)
	rightPane := m.renderOmniboxPreview(rightW, bodyH)
	spine := m.renderVerticalCrease(bodyH)
	return promptBar + "\n" + vermilionCrease + "\n" + joinColumnsExact(leftPane, spine, rightPane)
}

func (m Model) renderOmniboxLeft(w, h int) string {
	bg := m.pal.BgOmnibox
	padX := 3
	if w < 48 {
		padX = 1
	}
	inner := maxInt(16, w-padX*2)

	var rows []string
	activeStart, activeEnd := 0, 0

	if len(m.omniItems) == 0 {
		rows = append(rows, FillBg(bg, w))
		rows = append(rows, RenderLine(bg, w,
			S(strings.Repeat(" ", padX), m.pal.InkFaint),
			SI("No passages, study notes, or BSB verses match “"+m.omniInput.Value()+"”.", m.pal.InkSoft),
		))
	} else {
		lastCat := ""
		for i, it := range m.omniItems {
			if it.category != lastCat {
				if len(rows) > 0 {
					rows = append(rows, FillBg(bg, w))
				}
				lastCat = it.category
				rows = append(rows, RenderLine(bg, w,
					S(strings.Repeat(" ", padX), m.pal.InkFaint),
					SB(it.category, m.pal.InkFaint),
				))
			}

			sel := i == m.omniCursor
			rowBg := bg
			bar := S("  ", m.pal.InkFaint)
			if sel {
				rowBg = m.pal.BgOmniboxSel
				bar = SB("▎ ", m.pal.Vermilion)
				activeStart = len(rows)
			}

			var badgeSpan Span
			if it.isAI {
				badgeSpan = Pill(" "+it.badge+" ", m.pal.AIViolet, m.pal.AIBg, true)
			} else {
				badgeSpan = S(it.badge, m.pal.InkFaint)
			}

			leftSpans := []Span{
				bar,
				SB(it.title, m.pal.Ink),
				S("  "+it.subtitle, m.pal.InkSoft),
			}
			rightSpans := []Span{badgeSpan}
			line := renderMeasureLR(rowBg, w, padX, inner, leftSpans, rightSpans)
			rows = append(rows, line)
			if sel {
				activeEnd = len(rows) - 1
			}
		}
	}

	scroll := m.computeScriptureScroll(len(rows), h, activeStart, activeEnd)
	out := make([]string, 0, h)
	for i := 0; i < h; i++ {
		idx := scroll + i
		if idx >= 0 && idx < len(rows) {
			out = append(out, rows[idx])
		} else {
			out = append(out, FillBg(bg, w))
		}
	}
	return strings.Join(out, "\n")
}

func (m Model) renderOmniboxPreview(w, h int) string {
	bg := m.pal.BgMargin
	padX := 3
	if w < 44 {
		padX = 1
	}
	measure := maxInt(16, w-padX*2)

	var rows []string
	rows = append(rows, FillBg(bg, w))

	if len(m.omniItems) == 0 || m.omniCursor >= len(m.omniItems) {
		for len(rows) < h {
			rows = append(rows, FillBg(bg, w))
		}
		return strings.Join(rows[:h], "\n")
	}

	it := m.omniItems[m.omniCursor]
	previewHdr := "STUDY PREVIEW"
	rightHdr := it.badge
	if it.pulled != nil {
		previewHdr = "PULLED PASSAGE · BSB"
		if len(it.pulled.Verses) > 1 {
			rightHdr = fmt.Sprintf("%s · %d vv.", it.badge, len(it.pulled.Verses))
		}
	}
	hdrRows := []string{
		FillBg(bg, w),
		renderMeasureLR(bg, w, padX, measure,
			[]Span{SB(previewHdr, m.pal.InkSoft)},
			[]Span{S(rightHdr, m.pal.VermilionInk)},
		),
		renderMeasureRule(bg, m.pal.HairlineMargin, w, padX, measure),
	}
	if it.targetRef != "" {
		hdrRows = append(hdrRows, renderMeasureLR(bg, w, padX, measure,
			[]Span{
				SB("^Y", m.pal.Ink), S(" copy  ", m.pal.InkSoft),
				SB("^N", m.pal.Ink), S(" note  ", m.pal.InkSoft),
				SB("^B", m.pal.Ink), S(" mark  ", m.pal.InkSoft),
				SB("^X", m.pal.Ink), S(" xref", m.pal.InkSoft),
			},
			[]Span{S("^D/^U scroll", m.pal.InkFaint)},
		))
		hdrRows = append(hdrRows, renderMeasureRule(bg, m.pal.HairlineMargin, w, padX, measure))
	}

	var content []string
	content = append(content, FillBg(bg, w))

	if it.kind == omniFilterTab && m.doc != nil {
		if it.tab == TabProposed {
			for _, a := range m.doc.VisibleArtifacts() {
				if !a.IsProposed() {
					continue
				}
				content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, SB("◆ ", m.pal.AIViolet), []Span{
					SB(leaf.HumanRef(a.PrimaryRef()), m.pal.Ink),
					S("  @"+a.PrimaryRef(), m.pal.VermilionInk),
				}))
				for _, al := range m.formatArtifactCardLines(a, maxInt(16, measure-2)) {
					content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("│ ", m.pal.AIViolet), al))
				}
				content = append(content, FillBg(bg, w))
			}
		} else if it.tab == TabChains {
			for _, c := range m.doc.Chains {
				content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("", m.pal.Ink), []Span{
					SB(c.Name, m.pal.Ink),
					S("  ("+c.Rel+")", m.pal.GuideAmber),
				}))
				for idx, r := range c.Refs {
					content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("", m.pal.Ink), []Span{
						S(fmt.Sprintf("  %d. ", idx+1), m.pal.InkFaint),
						SB(leaf.HumanRef(r), m.pal.VermilionInk),
					}))
				}
				content = append(content, FillBg(bg, w))
			}
		}
	}

	if it.pulled != nil {
		pp := it.pulled
		content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("", m.pal.Ink), []Span{
			SB(pp.HumanLabel, m.pal.Ink),
			S("  BSB", m.pal.InkFaint),
		}))
		content = append(content, FillBg(bg, w))

		crossCh := pp.StartChapter != pp.EndChapter
		var curChObj *bible.Chapter
		var vMeta map[int]verseRenderMeta
		for _, v := range pp.Verses {
			if curChObj == nil || curChObj.Book != v.Book || curChObj.Num != v.Chapter {
				curChObj = bible.GetChapter(v.Book, v.Chapter)
				if curChObj != nil {
					vMeta = m.indexChapterVerseMeta(curChObj)
				} else {
					vMeta = nil
				}
			}
			lbl := fmt.Sprintf("%2d ", v.Num)
			if crossCh {
				lbl = fmt.Sprintf("%d:%d ", v.Chapter, v.Num)
			}
			sp := []Span{SB(lbl, m.pal.VermilionInk)}
			var marks []leaf.Artifact
			if vMeta != nil {
				marks = vMeta[v.Num].marks
			}
			sp = append(sp, m.highlightVerseSpans(v.Text, marks)...)
			for _, wl := range WrapStyledSpans(sp, measure) {
				content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("", m.pal.Ink), wl))
			}
		}
	}

	if it.artifact != nil {
		content = append(content, FillBg(bg, w))
		content = append(content, renderMeasureRule(bg, m.pal.HairlineMargin, w, padX, measure))
		for _, al := range m.formatArtifactCardLines(*it.artifact, measure) {
			content = append(content, renderMarginBlockLine(bg, bg, w, padX, padX, measure, S("", m.pal.Ink), al))
		}
	}

	bodyH := maxInt(1, h-len(hdrRows))
	scroll := clampInt(m.omniPreviewScroll, 0, maxInt(0, len(content)-bodyH))
	out := make([]string, 0, h)
	out = append(out, hdrRows...)
	for i := 0; i < bodyH; i++ {
		idx := scroll + i
		if idx >= 0 && idx < len(content) {
			out = append(out, content[idx])
		} else {
			out = append(out, FillBg(bg, w))
		}
	}
	return strings.Join(out[:h], "\n")
}

func looksLikeLeafQuery(q string) bool {
	if _, ok := leaf.LiftQuery(q); ok {
		return true
	}
	lower := strings.ToLower(strings.TrimSpace(q))
	return strings.HasPrefix(lower, "all ") ||
		strings.HasPrefix(lower, "artifacts ") ||
		strings.HasPrefix(lower, "verses ") ||
		strings.HasPrefix(lower, "chapters ") ||
		strings.HasPrefix(lower, "chains ") ||
		strings.HasPrefix(lower, "marks ") ||
		strings.HasPrefix(lower, "notes ") ||
		strings.HasPrefix(lower, "xrefs ") ||
		strings.HasPrefix(lower, "reads ") ||
		strings.HasPrefix(lower, "where ") ||
		strings.Contains(lower, " where ") ||
		strings.Contains(lower, " contains ") ||
		strings.Contains(lower, " = ") ||
		strings.Contains(lower, " ~ ") ||
		strings.Contains(lower, " !~ ")
}
