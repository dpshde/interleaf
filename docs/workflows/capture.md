---
title: "Capture & Convert"
seoTitle: "Convert Voice, Supernote, reMarkable & Handwritten Bible Notes to .leaf"
description: "Turn unreferenced sermon notes (:::), voice memos, handwritten Bible margins, Supernote .note, reMarkable .rmdoc, and emails into verbatim .leaf proposals."
section: "Workflows"
order: 11.5
---

# Capture & Convert

Two paths turn unreferenced notes into proposed `@REF` entries while keeping your exact words untouched:

| Path | Runs Where | Best For | Provenance |
| --- | --- | --- | --- |
| **Offline `:::` Convert** | 100% offline in Web, iOS, and `interleaf convert` (`v6-Det` + BSB) | Typed/pasted rough notes, `.txt`/`.md`, Supernote `.note`/`.mark`, reMarkable `.rmdoc` dropped into Raw | `[via tool:convert, date YYYY-MM-DD]` |
| **[Interleaf Capture](https://capture.interleaf.bible)** | Stateless Worker (`capture.interleaf.bible`) + offline fallback | Voice audio, photos of handwritten margins, verbally unreferenced reflections, e-ink OCR | `[via tool:capture]` or `[via ai:<model>]` |

## Draft Containers (`::: ... :::`) & Offline Convert

Wrap rough text in column-0 `:::` (or `::::` to nest literal `:::`) with an optional passage/`#tag` hint. Type `:::` in Web/iOS Raw (or tap `:::` in the keyboard bar) to auto-close, drop files onto Raw, and click **Convert** (or run `interleaf convert`):

```interleaf
::: Prov 16 #sermon
Plans are good, but ultimately it's God who establishes our steps.
cf. Rom 8:28
Buy coffee filters after church
:::
```

Converting snaps explicit refs, turns `cf.`/`->` into `xref`, grounds paraphrases against BSB, and leaves non-Scripture lines safely inside `:::`:

```interleaf
@PRO.16.9
  xref -> ROM.8.28 [via tool:convert, date 2026-12-20]
  note: #sermon [via tool:convert, date 2026-12-20]
    Plans are good, but ultimately it's God who establishes our steps.

:::
Buy coffee filters after church
:::
```

```bash
interleaf convert study.leaf          # preview on stdout
interleaf convert --write study.leaf  # apply in place
```

> Closed non-empty draft blocks emit `W007` and round-trip verbatim through `interleaf fmt` and 3-way sync; unclosed fences emit `E017`. Already editing inside an `@REF` block? Search verses inline without `:::` by typing remembered words after `[[`, `xref ->`, or `@` ([Inline Scripture Search](/docs/language/annotations#inline-scripture-search)).

## Interleaf Capture (`capture.interleaf.bible`)

- **Inputs:** Browser voice recording / audio upload, handwritten margin photos, Supernote `.note`/`.mark`, reMarkable `.rmdoc`/`.txt`, PWA share target, and unreferenced prose.
- **Email-to-`.leaf` auto-ingest:** Signed-in users can enable a private, rotatable capability address (`in1.<id>.<secret>[+tag]@...`) and forward notes, reMarkable PNG/Text exports, or voice memos straight into their vault as strictly `proposed` entries (reusing Capture's shared routing & proof pipeline, enforced by Rust `leaf:propose` validation, and deduplicated by `Message-ID`).
- **0-byte-mutation proof:** Incoming lines are hashed (`SHA-256`) before routing; the router returns only span IDs + USFM coordinates/filter enums (zero prose fields permitted), and the compiler verifies byte identity and `0` `interleaf check` errors.
- **Output:** Download/copy `.leaf` with **zero account**, or sign in with `route.bible` to append via `PATCH /v1/leaf`.

## Review & Verify

```query
artifacts where via != none and verified = none
```
