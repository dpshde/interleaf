/**
 * Clean Markdown & Obsidian vault exporters — thin typed wrapper over the
 * single-source-of-truth Rust engine (`crates/interleaf-import` via `crates/interleaf-wasm`).
 */

import { callWasm } from "./wasm-bridge";

export interface ExportMarkdownOptions {
  readonly wikilinks?: boolean;
  readonly includeRules?: boolean;
  readonly includeFrontmatter?: boolean;
}

export interface ObsidianVaultFile {
  readonly path: string;
  readonly content: string;
}

export interface ObsidianVaultExport {
  readonly files: readonly ObsidianVaultFile[];
  readonly bookCount: number;
  readonly chainCount: number;
  readonly artifactCount: number;
}

/**
 * Exports a `.leaf` study file to a single clean Markdown document with YAML frontmatter.
 */
export function exportToMarkdown(source: string, options: ExportMarkdownOptions = {}): string {
  return callWasm("wasm_export_markdown", JSON.stringify({ source, options }));
}

/**
 * Exports a `.leaf` study file to a multi-file Obsidian vault structure
 * (`Index.md`, `Books/<Book>.md`, `Chains/<Chain>.md`) with `[[wikilinks]]`.
 */
export function exportToObsidianVault(
  source: string,
  options: ExportMarkdownOptions = {},
): ObsidianVaultExport {
  const raw = callWasm("wasm_export_obsidian", JSON.stringify({ source, options }));
  return JSON.parse(raw) as ObsidianVaultExport;
}
