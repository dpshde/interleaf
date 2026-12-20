# Interleaf Capture — Agent Guide

Stateless isolated Cloudflare Worker shell (`capture.interleaf.bible`) inside `interleaf` (`capture/`) turning voice reflections, pasted/unreferenced notes, Supernote `.note`/`.mark`, and reMarkable `.rmdoc`/text exports into SHA-256 verified Interleaf (`.leaf`) artifacts.

## Non-Negotiable Invariants
1. **Zero-prose AI routing ("make impossible states impossible"):** Workers AI models (`@cf/google/gemma-4-26b-a4b-it`) NEVER emit note prose. Every routing payload is schema-locked to span-index keys (`s0..sN`) containing only canonical USFM codes and enums (`kind`, `ref`, `to_ref`, `rel`, `confidence`, `filter_reason`).
2. **Cryptographic 0-byte mutation proof:** Every emitted `note:` body line in the post-formatted `.leaf` output MUST match the SHA-256 digest of its untouched `VerbatimSpan.rawText`.
3. **Strict filtering + 100% span conservation:** Non-Scripture clutter, dates, prayer lists, and overly broad reflections (`kind: "filter"`, `ref: ""`) MUST stay out of `.leaf`, while remaining conserved in `filtered[]` so nothing silently disappears.
4. **Single-source-of-truth WASM core & highlighter:** Never vendor `packages/interleaf/`, duplicate 85-book `v11n: eng` tables, poke raw WASM pointers, or copy `.leaf` syntax tokenizers. Import directly from `../packages/interleaf/index.js` (`packages/interleaf/interleaf_wasm.wasm`).
5. **Cloudflare only:** Deploy strictly as an isolated Cloudflare Worker (`capture/cloudflare.config.ts`). Zero stateful databases live here; optional `env.VAULT` bridges into the stateful `interleaf` Worker.

## Verification
Run `mise run check:capture` (included in `mise run check:all` and CI) before claiming done.
