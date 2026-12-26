package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/leaf"
)

func TestParseConnectTargetAndRedeemBrowserHandoff(t *testing.T) {
	t1 := parseConnectTarget("https://example.test/auth/handoff#h1_abcdefghijklmnopqrstuv", "https://fallback.test")
	if t1.kind != "handoff" || t1.origin != "https://example.test" || t1.token != "h1_abcdefghijklmnopqrstuv" {
		t.Fatalf("unexpected handoff URL parse: %+v", t1)
	}
	t2 := parseConnectTarget("h1_abcdefghijklmnopqrstuv", "https://example.test/")
	if t2.kind != "handoff" || t2.origin != "https://example.test" || t2.token != "h1_abcdefghijklmnopqrstuv" {
		t.Fatalf("unexpected bare handoff parse: %+v", t2)
	}
	t3 := parseConnectTarget("https://example.test/live/lf1.u_1234567890123456789012.abcdefghijklmnopqrstuvwxyz012345.leaf", "https://fallback.test")
	if t3.kind != "live" || t3.origin != "https://example.test" || !strings.HasPrefix(t3.token, "lf1.") {
		t.Fatalf("unexpected live URL parse: %+v", t3)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/auth/handoff/redeem" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		var req struct {
			Code string `json:"code"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Code != "h1_abcdefghijklmnopqrstuv" {
			http.Error(w, `{"error":"invalid"}`, http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token":  "sv2.u_test.tok",
			"refresh_token": "svr2.u_test.ref",
			"expires_in":    86400,
			"scope":         "read leaf:write",
			"user":          map[string]string{"id": "u_test", "name": "Dylan"},
		})
	}))
	defer srv.Close()

	res, err := client.RedeemBrowserHandoff(context.Background(), srv.URL, "h1_abcdefghijklmnopqrstuv")
	if err != nil || res.AccessToken != "sv2.u_test.tok" || res.User.Name != "Dylan" {
		t.Fatalf("RedeemBrowserHandoff failed: err=%v res=%+v", err, res)
	}
	if err := run([]string{"connect", "--help"}); err != nil {
		t.Fatalf("interleaf connect --help should succeed: %v", err)
	}
}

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
		case http.MethodHead:
			w.Header().Set("ETag", fmt.Sprintf(`"%d"`, remoteRev))
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			w.Header().Set("ETag", fmt.Sprintf(`"%d"`, remoteRev))
			_, _ = io.WriteString(w, remoteText)
		case http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			merged, added := leaf.UnionMerge(leaf.Parse(remoteText), leaf.Parse(string(body)))
			if added > 0 {
				remoteRev++
				remoteText = leaf.Format(merged)
			}
			w.Header().Set("ETag", fmt.Sprintf(`"%d"`, remoteRev))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "rev": remoteRev, "changed": added > 0, "added": added, "strategy": "union"})
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			if strings.Contains(string(body), "TINY_SHRINK") && r.Header.Get("X-Leaf-Allow-Shrink") != "true" {
				w.Header().Set("ETag", fmt.Sprintf(`"%d"`, remoteRev))
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "code": "SHRINK_GUARD", "error": "Blocked catastrophic shrink"})
				return
			}
			remoteRev++
			remoteText = string(body)
			w.Header().Set("ETag", fmt.Sprintf(`"%d"`, remoteRev))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "rev": remoteRev, "changed": true, "merged": false, "strategy": "fast-forward"})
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

	// 3. `push` without `--force` respects 409 shrink guard; `push --force` sends X-Leaf-Allow-Shrink: true
	shrinkPath := filepath.Join(dir, "shrink.leaf")
	if err := os.WriteFile(shrinkPath, []byte("by human:dylan\n# TINY_SHRINK\n@PSA.23.1\n  mark gold\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"--origin", srv.URL, "--token", "sv2.cli.test", "push", shrinkPath}); err == nil || !strings.Contains(err.Error(), "shrink") {
		t.Fatalf("expected push without --force to fail on shrink guard, got %v", err)
	}
	if err := run([]string{"--origin", srv.URL, "--token", "sv2.cli.test", "push", "--force", shrinkPath}); err != nil {
		t.Fatalf("push --force failed: %v", err)
	}
}

func TestCLIBatchCommands(t *testing.T) {
	dir := t.TempDir()
	studyA := filepath.Join(dir, "personal.leaf")
	studyB := filepath.Join(dir, "sermons.leaf")

	if err := os.WriteFile(studyA, []byte("by human:dylan\n@ROM.8.1\n  mark underline #saved #route-bible [date 2026-10-24]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(studyB, []byte("by human:dylan\n@GEN.1.1\n  note \"In the beginning.\" #creation\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 1. fmt --write sorts tags canonically
	if err := run([]string{"fmt", "--write", studyA}); err != nil {
		t.Fatalf("fmt --write failed: %v", err)
	}
	formattedA, _ := os.ReadFile(studyA)
	if !strings.Contains(string(formattedA), "mark underline #route-bible #saved [date 2026-10-24]") {
		t.Fatalf("expected sorted tags after fmt --write:\n%s", string(formattedA))
	}

	// 2. Directory check & multi-file query with group by file
	if err := run([]string{"check", dir}); err != nil {
		t.Fatalf("check dir failed: %v", err)
	}
	if err := run([]string{"query", dir, "artifacts group by file", "--count"}); err != nil {
		t.Fatalf("multi-file query failed: %v", err)
	}

	// 3. merge --tag-from-file --order canonical --out
	mergedPath := filepath.Join(dir, "merged.leaf")
	if err := run([]string{"merge", studyA, studyB, "--tag-from-file", "--order", "canonical", "--out", mergedPath}); err != nil {
		t.Fatalf("merge failed: %v", err)
	}
	mergedRaw, _ := os.ReadFile(mergedPath)
	if strings.Index(string(mergedRaw), "@GEN.1.1") > strings.Index(string(mergedRaw), "@ROM.8.1") {
		t.Fatalf("canonical merge should place @GEN.1.1 before @ROM.8.1:\n%s", string(mergedRaw))
	}
	if !strings.Contains(string(mergedRaw), "#personal") || !strings.Contains(string(mergedRaw), "#sermons") {
		t.Fatalf("expected --tag-from-file tags:\n%s", string(mergedRaw))
	}

	// 4. import Markdown note --into merged.leaf
	mdNote := filepath.Join(dir, "extra.md")
	if err := os.WriteFile(mdNote, []byte("# Notes\n\n## Psalm 23:1\nThe Lord is my shepherd.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"import", mdNote, "--tag", "#imported", "--into", mergedPath}); err != nil {
		t.Fatalf("import --into failed: %v", err)
	}
	afterImport, _ := os.ReadFile(mergedPath)
	if !strings.Contains(string(afterImport), "@PSA.23.1") || !strings.Contains(string(afterImport), "#imported") {
		t.Fatalf("expected imported @PSA.23.1 entry:\n%s", string(afterImport))
	}

	// 5. export markdown, html, csv, json, obsidian
	for _, tc := range []struct {
		fmtName string
		out     string
		needle  string
	}{
		{"markdown", filepath.Join(dir, "out.md"), "The Lord is my shepherd"},
		{"html", filepath.Join(dir, "out.html"), "<html"},
		{"csv", filepath.Join(dir, "out.csv"), "PSA.23.1"},
		{"json", filepath.Join(dir, "out.json"), `"artifacts"`},
	} {
		if err := run([]string{"export", mergedPath, "--format", tc.fmtName, "--out", tc.out}); err != nil {
			t.Fatalf("export %s failed: %v", tc.fmtName, err)
		}
		b, err := os.ReadFile(tc.out)
		if err != nil || !strings.Contains(string(b), tc.needle) {
			t.Fatalf("export %s missing %q (err=%v)", tc.fmtName, tc.needle, err)
		}
	}
	vaultDir := filepath.Join(dir, "vault")
	if err := run([]string{"export", mergedPath, "--format", "obsidian", "--out", vaultDir}); err != nil {
		t.Fatalf("export obsidian failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "Index.md")); err != nil {
		t.Fatalf("expected vault/Index.md: %v", err)
	}

	// 6. Two-way local Obsidian folder sync
	if err := os.WriteFile(filepath.Join(vaultDir, "Custom.md"), []byte("## John 3:16\nGod so loved the world.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"sync", mergedPath, vaultDir}); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	afterSync, _ := os.ReadFile(mergedPath)
	if !strings.Contains(string(afterSync), "@JHN.3.16") {
		t.Fatalf("sync should merge Custom.md @JHN.3.16 into merged.leaf:\n%s", string(afterSync))
	}

	// 7. Condition-based strict check: unknown [meta] (W004) warns on normal check, fails --strict, and survives fmt
	extPath := filepath.Join(dir, "future-ext.leaf")
	if err := os.WriteFile(extPath, []byte("v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-12-18, lemma G2631]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"check", extPath}); err != nil {
		t.Fatalf("ordinary check should allow forward-compatible W004 metadata: %v", err)
	}
	if err := run([]string{"check", "--strict", extPath}); err == nil {
		t.Fatalf("check --strict must fail on W004 unrecognized metadata")
	}
	if err := run([]string{"fmt", "--write", extPath}); err != nil {
		t.Fatalf("fmt --write failed on W004 metadata: %v", err)
	}
	extAfter, _ := os.ReadFile(extPath)
	if !strings.Contains(string(extAfter), "lemma G2631") {
		t.Fatalf("fmt must preserve forward-compatible W004 metadata losslessly:\n%s", string(extAfter))
	}

	// 7b. Fenced draft block (::: ... :::): warns W007, fails --strict, survives fmt, converts via `interleaf convert --write`
	draftPath := filepath.Join(dir, "draft-notes.leaf")
	draftSrc := "by human:dylan\n\n::: Prov 16:9 #sermon\nPlans are good, but God establishes our steps.\ncf. Rom 8:28\n:::\n"
	if err := os.WriteFile(draftPath, []byte(draftSrc), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"check", draftPath}); err != nil {
		t.Fatalf("ordinary check should allow closed W007 draft block: %v", err)
	}
	if err := run([]string{"check", "--strict", draftPath}); err == nil {
		t.Fatalf("check --strict must fail on unconverted W007 draft block")
	}
	if err := run([]string{"fmt", "--write", draftPath}); err != nil {
		t.Fatalf("fmt --write failed on W007 draft block: %v", err)
	}
	fmtDraft, _ := os.ReadFile(draftPath)
	if !strings.Contains(string(fmtDraft), "::: Prov 16:9 #sermon") {
		t.Fatalf("fmt must preserve closed draft fences verbatim:\n%s", string(fmtDraft))
	}
	if err := run([]string{"convert", "--write", draftPath}); err != nil {
		t.Fatalf("convert --write failed: %v", err)
	}
	convDraft, _ := os.ReadFile(draftPath)
	convStr := string(convDraft)
	if !strings.Contains(convStr, "@PRO.16.9") || !strings.Contains(convStr, "via tool:convert") || !strings.Contains(convStr, "xref -> ROM.8.28") {
		t.Fatalf("interleaf convert must ground draft fence into proposed @REF + xref:\n%s", convStr)
	}
	if err := run([]string{"check", "--strict", draftPath}); err != nil {
		t.Fatalf("converted file must pass strict check cleanly: %v\n%s", err, convStr)
	}

	// 7c. Offline SearchPackV3 parity + scoped `interleaf fmt --scope` and `interleaf convert --scope/--hint/--keep-note`
	searchResp := leaf.SearchScripture("paul pleads three times to remove the thorn", "BSB", 5, false)
	if !searchResp.OK || !searchResp.PackLoaded || len(searchResp.Results) == 0 || searchResp.Results[0].Ref != "2CO.12.8" {
		t.Fatalf("expected embedded SearchPackV3 to rank 2CO.12.8 #1 offline, got: %+v", searchResp)
	}

	scopedPath := filepath.Join(dir, "scoped.leaf")
	scopedSeed := "title \"Scoped CLI\"\nv11n eng\nby human:dylan\ndate 2026-12-18\n\n@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::\n\n@HAG.1.14\n  mark gold [by human:dylan, date 2026-12-18]\n  :::\n  reminds me of when paul pleads 3 times to God to remove the thorn.\n  :::\n@HAG.1.1\n  mark   blue   #b #a\n"
	if err := os.WriteFile(scopedPath, []byte(scopedSeed), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"fmt", "--write", "--order", "canonical", "--scope", "HAG.1", scopedPath}); err != nil {
		t.Fatalf("scoped fmt failed: %v", err)
	}
	afterScopedFmtBytes, _ := os.ReadFile(scopedPath)
	afterScopedFmt := string(afterScopedFmtBytes)
	if !strings.Contains(afterScopedFmt, "@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::") {
		t.Fatalf("scoped fmt must leave GEN.1.1 untouched byte-for-byte:\n%s", afterScopedFmt)
	}
	if !strings.Contains(afterScopedFmt, "@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold") {
		t.Fatalf("scoped fmt must format & order HAG.1:\n%s", afterScopedFmt)
	}

	if err := run([]string{"convert", "--write", "--scope", "HAG.1", "--keep-note", scopedPath}); err != nil {
		t.Fatalf("scoped convert failed: %v", err)
	}
	afterScopedConvBytes, _ := os.ReadFile(scopedPath)
	afterScopedConv := string(afterScopedConvBytes)
	if !strings.Contains(afterScopedConv, "@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::") {
		t.Fatalf("scoped convert must leave GEN.1.1 draft untouched byte-for-byte:\n%s", afterScopedConv)
	}
	noteIdx := strings.Index(afterScopedConv, "note: [via tool:convert")
	xrefIdx := strings.Index(afterScopedConv, "xref -> 2CO.12.8 [rel alludes, via tool:convert")
	if noteIdx < 0 || xrefIdx < 0 || noteIdx > xrefIdx {
		t.Fatalf("scoped convert with embedded SearchPackV3 must preserve paraphrase note right above 2CO.12.8 xref:\n%s", afterScopedConv)
	}

	// 8. Stamp & import PNG / PDF self-carrying .leaf containers
	tinyPNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
		0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
		0xae, 0x42, 0x60, 0x82,
	}
	tinyPDF := []byte("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n")
	rawPNGPath := filepath.Join(dir, "scan.png")
	rawPDFPath := filepath.Join(dir, "handout.pdf")
	if err := os.WriteFile(rawPNGPath, tinyPNG, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rawPDFPath, tinyPDF, 0o644); err != nil {
		t.Fatal(err)
	}
	containerLeafPath := filepath.Join(dir, "seed.leaf")
	if err := os.WriteFile(containerLeafPath, []byte("title \"Keepsake\"\nv11n eng\nby human:dylan\n\n@PHP.4.7\n  note:\n    Peace that transcends understanding.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Unstamped PNG/PDF import must fail cleanly instead of producing garbage
	if err := run([]string{"import", rawPDFPath}); err == nil {
		t.Fatalf("expected import of unstamped PDF to return an error")
	}
	// Stamp PNG (default sibling `-interleaf.png`) and PDF (explicit `--out` + `--name`)
	if err := run([]string{"stamp", rawPNGPath, containerLeafPath}); err != nil {
		t.Fatalf("stamp png failed: %v", err)
	}
	stampedPNGPath := filepath.Join(dir, "scan-interleaf.png")
	stampedPDFPath := filepath.Join(dir, "handout-stamped.pdf")
	if err := run([]string{"stamp", rawPDFPath, containerLeafPath, "--out", stampedPDFPath, "--name", "handout.leaf"}); err != nil {
		t.Fatalf("stamp pdf failed: %v", err)
	}
	// Import both back into a fresh study.leaf
	importedFromPNG := filepath.Join(dir, "from-png.leaf")
	if err := run([]string{"import", stampedPNGPath, "--into", importedFromPNG}); err != nil {
		t.Fatalf("import stamped png failed: %v", err)
	}
	fromPNGRaw, _ := os.ReadFile(importedFromPNG)
	if !strings.Contains(string(fromPNGRaw), "@PHP.4.7") || !strings.Contains(string(fromPNGRaw), "Peace that transcends") {
		t.Fatalf("expected stamped PNG .leaf content:\n%s", string(fromPNGRaw))
	}
	importedFromPDF := filepath.Join(dir, "from-pdf.leaf")
	if err := run([]string{"import", stampedPDFPath, "--into", importedFromPDF}); err != nil {
		t.Fatalf("import stamped pdf failed: %v", err)
	}
	fromPDFRaw, _ := os.ReadFile(importedFromPDF)
	if !strings.Contains(string(fromPDFRaw), "@PHP.4.7") || !strings.Contains(string(fromPDFRaw), "Peace that transcends") {
		t.Fatalf("expected stamped PDF .leaf content:\n%s", string(fromPDFRaw))
	}

	// 8b. Import Tier 3 Markdown treatise, DEFLATE-compressed EPUB, and Tier 4 unreferenced plain text
	mdTreatisePath := filepath.Join(dir, "sermon.md")
	mdTreatise := "# Grace in Trials\n\n## Endurance\nPaul writes that suffering produces endurance (Rom. 5:3-5), echoing James (Jas. 1.2-4).\n\nUncited pastoral paragraph skipped cleanly.\n"
	if err := os.WriteFile(mdTreatisePath, []byte(mdTreatise), 0o644); err != nil {
		t.Fatal(err)
	}
	mdTreatiseOut := filepath.Join(dir, "sermon.leaf")
	if err := run([]string{"import", mdTreatisePath, "--out", mdTreatiseOut}); err != nil {
		t.Fatalf("import treatise md failed: %v", err)
	}
	mdTreatiseLeaf, _ := os.ReadFile(mdTreatiseOut)
	if !strings.Contains(string(mdTreatiseLeaf), "@ROM.5.3-5") || !strings.Contains(string(mdTreatiseLeaf), "xref <-> JAS.1.2-4") || strings.Contains(string(mdTreatiseLeaf), "Uncited pastoral") {
		t.Fatalf("expected deduped Tier 3 Markdown treatise .leaf:\n%s", string(mdTreatiseLeaf))
	}

	var epubBuf bytes.Buffer
	zw := zip.NewWriter(&epubBuf)
	writeZipFile := func(name, body string, method uint16) {
		hdr := &zip.FileHeader{Name: name, Method: method}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	writeZipFile("mimetype", "application/epub+zip", zip.Store)
	writeZipFile("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`, zip.Deflate)
	writeZipFile("OEBPS/content.opf", `<?xml version="1.0"?><package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Life Together</dc:title><dc:creator>Dietrich Bonhoeffer</dc:creator></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`, zip.Deflate)
	writeZipFile("OEBPS/ch1.xhtml", `<html><body><h1><span class="num">I</span>Community</h1><p><span class="sc">behold, how</span> good it is (<a href="https://route.bible/psa.133.1">Ps. 133.1</a>) and gathered in <i>Christ</i> (<a href="https://route.bible/jhn.11.52">John 11.52</a>).</p></body></html>`, zip.Deflate)
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	epubPath := filepath.Join(dir, "life-together.epub")
	if err := os.WriteFile(epubPath, epubBuf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	epubOut := filepath.Join(dir, "life-together.leaf")
	if err := run([]string{"import", epubPath, "--out", epubOut}); err != nil {
		t.Fatalf("import epub failed: %v", err)
	}
	epubLeaf, _ := os.ReadFile(epubOut)
	if !strings.Contains(string(epubLeaf), `by source:"Dietrich Bonhoeffer"`) || !strings.Contains(string(epubLeaf), "@PSA.133.1") || !strings.Contains(string(epubLeaf), "xref <-> JHN.11.52") || !strings.Contains(string(epubLeaf), "*Christ*") {
		t.Fatalf("expected deduped EPUB .leaf:\n%s", string(epubLeaf))
	}

	rawNotePath := filepath.Join(dir, "rough.txt")
	if err := os.WriteFile(rawNotePath, []byte("For God so loved the world that he gave his one and only Son\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rawNoteOut := filepath.Join(dir, "rough.leaf")
	if err := run([]string{"import", rawNotePath, "--out", rawNoteOut}); err != nil {
		t.Fatalf("import raw unreferenced txt failed: %v", err)
	}
	rawNoteLeaf, _ := os.ReadFile(rawNoteOut)
	if !strings.Contains(string(rawNoteLeaf), "@JHN.3.16") || !strings.Contains(string(rawNoteLeaf), "via tool:convert") {
		t.Fatalf("expected Tier 4 offline convert fallback on unreferenced txt:\n%s", string(rawNoteLeaf))
	}

	// 9. Pretty single-document reading preview (`interleaf read --pretty`)
	if err := run([]string{"read", "--pretty", "--no-color", "--width", "76", scopedPath}); err != nil {
		t.Fatalf("read --pretty failed: %v", err)
	}

	// 10. 50-year archive benchmark (20,000 annotations)
	if err := run([]string{"bench"}); err != nil {
		t.Fatalf("bench failed: %v", err)
	}
}
