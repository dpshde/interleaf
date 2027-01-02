---
title: "Add .leaf to Your App"
seoTitle: "Add .leaf Import & Export to Your Bible App | Swift, Kotlin, JS/WASM, Rust, Python, Go & Blood SDKs"
description: "Ship .leaf plain-text Bible note import and export in your Bible app today with zero-dependency SDKs (SwiftPM, Android AAR, npm/WASM, Rust, Python, Go, Blood), 85-book v11n, and 3-way merge."
section: "For Bible Apps"
order: 3
---

# Add `.leaf` to Your App

Give your users portable highlights, margin notes, cross-references, and reading logs in **Part I (`v1.0-rc1`)**—zero server, zero Bible text corpus, and zero runtime dependencies. Machine-readable contracts: [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) · [`/interleaf-core.d.ts`](/interleaf-core.d.ts) · [`/openapi.json`](/openapi.json).

| Stage | Status | What Your App Ships |
| --- | --- | --- |
| **1. File Import & Export** | **Ship today** | Import/export `.leaf` files locally via single-source SDK (`Swift`, `Kotlin`, `JS/WASM`, `Rust`, `Python`, `Go`, `Blood`, `C ABI`) |
| **2. Live Sync (OAuth & API Keys)** | **Preview** | Sync a user's `.leaf` live across participating apps via OAuth 2.1 + PKCE or scoped API keys ([Live Sync Preview](/docs/automate/live-sync)) |
| **Git / Local Folder Sync** | **Optional** | `format()` before save + `mergeForSync(local, remote, base)` on conflicts (`interleaf-study.bundle`) |

## 1. Install the SDK

Never hand-roll 85-book `v11n: eng` verse bounds, reference parsers, or `.leaf` writers—every binding wraps the exact same `interleaf-core` engine:

| Platform | Binding |
| --- | --- |
| **Swift / Apple** | SwiftPM [`dpshde/interleaf`](https://github.com/dpshde/interleaf) (`InterleafCore` 5-slice XCFramework — iOS + macOS, zero Cargo needed) |
| **Android / Kotlin** | `bible.interleaf:interleaf-android` on Maven Central (16 KB-aligned 3-ABI AAR; or `.aar` on GitHub Releases) |
| **JS / TS / Web** | `npm i interleaf` (`loadInterleaf()`, or sync `createInterleafSync(wasm)` via `interleaf/wasm`) |
| **Rust / C ABI** | `cargo add interleaf-core` · `interleaf-import` (`std`-only Part I by default; `features = ["full"]` for mutators/queries; C header `include/interleaf_ffi.h`) |
| **Python** | `pip install interleaf-core` (zero-dep universal `ctypes` wheels for macOS / Linux / Windows) |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` (`wazero`, `CGO_ENABLED=0`) |
| **Blood** | [`dpshde/leaf-blood`](https://github.com/dpshde/leaf-blood) — pure-Blood (`caps: []`, `0 std.Unsafe`) Part I (`v1.0-rc1`) library (native + `wasm32`) |

## 2. Export & Import `.leaf` Files

Each SDK exposes the same core loop: **export** your app's highlights/notes/reads into canonical `.leaf` via `applyMutation` + `format`, **import** any user `.leaf` file via `parse`, and resolve concurrent edits via `mergeForSync`:

```swift
import InterleafCore

// Export: append a highlight/note and format to canonical .leaf
let exported = InterleafCore.formatDocument(InterleafCore.applyMutation([
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
]))

// Import: parse & validate any user .leaf file against 85-book v11n: eng
let doc = InterleafCore.parseDocument(userLeafText)
// doc.artifacts -> marks, notes, xrefs, reads; doc.diagnostics -> [] on valid files

// Lossless 3-way merge when re-importing or syncing disk/iCloud changes
let merged = InterleafCore.mergeForSync(local: exported, remote: disk, base: base).merged
```

```kotlin
import bible.interleaf.InterleafCore
import org.json.JSONObject

// Export: write a highlight and emit canonical .leaf
val exported = InterleafCore.formatDocument(InterleafCore.applyMutation(
    JSONObject().put("op", "applyGuiMark").put("source", base).put("ref", "ROM.8.1").put("style", "gold").put("actor", "human:dylan")
))

// Import: parse any user .leaf file into structured JSON IR (artifacts + diagnostics)
val doc = JSONObject(InterleafCore.parseDocumentJson(userLeafText))
val artifacts = doc.getJSONArray("artifacts")

// Lossless 3-way merge on concurrent edits
val merged = InterleafCore.mergeForSync(local = exported, remote = disk, base = base).merged
```

```js
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();

// Export: mutate & format into canonical UTF-8 .leaf
const exported = leaf.format(leaf.applyMutation({
  op: "applyGuiPhraseMark",
  source: base,
  ref: "ROM.8.1",
  style: "gold",
  phrase: "no condemnation",
  tr: "BSB",
}));

// Import: parse any user .leaf file with 85-book v11n validation
const doc = leaf.parse(userLeafText);
// doc.artifacts: [{ kind: "mark" | "note" | "xref" | "read", ref, ... }]
// doc.diagnostics: [] when valid

// Lossless 3-way merge if the file changed elsewhere
const out = leaf.format(leaf.mergeForSync(exported, disk, base).merged);
```

```python
import interleaf_core as interleaf

exported = interleaf.format(interleaf.apply_mutation({
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
}))
doc = interleaf.parse(user_leaf_text)
merged = interleaf.merge_for_sync(exported, disk, base)["merged"]
```

```blood
namespace my_app

pub fn example(src: str) {
    let canonical = interleaf.parse_ref("Romans 8:28-30")
    let formatted = interleaf.format_document(src)
    let ok = interleaf.validate_proposal("by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue #study\n").ok
    let _ = (canonical, formatted, ok)
}
```

## 3. Exporting from an Existing App (Checklist)

When exporting your app's own database records into `.leaf` (rather than editing an existing `.leaf` file with `applyMutation`), follow this checklist to avoid subtle export bugs:

- **Serialize, order, then validate:** Build a `ParsedDocument`, call `serialize(doc)`, run `order(source, "canonical")`, and verify `parse(output).diagnostics` has zero `error` entries before writing the file (`serialize()` formats verbatim and does not re-validate).
- **Keep `[[REF]]` links intact and non-reflexive:** Preserve inline `[[ROM.5.16]]` links whole (never split a range like `[[ROM.5.1]]-11`), and omit links pointing back to the note's own `@REF` passage.
- **Use `xref` for link-only entries:** Emit `xref -> ...` instead of a `note:` when a record holds only cross-references.
- **Keep note bodies plain Markdown:** Reduce rich text to paragraphs, `-` bullets, `*italic*`/`**bold**`, and plain URLs.
- **Leave out pasted Bible text and redundant titles:** Never copy Scripture verse text into `note:` bodies, and drop auto-generated headings that only repeat the passage or date.
- **Attach `[tr <CODE>]` only to quoted phrases:** Put `[tr ESV]` on `mark ... "quoted words"` (or `read`), not on whole-verse highlights.
- **Distinguish `by` vs. `via`:** Use `by source:<app>` for app-authored commentary, and `by human:"<User Name>"` with `[via source:<app>]` for notes the reader wrote inside your app.
- **Skip redundant book tags:** Omit synthetic tags that merely duplicate the passage's book name (e.g. `#romans` under `@ROM.8.1`). Unicode user tags (`#은혜`, `#gnädig`, `#café`) are natively valid via `normalizeTag()`.
- **Handle verse-free notes deliberately:** Part I is strictly Scripture-anchored; place verse-free prayers or sermon outlines inside `::: ... :::` blocks (which preserve text verbatim with `W007`) or export them alongside `.leaf` as sibling Markdown.

## 4. Mapping `.leaf` to Your App's Data Model

| `.leaf` Concept | Your App's Storage | Interop Rule |
| --- | --- | --- |
| `@ROM.8.1-2` / `@ISA.52.13-53.12` | Verse / passage ID | Store canonical USFM (`v11n: eng`, 85 books); use `parseRef` / `expandRef` to map any translation's verse display |
| `mark gold "phrase" #tag [tr BSB]` / `mark #bookmark` | Highlight color, optional quote, or styleless bookmark/tag | 6 standard styles (`gold`, `blue`, `green`, `pink`, `purple`, `orange`) + `underline`, or omit `<style>` (`style: "none"`) with ≥1 `#tag` for unhighlighted bookmarks/passage tags; quote & `[tr]` degrade cleanly to whole-verse highlight in other translations |
| `note: #tag` (multi-line body) | Margin note / study note | Plain text or `-` bullet outline; inline `[[ROM.5.16]]` wikilinks |
| `xref -> ISA.53.5 [rel fulfills]` | Cross-reference link | Directed (`->`) or bidirectional (`<->`) with relation label |
| `read 2026-12-19 [plan "..."]` | Reading history / plan check | Completed reading dates only (never pre-fill future dates) |
| `by human:*` / `by ai:*` / `verified` | Authorship & AI state | Display human authors by name (`dylan`, not `human:dylan`); keep `ai:*` items marked `proposed` until a human verifies them |
| Unknown `[meta]` & `#` comments | Round-trip passthrough | Preserve untouched (`W004`) when mutating via `applyMutation` + `mergeForSync` |

## 5. Free Migration & Ready-Made Commentary Packs

Shipping `.leaf` support gives your app two immediate bonuses without writing bespoke parsers:

- **Import users from other Bible apps (`interleaf-import`):** One call (`importToLeaf`) converts exports from **YouVersion, Logos, Obsidian, Olive Tree, Readwise, `route.bible`, TSK, HTML, CSV, and JSON** directly into canonical `.leaf` ([Importers & Exporters](/docs/workflows/importing)).
- **49 validated open `.leaf` commentary & TSK packs (`325,305` notes, `406,610` xrefs, `8,526` chains):** Mount read-only layers in memory with `leaf.mergeDocuments(...)` (or collapse with `leaf.combine(...)`) from `https://interleaf.bible/library/catalog.json` (CORS `*`, Brotli-11), [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library) (41 Public Domain / CC0 packs), or [`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) on Hugging Face. Minimal ~200-LOC starter: [`dpshde/bible-app-starter`](https://github.com/dpshde/bible-app-starter).

## 6. Git Repositories & Next Step: Live Sync (Preview)

- **`.leaf` in Git / iCloud / Dropbox:** Run `format()` before write, keep one `study.leaf` organized with `#tags` (compatible with `git clone interleaf-study.bundle`), and resolve conflicts via `mergeForSync(ours, theirs, base).merged`—never leave `<<<<<<<` conflict markers.
- **Next: Live Sync via OAuth 2.1 & API Keys (Preview):** Once your app reads and writes `.leaf`, you are one thin transport layer away from syncing a user's live `.leaf` file over `/v1/leaf` (`ETag`/`If-Match` + `interleaf-poke-v1` WebSocket pokes) via OAuth 2.1 or scoped user API keys. See [Live Sync (Preview)](/docs/automate/live-sync).

## Conformance & Getting Listed

- Pass [`/vectors/v0.1.json`](/vectors/v0.1.json), confirm `0` `E001`–`E019` errors before export, never emit top-level `translation`/`status`, and never forge `verified human:*`.
- Building a Bible app, study reader, or plugin that imports or exports `.leaf`? Open a PR or issue on [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf) to be listed as a supported `.leaf` app.
