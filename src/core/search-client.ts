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

interface InFlightMeta {
  readonly scopeKey: string;
  readonly query: string;
}

export interface LastScopeSearchResult {
  readonly query: string;
  readonly res: WasmSearchResponse;
  readonly atMs: number;
}

const STALE_STICKY_MS = 4000;

let worker: Worker | null = null;
let workerFailed = false;
let workerReady = false;
let readyPromise: Promise<boolean> | null = null;
let resolveReady: ((ok: boolean) => void) | null = null;
let lastCorpusSig = "";
const resultCache = new Map<string, WasmSearchResponse>();
const inFlightKeys = new Map<string, InFlightMeta>();
const lastResultByScope = new Map<string, LastScopeSearchResult>();
const MAX_CACHE = 128;

/**
 * Pure stale-while-revalidate lookup used while a Worker search is in flight so
 * inline IntelliSense and Omnibox lists stay pinned between keystrokes instead of
 * unmounting and re-animating on every character.
 */
export function pickStaleSearchResult(
  cache: ReadonlyMap<string, WasmSearchResponse>,
  lastByScope: ReadonlyMap<string, LastScopeSearchResult>,
  scopeKey: string,
  query: string,
  nowMs = Date.now(),
): WasmSearchResponse | null {
  const q = query.trim();
  if (!q) return null;

  // 1. Prefer the longest already-cached prefix for this exact scope (e.g. `lust` -> `lusti`)
  for (let len = q.length - 1; len >= 2; len--) {
    const pref = q.slice(0, len).trimEnd();
    if (pref.length < 2) break;
    const hit = cache.get(`${scopeKey}\0${pref}`);
    if (hit && hit.ok && hit.results.length > 0) {
      return hit;
    }
  }

  // 2. Otherwise hold the most recent non-empty result in this scope while typing/backspacing/re-searching
  const last = lastByScope.get(scopeKey);
  if (!last || !last.res.ok || last.res.results.length === 0) return null;
  const qLow = q.toLowerCase();
  const pLow = last.query.toLowerCase();
  const related =
    qLow.startsWith(pLow) ||
    pLow.startsWith(qLow) ||
    (qLow.length >= 3 && pLow.length >= 3 && qLow.slice(0, 3) === pLow.slice(0, 3));
  if (related || nowMs - last.atMs <= STALE_STICKY_MS) {
    return last.res;
  }
  return null;
}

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
        lastResultByScope.clear();
        resolveReady?.(true);
        resolveReady = null;
        notifyUi();
      } else if (msg.type === "result") {
        const meta = inFlightKeys.get(msg.key);
        inFlightKeys.delete(msg.key);
        if (resultCache.size >= MAX_CACHE) {
          const oldest = resultCache.keys().next().value;
          if (oldest !== undefined) resultCache.delete(oldest);
        }
        resultCache.set(msg.key, msg.res);
        if (meta && msg.res.ok && msg.res.results.length > 0) {
          lastResultByScope.set(meta.scopeKey, {
            query: meta.query,
            res: msg.res,
            atMs: Date.now(),
          });
        }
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
  const scopeKey = `${activeTranslation}\0${limit}\0${ignoreBookHint ? 1 : 0}`;
  const key = `${scopeKey}\0${query}`;
  const cached = resultCache.get(key);
  if (cached) return cached;
  if (!inFlightKeys.has(key)) {
    inFlightKeys.set(key, { scopeKey, query });
    worker.postMessage({
      type: "search",
      key,
      query,
      activeTranslation,
      limit,
      ignoreBookHint,
    });
  }
  return pickStaleSearchResult(resultCache, lastResultByScope, scopeKey, query);
}
