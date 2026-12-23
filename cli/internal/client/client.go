// Package client implements a zero-CGo HTTP + WebSocket client speaking
// exclusively the minimal `/v1/leaf` Interleaf API.
package client

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/gorilla/websocket"
)

var (
	ErrUnauthorized       = errors.New("unauthorized: token expired or missing required scope")
	ErrPreconditionFailed = errors.New("precondition failed: remote .leaf file changed concurrently")
)

// Client speaks `/v1/leaf` over HTTPS and `interleaf-poke-v1` over WSS.
type Client struct {
	Origin     string
	Token      string
	HTTPClient *http.Client
}

// New constructs a `/v1/leaf` client for the given origin and Bearer token.
func New(origin, token string) *Client {
	return &Client{
		Origin:     strings.TrimRight(strings.TrimSpace(origin), "/"),
		Token:      strings.TrimSpace(token),
		HTTPClient: &http.Client{Timeout: 20 * time.Second},
	}
}

func (c *Client) httpClient() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return http.DefaultClient
}

func (c *Client) newRequest(ctx context.Context, method, path string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.Origin+path, body)
	if err != nil {
		return nil, err
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	return req, nil
}

// Head checks credentials and returns the current `/v1/leaf` ETag.
func (c *Client) Head(ctx context.Context) (string, error) {
	req, err := c.newRequest(ctx, http.MethodHead, "/v1/leaf", nil)
	if err != nil {
		return "", err
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return "", ErrUnauthorized
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("HEAD /v1/leaf failed (HTTP %d)", resp.StatusCode)
	}
	return resp.Header.Get("ETag"), nil
}

// GetDocument fetches `GET /v1/leaf` (`Accept: application/json`), honoring `If-None-Match`.
// When the server returns `304 Not Modified`, modified is false and doc is nil.
func (c *Client) GetDocument(ctx context.Context, ifNoneMatch string) (doc *leaf.Document, etag string, modified bool, err error) {
	req, err := c.newRequest(ctx, http.MethodGet, "/v1/leaf", nil)
	if err != nil {
		return nil, "", false, err
	}
	req.Header.Set("Accept", "application/json")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, "", false, err
	}
	defer resp.Body.Close()

	etag = resp.Header.Get("ETag")
	if etag == "" {
		etag = ifNoneMatch
	}
	if resp.StatusCode == http.StatusNotModified {
		return nil, etag, false, nil
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, "", false, ErrUnauthorized
	}
	if resp.StatusCode != http.StatusOK {
		return nil, "", false, readAPIError(resp, "GET /v1/leaf")
	}
	var parsed leaf.Document
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, "", false, fmt.Errorf("decode /v1/leaf JSON: %w", err)
	}
	if etag == "" {
		etag = fmt.Sprintf(`"%d"`, parsed.Rev)
	}
	return &parsed, etag, true, nil
}

// GetText fetches raw or canonical `.leaf` UTF-8 text from `GET /v1/leaf`.
func (c *Client) GetText(ctx context.Context, canonical bool, ifNoneMatch string) (text, etag string, modified bool, err error) {
	path := "/v1/leaf"
	if canonical {
		path = "/v1/leaf?canonical=1"
	}
	req, err := c.newRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return "", "", false, err
	}
	req.Header.Set("Accept", "text/plain")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", "", false, err
	}
	defer resp.Body.Close()

	etag = resp.Header.Get("ETag")
	if etag == "" {
		etag = ifNoneMatch
	}
	if resp.StatusCode == http.StatusNotModified {
		return "", etag, false, nil
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return "", "", false, ErrUnauthorized
	}
	if resp.StatusCode != http.StatusOK {
		return "", "", false, readAPIError(resp, "GET /v1/leaf")
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", false, err
	}
	return string(raw), etag, true, nil
}

// GetMarkdown fetches `GET /v1/leaf` with `Accept: text/markdown`.
func (c *Client) GetMarkdown(ctx context.Context, wikilinks bool) (string, error) {
	path := "/v1/leaf"
	if wikilinks {
		path = "/v1/leaf?wikilinks=1"
	}
	req, err := c.newRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "text/markdown")
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return "", ErrUnauthorized
	}
	if resp.StatusCode != http.StatusOK {
		return "", readAPIError(resp, "GET /v1/leaf markdown")
	}
	raw, err := io.ReadAll(resp.Body)
	return string(raw), err
}

// Query executes a server-side WASM Part II query via `GET /v1/leaf?q=<expr>`.
func (c *Client) Query(ctx context.Context, expr, ifNoneMatch string) (*leaf.QueryResult, string, bool, error) {
	path := "/v1/leaf?q=" + url.QueryEscape(expr)
	req, err := c.newRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, "", false, err
	}
	req.Header.Set("Accept", "application/json")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, "", false, err
	}
	defer resp.Body.Close()

	etag := resp.Header.Get("ETag")
	if resp.StatusCode == http.StatusNotModified {
		return nil, etag, false, nil
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, "", false, ErrUnauthorized
	}
	var out leaf.QueryResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, "", false, fmt.Errorf("decode query response: %w", err)
	}
	if resp.StatusCode != http.StatusOK || !out.OK {
		if out.Error != "" {
			return &out, etag, true, errors.New(out.Error)
		}
		return &out, etag, true, fmt.Errorf("query failed (HTTP %d)", resp.StatusCode)
	}
	return &out, etag, true, nil
}

// PatchResult is returned by `PATCH /v1/leaf`.
type PatchResult struct {
	OK       bool   `json:"ok"`
	Rev      int    `json:"rev"`
	Changed  bool   `json:"changed"`
	Added    int    `json:"added"`
	Strategy string `json:"strategy"`
	ETag     string `json:"-"`
}

// Patch appends/merges a `.leaf` fragment via `PATCH /v1/leaf`.
func (c *Client) Patch(ctx context.Context, fragment, idempotencyKey string) (*PatchResult, error) {
	req, err := c.newRequest(ctx, http.MethodPatch, "/v1/leaf", strings.NewReader(fragment))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	req.Header.Set("Accept", "application/json")
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, readAPIError(resp, "PATCH /v1/leaf")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readAPIError(resp, "PATCH /v1/leaf")
	}
	var out PatchResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	out.ETag = resp.Header.Get("ETag")
	if out.ETag == "" {
		out.ETag = fmt.Sprintf(`"%d"`, out.Rev)
	}
	return &out, nil
}

func parseEtagRev(etag string) int {
	trimmed := strings.TrimSpace(etag)
	trimmed = strings.TrimPrefix(trimmed, "W/")
	trimmed = strings.Trim(trimmed, `"`)
	n, err := strconv.Atoi(trimmed)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// PatchText appends/merges a `.leaf` fragment via `PATCH /v1/leaf` with `Accept: text/plain`
// and returns the merged `.leaf` text + ETag + rev in a single HTTP round-trip.
func (c *Client) PatchText(ctx context.Context, fragment, idempotencyKey string) (raw, etag string, rev int, err error) {
	req, err := c.newRequest(ctx, http.MethodPatch, "/v1/leaf", strings.NewReader(fragment))
	if err != nil {
		return "", "", 0, err
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	req.Header.Set("Accept", "text/plain")
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", "", 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return "", "", 0, readAPIError(resp, "PATCH /v1/leaf")
	}
	if resp.StatusCode != http.StatusOK {
		return "", "", 0, readAPIError(resp, "PATCH /v1/leaf")
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", 0, err
	}
	etag = resp.Header.Get("ETag")
	rev = parseEtagRev(etag)
	return string(body), etag, rev, nil
}

// PutResult is returned by `PUT /v1/leaf`.
type PutResult struct {
	OK           bool   `json:"ok"`
	Rev          int    `json:"rev"`
	Changed      bool   `json:"changed"`
	Merged       bool   `json:"merged"`
	Strategy     string `json:"strategy"`
	Source       string `json:"source,omitempty"`
	ETag         string `json:"-"`
	Precondition bool   `json:"-"`
	RemoteSource string `json:"-"`
}

// Put replaces the `.leaf` document with optimistic concurrency (`If-Match`).
func (c *Client) Put(ctx context.Context, source, ifMatch, idempotencyKey string) (*PutResult, error) {
	return c.PutWithShrink(ctx, source, ifMatch, idempotencyKey, false)
}

// PutWithShrink replaces the `.leaf` document with optimistic concurrency (`If-Match`),
// optionally setting `X-Leaf-Allow-Shrink: true` to confirm intentional large deletions.
func (c *Client) PutWithShrink(ctx context.Context, source, ifMatch, idempotencyKey string, allowShrink bool) (*PutResult, error) {
	req, err := c.newRequest(ctx, http.MethodPut, "/v1/leaf", strings.NewReader(source))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("If-Match", ifMatch)
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}
	if allowShrink {
		req.Header.Set("X-Leaf-Allow-Shrink", "true")
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusPreconditionFailed {
		remote, _ := io.ReadAll(resp.Body)
		return &PutResult{
			Precondition: true,
			ETag:         resp.Header.Get("ETag"),
			RemoteSource: string(remote),
		}, ErrPreconditionFailed
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, readAPIError(resp, "PUT /v1/leaf")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readAPIError(resp, "PUT /v1/leaf")
	}
	var out PutResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	out.ETag = resp.Header.Get("ETag")
	if out.ETag == "" {
		out.ETag = fmt.Sprintf(`"%d"`, out.Rev)
	}
	return &out, nil
}

// PokeWSURL derives `wss://<host>/v1/leaf` from Origin.
func (c *Client) PokeWSURL() (string, error) {
	u, err := url.Parse(c.Origin + "/v1/leaf")
	if err != nil {
		return "", err
	}
	if u.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	return u.String(), nil
}

// WatchPokes connects to `wss://.../v1/leaf` (`interleaf-poke-v1`), invoking
// onPoke whenever a `{"rev": N}` notification arrives. Reconnects with backoff
// until ctx is cancelled or server closes with 4001 (revoked).
func (c *Client) WatchPokes(ctx context.Context, onPoke func(rev int), onStatus func(status string)) {
	wsURL, err := c.PokeWSURL()
	if err != nil {
		return
	}
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		if onStatus != nil {
			onStatus("Connecting")
		}
		subprotocols := []string{"interleaf-poke-v1"}
		if c.Token != "" {
			subprotocols = append(subprotocols, "token."+c.Token)
		}
		dialer := websocket.Dialer{
			Subprotocols:     subprotocols,
			HandshakeTimeout: 10 * time.Second,
		}
		conn, _, err := dialer.DialContext(ctx, wsURL, nil)
		if err != nil {
			if onStatus != nil {
				onStatus("Reconnecting")
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
				if backoff < 30*time.Second {
					backoff *= 2
				}
				continue
			}
		}

		backoff = time.Second
		if onStatus != nil {
			onStatus("Live")
		}

		// Keepalive ping every 30s so idle connections through NAT/Cloudflare never go zombie;
		// UserLeafDO replies `{"type":"pong","rev":N}` which also catches any missed revision!
		_ = conn.SetReadDeadline(time.Now().Add(75 * time.Second))
		done := make(chan struct{})
		go func() {
			ticker := time.NewTicker(30 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					_ = conn.Close()
					return
				case <-done:
					return
				case <-ticker.C:
					_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
					if werr := conn.WriteMessage(websocket.TextMessage, []byte("ping")); werr != nil {
						_ = conn.Close()
						return
					}
				}
			}
		}()

		revoked := false
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				var ce *websocket.CloseError
				if errors.As(err, &ce) && ce.Code == 4001 {
					revoked = true
				}
				break
			}
			_ = conn.SetReadDeadline(time.Now().Add(75 * time.Second))
			var msg struct {
				Type string `json:"type"`
				Rev  *int   `json:"rev"`
			}
			if json.Unmarshal(data, &msg) == nil && msg.Rev != nil && (msg.Type == "" || msg.Type == "poke" || msg.Type == "pong") {
				if onPoke != nil {
					onPoke(*msg.Rev)
				}
			}
		}
		close(done)
		_ = conn.Close()

		if revoked {
			if onStatus != nil {
				onStatus("Unauthorized")
			}
			return
		}
		if ctx.Err() != nil {
			return
		}
		if onStatus != nil {
			onStatus("Reconnecting")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
			if backoff < 30*time.Second {
				backoff *= 2
			}
		}
	}
}

// LiveShare describes one read-only hosted Live Space (`GET /api/me/live-shares`).
type LiveShare struct {
	ID        string `json:"id"`
	Token     string `json:"token"`
	Title     string `json:"title"`
	ScopeKind string `json:"scopeKind"`
	ScopeRef  string `json:"scopeRef"`
	CreatedAt int64  `json:"createdAt"`
}

// ListLiveShares fetches the user's hosted Live Spaces (`GET /api/me/live-shares`).
func (c *Client) ListLiveShares(ctx context.Context) ([]LiveShare, error) {
	req, err := c.newRequest(ctx, http.MethodGet, "/api/me/live-shares", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, ErrUnauthorized
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readAPIError(resp, "GET /api/me/live-shares")
	}
	var out struct {
		Shares []LiveShare `json:"shares"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out.Shares, nil
}

// FetchLiveSpace fetches a public read-only Live Space `.leaf` feed (`GET /live/<token>.leaf`).
func FetchLiveSpace(ctx context.Context, origin, token string) (string, error) {
	raw, _, _, err := FetchLiveSpaceIfModified(ctx, origin, token, "")
	return raw, err
}

// FetchLiveSpaceIfModified fetches a public read-only Live Space `.leaf` feed with optional
// `If-None-Match` ETag support, returning `modified=false` cleanly on `304 Not Modified`.
func FetchLiveSpaceIfModified(ctx context.Context, origin, token, ifNoneMatch string) (text, etag string, modified bool, err error) {
	cleanOrigin := strings.TrimRight(strings.TrimSpace(origin), "/")
	cleanTok := strings.TrimSuffix(strings.TrimSpace(token), ".leaf")
	if cleanOrigin == "" || cleanTok == "" {
		return "", "", false, errors.New("missing origin or live space token")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cleanOrigin+"/live/"+url.PathEscape(cleanTok)+".leaf", nil)
	if err != nil {
		return "", "", false, err
	}
	req.Header.Set("Accept", "text/plain")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	hc := &http.Client{Timeout: 20 * time.Second}
	resp, err := hc.Do(req)
	if err != nil {
		return "", "", false, err
	}
	defer resp.Body.Close()
	etag = resp.Header.Get("ETag")
	if etag == "" {
		etag = ifNoneMatch
	}
	if resp.StatusCode == http.StatusNotModified {
		return "", etag, false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return "", "", false, readAPIError(resp, "GET /live/"+cleanTok+".leaf")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return "", "", false, err
	}
	return string(raw), etag, true, nil
}

// BrowserHandoffResponse is returned by `POST /auth/handoff/redeem`.
type BrowserHandoffResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	Scope        string `json:"scope"`
	User         struct {
		ID    string `json:"id"`
		Email string `json:"email"`
		Name  string `json:"name"`
	} `json:"user"`
}

// RedeemBrowserHandoff exchanges a 10-minute single-use `h1_...` Quick Connect code
// via `POST <origin>/auth/handoff/redeem` (no gateway secret needed — public single-use code).
func RedeemBrowserHandoff(ctx context.Context, origin, code string) (*BrowserHandoffResponse, error) {
	cleanOrigin := strings.TrimRight(strings.TrimSpace(origin), "/")
	if cleanOrigin == "" {
		return nil, errors.New("missing origin")
	}
	payload, _ := json.Marshal(map[string]string{"code": strings.TrimSpace(code)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cleanOrigin+"/auth/handoff/redeem", strings.NewReader(string(payload)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	hc := &http.Client{Timeout: 15 * time.Second}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, readAPIError(resp, "POST /auth/handoff/redeem")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readAPIError(resp, "POST /auth/handoff/redeem")
	}
	var out BrowserHandoffResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	if out.AccessToken == "" {
		return nil, ErrUnauthorized
	}
	return &out, nil
}

// SSHSessionAuth is returned by `/auth/handoff/redeem-ssh` and `/auth/ssh/lookup`.
type SSHSessionAuth struct {
	Token     string `json:"token"`
	ExpiresIn int    `json:"expires_in"`
	BoundKey  bool   `json:"bound_key,omitempty"`
	Label     string `json:"label,omitempty"`
	User      struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"user"`
}

// RedeemSSHHandoff exchanges a single-use 10-minute `h1_...` connect code (and optional verified
// SSH public key fingerprint) via `POST /auth/handoff/redeem-ssh`.
func RedeemSSHHandoff(ctx context.Context, origin, gatewaySecret, code, pubkeyFP, label string) (*SSHSessionAuth, error) {
	body, _ := json.Marshal(map[string]string{
		"code":      strings.TrimSpace(code),
		"pubkey_fp": strings.TrimSpace(pubkeyFP),
		"label":     strings.TrimSpace(label),
	})
	return postSSHGateway(ctx, origin, gatewaySecret, "/auth/handoff/redeem-ssh", body)
}

// LookupSSHKey resolves a returning SSH public key fingerprint via `POST /auth/ssh/lookup`.
func LookupSSHKey(ctx context.Context, origin, gatewaySecret, pubkeyFP string) (*SSHSessionAuth, error) {
	body, _ := json.Marshal(map[string]string{
		"pubkey_fp": strings.TrimSpace(pubkeyFP),
	})
	return postSSHGateway(ctx, origin, gatewaySecret, "/auth/ssh/lookup", body)
}

func postSSHGateway(ctx context.Context, origin, gatewaySecret, path string, body []byte) (*SSHSessionAuth, error) {
	cleanOrigin := strings.TrimRight(strings.TrimSpace(origin), "/")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cleanOrigin+path, strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Interleaf-SSH-Secret", strings.TrimSpace(gatewaySecret))
	hc := &http.Client{Timeout: 15 * time.Second}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound {
		return nil, ErrUnauthorized
	}
	if resp.StatusCode != http.StatusOK {
		return nil, readAPIError(resp, "POST "+path)
	}
	var out SSHSessionAuth
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	if out.Token == "" {
		return nil, ErrUnauthorized
	}
	return &out, nil
}

func readAPIError(resp *http.Response, op string) error {
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	var e struct {
		Error  string `json:"error"`
		Detail string `json:"detail"`
	}
	if json.Unmarshal(raw, &e) == nil {
		if e.Detail != "" {
			return fmt.Errorf("%s (%d): %s", op, resp.StatusCode, e.Detail)
		}
		if e.Error != "" {
			return fmt.Errorf("%s (%d): %s", op, resp.StatusCode, e.Error)
		}
	}
	return fmt.Errorf("%s failed (HTTP %d)", op, resp.StatusCode)
}
