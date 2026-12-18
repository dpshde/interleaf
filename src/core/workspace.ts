/**
 * Workspace composition, canonical ordering, and single-file collapse —
 * thin typed wrapper over the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core` via `crates/interleaf-wasm`).
 */

import { computeLineDiff, summarizeDiff, type DiffLine, type DiffSummary } from "./diff";
import { enrichDiagnostics, type ParsedDocument } from "./parser";
import { callWasm } from "./wasm-bridge";

export interface LeafSourceFile {
  readonly name: string;
  readonly source: string;
}

export type OrderMode = "canonical" | "chronological" | "recent" | "date-added" | "date-modified";

export interface CommitHistorySnapshot {
  readonly timestampSec: number;
  readonly source: string;
}

export interface CombineOptions {
  readonly title?: string;
  readonly by?: string;
  readonly date?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly dedupe?: boolean;
  readonly order?: OrderMode;
  readonly commitHistory?: readonly CommitHistorySnapshot[];
}

export interface CombineResult {
  readonly source: string;
  readonly added: number;
  readonly skippedDuplicates: number;
  readonly filesMerged: number;
}

export function normalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return null;
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `t-${cleaned}`;
  return `#${prefixed}`;
}

export function tagFromFilename(filename: string): string | null {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const stem = base.replace(/\.[^.]+$/, "");
  return normalizeTag(stem);
}

/**
 * Composes one or more `.leaf` files into a single queryable/renderable `ParsedDocument`
 * via the Rust WASM engine without mutating any underlying file.
 */
export function mergeDocuments(files: readonly LeafSourceFile[]): ParsedDocument {
  if (files.length === 0) {
    return {
      header: { title: null, v11n: "eng", by: null, date: null },
      artifacts: [],
      chains: [],
      rules: [],
      diagnostics: [],
    };
  }
  const json = callWasm("wasm_merge_documents", JSON.stringify(files));
  const raw = JSON.parse(json) as ParsedDocument;
  return {
    ...raw,
    diagnostics: enrichDiagnostics(raw.diagnostics),
  };
}

/**
 * Reorders a single `.leaf` document cleanly via Rust WASM according to `OrderMode`:
 * - `canonical`: Genesis -> Revelation (Scripture order)
 * - `chronological`: oldest recorded date -> newest
 * - `recent`: newest recorded date -> oldest
 * - `date-added`: oldest first-seen snapshot / earliest date -> newest
 * - `date-modified`: most recently edited snapshot / latest date -> oldest
 */
export function orderDocument(
  source: string,
  mode: OrderMode,
  commitHistory?: readonly CommitHistorySnapshot[],
): string {
  return callWasm(
    "wasm_order_document",
    JSON.stringify({ source, mode, commitHistory: commitHistory ?? [] }),
  );
}

/**
 * Produces a strictly deterministic, permutation-invariant canonical `.leaf` document
 * for clean Git cold-backup diffs (blocks, statements, tags, xrefs, dates, chains, rules).
 */
export function canonicalizeDocument(source: string): string {
  return callWasm("wasm_canonicalize_document", source);
}

/**
 * Canonicalizes a `.leaf` document when it parses without syntax errors; otherwise returns
 * the normalized raw source untouched so broken edits are never silently stripped on sync.
 * Backed by the single-source-of-truth Rust engine (`crates/interleaf-core`).
 */
export function safeCanonicalizeDocument(source: string): string {
  return callWasm("wasm_safe_canonicalize_document", source);
}

/**
 * Returns `true` ONLY when `before` and `after` have a genuine semantic `.leaf` difference.
 * Pure formatting/ordering churn (block reorderings, tag-order swaps, comments, whitespace)
 * returns `false`. Falls back to raw comparison when either side has syntax errors.
 * Backed by the single-source-of-truth Rust engine (`crates/interleaf-core`).
 */
export function hasSemanticLeafChanges(before: string, after: string): boolean {
  if (before === after) return false;
  return callWasm("wasm_has_semantic_leaf_changes", JSON.stringify({ before, after })) === "1";
}

/**
 * Normalizes a `(before, after)` `.leaf` pair into canonical form when both sides parse cleanly
 * (or are empty), eliminating tag-order and block-order noise from diffs.
 * Backed by the single-source-of-truth Rust engine (`crates/interleaf-core`).
 */
export function prepareSemanticLeafDiffPair(
  before: string,
  after: string,
): { readonly before: string; readonly after: string } {
  const json = callWasm("wasm_prepare_semantic_leaf_diff_pair", JSON.stringify({ before, after }));
  if (!json) return { before, after };
  return JSON.parse(json) as { readonly before: string; readonly after: string };
}

/** Semantic line diff over canonicalized `.leaf` documents (falls back to raw diff on syntax errors). */
export function computeSemanticLeafDiff(before: string, after: string): readonly DiffLine[] {
  const pair = prepareSemanticLeafDiffPair(before, after);
  return computeLineDiff(pair.before, pair.after);
}

/** Semantic hunk diff summary over canonicalized `.leaf` documents (0 changes on tag swaps). */
export function summarizeSemanticLeafDiff(
  before: string,
  after: string,
  contextLines = 2,
): DiffSummary {
  const pair = prepareSemanticLeafDiffPair(before, after);
  return summarizeDiff(pair.before, pair.after, contextLines);
}

export interface LeafCommitCounts {
  readonly header: number;
  readonly readsAdded: number;
  readonly readsRemoved: number;
  readonly marksAdded: number;
  readonly marksUpdated: number;
  readonly marksRemoved: number;
  readonly notesAdded: number;
  readonly notesUpdated: number;
  readonly notesRemoved: number;
  readonly xrefsAdded: number;
  readonly xrefsRemoved: number;
  readonly chainsAdded: number;
  readonly chainsUpdated: number;
  readonly chainsRemoved: number;
  readonly rulesAdded: number;
  readonly rulesUpdated: number;
  readonly rulesRemoved: number;
}

export interface LeafCommitDescription {
  readonly subject: string;
  readonly body: readonly string[];
  readonly message: string;
  readonly hasChanges: boolean;
  readonly isInitial: boolean;
  readonly totalChanges: number;
  readonly headerChanges: readonly {
    readonly field: "title" | "by" | "v11n";
    readonly before: string;
    readonly after: string;
  }[];
  readonly counts: LeafCommitCounts;
}

/**
 * Generates a semantic commit description (`subject` + optional structured `body`)
 * from the true `.leaf` AST delta via the single-source Rust engine (`crates/interleaf-core`).
 */
export function describeLeafCommit(
  before: string | null,
  after: string,
  path = "study.leaf",
): LeafCommitDescription {
  const out = callWasm("wasm_describe_leaf_commit", JSON.stringify({ before, after, path }));
  return JSON.parse(out) as LeafCommitDescription;
}

/**
 * Resolves the authoritative commit message via Rust `interleaf-core`: preserves real
 * user-authored messages and replaces empty, generic, or legacy misleading auto-labels
 * (such as `Order script: Date added`, `Manual snapshot`, or `Update study.leaf`) with
 * the actual semantic diff summary.
 */
export function resolveCommitMessage(
  before: string | null,
  after: string,
  explicitMessage?: string | null,
  path = "study.leaf",
  includeBody = false,
): string {
  return callWasm(
    "wasm_resolve_commit_message",
    JSON.stringify({
      before,
      after,
      message: explicitMessage ?? null,
      path,
      includeBody,
    }),
  );
}

/**
 * Cleans persisted oldest-first commit history: drops consecutive non-substantive reorder/format
 * commits and replaces legacy misleading auto-labels (`Order script: ...`, `Format .leaf`, etc.)
 * with honest semantic summaries derived from each commit's real `.leaf` diff.
 */
export function sanitizeStudyCommits<
  T extends { readonly message: string; readonly source: string; readonly layers: readonly unknown[] },
>(commits: readonly T[], layersSigFn?: (layers: T["layers"]) => string): T[] {
  if (commits.length === 0) return [];
  const kept: T[] = [];
  for (const commit of commits) {
    const prev = kept[kept.length - 1];
    if (
      prev &&
      !hasSemanticLeafChanges(prev.source, commit.source) &&
      (!layersSigFn || layersSigFn(prev.layers) === layersSigFn(commit.layers))
    ) {
      continue;
    }
    const cleanMsg = resolveCommitMessage(
      prev ? prev.source : null,
      commit.source,
      commit.message,
      "study.leaf",
      false,
    );
    kept.push(cleanMsg === commit.message ? commit : { ...commit, message: cleanMsg });
  }
  return kept;
}

/**
 * Collapses one or more `.leaf` files into ONE canonical, deduplicated `.leaf` file
 * via the Rust WASM engine.
 */
export function combineDocumentsToSource(
  files: readonly LeafSourceFile[],
  options: CombineOptions = {},
): CombineResult {
  const out = callWasm("wasm_combine_documents", JSON.stringify({ files, options }));
  return JSON.parse(out) as CombineResult;
}
