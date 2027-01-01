/**
 * Single-source Rust WASM bridge & QL slicer for Interleaf's Scripture Label micro-app.
 *
 * Delegates both QL subset slicing AND Scripture Label Facts/SVG engraving 100% to
 * Interleaf's single-source Rust core (`interleaf_wasm.wasm`, lazily upgraded on demand
 * via `initFullInterleafWasm()` — zero separate second WASM binary and zero bytes on
 * initial Reader or `/landing` page load).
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
import {
  engraveScriptureLabelWasm,
  initFullInterleafWasm,
  serializeDocumentWasm,
} from "../core/wasm-bridge";

export const SCRIPTURE_LABEL_TITLE = "Scripture Label";

export type ScriptureLabelTheme = "paper" | "ink" | "vermilion";

export const SCRIPTURE_LABEL_THEMES: readonly ScriptureLabelTheme[] = [
  "paper",
  "ink",
  "vermilion",
];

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

let loadedInfo: LabelWasmInfo | null = null;
let initPromise: Promise<LabelWasmInfo> | null = null;

/** Ensures the single-source Tier-2 Rust WASM engine (`interleaf_wasm.wasm`) is loaded. */
export async function initScriptureLabelWasm(): Promise<LabelWasmInfo> {
  if (loadedInfo) return loadedInfo;
  if (initPromise) return initPromise;

  const task = (async (): Promise<LabelWasmInfo> => {
    const t0 = performance.now();
    const wasmInfo = await initFullInterleafWasm();
    if (wasmInfo.importCount !== 0) {
      throw new Error(`Expected 0-import Interleaf WASM, got ${wasmInfo.importCount} imports.`);
    }
    const info: LabelWasmInfo = {
      wasmBytes: wasmInfo.wasmBytes,
      importCount: wasmInfo.importCount,
      loadMs: performance.now() - t0,
    };
    loadedInfo = info;
    return info;
  })();

  initPromise = task.catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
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
  const t0 = performance.now();
  const raw = engraveScriptureLabelWasm({
    format: "svg",
    source: opts.source,
    titleOverride: opts.titleOverride.trim(),
    scopeLabel: opts.scopeLabel.trim(),
    theme: opts.theme,
    embed: opts.embed,
  });
  const durationMs = performance.now() - t0;
  const parsed = raw
    ? (JSON.parse(raw) as {
        readonly ok?: boolean;
        readonly svg?: string;
        readonly svgBytes?: number;
        readonly width?: number;
        readonly height?: number;
        readonly error?: string;
      })
    : null;
  if (!parsed?.ok || typeof parsed.svg !== "string") {
    throw new Error(parsed?.error ?? "Could not engrave Scripture Label SVG.");
  }
  return {
    svg: parsed.svg,
    svgBytes: parsed.svgBytes ?? parsed.svg.length,
    width: parsed.width ?? 500,
    height: parsed.height ?? 700,
    durationMs,
  };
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
  const t0 = performance.now();
  const raw = engraveScriptureLabelWasm({
    format: "json",
    source: opts.source,
    titleOverride: opts.titleOverride.trim(),
    scopeLabel: opts.scopeLabel.trim(),
  });
  const durationMs = performance.now() - t0;
  const facts = JSON.parse(raw) as ScriptureLabelFacts;
  return { facts, durationMs };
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
