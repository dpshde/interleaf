package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dpshde/interleaf/cli/internal/store"
)

func TestStdioMCPOfflineLocalFile(t *testing.T) {
	dir := t.TempDir()
	leafPath := filepath.Join(dir, "study.leaf")
	seed := "title \"Offline MCP\"\nv11n eng\nby human:dylan\n\n@ROM.8.28\n  mark gold \"all things work together\"\n"
	if err := os.WriteFile(leafPath, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"leaf_propose","arguments":{"ref":"ROM.8.28","kind":"note","text":"Echoes Gen 50:20.","actor":"ai:claude","tags":["providence"]}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"leaf_propose","arguments":{"ref":"ROM.8.28","kind":"note","text":"Forged","actor":"human:dylan"}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"leaf_query","arguments":{"query":"notes where by = ai:* and verified = none"}}}`,
		`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"leaf_read","arguments":{"ref":"ROM.8"}}}`,
		`{"jsonrpc":"2.0","id":7,"method":"resources/read","params":{"uri":"leaf://me/study.leaf"}}`,
	}, "\n") + "\n"

	var out bytes.Buffer
	srv := NewServer(store.NewLocalStore(leafPath))
	if err := srv.ServeStdio(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("ServeStdio failed: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 7 {
		t.Fatalf("expected 7 JSON-RPC responses (notification omitted), got %d:\n%s", len(lines), out.String())
	}

	// Verify forged human proposal returned isError: true
	var resp4 struct {
		Result struct {
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[3]), &resp4); err != nil || !resp4.Result.IsError {
		t.Fatalf("expected forged human leaf_propose to fail with isError=true, got: %s", lines[3])
	}

	// Verify query saw the AI proposal, scoped leaf_read returned both ROM.8 artifacts without error, and resource includes it
	if !strings.Contains(lines[4], "ai:claude") || strings.Contains(lines[5], `"isError":true`) || !strings.Contains(lines[5], "ROM.8.28") || !strings.Contains(lines[6], "Echoes Gen 50:20.") {
		t.Fatalf("expected AI proposal in query, scoped read, and resource:\nq=%s\nscoped=%s\nr=%s", lines[4], lines[5], lines[6])
	}
}
