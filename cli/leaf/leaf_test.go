package leaf

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sampleLeaf = `title "Heirloom Study"
v11n eng
by human:dylan
date 2026-12-17

@GEN.1
  read 2026-12-16 [plan "Bible in a Year"]

@ROM.8.28
  mark gold "all things work together for good" #providence [tr BSB]
  xref -> GEN.50.20 [rel parallel]
  note: #suffering
    Anchored in God's eternal purpose.
      - Not stoicism, but Fatherly care
  note "Echoes Genesis 50:20." #crossref [by ai:study-agent]

chain "Providence" [rel parallel]
  GEN.50.20 -> ROM.8.28 -> EPH.1.11

rule "Providence Highlights"
  where tag = #providence
  mark gold
  tag #sovereignty
`

func TestParseFormatRoundTripAndStrictBlame(t *testing.T) {
	doc := Parse(sampleLeaf)
	if len(doc.Diagnostics) != 0 {
		t.Fatalf("expected 0 diagnostics, got %+v", doc.Diagnostics)
	}
	s := doc.Summary()
	if s.Marks != 1 || s.Notes != 2 || s.Xrefs != 1 || s.Reads != 1 || s.Chains != 1 || s.Rules != 1 || s.Proposed != 1 {
		t.Fatalf("unexpected summary: %+v", s)
	}

	// Verify AI note stays proposed while human note is verified
	var aiID string
	for _, a := range doc.Artifacts {
		if a.Kind == "note" && a.Blame.By == "ai:study-agent" {
			if !a.IsProposed() {
				t.Fatalf("AI note must be proposed")
			}
			aiID = a.ID
		}
	}
	if aiID == "" {
		t.Fatal("missing AI note")
	}

	// Verify human verification preserves original by ai:* attribution
	verifiedDoc, ok := VerifyArtifact(doc, aiID, "human:dylan", "2026-12-17")
	if !ok {
		t.Fatal("VerifyArtifact returned false")
	}
	formatted := Format(verifiedDoc)
	if !strings.Contains(formatted, "[by ai:study-agent, verified human:dylan 2026-12-17]") {
		t.Fatalf("expected preserved AI attribution with verification stamp, got:\n%s", formatted)
	}

	// Round-trip re-parse must produce zero diagnostics and 0 proposed
	reparsed := Parse(formatted)
	if len(reparsed.Diagnostics) != 0 {
		t.Fatalf("re-parse diagnostics: %+v", reparsed.Diagnostics)
	}
	if reparsed.Summary().Proposed != 0 || reparsed.Summary().Verified != 1 {
		t.Fatalf("expected 0 proposed and 1 verified after stamp, got %+v", reparsed.Summary())
	}
}

func TestUnionMergePreservesHeaderAndDedupes(t *testing.T) {
	base := Parse(sampleLeaf)
	frag := Parse("by human:dylan\n\n@GEN.1\n  read 2026-12-16 [plan \"Bible in a Year\"]\n\n@JHN.3.16\n  mark blue \"For God so loved\"\n")
	merged, added := UnionMerge(base, frag)
	if added != 1 {
		t.Fatalf("expected 1 added artifact (deduped GEN.1 read), got %d", added)
	}
	if merged.Header.Title == nil || *merged.Header.Title != "Heirloom Study" {
		t.Fatalf("header title lost: %v", merged.Header.Title)
	}
	if merged.Summary().Marks != 2 {
		t.Fatalf("expected 2 marks after merge, got %d", merged.Summary().Marks)
	}
}

func TestEvaluateQueryAndMarkdown(t *testing.T) {
	doc := Parse(sampleLeaf)

	q1 := EvaluateQuery(doc, "notes where ref in ROM.8 and by = ai:* and verified = none")
	if !q1.OK || q1.Count != 1 || q1.Items[0].Blame.By != "ai:study-agent" {
		t.Fatalf("unexpected query result: %+v", q1)
	}

	q2 := EvaluateQuery(doc, "marks where tag = #providence")
	if !q2.OK || q2.Count != 1 || q2.Items[0].Ref != "ROM.8.28" {
		t.Fatalf("unexpected marks query: %+v", q2)
	}

	q3 := EvaluateQuery(doc, `reads where plan ~ /Bible/i`)
	if !q3.OK || q3.Count != 1 || q3.Items[0].Ref != "GEN.1" {
		t.Fatalf("unexpected reads query: %+v", q3)
	}

	// Corpus-backed `verses` queries via LoadCorpusTSV + targetless `ref in X contains "..."` + whole-word `word`
	loaded, err := LoadCorpusTSV(strings.Join([]string{
		"ROM.8.1\tTherefore, there is now no condemnation for those who are in Christ Jesus.",
		"ROM.8.3\tFor what the law was powerless to do, God did by sending His own Son in the likeness of sinful man, as an offering for sin.",
		"ROM.8.28\tAnd we know that God works all things together for the good of those who love Him.",
	}, "\n"))
	if err != nil || loaded != 3 {
		t.Fatalf("LoadCorpusTSV failed: loaded=%d err=%v", loaded, err)
	}
	q4 := EvaluateQuery(doc, `ref in Rom 8 contains "condemnation"`)
	if !q4.OK || q4.Target != "verses" || q4.Count < 1 || q4.Raw[0].Ref != "ROM.8.1" {
		t.Fatalf("unexpected targetless verses contains query: %+v", q4)
	}

	q5 := EvaluateQuery(doc, `verses where ref in "Pauline Epistles" and word = "sin" and ref in ROM.8`)
	if !q5.OK || q5.Target != "verses" || q5.Count < 1 {
		t.Fatalf("unexpected Pauline Epistles word query: %+v", q5)
	}
	for _, item := range q5.Raw {
		if !strings.HasPrefix(item.Ref, "ROM.8.") {
			t.Fatalf("expected ROM.8.* verse, got %s", item.Ref)
		}
	}

	md := ExportMarkdown(doc, true)
	if !strings.Contains(md, "[[GEN.50.20") || !strings.Contains(md, "ai:study-agent · proposed") {
		t.Fatalf("unexpected markdown export:\n%s", md)
	}
}

func TestTagOrderCanonicalizationAndConformanceVectors(t *testing.T) {
	unsorted := strings.Join([]string{
		`title "DPS Prim Library"`,
		"v11n eng",
		"by human:dylan",
		"",
		"@ACT.20.7",
		"  mark underline #saved #route-bible #saved [date 2026-10-24]",
		"  note: #zeta #alpha [date 2026-10-07]",
		"    - Paul spoke with the believers.",
		"",
		"@ROM.5.3-5",
		"  mark gold #route-bible [date 2026-11-03]",
		"  mark underline #saved #route-bible [date 2026-10-24]",
		"",
	}, "\n")
	sorted := strings.ReplaceAll(
		strings.ReplaceAll(
			strings.ReplaceAll(unsorted, "#saved #route-bible #saved", "#route-bible #saved"),
			"#saved #route-bible",
			"#route-bible #saved",
		),
		"#zeta #alpha",
		"#alpha #zeta",
	)

	fmtUnsorted := Format(Parse(unsorted))
	fmtSorted := Format(Parse(sorted))
	if fmtUnsorted != fmtSorted {
		t.Fatalf("Go Format must be invariant to tag order and duplicates:\n--- unsorted ---\n%s\n--- sorted ---\n%s", fmtUnsorted, fmtSorted)
	}
	if Format(Parse(fmtUnsorted)) != fmtUnsorted {
		t.Fatalf("Go Format must be idempotent:\n%s", fmtUnsorted)
	}
	_, added := UnionMerge(Parse(unsorted), Parse(sorted))
	if added != 0 {
		t.Fatalf("UnionMerge of tag-swapped copy must add 0 artifacts, got %d", added)
	}

	// Verify shared conformance vectors (vectors/v0.1.json)
	vecPath := filepath.Join("..", "..", "vectors", "v0.1.json")
	raw, err := os.ReadFile(vecPath)
	if err != nil {
		t.Fatalf("read %s: %v", vecPath, err)
	}
	var root struct {
		QueryFixture string `json:"queryFixture"`
		Documents    []struct {
			ID               string   `json:"id"`
			Source           string   `json:"source"`
			ExpectErrors     []string `json:"expectErrors"`
			ExpectArtifacts  *int     `json:"expectArtifacts"`
			ExpectFirstBlame *struct {
				By         string  `json:"by"`
				Via        *string `json:"via"`
				Status     string  `json:"status"`
				VerifiedBy *string `json:"verifiedBy"`
			} `json:"expectFirstBlame"`
		} `json:"documents"`
	}
	if err := json.Unmarshal(raw, &root); err != nil {
		t.Fatalf("unmarshal vectors/v0.1.json: %v", err)
	}
	if len(root.Documents) == 0 {
		t.Fatal("vectors/v0.1.json contained no documents")
	}

	// Query fixture must parse cleanly and format idempotently
	qfDoc := Parse(root.QueryFixture)
	for _, d := range qfDoc.Diagnostics {
		if d.Severity == "error" {
			t.Fatalf("queryFixture parse error: %+v", d)
		}
	}
	qfFmt := Format(qfDoc)
	if Format(Parse(qfFmt)) != qfFmt {
		t.Fatalf("queryFixture Format is not idempotent")
	}

	for _, vec := range root.Documents {
		doc := Parse(vec.Source)
		var errs []Diagnostic
		for _, d := range doc.Diagnostics {
			if d.Severity == "error" {
				errs = append(errs, d)
			}
		}
		if len(vec.ExpectErrors) == 0 {
			if len(errs) != 0 {
				t.Errorf("%s: unexpected parse errors: %+v", vec.ID, errs)
				continue
			}
			if vec.ExpectArtifacts != nil && len(doc.Artifacts) != *vec.ExpectArtifacts {
				t.Errorf("%s: artifact count = %d, want %d", vec.ID, len(doc.Artifacts), *vec.ExpectArtifacts)
			}
			if vec.ExpectFirstBlame != nil {
				if len(doc.Artifacts) == 0 {
					t.Errorf("%s: expected first artifact for blame check", vec.ID)
				} else {
					b := doc.Artifacts[0].Blame
					if b.By != vec.ExpectFirstBlame.By {
						t.Errorf("%s: first blame.by = %q, want %q", vec.ID, b.By, vec.ExpectFirstBlame.By)
					}
					if vec.ExpectFirstBlame.Via != nil {
						gotVia := ""
						if b.Via != nil {
							gotVia = *b.Via
						}
						if gotVia != *vec.ExpectFirstBlame.Via {
							t.Errorf("%s: first blame.via = %q, want %q", vec.ID, gotVia, *vec.ExpectFirstBlame.Via)
						}
					}
					if b.Status != vec.ExpectFirstBlame.Status {
						t.Errorf("%s: first blame.status = %q, want %q", vec.ID, b.Status, vec.ExpectFirstBlame.Status)
					}
					gotVB := ""
					if b.VerifiedBy != nil {
						gotVB = *b.VerifiedBy
					}
					wantVB := ""
					if vec.ExpectFirstBlame.VerifiedBy != nil {
						wantVB = *vec.ExpectFirstBlame.VerifiedBy
					}
					if gotVB != wantVB {
						t.Errorf("%s: first blame.verifiedBy = %q, want %q", vec.ID, gotVB, wantVB)
					}
				}
			}
			f1 := Format(doc)
			f2 := Format(Parse(f1))
			if f1 != f2 {
				t.Errorf("%s: Format is not idempotent\n--- f1 ---\n%s\n--- f2 ---\n%s", vec.ID, f1, f2)
			}
		} else if len(errs) == 0 {
			t.Errorf("%s: expected error(s) %v, got 0 errors", vec.ID, vec.ExpectErrors)
		}
	}
}

func TestWasmBackedHumanRefAndScope(t *testing.T) {
	if got := HumanRef("ISA.52.13-53.12"); got != "Isaiah 52:13–53:12" {
		t.Fatalf("HumanRef cross-chapter = %q, want %q", got, "Isaiah 52:13–53:12")
	}
	if got := HumanRef("WIS.1.1"); got != "Wisdom of Solomon 1:1" {
		t.Fatalf("HumanRef DC book = %q, want %q", got, "Wisdom of Solomon 1:1")
	}
	if !RefInScope("ISA.52.13-53.12", "ISA.53") {
		t.Fatalf("expected ISA.52.13-53.12 to be in scope ISA.53")
	}
	if got := NormalizeTag("  #Grace & Peace! "); got != "#grace-peace" {
		t.Fatalf("NormalizeTag = %q, want #grace-peace", got)
	}
	if got := NormalizeTag("2026"); got != "#t-2026" {
		t.Fatalf("NormalizeTag numeric = %q, want #t-2026", got)
	}
	if cat := BooksCatalog(); len(cat) != 85 {
		t.Fatalf("BooksCatalog len = %d, want 85", len(cat))
	}
	pr, ok := ParseRef("Isa 52:13-53:12")
	if !ok || pr.Canonical != "ISA.52.13-53.12" {
		t.Fatalf("ParseRef cross-chapter = %+v, ok=%v", pr, ok)
	}
	if verses := ExpandRef("ROM.8.1-3"); len(verses) != 3 || verses[2] != "ROM.8.3" {
		t.Fatalf("ExpandRef = %v", verses)
	}

	// Lossless comment preservation across VerifyArtifact and DeleteArtifact
	commented := "by human:dylan\n\n# Keep this personal margin comment\n@ROM.8.1\n  mark gold\n  note \"AI proposal\" [by ai:helper]\n"
	doc := Parse(commented)
	var aiID, markID string
	for _, a := range doc.Artifacts {
		if a.IsProposed() {
			aiID = a.ID
		} else if a.Kind == "mark" {
			markID = a.ID
		}
	}
	vDoc, ok := VerifyArtifact(doc, aiID, "human:dylan", "2026-12-18")
	if !ok || !strings.Contains(vDoc.Source(), "# Keep this personal margin comment") {
		t.Fatalf("VerifyArtifact must preserve comments, got:\n%s", vDoc.Source())
	}
	dDoc, ok := DeleteArtifact(vDoc, markID)
	if !ok || !strings.Contains(dDoc.Source(), "# Keep this personal margin comment") || dDoc.Summary().Marks != 0 {
		t.Fatalf("DeleteArtifact must preserve comments and delete mark, got:\n%s", dDoc.Source())
	}

	// Canonical word-boundary-first phrase matching via Rust WASM (UTF-8 byte spans)
	rom81 := "Therefore, there is now no condemnation for those who are in Christ Jesus."
	sp, ok := FindPhraseSpan(rom81, "no ")
	if !ok || rom81[sp.Start:sp.End] != "no" || sp.Start != 24 {
		t.Fatalf("FindPhraseSpan('no ') = %+v (ok=%v), want [24,26) 'no'", sp, ok)
	}
	smart := "God’s steadfast love—endures forever!"
	spSmart, ok := FindPhraseSpan(smart, "God's steadfast love-endures")
	if !ok || smart[spSmart.Start:spSmart.End] != "God’s steadfast love—endures" {
		t.Fatalf("FindPhraseSpan smart punctuation = %+v (ok=%v)", spSmart, ok)
	}
	allSpans := FindPhraseSpans("Now no one says no to nowhere.", "no", true)
	if len(allSpans) != 2 || allSpans[0].Start != 4 || allSpans[1].Start != 16 {
		t.Fatalf("FindPhraseSpans all = %+v, want 2 whole-word spans", allSpans)
	}

	// Single-source query guide & zero-match hints via Rust WASM
	qDoc := Parse(sampleLeaf)
	qPartialDate := EvaluateQuery(qDoc, "reads where date = 2026")
	if !qPartialDate.OK || qPartialDate.Count != 1 {
		t.Fatalf("partial year date query failed: %+v", qPartialDate)
	}
	qTrap := EvaluateQuery(qDoc, "notes where ref = ROM.8")
	if !qTrap.OK || qTrap.Count != 0 || qTrap.HintQuery != "notes where ref in ROM.8" {
		t.Fatalf("expected ref = ROM.8 zero-match hintQuery, got: %+v", qTrap)
	}
	qIncomplete := EvaluateQuery(qDoc, "marks where style = ")
	if qIncomplete.OK {
		t.Fatalf("expected incomplete query to fail, got: %+v", qIncomplete)
	}
	guide := GuideQuery("marks where style = ", qIncomplete.Error, "human:dylan")
	if len(guide.Chips) == 0 || guide.Chips[0].Query != "marks where style = gold" {
		t.Fatalf("expected mid-typing style guide chips, got: %+v", guide)
	}
}
