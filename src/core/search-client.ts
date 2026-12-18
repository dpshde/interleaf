/**
 * Browser client bridge for the off-main-thread `v6-Det` Scripture search Worker.
 *
 * - Keeps WASM `load_corpus`, `load_search_pack`, `ScriptureSearchEngine::build`,
 *   and `search_scripture` completely off the UI main thread.
 * - Provides a synchronous 128-entry result cache for `computeOmniEntries` and
 *   dispatches `interleaf:search-updated` whenever a Worker search or cold build completes.
 * - Falls back seamlessly to main-thread WASM in Node/Bun/tests or if Worker fails.
 */

import {
  buildSearchCorpusTsv,
  wasmAssetUrl,
  type CorpusSyncVerseLike,
  type WasmSearchResponse,
} from "./wasm-bridge";

type WorkerOutMsg =
  | { readonly type: "ready" }
  | { readonly type: "result"; readonly key: string; readonly res: WasmSearchResponse }
  | { readonly type: "error"; readonly message: string };

let worker: Worker | null = null;
let workerFailed = false;
let workerReady = false;
let readyPromise: Promise<boolean> | null = null;
let resolveReady: ((ok: boolean) => void) | null = null;
let lastCorpusSig = "";
const resultCache = new Map<string, WasmSearchResponse>();
const inFlightKeys = new Set<string>();
const MAX_CACHE = 128;

function notifyUi(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("interleaf:search-updated"));
  }
}

export function canUseSearchWorker(): boolean {
  return (
    !workerFailed &&
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    typeof Worker !== "undefined"
  );
}

export function isSearchWorkerActive(): boolean {
  return worker !== null && !workerFailed;
}

export function isSearchWorkerReady(): boolean {
  return workerReady && !workerFailed;
}

export function startSearchWorker(packUrl: string): Promise<boolean> {
  if (!canUseSearchWorker()) return Promise.resolve(false);
  if (workerReady) return Promise.resolve(true);
  if (readyPromise) return readyPromise;

  readyPromise = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });

  try {
    const w = new Worker(new URL("./search-worker.ts", import.meta.url), { type: "module" });
    worker = w;
    w.onmessage = (ev: MessageEvent<WorkerOutMsg>) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "ready") {
        workerReady = true;
        resultCache.clear();
        inFlightKeys.clear();
        resolveReady?.(true);
        resolveReady = null;
        notifyUi();
      } else if (msg.type === "result") {
        inFlightKeys.delete(msg.key);
        if (resultCache.size >= MAX_CACHE) {
          const oldest = resultCache.keys().next().value;
          if (oldest !== undefined) resultCache.delete(oldest);
        }
        resultCache.set(msg.key, msg.res);
        notifyUi();
      } else if (msg.type === "error") {
        workerFailed = true;
        worker?.terminate();
        worker = null;
        resolveReady?.(false);
        resolveReady = null;
      }
    };
    w.onerror = () => {
      workerFailed = true;
      worker?.terminate();
      worker = null;
      resolveReady?.(false);
      resolveReady = null;
    };
    const origin = window.location.origin;
    const absWasm = new URL(wasmAssetUrl, origin).href;
    const absPack = new URL(packUrl, origin).href;
    w.postMessage({ type: "init", wasmUrl: absWasm, packUrl: absPack });
  } catch {
    workerFailed = true;
    worker = null;
    resolveReady?.(false);
    resolveReady = null;
  }

  return readyPromise;
}

export function syncSearchWorkerCorpus(verses: readonly CorpusSyncVerseLike[]): void {
  if (!worker || workerFailed || verses.length === 0) return;
  let kjvCount = 0;
  for (let i = 0; i < verses.length; i++) {
    if (verses[i].text.KJV) kjvCount++;
  }
  const sig = `${verses.length}:${verses[0].ref}:${verses[verses.length - 1].ref}:${kjvCount}`;
  if (sig === lastCorpusSig) return;
  lastCorpusSig = sig;
  const tsv = buildSearchCorpusTsv(verses);
  worker.postMessage({ type: "corpus", tsv });
}

export function querySearchWorker(
  query: string,
  activeTranslation: string,
  limit = 24,
  ignoreBookHint = false,
): WasmSearchResponse | null {
  if (!worker || workerFailed) return null;
  const key = `${activeTranslation}\0${limit}\0${ignoreBookHint ? 1 : 0}\0${query}`;
  const cached = resultCache.get(key);
  if (cached) return cached;
  if (!inFlightKeys.has(key)) {
    inFlightKeys.add(key);
    worker.postMessage({
      type: "search",
      key,
      query,
      activeTranslation,
      limit,
      ignoreBookHint,
    });
  }
  return null;
}
