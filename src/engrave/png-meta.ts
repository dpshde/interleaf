/**
 * Thin wrapper over the single-source Rust container engine (`crates/interleaf-import/src/container.rs`
 * via `wasm_embed_leaf_container` and `wasm_extract_leaf_container`).
 *
 * Embeds and extracts plain UTF-8 `.leaf` study data inside:
 * - PNG (`iTXt` chunk, keyword `"interleaf"`, ISO/IEC 15948)
 * - PDF (`/EmbeddedFiles` + `/AF` incremental update, ISO 32000-1 / PDF/A-3)
 */

import {
  embedLeafContainerWasm,
  extractLeafContainerWasm,
  type ContainerEmbedResult,
  type ContainerExtractResult,
} from "../core/wasm-bridge";

export type { ContainerEmbedResult, ContainerExtractResult };

/** Embeds UTF-8 `.leaf` source into a PNG (`iTXt`) or PDF (`/EmbeddedFiles`) container. */
export function embedLeafInContainer(
  containerBytes: Uint8Array,
  leafText: string,
  filename?: string,
): ContainerEmbedResult {
  return embedLeafContainerWasm(containerBytes, leafText, filename);
}

/** Extracts an embedded UTF-8 `.leaf` document from a PNG (`iTXt`) or PDF (`/EmbeddedFiles`) container. */
export function extractLeafFromContainer(containerBytes: Uint8Array): ContainerExtractResult {
  return extractLeafContainerWasm(containerBytes);
}

/**
 * Inserts an uncompressed UTF-8 PNG `iTXt` chunk (`keyword = "interleaf"`) immediately
 * before `IEND`. Returns original bytes unchanged if input is not a valid PNG or text is empty.
 */
export function embedLeafInPng(pngBytes: Uint8Array, leafText: string): Uint8Array {
  if (!leafText.trim() || pngBytes.length < 24) return pngBytes;
  const res = embedLeafContainerWasm(pngBytes, leafText);
  return res.ok && res.format === "png" && res.bytes ? res.bytes : pngBytes;
}

/** Extracts an embedded UTF-8 `.leaf` document from a PNG `iTXt` chunk, if present. */
export function extractLeafFromPng(pngBytes: Uint8Array): string | null {
  const res = extractLeafContainerWasm(pngBytes);
  return res.ok && res.format === "png" ? res.leaf : null;
}
