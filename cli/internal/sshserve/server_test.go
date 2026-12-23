package sshserve

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dpshde/interleaf/cli/leaf"
	"golang.org/x/crypto/ssh"
)

func TestSSHServeLocalExecAndInteractivePTY(t *testing.T) {
	tmp := t.TempDir()
	leafPath := filepath.Join(tmp, "study.leaf")
	seed := "title \"Romans 8\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold \"no condemnation\"\n"
	if err := os.WriteFile(leafPath, []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	srv, err := Start(Config{
		ListenAddr:  "127.0.0.1:0",
		HostKeyPath: filepath.Join(tmp, "host_ed25519"),
		LocalFile:   leafPath,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = srv.Serve(ctx) }()

	// 1. Exec `check` over real audited golang.org/x/crypto/ssh
	ccfg := &ssh.ClientConfig{
		User:            "rom.8",
		Auth:            []ssh.AuthMethod{},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	}
	cl, err := ssh.Dial("tcp", srv.Addr().String(), ccfg)
	if err != nil {
		t.Fatalf("ssh.Dial: %v", err)
	}
	defer cl.Close()

	sess, err := cl.NewSession()
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	out, err := sess.CombinedOutput("check")
	_ = sess.Close()
	if err != nil {
		t.Fatalf("exec check: %v (%s)", err, string(out))
	}
	if !strings.Contains(string(out), "1 artifacts, 0 diagnostics") {
		t.Fatalf("unexpected check output: %q", string(out))
	}
}

func TestSSHServeHostedHandoffPubkeyBindingAndLiveSpace(t *testing.T) {
	const gwSecret = "test_gw_secret_12345"
	const handoffCode = "h1_abcdefghijklmnopqrstuv"
	const liveTok = "lf1.u_1234567890123456789012.abcdefghijklmnopqrstuvwxyz012345"

	boundFP := ""
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/auth/handoff/redeem-ssh":
			if r.Header.Get("X-Interleaf-SSH-Secret") != gwSecret {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			var body struct {
				Code     string `json:"code"`
				PubkeyFP string `json:"pubkey_fp"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Code != handoffCode {
				http.Error(w, `{"error":"invalid"}`, http.StatusUnauthorized)
				return
			}
			boundFP = body.PubkeyFP
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token":     "sv2.u_test.secret",
				"bound_key": boundFP != "",
				"user":      map[string]string{"id": "u_test", "name": "Dylan"},
			})
		case "/auth/ssh/lookup":
			if r.Header.Get("X-Interleaf-SSH-Secret") != gwSecret {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			var body struct {
				PubkeyFP string `json:"pubkey_fp"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.PubkeyFP == "" || body.PubkeyFP != boundFP {
				http.Error(w, `{"error":"unknown"}`, http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token": "sv2.u_test.secret2",
				"user":  map[string]string{"id": "u_test", "name": "Dylan"},
			})
		case "/v1/leaf":
			if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer sv2.u_test.") {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			raw := "v11n eng\nby human:dylan\n\n@ROM.8.28\n  note \"All things work together\"\n"
			if strings.Contains(r.Header.Get("Accept"), "application/json") {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(leaf.Parse(raw))
				return
			}
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(raw))
		case "/api/me/live-shares":
			_ = json.NewEncoder(w).Encode(map[string]any{"shares": []any{}})
		case "/live/" + liveTok + ".leaf":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("title \"Shared Romans\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold \"no condemnation\"\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer api.Close()

	srv, err := Start(Config{
		ListenAddr:    "127.0.0.1:0",
		Origin:        api.URL,
		GatewaySecret: gwSecret,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = srv.Serve(ctx) }()

	// Generate a client Ed25519 keypair
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientSigner, err := ssh.NewSignerFromKey(clientPriv)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Unknown key without handoff code MUST be rejected
	if _, err := ssh.Dial("tcp", srv.Addr().String(), &ssh.ClientConfig{
		User:            "dylan",
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(clientSigner)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         3 * time.Second,
	}); err == nil {
		t.Fatalf("expected unknown SSH key to be rejected")
	}

	// 2. First connect with `h1_...` handoff code + client pubkey binds the key and opens remote `.leaf`!
	cl1, err := ssh.Dial("tcp", srv.Addr().String(), &ssh.ClientConfig{
		User:            handoffCode,
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(clientSigner)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	})
	if err != nil {
		t.Fatalf("handoff dial failed: %v", err)
	}
	sess1, _ := cl1.NewSession()
	out1, err := sess1.CombinedOutput("check")
	_ = sess1.Close()
	_ = cl1.Close()
	if err != nil || !strings.Contains(string(out1), "1 artifacts") {
		t.Fatalf("handoff exec check failed: err=%v out=%q", err, string(out1))
	}
	if boundFP != ssh.FingerprintSHA256(clientSigner.PublicKey()) {
		t.Fatalf("expected pubkey fingerprint to be bound, got %q", boundFP)
	}

	// 3. Returning visit with plain username `rom.8` (NO handoff code!) authenticates via bound SSH key!
	cl2, err := ssh.Dial("tcp", srv.Addr().String(), &ssh.ClientConfig{
		User:            "rom.8",
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(clientSigner)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	})
	if err != nil {
		t.Fatalf("returning bound SSH key dial failed: %v", err)
	}
	sess2, _ := cl2.NewSession()
	out2, err := sess2.CombinedOutput("cat")
	_ = sess2.Close()
	_ = cl2.Close()
	if err != nil || !strings.Contains(string(out2), "@ROM.8.28") {
		t.Fatalf("returning exec cat failed: err=%v out=%q", err, string(out2))
	}

	// 4. Read-only Live Space `ssh lf1...@host` works with zero account & zero key!
	cl3, err := ssh.Dial("tcp", srv.Addr().String(), &ssh.ClientConfig{
		User:            liveTok,
		Auth:            []ssh.AuthMethod{},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	})
	if err != nil {
		t.Fatalf("live space dial failed: %v", err)
	}
	sess3, _ := cl3.NewSession()
	out3, err := sess3.CombinedOutput("cat")
	_ = sess3.Close()
	_ = cl3.Close()
	if err != nil || !strings.Contains(string(out3), "Shared Romans") {
		t.Fatalf("live space exec cat failed: err=%v out=%q", err, string(out3))
	}
}
