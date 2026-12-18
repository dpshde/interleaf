/**
 * Thin Cloudflare Worker wrapper over the single-source-of-truth Rust semantic
 * `.leaf` commit diff & message engine (`crates/interleaf-core/src/commit_diff.rs`
 * via `interleaf_wasm.wasm`).
 *
 * All canon short labels, reference collapsing, semantic diffing, update pairing,
 * and commit message generation live once in Rust and are shared across Web,
 * Worker/DO cold backups, native iOS (C-FFI), and the Go CLI/TUI.
 */

import {
  describeLeafCommitWasm,
  hasSemanticLeafChangesWasm,
  resolveCommitMessageWasm,
  type WorkerLeafCommitDescription,
  type WorkerParsedDoc,
} from "./wasm";

export type LeafCommitDescription = WorkerLeafCommitDescription;

/**
 * Computes a semantic diff summary between two `.leaf` source strings via Rust WASM.
 * Tag-order, whitespace, comments, and block/statement-ordering differences produce
 * `totalChanges === 0`.
 */
export function diffLeafForCommit(
  prevSource: string | null,
  nextSource: string,
  _preParsed?: { readonly prevDoc?: WorkerParsedDoc | null; readonly nextDoc?: WorkerParsedDoc },
): LeafCommitDescription {
  return describeLeafCommitWasm(prevSource, nextSource, "study.leaf");
}

/**
 * Returns `true` ONLY when `prevSource` and `nextSource` have a genuine semantic
 * `.leaf` difference (delegated to Rust `interleaf-core`).
 */
export function hasSemanticLeafChanges(
  prevSource: string,
  nextSource: string,
  _preParsed?: { readonly prevDoc?: WorkerParsedDoc; readonly nextDoc?: WorkerParsedDoc },
): boolean {
  return hasSemanticLeafChangesWasm(prevSource, nextSource);
}

/**
 * Generates a semantic Git commit message (`subject` + optional structured body)
 * describing the real study changes between `prevSource` and `nextSource` via Rust WASM.
 */
export function buildColdBackupCommitMessage(
  prevSource: string | null,
  nextSource: string,
  path: string,
): {
  readonly subject: string;
  readonly message: string;
  readonly hasChanges: boolean;
  readonly diff: LeafCommitDescription;
} {
  const desc = describeLeafCommitWasm(prevSource, nextSource, path);
  return {
    subject: desc.subject,
    message: desc.message,
    hasChanges: desc.hasChanges,
    diff: desc,
  };
}

/**
 * Resolves a commit message via Rust WASM: preserves custom human messages while
 * replacing empty, generic, or legacy misleading auto-labels (`Order script: ...`,
 * `Update study.leaf`, etc.) with the true semantic diff summary.
 */
export function resolveCommitMessage(
  prevSource: string | null,
  nextSource: string,
  explicitMessage?: string | null,
  path = "study.leaf",
  includeBody = false,
): string {
  return resolveCommitMessageWasm(prevSource, nextSource, explicitMessage, path, includeBody);
}
