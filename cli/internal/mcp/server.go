// Package mcp implements a zero-dependency JSON-RPC 2.0 MCP server over stdio
// backed by store.Store — works 100% offline with any local `.leaf` file OR
// synced with a remote `/v1/leaf` server.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/dpshde/interleaf/cli/leaf"
	"github.com/dpshde/interleaf/cli/internal/store"
)

const ProtocolVersion = "2025-06-18"

const serverInstructions = "Interleaf manages the user's plain-text Bible study file (.leaf) using OSIS references (e.g. ROM.8.28, JHN.3.16-18, GEN.1). Strict human-AI provenance rule: AI-authored artifacts MUST carry `by ai:<agent-id>` and stay `proposed` until a human verifies them. Prefer `leaf_query` or `leaf_read` with a `ref` scope before reading the entire file, and use `leaf_propose` to append AI/source suggestions without modifying human notes."

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// Server serves MCP over newline-delimited JSON-RPC 2.0 stdio streams.
type Server struct {
	store   store.Store
	version string
}

// NewServer constructs an MCP stdio server backed by LocalStore or RemoteStore.
func NewServer(st store.Store) *Server {
	return &Server{store: st, version: "0.1.0"}
}

// SetVersion configures the serverInfo version advertised during MCP `initialize`.
func (s *Server) SetVersion(v string) *Server {
	if strings.TrimSpace(v) != "" {
		s.version = strings.TrimSpace(v)
	}
	return s
}

// ServeStdio reads JSON-RPC messages from in and writes replies to out until EOF or ctx cancel.
func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 0, 64*1024), 10*1024*1024)
	enc := json.NewEncoder(out)

	for scanner.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = enc.Encode(rpcResponse{
				JSONRPC: "2.0",
				ID:      json.RawMessage("null"),
				Error:   &rpcError{Code: -32700, Message: "Parse error: invalid JSON"},
			})
			continue
		}
		resp := s.handle(ctx, req)
		if resp != nil {
			if err := enc.Encode(resp); err != nil {
				return err
			}
		}
	}
	return scanner.Err()
}

func (s *Server) handle(ctx context.Context, req rpcRequest) *rpcResponse {
	// Notifications have no id
	if len(req.ID) == 0 {
		return nil
	}
	switch req.Method {
	case "initialize":
		var initParams struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &initParams)
		negotiated := ProtocolVersion
		switch strings.TrimSpace(initParams.ProtocolVersion) {
		case "2025-06-18", "2025-03-26", "2024-11-05":
			negotiated = strings.TrimSpace(initParams.ProtocolVersion)
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": negotiated,
				"capabilities": map[string]any{
					"tools":     map[string]any{"listChanged": false},
					"resources": map[string]any{"subscribe": false, "listChanged": false},
					"prompts":   map[string]any{"listChanged": false},
				},
				"serverInfo":   map[string]any{"name": "interleaf", "version": s.version},
				"instructions": serverInstructions,
			},
		}
	case "ping":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}
	case "tools/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"tools": toolSpecs()}}
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{Code: -32602, Message: "Invalid tool params"}}
		}
		if p.Arguments == nil {
			p.Arguments = map[string]any{}
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: s.callTool(ctx, p.Name, p.Arguments)}
	case "resources/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"resources": resourceSpecs()}}
	case "resources/read":
		var p struct {
			URI string `json:"uri"`
		}
		_ = json.Unmarshal(req.Params, &p)
		return s.readResource(ctx, req.ID, p.URI)
	case "prompts/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"prompts": promptSpecs()}}
	case "prompts/get":
		var p struct {
			Name      string            `json:"name"`
			Arguments map[string]string `json:"arguments"`
		}
		_ = json.Unmarshal(req.Params, &p)
		return s.getPrompt(req.ID, p.Name, p.Arguments)
	default:
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "Method not found: " + req.Method},
		}
	}
}

func (s *Server) callTool(ctx context.Context, name string, args map[string]any) map[string]any {
	tctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	switch name {
	case "leaf_validate":
		src := strArg(args, "source")
		if strings.TrimSpace(src) == "" {
			return toolErr("`source` cannot be empty.")
		}
		parsed := leaf.Parse(src)
		sum := parsed.Summary()
		out := map[string]any{
			"valid":       sum.Errors == 0,
			"artifacts":   len(parsed.VisibleArtifacts()),
			"chains":      sum.Chains,
			"rules":       sum.Rules,
			"diagnostics": parsed.Diagnostics,
		}
		return toolJSON(out)

	case "leaf_summary":
		doc, _, err := s.store.Load(tctx)
		if err != nil {
			return toolErr(err.Error())
		}
		info := s.store.Info()
		sum := doc.Summary()
		out := map[string]any{
			"source": info.Target,
			"kind":   info.Kind,
			"rev":    info.Rev,
			"etag":   info.ETag,
			"header": doc.Header,
			"counts": map[string]int{
				"marks": sum.Marks, "notes": sum.Notes, "xrefs": sum.Xrefs,
				"reads": sum.Reads, "chains": sum.Chains, "rules": sum.Rules,
			},
			"provenance": map[string]int{
				"proposed":        sum.Proposed,
				"humanVerifiedAI": sum.Verified,
			},
			"diagnostics": len(doc.Diagnostics),
		}
		return toolJSON(out)

	case "leaf_read":
		format := strArg(args, "format")
		if format == "" {
			format = "leaf"
		}
		if ref := leaf.NormalizeRef(strArg(args, "ref")); ref != "" {
			q, err := s.store.Query(tctx, "artifacts where ref in "+ref)
			if err != nil {
				return toolErr(err.Error())
			}
			return toolJSON(map[string]any{
				"etag":  s.store.Info().ETag,
				"ref":   ref,
				"ok":    q.OK,
				"count": q.Count,
				"items": q.Items,
			})
		}
		if format == "markdown" {
			wikilinks, _ := args["wikilinks"].(bool)
			md, err := s.store.ExportMarkdown(tctx, wikilinks)
			if err != nil {
				return toolErr(err.Error())
			}
			return toolText(md)
		}
		doc, raw, err := s.store.Load(tctx)
		if err != nil {
			return toolErr(err.Error())
		}
		switch format {
		case "json":
			return toolJSON(doc)
		case "canonical":
			return toolText(leaf.Format(doc))
		default:
			return toolText(raw)
		}

	case "leaf_query":
		q := strings.TrimSpace(strArg(args, "query"))
		if q == "" {
			return toolErr("`query` is required.")
		}
		res, err := s.store.Query(tctx, q)
		if err != nil {
			return toolErr(err.Error())
		}
		return toolJSON(res)

	case "leaf_propose":
		frag, err := buildProposalFragment(args)
		if err != nil {
			return toolErr(err.Error())
		}
		if v := leaf.ValidateProposal(frag); !v.OK {
			msg := v.Error
			if msg == "" {
				msg = "proposal validation failed"
			}
			return toolErr(msg)
		}
		doc, _, err := s.store.AppendFragment(tctx, frag)
		if err != nil {
			return toolErr(err.Error())
		}
		info := s.store.Info()
		return toolJSON(map[string]any{
			"ok":       true,
			"rev":      info.Rev,
			"etag":     info.ETag,
			"proposed": doc.Summary().Proposed,
		})

	case "leaf_patch":
		frag := strArg(args, "fragment")
		if strings.TrimSpace(frag) == "" {
			return toolErr("`fragment` cannot be empty.")
		}
		doc, _, err := s.store.AppendFragment(tctx, frag)
		if err != nil {
			return toolErr(err.Error())
		}
		info := s.store.Info()
		return toolJSON(map[string]any{
			"ok":        true,
			"rev":       info.Rev,
			"etag":      info.ETag,
			"artifacts": len(doc.VisibleArtifacts()),
		})

	case "leaf_put":
		src := strArg(args, "source")
		if strings.TrimSpace(src) == "" {
			return toolErr("`source` cannot be empty.")
		}
		if want := strings.TrimSpace(strArg(args, "if_match")); want != "" && want != "*" {
			if _, _, err := s.store.Load(tctx); err != nil {
				return toolErr(err.Error())
			}
			cur := s.store.Info().ETag
			norm := func(e string) string { return strings.Trim(strings.TrimPrefix(strings.TrimSpace(e), "W/"), `"`) }
			if cur != "" && norm(want) != norm(cur) {
				return toolErr(fmt.Sprintf("Precondition failed: if_match %s does not match current ETag %s. Re-read with leaf_read before retrying.", want, cur))
			}
		}
		allowShrink, _ := args["allow_shrink"].(bool)
		var (
			doc *leaf.Document
			err error
		)
		if rs, ok := s.store.(*store.RemoteStore); ok && allowShrink {
			doc, _, err = rs.SaveRawWithShrink(tctx, src, true)
		} else {
			doc, _, err = s.store.SaveRaw(tctx, src)
		}
		if err != nil {
			return toolErr(err.Error())
		}
		info := s.store.Info()
		return toolJSON(map[string]any{
			"ok":        true,
			"rev":       info.Rev,
			"etag":      info.ETag,
			"artifacts": len(doc.VisibleArtifacts()),
		})

	default:
		return toolErr("Unknown tool: " + name)
	}
}

func (s *Server) readResource(ctx context.Context, id json.RawMessage, uri string) *rpcResponse {
	tctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	var (
		mime string
		text string
		err  error
	)
	switch uri {
	case "leaf://me/study.leaf":
		mime = "text/plain"
		_, text, err = s.store.Load(tctx)
	case "leaf://me/study.json":
		mime = "application/json"
		var doc *leaf.Document
		doc, _, err = s.store.Load(tctx)
		if err == nil {
			b, _ := json.MarshalIndent(doc, "", "  ")
			text = string(b)
		}
	case "leaf://me/study.md":
		mime = "text/markdown"
		text, err = s.store.ExportMarkdown(tctx, false)
	default:
		return &rpcResponse{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: -32602, Message: "Unknown resource URI: " + uri}}
	}
	if err != nil {
		return &rpcResponse{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: -32001, Message: err.Error()}}
	}
	return &rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result: map[string]any{
			"contents": []map[string]any{{"uri": uri, "mimeType": mime, "text": text}},
		},
	}
}

func (s *Server) getPrompt(id json.RawMessage, name string, args map[string]string) *rpcResponse {
	switch name {
	case "study_passage":
		ref := leaf.NormalizeRef(args["ref"])
		if ref == "" {
			ref = "ROM.8.28"
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"description": "Study " + ref + " with strict human-AI provenance in Interleaf.",
				"messages": []map[string]any{{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": fmt.Sprintf(`First call leaf_read with ref="%s" to inspect my existing notes, highlights, and cross-references. Then suggest concise cross-references or margin notes using leaf_propose with by ai:<your-name> (never overwrite or verify my human notes).`, ref),
					},
				}},
			},
		}
	case "review_proposals":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"description": "Review AI-proposed artifacts awaiting human verification.",
				"messages": []map[string]any{{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": `Call leaf_query with query="artifacts where by = ai:* and verified = none" and present each proposed artifact grouped by passage reference so I can decide which ones to verify or discard.`,
					},
				}},
			},
		}
	default:
		return &rpcResponse{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: -32602, Message: "Unknown prompt: " + name}}
	}
}

func buildProposalFragment(args map[string]any) (string, error) {
	if frag := strings.TrimSpace(strArg(args, "fragment")); frag != "" {
		return frag, nil
	}
	actor := strings.TrimSpace(strArg(args, "actor"))
	if actor == "" {
		actor = "ai:mcp"
	}
	if !strings.HasPrefix(actor, "ai:") && !strings.HasPrefix(actor, "source:") && !strings.HasPrefix(actor, "tool:") {
		return "", fmt.Errorf("leaf_propose actor must start with 'ai:', 'tool:', or 'source:' (got %q)", actor)
	}
	ref := leaf.NormalizeRef(strArg(args, "ref"))
	kind := strings.ToLower(strings.TrimSpace(strArg(args, "kind")))
	if ref == "" || kind == "" {
		return "", fmt.Errorf("provide either `fragment` or structured `ref` + `kind` ('note', 'mark', or 'xref')")
	}
	var tags []string
	if rawTags, ok := args["tags"].([]any); ok {
		for _, rt := range rawTags {
			if ts, ok := rt.(string); ok {
				if nt := leaf.NormalizeTag(ts); nt != "" {
					tags = append(tags, nt)
				}
			}
		}
	}
	tagPart := ""
	if len(tags) > 0 {
		tagPart = " " + strings.Join(tags, " ")
	}

	var stmt string
	switch kind {
	case "note":
		text := strings.TrimSpace(strArg(args, "text"))
		if text == "" {
			return "", fmt.Errorf("`text` is required when kind = 'note'")
		}
		var b strings.Builder
		b.WriteString("  note:" + tagPart + "\n")
		for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
			if strings.TrimSpace(line) == "" {
				b.WriteByte('\n')
			} else {
				b.WriteString("    " + line + "\n")
			}
		}
		stmt = b.String()
	case "mark":
		style := strings.ToLower(strings.TrimSpace(strArg(args, "style")))
		if style == "" {
			style = "gold"
		}
		quote := strings.TrimSpace(strArg(args, "quote"))
		if quote != "" {
			stmt = fmt.Sprintf("  mark %s %q%s\n", style, quote, tagPart)
		} else {
			stmt = fmt.Sprintf("  mark %s%s\n", style, tagPart)
		}
	case "xref":
		to := leaf.NormalizeRef(strArg(args, "to"))
		if to == "" {
			return "", fmt.Errorf("`to` OSIS reference is required when kind = 'xref'")
		}
		arrow := "->"
		if bidir, _ := args["bidirectional"].(bool); bidir {
			arrow = "<->"
		}
		rel := strings.ToLower(strings.TrimSpace(strArg(args, "rel")))
		meta := ""
		if rel != "" && rel != "see" {
			meta = fmt.Sprintf(" [rel %s]", rel)
		}
		stmt = fmt.Sprintf("  xref %s %s%s\n", arrow, to, meta)
	default:
		return "", fmt.Errorf("unsupported kind %q (use note, mark, or xref)", kind)
	}
	return leaf.BuildFragment(actor, ref, stmt), nil
}

func strArg(args map[string]any, key string) string {
	if v, ok := args[key].(string); ok {
		return v
	}
	return ""
}

func toolText(text string) map[string]any {
	return map[string]any{"content": []map[string]any{{"type": "text", "text": text}}}
}

func toolJSON(v any) map[string]any {
	b, _ := json.MarshalIndent(v, "", "  ")
	return map[string]any{"content": []map[string]any{{"type": "text", "text": string(b)}}}
}

func toolErr(msg string) map[string]any {
	return map[string]any{"isError": true, "content": []map[string]any{{"type": "text", "text": msg}}}
}

func toolSpecs() []map[string]any {
	return []map[string]any{
		{
			"name":        "leaf_summary",
			"description": "Return document header, revision/ETag, artifact/chain/rule counts, and pending AI proposals.",
			"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			"name":        "leaf_read",
			"description": "Read the .leaf study file (leaf, canonical, json, or markdown) or filter by OSIS `ref` scope.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"format":    map[string]any{"type": "string", "enum": []string{"leaf", "canonical", "json", "markdown"}},
					"ref":       map[string]any{"type": "string"},
					"wikilinks": map[string]any{"type": "boolean"},
				},
			},
		},
		{
			"name":        "leaf_query",
			"description": "Evaluate a Part II .leaf query expression (e.g. `notes where ref in ROM.8`).",
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"query"},
				"properties": map[string]any{"query": map[string]any{"type": "string"}},
			},
		},
		{
			"name":        "leaf_validate",
			"description": "Validate a .leaf snippet or document without saving, returning diagnostics.",
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"source"},
				"properties": map[string]any{"source": map[string]any{"type": "string"}},
			},
		},
		{
			"name":        "leaf_propose",
			"description": "Safely append AI- or source-attributed proposals (`by ai:*` or `by source:*`, never human-verified).",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"fragment":      map[string]any{"type": "string"},
					"actor":         map[string]any{"type": "string"},
					"ref":           map[string]any{"type": "string"},
					"kind":          map[string]any{"type": "string", "enum": []string{"note", "mark", "xref"}},
					"text":          map[string]any{"type": "string"},
					"style":         map[string]any{"type": "string"},
					"quote":         map[string]any{"type": "string"},
					"to":            map[string]any{"type": "string"},
					"rel":           map[string]any{"type": "string"},
					"bidirectional": map[string]any{"type": "boolean"},
					"tags":          map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				},
			},
		},
		{
			"name":        "leaf_patch",
			"description": "Additively union-merge a .leaf fragment.",
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"fragment"},
				"properties": map[string]any{"fragment": map[string]any{"type": "string"}},
			},
		},
		{
			"name":        "leaf_put",
			"description": "Replace or edit the full .leaf document. Pass allow_shrink=true only to explicitly confirm a catastrophic shrink (>=20 entries & >=25% dropped).",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"source"},
				"properties": map[string]any{
					"source":       map[string]any{"type": "string"},
					"if_match":     map[string]any{"type": "string"},
					"allow_shrink": map[string]any{"type": "boolean"},
				},
			},
		},
	}
}

func resourceSpecs() []map[string]any {
	return []map[string]any{
		{"uri": "leaf://me/study.leaf", "name": "Personal .leaf Study File", "mimeType": "text/plain"},
		{"uri": "leaf://me/study.json", "name": "Parsed .leaf Study AST (JSON)", "mimeType": "application/json"},
		{"uri": "leaf://me/study.md", "name": "Study File Markdown Export", "mimeType": "text/markdown"},
	}
}

func promptSpecs() []map[string]any {
	return []map[string]any{
		{
			"name":        "study_passage",
			"description": "Inspect existing .leaf artifacts for a passage and draft clearly attributed AI proposals.",
			"arguments":   []map[string]any{{"name": "ref", "required": true}},
		},
		{
			"name":        "review_proposals",
			"description": "List AI-proposed artifacts awaiting human verification.",
			"arguments":   []map[string]any{},
		},
	}
}
