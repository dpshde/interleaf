/**
 * Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 server for Interleaf (`/mcp`).
 *
 * Implements MCP 2025-03-26 / 2025-06-18 over stateless Streamable HTTP:
 *   - Unauthenticated requests return `401` with RFC 9728 `WWW-Authenticate` header
 *     pointing to `/.well-known/oauth-protected-resource` for zero-config OAuth 2.1 + PKCE.
 *   - Every read/query/write delegates straight to the authenticated user's `UserLeafDO`
 *     `/v1/leaf` endpoint using the caller's exact credentials, so `leaf:read`, `leaf:propose`,
 *     `leaf:write`, `leaf_rev`, `ETag`, Rust WASM 3-way merges, and live WS pokes stay 100% unified.
 */
import {
  CORS_HEADERS,
  cookieWriteOriginError,
  corsHeadersFor,
  extractTokenFromRequest,
  withRequestCors,
} from "./auth/clients";
import type { AuthEnv } from "./auth/types";
import { parseDocumentWasm, validateProposalWasm } from "./wasm";

const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.has(requested.trim())) {
    return requested.trim();
  }
  return MCP_PROTOCOL_VERSION;
}

function mcpResponse(
  request: Request,
  body: string | null,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return withRequestCors(
    new Response(body, {
      status,
      headers: {
        ...CORS_HEADERS,
        "cache-control": "no-store",
        ...extraHeaders,
      },
    }),
    request,
  );
}

const MCP_INSTRUCTIONS = [
  "Interleaf manages the user's personal plain-text Bible study file (.leaf) using OSIS references (e.g., ROM.8.28, JHN.3.16-18, GEN.1).",
  "Strict human-AI provenance rule: AI-authored artifacts MUST carry `by ai:<agent-id>` and stay `proposed` until a human explicitly verifies them. Never impersonate `human:*` or stamp `verified`.",
  "Prefer `leaf_query` or `leaf_read` with a `ref` scope (e.g., `ROM.8`) before reading the full document.",
  "Use `leaf_propose` to suggest AI notes, highlights, or cross-references safely (works with narrow `leaf:propose` tokens and never edits or deletes human work).",
].join(" ");

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MCP_TOOLS = [
  {
    name: "leaf_summary",
    description:
      "Return the user's .leaf document header, current ETag revision, counts of marks/notes/xrefs/reads/chains/rules, and how many AI-proposed artifacts await human verification.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_read",
    description:
      "Read the user's .leaf study file as raw .leaf text, canonical .leaf, structured SPEC.md JSON AST, or clean Markdown. Pass `ref` (e.g. `ROM.8` or `JHN.3.16`) to return only artifacts in that scope without loading the full file.",
    inputSchema: {
      type: "object",
      properties: {
        format: {
          type: "string",
          enum: ["leaf", "canonical", "json", "markdown"],
          default: "leaf",
          description: "Output representation.",
        },
        ref: {
          type: "string",
          description: "Optional OSIS book, chapter, or verse scope (e.g. ROM.8, JHN.3.16) to filter artifacts.",
        },
        wikilinks: {
          type: "boolean",
          default: false,
          description: "When format is `markdown`, emit Obsidian [[REF]] wikilinks.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_query",
    description:
      "Evaluate a Part II Interleaf query expression (e.g. `notes where ref in ROM.8`, `marks where tag = #grace`, `artifacts where trusted = false`) via the canonical Rust WASM engine.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, description: "Part II .leaf query expression." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_validate",
    description:
      "Parse and validate a .leaf snippet or document via Rust WASM without saving, returning any diagnostics (E001-E019) and artifact counts.",
    inputSchema: {
      type: "object",
      required: ["source"],
      properties: {
        source: { type: "string", minLength: 1, description: "UTF-8 .leaf source to validate." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_propose",
    description:
      "Safely append AI-, tool-, or source-attributed study proposals to the user's .leaf file via additive PATCH /v1/leaf. Works with `leaf:propose` or `leaf:write` tokens. Cannot edit, delete, or verify human artifacts. Provide either a raw `.leaf` `fragment` (attributed to `by ai:<id>`, `by tool:<id>`, `by source:<id>`, or mediated `[via tool:<id>]` / `[via ai:<id>]`) OR structured fields (`ref`, `kind`, `text`/`style`/`to`).",
    inputSchema: {
      type: "object",
      properties: {
        fragment: {
          type: "string",
          description: "Raw .leaf fragment attributed to `by ai:<id>`, `by tool:<id>`, `by source:<id>`, or mediated `[via tool:<id>]` / `[via ai:<id>]`.",
        },
        actor: {
          type: "string",
          default: "ai:mcp",
          description: "Actor attribution (`ai:<id>`, `tool:<id>`, or `source:<id>`) used when building from structured fields.",
        },
        ref: { type: "string", description: "OSIS passage reference (e.g. ROM.8.28)." },
        kind: { type: "string", enum: ["note", "mark", "xref"], description: "Artifact kind for structured shorthand." },
        text: { type: "string", description: "Margin note text (when kind = note)." },
        style: {
          type: "string",
          enum: ["gold", "blue", "green", "pink", "purple", "orange", "underline"],
          description: "Highlight style (when kind = mark).",
        },
        quote: { type: "string", description: "Optional quoted phrase (when kind = mark)." },
        to: { type: "string", description: "Target OSIS reference (when kind = xref)." },
        rel: {
          type: "string",
          enum: ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"],
          default: "see",
        },
        bidirectional: { type: "boolean", default: false },
        tags: { type: "array", items: { type: "string" } },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_patch",
    description:
      "Additively union-merge a trusted `.leaf` fragment via PATCH /v1/leaf (requires `leaf:write`). Supports human highlights, notes, cross-references, and chapter read logs without needing a prior GET.",
    inputSchema: {
      type: "object",
      required: ["fragment"],
      properties: {
        fragment: { type: "string", minLength: 1, description: "Valid .leaf fragment." },
        idempotency_key: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_put",
    description:
      "Replace or edit the full `.leaf` document via PUT /v1/leaf with optimistic concurrency (`if_match` ETag required; requires `leaf:write`). Performs server-side 3-way semantic merge across the byte-budgeted revision window (up to 64 revisions) or returns 412 conflict details. Catastrophic shrinks (dropping >=20 entries and >=25% of the study) return 409 unless `allow_shrink: true` is explicitly passed.",
    inputSchema: {
      type: "object",
      required: ["source", "if_match"],
      properties: {
        source: { type: "string", minLength: 1, description: "Complete UTF-8 .leaf document." },
        if_match: { type: "string", minLength: 1, description: 'Quoted ETag from leaf_summary or leaf_read (e.g. `"14"`).' },
        idempotency_key: { type: "string" },
        allow_shrink: {
          type: "boolean",
          default: false,
          description: "Set true only to explicitly confirm a catastrophic shrink (>=20 entries and >=25% dropped).",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
] as const;

const MCP_RESOURCES = [
  {
    uri: "leaf://me/study.leaf",
    name: "Personal .leaf Study File",
    description: "Complete personal Interleaf Bible study file in raw plain-text .leaf format.",
    mimeType: "text/plain",
  },
  {
    uri: "leaf://me/study.json",
    name: "Parsed .leaf Study AST (JSON)",
    description: "Structured SPEC.md ParsedDocument JSON (header, artifacts, chains, rules, diagnostics).",
    mimeType: "application/json",
  },
  {
    uri: "leaf://me/study.md",
    name: "Study File Markdown Export",
    description: "Clean human-readable Markdown export of the personal .leaf study file.",
    mimeType: "text/markdown",
  },
] as const;

const MCP_PROMPTS = [
  {
    name: "study_passage",
    description: "Inspect existing .leaf study artifacts for a passage and draft clearly attributed AI proposals.",
    arguments: [
      {
        name: "ref",
        description: "OSIS passage reference (e.g. ROM.8.28 or PSA.23).",
        required: true,
      },
    ],
  },
  {
    name: "review_proposals",
    description: "List unverified AI-proposed artifacts awaiting human verification.",
    arguments: [],
  },
] as const;

function escapeLeafQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function buildProposalFragmentFromArgs(args: Record<string, unknown>): { fragment: string } | { error: string } {
  if (typeof args.fragment === "string" && args.fragment.trim()) {
    return { fragment: args.fragment };
  }
  const actor = typeof args.actor === "string" && args.actor.trim() ? args.actor.trim() : "ai:mcp";
  if (!actor.startsWith("ai:") && !actor.startsWith("source:") && !actor.startsWith("tool:")) {
    return { error: "leaf_propose actor must start with 'ai:', 'tool:', or 'source:' (never 'human:')." };
  }
  const ref = typeof args.ref === "string" ? args.ref.trim().toUpperCase() : "";
  const kind = typeof args.kind === "string" ? args.kind.trim().toLowerCase() : "";
  if (!ref || !kind) {
    return { error: "Provide either `fragment` or structured `ref` + `kind` ('note', 'mark', or 'xref')." };
  }
  const tags = Array.isArray(args.tags)
    ? args.tags
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => (t.trim().startsWith("#") ? t.trim() : `#${t.trim()}`))
    : [];
  const tagPart = tags.length > 0 ? ` ${tags.join(" ")}` : "";

  let stmt = "";
  if (kind === "note") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    if (!text) return { error: "`text` is required when kind = 'note'." };
    const indented = text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => (l.trim() ? `    ${l}` : ""))
      .join("\n");
    stmt = `  note:${tagPart}\n${indented}\n`;
  } else if (kind === "mark") {
    const style = typeof args.style === "string" ? args.style.trim().toLowerCase() : "gold";
    const quote = typeof args.quote === "string" && args.quote.trim() ? ` "${escapeLeafQuoted(args.quote.trim())}"` : "";
    stmt = `  mark ${style}${quote}${tagPart}\n`;
  } else if (kind === "xref") {
    const to = typeof args.to === "string" ? args.to.trim().toUpperCase() : "";
    if (!to) return { error: "`to` OSIS reference is required when kind = 'xref'." };
    const arrow = args.bidirectional === true ? "<->" : "->";
    const rel = typeof args.rel === "string" && args.rel.trim() && args.rel !== "see" ? ` [rel ${args.rel.trim()}]` : "";
    stmt = `  xref ${arrow} ${to}${rel}\n`;
  } else {
    return { error: `Unsupported kind '${kind}' (use 'note', 'mark', or 'xref').` };
  }

  return { fragment: `by ${actor}\n\n@${ref}\n${stmt}` };
}

function toolOk(text: string, structuredContent?: Record<string, unknown>) {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function toolErr(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function forwardAuthHeaders(orig: Request, extra: Record<string, string> = {}): Headers {
  const h = new Headers(extra);
  const auth = orig.headers.get("authorization");
  if (auth) h.set("authorization", auth);
  const cookie = orig.headers.get("cookie");
  if (cookie) h.set("cookie", cookie);
  return h;
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  request: Request,
  origin: string,
  stub: { fetch(req: Request): Promise<Response> },
): Promise<unknown> {
  if (name === "leaf_validate") {
    const source = typeof args.source === "string" ? args.source : "";
    if (!source.trim()) return toolErr("`source` cannot be empty.");
    const parsed = parseDocumentWasm(source);
    const errors = parsed.diagnostics.filter((d) => d.severity === "error");
    const summary = {
      valid: errors.length === 0,
      artifacts: parsed.artifacts.length,
      chains: parsed.chains.length,
      rules: parsed.rules.length,
      diagnostics: parsed.diagnostics,
    };
    return toolOk(JSON.stringify(summary, null, 2), summary);
  }

  if (name === "leaf_summary") {
    const res = await stub.fetch(
      new Request(`${origin}/v1/leaf`, {
        headers: forwardAuthHeaders(request, { accept: "application/json" }),
      }),
    );
    if (!res.ok) return toolErr(`GET /v1/leaf failed (${res.status}): ${await res.text()}`);
    const etag = res.headers.get("etag") ?? '"0"';
    const doc = (await res.json()) as {
      rev: number;
      header: Record<string, unknown>;
      artifacts: Array<{ kind: string; id: string; blame: { by: string; status: string; verifiedBy: string | null } }>;
      chains: unknown[];
      rules: unknown[];
      diagnostics: unknown[];
    };
    let marks = 0;
    let notes = 0;
    let xrefs = 0;
    let reads = 0;
    let proposed = 0;
    let verifiedAI = 0;
    for (const a of doc.artifacts ?? []) {
      if (a.kind === "xref" && a.id?.startsWith("chain:")) continue;
      if (a.kind === "mark") marks++;
      else if (a.kind === "note") notes++;
      else if (a.kind === "xref") xrefs++;
      else if (a.kind === "read") reads++;
      if (a.blame?.status === "proposed" || (a.blame?.by?.startsWith("ai:") && !a.blame?.verifiedBy)) {
        proposed++;
      } else if (a.blame?.verifiedBy) {
        verifiedAI++;
      }
    }
    const summary = {
      rev: doc.rev,
      etag,
      header: doc.header,
      counts: { marks, notes, xrefs, reads, chains: doc.chains?.length ?? 0, rules: doc.rules?.length ?? 0 },
      provenance: { proposed, humanVerifiedAI: verifiedAI },
      diagnostics: doc.diagnostics?.length ?? 0,
    };
    return toolOk(JSON.stringify(summary, null, 2), summary);
  }

  if (name === "leaf_read") {
    const format = typeof args.format === "string" ? args.format : "leaf";
    const ref = typeof args.ref === "string" ? args.ref.trim().toUpperCase() : "";
    if (ref) {
      const q = `artifacts where ref in ${ref}`;
      const res = await stub.fetch(
        new Request(`${origin}/v1/leaf?q=${encodeURIComponent(q)}`, {
          headers: forwardAuthHeaders(request, { accept: "application/json" }),
        }),
      );
      if (!res.ok) return toolErr(`Scoped read failed (${res.status}): ${await res.text()}`);
      const etag = res.headers.get("etag") ?? '"0"';
      const data = (await res.json()) as Record<string, unknown>;
      return toolOk(JSON.stringify({ etag, ref, ...data }, null, 2), { etag, ref, ...data });
    }

    let path = "/v1/leaf";
    let accept = "text/plain";
    if (format === "canonical") {
      path = "/v1/leaf?canonical=1";
      accept = "text/plain";
    } else if (format === "json") {
      accept = "application/json";
    } else if (format === "markdown") {
      path = args.wikilinks === true ? "/v1/leaf?wikilinks=1" : "/v1/leaf";
      accept = "text/markdown";
    }
    const res = await stub.fetch(
      new Request(`${origin}${path}`, {
        headers: forwardAuthHeaders(request, { accept }),
      }),
    );
    if (!res.ok) return toolErr(`GET /v1/leaf failed (${res.status}): ${await res.text()}`);
    const etag = res.headers.get("etag") ?? '"0"';
    const text = await res.text();
    if (format === "json") {
      return toolOk(text, { etag, document: JSON.parse(text) });
    }
    return toolOk(`ETag: ${etag}\n\n${text}`, { etag, format });
  }

  if (name === "leaf_query") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    if (!q) return toolErr("`query` is required.");
    const res = await stub.fetch(
      new Request(`${origin}/v1/leaf?q=${encodeURIComponent(q)}`, {
        headers: forwardAuthHeaders(request, { accept: "application/json" }),
      }),
    );
    const bodyText = await res.text();
    if (!res.ok) return toolErr(`Query failed (${res.status}): ${bodyText}`);
    return toolOk(bodyText, JSON.parse(bodyText) as Record<string, unknown>);
  }

  if (name === "leaf_propose") {
    const built = buildProposalFragmentFromArgs(args);
    if ("error" in built) return toolErr(built.error);

    // Enforce strict proposal attribution via canonical Rust WASM engine across artifacts, chains, and rules
    // (even when caller holds a wider `leaf:write` token!).
    const check = validateProposalWasm(built.fragment);
    if (!check.ok) {
      return toolErr(check.error ?? "Proposal validation failed.");
    }

    const extra: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      accept: "application/json",
    };
    if (typeof args.idempotency_key === "string" && args.idempotency_key.trim()) {
      extra["idempotency-key"] = args.idempotency_key.trim();
    }
    if (args.allow_shrink === true) {
      extra["x-leaf-allow-shrink"] = "true";
    }
    const res = await stub.fetch(
      new Request(`${origin}/v1/leaf`, {
        method: "PATCH",
        headers: forwardAuthHeaders(request, extra),
        body: built.fragment,
      }),
    );
    const bodyText = await res.text();
    if (!res.ok) return toolErr(`PATCH /v1/leaf failed (${res.status}): ${bodyText}`);
    const out = JSON.parse(bodyText) as Record<string, unknown>;
    out.etag = res.headers.get("etag") ?? `"${out.rev}"`;
    return toolOk(JSON.stringify(out, null, 2), out);
  }

  if (name === "leaf_patch") {
    const fragment = typeof args.fragment === "string" ? args.fragment : "";
    if (!fragment.trim()) return toolErr("`fragment` cannot be empty.");
    const extra: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      accept: "application/json",
    };
    if (typeof args.idempotency_key === "string" && args.idempotency_key.trim()) {
      extra["idempotency-key"] = args.idempotency_key.trim();
    }
    if (args.allow_shrink === true) {
      extra["x-leaf-allow-shrink"] = "true";
    }
    const res = await stub.fetch(
      new Request(`${origin}/v1/leaf`, {
        method: "PATCH",
        headers: forwardAuthHeaders(request, extra),
        body: fragment,
      }),
    );
    const bodyText = await res.text();
    if (!res.ok) return toolErr(`PATCH /v1/leaf failed (${res.status}): ${bodyText}`);
    const out = JSON.parse(bodyText) as Record<string, unknown>;
    out.etag = res.headers.get("etag") ?? `"${out.rev}"`;
    return toolOk(JSON.stringify(out, null, 2), out);
  }

  if (name === "leaf_put") {
    const source = typeof args.source === "string" ? args.source : "";
    const ifMatch = typeof args.if_match === "string" ? args.if_match.trim() : "";
    if (!source.trim() || !ifMatch) return toolErr("Both `source` and `if_match` ETag are required.");
    const extra: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      accept: "application/json",
      "if-match": ifMatch,
    };
    if (typeof args.idempotency_key === "string" && args.idempotency_key.trim()) {
      extra["idempotency-key"] = args.idempotency_key.trim();
    }
    if (args.allow_shrink === true) {
      extra["x-leaf-allow-shrink"] = "true";
    }
    const res = await stub.fetch(
      new Request(`${origin}/v1/leaf`, {
        method: "PUT",
        headers: forwardAuthHeaders(request, extra),
        body: source,
      }),
    );
    if (res.status === 412) {
      const currentSource = await res.text();
      const etag = res.headers.get("etag") ?? "";
      return toolErr(
        `Precondition failed (412): document moved outside the server revision merge window. Current ETag: ${etag}.\n\n${currentSource}`,
      );
    }
    const bodyText = await res.text();
    if (!res.ok) return toolErr(`PUT /v1/leaf failed (${res.status}): ${bodyText}`);
    const out = JSON.parse(bodyText) as Record<string, unknown>;
    out.etag = res.headers.get("etag") ?? `"${out.rev}"`;
    return toolOk(JSON.stringify(out, null, 2), out);
  }

  return toolErr(`Unknown tool '${name}'.`);
}

async function handleSingleRpc(
  msg: JsonRpcRequest,
  request: Request,
  origin: string,
  stub: { fetch(req: Request): Promise<Response> },
): Promise<JsonRpcResponse | null> {
  const id = msg.id ?? null;
  const method = msg.method ?? "";
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

  // Notifications carry no `id` and expect no JSON-RPC reply
  if (msg.id === undefined) {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiateProtocolVersion(params.protocolVersion),
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: "interleaf",
          version: "0.1.0",
        },
        instructions: MCP_INSTRUCTIONS,
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    const result = await handleToolCall(name, toolArgs, request, origin, stub);
    return { jsonrpc: "2.0", id, result };
  }

  if (method === "resources/list") {
    return { jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } };
  }

  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    let path = "";
    let accept = "";
    let mimeType = "";
    if (uri === "leaf://me/study.leaf") {
      path = "/v1/leaf";
      accept = "text/plain";
      mimeType = "text/plain";
    } else if (uri === "leaf://me/study.json") {
      path = "/v1/leaf";
      accept = "application/json";
      mimeType = "application/json";
    } else if (uri === "leaf://me/study.md") {
      path = "/v1/leaf";
      accept = "text/markdown";
      mimeType = "text/markdown";
    } else {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown resource URI: ${uri}` } };
    }
    const res = await stub.fetch(
      new Request(`${origin}${path}`, {
        headers: forwardAuthHeaders(request, { accept }),
      }),
    );
    if (!res.ok) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32001, message: `Resource read failed (HTTP ${res.status})` },
      };
    }
    const text = await res.text();
    return {
      jsonrpc: "2.0",
      id,
      result: {
        contents: [{ uri, mimeType, text }],
      },
    };
  }

  if (method === "prompts/list") {
    return { jsonrpc: "2.0", id, result: { prompts: MCP_PROMPTS } };
  }

  if (method === "prompts/get") {
    const promptName = typeof params.name === "string" ? params.name : "";
    const promptArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    if (promptName === "study_passage") {
      const ref = typeof promptArgs.ref === "string" && promptArgs.ref.trim() ? promptArgs.ref.trim().toUpperCase() : "ROM.8.28";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: `Study ${ref} with strict human-AI provenance in Interleaf.`,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `First call leaf_read with ref="${ref}" to inspect my existing notes, highlights, and cross-references. Then suggest concise cross-references or margin notes using leaf_propose with by ai:<your-name> (never overwrite or verify my human notes).`,
              },
            },
          ],
        },
      };
    }
    if (promptName === "review_proposals") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: "Review AI-proposed artifacts awaiting human verification.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Call leaf_query with query="artifacts where trusted = false" and present each proposed artifact grouped by passage reference so I can decide which ones to verify or discard.`,
              },
            },
          ],
        },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown prompt: ${promptName}` } };
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

function mcpUnauthorized(request: Request, origin: string): Response {
  return mcpResponse(
    request,
    JSON.stringify({
      error: "unauthorized",
      error_description: "Bearer token required. Discover OAuth 2.1 metadata via WWW-Authenticate.",
    }),
    401,
    {
      "content-type": "application/json; charset=utf-8",
      "www-authenticate": `Bearer realm="Interleaf", resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="leaf:read leaf:propose"`,
    },
  );
}

/**
 * Entry point for `/mcp` (Streamable HTTP MCP server).
 */
export async function handleMcpRequest(
  request: Request,
  url: URL,
  authEnv: AuthEnv | null,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }
  if (!authEnv) {
    return mcpResponse(
      request,
      JSON.stringify({ error: "Accounts are not configured on this server." }),
      503,
      { "content-type": "application/json; charset=utf-8" },
    );
  }
  const csrf = cookieWriteOriginError(request);
  if (csrf) {
    return mcpResponse(request, JSON.stringify({ error: csrf }), 403, {
      "content-type": "application/json; charset=utf-8",
    });
  }

  if (request.method === "DELETE") {
    return mcpResponse(request, null, 204);
  }

  const parsedToken = extractTokenFromRequest(request, false);
  if (!parsedToken) {
    return mcpUnauthorized(request, url.origin);
  }

  if (request.method === "GET") {
    return mcpResponse(
      request,
      JSON.stringify({ error: "Use POST /mcp for MCP JSON-RPC 2.0 requests." }),
      405,
      {
        "content-type": "application/json; charset=utf-8",
        allow: "POST, DELETE, OPTIONS",
      },
    );
  }

  if (request.method !== "POST") {
    return mcpResponse(request, JSON.stringify({ error: "method_not_allowed" }), 405, {
      "content-type": "application/json; charset=utf-8",
      allow: "POST, DELETE, OPTIONS",
    });
  }

  // Validate token against UserLeafDO before processing RPC methods (so expired/revoked tokens get proper 401 + RFC 9728 header)
  const stub = authEnv.USER_LEAFS.get(authEnv.USER_LEAFS.idFromName(parsedToken.userId));
  const headCheck = await stub.fetch(
    new Request(`${url.origin}/v1/leaf`, {
      method: "HEAD",
      headers: forwardAuthHeaders(request),
    }),
  );
  if (headCheck.status === 401) {
    return mcpUnauthorized(request, url.origin);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return mcpResponse(
      request,
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } }),
      400,
      {
        "content-type": "application/json; charset=utf-8",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      },
    );
  }

  if (Array.isArray(body)) {
    const replies: JsonRpcResponse[] = [];
    for (const item of body) {
      if (item && typeof item === "object") {
        const r = await handleSingleRpc(item as JsonRpcRequest, request, url.origin, stub);
        if (r) replies.push(r);
      }
    }
    if (replies.length === 0) {
      return mcpResponse(request, null, 202, { "mcp-protocol-version": MCP_PROTOCOL_VERSION });
    }
    return mcpResponse(request, JSON.stringify(replies), 200, {
      "content-type": "application/json; charset=utf-8",
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
    });
  }

  if (!body || typeof body !== "object") {
    return mcpResponse(
      request,
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }),
      400,
      {
        "content-type": "application/json; charset=utf-8",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      },
    );
  }

  const reply = await handleSingleRpc(body as JsonRpcRequest, request, url.origin, stub);
  if (!reply) {
    return mcpResponse(request, null, 202, { "mcp-protocol-version": MCP_PROTOCOL_VERSION });
  }

  const negotiatedHeader =
    typeof (reply.result as Record<string, unknown> | undefined)?.protocolVersion === "string"
      ? String((reply.result as Record<string, unknown>).protocolVersion)
      : MCP_PROTOCOL_VERSION;

  return mcpResponse(request, JSON.stringify(reply), 200, {
    "content-type": "application/json; charset=utf-8",
    "mcp-protocol-version": negotiatedHeader,
  });
}
