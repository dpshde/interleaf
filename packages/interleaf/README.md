# interleaf

Zero-dependency WASM engine for **Interleaf** (`.leaf`), an open-source, human-editable plain-text Bible study language.

Compiled directly from the single-source-of-truth Rust core (`interleaf-core` + `interleaf-import`). Works identically in Node 18+, Bun, Deno, browsers, Obsidian plugins, VS Code extensions, and Cloudflare Workers.

## Install

```bash
bun add interleaf
# or
npm install interleaf
```

## Quickstart (Node / Bun / Deno / Browser)

```ts
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();

const source = `title "Romans 8"
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ISA.53.5 [rel fulfills, by ai:claude]
  note: #justification
    - Forensic acquittal in union with Christ.
`;

// Parse & validate against 85 books (66 Protestant + 19 Deuterocanonical) in v11n: eng
const doc = leaf.parse(source);
console.log(doc.diagnostics); // []
console.log(doc.artifacts.length); // 3

// Canonical reference parsing & bounds check
console.log(leaf.parseRef("Rom 8:1-4")?.canonical); // "ROM.8.1-4"
console.log(leaf.parseRef("ROM.13.15")); // null (out of bounds)

// Idempotent formatter & permutation-invariant canonicalizer
const formatted = leaf.format(source);
const canonical = leaf.canonicalize(source);

// Structured Part II queries (no database or Bible corpus needed for study artifacts)
const proposed = leaf.query(source, "artifacts where by = ai:* and verified = none");
console.log(proposed.items);

// Deletion-preserving 3-way sync merge
const merged = leaf.mergeForSync(localLeaf, remoteLeaf, baseLeaf);
```

## Cloudflare Workers & Bundlers

`interleaf/wasm` exports the raw `.wasm` binary directly so Workers and bundlers can instantiate synchronously without filesystem reads:

```ts
import { createInterleafSync } from "interleaf";
import wasmModule from "interleaf/wasm";

const leaf = createInterleafSync(wasmModule);
```

With Vite or esbuild in the browser, pass a `?url` import to `loadInterleaf`:

```ts
import { loadInterleaf } from "interleaf";
import wasmUrl from "interleaf/wasm?url";

const leaf = await loadInterleaf(wasmUrl);
```

In bundled CommonJS Node servers (`esbuild --format=cjs`), `import.meta.url` is empty so `loadInterleaf()` cannot infer the default WASM path — read the `.wasm` bytes directly and pass them in:

```ts
import { readFile } from "node:fs/promises";
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf(await readFile(pathToInterleafWasm));
```

## Validating Serialized Exports

`serialize()` formats a `ParsedDocument` structure verbatim without re-running parser validation. When exporting from your own app's records, always run `order(..., "canonical")` and verify `parse(output).diagnostics` has zero errors before saving:

```ts
const out = leaf.order(leaf.serialize(doc), "canonical");
const errors = leaf.parse(out).diagnostics.filter((d) => d.severity === "error");
if (errors.length > 0) throw new Error(errors.map((e) => `${e.code}: ${e.message}`).join("; "));
```

## Offline Draft Conversion & Scoped Views

`convertDraftBlocks()` grounds closed `::: ... :::` draft containers (column-0 standalone drafts or 2-space indented `  :::` drafts owned by an `@REF` block) into `[via tool:convert]` proposals. Explicit references work with zero data; for full offline `v6-Det` paraphrase and quote matching, load a verse corpus plus the published `SearchPackV3` pack once:

```ts
leaf.loadCorpus(verses); // [{ ref: "ROM.8.1", bsb: "..." }, ...] or TSV
const pack = await fetch("https://interleaf.bible/pack/search-pack.json").then((r) => r.arrayBuffer());
leaf.loadSearchPack(pack);

const res = leaf.convertDraftBlocks(source, { today: "2026-12-21", hint: "", keepProse: false });
// For chapter/book editors, pass `headerSource: fullSource` to convert only the visible slice,
// and use `leaf.formatScoped(fullSource, sliceText, "canonical")` + `spliceScopedScript` to format in place.
```

## API Surface

- **Documents & Sync:** `parse`, `mergeDocuments`, `format`, `formatScoped`, `canonicalize`, `safeCanonicalize`, `serialize`, `order`, `combine`, `mergeForSync`, `hasSemanticChanges`, `prepareSemanticDiffPair`, `describeCommit`, `resolveCommitMessage`
- **Canon & References (`v11n: eng`):** `booksCatalog`, `engVerseCounts`, `engMaxVerse`, `parseRef`, `expandRef`, `refInScope`, `humanRefLabel`, `compareRefs`, `buildVerseRange`
- **Queries, Rules & Offline Search/Convert:** `validateWhere`, `liftQuery`, `parseQueryParts`, `loadCorpus`, `loadSearchPack`, `searchScripture`, `convertDraftBlocks`, `query`, `evaluateRules`, `applyTagRules`
- **2-Way Mutations, Highlighting & IntelliSense:** `applyMutation`, `completeLeaf`, `findPhraseSpan`, `findPhraseSpans`, `validateProposal`, `normalizeTag`, `tokenizeLine`, `tokenizeNoteBodyLine`, `tokenizeScript`
- **Importers & Exporters:** `detectImportFormat`, `mapColorToStyle`, `normalizeDate`, `normalizeExternalRef`, `importToLeaf`, `exportMarkdown`, `exportObsidian`, `exportHtml`, `exportCsv`, `exportJson`

## Specification & Conformance

- Formal specification (Part I `v1.0-rc1` + Part II): [`SPEC.md`](https://github.com/dpshde/interleaf/blob/main/SPEC.md)
- Language-agnostic conformance vectors: [`vectors/v0.1.json`](https://github.com/dpshde/interleaf/blob/main/vectors/v0.1.json)
- Rust crates: [`interleaf-core`](https://crates.io/crates/interleaf-core), [`interleaf-import`](https://crates.io/crates/interleaf-import)

## License

MIT
