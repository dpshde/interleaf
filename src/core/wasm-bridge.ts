/**
 * Zero-dependency WASM bridge to the single-source-of-truth Rust engine
 * (crates/interleaf-core + crates/interleaf-import via crates/interleaf-wasm).
 *
 * - Browser: call `await initInterleafWasm()` once at startup (uses instantiateStreaming).
 * - Node / Bun (CLI, tests): loads synchronously on first call via WebAssembly.Module.
 */

import wasmAssetUrl from "./interleaf_wasm.wasm?url";

interface InterleafWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  last_result_len(): number;
  wasm_parse_document(ptr: number, len: number): number;
  wasm_merge_documents(ptr: number, len: number): number;
  wasm_validate_where(ptr: number, len: number): number;
  wasm_lift_query(ptr: number, len: number): number;
  wasm_load_corpus(ptr: number, len: number): number;
  wasm_evaluate_query(ptr: number, len: number): number;
  wasm_merge_leaf_for_sync(ptr: number, len: number): number;
  wasm_format_document(ptr: number, len: number): number;
  wasm_canonicalize_document(ptr: number, len: number): number;
  wasm_order_document(ptr: number, len: number): number;
  wasm_combine_documents(ptr: number, len: number): number;
  wasm_detect_import_format(ptr: number, len: number): number;
  wasm_map_color_to_style(ptr: number, len: number): number;
  wasm_normalize_date(ptr: number, len: number): number;
  wasm_normalize_external_ref(ptr: number, len: number): number;
  wasm_import_to_leaf(ptr: number, len: number): number;
  wasm_export_markdown(ptr: number, len: number): number;
  wasm_export_obsidian(ptr: number, len: number): number;
  wasm_export_html(ptr: number, len: number): number;
  wasm_export_csv(ptr: number, len: number): number;
  wasm_export_json(ptr: number, len: number): number;
  wasm_eng_verse_counts(ptr: number, len: number): number;
}

let encoder: TextEncoder | null = null;
let decoder: TextDecoder | null = null;

let instance: InterleafWasmExports | null = null;
let initPromise: Promise<void> | null = null;

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function loadSyncNode(): InterleafWasmExports {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const req = (globalThis as { require?: (id: string) => unknown }).require;
  const fsMod = (proc?.getBuiltinModule?.("node:fs") ?? req?.("node:fs")) as
    | { readFileSync: (p: URL) => Uint8Array<ArrayBuffer> }
    | undefined;
  if (!fsMod) {
    throw new Error("Interleaf WASM not initialized. Call await initInterleafWasm() first.");
  }
  const bytes = fsMod.readFileSync(new URL("./interleaf_wasm.wasm", import.meta.url));
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, {});
  return inst.exports as unknown as InterleafWasmExports;
}

export async function initInterleafWasm(): Promise<void> {
  if (instance) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!isBrowser()) {
      const bunGlobal = (globalThis as { Bun?: { file: (u: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
      if (bunGlobal) {
        const buf = await bunGlobal.file(new URL("./interleaf_wasm.wasm", import.meta.url)).arrayBuffer();
        const res = await WebAssembly.instantiate(buf, {});
        instance = res.instance.exports as unknown as InterleafWasmExports;
        return;
      }
      instance = loadSyncNode();
      return;
    }
    const resp = await fetch(wasmAssetUrl);
    if (!resp.ok) {
      throw new Error(`Failed to fetch Interleaf WASM (${resp.status})`);
    }
    let inst: WebAssembly.Instance;
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        const res = await WebAssembly.instantiateStreaming(resp.clone(), {});
        inst = res.instance;
      } catch {
        const buf = await resp.arrayBuffer();
        const res = await WebAssembly.instantiate(buf, {});
        inst = res.instance;
      }
    } else {
      const buf = await resp.arrayBuffer();
      const res = await WebAssembly.instantiate(buf, {});
      inst = res.instance;
    }
    instance = inst.exports as unknown as InterleafWasmExports;
  })();

  return initPromise;
}

function getExports(): InterleafWasmExports {
  if (!instance) {
    instance = loadSyncNode();
  }
  return instance;
}

export type WasmFnName =
  | "wasm_parse_document"
  | "wasm_merge_documents"
  | "wasm_validate_where"
  | "wasm_lift_query"
  | "wasm_load_corpus"
  | "wasm_evaluate_query"
  | "wasm_merge_leaf_for_sync"
  | "wasm_format_document"
  | "wasm_canonicalize_document"
  | "wasm_order_document"
  | "wasm_combine_documents"
  | "wasm_detect_import_format"
  | "wasm_map_color_to_style"
  | "wasm_normalize_date"
  | "wasm_normalize_external_ref"
  | "wasm_import_to_leaf"
  | "wasm_export_markdown"
  | "wasm_export_obsidian"
  | "wasm_export_html"
  | "wasm_export_csv"
  | "wasm_export_json"
  | "wasm_eng_verse_counts";

export function callWasm(fn: WasmFnName, input: string): string {
  const ex = getExports();
  const enc = (encoder ??= new TextEncoder());
  const dec = (decoder ??= new TextDecoder());
  const inBytes = enc.encode(input);
  const inPtr = inBytes.length > 0 ? ex.alloc(inBytes.length) : 0;
  if (inBytes.length > 0) {
    new Uint8Array(ex.memory.buffer, inPtr, inBytes.length).set(inBytes);
  }
  const outPtr = ex[fn](inPtr, inBytes.length);
  const outLen = ex.last_result_len();
  if (inBytes.length > 0) {
    ex.dealloc(inPtr, inBytes.length);
  }
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  // Copy out before freeing WASM memory
  const outCopy = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  ex.dealloc(outPtr, outLen);
  return dec.decode(outCopy);
}

let cachedEngVerseCounts: Readonly<Record<string, readonly number[]>> | null = null;

/**
 * Canonical Paratext eng.vrs chapter verse counts (66 Protestant + 19 USFM 3.0 DC books),
 * loaded once from `interleaf-core` via WASM as the single source of truth.
 */
export function getEngVerseCounts(): Readonly<Record<string, readonly number[]>> {
  if (!cachedEngVerseCounts) {
    cachedEngVerseCounts = JSON.parse(callWasm("wasm_eng_verse_counts", "")) as Record<string, number[]>;
  }
  return cachedEngVerseCounts;
}

export function engMaxVerse(book: string, chapter: number): number | null {
  const chs = getEngVerseCounts()[book];
  if (!chs || chapter < 1 || chapter > chs.length) return null;
  return chs[chapter - 1];
}
