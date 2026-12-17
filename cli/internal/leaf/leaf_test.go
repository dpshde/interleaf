package leaf

import (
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
	if deref(merged.Header.Title) != "Heirloom Study" {
		t.Fatalf("header title lost: %q", deref(merged.Header.Title))
	}
	if merged.Summary().Marks != 2 {
		t.Fatalf("expected 2 marks after merge, got %d", merged.Summary().Marks)
	}
}

func TestEvaluateQueryAndMarkdown(t *testing.T) {
	doc := Parse(sampleLeaf)

	q1 := EvaluateQuery(doc, "notes where ref in ROM.8 and status = proposed")
	if !q1.OK || q1.Count != 1 || q1.Items[0].Blame.By != "ai:study-agent" {
		t.Fatalf("unexpected query result: %+v", q1)
	}

	q2 := EvaluateQuery(doc, "marks where tag = #providence")
	if !q2.OK || q2.Count != 1 || q2.Items[0].Ref != "ROM.8.28" {
		t.Fatalf("unexpected marks query: %+v", q2)
	}

	q3 := EvaluateQuery(doc, `reads where plan ~ "Bible"`)
	if !q3.OK || q3.Count != 1 || q3.Items[0].Ref != "GEN.1" {
		t.Fatalf("unexpected reads query: %+v", q3)
	}

	md := ExportMarkdown(doc, true)
	if !strings.Contains(md, "[[ROM.8.28|Romans 8:28]]") || !strings.Contains(md, "proposed by ai:study-agent") {
		t.Fatalf("unexpected markdown export:\n%s", md)
	}
}
