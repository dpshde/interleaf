package store

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/leaf"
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

	// PatchFragment persists cleanly in a single atomic write
	if err := s.PatchFragment(ctx, "@JHN.3.16\n  note \"Quick CLI note\"\n"); err != nil {
		t.Fatalf("PatchFragment failed: %v", err)
	}
	reloaded, _, err := s.Load(ctx)
	if err != nil {
		t.Fatalf("Load after PatchFragment failed: %v", err)
	}
	if reloaded.Summary().Notes != 2 {
		t.Fatalf("expected 2 notes after PatchFragment, got %+v", reloaded.Summary())
	}
}

func TestRemoteStorePatchAndAppendSingleRTT(t *testing.T) {
	var methods []string
	var accepts []string
	rev := 1

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		methods = append(methods, r.Method)
		accepts = append(accepts, r.Header.Get("Accept"))
		if r.Method != http.MethodPatch || r.URL.Path != "/v1/leaf" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		_, _ = io.ReadAll(r.Body)
		rev++
		w.Header().Set("ETag", `"`+string(rune('0'+rev))+`"`)
		if strings.Contains(r.Header.Get("Accept"), "text/plain") {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("by human:dylan\n\n@JHN.3.16\n  note \"One RTT note\"\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"rev":2,"changed":true,"added":1,"strategy":"union-merge"}`))
	}))
	defer srv.Close()

	rs := NewRemoteStore(client.New(srv.URL, "tok_test"))
	ctx := context.Background()

	// PatchFragment must complete in exactly 1 PATCH RTT with no GET
	if err := rs.PatchFragment(ctx, "@JHN.3.16\n  note \"One RTT note\"\n"); err != nil {
		t.Fatalf("RemoteStore.PatchFragment failed: %v", err)
	}
	if len(methods) != 1 || methods[0] != http.MethodPatch {
		t.Fatalf("expected exactly 1 PATCH request, got %v", methods)
	}
	if rs.Info().Rev != 2 || rs.Info().ETag != `"2"` {
		t.Fatalf("unexpected store info after PatchFragment: %+v", rs.Info())
	}

	// AppendFragment must complete in exactly 1 PATCH (Accept: text/plain) RTT with no follow-up GET
	doc, raw, err := rs.AppendFragment(ctx, "@JHN.3.16\n  note \"One RTT note\"\n")
	if err != nil {
		t.Fatalf("RemoteStore.AppendFragment failed: %v", err)
	}
	if len(methods) != 2 || methods[1] != http.MethodPatch || !strings.Contains(accepts[1], "text/plain") {
		t.Fatalf("expected 1 text/plain PATCH request for AppendFragment, got methods=%v accepts=%v", methods, accepts)
	}
	if doc.Summary().Notes != 1 || doc.Rev != 3 || !strings.Contains(raw, "One RTT note") {
		t.Fatalf("unexpected doc/raw from AppendFragment: summary=%+v rev=%d raw=%q", doc.Summary(), doc.Rev, raw)
	}
}

func TestRemoteStoreLoadVerbatimAndSafeMergeOn412(t *testing.T) {
	baseText := "title \"Personal\"\nv11n eng\nby human:dylan\n\n# Personal study comment\n@ROM.8.1\n  note \"Initial note\"\n"
	remoteText := "title \"Personal\"\nv11n eng\nby human:dylan\n\n# Personal study comment\n@ROM.8.1\n  note \"Initial note\"\n\n@JHN.3.16\n  mark gold \"so loved\"\n"
	localEdit := baseText + "\n@PSA.23.1\n  note \"The LORD is my shepherd\"\n"

	var serverRaw string = baseText
	serverRev := 1
	putCount := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/leaf" {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		if r.Method == http.MethodGet {
			if !strings.Contains(r.Header.Get("Accept"), "text/plain") {
				t.Errorf("expected RemoteStore.Load to request verbatim text/plain, got Accept=%q", r.Header.Get("Accept"))
			}
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("ETag", `"`+string(rune('0'+serverRev))+`"`)
			_, _ = w.Write([]byte(serverRaw))
			return
		}
		if r.Method == http.MethodPut {
			putCount++
			body, _ := io.ReadAll(r.Body)
			ifMatch := r.Header.Get("If-Match")
			if ifMatch != `"`+string(rune('0'+serverRev))+`"` {
				w.WriteHeader(http.StatusPreconditionFailed)
				_, _ = w.Write([]byte(serverRaw))
				return
			}
			serverRaw = string(body)
			serverRev++
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("ETag", `"`+string(rune('0'+serverRev))+`"`)
			_, _ = w.Write([]byte(`{"ok":true,"rev":3,"changed":true,"merged":false}`))
			return
		}
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}))
	defer srv.Close()

	rs := NewRemoteStore(client.New(srv.URL, "tok_test"))
	ctx := context.Background()

	// 1. Load must preserve comments & verbatim source byte-for-byte
	doc, raw, err := rs.Load(ctx)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if raw != baseText || doc.Source() != baseText {
		t.Fatalf("Load altered verbatim text:\nwant:\n%s\ngot:\n%s", baseText, raw)
	}

	// 2. SaveRaw must refuse syntax-corrupted text BEFORE hitting network
	if _, _, err := rs.SaveRaw(ctx, "[<65;61;20Mtitle \"Personal\"\n"); err == nil {
		t.Fatalf("expected SaveRaw to reject syntax error before network PUT")
	}
	if putCount != 0 {
		t.Fatalf("expected 0 PUT requests on syntax error, got %d", putCount)
	}

	// 3. Simulate concurrent remote edit on Web/iOS moving server to rev 2
	serverRaw = remoteText
	serverRev = 2

	// SaveRaw must hit 412, run single-source Rust 3-way merge, and preserve BOTH edits!
	_, mergedRaw, err := rs.SaveRaw(ctx, localEdit)
	if err != nil {
		t.Fatalf("SaveRaw 412 3-way merge failed: %v", err)
	}
	if putCount != 2 {
		t.Fatalf("expected 2 PUT attempts (412 + merged retry), got %d", putCount)
	}
	if !strings.Contains(mergedRaw, "so loved") || !strings.Contains(mergedRaw, "The LORD is my shepherd") {
		t.Fatalf("expected 3-way merge to preserve both remote and local edits, got:\n%s", mergedRaw)
	}
	if !strings.Contains(serverRaw, "so loved") || !strings.Contains(serverRaw, "The LORD is my shepherd") {
		t.Fatalf("server did not receive merged document:\n%s", serverRaw)
	}
}

func TestLiveSpaceStoreETagPollingAndRefresh(t *testing.T) {
	var mu sync.Mutex
	curBody := "title \"Shared Space\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"Initial\"\n"
	curEtag := `"lf-1111"`
	hits304 := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		body := curBody
		etag := curEtag
		if r.Header.Get("If-None-Match") == etag {
			hits304++
			mu.Unlock()
			w.Header().Set("ETag", etag)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("ETag", etag)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()

	ls := NewLiveSpaceStore(srv.URL, "lf1.u_test.secret", "Shared Space", curBody, curEtag)
	ls.pollInterval = 20 * time.Millisecond

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	changedCh := make(chan struct{}, 2)
	go ls.Watch(ctx, func() {
		select {
		case changedCh <- struct{}{}:
		default:
		}
	}, nil)

	// Wait for at least one 304 no-op poll
	time.Sleep(55 * time.Millisecond)

	// Publish a live update to the shared Space
	mu.Lock()
	curBody = "title \"Shared Space\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"Initial\"\n\n@JHN.3.16\n  note \"Live shared update\"\n"
	curEtag = `"lf-2222"`
	mu.Unlock()

	select {
	case <-changedCh:
	case <-time.After(1 * time.Second):
		t.Fatal("LiveSpaceStore.Watch did not detect live update")
	}

	doc, raw, changed, err := ls.Refresh(ctx)
	if err != nil || !changed {
		t.Fatalf("expected changed=true on Refresh after Watch, got changed=%v err=%v", changed, err)
	}
	if !strings.Contains(raw, "Live shared update") || doc.Summary().Notes != 2 {
		t.Fatalf("unexpected refreshed Live Space doc: summary=%+v raw=%q", doc.Summary(), raw)
	}
	mu.Lock()
	got304 := hits304
	mu.Unlock()
	if got304 == 0 {
		t.Fatalf("expected ETag 304 conditional polling before change")
	}
}
