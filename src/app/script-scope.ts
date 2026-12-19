import { BOOK_BY_CODE } from "../core/bible";
import { getLineStartOffsets } from "../core/find-replace";
import {
  composeActiveRawScript,
  extractBookScript,
  extractChapterScript,
  extractQueryScript,
  spliceBookScript,
  spliceChapterScript,
  spliceQueryScript,
  stampStatementLineDateInSource,
  todayIsoDate,
} from "../core/parser";
import {
  type AppCmd,
  type AppStep,
  type AppUpdate,
  appendCommitIfChanged,
  type Model,
  type OrderModeVal,
  type OverlayLayer,
  persistSourceCmds,
  PRIMARY_FILE_NAME,
  type SavedQueryView,
  type ScriptScope,
} from "./def";

const userClearedDateLines = new Set<string>();

/**
 * Remembers when a user explicitly removes `[date YYYY-MM-DD]` from a line so
 * subsequent Enter presses never fight their manual override.
 */
export function trackUserDateRemoval(prevActive: string, nextValue: string, cursor: number): void {
  if (nextValue.length >= prevActive.length) return;
  const prevLineStart = Math.max(0, prevActive.lastIndexOf("\n", Math.max(0, cursor) - 1) + 1);
  const prevLineEndRaw = prevActive.indexOf("\n", prevLineStart);
  const prevLine = prevActive.slice(prevLineStart, prevLineEndRaw < 0 ? prevActive.length : prevLineEndRaw);
  const nextLineStart = Math.max(0, nextValue.lastIndexOf("\n", Math.max(0, cursor) - 1) + 1);
  const nextLineEndRaw = nextValue.indexOf("\n", nextLineStart);
  const nextLine = nextValue.slice(nextLineStart, nextLineEndRaw < 0 ? nextValue.length : nextLineEndRaw);
  if (/\bdate\s+\d{4}-\d{2}-\d{2}\b/.test(prevLine) && !/\bdate\s+\d{4}-\d{2}-\d{2}\b/.test(nextLine)) {
    const keyTrimmed = nextLine.trim();
    if (!keyTrimmed) return;
    let clearedLineNum = 1;
    for (let i = 0; i < nextLineStart; i++) {
      if (nextValue.charCodeAt(i) === 10) clearedLineNum++;
    }
    const keyLine = `${clearedLineNum}:${keyTrimmed}`;
    if (userClearedDateLines.size >= 64) {
      const oldest = userClearedDateLines.values().next().value;
      if (oldest !== undefined) userClearedDateLines.delete(oldest);
    }
    userClearedDateLines.add(keyLine);
  }
}

/**
 * Auto-stamps `[date YYYY-MM-DD]` on the line immediately before `lineBreakOffset`
 * when finishing a valid statement line at EOL (unless already dated or manually cleared).
 */
export function stampLineBeforeNewlineIfEligible(
  textWithNewline: string,
  prevActive: string,
  lineBreakOffset: number,
): { readonly text: string; readonly delta: number; readonly stamped: boolean } {
  const nextNlRaw = prevActive.indexOf("\n", lineBreakOffset);
  const nextNl = nextNlRaw < 0 ? prevActive.length : nextNlRaw;
  if (prevActive.slice(lineBreakOffset, nextNl).trim().length !== 0) {
    return { text: textWithNewline, delta: 0, stamped: false };
  }
  const prevNl = prevActive.lastIndexOf("\n", lineBreakOffset - 1);
  const lineStart = prevNl < 0 ? 0 : prevNl + 1;
  const finishedLine = prevActive.slice(lineStart, lineBreakOffset).trim();
  let lineNum = 1;
  for (let i = 0; i < lineBreakOffset; i++) {
    if (textWithNewline.charCodeAt(i) === 10) lineNum++;
  }
  if (!finishedLine || userClearedDateLines.has(`${lineNum}:${finishedLine}`)) {
    return { text: textWithNewline, delta: 0, stamped: false };
  }
  const stamped = stampStatementLineDateInSource(textWithNewline, lineNum, todayIsoDate());
  if (stamped === textWithNewline) {
    return { text: textWithNewline, delta: 0, stamped: false };
  }
  return { text: stamped, delta: stamped.length - textWithNewline.length, stamped: true };
}

export function currentBookCode(chapterRef: string): string {
  return chapterRef.split(".")[0]?.trim().toUpperCase() ?? "";
}

export function currentBookName(chapterRef: string): string {
  const code = currentBookCode(chapterRef);
  return BOOK_BY_CODE.get(code)?.name ?? (code || "Book");
}

export function activeSavedView(
  model: Pick<Model, "savedViews" | "activeViewId">,
): SavedQueryView | null {
  if (!model.activeViewId) return null;
  return model.savedViews.find((v) => v.id === model.activeViewId) ?? null;
}

export function intelliSenseScope(scope: ScriptScope): "chapter" | "book" | "all" {
  return scope === "view" ? "all" : scope;
}

export function scopeDraftKey(
  scope: ScriptScope,
  currentChapter: string,
  viewQuery?: string | null,
): string {
  if (scope === "view") return `view:${(viewQuery ?? "").trim()}`;
  return scope === "book" ? `book:${currentBookCode(currentChapter)}` : `chap:${currentChapter}`;
}

export function extractScopedScript(
  source: string,
  scope: ScriptScope,
  currentChapter: string,
  viewQuery?: string | null,
  translation: "BSB" | "KJV" = "BSB",
) {
  if (scope === "view") {
    const q = (viewQuery ?? "").trim();
    return q ? extractQueryScript(source, q, translation) : { text: "", lineMap: [], blockCount: 0 };
  }
  return scope === "book"
    ? extractBookScript(source, currentChapter)
    : extractChapterScript(source, currentChapter);
}

export function spliceScopedScript(
  source: string,
  scope: ScriptScope,
  currentChapter: string,
  value: string,
  viewQuery?: string | null,
  translation: "BSB" | "KJV" = "BSB",
): string {
  if (scope === "view") {
    const q = (viewQuery ?? "").trim();
    return q ? spliceQueryScript(source, q, value, translation) : source;
  }
  return scope === "book"
    ? spliceBookScript(source, currentChapter, value)
    : spliceChapterScript(source, currentChapter, value);
}

export function isPrimarySoloRaw(model: Pick<Model, "layers">): boolean {
  return !model.layers.some((l) => l.enabled);
}

let cachedActiveRawKey: {
  readonly source: string;
  readonly primaryEnabled: boolean;
  readonly layers: readonly OverlayLayer[];
  readonly scriptScope: ScriptScope;
  readonly currentChapter: string;
  readonly viewQuery: string;
  readonly translation: "BSB" | "KJV";
  readonly orderMode: OrderModeVal;
} | null = null;
let cachedActiveRawVal: { readonly text: string; readonly blockCount: number } = { text: "", blockCount: 0 };

/**
 * Memoized thin wrapper over single-source-of-truth Rust `composeActiveRawScript`
 * for viewing a separate `.leaf` solo or 2+ toggled-on `.leaf` files as one merged `.leaf`.
 */
export function composeActiveRawSlice(
  model: Pick<
    Model,
    | "source"
    | "primaryEnabled"
    | "layers"
    | "scriptScope"
    | "currentChapter"
    | "savedViews"
    | "activeViewId"
    | "translation"
    | "orderMode"
  >,
): { readonly text: string; readonly blockCount: number } {
  const viewQuery = model.scriptScope === "view" ? (activeSavedView(model)?.query ?? "") : "";
  if (
    cachedActiveRawKey &&
    cachedActiveRawKey.source === model.source &&
    cachedActiveRawKey.primaryEnabled === model.primaryEnabled &&
    cachedActiveRawKey.layers === model.layers &&
    cachedActiveRawKey.scriptScope === model.scriptScope &&
    cachedActiveRawKey.currentChapter === model.currentChapter &&
    cachedActiveRawKey.viewQuery === viewQuery &&
    cachedActiveRawKey.translation === model.translation &&
    cachedActiveRawKey.orderMode === model.orderMode
  ) {
    return cachedActiveRawVal;
  }

  const enabledLayers = model.layers.filter((l) => l.enabled);
  const effectivePrimary = model.primaryEnabled || enabledLayers.length === 0;
  const files = [
    ...(effectivePrimary ? [{ name: PRIMARY_FILE_NAME, source: model.source }] : []),
    ...enabledLayers.map((l) => ({ name: l.name, source: l.source })),
  ];
  const scopeKind = model.scriptScope === "view" ? "query" : model.scriptScope;
  const scopeRef =
    model.scriptScope === "all"
      ? ""
      : model.scriptScope === "view"
        ? viewQuery
        : model.currentChapter;
  const slice = composeActiveRawScript(files, scopeKind, scopeRef, model.translation, model.orderMode);
  const result = { text: slice.text, blockCount: slice.blockCount };

  cachedActiveRawKey = {
    source: model.source,
    primaryEnabled: model.primaryEnabled,
    layers: model.layers,
    scriptScope: model.scriptScope,
    currentChapter: model.currentChapter,
    viewQuery,
    translation: model.translation,
    orderMode: model.orderMode,
  };
  cachedActiveRawVal = result;
  return result;
}

export function getActiveEditorText(model: Model, precomputedSlice?: string): string {
  if (!isPrimarySoloRaw(model)) {
    return precomputedSlice ?? composeActiveRawSlice(model).text;
  }
  if (model.scriptScope === "all") return model.source;
  const viewQuery = model.scriptScope === "view" ? (activeSavedView(model)?.query ?? null) : null;
  const key = scopeDraftKey(model.scriptScope, model.currentChapter, viewQuery);
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === key &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    return model.chapterEditorDraft.text;
  }
  return (
    precomputedSlice ??
    extractScopedScript(model.source, model.scriptScope, model.currentChapter, viewQuery, model.translation).text
  );
}

export function resolveChapterSliceLineMap(
  model: Model,
  chapterSlice: { readonly lineMap: readonly (number | null)[] } | null,
): readonly (number | null)[] | null {
  if (model.scriptScope === "all") return null;
  const viewQuery = model.scriptScope === "view" ? (activeSavedView(model)?.query ?? null) : null;
  const key = scopeDraftKey(model.scriptScope, model.currentChapter, viewQuery);
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === key &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    const draftLines = model.chapterEditorDraft.text.replace(/\r\n/g, "\n").split("\n");
    let firstNonEmpty = 0;
    while (firstNonEmpty < draftLines.length && draftLines[firstNonEmpty].trim() === "") firstNonEmpty++;
    let lastNonEmpty = draftLines.length - 1;
    while (lastNonEmpty >= firstNonEmpty && draftLines[lastNonEmpty].trim() === "") lastNonEmpty--;
    const trimmedLines = draftLines.slice(firstNonEmpty, lastNonEmpty + 1);
    if (trimmedLines.length > 0) {
      const fullLines = model.source.replace(/\r\n/g, "\n").split("\n");
      for (let i = 0; i <= fullLines.length - trimmedLines.length; i++) {
        let match = true;
        for (let j = 0; j < trimmedLines.length; j++) {
          if (fullLines[i + j] !== trimmedLines[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          return draftLines.map((_, idx) =>
            idx >= firstNonEmpty && idx <= lastNonEmpty ? i + (idx - firstNonEmpty) + 1 : null,
          );
        }
      }
    }
  }
  return chapterSlice?.lineMap ?? null;
}

export interface TextWindowSlice {
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly initialNoteState: { readonly inNote: boolean; readonly noteIndent: number };
}

function lineAt(text: string, offsets: Int32Array, idx: number): string {
  const start = offsets[idx];
  const rawEnd = idx + 1 < offsets.length ? offsets[idx + 1] - 1 : text.length;
  const end = rawEnd > start && text.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
  return text.slice(start, end);
}

function noteStateBeforeLine(
  text: string,
  offsets: Int32Array,
  targetLineIdx: number,
): { readonly inNote: boolean; readonly noteIndent: number } {
  if (targetLineIdx <= 0) return { inNote: false, noteIndent: 0 };
  // Walk back to the nearest column-0 non-empty line (block boundary) so slicing is O(block lines).
  let blockStart = 0;
  for (let i = targetLineIdx - 1; i >= 0; i--) {
    const ln = lineAt(text, offsets, i);
    const trimmed = ln.trim();
    if (trimmed.length > 0 && ln.charCodeAt(0) !== 32 && ln.charCodeAt(0) !== 9) {
      blockStart = i;
      break;
    }
  }
  let inNote = false;
  let noteIndent = 0;
  for (let i = blockStart; i < targetLineIdx; i++) {
    const ln = lineAt(text, offsets, i);
    const trimmed = ln.trim();
    const indent = ln.length - ln.trimStart().length;
    if (inNote) {
      if (trimmed.length === 0) {
        let nextIndent = 0;
        for (let k = i + 1; k < offsets.length; k++) {
          const nextLn = lineAt(text, offsets, k);
          if (nextLn.trim().length > 0) {
            nextIndent = nextLn.length - nextLn.trimStart().length;
            break;
          }
        }
        if (nextIndent <= noteIndent) inNote = false;
      } else if (indent <= noteIndent) {
        inNote = false;
      }
    }
    if (!inNote && /^note\s*:(?:\s|$)/i.test(trimmed)) {
      inNote = true;
      noteIndent = indent;
    }
  }
  return { inNote, noteIndent };
}

/**
 * Zero-copy O(1) line-window slicer for large read-only `.leaf` files (e.g. 43 MB full commentaries),
 * preserving exact multi-line `note:` syntax-highlighting context across window boundaries.
 */
export function sliceTextWindow(
  text: string,
  requestedStartLine: number,
  maxLines: number,
): TextWindowSlice {
  const offsets = getLineStartOffsets(text);
  const totalLines = offsets.length;
  const safeMax = Math.max(1, Math.floor(maxLines));
  const maxStart = Math.max(0, totalLines - 1);
  const startLine = Math.max(0, Math.min(Math.floor(requestedStartLine), maxStart));
  const endLine = Math.min(totalLines, startLine + safeMax);
  const startOffset = offsets[startLine];
  const rawEndOffset = endLine < totalLines ? offsets[endLine] - 1 : text.length;
  const endOffset =
    rawEndOffset > startOffset && text.charCodeAt(rawEndOffset - 1) === 13
      ? rawEndOffset - 1
      : rawEndOffset;
  return {
    text: text.slice(startOffset, endOffset),
    startLine,
    endLine,
    totalLines,
    startOffset,
    endOffset,
    initialNoteState: noteStateBeforeLine(text, offsets, startLine),
  };
}

export function windowStartForLine(oneBasedLine: number, maxLines: number): number {
  const safeMax = Math.max(1, Math.floor(maxLines));
  return Math.floor(Math.max(0, Math.floor(oneBasedLine) - 1) / safeMax) * safeMax;
}

export function lineStartOffset(text: string, oneBasedLine: number): number {
  const target = Math.max(1, Math.floor(oneBasedLine));
  if (target <= 1) return 0;
  let curLine = 1;
  let pos = 0;
  while (curLine < target && pos < text.length) {
    const nl = text.indexOf("\n", pos);
    if (nl === -1) return text.length;
    pos = nl + 1;
    curLine++;
  }
  return pos;
}

/**
 * Returns true if any top-level `@REF` header in `source` has no statement or bullet lines
 * beneath it yet (e.g., an in-progress `@HAG.1.5` anchor), so automatic block reordering
 * never silently drops an unfinished passage block.
 */
export function hasEmptyRefBlock(source: string): boolean {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let openRef = false;
  let hasBody = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const isTopLevel = !line.startsWith(" ") && !line.startsWith("\t");
    if (isTopLevel) {
      if (openRef && trimmed.startsWith("-") && (trimmed[1] === " " || trimmed[1] === "\t") && trimmed.slice(1).trim().length > 0) {
        hasBody = true;
        continue;
      }
      if (openRef && !hasBody) return true;
      openRef = trimmed.startsWith("@");
      hasBody = false;
    } else if (openRef) {
      hasBody = true;
    }
  }
  return openRef && !hasBody;
}

/**
 * Single helper for persisting source/layer mutations with automatic syncEditRev
 * increment and optional local study-commit entry (keeps nextModel and $.evolve in lockstep).
 */
export function commitSourceChange(
  $: AppUpdate,
  patch: Partial<Model>,
  opts: {
    readonly commitSummary?: string;
    readonly extraCmds?: readonly AppCmd[];
  } = {},
): AppStep {
  const nextSource = patch.source ?? $.model.source;
  const nextLayers = patch.layers ?? $.model.layers;
  const nextCommits = opts.commitSummary
    ? appendCommitIfChanged($.model.commits, opts.commitSummary, nextSource, nextLayers)
    : patch.commits ?? $.model.commits;
  const nextRev = $.model.syncEditRev + 1;
  const sourceEdited = patch.source !== undefined && patch.source !== $.model.source;
  const fullPatch: Partial<Model> = {
    ...patch,
    ...(sourceEdited && !$.model.primaryEnabled && patch.primaryEnabled === undefined
      ? { primaryEnabled: true }
      : {}),
    ...(opts.commitSummary ? { commits: nextCommits } : {}),
    syncEditRev: nextRev,
  };
  const nextModel: Model = { ...$.model, ...fullPatch };
  return $.evolve(fullPatch).run(...persistSourceCmds($.model, nextModel, nextRev, opts.extraCmds));
}
