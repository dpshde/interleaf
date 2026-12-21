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

## Building a Client Against This Server

External apps, editors, and sync bridges integrate over the single `/v1/leaf` HTTP + WebSocket resource (supporting stateless OAuth 2.1 + PKCE, Personal Access Tokens, line-preserving JSON `ops`, `PUT` + `If-Match` 3-way merge, and `/mcp`).

See **[Build a Client](/docs/automate/build-a-client)** for the complete Offline/Local, Remote Sync, and Git client playbook, **[Agents & MCP](/docs/automate/agents)** for hosted `/mcp` and `leaf:propose` agent loops, and **[`/openapi.json`](/openapi.json)** for the live OpenAPI 3.1 schema.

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
