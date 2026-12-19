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
  applyMultiDelete,
  applyMultiEnter,
  applyMultiIndent,
  applyMultiMoveLines,
  applyMultiInsert,
  copyMultiCursorText,
  cursorsForLinesAtEnd,
  cursorsToDistinctLines,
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
import { CopyToClipboard, ScrollRawFindMatch } from "../storage";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  type AppUpdate,
  FindInputRef,
  I,
  icon,
  type Model,
  Msg,
  MultiBatchInputRef,
  ReplaceInputRef,
  resetRawEscape,
  ScriptEditorRef,
  SWATCHES,
} from "./def";
import { commitSourceChange, getActiveEditorText, scopeDraftKey, spliceScopedScript } from "./script-scope";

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
  | "ApplyMultiBatchOp";

let pendingAltClickPrev: CursorRange | null = null;

export function readRawEditorSelection(): CursorRange | null {
  if (typeof document === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
  if (!ta) return null;
  return { anchor: ta.selectionStart ?? 0, head: ta.selectionEnd ?? 0 };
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

function commitMultiCursorTextEdit(
  $: AppUpdate,
  nextActiveText: string,
  nextCursors: readonly CursorRange[],
  opts: {
    readonly focusEditor?: boolean;
    readonly batchNotice?: string | null;
    readonly clearBatchDraft?: boolean;
    readonly extraCmds?: readonly AppCmd[];
  } = {},
) {
  const normalized = normalizeCursors(nextActiveText.length, nextCursors);
  const activeCursors = normalized.length > 1 ? [...normalized] : [];
  const primary = normalized[normalized.length - 1] ?? { anchor: 0, head: 0 };
  const isScoped = $.model.scriptScope !== "all";
  const key = scopeDraftKey($.model.scriptScope, $.model.currentChapter);
  const existingBase =
    isScoped &&
    $.model.chapterEditorDraft &&
    $.model.chapterEditorDraft.chapter === key &&
    $.model.chapterEditorDraft.sourceSnapshot === $.model.source
      ? $.model.chapterEditorDraft.baseSource
      : isScoped
        ? spliceScopedScript($.model.source, $.model.scriptScope, $.model.currentChapter, "")
        : "";
  const nextSource = isScoped
    ? spliceScopedScript(existingBase, $.model.scriptScope, $.model.currentChapter, nextActiveText)
    : nextActiveText;
  const cmds: AppCmd[] = [
    ...syncPrimaryCursorCmds(normalized, Boolean(opts.focusEditor)),
    ...(opts.extraCmds ?? []),
  ];
  return commitSourceChange(
    $,
    {
      source: nextSource,
      presetId: "saved",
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
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      multiBatchDraft: opts.clearBatchDraft ? "" : $.model.multiBatchDraft,
      multiBatchNotice: opts.batchNotice !== undefined ? opts.batchNotice : null,
    },
    { extraCmds: cmds },
  );
}

function applyMultiEdit(
  $: AppUpdate,
  edit: (activeText: string, cursors: readonly CursorRange[]) => MultiEditResult,
) {
  if ($.model.editorCursors.length <= 1) return $.model;
  const edited = edit(getActiveEditorText($.model), $.model.editorCursors);
  return commitMultiCursorTextEdit($, edited.text, edited.cursors);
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

export const scriptFindMcHandlers: AppHandlerMap<ScriptFindMcMsgTag> = {
  OpenScriptFind: ($, { withReplace }) => {
    const selectedQuery = readSelectedEditorQuery();
    const nextQuery = selectedQuery ?? $.model.findQuery;
    const expandReplace = withReplace || $.model.findReplaceExpanded;
    const focusReplace = withReplace && nextQuery.length > 0 && !selectedQuery;
    const targetRef = focusReplace ? ReplaceInputRef : FindInputRef;
    const targetLen = focusReplace ? $.model.findReplace.length : nextQuery.length;
    const cmds: AppCmd[] = [
      HtmlCommand.focus(targetRef, () => Msg.Noop()),
      HtmlCommand.select(targetRef, () => Msg.Noop(), { start: 0, end: targetLen }),
    ];
    if (nextQuery.length > 0) {
      cmds.push(ScrollRawFindMatch.make({ smooth: false }));
    }
    return $.evolve({
      findOpen: true,
      findReplaceExpanded: expandReplace,
      findQuery: nextQuery,
      findActiveIndex: 0,
      findNotice: null,
      // Always search/replace across the complete `.leaf` script so author renames & regex cover the whole file.
      scriptScope: "all" as const,
      chapterEditorDraft: null,
      openPanel: $.model.openPanel === "scope" || $.model.openPanel === "order" ? ("none" as const) : $.model.openPanel,
      editorCompleteOpen: false,
    }).run(...cmds);
  },
  CloseScriptFind: ($) => {
    resetRawEscape();
    return $.evolve({
      findOpen: false,
      findNotice: null,
    }).run(HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()));
  },
  ToggleScriptFindReplace: ($) => {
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
    const step = $.evolve({
      findQuery: value,
      findActiveIndex: 0,
      findNotice: null,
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
    const step = $.evolve({
      ...patch,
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
    return $.evolve({
      findActiveIndex: nextIdx,
      findNotice: null,
    }).run(ScrollRawFindMatch.make({ smooth: true }));
  },
  ReplaceScriptFindCurrent: ($) => {
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const text = $.model.scriptScope !== "all" ? $.model.source : getActiveEditorText($.model);
    const res = findAllMatches(text, opts);
    if (res.error || res.matches.length === 0) return $.model;
    const idx = ((($.model.findActiveIndex % res.matches.length) + res.matches.length) % res.matches.length);
    const replaced = replaceMatchAt(text, res.matches[idx], $.model.findReplace, opts);
    if (replaced.error || replaced.text === text) return $.model;

    const nextMatches = findAllMatches(replaced.text, opts).matches;
    const nextIdx = nextMatches.length > 0 ? Math.min(idx, nextMatches.length - 1) : 0;
    return commitSourceChange(
      $,
      {
        source: replaced.text,
        scriptScope: "all" as const,
        chapterEditorDraft: null,
        presetId: "saved",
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
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const res = replaceAllMatches($.model.source, $.model.findReplace, opts);
    if (res.error || res.count === 0) {
      return $.evolve({
        findNotice: res.error ? null : "No matches to replace",
      });
    }
    const plural = res.count === 1 ? "" : "s";
    return commitSourceChange(
      $,
      {
        source: res.text,
        scriptScope: "all" as const,
        chapterEditorDraft: null,
        presetId: "saved",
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
    applyMultiEdit($, (activeText, cursors) => applyMultiMoveLines(activeText, cursors, direction)),
  MultiCursorMove: ($, { key, shift, word, lineBoundary }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const moved = moveMultiCursors(getActiveEditorText($.model), $.model.editorCursors, key, {
      shift,
      word,
      lineBoundary,
    });
    return applyCursorSelection($, moved, {
      focusEditor: false,
      closeComplete: false,
      clearNotice: false,
      fallbackCursor: 0,
    });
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
      batchNotice: notice,
      clearBatchDraft: action === "addTag" || action === "removeTag" || action === "addXref",
    });
  },
};

export function renderRawFindWidget(
  h: Html.H<Msg>,
  model: Model,
  matchCount: number,
  activeIdx: number,
  truncated: boolean,
  regexError: string | null,
) {
  const hasQuery = model.findQuery.length > 0;
  const counterText = regexError
    ? "Invalid regex"
    : !hasQuery
      ? ""
      : matchCount === 0
        ? "No results"
        : `${activeIdx + 1} of ${truncated ? `${matchCount}+` : matchCount}`;

  return h.div
    .class("raw-find-widget", model.findReplaceExpanded && "has-replace")
    .attr("role", "search")
    .attr("aria-label", "Find and replace in .leaf script")
    .children(
      h.button
        .class("raw-find-expand", model.findReplaceExpanded && "is-open")
        .attr("type", "button")
        .attr("aria-expanded", model.findReplaceExpanded ? "true" : "false")
        .attr("aria-label", model.findReplaceExpanded ? "Hide replace" : "Show replace")
        .attr(
          "title",
          model.findReplaceExpanded
            ? "Hide replace"
            : `Toggle replace (${formatShortcutCombo("mod+alt+f")})`,
        )
        .on("click", Msg.ToggleScriptFindReplace())
        .children(icon(h, I.caret, 12)),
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
        model.findReplaceExpanded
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
          lines.length !== count ? h.span.class("raw-mc-sub").children(`· ${lines.length}L`) : null,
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
