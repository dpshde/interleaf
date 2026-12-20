# ADR 0010: Provenance Mediation (`via <actor>`) and `tool:<id>` Actors

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** Extends [SPEC.md](../SPEC.md) (Part I §§1, 4 & Part II §7), [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), and [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md)
- **Scope:** `crates/interleaf-core/src/{parser.rs,query.rs,commit_diff.rs,invariants.rs,workspace.rs}`, `vectors/v0.1.json`, `SPEC.md`, `docs/language/{provenance,annotations,document-structure}.md`, `docs/query/queries.md`, `docs/reference/diagnostics.md`, `skills/interleaf/SKILL.md`, `ios/Interleaf/{Core/Models.swift,Views/DocsSheetView.swift}`

## Context

Interleaf's original provenance grammar encoded a single origin axis (`by <actor>`) across four authorable actor namespaces (`human:`, `source:`, `group:`, `ai:`) plus computed `rule:` marks, with a strict structural invariant: `ai:*` artifacts are always `proposed` until a `human:*` actor stamps `verified human:<id> YYYY-MM-DD`, which preserves original attribution forever.

That single-axis model broke down cleanly along two real workflows:

1. **Handwritten Bible capture & OCR / AI transcription of human words:** When a person photographs handwritten margin notes from a physical Bible and an OCR pipeline or multimodal model transcribes and anchors them into `.leaf`, **the words are human-authored (`by human:dylan`)**, not AI-authored commentary. Recording `[by ai:<model>]` falsifies authorship decades later; recording plain `by human:dylan` without a review gate lets probabilistic OCR or verse-anchoring errors enter the archive silently as `verified`.
2. **Automated non-LLM tools vs. curated reference works:** Deterministic exports from a user's own external archive (`source:youversion`, `source:logos`) and named reference commentaries (`source:tsk`, `source:calvin`) are curated, non-probabilistic sources (`verified` by default). In contrast, automated capture pipelines, OCR scripts, and heuristic extractors are neither a human, nor a named reference commentary, nor necessarily a single LLM—yet their output carries real transcription/anchoring error risk and must pass through the same human verification gate as `ai:*`.

Conflating **authorship** ("whose words are these?") with **mediation** ("what software or model placed/transcribed them?") forces either dishonest attribution or an unsafe trust default.

## Decision

Introduce an orthogonal **`via <actor>`** mediation metadata key and a fifth authorable actor namespace **`tool:<id>`** across the single-source Rust core (`crates/interleaf-core`), conformance suite (`vectors/v0.1.json`), specification (`SPEC.md`), docs, agent skill, and all host clients (`d2350f0`):

1. **Five authorable actor namespaces (`E002`, valid in both `by` and `via`):**
   - `human:<id>` — trusted by default (written directly by a person).
   - `source:<id>` — trusted by default (named reference work, commentary, or curated external export such as `source:tsk`, `source:calvin`, `source:youversion`).
   - `group:<id>` — trusted by default (study group or church team).
   - `ai:<model>` — **always `proposed`** until a `human:*` stamps `verified human:<id> [YYYY-MM-DD]`.
   - `tool:<id>` — **always `proposed`** until a `human:*` stamps `verified human:<id> [YYYY-MM-DD]` (OCR/handwriting capture pipelines such as `tool:capture`, automated extractors, scripts).

2. **Orthogonal mediation key (`via <actor>`) with structural trust derivation:**
   - `by <actor>` records **who authored the artifact**; optional `via <actor>` records **what tool, model, or external export placed, imported, or transcribed it** without altering `by`.
   - Trust (`status: "proposed" | "verified"`) is derived purely from `by` + `via` + `verified`:

   | `by` namespace | `via` namespace | `verified` present? | Resolved `status` | Example |
   | --- | --- | --- | --- | --- |
   | `human:` / `source:` / `group:` | *(none)* | No | `verified` | `note: #justification` |
   | `human:` / `source:` / `group:` | `source:` / `human:` / `group:` | No | `verified` | `note: [via source:youversion, date 2026-12-20]` |
   | `human:` / `source:` / `group:` | `ai:` / `tool:` | No | **`proposed`** | `note: [via tool:capture, date 2026-12-20]` |
   | `ai:` / `tool:` | *(any or none)* | No | **`proposed`** | `xref -> ISA.53.5 [by ai:gemini-4-neon]` |
   | *(any)* | *(any or none)* | `human:<id>` | `verified` | `note: [via tool:capture, verified human:dylan 2026-12-20]` |

   - **Strict structural invariants (`E002`, `E003`, `E005`, `W005`):**
     - Invalid `via` actor syntax emits `E002`.
     - Claiming legacy `status verified` on an unverified `ai:*`/`tool:*` author **or** `via ai:*`/`via tool:*` mediator emits `E003`.
     - Only `human:<id>` actors may appear in `verified` (`E005`); `verify_line` preserves both `by` and `via` forever.
     - Canonical `leaf fmt` key order places `via` directly after `by` (`rel` → `plan` → `by` → `via` → `verified` → `date` → `tr`) and round-trips idempotently.

3. **First-class Part II query & rule integration (`crates/interleaf-core/src/query.rs`):**
   - Expose `via` as a nullable scalar query field (`via = tool:*`, `via = ai:*`, `via = source:youversion`, `via = none`, `via != none`) and a `group by via` dimension (unmediated artifacts group under `"Direct"`).
   - Add `tool` to `actor` values (`human`, `source`, `ai`, `group`, `tool`, `rule`).
   - Define `trusted = false` and `has unverified` over `blame.status == "proposed"` (covering both `by` and `via` `ai:*`/`tool:*`), while keeping `has ai` scoped specifically to `actor_kind == Ai`.
   - Propagate `rule.blame.via` and trust state onto computed `rule` marks.

## Alternatives Considered

- **Overloading `by ai:<model>` for handwritten OCR captures:** Rejected because it corrupts long-term authorship—twenty years later, a user's own handwritten Bible margin notes would falsely appear as AI-generated commentary instead of their own words transcribed by a tool.
- **Adding pipeline-specific metadata keys (`[ocr ...]`, `[imported ...]`, `[captured ...]`) or an explicit `status` keyword:** Rejected as high-upkeep grammar sprawl that breaks the minimal bracket vocabulary and reintroduces forgeable `status` state (`W005`). One `via <actor>` key reusing the exact same five actor namespaces handles OCR (`via tool:capture`), LLM transcription (`via ai:cf-gemma-4-26b`), and curated imports (`via source:youversion`) uniformly.
- **Making `tool:*` trusted by default like `source:*`:** Rejected because OCR, handwriting recognition, and automated scrapers make transcription and verse-anchoring mistakes. Treating `tool:*` as `proposed` guarantees every machine-mediated capture passes through human review before becoming trusted, while curated deterministic exports continue to use `source:*`.
- **Encoding mediation only in `#tags` (e.g., `#via-capture`):** Rejected because tags cannot enforce `E003`/`E005` structural verification gates or integrate with `trusted = false` / `has unverified` / `verify_line` invariants across hosts.

## Consequences

- **Exhaustive core verification:** `crates/interleaf-core/src/invariants.rs` expands the exhaustive strict-blame matrix from `120` to `168` `(actor × verifier × status)` combinations and adds Law 7 covering `via tool:*`, `via ai:*`, `via source:*`, `verify_line` preservation, formatter idempotence, `E002`, and `E003`. `vectors/v0.1.json` pins three cross-client conformance vectors (`via-tool-mediation-proposed`, `via-ai-mediation-human-verified`, `via-tool-status-verified-rejected`).
- **Zero dependency or wire-format breakage:** `via` is strictly optional in Part I bracket metadata; existing `.leaf` files remain 100% valid unchanged, and all five runtime targets (Rust, WASM/Web/Worker, npm, Go `wazero` CLI/TUI/MCP, Swift iOS) inherit the exact behavior from `crates/interleaf-core`.
- **Single-source documentation parity:** Updated `SPEC.md`, `/docs` (`provenance`, `annotations`, `document-structure`, `queries`, `diagnostics`, `agents`), `skills/interleaf/SKILL.md`, and the offline iOS `DocsSheetView` so human readers and AI agents see the full 5-namespace + `via` contract everywhere.

### Trade-offs & Revisit Triggers
- **`leaf:propose` OAuth/PAT scope (`worker/user-leaf.ts`):** Narrow `leaf:propose` tokens currently restrict fragments to `by ai:<id>` or `by source:<id>` (blocking `by human:*`). If third-party capture clients (e.g., an external handwriting scanner) later need a least-privilege token to propose human-authored notes mediated `via tool:<id>` without full `leaf:write`, extend `leaf:propose` validation explicitly to permit `by human:<owner>, via tool:<id>` / `via ai:<id>` (strictly unverified) alongside a dedicated Worker integration test.
- **UI badge rendering for mediated human notes:** Keep human authorship displayed plainly by name (`dylan`) while surfacing unverified `via tool:*` / `via ai:*` entries in the same violet `proposed` review queue with a one-tap **Verify** action so users never lose track of pending captures.
