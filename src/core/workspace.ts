/**
 * Workspace composition, canonical ordering, and single-file collapse —
 * thin typed wrapper over the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core` via `crates/interleaf-wasm`).
 */

import { computeLineDiff, summarizeDiff, type DiffLine, type DiffSummary } from "./diff";
import { enrichDiagnostics, parseDocument, type ParsedDocument } from "./parser";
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

const CANONICAL_DIFF_CACHE_MAX = 64;
const canonicalDiffCache = new Map<string, { readonly text: string; readonly canonical: boolean }>();

function normRawLeafForDiff(source: string): string {
  return source.replace(/\r\n/g, "\n").trimEnd();
}

function canonicalizeForSemanticDiff(source: string): { readonly text: string; readonly canonical: boolean } {
  if (!source.replace(/\r\n/g, "\n").trim()) {
    return { text: "", canonical: true };
  }
  const cached = canonicalDiffCache.get(source);
  if (cached) return cached;

  let entry: { readonly text: string; readonly canonical: boolean };
  try {
    const parsed = parseDocument(source);
    if (parsed.diagnostics.some((d) => d.severity === "error")) {
      entry = { text: normRawLeafForDiff(source), canonical: false };
    } else {
      entry = { text: normRawLeafForDiff(canonicalizeDocument(source)), canonical: true };
    }
  } catch {
    entry = { text: normRawLeafForDiff(source), canonical: false };
  }

  if (canonicalDiffCache.size >= CANONICAL_DIFF_CACHE_MAX) {
    const oldest = canonicalDiffCache.keys().next().value;
    if (oldest !== undefined) canonicalDiffCache.delete(oldest);
  }
  canonicalDiffCache.set(source, entry);
  return entry;
}

/**
 * Canonicalizes a `.leaf` document when it parses without syntax errors; otherwise returns
 * the normalized raw source untouched so broken edits are never silently stripped on sync.
 */
export function safeCanonicalizeDocument(source: string): string {
  const res = canonicalizeForSemanticDiff(source);
  return res.text ? `${res.text}\n` : "";
}

/**
 * Returns `true` ONLY when `before` and `after` have a genuine semantic `.leaf` difference.
 * Pure formatting churn (tag-order swaps like `#saved #route-bible` vs `#route-bible #saved`,
 * block/statement reorderings, comments, or whitespace differences) returns `false`.
 * Falls back to normalized raw comparison whenever either side has parse errors so broken
 * edits in the script editor are never silently hidden.
 */
export function hasSemanticLeafChanges(before: string, after: string): boolean {
  const rawA = normRawLeafForDiff(before);
  const rawB = normRawLeafForDiff(after);
  if (rawA === rawB) return false;
  const canonA = canonicalizeForSemanticDiff(before);
  const canonB = canonicalizeForSemanticDiff(after);
  if (canonA.canonical && canonB.canonical) {
    return canonA.text !== canonB.text;
  }
  return true;
}

/**
 * Normalizes a `(before, after)` `.leaf` pair into canonical form when both sides parse cleanly
 * (or are empty), eliminating tag-order and block-order noise from diffs.
 */
export function prepareSemanticLeafDiffPair(
  before: string,
  after: string,
): { readonly before: string; readonly after: string } {
  const rawA = normRawLeafForDiff(before);
  const rawB = normRawLeafForDiff(after);
  if (rawA === rawB) return { before: rawA, after: rawB };
  const canonA = canonicalizeForSemanticDiff(before);
  const canonB = canonicalizeForSemanticDiff(after);
  if (canonA.canonical && canonB.canonical) {
    return { before: canonA.text, after: canonB.text };
  }
  return { before: rawA, after: rawB };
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
