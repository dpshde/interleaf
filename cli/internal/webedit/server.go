// Package webedit serves a lightweight, loopback-only local `.leaf` web editor
// (Raw syntax-highlighted textarea + Pretty expanded-BSB reading view) backed
// by Interleaf's single-source Rust WASM engine and offline BSB corpus.
// On macOS inside Rex with `leaf-reader` installed, it opens natively inside
// the Rex pane via `leaf browser --overlay`.
package webedit

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/dpshde/interleaf/cli/internal/bible"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
)

//go:embed index.html
var indexHTML []byte

const maxExpandVerses = 24

var wikilinkRe = regexp.MustCompile(`\[\[([A-Za-z0-9._:-]+)\]\]`)

// Options configures the local `.leaf` web editor server and launcher.
type Options struct {
	StartPretty bool
	NoOpen      bool   // Print URL and serve without launching a browser/overlay
	Addr        string // Optional bind address (defaults to 127.0.0.1:0)
}

type passagePayload struct {
	Translation string        `json:"translation"`
	StartChapter int          `json:"startChapter"`
	EndChapter   int          `json:"endChapter"`
	Verses       []bible.Verse `json:"verses"`
	ExtraVerses  int          `json:"extraVerses,omitempty"`
}

type docPayload struct {
	Label       string                    `json:"label"`
	Raw         string                    `json:"raw"`
	StartPretty bool                      `json:"startPretty,omitempty"`
	Doc         *leaf.Document            `json:"doc"`
	Labels      map[string]string         `json:"labels"`
	Passages    map[string]passagePayload `json:"passages"`
}

// Handler builds the authenticated loopback HTTP handler for `st`.
func Handler(st store.Store, token string, startPretty bool) http.Handler {
	label := "study.leaf"
	if st != nil {
		info := st.Info()
		if info.Target != "" {
			label = filepath.Base(info.Target)
		} else if info.Label != "" {
			label = info.Label
		}
	}

	authOK := func(r *http.Request) bool {
		got := r.Header.Get("X-Interleaf-Token")
		if got == "" {
			got = r.URL.Query().Get("t")
		}
		return subtle.ConstantTimeCompare([]byte(got), []byte(token)) == 1
	}

	writeJSON := func(w http.ResponseWriter, code int, v any) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(v)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		if !authOK(r) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(indexHTML)
	})

	mux.HandleFunc("/api/doc", func(w http.ResponseWriter, r *http.Request) {
		if !authOK(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		doc, raw, err := st.Load(ctx)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		p := buildPayload(label, raw, doc, startPretty)
		writeJSON(w, http.StatusOK, p)
	})

	mux.HandleFunc("/api/preview", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		if !authOK(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		var req struct {
			Raw string `json:"raw"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		doc := leaf.Parse(req.Raw)
		writeJSON(w, http.StatusOK, buildPayload(label, req.Raw, doc, false))
	})

	mux.HandleFunc("/api/format", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		if !authOK(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		var req struct {
			Raw string `json:"raw"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		formatted := leaf.FormatSource(req.Raw)
		writeJSON(w, http.StatusOK, map[string]string{"raw": formatted})
	})

	mux.HandleFunc("/api/save", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		if !authOK(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		var req struct {
			Raw string `json:"raw"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		doc, _, err := st.SaveRaw(ctx, req.Raw)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, buildPayload(label, req.Raw, doc, false))
	})

	mux.HandleFunc("/api/verify", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		if !authOK(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		var req struct {
			Raw string `json:"raw"`
			ID  string `json:"id"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		doc := leaf.Parse(req.Raw)
		actor := "human:reader"
		if doc.Header.By != nil && strings.HasPrefix(*doc.Header.By, "human:") {
			actor = *doc.Header.By
		}
		today := time.Now().Format("2006-01-02")
		updated, ok := leaf.VerifyArtifact(doc, req.ID, actor, today)
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact could not be verified"})
			return
		}
		outRaw := leaf.Format(updated)
		writeJSON(w, http.StatusOK, buildPayload(label, outRaw, updated, false))
	})

	return mux
}

func buildPayload(label, raw string, doc *leaf.Document, startPretty bool) docPayload {
	labels := map[string]string{}
	passages := map[string]passagePayload{}

	addLabel := func(ref string) {
		if ref == "" {
			return
		}
		if _, ok := labels[ref]; !ok {
			if h := leaf.HumanRef(ref); h != "" {
				labels[ref] = h
			} else {
				labels[ref] = ref
			}
		}
	}

	if doc != nil {
		for _, a := range doc.VisibleArtifacts() {
			ref := a.PrimaryRef()
			addLabel(ref)
			if a.Kind == "xref" {
				addLabel(a.To)
			}
			if a.Kind == "note" {
				for _, m := range wikilinkRe.FindAllStringSubmatch(a.Text, -1) {
					if len(m) >= 2 {
						addLabel(m[1])
					}
				}
			}
			if _, seen := passages[ref]; !seen {
				if parsed, ok := leaf.ParseRef(ref); ok && parsed.VerseStart != nil {
					if pulled, found := bible.LookupPassage(ref); found && len(pulled.Verses) > 0 {
						verses := pulled.Verses
						extra := 0
						if len(verses) > maxExpandVerses {
							extra = len(verses) - maxExpandVerses
							verses = verses[:maxExpandVerses]
						}
						passages[ref] = passagePayload{
							Translation:  pulled.Translation,
							StartChapter: pulled.StartChapter,
							EndChapter:   pulled.EndChapter,
							Verses:       verses,
							ExtraVerses:  extra,
						}
					}
				}
			}
		}
		for _, ch := range doc.Chains {
			for _, r := range ch.Refs {
				addLabel(r)
			}
		}
	}

	return docPayload{
		Label:       label,
		Raw:         raw,
		StartPretty: startPretty,
		Doc:         doc,
		Labels:      labels,
		Passages:    passages,
	}
}

func randomToken() (string, error) {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

// HasOverlayBrowser reports whether `leaf-reader` (supporting `leaf browser --overlay`)
// is available on macOS.
func HasOverlayBrowser() bool {
	return findLeafReader() != ""
}

// findLeafReader returns the path to `leaf-reader` (which supports `leaf browser --overlay`)
// if installed on macOS, verifying it is not a legacy Interleaf `leaf` binary.
func findLeafReader() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	p, err := exec.LookPath("leaf")
	if err != nil {
		home, _ := os.UserHomeDir()
		for _, cand := range []string{
			filepath.Join(home, ".cargo", "bin", "leaf"),
			filepath.Join(home, ".local", "bin", "leaf"),
			"/opt/homebrew/bin/leaf",
		} {
			if fi, statErr := os.Stat(cand); statErr == nil && !fi.IsDir() {
				p = cand
				break
			}
		}
	}
	if p == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, p, "--help").CombinedOutput()
	if err != nil && len(out) == 0 {
		return ""
	}
	s := string(out)
	if strings.Contains(s, "Interleaf") {
		return ""
	}
	if strings.Contains(s, "browser") && strings.Contains(s, "--overlay") {
		return p
	}
	return ""
}

// Run serves the local `.leaf` web editor on loopback and launches it inside
// Rex via `leaf browser --overlay` on macOS (or opens the default browser).
func Run(st store.Store, opts Options) error {
	tok, err := randomToken()
	if err != nil {
		return err
	}
	addr := strings.TrimSpace(opts.Addr)
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer ln.Close()

	srv := &http.Server{
		Handler:           Handler(st, tok, opts.StartPretty),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()
	defer func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	url := fmt.Sprintf("http://%s/?t=%s", ln.Addr().String(), tok)

	if !opts.NoOpen {
		if leafBin := findLeafReader(); leafBin != "" {
			// Run `leaf browser --overlay <url>` foreground in this Rex pane so
			// WebKit floats cleanly over the pane and exiting tears down the server.
			cmd := exec.Command(leafBin, "browser", "--overlay", url)
			cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
			return cmd.Run()
		}
		openBrowser(url)
	}

	fmt.Fprintf(os.Stderr, "Interleaf web editor listening at %s (Ctrl+C to stop)\n", url)
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	select {
	case <-sigCh:
		return nil
	case err := <-errCh:
		return err
	}
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}
