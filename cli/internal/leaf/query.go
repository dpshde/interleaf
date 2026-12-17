package leaf

import (
	"fmt"
	"strings"
)

// QueryResult mirrors the JSON output returned by `GET /v1/leaf?q=<expr>`.
type QueryResult struct {
	OK    bool       `json:"ok"`
	Query string     `json:"query,omitempty"`
	Count int        `json:"count"`
	Items []Artifact `json:"items"`
	Error string     `json:"error,omitempty"`
}

// EvaluateQuery executes Part II `.leaf` queries locally over a Document:
//
//	artifacts | all | marks | notes | xrefs | reads [where <pred> [and|or <pred>...]]
//
// Supported predicates:
//
//	ref in <REF>, ref = <REF>, tag = #tag, by = <actor>, style = <style>,
//	status = proposed|verified, rel = <rel>, plan = "<name>",
//	date >= YYYY-MM-DD, date <= YYYY-MM-DD, date = YYYY-MM-DD, text ~ "<substr>"
func EvaluateQuery(doc *Document, expr string) QueryResult {
	expr = strings.TrimSpace(expr)
	if expr == "" {
		return QueryResult{OK: false, Error: "Query expression cannot be empty."}
	}

	lower := strings.ToLower(expr)
	target := "all"
	wherePart := ""

	fields := strings.Fields(expr)
	first := strings.ToLower(fields[0])
	switch first {
	case "artifacts", "all", "marks", "notes", "xrefs", "reads":
		target = first
		if target == "artifacts" {
			target = "all"
		}
		rest := strings.TrimSpace(expr[len(fields[0]):])
		if rest != "" {
			if strings.HasPrefix(strings.ToLower(rest), "where ") {
				wherePart = strings.TrimSpace(rest[len("where "):])
			} else {
				return QueryResult{OK: false, Query: expr, Error: fmt.Sprintf("Expected 'where' after '%s'", first)}
			}
		}
	case "where":
		wherePart = strings.TrimSpace(expr[len("where"):])
	default:
		// Allow bare predicate shorthand (`ref in ROM.8` or `tag = #grace`) or plain text filter
		if strings.Contains(lower, " in ") || strings.Contains(lower, "=") || strings.Contains(lower, "~") {
			wherePart = expr
		} else {
			return QueryResult{OK: false, Query: expr, Error: fmt.Sprintf("Unknown query target '%s' (use artifacts, marks, notes, xrefs, or reads)", fields[0])}
		}
	}

	pred, err := compilePredicate(wherePart)
	if err != nil {
		return QueryResult{OK: false, Query: expr, Error: err.Error()}
	}

	items := make([]Artifact, 0)
	for _, a := range doc.VisibleArtifacts() {
		if !matchesTarget(a.Kind, target) {
			continue
		}
		if pred != nil && !pred(a) {
			continue
		}
		items = append(items, a)
	}
	return QueryResult{OK: true, Query: expr, Count: len(items), Items: items}
}

func matchesTarget(kind, target string) bool {
	switch target {
	case "all":
		return true
	case "marks":
		return kind == "mark"
	case "notes":
		return kind == "note"
	case "xrefs":
		return kind == "xref"
	case "reads":
		return kind == "read"
	default:
		return false
	}
}

type predFn func(Artifact) bool

func compilePredicate(raw string) (predFn, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	orClauses := splitKeyword(raw, "or")
	var orFns []predFn
	for _, oc := range orClauses {
		andClauses := splitKeyword(oc, "and")
		var andFns []predFn
		for _, ac := range andClauses {
			fn, err := compileAtom(ac)
			if err != nil {
				return nil, err
			}
			andFns = append(andFns, fn)
		}
		orFns = append(orFns, func(a Artifact) bool {
			for _, f := range andFns {
				if !f(a) {
					return false
				}
			}
			return true
		})
	}
	return func(a Artifact) bool {
		for _, f := range orFns {
			if f(a) {
				return true
			}
		}
		return false
	}, nil
}

func compileAtom(clause string) (predFn, error) {
	clause = strings.TrimSpace(clause)
	if strings.HasPrefix(clause, "(") && strings.HasSuffix(clause, ")") {
		return compilePredicate(clause[1 : len(clause)-1])
	}
	if rest, ok := cutPrefixWordCI(clause, "not"); ok {
		inner, err := compileAtom(rest)
		if err != nil {
			return nil, err
		}
		return func(a Artifact) bool { return !inner(a) }, nil
	}

	// Find operator in order of longest first
	ops := []string{">=", "<=", "!=", "=", "~", " in "}
	lower := strings.ToLower(clause)
	opFound := ""
	opPos := -1
	for _, op := range ops {
		if idx := indexOutsideQuotes(lower, op); idx >= 0 {
			opFound = strings.TrimSpace(op)
			opPos = idx
			break
		}
	}
	if opPos < 0 {
		return nil, fmt.Errorf("invalid predicate '%s'", clause)
	}
	lhs := strings.ToLower(strings.TrimSpace(clause[:opPos]))
	rhsRaw := strings.TrimSpace(clause[opPos+len(opFound):])
	if opFound == "in" {
		rhsRaw = strings.TrimSpace(clause[opPos+4:])
	}
	rhs := unquoteValue(rhsRaw)

	switch lhs {
	case "ref":
		if opFound == "in" {
			return func(a Artifact) bool {
				return RefInScope(a.PrimaryRef(), rhs) || (a.Kind == "xref" && RefInScope(a.To, rhs))
			}, nil
		}
		if opFound == "=" {
			want := NormalizeRef(rhs)
			return func(a Artifact) bool { return NormalizeRef(a.PrimaryRef()) == want }, nil
		}
		if opFound == "!=" {
			want := NormalizeRef(rhs)
			return func(a Artifact) bool { return NormalizeRef(a.PrimaryRef()) != want }, nil
		}
	case "tag", "tags":
		want := strings.ToLower(NormalizeTag(rhs))
		return func(a Artifact) bool {
			has := false
			for _, t := range a.Tags {
				if strings.ToLower(t) == want {
					has = true
					break
				}
			}
			if opFound == "!=" {
				return !has
			}
			return has
		}, nil
	case "by", "actor":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			match := strings.ToLower(a.Blame.By) == want || strings.HasPrefix(strings.ToLower(a.Blame.By), want+":")
			if opFound == "!=" {
				return !match
			}
			return match
		}, nil
	case "status":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			st := "verified"
			if a.IsProposed() {
				st = "proposed"
			}
			if opFound == "!=" {
				return st != want
			}
			return st == want
		}, nil
	case "style":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			if opFound == "!=" {
				return strings.ToLower(a.Style) != want
			}
			return strings.ToLower(a.Style) == want
		}, nil
	case "rel":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			if opFound == "!=" {
				return strings.ToLower(a.Rel) != want
			}
			return strings.ToLower(a.Rel) == want
		}, nil
	case "plan":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			p := strings.ToLower(deref(a.Plan))
			if opFound == "~" {
				return strings.Contains(p, want)
			}
			if opFound == "!=" {
				return p != want
			}
			return p == want
		}, nil
	case "text", "quote":
		want := strings.ToLower(rhs)
		return func(a Artifact) bool {
			hay := strings.ToLower(a.Text + " " + deref(a.Quote))
			match := strings.Contains(hay, want)
			if opFound == "!=" {
				return !match
			}
			return match
		}, nil
	case "date":
		return func(a Artifact) bool {
			d := a.Date
			if d == "" {
				d = deref(a.Blame.Date)
			}
			if d == "" {
				return false
			}
			switch opFound {
			case "=":
				return d == rhs
			case "!=":
				return d != rhs
			case ">=":
				return d >= rhs
			case "<=":
				return d <= rhs
			}
			return false
		}, nil
	}

	return nil, fmt.Errorf("unsupported filter field '%s' or operator '%s'", lhs, opFound)
}

func splitKeyword(s, kw string) []string {
	needle := " " + kw + " "
	lower := strings.ToLower(s)
	var out []string
	start := 0
	inQuote := false
	depth := 0
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == '"' && (i == 0 || s[i-1] != '\\') {
			inQuote = !inQuote
		} else if !inQuote {
			if ch == '(' {
				depth++
			} else if ch == ')' && depth > 0 {
				depth--
			} else if depth == 0 && strings.HasPrefix(lower[i:], needle) {
				out = append(out, strings.TrimSpace(s[start:i]))
				start = i + len(needle)
				i += len(needle) - 1
			}
		}
	}
	out = append(out, strings.TrimSpace(s[start:]))
	return out
}

func indexOutsideQuotes(s, needle string) int {
	inQuote := false
	for i := 0; i <= len(s)-len(needle); i++ {
		if s[i] == '"' && (i == 0 || s[i-1] != '\\') {
			inQuote = !inQuote
			continue
		}
		if !inQuote && s[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}

func cutPrefixWordCI(s, word string) (string, bool) {
	if len(s) <= len(word) {
		return "", false
	}
	if strings.EqualFold(s[:len(word)], word) && (s[len(word)] == ' ' || s[len(word)] == '\t') {
		return strings.TrimSpace(s[len(word):]), true
	}
	return "", false
}

func unquoteValue(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		if q, _, err := parseQuotedString(s); err == nil {
			return q
		}
	}
	return s
}

// ExportMarkdown renders a clean, readable Markdown export of a local Document.
func ExportMarkdown(doc *Document, wikilinks bool) string {
	var b strings.Builder
	title := strings.TrimSpace(deref(doc.Header.Title))
	if title == "" {
		title = "Interleaf Study"
	}
	b.WriteString("# " + title + "\n\n")

	refOrder := make([]string, 0)
	byRef := make(map[string][]Artifact)
	for _, a := range doc.VisibleArtifacts() {
		r := a.PrimaryRef()
		if _, ok := byRef[r]; !ok {
			refOrder = append(refOrder, r)
		}
		byRef[r] = append(byRef[r], a)
	}

	for _, ref := range refOrder {
		heading := HumanRef(ref)
		if wikilinks {
			heading = fmt.Sprintf("[[%s|%s]]", ref, heading)
		}
		b.WriteString("## " + heading + "\n\n")
		for _, a := range byRef[ref] {
			badge := ""
			if a.IsProposed() {
				badge = fmt.Sprintf(" *(proposed by %s)*", a.Blame.By)
			}
			switch a.Kind {
			case "mark":
				if a.Quote != nil && *a.Quote != "" {
					b.WriteString(fmt.Sprintf("- **%s**: \"%s\"%s%s\n", a.Style, *a.Quote, formatTags(a.Tags), badge))
				} else {
					b.WriteString(fmt.Sprintf("- **%s** highlight%s%s\n", a.Style, formatTags(a.Tags), badge))
				}
			case "note":
				for i, line := range strings.Split(strings.ReplaceAll(a.Text, "\r\n", "\n"), "\n") {
					if i == 0 {
						b.WriteString(fmt.Sprintf("- %s%s%s\n", strings.TrimPrefix(line, "- "), formatTags(a.Tags), badge))
					} else if strings.TrimSpace(line) != "" {
						b.WriteString("  " + line + "\n")
					}
				}
			case "xref":
				toLabel := HumanRef(a.To)
				if wikilinks {
					toLabel = fmt.Sprintf("[[%s|%s]]", a.To, toLabel)
				}
				b.WriteString(fmt.Sprintf("- Cross-reference (%s): %s%s\n", a.Rel, toLabel, badge))
			case "read":
				plan := ""
				if a.Plan != nil && *a.Plan != "" {
					plan = fmt.Sprintf(" (%s)", *a.Plan)
				}
				b.WriteString(fmt.Sprintf("- Read %s%s\n", a.Date, plan))
			}
		}
		b.WriteString("\n")
	}

	if len(doc.Chains) > 0 {
		b.WriteString("## Chains\n\n")
		for _, c := range doc.Chains {
			b.WriteString(fmt.Sprintf("- **%s** (%s): %s\n", c.Name, c.Rel, strings.Join(c.Refs, " -> ")))
		}
		b.WriteString("\n")
	}
	return b.String()
}
