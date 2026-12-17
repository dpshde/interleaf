// Package tui renders the Interleaf Bubbletea TUI following DESIGN.md
// (Uncut Washi Sheet: Vermilion Kozo, Fold White/Paper, Matte Sumi Ink,
// strict violet AI-proposed vs. green human-verified provenance).
package tui

import "github.com/charmbracelet/lipgloss"

// Palette holds adaptive Paper (light) & Ink (dark) tokens from DESIGN.md.
var (
	ColInk           = lipgloss.AdaptiveColor{Light: "#1A1A1A", Dark: "#F2EDE2"}
	ColInkSoft       = lipgloss.AdaptiveColor{Light: "#5C5851", Dark: "#A8A094"}
	ColInkFaint      = lipgloss.AdaptiveColor{Light: "#847E74", Dark: "#787167"}
	ColVermilion     = lipgloss.AdaptiveColor{Light: "#C33D29", Dark: "#F07867"}
	ColVermilionInk  = lipgloss.AdaptiveColor{Light: "#9D2B1B", Dark: "#F07867"}
	ColAIViolet      = lipgloss.AdaptiveColor{Light: "#683EA1", Dark: "#C2A0F2"}
	ColVerifiedGreen = lipgloss.AdaptiveColor{Light: "#1D6840", Dark: "#6CD09A"}
	ColGuideAmber    = lipgloss.AdaptiveColor{Light: "#8C5C19", Dark: "#E2B868"}
	ColHairline      = lipgloss.AdaptiveColor{Light: "#D8CFBF", Dark: "#33302B"}
	ColSubtleBg      = lipgloss.AdaptiveColor{Light: "#F2EDE2", Dark: "#23211E"}
	ColErrorRed      = lipgloss.AdaptiveColor{Light: "#B8423E", Dark: "#E06C68"}

	// Highlight swatch colors
	ColHlGold   = lipgloss.AdaptiveColor{Light: "#9A6B16", Dark: "#E2B868"}
	ColHlBlue   = lipgloss.AdaptiveColor{Light: "#2B6CB0", Dark: "#7EB3EC"}
	ColHlGreen  = lipgloss.AdaptiveColor{Light: "#1D6840", Dark: "#6CD09A"}
	ColHlPink   = lipgloss.AdaptiveColor{Light: "#A63A6D", Dark: "#E598BA"}
	ColHlPurple = lipgloss.AdaptiveColor{Light: "#683EA1", Dark: "#C2A0F2"}
	ColHlOrange = lipgloss.AdaptiveColor{Light: "#B2521B", Dark: "#E89B6C"}
)

type Styles struct {
	Wordmark     lipgloss.Style
	DocTitle     lipgloss.Style
	Muted        lipgloss.Style
	Faint        lipgloss.Style
	Hairline     lipgloss.Style
	TabActive    lipgloss.Style
	TabInactive  lipgloss.Style
	Ref          lipgloss.Style
	Tag          lipgloss.Style
	AI           lipgloss.Style
	Verified     lipgloss.Style
	Live         lipgloss.Style
	Guide        lipgloss.Style
	Error        lipgloss.Style
	RowSelected  lipgloss.Style
	RowNormal    lipgloss.Style
	FocusBar     lipgloss.Style
	Heading      lipgloss.Style
	Body         lipgloss.Style
	Quote        lipgloss.Style
	KeyHint      lipgloss.Style
	ComposerBar  lipgloss.Style
	StatusBanner lipgloss.Style
}

func DefaultStyles() Styles {
	return Styles{
		Wordmark:     lipgloss.NewStyle().Foreground(ColVermilion).Bold(true),
		DocTitle:     lipgloss.NewStyle().Foreground(ColInk).Bold(true),
		Muted:        lipgloss.NewStyle().Foreground(ColInkSoft),
		Faint:        lipgloss.NewStyle().Foreground(ColInkFaint),
		Hairline:     lipgloss.NewStyle().Foreground(ColHairline),
		TabActive:    lipgloss.NewStyle().Foreground(ColVermilionInk).Bold(true).Background(ColSubtleBg).Padding(0, 1),
		TabInactive:  lipgloss.NewStyle().Foreground(ColInkSoft).Padding(0, 1),
		Ref:          lipgloss.NewStyle().Foreground(ColVermilionInk).Bold(true),
		Tag:          lipgloss.NewStyle().Foreground(ColVermilionInk),
		AI:           lipgloss.NewStyle().Foreground(ColAIViolet).Bold(true),
		Verified:     lipgloss.NewStyle().Foreground(ColVerifiedGreen).Bold(true),
		Live:         lipgloss.NewStyle().Foreground(ColVerifiedGreen).Bold(true),
		Guide:        lipgloss.NewStyle().Foreground(ColGuideAmber),
		Error:        lipgloss.NewStyle().Foreground(ColErrorRed).Bold(true),
		RowSelected:  lipgloss.NewStyle().Background(ColSubtleBg).Foreground(ColInk),
		RowNormal:    lipgloss.NewStyle().Foreground(ColInk),
		FocusBar:     lipgloss.NewStyle().Foreground(ColVermilion).Bold(true),
		Heading:      lipgloss.NewStyle().Foreground(ColInk).Bold(true),
		Body:         lipgloss.NewStyle().Foreground(ColInk),
		Quote:        lipgloss.NewStyle().Foreground(ColInkSoft).Italic(true),
		KeyHint:      lipgloss.NewStyle().Foreground(ColInk).Bold(true),
		ComposerBar:  lipgloss.NewStyle().Background(ColSubtleBg).Foreground(ColInk).Padding(0, 1),
		StatusBanner: lipgloss.NewStyle().Foreground(ColInkSoft),
	}
}

func HighlightStyle(style string) lipgloss.Style {
	switch style {
	case "blue":
		return lipgloss.NewStyle().Foreground(ColHlBlue).Bold(true)
	case "green":
		return lipgloss.NewStyle().Foreground(ColHlGreen).Bold(true)
	case "pink":
		return lipgloss.NewStyle().Foreground(ColHlPink).Bold(true)
	case "purple":
		return lipgloss.NewStyle().Foreground(ColHlPurple).Bold(true)
	case "orange":
		return lipgloss.NewStyle().Foreground(ColHlOrange).Bold(true)
	case "underline":
		return lipgloss.NewStyle().Foreground(ColInk).Underline(true)
	default:
		return lipgloss.NewStyle().Foreground(ColHlGold).Bold(true)
	}
}
