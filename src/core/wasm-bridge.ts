/**
 * Zero-dependency WASM bridge to the single-source-of-truth Rust engine
 * (crates/interleaf-core + crates/interleaf-import via crates/interleaf-wasm).
 *
 * - Browser: call `await initInterleafWasm()` once at startup (uses instantiateStreaming).
 * - Node / Bun (CLI, tests): loads synchronously on first call via WebAssembly.Module.
 */

// Browser boots on Tier-1 Reader WASM (`/interleaf_reader.wasm`, parser/refs/v11n/query/mutations)
// and upgrades lazily in the background (or on demand via `initFullInterleafWasm()`) to the full
// Tier-2 engine (`/interleaf_wasm.wasm`, adding import/export, search, convert, atlas, scripture label).
const wasmHash =
  typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_WASM_HASH === "string"
    ? import.meta.env.VITE_WASM_HASH
    : "";
const readerWasmHash =
  typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_READER_WASM_HASH === "string"
    ? import.meta.env.VITE_READER_WASM_HASH
    : "";
export const wasmAssetUrl = wasmHash ? `/interleaf_wasm.wasm?v=${wasmHash}` : "/interleaf_wasm.wasm";
export const readerWasmAssetUrl = readerWasmHash
  ? `/interleaf_reader.wasm?v=${readerWasmHash}`
  : wasmAssetUrl;

interface InterleafWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  last_result_len(): number;
  wasm_parse_document(ptr: number, len: number): number;
  wasm_merge_documents(ptr: number, len: number): number;
  wasm_validate_where(ptr: number, len: number): number;
  wasm_lift_query(ptr: number, len: number): number;
  wasm_parse_query_parts(ptr: number, len: number): number;
  wasm_guide_query(ptr: number, len: number): number;
  wasm_load_corpus(ptr: number, len: number): number;
  wasm_evaluate_query(ptr: number, len: number): number;
  wasm_evaluate_rules(ptr: number, len: number): number;
  wasm_apply_tag_rules(ptr: number, len: number): number;
  wasm_apply_mutation(ptr: number, len: number): number;
  wasm_books_catalog(ptr: number, len: number): number;
  wasm_parse_ref(ptr: number, len: number): number;
  wasm_expand_ref(ptr: number, len: number): number;
  wasm_ref_in_scope(ptr: number, len: number): number;
  wasm_human_ref_label(ptr: number, len: number): number;
  wasm_normalize_tag(ptr: number, len: number): number;
  wasm_compare_canonical_ref(ptr: number, len: number): number;
  wasm_build_verse_range(ptr: number, len: number): number;
  wasm_merge_leaf_for_sync(ptr: number, len: number): number;
  wasm_format_document(ptr: number, len: number): number;
  wasm_serialize_document(ptr: number, len: number): number;
  wasm_canonicalize_document(ptr: number, len: number): number;
  wasm_safe_canonicalize_document(ptr: number, len: number): number;
  wasm_has_semantic_leaf_changes(ptr: number, len: number): number;
  wasm_prepare_semantic_leaf_diff_pair(ptr: number, len: number): number;
  wasm_describe_leaf_commit(ptr: number, len: number): number;
  wasm_resolve_commit_message(ptr: number, len: number): number;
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
  wasm_extract_leaf_container(ptr: number, len: number): number;
  wasm_embed_leaf_container(ptr: number, len: number): number;
  wasm_eng_verse_counts(ptr: number, len: number): number;
  wasm_complete_leaf(ptr: number, len: number): number;
  wasm_load_search_pack(ptr: number, len: number): number;
  wasm_search_scripture(ptr: number, len: number): number;
  wasm_register_layer(ptr: number, len: number): number;
  wasm_query_layer(ptr: number, len: number): number;
  wasm_build_leaf_atlas(ptr: number, len: number): number;
  wasm_find_phrase_spans(ptr: number, len: number): number;
  wasm_validate_proposal(ptr: number, len: number): number;
  wasm_convert_draft_blocks(ptr: number, len: number): number;
  wasm_load_extract_pack(ptr: number, len: number): number;
  wasm_extract_spans(ptr: number, len: number): number;
  wasm_plan_capture(ptr: number, len: number): number;
  wasm_engrave_scripture_label(ptr: number, len: number): number;
}

let encoder: TextEncoder | null = null;
let decoder: TextDecoder | null = null;

let instance: InterleafWasmExports | null = null;
let fullReady = false;
let fullWasmByteLength = 0;
let fullWasmImportCount = 0;
let initPromise: Promise<void> | null = null;
let fullInitPromise: Promise<{ readonly wasmBytes: number; readonly importCount: number }> | null = null;
let lastLoadedCorpusTsv: string | null = null;
const registeredLayersMap = new Map<string, string>();

function invokeWasmOn(ex: InterleafWasmExports, fn: WasmFnName, input: string): string {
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
  try {
    return dec.decode(new Uint8Array(ex.memory.buffer, outPtr, outLen));
  } finally {
    ex.dealloc(outPtr, outLen);
  }
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function localWasmUrl(): URL {
  const UrlCtor = globalThis.URL;
  return new UrlCtor("./interleaf_wasm.wasm", import.meta.url);
}

function loadSyncNode(): InterleafWasmExports {
  const proc = (globalThis as { process?: { cwd?: () => string; getBuiltinModule?: (id: string) => unknown } }).process;
  const req =
    (import.meta as { require?: (id: string) => unknown }).require ??
    (globalThis as { require?: (id: string) => unknown }).require;
  const fsId = "node:" + "fs";
  const fsMod = (proc?.getBuiltinModule?.(fsId) ?? req?.(fsId)) as
    | { existsSync?: (p: URL | string) => boolean; readFileSync: (p: URL | string) => Uint8Array<ArrayBuffer> }
    | undefined;
  if (!fsMod) {
    throw new Error("Interleaf WASM not initialized. Call await initInterleafWasm() first.");
  }
  const candidate = localWasmUrl();
  const target: URL | string =
    fsMod.existsSync && !fsMod.existsSync(candidate) && typeof proc?.cwd === "function"
      ? `${proc.cwd()}/src/core/interleaf_wasm.wasm`
      : candidate;
  const bytes = fsMod.readFileSync(target);
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, {});
  fullWasmByteLength = bytes.byteLength;
  fullWasmImportCount = WebAssembly.Module.imports(mod).length;
  fullReady = true;
  return inst.exports as unknown as InterleafWasmExports;
}

async function fetchAndInstantiateWasm(
  url: string,
): Promise<{ readonly exports: InterleafWasmExports; readonly wasmBytes: number; readonly importCount: number }> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Interleaf WASM (${resp.status})`);
  }
  const contentLen = Number(resp.headers.get("content-length") ?? "0");
  if (typeof WebAssembly.instantiateStreaming === "function") {
    try {
      const res = await WebAssembly.instantiateStreaming(resp.clone(), {});
      return {
        exports: res.instance.exports as unknown as InterleafWasmExports,
        wasmBytes: contentLen > 0 ? contentLen : 0,
        importCount: WebAssembly.Module.imports(res.module).length,
      };
    } catch {
      // Fall through to arrayBuffer instantiation
    }
  }
  const buf = await resp.arrayBuffer();
  const mod = await WebAssembly.compile(buf);
  const inst = await WebAssembly.instantiate(mod, {});
  return {
    exports: inst.exports as unknown as InterleafWasmExports,
    wasmBytes: buf.byteLength,
    importCount: WebAssembly.Module.imports(mod).length,
  };
}

function scheduleIdleFullUpgrade(): void {
  if (!isBrowser() || fullReady || fullInitPromise) return;
  const run = () => {
    void initFullInterleafWasm().catch(() => {});
  };
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (typeof ric === "function") {
    ric(run, { timeout: 2500 });
  } else {
    globalThis.setTimeout(run, 1500);
  }
}

export async function initInterleafWasm(): Promise<void> {
  if (instance) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!isBrowser()) {
      const bunGlobal = (
        globalThis as {
          Bun?: {
            file: (u: URL | string) => { exists?: () => Promise<boolean>; arrayBuffer: () => Promise<ArrayBuffer> };
          };
        }
      ).Bun;
      if (bunGlobal) {
        const candidate = localWasmUrl();
        let file = bunGlobal.file(candidate);
        if (typeof file.exists === "function" && !(await file.exists())) {
          const proc = (globalThis as { process?: { cwd?: () => string } }).process;
          if (typeof proc?.cwd === "function") {
            file = bunGlobal.file(`${proc.cwd()}/src/core/interleaf_wasm.wasm`);
          }
        }
        const buf = await file.arrayBuffer();
        const mod = await WebAssembly.compile(buf);
        const inst = await WebAssembly.instantiate(mod, {});
        fullWasmByteLength = buf.byteLength;
        fullWasmImportCount = WebAssembly.Module.imports(mod).length;
        instance = inst.exports as unknown as InterleafWasmExports;
        fullReady = true;
        return;
      }
      instance = loadSyncNode();
      return;
    }
    const loaded = await fetchAndInstantiateWasm(readerWasmAssetUrl);
    if (!fullReady) {
      instance = loaded.exports;
      if (readerWasmAssetUrl === wasmAssetUrl) {
        fullWasmByteLength = loaded.wasmBytes;
        fullWasmImportCount = loaded.importCount;
        fullReady = true;
      } else {
        scheduleIdleFullUpgrade();
      }
    }
  })();

  return initPromise;
}

/**
 * Ensures the Tier-2 full Interleaf WASM engine (`interleaf_wasm.wasm` with import/export,
 * search, convert, atlas, IntelliSense, and Scripture Label) is instantiated and has any
 * corpus/overlay layers replayed from Tier-1 Reader WASM.
 */
export async function initFullInterleafWasm(): Promise<{
  readonly wasmBytes: number;
  readonly importCount: number;
}> {
  if (fullReady && instance) {
    return { wasmBytes: fullWasmByteLength, importCount: fullWasmImportCount };
  }
  if (!isBrowser()) {
    await initInterleafWasm();
    return { wasmBytes: fullWasmByteLength, importCount: fullWasmImportCount };
  }
  if (fullInitPromise) return fullInitPromise;

  fullInitPromise = (async () => {
    const loaded = await fetchAndInstantiateWasm(wasmAssetUrl);
    const fullEx = loaded.exports;
    if (lastLoadedCorpusTsv !== null) {
      invokeWasmOn(fullEx, "wasm_load_corpus", lastLoadedCorpusTsv);
    }
    for (const [key, rawLayer] of registeredLayersMap.entries()) {
      invokeWasmOn(fullEx, "wasm_register_layer", `${key}\n${rawLayer}`);
    }
    instance = fullEx;
    fullWasmByteLength = loaded.wasmBytes;
    fullWasmImportCount = loaded.importCount;
    fullReady = true;
    return { wasmBytes: fullWasmByteLength, importCount: fullWasmImportCount };
  })().catch((err) => {
    fullInitPromise = null;
    throw err;
  });

  return fullInitPromise;
}

export function isWasmReady(): boolean {
  return instance !== null;
}

export function isFullWasmReady(): boolean {
  return fullReady && instance !== null;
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
  | "wasm_parse_query_parts"
  | "wasm_guide_query"
  | "wasm_load_corpus"
  | "wasm_evaluate_query"
  | "wasm_evaluate_rules"
  | "wasm_apply_tag_rules"
  | "wasm_apply_mutation"
  | "wasm_books_catalog"
  | "wasm_parse_ref"
  | "wasm_expand_ref"
  | "wasm_ref_in_scope"
  | "wasm_human_ref_label"
  | "wasm_normalize_tag"
  | "wasm_compare_canonical_ref"
  | "wasm_build_verse_range"
  | "wasm_merge_leaf_for_sync"
  | "wasm_format_document"
  | "wasm_serialize_document"
  | "wasm_canonicalize_document"
  | "wasm_safe_canonicalize_document"
  | "wasm_has_semantic_leaf_changes"
  | "wasm_prepare_semantic_leaf_diff_pair"
  | "wasm_describe_leaf_commit"
  | "wasm_resolve_commit_message"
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
  | "wasm_extract_leaf_container"
  | "wasm_embed_leaf_container"
  | "wasm_eng_verse_counts"
  | "wasm_complete_leaf"
  | "wasm_load_search_pack"
  | "wasm_search_scripture"
  | "wasm_register_layer"
  | "wasm_query_layer"
  | "wasm_build_leaf_atlas"
  | "wasm_find_phrase_spans"
  | "wasm_validate_proposal"
  | "wasm_convert_draft_blocks"
  | "wasm_load_extract_pack"
  | "wasm_extract_spans"
  | "wasm_plan_capture"
  | "wasm_engrave_scripture_label";

export function callWasmBytes(fn: WasmFnName, inBytes: Uint8Array): string {
  const ex = getExports();
  const dec = (decoder ??= new TextDecoder());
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
  try {
    return dec.decode(new Uint8Array(ex.memory.buffer, outPtr, outLen));
  } finally {
    ex.dealloc(outPtr, outLen);
  }
}

export function callWasm(fn: WasmFnName, input: string): string {
  if (fn === "wasm_load_corpus") {
    lastLoadedCorpusTsv = input;
  } else if (fn === "wasm_register_layer") {
    const nl = input.indexOf("\n");
    if (nl > 0) {
      registeredLayersMap.set(input.slice(0, nl), input.slice(nl + 1));
    }
  }
  return invokeWasmOn(getExports(), fn, input);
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

export interface WasmBookCatalogEntry {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly testament: "OT" | "NT" | "DC";
  readonly section:
    | "Torah"
    | "History"
    | "Wisdom"
    | "Prophets"
    | "Gospels"
    | "Acts"
    | "Epistles"
    | "Apocalyptic"
    | "Deuterocanon";
  readonly sections: readonly string[];
  readonly chapters: number;
  readonly order: number;
  readonly catholicDc: boolean;
}

let cachedBooksCatalog: readonly WasmBookCatalogEntry[] | null = null;

/**
 * Canonical 85-book catalog (66 Protestant + 19 USFM 3.0 DC books), loaded once
 * from `interleaf-core` via WASM as the single source of truth.
 */
export function getBooksCatalog(): readonly WasmBookCatalogEntry[] {
  if (!cachedBooksCatalog) {
    cachedBooksCatalog = JSON.parse(callWasm("wasm_books_catalog", "")) as WasmBookCatalogEntry[];
  }
  return cachedBooksCatalog;
}

export interface CorpusSyncVerseLike {
  readonly ref: string;
  readonly text: { readonly BSB: string; readonly KJV: string };
  readonly strongs: readonly string[];
  readonly entities: readonly string[];
}

let lastSyncedCorpusSig = "";

function sanitizeTsvCell(s: string): string {
  if (s.indexOf("\t") === -1 && s.indexOf("\n") === -1 && s.indexOf("\r") === -1) {
    return s;
  }
  return s.replace(/[\t\r\n]+/g, " ");
}

function buildCorpusTsv(verses: readonly CorpusSyncVerseLike[]): string {
  const lines = new Array<string>(verses.length);
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    const bsb = sanitizeTsvCell(v.text.BSB ?? "");
    const kjv = sanitizeTsvCell(v.text.KJV ?? "");
    const strongs = v.strongs.length > 0 ? v.strongs.join(",") : "";
    const entities = v.entities.length > 0 ? v.entities.join("|") : "";
    lines[i] = `${v.ref}\t${bsb}\t${kjv}\t${strongs}\t${entities}`;
  }
  return lines.join("\n");
}

/** Lightweight 3-column TSV (`ref\tbsb\tkjv`) for `v6-Det` Scripture search (omits unused Strong's/entities). */
export function buildSearchCorpusTsv(verses: readonly CorpusSyncVerseLike[]): string {
  const lines = new Array<string>(verses.length);
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    const bsb = sanitizeTsvCell(v.text.BSB ?? "");
    const kjv = sanitizeTsvCell(v.text.KJV ?? "");
    lines[i] = `${v.ref}\t${bsb}\t${kjv}`;
  }
  return lines.join("\n");
}

/**
 * Synchronizes the active Bible corpus (BSB, KJV, Strong's codes, entities) into the
 * WASM `CorpusIndex` whenever the loaded corpus changes. Returns the stable corpus signature.
 */
export function ensureWasmCorpusSynced(verses: readonly CorpusSyncVerseLike[]): string {
  let kjvCount = 0;
  let strongsTotal = 0;
  let entitiesTotal = 0;
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    if (v.text.KJV) kjvCount++;
    strongsTotal += v.strongs.length;
    entitiesTotal += v.entities.length;
  }
  const firstRef = verses.length > 0 ? verses[0].ref : "";
  const lastRef = verses.length > 0 ? verses[verses.length - 1].ref : "";
  const sig = `${verses.length}:${firstRef}:${lastRef}:${kjvCount}:${strongsTotal}:${entitiesTotal}`;
  if (sig === lastSyncedCorpusSig) return sig;

  if (verses.length === 0) {
    callWasm("wasm_load_corpus", "");
    lastSyncedCorpusSig = sig;
    return sig;
  }

  callWasm("wasm_load_corpus", buildCorpusTsv(verses));
  lastSyncedCorpusSig = sig;
  return sig;
}

export type IntelliSenseMode = "script" | "inline" | "query";

export type IntelliSenseItemKind =
  | "keyword"
  | "ref"
  | "sigil"
  | "style"
  | "strongs"
  | "actor"
  | "field"
  | "meta"
  | "operator"
  | "value"
  | "quote";

export interface IntelliSenseItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly kind: IntelliSenseItemKind;
  readonly styleName?: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly caretOffset: number;
  readonly chain: boolean;
}

export interface IntelliSenseResult {
  readonly context: string;
  readonly label: string;
  readonly items: readonly IntelliSenseItem[];
  readonly searchQuery?: string;
}

export interface IntelliSenseProviderPayload {
  readonly activeTranslation?: string;
  readonly verseText?: string;
  readonly verseTexts?: Readonly<Record<string, string>>;
  readonly loadedChapters?: readonly string[];
  readonly sections?: readonly { readonly ref: string; readonly title: string }[];
  readonly keyVerses?: Readonly<Record<string, string>>;
  readonly xrefs?: readonly {
    readonly ref: string;
    readonly votes?: number;
    readonly source?: string;
    readonly verseHits?: number;
  }[];
  readonly topics?: readonly string[];
  readonly canonicalTopics?: readonly string[];
  readonly strongs?: readonly {
    readonly code: string;
    readonly lemma: string;
    readonly translit: string;
    readonly gloss: string;
  }[];
  readonly entities?: readonly {
    readonly name: string;
    readonly kind: string;
    readonly description?: string;
  }[];
  readonly plans?: readonly string[];
  readonly tags?: readonly { readonly tag: string; readonly count?: number }[];
  readonly actors?: readonly string[];
  readonly chains?: readonly string[];
  readonly dates?: readonly string[];
  readonly searchHits?: readonly { readonly ref: string; readonly text?: string }[];
}

export interface IntelliSenseRequestPayload {
  readonly mode: IntelliSenseMode;
  readonly text: string;
  readonly cursor: number;
  readonly manual?: boolean;
  readonly scope?: "chapter" | "book" | "all";
  readonly verseRef?: string;
  readonly currentChapter?: string;
  readonly todayIso?: string;
  readonly activeActor?: string;
  readonly source?: string;
  readonly provider?: IntelliSenseProviderPayload;
}

export function completeLeaf(req: IntelliSenseRequestPayload): IntelliSenseResult {
  if (!isFullWasmReady() && isBrowser()) {
    void initFullInterleafWasm().catch(() => {});
    return { context: "none", label: "", items: [] };
  }
  const raw = callWasm("wasm_complete_leaf", JSON.stringify(req));
  return JSON.parse(raw) as IntelliSenseResult;
}

export interface WasmSearchHit {
  readonly idx: number;
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: string;
  readonly score: number;
  readonly pop: number;
}

export interface WasmSearchResponse {
  readonly ok: boolean;
  readonly error?: string;
  readonly packLoaded: boolean;
  readonly bareBook: boolean;
  readonly bookHint: readonly string[] | null;
  readonly chapterHint: number | null;
  readonly snapped: readonly string[];
  readonly confidence?: number;
  readonly results: readonly WasmSearchHit[];
}

let searchPackLoadedSig = "";

export function isWasmSearchPackLoaded(): boolean {
  return searchPackLoadedSig.length > 0;
}

export function loadWasmSearchPack(packJson: string): { ok: boolean; v?: number; n?: number; error?: string } {
  const sig = `${packJson.length}:${packJson.slice(0, 64)}`;
  if (packJson.length > 0 && sig === searchPackLoadedSig) {
    return { ok: true };
  }
  const raw = callWasm("wasm_load_search_pack", packJson);
  const parsed = raw
    ? (JSON.parse(raw) as { ok: boolean; v?: number; n?: number; error?: string })
    : { ok: false, error: "Empty response" };
  if (parsed.ok) {
    searchPackLoadedSig = packJson.length > 0 ? sig : "";
  }
  return parsed;
}

export function loadWasmSearchPackBytes(
  packBytes: Uint8Array,
): { ok: boolean; v?: number; n?: number; error?: string } {
  let head = "";
  const headLen = Math.min(packBytes.length, 64);
  for (let i = 0; i < headLen; i++) head += String.fromCharCode(packBytes[i]);
  const sig = `b:${packBytes.length}:${head}`;
  if (packBytes.length > 0 && sig === searchPackLoadedSig) {
    return { ok: true };
  }
  const raw = callWasmBytes("wasm_load_search_pack", packBytes);
  const parsed = raw
    ? (JSON.parse(raw) as { ok: boolean; v?: number; n?: number; error?: string })
    : { ok: false, error: "Empty response" };
  if (parsed.ok) {
    searchPackLoadedSig = packBytes.length > 0 ? sig : "";
  }
  return parsed;
}

export function searchScriptureWasm(
  query: string,
  activeTranslation: string = "BSB",
  limit = 24,
  ignoreBookHint = false,
): WasmSearchResponse {
  if (!isFullWasmReady() && isBrowser()) {
    void initFullInterleafWasm().catch(() => {});
    return {
      ok: false,
      error: "Loading full engine",
      packLoaded: false,
      bareBook: false,
      bookHint: null,
      chapterHint: null,
      snapped: [],
      confidence: 0,
      results: [],
    };
  }
  const raw = callWasm(
    "wasm_search_scripture",
    JSON.stringify({
      query,
      activeTranslation,
      limit,
      ignoreBookHint,
    }),
  );
  if (!raw) {
    return {
      ok: false,
      error: "Search failed",
      packLoaded: false,
      bareBook: false,
      bookHint: null,
      chapterHint: null,
      snapped: [],
      confidence: 0,
      results: [],
    };
  }
  return JSON.parse(raw) as WasmSearchResponse;
}

export interface PhraseSpan {
  readonly start: number;
  readonly end: number;
}

export function findPhraseSpans(text: string, quote: string, all = false): readonly PhraseSpan[] {
  if (!text || !quote) return [];
  const raw = callWasm("wasm_find_phrase_spans", JSON.stringify({ text, quote, all }));
  if (!raw || raw === "[]") return [];
  return JSON.parse(raw) as PhraseSpan[];
}

export function findPhraseSpan(text: string, quote: string): PhraseSpan | null {
  return findPhraseSpans(text, quote, false)[0] ?? null;
}

export function serializeDocumentWasm(doc: unknown): string {
  return callWasm("wasm_serialize_document", JSON.stringify(doc));
}

export interface ProposalValidation {
  readonly ok: boolean;
  readonly kind: "ok" | "validation_error" | "strict_meta" | "forbidden_actor";
  readonly error: string | null;
  readonly diagnostics: readonly {
    readonly line: number;
    readonly severity: string;
    readonly code: string;
    readonly message: string;
  }[];
}

export function validateProposalWasm(source: string): ProposalValidation {
  return JSON.parse(callWasm("wasm_validate_proposal", source)) as ProposalValidation;
}

export interface ConvertParaphraseLink {
  readonly fromRef: string;
  readonly toRef: string;
  readonly rel: "see" | "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts";
  readonly paraphrase: string;
}

export interface ConvertEvidenceCandidate {
  readonly ref: string;
  readonly text: string;
  readonly reason: string;
  readonly kind: "pericope" | "facet" | "search" | "contrast";
}

export interface ConvertFocusedDraft {
  readonly line: number;
  readonly endLine: number;
  readonly text: string;
  readonly tags: readonly string[];
  readonly ownerRef: string | null;
  readonly hint: string | null;
  readonly date?: string | null;
}

export interface ConvertEvidenceSelection {
  readonly ref: string;
  readonly rel: "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";
}

export interface ConvertArtifactPreview {
  readonly index: number;
  readonly kind: "mark" | "note" | "xref" | "read";
  readonly ref: string;
  readonly preview: string;
}

export interface ConvertDraftResult {
  readonly source: string;
  readonly preview: string;
  readonly convertedBlocks: number;
  readonly convertedArtifacts: number;
  readonly remainingBlocks: number;
  readonly changed: boolean;
  readonly hasElidedProse: boolean;
  readonly paraphraseLinks: readonly ConvertParaphraseLink[];
  readonly evidenceCandidates: readonly ConvertEvidenceCandidate[];
  readonly focusedDraft: ConvertFocusedDraft | null;
  readonly effectiveDate?: string | null;
  readonly artifacts: readonly ConvertArtifactPreview[];
}

export function convertDraftBlocksWasm(
  source: string,
  options: {
    readonly activeTranslation?: string;
    readonly today?: string;
    readonly hint?: string;
    readonly keepProse?: boolean;
    readonly headerSource?: string;
    readonly targetLine?: number;
    readonly draftText?: string;
    readonly anchorRef?: string;
    readonly evidenceRefs?: readonly ConvertEvidenceSelection[];
    readonly humanAnchored?: boolean;
    readonly selectedArtifacts?: readonly number[];
    readonly dateOverride?: string;
  } = {},
): ConvertDraftResult {
  const raw = callWasm(
    "wasm_convert_draft_blocks",
    JSON.stringify({
      source,
      activeTranslation: options.activeTranslation ?? "BSB",
      today: options.today ?? "",
      hint: options.hint ?? "",
      keepProse: Boolean(options.keepProse),
      ...(options.headerSource ? { headerSource: options.headerSource } : {}),
      ...(typeof options.targetLine === "number" && options.targetLine > 0
        ? { targetLine: Math.floor(options.targetLine) }
        : {}),
      ...(options.draftText && options.draftText.trim() ? { draftText: options.draftText } : {}),
      ...(options.anchorRef && options.anchorRef.trim() ? { anchorRef: options.anchorRef.trim() } : {}),
      ...(options.evidenceRefs && options.evidenceRefs.length > 0
        ? { evidenceRefs: options.evidenceRefs }
        : {}),
      ...(options.humanAnchored ? { humanAnchored: true } : {}),
      ...(Array.isArray(options.selectedArtifacts)
        ? { selectedArtifacts: options.selectedArtifacts.map((n) => Math.floor(n)) }
        : {}),
      ...(options.dateOverride && options.dateOverride.trim()
        ? { dateOverride: options.dateOverride.trim() }
        : {}),
    }),
  );
  if (!raw) {
    return {
      source,
      preview: "",
      convertedBlocks: 0,
      convertedArtifacts: 0,
      remainingBlocks: 0,
      changed: false,
      hasElidedProse: false,
      paraphraseLinks: [],
      evidenceCandidates: [],
      focusedDraft: null,
      effectiveDate: null,
      artifacts: [],
    };
  }
  const parsed = JSON.parse(raw) as ConvertDraftResult;
  return {
    ...parsed,
    paraphraseLinks: Array.isArray(parsed.paraphraseLinks) ? parsed.paraphraseLinks : [],
    evidenceCandidates: Array.isArray(parsed.evidenceCandidates) ? parsed.evidenceCandidates : [],
    focusedDraft: parsed.focusedDraft ?? null,
    effectiveDate: parsed.effectiveDate ?? null,
    artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
  };
}

export interface ExtractSpanItem {
  readonly byteStart: number;
  readonly byteEnd: number;
  readonly text: string;
  readonly role: "commentary" | "paraphrase" | "ref_cue" | "date_meta" | "noise";
  readonly roleConf: number;
  readonly borderAfter: "none" | "clause" | "thought" | "topic";
  readonly continuesPrev: number;
  readonly xrefRel: "see" | "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts";
}

export interface ExtractSpansResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly wordCount: number;
  readonly spans: readonly ExtractSpanItem[];
}

export function loadWasmExtractPackBytes(
  packBytes: Uint8Array,
): { ok: boolean; v?: number; vocab?: number; error?: string } {
  const raw = callWasmBytes("wasm_load_extract_pack", packBytes);
  return raw
    ? (JSON.parse(raw) as { ok: boolean; v?: number; vocab?: number; error?: string })
    : { ok: false, error: "Empty response" };
}

export function extractSpansWasm(text: string): ExtractSpansResult {
  const raw = callWasm("wasm_extract_spans", text);
  return raw
    ? (JSON.parse(raw) as ExtractSpansResult)
    : { ok: false, error: "Empty response", wordCount: 0, spans: [] };
}

export function planCaptureWasm(request: Record<string, unknown>): {
  readonly ok: boolean;
  readonly upgradedCount: number;
  readonly xrefCount: number;
  readonly plan: Record<string, unknown>;
} {
  const raw = callWasm("wasm_plan_capture", JSON.stringify(request));
  return raw
    ? (JSON.parse(raw) as {
        ok: boolean;
        upgradedCount: number;
        xrefCount: number;
        plan: Record<string, unknown>;
      })
    : { ok: false, upgradedCount: 0, xrefCount: 0, plan: {} };
}

export type LeafContainerFormat = "png" | "pdf" | "epub";

export interface ContainerExtractResult {
  readonly ok: boolean;
  readonly format: LeafContainerFormat | null;
  readonly leaf: string | null;
  readonly filename: string | null;
  readonly error: string | null;
}

export interface ContainerEmbedResult {
  readonly ok: boolean;
  readonly format: LeafContainerFormat | null;
  readonly bytes: Uint8Array | null;
  readonly error: string | null;
}

function bytesToBase64(bytes: Uint8Array): string {
  const bufCtor = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (bufCtor) {
    return bufCtor.from(bytes).toString("base64");
  }
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const bufCtor = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (bufCtor) {
    const b = bufCtor.from(b64, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function extractLeafContainerWasm(bytes: Uint8Array): ContainerExtractResult {
  if (bytes.length === 0) {
    return { ok: true, format: null, leaf: null, filename: null, error: null };
  }
  const raw = callWasm(
    "wasm_extract_leaf_container",
    JSON.stringify({ bytesBase64: bytesToBase64(bytes) }),
  );
  if (!raw) {
    return { ok: false, format: null, leaf: null, filename: null, error: "Empty WASM response" };
  }
  return JSON.parse(raw) as ContainerExtractResult;
}

export function embedLeafContainerWasm(
  bytes: Uint8Array,
  leaf: string,
  filename?: string,
): ContainerEmbedResult {
  const raw = callWasm(
    "wasm_embed_leaf_container",
    JSON.stringify({
      bytesBase64: bytesToBase64(bytes),
      leaf,
      ...(filename ? { filename } : {}),
    }),
  );
  if (!raw) {
    return { ok: false, format: null, bytes: null, error: "Empty WASM response" };
  }
  const parsed = JSON.parse(raw) as {
    readonly ok: boolean;
    readonly format: LeafContainerFormat | null;
    readonly bytesBase64: string | null;
    readonly error: string | null;
  };
  return {
    ok: parsed.ok,
    format: parsed.format,
    bytes: parsed.ok && parsed.bytesBase64 ? base64ToBytes(parsed.bytesBase64) : null,
    error: parsed.error,
  };
}

export function engraveScriptureLabelWasm(payload: {
  readonly format: "svg" | "json";
  readonly source: string;
  readonly titleOverride?: string;
  readonly scopeLabel?: string;
  readonly theme?: "paper" | "ink" | "vermilion";
  readonly embed?: boolean;
}): string {
  return callWasm("wasm_engrave_scripture_label", JSON.stringify(payload));
}
