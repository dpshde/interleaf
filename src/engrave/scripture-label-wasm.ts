/**
 * Lazy-loaded zero-import WASM bridge & single-source Rust QL slicer for Interleaf's
 * Scripture Label micro-app (`src/engrave/scripture-label.wasm`).
 *
 * - Browser: fetches `/scripture-label.wasm?v=<hash>` lazily only when Scripture Label opens
 *   (zero bytes on initial Reader or `/landing` page load).
 * - Bun / Node tests: loads `src/engrave/scripture-label.wasm` directly from disk.
 * - QL subset slicing delegates 100% to Interleaf's single-source Rust WASM engine
 *   (`parseDocument`, `formatDocument`, `parseRef`, `refInScope`, `expandRefToVerses`,
 *   `applyTagRules`, `evaluateRules`, `evaluateQuery`, `liftTargetlessQuery`, `serializeDocumentWasm`).
 */

import {
  expandRefToVerses,
  parseRef,
  refInScope,
  type Translation,
} from "../core/bible";
import { formatDocument } from "../core/format";
import {
  type Artifact,
  type ChainDef,
  parseDocument,
} from "../core/parser";
import { emptyStudyProvider, type StudyProvider } from "../core/provider";
import {
  applyTagRules,
  evaluateQuery,
  evaluateRules,
  liftTargetlessQuery,
} from "../core/query";
import { serializeDocumentWasm } from "../core/wasm-bridge";

export const SCRIPTURE_LABEL_TITLE = "Scripture Label";

export type ScriptureLabelTheme = "paper" | "ink" | "vermilion";

export const SCRIPTURE_LABEL_THEMES: readonly ScriptureLabelTheme[] = [
  "paper",
  "ink",
  "vermilion",
];

const THEME_IDS: Record<ScriptureLabelTheme, number> = {
  paper: 0,
  ink: 1,
  vermilion: 2,
};

const labelWasmHash =
  typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_LABEL_WASM_HASH === "string"
    ? import.meta.env.VITE_LABEL_WASM_HASH
    : "";
const labelWasmAssetUrl = labelWasmHash
  ? `/scripture-label.wasm?v=${labelWasmHash}`
  : "/scripture-label.wasm";

export interface LabelWasmInfo {
  readonly wasmBytes: number;
  readonly importCount: number;
  readonly loadMs: number;
}

export interface ScriptureLabelFacts {
  readonly schema: string;
  readonly title: string;
  readonly scope: string | null;
  readonly by: string;
  readonly by_display: string;
  readonly v11n: string;
  readonly date_range: {
    readonly earliest: string | null;
    readonly latest: string | null;
  };
  readonly canon: {
    readonly scope: "protestant" | "ecumenical";
    readonly includes_deuterocanon: boolean;
    readonly total_books: number;
    readonly total_chapters: number;
    readonly ot_chapters: number;
    readonly nt_chapters: number;
    readonly dc_chapters: number;
  };
  readonly coverage: {
    readonly chapters_studied: number;
    readonly chapters_studied_pct: number;
    readonly chapters_read: number;
    readonly chapters_read_pct: number;
    readonly unread_chapters: number;
    readonly unstudied_chapters: number;
    readonly books_touched: number;
    readonly untouched_books: number;
  };
  readonly artifacts: {
    readonly total: number;
    readonly marks: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly direct_xrefs: number;
    readonly chain_hops: number;
    readonly reads: number;
    readonly chains: number;
    readonly rules: number;
  };
  readonly provenance: {
    readonly human: number;
    readonly human_pct: number;
    readonly source: number;
    readonly source_pct: number;
    readonly group: number;
    readonly group_pct: number;
    readonly ai: number;
    readonly tool: number;
    readonly ai_tool: number;
    readonly ai_tool_pct: number;
    readonly rule: number;
    readonly rule_pct: number;
    readonly verified: number;
    readonly proposed: number;
    readonly verified_pct: number;
  };
  readonly top_tags: ReadonlyArray<{ readonly tag: string; readonly count: number }>;
}

interface LabelWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly __wasm_call_ctors?: () => void;
  readonly blood_alloc: (len: number, align: number) => number;
  readonly blood_free: (ptr: number, len: number) => void;
  readonly engrave_label_svg: (
    srcPtr: number,
    srcLen: number,
    titlePtr: number,
    titleLen: number,
    scopePtr: number,
    scopeLen: number,
    themeId: number,
    embed: number,
    outPtr: number,
    outLen: number,
  ) => bigint;
  readonly engrave_label_json: (
    srcPtr: number,
    srcLen: number,
    titlePtr: number,
    titleLen: number,
    scopePtr: number,
    scopeLen: number,
    outPtr: number,
    outLen: number,
  ) => bigint;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const MAX_OUT_CAP = 32 * 1024 * 1024;

let loadedExports: LabelWasmExports | null = null;
let loadedInfo: LabelWasmInfo | null = null;
let initPromise: Promise<LabelWasmInfo> | null = null;

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function localLabelWasmUrl(): URL {
  const UrlCtor = globalThis.URL;
  return new UrlCtor("./scripture-label.wasm", import.meta.url);
}

async function readLabelWasmBytes(): Promise<Uint8Array> {
  if (!isBrowser()) {
    const bunGlobal = (
      globalThis as {
        Bun?: {
          file: (u: URL | string) => {
            exists?: () => Promise<boolean>;
            arrayBuffer: () => Promise<ArrayBuffer>;
          };
        };
      }
    ).Bun;
    if (bunGlobal) {
      const candidate = localLabelWasmUrl();
      let file = bunGlobal.file(candidate);
      if (typeof file.exists === "function" && !(await file.exists())) {
        const proc = (globalThis as { process?: { cwd?: () => string } }).process;
        if (typeof proc?.cwd === "function") {
          file = bunGlobal.file(`${proc.cwd()}/src/engrave/scripture-label.wasm`);
        }
      }
      return new Uint8Array(await file.arrayBuffer());
    }

    const proc = (
      globalThis as { process?: { cwd?: () => string; getBuiltinModule?: (id: string) => unknown } }
    ).process;
    const req =
      (import.meta as { require?: (id: string) => unknown }).require ??
      (globalThis as { require?: (id: string) => unknown }).require;
    const fsId = "node:" + "fs";
    const fsMod = (proc?.getBuiltinModule?.(fsId) ?? req?.(fsId)) as
      | { existsSync?: (p: URL | string) => boolean; readFileSync: (p: URL | string) => Uint8Array }
      | undefined;
    if (!fsMod) {
      throw new Error("Could not load Scripture Label WASM binary.");
    }
    const candidate = localLabelWasmUrl();
    const target: URL | string =
      fsMod.existsSync && !fsMod.existsSync(candidate) && typeof proc?.cwd === "function"
        ? `${proc.cwd()}/src/engrave/scripture-label.wasm`
        : candidate;
    return new Uint8Array(fsMod.readFileSync(target));
  }

  const res = await fetch(labelWasmAssetUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch Scripture Label WASM (HTTP ${res.status}).`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/** Lazily compiles and instantiates the zero-import Scripture Label WASM engine. */
export async function initScriptureLabelWasm(): Promise<LabelWasmInfo> {
  if (loadedExports && loadedInfo) return loadedInfo;
  if (initPromise) return initPromise;

  const task = (async (): Promise<LabelWasmInfo> => {
    const t0 = performance.now();
    const rawBytes = await readLabelWasmBytes();
    const bufferCopy = rawBytes.slice().buffer;
    const mod = await WebAssembly.compile(bufferCopy);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) {
      throw new Error(`Expected 0-import Scripture Label WASM, got ${imports.length} imports.`);
    }
    const inst = await WebAssembly.instantiate(mod, {});
    const ex = inst.exports as unknown as LabelWasmExports;
    if (
      !ex.memory ||
      typeof ex.blood_alloc !== "function" ||
      typeof ex.blood_free !== "function" ||
      typeof ex.engrave_label_svg !== "function" ||
      typeof ex.engrave_label_json !== "function"
    ) {
      throw new Error("Scripture Label WASM binary is missing required exports.");
    }
    if (typeof ex.__wasm_call_ctors === "function") {
      ex.__wasm_call_ctors();
    }
    const info: LabelWasmInfo = {
      wasmBytes: rawBytes.byteLength,
      importCount: imports.length,
      loadMs: performance.now() - t0,
    };
    loadedExports = ex;
    loadedInfo = info;
    return info;
  })();

  initPromise = task.catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

function requireExports(): LabelWasmExports {
  if (!loadedExports) {
    throw new Error("Scripture Label WASM is not initialized yet.");
  }
  return loadedExports;
}

function callWithGrowingOut(
  ex: LabelWasmExports,
  initialCap: number,
  invoke: (outPtr: number, outCap: number) => bigint,
): { readonly bytes: Uint8Array; readonly durationMs: number } {
  let outCap = Math.max(16_384, initialCap);
  while (outCap <= MAX_OUT_CAP) {
    const outPtr = ex.blood_alloc(outCap, 8);
    if (outPtr === 0) {
      throw new Error("Scripture Label WASM output allocation failed.");
    }
    try {
      const t0 = performance.now();
      const rcBig = invoke(outPtr, outCap);
      const durationMs = performance.now() - t0;
      const rc = Number(rcBig);
      if (rc === -2) {
        outCap *= 2;
        continue;
      }
      if (rc < 0) {
        throw new Error(`Scripture Label WASM returned error code ${rc}.`);
      }
      // Always re-read ex.memory.buffer after WASM calls in case linear memory grew.
      const copy = new Uint8Array(ex.memory.buffer.slice(outPtr, outPtr + rc));
      return { bytes: copy, durationMs };
    } finally {
      ex.blood_free(outPtr, outCap);
    }
  }
  throw new Error("Scripture Label output exceeded 32 MB safety limit.");
}

function withThreeInputSlices<T>(
  ex: LabelWasmExports,
  srcBytes: Uint8Array,
  titleBytes: Uint8Array,
  scopeBytes: Uint8Array,
  fn: (
    srcPtr: number,
    srcLen: number,
    titlePtr: number,
    titleLen: number,
    scopePtr: number,
    scopeLen: number,
  ) => T,
): T {
  const srcAllocLen = Math.max(1, srcBytes.byteLength);
  const titleAllocLen = Math.max(1, titleBytes.byteLength);
  const scopeAllocLen = Math.max(1, scopeBytes.byteLength);

  const srcPtr = ex.blood_alloc(srcAllocLen, 8);
  const titlePtr = srcPtr !== 0 ? ex.blood_alloc(titleAllocLen, 8) : 0;
  const scopePtr = titlePtr !== 0 ? ex.blood_alloc(scopeAllocLen, 8) : 0;
  if (srcPtr === 0 || titlePtr === 0 || scopePtr === 0) {
    if (scopePtr !== 0) ex.blood_free(scopePtr, scopeAllocLen);
    if (titlePtr !== 0) ex.blood_free(titlePtr, titleAllocLen);
    if (srcPtr !== 0) ex.blood_free(srcPtr, srcAllocLen);
    throw new Error("Scripture Label WASM input allocation failed.");
  }

  try {
    // Re-read ex.memory.buffer after all three allocations before copying bytes.
    const mem = ex.memory.buffer;
    if (srcBytes.byteLength > 0) {
      new Uint8Array(mem, srcPtr, srcBytes.byteLength).set(srcBytes);
    }
    if (titleBytes.byteLength > 0) {
      new Uint8Array(mem, titlePtr, titleBytes.byteLength).set(titleBytes);
    }
    if (scopeBytes.byteLength > 0) {
      new Uint8Array(mem, scopePtr, scopeBytes.byteLength).set(scopeBytes);
    }
    return fn(
      srcPtr,
      srcBytes.byteLength,
      titlePtr,
      titleBytes.byteLength,
      scopePtr,
      scopeBytes.byteLength,
    );
  } finally {
    ex.blood_free(scopePtr, scopeAllocLen);
    ex.blood_free(titlePtr, titleAllocLen);
    ex.blood_free(srcPtr, srcAllocLen);
  }
}

function parseSvgDimensions(svg: string): { readonly width: number; readonly height: number } {
  const vb = /viewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/.exec(svg);
  if (vb) {
    const w = Math.round(Number(vb[1]));
    const h = Math.round(Number(vb[2]));
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return { width: 500, height: 700 };
}

export interface EngraveLabelSvgResult {
  readonly svg: string;
  readonly svgBytes: number;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
}

export function engraveScriptureLabelSvg(opts: {
  readonly source: string;
  readonly titleOverride: string;
  readonly scopeLabel: string;
  readonly theme: ScriptureLabelTheme;
  readonly embed: boolean;
}): EngraveLabelSvgResult {
  const ex = requireExports();
  const srcBytes = enc.encode(opts.source);
  const titleBytes = enc.encode(opts.titleOverride.trim());
  const scopeBytes = enc.encode(opts.scopeLabel.trim());
  const themeId = THEME_IDS[opts.theme];
  const embedFlag = opts.embed ? 1 : 0;
  const initialCap = Math.max(65_536, (opts.embed ? srcBytes.byteLength * 3 : 0) + 49_152);

  return withThreeInputSlices(
    ex,
    srcBytes,
    titleBytes,
    scopeBytes,
    (srcPtr, srcLen, titlePtr, titleLen, scopePtr, scopeLen) => {
      const { bytes, durationMs } = callWithGrowingOut(ex, initialCap, (outPtr, outCap) =>
        ex.engrave_label_svg(
          srcPtr,
          srcLen,
          titlePtr,
          titleLen,
          scopePtr,
          scopeLen,
          themeId,
          embedFlag,
          outPtr,
          outCap,
        ),
      );
      const svg = dec.decode(bytes);
      const { width, height } = parseSvgDimensions(svg);
      return {
        svg,
        svgBytes: bytes.byteLength,
        width,
        height,
        durationMs,
      };
    },
  );
}

export interface EngraveLabelJsonResult {
  readonly facts: ScriptureLabelFacts;
  readonly durationMs: number;
}

export function engraveScriptureLabelJson(opts: {
  readonly source: string;
  readonly titleOverride: string;
  readonly scopeLabel: string;
}): EngraveLabelJsonResult {
  const ex = requireExports();
  const srcBytes = enc.encode(opts.source);
  const titleBytes = enc.encode(opts.titleOverride.trim());
  const scopeBytes = enc.encode(opts.scopeLabel.trim());

  return withThreeInputSlices(
    ex,
    srcBytes,
    titleBytes,
    scopeBytes,
    (srcPtr, srcLen, titlePtr, titleLen, scopePtr, scopeLen) => {
      const { bytes, durationMs } = callWithGrowingOut(ex, 32_768, (outPtr, outCap) =>
        ex.engrave_label_json(
          srcPtr,
          srcLen,
          titlePtr,
          titleLen,
          scopePtr,
          scopeLen,
          outPtr,
          outCap,
        ),
      );
      const facts = JSON.parse(dec.decode(bytes)) as ScriptureLabelFacts;
      return { facts, durationMs };
    },
  );
}

// ---------------------------------------------------------------------------
// Single-Source Rust QL Subset Slicer (zero duplicated parser/canon/QL logic)
// ---------------------------------------------------------------------------

export interface NutritionSliceResult {
  readonly ok: boolean;
  readonly slicedLeaf: string;
  readonly scopeLabel: string;
  readonly matchedArtifacts: number;
  readonly matchedChains: number;
  readonly error: string | null;
}

function refsOverlapMatched(
  ref: string,
  target: "verses" | "chapters",
  matchedSet: ReadonlySet<string>,
  matchedScopes: readonly string[],
): boolean {
  if (matchedSet.has(ref)) return true;
  const parsed = parseRef(ref);
  if (target === "verses") {
    if (!parsed?.verseStart) return false;
    for (const v of matchedScopes) {
      if (refInScope(v, ref)) return true;
    }
    const expanded = expandRefToVerses(ref);
    if (expanded.length > 0 && expanded.length <= 200) {
      for (const v of expanded) {
        if (matchedSet.has(v)) return true;
      }
    }
    return false;
  }
  if (!parsed?.chapter) return false;
  for (const ch of matchedScopes) {
    if (refInScope(ref, ch)) return true;
  }
  return false;
}

function emitSlicedLeaf(
  doc: ReturnType<typeof parseDocument>,
  artifacts: readonly Artifact[],
  chains: readonly ChainDef[],
): string {
  const cleanArtifacts = artifacts.filter((a) => !(a.kind === "xref" && a.id.startsWith("chain:")));
  const serialized = serializeDocumentWasm({
    header: {
      title: doc.header.title,
      v11n: doc.header.v11n || "eng",
      by: doc.header.by ?? "human:reader",
      date: doc.header.date,
    },
    artifacts: cleanArtifacts,
    chains,
    rules: [],
  });
  return formatDocument(serialized);
}

/**
 * Slices a `.leaf` document by an optional Part II QL query (or direct BCV ref / `#tag` /
 * Strong's code) using Interleaf's single-source Rust engine.
 *
 * - Empty query: returns the full source untouched (`scopeLabel: ""`).
 * - Invalid QL: returns `{ ok: false, error }` with the exact Rust validation error.
 * - Valid 0-match QL: returns `{ ok: true }` with a header-only `.leaf` (never leaks
 *   filtered-out private notes when `embed` is enabled).
 */
export function sliceLeafForScriptureLabel(
  source: string,
  rawQuery: string,
  translation: Translation = "BSB",
  provider: StudyProvider = emptyStudyProvider,
): NutritionSliceResult {
  const q = rawQuery.trim();
  if (!q) {
    return {
      ok: true,
      slicedLeaf: source,
      scopeLabel: "",
      matchedArtifacts: -1,
      matchedChains: -1,
      error: null,
    };
  }

  const doc = parseDocument(source);

  // 1. Direct canonical Bible reference shortcut (e.g. `ROM.8`, `Romans 8`, `Psalms`)
  const directRef = parseRef(q);
  if (directRef) {
    const scope = directRef.canonical;
    const matchedArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      const anchor = a.kind === "xref" ? a.from : a.ref;
      return refInScope(anchor, scope) || refInScope(scope, anchor);
    });
    const matchedChains = doc.chains.filter((c) =>
      c.refs.some((r) => refInScope(r, scope) || refInScope(scope, r)),
    );
    return {
      ok: true,
      slicedLeaf: emitSlicedLeaf(doc, matchedArtifacts, matchedChains),
      scopeLabel: q,
      matchedArtifacts: matchedArtifacts.length,
      matchedChains: matchedChains.length,
      error: null,
    };
  }

  // 2. Strict QL resolution (never silently downgrade invalid QL to plain text search)
  let resolvedQuery: string;
  if (/^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\b/i.test(q)) {
    resolvedQuery = q;
  } else if (/^#[A-Za-z][A-Za-z0-9_-]*$/.test(q)) {
    resolvedQuery = `artifacts where tag = ${q}`;
  } else if (/^[GH]\d{1,5}$/i.test(q)) {
    resolvedQuery = `verses where strongs = ${q.toUpperCase()}`;
  } else {
    const lifted = liftTargetlessQuery(q);
    resolvedQuery = lifted ?? `artifacts where ${q}`;
  }

  const taggedDoc = applyTagRules(doc, translation, provider);
  const computedMarks = evaluateRules(taggedDoc, translation, provider);
  const res = evaluateQuery(resolvedQuery, taggedDoc, computedMarks, translation, provider);
  if (!res.ok) {
    return {
      ok: false,
      slicedLeaf: "",
      scopeLabel: q,
      matchedArtifacts: 0,
      matchedChains: 0,
      error: res.error ?? "Invalid QL query.",
    };
  }

  let matchedArtifacts: Artifact[] = [];
  let matchedChains: ChainDef[] = [];

  if (res.target === "chains") {
    const chainNames = new Set(res.items.map((it) => it.title));
    const chainLines = new Set(
      res.items.map((it) => it.sourceLine).filter((n): n is number => typeof n === "number"),
    );
    matchedChains = doc.chains.filter((c) => chainLines.has(c.line) || chainNames.has(c.name));
  } else if (res.target === "verses" || res.target === "chapters") {
    const matchedSet = new Set<string>();
    const matchedScopes: string[] = [];
    for (const it of res.items) {
      matchedSet.add(it.ref);
      matchedScopes.push(it.ref);
    }
    const targetKind = res.target;
    matchedArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      const anchor = a.kind === "xref" ? a.from : a.ref;
      return refsOverlapMatched(anchor, targetKind, matchedSet, matchedScopes);
    });
    matchedChains = doc.chains.filter((c) =>
      c.refs.some((r) => refsOverlapMatched(r, targetKind, matchedSet, matchedScopes)),
    );
  } else {
    // artifacts | marks | notes | xrefs | reads
    const matchedIds = new Set<string>();
    const matchedLines = new Set<number>();
    const matchedChainLines = new Set<number>();
    const matchedChainNames = new Set<string>();
    for (const it of res.items) {
      if (it.kind === "chain") {
        matchedChainNames.add(it.title);
        if (typeof it.sourceLine === "number") matchedChainLines.add(it.sourceLine);
      } else {
        matchedIds.add(it.id);
        if (typeof it.sourceLine === "number") matchedLines.add(it.sourceLine);
      }
    }
    matchedArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      return matchedIds.has(a.id) || matchedLines.has(a.line);
    });
    if (matchedChainLines.size > 0 || matchedChainNames.size > 0) {
      matchedChains = doc.chains.filter(
        (c) => matchedChainLines.has(c.line) || matchedChainNames.has(c.name),
      );
    }
  }

  return {
    ok: true,
    slicedLeaf: emitSlicedLeaf(doc, matchedArtifacts, matchedChains),
    scopeLabel: q,
    matchedArtifacts: matchedArtifacts.length,
    matchedChains: matchedChains.length,
    error: null,
  };
}
