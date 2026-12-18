/// <reference lib="webworker" />
/**
 * Dedicated off-main-thread Web Worker running Interleaf's single-source Rust WASM
 * `v6-Det` (`SearchPackV3`) Scripture search engine.
 *
 * Keeps `wasm_load_corpus`, `wasm_load_search_pack`, `ScriptureSearchEngine::build`,
 * and every `wasm_search_scripture` call 100% off the UI main thread so cold ⌘K
 * Omnibox opens and keystrokes never drop a frame.
 */

interface WasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  last_result_len(): number;
  wasm_load_corpus(ptr: number, len: number): number;
  wasm_load_search_pack(ptr: number, len: number): number;
  wasm_search_scripture(ptr: number, len: number): number;
}

type WorkerInMsg =
  | { readonly type: "init"; readonly wasmUrl: string; readonly packUrl: string }
  | { readonly type: "corpus"; readonly tsv: string }
  | {
      readonly type: "search";
      readonly key: string;
      readonly query: string;
      readonly activeTranslation: string;
      readonly limit: number;
      readonly ignoreBookHint: boolean;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let wasm: WasmExports | null = null;
let packBytes: Uint8Array | null = null;
let corpusTsv: string | null = null;
let corpusLoaded = false;
let packLoaded = false;
let engineReady = false;
let pendingSearch: Extract<WorkerInMsg, { readonly type: "search" }> | null = null;

function callBytes(ex: WasmExports, fn: "wasm_load_corpus" | "wasm_load_search_pack" | "wasm_search_scripture", bytes: Uint8Array): string {
  const ptr = bytes.length > 0 ? ex.alloc(bytes.length) : 0;
  if (bytes.length > 0) {
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  }
  const outPtr = ex[fn](ptr, bytes.length);
  const outLen = ex.last_result_len();
  if (bytes.length > 0) {
    ex.dealloc(ptr, bytes.length);
  }
  if (outPtr === 0 || outLen === 0) return "";
  const copy = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  ex.dealloc(outPtr, outLen);
  return decoder.decode(copy);
}

function callStr(ex: WasmExports, fn: "wasm_load_corpus" | "wasm_search_scripture", input: string): string {
  return callBytes(ex, fn, encoder.encode(input));
}

function runSearch(req: Extract<WorkerInMsg, { readonly type: "search" }>): void {
  if (!wasm || !engineReady) {
    pendingSearch = req;
    return;
  }
  const raw = callStr(
    wasm,
    "wasm_search_scripture",
    JSON.stringify({
      query: req.query,
      activeTranslation: req.activeTranslation,
      limit: req.limit,
      ignoreBookHint: req.ignoreBookHint,
    }),
  );
  if (!raw) return;
  try {
    const res = JSON.parse(raw);
    self.postMessage({ type: "result", key: req.key, res });
  } catch {
    // Ignore malformed JSON
  }
}

function tryHydrateEngine(): void {
  if (!wasm) return;
  if (corpusTsv !== null && !corpusLoaded) {
    const tsv = corpusTsv;
    corpusTsv = null;
    callStr(wasm, "wasm_load_corpus", tsv);
    corpusLoaded = true;
    engineReady = false;
  }
  if (packBytes !== null && !packLoaded) {
    const bytes = packBytes;
    packBytes = null;
    const raw = callBytes(wasm, "wasm_load_search_pack", bytes);
    try {
      const parsed = raw ? (JSON.parse(raw) as { ok?: boolean }) : null;
      if (parsed?.ok) {
        packLoaded = true;
        engineReady = false;
      }
    } catch {
      // Ignore
    }
  }
  if (corpusLoaded && packLoaded && !engineReady) {
    // Trigger lazy ScriptureSearchEngine::build off the main thread
    callStr(
      wasm,
      "wasm_search_scripture",
      JSON.stringify({
        query: "hope",
        activeTranslation: "BSB",
        limit: 1,
        ignoreBookHint: false,
      }),
    );
    engineReady = true;
    self.postMessage({ type: "ready" });
    if (pendingSearch) {
      const req = pendingSearch;
      pendingSearch = null;
      runSearch(req);
    }
  }
}

async function initWorker(wasmUrl: string, packUrl: string): Promise<void> {
  try {
    const [wasmResp, packResp] = await Promise.all([fetch(wasmUrl), fetch(packUrl)]);
    if (!wasmResp.ok) throw new Error(`WASM fetch failed (${wasmResp.status})`);
    if (!packResp.ok) throw new Error(`SearchPack fetch failed (${packResp.status})`);

    const [inst, packBuf] = await Promise.all([
      (async () => {
        if (typeof WebAssembly.instantiateStreaming === "function") {
          try {
            const res = await WebAssembly.instantiateStreaming(wasmResp.clone(), {});
            return res.instance;
          } catch {
            // Fallback below
          }
        }
        const buf = await wasmResp.arrayBuffer();
        const res = await WebAssembly.instantiate(buf, {});
        return res.instance;
      })(),
      packResp.arrayBuffer(),
    ]);

    wasm = inst.exports as unknown as WasmExports;
    packBytes = new Uint8Array(packBuf);
    tryHydrateEngine();
  } catch (err) {
    self.postMessage({ type: "error", message: String(err) });
  }
}

self.onmessage = (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === "init") {
    void initWorker(msg.wasmUrl, msg.packUrl);
  } else if (msg.type === "corpus") {
    corpusTsv = msg.tsv;
    corpusLoaded = false;
    tryHydrateEngine();
  } else if (msg.type === "search") {
    runSearch(msg);
  }
};
