---
title: "Live Sync & Self-Hosting"
description: "Run Interleaf's always-live UserLeafDO SQLite Durable Object on Cloudflare Workers via the cf CLI or self-host on open-source workerd."
section: "Workflows"
order: 11
---

# Live Sync & Self-Hosting

Interleaf works 100% locally in the browser out of the box—no account, no login, no server required. When you sign in with a `route.bible` account, your personal `.leaf` study file runs on a dedicated **SQLite Durable Object** (`UserLeafDO`) executing the exact same Rust `interleaf-core` WASM binary used in the browser—always live across `route.bible`, `/schedule`, `/vault`, and Interleaf with zero rooms to start or join.

## Architecture

- **One engine everywhere:** `crates/interleaf-core` compiles once to `interleaf_wasm.wasm` and runs identically in the browser, the Cloudflare Worker, offline clients (via `/interleaf-core.mjs` + `/interleaf_wasm.wasm`), and every `UserLeafDO` Durable Object (parsing, strict human–AI blame enforcement, 3-way semantic merges, queries, and canonical `.leaf` formatting).
- **One SQLite database per user (`UserLeafDO`):** Stores your canonical `study.leaf` document, a 16-revision merge ring buffer (`leaf_revs`), audit log (`leaf_ops`), zero-hop hashed OAuth/PAT tokens (`tokens`), and private first-party sidecar state.
- **Hibernatable WebSockets:** Clients may upgrade `GET /v1/leaf` (`Upgrade: websocket`, subprotocol `interleaf-poke-v1`) to receive read-only `{"rev": 42}` pokes at $0 idle compute.

## Public Client API (`/v1/leaf`)

External clients speak plain `.leaf` text over one resource URL (`Authorization: Bearer <token>`):

| Request | Scope | Purpose |
| --- | --- | --- |
| `GET /v1/leaf` *(or `HEAD`)* | `leaf:read` | Returns `.leaf` (`text/plain; charset=utf-8`), parsed `SPEC.md` AST JSON (`Accept: application/json`), or clean Markdown (`Accept: text/markdown`) with `ETag: "<leaf_rev>"` and `Vary: Accept`. Send `If-None-Match: "<leaf_rev>"` for `304 Not Modified`, or `?canonical=1` for permutation-invariant `.leaf` order. |
| `GET /v1/leaf?q=<query>` | `leaf:read` | Runs any Part II query (for example `notes where ref in ROM.8`) via WASM and returns JSON + `ETag: "<leaf_rev>"`. |
| `PATCH /v1/leaf` | `leaf:propose` or `leaf:write` | Additive 2-way semantic union merge of a `.leaf` fragment (`text/plain`). Preserves existing artifacts and document headers. Trusted `leaf:write` fragments may omit top-level `by`; `leaf:propose` requires explicit `by ai:<id>` or `by source:<id>` with no `verified` stamp (`403`/`422` otherwise). |
| `PUT /v1/leaf` | `leaf:write` | Authoritative replace, edit, verification, or deletion (`text/plain`). Requires `If-Match: "<base_leaf_rev>"` (`428` if omitted). Fast-forwards at current `leaf_rev`, 3-way merges server-side across recent revisions (returning `merged: true` + authoritative `source`), or returns `412` with the current `.leaf` and `ETag` for local WASM 3-way merge. |
| `GET /v1/leaf` *(`Upgrade: websocket`)* | `leaf:read` | Read-only hibernatable poke stream emitting `{"rev": <leaf_rev>}` on connect and whenever `.leaf` semantically changes (unaffected by private sidecar writes). |
| `POST /mcp` | `leaf:read`, `leaf:propose`, or `leaf:write` | Streamable HTTP MCP JSON-RPC 2.0 server (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`, 3 resources, 2 prompts). Unauthenticated requests return `401` + RFC 9728 `WWW-Authenticate`. |
| `GET /openapi.json` | Public | Origin-bound OpenAPI 3.1.0 specification (`application/openapi+json`, CORS `*`, also served at `/docs/openapi.json`). |
| `GET /.well-known/oauth-protected-resource` | Public | RFC 9728 OAuth Protected Resource Metadata for automatic MCP OAuth discovery (also served at `/.well-known/oauth-protected-resource/mcp`). |
| `POST /oauth/register` | Public | Stateless RFC 7591 Dynamic Client Registration for public PKCE clients (HTTPS origins, RFC 8252 loopback, Cursor) with zero D1 writes. |

### Client Authorization

- **Three external scopes:** `leaf:read` (read & query), `leaf:propose` (read + append unverified `ai:*`/`source:*` artifacts only), and `leaf:write` (full read, patch, and `PUT` sync).
- **Personal Access Tokens (PATs):** Account owners can mint scoped `sv2.<userId>.<secret>` tokens via `POST /api/me/grants` (`{ "name": "obsidian", "scopes": ["leaf:read", "leaf:propose"], "ttlDays": 365 }`), list grants with `GET /api/me/grants`, and revoke anytime with `DELETE /api/me/grants/<id>`.
- **Stateless OAuth 2.1 + PKCE (`/.well-known/oauth-authorization-server`):** External HTTPS apps identify themselves using an HTTPS URL as `client_id` matching the exact origin of `redirect_uri` (native/CLI apps may use RFC 8252 `http://127.0.0.1` loopback), or register statelessly via `POST /oauth/register` (RFC 7591) with automatic MCP discovery via `/.well-known/oauth-protected-resource` (RFC 9728)—zero developer portal or database registration required.

### Offline / Local Clients (Zero Network)

Clients with direct file access do not need the HTTP API. Read and write `.leaf` files directly against [`/SPEC.md`](/SPEC.md) and [`/vectors/v0.1.json`](/vectors/v0.1.json), or load the zero-dependency WASM wrapper:

```js
import { loadInterleaf } from "https://interleaf.bible/interleaf-core.mjs";

const il = await loadInterleaf();
const doc = il.parse(leafText);
const notes = il.query(leafText, "notes where ref in ROM.8");
```

## Deploying on Cloudflare with `cf`

Interleaf deploys automatically via Cloudflare Workers Builds on push to `main`. For self-hosted or emergency manual deploys using `cloudflare.config.ts` and the `cf` CLI (`bun run deploy:manual` enforces a clean `origin/main` checkout, builds WASM, syncs agentic/docs assets, and runs `cf deploy`):

```bash
bun install
bun run check
bun run deploy:manual
```

`cloudflare.config.ts` declares the `UserLeafDO` SQLite Durable Object export, `USER_LEAFS` binding, and optional `DB` D1 identity binding. Auth fails closed (`HTTP 503`) if `DB` / `USER_LEAFS` are unbound so self-hosted stateless installs stay zero-DB by default.

## Self-Hosting Exit Path (`workerd`)

Because `UserLeafDO` uses standard SQLite Durable Object storage, standard WebSockets, and the portable `interleaf_wasm.wasm` module, there is zero Cloudflare lock-in. You can run the built Worker bundle on any Linux/macOS server with open-source [`workerd`](https://github.com/cloudflare/workerd):

```bash
bun run build
```

Point `workerd` at `.cloudflare/output/v1/workers/default/bundle/index.js` with `UserLeafDO` backed by local disk SQLite (`durableObjectStorage = (localDisk = "interleaf-do-sqlite")`).
