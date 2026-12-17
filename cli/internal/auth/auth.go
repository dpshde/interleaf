// Package auth manages local XDG credentials, PAT tokens, and browser
// OAuth 2.1 + PKCE S256 login against Interleaf (`account.route.bible`).
package auth

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	DefaultOrigin = "https://account.route.bible"
	DefaultScope  = "leaf:read leaf:write"
	ClientID      = "interleaf-cli"
)

// Config is stored at $XDG_CONFIG_HOME/interleaf/config.json (0600).
type Config struct {
	Origin       string `json:"origin"`
	Token        string `json:"token"`
	RefreshToken string `json:"refresh_token,omitempty"`
	Scope        string `json:"scope,omitempty"`
	UserID       string `json:"user_id,omitempty"`
	UserName     string `json:"user_name,omitempty"`
	Actor        string `json:"actor,omitempty"`
}

// ConfigPath returns the XDG config file location.
func ConfigPath() (string, error) {
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
		return filepath.Join(xdg, "interleaf", "config.json"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "interleaf", "config.json"), nil
}

// Load reads saved credentials, returning nil without error if absent.
func Load() (*Config, error) {
	p, err := ConfigPath()
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("invalid config %s: %w", p, err)
	}
	if cfg.Origin == "" {
		cfg.Origin = DefaultOrigin
	}
	return &cfg, nil
}

// Save writes credentials cleanly with 0600 file permissions.
func Save(cfg *Config) error {
	p, err := ConfigPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	if cfg.Origin == "" {
		cfg.Origin = DefaultOrigin
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// Clear removes saved credentials from disk.
func Clear() error {
	p, err := ConfigPath()
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Resolve merges explicit flags, environment variables, and saved XDG config.
// Returns nil Config when no token is configured.
func Resolve(flagOrigin, flagToken string) (*Config, error) {
	saved, err := Load()
	if err != nil {
		return nil, err
	}
	origin := strings.TrimRight(strings.TrimSpace(flagOrigin), "/")
	if origin == "" {
		origin = strings.TrimRight(strings.TrimSpace(os.Getenv("INTERLEAF_ORIGIN")), "/")
	}
	if origin == "" && saved != nil && saved.Origin != "" {
		origin = strings.TrimRight(saved.Origin, "/")
	}
	if origin == "" {
		origin = DefaultOrigin
	}

	token := strings.TrimSpace(flagToken)
	if token == "" {
		token = strings.TrimSpace(os.Getenv("INTERLEAF_TOKEN"))
	}
	if token == "" && saved != nil {
		token = strings.TrimSpace(saved.Token)
	}
	if token == "" {
		return nil, nil
	}

	cfg := &Config{Origin: origin, Token: token}
	if saved != nil && saved.Token == token {
		cfg.RefreshToken = saved.RefreshToken
		cfg.Scope = saved.Scope
		cfg.UserID = saved.UserID
		cfg.UserName = saved.UserName
		cfg.Actor = saved.Actor
	}
	return cfg, nil
}

// PKCEChallenge generates a verifier and S256 code_challenge.
func PKCEChallenge() (verifier, challenge string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	verifier = base64.RawURLEncoding.EncodeToString(buf)
	sum := sha256.Sum256([]byte(verifier))
	challenge = base64.RawURLEncoding.EncodeToString(sum[:])
	return verifier, challenge, nil
}

func randomState() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// LoginBrowser runs OAuth 2.1 + PKCE S256 via an ephemeral 127.0.0.1 callback server.
func LoginBrowser(ctx context.Context, origin, scope string, onURL func(authURL string)) (*Config, error) {
	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin == "" {
		origin = DefaultOrigin
	}
	if strings.TrimSpace(scope) == "" {
		scope = DefaultScope
	}

	verifier, challenge, err := PKCEChallenge()
	if err != nil {
		return nil, err
	}
	state, err := randomState()
	if err != nil {
		return nil, err
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen loopback callback: %w", err)
	}
	defer ln.Close()

	port := ln.Addr().(*net.TCPAddr).Port
	redirectURI := fmt.Sprintf("http://127.0.0.1:%d/callback", port)

	q := url.Values{}
	q.Set("client_id", ClientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("response_type", "code")
	q.Set("scope", scope)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	q.Set("state", state)
	authURL := origin + "/oauth/authorize?" + q.Encode()

	type cbResult struct {
		code string
		err  error
	}
	resCh := make(chan cbResult, 1)

	mux := http.NewServeMux()
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		if e := r.URL.Query().Get("error"); e != "" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprintf(w, "<!doctype html><body style=\"font-family:system-ui;padding:32px\"><h2>Authorization cancelled</h2><p>%s</p></body>", e)
			resCh <- cbResult{err: fmt.Errorf("oauth error: %s", e)}
			return
		}
		if r.URL.Query().Get("state") != state {
			http.Error(w, "state mismatch", http.StatusBadRequest)
			resCh <- cbResult{err: errors.New("oauth state mismatch")}
			return
		}
		code := r.URL.Query().Get("code")
		if code == "" {
			http.Error(w, "missing code", http.StatusBadRequest)
			resCh <- cbResult{err: errors.New("missing authorization code")}
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<!doctype html><body style=\"font-family:system-ui;padding:32px;background:#f7f4ea;color:#1a1a1a\"><h2>Interleaf CLI connected</h2><p>You can close this tab and return to your terminal.</p></body>")
		resCh <- cbResult{code: code}
	})

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	defer func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	if onURL != nil {
		onURL(authURL)
	}
	_ = OpenBrowser(authURL)

	var code string
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case r := <-resCh:
		if r.err != nil {
			return nil, r.err
		}
		code = r.code
	}

	payload, _ := json.Marshal(map[string]string{
		"grant_type":    "authorization_code",
		"code":          code,
		"redirect_uri":  redirectURI,
		"client_id":     ClientID,
		"code_verifier": verifier,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/oauth/token", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("token exchange failed (HTTP %d)", resp.StatusCode)
	}
	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		Scope        string `json:"scope"`
		User         struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"user"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&tok); err != nil {
		return nil, err
	}
	if tok.AccessToken == "" {
		return nil, errors.New("server returned empty access_token")
	}

	cfg := &Config{
		Origin:       origin,
		Token:        tok.AccessToken,
		RefreshToken: tok.RefreshToken,
		Scope:        tok.Scope,
		UserID:       tok.User.ID,
		UserName:     tok.User.Name,
	}
	return cfg, nil
}

// OpenBrowser opens url in the system's default browser (best-effort).
func OpenBrowser(rawURL string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", rawURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", rawURL)
	default:
		cmd = exec.Command("xdg-open", rawURL)
	}
	return cmd.Start()
}
