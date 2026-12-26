---
title: "Live Sync & Self-Hosting"
seoTitle: "Self-Host Interleaf (.leaf) Live Sync, /v1/leaf API & MCP Server"
description: "Run Interleaf's UserLeafDO SQLite Durable Object on your own Cloudflare account or open-source workerd for private .leaf sync, GitHub backups, and MCP access."
section: "Workflows"
order: 12
---

# Live Sync & Self-Hosting

Interleaf runs **100% locally in the browser** (`IndexedDB`, local folder/Obsidian sync, zero account required). When you also want cross-device live sync, `/v1/leaf`, and Streamable HTTP `/mcp`, deploy the single Cloudflare Worker + SQLite Durable Object (`UserLeafDO`) on your own Cloudflare account or run it on open-source [`workerd`](https://github.com/cloudflare/workerd).

## Architecture

- **Single WASM engine:** `crates/interleaf-core` validates 85-book `v11n: eng` bounds, enforces human–AI provenance, evaluates `?q=` queries, and runs 3-way semantic merges inside every `UserLeafDO`.
- **Per-user SQLite (`UserLeafDO`):** Stores `study.leaf`, revision merge ring buffer (`leaf_revs`), op log (`leaf_ops`), hashed OAuth/PAT tokens, and hibernatable `interleaf-poke-v1` WebSockets ($0 idle compute).
- **Zero personal infra coupling:** `cloudflare.config.ts` and `capture/cloudflare.config.ts` read custom domains, D1 IDs, R2 buckets, and optional Worker bindings strictly from environment variables (see [`.env.example`](https://github.com/dpshde/interleaf/blob/main/.env.example)). On any custom domain, the web client automatically authenticates against `window.location.origin` (or `VITE_ACCOUNT_ORIGIN`).
- **Client integration:** See [Build a Client](/docs/automate/build-a-client), [Agents & MCP](/docs/automate/agents), and [`/openapi.json`](/openapi.json).

## Deploy on Your Own Cloudflare Account

### 1. Create the D1 auth database & apply migrations

Auth/sync endpoints fail closed (`503`) if `DB` is unbound (local-only browser reading still works without D1). To enable accounts and live sync:

```bash
bun install
bunx cf d1 create interleaf-auth
# Copy the returned database_id into INTERLEAF_AUTH_D1_ID in your .env or shell

for sql in migrations/*.sql; do
  bunx cf d1 query "$INTERLEAF_AUTH_D1_ID" --file "$sql"
done
```

### 2. Configure environment variables

Copy `.env.example` and export at minimum your D1 database ID (omit `INTERLEAF_OTA_R2_BUCKET`, `INTERLEAF_LIBRARY_R2_BUCKET`, and `INTERLEAF_ROUTE_BIBLE_WORKER` unless you need them):

```bash
export INTERLEAF_WORKER_NAME=interleaf
export INTERLEAF_AUTH_D1_NAME=interleaf-auth
export INTERLEAF_AUTH_D1_ID="<your-d1-uuid>"
# Optional: attach custom domains (otherwise deploys cleanly to *.workers.dev)
export INTERLEAF_DOMAINS="study.example.org"
```

### 3. Build & deploy

```bash
bun run build
bunx cf deploy
```

*(Optional login providers: set `RESEND_API_KEY` for email magic codes, or `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` / `APPLE_CLIENT_ID` via `bunx cf workers secrets update`. Passkeys work out of the box on any HTTPS origin with zero third-party secrets.)*

## Self-Host on `workerd` (Zero Lock-In)

Run the compiled Worker bundle on any Linux/macOS server with open-source [`workerd`](https://github.com/cloudflare/workerd) backed by local disk SQLite (`durableObjectStorage = (localDisk = "interleaf-do-sqlite")`):

```bash
bun run build
# Worker entry: .cloudflare/output/v1/workers/default/bundle/index.js
# Static assets: .cloudflare/output/v1/workers/default/assets/
```

## Optional: Automatic One-Way GitHub Backup

`UserLeafDO` is the primary source of truth for cross-device live sync. To enable optional automatic one-way GitHub backup on your deployed Cloudflare Worker, register a GitHub App with **only** repository permission **`Contents: Read and write`** (with *"Request user authorization (OAuth) during installation"* enabled and Callback URL set to `https://<your-domain>/`) and configure these Worker secrets:

```bash
bunx cf workers secrets update GITHUB_CLIENT_ID --worker interleaf --type secret_text --text "<client-id>"
bunx cf workers secrets update GITHUB_CLIENT_SECRET --worker interleaf --type secret_text --text "<client-secret>"
bunx cf workers secrets update GITHUB_APP_SLUG --worker interleaf --type secret_text --text "<app-slug>"
bunx cf workers secrets update BACKUP_ENCRYPTION_KEY --worker interleaf --type secret_text --text "<random-secret>"
```
