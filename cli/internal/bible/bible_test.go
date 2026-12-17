package bible

import "testing"

func TestEmbeddedBSBCorpusAndParser(t *testing.T) {
	ch := GetChapter("ROM", 8)
	if ch == nil {
		t.Fatal("expected Romans 8 in embedded BSB corpus")
	}
	if len(ch.Verses) != 39 {
		t.Fatalf("expected 39 verses in Romans 8, got %d", len(ch.Verses))
	}
	if len(ch.Blocks) == 0 || ch.Blocks[0].Kind != "heading" || ch.Blocks[0].Heading != "Walking by the Spirit" {
		t.Fatalf("expected heading block 'Walking by the Spirit', got %+v", ch.Blocks)
	}

	v1, ok := GetVerse("ROM.8.1")
	if !ok || v1.Num != 1 {
		t.Fatalf("expected ROM.8.1, got %+v", v1)
	}

	cases := []struct {
		in   string
		want string
	}{
		{"rom 8", "ROM.8"},
		{"Romans 8:1-2", "ROM.8.1-2"},
		{"@JHN.3.16", "JHN.3.16"},
		{"1 cor 13:4-7", "1CO.13.4-7"},
		{"psalm 23", "PSA.23"},
		{"ISA.52.13-53.12", "ISA.52.13"},
		{"song of solomon 2:1", "SNG.2.1"},
	}
	for _, tc := range cases {
		got, ok := ParsePassage(tc.in)
		if !ok {
			t.Fatalf("ParsePassage(%q) failed", tc.in)
		}
		if got.CanonicalRef() != tc.want {
			t.Fatalf("ParsePassage(%q) = %s, want %s", tc.in, got.CanonicalRef(), tc.want)
		}
	}

	hits := SearchVerses("no condemnation", 5)
	if len(hits) == 0 || hits[0].Ref != "ROM.8.1" {
		t.Fatalf("expected ROM.8.1 first for 'no condemnation', got %+v", hits)
	}

	b, c := StepChapter("ROM", 16, 1)
	if b != "1CO" || c != 1 {
		t.Fatalf("expected ROM 16 + 1 -> 1CO 1, got %s %d", b, c)
	}
	b, c = StepChapter("1CO", 1, -1)
	if b != "ROM" || c != 16 {
		t.Fatalf("expected 1CO 1 - 1 -> ROM 16, got %s %d", b, c)
	}

	// Verify LookupPassage pulls text across single verses, ranges, chapters, and cross-chapter spans
	p1, ok := LookupPassage("Romans 8:28-30")
	if !ok || p1.CanonicalRef != "ROM.8.28-30" || len(p1.Verses) != 3 {
		t.Fatalf("LookupPassage('Romans 8:28-30') = %+v, ok=%v", p1, ok)
	}
	p2, ok := LookupPassage("Isaiah 52:13-53:12")
	if !ok || p2.CanonicalRef != "ISA.52.13-53.12" || len(p2.Verses) != 15 {
		t.Fatalf("LookupPassage('Isaiah 52:13-53:12') = %+v (len=%d), ok=%v", p2.CanonicalRef, len(p2.Verses), ok)
	}
	p3, ok := LookupPassage("psalm 23")
	if !ok || p3.CanonicalRef != "PSA.23" || len(p3.Verses) != 6 {
		t.Fatalf("LookupPassage('psalm 23') = %+v, ok=%v", p3, ok)
	}
}
