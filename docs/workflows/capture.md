---
title: "Capture & Convert"
description: "Turn rough sermon notes, ::: draft blocks, voice recordings, handwritten margins, Supernote .note/.mark, and reMarkable .rmdoc files into verified .leaf study artifacts."
section: "Workflows"
order: 10.5
---

# Capture & Convert

Real Bible study rarely starts with canonical USFM coordinates. You jot sermon thoughts without verse numbers, speak a reflection after morning reading, mark up a Supernote or reMarkable page, or snap a photo of a handwritten margin.

Interleaf gives you two complementary paths to turn rough notes into canonical Part I `.leaf` artifacts—both keeping your exact words intact and marking automated placement as `proposed` until you verify it.

## Offline Convert vs. Interleaf Capture

| Workflow | Where It Runs | Best For | Provenance |
| --- | --- | --- | --- |
| **Draft Containers (`::: ... :::`) + Convert** | 100% offline in Web Reader, iOS app, and `leaf convert` CLI (Rust WASM / C-FFI + `v6-Det`) | Typed/pasted sermon notes, quick thoughts mid-study, `.txt`/`.md`, Supernote `.note`/`.mark`, reMarkable `.rmdoc` dropped into Raw `.leaf` | `by human:<id> [via tool:convert, date YYYY-MM-DD]` (`proposed`) |
| **[Interleaf Capture](https://capture.interleaf.bible)** | Stateless Cloudflare Worker (`capture.interleaf.bible`) with deterministic offline fallback | Voice recordings, phone photos of handwritten pages, verbally unreferenced notes, Supernote & reMarkable notebooks needing OCR or semantic verse routing | `by human:<id> [via tool:capture, date YYYY-MM-DD]` or `[via ai:<model>]` (`proposed`) |

## Draft Containers (`::: ... :::`)

Column-0 colon fences (`:::` or `::::`) act as a lossless staging buffer inside any `.leaf` file. Because the delimiter uses `:` rather than backticks, `.leaf` files embed cleanly inside Markdown fenced code blocks, and you can paste literal Markdown, quotes, headings, or code directly inside a draft container without syntax errors.

```interleaf
::: Prov 16 #sermon
Plans are good, but ultimately it's God who establishes our steps.
cf. Rom 8:28
Buy coffee filters after church
:::
```

### Fence Rules

- **Optional passage & tag hint:** Add a book/chapter hint and/or `#tags` after the opening `:::` (for example, `::: Prov 16 #sermon` or `::: ROM.8 #assurance`) to scope verse grounding and apply default tags to every converted artifact.
- **Nested colons (`::::`):** Open with four or more colons (`::::`) if your draft text contains literal column-0 `:::` lines; a closing fence must have at least as many colons as its opener.
- **Safe inside `note:` blocks:** Indented `:::` inside an open `note:` body remains ordinary note prose and never opens a draft fence.
- **Non-destructive formatting & sync:** `leaf fmt` and 3-way sync preserve closed draft blocks verbatim until you convert or remove them. Unconverted non-empty draft blocks emit warning `W007` (rejected by `leaf check --strict` and `leaf:propose`), and an unclosed fence emits error `E017`.

## Converting Drafts Offline (`via tool:convert`)

When you convert a closed `::: ... :::` block, Interleaf runs its zero-dependency Rust engine (`v6-Det` + embedded BSB corpus) 100% offline:

1. **Explicit references snap deterministically:** Patterns like `Rom 8:28 - ...`, `Proverbs 16:9:`, `@ROM.8.1`, `v. 9`, and `[[REF]]` resolve directly via `parse_ref`.
2. **Cross-references become `xref` lines:** Standalone `cf. Rom 5:1`, `see Isa 53:5`, `-> GAL.2.16`, and `<-> JHN.3.18` lines emit typed `xref` statements anchored to the active passage.
3. **Unreferenced notes ground with strict guards:** Paraphrases and topical thoughts match against the BSB index using score, margin, and content-word overlap thresholds—so non-Scripture clutter stays safely inside a kept `::: ... :::` fence instead of hallucinating a verse.

Running `leaf convert` on the draft block above produces:

```interleaf
@PRO.16.9
  xref -> ROM.8.28 [via tool:convert, date 2026-12-20]
  note: #sermon [via tool:convert, date 2026-12-20]
    Plans are good, but ultimately it's God who establishes our steps.

:::
Buy coffee filters after church
:::
```

### In the Web Reader & iOS App

- **Quick insert:** Type `:::` at column 0 in the Raw `.leaf` editor (or tap the `:::` suggestion in the keyboard / IntelliSense bar) to insert a matched opening and closing fence automatically.
- **Drag and drop:** Drop `.txt`, `.md`, Supernote `.note`/`.mark`, or reMarkable `.rmdoc` files directly onto the Raw `.leaf` editor to stage or convert them locally.
- **Convert Preview:** Whenever a closed draft block contains text, the Raw toolbar's Format slot shifts to the violet **Convert** button. Clicking **Convert** opens a live **Convert Preview** sheet with an optional passage/`#tag` hint field that re-grounds immediately—choose **Apply** to replace the fence with proposed `@REF` entries, or **Stage in `:::`** to keep editing first.

### From the CLI

Preview converted output on `stdout` or update a file in place with `--write`:

```bash
leaf convert study.leaf
leaf convert --write study.leaf
```

## Interleaf Capture (`capture.interleaf.bible`)

When your notes start as **spoken audio**, **handwritten Bible margins**, **camera photos**, or **unreferenced e-ink notebooks**, use [Interleaf Capture](https://capture.interleaf.bible)—a stateless companion worker sharing the exact same Rust WASM core (`packages/interleaf`) as the Web Reader and CLI.

### Supported Inputs

- **Voice reflections:** Record directly in the browser or upload audio, transcribed via `@cf/openai/whisper-large-v3-turbo`.
- **Handwriting scans & photos:** Literal transcription of photographed Bible margins and notebook pages via `@cf/google/gemma-4-26b-a4b-it`.
- **Supernote `.note` & `.mark`:** Parses native `RECOGNTEXT` and `RATTA_RLE` ink layers locally before routing.
- **reMarkable `.rmdoc` & `.txt`:** Extracts notebook pages and highlights cleanly.
- **Pasted or verbally unreferenced notes:** Anchors reflections that allude to a passage without naming chapter and verse (for example, *"The older brother's resentment shows you can be lost inside the Father's house too"* -> `@LUK.15.25-32`).

### Zero-Prose Routing & 0-Byte-Mutation Proof

Capture is designed around a strict structural invariant: **the model never writes or rewrites your notes.**

1. **Immutable verbatim spans:** Every incoming line or paragraph is frozen into a `VerbatimSpan` stamped with its `SHA-256` digest before any routing occurs.
2. **Zero-prose JSON schema:** The AI router (`@cf/google/gemma-4-26b-a4b-it`, with automatic deterministic offline fallback) is schema-locked to span-index keys (`s0..sN`) containing only canonical USFM refs, relation enums, confidence levels, and filter reasons (`metadata_date_title`, `non_scripture_clutter`, `too_broad_no_unique_ref`, `ambiguous_no_clear_ref`, `illegible_noise`). Any prose key (`text`, `note`, `summary`, `rewrite`) is structurally rejected.
3. **Cryptographic verification:** The deterministic compiler splices your original untouched text into canonical `.leaf`, runs `interleaf-core` `format()` and `leaf check` (`0` errors), and verifies `100%` span conservation and post-format `SHA-256` byte identity.

### Zero-Account Export or Additive Sync

- **No account required:** Copy or download the compiled `.leaf` file directly from [capture.interleaf.bible](https://capture.interleaf.bible) and paste or merge it anywhere.
- **Direct sync:** Optionally sign in with your `route.bible` account to push captured proposals additively via `PATCH /v1/leaf` without modifying existing study notes.

## Reviewing & Verifying Captured Notes

Both `via tool:convert` and `via tool:capture` preserve your human authorship (`by human:<id>`) while keeping every automated placement in `proposed` status until you review it. Find all unverified mediated notes anytime with a Part II query:

```query
artifacts where via != none and verified = none
```

Verify individual artifacts in one click inside the Reader's Proposal Triage sheet, or stamp `verified human:<id> YYYY-MM-DD` directly in `.leaf`—preserving the original `via` audit trail forever. See [Human–AI Provenance](/docs/language/provenance) and [Importing Studies](/docs/workflows/importing).
