---
title: "Build a Client"
description: "Build a .leaf client over offline local files (interleaf core), remote sync (/v1/leaf), or Git repositories."
section: "Automate"
order: 15.5
---

# Build a Client

Machine-readable contracts for agents: [`/openapi.json`](/openapi.json) · [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) · [`/interleaf-core.d.ts`](/interleaf-core.d.ts). Need a drop-in web reader only? Use [`<interleaf-passage>`](/docs/automate/embed).

| Path | Engine Needed | Sync & Conflict Model |
| --- | --- | --- |
| **1. Offline / Local Files** | `interleaf` (`WASM` / Rust / C-FFI / Go) | Read → `applyMutation` → `format()` → atomic write; `mergeForSync` on external disk edits |
| **2A. Thin Remote Client** | None (HTTP JSON + WebSocket) | `GET` JSON AST + `PATCH /v1/leaf` JSON `ops` + `interleaf-poke-v1` WS |
| **2B. Full Remote Sync** | `interleaf` (`WASM` / Rust / C-FFI / Go) | Optimistic `PUT /v1/leaf` (`If-Match`) + server 3-way merge + `412` local `mergeForSync` |
| **3. `.leaf` Git Repo** | Path 1 + Git / `.bundle` | `format()` before commit; `mergeForSync(ours, theirs, base)` on Git conflicts |

## 1. Offline / Local `.leaf` Files

Never hand-roll 85-book `v11n: eng` tables, reference parsers, or line mutators—embed the single-source engine:

| Runtime | Binding |
| --- | --- |
| **JS / TS** | `interleaf` npm (`loadInterleaf()`, or sync `createInterleafSync(wasm)` with `interleaf/wasm`) |
| **Rust** | `interleaf-core` (`std`-only) + `interleaf-import` |
| **Swift / C** | `crates/interleaf-ffi` (`include/interleaf_ffi.h`, `InterleafCore.xcframework`) |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` (`wazero`, `CGO_ENABLED=0`) |

```js
import fs from "node:fs";
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();
const base = fs.readFileSync("study.leaf", "utf8");

const mutated = leaf.applyMutation({
  op: "applyGuiPhraseMark",
  source: base,
  ref: "ROM.8.1",
  style: "gold",
  phrase: "no condemnation",
  tr: "BSB",
});
const next = leaf.format(mutated);

// 3-way merge if modified externally on disk, then atomic rename
const disk = fs.readFileSync("study.leaf", "utf8");
const out = disk === base ? next : leaf.format(leaf.mergeForSync(next, disk, base));
fs.writeFileSync("study.leaf.tmp", out, "utf8");
fs.renameSync("study.leaf.tmp", "study.leaf");
```

Mount read-only overlays in memory with `leaf.combine([{ name: "study.leaf", source: base }, { name: "tsk.leaf", source: tsk }])`.

For scoped chapter/book editors, use `leaf.formatScoped(fullSource, sliceText, "canonical")` + `spliceScopedScript` so formatting never disturbs blocks outside the active view. For offline `::: ... :::` draft grounding with full `v6-Det` paraphrase matching, load a verse corpus plus [`/pack/search-pack.json`](/pack/search-pack.json) once:

```js
leaf.loadCorpus(verses);
leaf.loadSearchPack(await fetch("https://interleaf.bible/pack/search-pack.json").then((r) => r.arrayBuffer()));
const conv = leaf.convertDraftBlocks(sliceText, { today: "2026-12-21", headerSource: fullSource });
```

## 2. Remote Sync API (`/v1/leaf`)

Auth (`Authorization: Bearer <token>`): stateless OAuth 2.1 + PKCE (`/.well-known/oauth-authorization-server` + HTTPS `client_id`, `127.0.0.1` loopback, or `POST /oauth/register`) or PAT (`POST /api/me/grants`). Scopes: `leaf:read`, `leaf:propose`, `leaf:write`, or granular `{highlights,notes,schedules}:write`.

| Endpoint | Purpose |
| --- | --- |
| `GET` / `HEAD /v1/leaf` | `Accept`: `text/plain`, `application/json` (AST), `text/markdown`; `If-None-Match` → `304`; `?q=<query>` → JSON; `ETag: "<rev>"` |
| `PATCH /v1/leaf` | `application/json` structured `ops` (`mark.set`, `note.set`, `read.set`, `xref.add`, …) or `text/plain` additive union merge (`Idempotency-Key`) |
| `PUT /v1/leaf` | Full `.leaf` commit requiring `If-Match: "<rev>"` (`428` if missing); server 3-way merges or returns `412` with current `source` + `ETag` |
| `GET /v1/leaf` *(WS)* | Subprotocol `interleaf-poke-v1` (+ `token.<sv2>` in browsers) streaming `{"rev": N}` pokes |

```js
const API = "https://account.route.bible/v1/leaf";
let etag = null;

// Thin read + structured write + live poke (zero WASM)
const res = await fetch(API, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(etag ? { "If-None-Match": etag } : {}) } });
if (res.status === 200) { etag = res.headers.get("ETag"); const ast = await res.json(); }

await fetch(API, {
  method: "PATCH",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
  body: JSON.stringify({ ops: [{ op: "note.set", ref: "ROM.8.1", text: "Forensic acquittal." }] }),
});

const ws = new WebSocket("wss://account.route.bible/v1/leaf", ["interleaf-poke-v1", `token.${token}`]);
```

For full offline-first `PUT`: track `(baseSource, baseEtag, localSource)`; on `412`, merge via `leaf.mergeForSync(localSource, remote.source, baseSource)` and retry `PUT` once.

## 3. `.leaf` Git Repositories

1. Run `leaf.format(src)` before commit (optional `leaf.order(src, "canonical")` for stable cross-device diffs).
2. Keep one `study.leaf` organized with `#tags` (compatible with `git clone interleaf-study.bundle`).
3. On Git merge conflict, resolve `:2:study.leaf`, `:3:study.leaf`, `:1:study.leaf` via `leaf.mergeForSync(ours, theirs, base)`—never leave `<<<<<<<` markers.

## Invariants

- Pass [`/vectors/v0.1.json`](/vectors/v0.1.json), confirm `0` `E001`–`E019` errors before save, and preserve `#` comments, block order, `::: ... :::` drafts, and unverified `ai:*`/`via` items.
- Never emit top-level `translation`/`status`, never forge `verified human:*`, and render human authors by name (`dylan`, not `human:dylan`).
