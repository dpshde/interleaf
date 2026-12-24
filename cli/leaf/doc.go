// Package leaf provides Interleaf `.leaf` types, helpers, and a single-source-of-truth
// zero-CGo bridge over the compiled Rust engine (`crates/interleaf-core` + `crates/interleaf-import`
// via `interleaf_wasm.wasm`). Browser, Worker, CLI, TUI, and stdio MCP all share the exact
// same parser, formatter, canonicalizer, query engine, 3-way merge, importers, and exporters.
package leaf

import (
	"encoding/base64"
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
	Via          *string `json:"via,omitempty"`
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
	Raw         string       `json:"-"`
	Header      Header       `json:"header"`
	Artifacts   []Artifact   `json:"artifacts"`
	Chains      []Chain      `json:"chains"`
	Rules       []Rule       `json:"rules"`
	Diagnostics []Diagnostic `json:"diagnostics"`
}

// Source returns the document's original `.leaf` text when available (preserving
// user comments and formatting), falling back to canonical WASM serialization.
func (d *Document) Source() string {
	if d == nil {
		return ""
	}
	if d.Raw != "" {
		return d.Raw
	}
	return Format(d)
}

// BookCatalogEntry mirrors one canonical book from Rust `wasm_books_catalog`.
type BookCatalogEntry struct {
	Code       string   `json:"code"`
	Name       string   `json:"name"`
	Short      string   `json:"short"`
	Aliases    []string `json:"aliases"`
	Testament  string   `json:"testament"`
	Section    string   `json:"section"`
	Sections   []string `json:"sections"`
	Chapters   int      `json:"chapters"`
	Order      int      `json:"order"`
	CatholicDC bool     `json:"catholicDc"`
}

// ParsedRef mirrors the validated canonical reference returned by Rust `wasm_parse_ref`.
type ParsedRef struct {
	Book       string `json:"book"`
	Chapter    *int   `json:"chapter"`
	VerseStart *int   `json:"verseStart"`
	EndChapter *int   `json:"endChapter"`
	VerseEnd   *int   `json:"verseEnd"`
	Canonical  string `json:"canonical"`
}

// SyncMergeStats reports item counts from Rust's 2-way/3-way semantic `.leaf` merge.
type SyncMergeStats struct {
	KeptLocal          int `json:"keptLocal"`
	KeptRemote         int `json:"keptRemote"`
	RespectedDeletions int `json:"respectedDeletions"`
}

// SyncMergeResult is returned by `MergeLeafForSync`.
type SyncMergeResult struct {
	Merged   string         `json:"merged"`
	Changed  bool           `json:"changed"`
	Strategy string         `json:"strategy"`
	Stats    SyncMergeStats `json:"stats"`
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

// CombineOptions configures `CombineDocuments` (`interleaf merge`).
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

// ImportOptions configures `ImportToLeaf` (`interleaf import`).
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
	OK        bool           `json:"ok"`
	Error     string         `json:"error,omitempty"`
	Hint      string         `json:"hint,omitempty"`
	HintQuery string         `json:"hintQuery,omitempty"`
	Target    string         `json:"target"`
	GroupBy   *string        `json:"groupBy"`
	Total     int            `json:"total"`
	Count     int            `json:"count"`
	Items     []RawQueryItem `json:"items"`
}

// QueryResult is the resolved artifact query result used by the TUI, CLI, MCP, and client.
type QueryResult struct {
	OK        bool           `json:"ok"`
	Query     string         `json:"query,omitempty"`
	Count     int            `json:"count"`
	Total     int            `json:"total,omitempty"`
	Target    string         `json:"target,omitempty"`
	GroupBy   *string        `json:"groupBy,omitempty"`
	Items     []Artifact     `json:"items"`
	Raw       []RawQueryItem `json:"-"`
	Error     string         `json:"error,omitempty"`
	Hint      string         `json:"hint,omitempty"`
	HintQuery string         `json:"hintQuery,omitempty"`
}

// QueryGuideChip is a clickable/suggested canonical query repair emitted by Rust `wasm_guide_query`.
type QueryGuideChip struct {
	Label string `json:"label"`
	Query string `json:"query"`
}

// QueryGuideResult mirrors the JSON emitted by Rust `wasm_guide_query`.
type QueryGuideResult struct {
	Tone          string           `json:"tone"`
	Message       string           `json:"message"`
	Chips         []QueryGuideChip `json:"chips"`
	ShowFilterTip bool             `json:"showFilterTip"`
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
	doc.Raw = source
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

var (
	corpusMu                sync.Mutex
	corpusLoaded            bool
	defaultCorpusLoader     func() string
	searchPackMu            sync.Mutex
	searchPackLoaded        bool
	defaultSearchPackLoader func() string
)

// SearchPackLoadResult reports the outcome of loading a SearchPackV3 JSON payload into WASM.
type SearchPackLoadResult struct {
	OK    bool   `json:"ok"`
	V     int    `json:"v"`
	N     int    `json:"n"`
	Error string `json:"error,omitempty"`
}

// ScriptureSearchHit represents one verse returned by offline v6-Det Scripture search.
type ScriptureSearchHit struct {
	Idx     int     `json:"idx"`
	Ref     string  `json:"ref"`
	Book    string  `json:"book"`
	Chapter int     `json:"chapter"`
	Verse   int     `json:"verse"`
	Text    string  `json:"text"`
	Score   float64 `json:"score"`
	Pop     int     `json:"pop"`
}

// ScriptureSearchResponse is returned by `SearchScripture`.
type ScriptureSearchResponse struct {
	OK          bool                 `json:"ok"`
	PackLoaded  bool                 `json:"packLoaded"`
	BareBook    bool                 `json:"bareBook"`
	BookHint    []string             `json:"bookHint"`
	ChapterHint *int                 `json:"chapterHint"`
	Snapped     []string             `json:"snapped"`
	Results     []ScriptureSearchHit `json:"results"`
	Error       string               `json:"error,omitempty"`
}

// SetDefaultCorpusLoader registers an optional lazy TSV corpus provider invoked
// once before evaluating `verses` queries or offline draft conversion when no corpus has been loaded yet.
func SetDefaultCorpusLoader(fn func() string) {
	corpusMu.Lock()
	defer corpusMu.Unlock()
	defaultCorpusLoader = fn
}

// SetDefaultSearchPackLoader registers an optional lazy SearchPackV3 JSON provider invoked
// once before offline v6-Det Scripture search or draft conversion when no search pack has been loaded yet.
func SetDefaultSearchPackLoader(fn func() string) {
	searchPackMu.Lock()
	defer searchPackMu.Unlock()
	defaultSearchPackLoader = fn
}

// LoadCorpusTSV loads a tab-separated verse corpus (`ref\tbsb[\tkjv[\tstrongs[\tentities]]]`)
// into the embedded Rust WASM engine for `verses` queries, search, and draft conversion.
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

// LoadSearchPackJSON loads a serialized SearchPackV3 JSON payload into the embedded Rust WASM engine
// for deterministic offline v6-Det Scripture search and paraphrase-grounded draft conversion.
func LoadSearchPackJSON(packJSON string) (SearchPackLoadResult, error) {
	out, err := callWasm("wasm_load_search_pack", packJSON)
	if err != nil {
		return SearchPackLoadResult{OK: false, Error: err.Error()}, err
	}
	var res SearchPackLoadResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return SearchPackLoadResult{OK: false, Error: err.Error()}, err
	}
	searchPackMu.Lock()
	searchPackLoaded = res.OK && res.N > 0
	searchPackMu.Unlock()
	return res, nil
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

func ensureWasmSearchPackLoaded() {
	searchPackMu.Lock()
	if searchPackLoaded || defaultSearchPackLoader == nil {
		searchPackMu.Unlock()
		return
	}
	loader := defaultSearchPackLoader
	searchPackMu.Unlock()

	if packJSON := loader(); packJSON != "" {
		_, _ = LoadSearchPackJSON(packJSON)
	}
}

// SearchScripture runs deterministic offline v6-Det Scripture search over the loaded corpus and SearchPackV3.
func SearchScripture(query, activeTranslation string, limit int, ignoreBookHint bool) ScriptureSearchResponse {
	ensureWasmCorpusLoaded()
	ensureWasmSearchPackLoaded()
	if activeTranslation == "" {
		activeTranslation = "BSB"
	}
	if limit <= 0 {
		limit = 10
	}
	payload, err := json.Marshal(struct {
		Query             string `json:"query"`
		ActiveTranslation string `json:"activeTranslation"`
		Limit             int    `json:"limit"`
		IgnoreBookHint    bool   `json:"ignoreBookHint"`
	}{
		Query:             query,
		ActiveTranslation: activeTranslation,
		Limit:             limit,
		IgnoreBookHint:    ignoreBookHint,
	})
	if err != nil {
		return ScriptureSearchResponse{OK: false, Error: err.Error()}
	}
	out, err := callWasm("wasm_search_scripture", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return ScriptureSearchResponse{OK: false, Error: fmt.Sprintf("wasm_search_scripture failed: %v", err)}
	}
	var res ScriptureSearchResponse
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ScriptureSearchResponse{OK: false, Error: err.Error()}
	}
	return res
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

// GuideQuery returns calm, single-source Rust coaching and repair suggestions for a query.
func GuideQuery(query, errMsg, activeActor string) QueryGuideResult {
	payload, err := json.Marshal(struct {
		Query       string `json:"query"`
		Error       string `json:"error,omitempty"`
		ActiveActor string `json:"activeActor,omitempty"`
	}{
		Query:       query,
		Error:       errMsg,
		ActiveActor: activeActor,
	})
	if err != nil {
		return QueryGuideResult{}
	}
	out, err := callWasm("wasm_guide_query", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return QueryGuideResult{}
	}
	var res QueryGuideResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return QueryGuideResult{}
	}
	return res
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
			OK:        true,
			Query:     expr,
			Count:     len(rawRes.Items),
			Total:     rawRes.Total,
			Target:    rawRes.Target,
			GroupBy:   rawRes.GroupBy,
			Items:     []Artifact{},
			Raw:       rawRes.Items,
			Hint:      rawRes.Hint,
			HintQuery: rawRes.HintQuery,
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
		OK:        true,
		Query:     expr,
		Count:     len(items),
		Total:     rawRes.Total,
		Target:    rawRes.Target,
		GroupBy:   rawRes.GroupBy,
		Items:     items,
		Raw:       rawRes.Items,
		Hint:      rawRes.Hint,
		HintQuery: rawRes.HintQuery,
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

// ContainerExtractResult is returned by ExtractLeafContainer for PNG (`iTXt`) and PDF (`/EmbeddedFiles`).
type ContainerExtractResult struct {
	OK       bool    `json:"ok"`
	Format   *string `json:"format"`
	Leaf     *string `json:"leaf"`
	Filename *string `json:"filename"`
	Error    *string `json:"error"`
}

// ContainerEmbedResult is returned by EmbedLeafContainer for PNG (`iTXt`) and PDF (`/EmbeddedFiles`).
type ContainerEmbedResult struct {
	OK     bool
	Format string
	Bytes  []byte
	Error  string
}

// ExtractLeafContainer extracts an embedded UTF-8 `.leaf` document from PNG (`iTXt`) or PDF (`/EmbeddedFiles`)
// bytes via the single-source Rust WASM engine.
func ExtractLeafContainer(data []byte) (ContainerExtractResult, error) {
	if len(data) == 0 {
		return ContainerExtractResult{OK: true}, nil
	}
	payload, err := json.Marshal(struct {
		BytesBase64 string `json:"bytesBase64"`
	}{BytesBase64: base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		return ContainerExtractResult{}, err
	}
	out, err := callWasm("wasm_extract_leaf_container", string(payload))
	if err != nil {
		return ContainerExtractResult{}, err
	}
	var res ContainerExtractResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ContainerExtractResult{}, fmt.Errorf("decode container extract: %w", err)
	}
	return res, nil
}

// EmbedLeafContainer embeds UTF-8 `.leaf` source inside PNG (`iTXt`) or PDF (`/EmbeddedFiles` incremental update)
// bytes via the single-source Rust WASM engine.
func EmbedLeafContainer(data []byte, leafSource, filename string) (ContainerEmbedResult, error) {
	payload, err := json.Marshal(struct {
		BytesBase64 string `json:"bytesBase64"`
		Leaf        string `json:"leaf"`
		Filename    string `json:"filename,omitempty"`
	}{
		BytesBase64: base64.StdEncoding.EncodeToString(data),
		Leaf:        leafSource,
		Filename:    filename,
	})
	if err != nil {
		return ContainerEmbedResult{}, err
	}
	out, err := callWasm("wasm_embed_leaf_container", string(payload))
	if err != nil {
		return ContainerEmbedResult{}, err
	}
	var wire struct {
		OK          bool    `json:"ok"`
		Format      *string `json:"format"`
		BytesBase64 *string `json:"bytesBase64"`
		Error       *string `json:"error"`
	}
	if err := json.Unmarshal([]byte(out), &wire); err != nil {
		return ContainerEmbedResult{}, fmt.Errorf("decode container embed: %w", err)
	}
	res := ContainerEmbedResult{OK: wire.OK}
	if wire.Format != nil {
		res.Format = *wire.Format
	}
	if wire.Error != nil {
		res.Error = *wire.Error
	}
	if wire.OK && wire.BytesBase64 != nil {
		raw, err := base64.StdEncoding.DecodeString(*wire.BytesBase64)
		if err != nil {
			return ContainerEmbedResult{}, fmt.Errorf("decode embedded container bytes: %w", err)
		}
		res.Bytes = raw
	}
	return res, nil
}

// MergeLeafForSync executes Rust's semantic 2-way union or 3-way `.leaf` merge,
// preserving comments, block order, and header metadata from localSource.
func MergeLeafForSync(localSource, remoteSource, baseSource string) (SyncMergeResult, error) {
	var basePtr *string
	if baseSource != "" {
		basePtr = &baseSource
	}
	payload, err := json.Marshal(struct {
		LocalSource  string  `json:"localSource"`
		RemoteSource string  `json:"remoteSource"`
		BaseSource   *string `json:"baseSource"`
	}{LocalSource: localSource, RemoteSource: remoteSource, BaseSource: basePtr})
	if err != nil {
		return SyncMergeResult{}, err
	}
	out, err := callWasm("wasm_merge_leaf_for_sync", string(payload))
	if err != nil {
		return SyncMergeResult{}, err
	}
	var res SyncMergeResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return SyncMergeResult{}, fmt.Errorf("decode merge result: %w", err)
	}
	return res, nil
}

// UnionMerge adds non-duplicate artifacts, chains, and rules from fragment into base
// via Rust's single-source `wasm_merge_leaf_for_sync`, preserving base's header and comments.
func UnionMerge(base, fragment *Document) (*Document, int) {
	if base == nil {
		base = NewEmpty("", "human:reader")
	}
	if fragment == nil {
		return Clone(base), 0
	}
	res, err := MergeLeafForSync(base.Source(), fragment.Source(), "")
	if err != nil {
		return Clone(base), 0
	}
	merged := Parse(res.Merged)
	merged.Rev = base.Rev
	return merged, res.Stats.KeptRemote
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

// VerifyLine stamps `verified human:<id> YYYY-MM-DD` onto 1-based lineNum in source
// via Rust `wasm_apply_mutation` ("verifyLine"), preserving comments and layout.
func VerifyLine(source string, lineNum int, verifier, todayISO string) string {
	if !strings.HasPrefix(verifier, "human:") {
		verifier = "human:" + strings.TrimPrefix(strings.TrimSpace(verifier), "human:")
	}
	if todayISO == "" {
		todayISO = time.Now().UTC().Format("2006-01-02")
	}
	payload, err := json.Marshal(struct {
		Op       string `json:"op"`
		Source   string `json:"source"`
		LineNum  int    `json:"lineNum"`
		Verifier string `json:"verifier"`
		Date     string `json:"date"`
	}{
		Op:       "verifyLine",
		Source:   source,
		LineNum:  lineNum,
		Verifier: verifier,
		Date:     todayISO,
	})
	if err != nil {
		return source
	}
	out, err := callWasm("wasm_apply_mutation", string(payload))
	if err != nil || out == "" {
		return source
	}
	return out
}

// DeleteLines deletes 1-based lines [startLine..endLine] (and prunes empty `@REF` headers)
// via Rust `wasm_apply_mutation` ("deleteLines"), preserving comments and layout.
func DeleteLines(source string, startLine, endLine int) string {
	if endLine < startLine {
		endLine = startLine
	}
	payload, err := json.Marshal(struct {
		Op        string `json:"op"`
		Source    string `json:"source"`
		StartLine int    `json:"startLine"`
		EndLine   int    `json:"endLine"`
	}{
		Op:        "deleteLines",
		Source:    source,
		StartLine: startLine,
		EndLine:   endLine,
	})
	if err != nil {
		return source
	}
	out, err := callWasm("wasm_apply_mutation", string(payload))
	if err != nil {
		return source
	}
	return out
}

func resolveArtifactLineRange(doc *Document, target Artifact) (string, int, int, bool) {
	if doc.Raw != "" && target.Line > 0 {
		end := target.EndLine
		if end < target.Line {
			end = target.Line
		}
		return doc.Raw, target.Line, end, true
	}
	src := Format(doc)
	reparsed := Parse(src)
	for _, a := range reparsed.Artifacts {
		if a.Kind != target.Kind || a.PrimaryRef() != target.PrimaryRef() || a.Blame.By != target.Blame.By {
			continue
		}
		switch target.Kind {
		case "note":
			if strings.TrimSpace(a.Text) != strings.TrimSpace(target.Text) {
				continue
			}
		case "mark":
			if a.Style != target.Style {
				continue
			}
		case "xref":
			if a.To != target.To || a.Rel != target.Rel {
				continue
			}
		case "read":
			if a.Date != target.Date {
				continue
			}
		}
		end := a.EndLine
		if end < a.Line {
			end = a.Line
		}
		return src, a.Line, end, a.Line > 0
	}
	return "", 0, 0, false
}

// VerifyArtifact stamps `verified human:<id> YYYY-MM-DD` onto an AI-proposed artifact
// via Rust `wasm_apply_mutation` ("verifyLine"), strictly preserving `by ai:...` attribution
// and surrounding comments.
func VerifyArtifact(doc *Document, artifactID, humanActor, todayISO string) (*Document, bool) {
	if doc == nil {
		return NewEmpty("", "human:reader"), false
	}
	for _, a := range doc.Artifacts {
		if a.ID == artifactID && a.IsProposed() {
			src, line, _, ok := resolveArtifactLineRange(doc, a)
			if !ok {
				return Clone(doc), false
			}
			nextRaw := VerifyLine(src, line, humanActor, todayISO)
			if nextRaw == src {
				return Clone(doc), false
			}
			nextDoc := Parse(nextRaw)
			nextDoc.Rev = doc.Rev
			return nextDoc, true
		}
	}
	return Clone(doc), false
}

// DeleteArtifact removes a single artifact by ID via Rust `wasm_apply_mutation` ("deleteLines"),
// preserving comments and pruning empty `@REF` blocks.
func DeleteArtifact(doc *Document, artifactID string) (*Document, bool) {
	if doc == nil {
		return NewEmpty("", "human:reader"), false
	}
	for _, a := range doc.Artifacts {
		if a.ID == artifactID {
			src, startLine, endLine, ok := resolveArtifactLineRange(doc, a)
			if !ok {
				return Clone(doc), false
			}
			nextRaw := DeleteLines(src, startLine, endLine)
			if nextRaw == src {
				return Clone(doc), false
			}
			nextDoc := Parse(nextRaw)
			nextDoc.Rev = doc.Rev
			return nextDoc, true
		}
	}
	return Clone(doc), false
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

// NormalizeTag normalizes a raw tag into a valid lowercase `.leaf` `#tag` via Rust WASM.
func NormalizeTag(raw string) string {
	out, err := callWasm("wasm_normalize_tag", raw)
	if err != nil {
		return ""
	}
	return out
}

// PhraseSpan is a UTF-8 byte range [Start, End) returned by Rust `wasm_find_phrase_spans`.
type PhraseSpan struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// FindPhraseSpans resolves canonical phrase-mark highlight spans in `text` (UTF-8 byte offsets)
// via Rust `wasm_find_phrase_spans` (word-boundary-first with typography normalization).
func FindPhraseSpans(text, quote string, findAll bool) []PhraseSpan {
	if text == "" || quote == "" {
		return nil
	}
	req, err := json.Marshal(struct {
		Text  string `json:"text"`
		Quote string `json:"quote"`
		All   bool   `json:"all"`
		Unit  string `json:"unit"`
	}{Text: text, Quote: quote, All: findAll, Unit: "utf8"})
	if err != nil {
		return nil
	}
	out, err := callWasm("wasm_find_phrase_spans", string(req))
	if err != nil || out == "" || out == "[]" {
		return nil
	}
	var spans []PhraseSpan
	if err := json.Unmarshal([]byte(out), &spans); err != nil {
		return nil
	}
	return spans
}

// FindPhraseSpan returns the first canonical UTF-8 byte span matching `quote` in `text`.
func FindPhraseSpan(text, quote string) (PhraseSpan, bool) {
	spans := FindPhraseSpans(text, quote, false)
	if len(spans) == 0 {
		return PhraseSpan{}, false
	}
	return spans[0], true
}

var (
	booksCatalogOnce sync.Once
	booksCatalogData []BookCatalogEntry
)

// BooksCatalog returns the canonical 85-book catalog (66 Protestant + 19 USFM 3.0 DC)
// from Rust `wasm_books_catalog`.
func BooksCatalog() []BookCatalogEntry {
	booksCatalogOnce.Do(func() {
		out, err := callWasm("wasm_books_catalog", "")
		if err != nil || out == "" {
			return
		}
		var entries []BookCatalogEntry
		if err := json.Unmarshal([]byte(out), &entries); err == nil {
			booksCatalogData = entries
		}
	})
	return booksCatalogData
}

// ParseRef parses any canonical or natural human Scripture reference via Rust `wasm_parse_ref`.
func ParseRef(raw string) (ParsedRef, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ParsedRef{}, false
	}
	out, err := callWasm("wasm_parse_ref", trimmed)
	if err != nil || out == "" || out == "null" {
		return ParsedRef{}, false
	}
	var pr ParsedRef
	if err := json.Unmarshal([]byte(out), &pr); err != nil || pr.Book == "" {
		return ParsedRef{}, false
	}
	return pr, true
}

// ExpandRef expands any canonical or human Scripture reference into ordered verse refs
// using Rust's Paratext `eng.vrs` versification table (`wasm_expand_ref`).
func ExpandRef(raw string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	out, err := callWasm("wasm_expand_ref", trimmed)
	if err != nil || out == "" {
		return nil
	}
	var verses []string
	if err := json.Unmarshal([]byte(out), &verses); err != nil {
		return nil
	}
	return verses
}

// HumanRef formats an OSIS reference (`ROM.8.28-30` -> `Romans 8:28–30`,
// `ISA.52.13-53.12` -> `Isaiah 52:13–53:12`) via the single-source Rust WASM engine.
func HumanRef(ref string) string {
	ref = NormalizeRef(ref)
	if ref == "" {
		return ""
	}
	out, err := callWasm("wasm_human_ref_label", ref)
	if err != nil || strings.TrimSpace(out) == "" {
		return ref
	}
	return out
}

// RefInScope reports whether `ref` falls inside `scope` (book, chapter, or verse range,
// including cross-chapter spans) via the single-source Rust WASM engine.
func RefInScope(ref, scope string) bool {
	ref = NormalizeRef(ref)
	scope = NormalizeRef(scope)
	if ref == "" || scope == "" {
		return false
	}
	if ref == scope {
		return true
	}
	payload, err := json.Marshal(struct {
		Ref   string `json:"ref"`
		Scope string `json:"scope"`
	}{Ref: ref, Scope: scope})
	if err != nil {
		return false
	}
	out, err := callWasm("wasm_ref_in_scope", string(payload))
	return err == nil && strings.TrimSpace(out) == "1"
}

// ProposalValidation is the single-source Rust engine validation result for `leaf:propose` / MCP `leaf_propose`.
type ProposalValidation struct {
	OK          bool         `json:"ok"`
	Kind        string       `json:"kind"`
	Error       string       `json:"error,omitempty"`
	Diagnostics []Diagnostic `json:"diagnostics"`
}

// ValidateProposal enforces strict proposal provenance (artifacts, chains, rules, W004, tool:/via)
// via the canonical Rust WASM engine (`wasm_validate_proposal`).
func ValidateProposal(source string) ProposalValidation {
	out, err := callWasm("wasm_validate_proposal", source)
	if err != nil || strings.TrimSpace(out) == "" {
		return ProposalValidation{OK: false, Kind: "validation_error", Error: fmt.Sprintf("wasm_validate_proposal failed: %v", err)}
	}
	var res ProposalValidation
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ProposalValidation{OK: false, Kind: "validation_error", Error: fmt.Sprintf("invalid proposal validation JSON: %v", err)}
	}
	return res
}

// ScopedSlice holds an extracted chapter/book/query slice from a `.leaf` document.
type ScopedSlice struct {
	Text       string `json:"text"`
	LineMap    []*int `json:"lineMap"`
	BlockCount int    `json:"blockCount"`
}

// ScopedFormatResult holds the single-source Rust result of formatting/ordering a scoped view slice.
type ScopedFormatResult struct {
	Text             string `json:"text"`
	Changed          bool   `json:"changed"`
	PreserveLines    bool   `json:"preserveLines"`
	HasConvertDrafts bool   `json:"hasConvertDrafts"`
}

// ExtractScopedScript extracts matching blocks for `scopeKind` (`"chapter"`, `"book"`, or `"query"`).
func ExtractScopedScript(source, scopeKind, scopeRef string) ScopedSlice {
	if strings.EqualFold(scopeKind, "query") {
		ensureWasmCorpusLoaded()
	}
	payload, err := json.Marshal(struct {
		Op        string `json:"op"`
		Source    string `json:"source"`
		ScopeKind string `json:"scopeKind"`
		ScopeRef  string `json:"scopeRef"`
	}{
		Op:        "extractScopedScript",
		Source:    source,
		ScopeKind: scopeKind,
		ScopeRef:  scopeRef,
	})
	if err != nil {
		return ScopedSlice{}
	}
	out, err := callWasm("wasm_apply_mutation", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return ScopedSlice{}
	}
	var res ScopedSlice
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ScopedSlice{}
	}
	return res
}

// SpliceScopedScript splices an edited chapter/book/query slice cleanly back into `fullSource`
// without disturbing out-of-scope blocks.
func SpliceScopedScript(fullSource, scopeKind, scopeRef, editedText string) string {
	if strings.EqualFold(scopeKind, "query") {
		ensureWasmCorpusLoaded()
	}
	payload, err := json.Marshal(struct {
		Op         string `json:"op"`
		Source     string `json:"source"`
		ScopeKind  string `json:"scopeKind"`
		ScopeRef   string `json:"scopeRef"`
		EditedText string `json:"editedText"`
	}{
		Op:         "spliceScopedScript",
		Source:     fullSource,
		ScopeKind:  scopeKind,
		ScopeRef:   scopeRef,
		EditedText: editedText,
	})
	if err != nil {
		return fullSource
	}
	out, err := callWasm("wasm_apply_mutation", string(payload))
	if err != nil || out == "" {
		return fullSource
	}
	return out
}

// FormatScopedSource formats and orders ONLY `sliceText` using `fullSource`'s real header
// directives (`title`/`v11n`/`by`/`date`) without touching blocks outside the slice.
func FormatScopedSource(fullSource, sliceText, mode string) ScopedFormatResult {
	if mode == "" {
		mode = "recent"
	}
	payload, err := json.Marshal(struct {
		Op        string `json:"op"`
		Source    string `json:"source"`
		SliceText string `json:"sliceText"`
		Mode      string `json:"mode"`
	}{
		Op:        "formatScopedScript",
		Source:    fullSource,
		SliceText: sliceText,
		Mode:      mode,
	})
	if err != nil {
		return ScopedFormatResult{Text: sliceText}
	}
	out, err := callWasm("wasm_apply_mutation", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return ScopedFormatResult{Text: sliceText}
	}
	var res ScopedFormatResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ScopedFormatResult{Text: sliceText}
	}
	return res
}

// ConvertEvidenceSelection identifies a human-selected supporting or contrasting evidence passage.
type ConvertEvidenceSelection struct {
	Ref string `json:"ref"`
	Rel string `json:"rel"`
}

// ConvertEvidenceCandidate represents an offline Scripture witness candidate for an unanchored claim.
type ConvertEvidenceCandidate struct {
	Ref    string `json:"ref"`
	Text   string `json:"text"`
	Reason string `json:"reason"`
	Kind   string `json:"kind"`
}

// ConvertFocusedDraft describes the unmatched or targeted `::: ... :::` draft block.
type ConvertFocusedDraft struct {
	Line     int      `json:"line"`
	EndLine  int      `json:"endLine"`
	Text     string   `json:"text"`
	Tags     []string `json:"tags"`
	OwnerRef *string  `json:"ownerRef"`
	Hint     *string  `json:"hint"`
}

// ConvertDraftOptions configures `ConvertDraftBlocksWithOptions`.
type ConvertDraftOptions struct {
	ActiveTranslation string `json:"activeTranslation,omitempty"`
	Today             string `json:"today,omitempty"`
	Hint              string `json:"hint,omitempty"`
	KeepProse         bool   `json:"keepProse,omitempty"`
	// HeaderSource optionally supplies the full document source when converting a scoped slice
	// so file-level `by`/`date` headers are respected without converting out-of-scope drafts.
	HeaderSource  string                     `json:"headerSource,omitempty"`
	TargetLine    int                        `json:"targetLine,omitempty"`
	DraftText     string                     `json:"draftText,omitempty"`
	AnchorRef         string                     `json:"anchorRef,omitempty"`
	EvidenceRefs      []ConvertEvidenceSelection `json:"evidenceRefs,omitempty"`
	HumanAnchored     bool                       `json:"humanAnchored,omitempty"`
	SelectedArtifacts []int                      `json:"selectedArtifacts,omitempty"`
}

// ConvertArtifactPreview holds a single parsed artifact preview inside a focused `:::` draft block.
type ConvertArtifactPreview struct {
	Index   int    `json:"index"`
	Kind    string `json:"kind"`
	Ref     string `json:"ref"`
	Preview string `json:"preview"`
}

// ConvertParaphraseLink records a recognized paraphrase clause tied to its emitted cross-reference.
type ConvertParaphraseLink struct {
	FromRef    string `json:"fromRef"`
	ToRef      string `json:"toRef"`
	Rel        string `json:"rel"`
	Paraphrase string `json:"paraphrase"`
}

// ConvertDraftResult holds the output of single-source Rust draft-block conversion (`wasm_convert_draft_blocks`).
type ConvertDraftResult struct {
	Source             string                     `json:"source"`
	Preview            string                     `json:"preview"`
	ConvertedBlocks    int                        `json:"convertedBlocks"`
	ConvertedArtifacts int                        `json:"convertedArtifacts"`
	RemainingBlocks    int                        `json:"remainingBlocks"`
	Changed            bool                       `json:"changed"`
	HasElidedProse     bool                       `json:"hasElidedProse"`
	ParaphraseLinks    []ConvertParaphraseLink    `json:"paraphraseLinks"`
	EvidenceCandidates []ConvertEvidenceCandidate `json:"evidenceCandidates"`
	FocusedDraft       *ConvertFocusedDraft       `json:"focusedDraft"`
	Artifacts          []ConvertArtifactPreview   `json:"artifacts"`
}

// ConvertDraftBlocks converts closed fenced draft blocks (`::: ... :::` standalone or indented `  :::`
// inside `@REF`) into proposed entries (`[via tool:convert, date YYYY-MM-DD]`) via Rust WASM.
func ConvertDraftBlocks(source, activeTranslation, today string) ConvertDraftResult {
	return ConvertDraftBlocksWithOptions(source, ConvertDraftOptions{
		ActiveTranslation: activeTranslation,
		Today:             today,
	})
}

// ConvertDraftBlocksWithOptions converts closed fenced draft blocks with full support for passage/#tag
// hints, `KeepProse` (`--keep-note`), scoped `HeaderSource` borrowing, and multi-witness evidence grounding.
func ConvertDraftBlocksWithOptions(source string, opts ConvertDraftOptions) ConvertDraftResult {
	ensureWasmCorpusLoaded()
	ensureWasmSearchPackLoaded()
	tr := opts.ActiveTranslation
	if tr == "" {
		tr = "BSB"
	}
	payload, err := json.Marshal(struct {
		Source            string                     `json:"source"`
		ActiveTranslation string                     `json:"activeTranslation"`
		Today             string                     `json:"today"`
		Hint              string                     `json:"hint"`
		KeepProse         bool                       `json:"keepProse"`
		HeaderSource      string                     `json:"headerSource,omitempty"`
		TargetLine        int                        `json:"targetLine,omitempty"`
		DraftText         string                     `json:"draftText,omitempty"`
		AnchorRef         string                     `json:"anchorRef,omitempty"`
		EvidenceRefs      []ConvertEvidenceSelection `json:"evidenceRefs,omitempty"`
		HumanAnchored     bool                       `json:"humanAnchored,omitempty"`
		SelectedArtifacts []int                      `json:"selectedArtifacts,omitempty"`
	}{
		Source:            source,
		ActiveTranslation: tr,
		Today:             opts.Today,
		Hint:              opts.Hint,
		KeepProse:         opts.KeepProse,
		HeaderSource:      opts.HeaderSource,
		TargetLine:        opts.TargetLine,
		DraftText:         opts.DraftText,
		AnchorRef:         opts.AnchorRef,
		EvidenceRefs:      opts.EvidenceRefs,
		HumanAnchored:     opts.HumanAnchored,
		SelectedArtifacts: opts.SelectedArtifacts,
	})
	if err != nil {
		return ConvertDraftResult{Source: source}
	}
	out, err := callWasm("wasm_convert_draft_blocks", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return ConvertDraftResult{Source: source}
	}
	var res ConvertDraftResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return ConvertDraftResult{Source: source}
	}
	return res
}

// LoadExtractPack loads a serialized `il-bert-q8-v1` JSON extract pack into the WASM engine.
func LoadExtractPack(packJSON string) (bool, error) {
	out, err := callWasm("wasm_load_extract_pack", packJSON)
	if err != nil {
		return false, err
	}
	return strings.Contains(out, `"ok":true`), nil
}

// ExtractSpansJSON runs the loaded `il-bert-q8-v1` span & border extractor on raw text.
func ExtractSpansJSON(text string) (string, error) {
	return callWasm("wasm_extract_spans", text)
}

// PlanCaptureJSON runs the unified single-source Capture / Email span router.
func PlanCaptureJSON(inputJSON string) (string, error) {
	return callWasm("wasm_plan_capture", inputJSON)
}

// CompleteTagCount supplies document tag counts to `wasm_complete_leaf`.
type CompleteTagCount struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

// CompleteProvider supplies offline Scripture and workspace context to `wasm_complete_leaf`.
type CompleteProvider struct {
	ActiveTranslation string             `json:"activeTranslation,omitempty"`
	VerseText         string             `json:"verseText,omitempty"`
	VerseTexts        map[string]string  `json:"verseTexts,omitempty"`
	LoadedChapters    []string           `json:"loadedChapters,omitempty"`
	Tags              []CompleteTagCount `json:"tags,omitempty"`
	Plans             []string           `json:"plans,omitempty"`
}

// CompleteRequest mirrors `IntelliSenseRequest` for single-source Rust `wasm_complete_leaf`.
type CompleteRequest struct {
	Mode           string            `json:"mode"`
	Text           string            `json:"text"`
	Cursor         int               `json:"cursor"`
	Manual         bool              `json:"manual"`
	Scope          string            `json:"scope,omitempty"`
	CurrentChapter string            `json:"currentChapter,omitempty"`
	TodayISO       string            `json:"todayIso,omitempty"`
	ActiveActor    string            `json:"activeActor,omitempty"`
	Provider       *CompleteProvider `json:"provider,omitempty"`
}

// CompleteItem is one suggestion returned by single-source Rust `wasm_complete_leaf`.
type CompleteItem struct {
	Label        string `json:"label"`
	InsertText   string `json:"insertText"`
	Detail       string `json:"detail"`
	Kind         string `json:"kind"`
	StyleName    string `json:"styleName,omitempty"`
	ReplaceStart int    `json:"replaceStart"`
	ReplaceEnd   int    `json:"replaceEnd"`
	CaretOffset  int    `json:"caretOffset"`
	Chain        bool   `json:"chain"`
}

// CompleteResult is returned by `CompleteLeaf` (`wasm_complete_leaf`).
type CompleteResult struct {
	Context     string         `json:"context"`
	Label       string         `json:"label"`
	SearchQuery string         `json:"searchQuery,omitempty"`
	Items       []CompleteItem `json:"items"`
}

// CompleteLeaf runs Interleaf's single-source Rust `.leaf` IntelliSense engine (`wasm_complete_leaf`),
// giving CLI and SSH editors 100% parity with the Web RAW script editor (including common rewrites,
// prose-to-.leaf blocks, wikilink swaps, offline BSB quote expansion, verse phrase suggestions,
// and offline `v6-Det` Scripture search fallback inside `[[...`, `xref -> ...`, `chain`, and `@...`).
func CompleteLeaf(req CompleteRequest) CompleteResult {
	if req.Mode == "" {
		req.Mode = "script"
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return CompleteResult{Context: "none"}
	}
	out, err := callWasm("wasm_complete_leaf", string(payload))
	if err != nil || strings.TrimSpace(out) == "" {
		return CompleteResult{Context: "none"}
	}
	var res CompleteResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		return CompleteResult{Context: "none"}
	}
	// When the cursor sits in a searchable passage-ref slot (e.g. `[[no condemnation` or `xref -> valley of the shadow`),
	// lazily hydrate the embedded offline 31k-verse corpus + `v6-Det` SearchPackV3 and re-run once.
	if len(res.Items) == 0 && res.SearchQuery != "" {
		ensureWasmCorpusLoaded()
		ensureWasmSearchPackLoaded()
		if out2, err2 := callWasm("wasm_complete_leaf", string(payload)); err2 == nil && strings.TrimSpace(out2) != "" {
			var res2 CompleteResult
			if json.Unmarshal([]byte(out2), &res2) == nil {
				return res2
			}
		}
	}
	return res
}
