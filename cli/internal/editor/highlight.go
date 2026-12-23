// Package editor implements Interleaf's Web-RAW-inspired terminal `.leaf` editor
// following DESIGN.md (Matte Sumi Ink `#1B1A18` & Washi Paper `#F7F4EA`, centered
// soft-wrap with hanging indent, single-source Rust WASM IntelliSense + diagnostics,
// floating Washi Cream BSB Scripture Peek, inline Find, and Spaces switching).
package editor

import (
	"regexp"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/muesli/termenv"
)

type syntaxStyles struct {
	paper bool

	// Grounds & chrome
	bg               lipgloss.Color
	barBg            lipgloss.Color
	activeBg         lipgloss.Color
	selBg            lipgloss.Color
	matchBg          lipgloss.Color
	activeMatchBg    lipgloss.Color
	activeMatchFg    lipgloss.Color
	popBg            lipgloss.Color
	popSelBg         lipgloss.Color
	hairlineFg       lipgloss.Color
	gutterRuleFg     lipgloss.Color
	gutterRuleActFg  lipgloss.Color
	cardBorderFg     lipgloss.Color
	cursorBg         lipgloss.Color
	cursorFg         lipgloss.Color
	washiCardBg      lipgloss.Color
	washiCardInk     lipgloss.Color
	washiCardRef     lipgloss.Color
	washiCardSoft    lipgloss.Color

	// Foreground token styles (without fixed background so row bg composes cleanly)
	text         lipgloss.Style
	muted        lipgloss.Style
	faint        lipgloss.Style
	comment      lipgloss.Style
	anchor       lipgloss.Style
	tag          lipgloss.Style
	ai           lipgloss.Style
	ok           lipgloss.Style
	quote        lipgloss.Style
	fence        lipgloss.Style
	strongs      lipgloss.Style
	mdMarker     lipgloss.Style
	mdBold       lipgloss.Style
	mdItalic     lipgloss.Style
	mdBoldItalic lipgloss.Style
	marks        map[string]lipgloss.Style
	swatches     map[string]lipgloss.Style
}

var strongsRe = regexp.MustCompile(`^[GH][0-9]{1,5}[a-z]?$`)

func newSyntaxStyles() syntaxStyles {
	return newSyntaxStylesFor(false)
}

func newSyntaxStylesFor(paper bool) syntaxStyles {
	r := lipgloss.DefaultRenderer()
	r.SetColorProfile(termenv.TrueColor)
	if paper {
		return syntaxStyles{
			paper:           true,
			bg:              lipgloss.Color("#F7F4EA"),
			barBg:           lipgloss.Color("#EFEADF"),
			activeBg:        lipgloss.Color("#EFEADF"),
			selBg:           lipgloss.Color("#F0D9D2"),
			matchBg:         lipgloss.Color("#F5E3B8"),
			activeMatchBg:   lipgloss.Color("#C33D29"),
			activeMatchFg:   lipgloss.Color("#FDFCF9"),
			popBg:           lipgloss.Color("#FDFCF9"),
			popSelBg:        lipgloss.Color("#F2E4DF"),
			hairlineFg:      lipgloss.Color("#DDD6C7"),
			gutterRuleFg:    lipgloss.Color("#D2C9B8"),
			gutterRuleActFg: lipgloss.Color("#C33D29"),
			cardBorderFg:    lipgloss.Color("#C9C0B0"),
			cursorBg:        lipgloss.Color("#C33D29"),
			cursorFg:        lipgloss.Color("#FDFCF9"),
			washiCardBg:     lipgloss.Color("#FDFCF9"),
			washiCardInk:    lipgloss.Color("#1A1A1A"),
			washiCardRef:    lipgloss.Color("#9D2B1B"),
			washiCardSoft:   lipgloss.Color("#5C5851"),
			text:            r.NewStyle().Foreground(lipgloss.Color("#1A1A1A")),
			muted:           r.NewStyle().Foreground(lipgloss.Color("#5C5851")),
			faint:           r.NewStyle().Foreground(lipgloss.Color("#847E74")),
			comment:         r.NewStyle().Italic(true).Foreground(lipgloss.Color("#847E74")),
			anchor:          r.NewStyle().Bold(true).Foreground(lipgloss.Color("#9D2B1B")),
			tag:             r.NewStyle().Foreground(lipgloss.Color("#9D2B1B")),
			ai:              r.NewStyle().Bold(true).Foreground(lipgloss.Color("#683EA1")),
			ok:              r.NewStyle().Bold(true).Foreground(lipgloss.Color("#1D6840")),
			quote:           r.NewStyle().Foreground(lipgloss.Color("#3D3730")),
			fence:           r.NewStyle().Bold(true).Foreground(lipgloss.Color("#8C5C19")),
			strongs:         r.NewStyle().Foreground(lipgloss.Color("#8C5C19")),
			mdMarker:        r.NewStyle().Foreground(lipgloss.Color("#847E74")),
			mdBold:          r.NewStyle().Bold(true).Foreground(lipgloss.Color("#1A1A1A")),
			mdItalic:        r.NewStyle().Italic(true).Foreground(lipgloss.Color("#1A1A1A")),
			mdBoldItalic:    r.NewStyle().Bold(true).Italic(true).Foreground(lipgloss.Color("#1A1A1A")),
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
				"gold":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#8C5C19")),
				"blue":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#1D5C96")),
				"green":     r.NewStyle().Bold(true).Foreground(lipgloss.Color("#1D6840")),
				"pink":      r.NewStyle().Bold(true).Foreground(lipgloss.Color("#9E2A5E")),
				"purple":    r.NewStyle().Bold(true).Foreground(lipgloss.Color("#683EA1")),
				"orange":    r.NewStyle().Bold(true).Foreground(lipgloss.Color("#A64B17")),
				"underline": r.NewStyle().Underline(true).Foreground(lipgloss.Color("#3D3730")),
			},
		}
	}

	return syntaxStyles{
		paper:           false,
		bg:              lipgloss.Color("#1B1A18"),
		barBg:           lipgloss.Color("#141311"),
		activeBg:        lipgloss.Color("#23211E"),
		selBg:           lipgloss.Color("#3B2924"),
		matchBg:         lipgloss.Color("#4A3A14"),
		activeMatchBg:   lipgloss.Color("#9D2B1B"),
		activeMatchFg:   lipgloss.Color("#F2EDE2"),
		popBg:           lipgloss.Color("#24221F"),
		popSelBg:        lipgloss.Color("#3A2622"),
		hairlineFg:      lipgloss.Color("#302D28"),
		gutterRuleFg:    lipgloss.Color("#3E3A34"),
		gutterRuleActFg: lipgloss.Color("#7C4339"),
		cardBorderFg:    lipgloss.Color("#565048"),
		cursorBg:        lipgloss.Color("#F07867"),
		cursorFg:        lipgloss.Color("#1B1A18"),
		washiCardBg:     lipgloss.Color("#F7F4EA"),
		washiCardInk:    lipgloss.Color("#1A1A1A"),
		washiCardRef:    lipgloss.Color("#9D2B1B"),
		washiCardSoft:   lipgloss.Color("#5C5851"),
		text:            r.NewStyle().Foreground(lipgloss.Color("#F2EDE2")),
		muted:           r.NewStyle().Foreground(lipgloss.Color("#A8A094")),
		faint:           r.NewStyle().Foreground(lipgloss.Color("#787167")),
		comment:         r.NewStyle().Italic(true).Foreground(lipgloss.Color("#787167")),
		anchor:          r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F07867")),
		tag:             r.NewStyle().Foreground(lipgloss.Color("#F07867")),
		ai:              r.NewStyle().Bold(true).Foreground(lipgloss.Color("#C2A0F2")),
		ok:              r.NewStyle().Bold(true).Foreground(lipgloss.Color("#6CD09A")),
		quote:           r.NewStyle().Foreground(lipgloss.Color("#EAE2D0")),
		fence:           r.NewStyle().Bold(true).Foreground(lipgloss.Color("#E2B868")),
		strongs:         r.NewStyle().Foreground(lipgloss.Color("#E2B868")),
		mdMarker:        r.NewStyle().Foreground(lipgloss.Color("#787167")),
		mdBold:          r.NewStyle().Bold(true).Foreground(lipgloss.Color("#F2EDE2")),
		mdItalic:        r.NewStyle().Italic(true).Foreground(lipgloss.Color("#F2EDE2")),
		mdBoldItalic:    r.NewStyle().Bold(true).Italic(true).Foreground(lipgloss.Color("#F2EDE2")),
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
	hasBg bool // true for mark highlight washes so row background doesn't overwrite them
}

// tokenizeLeafLine produces syntax-highlighted spans for one raw `.leaf` line.
func tokenizeLeafLine(line string, st syntaxStyles) []token {
	return tokenizeLeafLineCtx(line, false, st)
}

func tokenizeLeafLineCtx(line string, inNoteBody bool, st syntaxStyles) []token {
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
	if inNoteBody && indentLen >= 4 {
		return append(out, tokenizeProse(rest, st)...)
	}
	if strings.HasPrefix(rest, "@") {
		sp := strings.IndexByte(rest, ' ')
		if sp < 0 {
			return append(out, token{text: rest, style: st.anchor})
		}
		out = append(out, token{text: rest[:sp], style: st.anchor})
		return append(out, tokenizeProse(rest[sp:], st)...)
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
			hasBg := false
			if activeMark != "" {
				if ms, ok := st.marks[activeMark]; ok {
					qStyle = ms
					hasBg = activeMark != "underline"
				}
			}
			out = append(out, token{text: rest[i:j], style: qStyle, hasBg: hasBg})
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
			tok == "or" || tok == "not" || tok == "in" || tok == "ref" ||
			tok == "strongs" || tok == "=" || tok == "->" || tok == "<->":
			out = append(out, token{text: tok, style: st.muted})
		case strings.HasPrefix(tok, "#") && len(tok) > 1:
			out = append(out, token{text: tok, style: st.tag})
		case strings.HasPrefix(tok, "@") && len(tok) > 1:
			out = append(out, token{text: tok, style: st.anchor})
		case strings.HasPrefix(tok, "ai:"):
			out = append(out, token{text: tok, style: st.ai})
		case strings.HasPrefix(tok, "human:"):
			out = append(out, token{text: tok, style: st.ok})
		case strings.HasPrefix(tok, "source:"):
			out = append(out, token{text: tok, style: st.muted})
		case strongsRe.MatchString(strings.Trim(tok, "(),.;:")):
			out = append(out, token{text: tok, style: st.strongs})
		case looksCanonicalRefToken(tok):
			out = append(out, token{text: tok, style: st.anchor})
		default:
			out = append(out, token{text: tok, style: st.text})
		}
		i = j
	}
	return out
}

func looksCanonicalRefToken(tok string) bool {
	clean := strings.TrimRight(tok, ",.;:)")
	dot := strings.IndexByte(clean, '.')
	if dot < 2 || dot+1 >= len(clean) {
		return false
	}
	if clean[dot+1] < '0' || clean[dot+1] > '9' {
		return false
	}
	_, ok := leaf.ParseRef(clean)
	return ok
}

func isASCIIAlnum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

// tokenizeProse highlights inline [[REF]], #tags, Strong's codes (G2631/H7225),
// and *italic* / **bold** emphasis with dimmed delimiters.
func tokenizeProse(s string, st syntaxStyles) []token {
	var out []token
	plainStart := 0
	flush := func(end int) {
		if end > plainStart {
			out = append(out, token{text: s[plainStart:end], style: st.text})
		}
	}
	i := 0
	for i < len(s) {
		ch := s[i]
		// Inline [[REF]]
		if ch == '[' && i+1 < len(s) && s[i+1] == '[' {
			if closeIdx := strings.Index(s[i+2:], "]]"); closeIdx >= 0 {
				flush(i)
				end := i + 2 + closeIdx + 2
				out = append(out, token{text: s[i:end], style: st.anchor})
				i = end
				plainStart = i
				continue
			}
		}
		// Inline #tag
		if ch == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') && i+1 < len(s) && isASCIIAlnum(s[i+1]) {
			e := i + 1
			for e < len(s) && (isASCIIAlnum(s[e]) || s[e] == '-' || s[e] == '_' || s[e] == '/') {
				e++
			}
			flush(i)
			out = append(out, token{text: s[i:e], style: st.tag})
			i = e
			plainStart = i
			continue
		}
		// Inline Strong's code (G2631, H7225)
		if (ch == 'G' || ch == 'H') && (i == 0 || !isASCIIAlnum(s[i-1])) && i+1 < len(s) && s[i+1] >= '0' && s[i+1] <= '9' {
			e := i + 1
			for e < len(s) && isASCIIAlnum(s[e]) {
				e++
			}
			if strongsRe.MatchString(s[i:e]) {
				flush(i)
				out = append(out, token{text: s[i:e], style: st.strongs})
				i = e
				plainStart = i
				continue
			}
		}
		// Inline **bold** / *italic* / ***bold italic***
		if ch == '*' && (i == 0 || s[i-1] != '\\') {
			run := 0
			for i+run < len(s) && s[i+run] == '*' && run < 3 {
				run++
			}
			if run >= 1 && i+run < len(s) && s[i+run] != ' ' {
				delim := strings.Repeat("*", run)
				if rel := strings.Index(s[i+run:], delim); rel > 0 {
					closeAt := i + run + rel
					if s[closeAt-1] != ' ' && s[closeAt-1] != '\\' {
						flush(i)
						out = append(out, token{text: delim, style: st.mdMarker})
						var ms lipgloss.Style
						switch run {
						case 3:
							ms = st.mdBoldItalic
						case 2:
							ms = st.mdBold
						default:
							ms = st.mdItalic
						}
						out = append(out, token{text: s[i+run : closeAt], style: ms})
						out = append(out, token{text: delim, style: st.mdMarker})
						i = closeAt + run
						plainStart = i
						continue
					}
				}
			}
		}
		i++
	}
	flush(len(s))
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
