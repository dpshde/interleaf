// Package pretty renders a `.leaf` document into a calm, single-column terminal
// reading sheet with expanded offline BSB verses, inline phrase highlights,
// margin notes, cross-references, reading logs, chains, rules, and strict
// human-AI provenance (DESIGN.md §1 & §3). Zero TUI chrome.
package pretty

import (
	"fmt"
	"os"
	"regexp"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/mattn/go-runewidth"
	"github.com/muesli/termenv"
)

const (
	defaultWidth     = 78
	minMeasure       = 40
	maxMeasure       = 78
	maxExpandVerses  = 24
)

// Options controls pretty `.leaf` document rendering.
type Options struct {
	Width int    // Target viewport width (0 = default 78)
	Theme string // "ink" (default, dark terminals) or "paper" (light terminals)
	Color bool   // Emit ANSI styles even when stdout is piped (e.g. to `less -R`)
}

type styles struct {
	color     bool
	title     lipgloss.Style
	heading   lipgloss.Style
	section   lipgloss.Style
	body      lipgloss.Style
	scripture lipgloss.Style
	muted     lipgloss.Style
	faint     lipgloss.Style
	rule      lipgloss.Style
	accent    lipgloss.Style
	ai        lipgloss.Style
	ok        lipgloss.Style
	warn      lipgloss.Style
	errStyle  lipgloss.Style
	marks     map[string]lipgloss.Style
	swatches  map[string]lipgloss.Style
}

var wikilinkRe = regexp.MustCompile(`\[\[([A-Za-z0-9._:-]+)\]\]`)

func newStyles(opts Options) styles {
	r := lipgloss.NewRenderer(os.Stdout)
	if !opts.Color {
		r.SetColorProfile(termenv.Ascii)
		plain := r.NewStyle()
		return styles{
			color: false,
			title: plain, heading: plain, section: plain, body: plain,
			scripture: plain, muted: plain, faint: plain, rule: plain,
			accent: plain, ai: plain, ok: plain, warn: plain, errStyle: plain,
			marks: map[string]lipgloss.Style{
				"gold": plain, "blue": plain, "green": plain, "pink": plain,
				"purple": plain, "orange": plain, "underline": plain,
			},
			swatches: map[string]lipgloss.Style{
				"gold": plain, "blue": plain, "green": plain, "pink": plain,
				"purple": plain, "orange": plain, "underline": plain,
			},
		}
	}

	r.SetColorProfile(termenv.TrueColor)
	if strings.EqualFold(strings.TrimSpace(opts.Theme), "paper") {
		return styles{
			color:     true,
			title:     r.NewStyle().Bold(true).Foreground(lipgloss.Color("#1A1A1A")),
			heading:   r.NewStyle().Bold(true).Foreground(lipgloss.Color("#9D2B1B")),
			section:   r.NewStyle().Bold(true).Foreground(lipgloss.Color("#5C5851")),
			body:      r.NewStyle().Foreground(lipgloss.Color("#1A1A1A")),
			scripture: r.NewStyle().Foreground(lipgloss.Color("#2C2925")),
			muted:     r.NewStyle().Foreground(lipgloss.Color("#5C5851")),
			faint:     r.NewStyle().Foreground(lipgloss.Color("#847E74")),
			rule:      r.NewStyle().Foreground(lipgloss.Color("#D2C8B6")),
			accent:    r.NewStyle().Foreground(lipgloss.Color("#9D2B1B")),
			ai:        r.NewStyle().Foreground(lipgloss.Color("#683EA1")),
			ok:        r.NewStyle().Foreground(lipgloss.Color("#1D6840")),
			warn:      r.NewStyle().Foreground(lipgloss.Color("#8C5C19")),
			errStyle:  r.NewStyle().Bold(true).Foreground(lipgloss.Color("#A82420")),
			marks: map[string]lipgloss.Style{
				"gold":      r.NewStyle().Background(lipgloss.Color("#F5E3B8")).Foreground(lipgloss.Color("#3D2804")),
				"blue":      r.NewStyle().Background(lipgloss.Color("#D8EAF9")).Foreground(lipgloss.Color("#103254")),
				"green":     r.NewStyle().Background(lipgloss.Color("#D5EDE0")).Foreground(lipgloss.Color("#0E3D23")),
				"pink":      r.NewStyle().Background(lipgloss.Color("#F6DCE8")).Foreground(lipgloss.Color("#541533")),
				"purple":    r.NewStyle().Background(lipgloss.Color("#E7DCF8")).Foreground(lipgloss.Color("#351A5C")),
				"orange":    r.NewStyle().Background(lipgloss.Color("#F8DFCE")).Foreground(lipgloss.Color("#572206")),
				"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#1A1A1A")),
			},
			swatches: map[string]lipgloss.Style{
				"gold":      r.NewStyle().Foreground(lipgloss.Color("#9C6B14")),
				"blue":      r.NewStyle().Foreground(lipgloss.Color("#1E62A8")),
				"green":     r.NewStyle().Foreground(lipgloss.Color("#1D6840")),
				"pink":      r.NewStyle().Foreground(lipgloss.Color("#A12D64")),
				"purple":    r.NewStyle().Foreground(lipgloss.Color("#683EA1")),
				"orange":    r.NewStyle().Foreground(lipgloss.Color("#B44E15")),
				"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#5C5851")),
			},
		}
	}

	// Default: Ink (Matte Sumi dark terminal palette from DESIGN.md §3.B)
	return styles{
		color:     true,
		title:     r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F2EDE2")),
		heading:   r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F07867")),
		section:   r.NewStyle().Bold(true).Foreground(lipgloss.Color("#A8A094")),
		body:      r.NewStyle().Foreground(lipgloss.Color("#F2EDE2")),
		scripture: r.NewStyle().Foreground(lipgloss.Color("#DDD6C7")),
		muted:     r.NewStyle().Foreground(lipgloss.Color("#A8A094")),
		faint:     r.NewStyle().Foreground(lipgloss.Color("#787167")),
		rule:      r.NewStyle().Foreground(lipgloss.Color("#443F39")),
		accent:    r.NewStyle().Foreground(lipgloss.Color("#F07867")),
		ai:        r.NewStyle().Foreground(lipgloss.Color("#C2A0F2")),
		ok:        r.NewStyle().Foreground(lipgloss.Color("#6CD09A")),
		warn:      r.NewStyle().Foreground(lipgloss.Color("#E2B868")),
		errStyle:  r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F07867")),
		marks: map[string]lipgloss.Style{
			"gold":      r.NewStyle().Background(lipgloss.Color("#4A3A14")).Foreground(lipgloss.Color("#F7E3A8")),
			"blue":      r.NewStyle().Background(lipgloss.Color("#183552")).Foreground(lipgloss.Color("#CBE3FB")),
			"green":     r.NewStyle().Background(lipgloss.Color("#153D28")).Foreground(lipgloss.Color("#C4EDD6")),
			"pink":      r.NewStyle().Background(lipgloss.Color("#4D1D34")).Foreground(lipgloss.Color("#F7CFE1")),
			"purple":    r.NewStyle().Background(lipgloss.Color("#351F54")).Foreground(lipgloss.Color("#DFCEF9")),
			"orange":    r.NewStyle().Background(lipgloss.Color("#4E260E")).Foreground(lipgloss.Color("#FAD4BA")),
			"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#F2EDE2")),
		},
		swatches: map[string]lipgloss.Style{
			"gold":      r.NewStyle().Foreground(lipgloss.Color("#E2B868")),
			"blue":      r.NewStyle().Foreground(lipgloss.Color("#7AB8F5")),
			"green":     r.NewStyle().Foreground(lipgloss.Color("#6CD09A")),
			"pink":      r.NewStyle().Foreground(lipgloss.Color("#F08DBB")),
			"purple":    r.NewStyle().Foreground(lipgloss.Color("#C2A0F2")),
			"orange":    r.NewStyle().Foreground(lipgloss.Color("#F09D67")),
			"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#A8A094")),
		},
	}
}

// Render formats a parsed `.leaf` Document into a clean, readable terminal sheet.
func Render(doc *leaf.Document, opts Options) string {
	if doc == nil {
		return ""
	}
	w := opts.Width
	if w <= 0 {
		w = defaultWidth
	}
	measure := w - 2
	if measure > maxMeasure {
		measure = maxMeasure
	}
	if measure < minMeasure {
		measure = minMeasure
	}

	st := newStyles(opts)
	var b strings.Builder

	// Document header
	title := strings.TrimSpace(deref(doc.Header.Title))
	if title == "" {
		title = "Interleaf Study"
	}
	b.WriteString(st.title.Render(title))
	b.WriteByte('\n')

	headerBy := strings.TrimSpace(deref(doc.Header.By))
	var meta []string
	if headerBy != "" {
		meta = append(meta, formatActor(headerBy, st))
	}
	if d := strings.TrimSpace(deref(doc.Header.Date)); d != "" {
		meta = append(meta, st.muted.Render(d))
	}
	sum := doc.Summary()
	if counts := formatSummaryCounts(sum); counts != "" {
		meta = append(meta, st.muted.Render(counts))
	}
	if sum.Proposed > 0 {
		meta = append(meta, st.ai.Render(fmt.Sprintf("%d proposed", sum.Proposed)))
	}
	if len(meta) > 0 {
		b.WriteString(strings.Join(meta, st.faint.Render(" · ")))
		b.WriteByte('\n')
	}
	b.WriteString(st.rule.Render(strings.Repeat("─", measure)))
	b.WriteByte('\n')

	// Group artifacts by anchor reference, preserving first-seen document order
	// so Pretty maps cleanly 1-to-1 to the Raw `.leaf` file being edited.
	type refGroup struct {
		ref   string
		items []leaf.Artifact
	}
	var groups []refGroup
	groupIdx := map[string]int{}
	for _, a := range doc.VisibleArtifacts() {
		ref := a.PrimaryRef()
		idx, ok := groupIdx[ref]
		if !ok {
			idx = len(groups)
			groupIdx[ref] = idx
			groups = append(groups, refGroup{ref: ref})
		}
		groups[idx].items = append(groups[idx].items, a)
	}

	for _, g := range groups {
		b.WriteByte('\n')
		renderGroup(&b, g.ref, g.items, headerBy, measure, st)
	}

	// Chains
	if len(doc.Chains) > 0 {
		b.WriteByte('\n')
		b.WriteString(st.section.Render("Chains"))
		b.WriteByte('\n')
		b.WriteString(st.rule.Render(strings.Repeat("─", measure)))
		b.WriteByte('\n')
		for _, ch := range doc.Chains {
			line := "  " + st.body.Bold(true).Render(ch.Name)
			if ch.Rel != "" && ch.Rel != "see" {
				line += "  " + st.muted.Render("("+ch.Rel+")")
			}
			if prov := formatBlame(ch.Blame, headerBy, st); prov != "" {
				line += "  " + prov
			}
			b.WriteString(line)
			b.WriteByte('\n')
			if len(ch.Refs) > 0 {
				labels := make([]string, len(ch.Refs))
				for i, r := range ch.Refs {
					labels[i] = humanLabel(r)
				}
				chainStr := strings.Join(labels, " -> ")
				for _, wl := range wrapWords(chainStr, maxInt(20, measure-4)) {
					b.WriteString("    " + st.accent.Render(wl) + "\n")
				}
			}
		}
	}

	// Rules
	if len(doc.Rules) > 0 {
		b.WriteByte('\n')
		b.WriteString(st.section.Render("Rules"))
		b.WriteByte('\n')
		b.WriteString(st.rule.Render(strings.Repeat("─", measure)))
		b.WriteByte('\n')
		for _, rl := range doc.Rules {
			line := "  " + st.body.Bold(true).Render(rl.Name)
			if prov := formatBlame(rl.Blame, headerBy, st); prov != "" {
				line += "  " + prov
			}
			b.WriteString(line)
			b.WriteByte('\n')
			if strings.TrimSpace(rl.WhereExpr) != "" {
				b.WriteString("    " + st.muted.Render("where "+rl.WhereExpr) + "\n")
			}
			var effect []string
			if rl.Style != nil && *rl.Style != "" {
				effect = append(effect, renderStyleWord(*rl.Style, st))
			}
			for _, t := range rl.ApplyTags {
				effect = append(effect, st.accent.Render(t))
			}
			for _, t := range rl.Tags {
				effect = append(effect, st.accent.Render(t))
			}
			if len(effect) > 0 {
				b.WriteString("    " + strings.Join(effect, " ") + "\n")
			}
		}
	}

	// Diagnostics
	if len(doc.Diagnostics) > 0 {
		b.WriteByte('\n')
		b.WriteString(st.section.Render("Diagnostics"))
		b.WriteByte('\n')
		b.WriteString(st.rule.Render(strings.Repeat("─", measure)))
		b.WriteByte('\n')
		for _, d := range doc.Diagnostics {
			tag := st.warn.Render(d.Code)
			if d.Severity == "error" {
				tag = st.errStyle.Render(d.Code)
			}
			b.WriteString(fmt.Sprintf("  %s %s %s\n",
				st.faint.Render(fmt.Sprintf("L%d", d.Line)),
				tag,
				st.body.Render(d.Message),
			))
		}
	}

	return b.String()
}

func renderGroup(b *strings.Builder, ref string, items []leaf.Artifact, headerBy string, measure int, st styles) {
	parsed, hasParsed := leaf.ParseRef(ref)
	expandPassage := hasParsed && parsed.VerseStart != nil

	var pulled bible.PulledPassage
	hasPassage := false
	if expandPassage {
		pulled, hasPassage = bible.LookupPassage(ref)
	}

	// Passage heading
	heading := humanLabel(ref)
	hdr := st.heading.Render(heading)
	if hasPassage && pulled.Translation != "" {
		hdr += "  " + st.faint.Render("("+pulled.Translation+")")
	}
	b.WriteString(hdr)
	b.WriteByte('\n')

	// Collect marks on this passage for inline phrase highlighting
	var marks []leaf.Artifact
	var reads []leaf.Artifact
	var xrefs []leaf.Artifact
	var notes []leaf.Artifact
	for _, a := range items {
		switch a.Kind {
		case "mark":
			marks = append(marks, a)
		case "read":
			reads = append(reads, a)
		case "xref":
			xrefs = append(xrefs, a)
		case "note":
			notes = append(notes, a)
		}
	}

	// Expanded offline BSB Scripture with inline phrase highlights
	if hasPassage && len(pulled.Verses) > 0 {
		renderExpandedScripture(b, pulled, marks, measure, st)
		if len(reads)+len(marks)+len(xrefs)+len(notes) > 0 {
			b.WriteByte('\n')
		}
	}

	// Reads (collapsed cleanly onto one quiet line)
	if len(reads) > 0 {
		parts := make([]string, 0, len(reads))
		for _, rd := range reads {
			s := rd.Date
			if len(rd.Tags) > 0 {
				s += " " + strings.Join(rd.Tags, " ")
			}
			if rd.Plan != nil && strings.TrimSpace(*rd.Plan) != "" {
				s += " (" + strings.TrimSpace(*rd.Plan) + ")"
			}
			parts = append(parts, s)
		}
		b.WriteString("  " + st.ok.Render("read") + "   " + st.muted.Render(strings.Join(parts, " · ")) + "\n")
	}

	// Marks
	for _, mk := range marks {
		var line strings.Builder
		line.WriteString("  ")
		line.WriteString(renderStyleWord(mk.Style, st))
		if mk.Quote != nil && strings.TrimSpace(*mk.Quote) != "" {
			q := strings.TrimSpace(*mk.Quote)
			ms := st.marks[strings.ToLower(mk.Style)]
			line.WriteString("  ")
			if st.color {
				line.WriteString(ms.Render(" " + q + " "))
			} else {
				line.WriteString(`"` + q + `"`)
			}
		}
		if len(mk.Tags) > 0 {
			line.WriteString("  " + st.accent.Render(strings.Join(mk.Tags, " ")))
		}
		if mk.TR != nil && strings.TrimSpace(*mk.TR) != "" {
			line.WriteString("  " + st.faint.Render("["+strings.TrimSpace(*mk.TR)+"]"))
		}
		if prov := formatBlame(mk.Blame, headerBy, st); prov != "" {
			line.WriteString("  " + prov)
		}
		b.WriteString(line.String())
		b.WriteByte('\n')
	}

	// Cross-references
	for _, xr := range xrefs {
		arrow := "->"
		if xr.Bidirectional {
			arrow = "<->"
		}
		var meta []string
		if xr.Rel != "" && xr.Rel != "see" {
			meta = append(meta, st.muted.Render(xr.Rel))
		}
		if prov := formatBlame(xr.Blame, headerBy, st); prov != "" {
			meta = append(meta, prov)
		}
		line := "  " + st.faint.Render("xref") + "  " + st.faint.Render(arrow) + " " + st.accent.Render(humanLabel(xr.To))
		if len(meta) > 0 {
			line += "  " + st.faint.Render("(") + strings.Join(meta, st.faint.Render(" · ")) + st.faint.Render(")")
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}

	// Margin notes
	for _, nt := range notes {
		renderNote(b, nt, headerBy, measure, st)
	}
}

func renderExpandedScripture(b *strings.Builder, pulled bible.PulledPassage, marks []leaf.Artifact, measure int, st styles) {
	verses := pulled.Verses
	extra := 0
	if len(verses) > maxExpandVerses {
		extra = len(verses) - maxExpandVerses
		verses = verses[:maxExpandVerses]
	}
	crossCh := pulled.StartChapter != pulled.EndChapter

	// Build plain verse text segments with optional highlight intervals
	var segs []styledWord
	for vi, v := range verses {
		if vi > 0 {
			segs = append(segs, styledWord{text: " ", style: st.scripture})
		}
		vLabel := fmt.Sprintf("%d", v.Num)
		if crossCh {
			vLabel = fmt.Sprintf("%d:%d", v.Chapter, v.Num)
		}
		segs = append(segs, styledWord{text: vLabel, style: st.faint})
		segs = append(segs, styledWord{text: " ", style: st.scripture})
		segs = append(segs, highlightVerseWords(v.Text, marks, st)...)
	}

	bar := st.rule.Render("│")
	proseW := maxInt(24, measure-4)
	lines := wrapStyledWords(segs, proseW)
	for _, ln := range lines {
		b.WriteString("  " + bar + " " + ln + "\n")
	}
	if extra > 0 {
		b.WriteString("  " + bar + " " + st.faint.Render(fmt.Sprintf("… %d more verses", extra)) + "\n")
	}
}

type styledWord struct {
	text  string
	style lipgloss.Style
}

func highlightVerseWords(text string, marks []leaf.Artifact, st styles) []styledWord {
	// Determine per-byte highlight style for any quoted marks matching this verse.
	lower := strings.ToLower(text)
	byteStyle := make([]string, len(text))
	for _, mk := range marks {
		if mk.Quote == nil {
			continue
		}
		q := strings.TrimSpace(*mk.Quote)
		if q == "" {
			continue
		}
		ql := strings.ToLower(q)
		searchFrom := 0
		for searchFrom < len(lower) {
			idx := strings.Index(lower[searchFrom:], ql)
			if idx < 0 {
				break
			}
			start := searchFrom + idx
			end := start + len(ql)
			if end > len(byteStyle) {
				end = len(byteStyle)
			}
			for i := start; i < end; i++ {
				if byteStyle[i] == "" {
					byteStyle[i] = strings.ToLower(mk.Style)
				}
			}
			searchFrom = end
		}
	}

	// Tokenize into words and spaces while keeping each run's mark style.
	var out []styledWord
	i := 0
	for i < len(text) {
		isSpace := text[i] == ' ' || text[i] == '\t'
		j := i + 1
		if isSpace {
			for j < len(text) && (text[j] == ' ' || text[j] == '\t') {
				j++
			}
			// Keep highlight wash across spaces inside a highlighted quote
			mkName := byteStyle[i]
			style := st.scripture
			if mkName != "" {
				if ms, ok := st.marks[mkName]; ok {
					style = ms
				}
			}
			out = append(out, styledWord{text: " ", style: style})
			i = j
			continue
		}
		mkName := byteStyle[i]
		for j < len(text) && text[j] != ' ' && text[j] != '\t' && byteStyle[j] == mkName {
			j++
		}
		style := st.scripture
		if mkName != "" {
			if ms, ok := st.marks[mkName]; ok {
				style = ms
			}
		}
		out = append(out, styledWord{text: text[i:j], style: style})
		i = j
	}
	return out
}

func wrapStyledWords(words []styledWord, maxW int) []string {
	var lines []string
	var cur strings.Builder
	curW := 0
	var pendingSpace *styledWord

	i := 0
	for i < len(words) {
		if words[i].text == " " {
			if curW > 0 {
				cp := words[i]
				pendingSpace = &cp
			}
			i++
			continue
		}
		// Keep adjacent non-space styled tokens together (e.g. accented "5:16" + ".").
		j := i
		runW := 0
		for j < len(words) && words[j].text != " " {
			runW += runewidth.StringWidth(words[j].text)
			j++
		}
		spaceW := 0
		if pendingSpace != nil && curW > 0 {
			spaceW = 1
		}
		if curW > 0 && curW+spaceW+runW > maxW {
			lines = append(lines, cur.String())
			cur.Reset()
			curW = 0
			pendingSpace = nil
			spaceW = 0
		}
		if pendingSpace != nil && curW > 0 {
			cur.WriteString(pendingSpace.style.Render(" "))
			curW++
		}
		pendingSpace = nil
		for k := i; k < j; k++ {
			cur.WriteString(words[k].style.Render(words[k].text))
		}
		curW += runW
		i = j
	}
	if curW > 0 {
		lines = append(lines, cur.String())
	}
	return lines
}

func renderNote(b *strings.Builder, nt leaf.Artifact, headerBy string, measure int, st styles) {
	rawLines := strings.Split(strings.ReplaceAll(strings.TrimRight(nt.Text, "\n"), "\r\n", "\n"), "\n")

	var tailMeta []string
	if len(nt.Tags) > 0 {
		tailMeta = append(tailMeta, st.accent.Render(strings.Join(nt.Tags, " ")))
	}
	if prov := formatBlame(nt.Blame, headerBy, st); prov != "" {
		tailMeta = append(tailMeta, prov)
	}
	metaStr := strings.Join(tailMeta, "  ")

	if len(rawLines) == 1 && !strings.HasPrefix(strings.TrimSpace(rawLines[0]), "- ") {
		wrapped := wrapStyledWords(tokenizeNoteWords(strings.TrimSpace(rawLines[0]), st), maxInt(24, measure-4))
		for i, wl := range wrapped {
			line := "  " + wl
			if i == len(wrapped)-1 && metaStr != "" {
				line += "  " + metaStr
			}
			b.WriteString(line + "\n")
		}
		return
	}

	// Multi-line or bulleted outline note
	if metaStr != "" {
		b.WriteString("  " + metaStr + "\n")
	}
	for _, rl := range rawLines {
		trimmed := strings.TrimSpace(rl)
		if trimmed == "" {
			b.WriteByte('\n')
			continue
		}
		prefix := "  "
		contPrefix := "  "
		if strings.HasPrefix(trimmed, "- ") {
			prefix = "  - "
			contPrefix = "    "
			trimmed = strings.TrimSpace(trimmed[2:])
		}
		wrapped := wrapStyledWords(tokenizeNoteWords(trimmed, st), maxInt(20, measure-len(contPrefix)))
		for i, wl := range wrapped {
			p := contPrefix
			if i == 0 {
				p = prefix
			}
			b.WriteString(p + wl + "\n")
		}
	}
}

func tokenizeNoteWords(s string, st styles) []styledWord {
	var out []styledWord
	appendWords := func(chunk string, style lipgloss.Style) {
		i := 0
		for i < len(chunk) {
			if chunk[i] == ' ' || chunk[i] == '\t' {
				for i < len(chunk) && (chunk[i] == ' ' || chunk[i] == '\t') {
					i++
				}
				out = append(out, styledWord{text: " ", style: style})
				continue
			}
			j := i + 1
			for j < len(chunk) && chunk[j] != ' ' && chunk[j] != '\t' {
				j++
			}
			out = append(out, styledWord{text: chunk[i:j], style: style})
			i = j
		}
	}

	locs := wikilinkRe.FindAllStringSubmatchIndex(s, -1)
	pos := 0
	for _, loc := range locs {
		if loc[0] > pos {
			appendWords(s[pos:loc[0]], st.body)
		}
		label := humanLabel(s[loc[2]:loc[3]])
		appendWords(label, st.accent)
		pos = loc[1]
	}
	if pos < len(s) {
		appendWords(s[pos:], st.body)
	}
	return out
}

func renderStyleWord(style string, st styles) string {
	s := strings.ToLower(strings.TrimSpace(style))
	if s == "none" {
		return st.muted.Render("mark")
	}
	if sw, ok := st.swatches[s]; ok {
		return sw.Render("mark " + s)
	}
	return st.muted.Render("mark " + s)
}

func formatActor(actor string, st styles) string {
	if strings.HasPrefix(actor, "human:") {
		return st.muted.Render(strings.TrimPrefix(actor, "human:"))
	}
	if strings.HasPrefix(actor, "ai:") {
		return st.ai.Render(actor)
	}
	return st.muted.Render(actor)
}

func formatBlame(bl leaf.Blame, headerBy string, st styles) string {
	if bl.By == "" {
		return ""
	}
	if strings.HasPrefix(bl.By, "ai:") {
		if bl.VerifiedBy != nil && strings.TrimSpace(*bl.VerifiedBy) != "" {
			verifier := strings.TrimPrefix(strings.TrimSpace(*bl.VerifiedBy), "human:")
			return st.ok.Render("verified "+verifier) + st.faint.Render(" · ") + st.muted.Render(bl.By)
		}
		return st.ai.Render("proposed · " + bl.By)
	}
	if strings.HasPrefix(bl.By, "source:") {
		return st.muted.Render(bl.By)
	}
	if bl.By != headerBy {
		return formatActor(bl.By, st)
	}
	return ""
}

func formatSummaryCounts(s leaf.Stats) string {
	var parts []string
	add := func(n int, singular, plural string) {
		if n <= 0 {
			return
		}
		if n == 1 {
			parts = append(parts, fmt.Sprintf("1 %s", singular))
		} else {
			parts = append(parts, fmt.Sprintf("%d %s", n, plural))
		}
	}
	add(s.Marks, "mark", "marks")
	add(s.Notes, "note", "notes")
	add(s.Xrefs, "xref", "xrefs")
	add(s.Reads, "read", "reads")
	add(s.Chains, "chain", "chains")
	add(s.Rules, "rule", "rules")
	return strings.Join(parts, " · ")
}

func humanLabel(ref string) string {
	if h := leaf.HumanRef(ref); h != "" {
		return h
	}
	return ref
}

func wrapWords(text string, maxW int) []string {
	words := strings.Fields(text)
	if len(words) == 0 {
		return []string{""}
	}
	var lines []string
	var cur strings.Builder
	curW := 0
	for _, w := range words {
		ww := runewidth.StringWidth(w)
		if curW == 0 {
			cur.WriteString(w)
			curW = ww
			continue
		}
		if curW+1+ww > maxW {
			lines = append(lines, cur.String())
			cur.Reset()
			cur.WriteString(w)
			curW = ww
		} else {
			cur.WriteByte(' ')
			cur.WriteString(w)
			curW += 1 + ww
		}
	}
	if curW > 0 {
		lines = append(lines, cur.String())
	}
	return lines
}

func deref(p *string) string {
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
