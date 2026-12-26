---
title: "Build a Client"
seoTitle: "Build a .leaf Bible Study Client — Rust, WASM, Python, Swift, Kotlin, Go & Blood SDKs"
description: "Implement .leaf plain-text Bible study support using single-source interleaf-core SDKs across Rust, JS/WASM, Python, SwiftPM, Android AAR, Go, Blood, Git, or /v1/leaf."
section: "Automate"
order: 15.5
---

# Build a Client

`.leaf` Part I (`by`/`via`/`verified`, `@REF`, `mark`, `xref`, `note:`, `read`, `chain`) is **`v1.0-rc1`**—a plain-text, local-first format with zero server requirement. Machine-readable contracts for agents and implementers: [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) · [`/openapi.json`](/openapi.json) · [`/interleaf-core.d.ts`](/interleaf-core.d.ts). Need a drop-in web reader only? Use [`<interleaf-passage>`](/docs/automate/embed).

| Path | Engine Needed | Sync & Conflict Model |
| --- | --- | --- |
| **1. Offline / Local Files** | `interleaf` (`WASM` / Rust / C-FFI / Go / Blood) | Read → `applyMutation` → `format()` → atomic write; `mergeForSync` on external disk edits |
| **2. `.leaf` Git Repo** | Path 1 + Git / `.bundle` | `format()` before commit; `mergeForSync(ours, theirs, base)` on Git conflicts |
| **3A. Optional Reference Sync API (Thin)** | None (HTTP JSON + WebSocket) | `GET` JSON AST + `PATCH /v1/leaf` JSON `ops` + `interleaf-poke-v1` WS |
| **3B. Optional Reference Sync API (Full)** | `interleaf` (`WASM` / Rust / C-FFI / Go) | Optimistic `PUT /v1/leaf` (`If-Match`) + server 3-way merge + `412` local `mergeForSync` |

## 1. Offline / Local `.leaf` Files

Never hand-roll 85-book `v11n: eng` tables, reference parsers, or line mutators—embed the single-source engine:

| Runtime | Binding |
| --- | --- |
| **JS / TS** | `npm i interleaf` (`loadInterleaf()`, or sync `createInterleafSync(wasm)` with `interleaf/wasm`) |
| **Python** | `pip install interleaf-core` (zero-dep universal `ctypes` wheels for macOS / Linux / Windows; or `.whl` on GitHub Releases) |
| **Swift / Apple** | SwiftPM `.package(url: "https://github.com/dpshde/interleaf", from: "...")` (`InterleafCore` XCFramework — iOS + macOS, no Cargo needed) |
| **Android / Kotlin** | `bible.interleaf:interleaf-android` on Maven Central (or `.aar` on GitHub Releases; 16 KB-aligned `arm64-v8a`/`armeabi-v7a`/`x86_64`) |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` (`wazero`, `CGO_ENABLED=0`) |
| **Blood** | `blood pkg add github:dpshde/leaf-blood@<tag> --name interleaf` *(or `github:dpshde/interleaf@<tag> --path packages/blood --name interleaf`)* — pure-Blood `caps: []`, `0 std.Unsafe` Part I (`v1.0-rc1`) library (native + `wasm32`) |
| **Rust / C** | `interleaf-core` (`std`-only; Part I core by default, `features = ["full"]` for queries/mutators/search) + `interleaf-import`, or `crates/interleaf-ffi` (`include/interleaf_ffi.h`) |

All native packages (Python, SwiftPM, Android AAR) call the exact same C-ABI (`crates/interleaf-ffi`) with zero runtime dependencies and identical 85-book `v11n: eng`, formatting, 3-way merge, and offline draft conversion semantics:

```python
import interleaf_core as interleaf

next_src = interleaf.format(interleaf.apply_mutation({
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
}))
merged = interleaf.merge_for_sync(next_src, disk, base)["merged"]
```

```swift
import InterleafCore

let next = InterleafCore.formatDocument(InterleafCore.applyMutation([
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
]))
let merged = InterleafCore.mergeForSync(local: next, remote: disk, base: base).merged
```

```kotlin
import bible.interleaf.InterleafCore
import org.json.JSONObject

val next = InterleafCore.formatDocument(InterleafCore.applyMutation(
    JSONObject().put("op", "applyGuiMark").put("source", base).put("ref", "ROM.8.1").put("style", "gold").put("actor", "human:dylan")
))
val merged = InterleafCore.mergeForSync(local = next, remote = disk, base = base).merged
```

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

```blood
namespace my_app

pub fn example(src: &str) {
    let canonical = interleaf.parse_ref("Romans 8:28-30")
    let formatted = interleaf.format_document(src)
    let ok = interleaf.validate_proposal("by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue #study\n").ok
    let _ = (canonical, formatted, ok)
}
```

Mount read-only overlays in memory with `leaf.combine([{ name: "study.leaf", source: base }, { name: "tsk.leaf", source: tsk }])`.

### Ready-Made Commentaries & Cross-References

Start with 24 validated `.leaf` packs (`301,454` notes, `346,406` xrefs, `1,550` doctrinal chains — Matthew Henry, Calvin, Spurgeon's *Treasury of David*, Wesley, Aquinas *Catena Aurea*, Geneva 1599, Tyndale, unfoldingWord, historic creeds, and 66-book TSK) instead of cleaning legacy SWORD dumps:

- **Live Brotli-11 catalog:** `https://interleaf.bible/library/catalog.json` (CORS `*`, per-book shards + full works)
- **GitHub & Release tarballs (includes 20-pack Public Domain / CC0 subset):** [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library)
- **Hugging Face Parquet (`notes` / `xrefs` / `chains`):** [`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries)
- **Minimal web template (~200 LOC, zero API keys):** [`dpshde/bible-app-starter`](https://github.com/dpshde/bible-app-starter)

For scoped chapter/book editors, use `leaf.formatScoped(fullSource, sliceText, "canonical")` + `spliceScopedScript` so formatting never disturbs blocks outside the active view. For offline `::: ... :::` draft grounding with full `v6-Det` paraphrase matching, load a verse corpus plus [`/pack/search-pack.json`](/pack/search-pack.json) once:

```js
leaf.loadCorpus(verses);
leaf.loadSearchPack(await fetch("https://interleaf.bible/pack/search-pack.json").then((r) => r.arrayBuffer()));
const conv = leaf.convertDraftBlocks(sliceText, { today: "2026-12-21", headerSource: fullSource });
```

## 2. Optional Reference Sync API (`/v1/leaf`)

`.leaf` files require no server—sync via local files, iCloud/Dropbox, or Git freely. If you also want hosted cross-device live sync, Interleaf ships an optional reference `/v1/leaf` protocol (hosted at `account.route.bible/v1/leaf` or self-hostable via `worker/`).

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

## Invariants & Getting Listed

- Pass [`/vectors/v0.1.json`](/vectors/v0.1.json), confirm `0` `E001`–`E019` errors before save, and preserve `#` comments, block order, unknown `[meta]` (`W004`), and unverified `ai:*`/`via` items.
- Never emit top-level `translation`/`status`, never forge `verified human:*`, and render human authors by name (`dylan`, not `human:dylan`).
- Shipping a Bible reader, note app, or plugin that reads or writes `.leaf`? Open a PR or issue on [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf) to be listed as a supported `.leaf` client on `interleaf.bible`.
