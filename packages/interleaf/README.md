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

## API Surface

- **Documents & Sync:** `parse`, `mergeDocuments`, `format`, `canonicalize`, `safeCanonicalize`, `serialize`, `order`, `combine`, `mergeForSync`, `hasSemanticChanges`, `prepareSemanticDiffPair`, `describeCommit`, `resolveCommitMessage`
- **Canon & References (`v11n: eng`):** `booksCatalog`, `engVerseCounts`, `engMaxVerse`, `parseRef`, `expandRef`, `refInScope`, `humanRefLabel`, `compareRefs`, `buildVerseRange`
- **Queries & Rules:** `validateWhere`, `liftQuery`, `parseQueryParts`, `loadCorpus`, `query`, `evaluateRules`, `applyTagRules`
- **2-Way Mutations & IntelliSense:** `applyMutation`, `completeLeaf`
- **Importers & Exporters:** `detectImportFormat`, `mapColorToStyle`, `normalizeDate`, `normalizeExternalRef`, `importToLeaf`, `exportMarkdown`, `exportObsidian`, `exportHtml`, `exportCsv`, `exportJson`

## Specification & Conformance

- Formal v0.1 specification: [`SPEC.md`](https://github.com/dpshde/interleaf/blob/main/SPEC.md)
- Language-agnostic conformance vectors: [`vectors/v0.1.json`](https://github.com/dpshde/interleaf/blob/main/vectors/v0.1.json)
- Rust crates: [`interleaf-core`](https://crates.io/crates/interleaf-core), [`interleaf-import`](https://crates.io/crates/interleaf-import)

## License

MIT
