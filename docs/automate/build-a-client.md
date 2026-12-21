---
title: "Build a Client"
description: "Implementation playbook for building a .leaf client—offline local files via interleaf core, remote sync via /v1/leaf, or Git-backed .leaf repositories."
section: "Automate"
order: 15
---

# Build a Client

Build a Bible reader, mobile app, editor plugin, sync bridge, or study tool on top of `.leaf` without re-implementing Scripture versification, reference parsing, or conflict resolution.

Machine-readable sources of truth for agents and code generators: [`/docs/automate/build-a-client.md`](/docs/automate/build-a-client.md) · [`/openapi.json`](/openapi.json) · [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json).

> Just need to render a `.leaf` passage inside an existing website? Drop in [`<interleaf-passage>`](/docs/automate/embed) instead of building a full client.

## Choose Your Path

Pick the thinnest path that covers your app's jobs:

| Path | Best For | Client Engine Required | Sync / Conflict Model |
| --- | --- | --- | --- |
| **1. Offline / Local Files** | Desktop, CLI, mobile, Obsidian, VS Code, or local-first apps operating on `.leaf` files on disk | Embedded `interleaf` (`WASM` / Rust / C-FFI / Go) | Read → mutate → `format()` → atomic write; `mergeForSync` on external disk edits |
| **2A. Thin Remote Client** | Web/mobile apps or extensions syncing a user's hosted `.leaf` without shipping WASM | None (plain HTTP JSON + WebSocket) | Server-side line-preserving `PATCH /v1/leaf` (`application/json` `ops`) + `ETag` / `interleaf-poke-v1` |
| **2B. Offline-First Remote Sync** | Native/web readers with offline editing, local queries, and full `.leaf` sync | Embedded `interleaf` (`WASM` / Rust / C-FFI / Go) | Optimistic `PUT /v1/leaf` (`If-Match`) + server 3-way merge + `412` local `mergeForSync` |
| **3. `.leaf` Git Repository** | Power-user sync, archival history, or Git-backed study vaults | Path 1 + standard Git / `.bundle` | `format()` before commit for clean diffs; `mergeForSync` to resolve Git merge conflicts |

## Path 1: Offline / Local `.leaf` Files

Do not hand-roll 85-book `v11n: eng` verse tables, reference parsers, `where` evaluators, or `.leaf` line mutators. Embed the single-source Rust engine directly:

| Host Language / Runtime | Official Binding | Notes |
| --- | --- | --- |
| **JS / TS** (Browser, Node, Bun, Deno, Obsidian, VS Code, Workers) | `interleaf` npm package (or `/interleaf-core.mjs` + `/interleaf_wasm.wasm`) | Zero dependencies; `loadInterleaf()` or sync `createInterleafSync(wasmModule)` via `interleaf/wasm` |
| **Rust** | `interleaf-core` (+ optional `interleaf-import`) | Zero external crates (`std`-only) |
| **Swift / C / iOS / macOS** | `crates/interleaf-ffi` (`include/interleaf_ffi.h`, `InterleafCore.xcframework`) | Static C ABI library over `interleaf-core` |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` | Pure Go (`CGO_ENABLED=0`) embedding WASM via `wazero` |
| **Any other language** | `leaf check` / `leaf fmt` / `leaf query --json` / `leaf convert` or `leaf mcp` | Or implement Part I from [`/SPEC.md`](/SPEC.md) against [`/vectors/v0.1.json`](/vectors/v0.1.json) |

### Minimal Local File Loop

```js
import fs from "node:fs";
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();
const filePath = "study.leaf";

// 1. Read & parse (keep baseSource in memory to detect external edits)
const baseSource = fs.readFileSync(filePath, "utf8");
const doc = leaf.parse(baseSource);
if (doc.diagnostics.some((d) => d.severity === "error")) {
  throw new Error(`Invalid .leaf: ${doc.diagnostics[0].message}`);
}

// 2. Apply a line-preserving mutation and format idempotently
const mutated = leaf.applyMutation({
  op: "applyGuiPhraseMark",
  source: baseSource,
  ref: "ROM.8.1",
  style: "gold",
  phrase: "no condemnation",
  tr: "BSB",
});
const nextSource = leaf.format(mutated);

// 3. If another editor changed the file on disk, 3-way merge before atomic write
const diskSource = fs.readFileSync(filePath, "utf8");
const finalSource =
  diskSource === baseSource
    ? nextSource
    : leaf.format(leaf.mergeForSync(nextSource, diskSource, baseSource));

const tmpPath = `${filePath}.tmp-${process.pid}`;
fs.writeFileSync(tmpPath, finalSource, "utf8");
fs.renameSync(tmpPath, filePath);
```

### Multi-File & Read-Only Layers

Keep one personal `study.leaf` organized with `#tags` as the default. When mounting external reference layers (such as `tsk.leaf` or a group commentary file), keep them read-only on disk and combine in memory via `leaf.combine([{ name: "study.leaf", source: personalLeaf }, { name: "tsk.leaf", source: tskLeaf }])` (or pass multiple paths to `leaf query`) rather than mutating the user's primary file.

## Path 2: Remote Sync API (`/v1/leaf`)

All hosted sync speaks one canonical resource URL—`/v1/leaf` on `https://account.route.bible` (or any self-hosted Interleaf origin). Exhaustive request/response schemas live in [`/openapi.json`](/openapi.json).

### Authentication (Zero Developer Portal)

Every request carries `Authorization: Bearer <token>`:

- **Stateless OAuth 2.1 + PKCE:** Discover endpoints at `GET /.well-known/oauth-authorization-server`. Public HTTPS web apps identify themselves with an HTTPS URL `client_id` matching their `redirect_uri` origin; native and CLI apps may use RFC 8252 `http://127.0.0.1` loopback; or register statelessly via `POST /oauth/register` (RFC 7591).
- **Personal Access Tokens (PATs):** Account owners mint scoped `sv2.<userId>.<secret>` tokens via `POST /api/me/grants` (manage via `GET` / `DELETE /api/me/grants/<id>`).
- **Scopes:**
  - `leaf:read` — read, export, query (`?q=`), and subscribe to WebSocket pokes.
  - `leaf:propose` — read + append strictly attributed `by ai:<id>` / `by source:<id>` proposals via `PATCH text/plain` (structurally rejects `human:*`, `verified`, and JSON `ops` with `403`).
  - `leaf:write` — full read, `PATCH` (`text/plain` or JSON `ops`), and `PUT`.
  - Granular write scopes (`highlights:write`, `notes:write`, `schedules:write`) — permitted on matching `PATCH /v1/leaf` `application/json` `ops`.

### Endpoint Contract

| Request | Headers / Query | Behavior |
| --- | --- | --- |
| `GET /v1/leaf` | `Accept`: `text/plain`, `application/json`, or `text/markdown`; `If-None-Match`; `?canonical=1`; `?wikilinks=1`; `?q=<query>` | Returns raw `.leaf`, parsed AST JSON, Markdown, or Part II query JSON with `ETag: "<leaf_rev>"` and `Vary: Accept` (`304` when unchanged). |
| `HEAD /v1/leaf` | `If-None-Match` | Checks current `ETag` and byte length with zero body transfer (`304` when unchanged). |
| `PATCH /v1/leaf` | `Content-Type: application/json`, optional `Idempotency-Key` | Applies line-preserving structured `ops` (`mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename`) via server Rust core without altering `#` comments, block order, or unverified proposals. Returns `ETag` and `X-Leaf-Strategy: ops`. |
| `PATCH /v1/leaf` | `Content-Type: text/plain`, optional `Idempotency-Key` | Additive 2-way semantic union merge of a `.leaf` fragment with no prior `GET` required. Returns `ETag` and `X-Leaf-Strategy: union`. |
| `PUT /v1/leaf` | `Content-Type: text/plain`, required `If-Match: "<leaf_rev>"` (`428` if omitted), optional `Idempotency-Key` | Authoritative replace, edit, verification, or deletion. Fast-forwards at current rev, runs server-side 3-way semantic merge across the revision ring buffer (up to 64 revisions), or returns `412` with current `source` and `ETag`. |
| `GET /v1/leaf` *(WS)* | `Upgrade: websocket`, subprotocol `interleaf-poke-v1` (plus `token.<sv2>` in browsers) | Read-only hibernatable poke stream emitting `{"rev": <leaf_rev>}` on connect and whenever `.leaf` semantically changes (unaffected by sidecar state). |

### Path 2A: Minimal Thin Client (Zero WASM)

Use JSON `Accept` + JSON `ops` + WebSocket pokes when you never need to parse or serialize `.leaf` locally:

```js
const API = "https://account.route.bible/v1/leaf";
let etag = null;

async function fetchStudy(token) {
  const res = await fetch(API, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(etag ? { "If-None-Match": etag } : {}),
    },
  });
  if (res.status === 304) return null;
  if (!res.ok) throw new Error(`GET /v1/leaf failed: ${res.status}`);
  etag = res.headers.get("ETag");
  return res.json(); // SPEC.md ParsedDocument AST
}

async function applyOps(token, ops, idempotencyKey) {
  const res = await fetch(API, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ ops }),
  });
  if (!res.ok) throw new Error(`PATCH /v1/leaf failed: ${res.status}`);
  etag = res.headers.get("ETag");
  return res.json();
}

// Subscribe to live revision pokes in a browser (native clients may send Authorization header)
function connectPokes(token, onRev) {
  const ws = new WebSocket("wss://account.route.bible/v1/leaf", [
    "interleaf-poke-v1",
    `token.${token}`,
  ]);
  ws.addEventListener("message", (event) => {
    const { rev } = JSON.parse(event.data);
    if (`"${rev}"` !== etag) onRev(rev);
  });
  return ws;
}
```

### Path 2B: Offline-First `PUT` + `412` 3-Way Merge Loop

Store three values locally: `baseSource` (last synced server text), `baseEtag` (its `ETag`), and `localSource` (user's working text).

1. **Pull on connect or poke:** Call `GET /v1/leaf` (`Accept: text/plain`, `If-None-Match: baseEtag`). On `200`, if `localSource === baseSource`, replace both; otherwise merge locally via `mergeForSync(localSource, remoteSource, baseSource)` and update `baseSource = remoteSource`, `baseEtag = newEtag`.
2. **Push edits optimistically:** Send `PUT /v1/leaf` with `If-Match: baseEtag` and `Idempotency-Key`.
   - **`200`:** Server either fast-forwarded (`X-Leaf-Strategy: fast-forward`) or 3-way merged server-side (`merged: true`). Update `baseEtag` and set both `baseSource` and `localSource` to the authoritative response `source`.
   - **`412 Precondition Failed`:** Local base aged past the server's merge window. Read the response's current `source` and `ETag`, compute `const next = leaf.mergeForSync(localSource, remote.source, baseSource)`, update `baseSource = remote.source` and `baseEtag = remote.etag`, and retry `PUT` once.
   - **`422 Unprocessable Entity`:** Surface `diagnostics` to the user without discarding `localSource`.

## Path 3: `.leaf` Git Repositories

Because `.leaf` is line-oriented plain UTF-8 text, a Git repository works as a portable sync and archival backend with four simple rules:

1. **Format before every commit:** Always run `leaf.format(source)` before writing so commits contain minimal, deterministic diffs (optionally run `leaf.order(source, "canonical")` when stable cross-device diffs matter more than chronological append order).
2. **Default to one `study.leaf` file:** Organize topics with `#tags` rather than one-file-per-verse directories—a 50-year archive (~20,000 annotations) stays ~1.3–2.5 MB and diffs in milliseconds.
3. **Resolve merge conflicts semantically:** If `git merge` or `git rebase` conflicts on `study.leaf`, read `:1:study.leaf` (`base`), `:2:study.leaf` (`ours`), and `:3:study.leaf` (`theirs`) and resolve cleanly via `leaf.mergeForSync(ours, theirs, base)` instead of leaving `<<<<<<<` conflict markers in the file.
4. **Interop with offline `.bundle` archives:** Standard Git repos are directly compatible with Interleaf's in-browser Git v2 `.bundle` exports (`git clone interleaf-study.bundle`). See [Single-File & Layers](/docs/workflows/single-and-multi-file).

## Client Acceptance Checklist

Verify every item below before shipping a `.leaf` client:

1. **Conformance:** Pass every test vector in [`/vectors/v0.1.json`](/vectors/v0.1.json) (automatic when embedding `interleaf-core` / `interleaf` WASM).
2. **Lossless edits:** Never strip `#` comments, original `@REF` block order, closed `::: ... :::` draft containers, or unverified `ai:*` / `via` proposals when saving.
3. **Strict provenance:** Never forge `human:*` actors or `verified human:*` stamps without explicit human confirmation; verifying an `ai:*` or `via` artifact must preserve the original `by` / `via` metadata.
4. **Translation-agnostic headers:** Never emit top-level `translation` (`W002`) or `status` (`W005`); attach `[tr <CODE>]` locally only on phrase marks or reads where wording matters.
5. **Validate & format idempotently:** Confirm zero `E001`–`E019` diagnostics before saving and `format(format(x)) === format(x)`.
6. **Safe sync retries (Path 2):** Send `If-None-Match` on refreshes, `Idempotency-Key` on retried writes, and `If-Match` on `PUT` with `412` `mergeForSync` recovery.
7. **Calm author display:** Render human authors as their name (`dylan`, not `human:dylan`), while keeping explicit `ai:<model>` / `via` / `proposed` indicators visible until human-verified.
