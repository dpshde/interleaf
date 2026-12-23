# InterleafCore (Swift Package Manager)

Zero-dependency standalone Swift library wrapping the single-source Rust **Interleaf (`.leaf`)** Scripture study engine (`InterleafCore.xcframework` for iOS device, iOS Simulator, and macOS — no Cargo toolchain required).

## Install

Add InterleafCore to your `Package.swift`:

```swift
dependencies: [
    .package(url: "https://github.com/dpshde/interleaf", from: "0.13.0"),
]
```

And add `"InterleafCore"` to your target's `dependencies`.

## Quickstart

```swift
import InterleafCore

let source = """
by human:dylan

@ROM.8.1
  mark gold "no condemnation" #gospel
"""

let doc = InterleafCore.parseDocument(source)
assert(doc.diagnostics.isEmpty)

let mutated = InterleafCore.applyMutation([
    "op": "applyGuiMark",
    "source": source,
    "ref": "ROM.8.28",
    "style": "blue",
    "actor": "human:dylan",
])
let formatted = InterleafCore.formatDocument(mutated)

// 85-book Paratext v11n: eng canon
assert(InterleafCore.engMaxVerse(book: "MAT", chapter: 12) == 50)
assert(InterleafCore.humanRefLabel("ROM.8.1-2") == "Romans 8:1-2")

// 3-way semantic merge
let merged = InterleafCore.mergeForSync(local: formatted, remote: source, base: source)
print(merged.merged)
```

## Scoped Formatting & Offline Draft Conversion

```swift
let scoped = InterleafCore.formatScoped(
    fullSource: fullSource,
    sliceText: chapterSlice,
    mode: "canonical"
)

// Optional: load verse corpus + SearchPackV3 (https://interleaf.bible/pack/search-pack.json)
// once for zero-ML v6-Det paraphrase grounding inside ::: ... ::: draft blocks.
InterleafCore.loadCorpus(verses)
InterleafCore.loadSearchPack(packJSONString)
let converted = InterleafCore.convertDraftBlocks(
    source: chapterSlice,
    today: "2026-12-21",
    hint: "#sermon",
    headerSource: fullSource
)
```

## Local Development

```bash
./scripts/build-swift-xcframework.sh --local
INTERLEAF_LOCAL_XCFRAMEWORK=1 swift test
```
