# interleaf-core

Zero-dependency native Python bindings for the single-source Rust **Interleaf (`.leaf`)** Scripture study engine (`crates/interleaf-core` + `crates/interleaf-import`).

Uses Python's built-in `ctypes` over the bundled native `libinterleaf_ffi` C-ABI library — no Cargo toolchain required at install time, and one universal wheel per OS/CPU covers Python 3.9+ and PyPy.

## Install

```bash
pip install interleaf-core
# or download the platform .whl directly from GitHub Releases:
# https://github.com/dpshde/interleaf/releases
```

## Quickstart

```python
import interleaf_core as interleaf

source = """by human:dylan

@ROM.8.1
  mark gold "no condemnation" #gospel
"""

doc = interleaf.parse(source)
assert len(doc["diagnostics"]) == 0

mutated = interleaf.apply_mutation({
    "op": "applyGuiMark",
    "source": source,
    "ref": "ROM.8.28",
    "style": "blue",
    "actor": "human:dylan",
})
formatted = interleaf.format(mutated)

# 85-book Paratext v11n: eng canon
assert interleaf.eng_max_verse("MAT", 12) == 50
assert interleaf.human_ref_label("ROM.8.1-2") == "Romans 8:1-2"

# 3-way semantic merge (ideal for sync & Git conflicts)
merged = interleaf.merge_for_sync(formatted, source, source)
print(merged["merged"])
```

## Scoped Formatting & Offline Draft Conversion

```python
# Format only the active chapter/book slice without disturbing other chapters
scoped = interleaf.format_scoped(full_source, chapter_slice, mode="canonical")

# Optional: load a verse corpus + SearchPackV3 (https://interleaf.bible/pack/search-pack.json)
# once for full zero-ML v6-Det paraphrase grounding inside ::: ... ::: draft fences
interleaf.load_corpus(verses)
interleaf.load_search_pack(pack_json_str)
conv = interleaf.convert_draft_blocks(
    chapter_slice,
    today="2026-12-21",
    hint="#sermon",
    header_source=full_source,
)
```

## License

MIT — see [LICENSE](LICENSE).
