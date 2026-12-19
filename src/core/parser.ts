import { type Versification } from "./bible";
import { callWasm } from "./wasm-bridge";

export type ActorKind = "human" | "source" | "ai" | "group" | "rule";
export type BlameStatus = "verified" | "proposed";
export type MarkStyle = "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline";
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
  readonly diagnostics: readonly Diagnostic[];
}

export function parseActor(raw: string): { kind: ActorKind; id: string } | null {
  const m = /^(human|source|ai|group|rule):([a-zA-Z0-9._-]+)$/.exec(raw.trim());
  if (!m) return null;
  return { kind: m[1] as ActorKind, id: m[2] };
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

export type XrefDirection = "in" | "out" | "bidir";

export function applyGuiXrefToSource(
  source: string,
  anchorRef: string,
  targetRef: string,
  actor = "human:reader",
  bidirectional = false,
  date: string | null = todayIsoDate(),
): string {
  return callMutation({ op: "applyGuiXref", source, anchorRef, targetRef, actor, bidirectional, date });
}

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

export function extractChapterScript(source: string, chapterRef: string): ChapterScriptSlice {
  const json = callMutation({ op: "extractScopedScript", source, scopeKind: "chapter", scopeRef: chapterRef });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function extractBookScript(source: string, bookOrChapterRef: string): ChapterScriptSlice {
  const json = callMutation({ op: "extractScopedScript", source, scopeKind: "book", scopeRef: bookOrChapterRef });
  return json ? (JSON.parse(json) as ChapterScriptSlice) : { text: "", lineMap: [], blockCount: 0 };
}

export function composeActiveRawScript(
  files: ReadonlyArray<{ readonly name: string; readonly source: string }>,
  scopeKind: "all" | "chapter" | "book" | "query",
  scopeRef: string,
  activeTranslation: "BSB" | "KJV" = "BSB",
  order: "recent" | "canonical" | "chronological" = "recent",
): ChapterScriptSlice {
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
