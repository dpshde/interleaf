// Package sshserve implements Interleaf's audited, zero-CGo SSH-2 server
// (`interleaf ssh-serve`) over `golang.org/x/crypto/ssh`, mounting the shared
// Web-RAW terminal editor (`cli/internal/editor`), single-source Rust WASM
// IntelliSense (`wasm_complete_leaf`), offline BSB corpus, live `UserLeafDO`
// sync (`store.RemoteStore`), and read-only Live Spaces (`lf1.*`).
package sshserve

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/dpshde/interleaf/cli/internal/client"
	"github.com/dpshde/interleaf/cli/internal/editor"
	"github.com/dpshde/interleaf/cli/internal/store"
	"github.com/dpshde/interleaf/cli/leaf"
	"golang.org/x/crypto/ssh"
)

// Config configures the stateless `interleaf ssh-serve` SSH-2 server.
type Config struct {
	ListenAddr    string // e.g. "127.0.0.1:2222" or ":2222"
	HostKeyPath   string // optional persisted PEM host key file
	HostKeyPEM    string // optional PEM private key from env (INTERLEAF_SSH_HOST_KEY)
	LocalFile     string // optional local .leaf file mode (dev/offline)
	Origin        string // hosted Interleaf Worker origin (e.g. https://...)
	GatewaySecret string // shared secret for /auth/handoff/redeem-ssh & /auth/ssh/lookup
	DefaultTheme  string // "ink" or "paper"
	MaxSessions   int    // concurrent SSH sessions cap (default 64)
	LogWriter     io.Writer
}

// Server wraps the listening SSH-2 gateway.
type Server struct {
	cfg      Config
	sshCfg   *ssh.ServerConfig
	hostFP   string
	listener net.Listener
	sem      chan struct{}
	wg       sync.WaitGroup
}

// HostFingerprint returns the server's `SHA256:...` host key fingerprint.
func (s *Server) HostFingerprint() string { return s.hostFP }

// Addr returns the bound TCP listener address.
func (s *Server) Addr() net.Addr {
	if s.listener == nil {
		return nil
	}
	return s.listener.Addr()
}

// Start binds the TCP listener and initializes the SSH-2 server config.
func Start(cfg Config) (*Server, error) {
	if strings.TrimSpace(cfg.ListenAddr) == "" {
		cfg.ListenAddr = "127.0.0.1:2222"
	}
	if cfg.MaxSessions <= 0 {
		cfg.MaxSessions = 64
	}
	if cfg.LogWriter == nil {
		cfg.LogWriter = io.Discard
	}
	signer, err := loadOrCreateHostSigner(cfg.HostKeyPEM, cfg.HostKeyPath)
	if err != nil {
		return nil, fmt.Errorf("ssh host key: %w", err)
	}

	s := &Server{
		cfg:    cfg,
		hostFP: ssh.FingerprintSHA256(signer.PublicKey()),
		sem:    make(chan struct{}, cfg.MaxSessions),
	}

	sshCfg := &ssh.ServerConfig{
		ServerVersion: "SSH-2.0-InterleafSSH_1.0",
		NoClientAuth:  true,
		PublicKeyCallback: func(conn ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			return s.authPublicKey(conn, key)
		},
		KeyboardInteractiveCallback: func(conn ssh.ConnMetadata, _ ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			return s.authKeyboardInteractive(conn)
		},
		NoClientAuthCallback: func(conn ssh.ConnMetadata) (*ssh.Permissions, error) {
			return s.authNone(conn)
		},
	}
	sshCfg.AddHostKey(signer)
	s.sshCfg = sshCfg

	ln, err := net.Listen("tcp", cfg.ListenAddr)
	if err != nil {
		return nil, err
	}
	s.listener = ln
	return s, nil
}

// Serve accepts SSH connections until ctx is cancelled or Close is called.
func (s *Server) Serve(ctx context.Context) error {
	go func() {
		<-ctx.Done()
		_ = s.listener.Close()
	}()
	for {
		rawConn, err := s.listener.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				s.wg.Wait()
				return nil
			}
			continue
		}
		select {
		case s.sem <- struct{}{}:
		default:
			_ = rawConn.Close()
			continue
		}
		s.wg.Add(1)
		go func(nc net.Conn) {
			defer func() {
				<-s.sem
				s.wg.Done()
			}()
			s.handleConn(ctx, nc)
		}(rawConn)
	}
}

// Close stops accepting new connections and waits for active sessions.
func (s *Server) Close() error {
	if s.listener != nil {
		return s.listener.Close()
	}
	return nil
}

func isHandoffUser(user string) bool {
	return strings.HasPrefix(user, "h1_") && len(user) >= 19 && len(user) <= 52
}

func isLiveSpaceUser(user string) bool {
	return strings.HasPrefix(user, "lf1.") && len(user) >= 40
}

func (s *Server) authPublicKey(conn ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
	user := strings.TrimSpace(conn.User())
	fp := ssh.FingerprintSHA256(key)
	ext := map[string]string{
		"fp":   fp,
		"user": user,
	}

	if s.cfg.LocalFile != "" {
		ext["mode"] = "local"
		return &ssh.Permissions{Extensions: ext}, nil
	}
	if isLiveSpaceUser(user) {
		ext["mode"] = "live"
		return &ssh.Permissions{Extensions: ext}, nil
	}
	if isHandoffUser(user) {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		auth, err := client.RedeemSSHHandoff(ctx, s.cfg.Origin, s.cfg.GatewaySecret, user, fp, "SSH key ("+key.Type()+")")
		if err != nil {
			return nil, fmt.Errorf("invalid or expired handoff code")
		}
		ext["mode"] = "remote"
		ext["token"] = auth.Token
		ext["actor_name"] = auth.User.Name
		if auth.BoundKey {
			ext["bound"] = "1"
		}
		return &ssh.Permissions{Extensions: ext}, nil
	}
	// Returning SSH key lookup against Worker D1 `ssh_keys`
	if s.cfg.Origin == "" || s.cfg.GatewaySecret == "" {
		return nil, errors.New("hosted SSH gateway not configured")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	auth, err := client.LookupSSHKey(ctx, s.cfg.Origin, s.cfg.GatewaySecret, fp)
	if err != nil {
		return nil, errors.New("unrecognized SSH key; generate a Quick Connect SSH command in Interleaf")
	}
	ext["mode"] = "remote"
	ext["token"] = auth.Token
	ext["actor_name"] = auth.User.Name
	return &ssh.Permissions{Extensions: ext}, nil
}

func (s *Server) authNone(conn ssh.ConnMetadata) (*ssh.Permissions, error) {
	user := strings.TrimSpace(conn.User())
	ext := map[string]string{"user": user}

	if s.cfg.LocalFile != "" {
		ext["mode"] = "local"
		return &ssh.Permissions{Extensions: ext}, nil
	}
	if isLiveSpaceUser(user) {
		ext["mode"] = "live"
		return &ssh.Permissions{Extensions: ext}, nil
	}
	// Reject `none` for `h1_...` handoff codes so SSH clients try `publickey` first
	// (binding their SSH key automatically), falling back to zero-prompt `keyboard-interactive`
	// only when the client has no SSH key at all.
	return nil, errors.New("SSH public key or Quick Connect code required")
}

func (s *Server) authKeyboardInteractive(conn ssh.ConnMetadata) (*ssh.Permissions, error) {
	user := strings.TrimSpace(conn.User())
	if !isHandoffUser(user) {
		return nil, errors.New("SSH public key or Quick Connect code required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	auth, err := client.RedeemSSHHandoff(ctx, s.cfg.Origin, s.cfg.GatewaySecret, user, "", "")
	if err != nil {
		return nil, errors.New("invalid or expired handoff code")
	}
	return &ssh.Permissions{
		Extensions: map[string]string{
			"user":       user,
			"mode":       "remote",
			"token":      auth.Token,
			"actor_name": auth.User.Name,
		},
	}, nil
}

func (s *Server) handleConn(ctx context.Context, rawConn net.Conn) {
	defer rawConn.Close()
	_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	sshConn, chans, reqs, err := ssh.NewServerConn(rawConn, s.sshCfg)
	if err != nil {
		return
	}
	_ = rawConn.SetDeadline(time.Time{})
	defer sshConn.Close()

	go ssh.DiscardRequests(reqs)

	for newChan := range chans {
		if newChan.ChannelType() != "session" {
			_ = newChan.Reject(ssh.UnknownChannelType, "only session channels are supported")
			continue
		}
		ch, chanReqs, err := newChan.Accept()
		if err != nil {
			continue
		}
		go s.handleSession(ctx, sshConn, ch, chanReqs)
	}
}

type staticReadOnlyStore struct {
	label string
	raw   string
}

func (s *staticReadOnlyStore) Info() store.Info {
	return store.Info{Kind: store.KindRemote, Label: s.label, Status: "Read-only"}
}
func (s *staticReadOnlyStore) Load(_ context.Context) (*leaf.Document, string, error) {
	return leaf.Parse(s.raw), s.raw, nil
}
func (s *staticReadOnlyStore) Refresh(_ context.Context) (*leaf.Document, string, bool, error) {
	return nil, "", false, nil
}
func (s *staticReadOnlyStore) Query(_ context.Context, expr string) (*leaf.QueryResult, error) {
	res := leaf.EvaluateQuery(leaf.Parse(s.raw), expr)
	return &res, nil
}
func (s *staticReadOnlyStore) ExportMarkdown(_ context.Context, wikilinks bool) (string, error) {
	return leaf.ExportMarkdown(leaf.Parse(s.raw), wikilinks), nil
}
func (s *staticReadOnlyStore) AppendFragment(_ context.Context, _ string) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}
func (s *staticReadOnlyStore) PatchFragment(_ context.Context, _ string) error {
	return errors.New("read-only live space")
}
func (s *staticReadOnlyStore) SaveDocument(_ context.Context, _ *leaf.Document) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}
func (s *staticReadOnlyStore) SaveRaw(_ context.Context, _ string) (*leaf.Document, string, error) {
	return nil, "", errors.New("read-only live space")
}
func (s *staticReadOnlyStore) Watch(_ context.Context, _ func(), _ func(string)) {}

func (s *Server) openSessionStore(ctx context.Context, perms *ssh.Permissions) (store.Store, editor.Options, error) {
	ext := map[string]string{}
	if perms != nil && perms.Extensions != nil {
		ext = perms.Extensions
	}
	user := ext["user"]
	mode := ext["mode"]
	opts := editor.Options{
		Theme:  s.cfg.DefaultTheme,
		SSHTag: "ssh",
	}
	if user != "" && !isHandoffUser(user) && !isLiveSpaceUser(user) {
		opts.SSHTag = "ssh:" + user
	}

	switch mode {
	case "local":
		st := store.NewLocalStore(s.cfg.LocalFile)
		if user != "" {
			if _, ok := leaf.ParseRef(user); ok {
				opts.InitialRef = user
			}
		}
		return st, opts, nil

	case "live":
		raw, err := client.FetchLiveSpace(ctx, s.cfg.Origin, user)
		if err != nil {
			return nil, opts, err
		}
		doc := leaf.Parse(raw)
		lbl := "live-space.leaf"
		if doc.Header.Title != nil && strings.TrimSpace(*doc.Header.Title) != "" {
			lbl = strings.TrimSpace(*doc.Header.Title)
		}
		opts.ReadOnly = true
		opts.SSHTag = "live-space"
		return &staticReadOnlyStore{label: lbl, raw: raw}, opts, nil

	case "remote":
		cl := client.New(s.cfg.Origin, ext["token"])
		st := store.NewRemoteStore(cl)
		if name := strings.TrimSpace(ext["actor_name"]); name != "" {
			opts.Actor = "human:" + sanitizeSlug(name)
		}
		if ext["bound"] == "1" {
			opts.SSHTag = "ssh key linked"
		}
		if strings.EqualFold(user, "spaces") {
			opts.OpenSpaces = true
		} else if user != "" && !isHandoffUser(user) {
			if _, ok := leaf.ParseRef(user); ok {
				opts.InitialRef = user
			}
		}
		// Build Spaces switcher options (writable study.leaf + hosted Live Spaces)
		spaces := []editor.SpaceOption{
			{
				ID:       "primary",
				Label:    "study.leaf (My Study)",
				ReadOnly: false,
				Load: func(lctx context.Context) (store.Store, *leaf.Document, string, error) {
					doc, raw, err := st.Load(lctx)
					return st, doc, raw, err
				},
			},
		}
		if shares, err := cl.ListLiveShares(ctx); err == nil {
			for _, sh := range shares {
				share := sh
				lbl := share.Title
				if lbl == "" {
					lbl = share.ScopeRef
				}
				if lbl == "" {
					lbl = "Live Space"
				}
				spaces = append(spaces, editor.SpaceOption{
					ID:       share.ID,
					Label:    lbl,
					ReadOnly: true,
					Load: func(lctx context.Context) (store.Store, *leaf.Document, string, error) {
						raw, err := client.FetchLiveSpace(lctx, s.cfg.Origin, share.Token)
						if err != nil {
							return nil, nil, "", err
						}
						ro := &staticReadOnlyStore{label: lbl, raw: raw}
						return ro, leaf.Parse(raw), raw, nil
					},
				})
			}
		}
		opts.Spaces = spaces
		return st, opts, nil
	default:
		return nil, opts, errors.New("unsupported session mode")
	}
}

func (s *Server) handleSession(ctx context.Context, conn *ssh.ServerConn, ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()

	var (
		mu       sync.Mutex
		cols     = 104
		rows     = 30
		prog     *tea.Program
		shellRun = false
	)

	for req := range reqs {
		switch req.Type {
		case "pty-req":
			w, h := parsePtyReqSize(req.Payload)
			if w >= 24 && h >= 6 {
				mu.Lock()
				cols, rows = w, h
				mu.Unlock()
			}
			_ = req.Reply(true, nil)

		case "env":
			_ = req.Reply(true, nil)

		case "window-change":
			w, h := parseWindowChangeSize(req.Payload)
			if w >= 24 && h >= 6 {
				mu.Lock()
				cols, rows = w, h
				p := prog
				mu.Unlock()
				if p != nil {
					p.Send(tea.WindowSizeMsg{Width: w, Height: h})
				}
			}
			_ = req.Reply(true, nil)

		case "exec":
			cmd := strings.TrimSpace(parseSSHString(req.Payload))
			_ = req.Reply(true, nil)
			code := s.runExec(ctx, conn.Permissions, ch, cmd)
			sendExitStatus(ch, code)
			return

		case "shell":
			if shellRun {
				_ = req.Reply(false, nil)
				continue
			}
			shellRun = true
			_ = req.Reply(true, nil)
			go func() {
				defer ch.Close()
				st, opts, err := s.openSessionStore(ctx, conn.Permissions)
				if err != nil {
					_, _ = fmt.Fprintf(ch.Stderr(), "interleaf: %v\r\n", err)
					sendExitStatus(ch, 1)
					return
				}
				err = editor.RunWithIO(st, opts, ch, ch, func(p *tea.Program) {
					mu.Lock()
					prog = p
					w, h := cols, rows
					mu.Unlock()
					go func() {
						time.Sleep(10 * time.Millisecond)
						p.Send(tea.WindowSizeMsg{Width: w, Height: h})
					}()
				})
				if err != nil {
					sendExitStatus(ch, 1)
					return
				}
				sendExitStatus(ch, 0)
			}()

		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

func (s *Server) runExec(ctx context.Context, perms *ssh.Permissions, ch ssh.Channel, cmd string) uint32 {
	st, _, err := s.openSessionStore(ctx, perms)
	if err != nil {
		_, _ = fmt.Fprintf(ch.Stderr(), "interleaf: %v\n", err)
		return 1
	}
	doc, raw, err := st.Load(ctx)
	if err != nil {
		_, _ = fmt.Fprintf(ch.Stderr(), "interleaf: %v\n", err)
		return 1
	}
	switch cmd {
	case "check", "info":
		_, _ = fmt.Fprintf(ch, "%s: %d artifacts, %d diagnostics\n", st.Info().Label, len(doc.Artifacts), len(doc.Diagnostics))
		for _, d := range doc.Diagnostics {
			_, _ = fmt.Fprintf(ch, "  line %d [%s %s]: %s\n", d.Line, d.Severity, d.Code, d.Message)
		}
		return 0
	case "fmt":
		_, _ = io.WriteString(ch, leaf.FormatSource(raw))
		return 0
	default:
		_, _ = io.WriteString(ch, raw)
		return 0
	}
}

func sendExitStatus(ch ssh.Channel, code uint32) {
	var buf [4]byte
	binary.BigEndian.PutUint32(buf[:], code)
	_, _ = ch.SendRequest("exit-status", false, buf[:])
}

func parseSSHString(b []byte) string {
	if len(b) < 4 {
		return ""
	}
	n := int(binary.BigEndian.Uint32(b[:4]))
	if n < 0 || 4+n > len(b) {
		return ""
	}
	return string(b[4 : 4+n])
}

func parsePtyReqSize(b []byte) (int, int) {
	if len(b) < 4 {
		return 0, 0
	}
	tLen := int(binary.BigEndian.Uint32(b[:4]))
	off := 4 + tLen
	if tLen < 0 || off+8 > len(b) {
		return 0, 0
	}
	w := int(binary.BigEndian.Uint32(b[off : off+4]))
	h := int(binary.BigEndian.Uint32(b[off+4 : off+8]))
	return w, h
}

func parseWindowChangeSize(b []byte) (int, int) {
	if len(b) < 8 {
		return 0, 0
	}
	return int(binary.BigEndian.Uint32(b[0:4])), int(binary.BigEndian.Uint32(b[4:8]))
}

func loadOrCreateHostSigner(pemEnv, keyPath string) (ssh.Signer, error) {
	if strings.TrimSpace(pemEnv) != "" {
		return ssh.ParsePrivateKey([]byte(pemEnv))
	}
	if strings.TrimSpace(keyPath) != "" {
		if raw, err := os.ReadFile(keyPath); err == nil && len(raw) > 0 {
			return ssh.ParsePrivateKey(raw)
		}
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(keyPath) != "" {
		if block, err := ssh.MarshalPrivateKey(priv, "interleaf-ssh"); err == nil {
			_ = os.WriteFile(keyPath, pem.EncodeToMemory(block), 0o600)
		}
	}
	return ssh.NewSignerFromKey(priv)
}

func sanitizeSlug(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else if r == ' ' {
			b.WriteByte('-')
		}
	}
	if b.Len() == 0 {
		return "reader"
	}
	return b.String()
}
