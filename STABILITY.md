# Interleaf Stability Policy & v1.0.0 Freeze Gate

Interleaf exists so a plain-text `.leaf` file written today stays legible and valid thirty years from now. This document defines how the format, diagnostic codes, and reference engine move from `0.x` to `v1.0.0` and what `v1.0.0` guarantees.

## 1. Current Stage (`v0.x`, pre-`1.0.0`)

- **Part I (Core Data Format — `v1.0-rc1`):** Already treated as additive-only. Header directives, `@REF` blocks, `mark`, `xref`, `note:`, `read`, `chain`, strict trailing metadata, and canonical `v11n: eng` references are frozen for evaluation.
- **Part II (Optional Rules, Query & Authoring Extensions):** Remains open to targeted refinement while real external clients exercise edge cases across:
  - `::: ... :::` staging draft fences (ownership, nesting, and offline conversion boundaries)
  - `via` provenance mediation (tool/AI placement vs. human authorship)
  - `rule` + `where` evaluation semantics and pluggable provider fields
  - `chain` ordering and graph projection edge cases
- Pre-1.0 releases use `0.minor.patch` (continuing `0.8.0`, `0.9.0`, `0.10.0`, ... — never crossing `1.0.0` automatically): backwards-compatible syntax, engine, or API additions bump `minor`; fixes and internal improvements bump `patch`; any syntax-breaking adjustment during `0.x` requires an ADR and a migration path in `fmt`.
- **Major (`X.0.0`) approval gate:** All major upgrades (`1.0.0`, `2.0.0`, ...) require explicit human approval and are mechanically refused by `scripts/release.mjs` without `--allow-major`.

## 2. Exit Criteria for `v1.0.0`

`v1.0.0` will be stamped only after **all** of the following hold (and explicit human approval is granted):

1. **External-client proof:** At least 2–3 independent clients outside the primary web/iOS apps ship on `interleaf-core`, WASM, C-FFI, or an independent Part I parser passing the `part: 1`, `tier: "canonical"` slice of `vectors/v0.1.json` (plus `refs` and `phraseMatches`) — alongside Interleaf's own clean-room pure-Blood Part I library (`packages/blood` / `dpshde/leaf-blood`).
2. **Grammar edge closure:** Real-world usage across `::: ... :::`, `via`, `rule`, and `chain` yields no unresolved specification ambiguities or parser divergences.
3. **Distribution completeness:** Core registries (`npm`, `crates.io`, `PyPI`, `SwiftPM`, `Maven Central`, Blood `dpshde/leaf-blood`, and GitHub Releases) publish from a single lockstep release workflow (`mise run release`).
4. **Canonical conformance lock:** `vectors/v0.1.json` tags every document vector with `part` (`1 | 2`) and `tier` (`canonical | compat | rule | draft`), covers every normative Part I rule and active diagnostic code (`E001`–`E019`, `W001`–`W007`), and freezes as `vectors/v1.0.json` on release day.

## 3. The `v1.0.0` 30-Year Compatibility Guarantee

Once `v1.0.0` ships:

- **Part I files never break:** Any `.leaf` file conforming to Part I `v1.0.0` remains valid and parses with identical meaning in every future `1.x` release—and remains plain human-readable UTF-8 even without software.
- **Additive-only evolution:** New Part I metadata keys or statements are strictly additive. Existing `v1.0` readers emit `W004` on unknown bracket metadata and preserve it losslessly across `fmt`, serialization, and 3-way merges.
- **Permanent coordinates:** Canonical `v11n: eng` 85-book codes and verse bounds never shift or reassign. Alternative traditions (Hebrew, Septuagint, Catholic) remain display-edge mappings.
- **Frozen diagnostic meanings:** Assigned codes (`E001`–`E019`, `W001`–`W007`) are never reused for a different error or warning. Retired codes remain reserved (matching `E008`).
- **Part II isolation:** Changes to optional `rule`, `where`, or `:::` authoring extensions never invalidate archival Part I `.leaf` files.
- **No schedule pollution:** `read` records completed reading dates only; unread reading plans stay outside `.leaf` `read` logs as client or library schedule metadata.

See [`SPEC.md`](./SPEC.md) for normative syntax and [`adr/`](./adr/) for architectural decisions.
