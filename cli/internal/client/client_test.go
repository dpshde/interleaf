package client

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/gorilla/websocket"
)

func TestClientV1LeafFullProtocol(t *testing.T) {
	var (
		mu         sync.Mutex
		rev        = 1
		source     = "title \"Test\"\nv11n eng\nby human:dylan\n\n@ROM.8.28\n  mark gold\n"
		pokeNotify = make(chan int, 4)
	)

	upgrader := websocket.Upgrader{Subprotocols: []string{"interleaf-poke-v1"}}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/leaf" {
			http.NotFound(w, r)
			return
		}
		if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			mu.Lock()
			cur := rev
			mu.Unlock()
			_ = conn.WriteJSON(map[string]int{"rev": cur})
			for n := range pokeNotify {
				if err := conn.WriteJSON(map[string]int{"rev": n}); err != nil {
					return
				}
			}
			return
		}

		if r.Header.Get("Authorization") != "Bearer sv2.test" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}

		mu.Lock()
		defer mu.Unlock()
		etag := `"` + string(rune('0'+rev)) + `"`

		switch r.Method {
		case http.MethodHead:
			w.Header().Set("ETag", etag)
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			if r.Header.Get("If-None-Match") == etag {
				w.Header().Set("ETag", etag)
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", etag)
			if q := r.URL.Query().Get("q"); q != "" {
				doc := leaf.Parse(source)
				res := leaf.EvaluateQuery(doc, q)
				_ = json.NewEncoder(w).Encode(res)
				return
			}
			accept := r.Header.Get("Accept")
			if strings.Contains(accept, "application/json") {
				doc := leaf.Parse(source)
				doc.Rev = rev
				_ = json.NewEncoder(w).Encode(doc)
				return
			}
			if strings.Contains(accept, "text/markdown") {
				_, _ = io.WriteString(w, leaf.ExportMarkdown(leaf.Parse(source), false))
				return
			}
			_, _ = io.WriteString(w, source)
		case http.MethodPatch:
			raw, _ := io.ReadAll(r.Body)
			baseDoc := leaf.Parse(source)
			fragDoc := leaf.Parse("by human:dylan\n\n" + string(raw))
			merged, added := leaf.UnionMerge(baseDoc, fragDoc)
			if added > 0 {
				rev++
				source = leaf.Format(merged)
			}
			newEtag := `"` + string(rune('0'+rev)) + `"`
			w.Header().Set("ETag", newEtag)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true, "rev": rev, "changed": added > 0, "added": added, "strategy": "union",
			})
		case http.MethodPut:
			if r.Header.Get("If-Match") != etag {
				w.Header().Set("ETag", etag)
				w.WriteHeader(http.StatusPreconditionFailed)
				_, _ = io.WriteString(w, source)
				return
			}
			raw, _ := io.ReadAll(r.Body)
			if strings.Contains(string(raw), "SHRINK_TEST") && r.Header.Get("X-Leaf-Allow-Shrink") != "true" {
				w.Header().Set("ETag", etag)
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "code": "SHRINK_GUARD", "error": "Blocked catastrophic shrink"})
				return
			}
			rev++
			source = string(raw)
			newEtag := `"` + string(rune('0'+rev)) + `"`
			w.Header().Set("ETag", newEtag)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true, "rev": rev, "changed": true, "merged": false, "strategy": "fast-forward",
			})
		}
	}))
	defer srv.Close()

	// Pre-warm the embedded wazero WASM engine before starting timed HTTP calls
	// so cold compilation under parallel CI load never trips Client.Timeout.
	_ = leaf.Parse(source)

	c := New(srv.URL, "sv2.test")
	ctx := context.Background()

	// 1. GET JSON + 304 Not Modified
	doc, etag, mod, err := c.GetDocument(ctx, "")
	if err != nil || !mod || etag != `"1"` || doc.Summary().Marks != 1 {
		t.Fatalf("unexpected GetDocument: doc=%+v etag=%s mod=%v err=%v", doc, etag, mod, err)
	}
	_, _, mod2, err := c.GetDocument(ctx, etag)
	if err != nil || mod2 {
		t.Fatalf("expected 304 Not Modified, got mod=%v err=%v", mod2, err)
	}

	// 2. PATCH additive merge
	pRes, err := c.Patch(ctx, "@GEN.1\n  read 2026-12-17\n", "idem-1")
	if err != nil || !pRes.Changed || pRes.Rev != 2 {
		t.Fatalf("unexpected Patch: %+v err=%v", pRes, err)
	}

	// 3. Query + Markdown negotiation
	qRes, _, _, err := c.Query(ctx, "reads where ref in GEN.1", "")
	if err != nil || qRes.Count != 1 {
		t.Fatalf("unexpected Query: %+v err=%v", qRes, err)
	}
	md, err := c.GetMarkdown(ctx, false)
	if err != nil || !strings.Contains(md, "Romans 8:28") {
		t.Fatalf("unexpected Markdown: %q err=%v", md, err)
	}

	// 4. PUT with stale If-Match -> 412, fresh If-Match -> 200, shrink guard -> 409 without allowShrink and 200 with allowShrink
	_, err = c.Put(ctx, source, `"1"`, "")
	if !errors.Is(err, ErrPreconditionFailed) {
		t.Fatalf("expected ErrPreconditionFailed, got %v", err)
	}
	putRes, err := c.Put(ctx, source+"\n@JHN.3.16\n  mark blue\n", `"2"`, "")
	if err != nil || putRes.Rev != 3 {
		t.Fatalf("unexpected Put: %+v err=%v", putRes, err)
	}
	if _, err := c.Put(ctx, "by human:dylan\n# SHRINK_TEST\n", `"3"`, ""); err == nil || !strings.Contains(err.Error(), "shrink") {
		t.Fatalf("expected 409 shrink guard error without allowShrink, got %v", err)
	}
	putForced, err := c.PutWithShrink(ctx, source+"\n# SHRINK_TEST\n", `"3"`, "", true)
	if err != nil || putForced.Rev != 4 {
		t.Fatalf("expected PutWithShrink(allowShrink=true) to succeed, got res=%+v err=%v", putForced, err)
	}

	// 5. WebSocket poke stream (`interleaf-poke-v1`)
	wsCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	gotPoke := make(chan int, 2)
	go c.WatchPokes(wsCtx, func(r int) { gotPoke <- r }, nil)

	select {
	case got := <-gotPoke:
		if got != 4 {
			t.Fatalf("expected initial poke rev 4, got %d", got)
		}
	case <-wsCtx.Done():
		t.Fatal("timed out waiting for initial poke")
	}
	pokeNotify <- 5
	select {
	case got := <-gotPoke:
		if got != 5 {
			t.Fatalf("expected updated poke rev 5, got %d", got)
		}
	case <-wsCtx.Done():
		t.Fatal("timed out waiting for live poke")
	}
	close(pokeNotify)
}
