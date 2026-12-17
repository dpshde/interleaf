---
title: "Live Sync & Self-Hosting"
description: "Run Interleaf's always-live UserLeafDO SQLite Durable Object on Cloudflare Workers via the cf CLI or self-host on open-source workerd."
section: "Workflows"
order: 11
---

# Live Sync & Self-Hosting

Interleaf works 100% locally in the browser out of the box—no account, no login, no server required. When you sign in with a `route.bible` account, your personal `.leaf` study file runs on a dedicated **SQLite Durable Object** (`UserLeafDO`) executing the exact same Rust `interleaf-core` WASM binary used in the browser—always live across `route.bible`, `/schedule`, `/vault`, and Interleaf with zero rooms to start or join.

## Architecture

- **One engine everywhere:** `crates/interleaf-core` compiles once to `interleaf_wasm.wasm` and runs identically in the browser, the Cloudflare Worker, and every `UserLeafDO` Durable Object (parsing, strict human–AI blame enforcement, 3-way semantic merges, queries, and canonical `.leaf`/Markdown materialization).
- **One SQLite database per user (`UserLeafDO`):** Stores your canonical `study.leaf` document, entry-level index (`leaf_entries`), audit log (`leaf_ops`), zero-hop hashed OAuth/session tokens (`tokens`), and thin non-`.leaf` sidecar state (Proofs FSRS reviews, custom Schedule plan definitions).
- **Hibernatable WebSockets:** Clients connect directly to `/api/me/ws` (`interleaf-v1`) and hibernate automatically at $0 idle compute while delivering sub-100ms live pushes between `route.bible` and Interleaf.
- **Portable exports at any time (`Authorization: Bearer <token>`):**
  - `GET /api/me/leaf?canonical=1` — canonical, permutation-invariant `.leaf` file
  - `GET /api/me/markdown` — clean Markdown (`?wikilinks=1` for Obsidian)
  - `GET /api/me/snapshot` — unified `.leaf` + sidecar projection
  - `POST /api/me/sync` — 3-way Rust WASM semantic `.leaf` merge
  - `POST /api/me/mutate` — structured `.leaf` mutations (`mark.set`, `note.set`, `read.set`, `xref.add`)
  - `POST /api/me/import` — universal 1-click import (`.leaf`, `.jsonl`, Markdown, CSV, YouVersion, Logos, TSK)
  - `POST /api/me/query` — server-side WASM query evaluation

## Deploying on Cloudflare with `cf`

Interleaf uses `cloudflare.config.ts` and the `cf` CLI (`bun run deploy` runs `bun run build:wasm && bun run sync:agentic && cf deploy`):

```bash
bun install
bun run check
bun run deploy
```

`cloudflare.config.ts` declares the `UserLeafDO` SQLite Durable Object export, `USER_LEAFS` binding, and optional `DB` D1 identity binding. Auth fails closed (`HTTP 503`) if `DB` / `USER_LEAFS` are unbound so self-hosted stateless installs stay zero-DB by default.

## Self-Hosting Exit Path (`workerd`)

Because `UserLeafDO` uses standard SQLite Durable Object storage, standard WebSockets, and the portable `interleaf_wasm.wasm` module, there is zero Cloudflare lock-in. You can run the built Worker bundle on any Linux/macOS server with open-source [`workerd`](https://github.com/cloudflare/workerd):

```bash
bun run build
```

Point `workerd` at `.cloudflare/output/v1/workers/default/bundle/index.js` with `UserLeafDO` backed by local disk SQLite (`durableObjectStorage = (localDisk = "interleaf-do-sqlite")`).
