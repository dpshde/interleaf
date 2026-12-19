import { BOOK_BY_CODE } from "../core/bible";
import {
  extractBookScript,
  extractChapterScript,
  spliceBookScript,
  spliceChapterScript,
} from "../core/parser";
import {
  type AppCmd,
  type AppStep,
  type AppUpdate,
  appendCommitIfChanged,
  type Model,
  persistSourceCmds,
  type ScriptScope,
} from "./def";

export function currentBookCode(chapterRef: string): string {
  return chapterRef.split(".")[0]?.trim().toUpperCase() ?? "";
}

export function currentBookName(chapterRef: string): string {
  const code = currentBookCode(chapterRef);
  return BOOK_BY_CODE.get(code)?.name ?? (code || "Book");
}

export function scopeDraftKey(scope: ScriptScope, currentChapter: string): string {
  return scope === "book" ? `book:${currentBookCode(currentChapter)}` : `chap:${currentChapter}`;
}

export function extractScopedScript(source: string, scope: ScriptScope, currentChapter: string) {
  return scope === "book"
    ? extractBookScript(source, currentChapter)
    : extractChapterScript(source, currentChapter);
}

export function spliceScopedScript(
  source: string,
  scope: ScriptScope,
  currentChapter: string,
  value: string,
): string {
  return scope === "book"
    ? spliceBookScript(source, currentChapter, value)
    : spliceChapterScript(source, currentChapter, value);
}

export function getActiveEditorText(model: Model, precomputedSlice?: string): string {
  if (model.scriptScope === "all") return model.source;
  const key = scopeDraftKey(model.scriptScope, model.currentChapter);
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === key &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    return model.chapterEditorDraft.text;
  }
  return precomputedSlice ?? extractScopedScript(model.source, model.scriptScope, model.currentChapter).text;
}

export function resolveChapterSliceLineMap(
  model: Model,
  chapterSlice: { readonly lineMap: readonly (number | null)[] } | null,
): readonly (number | null)[] | null {
  if (model.scriptScope === "all") return null;
  const key = scopeDraftKey(model.scriptScope, model.currentChapter);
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
  const fullPatch: Partial<Model> = {
    ...patch,
    ...(opts.commitSummary ? { commits: nextCommits } : {}),
    syncEditRev: nextRev,
  };
  const nextModel: Model = { ...$.model, ...fullPatch };
  return $.evolve(fullPatch).run(...persistSourceCmds($.model, nextModel, nextRev, opts.extraCmds));
}
