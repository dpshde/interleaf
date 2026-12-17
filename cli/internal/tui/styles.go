// Package tui renders the Interleaf Bubbletea TUI following DESIGN.md
// (Uncut Washi Sheet: Matte Sumi Ink cap & raw .leaf drawer, Vermilion fold
// crease, Fold White Scripture page, warm Washi Paper interleaved margin leaf,
// and strict violet AI-proposed vs. green human-verified provenance).
package tui

import (
	"os"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/mattn/go-runewidth"
)

// ThemeMode selects between Paper (light Uncut Washi Sheet) and Ink (dark study).
type ThemeMode int

const (
	ThemePaper ThemeMode = iota
	ThemeInk
)

// Palette holds exact surface, ink, hairline, and semantic tokens from DESIGN.md §3.
type Palette struct {
	Mode ThemeMode
	Name string

	// Grounds
	BgScripture    lipgloss.Color // Left printed Scripture page (--bg / Fold White)
	BgScriptureFoc lipgloss.Color // Active verse subtle wash on Scripture page
	BgMargin       lipgloss.Color // Right interleaved study margin (--w-paper / subtle)
	BgMarginFoc    lipgloss.Color // Active study block wash on Margin leaf
	BgFooter       lipgloss.Color // Quiet bottom bar ground
	BgSumi         lipgloss.Color // Full-bleed Matte Sumi Ink (#1B1A18 / #141311)
	BgSumiFocus    lipgloss.Color // Focused .leaf line wash inside Matte Sumi Ink
	BgOmnibox      lipgloss.Color // Omnibox dropdown ledger ground
	BgOmniboxSel   lipgloss.Color // Active Omnibox row wash

	// Primary & Muted Inks (on Paper/Ink reading surfaces)
	Ink      lipgloss.Color
	InkSoft  lipgloss.Color
	InkFaint lipgloss.Color

	// Matte Sumi Ink Foregrounds (always high-contrast on BgSumi)
	SumiText    lipgloss.Color
	SumiMuted   lipgloss.Color
	SumiFaint   lipgloss.Color
	SumiAnchor  lipgloss.Color
	SumiAI      lipgloss.Color
	SumiOk      lipgloss.Color
	SumiRule    lipgloss.Color

	// Brand & Semantic Accents
	Vermilion    lipgloss.Color
	VermilionInk lipgloss.Color
	AIViolet     lipgloss.Color
	AIBg         lipgloss.Color
	OkGreen      lipgloss.Color
	OkBg         lipgloss.Color
	GuideAmber   lipgloss.Color
	ErrorRed     lipgloss.Color

	// Architectural Hairlines
	Crease         lipgloss.Color
	Hairline       lipgloss.Color
	HairlineMargin lipgloss.Color

	// Inline Paper Highlight Washes (Bg + AA/AAA Fg)
	HlGoldBg, HlGoldFg     lipgloss.Color
	HlBlueBg, HlBlueFg     lipgloss.Color
	HlGreenBg, HlGreenFg   lipgloss.Color
	HlPinkBg, HlPinkFg     lipgloss.Color
	HlPurpleBg, HlPurpleFg lipgloss.Color
	HlOrangeBg, HlOrangeFg lipgloss.Color
}

// PaperPalette returns the flagship light Uncut Washi Sheet palette (DESIGN.md §3).
func PaperPalette() Palette {
	return Palette{
		Mode:           ThemePaper,
		Name:           "Paper",
		BgScripture:    lipgloss.Color("#FAF8F1"),
		BgScriptureFoc: lipgloss.Color("#F0EADE"),
		BgMargin:       lipgloss.Color("#F3EDE0"),
		BgMarginFoc:    lipgloss.Color("#EAE1CF"),
		BgFooter:       lipgloss.Color("#ECE5D5"),
		BgSumi:         lipgloss.Color("#1B1A18"),
		BgSumiFocus:    lipgloss.Color("#31221E"),
		BgOmnibox:      lipgloss.Color("#FAF8F1"),
		BgOmniboxSel:   lipgloss.Color("#F2E4DF"),

		Ink:      lipgloss.Color("#1A1A1A"),
		InkSoft:  lipgloss.Color("#5C5851"),
		InkFaint: lipgloss.Color("#847E74"),

		SumiText:   lipgloss.Color("#F2EDE2"),
		SumiMuted:  lipgloss.Color("#A8A094"),
		SumiFaint:  lipgloss.Color("#6E675E"),
		SumiAnchor: lipgloss.Color("#F07867"),
		SumiAI:     lipgloss.Color("#C2A0F2"),
		SumiOk:     lipgloss.Color("#6CD09A"),
		SumiRule:   lipgloss.Color("#33302B"),

		Vermilion:    lipgloss.Color("#C33D29"),
		VermilionInk: lipgloss.Color("#9D2B1B"),
		AIViolet:     lipgloss.Color("#683EA1"),
		AIBg:         lipgloss.Color("#E8DFF5"),
		OkGreen:      lipgloss.Color("#1D6840"),
		OkBg:         lipgloss.Color("#DCECE2"),
		GuideAmber:   lipgloss.Color("#8C5C19"),
		ErrorRed:     lipgloss.Color("#A82420"),

		Crease:         lipgloss.Color("#D2C8B6"),
		Hairline:       lipgloss.Color("#DFD7C7"),
		HairlineMargin: lipgloss.Color("#D8CEBC"),

		HlGoldBg:   lipgloss.Color("#F5E3B8"),
		HlGoldFg:   lipgloss.Color("#3D2804"),
		HlBlueBg:   lipgloss.Color("#D8EAF9"),
		HlBlueFg:   lipgloss.Color("#103254"),
		HlGreenBg:  lipgloss.Color("#D5EDE0"),
		HlGreenFg:  lipgloss.Color("#0E3D23"),
		HlPinkBg:   lipgloss.Color("#F6DCE8"),
		HlPinkFg:   lipgloss.Color("#541533"),
		HlPurpleBg: lipgloss.Color("#E7DCF8"),
		HlPurpleFg: lipgloss.Color("#351A5C"),
		HlOrangeBg: lipgloss.Color("#F8DFCE"),
		HlOrangeFg: lipgloss.Color("#572206"),
	}
}

// InkPalette returns the dark Matte Sumi Ink reading palette (DESIGN.md §3.B .theme-ink).
func InkPalette() Palette {
	return Palette{
		Mode:           ThemeInk,
		Name:           "Ink",
		BgScripture:    lipgloss.Color("#1B1A18"),
		BgScriptureFoc: lipgloss.Color("#26231F"),
		BgMargin:       lipgloss.Color("#211F1C"),
		BgMarginFoc:    lipgloss.Color("#2D2924"),
		BgFooter:       lipgloss.Color("#161513"),
		BgSumi:         lipgloss.Color("#131210"),
		BgSumiFocus:    lipgloss.Color("#2D1F1C"),
		BgOmnibox:      lipgloss.Color("#1F1D1A"),
		BgOmniboxSel:   lipgloss.Color("#31231F"),

		Ink:      lipgloss.Color("#F2EDE2"),
		InkSoft:  lipgloss.Color("#A8A094"),
		InkFaint: lipgloss.Color("#787167"),

		SumiText:   lipgloss.Color("#F2EDE2"),
		SumiMuted:  lipgloss.Color("#A8A094"),
		SumiFaint:  lipgloss.Color("#6B645B"),
		SumiAnchor: lipgloss.Color("#F07867"),
		SumiAI:     lipgloss.Color("#C2A0F2"),
		SumiOk:     lipgloss.Color("#6CD09A"),
		SumiRule:   lipgloss.Color("#2D2A26"),

		Vermilion:    lipgloss.Color("#F07867"),
		VermilionInk: lipgloss.Color("#F07867"),
		AIViolet:     lipgloss.Color("#C2A0F2"),
		AIBg:         lipgloss.Color("#2D2240"),
		OkGreen:      lipgloss.Color("#6CD09A"),
		OkBg:         lipgloss.Color("#193325"),
		GuideAmber:   lipgloss.Color("#E2B868"),
		ErrorRed:     lipgloss.Color("#F07867"),

		Crease:         lipgloss.Color("#36322D"),
		Hairline:       lipgloss.Color("#2C2925"),
		HairlineMargin: lipgloss.Color("#332F2A"),

		HlGoldBg:   lipgloss.Color("#473614"),
		HlGoldFg:   lipgloss.Color("#FAE8BE"),
		HlBlueBg:   lipgloss.Color("#183552"),
		HlBlueFg:   lipgloss.Color("#DCEEFF"),
		HlGreenBg:  lipgloss.Color("#163D28"),
		HlGreenFg:  lipgloss.Color("#D2F7E3"),
		HlPinkBg:   lipgloss.Color("#4A1E33"),
		HlPinkFg:   lipgloss.Color("#FCE0EC"),
		HlPurpleBg: lipgloss.Color("#342152"),
		HlPurpleFg: lipgloss.Color("#EDE3FC"),
		HlOrangeBg: lipgloss.Color("#4D2511"),
		HlOrangeFg: lipgloss.Color("#FDE3D2"),
	}
}

// DetectInitialPalette picks Paper or Ink based on INTERLEAF_THEME or terminal background.
func DetectInitialPalette() Palette {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("INTERLEAF_THEME"))) {
	case "paper", "light":
		return PaperPalette()
	case "ink", "dark":
		return InkPalette()
	}
	if lipgloss.HasDarkBackground() {
		return InkPalette()
	}
	return PaperPalette()
}

// HighlightColors returns the inline wash background, high-contrast foreground,
// and whether the style is underline-only.
func (p Palette) HighlightColors(style string) (bg, fg lipgloss.Color, underline bool) {
	switch strings.ToLower(style) {
	case "blue":
		return p.HlBlueBg, p.HlBlueFg, false
	case "green":
		return p.HlGreenBg, p.HlGreenFg, false
	case "pink":
		return p.HlPinkBg, p.HlPinkFg, false
	case "purple":
		return p.HlPurpleBg, p.HlPurpleFg, false
	case "orange":
		return p.HlOrangeBg, p.HlOrangeFg, false
	case "underline":
		return "", p.Ink, true
	default:
		return p.HlGoldBg, p.HlGoldFg, false
	}
}

// Span is an atomic styled text run that ALWAYS paints an explicit background,
// eliminating mid-line ANSI reset background bleed completely.
type Span struct {
	Text      string
	Fg        lipgloss.Color
	Bg        lipgloss.Color
	Bold      bool
	Italic    bool
	Underline bool
}

// S builds a simple foreground Span on an inherited surface background.
func S(text string, fg lipgloss.Color) Span {
	return Span{Text: text, Fg: fg}
}

// SB builds a bold foreground Span.
func SB(text string, fg lipgloss.Color) Span {
	return Span{Text: text, Fg: fg, Bold: true}
}

// SI builds an italic foreground Span.
func SI(text string, fg lipgloss.Color) Span {
	return Span{Text: text, Fg: fg, Italic: true}
}

// Pill builds a compact inline badge Span with its own background fill.
func Pill(text string, fg, bg lipgloss.Color, bold bool) Span {
	return Span{Text: text, Fg: fg, Bg: bg, Bold: bold}
}

func renderSpan(sp Span, defaultBg lipgloss.Color) string {
	if sp.Text == "" {
		return ""
	}
	bg := sp.Bg
	if bg == "" {
		bg = defaultBg
	}
	st := lipgloss.NewStyle().Background(bg)
	if sp.Fg != "" {
		st = st.Foreground(sp.Fg)
	}
	if sp.Bold {
		st = st.Bold(true)
	}
	if sp.Italic {
		st = st.Italic(true)
	}
	if sp.Underline {
		st = st.Underline(true)
	}
	return st.Render(sp.Text)
}

// FillBg renders `n` spaces painted solidly with `bg`.
func FillBg(bg lipgloss.Color, n int) string {
	if n <= 0 {
		return ""
	}
	return lipgloss.NewStyle().Background(bg).Render(strings.Repeat(" ", n))
}

// RenderLine paints a sequence of Spans onto a fixed-width row of `width` cells
// backed by `defaultBg`, truncating cleanly with `…` if wider and padding with
// `defaultBg` spaces if narrower. Zero ANSI background gaps ever occur.
func RenderLine(defaultBg lipgloss.Color, width int, spans ...Span) string {
	if width <= 0 {
		return ""
	}
	var out strings.Builder
	used := 0
	for _, sp := range spans {
		if sp.Text == "" {
			continue
		}
		rem := width - used
		if rem <= 0 {
			break
		}
		w := CellWidth(sp.Text)
		if w <= rem {
			out.WriteString(renderSpan(sp, defaultBg))
			used += w
		} else {
			trunc := TruncateCells(sp.Text, rem)
			tw := CellWidth(trunc)
			sp.Text = trunc
			out.WriteString(renderSpan(sp, defaultBg))
			used += tw
			break
		}
	}
	if used < width {
		out.WriteString(FillBg(defaultBg, width-used))
	}
	return out.String()
}

// RenderLR paints left-aligned and right-aligned span groups on a single row of
// `width` cells backed by `defaultBg`, collapsing gracefully when space is tight.
func RenderLR(defaultBg lipgloss.Color, width, padX int, left, right []Span) string {
	if width <= 0 {
		return ""
	}
	inner := width - padX*2
	if inner <= 4 {
		return RenderLine(defaultBg, width, left...)
	}
	lw := SpansWidth(left)
	rw := SpansWidth(right)

	var row []Span
	if padX > 0 {
		row = append(row, Span{Text: strings.Repeat(" ", padX)})
	}
	if rw > 0 && lw+2+rw <= inner {
		row = append(row, left...)
		row = append(row, Span{Text: strings.Repeat(" ", inner-lw-rw)})
		row = append(row, right...)
	} else if rw > 0 && rw+6 < inner {
		maxLeft := inner - rw - 2
		trimmedLeft := TruncateSpans(left, maxLeft)
		tlw := SpansWidth(trimmedLeft)
		row = append(row, trimmedLeft...)
		row = append(row, Span{Text: strings.Repeat(" ", maxInt(1, inner-tlw-rw))})
		row = append(row, right...)
	} else {
		row = append(row, TruncateSpans(left, inner)...)
	}
	if padX > 0 {
		row = append(row, Span{Text: strings.Repeat(" ", padX)})
	}
	return RenderLine(defaultBg, width, row...)
}

// RuleLine renders a full-width horizontal rule across `width` cells on `bg`.
func RuleLine(bg, fg lipgloss.Color, glyph string, width, insetX int) string {
	if width <= 0 {
		return ""
	}
	if insetX*2 >= width {
		insetX = 0
	}
	mid := width - insetX*2
	var spans []Span
	if insetX > 0 {
		spans = append(spans, Span{Text: strings.Repeat(" ", insetX)})
	}
	spans = append(spans, Span{Text: strings.Repeat(glyph, mid), Fg: fg})
	if insetX > 0 {
		spans = append(spans, Span{Text: strings.Repeat(" ", insetX)})
	}
	return RenderLine(bg, width, spans...)
}

// CellWidth returns the exact terminal display column width of plain text `s`.
func CellWidth(s string) int {
	return runewidth.StringWidth(s)
}

// SpansWidth sums the cell widths of `spans`.
func SpansWidth(spans []Span) int {
	n := 0
	for _, sp := range spans {
		n += CellWidth(sp.Text)
	}
	return n
}

// TruncateCells truncates plain UTF-8 text `s` to at most `maxCols` display cells,
// appending `…` when truncated. Never splits multi-byte UTF-8 runes.
func TruncateCells(s string, maxCols int) string {
	if maxCols <= 0 {
		return ""
	}
	if CellWidth(s) <= maxCols {
		return s
	}
	if maxCols == 1 {
		return "…"
	}
	target := maxCols - 1
	var b strings.Builder
	w := 0
	for _, r := range s {
		rw := runewidth.RuneWidth(r)
		if w+rw > target {
			break
		}
		b.WriteRune(r)
		w += rw
	}
	b.WriteRune('…')
	return b.String()
}

// TruncateSpans trims a slice of Spans to fit within `maxCols` cells.
func TruncateSpans(spans []Span, maxCols int) []Span {
	if maxCols <= 0 {
		return nil
	}
	var out []Span
	used := 0
	for _, sp := range spans {
		if sp.Text == "" {
			continue
		}
		rem := maxCols - used
		if rem <= 0 {
			break
		}
		w := CellWidth(sp.Text)
		if w <= rem {
			out = append(out, sp)
			used += w
		} else {
			sp.Text = TruncateCells(sp.Text, rem)
			out = append(out, sp)
			break
		}
	}
	return out
}

// PadRightCells pads `s` on the right with spaces to reach `cols` cells.
func PadRightCells(s string, cols int) string {
	w := CellWidth(s)
	if w >= cols {
		return s
	}
	return s + strings.Repeat(" ", cols-w)
}

// PadLeftCells pads `s` on the left with spaces to reach `cols` cells.
func PadLeftCells(s string, cols int) string {
	w := CellWidth(s)
	if w >= cols {
		return s
	}
	return strings.Repeat(" ", cols-w) + s
}
