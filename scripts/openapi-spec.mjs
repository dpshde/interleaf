/**
 * Single-source-of-truth OpenAPI 3.1.0 specification builder for Interleaf's
 * public client API (`/v1/leaf`), Streamable HTTP MCP server (`/mcp`),
 * Personal Access Tokens (`/api/me/grants`), and OAuth 2.1 discovery
 * (RFC 8414, RFC 9728, stateless RFC 7591).
 *
 * Imported by:
 *   - `worker/openapi.ts` (serves live origin-bound `GET /openapi.json` & `/docs/openapi.json`)
 *   - `scripts/sync-agentic.mjs` (emits static `public/openapi.json` for build & discovery checks)
 */

export function buildOpenApiSpec(origin = "https://account.route.bible") {
  const cleanOrigin = String(origin).replace(/\/$/, "");
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://spec.openapis.org/oas/3.1/dialect/base",
    info: {
      title: "Interleaf Public API",
      version: "0.1.0",
      summary: "Minimal single-resource HTTP, WebSocket, and MCP API for a user's personal .leaf Bible study file.",
      description:
        "Interleaf exposes one canonical resource (`/v1/leaf`) with content negotiation (`text/plain`, `application/json`, `text/markdown`), conditional `ETag`/`If-None-Match` (`304`), additive union merges (`PATCH`), optimistic 3-way merges (`PUT` + `If-Match`), Part II queries (`?q=`), read-only Hibernatable WebSocket pokes (`interleaf-poke-v1`), strict human/AI blame enforcement (`leaf:propose`), and a Streamable HTTP MCP endpoint (`/mcp`).",
      license: {
        name: "MIT",
        url: "https://github.com/dpshde/interleaf/blob/main/LICENSE",
      },
      contact: {
        name: "DPS Labs",
        url: "https://interleaf.bible/contact",
      },
    },
    servers: [
      { url: cleanOrigin, description: "Active Interleaf API origin" },
      ...(cleanOrigin !== "https://interleaf.bible"
        ? [{ url: "https://interleaf.bible", description: "Production Interleaf origin" }]
        : []),
      ...(cleanOrigin !== "https://account.route.bible"
        ? [{ url: "https://account.route.bible", description: "Production route.bible / Interleaf account API" }]
        : []),
    ],
    tags: [
      { name: "Leaf", description: "Canonical personal .leaf study file (`/v1/leaf`)" },
      { name: "MCP", description: "Streamable HTTP Model Context Protocol server (`/mcp`)" },
      { name: "Auth", description: "OAuth 2.1 + PKCE, stateless DCR, and Personal Access Tokens" },
    ],
    security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
    paths: {
      "/v1/leaf": {
        get: {
          tags: ["Leaf"],
          operationId: "getLeaf",
          summary: "Read, export, or query the user's .leaf study file",
          description:
            "Negotiates representation via `Accept` (`text/plain`, `application/json`, `text/markdown`) or executes a Part II `.leaf` query when `?q=` is provided. Returns `ETag: \"<leaf_rev>\"` and `304 Not Modified` when `If-None-Match` matches. Also accepts WebSocket upgrades with subprotocol `interleaf-poke-v1` (plus `token.<sv2>` for Bearer auth) to stream read-only `{\"rev\": N}` pokes.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          parameters: [
            {
              name: "Accept",
              in: "header",
              required: false,
              description: "Response format: `text/plain` (default raw .leaf), `application/json` (SPEC.md ParsedDocument AST), or `text/markdown`.",
              schema: {
                type: "string",
                enum: ["text/plain", "application/json", "text/markdown"],
                default: "text/plain",
              },
            },
            {
              name: "If-None-Match",
              in: "header",
              required: false,
              description: "Previously observed ETag (e.g. `\"14\"`). Returns `304 Not Modified` if unchanged.",
              schema: { type: "string" },
            },
            {
              name: "canonical",
              in: "query",
              required: false,
              description: "When `1` and returning `text/plain`, canonically formats and sorts the `.leaf` output.",
              schema: { type: "string", enum: ["1"] },
            },
            {
              name: "wikilinks",
              in: "query",
              required: false,
              description: "When `1` and `Accept: text/markdown`, emits Obsidian `[[REF]]` wikilinks.",
              schema: { type: "string", enum: ["1"] },
            },
            {
              name: "q",
              in: "query",
              required: false,
              description: "Optional Part II `.leaf` query expression (e.g. `notes where ref in ROM.8 and trusted = false`). Always returns JSON.",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Current `.leaf` study file, parsed AST, Markdown export, or query results.",
              headers: {
                ETag: {
                  description: "Quoted monotonic `.leaf` revision (unaffected by non-.leaf sidecars).",
                  schema: { type: "string", example: '"14"' },
                },
                Vary: { schema: { type: "string", example: "Accept" } },
              },
              content: {
                "text/plain": {
                  schema: { type: "string" },
                  example: 'title "Romans Study"\nv11n eng\nby human:dylan\n\n@ROM.8.28\n  mark gold\n',
                },
                "application/json": {
                  schema: {
                    oneOf: [
                      { $ref: "#/components/schemas/ParsedDocument" },
                      { $ref: "#/components/schemas/QueryResult" },
                    ],
                  },
                },
                "text/markdown": {
                  schema: { type: "string" },
                },
              },
            },
            "304": { description: "Not Modified (`If-None-Match` matched current `leaf_rev`)." },
            "400": { description: "Invalid query expression.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "401": { description: "Missing or invalid Bearer token." },
            "403": { description: "Token lacks read scope (`leaf:read`, `leaf:propose`, `leaf:write`, or `read`)." },
          },
        },
        head: {
          tags: ["Leaf"],
          operationId: "headLeaf",
          summary: "Check current .leaf revision ETag without downloading the body",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          parameters: [
            {
              name: "If-None-Match",
              in: "header",
              required: false,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Current ETag and byte length in headers.",
              headers: {
                ETag: { schema: { type: "string", example: '"14"' } },
              },
            },
            "304": { description: "Not Modified." },
            "401": { description: "Unauthorized." },
          },
        },
        patch: {
          tags: ["Leaf"],
          operationId: "patchLeaf",
          summary: "Merge a .leaf fragment (text/plain) or apply structured line-preserving edits (application/json)",
          description:
            "Supports two content-negotiated write modes without requiring a prior `GET` or client-side `.leaf` serialization: (1) `Content-Type: text/plain` performs a deterministic additive union merge of a `.leaf` fragment (`leaf:propose` requires `by ai:<id>`, `by tool:<id>`, `by source:<id>`, or mediated `[via tool:<id>]` / `[via ai:<id>]` with no `verified` stamp; `leaf:write` defaults omitted `by` to the owner). (2) `Content-Type: application/json` applies structured `ops` (`mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename`) via Interleaf's line-preserving Rust core—preserving `#` comments, original block order, and unverified/AI/capture proposals—requiring `leaf:write` or matching granular write scope (`highlights:write`, `notes:write`, `schedules:write`).",
          security: [
            { bearerAuth: [] },
            { oauth2: ["leaf:propose"] },
            { oauth2: ["leaf:write"] },
            { oauth2: ["highlights:write"] },
            { oauth2: ["notes:write"] },
            { oauth2: ["schedules:write"] },
          ],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              description: "Optional caller-generated key to deduplicate retries safely.",
              schema: { type: "string" },
            },
            {
              name: "Accept",
              in: "header",
              required: false,
              description: "Use `application/json` (default) for metadata or `text/plain` to receive the updated `.leaf` source.",
              schema: { type: "string", enum: ["application/json", "text/plain"] },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "text/plain": {
                schema: { type: "string" },
                example: 'by ai:study-agent\n\n@ROM.8.28\n  xref -> GEN.50.20 [rel parallel]\n  note "Echoes Joseph\'s confession of providence."\n',
              },
              "application/json": {
                schema: { $ref: "#/components/schemas/PatchOpsRequest" },
                example: {
                  ops: [
                    { op: "mark.set", refs: ["ROM.8.1"], style: "gold", tags: ["#assurance"] },
                    { op: "note.set", ref: "ROM.8.1", text: "Forensic acquittal in Christ." },
                  ],
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Fragment merged or structured operations applied.",
              headers: {
                ETag: { schema: { type: "string", example: '"15"' } },
                "X-Leaf-Strategy": {
                  description: "`union` (text/plain merge), `ops` (JSON structured edits), `unchanged`, or `duplicate`.",
                  schema: { type: "string", example: "ops" },
                },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/PatchResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "400": { description: "Empty fragment or malformed JSON body.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Insufficient scope or `leaf:propose` blame violation (e.g., forging `human:*`, stamping `verified`, or calling JSON `ops` with `leaf:propose` only).", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "413": { description: "Payload exceeds 8 MB limit." },
            "422": { description: "`.leaf` syntax/validation error or invalid reference/operation in `ops`.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
          },
        },
        put: {
          tags: ["Leaf"],
          operationId: "putLeaf",
          summary: "Replace or edit the .leaf document with optimistic concurrency",
          description:
            "Commits a full `.leaf` document requiring `If-Match: \"<leaf_rev>\"` (`428` if missing). Fast-forwards at current `leaf_rev`, performs a server-side Rust WASM 3-way semantic merge across the byte-budgeted revision ring buffer (up to 64 revisions), blocks accidental catastrophic shrinks (`>= 20` entries and `>= 25%` drop) with `409 Conflict` unless `X-Leaf-Allow-Shrink: true` is sent (pinning one pre-shrink recovery snapshot outside the sliding window), or returns `412 Precondition Failed` with current `.leaf` source and `ETag`.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:write"] }],
          parameters: [
            {
              name: "If-Match",
              in: "header",
              required: true,
              description: "Quoted ETag revision obtained from a prior `GET` or write (e.g. `\"14\"`).",
              schema: { type: "string" },
            },
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string" },
            },
            {
              name: "X-Leaf-Allow-Shrink",
              in: "header",
              required: false,
              description: "Set to `true` to explicitly confirm a catastrophic shrink (dropping >=20 entries and >=25% of the study).",
              schema: { type: "string", enum: ["true", "1"] },
            },
            {
              name: "Accept",
              in: "header",
              required: false,
              schema: { type: "string", enum: ["application/json", "text/plain"] },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "text/plain": { schema: { type: "string" } },
            },
          },
          responses: {
            "200": {
              description: "Committed (fast-forward or server 3-way merge).",
              headers: {
                ETag: { schema: { type: "string", example: '"16"' } },
                "X-Leaf-Strategy": { schema: { type: "string", example: "fast-forward" } },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/PutResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires `leaf:write` scope." },
            "409": {
              description: "Catastrophic shrink blocked (`code: SHRINK_GUARD`). Re-send with `X-Leaf-Allow-Shrink: true` if the large deletion is intentional.",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "412": {
              description: "Base revision outside the byte-budgeted revision merge window. Response body contains current `.leaf` text and `ETag` header.",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "text/plain": { schema: { type: "string" } } },
            },
            "422": { description: "Validation failed.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "428": { description: "Missing required `If-Match` header." },
          },
        },
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          operationId: "mcpRpc",
          summary: "Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint",
          description:
            "Exposes Interleaf tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), resources (`leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`), and study prompts over MCP Streamable HTTP. Unauthenticated requests return `401` with RFC 9728 `WWW-Authenticate` discovery pointing to `/.well-known/oauth-protected-resource`.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read", "leaf:propose"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["jsonrpc", "method"],
                  properties: {
                    jsonrpc: { type: "string", const: "2.0" },
                    id: { oneOf: [{ type: "string" }, { type: "integer" }, { type: "null" }] },
                    method: { type: "string", example: "tools/list" },
                    params: { type: "object" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "JSON-RPC 2.0 response.", content: { "application/json": { schema: { type: "object" } } } },
            "202": { description: "Accepted notification (no JSON-RPC id)." },
            "401": {
              description: "Unauthorized. Includes RFC 9728 `WWW-Authenticate` header for automatic OAuth 2.1 + PKCE discovery.",
            },
          },
        },
      },
      "/api/me/live-shares": {
        get: {
          tags: ["Sync"],
          operationId: "listLiveShares",
          summary: "List active Live Space read-only links for the signed-in study",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          responses: {
            "200": { description: "Active Live Space links.", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
          },
        },
        post: {
          tags: ["Sync"],
          operationId: "createLiveShare",
          summary: "Create a revocable zero-hop Live Space link (`lf1.<userId>.<secret>`) over full, book, chapter, or query scope",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    scopeKind: { type: "string", enum: ["full", "chapter", "book", "query"] },
                    scopeRef: { type: "string", example: "#romans-2027" },
                    title: { type: "string", example: "Romans — Spring 2027" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Created Live Space link.", content: { "application/json": { schema: { type: "object" } } } },
            "400": { description: "Invalid scope or query." },
            "401": { description: "Unauthorized." },
          },
        },
      },
      "/live/{token}.leaf": {
        get: {
          tags: ["Sync"],
          operationId: "getPublicLiveSpace",
          summary: "Fetch a public unlisted Live Space as canonical plain-text `.leaf` with `ETag` caching",
          parameters: [
            { name: "token", in: "path", required: true, schema: { type: "string", example: "lf1.u_xxx.yyy" } },
            { name: "If-None-Match", in: "header", required: false, schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Canonical sliced `.leaf` text (`Access-Control-Allow-Origin: *`, `X-Robots-Tag: noindex, nofollow`).",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "text/plain": { schema: { type: "string" } } },
            },
            "304": { description: "Not Modified." },
            "404": { description: "Live Space not found or revoked." },
          },
        },
      },
      "/api/me/grants": {
        get: {
          tags: ["Auth"],
          operationId: "listGrants",
          summary: "List active OAuth grants and Personal Access Tokens (owner scope)",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Active grants list.", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) scope." },
          },
        },
        post: {
          tags: ["Auth"],
          operationId: "createPersonalAccessToken",
          summary: "Mint a scoped Personal Access Token (`pat:<name>`) for scripts, CLI, or MCP",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name"],
                  properties: {
                    name: { type: "string", minLength: 1, maxLength: 60, example: "mcp-assistant" },
                    scopes: {
                      type: "array",
                      items: { type: "string", enum: ["leaf:read", "leaf:propose", "leaf:write", "read"] },
                      default: ["leaf:read"],
                    },
                    ttlDays: { type: "integer", minimum: 1, maximum: 365, default: 90 },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Minted PAT (token is shown once).", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) scope." },
          },
        },
      },
      "/api/me/grants/{id}": {
        delete: {
          tags: ["Auth"],
          operationId: "revokeGrant",
          summary: "Revoke an OAuth grant or Personal Access Token immediately",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Grant revoked and active WebSockets closed." },
            "401": { description: "Unauthorized." },
          },
        },
      },
      "/.well-known/oauth-authorization-server": {
        get: {
          tags: ["Auth"],
          operationId: "oauthAuthorizationServerMetadata",
          summary: "RFC 8414 OAuth 2.1 Authorization Server Metadata",
          security: [],
          responses: {
            "200": { description: "Authorization server metadata JSON.", content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
      "/.well-known/oauth-protected-resource": {
        get: {
          tags: ["Auth"],
          operationId: "oauthProtectedResourceMetadata",
          summary: "RFC 9728 OAuth 2.0 Protected Resource Metadata (MCP discovery)",
          security: [],
          responses: {
            "200": { description: "Protected resource metadata JSON.", content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
      "/oauth/register": {
        post: {
          tags: ["Auth"],
          operationId: "oauthDynamicClientRegister",
          summary: "Stateless RFC 7591 OAuth 2.1 Dynamic Client Registration for MCP & public PKCE clients",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["redirect_uris"],
                  properties: {
                    client_name: { type: "string", example: "Claude" },
                    redirect_uris: {
                      type: "array",
                      minItems: 1,
                      items: { type: "string", format: "uri" },
                    },
                    token_endpoint_auth_method: { type: "string", default: "none" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Stateless public PKCE client registration response.", content: { "application/json": { schema: { type: "object" } } } },
            "400": { description: "Invalid redirect_uris." },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "sv2.<userId>.<secret>",
          description: "OAuth 2.1 access token or Personal Access Token minted via `POST /api/me/grants`.",
        },
        oauth2: {
          type: "oauth2",
          description: "Stateless OAuth 2.1 + PKCE S256 (supports URL-as-client_id, loopback RFC 8252, and stateless `/oauth/register`).",
          flows: {
            authorizationCode: {
              authorizationUrl: `${cleanOrigin}/oauth/authorize`,
              tokenUrl: `${cleanOrigin}/oauth/token`,
              scopes: {
                "leaf:read": "Read, export, and query your personal .leaf study file",
                "leaf:propose": "Read your .leaf file and append strictly attributed AI/source proposals (cannot edit, delete, or verify human artifacts)",
                "leaf:write": "Full read and write access to your personal .leaf study file",
              },
            },
          },
        },
      },
      schemas: {
        Blame: {
          type: "object",
          required: ["by", "status", "verifiedBy"],
          properties: {
            by: { type: "string", example: "ai:study-agent" },
            actorKind: { type: "string", enum: ["human", "source", "ai", "group", "rule", "tool"] },
            actorId: { type: "string" },
            via: { type: ["string", "null"], example: "tool:capture" },
            status: { type: "string", enum: ["proposed", "verified"] },
            verifiedBy: { type: ["string", "null"] },
            verifiedDate: { type: ["string", "null"] },
            date: { type: ["string", "null"] },
            extraMeta: { type: "array", items: { type: "string" } },
          },
        },
        Artifact: {
          type: "object",
          required: ["kind", "id", "blame"],
          properties: {
            kind: { type: "string", enum: ["mark", "xref", "note", "read"] },
            id: { type: "string" },
            ref: { type: "string", example: "ROM.8.28" },
            style: { type: "string", enum: ["gold", "blue", "green", "pink", "purple", "orange", "underline"] },
            quote: { type: ["string", "null"] },
            tr: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            from: { type: "string" },
            to: { type: "string" },
            bidirectional: { type: "boolean" },
            rel: { type: "string", enum: ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"] },
            text: { type: "string" },
            date: { type: "string" },
            plan: { type: ["string", "null"] },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Chain: {
          type: "object",
          required: ["name", "refs", "rel", "blame"],
          properties: {
            name: { type: "string" },
            refs: { type: "array", items: { type: "string" } },
            rel: { type: "string" },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Rule: {
          type: "object",
          required: ["name", "whereExpr", "applyTags", "blame"],
          properties: {
            name: { type: "string" },
            whereExpr: { type: "string" },
            style: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            applyTags: { type: "array", items: { type: "string" } },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Diagnostic: {
          type: "object",
          required: ["line", "severity", "code", "message"],
          properties: {
            line: { type: "integer" },
            severity: { type: "string", enum: ["error", "warning"] },
            code: { type: "string", example: "E001" },
            message: { type: "string" },
          },
        },
        ParsedDocument: {
          type: "object",
          required: ["rev", "header", "artifacts", "chains", "rules", "diagnostics"],
          properties: {
            rev: { type: "integer" },
            header: {
              type: "object",
              properties: {
                title: { type: ["string", "null"] },
                v11n: { type: "string", default: "eng" },
                by: { type: ["string", "null"] },
                date: { type: ["string", "null"] },
              },
            },
            artifacts: { type: "array", items: { $ref: "#/components/schemas/Artifact" } },
            chains: { type: "array", items: { $ref: "#/components/schemas/Chain" } },
            rules: { type: "array", items: { $ref: "#/components/schemas/Rule" } },
            diagnostics: { type: "array", items: { $ref: "#/components/schemas/Diagnostic" } },
          },
        },
        QueryResult: {
          type: "object",
          required: ["ok"],
          properties: {
            ok: { type: "boolean" },
            count: { type: "integer" },
            items: { type: "array", items: { $ref: "#/components/schemas/Artifact" } },
            error: { type: "string" },
          },
        },
        PatchOpsRequest: {
          type: "object",
          required: ["ops"],
          properties: {
            ops: {
              type: "array",
              minItems: 1,
              items: { $ref: "#/components/schemas/StructuredLeafOp" },
            },
          },
        },
        StructuredLeafOp: {
          type: "object",
          required: ["op"],
          description:
            "Line-preserving structured mutation applied server-side by Interleaf's Rust core (`mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename`). Only verified human artifacts are updated/removed; `#` comments, block order, and `proposed`/`via`/`ai:*`/`source:*` items are preserved.",
          properties: {
            op: {
              type: "string",
              enum: [
                "mark.set",
                "mark.remove",
                "note.set",
                "note.remove",
                "read.set",
                "read.clearPlan",
                "xref.add",
                "xref.remove",
                "library.rename",
              ],
            },
            ref: { type: "string", description: "Single canonical or human Scripture reference." },
            refs: { type: "array", items: { type: "string" }, description: "One or more Scripture references." },
            style: { type: "string", description: "Highlight style (`gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`, or `c-<slug>`)." },
            quote: { type: ["string", "null"] },
            text: { type: "string", description: "Plain multi-line note body for `note.set`." },
            lines: {
              type: "array",
              description: "Structured outline lines for `note.set` (alternative to `text`).",
              items: {
                type: "object",
                required: ["text"],
                properties: {
                  text: { type: "string" },
                  depth: { type: "integer", minimum: 0, maximum: 8 },
                  bullet: { type: "boolean" },
                },
              },
            },
            tags: { type: "array", items: { type: "string" } },
            date: { type: ["string", "null"], format: "date" },
            tr: { type: ["string", "null"] },
            plan: { type: ["string", "null"] },
            done: { type: "boolean" },
            from: { type: "string" },
            to: { type: "string" },
            bidirectional: { type: "boolean" },
            rel: { type: "string", enum: ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"] },
            name: { type: "string" },
          },
        },
        PatchResponse: {
          type: "object",
          required: ["ok", "rev", "changed", "added", "strategy"],
          properties: {
            ok: { type: "boolean" },
            rev: { type: "integer" },
            changed: { type: "boolean" },
            duplicate: { type: "boolean" },
            added: { type: "integer" },
            applied: { type: "integer" },
            strategy: { type: "string" },
          },
        },
        PutResponse: {
          type: "object",
          required: ["ok", "rev", "changed", "merged", "strategy"],
          properties: {
            ok: { type: "boolean" },
            rev: { type: "integer" },
            changed: { type: "boolean" },
            duplicate: { type: "boolean" },
            merged: { type: "boolean" },
            strategy: { type: "string" },
            source: {
              type: "string",
              description: "Included whenever `merged` is true so callers stay synced with the authoritative merged .leaf text.",
            },
          },
        },
        ErrorResponse: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            error: { type: "string" },
            detail: { type: "string" },
            diagnostics: { type: "array", items: { $ref: "#/components/schemas/Diagnostic" } },
          },
        },
      },
    },
  };
}
