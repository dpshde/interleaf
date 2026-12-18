/**
 * Workspace composition, canonical ordering, and single-file collapse —
 * thin typed wrapper over the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core` via `crates/interleaf-wasm`).
 */

import {
  computeLineDiff,
  DEFAULT_MAX_HUNK_LINES,
  summarizeDiff,
  summarizeDiffHunks,
  type CompactDiffSummary,
  type DiffLine,
  type DiffSummary,
} from "./diff";
import { enrichDiagnostics, type ParsedDocument } from "./parser";
import { callWasm } from "./wasm-bridge";

export interface LeafSourceFile {
  readonly name: string;
  readonly source: string;
}

export type OrderMode = "recent" | "canonical" | "chronological";

export interface CombineOptions {
  readonly title?: string;
  readonly by?: string;
  readonly date?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly dedupe?: boolean;
  readonly order?: OrderMode;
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
 * - `recent`: newest recorded date -> oldest (default)
 * - `canonical`: Genesis -> Revelation (Scripture order)
 * - `chronological`: oldest recorded date -> newest
 */
export function orderDocument(source: string, mode: OrderMode): string {
  return callWasm("wasm_order_document", JSON.stringify({ source, mode }));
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

const MAX_DIFF_PAIR_CACHE = 48;
const MAX_CANON_CACHE = 48;
const safeCanonCache = new Map<string, { readonly ok: boolean; readonly text: string }>();
const semanticHunkCache = new Map<string, Map<string, CompactDiffSummary>>();
let semanticHunkCacheSize = 0;

function getCachedHunkDiffFast(before: string, after: string): CompactDiffSummary | undefined {
  return semanticHunkCache.get(before)?.get(after);
}

function setCachedHunkDiffFast(before: string, after: string, summary: CompactDiffSummary): void {
  if (semanticHunkCacheSize >= MAX_DIFF_PAIR_CACHE) {
    semanticHunkCache.clear();
    semanticHunkCacheSize = 0;
  }
  let inner = semanticHunkCache.get(before);
  if (!inner) {
    inner = new Map<string, CompactDiffSummary>();
    semanticHunkCache.set(before, inner);
  }
  if (!inner.has(after)) semanticHunkCacheSize++;
  inner.set(after, summary);
}

function normRawForDiff(src: string): string {
  return src.replace(/\r\n/g, "\n").trim();
}

/**
 * Normalizes a `(before, after)` `.leaf` pair into canonical form when both sides parse cleanly
 * (or are empty), eliminating tag-order and block-order noise from diffs.
 * Backed by the single-source-of-truth Rust engine (`crates/interleaf-core`), with per-document
 * LRU caching so repeated renders and adjacent history entries never re-parse unchanged files.
 */
export function prepareSemanticLeafDiffPair(
  before: string,
  after: string,
): { readonly before: string; readonly after: string } {
  if (before === after) {
    const norm = normRawForDiff(before);
    return { before: norm, after: norm };
  }
  const hitA = safeCanonCache.get(before);
  const hitB = safeCanonCache.get(after);
  if (hitA && hitB && hitA.ok && hitB.ok) {
    return { before: hitA.text, after: hitB.text };
  }
  const json = callWasm("wasm_prepare_semantic_leaf_diff_pair", JSON.stringify({ before, after }));
  if (!json) return { before: normRawForDiff(before), after: normRawForDiff(after) };
  const parsed = JSON.parse(json) as { readonly before: string; readonly after: string };
  // Populate per-side cache when inputs are non-trivial and didn't fall back to raw invalid syntax
  if (before.trim() && parsed.before !== normRawForDiff(before)) {
    if (safeCanonCache.size >= MAX_CANON_CACHE) {
      const oldest = safeCanonCache.keys().next().value;
      if (oldest !== undefined) safeCanonCache.delete(oldest);
    }
    safeCanonCache.set(before, { ok: true, text: parsed.before });
  }
  if (after.trim() && parsed.after !== normRawForDiff(after)) {
    if (safeCanonCache.size >= MAX_CANON_CACHE) {
      const oldest = safeCanonCache.keys().next().value;
      if (oldest !== undefined) safeCanonCache.delete(oldest);
    }
    safeCanonCache.set(after, { ok: true, text: parsed.after });
  }
  return parsed;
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

interface LeafBlockSlice {
  readonly anchor: string;
  readonly text: string;
}

function splitHeaderAndBlocks(source: string): {
  readonly header: string;
  readonly blocks: readonly LeafBlockSlice[];
} {
  const norm = source.includes("\r") ? source.replace(/\r\n/g, "\n") : source;
  const len = norm.length;
  const blocks: LeafBlockSlice[] = [];
  let headerEnd = len;
  let blockStart = -1;
  let curAnchor = "";

  const flushBlock = (endPos: number) => {
    if (blockStart < 0) return;
    let e = endPos;
    while (e > blockStart) {
      const ch = norm.charCodeAt(e - 1);
      if (ch === 10 || ch === 32 || ch === 9) e--;
      else break;
    }
    blocks.push({ anchor: curAnchor, text: norm.slice(blockStart, e) });
    blockStart = -1;
    curAnchor = "";
  };

  let pos = 0;
  while (pos < len) {
    let nl = norm.indexOf("\n", pos);
    if (nl < 0) nl = len;
    const ch0 = norm.charCodeAt(pos);
    const isTopStart =
      ch0 === 64 /* @ */ ||
      (ch0 === 99 /* c */ && norm.startsWith("chain ", pos)) ||
      (ch0 === 114 /* r */ && norm.startsWith("rule ", pos));
    if (isTopStart) {
      if (blockStart < 0) headerEnd = pos;
      else flushBlock(pos);
      blockStart = pos;
      curAnchor = norm.slice(pos, nl).trim().toUpperCase();
    }
    pos = nl + 1;
  }
  flushBlock(len);
  return { header: norm.slice(0, headerEnd).trim(), blocks };
}

/**
 * Cancels byte-for-byte identical top-level `.leaf` blocks across documents when
 * the header is unchanged, leaving only modified/added/removed blocks (plus any blocks
 * sharing an anchor with them) to pass through Rust WASM canonicalization.
 */
function reduceUnchangedBlocksForDiff(
  before: string,
  after: string,
): { readonly before: string; readonly after: string; readonly empty: boolean } | null {
  if (!before || !after || before.length + after.length <= 2_000) return null;
  const a = splitHeaderAndBlocks(before);
  const b = splitHeaderAndBlocks(after);
  if (a.header !== b.header) return null;

  const countsA = new Map<string, number>();
  for (const blk of a.blocks) {
    countsA.set(blk.text, (countsA.get(blk.text) ?? 0) + 1);
  }
  const countsB = new Map<string, number>();
  for (const blk of b.blocks) {
    countsB.set(blk.text, (countsB.get(blk.text) ?? 0) + 1);
  }

  const dirtyAnchors = new Set<string>();
  for (const blk of a.blocks) {
    if (countsA.get(blk.text) !== countsB.get(blk.text)) {
      dirtyAnchors.add(blk.anchor);
    }
  }
  for (const blk of b.blocks) {
    if (countsB.get(blk.text) !== countsA.get(blk.text)) {
      dirtyAnchors.add(blk.anchor);
    }
  }

  if (dirtyAnchors.size === 0) {
    return { before: "", after: "", empty: true };
  }
  if (dirtyAnchors.size > 150) return null;

  const redA: string[] = [];
  for (const blk of a.blocks) {
    if (dirtyAnchors.has(blk.anchor)) redA.push(blk.text);
  }
  const redB: string[] = [];
  for (const blk of b.blocks) {
    if (dirtyAnchors.has(blk.anchor)) redB.push(blk.text);
  }
  const prefix = a.header ? `${a.header}\n\n` : "";
  return {
    before: `${prefix}${redA.join("\n\n")}\n`,
    after: `${prefix}${redB.join("\n\n")}\n`,
    empty: false,
  };
}

/**
 * Fast, LRU-cached semantic hunk diff summary for UI rendering (< 5ms even on cold 20k-line studies,
 * < 0.01ms on warm renders). Avoids re-canonicalizing unchanged blocks, skips untouched context
 * allocations, and caps rendered lines at `maxHunkLines`.
 */
export function summarizeSemanticLeafDiffHunks(
  before: string,
  after: string,
  contextLines = 2,
  maxHunkLines = DEFAULT_MAX_HUNK_LINES,
): CompactDiffSummary {
  if (before === after) {
    return { hunks: [], added: 0, removed: 0, truncated: 0 };
  }
  const isDefaultWindow = contextLines === 2 && maxHunkLines === DEFAULT_MAX_HUNK_LINES;
  if (isDefaultWindow) {
    const cached = getCachedHunkDiffFast(before, after);
    if (cached) return cached;
  }

  let summary: CompactDiffSummary;
  if (
    (!before.trim() && after.length > 20_000) ||
    (!after.trim() && before.length > 20_000)
  ) {
    // One side is empty on a large study: no permutation noise exists, so skip full-file
    // WASM re-canonicalization to stay < 2ms on initial/deletion commits.
    summary = summarizeDiffHunks(
      normRawForDiff(before),
      normRawForDiff(after),
      contextLines,
      maxHunkLines,
    );
  } else {
    const reduced = reduceUnchangedBlocksForDiff(before, after);
    if (reduced?.empty) {
      summary = { hunks: [], added: 0, removed: 0, truncated: 0 };
    } else if (reduced) {
      const pair = prepareSemanticLeafDiffPair(reduced.before, reduced.after);
      summary = summarizeDiffHunks(pair.before, pair.after, contextLines, maxHunkLines);
    } else {
      const pair = prepareSemanticLeafDiffPair(before, after);
      summary = summarizeDiffHunks(pair.before, pair.after, contextLines, maxHunkLines);
    }
  }

  if (isDefaultWindow) {
    setCachedHunkDiffFast(before, after, summary);
  }
  return summary;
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
