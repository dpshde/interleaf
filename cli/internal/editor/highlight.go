// Package editor implements a lightweight, single-pane `.leaf` file editor
// with live syntax highlighting (DESIGN.md Matte Sumi Ink), inline Rust-core
// diagnostics, canonical formatting, and a 1-key Raw <-> Pretty toggle.
package editor

import (
	"regexp"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

type syntaxStyles struct {
	text      lipgloss.Style
	muted     lipgloss.Style
	faint     lipgloss.Style
	comment   lipgloss.Style
	anchor    lipgloss.Style
	tag       lipgloss.Style
	ai        lipgloss.Style
	ok        lipgloss.Style
	quote     lipgloss.Style
	fence     lipgloss.Style
	strongs   lipgloss.Style
	marks     map[string]lipgloss.Style
	swatches  map[string]lipgloss.Style
	cursorBg  lipgloss.Color
	cursorFg  lipgloss.Color
	bg        lipgloss.Color
}

var strongsRe = regexp.MustCompile(`^[GH][0-9]{1,5}[a-z]?$`)

func newSyntaxStyles() syntaxStyles {
	r := lipgloss.DefaultRenderer()
	r.SetColorProfile(termenv.TrueColor)
	return syntaxStyles{
		text:     r.NewStyle().Foreground(lipgloss.Color("#F2EDE2")),
		muted:    r.NewStyle().Foreground(lipgloss.Color("#A8A094")),
		faint:    r.NewStyle().Foreground(lipgloss.Color("#787167")),
		comment:  r.NewStyle().Italic(true).Foreground(lipgloss.Color("#787167")),
		anchor:   r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F07867")),
		tag:      r.NewStyle().Foreground(lipgloss.Color("#F07867")),
		ai:       r.NewStyle().Bold(true).Foreground(lipgloss.Color("#C2A0F2")),
		ok:       r.NewStyle().Bold(true).Foreground(lipgloss.Color("#6CD09A")),
		quote:    r.NewStyle().Foreground(lipgloss.Color("#EAE2D0")),
		fence:    r.NewStyle().Bold(true).Foreground(lipgloss.Color("#E2B868")),
		strongs:  r.NewStyle().Foreground(lipgloss.Color("#E2B868")),
		cursorBg: lipgloss.Color("#F07867"),
		cursorFg: lipgloss.Color("#1B1A18"),
		bg:       lipgloss.Color("#1B1A18"),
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
			"gold":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#E2B868")),
			"blue":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#7AB8F5")),
			"green":     r.NewStyle().Bold(true).Foreground(lipgloss.Color("#6CD09A")),
			"pink":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F08DBB")),
			"purple":    r.NewStyle().Bold(true).Foreground(lipgloss.Color("#C2A0F2")),
			"orange":    r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F09D67")),
			"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#D6CFC2")),
		},
	}
}

type token struct {
	text  string
	style lipgloss.Style
}

// tokenizeLeafLine produces syntax-highlighted spans for one raw `.leaf` line.
func tokenizeLeafLine(line string, st syntaxStyles) []token {
	if line == "" {
		return nil
	}
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return []token{{text: line, style: st.faint}}
	}
	indentLen := len(line) - len(strings.TrimLeft(line, " \t"))
	var out []token
	if indentLen > 0 {
		out = append(out, token{text: line[:indentLen], style: st.faint})
	}
	rest := line[indentLen:]

	if strings.HasPrefix(rest, "//") || strings.HasPrefix(rest, "# ") || rest == "#" {
		return append(out, token{text: rest, style: st.comment})
	}
	if strings.HasPrefix(rest, ":::") {
		return append(out, token{text: rest, style: st.fence})
	}
	if strings.HasPrefix(rest, "@") {
		return append(out, token{text: rest, style: st.anchor})
	}

	activeMark := ""
	expectMarkStyle := false
	i := 0
	for i < len(rest) {
		ch := rest[i]

		// Quoted string (highlight using active mark wash when inside a `mark <style> "..."` line)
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
			qStyle := st.quote
			if activeMark != "" {
				if ms, ok := st.marks[activeMark]; ok {
					qStyle = ms
				}
			}
			out = append(out, token{text: rest[i:j], style: qStyle})
			i = j
			continue
		}

		// Wikilink [[REF]]
		if ch == '[' && i+1 < len(rest) && rest[i+1] == '[' {
			end := strings.Index(rest[i+2:], "]]")
			if end >= 0 {
				seg := rest[i : i+2+end+2]
				out = append(out, token{text: seg, style: st.anchor})
				i += len(seg)
				continue
			}
		}

		// Metadata brackets [rel fulfills, by ai:..., verified human:...]
		if ch == '[' {
			end := strings.IndexByte(rest[i:], ']')
			if end > 0 {
				out = append(out, tokenizeMetaBracket(rest[i:i+end+1], st)...)
				i += end + 1
				continue
			}
		}

		// Whitespace
		if ch == ' ' || ch == '\t' {
			j := i + 1
			for j < len(rest) && (rest[j] == ' ' || rest[j] == '\t') {
				j++
			}
			out = append(out, token{text: rest[i:j], style: st.faint})
			i = j
			continue
		}

		// Word token
		j := i + 1
		for j < len(rest) && rest[j] != ' ' && rest[j] != '\t' && rest[j] != '"' && rest[j] != '[' {
			j++
		}
		tok := rest[i:j]
		lower := strings.ToLower(tok)

		if expectMarkStyle {
			expectMarkStyle = false
			if sw, ok := st.swatches[lower]; ok {
				activeMark = lower
				out = append(out, token{text: tok, style: sw})
				i = j
				continue
			}
		}

		switch {
		case tok == "mark":
			expectMarkStyle = true
			out = append(out, token{text: tok, style: st.muted})
		case tok == "note" || tok == "note:" || tok == "xref" || tok == "read" ||
			tok == "chain" || tok == "rule" || tok == "where" || tok == "title" ||
			tok == "v11n" || tok == "by" || tok == "date" || tok == "and" ||
			tok == "or" || tok == "not" || tok == "in" || tok == "->" || tok == "<->":
			out = append(out, token{text: tok, style: st.muted})
		case strings.HasPrefix(tok, "#") && len(tok) > 1:
			out = append(out, token{text: tok, style: st.tag})
		case strings.HasPrefix(tok, "ai:"):
			out = append(out, token{text: tok, style: st.ai})
		case strings.HasPrefix(tok, "human:"):
			out = append(out, token{text: tok, style: st.ok})
		case strings.HasPrefix(tok, "source:"):
			out = append(out, token{text: tok, style: st.muted})
		case strongsRe.MatchString(strings.Trim(tok, "(),.;:")):
			out = append(out, token{text: tok, style: st.strongs})
		default:
			out = append(out, token{text: tok, style: st.text})
		}
		i = j
	}
	return out
}

func tokenizeMetaBracket(block string, st syntaxStyles) []token {
	inner := block[1 : len(block)-1]
	parts := strings.Split(inner, ",")
	out := []token{{text: "[", style: st.faint}}
	for idx, p := range parts {
		if idx > 0 {
			out = append(out, token{text: ",", style: st.faint})
		}
		leadLen := len(p) - len(strings.TrimLeft(p, " \t"))
		if leadLen > 0 {
			out = append(out, token{text: p[:leadLen], style: st.faint})
		}
		body := strings.TrimSpace(p)
		switch {
		case strings.HasPrefix(body, "by ai:"):
			out = append(out,
				token{text: "by ", style: st.muted},
				token{text: strings.TrimPrefix(body, "by "), style: st.ai},
			)
		case strings.HasPrefix(body, "by human:"):
			out = append(out,
				token{text: "by ", style: st.muted},
				token{text: strings.TrimPrefix(body, "by "), style: st.ok},
			)
		case strings.HasPrefix(body, "verified "):
			out = append(out, token{text: body, style: st.ok})
		default:
			out = append(out, token{text: body, style: st.muted})
		}
	}
	out = append(out, token{text: "]", style: st.faint})
	return out
}

// renderHighlightedLine slices a syntax-highlighted line to horizontal viewport
// `[xOff, xOff+width)` and optionally overlays an inverted block cursor at `cursorCol`.
func renderHighlightedLine(line string, xOff, width, cursorCol int, st syntaxStyles) string {
	tokens := tokenizeLeafLine(line, st)
	type styledRune struct {
		r     rune
		style lipgloss.Style
	}
	var cells []styledRune
	for _, tk := range tokens {
		for _, r := range tk.text {
			if r == '\t' {
				cells = append(cells, styledRune{r: ' ', style: tk.style}, styledRune{r: ' ', style: tk.style})
			} else {
				cells = append(cells, styledRune{r: r, style: tk.style})
			}
		}
	}

	curStyle := lipgloss.NewStyle().Background(st.cursorBg).Foreground(st.cursorFg)
	var b strings.Builder
	end := xOff + width
	for col := xOff; col < end; col++ {
		if col == cursorCol {
			ch := " "
			if col >= 0 && col < len(cells) {
				ch = string(cells[col].r)
			}
			b.WriteString(curStyle.Render(ch))
			continue
		}
		if col >= 0 && col < len(cells) {
			b.WriteString(cells[col].style.Render(string(cells[col].r)))
		}
	}
	return b.String()
}
