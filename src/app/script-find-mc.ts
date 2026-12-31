import { type Html, HtmlCommand } from "effect/ui/html";
import { parseRef } from "../core/bible";
import {
  findAllMatches,
  replaceAllMatches,
  replaceMatchAt,
  type FindReplaceOptions,
} from "../core/find-replace";
import {
  addCursorVertical,
  addNextOccurrence,
  applyDeleteLines,
  applyDuplicateLines,
  applyInsertLine,
  applyMoveLines,
  applyMultiDelete,
  applyMultiEnter,
  applyMultiIndent,
  applyMultiInsert,
  applyToggleLineComment,
  copyMultiCursorText,
  cursorsForLinesAtEnd,
  cursorsToDistinctLines,
  EditorHistory,
  lineNumberAtOffset,
  moveMultiCursors,
  normalizeCursors,
  rangeEnd,
  rangeStart,
  selectAllOccurrences,
  snapCursorsToLineEnds,
  splitSelectionIntoLineEnds,
  toggleCursorAtOffset,
  type CursorRange,
  type MultiEditResult,
} from "../core/multi-cursor";
import { batchApplyLinesInSource, todayIsoDate } from "../core/parser";
import { formatShortcutCombo } from "../core/shortcuts";
import { completeLeaf, isWasmReady } from "../core/wasm-bridge";
import { CopyToClipboard, EnsureRawCaretVisible, OpenUrlInNewTab, ScrollRawFindMatch } from "../storage";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  type AppUpdate,
  buildJumpToRefTransition,
  effectiveRawChapter,
  FindInputRef,
  I,
  icon,
  type Model,
  Msg,
  MultiBatchInputRef,
  RAW_WINDOW_CHAR_THRESHOLD,
  RAW_WINDOW_LINE_SIZE,
  ReplaceInputRef,
  resetRawEscape,
  ScriptEditorRef,
  SWATCHES,
} from "./def";
import { resetPillScrollState } from "./gestures";
import { chainUrlAtTextOffset, refAtTextOffset, urlAtTextOffset } from "./script-overlay";
import {
  activeSavedView,
  commitSourceChange,
  getActiveEditorText,
  intelliSenseScope,
  isPrimarySoloRaw,
  nextCanonicalCursor,
  patchForTargetSource,
  resolveRawEditTarget,
  scopeDraftKey,
  snapshotCanonicalCursor,
  spliceScopedScript,
  stampLineBeforeNewlineIfEligible,
  windowStartForLine,
} from "./script-scope";

export const rawEditorHistory = new EditorHistory();

function historyScopeKey(m: Model): string {
  const targetId = resolveRawEditTarget(m)?.id ?? "__primary__";
  if (m.scriptScope === "all") return `${targetId}:all`;
  const viewQuery = m.scriptScope === "view" ? (activeSavedView(m)?.query ?? null) : null;
  return `${targetId}:${scopeDraftKey(m.scriptScope, effectiveRawChapter(m), viewQuery)}`;
}

export function recordRawHistory(
  prevModel: Model,
  prevActiveText: string,
  prevCursors: readonly CursorRange[],
  nextSource: string,
  nextActiveText: string,
  nextCursors: readonly CursorRange[],
  kind: "insert" | "delete" | "discrete" = "discrete",
): void {
  const beforeSource = resolveRawEditTarget(prevModel)?.source ?? prevModel.source;
  rawEditorHistory.record({
    beforeSource,
    afterSource: nextSource,
    beforeActiveText: prevActiveText,
    afterActiveText: nextActiveText,
    scopeKey: historyScopeKey(prevModel),
    beforeCursors: prevCursors,
    afterCursors: nextCursors,
    timestampMs: Date.now(),
    kind,
  });
}

export type ScriptFindMcMsgTag =
  | "OpenScriptFind"
  | "CloseScriptFind"
  | "ToggleScriptFindReplace"
  | "SetScriptFindQuery"
  | "SetScriptFindReplace"
  | "ToggleScriptFindOption"
  | "StepScriptFindMatch"
  | "ReplaceScriptFindCurrent"
  | "ReplaceScriptFindAll"
  | "ToggleMultiCursorAt"
  | "ClearMultiCursors"
  | "MultiCursorAddNext"
  | "MultiCursorSelectAll"
  | "MultiCursorAddVertical"
  | "MultiCursorSplitLines"
  | "MultiCursorSelectFindMatches"
  | "MultiCursorSnapLineEnds"
  | "MultiCursorInsertText"
  | "MultiCursorEnter"
  | "MultiCursorDelete"
  | "MultiCursorIndent"
  | "MultiCursorMoveLines"
  | "MultiCursorMove"
  | "MultiCursorPaste"
  | "MultiCursorCopy"
  | "SetMultiBatchDraft"
  | "ApplyMultiBatchOp"
  | "EditorMoveLines"
  | "EditorDuplicateLines"
  | "EditorDeleteLines"
  | "EditorToggleComment"
  | "EditorInsertLine"
  | "EditorIndent"
  | "EditorNewline"
  | "EditorStampToday"
  | "EditorSelectAll"
  | "EditorUndo"
  | "EditorRedo"
  | "EditorOpenRefAtCursor";

let pendingAltClickPrev: CursorRange | null = null;

export function readRawEditorSelection(): CursorRange | null {
  if (typeof document === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
  if (!ta) return null;
  const s = ta.selectionStart ?? 0;
  const e = ta.selectionEnd ?? s;
  return ta.selectionDirection === "backward" && s < e ? { anchor: e, head: s } : { anchor: s, head: e };
}

export function captureAltClickPrevSelection(): void {
  pendingAltClickPrev = readRawEditorSelection();
}

export function consumeAltClickPrevSelection(fallback: number): CursorRange {
  const prev = pendingAltClickPrev;
  pendingAltClickPrev = null;
  return prev ?? { anchor: fallback, head: fallback };
}

function syncPrimaryCursorCmds(cursors: readonly CursorRange[], focusEditor: boolean): AppCmd[] {
  const last = cursors[cursors.length - 1];
  const cmds: AppCmd[] = [];
  if (focusEditor) cmds.push(HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()));
  if (last) {
    cmds.push(
      HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), {
        start: rangeStart(last),
        end: rangeEnd(last),
      }),
    );
  }
  return cmds;
}

function applyCursorSelection(
  $: AppUpdate,
  cursors: readonly CursorRange[],
  opts: {
    readonly focusEditor: boolean;
    readonly markFocused?: boolean;
    readonly closeComplete?: boolean;
    readonly clearNotice?: boolean;
    readonly fallbackCursor?: number;
  },
) {
  const primary = cursors[cursors.length - 1];
  const head = primary?.head ?? opts.fallbackCursor ?? $.model.editorCursor;
  return $.evolve({
    editorCursor: head,
    editorCursors: cursors.length > 1 ? [...cursors] : [],
    ...(opts.markFocused ? { editorFocused: true } : {}),
    ...(opts.closeComplete !== false ? { editorCompleteOpen: false, editorCompleteManual: false } : {}),
    ...(opts.clearNotice !== false ? { multiBatchNotice: null } : {}),
  }).run(...syncPrimaryCursorCmds(cursors, opts.focusEditor));
}

function activeCursorsForOp(m: Model, selStart: number, selEnd: number): readonly CursorRange[] {
  if (m.editorCursors.length > 1) return m.editorCursors;
  return [{ anchor: selStart, head: selEnd }];
}

function commitMultiCursorTextEdit(
  $: AppUpdate,
  nextActiveText: string,
  nextCursors: readonly CursorRange[],
  opts: {
    readonly focusEditor?: boolean;
    readonly batchNotice?: string | null;
    readonly clearBatchDraft?: boolean;
    readonly prevCursors?: readonly CursorRange[];
    readonly skipHistory?: boolean;
    readonly ensureVisible?: boolean;
    readonly openAutoComplete?: boolean;
    readonly extraCmds?: readonly AppCmd[];
  } = {},
) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) return $.model;
  resetRawEscape();
  const prevActiveText = getActiveEditorText($.model);
  const prevCursors =
    opts.prevCursors ??
    ($.model.editorCursors.length > 1
      ? $.model.editorCursors
      : [{ anchor: $.model.editorCursor, head: $.model.editorCursor }]);
  const normalized = normalizeCursors(nextActiveText.length, nextCursors);
  const activeCursors = normalized.length > 1 ? [...normalized] : [];
  const primary = normalized[normalized.length - 1] ?? { anchor: 0, head: 0 };
  const isScoped = $.model.scriptScope !== "all";
  const rawChapter = effectiveRawChapter($.model);
  const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
  const key = `${editTarget.id}:${scopeDraftKey($.model.scriptScope, rawChapter, viewQuery)}`;
  const existingBase =
    isScoped &&
    $.model.chapterEditorDraft &&
    $.model.chapterEditorDraft.chapter === key &&
    $.model.chapterEditorDraft.sourceSnapshot === editTarget.source
      ? $.model.chapterEditorDraft.baseSource
      : isScoped
        ? spliceScopedScript(editTarget.source, $.model.scriptScope, rawChapter, "", viewQuery, $.model.translation)
        : "";
  const nextSource = isScoped
    ? spliceScopedScript(existingBase, $.model.scriptScope, rawChapter, nextActiveText, viewQuery, $.model.translation)
    : nextActiveText;
  if (!opts.skipHistory) {
    recordRawHistory($.model, prevActiveText, prevCursors, nextSource, nextActiveText, normalized, "discrete");
  }
  const cmds: AppCmd[] = [
    ...syncPrimaryCursorCmds(normalized, Boolean(opts.focusEditor)),
    ...(opts.ensureVisible !== false
      ? [EnsureRawCaretVisible.make({ line: lineNumberAtOffset(nextActiveText, primary.head) })]
      : []),
    ...(opts.extraCmds ?? []),
  ];
  return commitSourceChange(
    $,
    {
      ...patchForTargetSource($.model, editTarget, nextSource),
      chapterEditorDraft: isScoped
        ? {
            chapter: key,
            baseSource: existingBase,
            sourceSnapshot: nextSource,
            text: nextActiveText,
          }
        : null,
      editorCursor: primary.head,
      editorCursors: activeCursors,
      editorFocused: true,
      editorCompleteOpen: Boolean(opts.openAutoComplete) && activeCursors.length === 0,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      rawRefHover: null,
      multiBatchDraft: opts.clearBatchDraft ? "" : $.model.multiBatchDraft,
      multiBatchNotice: opts.batchNotice !== undefined ? opts.batchNotice : null,
    },
    { extraCmds: cmds },
  );
}

function shouldAutoOpenBlankSlotComplete(m: Model, text: string, cursor: number): boolean {
  if (!isWasmReady()) return false;
  const c = Math.max(0, Math.min(cursor, text.length));
  const lineStart = c === 0 ? 0 : text.lastIndexOf("\n", c - 1) + 1;
  const lineEndRaw = text.indexOf("\n", c);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  if (text.slice(lineStart, lineEnd).trim().length > 0) return false;
  const res = completeLeaf({
    mode: "script",
    text,
    cursor: c,
    manual: false,
    scope: intelliSenseScope(m.scriptScope),
    currentChapter: effectiveRawChapter(m),
    todayIso: todayIsoDate(),
    activeActor: activeHumanActor(m),
  });
  return res.items.length > 0;
}

function applyUnifiedLineEdit(
  $: AppUpdate,
  selStart: number,
  selEnd: number,
  edit: (activeText: string, cursors: readonly CursorRange[]) => MultiEditResult,
  opts: { readonly allowNoop?: boolean; readonly checkBlankComplete?: boolean } = {},
) {
  const activeText = getActiveEditorText($.model);
  const cursors = activeCursorsForOp($.model, selStart, selEnd);
  const edited = edit(activeText, cursors);
  if (!opts.allowNoop && edited.text === activeText) return $.model;
  const openAutoComplete =
    Boolean(opts.checkBlankComplete) &&
    edited.cursors.length === 1 &&
    edited.cursors[0].anchor === edited.cursors[0].head &&
    shouldAutoOpenBlankSlotComplete($.model, edited.text, edited.cursors[0].head);
  return commitMultiCursorTextEdit($, edited.text, edited.cursors, {
    prevCursors: cursors,
    openAutoComplete,
  });
}

function applyMultiEdit(
  $: AppUpdate,
  edit: (activeText: string, cursors: readonly CursorRange[]) => MultiEditResult,
) {
  if ($.model.editorCursors.length <= 1) return $.model;
  const edited = edit(getActiveEditorText($.model), $.model.editorCursors);
  return commitMultiCursorTextEdit($, edited.text, edited.cursors, { prevCursors: $.model.editorCursors });
}

function reanchorLinesAfterBatch(
  prevText: string,
  nextText: string,
  prevLines1Based: readonly number[],
): readonly CursorRange[] {
  const prevSplit = prevText.split("\n");
  const nextSplit = nextText.split("\n");
  if (nextSplit.length === prevSplit.length) {
    return cursorsForLinesAtEnd(nextText, prevLines1Based);
  }
  // When lines were inserted (e.g., `addMark` or `addXref`), re-anchor cursors onto their owning `@REF` headers.
  const seen = new Set<string>();
  for (const ln of prevLines1Based) {
    let idx = Math.max(0, Math.min(prevSplit.length - 1, ln - 1));
    while (idx >= 0) {
      const raw = prevSplit[idx];
      const t = raw.trim();
      if (t.startsWith("@") && !raw.startsWith(" ") && !raw.startsWith("\t")) {
        seen.add(t);
        break;
      }
      idx--;
    }
  }
  const nextLines: number[] = [];
  for (let i = 0; i < nextSplit.length; i++) {
    const raw = nextSplit[i];
    const t = raw.trim();
    if (seen.has(t) && !raw.startsWith(" ") && !raw.startsWith("\t")) {
      nextLines.push(i + 1);
    }
  }
  return cursorsForLinesAtEnd(nextText, nextLines.length > 0 ? nextLines : prevLines1Based);
}

export function findOptionsFromModel(m: Model): FindReplaceOptions {
  return {
    query: m.findQuery,
    caseSensitive: m.findCaseSensitive,
    wholeWord: m.findWholeWord,
    useRegex: m.findUseRegex,
  };
}

function readSelectedEditorQuery(): string | null {
  if (typeof document === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
  if (!ta) return null;
  const s = ta.selectionStart ?? 0;
  const e = ta.selectionEnd ?? 0;
  if (e <= s || e - s > 180) return null;
  const sel = ta.value.slice(s, e);
  return sel.includes("\n") ? null : sel;
}

function windowPatchForFind(
  model: Model,
  opts: FindReplaceOptions,
  matchIndex: number,
): { readonly rawWindowStart?: number } {
  if (isPrimarySoloRaw(model) || !opts.query) return {};
  const text = getActiveEditorText(model);
  if (text.length <= RAW_WINDOW_CHAR_THRESHOLD) return {};
  const res = findAllMatches(text, opts);
  if (res.matches.length === 0) return {};
  const safeIdx = ((matchIndex % res.matches.length) + res.matches.length) % res.matches.length;
  return { rawWindowStart: windowStartForLine(res.matches[safeIdx].line, RAW_WINDOW_LINE_SIZE) };
}

export const scriptFindMcHandlers: AppHandlerMap<ScriptFindMcMsgTag> = {
  OpenScriptFind: ($, { withReplace }) => {
    const canEdit = isPrimarySoloRaw($.model);
    const selectedQuery = readSelectedEditorQuery();
    const nextQuery = selectedQuery ?? $.model.findQuery;
    const expandReplace = canEdit && (withReplace || $.model.findReplaceExpanded);
    const focusReplace = canEdit && withReplace && nextQuery.length > 0 && !selectedQuery;
    const targetRef = focusReplace ? ReplaceInputRef : FindInputRef;
    const targetLen = focusReplace ? $.model.findReplace.length : nextQuery.length;
    const cmds: AppCmd[] = [
      HtmlCommand.focus(targetRef, () => Msg.Noop()),
      HtmlCommand.select(targetRef, () => Msg.Noop(), { start: 0, end: targetLen }),
    ];
    if (nextQuery.length > 0) {
      cmds.push(ScrollRawFindMatch.make({ smooth: false }));
    }
    const nextOpts = { ...findOptionsFromModel($.model), query: nextQuery };
    const winPatch = windowPatchForFind($.model, nextOpts, 0);
    return $.evolve({
      findOpen: true,
      findReplaceExpanded: expandReplace,
      findQuery: nextQuery,
      findActiveIndex: 0,
      findNotice: null,
      ...winPatch,
      // Search full study.leaf when editable; preserve current scope on large read-only commentaries.
      ...(canEdit ? { scriptScope: "all" as const, chapterEditorDraft: null } : {}),
      editorCompleteOpen: false,
    }).run(...cmds);
  },
  CloseScriptFind: ($) => {
    resetRawEscape();
    const activeText = getActiveEditorText($.model);
    const isWindowedReadOnly = !isPrimarySoloRaw($.model) && activeText.length > RAW_WINDOW_CHAR_THRESHOLD;
    if (isWindowedReadOnly) {
      return $.evolve({
        findOpen: false,
        findNotice: null,
      });
    }
    const opts = findOptionsFromModel($.model);
    const res = opts.query ? findAllMatches(activeText, opts) : null;
    const match =
      res && !res.error && res.matches.length > 0
        ? res.matches[((($.model.findActiveIndex % res.matches.length) + res.matches.length) % res.matches.length)]
        : null;
    const cmds: AppCmd[] = [HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop())];
    if (match) {
      cmds.push(
        HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: match.start, end: match.end }),
        EnsureRawCaretVisible.make({ line: match.line }),
      );
    }
    return $.evolve({
      findOpen: false,
      findNotice: null,
      editorFocused: true,
      ...(match
        ? {
            editorCursor: match.end,
            rawCanonicalCursor: nextCanonicalCursor($.model, match.end),
            editorCursors: [],
          }
        : {}),
    }).run(...cmds);
  },
  ToggleScriptFindReplace: ($) => {
    if (!isPrimarySoloRaw($.model)) return $.model;
    const nextExpanded = !$.model.findReplaceExpanded;
    const step = $.evolve({
      findReplaceExpanded: nextExpanded,
      findNotice: null,
    });
    return nextExpanded
      ? step.run(HtmlCommand.focus(ReplaceInputRef, () => Msg.Noop()))
      : step.run(HtmlCommand.focus(FindInputRef, () => Msg.Noop()));
  },
  SetScriptFindQuery: ($, { value }) => {
    const nextOpts = { ...findOptionsFromModel($.model), query: value };
    const winPatch = windowPatchForFind($.model, nextOpts, 0);
    const step = $.evolve({
      findQuery: value,
      findActiveIndex: 0,
      findNotice: null,
      ...winPatch,
    });
    return value ? step.run(ScrollRawFindMatch.make({ smooth: false })) : step;
  },
  SetScriptFindReplace: ($, { value }) =>
    $.evolve({
      findReplace: value,
      findNotice: null,
    }),
  ToggleScriptFindOption: ($, { option }) => {
    const patch =
      option === "case"
        ? { findCaseSensitive: !$.model.findCaseSensitive }
        : option === "word"
          ? { findWholeWord: !$.model.findWholeWord }
          : { findUseRegex: !$.model.findUseRegex };
    const nextOpts = findOptionsFromModel({ ...$.model, ...patch });
    const winPatch = windowPatchForFind($.model, nextOpts, 0);
    const step = $.evolve({
      ...patch,
      ...winPatch,
      findActiveIndex: 0,
      findNotice: null,
    });
    return $.model.findQuery ? step.run(ScrollRawFindMatch.make({ smooth: false })) : step;
  },
  StepScriptFindMatch: ($, { delta }) => {
    const text = getActiveEditorText($.model);
    const res = findAllMatches(text, findOptionsFromModel($.model));
    if (res.matches.length === 0) return $.model;
    const len = res.matches.length;
    const cur = ((($.model.findActiveIndex % len) + len) % len);
    const nextIdx = (((cur + delta) % len) + len) % len;
    const match = res.matches[nextIdx];
    const isWindowedReadOnly = !isPrimarySoloRaw($.model) && text.length > RAW_WINDOW_CHAR_THRESHOLD;
    const winPatch = isWindowedReadOnly
      ? { rawWindowStart: windowStartForLine(match.line, RAW_WINDOW_LINE_SIZE) }
      : {};
    if (!$.model.findOpen && !isWindowedReadOnly) {
      return $.evolve({
        findActiveIndex: nextIdx,
        findNotice: null,
        editorCursor: match.end,
        rawCanonicalCursor: nextCanonicalCursor($.model, match.end),
        editorCursors: [],
        editorFocused: true,
      }).run(
        HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
        HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: match.start, end: match.end }),
        EnsureRawCaretVisible.make({ line: match.line }),
      );
    }
    return $.evolve({
      findActiveIndex: nextIdx,
      findNotice: null,
      ...winPatch,
    }).run(ScrollRawFindMatch.make({ smooth: !isWindowedReadOnly }));
  },
  ReplaceScriptFindCurrent: ($) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const text = $.model.scriptScope !== "all" ? editTarget.source : getActiveEditorText($.model);
    const res = findAllMatches(text, opts);
    if (res.error || res.matches.length === 0) return $.model;
    const idx = ((($.model.findActiveIndex % res.matches.length) + res.matches.length) % res.matches.length);
    const hit = res.matches[idx];
    const replaced = replaceMatchAt(text, hit, $.model.findReplace, opts);
    if (replaced.error || replaced.text === text) return $.model;

    const nextMatches = findAllMatches(replaced.text, opts).matches;
    const nextIdx = nextMatches.length > 0 ? Math.min(idx, nextMatches.length - 1) : 0;
    const afterEnd = Math.min(replaced.text.length, hit.start + Math.max(0, replaced.text.length - text.length + (hit.end - hit.start)));
    recordRawHistory(
      $.model,
      getActiveEditorText($.model),
      [{ anchor: hit.start, head: hit.end }],
      replaced.text,
      replaced.text,
      [{ anchor: afterEnd, head: afterEnd }],
      "discrete",
    );
    return commitSourceChange(
      $,
      {
        ...patchForTargetSource($.model, editTarget, replaced.text),
        scriptScope: "all" as const,
        chapterEditorDraft: null,
        findActiveIndex: nextIdx,
        findNotice: nextMatches.length === 0 ? "Replaced last match" : null,
      },
      {
        commitSummary: `Replace "${opts.query}" in .leaf`,
        extraCmds: nextMatches.length > 0 ? [ScrollRawFindMatch.make({ smooth: true })] : [],
      },
    );
  },
  ReplaceScriptFindAll: ($) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const res = replaceAllMatches(editTarget.source, $.model.findReplace, opts);
    if (res.error || res.count === 0) {
      return $.evolve({
        findNotice: res.error ? null : "No matches to replace",
      });
    }
    const prevCursor = Math.min($.model.editorCursor, editTarget.source.length);
    const nextCursor = Math.min(prevCursor, res.text.length);
    recordRawHistory(
      $.model,
      getActiveEditorText($.model),
      [{ anchor: prevCursor, head: prevCursor }],
      res.text,
      res.text,
      [{ anchor: nextCursor, head: nextCursor }],
      "discrete",
    );
    const plural = res.count === 1 ? "" : "s";
    return commitSourceChange(
      $,
      {
        ...patchForTargetSource($.model, editTarget, res.text),
        scriptScope: "all" as const,
        chapterEditorDraft: null,
        findActiveIndex: 0,
        findNotice: `Replaced ${res.count} occurrence${plural}`,
        editorCursors: [],
        multiBatchNotice: null,
      },
      { commitSummary: `Replace ${res.count} occurrence${plural} of "${opts.query}"` },
    );
  },
  ToggleMultiCursorAt: ($, { offset, prevAnchor, prevHead }) => {
    const next = toggleCursorAtOffset(
      getActiveEditorText($.model),
      $.model.editorCursors,
      offset,
      prevAnchor,
      prevHead,
    );
    return applyCursorSelection($, next, {
      focusEditor: true,
      markFocused: true,
      fallbackCursor: offset,
    });
  },
  ClearMultiCursors: ($, { offset }) => {
    if ($.model.editorCursors.length === 0) return $.model;
    resetRawEscape();
    const fallback = $.model.editorCursors[$.model.editorCursors.length - 1]?.head ?? $.model.editorCursor;
    const nextPos = offset !== undefined ? offset : fallback;
    return $.evolve({
      editorCursor: nextPos,
      rawCanonicalCursor: nextCanonicalCursor($.model, nextPos),
      editorCursors: [],
      multiBatchNotice: null,
    }).run(
      HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
      HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextPos, end: nextPos }),
    );
  },
  MultiCursorAddNext: ($, { selStart, selEnd }) => {
    const res = addNextOccurrence(getActiveEditorText($.model), $.model.editorCursors, selStart, selEnd);
    return res ? applyCursorSelection($, res.cursors, { focusEditor: false }) : $.model;
  },
  MultiCursorSelectAll: ($, { selStart, selEnd }) => {
    const next = selectAllOccurrences(getActiveEditorText($.model), $.model.editorCursors, selStart, selEnd);
    return next.length > 0 ? applyCursorSelection($, next, { focusEditor: true }) : $.model;
  },
  MultiCursorAddVertical: ($, { direction, offset }) => {
    const next = addCursorVertical(getActiveEditorText($.model), $.model.editorCursors, offset, direction);
    return next.length > 1 ? applyCursorSelection($, next, { focusEditor: false }) : $.model;
  },
  MultiCursorSplitLines: ($, { selStart, selEnd }) => {
    const next = splitSelectionIntoLineEnds(getActiveEditorText($.model), selStart, selEnd);
    return next.length > 0 ? applyCursorSelection($, next, { focusEditor: true }) : $.model;
  },
  MultiCursorSelectFindMatches: ($) => {
    const activeText = getActiveEditorText($.model);
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const res = findAllMatches(activeText, opts);
    if (res.error || res.matches.length === 0) return $.model;
    const ranges = normalizeCursors(
      activeText.length,
      res.matches.map((m) => ({ anchor: m.start, head: m.end })),
    );
    return applyCursorSelection($, ranges, { focusEditor: true, markFocused: true });
  },
  MultiCursorSnapLineEnds: ($) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const snapped = snapCursorsToLineEnds(getActiveEditorText($.model), $.model.editorCursors);
    return applyCursorSelection($, snapped, { focusEditor: true, closeComplete: false });
  },
  MultiCursorInsertText: ($, { text }) =>
    applyMultiEdit($, (activeText, cursors) => applyMultiInsert(activeText, cursors, text)),
  MultiCursorEnter: ($) =>
    applyMultiEdit($, (activeText, cursors) => applyMultiEnter(activeText, cursors)),
  MultiCursorDelete: ($, { direction, unit }) =>
    applyMultiEdit($, (activeText, cursors) => applyMultiDelete(activeText, cursors, direction, unit)),
  MultiCursorIndent: ($, { outdent }) =>
    applyMultiEdit($, (activeText, cursors) => applyMultiIndent(activeText, cursors, outdent)),
  MultiCursorMoveLines: ($, { direction }) =>
    applyMultiEdit($, (activeText, cursors) => applyMoveLines(activeText, cursors, direction)),
  MultiCursorMove: ($, { key, shift, word, lineBoundary }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const moved = moveMultiCursors(activeText, $.model.editorCursors, key, {
      shift,
      word,
      lineBoundary,
    });
    const primary = moved[moved.length - 1];
    const head = primary?.head ?? 0;
    return $.evolve({
      editorCursor: head,
      rawCanonicalCursor: nextCanonicalCursor($.model, head),
      editorCursors: moved.length > 1 ? [...moved] : [],
    }).run(
      ...syncPrimaryCursorCmds(moved, false),
      EnsureRawCaretVisible.make({ line: lineNumberAtOffset(activeText, head) }),
    );
  },
  MultiCursorPaste: ($, { text }) =>
    applyMultiEdit($, (activeText, cursors) => {
      const clean = text.replace(/\r\n/g, "\n");
      const pasteLines = clean.split("\n");
      const payload = pasteLines.length === cursors.length ? pasteLines : clean;
      return applyMultiInsert(activeText, cursors, payload);
    }),
  MultiCursorCopy: ($, { cut }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const copyCmd = CopyToClipboard.make({ text: copyMultiCursorText(activeText, $.model.editorCursors) });
    if (!cut) return $.run(copyCmd);
    const edited = applyMultiInsert(activeText, $.model.editorCursors, "");
    return commitMultiCursorTextEdit($, edited.text, edited.cursors, {
      extraCmds: [copyCmd],
    });
  },
  SetMultiBatchDraft: ($, { value }) =>
    $.evolve({
      multiBatchDraft: value,
      multiBatchNotice: null,
    }),
  ApplyMultiBatchOp: ($, { action, value }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const lines = cursorsToDistinctLines(activeText, $.model.editorCursors);
    if (lines.length === 0) return $.model;
    const trimmed = value.trim();
    const today = todayIsoDate();
    const effectiveValue = action === "stampDate" ? today : trimmed;
    if (action !== "stampDate" && !effectiveValue) {
      return $.evolve({
        multiBatchNotice: action === "addXref" ? "Enter a Bible ref first" : "Enter a #tag first",
      }).run(HtmlCommand.focus(MultiBatchInputRef, () => Msg.Noop()));
    }
    const nextActiveText = batchApplyLinesInSource(
      activeText,
      lines,
      action,
      effectiveValue,
      activeHumanActor($.model),
      today,
    );
    if (nextActiveText === activeText) {
      const noChangeMsg =
        action === "addTag"
          ? "No taggable notes or marks at cursors"
          : action === "removeTag"
            ? `Tag ${effectiveValue.startsWith("#") ? effectiveValue : `#${effectiveValue}`} not found at cursors`
            : action === "addXref"
              ? `Could not link ref "${effectiveValue}"`
              : "No changes needed";
      return $.evolve({ multiBatchNotice: noChangeMsg });
    }
    const nextCursors = reanchorLinesAfterBatch(activeText, nextActiveText, lines);
    const labelCount = `${lines.length} line${lines.length === 1 ? "" : "s"}`;
    const notice =
      action === "addTag"
        ? `Tagged ${labelCount}`
        : action === "removeTag"
          ? `Removed tag on ${labelCount}`
          : action === "addMark"
            ? `Marked ${effectiveValue}`
            : action === "addXref"
              ? `Linked → ${parseRef(effectiveValue)?.canonical ?? effectiveValue}`
              : `Stamped ${today}`;
    return commitMultiCursorTextEdit($, nextActiveText, nextCursors, {
      focusEditor: false,
      prevCursors: $.model.editorCursors,
      batchNotice: notice,
      clearBatchDraft: action === "addTag" || action === "removeTag" || action === "addXref",
    });
  },
  EditorMoveLines: ($, { direction, selStart, selEnd }) =>
    applyUnifiedLineEdit($, selStart, selEnd, (text, cursors) => applyMoveLines(text, cursors, direction)),
  EditorDuplicateLines: ($, { direction, selStart, selEnd }) =>
    applyUnifiedLineEdit($, selStart, selEnd, (text, cursors) => applyDuplicateLines(text, cursors, direction)),
  EditorDeleteLines: ($, { selStart, selEnd }) =>
    applyUnifiedLineEdit($, selStart, selEnd, (text, cursors) => applyDeleteLines(text, cursors), { allowNoop: true }),
  EditorToggleComment: ($, { selStart, selEnd }) =>
    applyUnifiedLineEdit($, selStart, selEnd, (text, cursors) => applyToggleLineComment(text, cursors)),
  EditorInsertLine: ($, { above, selStart, selEnd }) =>
    applyUnifiedLineEdit($, selStart, selEnd, (text, cursors) => {
      if (!above && cursors.length === 1) {
        const end = rangeEnd(cursors[0]);
        const lineEndRaw = text.indexOf("\n", end);
        const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
        const withNl = `${text.slice(0, lineEnd)}\n${text.slice(lineEnd)}`;
        const stamped = stampLineBeforeNewlineIfEligible(withNl, text, lineEnd);
        if (stamped.stamped) {
          const nextEnd = lineEnd + stamped.delta;
          const stampedText = `${stamped.text.slice(0, nextEnd)}${stamped.text.slice(nextEnd + 1)}`;
          return applyInsertLine(stampedText, [{ anchor: nextEnd, head: nextEnd }], false);
        }
      }
      return applyInsertLine(text, cursors, above);
    }),
  EditorStampToday: ($) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const activeText = getActiveEditorText($.model);
    const hasMulti = $.model.editorCursors.length > 1;
    const clamped = Math.max(0, Math.min($.model.editorCursor, activeText.length));
    const prevCursors: readonly CursorRange[] = hasMulti
      ? $.model.editorCursors
      : [{ anchor: clamped, head: clamped }];
    const lines = cursorsToDistinctLines(activeText, prevCursors);
    if (lines.length === 0) return $.model;
    const today = todayIsoDate();
    const nextActiveText = batchApplyLinesInSource(
      activeText,
      lines,
      "stampDate",
      today,
      activeHumanActor($.model),
      today,
    );
    if (nextActiveText === activeText) return $.model;
    const nextCursors = reanchorLinesAfterBatch(activeText, nextActiveText, lines);
    return commitMultiCursorTextEdit($, nextActiveText, nextCursors, {
      prevCursors,
      focusEditor: true,
    });
  },
  EditorIndent: ($, { outdent, forceLine, selStart, selEnd }) =>
    applyUnifiedLineEdit(
      $,
      selStart,
      selEnd,
      (text, cursors) => applyMultiIndent(text, cursors, outdent, Boolean(forceLine)),
      { checkBlankComplete: true },
    ),
  EditorNewline: ($, { selStart, selEnd }) => {
    if ($.model.editorCursors.length > 1) {
      return applyMultiEdit($, (activeText, cursors) => applyMultiEnter(activeText, cursors));
    }
    const activeText = getActiveEditorText($.model);
    const s = Math.max(0, Math.min(selStart, activeText.length));
    const e = Math.max(0, Math.min(selEnd, activeText.length));
    const prevCursors: readonly CursorRange[] = [{ anchor: s, head: e }];
    if (s !== e) {
      const edited = applyMultiEnter(activeText, prevCursors);
      return commitMultiCursorTextEdit($, edited.text, edited.cursors, { prevCursors });
    }
    // Single collapsed caret: preserve auto-stamping `[date YYYY-MM-DD]` on finished statement lines,
    // inherit leading indentation, and smart-indent +2 spaces after block openers (`@REF`, `note:`, `rule`, `chain`).
    const prevNl = activeText.lastIndexOf("\n", s - 1);
    const lineStart = prevNl < 0 ? 0 : prevNl + 1;
    const lineEndRaw = activeText.indexOf("\n", s);
    const lineEnd = lineEndRaw < 0 ? activeText.length : lineEndRaw;
    const lineBefore = activeText.slice(lineStart, s);
    const lineAfter = activeText.slice(s, lineEnd);
    const baseIndent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
    const trimmedBefore = lineBefore.trim();
    const atEol = lineAfter.trim().length === 0;
    const opensRefBlock =
      atEol && baseIndent.length === 0 && trimmedBefore.startsWith("@") && trimmedBefore.length > 1;
    const opensRuleBlock =
      atEol &&
      baseIndent.length === 0 &&
      /^rule(?:\s|$)/.test(trimmedBefore) &&
      !trimmedBefore.includes("->");
    const opensChainBlock =
      atEol && baseIndent.length === 0 && /^chain(?:\s|$)/.test(trimmedBefore);
    const opensNoteBlock = atEol && /^note:(?:\s|$)/.test(trimmedBefore);
    const indent =
      opensRefBlock || opensRuleBlock || opensChainBlock || opensNoteBlock
        ? `${baseIndent}  `
        : baseIndent;
    const withNewline = `${activeText.slice(0, s)}\n${activeText.slice(s)}`;
    const stamped = stampLineBeforeNewlineIfEligible(withNewline, activeText, s);
    const insertAt = s + stamped.delta + 1;
    const nextText = `${stamped.text.slice(0, insertAt)}${indent}${stamped.text.slice(insertAt)}`;
    const nextPos = insertAt + indent.length;
    return commitMultiCursorTextEdit($, nextText, [{ anchor: nextPos, head: nextPos }], {
      prevCursors,
      openAutoComplete:
        opensRefBlock ||
        opensRuleBlock ||
        opensChainBlock ||
        shouldAutoOpenBlankSlotComplete($.model, nextText, nextPos),
    });
  },
  EditorSelectAll: ($) => {
    resetRawEscape();
    const activeText = getActiveEditorText($.model);
    return $.evolve({
      editorCursor: activeText.length,
      rawCanonicalCursor: nextCanonicalCursor($.model, activeText.length),
      editorCursors: [],
      editorFocused: true,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
      rawRefHover: null,
    }).run(
      HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
      HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: 0, end: activeText.length }),
    );
  },
  EditorUndo: ($) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const activeText = getActiveEditorText($.model);
    const entry = rawEditorHistory.undo(editTarget.source, activeText);
    if (!entry) return $.model;
    return restoreEditorHistorySnapshot($, entry.beforeSource, entry.beforeActiveText, entry.beforeCursors, entry.scopeKey);
  },
  EditorRedo: ($) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const activeText = getActiveEditorText($.model);
    const entry = rawEditorHistory.redo(editTarget.source, activeText);
    if (!entry) return $.model;
    return restoreEditorHistorySnapshot($, entry.afterSource, entry.afterActiveText, entry.afterCursors, entry.scopeKey);
  },
  EditorOpenRefAtCursor: ($, { offset }) => {
    const activeText = getActiveEditorText($.model);
    const ref = refAtTextOffset(activeText, offset);
    if (ref) {
      const res = buildJumpToRefTransition($.model, ref, snapshotCanonicalCursor($.model));
      if (!res) return $.model;
      resetPillScrollState(true);
      return $.evolve({ ...res.patch, rawRefHover: null, rawUrlHover: null }).run(...res.cmds);
    }
    const url = urlAtTextOffset(activeText, offset) ?? chainUrlAtTextOffset(activeText, offset);
    if (url) {
      return $.run(OpenUrlInNewTab.make({ url }));
    }
    return $.model;
  },
};

function restoreEditorHistorySnapshot(
  $: AppUpdate,
  targetSource: string,
  targetActiveText: string,
  targetCursors: readonly CursorRange[],
  entryScopeKey: string,
) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) return $.model;
  resetRawEscape();
  const isScoped = $.model.scriptScope !== "all";
  const curKey = historyScopeKey($.model);
  const sameScope = entryScopeKey === curKey;
  const targetPatch = patchForTargetSource($.model, editTarget, targetSource);
  const nextActiveText =
    !isScoped
      ? targetSource
      : sameScope
        ? targetActiveText
        : getActiveEditorText({ ...$.model, ...targetPatch, chapterEditorDraft: null });
  const normalized = normalizeCursors(nextActiveText.length, targetCursors);
  const primary = normalized[normalized.length - 1] ?? { anchor: 0, head: 0 };
  const rawChapter = effectiveRawChapter($.model);
  const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
  const draft =
    isScoped && sameScope
      ? {
          chapter: `${editTarget.id}:${scopeDraftKey($.model.scriptScope, rawChapter, viewQuery)}`,
          baseSource: spliceScopedScript(targetSource, $.model.scriptScope, rawChapter, "", viewQuery, $.model.translation),
          sourceSnapshot: targetSource,
          text: targetActiveText,
        }
      : null;
  const cmds: AppCmd[] = [
    ...syncPrimaryCursorCmds(normalized, true),
    EnsureRawCaretVisible.make({ line: lineNumberAtOffset(nextActiveText, primary.head) }),
  ];
  return commitSourceChange(
    $,
    {
      ...targetPatch,
      chapterEditorDraft: draft,
      editorCursor: primary.head,
      editorCursors: normalized.length > 1 ? [...normalized] : [],
      editorFocused: true,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      rawRefHover: null,
      multiBatchNotice: null,
    },
    { extraCmds: cmds },
  );
}

export function renderRawFindWidget(
  h: Html.H<Msg>,
  model: Model,
  matchCount: number,
  activeIdx: number,
  truncated: boolean,
  regexError: string | null,
) {
  const canReplace = isPrimarySoloRaw(model);
  const showReplace = canReplace && model.findReplaceExpanded;
  const hasQuery = model.findQuery.length > 0;
  const counterText = regexError
    ? "Invalid regex"
    : !hasQuery
      ? ""
      : matchCount === 0
        ? "No results"
        : `${activeIdx + 1} of ${truncated ? `${matchCount}+` : matchCount}`;

  return h.div
    .class("raw-find-widget", showReplace && "has-replace")
    .attr("role", "search")
    .attr("aria-label", canReplace ? "Find and replace in .leaf script" : "Find in .leaf script")
    .children(
      canReplace
        ? h.button
            .class("raw-find-expand", showReplace && "is-open")
            .attr("type", "button")
            .attr("aria-expanded", showReplace ? "true" : "false")
            .attr("aria-label", showReplace ? "Hide replace" : "Show replace")
            .attr(
              "title",
              showReplace
                ? "Hide replace"
                : `Toggle replace (${formatShortcutCombo("mod+alt+f")})`,
            )
            .on("click", Msg.ToggleScriptFindReplace())
            .children(icon(h, I.caret, 12))
        : null,
      h.div.class("raw-find-rows").children(
        h.div.class("raw-find-row").children(
          h.div.class("raw-find-input-box", regexError !== null && "has-error").children(
            h.input
              .ref(FindInputRef)
              .class("raw-find-input")
              .attr("type", "text")
              .attr("spellcheck", "false")
              .attr("autocomplete", "off")
              .attr("placeholder", "Find in script… (e.g. human:reader)")
              .attr("aria-label", "Find")
              .value(model.findQuery)
              .on("input", ({ value }) => Msg.SetScriptFindQuery({ value }))
              .on(
                "keydown",
                ({ key, shift, alt, composing }) => {
                  if (composing) return undefined;
                  if (key === "Enter" && alt) return Msg.MultiCursorSelectFindMatches();
                  if (key === "Enter") return Msg.StepScriptFindMatch({ delta: shift ? -1 : 1 });
                  if (key === "Escape") return Msg.CloseScriptFind();
                  return undefined;
                },
                { preventDefault: true },
              ),
            h.div.class("raw-find-toggles").children(
              h.button
                .class("raw-find-toggle", model.findCaseSensitive && "is-on")
                .attr("type", "button")
                .attr("aria-pressed", model.findCaseSensitive ? "true" : "false")
                .attr("title", "Match Case")
                .on("click", Msg.ToggleScriptFindOption({ option: "case" }))
                .children("Aa"),
              h.button
                .class("raw-find-toggle", model.findWholeWord && "is-on")
                .attr("type", "button")
                .attr("aria-pressed", model.findWholeWord ? "true" : "false")
                .attr("title", "Match Whole Word")
                .on("click", Msg.ToggleScriptFindOption({ option: "word" }))
                .children("ab"),
              h.button
                .class("raw-find-toggle", model.findUseRegex && "is-on")
                .attr("type", "button")
                .attr("aria-pressed", model.findUseRegex ? "true" : "false")
                .attr("title", "Use Regular Expression")
                .on("click", Msg.ToggleScriptFindOption({ option: "regex" }))
                .children(".*"),
            ),
          ),
          h.span
            .class(
              "raw-find-count",
              regexError !== null && "is-error",
              hasQuery && !regexError && matchCount === 0 && "is-empty",
            )
            .attr("title", regexError ?? undefined)
            .children(counterText),
          h.div.class("raw-find-actions").children(
            h.button
              .class("raw-find-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Previous match")
              .attr("title", "Previous match (Shift+Enter)")
              .attr("disabled", matchCount === 0 ? "true" : undefined)
              .on("click", Msg.StepScriptFindMatch({ delta: -1 }))
              .children(icon(h, I.arrowUp, 13)),
            h.button
              .class("raw-find-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Next match")
              .attr("title", "Next match (Enter)")
              .attr("disabled", matchCount === 0 ? "true" : undefined)
              .on("click", Msg.StepScriptFindMatch({ delta: 1 }))
              .children(icon(h, I.arrowDown, 13)),
            h.button
              .class("raw-find-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Select all matches as multi-cursors")
              .attr("title", `Select all matches as cursors (${formatShortcutCombo("alt+Enter")})`)
              .attr("disabled", matchCount === 0 ? "true" : undefined)
              .on("click", Msg.MultiCursorSelectFindMatches())
              .children(icon(h, I.multiCursor, 13)),
            h.button
              .class("raw-find-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Close find and replace")
              .attr("title", "Close (Esc)")
              .on("click", Msg.CloseScriptFind())
              .children(icon(h, I.close, 13)),
          ),
        ),
        showReplace
          ? h.div.class("raw-find-row is-replace").children(
              h.div.class("raw-find-input-box").children(
                h.input
                  .ref(ReplaceInputRef)
                  .class("raw-find-input")
                  .attr("type", "text")
                  .attr("spellcheck", "false")
                  .attr("autocomplete", "off")
                  .attr(
                    "placeholder",
                    model.findUseRegex ? "Replace… ($1, $&, \\n)" : "Replace… (e.g. human:dylan)",
                  )
                  .attr("aria-label", "Replace")
                  .value(model.findReplace)
                  .on("input", ({ value }) => Msg.SetScriptFindReplace({ value }))
                  .on(
                    "keydown",
                    ({ key, meta, ctrl, alt, composing }) => {
                      if (composing) return undefined;
                      if (key === "Enter") {
                        return meta || (ctrl && alt)
                          ? Msg.ReplaceScriptFindAll()
                          : Msg.ReplaceScriptFindCurrent();
                      }
                      if (key === "Escape") return Msg.CloseScriptFind();
                      return undefined;
                    },
                    { preventDefault: true },
                  ),
              ),
              h.div.class("raw-find-replace-btns").children(
                h.button
                  .class("raw-find-act-btn")
                  .attr("type", "button")
                  .attr("title", "Replace current match (Enter)")
                  .attr("disabled", matchCount === 0 || regexError !== null ? "true" : undefined)
                  .on("click", Msg.ReplaceScriptFindCurrent())
                  .children("Replace"),
                h.button
                  .class("raw-find-act-btn is-all")
                  .attr("type", "button")
                  .attr(
                    "title",
                    `Replace all matches across full script (${formatShortcutCombo("mod+Enter")})`,
                  )
                  .attr("disabled", matchCount === 0 || regexError !== null ? "true" : undefined)
                  .on("click", Msg.ReplaceScriptFindAll())
                  .children(matchCount > 0 ? `All (${truncated ? `${matchCount}+` : matchCount})` : "All"),
              ),
            )
          : null,
        model.findNotice
          ? h.div.class("raw-find-notice").children(model.findNotice)
          : null,
      ),
    );
}

export function renderMultiCursorBar(
  h: Html.H<Msg>,
  model: Model,
  activeText: string,
) {
  const count = model.editorCursors.length;
  if (count <= 1) return null;
  const lines = cursorsToDistinctLines(activeText, model.editorCursors);
  const draft = model.multiBatchDraft;
  const trimmed = draft.trim();
  const submitSmartDraft = (): Msg => {
    if (!trimmed) return Msg.ApplyMultiBatchOp({ action: "addTag", value: "" });
    if (trimmed.startsWith("-")) {
      return Msg.ApplyMultiBatchOp({ action: "removeTag", value: trimmed.slice(1) });
    }
    if (trimmed.startsWith("#")) {
      return Msg.ApplyMultiBatchOp({ action: "addTag", value: trimmed });
    }
    if (parseRef(trimmed)) {
      return Msg.ApplyMultiBatchOp({ action: "addXref", value: trimmed });
    }
    return Msg.ApplyMultiBatchOp({ action: "addTag", value: trimmed });
  };

  return h.div
    .class("raw-mc-bar", model.findOpen && "is-stacked")
    .attr("role", "toolbar")
    .attr("aria-label", `Multi-cursor batch actions (${count} cursors)`)
    .children(
      h.div.class("raw-mc-row").children(
        h.span.class("raw-mc-badge").children(
          h.span.class("raw-mc-dot").attr("aria-hidden", "true"),
          `${count} cursors`,
          lines.length !== count ? h.span.class("raw-mc-sub").children(`(${lines.length}L)`) : null,
        ),
        h.div.class("raw-mc-input-box").children(
          h.input
            .ref(MultiBatchInputRef)
            .class("raw-mc-input")
            .attr("type", "text")
            .attr("spellcheck", "false")
            .attr("autocomplete", "off")
            .attr("placeholder", "#tag, -#tag, or ROM.8.28…")
            .attr("aria-label", "Batch tag or cross-reference value")
            .value(draft)
            .on("input", ({ value }) => Msg.SetMultiBatchDraft({ value }))
            .on(
              "keydown",
              ({ key, composing }) => {
                if (composing) return undefined;
                if (key === "Enter") return submitSmartDraft();
                if (key === "Escape") return Msg.ClearMultiCursors({});
                return undefined;
              },
              { preventDefault: true },
            ),
        ),
        h.div.class("raw-mc-actions").children(
          h.button
            .class("raw-mc-btn is-primary")
            .attr("type", "button")
            .attr("title", "Add #tag to all targeted notes & marks (Enter)")
            .on("click", Msg.ApplyMultiBatchOp({ action: "addTag", value: draft }))
            .children("+ Tag"),
          h.button
            .class("raw-mc-btn")
            .attr("type", "button")
            .attr("title", "Remove #tag from all targeted notes & marks")
            .on("click", Msg.ApplyMultiBatchOp({ action: "removeTag", value: trimmed.replace(/^-/, "") }))
            .children("− Tag"),
          h.button
            .class("raw-mc-btn")
            .attr("type", "button")
            .attr("title", "Add xref -> REF on all targeted passages")
            .on("click", Msg.ApplyMultiBatchOp({ action: "addXref", value: draft }))
            .children(icon(h, I.arrow, 11), "Ref"),
        ),
        h.span.class("raw-mc-sep").attr("aria-hidden", "true"),
        h.div.class("raw-mc-swatches").attr("role", "group").attr("aria-label", "Highlight all targeted passages").children(
          ...SWATCHES.map((style) =>
            h.button
              .key(`mcsw:${style}`)
              .class("raw-mc-swatch", `sw-${style}`)
              .attr("type", "button")
              .attr("aria-label", `Mark all ${style}`)
              .attr("title", `Mark all targeted passages ${style}`)
              .on("click", Msg.ApplyMultiBatchOp({ action: "addMark", value: style })),
          ),
        ),
        h.span.class("raw-mc-sep").attr("aria-hidden", "true"),
        h.div.class("raw-mc-utils").children(
          h.button
            .class("raw-mc-btn")
            .attr("type", "button")
            .attr("title", "Stamp today's [date] on all targeted statements")
            .on("click", Msg.ApplyMultiBatchOp({ action: "stampDate", value: todayIsoDate() }))
            .children("Today"),
          h.button
            .class("raw-mc-btn")
            .attr("type", "button")
            .attr("title", "Snap all cursors to end of line")
            .on("click", Msg.MultiCursorSnapLineEnds())
            .children("Ends"),
          h.button
            .class("raw-find-ico-btn")
            .attr("type", "button")
            .attr("aria-label", "Exit multi-cursor mode")
            .attr("title", "Single cursor (Esc)")
            .on("click", Msg.ClearMultiCursors({}))
            .children(icon(h, I.close, 13)),
        ),
      ),
      model.multiBatchNotice
        ? h.div.class("raw-mc-notice").children(model.multiBatchNotice)
        : null,
    );
}
