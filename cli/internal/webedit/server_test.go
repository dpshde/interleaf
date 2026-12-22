package webedit

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dpshde/interleaf/cli/internal/store"
)

func TestWebEditHTTPFlow(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "study.leaf")
	seed := "title \"Romans 8\"\nv11n eng\nby human:dylan\ndate 2026-12-21\n\n@ROM.8.28\n  mark gold \"all things\" #providence\n  note \"Draft note\" [by ai:gemini-4-neon]\n"
	if err := os.WriteFile(path, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	st := store.NewLocalStore(path)
	tok := "test-token-123"
	srv := httptest.NewServer(Handler(st, tok, false))
	defer srv.Close()

	// 1. Unauthorized requests are rejected
	resp, err := http.Get(srv.URL + "/api/doc")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// 2. GET / returns HTML with token
	resp, err = http.Get(srv.URL + "/?t=" + tok)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /, got %d", resp.StatusCode)
	}

	// 3. GET /api/doc returns parsed doc + expanded BSB passage + labels
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/doc", nil)
	req.Header.Set("X-Interleaf-Token", tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var loaded docPayload
	if err := json.NewDecoder(resp.Body).Decode(&loaded); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if loaded.Label != "study.leaf" || loaded.Labels["ROM.8.28"] == "" {
		t.Fatalf("unexpected doc payload: %+v", loaded)
	}
	if p, ok := loaded.Passages["ROM.8.28"]; !ok || len(p.Verses) != 1 {
		t.Fatalf("expected expanded BSB verse for ROM.8.28, got %+v", loaded.Passages)
	}

	// 4. POST /api/verify stamps human verification on the AI note
	var aiNoteID string
	for _, a := range loaded.Doc.VisibleArtifacts() {
		if a.Kind == "note" && a.IsProposed() {
			aiNoteID = a.ID
		}
	}
	if aiNoteID == "" {
		t.Fatal("expected proposed AI note artifact ID")
	}
	body, _ := json.Marshal(map[string]string{"raw": loaded.Raw, "id": aiNoteID})
	req, _ = http.NewRequest(http.MethodPost, srv.URL+"/api/verify", bytes.NewReader(body))
	req.Header.Set("X-Interleaf-Token", tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var verified docPayload
	if err := json.NewDecoder(resp.Body).Decode(&verified); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if !strings.Contains(verified.Raw, "verified human:dylan") {
		t.Fatalf("expected verified stamp in updated raw:\n%s", verified.Raw)
	}

	// 5. POST /api/save persists to disk
	saveBody, _ := json.Marshal(map[string]string{"raw": verified.Raw})
	req, _ = http.NewRequest(http.MethodPost, srv.URL+"/api/save", bytes.NewReader(saveBody))
	req.Header.Set("X-Interleaf-Token", tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /api/save, got %d", resp.StatusCode)
	}
	onDisk, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(onDisk), "verified human:dylan") {
		t.Fatalf("expected saved file on disk to contain verification:\n%s", string(onDisk))
	}
}
