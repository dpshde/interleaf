package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dpshde/interleaf/cli/internal/leaf"
)

func TestLocalStoreOfflineLifecycle(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "heirloom.leaf")
	s := NewLocalStore(p)
	ctx := context.Background()

	// Missing file opens cleanly as a starter document with zero error
	doc, _, err := s.Load(ctx)
	if err != nil {
		t.Fatalf("Load on new file failed: %v", err)
	}
	if doc.Summary().Marks != 0 {
		t.Fatalf("expected empty starter doc, got %+v", doc.Summary())
	}

	// Append fragment creates file atomically on disk
	doc, raw, err := s.AppendFragment(ctx, "@ROM.8.28\n  mark gold \"all things work together\"\n  note \"AI draft\" [by ai:helper]\n")
	if err != nil {
		t.Fatalf("AppendFragment failed: %v", err)
	}
	if doc.Summary().Marks != 1 || doc.Summary().Notes != 1 || doc.Summary().Proposed != 1 {
		t.Fatalf("unexpected summary after append: %+v\n%s", doc.Summary(), raw)
	}

	// Local query works 100% offline
	q, err := s.Query(ctx, "notes where by = ai:* and verified = none")
	if err != nil || q.Count != 1 {
		t.Fatalf("unexpected local query: %+v err=%v", q, err)
	}

	// Verify AI artifact and persist
	verified, ok := leaf.VerifyArtifact(doc, q.Items[0].ID, "human:dylan", "2026-12-17")
	if !ok {
		t.Fatal("VerifyArtifact returned false")
	}
	saved, savedRaw, err := s.SaveDocument(ctx, verified)
	if err != nil {
		t.Fatalf("SaveDocument failed: %v", err)
	}
	if saved.Summary().Proposed != 0 || !strings.Contains(savedRaw, "verified human:dylan 2026-12-17") {
		t.Fatalf("expected verified stamp persisted, got:\n%s", savedRaw)
	}

	// Unchanged Refresh reports changed=false
	_, _, changed, err := s.Refresh(ctx)
	if err != nil || changed {
		t.Fatalf("expected unchanged refresh, got changed=%v err=%v", changed, err)
	}
}
