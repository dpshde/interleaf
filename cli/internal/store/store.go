// Package store provides a unified Store abstraction backed seamlessly by
// either a local `.leaf` file (LocalStore — 100% offline, zero account needed)
// or a remote `/v1/leaf` server (RemoteStore — ETag/304, PATCH/PUT, live WS pokes).
package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dpshde/interleaf/cli/internal/auth"
	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/leaf"
)

// Kind identifies whether the active store is local disk or remote `/v1/leaf`.
type Kind string

const (
	KindLocal  Kind = "local"
	KindRemote Kind = "remote"
)

// Info describes the active store for CLI headers and TUI chrome.
type Info struct {
	Kind   Kind
	Label  string // e.g. "study.leaf" or "account.route.bible"
	Target string // full path or origin URL
	Rev    int
	ETag   string
	Status string // e.g. "Local", "Live", "Reconnecting"
}

// Store is the single interface spoken by both the CLI commands and the Bubbletea TUI.
type Store interface {
	Info() Info
	Load(ctx context.Context) (*leaf.Document, string, error)
	Refresh(ctx context.Context) (doc *leaf.Document, raw string, changed bool, err error)
	Query(ctx context.Context, expr string) (*leaf.QueryResult, error)
	ExportMarkdown(ctx context.Context, wikilinks bool) (string, error)
	AppendFragment(ctx context.Context, fragment string) (*leaf.Document, string, error)
	PatchFragment(ctx context.Context, fragment string) error
	SaveDocument(ctx context.Context, doc *leaf.Document) (*leaf.Document, string, error)
	SaveRaw(ctx context.Context, raw string) (*leaf.Document, string, error)
	Watch(ctx context.Context, onChange func(), onStatus func(string))
}

// OpenOptions governs local vs. remote store resolution.
type OpenOptions struct {
	File   string
	Remote bool
	Origin string
	Token  string
}

// Open resolves the right Store without requiring remote auth:
//  1. Explicit --file / positional .leaf path / INTERLEAF_FILE -> LocalStore
//  2. Explicit --remote / --token / INTERLEAF_TOKEN -> RemoteStore
//  3. Local `study.leaf` or single `*.leaf` file in current directory -> LocalStore
//  4. Saved remote credentials in XDG config -> RemoteStore
//  5. Fallback -> LocalStore at `./study.leaf` (created cleanly on first write if needed)
func Open(opts OpenOptions) (Store, error) {
	file := strings.TrimSpace(opts.File)
	if file == "" && !opts.Remote {
		file = strings.TrimSpace(os.Getenv("INTERLEAF_FILE"))
	}
	if file != "" {
		return NewLocalStore(file), nil
	}

	if opts.Remote || strings.TrimSpace(opts.Token) != "" || strings.TrimSpace(os.Getenv("INTERLEAF_TOKEN")) != "" {
		cfg, err := auth.Resolve(opts.Origin, opts.Token)
		if err != nil {
			return nil, err
		}
		if cfg == nil {
			return nil, errors.New("not signed in to a remote .leaf account; run 'leaf login' or pass a local .leaf file")
		}
		return NewRemoteStore(client.New(cfg.Origin, cfg.Token)), nil
	}

	// Local-first discovery in current working directory
	if detected := discoverLocalLeafFile("."); detected != "" {
		return NewLocalStore(detected), nil
	}

	// Otherwise use saved remote credentials if configured
	cfg, err := auth.Resolve(opts.Origin, "")
	if err != nil {
		return nil, err
	}
	if cfg != nil {
		return NewRemoteStore(client.New(cfg.Origin, cfg.Token)), nil
	}

	// Offline fallback: local study.leaf (never forces login!)
	return NewLocalStore("study.leaf"), nil
}

func discoverLocalLeafFile(dir string) string {
	preferred := filepath.Join(dir, "study.leaf")
	if st, err := os.Stat(preferred); err == nil && !st.IsDir() {
		return "study.leaf"
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	var matches []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".leaf") {
			matches = append(matches, e.Name())
		}
	}
	if len(matches) == 1 {
		return matches[0]
	}
	return ""
}

// --- LocalStore ---

// LocalStore reads and atomically writes a local `.leaf` file with zero network access.
type LocalStore struct {
	path    string
	mu      sync.Mutex
	modTime time.Time
	size    int64
	raw     string
}

// NewLocalStore creates a LocalStore targeting path.
func NewLocalStore(path string) *LocalStore {
	return &LocalStore{path: path}
}

// Path returns the filesystem path of the local `.leaf` file.
func (s *LocalStore) Path() string { return s.path }

func (s *LocalStore) Info() Info {
	return Info{
		Kind:   KindLocal,
		Label:  filepath.Base(s.path),
		Target: s.path,
		Status: "Local",
	}
}

func (s *LocalStore) Load(_ context.Context) (*leaf.Document, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked()
}

func (s *LocalStore) loadLocked() (*leaf.Document, string, error) {
	st, err := os.Stat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		doc := leaf.NewEmpty(strings.TrimSuffix(filepath.Base(s.path), ".leaf"), "human:reader")
		raw := leaf.Format(doc)
		s.raw = raw
		s.modTime = time.Time{}
		s.size = 0
		return doc, raw, nil
	}
	if err != nil {
		return nil, "", err
	}
	data, err := os.ReadFile(s.path)
	if err != nil {
		return nil, "", err
	}
	raw := string(data)
	s.raw = raw
	s.modTime = st.ModTime()
	s.size = st.Size()
	return leaf.Parse(raw), raw, nil
}

func (s *LocalStore) Refresh(_ context.Context) (*leaf.Document, string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := os.Stat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		if s.raw == "" {
			doc, raw, lerr := s.loadLocked()
			return doc, raw, true, lerr
		}
		return leaf.Parse(s.raw), s.raw, false, nil
	}
	if err != nil {
		return nil, "", false, err
	}
	if st.ModTime().Equal(s.modTime) && st.Size() == s.size && s.raw != "" {
		return nil, "", false, nil
	}
	doc, raw, err := s.loadLocked()
	return doc, raw, true, err
}

func (s *LocalStore) Query(ctx context.Context, expr string) (*leaf.QueryResult, error) {
	doc, _, err := s.Load(ctx)
	if err != nil {
		return nil, err
	}
	res := leaf.EvaluateQuery(doc, expr)
	if !res.OK {
		return &res, errors.New(res.Error)
	}
	return &res, nil
}

func (s *LocalStore) ExportMarkdown(ctx context.Context, wikilinks bool) (string, error) {
	doc, _, err := s.Load(ctx)
	if err != nil {
		return "", err
	}
	return leaf.ExportMarkdown(doc, wikilinks), nil
}

func (s *LocalStore) mergeFragment(ctx context.Context, fragment string) (*leaf.Document, error) {
	doc, _, err := s.Load(ctx)
	if err != nil {
		return nil, err
	}
	headerBy := "human:reader"
	if doc.Header.By != nil && *doc.Header.By != "" {
		headerBy = *doc.Header.By
	}
	if !hasTopLevelBy(fragment) {
		fragment = "by " + headerBy + "\n\n" + fragment
	}
	fragDoc := leaf.Parse(fragment)
	for _, d := range fragDoc.Diagnostics {
		if d.Severity == "error" {
			return nil, fmt.Errorf("fragment validation error (%s): %s", d.Code, d.Message)
		}
	}
	merged, _ := leaf.UnionMerge(doc, fragDoc)
	return merged, nil
}

func (s *LocalStore) AppendFragment(ctx context.Context, fragment string) (*leaf.Document, string, error) {
	merged, err := s.mergeFragment(ctx, fragment)
	if err != nil {
		return nil, "", err
	}
	return s.SaveDocument(ctx, merged)
}

func (s *LocalStore) PatchFragment(ctx context.Context, fragment string) error {
	merged, err := s.mergeFragment(ctx, fragment)
	if err != nil {
		return err
	}
	return s.writeRawAtomic(merged.Source())
}

func (s *LocalStore) SaveDocument(ctx context.Context, doc *leaf.Document) (*leaf.Document, string, error) {
	return s.SaveRaw(ctx, doc.Source())
}

func (s *LocalStore) writeRawAtomic(raw string) error {
	if dir := filepath.Dir(s.path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	tmp := s.path + ".leaf.tmp"
	if err := os.WriteFile(tmp, []byte(raw), 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	st, _ := os.Stat(s.path)
	s.mu.Lock()
	s.raw = raw
	if st != nil {
		s.modTime = st.ModTime()
		s.size = st.Size()
	}
	s.mu.Unlock()
	return nil
}

func (s *LocalStore) SaveRaw(_ context.Context, raw string) (*leaf.Document, string, error) {
	parsed := leaf.Parse(raw)
	for _, d := range parsed.Diagnostics {
		if d.Severity == "error" {
			return nil, "", fmt.Errorf("line %d (%s): %s", d.Line, d.Code, d.Message)
		}
	}
	if err := s.writeRawAtomic(raw); err != nil {
		return nil, "", err
	}
	return parsed, raw, nil
}

func (s *LocalStore) Watch(ctx context.Context, onChange func(), onStatus func(string)) {
	if onStatus != nil {
		onStatus("Local")
	}
	ticker := time.NewTicker(350 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			st, err := os.Stat(s.path)
			if err != nil {
				continue
			}
			s.mu.Lock()
			changed := !st.ModTime().Equal(s.modTime) || st.Size() != s.size
			s.mu.Unlock()
			if changed && onChange != nil {
				onChange()
			}
		}
	}
}

// --- RemoteStore ---

// RemoteStore speaks `/v1/leaf` with automatic ETag/304 caching, 1-RTT PATCH,
// If-Match PUT (with single-source Rust 3-way merge on 412), and live
// `interleaf-poke-v1` WS notifications.
type RemoteStore struct {
	cli     *client.Client
	mu      sync.Mutex
	etag    string
	rev     int
	doc     *leaf.Document
	raw     string
	baseRaw string
	status  string
}

func parseEtagRev(etag string) int {
	s := strings.TrimSpace(etag)
	s = strings.TrimPrefix(s, "W/")
	s = strings.Trim(s, `"`)
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// NewRemoteStore wraps a `/v1/leaf` Client.
func NewRemoteStore(cli *client.Client) *RemoteStore {
	return &RemoteStore{cli: cli, status: "Connecting"}
}

// Client exposes the underlying `/v1/leaf` client for `pull`/`push`.
func (s *RemoteStore) Client() *client.Client { return s.cli }

func (s *RemoteStore) Info() Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	label := strings.TrimPrefix(strings.TrimPrefix(s.cli.Origin, "https://"), "http://")
	return Info{
		Kind:   KindRemote,
		Label:  label,
		Target: s.cli.Origin + "/v1/leaf",
		Rev:    s.rev,
		ETag:   s.etag,
		Status: s.status,
	}
}

func (s *RemoteStore) Load(ctx context.Context) (*leaf.Document, string, error) {
	raw, etag, _, err := s.cli.GetText(ctx, false, "")
	if err != nil {
		return nil, "", err
	}
	parsed := leaf.Parse(raw)
	parsed.Raw = raw
	parsed.Rev = parseEtagRev(etag)
	s.mu.Lock()
	s.doc = parsed
	s.raw = raw
	s.baseRaw = raw
	s.etag = etag
	s.rev = parsed.Rev
	s.mu.Unlock()
	return parsed, raw, nil
}

func (s *RemoteStore) Refresh(ctx context.Context) (*leaf.Document, string, bool, error) {
	s.mu.Lock()
	curEtag := s.etag
	s.mu.Unlock()

	raw, etag, mod, err := s.cli.GetText(ctx, false, curEtag)
	if err != nil {
		return nil, "", false, err
	}
	if !mod {
		return nil, "", false, nil
	}
	parsed := leaf.Parse(raw)
	parsed.Raw = raw
	parsed.Rev = parseEtagRev(etag)
	s.mu.Lock()
	s.doc = parsed
	s.raw = raw
	s.baseRaw = raw
	s.etag = etag
	s.rev = parsed.Rev
	s.mu.Unlock()
	return parsed, raw, true, nil
}

func (s *RemoteStore) Query(ctx context.Context, expr string) (*leaf.QueryResult, error) {
	res, _, _, err := s.cli.Query(ctx, expr, "")
	return res, err
}

func (s *RemoteStore) ExportMarkdown(ctx context.Context, wikilinks bool) (string, error) {
	return s.cli.GetMarkdown(ctx, wikilinks)
}

func (s *RemoteStore) PatchFragment(ctx context.Context, fragment string) error {
	res, err := s.cli.Patch(ctx, fragment, "")
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.etag = res.ETag
	s.rev = res.Rev
	s.doc = nil
	s.raw = ""
	s.mu.Unlock()
	return nil
}

func (s *RemoteStore) AppendFragment(ctx context.Context, fragment string) (*leaf.Document, string, error) {
	raw, etag, rev, err := s.cli.PatchText(ctx, fragment, "")
	if err != nil {
		return nil, "", err
	}
	doc := leaf.Parse(raw)
	doc.Raw = raw
	doc.Rev = rev
	s.mu.Lock()
	s.doc = doc
	s.raw = raw
	s.baseRaw = raw
	s.etag = etag
	s.rev = rev
	s.mu.Unlock()
	return doc, raw, nil
}

func (s *RemoteStore) SaveDocument(ctx context.Context, doc *leaf.Document) (*leaf.Document, string, error) {
	return s.SaveRaw(ctx, doc.Source())
}

func (s *RemoteStore) SaveRaw(ctx context.Context, raw string) (*leaf.Document, string, error) {
	return s.SaveRawWithShrink(ctx, raw, false)
}

func (s *RemoteStore) SaveRawWithShrink(ctx context.Context, raw string, allowShrink bool) (*leaf.Document, string, error) {
	// Always validate locally via single-source Rust parser before any network write.
	parsedLocal := leaf.Parse(raw)
	for _, d := range parsedLocal.Diagnostics {
		if d.Severity == "error" {
			return nil, "", fmt.Errorf("line %d (%s): %s", d.Line, d.Code, d.Message)
		}
	}

	candidate := raw
	for attempt := 0; attempt < 2; attempt++ {
		s.mu.Lock()
		ifMatch := s.etag
		baseRaw := s.baseRaw
		s.mu.Unlock()
		if ifMatch == "" {
			if _, _, err := s.Load(ctx); err != nil {
				return nil, "", err
			}
			s.mu.Lock()
			ifMatch = s.etag
			baseRaw = s.baseRaw
			s.mu.Unlock()
		}
		res, err := s.cli.PutWithShrink(ctx, candidate, ifMatch, "", allowShrink)
		if errors.Is(err, client.ErrPreconditionFailed) && attempt == 0 {
			// Remote moved ahead beyond server revision window: fetch latest verbatim
			// text and run single-source Rust 3-way semantic merge (NEVER clobber!).
			_, latestRaw, lerr := s.Load(ctx)
			if lerr != nil {
				return nil, "", lerr
			}
			merged, merr := leaf.MergeLeafForSync(candidate, latestRaw, baseRaw)
			if merr != nil {
				return nil, "", fmt.Errorf("remote document changed; 3-way merge failed: %w", merr)
			}
			parsedMerged := leaf.Parse(merged.Merged)
			for _, d := range parsedMerged.Diagnostics {
				if d.Severity == "error" {
					return nil, "", fmt.Errorf("remote conflict merge validation error line %d (%s): %s", d.Line, d.Code, d.Message)
				}
			}
			candidate = merged.Merged
			continue
		}
		if err != nil {
			return nil, "", err
		}
		if res.Merged {
			if strings.TrimSpace(res.Source) != "" {
				doc := leaf.Parse(res.Source)
				doc.Raw = res.Source
				doc.Rev = res.Rev
				s.mu.Lock()
				s.doc = doc
				s.raw = res.Source
				s.baseRaw = res.Source
				s.etag = res.ETag
				s.rev = res.Rev
				s.mu.Unlock()
				return doc, res.Source, nil
			}
			return s.Load(ctx)
		}
		doc := leaf.Parse(candidate)
		doc.Raw = candidate
		doc.Rev = res.Rev
		s.mu.Lock()
		s.doc = doc
		s.raw = candidate
		s.baseRaw = candidate
		s.etag = res.ETag
		s.rev = res.Rev
		s.mu.Unlock()
		return doc, candidate, nil
	}
	return nil, "", client.ErrPreconditionFailed
}

func (s *RemoteStore) Watch(ctx context.Context, onChange func(), onStatus func(string)) {
	s.cli.WatchPokes(
		ctx,
		func(rev int) {
			s.mu.Lock()
			cur := s.rev
			s.mu.Unlock()
			if rev > cur && onChange != nil {
				onChange()
			}
		},
		func(st string) {
			s.mu.Lock()
			s.status = st
			s.mu.Unlock()
			if onStatus != nil {
				onStatus(st)
			}
		},
	)
}

// --- LiveSpaceStore (read-only shared `lf1.*` Live Space with ETag live polling) ---

// LiveSpaceStore reads and live-polls a hosted read-only Live Space (`/live/<token>.leaf`)
// using content-addressed `ETag` / `304 Not Modified` conditional requests.
type LiveSpaceStore struct {
	origin       string
	token        string
	label        string
	pollInterval time.Duration

	mu          sync.Mutex
	raw         string
	etag        string
	pendingRaw  string
	pendingEtag string
	hasPending  bool
	status      string
}

// NewLiveSpaceStore creates a read-only live-updating store for a shared Live Space.
func NewLiveSpaceStore(origin, token, label, initialRaw, initialEtag string) *LiveSpaceStore {
	return &LiveSpaceStore{
		origin:       strings.TrimRight(strings.TrimSpace(origin), "/"),
		token:        strings.TrimSuffix(strings.TrimSpace(token), ".leaf"),
		label:        label,
		pollInterval: 5 * time.Second,
		raw:          initialRaw,
		etag:         initialEtag,
		status:       "Live",
	}
}

func (s *LiveSpaceStore) Info() Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	lbl := s.label
	if lbl == "" {
		lbl = "live-space.leaf"
	}
	return Info{
		Kind:   KindRemote,
		Label:  lbl,
		Target: s.origin + "/live/" + s.token + ".leaf",
		ETag:   s.etag,
		Status: s.status,
	}
}

func (s *LiveSpaceStore) Load(ctx context.Context) (*leaf.Document, string, error) {
	s.mu.Lock()
	if s.raw != "" {
		raw := s.raw
		s.mu.Unlock()
		doc := leaf.Parse(raw)
		doc.Raw = raw
		return doc, raw, nil
	}
	s.mu.Unlock()

	raw, etag, _, err := client.FetchLiveSpaceIfModified(ctx, s.origin, s.token, "")
	if err != nil {
		return nil, "", err
	}
	doc := leaf.Parse(raw)
	doc.Raw = raw
	s.mu.Lock()
	s.raw = raw
	s.etag = etag
	s.hasPending = false
	s.mu.Unlock()
	return doc, raw, nil
}

func (s *LiveSpaceStore) Refresh(ctx context.Context) (*leaf.Document, string, bool, error) {
	s.mu.Lock()
	if s.hasPending {
		raw := s.pendingRaw
		s.raw = raw
		s.etag = s.pendingEtag
		s.pendingRaw = ""
		s.pendingEtag = ""
		s.hasPending = false
		s.mu.Unlock()
		doc := leaf.Parse(raw)
		doc.Raw = raw
		return doc, raw, true, nil
	}
	curEtag := s.etag
	curRaw := s.raw
	s.mu.Unlock()

	raw, etag, mod, err := client.FetchLiveSpaceIfModified(ctx, s.origin, s.token, curEtag)
	if err != nil {
		return nil, "", false, err
	}
	if !mod || raw == curRaw {
		return nil, "", false, nil
	}
	doc := leaf.Parse(raw)
	doc.Raw = raw
	s.mu.Lock()
	s.raw = raw
	s.etag = etag
	s.mu.Unlock()
	return doc, raw, true, nil
}

func (s *LiveSpaceStore) Query(ctx context.Context, expr string) (*leaf.QueryResult, error) {
	doc, _, err := s.Load(ctx)
	if err != nil {
		return nil, err
	}
	res := leaf.EvaluateQuery(doc, expr)
	return &res, nil
}

func (s *LiveSpaceStore) ExportMarkdown(ctx context.Context, wikilinks bool) (string, error) {
	doc, _, err := s.Load(ctx)
	if err != nil {
		return "", err
	}
	return leaf.ExportMarkdown(doc, wikilinks), nil
}

func (s *LiveSpaceStore) AppendFragment(_ context.Context, _ string) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}

func (s *LiveSpaceStore) PatchFragment(_ context.Context, _ string) error {
	return errors.New("read-only live space")
}

func (s *LiveSpaceStore) SaveDocument(_ context.Context, _ *leaf.Document) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}

func (s *LiveSpaceStore) SaveRaw(_ context.Context, _ string) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}

func (s *LiveSpaceStore) Watch(ctx context.Context, onChange func(), onStatus func(string)) {
	if s.origin == "" || s.token == "" {
		return
	}
	setSt := func(st string) {
		s.mu.Lock()
		s.status = st
		s.mu.Unlock()
		if onStatus != nil {
			onStatus(st)
		}
	}
	setSt("Live")
	interval := s.pollInterval
	if interval <= 0 {
		interval = 5 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.mu.Lock()
			curEtag := s.etag
			curRaw := s.raw
			if s.hasPending {
				curEtag = s.pendingEtag
				curRaw = s.pendingRaw
			}
			s.mu.Unlock()

			pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			raw, etag, mod, err := client.FetchLiveSpaceIfModified(pctx, s.origin, s.token, curEtag)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					setSt("Reconnecting")
				}
				continue
			}
			setSt("Live")
			if mod && raw != curRaw {
				s.mu.Lock()
				s.pendingRaw = raw
				s.pendingEtag = etag
				s.hasPending = true
				s.mu.Unlock()
				if onChange != nil {
					onChange()
				}
			}
		}
	}
}

func hasTopLevelBy(raw string) bool {
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if strings.HasPrefix(line, "by ") {
			return true
		}
		if strings.HasPrefix(line, "@") || strings.HasPrefix(line, "chain ") || strings.HasPrefix(line, "rule ") {
			return false
		}
	}
	return false
}
