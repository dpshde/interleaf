/**
 * Workspace composition, canonical ordering, and single-file collapse —
 * thin typed wrapper over the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core` via `crates/interleaf-wasm`).
 */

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
