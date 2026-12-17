package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/dpshde/interleaf/cli/internal/leaf"
)

func TestCLILocalOfflineAndRemotePullPush(t *testing.T) {
	dir := t.TempDir()
	localPath := filepath.Join(dir, "local.leaf")

	// 1. Offline local commands — zero account or network required
	if err := run([]string{"-f", localPath, "mark", "ROM.8.28", "gold", "all things work together", "--tag", "#providence"}); err != nil {
		t.Fatalf("mark failed: %v", err)
	}
	if err := run([]string{"-f", localPath, "note", "ROM.8.28", "AI draft note", "--by", "ai:helper"}); err != nil {
		t.Fatalf("note failed: %v", err)
	}
	if err := run([]string{"-f", localPath, "log", "GEN.1", "--plan", "Bible in a Year"}); err != nil {
		t.Fatalf("log failed: %v", err)
	}
	if err := run([]string{"-f", localPath, "xref", "ROM.8.28", "GEN.50.20", "--rel", "parallel"}); err != nil {
		t.Fatalf("xref failed: %v", err)
	}
	if err := run([]string{"-f", localPath, "verify", "ROM.8.28"}); err != nil {
		t.Fatalf("verify failed: %v", err)
	}
	if err := run([]string{"-f", localPath, "check"}); err != nil {
		t.Fatalf("check failed: %v", err)
	}

	rawBytes, err := os.ReadFile(localPath)
	if err != nil {
		t.Fatal(err)
	}
	raw := string(rawBytes)
	if !strings.Contains(raw, "@ROM.8.28") || !strings.Contains(raw, "verified human:reader") || !strings.Contains(raw, "by ai:helper") {
		t.Fatalf("unexpected local .leaf contents:\n%s", raw)
	}

	// 2. Remote `/v1/leaf` server: push --patch + pull
	var (
		mu         sync.Mutex
		remoteRev  = 1
		remoteText = "title \"Cloud\"\nv11n eng\nby human:dylan\n\n@PSA.23.1\n  mark green\n"
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/leaf" || r.Header.Get("Authorization") != "Bearer sv2.cli.test" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodGet:
			w.Header().Set("ETag", `"2"`)
			_, _ = io.WriteString(w, remoteText)
		case http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			merged, added := leaf.UnionMerge(leaf.Parse(remoteText), leaf.Parse(string(body)))
			if added > 0 {
				remoteRev++
				remoteText = leaf.Format(merged)
			}
			w.Header().Set("ETag", `"2"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "rev": remoteRev, "changed": added > 0, "added": added, "strategy": "union"})
		}
	}))
	defer srv.Close()

	if err := run([]string{"--origin", srv.URL, "--token", "sv2.cli.test", "push", "--patch", localPath}); err != nil {
		t.Fatalf("push --patch failed: %v", err)
	}
	pulledPath := filepath.Join(dir, "pulled.leaf")
	if err := run([]string{"--origin", srv.URL, "--token", "sv2.cli.test", "pull", pulledPath}); err != nil {
		t.Fatalf("pull failed: %v", err)
	}
	pulledBytes, err := os.ReadFile(pulledPath)
	if err != nil {
		t.Fatal(err)
	}
	pulled := string(pulledBytes)
	if !strings.Contains(pulled, "@PSA.23.1") || !strings.Contains(pulled, "@ROM.8.28") || !strings.Contains(pulled, "@GEN.1") {
		t.Fatalf("expected merged remote + local artifacts in pulled.leaf:\n%s", pulled)
	}
}
