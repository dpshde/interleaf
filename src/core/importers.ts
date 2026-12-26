/**
 * Multi-format importers — thin typed wrapper over the single-source-of-truth
 * Rust `interleaf-import` crate compiled to WASM (`crates/interleaf-wasm`).
 */

import type { MarkStyle } from "./parser";
import { callWasm } from "./wasm-bridge";

export type ImportFormat =
  | "auto"
  | "leaf"
  | "route-bible"
  | "bible-rs"
  | "markdown"
  | "obsidian"
  | "html"
  | "csv"
  | "tsv"
  | "youversion"
  | "logos"
  | "tsk"
  | "helloao"
  | "creeds"
  | "unfoldingword"
  | "patristic"
  | "thml"
  | "andcross"
  | "treatise"
  | "json";

export interface ImportOptions {
  readonly format?: ImportFormat;
  readonly filename?: string;
  readonly by?: string;
  readonly title?: string;
  readonly defaultStyle?: MarkStyle;
  readonly defaultTr?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly minVotes?: number;
  readonly referenceVerses?: Readonly<Record<string, readonly string[]>>;
}

export interface ImportResult {
  readonly format: Exclude<ImportFormat, "auto">;
  readonly source: string;
  readonly importedMarks: number;
  readonly importedNotes: number;
  readonly importedXrefs: number;
  readonly importedReads: number;
  readonly skipped: number;
  readonly warnings: readonly string[];
}

export function normalizeExternalRef(raw: string): { ref: string; tr: string | null } | null {
  const out = callWasm("wasm_normalize_external_ref", raw);
  return JSON.parse(out) as { ref: string; tr: string | null } | null;
}

export function importToLeaf(content: string, options: ImportOptions = {}): ImportResult {
  const out = callWasm("wasm_import_to_leaf", JSON.stringify({ content, options }));
  return JSON.parse(out) as ImportResult;
}
