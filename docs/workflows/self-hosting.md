---
title: "Live Sync & Self-Hosting"
description: "Run Interleaf's UserLeafDO SQLite Durable Object on Cloudflare Workers via cf or self-host on open-source workerd."
section: "Workflows"
order: 12
---

# Live Sync & Self-Hosting

Interleaf runs 100% locally in the browser with zero account. Signing in with `route.bible` syncs your personal `study.leaf` through a dedicated **SQLite Durable Object** (`UserLeafDO`) running the same `interleaf_wasm.wasm` engine as the browser and CLI.

## Architecture

- **Single WASM engine:** `crates/interleaf-core` validates 85-book `v11n: eng` bounds, enforces provenance, evaluates `?q=` queries, and runs 3-way semantic merges inside every `UserLeafDO`.
- **Per-user SQLite (`UserLeafDO`):** Stores `study.leaf`, revision merge ring buffer (`leaf_revs`), op log (`leaf_ops`), hashed OAuth/PAT tokens, and hibernatable `interleaf-poke-v1` WebSockets ($0 idle compute).
- **Client integration:** See [Build a Client](/docs/automate/build-a-client), [Agents & MCP](/docs/automate/agents), and [`/openapi.json`](/openapi.json).

## Deploy on Cloudflare (`cf`)

Production deploys automatically on push to `main` via Cloudflare Workers Builds. For self-hosted or emergency manual deploys (`cloudflare.config.ts`; auth fails closed with `503` if `DB`/`USER_LEAFS` are unbound):

```bash
bun install && bun run check && bun run deploy:manual
```

## Self-Host on `workerd` (Zero Lock-In)

Run the built bundle on any Linux/macOS server with open-source [`workerd`](https://github.com/cloudflare/workerd) backed by local disk SQLite (`durableObjectStorage = (localDisk = "interleaf-do-sqlite")`):

```bash
bun run build
# Entry: .cloudflare/output/v1/workers/default/bundle/index.js
```

## Optional: Automatic One-Way GitHub Backup

`UserLeafDO` is the primary source of truth for cross-device live sync. To enable optional automatic one-way GitHub backup on your deployed Cloudflare Worker, register a GitHub App with **only** repository permission **`Contents: Read and write`** (with *"Request user authorization (OAuth) during installation"* enabled and Callback URL set to `https://<your-domain>/`) and configure these Worker secrets:

```bash
bunx cf workers secrets update GITHUB_CLIENT_ID --worker interleaf --type secret_text --text "<client-id>"
bunx cf workers secrets update GITHUB_CLIENT_SECRET --worker interleaf --type secret_text --text "<client-secret>"
bunx cf workers secrets update GITHUB_APP_SLUG --worker interleaf --type secret_text --text "<app-slug>"
bunx cf workers secrets update BACKUP_ENCRYPTION_KEY --worker interleaf --type secret_text --text "<random-secret>"
```
