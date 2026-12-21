import {
  createInterleafSync,
  loadInterleaf,
  type InterleafEngine,
} from "../../../packages/interleaf/index.js";

let browserPromise: Promise<InterleafEngine> | null = null;
let syncEngine: InterleafEngine | null = null;

export function getInterleafWasmUrl(): string {
  return new URL("../../../packages/interleaf/interleaf_wasm.wasm", import.meta.url).href;
}

/**
 * Load Interleaf's official zero-dependency Rust WASM engine in the browser.
 * Single source of truth for 85-book `v11n: eng` bounds, ref parsing, `.leaf` parsing, and formatting.
 */
export function getBrowserInterleaf(wasmUrl?: string): Promise<InterleafEngine> {
  if (!browserPromise) {
    browserPromise = wasmUrl ? loadInterleaf(wasmUrl) : loadInterleaf();
  }
  return browserPromise;
}

/**
 * Initialize or reuse the synchronous WASM engine (Cloudflare Worker / Bun tests).
 */
export function getSyncInterleaf(
  wasmModuleOrBytes: WebAssembly.Module | ArrayBuffer | ArrayBufferView,
): InterleafEngine {
  if (!syncEngine) {
    syncEngine = createInterleafSync(wasmModuleOrBytes);
  }
  return syncEngine;
}
