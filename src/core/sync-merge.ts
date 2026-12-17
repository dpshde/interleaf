/**
 * Semantic 3-way (or 2-way union) `.leaf` merge — thin typed wrapper over the
 * single-source-of-truth Rust WASM engine (`crates/interleaf-core` via `crates/interleaf-wasm`).
 *
 * Shared identically across Browser, Cloudflare Worker / SQLite Durable Object rooms,
 * local Obsidian folder sync, optional GitHub sync, and the CLI.
 */

import { callWasm } from "./wasm-bridge";

export interface LeafSyncMergeResult {
  readonly merged: string;
  readonly changed: boolean;
  readonly strategy: "identical" | "fast-forward-local" | "fast-forward-remote" | "merged-3way" | "merged-union";
  readonly stats: {
    readonly keptLocal: number;
    readonly keptRemote: number;
    readonly respectedDeletions: number;
  };
}

export function mergeLeafForSync(
  localSource: string,
  remoteSource: string,
  baseSource: string | null,
  _formatFn?: (source: string) => string,
): LeafSyncMergeResult {
  const raw = callWasm(
    "wasm_merge_leaf_for_sync",
    JSON.stringify({ localSource, remoteSource, baseSource }),
  );
  return JSON.parse(raw) as LeafSyncMergeResult;
}
