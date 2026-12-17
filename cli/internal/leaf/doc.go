// Package leaf implements the pure-Go .leaf AST, SPEC.md parser, canonical
// serializer, union merger, strict-blame provenance helpers, Part II query
// engine, and Markdown exporter. It matches the JSON AST returned by
// `GET /v1/leaf` (`Accept: application/json`) 1:1 so local files and remote
// `/v1/leaf` stores share a single representation with zero CGo.
package leaf

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Blame records strict authorship and human verification provenance.
type Blame struct {
	By           string  `json:"by"`
	ActorKind    string  `json:"actorKind,omitempty"`
	ActorID      string  `json:"actorId,omitempty"`
	Status       string  `json:"status"`
	VerifiedBy   *string `json:"verifiedBy"`
	VerifiedDate *string `json:"verifiedDate,omitempty"`
	Date         *string `json:"date,omitempty"`
}

// Header holds top-level document metadata.
type Header struct {
	Title *string `json:"title"`
	V11n  string  `json:"v11n"`
	By    *string `json:"by"`
	Date  *string `json:"date"`
}

// Artifact is a single `.leaf` statement (`mark`, `xref`, `note`, or `read`).
type Artifact struct {
	Kind          string   `json:"kind"`
	ID            string   `json:"id"`
	Ref           string   `json:"ref,omitempty"`
	Style         string   `json:"style,omitempty"`
	Quote         *string  `json:"quote,omitempty"`
	TR            *string  `json:"tr,omitempty"`
	Tags          []string `json:"tags,omitempty"`
	From          string   `json:"from,omitempty"`
	To            string   `json:"to,omitempty"`
	Bidirectional bool     `json:"bidirectional,omitempty"`
	Rel           string   `json:"rel,omitempty"`
	Text          string   `json:"text,omitempty"`
	Date          string   `json:"date,omitempty"`
	Plan          *string  `json:"plan,omitempty"`
	Blame         Blame    `json:"blame"`
	Line          int      `json:"line,omitempty"`
}

// PrimaryRef returns the canonical anchor reference for any artifact.
func (a Artifact) PrimaryRef() string {
	if a.Kind == "xref" {
		return a.From
	}
	return a.Ref
}

// IsProposed reports whether an artifact is AI-authored and awaiting human verification.
func (a Artifact) IsProposed() bool {
	return a.Blame.Status == "proposed" || (strings.HasPrefix(a.Blame.By, "ai:") && a.Blame.VerifiedBy == nil)
}

// IsAI reports whether the artifact originated from an AI actor (even after human verification).
func (a Artifact) IsAI() bool {
	return strings.HasPrefix(a.Blame.By, "ai:")
}

// Chain represents a named multi-passage progression (`chain "Name"`).
type Chain struct {
	Name  string   `json:"name"`
	Refs  []string `json:"refs"`
	Rel   string   `json:"rel"`
	Blame Blame    `json:"blame"`
	Line  int      `json:"line,omitempty"`
}

// Rule represents a declarative auto-style/auto-tag rule (`rule "Name"`).
type Rule struct {
	Name      string   `json:"name"`
	WhereExpr string   `json:"whereExpr"`
	Style     *string  `json:"style"`
	Tags      []string `json:"tags,omitempty"`
	ApplyTags []string `json:"applyTags"`
	Blame     Blame    `json:"blame"`
	Line      int      `json:"line,omitempty"`
}

// Diagnostic reports a parse error or warning.
type Diagnostic struct {
	Line     int    `json:"line"`
	Severity string `json:"severity"`
	Code     string `json:"code"`
	Message  string `json:"message"`
}

// Document matches the exact `SPEC.md` `ParsedDocument` JSON returned by `GET /v1/leaf`.
type Document struct {
	Rev         int          `json:"rev,omitempty"`
	Header      Header       `json:"header"`
	Artifacts   []Artifact   `json:"artifacts"`
	Chains      []Chain      `json:"chains"`
	Rules       []Rule       `json:"rules"`
	Diagnostics []Diagnostic `json:"diagnostics"`
}

// Stats summarizes a Document for CLI `info` and TUI headers.
type Stats struct {
	Marks    int
	Notes    int
	Xrefs    int
	Reads    int
	Chains   int
	Rules    int
	Proposed int
	Verified int
	Errors   int
	Warnings int
}

// Summary computes artifact and provenance counts.
func (d *Document) Summary() Stats {
	var s Stats
	if d == nil {
		return s
	}
	for _, a := range d.Artifacts {
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
		switch a.Kind {
		case "mark":
			s.Marks++
		case "note":
			s.Notes++
		case "xref":
			s.Xrefs++
		case "read":
			s.Reads++
		}
		if a.IsProposed() {
			s.Proposed++
		} else if a.Blame.VerifiedBy != nil {
			s.Verified++
		}
	}
	s.Chains = len(d.Chains)
	s.Rules = len(d.Rules)
	for _, diag := range d.Diagnostics {
		if diag.Severity == "error" {
			s.Errors++
		} else {
			s.Warnings++
		}
	}
	return s
}

// VisibleArtifacts returns artifacts excluding synthetic `chain:` xref duplicates.
func (d *Document) VisibleArtifacts() []Artifact {
	if d == nil {
		return nil
	}
	out := make([]Artifact, 0, len(d.Artifacts))
	for _, a := range d.Artifacts {
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
		out = append(out, a)
	}
	return out
}

// ValidStyles lists canonical highlight styles per SPEC.md.
var ValidStyles = map[string]bool{
	"gold": true, "blue": true, "green": true, "pink": true,
	"purple": true, "orange": true, "underline": true,
}

// ValidRels lists canonical cross-reference relations per SPEC.md.
var ValidRels = map[string]bool{
	"quotes": true, "alludes": true, "fulfills": true,
	"parallel": true, "contrasts": true, "see": true,
}

var (
	reActor = regexp.MustCompile(`^(human|ai|source|group|rule):[a-zA-Z0-9._-]+$`)
	reDate  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reTag   = regexp.MustCompile(`^#[a-zA-Z][a-zA-Z0-9_-]*$`)
	reRef   = regexp.MustCompile(`^[1-3]?[A-Z]{2,3}(\.\d+(\.\d+(-\d+)?)?)?(-([1-3]?[A-Z]{2,3}\.)?\d+(\.\d+)?)?$`)
)

func isValidISODate(d string) bool {
	if !reDate.MatchString(d) {
		return false
	}
	_, err := time.Parse("2006-01-02", d)
	return err == nil
}

var validWhereFields = map[string]bool{
	"ref": true, "from": true, "to": true, "links": true, "scope": true,
	"book": true, "testament": true, "section": true, "by": true, "actor": true,
	"status": true, "verified": true, "trusted": true, "style": true, "tag": true,
	"rel": true, "plan": true, "tr": true, "date": true, "kind": true, "has": true,
	"bidirectional": true, "file": true, "text": true, "strongs": true, "entity": true,
}

func validateRuleWhere(expr string) error {
	expr = strings.TrimSpace(expr)
	if expr == "" {
		return fmt.Errorf("empty where expression")
	}
	// Split on top-level `and` / `or` outside quotes & regexes and check leading field name.
	parts := splitWhereClauses(expr)
	for _, raw := range parts {
		clause := strings.TrimSpace(raw)
		for strings.HasPrefix(clause, "(") {
			clause = strings.TrimSpace(clause[1:])
		}
		for strings.HasSuffix(clause, ")") {
			clause = strings.TrimSpace(clause[:len(clause)-1])
		}
		if rest, ok := cutPrefixWord(strings.ToLower(clause), "not"); ok {
			clause = strings.TrimSpace(clause[len(clause)-len(rest):])
			for strings.HasPrefix(clause, "(") {
				clause = strings.TrimSpace(clause[1:])
			}
		}
		if clause == "" {
			continue
		}
		// Skip arrow predicates (`ROM.8 -> *`, `GAL.4 <-> ROM.8`, `ROM.8 -- *`)
		if strings.Contains(clause, "->") || strings.Contains(clause, "--") {
			continue
		}
		fields := strings.Fields(clause)
		if len(fields) == 0 {
			continue
		}
		head := strings.ToLower(fields[0])
		if head == "has" {
			continue
		}
		if i := strings.IndexAny(head, "=!<>~"); i > 0 {
			head = head[:i]
		}
		if strings.HasPrefix(head, "text[") && strings.HasSuffix(head, "]") {
			continue
		}
		if !validWhereFields[head] {
			return fmt.Errorf("unknown where field '%s'", fields[0])
		}
	}
	return nil
}

func splitWhereClauses(expr string) []string {
	var out []string
	var cur strings.Builder
	inQuote := false
	inRegex := false
	escaped := false
	i := 0
	for i < len(expr) {
		ch := expr[i]
		if inQuote {
			cur.WriteByte(ch)
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inQuote = false
			}
			i++
			continue
		}
		if inRegex {
			cur.WriteByte(ch)
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '/' {
				inRegex = false
			}
			i++
			continue
		}
		if ch == '"' {
			inQuote = true
			cur.WriteByte(ch)
			i++
			continue
		}
		if ch == '/' {
			inRegex = true
			cur.WriteByte(ch)
			i++
			continue
		}
		if i > 0 && (expr[i-1] == ' ' || expr[i-1] == '\t' || expr[i-1] == ')') {
			rem := strings.ToLower(expr[i:])
			if strings.HasPrefix(rem, "and") && len(rem) > 3 && (rem[3] == ' ' || rem[3] == '\t' || rem[3] == '(') {
				out = append(out, cur.String())
				cur.Reset()
				i += 3
				continue
			}
			if strings.HasPrefix(rem, "or") && len(rem) > 2 && (rem[2] == ' ' || rem[2] == '\t' || rem[2] == '(') {
				out = append(out, cur.String())
				cur.Reset()
				i += 2
				continue
			}
		}
		cur.WriteByte(ch)
		i++
	}
	if cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out
}

// NormalizeRef upper-cases and trims an OSIS ref (e.g. "jhn.3.16" -> "JHN.3.16").
func NormalizeRef(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// NormalizeTag ensures a leading `#` and strips disallowed characters.
func NormalizeTag(raw string) string {
	cleaned := strings.TrimSpace(raw)
	cleaned = strings.TrimLeft(cleaned, "#")
	if cleaned == "" {
		return ""
	}
	return "#" + cleaned
}

func makeBlame(by string, verifiedBy, verifiedDate, date *string) Blame {
	kind, id := splitActor(by)
	status := "verified"
	if kind == "ai" && verifiedBy == nil {
		status = "proposed"
	}
	return Blame{
		By:           by,
		ActorKind:    kind,
		ActorID:      id,
		Status:       status,
		VerifiedBy:   verifiedBy,
		VerifiedDate: verifiedDate,
		Date:         date,
	}
}

func splitActor(by string) (string, string) {
	if i := strings.IndexByte(by, ':'); i > 0 {
		return by[:i], by[i+1:]
	}
	return "", by
}

func strPtr(s string) *string {
	v := s
	return &v
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// NewEmpty creates a valid starter `.leaf` Document.
func NewEmpty(title, by string) *Document {
	if strings.TrimSpace(by) == "" {
		by = "human:reader"
	}
	today := time.Now().UTC().Format("2006-01-02")
	var titlePtr *string
	if strings.TrimSpace(title) != "" {
		titlePtr = strPtr(strings.TrimSpace(title))
	}
	return &Document{
		Header: Header{
			Title: titlePtr,
			V11n:  "eng",
			By:    strPtr(by),
			Date:  strPtr(today),
		},
		Artifacts:   []Artifact{},
		Chains:      []Chain{},
		Rules:       []Rule{},
		Diagnostics: []Diagnostic{},
	}
}

// Parse parses UTF-8 `.leaf` source text into a SPEC.md Document.
func Parse(source string) *Document {
	doc := &Document{
		Header:      Header{V11n: "eng"},
		Artifacts:   []Artifact{},
		Chains:      []Chain{},
		Rules:       []Rule{},
		Diagnostics: []Diagnostic{},
	}

	rawLines := strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n")

	type openNote struct {
		line       int
		refs       []string
		tags       []string
		blame      Blame
		bodyLines  []string
		baseIndent int
	}

	var (
		currentRefs      []string
		inChain          *Chain
		inRule           *Rule
		note             *openNote
		seenBody         bool
		artifactSeq      int
		headerStatus     string
		headerStatusLine int
	)

	flushNote := func() {
		if note == nil {
			return
		}
		// Trim trailing empty lines
		for len(note.bodyLines) > 0 && strings.TrimSpace(note.bodyLines[len(note.bodyLines)-1]) == "" {
			note.bodyLines = note.bodyLines[:len(note.bodyLines)-1]
		}
		text := strings.Join(note.bodyLines, "\n")
		if strings.TrimSpace(text) == "" {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: note.line, Severity: "warning", Code: "W006", Message: "Empty note: block",
			})
			note = nil
			return
		}
		for _, r := range note.refs {
			artifactSeq++
			doc.Artifacts = append(doc.Artifacts, Artifact{
				Kind:  "note",
				ID:    fmt.Sprintf("note:%d:%d", note.line, artifactSeq),
				Ref:   r,
				Text:  text,
				Tags:  append([]string(nil), note.tags...),
				Blame: note.blame,
				Line:  note.line,
			})
		}
		note = nil
	}

	flushChain := func() {
		if inChain != nil {
			if len(inChain.Refs) >= 2 {
				for i := 0; i+1 < len(inChain.Refs); i++ {
					artifactSeq++
					doc.Artifacts = append(doc.Artifacts, Artifact{
						Kind:          "xref",
						ID:            fmt.Sprintf("chain:%d:%d", inChain.Line, artifactSeq),
						From:          inChain.Refs[i],
						To:            inChain.Refs[i+1],
						Bidirectional: false,
						Rel:           inChain.Rel,
						Blame:         inChain.Blame,
						Line:          inChain.Line,
					})
				}
			}
			doc.Chains = append(doc.Chains, *inChain)
			inChain = nil
		}
	}

	flushRule := func() {
		if inRule != nil {
			if inRule.WhereExpr != "" {
				if err := validateRuleWhere(inRule.WhereExpr); err != nil {
					doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
						Line: inRule.Line, Severity: "error", Code: "E016",
						Message: fmt.Sprintf("Invalid where: %v", err),
					})
				}
			}
			doc.Rules = append(doc.Rules, *inRule)
			inRule = nil
		}
	}

	resolveBlame := func(lineNo int, actor string, meta parsedMeta, effDate *string) Blame {
		if meta.verifiedBy != nil && !strings.HasPrefix(*meta.verifiedBy, "human:") {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: lineNo, Severity: "error", Code: "E005",
				Message: fmt.Sprintf("Only human:<id> can verify (got '%s')", *meta.verifiedBy),
			})
		}
		if meta.deprecatedStatus != "" {
			if strings.HasPrefix(actor, "ai:") && meta.deprecatedStatus == "verified" && meta.verifiedBy == nil {
				doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
					Line: lineNo, Severity: "error", Code: "E003",
					Message: fmt.Sprintf("AI actor '%s' cannot claim 'status verified'", actor),
				})
			} else {
				doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
					Line: lineNo, Severity: "warning", Code: "W005",
					Message: fmt.Sprintf("Redundant 'status %s'", meta.deprecatedStatus),
				})
			}
		}
		return makeBlame(actor, meta.verifiedBy, meta.verifiedDate, effDate)
	}

	headerBy := func() string {
		if doc.Header.By != nil && *doc.Header.By != "" {
			return *doc.Header.By
		}
		return ""
	}

	for idx, rawLine := range rawLines {
		lineNo := idx + 1
		indent := countLeadingSpaces(rawLine)
		trimmed := strings.TrimSpace(rawLine)

		// Continuation lines inside a multi-line `note:` block.
		if note != nil {
			if trimmed == "" {
				note.bodyLines = append(note.bodyLines, "")
				continue
			}
			if indent >= 4 {
				if note.baseIndent < 0 {
					note.baseIndent = indent
				}
				strip := note.baseIndent
				if strip > indent {
					strip = indent
				}
				note.bodyLines = append(note.bodyLines, strings.TrimRight(rawLine[strip:], " \t"))
				continue
			}
			flushNote()
		}

		if trimmed == "" || strings.HasPrefix(trimmed, "//") {
			continue
		}

		// Top-level directives (indent == 0)
		if indent == 0 {
			flushChain()
			flushRule()

			if !seenBody {
				if rest, ok := cutPrefixWord(trimmed, "title"); ok {
					q, _, err := parseQuotedString(rest)
					if err == nil {
						doc.Header.Title = strPtr(q)
						continue
					}
				}
				if rest, ok := cutPrefixWord(trimmed, "v11n"); ok {
					doc.Header.V11n = strings.TrimSpace(rest)
					continue
				}
				if rest, ok := cutPrefixWord(trimmed, "by"); ok {
					actor := strings.TrimSpace(rest)
					if !reActor.MatchString(actor) {
						doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
							Line: lineNo, Severity: "error", Code: "E002",
							Message: fmt.Sprintf("Invalid actor '%s' (expected human:<id>, ai:<id>, or source:<id>)", actor),
						})
					} else {
						doc.Header.By = strPtr(actor)
					}
					continue
				}
				if rest, ok := cutPrefixWord(trimmed, "translation"); ok {
					doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
						Line: lineNo, Severity: "warning", Code: "W002",
						Message: fmt.Sprintf("Deprecated file-level 'translation %s'; use per-statement [tr %s]", strings.TrimSpace(rest), strings.ToUpper(strings.TrimSpace(rest))),
					})
					continue
				}
				if rest, ok := cutPrefixWord(trimmed, "status"); ok {
					headerStatus = strings.ToLower(strings.TrimSpace(rest))
					headerStatusLine = lineNo
					continue
				}
				if rest, ok := cutPrefixWord(trimmed, "date"); ok {
					d := strings.TrimSpace(rest)
					if isValidISODate(d) {
						doc.Header.Date = strPtr(d)
					} else {
						doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
							Line: lineNo, Severity: "error", Code: "E006",
							Message: fmt.Sprintf("Invalid ISO date '%s'", d),
						})
					}
					continue
				}
			}

			seenBody = true
			if strings.HasPrefix(trimmed, "@") {
				currentRefs = nil
				parts := strings.Split(strings.TrimPrefix(trimmed, "@"), ",")
				for _, p := range parts {
					r := NormalizeRef(p)
					if r == "" {
						continue
					}
					if !reRef.MatchString(r) {
						doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
							Line: lineNo, Severity: "error", Code: "E004",
							Message: fmt.Sprintf("Invalid passage reference '%s'", r),
						})
						continue
					}
					currentRefs = append(currentRefs, r)
				}
				continue
			}

			if rest, ok := cutPrefixWord(trimmed, "chain"); ok {
				currentRefs = nil
				name, after, err := parseQuotedString(rest)
				if err != nil {
					doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
						Line: lineNo, Severity: "error", Code: "E005", Message: "Expected quoted chain name",
					})
					continue
				}
				meta, _ := parseBracketMeta(after)
				actor := meta.by
				if actor == "" {
					actor = headerBy()
				}
				rel := meta.rel
				if rel == "" {
					rel = "see"
				}
				date := meta.date
				if date == nil {
					date = doc.Header.Date
				}
				inChain = &Chain{
					Name:  name,
					Refs:  []string{},
					Rel:   rel,
					Blame: resolveBlame(lineNo, actor, meta, date),
					Line:  lineNo,
				}
				continue
			}

			if rest, ok := cutPrefixWord(trimmed, "rule"); ok {
				currentRefs = nil
				name, after, err := parseQuotedString(rest)
				if err != nil {
					doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
						Line: lineNo, Severity: "error", Code: "E005", Message: "Expected quoted rule name",
					})
					continue
				}
				meta, _ := parseBracketMeta(after)
				actor := meta.by
				if actor == "" {
					actor = headerBy()
				}
				date := meta.date
				if date == nil {
					date = doc.Header.Date
				}
				inRule = &Rule{
					Name:      name,
					Tags:      []string{},
					ApplyTags: []string{},
					Blame:     resolveBlame(lineNo, actor, meta, date),
					Line:      lineNo,
				}
				continue
			}

			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: lineNo, Severity: "error", Code: "E005",
				Message: fmt.Sprintf("Unexpected top-level statement: %s", trimmed),
			})
			continue
		}

		// Indented body statements (indent >= 2)
		if inChain != nil {
			for _, seg := range strings.Split(trimmed, "->") {
				r := NormalizeRef(seg)
				if r != "" {
					inChain.Refs = append(inChain.Refs, r)
				}
			}
			continue
		}

		if inRule != nil {
			if rest, ok := cutPrefixWord(trimmed, "where"); ok {
				inRule.WhereExpr = strings.TrimSpace(rest)
				continue
			}
			if rest, ok := cutPrefixWord(trimmed, "mark"); ok {
				fields := strings.Fields(rest)
				if len(fields) > 0 {
					inRule.Style = strPtr(fields[0])
					for _, tok := range fields[1:] {
						if reTag.MatchString(tok) {
							inRule.Tags = append(inRule.Tags, tok)
						}
					}
				}
				continue
			}
			if rest, ok := cutPrefixWord(trimmed, "tag"); ok {
				parsed := extractTagsStrict(rest, lineNo, &doc.Diagnostics)
				inRule.ApplyTags = append(inRule.ApplyTags, parsed...)
				continue
			}
			continue
		}

		if len(currentRefs) == 0 {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: lineNo, Severity: "error", Code: "E005",
				Message: "Indented statement outside any @REF, chain, or rule block",
			})
			continue
		}

		// Extract optional trailing [meta] bracket
		bodyWithoutMeta, meta := splitTrailingMeta(trimmed)
		actor := meta.by
		if actor == "" {
			actor = headerBy()
		}
		if actor == "" {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: lineNo, Severity: "error", Code: "E001",
				Message: "Missing 'by <actor>' header or inline [by <actor>] attribution",
			})
			actor = "human:reader"
		}
		effDate := meta.date
		if effDate == nil {
			effDate = doc.Header.Date
		}
		blame := resolveBlame(lineNo, actor, meta, effDate)

		// `note:` multiline block
		if bodyWithoutMeta == "note:" || strings.HasPrefix(bodyWithoutMeta, "note: ") {
			rest := strings.TrimSpace(strings.TrimPrefix(bodyWithoutMeta, "note:"))
			tags := extractTagsStrict(rest, lineNo, &doc.Diagnostics)
			note = &openNote{
				line:       lineNo,
				refs:       append([]string(nil), currentRefs...),
				tags:       tags,
				blame:      blame,
				baseIndent: -1,
			}
			continue
		}

		// `note "..."` inline note
		if rest, ok := cutPrefixWord(bodyWithoutMeta, "note"); ok {
			text, after, err := parseQuotedString(rest)
			if err != nil {
				doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
					Line: lineNo, Severity: "error", Code: "E005",
					Message: "Expected quoted note text or 'note:' block",
				})
				continue
			}
			tags := extractTagsStrict(after, lineNo, &doc.Diagnostics)
			for _, r := range currentRefs {
				artifactSeq++
				doc.Artifacts = append(doc.Artifacts, Artifact{
					Kind:  "note",
					ID:    fmt.Sprintf("note:%d:%d", lineNo, artifactSeq),
					Ref:   r,
					Text:  text,
					Tags:  tags,
					Blame: blame,
					Line:  lineNo,
				})
			}
			continue
		}

		// `mark <style> ["quote"] [#tags...]`
		if rest, ok := cutPrefixWord(bodyWithoutMeta, "mark"); ok {
			fields := strings.SplitN(strings.TrimSpace(rest), " ", 2)
			style := strings.ToLower(fields[0])
			if !ValidStyles[style] {
				doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
					Line: lineNo, Severity: "error", Code: "E005",
					Message: fmt.Sprintf("Unknown mark style '%s'", style),
				})
				continue
			}
			rem := ""
			if len(fields) > 1 {
				rem = strings.TrimSpace(fields[1])
			}
			var quote *string
			if strings.HasPrefix(rem, "\"") {
				q, after, err := parseQuotedString(rem)
				if err == nil {
					quote = strPtr(q)
					rem = after
				}
			}
			tags := extractTagsStrict(rem, lineNo, &doc.Diagnostics)
			for _, r := range currentRefs {
				artifactSeq++
				doc.Artifacts = append(doc.Artifacts, Artifact{
					Kind:  "mark",
					ID:    fmt.Sprintf("mark:%d:%d", lineNo, artifactSeq),
					Ref:   r,
					Style: style,
					Quote: quote,
					TR:    meta.tr,
					Tags:  tags,
					Blame: blame,
					Line:  lineNo,
				})
			}
			continue
		}

		// `xref -> | <-> <targets...>`
		if rest, ok := cutPrefixWord(bodyWithoutMeta, "xref"); ok {
			rem := strings.TrimSpace(rest)
			bidir := false
			if strings.HasPrefix(rem, "<->") {
				bidir = true
				rem = strings.TrimSpace(strings.TrimPrefix(rem, "<->"))
			} else if strings.HasPrefix(rem, "->") {
				rem = strings.TrimSpace(strings.TrimPrefix(rem, "->"))
			} else {
				doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
					Line: lineNo, Severity: "error", Code: "E005",
					Message: "Expected '->' or '<->' after xref",
				})
				continue
			}
			rel := meta.rel
			if rel == "" {
				rel = "see"
			}
			for _, target := range strings.Split(rem, ",") {
				to := NormalizeRef(target)
				if to == "" {
					continue
				}
				for _, from := range currentRefs {
					artifactSeq++
					doc.Artifacts = append(doc.Artifacts, Artifact{
						Kind:          "xref",
						ID:            fmt.Sprintf("xref:%d:%d", lineNo, artifactSeq),
						From:          from,
						To:            to,
						Bidirectional: bidir,
						Rel:           rel,
						Blame:         blame,
						Line:          lineNo,
					})
				}
			}
			continue
		}

		// `read YYYY-MM-DD[, YYYY-MM-DD]`
		if rest, ok := cutPrefixWord(bodyWithoutMeta, "read"); ok {
			for _, dt := range strings.Split(rest, ",") {
				d := strings.TrimSpace(dt)
				if !isValidISODate(d) {
					doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
						Line: lineNo, Severity: "error", Code: "E019",
						Message: fmt.Sprintf("Invalid read date '%s'", d),
					})
					continue
				}
				readBlame := makeBlame(actor, meta.verifiedBy, meta.verifiedDate, strPtr(d))
				for _, r := range currentRefs {
					artifactSeq++
					doc.Artifacts = append(doc.Artifacts, Artifact{
						Kind:  "read",
						ID:    fmt.Sprintf("read:%d:%d", lineNo, artifactSeq),
						Ref:   r,
						Date:  d,
						Plan:  meta.plan,
						TR:    meta.tr,
						Blame: readBlame,
						Line:  lineNo,
					})
				}
			}
			continue
		}

		doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
			Line: lineNo, Severity: "error", Code: "E005",
			Message: fmt.Sprintf("Unknown statement: %s", trimmed),
		})
	}

	flushNote()
	flushChain()
	flushRule()

	if headerStatus != "" {
		if strings.HasPrefix(headerBy(), "ai:") && headerStatus == "verified" {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: headerStatusLine, Severity: "error", Code: "E003",
				Message: fmt.Sprintf("AI actor '%s' cannot claim 'status verified'", headerBy()),
			})
		} else {
			doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
				Line: headerStatusLine, Severity: "warning", Code: "W005",
				Message: fmt.Sprintf("Redundant file-level 'status %s'", headerStatus),
			})
		}
	}

	if doc.Header.By == nil && len(doc.Artifacts) == 0 && len(doc.Chains) == 0 && len(doc.Rules) == 0 && strings.TrimSpace(source) != "" {
		doc.Diagnostics = append(doc.Diagnostics, Diagnostic{
			Line: 1, Severity: "error", Code: "E001", Message: "Document must declare top-level 'by <actor>'",
		})
	}

	return doc
}

// Format serializes a Document into deterministic `.leaf` UTF-8 text matching Rust's workspace.rs.
func Format(doc *Document) string {
	if doc == nil {
		return ""
	}
	var lines []string
	docBy := strings.TrimSpace(deref(doc.Header.By))
	if docBy == "" {
		docBy = "human:reader"
	}
	docDate := deref(doc.Header.Date)
	if t := strings.TrimSpace(deref(doc.Header.Title)); t != "" {
		lines = append(lines, fmt.Sprintf(`title "%s"`, escapeQuoted(t)))
	}
	v11n := strings.TrimSpace(doc.Header.V11n)
	if v11n == "" {
		v11n = "eng"
	}
	lines = append(lines, "v11n "+v11n)
	lines = append(lines, "by "+docBy)
	if docDate != "" {
		lines = append(lines, "date "+docDate)
	}

	refOrder := make([]string, 0)
	byRef := make(map[string][]Artifact)
	for _, a := range doc.Artifacts {
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
		r := a.PrimaryRef()
		if _, exists := byRef[r]; !exists {
			refOrder = append(refOrder, r)
		}
		byRef[r] = append(byRef[r], a)
	}

	for _, ref := range refOrder {
		lines = append(lines, "", "@"+ref)
		for _, a := range byRef[ref] {
			switch a.Kind {
			case "read":
				meta := formatMetaBracket(a.Blame, docBy, docDate, "", deref(a.Plan), deref(a.TR), false)
				lines = append(lines, fmt.Sprintf("  read %s%s", a.Date, meta))
			case "mark":
				q := ""
				if a.Quote != nil && *a.Quote != "" {
					q = fmt.Sprintf(` "%s"`, escapeQuoted(*a.Quote))
				}
				t := formatTags(a.Tags)
				meta := formatMetaBracket(a.Blame, docBy, docDate, "", "", deref(a.TR), true)
				lines = append(lines, fmt.Sprintf("  mark %s%s%s%s", a.Style, q, t, meta))
			case "xref":
				arrow := "->"
				if a.Bidirectional {
					arrow = "<->"
				}
				meta := formatMetaBracket(a.Blame, docBy, docDate, a.Rel, "", "", true)
				lines = append(lines, fmt.Sprintf("  xref %s %s%s", arrow, a.To, meta))
			case "note":
				t := formatTags(a.Tags)
				meta := formatMetaBracket(a.Blame, docBy, docDate, "", "", "", true)
				normText := strings.ReplaceAll(a.Text, "\r\n", "\n")
				textLines := strings.Split(normText, "\n")
				isSingle := len(textLines) == 1 &&
					!strings.Contains(textLines[0], `"`) &&
					!strings.HasPrefix(textLines[0], "- ") &&
					!strings.HasPrefix(textLines[0], "  ") &&
					len(textLines[0]) <= 160
				if isSingle {
					lines = append(lines, fmt.Sprintf(`  note "%s"%s%s`, escapeQuoted(textLines[0]), t, meta))
				} else {
					lines = append(lines, fmt.Sprintf("  note:%s%s", t, meta))
					for _, tl := range textLines {
						if strings.TrimSpace(tl) == "" {
							lines = append(lines, "")
						} else {
							lines = append(lines, "    "+strings.TrimRight(tl, " \t"))
						}
					}
				}
			}
		}
	}

	for _, c := range doc.Chains {
		meta := formatMetaBracket(c.Blame, docBy, docDate, c.Rel, "", "", true)
		lines = append(lines, "", fmt.Sprintf(`chain "%s"%s`, escapeQuoted(c.Name), meta))
		lines = append(lines, "  "+strings.Join(c.Refs, " -> "))
	}

	for _, r := range doc.Rules {
		meta := formatMetaBracket(r.Blame, docBy, docDate, "", "", "", true)
		lines = append(lines, "", fmt.Sprintf(`rule "%s"%s`, escapeQuoted(r.Name), meta))
		lines = append(lines, "  where "+r.WhereExpr)
		if r.Style != nil && *r.Style != "" {
			lines = append(lines, fmt.Sprintf("  mark %s%s", *r.Style, formatTags(r.Tags)))
		}
		if len(r.ApplyTags) > 0 {
			lines = append(lines, "  tag"+formatTags(r.ApplyTags))
		}
	}

	return strings.Join(lines, "\n") + "\n"
}

// UnionMerge adds non-duplicate artifacts, chains, and rules from fragment into base,
// always preserving base's header (`title`, `v11n`, `by`, `date`).
func UnionMerge(base, fragment *Document) (*Document, int) {
	out := Clone(base)
	seen := make(map[string]bool, len(out.Artifacts))
	for _, a := range out.Artifacts {
		seen[artifactKey(a)] = true
	}
	added := 0
	for _, a := range fragment.Artifacts {
		k := artifactKey(a)
		if seen[k] {
			continue
		}
		seen[k] = true
		out.Artifacts = append(out.Artifacts, a)
		added++
	}
	seenChains := make(map[string]bool, len(out.Chains))
	for _, c := range out.Chains {
		seenChains[c.Name+"|"+strings.Join(c.Refs, "->")] = true
	}
	for _, c := range fragment.Chains {
		k := c.Name + "|" + strings.Join(c.Refs, "->")
		if seenChains[k] {
			continue
		}
		seenChains[k] = true
		out.Chains = append(out.Chains, c)
		added++
	}
	seenRules := make(map[string]bool, len(out.Rules))
	for _, r := range out.Rules {
		seenRules[r.Name+"|"+r.WhereExpr] = true
	}
	for _, r := range fragment.Rules {
		k := r.Name + "|" + r.WhereExpr
		if seenRules[k] {
			continue
		}
		seenRules[k] = true
		out.Rules = append(out.Rules, r)
		added++
	}
	return out, added
}

// Clone returns a deep copy of a Document.
func Clone(doc *Document) *Document {
	if doc == nil {
		return NewEmpty("", "human:reader")
	}
	cp := *doc
	cp.Artifacts = make([]Artifact, len(doc.Artifacts))
	for i, a := range doc.Artifacts {
		a.Tags = append([]string(nil), a.Tags...)
		cp.Artifacts[i] = a
	}
	cp.Chains = append([]Chain(nil), doc.Chains...)
	cp.Rules = append([]Rule(nil), doc.Rules...)
	cp.Diagnostics = append([]Diagnostic(nil), doc.Diagnostics...)
	return &cp
}

// VerifyArtifact stamps `verified human:<id> YYYY-MM-DD` onto an AI-proposed artifact
// while strictly preserving its original `by ai:...` authorship.
func VerifyArtifact(doc *Document, artifactID, humanActor, todayISO string) (*Document, bool) {
	if !strings.HasPrefix(humanActor, "human:") {
		humanActor = "human:" + strings.TrimPrefix(strings.TrimSpace(humanActor), "human:")
	}
	if todayISO == "" {
		todayISO = time.Now().UTC().Format("2006-01-02")
	}
	out := Clone(doc)
	for i := range out.Artifacts {
		a := &out.Artifacts[i]
		if a.ID == artifactID && a.IsProposed() {
			a.Blame.Status = "verified"
			a.Blame.VerifiedBy = strPtr(humanActor)
			a.Blame.VerifiedDate = strPtr(todayISO)
			return out, true
		}
	}
	return out, false
}

// DeleteArtifact removes a single artifact by ID.
func DeleteArtifact(doc *Document, artifactID string) (*Document, bool) {
	out := Clone(doc)
	for i, a := range out.Artifacts {
		if a.ID == artifactID {
			out.Artifacts = append(out.Artifacts[:i], out.Artifacts[i+1:]...)
			return out, true
		}
	}
	return out, false
}

// BuildFragment creates a standalone `.leaf` fragment suitable for `PATCH /v1/leaf` or local UnionMerge.
func BuildFragment(actor string, ref string, stmt string) string {
	var b strings.Builder
	if strings.TrimSpace(actor) != "" {
		b.WriteString("by ")
		b.WriteString(strings.TrimSpace(actor))
		b.WriteString("\n\n")
	}
	b.WriteString("@")
	b.WriteString(NormalizeRef(ref))
	b.WriteString("\n")
	b.WriteString(stmt)
	if !strings.HasSuffix(stmt, "\n") {
		b.WriteString("\n")
	}
	return b.String()
}

func artifactKey(a Artifact) string {
	switch a.Kind {
	case "mark":
		return fmt.Sprintf("mark|%s|%s|%s|%s|%s", a.Ref, a.Style, deref(a.Quote), deref(a.TR), a.Blame.By)
	case "note":
		return fmt.Sprintf("note|%s|%s|%s", a.Ref, strings.TrimSpace(a.Text), a.Blame.By)
	case "xref":
		return fmt.Sprintf("xref|%s|%v|%s|%s|%s", a.From, a.Bidirectional, a.To, a.Rel, a.Blame.By)
	case "read":
		return fmt.Sprintf("read|%s|%s|%s|%s|%s", a.Ref, a.Date, deref(a.Plan), deref(a.TR), a.Blame.By)
	default:
		return a.Kind + "|" + a.ID
	}
}

func formatTags(tags []string) string {
	if len(tags) == 0 {
		return ""
	}
	seen := make(map[string]struct{}, len(tags))
	sorted := make([]string, 0, len(tags))
	for _, t := range tags {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if _, dup := seen[t]; dup {
			continue
		}
		seen[t] = struct{}{}
		sorted = append(sorted, t)
	}
	if len(sorted) == 0 {
		return ""
	}
	sort.Strings(sorted)
	return " " + strings.Join(sorted, " ")
}

func formatMetaBracket(b Blame, docBy, docDate, rel, plan, tr string, includeDate bool) string {
	var parts []string
	if rel != "" && rel != "see" {
		parts = append(parts, "rel "+rel)
	}
	if plan != "" {
		parts = append(parts, fmt.Sprintf(`plan "%s"`, escapeQuoted(plan)))
	}
	if b.By != "" && b.By != docBy {
		parts = append(parts, "by "+b.By)
	}
	if b.VerifiedBy != nil && *b.VerifiedBy != "" {
		if b.VerifiedDate != nil && *b.VerifiedDate != "" {
			parts = append(parts, fmt.Sprintf("verified %s %s", *b.VerifiedBy, *b.VerifiedDate))
		} else {
			parts = append(parts, "verified "+*b.VerifiedBy)
		}
	}
	if includeDate && b.Date != nil && *b.Date != "" && *b.Date != docDate {
		parts = append(parts, "date "+*b.Date)
	}
	if tr != "" {
		parts = append(parts, "tr "+tr)
	}
	if len(parts) == 0 {
		return ""
	}
	return " [" + strings.Join(parts, ", ") + "]"
}

// --- low-level lexing helpers ---

type parsedMeta struct {
	by               string
	deprecatedStatus string
	verifiedBy       *string
	verifiedDate     *string
	date             *string
	rel              string
	plan             *string
	tr               *string
}

func countLeadingSpaces(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] == ' ' {
			n++
		} else if s[i] == '\t' {
			n += 2
		} else {
			break
		}
	}
	return n
}

func cutPrefixWord(s, word string) (string, bool) {
	if !strings.HasPrefix(s, word) {
		return "", false
	}
	rest := s[len(word):]
	if rest == "" || rest[0] == ' ' || rest[0] == '\t' {
		return strings.TrimSpace(rest), true
	}
	return "", false
}

func parseQuotedString(s string) (string, string, error) {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, `"`) {
		return "", s, fmt.Errorf("expected opening quote")
	}
	var b strings.Builder
	escaped := false
	for i := 1; i < len(s); i++ {
		ch := s[i]
		if escaped {
			switch ch {
			case 'n':
				b.WriteByte('\n')
			case 't':
				b.WriteByte('\t')
			default:
				b.WriteByte(ch)
			}
			escaped = false
			continue
		}
		if ch == '\\' {
			escaped = true
			continue
		}
		if ch == '"' {
			return b.String(), strings.TrimSpace(s[i+1:]), nil
		}
		b.WriteByte(ch)
	}
	return "", s, fmt.Errorf("unterminated quote")
}

func escapeQuoted(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return s
}

func splitTrailingMeta(s string) (string, parsedMeta) {
	// Find matching trailing `[...]` outside quotes.
	if !strings.HasSuffix(s, "]") {
		return s, parsedMeta{}
	}
	inQuote := false
	escaped := false
	bracketStart := -1
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if inQuote {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inQuote = false
			}
			continue
		}
		if ch == '"' {
			inQuote = true
		} else if ch == '[' {
			bracketStart = i
		}
	}
	if bracketStart < 0 {
		return s, parsedMeta{}
	}
	meta, ok := parseBracketMeta(s[bracketStart:])
	if !ok {
		return s, parsedMeta{}
	}
	return strings.TrimSpace(s[:bracketStart]), meta
}

func parseBracketMeta(s string) (parsedMeta, bool) {
	var m parsedMeta
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "[") || !strings.HasSuffix(s, "]") {
		return m, false
	}
	inner := strings.TrimSpace(s[1 : len(s)-1])
	if inner == "" {
		return m, true
	}
	// Split on commas outside quotes
	var parts []string
	var cur strings.Builder
	inQuote := false
	escaped := false
	for i := 0; i < len(inner); i++ {
		ch := inner[i]
		if inQuote {
			cur.WriteByte(ch)
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inQuote = false
			}
			continue
		}
		if ch == '"' {
			inQuote = true
			cur.WriteByte(ch)
		} else if ch == ',' {
			parts = append(parts, strings.TrimSpace(cur.String()))
			cur.Reset()
		} else {
			cur.WriteByte(ch)
		}
	}
	if cur.Len() > 0 {
		parts = append(parts, strings.TrimSpace(cur.String()))
	}

	for _, part := range parts {
		if rest, ok := cutPrefixWord(part, "by"); ok {
			m.by = rest
		} else if rest, ok := cutPrefixWord(part, "status"); ok {
			m.deprecatedStatus = strings.ToLower(strings.TrimSpace(rest))
		} else if rest, ok := cutPrefixWord(part, "verified"); ok {
			fields := strings.Fields(rest)
			if len(fields) >= 1 {
				m.verifiedBy = strPtr(fields[0])
			}
			if len(fields) >= 2 && isValidISODate(fields[1]) {
				m.verifiedDate = strPtr(fields[1])
			}
		} else if rest, ok := cutPrefixWord(part, "date"); ok && isValidISODate(rest) {
			m.date = strPtr(rest)
		} else if rest, ok := cutPrefixWord(part, "rel"); ok {
			m.rel = strings.ToLower(rest)
		} else if rest, ok := cutPrefixWord(part, "tr"); ok {
			m.tr = strPtr(strings.ToUpper(rest))
		} else if rest, ok := cutPrefixWord(part, "translation"); ok {
			m.tr = strPtr(strings.ToUpper(rest))
		} else if rest, ok := cutPrefixWord(part, "plan"); ok {
			if q, _, err := parseQuotedString(rest); err == nil {
				m.plan = strPtr(q)
			} else {
				m.plan = strPtr(rest)
			}
		}
	}
	return m, true
}

func extractTagsStrict(s string, lineNo int, diags *[]Diagnostic) []string {
	var tags []string
	for _, tok := range strings.Fields(s) {
		if reTag.MatchString(tok) {
			tags = append(tags, tok)
		} else {
			*diags = append(*diags, Diagnostic{
				Line: lineNo, Severity: "error", Code: "E018",
				Message: fmt.Sprintf("Unrecognized trailing token '%s'. Only #tags or [...] metadata are allowed here.", tok),
			})
		}
	}
	return tags
}

// BookNames maps OSIS 3-letter book codes to calm human-readable titles.
var BookNames = map[string]string{
	"GEN": "Genesis", "EXO": "Exodus", "LEV": "Leviticus", "NUM": "Numbers", "DEU": "Deuteronomy",
	"JOS": "Joshua", "JDG": "Judges", "RUT": "Ruth", "1SA": "1 Samuel", "2SA": "2 Samuel",
	"1KI": "1 Kings", "2KI": "2 Kings", "1CH": "1 Chronicles", "2CH": "2 Chronicles",
	"EZR": "Ezra", "NEH": "Nehemiah", "EST": "Esther", "JOB": "Job", "PSA": "Psalm",
	"PRO": "Proverbs", "ECC": "Ecclesiastes", "SNG": "Song of Solomon", "ISA": "Isaiah",
	"JER": "Jeremiah", "LAM": "Lamentations", "EZK": "Ezekiel", "DAN": "Daniel",
	"HOS": "Hosea", "JOL": "Joel", "AMO": "Amos", "OBA": "Obadiah", "JON": "Jonah",
	"MIC": "Micah", "NAM": "Nahum", "HAB": "Habakkuk", "ZEP": "Zephaniah", "HAG": "Haggai",
	"ZEC": "Zechariah", "MAL": "Malachi",
	"MAT": "Matthew", "MRK": "Mark", "LUK": "Luke", "JHN": "John", "ACT": "Acts",
	"ROM": "Romans", "1CO": "1 Corinthians", "2CO": "2 Corinthians", "GAL": "Galatians",
	"EPH": "Ephesians", "PHP": "Philippians", "COL": "Colossians",
	"1TH": "1 Thessalonians", "2TH": "2 Thessalonians", "1TI": "1 Timothy", "2TI": "2 Timothy",
	"TIT": "Titus", "PHM": "Philemon", "HEB": "Hebrews", "JAS": "James",
	"1PE": "1 Peter", "2PE": "2 Peter", "1JN": "1 John", "2JN": "2 John", "3JN": "3 John",
	"JUD": "Jude", "REV": "Revelation",
}

// HumanRef formats an OSIS reference (`ROM.8.28-30` -> `Romans 8:28–30`).
func HumanRef(ref string) string {
	ref = NormalizeRef(ref)
	if ref == "" {
		return ""
	}
	parts := strings.Split(ref, ".")
	book, ok := BookNames[parts[0]]
	if !ok {
		return ref
	}
	if len(parts) == 1 {
		return book
	}
	if len(parts) == 2 {
		return fmt.Sprintf("%s %s", book, parts[1])
	}
	v := strings.ReplaceAll(parts[2], "-", "–")
	return fmt.Sprintf("%s %s:%s", book, parts[1], v)
}

// ParseBookCode extracts the leading OSIS book code from a ref.
func ParseBookCode(ref string) string {
	ref = NormalizeRef(ref)
	if i := strings.IndexByte(ref, '.'); i > 0 {
		return ref[:i]
	}
	return ref
}

// RefInScope reports whether `ref` falls inside `scope` (book, chapter, or verse range).
func RefInScope(ref, scope string) bool {
	ref = NormalizeRef(ref)
	scope = NormalizeRef(scope)
	if ref == scope {
		return true
	}
	rp := strings.Split(ref, ".")
	sp := strings.Split(scope, ".")
	if len(rp) == 0 || len(sp) == 0 || rp[0] != sp[0] {
		return false
	}
	if len(sp) == 1 {
		return true // Whole book (e.g. ROM)
	}
	if len(rp) < 2 || rp[1] != sp[1] {
		return false
	}
	if len(sp) == 2 {
		return true // Whole chapter (e.g. ROM.8)
	}
	if len(rp) < 3 {
		return false
	}
	rStart, rEnd := verseBounds(rp[2])
	sStart, sEnd := verseBounds(sp[2])
	return rStart <= sEnd && rEnd >= sStart
}

func verseBounds(seg string) (int, int) {
	if a, b, ok := strings.Cut(seg, "-"); ok {
		x, _ := strconv.Atoi(a)
		y, _ := strconv.Atoi(b)
		if y < x {
			y = x
		}
		return x, y
	}
	x, _ := strconv.Atoi(seg)
	return x, x
}
