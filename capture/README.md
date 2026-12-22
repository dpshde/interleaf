# Interleaf Capture

Stateless Cloudflare Worker (`capture.interleaf.bible`, isolated via `capture/cloudflare.config.ts`) inside the `interleaf` repository turning **voice reflections**, **pasted or verbally unreferenced notes**, **Supernote `.note`/`.mark`**, and **reMarkable `.rmdoc`/`.txt`** into verified [Interleaf](https://interleaf.bible) (`.leaf`) study artifacts—with **zero custom model weights** and a **cryptographic 0-byte-mutation proof**.

## Architecture

1. **Modality Adapters (`capture/src/core/`):** Convert voice transcripts, pasted lines, Supernote `RECOGNTEXT` + `RATTA_RLE` ink layers, or reMarkable exports into immutable `VerbatimSpan[]` stamped with `SHA-256` digests.
2. **Zero-Prose Filter & Router (`capture/worker/ai-router.ts`):** Uses Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo` for voice + `@cf/google/gemma-4-26b-a4b-it` with a zero-prose JSON Schema) to anchor explicit or verbally unreferenced passages and filter non-Scripture clutter (`metadata_date_title`, `non_scripture_clutter`, `too_broad_no_unique_ref`).
3. **Deterministic Proof Compiler (`capture/src/core/compiler.ts` + `packages/interleaf`):** Imports the single-source Rust WASM engine and `.leaf` syntax tokenizer directly from `../packages/interleaf` (zero vendored copies, zero duplicate regex tokenizers), verifying zero prose keys, post-`format()` `SHA-256` byte identity, `100%` span conservation, and `interleaf check` diagnostics (`0` errors).
4. **Zero-Lock-In Output:** Download or copy `.leaf` with **zero account**, or push additively via `PATCH /v1/leaf` over the optional `env.VAULT` service binding into the stateful `interleaf` Worker.
5. **Email-to-`.leaf` Auto-Ingest (`email()` Worker via `postal-mime`):** Optional per-user rotatable lowercase base32 capability address (`in1.<uid>.<secret>[+tag]@<INTERLEAF_CAPTURE_EMAIL_DOMAIN>`) stored inside `UserLeafDO` (zero D1 migrations, zero DB in `capture`) with a 5-event recent activity log. Accepts `.leaf` files, stamped PNG/PDF containers (`extractLeafContainer`, `$0` AI), text PDFs / `.docx` (Workers AI `toMarkdown`), `.rmdoc` / `.note` text layers, Text/HTML forwards, PNG/JPEG/WebP scans (Vision OCR), and audio (Whisper), enforcing strictly `proposed` writes via Rust WASM `validateProposalWasm` + `Message-ID` dedup.

## Commands (from repo root)

```bash
mise run check:capture   # typecheck + unit tests + production build
mise run capture:dev     # local dev server (http://localhost:4182)
mise run capture:deploy  # clean-trunk guard + check:capture + cf deploy (isolated Worker)
```
