package pretty

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dpshde/interleaf/cli/leaf"
)

func TestRenderRomans8PlainAndColor(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "examples", "romans-8-study.leaf"))
	if err != nil {
		t.Fatalf("read example: %v", err)
	}
	doc := leaf.Parse(string(raw))

	plain := Render(doc, Options{Width: 78, Theme: "ink", Color: false})
	if strings.Contains(plain, "\x1b[") {
		t.Fatalf("expected no ANSI escapes when Color=false, got:\n%s", plain)
	}

	// Header strips `human:` prefix per DESIGN.md §1, expands BSB text for verse
	// ranges, does NOT dump whole books/chapters, and distinguishes AI provenance.
	// Normalize whitespace for wrapped text assertions while checking no marker leaks.
	flat := strings.Join(strings.Fields(plain), " ")
	for _, want := range []string{
		"Romans 8 — Life in the Spirit",
		"dylan · 2026-12-15",
		"Romans 8:1",
		"no condemnation",
		"There is now no condemnation",
		"law of the Spirit of life",
		"proposed · ai:gemini-4-neon",
		"verified dylan · ai:claude-sonnet-4",
		"Romans 5:16",
		"Chains",
		"Seed of the Woman",
		"Rules",
		"Spirit (G4151) in Romans 8",
	} {
		if !strings.Contains(strings.ToLower(flat), strings.ToLower(want)) {
			t.Errorf("expected plain pretty render to contain %q\n--- output ---\n%s", want, plain)
		}
	}
	if strings.Contains(plain, "[[") || strings.Contains(plain, "]]") {
		t.Errorf("wikilinks should expand cleanly:\n%s", plain)
	}
	if strings.Contains(plain, "human:dylan") {
		t.Errorf("rendered UI should not expose raw `human:` prefix:\n%s", plain)
	}

	// Colored mode emits ANSI truecolor escapes (safe for `less -R` piping)
	colored := Render(doc, Options{Width: 78, Theme: "ink", Color: true})
	if !strings.Contains(colored, "\x1b[") {
		t.Fatalf("expected ANSI escapes when Color=true")
	}

	paper := Render(doc, Options{Width: 78, Theme: "paper", Color: true})
	if !strings.Contains(paper, "\x1b[") {
		t.Fatalf("expected ANSI escapes for paper theme")
	}
}
