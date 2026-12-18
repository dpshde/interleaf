// Package leaf provides Interleaf `.leaf` types, helpers, and a single-source-of-truth
// zero-CGo bridge over the compiled Rust engine (`crates/interleaf-core` + `crates/interleaf-import`
// via `interleaf_wasm.wasm`). Browser, Worker, CLI, TUI, and stdio MCP all share the exact
// same parser, formatter, canonicalizer, query engine, 3-way merge, importers, and exporters.
package leaf

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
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

// Header represents top-level `.leaf` metadata (`title`, `v11n`, `by`, `date`).
type Header struct {
	Title *string `json:"title"`
	V11n  string  `json:"v11n"`
	By    *string `json:"by"`
	Date  *string `json:"date"`
}

// Artifact is one study annotation (`mark`, `note`, `xref`, or `read`).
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
	EndLine       int      `json:"endLine,omitempty"`
	SourceFile    string   `json:"sourceFile,omitempty"`
}

// PrimaryRef returns the anchor passage reference for any artifact kind.
func (a Artifact) PrimaryRef() string {
	if a.Kind == "xref" {
		return a.From
	}
	return a.Ref
}

// IsProposed reports whether this artifact is an unverified AI proposal.
func (a Artifact) IsProposed() bool {
	if a.Blame.Status == "proposed" {
		return true
	}
	return strings.HasPrefix(a.Blame.By, "ai:") && a.Blame.VerifiedBy == nil
}

// Chain represents a thematic passage chain (`chain "Name"`).
type Chain struct {
	Name       string   `json:"name"`
	Refs       []string `json:"refs"`
	Rel        string   `json:"rel"`
	Blame      Blame    `json:"blame"`
	Line       int      `json:"line,omitempty"`
	EndLine    int      `json:"endLine,omitempty"`
	SourceFile string   `json:"sourceFile,omitempty"`
}

// Rule represents a declarative auto-style/auto-tag rule (`rule "Name"`).
type Rule struct {
	Name       string   `json:"name"`
	WhereExpr  string   `json:"whereExpr"`
	Style      *string  `json:"style"`
	Tags       []string `json:"tags,omitempty"`
	ApplyTags  []string `json:"applyTags"`
	Blame      Blame    `json:"blame"`
	Line       int      `json:"line,omitempty"`
	EndLine    int      `json:"endLine,omitempty"`
	SourceFile string   `json:"sourceFile,omitempty"`
}

// Diagnostic reports a parse error or warning.
type Diagnostic struct {
	Line       int    `json:"line"`
	Severity   string `json:"severity"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	SourceFile string `json:"sourceFile,omitempty"`
}

// Document is the complete parsed `.leaf` AST.
type Document struct {
	Rev         int          `json:"rev,omitempty"`
	Header      Header       `json:"header"`
	Artifacts   []Artifact   `json:"artifacts"`
	Chains      []Chain      `json:"chains"`
	Rules       []Rule       `json:"rules"`
	Diagnostics []Diagnostic `json:"diagnostics"`
}

// Stats summarizes artifact and provenance counts for quick display.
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

// SourceFile pairs a filename with its `.leaf` source text for multi-file operations.
type SourceFile struct {
	Name   string `json:"name"`
	Source string `json:"source"`
}

// CombineOptions configures `CombineDocuments` (`leaf merge`).
type CombineOptions struct {
	Title           *string  `json:"title,omitempty"`
	By              *string  `json:"by,omitempty"`
	Date            *string  `json:"date,omitempty"`
	ExtraTags       []string `json:"extraTags,omitempty"`
	TagFromFilename bool     `json:"tagFromFilename,omitempty"`
	Dedupe          bool     `json:"dedupe"`
	Order           string   `json:"order,omitempty"`
}

// CombineResult is returned by `CombineDocuments`.
type CombineResult struct {
	Source            string `json:"source"`
	Added             int    `json:"added"`
	SkippedDuplicates int    `json:"skippedDuplicates"`
	FilesMerged       int    `json:"filesMerged"`
}

// SyncMergeStats summarizes a 3-way or union sync merge.
type SyncMergeStats struct {
	KeptLocal         int `json:"keptLocal"`
	KeptRemote        int `json:"keptRemote"`
	RespectedDeletions int `json:"respectedDeletions"`
}

// SyncMergeResult is returned by `MergeForSync`.
type SyncMergeResult struct {
	Merged   string         `json:"merged"`
	Changed  bool           `json:"changed"`
	Strategy string         `json:"strategy"`
	Stats    SyncMergeStats `json:"stats"`
}

// ImportOptions configures `ImportToLeaf` (`leaf import`).
type ImportOptions struct {
	Format          string   `json:"format,omitempty"`
	Filename        string   `json:"filename,omitempty"`
	By              string   `json:"by,omitempty"`
	Title           string   `json:"title,omitempty"`
	DefaultStyle    string   `json:"defaultStyle,omitempty"`
	DefaultTR       string   `json:"defaultTr,omitempty"`
	ExtraTags       []string `json:"extraTags,omitempty"`
	TagFromFilename bool     `json:"tagFromFilename,omitempty"`
	MinVotes        int64    `json:"minVotes,omitempty"`
}

// ImportResult is returned by `ImportToLeaf`.
type ImportResult struct {
	Format        string   `json:"format"`
	Source        string   `json:"source"`
	ImportedMarks int      `json:"importedMarks"`
	ImportedNotes int      `json:"importedNotes"`
	ImportedXrefs int      `json:"importedXrefs"`
	ImportedReads int      `json:"importedReads"`
	Skipped       int      `json:"skipped"`
	Warnings      []string `json:"warnings"`
}

// ExportMarkdownOptions configures Markdown and Obsidian vault exports.
type ExportMarkdownOptions struct {
	Wikilinks          bool `json:"wikilinks"`
	IncludeRules       bool `json:"includeRules"`
	IncludeFrontmatter bool `json:"includeFrontmatter"`
}

// ObsidianVaultFile is a single relative file in an Obsidian vault export.
type ObsidianVaultFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// ObsidianVaultExport is returned by `ExportObsidianVault`.
type ObsidianVaultExport struct {
	Files         []ObsidianVaultFile `json:"files"`
	BookCount     int                 `json:"bookCount"`
	ChainCount    int                 `json:"chainCount"`
	ArtifactCount int                 `json:"artifactCount"`
}

// RawQueryItem mirrors a single item emitted by Rust's `evaluate_query`.
type RawQueryItem struct {
	Kind     string  `json:"kind"`
	Ref      string  `json:"ref"`
	ToRef    string  `json:"toRef,omitempty"`
	Title    string  `json:"title"`
	Snippet  string  `json:"snippet"`
	Style    string  `json:"style,omitempty"`
	Rel      string  `json:"rel,omitempty"`
	Date     string  `json:"date,omitempty"`
	Blame    *Blame  `json:"blame,omitempty"`
	GroupKey string  `json:"groupKey"`
	File     string  `json:"file,omitempty"`
	Line     *int    `json:"line"`
}

// RawQueryResult mirrors the JSON emitted by Rust's `wasm_evaluate_query` and `GET /v1/leaf?q=`.
type RawQueryResult struct {
	OK      bool           `json:"ok"`
	Error   string         `json:"error,omitempty"`
	Target  string         `json:"target"`
	GroupBy *string        `json:"groupBy"`
	Total   int            `json:"total"`
	Count   int            `json:"count"`
	Items   []RawQueryItem `json:"items"`
}

// QueryResult is the resolved artifact query result used by the TUI, CLI, MCP, and client.
type QueryResult struct {
	OK      bool           `json:"ok"`
	Query   string         `json:"query,omitempty"`
	Count   int            `json:"count"`
	Total   int            `json:"total,omitempty"`
	Target  string         `json:"target,omitempty"`
	GroupBy *string        `json:"groupBy,omitempty"`
	Items   []Artifact     `json:"items"`
	Raw     []RawQueryItem `json:"-"`
	Error   string         `json:"error,omitempty"`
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

// NewEmpty creates a valid starter `.leaf` Document.
func NewEmpty(title, by string) *Document {
	if strings.TrimSpace(by) == "" {
		by = "human:reader"
	}
	today := time.Now().UTC().Format("2006-01-02")
	var titlePtr *string
	if strings.TrimSpace(title) != "" {
		t := strings.TrimSpace(title)
		titlePtr = &t
	}
	b := strings.TrimSpace(by)
	return &Document{
		Header: Header{
			Title: titlePtr,
			V11n:  "eng",
			By:    &b,
			Date:  &today,
		},
		Artifacts:   []Artifact{},
		Chains:      []Chain{},
		Rules:       []Rule{},
		Diagnostics: []Diagnostic{},
	}
}

// Parse parses `.leaf` UTF-8 text via the single Rust WASM parser (`interleaf-core`).
func Parse(source string) *Document {
	out, err := callWasm("wasm_parse_document", source)
	if err != nil {
		return &Document{
			Header: Header{V11n: "eng"},
			Diagnostics: []Diagnostic{{
				Line: 1, Severity: "error", Code: "E000", Message: err.Error(),
			}},
		}
	}
	var doc Document
	if err := json.Unmarshal([]byte(out), &doc); err != nil {
		return &Document{
			Header: Header{V11n: "eng"},
			Diagnostics: []Diagnostic{{
				Line: 1, Severity: "error", Code: "E000", Message: fmt.Sprintf("decode parsed doc: %v", err),
			}},
		}
	}
	return &doc
}

// MergeDocuments composes 1+ `.leaf` files into a single queryable Document without mutating files.
func MergeDocuments(files []SourceFile) *Document {
	if len(files) == 0 {
		return &Document{Header: Header{V11n: "eng"}}
	}
	payload, _ := json.Marshal(files)
	out, err := callWasm("wasm_merge_documents", string(payload))
	if err != nil {
		return &Document{
			Header: Header{V11n: "eng"},
			Diagnostics: []Diagnostic{{
				Line: 1, Severity: "error", Code: "E000", Message: err.Error(),
			}},
		}
	}
	var doc Document
	if err := json.Unmarshal([]byte(out), &doc); err != nil {
		return &Document{
			Header: Header{V11n: "eng"},
			Diagnostics: []Diagnostic{{
				Line: 1, Severity: "error", Code: "E000", Message: fmt.Sprintf("decode merged doc: %v", err),
			}},
		}
	}
	return &doc
}

// FormatSource formats raw `.leaf` text canonically via Rust `format_document`.
func FormatSource(source string) string {
	out, err := callWasm("wasm_format_document", source)
	if err != nil {
		return source
	}
	return out
}

// CanonicalizeSource returns strictly deterministic, permutation-invariant canonical `.leaf` text.
func CanonicalizeSource(source string) string {
	out, err := callWasm("wasm_canonicalize_document", source)
	if err != nil {
		return source
	}
	return out
}

// OrderSource reorders a `.leaf` document according to mode (`recent|canonical|chronological`).
func OrderSource(source, mode string) string {
	payload, _ := json.Marshal(struct {
		Source string `json:"source"`
		Mode   string `json:"mode"`
	}{Source: source, Mode: mode})
	out, err := callWasm("wasm_order_document", string(payload))
	if err != nil {
		return source
	}
	return out
}

// Format serializes a Document into formatted `.leaf` UTF-8 text via Rust `serialize_document`.
func Format(doc *Document) string {
	if doc == nil {
		return ""
	}
	by := "human:reader"
	if doc.Header.By != nil && strings.TrimSpace(*doc.Header.By) != "" {
		by = strings.TrimSpace(*doc.Header.By)
	}
	v11n := strings.TrimSpace(doc.Header.V11n)
	if v11n == "" {
		v11n = "eng"
	}
	payload, err := json.Marshal(struct {
		Title     *string    `json:"title"`
		V11n      string     `json:"v11n"`
		By        string     `json:"by"`
		Date      *string    `json:"date"`
		Artifacts []Artifact `json:"artifacts"`
		Chains    []Chain    `json:"chains"`
		Rules     []Rule     `json:"rules"`
	}{
		Title:     doc.Header.Title,
		V11n:      v11n,
		By:        by,
		Date:      doc.Header.Date,
		Artifacts: doc.Artifacts,
		Chains:    doc.Chains,
		Rules:     doc.Rules,
	})
	if err != nil {
		return ""
	}
	out, err := callWasm("wasm_serialize_document", string(payload))
	if err != nil {
		return ""
	}
	return out
}

// CombineDocuments collapses 1+ `.leaf` files into one canonical `.leaf` document via Rust WASM.
func CombineDocuments(files []SourceFile, opts CombineOptions) (CombineResult, error) {
	payload, err := json.Marshal(struct {
		Files   []SourceFile   `json:"files"`
		Options CombineOptions `json:"options"`
	}{Files: files, Options: opts})
	if err != nil {
		return CombineResult{}, err
	}
	out, err := callWasm("wasm_combine_documents", string(payload))
	if err != nil {
		return CombineResult{}, err
	}
	var res CombineResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return CombineResult{}, fmt.Errorf("decode combine result: %w", err)
	}
	return res, nil
}

// MergeForSync runs Rust's lossless 3-way (or 2-way union) semantic `.leaf` merge.
func MergeForSync(local, remote string, base *string) (SyncMergeResult, error) {
	payload, err := json.Marshal(struct {
		LocalSource  string  `json:"localSource"`
		RemoteSource string  `json:"remoteSource"`
		BaseSource   *string `json:"baseSource"`
	}{LocalSource: local, RemoteSource: remote, BaseSource: base})
	if err != nil {
		return SyncMergeResult{}, err
	}
	out, err := callWasm("wasm_merge_leaf_for_sync", string(payload))
	if err != nil {
		return SyncMergeResult{}, err
	}
	var res SyncMergeResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return SyncMergeResult{}, fmt.Errorf("decode sync merge result: %w", err)
	}
	return res, nil
}

var (
	corpusMu            sync.Mutex
	corpusLoaded        bool
	defaultCorpusLoader func() string
)

// SetDefaultCorpusLoader registers an optional lazy TSV corpus provider invoked
// once before evaluating `verses` queries when no corpus has been loaded yet.
func SetDefaultCorpusLoader(fn func() string) {
	corpusMu.Lock()
	defer corpusMu.Unlock()
	defaultCorpusLoader = fn
}

// LoadCorpusTSV loads a tab-separated verse corpus (`ref\tbsb[\tkjv[\tstrongs[\tentities]]]`)
// into the embedded Rust WASM engine for `verses` queries and rule evaluation.
func LoadCorpusTSV(tsv string) (int, error) {
	out, err := callWasm("wasm_load_corpus", tsv)
	if err != nil {
		return 0, err
	}
	n, _ := strconv.Atoi(strings.TrimSpace(out))
	corpusMu.Lock()
	corpusLoaded = n > 0
	corpusMu.Unlock()
	return n, nil
}

func ensureWasmCorpusLoaded() {
	corpusMu.Lock()
	if corpusLoaded || defaultCorpusLoader == nil {
		corpusMu.Unlock()
		return
	}
	loader := defaultCorpusLoader
	corpusMu.Unlock()

	if tsv := loader(); tsv != "" {
		_, _ = LoadCorpusTSV(tsv)
	}
}

// LiftQuery lifts a targetless or `all` Part II query (e.g. `ref in ROM.8 contains "condemnation"`,
// `NT -> OT`, `by = ai:*`) into a full canonical query using Rust/WASM's single source of truth.
func LiftQuery(expr string) (string, bool) {
	trimmed := strings.TrimSpace(expr)
	if trimmed == "" {
		return "", false
	}
	lifted, err := callWasm("wasm_lift_query", trimmed)
	if err != nil || strings.TrimSpace(lifted) == "" {
		return "", false
	}
	return lifted, true
}

// EvaluateQueryRaw runs Rust's full Part II query engine on a single source or multi-file set.
func EvaluateQueryRaw(source string, files []SourceFile, expr string) (RawQueryResult, string, error) {
	q := strings.TrimSpace(expr)
	if lifted, ok := LiftQuery(q); ok {
		q = lifted
	}
	lowerQ := strings.ToLower(q)
	if lowerQ == "verses" || strings.HasPrefix(lowerQ, "verses ") || strings.HasPrefix(lowerQ, "verses\t") {
		ensureWasmCorpusLoaded()
	}
	var payload []byte
	var err error
	if len(files) > 0 {
		payload, err = json.Marshal(struct {
			Files []SourceFile `json:"files"`
			Query string       `json:"query"`
		}{Files: files, Query: q})
	} else {
		payload, err = json.Marshal(struct {
			Source string `json:"source"`
			Query  string `json:"query"`
		}{Source: source, Query: q})
	}
	if err != nil {
		return RawQueryResult{}, "", err
	}
	raw, err := callWasm("wasm_evaluate_query", string(payload))
	if err != nil {
		return RawQueryResult{}, "", err
	}
	var res RawQueryResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return RawQueryResult{}, raw, fmt.Errorf("decode query result: %w", err)
	}
	return res, raw, nil
}

// EvaluateQuery runs Rust's Part II query engine over a Document and resolves matching Artifacts.
func EvaluateQuery(doc *Document, expr string) QueryResult {
	if doc == nil {
		return QueryResult{OK: false, Query: expr, Error: "Document is nil."}
	}
	src := Format(doc)
	reDoc := Parse(src)
	rawRes, _, err := EvaluateQueryRaw(src, nil, expr)
	if err != nil {
		return QueryResult{OK: false, Query: expr, Error: err.Error()}
	}
	if !rawRes.OK {
		return QueryResult{
			OK:      false,
			Query:   expr,
			Target:  rawRes.Target,
			GroupBy: rawRes.GroupBy,
			Error:   rawRes.Error,
		}
	}

	if rawRes.Target == "verses" || rawRes.Target == "chapters" || rawRes.Target == "chains" {
		return QueryResult{
			OK:      true,
			Query:   expr,
			Count:   len(rawRes.Items),
			Total:   rawRes.Total,
			Target:  rawRes.Target,
			GroupBy: rawRes.GroupBy,
			Items:   []Artifact{},
			Raw:     rawRes.Items,
		}
	}

	// Map Rust QueryResultItems back to full Artifacts (preserving doc IDs when possible).
	usedDoc := make([]bool, len(doc.Artifacts))
	usedRe := make([]bool, len(reDoc.Artifacts))
	items := make([]Artifact, 0, len(rawRes.Items))
	for _, it := range rawRes.Items {
		if a, ok := matchArtifactFromQueryItem(doc.Artifacts, usedDoc, it, false); ok {
			items = append(items, a)
			continue
		}
		if a, ok := matchArtifactFromQueryItem(reDoc.Artifacts, usedRe, it, true); ok {
			items = append(items, a)
			continue
		}
		items = append(items, synthArtifactFromQueryItem(it))
	}

	return QueryResult{
		OK:      true,
		Query:   expr,
		Count:   len(items),
		Total:   rawRes.Total,
		Target:  rawRes.Target,
		GroupBy: rawRes.GroupBy,
		Items:   items,
		Raw:     rawRes.Items,
	}
}

func matchArtifactFromQueryItem(arts []Artifact, used []bool, it RawQueryItem, matchLine bool) (Artifact, bool) {
	for i, a := range arts {
		if used[i] || a.Kind != it.Kind {
			continue
		}
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
		if matchLine && it.Line != nil && a.Line != *it.Line {
			continue
		}
		if a.PrimaryRef() != it.Ref {
			continue
		}
		if it.ToRef != "" && a.To != it.ToRef {
			continue
		}
		if it.Style != "" && a.Style != it.Style {
			continue
		}
		if it.Date != "" && a.Kind == "read" && a.Date != it.Date {
			continue
		}
		if it.Blame != nil && it.Blame.By != "" && a.Blame.By != it.Blame.By {
			continue
		}
		if a.Kind == "note" && it.Snippet != "" && !strings.HasPrefix(strings.TrimSpace(a.Text), strings.TrimSuffix(it.Snippet, "…")) && strings.TrimSpace(a.Text) != it.Snippet {
			continue
		}
		used[i] = true
		return a, true
	}
	return Artifact{}, false
}

func synthArtifactFromQueryItem(it RawQueryItem) Artifact {
	a := Artifact{
		Kind:  it.Kind,
		ID:    fmt.Sprintf("%s:%s", it.Kind, it.Ref),
		Ref:   it.Ref,
		Style: it.Style,
		Rel:   it.Rel,
		Date:  it.Date,
	}
	if it.Line != nil {
		a.Line = *it.Line
	}
	if it.Kind == "xref" {
		a.From = it.Ref
		a.To = it.ToRef
	} else if it.Kind == "note" {
		a.Text = it.Snippet
	}
	if it.Blame != nil {
		a.Blame = *it.Blame
	}
	return a
}

// ImportToLeaf converts any supported third-party Bible study format into `.leaf` via Rust WASM.
func ImportToLeaf(content string, opts ImportOptions) (ImportResult, error) {
	payload, err := json.Marshal(struct {
		Content string        `json:"content"`
		Options ImportOptions `json:"options"`
	}{Content: content, Options: opts})
	if err != nil {
		return ImportResult{}, err
	}
	out, err := callWasm("wasm_import_to_leaf", string(payload))
	if err != nil {
		return ImportResult{}, err
	}
	var res ImportResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ImportResult{}, fmt.Errorf("decode import result: %w", err)
	}
	return res, nil
}

// ExportMarkdown exports a parsed Document to Markdown via Rust `export_to_markdown`.
func ExportMarkdown(doc *Document, wikilinks bool) string {
	if doc == nil {
		return ""
	}
	return ExportMarkdownSource(Format(doc), ExportMarkdownOptions{
		Wikilinks:          wikilinks,
		IncludeRules:       true,
		IncludeFrontmatter: true,
	})
}

// ExportMarkdownSource exports raw `.leaf` text to Markdown via Rust `export_to_markdown`.
func ExportMarkdownSource(source string, opts ExportMarkdownOptions) string {
	payload, err := json.Marshal(struct {
		Source  string                `json:"source"`
		Options ExportMarkdownOptions `json:"options"`
	}{Source: source, Options: opts})
	if err != nil {
		return ""
	}
	out, err := callWasm("wasm_export_markdown", string(payload))
	if err != nil {
		return ""
	}
	return out
}

// ExportObsidianVault exports `.leaf` text into a folder-structured Obsidian vault via Rust WASM.
func ExportObsidianVault(source string, opts ExportMarkdownOptions) (ObsidianVaultExport, error) {
	payload, err := json.Marshal(struct {
		Source  string                `json:"source"`
		Options ExportMarkdownOptions `json:"options"`
	}{Source: source, Options: opts})
	if err != nil {
		return ObsidianVaultExport{}, err
	}
	out, err := callWasm("wasm_export_obsidian", string(payload))
	if err != nil {
		return ObsidianVaultExport{}, err
	}
	var res ObsidianVaultExport
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ObsidianVaultExport{}, fmt.Errorf("decode obsidian export: %w", err)
	}
	return res, nil
}

// ExportHTML exports `.leaf` text to printable standalone HTML via Rust WASM.
func ExportHTML(source string, includeRules bool) string {
	payload, err := json.Marshal(struct {
		Source  string `json:"source"`
		Options struct {
			IncludeRules bool `json:"includeRules"`
		} `json:"options"`
	}{
		Source: source,
		Options: struct {
			IncludeRules bool `json:"includeRules"`
		}{IncludeRules: includeRules},
	})
	if err != nil {
		return ""
	}
	out, err := callWasm("wasm_export_html", string(payload))
	if err != nil {
		return ""
	}
	return out
}

// ExportCSV exports `.leaf` text to RFC 4180 CSV via Rust WASM.
func ExportCSV(source string) string {
	out, err := callWasm("wasm_export_csv", source)
	if err != nil {
		return ""
	}
	return out
}

// ExportJSON exports `.leaf` text to structured JSON IR via Rust WASM.
func ExportJSON(source string) string {
	out, err := callWasm("wasm_export_json", source)
	if err != nil {
		return ""
	}
	return out
}

// UnionMerge adds non-duplicate artifacts, chains, and rules from fragment into base,
// always preserving base's header (`title`, `v11n`, `by`, `date`).
func UnionMerge(base, fragment *Document) (*Document, int) {
	out := Clone(base)
	if fragment == nil {
		return out, 0
	}
	seen := make(map[string]bool, len(out.Artifacts))
	for _, a := range out.Artifacts {
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
		seen[artifactKey(a)] = true
	}
	added := 0
	for _, a := range fragment.Artifacts {
		if a.Kind == "xref" && strings.HasPrefix(a.ID, "chain:") {
			continue
		}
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

func artifactKey(a Artifact) string {
	switch a.Kind {
	case "mark":
		return fmt.Sprintf("mark|%s|%s|%s|%s|%s", a.Ref, a.Style, derefStr(a.Quote), derefStr(a.TR), a.Blame.By)
	case "note":
		return fmt.Sprintf("note|%s|%s|%s", a.Ref, strings.TrimSpace(a.Text), a.Blame.By)
	case "xref":
		return fmt.Sprintf("xref|%s|%v|%s|%s|%s", a.From, a.Bidirectional, a.To, a.Rel, a.Blame.By)
	case "read":
		return fmt.Sprintf("read|%s|%s|%s|%s|%s", a.Ref, a.Date, derefStr(a.Plan), derefStr(a.TR), a.Blame.By)
	default:
		return a.Kind + "|" + a.ID
	}
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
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
			vb := humanActor
			vd := todayISO
			a.Blame.Status = "verified"
			a.Blame.VerifiedBy = &vb
			a.Blame.VerifiedDate = &vd
			return out, true
		}
	}
	return out, false
}

// DeleteArtifact removes a single artifact by ID.
func DeleteArtifact(doc *Document, artifactID string) (*Document, bool) {
	out := Clone(doc)
	for i := range out.Artifacts {
		if out.Artifacts[i].ID == artifactID {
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

// NormalizeRef upper-cases and trims an OSIS ref (e.g. "jhn.3.16" -> "JHN.3.16").
func NormalizeRef(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// NormalizeTag normalizes a raw tag into a valid lowercase `.leaf` `#tag` matching Rust `normalize_tag`.
func NormalizeTag(raw string) string {
	trimmed := strings.TrimLeft(strings.TrimSpace(raw), "#")
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(trimmed) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	clean := strings.Trim(b.String(), "-")
	if clean == "" {
		return ""
	}
	if clean[0] >= 'a' && clean[0] <= 'z' {
		return "#" + clean
	}
	return "#t-" + clean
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
		return true
	}
	if len(rp) < 2 || rp[1] != sp[1] {
		return false
	}
	if len(sp) == 2 {
		return true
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
