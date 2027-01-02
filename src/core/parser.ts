import { type Versification } from "./bible";
import { callWasm, isWasmReady } from "./wasm-bridge";

export type ActorKind = "human" | "source" | "ai" | "group" | "rule" | "tool";
export type BlameStatus = "verified" | "proposed";
export type MarkStyle = "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline" | "none";
export type XrefRel = "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";

export const MARK_STYLES: readonly MarkStyle[] = [
  "gold",
  "blue",
  "green",
  "pink",
  "purple",
  "orange",
  "underline",
];

export const XREF_RELS: readonly XrefRel[] = [
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
  "see",
];

export interface Blame {
  readonly by: string;
  readonly actorKind: ActorKind;
  readonly actorId: string;
  readonly via?: string | null;
  readonly status: BlameStatus;
  readonly verifiedBy: string | null;
  readonly verifiedDate: string | null;
  readonly date: string | null;
  readonly extraMeta?: readonly string[];
}

export interface MarkArtifact {
  readonly kind: "mark";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly style: MarkStyle;
  readonly quote: string | null;
  readonly tr: string | null;
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
  readonly ruleName?: string;
  readonly matchedStrongs?: readonly string[];
}

export interface XrefArtifact {
  readonly kind: "xref";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly from: string;
  readonly to: string;
  readonly bidirectional: boolean;
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface NoteArtifact {
  readonly kind: "note";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly text: string;
  readonly outlineLines?: readonly string[];
  readonly inlineRefs: readonly string[];
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface ReadArtifact {
  readonly kind: "read";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly date: string;
  readonly plan: string | null;
  readonly tr: string | null;
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export type Artifact = MarkArtifact | XrefArtifact | NoteArtifact | ReadArtifact;

export interface ChainDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly refs: readonly string[];
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface RuleDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly whereExpr: string;
  readonly style: MarkStyle | null;
  readonly tags: readonly string[];
  readonly applyTags: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface DraftDef {
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ownerRef: string | null;
  readonly hint: string | null;
  readonly text: string;
  readonly inlineRefs: readonly string[];
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface Diagnostic {
  readonly line: number;
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  readonly sourceFile?: string;
  readonly fixLabel?: string;
  readonly fixKind?: "add-header-by" | "strip-status" | "strip-translation" | "normalize-ref" | "use-v11n-eng";
}

export interface DocHeader {
  readonly title: string | null;
  readonly v11n: Versification;
  readonly by: string | null;
  readonly date: string | null;
}

export interface ParsedDocument {
  readonly header: DocHeader;
  readonly artifacts: readonly Artifact[];
  readonly chains: readonly ChainDef[];
  readonly rules: readonly RuleDef[];
  readonly drafts: readonly DraftDef[];
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Attaches optional 1-click UI repair metadata to diagnostics returned by
 * the single-source-of-truth Rust WASM parser (`crates/interleaf-core`).
 */
export function enrichDiagnostics(raw: readonly Diagnostic[]): readonly Diagnostic[] {
  return raw.map((d) => {
    if (d.code === "E001") {
      return { ...d, fixLabel: "Add 'by human:reader'", fixKind: "add-header-by" as const };
    }
    if (d.code === "E003") {
      return { ...d, fixLabel: "Remove illegal status", fixKind: "strip-status" as const };
    }
    if (d.code === "E007") {
      return { ...d, fixLabel: "Use v11n eng", fixKind: "use-v11n-eng" as const };
    }
    if (d.code === "W005") {
      return { ...d, fixLabel: "Remove redundant status", fixKind: "strip-status" as const };
    }
    if (d.code === "W002") {
      return { ...d, fixLabel: "Remove file-level translation", fixKind: "strip-translation" as const };
    }
    if (d.code === "W003") {
      return { ...d, fixLabel: "Normalize reference", fixKind: "normalize-ref" as const };
    }
    return d;
  });
}

// Small LRU cache so repeated renders of unchanged `.leaf` source are O(1)
const parseCache = new Map<string, ParsedDocument>();
const MAX_PARSE_CACHE = 8;

/**
 * Parses a `.leaf` document via the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core`). Zero duplicate parser logic in TypeScript.
 */
export function parseDocument(source: string): ParsedDocument {
  const cached = parseCache.get(source);
  if (cached) return cached;

  const json = callWasm("wasm_parse_document", source);
  const raw = JSON.parse(json) as ParsedDocument;
  const doc: ParsedDocument = {
    ...raw,
    drafts: Array.isArray(raw.drafts) ? raw.drafts : [],
    diagnostics: enrichDiagnostics(raw.diagnostics),
  };

  if (parseCache.size >= MAX_PARSE_CACHE) {
    const firstKey = parseCache.keys().next().value;
    if (firstKey !== undefined) parseCache.delete(firstKey);
  }
  parseCache.set(source, doc);
  return doc;
}

// ---------------------------------------------------------------------------
// True 2-Way GUI ↔ Source Mutations (delegated to Rust `interleaf-core::mutations`)
// ---------------------------------------------------------------------------

export function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function callMutation(payload: Record<string, unknown>): string {
  return callWasm("wasm_apply_mutation", JSON.stringify(payload));
}

export function insertIntoRefBlock(source: string, ref: string, stmt: string): string {
  return callMutation({ op: "insertIntoRefBlock", source, ref, stmt });
}

export function stageDraftInSource(
  source: string,
  text: string,
  options: {
    readonly tags?: readonly string[];
    readonly hint?: string;
    readonly actor?: string;
    readonly date?: string;
  } = {},
): string {
  return callMutation({
    op: "stageDraft",
    source,
    text,
    ...(options.tags && options.tags.length > 0 ? { tags: options.tags } : {}),
    ...(options.hint ? { hint: options.hint } : {}),
    ...(options.actor ? { actor: options.actor } : {}),
    ...(options.date ? { date: options.date } : {}),
  });
}

export function stampStatementLineDateInSource(
  source: string,
  lineNum: number,
  date = todayIsoDate(),
): string {
  return callMutation({ op: "stampStatementLineDate", source, lineNum, date });
}

export type BatchLineAction = "addTag" | "removeTag" | "addMark" | "addXref" | "stampDate";

export function batchApplyLinesInSource(
  source: string,
  lines: readonly number[],
  action: BatchLineAction,
  value: string,
  actor = "human:reader",
  date: string | null = todayIsoDate(),
): string {
  return callMutation({ op: "batchApplyLines", source, lines, action, value, actor, date });
}

export function applyGuiMarkToSource(
  source: string,
  ref: string,
  style: MarkStyle,
  actor = "human:reader",
  date: string | null = todayIsoDate(),
): string {
  return callMutation({ op: "applyGuiMark", source, ref, style, actor, date });
}

export function applyInlineInputInSource(
  source: string,
  ref: string,
  input: string,
  actor = "human:reader",
  date: string | null = todayIsoDate(),
): string {
  return callMutation({ op: "applyInlineInput", source, ref, input, actor, date });
}

export type XrefDirection = "in" | "out" | "bidir";

export function setGuiXrefDirectionInSource(
  source: string,
  anchorRef: string,
  targetRef: string,
  direction: XrefDirection,
  actor = "human:reader",
  date: string | null = todayIsoDate(),
): string {
  return callMutation({
    op: "setGuiXrefDirection",
    source,
    anchorRef,
    targetRef,
    direction,
    actor,
    date,
  });
}

export function applyGuiPhraseMarkToSource(
  source: string,
  ref: string,
  style: MarkStyle,
  phrase: string,
  actor = "human:reader",
  tr?: string | null,
  date: string | null = todayIsoDate(),
): string {
  return callMutation({ op: "applyGuiPhraseMark", source, ref, style, phrase, actor, tr: tr ?? null, date });
}

export function updateNoteLinesInSource(
  source: string,
  startLine: number,
  endLine: number,
  nextText: string,
): string {
  return callMutation({ op: "updateNoteLines", source, startLine, endLine, nextText });
}

export interface SendArtifactParams {
  readonly kind: "note" | "xref" | "mark" | "rule";
  readonly ref: string;
  readonly text?: string;
  readonly ruleName?: string;
  readonly whereExpr?: string;
  readonly applyTags?: readonly string[];
  readonly to?: string;
  readonly bidirectional?: boolean;
  readonly rel?: string;
  readonly style?: string;
  readonly quote?: string;
  readonly tr?: string;
  readonly tags?: readonly string[];
  readonly by?: string;
  readonly date?: string | null;
  readonly verifiedBy?: string | null;
  readonly verifiedDate?: string | null;
  readonly originFile?: string | null;
}

export function sendArtifactToLeaf(
  targetSource: string,
  params: SendArtifactParams,
): { readonly source: string; readonly added: boolean } {
  const json = callMutation({
    op: "sendArtifactToLeaf",
    source: targetSource,
    kind: params.kind,
    ref: params.ref,
    text: params.text ?? null,
    ruleName: params.ruleName ?? null,
    whereExpr: params.whereExpr ?? null,
    applyTags: params.applyTags ? [...params.applyTags] : [],
    to: params.to ?? null,
    bidirectional: Boolean(params.bidirectional),
    rel: params.rel ?? null,
    style: params.style ?? null,
    quote: params.quote ?? null,
    tr: params.tr ?? null,
    tags: params.tags ? [...params.tags] : [],
    by: params.by ?? null,
    date: params.date ?? null,
    verifiedBy: params.verifiedBy ?? null,
    verifiedDate: params.verifiedDate ?? null,
    originFile: params.originFile ?? null,
  });
  if (!json) return { source: targetSource, added: false };
  try {
    return JSON.parse(json) as { readonly source: string; readonly added: boolean };
  } catch {
    return { source: targetSource, added: false };
  }
}

export function sliceSelectedArtifacts(
  source: string,
  lines: readonly number[],
  extraTags: readonly string[] = [],
): string {
  if (lines.length === 0) return "";
  return callMutation({
    op: "sliceSelectedArtifacts",
    source,
    lines: [...lines],
    extraTags: [...extraTags],
  });
}

export function sanitizeAuthorSlug(raw: string): string {
  return callMutation({ op: "sanitizeAuthorSlug", raw });
}

export function formatActor(actor: string): string {
  return callMutation({ op: "formatActor", actor });
}

export function updateHumanHeaderActor(source: string, actor: string): string {
  return callMutation({ op: "updateHumanHeaderActor", source, actor });
}

export function updateDocumentTitle(source: string, title: string): string {
  return callMutation({ op: "updateDocumentTitle", source, title });
}

export function deleteLinesFromSource(source: string, startLine: number, endLine = startLine): string {
  return callMutation({ op: "deleteLines", source, startLine, endLine });
}

export function appendRefToChainInSource(
  source: string,
  chainName: string,
  ref: string,
  actor = "human:reader",
): string {
  return callMutation({ op: "appendRefToChain", source, chainName, ref, actor });
}

export function applyGuiReadToSource(
  source: string,
  ref: string,
  date = todayIsoDate(),
  plan?: string | null,
  actor = "human:reader",
): string {
  return callMutation({ op: "applyGuiRead", source, ref, date, plan: plan ?? null, actor });
}

export interface TouchEvent {
  readonly date: string;
  readonly kind: "read" | "mark" | "note" | "xref" | "verified";
  readonly plan?: string | null;
}

export function passageTouchHistory(doc: ParsedDocument, ref: string): readonly TouchEvent[] {
  const json = callMutation({ op: "passageTouchHistory", doc, ref });
  return json ? (JSON.parse(json) as TouchEvent[]) : [];
}

export function verifyLineInSource(
  source: string,
  lineNum: number,
  verifier = "human:reader",
  date = todayIsoDate(),
): string {
  return callMutation({ op: "verifyLine", source, lineNum, verifier, date });
}

export function applyRuleToSource(
  source: string,
  ruleName: string,
  whereExpr: string,
  style: MarkStyle,
  actor = "human:reader",
  tags: readonly string[] = [],
): string {
  return callMutation({ op: "applyRule", source, ruleName, whereExpr, style, actor, tags });
}

export function extractAllTags(
  doc: ParsedDocument,
  computedMarks: readonly MarkArtifact[],
): readonly { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of [...doc.artifacts, ...computedMarks]) {
    if (a.kind === "mark" || a.kind === "note") {
      for (const t of a.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  for (const d of doc.drafts ?? []) {
    for (const t of d.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function chainsContainingVerse(
  doc: ParsedDocument,
  verseRef: string,
): readonly { readonly name: string; readonly prev: string | null; readonly next: string | null }[] {
  const json = callMutation({ op: "chainsContainingVerse", doc, ref: verseRef });
  return json ? (JSON.parse(json) as { name: string; prev: string | null; next: string | null }[]) : [];
}

export interface ChapterScriptSlice {
  readonly text: string;
  /** Maps 1-based line numbers in `text` back to 1-based line numbers in the full source. */
  readonly lineMap: readonly (number | null)[];
  readonly blockCount: number;
}

const LARGE_INDEX_THRESHOLD = 200_000;
const indexedLayerKeys = new Map<string, string>();
const MAX_INDEXED_LAYER_KEYS = 4;

function layerFingerprintKey(source: string): string {
  const len = source.length;
  const mid = len >> 1;
  let h = 2166136261 >>> 0;
  const sample = (start: number, count: number) => {
    const end = Math.min(len, start + count);
    for (let i = start; i < end; i++) {
      h ^= source.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  sample(0, 128);
  sample(mid, 128);
  sample(Math.max(0, len - 128), 128);
  return `L:${len}:${h.toString(36)}`;
}

function ensureLayerIndexed(source: string): string | null {
  if (source.length <= LARGE_INDEX_THRESHOLD) return null;
  const existing = indexedLayerKeys.get(source);
  if (existing) {
    // Verify WASM still holds this key (e.g. if evicted by >4 layers); O(1) micro-check
    if (callWasm("wasm_query_layer", JSON.stringify({ op: "hasLayer", layerKey: existing })) === "1") {
      return existing;
    }
    indexedLayerKeys.delete(source);
  }
  const key = layerFingerprintKey(source);
  if (callWasm("wasm_query_layer", JSON.stringify({ op: "hasLayer", layerKey: key })) !== "1") {
    callWasm("wasm_register_layer", `${key}\n${source}`);
  }
  if (indexedLayerKeys.size >= MAX_INDEXED_LAYER_KEYS) {
    const oldest = indexedLayerKeys.keys().next().value;
    if (oldest !== undefined) indexedLayerKeys.delete(oldest);
  }
  indexedLayerKeys.set(source, key);
  return key;
}

export function extractChapterScript(source: string, chapterRef: string): ChapterScriptSlice {
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm("wasm_query_layer", JSON.stringify({ op: "extractScoped", layerKey: lk, scopeKind: "chapter", scopeRef: chapterRef }))
    : callMutation({ op: "extractScopedScript", source, scopeKind: "chapter", scopeRef: chapterRef });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function extractBookScript(source: string, bookOrChapterRef: string): ChapterScriptSlice {
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm("wasm_query_layer", JSON.stringify({ op: "extractScoped", layerKey: lk, scopeKind: "book", scopeRef: bookOrChapterRef }))
    : callMutation({ op: "extractScopedScript", source, scopeKind: "book", scopeRef: bookOrChapterRef });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function extractRefScript(source: string, canonicalRef: string): ChapterScriptSlice {
  if (!canonicalRef.trim()) return { text: "", lineMap: [], blockCount: 0 };
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm("wasm_query_layer", JSON.stringify({ op: "extractScoped", layerKey: lk, scopeKind: "ref", scopeRef: canonicalRef }))
    : callMutation({ op: "extractScopedScript", source, scopeKind: "ref", scopeRef: canonicalRef });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export interface LayerScopeBookInfo {
  readonly code: string;
  readonly blocks: number;
  readonly chapters: readonly number[];
}

export interface LayerScopeIndex {
  readonly totalBlocks: number;
  readonly extraCount: number;
  readonly books: readonly LayerScopeBookInfo[];
}

/**
 * Zero-copy fast Rust scan returning all canonical books and chapters present in `source`
 * (O(N) byte scan once per large layer, cached in Rust `LayerIndexStore`).
 */
export function getLayerScopeIndex(source: string): LayerScopeIndex {
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm("wasm_query_layer", JSON.stringify({ op: "scopeIndex", layerKey: lk }))
    : callMutation({ op: "layerScopeIndex", source });
  if (!json) return { totalBlocks: 0, extraCount: 0, books: [] };
  try {
    return JSON.parse(json) as LayerScopeIndex;
  } catch {
    return { totalBlocks: 0, extraCount: 0, books: [] };
  }
}

/**
 * Extracts a standalone `.leaf` slice (with header `title`/`v11n`/`by` and chains/rules)
 * for a single book or chapter via Rust `LayerIndexStore`, avoiding full-file parsing on
 * 40+ MB commentary layers.
 */
export function extractScopedLeafDocument(
  source: string,
  scopeKind: "book" | "chapter",
  scopeRef: string,
  includeChainsAndRules = true,
): string {
  if (!scopeRef.trim()) return "";
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm(
        "wasm_query_layer",
        JSON.stringify({
          op: "extractScoped",
          layerKey: lk,
          scopeKind,
          scopeRef,
          includeHeader: true,
          includeChainsAndRules,
        }),
      )
    : callMutation({
        op: "extractScopedScript",
        source,
        scopeKind,
        scopeRef,
        includeHeader: true,
        includeChainsAndRules,
      });
  return json ? ((JSON.parse(json) as ChapterScriptSlice).text ?? "") : "";
}

/**
 * Zero-copy fast Rust extraction of a large read-only `.leaf` layer down to ONLY the
 * currently visible chapters (preserving header `by`/`v11n` plus book intros, chains, and rules).
 */
export function extractChaptersForWorkspace(source: string, chapters: readonly string[]): string {
  if (chapters.length === 0) return "";
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm(
        "wasm_query_layer",
        JSON.stringify({
          op: "extractScoped",
          layerKey: lk,
          scopeKind: "chapters",
          scopeRef: chapters.join(","),
          includeHeader: true,
          includeChainsAndRules: true,
        }),
      )
    : callMutation({
        op: "extractScopedScript",
        source,
        scopeKind: "chapters",
        scopeRef: chapters.join(","),
        includeHeader: true,
        includeChainsAndRules: true,
      });
  return json ? ((JSON.parse(json) as ChapterScriptSlice).text ?? "") : "";
}

/**
 * Zero-copy fast Rust scan returning the first valid chapter (`BOOK.CH`) in `source` when
 * `currentBook` has no entries in `source`, or `null` when `currentBook` already has content.
 */
export function firstChapterInSource(source: string, currentBook: string): string | null {
  const lk = ensureLayerIndexed(source);
  const res = (
    lk
      ? callWasm("wasm_query_layer", JSON.stringify({ op: "firstChapter", layerKey: lk, currentBook }))
      : callMutation({ op: "firstChapterInSource", source, currentBook })
  ).trim();
  return res.length > 0 ? res : null;
}

export function composeActiveRawScript(
  files: ReadonlyArray<{ readonly name: string; readonly source: string }>,
  scopeKind: "all" | "chapter" | "book" | "query" | "ref",
  scopeRef: string,
  activeTranslation: "BSB" | "KJV" = "BSB",
  order: "recent" | "canonical" | "chronological" = "recent",
): ChapterScriptSlice {
  if (files.length === 1 && scopeKind === "all" && files[0].source.length > LARGE_INDEX_THRESHOLD) {
    const lk = ensureLayerIndexed(files[0].source);
    const bc = lk
      ? Number(callWasm("wasm_query_layer", JSON.stringify({ op: "blockCount", layerKey: lk })) || "0")
      : 0;
    return { text: files[0].source, lineMap: [], blockCount: Number.isFinite(bc) ? bc : 0 };
  }
  const hasLarge = files.some((f) => f.source.length > LARGE_INDEX_THRESHOLD);
  if (hasLarge) {
    const mapped = files.map((f) => {
      const lk = ensureLayerIndexed(f.source);
      return lk ? { name: f.name, layerKey: lk } : { name: f.name, source: f.source };
    });
    const json = callWasm(
      "wasm_query_layer",
      JSON.stringify({
        op: "composeActiveRaw",
        files: mapped,
        scopeKind,
        scopeRef,
        activeTranslation,
        order,
      }),
    );
    return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
  }
  const json = callMutation({
    op: "composeActiveRawScript",
    source: "",
    files,
    scopeKind,
    scopeRef,
    activeTranslation,
    order,
  });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function spliceChapterScript(
  fullSource: string,
  chapterRef: string,
  editedChapterText: string,
): string {
  return callMutation({
    op: "spliceScopedScript",
    source: fullSource,
    scopeKind: "chapter",
    scopeRef: chapterRef,
    editedText: editedChapterText,
  });
}

export function spliceBookScript(
  fullSource: string,
  bookOrChapterRef: string,
  editedBookText: string,
): string {
  return callMutation({
    op: "spliceScopedScript",
    source: fullSource,
    scopeKind: "book",
    scopeRef: bookOrChapterRef,
    editedText: editedBookText,
  });
}

export function spliceRefScript(
  fullSource: string,
  canonicalRef: string,
  editedRefText: string,
): string {
  if (!canonicalRef.trim()) return fullSource;
  return callMutation({
    op: "spliceScopedScript",
    source: fullSource,
    scopeKind: "ref",
    scopeRef: canonicalRef,
    editedText: editedRefText,
  });
}

export function extractQueryScript(
  source: string,
  query: string,
  activeTranslation: "BSB" | "KJV" = "BSB",
): ChapterScriptSlice {
  const json = callMutation({
    op: "extractScopedScript",
    source,
    scopeKind: "query",
    scopeRef: query,
    activeTranslation,
  });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function spliceQueryScript(
  fullSource: string,
  query: string,
  editedQueryText: string,
  activeTranslation: "BSB" | "KJV" = "BSB",
): string {
  return callMutation({
    op: "spliceScopedScript",
    source: fullSource,
    scopeKind: "query",
    scopeRef: query,
    editedText: editedQueryText,
    activeTranslation,
  });
}

export interface ScopedFormatResult {
  readonly text: string;
  readonly changed: boolean;
  readonly preserveLines: boolean;
  readonly hasConvertDrafts: boolean;
}

export function formatScopedScript(
  fullSource: string,
  sliceText: string,
  mode: "recent" | "canonical" | "chronological",
): ScopedFormatResult {
  const json = callMutation({
    op: "formatScopedScript",
    source: fullSource,
    sliceText,
    mode,
  });
  if (!json) {
    return { text: sliceText, changed: false, preserveLines: false, hasConvertDrafts: false };
  }
  return JSON.parse(json) as ScopedFormatResult;
}

export interface RecentAnchor {
  readonly utf16Offset: number;
  readonly line: number;
  readonly hasTrailingDrafts: boolean;
}

export function recentAnchor(source: string): RecentAnchor {
  if (!isWasmReady()) {
    let line = 1;
    for (let i = 0; i < source.length; i++) {
      if (source.charCodeAt(i) === 10) line++;
    }
    return { utf16Offset: source.length, line, hasTrailingDrafts: false };
  }
  const json = callMutation({
    op: "recentAnchor",
    source,
  });
  if (!json) {
    return { utf16Offset: source.length, line: 1, hasTrailingDrafts: false };
  }
  const parsed = JSON.parse(json) as Partial<RecentAnchor>;
  if (typeof parsed.utf16Offset === "number" && typeof parsed.line === "number") {
    return {
      utf16Offset: Math.max(0, Math.min(parsed.utf16Offset, source.length)),
      line: Math.max(1, parsed.line),
      hasTrailingDrafts: Boolean(parsed.hasTrailingDrafts),
    };
  }
  return { utf16Offset: source.length, line: 1, hasTrailingDrafts: false };
}

// ---------------------------------------------------------------------------
// Whole-Work Leaf Atlas (book / chapter / hotspot passage graph + layout)
// ---------------------------------------------------------------------------

/** Compact directed/weighted edge tuple: `[fromIdx, toIdx, weight, kindMask]` (1=xref, 2=chain, 4=inline). */
export type AtlasEdgeTuple = readonly [number, number, number, number];

export interface AtlasBookNode {
  readonly id: string;
  readonly l: string;
  readonly s: string;
  readonly t: "OT" | "NT" | "DC";
  readonly o: number;
  readonly n: number;
  readonly m: number;
  readonly in: number;
  readonly out: number;
  readonly sc: number;
  readonly p: "h" | "v" | "a" | "s";
  readonly x: number;
  readonly y: number;
  readonly top?: string;
}

export interface AtlasChapterNode {
  readonly id: string;
  readonly l: string;
  readonly b: string;
  readonly ch: number;
  readonly t: "OT" | "NT" | "DC";
  readonly o: number;
  readonly n: number;
  readonly m: number;
  readonly in: number;
  readonly out: number;
  readonly sc: number;
  readonly p: "h" | "v" | "a" | "s";
  readonly x: number;
  readonly y: number;
  readonly top?: string;
}

export interface AtlasPassageNode {
  readonly id: string;
  readonly l: string;
  readonly b: string;
  readonly ch: string;
  readonly t: "OT" | "NT" | "DC";
  readonly o: number;
  readonly n: number;
  readonly m: number;
  readonly in: number;
  readonly out: number;
  readonly sc: number;
  readonly p: "h" | "v" | "a" | "s";
  readonly x: number;
  readonly y: number;
}

export interface LeafAtlas {
  readonly v: number;
  readonly title: string | null;
  readonly by: string | null;
  readonly stats: {
    readonly blocks: number;
    readonly notes: number;
    readonly marks: number;
    readonly xrefs: number;
    readonly chains: number;
    readonly inlineLinks: number;
    readonly totalLinks: number;
    readonly books: number;
    readonly chapters: number;
    readonly passages: number;
  };
  readonly chains: readonly { readonly name: string; readonly count: number }[];
  readonly books: {
    readonly nodes: readonly AtlasBookNode[];
    readonly edges: readonly AtlasEdgeTuple[];
  };
  readonly chapters: {
    readonly nodes: readonly AtlasChapterNode[];
    readonly edges: readonly AtlasEdgeTuple[];
  };
  readonly passages: {
    readonly total: number;
    readonly nodes: readonly AtlasPassageNode[];
    readonly edges: readonly AtlasEdgeTuple[];
  };
}

/**
 * Builds a deterministic whole-work `.leaf` Atlas (books, chapters, and top hotspot passages
 * with pre-computed constellation coordinates) inside the single-source Rust WASM core.
 */
export function buildLeafAtlas(source: string, maxPassages = 900): LeafAtlas {
  const lk = ensureLayerIndexed(source);
  const json = lk
    ? callWasm("wasm_query_layer", JSON.stringify({ op: "atlas", layerKey: lk, maxPassages }))
    : callWasm(
        "wasm_build_leaf_atlas",
        maxPassages === 900 ? source : JSON.stringify({ source, maxPassages }),
      );
  return JSON.parse(json) as LeafAtlas;
}

export interface SpaceDeletionSummary {
  readonly total: number;
  readonly marks: number;
  readonly notes: number;
  readonly xrefs: number;
  readonly reads: number;
  readonly chains: number;
  readonly rules: number;
  readonly breakdown: string;
}

/**
 * Counts all annotations/artifacts inside a `.leaf` space via the single-source Rust parser
 * so permanent-deletion confirmations always report exact counts.
 */
export function summarizeSpaceDeletion(source: string): SpaceDeletionSummary {
  const doc = parseDocument(source);
  let marks = 0;
  let notes = 0;
  let xrefs = 0;
  let reads = 0;
  for (const a of doc.artifacts) {
    if (a.kind === "mark") marks++;
    else if (a.kind === "note") notes++;
    else if (a.kind === "xref") xrefs++;
    else if (a.kind === "read") reads++;
  }
  const chains = doc.chains.length;
  const rules = doc.rules.length;
  const total = doc.artifacts.length + chains + rules;
  const parts: string[] = [];
  if (marks > 0) parts.push(`${marks} ${marks === 1 ? "mark" : "marks"}`);
  if (notes > 0) parts.push(`${notes} ${notes === 1 ? "note" : "notes"}`);
  if (xrefs > 0) parts.push(`${xrefs} ${xrefs === 1 ? "cross-ref" : "cross-refs"}`);
  if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`);
  if (chains > 0) parts.push(`${chains} ${chains === 1 ? "chain" : "chains"}`);
  if (rules > 0) parts.push(`${rules} ${rules === 1 ? "rule" : "rules"}`);
  const breakdown =
    total === 0
      ? "0 annotations"
      : `${total} ${total === 1 ? "annotation" : "annotations"} (${parts.join(", ")})`;
  return { total, marks, notes, xrefs, reads, chains, rules, breakdown };
}

export function formatSpaceDeletePrompt(title: string, summary: SpaceDeletionSummary): string {
  if (summary.total === 0) {
    return `Permanently delete “${title}”? This space has 0 annotations and cannot be undone.`;
  }
  return `Permanently delete “${title}”? ${summary.breakdown} will be permanently deleted.`;
}
