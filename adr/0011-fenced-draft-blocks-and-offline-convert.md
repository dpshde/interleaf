# ADR 0011: Column-0 Fenced Draft Containers (`::: ... :::`) and Offline Convert

- **Status:** Accepted
- **Date:** 2026-12-20
- **Related:** Extends [SPEC.md](../SPEC.md) (Part I §§5, 8), [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0005](./0005-zero-ml-deterministic-scripture-search-seam.md), and [ADR 0010](./0010-provenance-mediation-via-and-tool-actors.md)
- **Scope:** `crates/interleaf-core/src/{parser.rs,convert.rs,workspace.rs,mutations.rs,bridge.rs,intellisense/}`, `crates/interleaf-{wasm,ffi}/`, `packages/interleaf/`, `src/`, `ios/Interleaf/`, `cli/`, `SPEC.md`, `docs/`

## Context

In Interleaf Part I, every durable study artifact (`mark`, `note:`, `xref`, `read`) is anchored to a canonical Book–Chapter–Verse address (`@ROM.8.1`). Requiring `@REF` keeps lifelong `.leaf` files cleanly mergeable, queryable (`ref in ...`, `verses where has note`), and readable without software decades from now.

However, during live sermons, rapid Bible reading, or pasting rough thoughts from another app, looking up exact chapter and verse numbers upfront creates capture friction. Users sometimes want to dump freeform notes or partial quotes directly in Raw `.leaf` without first recalling the exact verse coordinate.

Two naive solutions fail Old Growth durability checks:

1. **Allowing reference-less `Artifact`s in the Part I AST (`@UNANCHORED` or nullable `Note.ref`):** Leaks nullability across every query target, 3-way sync identity key, Graph View edge, reader margin projection, and cross-client serializer—permanently bloating the Part I format.
2. **Hiding conversion behind a separate web-only Capture app:** Forces users out of their active `.leaf` editor and fails offline.

## Decision

Introduce **column-0 fenced draft containers (`::: ... :::`)** as a lossless **staging fence** in `.leaf`, paired with a single-source offline converter (`convert_draft_blocks`) in `crates/interleaf-core`:

1. **Staging Container Syntax & Indentation Ownership — Zero Unanchored AST Artifacts (`parser.rs`, `workspace.rs`, `mutations.rs`, `intellisense/`):**
   - A colon container fence of three or more colons (`:::`, `::::`, optionally followed by a passage hint and/or `#tags` such as `::: Prov 16:9 #sermon`) begins a verbatim draft block closed by a line at `<=` opening indent with at least as many colons (`>= N`) and no trailing non-whitespace text. Colons inside the opening hint (such as `Rom 8:28` or `Gen 1:1-2:3`) are explicitly allowed.
   - **Three-level indentation ownership (reusing `.leaf`'s native indentation grammar):**
     - **Column-0 `:::`:** Standalone top-level draft block (does not inherit any `@REF` block above it).
     - **2-space indented `  :::` inside an `@REF` block:** Owned by that `@REF` block; stays attached inside `@REF` across `format_document`, `order_document`, `canonicalize_document`, Chapter/Book scope extract/splice, and 3-way sync merges.
     - **Deeper-indented `    :::` inside an open `note:` body:** Literal note prose with zero collision; opening with 4+ colons (`::::`) safely embeds literal `:::` lines inside a draft.
   - **Why `:::` over ```` ``` ````:**
     - **Zero Markdown collision:** `.leaf` files embed cleanly inside Markdown ```` ```interleaf ```` blocks across docs, READMEs, and Obsidian without prematurely closing surrounding code fences, and users can paste Markdown ```` ``` ```` snippets inside a draft directly.
     - **Container semantics, not source code:** Mirrors Pandoc/Quarto/Docusaurus fenced containers (`:::`) rather than programming code blocks.
     - **Mobile keyboard ergonomics:** `:` sits on the primary iOS symbols layer (`123`) rather than hidden behind `#+=` + long-press `'`.
     - **Verbatim pasting:** Works cleanly in external plain-text editors (Vim, Obsidian, Notepad) without requiring manual body indentation.
   - **Arbitrary text safety:** Inside a draft block, the parser emits zero syntax errors on any UTF-8 content, IntelliSense stays completely silent, and pressing `Enter` never auto-stamps `[date ...]` or rewrites `@REF` shorthand.
   - **Auto-close & keyboard recommendation ergonomics:** Typing `:::` at column 0 expands to `:::\n|\n:::` (standalone); typing `  :::` at 2 spaces inside an `@REF` block preserves ownership indent (`  :::\n  |\n  :::`); typing `:::` at 4+ spaces inside a `note:` body stays untouched literal prose. The `::: convert` IntelliSense / keyboard chip mirrors the cursor's ownership context (`  :::` inside `@REF`, col-0 at top level).
   - **Diagnostics (`W007` / `E017`):**
     - An empty closed fence emits zero diagnostics so an auto-closed block stays quiet until the user enters text.
     - A non-empty closed draft block emits warning `W007` (used internally to light up the toolbar **Convert** indicator, and rejected by `leaf check --strict` and `leaf:propose` so AI agents cannot push unconverted fences). `W007` is intentionally **not** shown in the Raw Syntax Suggestions tray.
     - An unclosed draft fence at EOF emits `E017` so 3-way sync defers safely mid-typing; UI suggestion trays stay silent while the caret is inside the open fence.
   - **Corpus-free idempotent formatting & 3-way sync:** `format_document` (`leaf fmt`) stays 100% corpus-free and preserves both standalone and block-owned draft fences verbatim (`fmt(fmt(x)) == fmt(x)`). `order_document`, `canonicalize_document`, scoped extract/splice, and `merge_leaf_for_sync` preserve closed draft blocks (keeping indented `  :::` inside its owning `@REF`) and respect 3-way deletions/conversions so converted drafts are never resurrected across devices.

2. **Single-Source Offline `v6-Det` Conversion & Passage Geometry (`crates/interleaf-core/src/convert.rs`):**
   - Exported symmetrically across WASM (`wasm_convert_draft_blocks`), C-FFI (`interleaf_convert_draft_blocks`), npm (`convertDraftBlocks`), Swift (`InterleafFFI.convertDraftBlocks`), and Go CLI (`leaf convert [--write]`), benchmarked against the real 31,086-verse corpus + `SearchPackV3` in `vectors/convert-draft.json` (`mise run check:convert`).
   - Runs **100% locally and offline** (`< 5 ms`, `$0`, zero network required) using Interleaf's existing `parse_ref` and `v6-Det` `SearchEngineCache` (`ADR 0005`):
     1. Explicit ref headers (`Rom 8:28`, `v. 9`), leading prefixes (`Proverbs 16:9: ...`), and inline `[[REF]]` links anchor deterministically.
     2. Explicit cross-reference lines (`cf. Rom 5:1`, `see Isa 53:5`, `-> GAL.2.16`, `<-> JHN.3.18`) emit `xref` lines anchored to the active passage.
     3. **Passage-geometry routing (zero NLP classifiers):** Inside an owned `  :::` block or hinted scope (`::: Hag 1:14`), clauses matching verses *outside* that scope emit clean `xref ->` lines on the owner (rather than scattering parroted notes onto other books), while same-passage matches and original commentary emit `note:` lines. Standalone column-0 bare quotes/paraphrases emit `mark gold` (single verse) or `xref ->` (connected multi-verse paraphrases), while multi-verse reflection paragraphs emit `note:`s plus `xref <->`.
     4. Low-confidence or non-Scripture lines (such as errands or generic thoughts without a passage hint) stay untouched inside a remaining draft fence—never hallucinated into bogus verses and never silently dropped.
   - Every emitted statement carries `[via tool:convert, date YYYY-MM-DD]` (`ADR 0010`), keeping the user's own `by human:<id>` authorship while resolving strictly to `status: "proposed"` for one-key human verification in Proposal Triage.

3. **Zero-Chrome Unified Toolbar Indicator, Preview-Before-Apply Sheet & Raw Drop Zone:**
   - The existing Raw `.leaf` Format toolbar button on both Web and native iOS becomes a 3-state control (clean Format → dirty accent Format → violet `--ai` / `p.ai` **Convert** when non-empty `W007` draft blocks exist).
   - **Preview-before-apply confirmation:** Clicking **Convert** never mutates `study.leaf` blindly; `convert_draft_blocks_with_options` returns a focused `preview` snippet (newly proposed `@REF` blocks + any remaining unmatched `:::` lines) and opens a Convert Preview sheet (floating modal on Web, native `.sheet` on iOS) with Matte Sumi Ink syntax highlighting, an optional live **Passage / `#tag` hint** input that re-runs offline `v6-Det` in `< 5 ms`, a quiet **`Keep note`** toggle (shown only when `hasElidedProse` is true so users can preserve raw prose alongside proposed `xref`s or `mark`s in one click), and explicit **Apply** / **Cancel** confirmation (with full undo and cursor/scroll preservation).
   - **Whole-editor Raw `.leaf` drop zone:** Dragging and dropping one or more files directly onto Raw `.leaf` (or tapping the quiet toolbar Upload icon on Web/iOS) routes structured Bible exports (`.leaf`, Logos, YouVersion, Olive Tree, CSV, TSK, engraved `.png`) to the safe Import preview, while routing rough note files (`.txt`, unreferenced `.md`, Supernote `.note`/`.mark` with RTR text, reMarkable `.rmdoc`) straight into the same offline Convert Preview sheet with **Apply** or **Stage in `:::`**—zero dead-end error walls.

4. **Clear Boundary with Cloudflare Workers AI (`capture.interleaf.bible`):**
   - `interleaf.bible` intentionally carries **no** Cloudflare Workers AI binding (`cloudflare.config.ts`) so core reading, editing, syncing, and draft conversion remain 100% deterministic, private, and offline-capable.
   - Multimodal OCR, speech-to-text, and optional LLM zero-prose routing remain isolated in `capture.interleaf.bible` (`capture/cloudflare.config.ts`, using Cloudflare Workers AI `@cf/google/gemma-4-26b-a4b-it`). If opt-in online AI escalation for unmatched draft lines is added later, it will sit cleanly as an explicit Tier-2 fallback *after* local `v6-Det` runs, never replacing offline execution.

## Alternatives Considered

- **Triple-backtick fences (```` ``` ... ``` ````):** Initially prototyped, then rejected via Old Growth review—collides directly with Markdown ```` ```interleaf ```` code blocks in docs/Obsidian (even breaking Interleaf's own docs check), signals source code instead of prose notes, and requires awkward multi-layer long-press typing on iOS keyboards.
- **Nullable `Note.ref` / `@UNANCHORED` Part I artifacts:** Rejected; permanently complicates every AST consumer, sync key, query evaluator, and 50-year format guarantee for a temporary drafting convenience.
- **Running conversion automatically inside `leaf fmt`:** Rejected; breaks corpus-free formatting inside Durable Objects/CI and violates formatter determinism and idempotence (`fmt` must never invent `@REF` anchors).
- **Routing every Convert click through Cloudflare Workers AI by default:** Rejected; breaks offline use on flights/churches, adds latency and inference cost for notes that local `v6-Det` + `parse_ref` already resolve in `< 5 ms`, and would require adding an `AI` binding to the stateful `interleaf` Worker.

## Consequences

- **Zero Part I AST breakage:** `Note.ref` and `Xref.from` remain strictly non-null canonical coordinates; existing `.leaf` parsers ignore nothing unexpectedly because valid finished `.leaf` archives convert all fences before strict checks.
- **Full cross-platform parity & mechanical guards:** `scripts/verify-v11n.ts` asserts symmetric `convert_draft_blocks` exports across WASM, C-FFI, npm, Web, iOS, and Go CLI; `crates/interleaf-core/src/invariants.rs` fuzzes `:::` across 1,400 adversarial/structured cases; `cli/cmd/leaf/main_test.go` and `ios/InterleafTests/InterleafTests.swift` pin CLI and native iOS behavior.
