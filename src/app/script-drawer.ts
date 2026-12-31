import { Command, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  AnimateSpreadFlip,
  ConvertDraftsWithWasm,
  EnsureConvertSearchReady,
  FetchColdBackupHistory,
  FlashRawFormatNotice,
  FormatWithWasm,
  LoadSearchPack,
  LoadSkillMd,
  LoadStudyTools,
  OrderWithWasm,
  PreserveRawPosition,
  ScrollActiveIntelliSenseItem,
  ScrollRawToLine,
  syncRawJumpFab,
  SyncRawJumpFab,
} from "../storage";
import { expandRefToVerses, humanRefLabel, parseRef, routeBibleChainUrl, type Translation } from "../core/bible";
import { findAllMatches } from "../core/find-replace";
import { buildLineCursorMap, cursorsToDistinctLines } from "../core/multi-cursor";
import { formatShortcutCombo, resolveShortcutCombo } from "../core/shortcuts";
import { formatDocument } from "../core/format";
import { mergeLeafForSync } from "../core/sync-merge";
import { tokenizeScript } from "../core/highlight";
import {
  completeLeaf,
  convertDraftBlocksWasm,
  findPhraseSpan,
  isWasmReady,
  isWasmSearchPackLoaded,
} from "../core/wasm-bridge";
import { orderDocument } from "../core/workspace";
import {
  demoStudyProvider,
  isSearchPackLoaded,
  nextLoadedChapter,
  prevLoadedChapter,
  VERSE_BY_REF,
} from "../demo-provider";
import {
  appendRefToChainInSource,
  batchApplyLinesInSource,
  type ChainDef,
  deleteLinesFromSource,
  formatScopedScript,
  type ParsedDocument,
  parseDocument,
  type ScopedFormatResult,
  stageDraftInSource,
  todayIsoDate,
  verifyLineInSource,
} from "../core/parser";
import type {
  CompletionResult,
  GuidedDiagnostic,
  ScriptCompleteContext,
  StudyTools,
} from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  activeSelection,
  type AppCmd,
  type AppHandlerMap,
  type AppStep,
  type AppUpdate,
  chaptersForPendingConvert,
  ConvertChainTitleInputRef,
  ConvertDraftInputRef,
  type DerivedWorkspace,
  effectiveRawChapter,
  extractXrefTargetRef,
  getCachedScriptTokens,
  getDerivedWorkspace,
  I,
  icon,
  INTELLISENSE_MAX_ITEMS,
  loadBooksForChapters,
  type Model,
  Msg,
  needsCanonicalCursorPersist,
  type OrderModeVal,
  type OverlayLayer,
  type PendingConvert,
  type PendingConvertRawEdit,
  type PendingConvertScope,
  persistCmd,
  persistSourceCmds,
  RAW_WINDOW_CHAR_THRESHOLD,
  RAW_WINDOW_LINE_SIZE,
  RawTopRef,
  renderIntelliSensePopover,
  renderTextWithAtRefs,
  resetRawEscape,
  resolveModelSplitLayout,
  ScriptEditorRef,
  type ScriptScope,
} from "./def";
import {
  activeSavedView,
  commitSourceChange,
  composeActiveRawSlice,
  currentBookCode,
  currentBookName,
  type EditableSpaceTarget,
  extractScopedScript,
  findEnclosingRefAtCursor,
  findRefBlockInText,
  getActiveEditorText,
  hasEmptyRefBlock,
  intelliSenseScope,
  isPrimarySoloRaw,
  lineStartOffset,
  nextCanonicalCursor,
  patchForTargetSource,
  resolveArtifactEditTarget,
  resolveChapterSliceLineMap,
  resolveGuiWriteTarget,
  resolveRawEditTarget,
  resolveRawLanding,
  scopeDraftKey,
  sliceTextWindow,
  snapshotCanonicalCursor,
  spliceScopedScript,
  stampLineBeforeNewlineIfEligible,
  trackUserDateRemoval,
} from "./script-scope";
import {
  buildLineMatchMap,
  CodeRowCache,
  findRawLinkAtPoint,
  measureEditorCaretAnchor,
  type RawChainLink,
  type RawRefPreview,
  renderCodeHighlightLayer,
  renderRawRefHoverPopover,
  resolveRawRefPreview,
} from "./script-overlay";
import {
  captureAltClickPrevSelection,
  consumeAltClickPrevSelection,
  findOptionsFromModel,
  readRawEditorSelection,
  recordRawHistory,
  renderMultiCursorBar,
  renderRawFindWidget,
  scriptFindMcHandlers,
  type ScriptFindMcMsgTag,
} from "./script-find-mc";
import {
  renderExportTab,
  renderImportErrorBar,
  renderMergeTab,
  renderPasteImportBar,
  renderPendingImportBar,
  renderSkillTab,
  renderYouVersionImportingBar,
  scriptImportExportHandlers,
  type ScriptImportExportMsgTag,
} from "./script-import-export";

export { lineStartOffset, renderRawRefHoverPopover, resolveRawRefPreview, type RawRefPreview };

interface OrderOptionSpec {
  readonly mode: OrderModeVal;
  readonly label: string;
  readonly title: string;
  readonly icon: string;
}

const ORDER_OPTIONS: readonly OrderOptionSpec[] = [
  {
    mode: "recent",
    label: "Recent",
    title: "Most recent activity at bottom",
    icon: I.arrowDown,
  },
  {
    mode: "chronological",
    label: "Oldest",
    title: "Oldest first-study date at top",
    icon: I.arrowUp,
  },
  {
    mode: "canonical",
    label: "Canonical",
    title: "Bible order, Genesis → Revelation",
    icon: I.book,
  },
];

/** Incremental row memo for the single live Raw `.leaf` editor highlight layer. */
const rawRowCache = new CodeRowCache();

let cachedFmtSource = "";
let cachedFmtMode: OrderModeVal = "recent";
let cachedFmtPreserve = false;
let cachedNeedsFormat = false;

function computeNeedsFormat(source: string, mode: OrderModeVal, preserveLines: boolean): boolean {
  if (source === cachedFmtSource && mode === cachedFmtMode && preserveLines === cachedFmtPreserve) {
    return cachedNeedsFormat;
  }
  const norm = (s: string) => s.replace(/\r\n/g, "\n").trim();
  let dirty = false;
  if (norm(source).length > 0) {
    try {
      const target = preserveLines ? formatDocument(source) : orderDocument(source, mode);
      dirty = norm(source) !== norm(target);
    } catch {
      dirty = false;
    }
  }
  cachedFmtSource = source;
  cachedFmtMode = mode;
  cachedFmtPreserve = preserveLines;
  cachedNeedsFormat = dirty;
  return dirty;
}

let cachedScopedFmtFull = "";
let cachedScopedFmtSlice = "";
let cachedScopedFmtMode: OrderModeVal = "recent";
let cachedScopedFmtRes: ScopedFormatResult = {
  text: "",
  changed: false,
  preserveLines: false,
  hasConvertDrafts: false,
};

function computeScopedFormat(
  fullSource: string,
  sliceText: string,
  mode: OrderModeVal,
): ScopedFormatResult {
  if (
    fullSource === cachedScopedFmtFull &&
    sliceText === cachedScopedFmtSlice &&
    mode === cachedScopedFmtMode
  ) {
    return cachedScopedFmtRes;
  }
  let res: ScopedFormatResult = {
    text: sliceText,
    changed: false,
    preserveLines: false,
    hasConvertDrafts: false,
  };
  if (sliceText.trim().length > 0) {
    try {
      res = formatScopedScript(fullSource, sliceText, mode);
    } catch {
      res = { text: sliceText, changed: false, preserveLines: false, hasConvertDrafts: false };
    }
  }
  cachedScopedFmtFull = fullSource;
  cachedScopedFmtSlice = sliceText;
  cachedScopedFmtMode = mode;
  cachedScopedFmtRes = res;
  return res;
}

let cachedStampText = "";
let cachedStampLinesKey = "";
let cachedStampActor = "";
let cachedStampToday = "";
let cachedCanStampToday = false;

function computeCanStampToday(
  activeText: string,
  lines: readonly number[],
  actor: string,
  todayIso: string,
): boolean {
  if (!activeText || lines.length === 0 || !isWasmReady()) return false;
  const linesKey = lines.join(",");
  if (
    activeText === cachedStampText &&
    linesKey === cachedStampLinesKey &&
    actor === cachedStampActor &&
    todayIso === cachedStampToday
  ) {
    return cachedCanStampToday;
  }
  let stampable = false;
  try {
    stampable = batchApplyLinesInSource(activeText, lines, "stampDate", todayIso, actor, todayIso) !== activeText;
  } catch {
    stampable = false;
  }
  cachedStampText = activeText;
  cachedStampLinesKey = linesKey;
  cachedStampActor = actor;
  cachedStampToday = todayIso;
  cachedCanStampToday = stampable;
  return stampable;
}

function scopedViewDisplayLabel(model: Model): string | null {
  if (model.scriptScope === "all") return null;
  const rawChapter = effectiveRawChapter(model);
  if (model.scriptScope === "chapter") return humanRefLabel(rawChapter);
  if (model.scriptScope === "book") return currentBookName(rawChapter);
  return activeSavedView(model)?.name || "current view";
}

function resolveScopedSpliceBase(
  model: Model,
  activeText: string,
  viewQuery: string | null,
): string {
  const editTarget = resolveRawEditTarget(model);
  const fullSource = editTarget?.source ?? model.source;
  const targetId = editTarget?.id ?? "__primary__";
  const rawChapter = effectiveRawChapter(model);
  const extracted = extractScopedScript(
    fullSource,
    model.scriptScope,
    rawChapter,
    viewQuery,
    model.translation,
  ).text;
  if (activeText !== extracted) {
    const key = `${targetId}:${scopeDraftKey(model.scriptScope, rawChapter, viewQuery)}`;
    if (
      model.chapterEditorDraft &&
      model.chapterEditorDraft.chapter === key &&
      model.chapterEditorDraft.sourceSnapshot === fullSource
    ) {
      return model.chapterEditorDraft.baseSource;
    }
  }
  return fullSource;
}

function runFormatSource($: AppUpdate) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) {
    return $.evolve({
      rawFormatNotice: "Read-only view — focus My notes or a single custom space to format",
    }).run(FlashRawFormatNotice.make().pipe(Command.map(() => Msg.ClearRawFormatNotice())));
  }
  const nextOpenPanel = $.model.openPanel;
  const isScoped = resolveModelSplitLayout($.model).showsRaw && $.model.scriptScope !== "all";
  const scopeLabel = isScoped ? scopedViewDisplayLabel($.model) : null;
  const rawChapter = effectiveRawChapter($.model);
  if (isScoped) {
    const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
    const activeText = getActiveEditorText($.model);
    const spliceBase = resolveScopedSpliceBase($.model, activeText, viewQuery);
    try {
      const res = formatScopedScript(editTarget.source, activeText, $.model.orderMode);
      const nextSource = res.changed
        ? spliceScopedScript(
            spliceBase,
            $.model.scriptScope,
            rawChapter,
            res.text,
            viewQuery,
            $.model.translation,
          )
        : editTarget.source;
      return applyFormattedSource($, nextSource, nextOpenPanel, res.preserveLines, scopeLabel);
    } catch {
      return $.run(
        FormatWithWasm.make({
          source: editTarget.source,
          mode: $.model.orderMode,
          sliceText: activeText,
          scope: $.model.scriptScope,
          currentChapter: rawChapter,
          viewQuery,
          translation: $.model.translation,
          spliceBase,
        }).pipe(Command.map((source) => Msg.FormattedSource({ source }))),
      );
    }
  }
  try {
    const parsed = parseDocument(editTarget.source);
    const preserveLines =
      parsed.diagnostics.some((d) => d.severity === "error") || hasEmptyRefBlock(editTarget.source);
    const nextSource = preserveLines
      ? formatDocument(editTarget.source)
      : orderDocument(editTarget.source, $.model.orderMode);
    return applyFormattedSource($, nextSource, nextOpenPanel, preserveLines, null);
  } catch {
    return $.run(
      FormatWithWasm.make({ source: editTarget.source, mode: $.model.orderMode }).pipe(
        Command.map((source) => Msg.FormattedSource({ source })),
      ),
    );
  }
}

function runConvertDraftBlocks($: AppUpdate, targetLine?: number) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) {
    return $.evolve({
      rawFormatNotice: "Read-only view — focus My notes or a single custom space to convert drafts",
    }).run(FlashRawFormatNotice.make().pipe(Command.map(() => Msg.ClearRawFormatNotice())));
  }
  const wantsScoped = targetLine === undefined && resolveModelSplitLayout($.model).showsRaw && $.model.scriptScope !== "all";
  let snap = editTarget.source;
  let scopedTarget: PendingConvertScope | null = null;
  if (wantsScoped) {
    const scope = $.model.scriptScope as "chapter" | "book" | "view";
    const viewQuery = scope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
    const activeSlice = getActiveEditorText($.model);
    const sliceHasDraft = parseDocument(activeSlice).diagnostics.some((d) => d.code === "W007");
    if (sliceHasDraft) {
      snap = activeSlice;
      const spliceBase = resolveScopedSpliceBase($.model, snap, viewQuery);
      scopedTarget = {
        scope,
        currentChapter: effectiveRawChapter($.model),
        viewQuery,
        translation: $.model.translation,
        headerSource: editTarget.source,
        spliceBase,
      };
    }
  }
  const parsedSnap = parseDocument(snap);
  const draftLines = parsedSnap.drafts.map((d) => d.line);
  const initialIdx =
    targetLine !== undefined
      ? Math.max(0, draftLines.indexOf(targetLine))
      : 0;
  const activeTargetLine =
    draftLines.length > 0 ? draftLines[initialIdx] : (targetLine ?? null);
  const stepAfterApply = targetLine === undefined && draftLines.length > 1;
  return $.evolve({ openPanel: "none" as const }).run(
    ConvertDraftsWithWasm.make({
      source: snap,
      activeTranslation: $.model.translation,
      today: todayIsoDate(),
      hint: "",
      headerSource: scopedTarget?.headerSource ?? null,
      targetLine: activeTargetLine,
    }).pipe(
      Command.map((res) =>
        Msg.ConvertPreviewReady({
          mode: "inline",
          filename: null,
          rawSource: snap,
          hint: "",
          keepProse: false,
          targetLine: activeTargetLine,
          draftLines,
          draftIndex: initialIdx,
          stepAfterApply,
          excludedArtifactIndices: [],
          hintOpen: false,
          draftText: res.focusedDraft?.text ?? "",
          anchorRef: null,
          evidenceRefs: [],
          scopedTarget,
          dateOverride: null,
          ...res,
        }),
      ),
    ),
  );
}

function extractMarkPhrase(preview: string): { readonly quote: string; readonly style: string } | null {
  const m = /^\s*mark\s+(gold|blue|green|pink|purple|orange|underline)\s+"([^"]+)"/im.exec(preview);
  return m ? { style: m[1].toLowerCase(), quote: m[2] } : null;
}

function convertAttachmentVerseRef(art: {
  readonly kind: string;
  readonly ref: string;
  readonly preview: string;
}): string {
  if (art.kind === "xref") {
    return extractXrefTargetRef(art.preview) ?? art.ref;
  }
  return art.ref;
}

function buildNextDraftPending(
  $: AppUpdate,
  targetSource: string,
  preferredIdx: number,
  allowSameIfUnmatched: boolean,
  stepAfterApply: boolean,
): PendingConvert | null {
  const nextDraftLines = parseDocument(targetSource).drafts.map((d) => d.line);
  if (nextDraftLines.length === 0) return null;
  if (!stepAfterApply && !allowSameIfUnmatched) return null;
  if (preferredIdx < 0 || preferredIdx >= nextDraftLines.length) return null;
  const nextLine = nextDraftLines[preferredIdx];
  try {
    const nextRes = convertDraftBlocksWasm(targetSource, {
      activeTranslation: $.model.translation,
      today: todayIsoDate(),
      hint: "",
      keepProse: false,
      targetLine: nextLine,
    });
    if (!stepAfterApply && allowSameIfUnmatched && nextRes.artifacts.length > 0) {
      return null;
    }
    return {
      mode: "inline",
      filename: null,
      rawSource: targetSource,
      hint: "",
      keepProse: false,
      preview: nextRes.preview,
      nextSource: nextRes.source,
      convertedBlocks: nextRes.convertedBlocks,
      convertedArtifacts: nextRes.convertedArtifacts,
      remainingBlocks: nextRes.remainingBlocks,
      changed: nextRes.changed,
      hasElidedProse: nextRes.hasElidedProse,
      paraphraseLinks: [...nextRes.paraphraseLinks],
      evidenceCandidates: [...nextRes.evidenceCandidates],
      focusedDraft: nextRes.focusedDraft ?? null,
      artifacts: [...nextRes.artifacts],
      excludedArtifactIndices: [],
      hintOpen: false,
      targetLine: nextLine,
      draftLines: nextDraftLines,
      draftIndex: preferredIdx,
      stepAfterApply: stepAfterApply && nextDraftLines.length > 1,
      draftText: nextRes.focusedDraft?.text ?? "",
      anchorRef: null,
      evidenceRefs: [],
      scopedTarget: null,
      effectiveDate: nextRes.effectiveDate ?? nextRes.focusedDraft?.date ?? todayIsoDate(),
      dateOverride: null,
    };
  } catch {
    return null;
  }
}

function captureSpreadTops(): Array<{ readonly ref: string; readonly top: number }> {
  if (typeof document === "undefined") return [];
  const els = document.querySelectorAll<HTMLElement>(".convert-spread-passage[data-spread-ref]");
  const tops: Array<{ readonly ref: string; readonly top: number }> = [];
  for (const el of els) {
    const ref = el.getAttribute("data-spread-ref");
    if (ref) tops.push({ ref, top: el.getBoundingClientRect().top });
  }
  return tops;
}

function withSpreadFlipCmd(step: AppStep, tops: ReadonlyArray<{ readonly ref: string; readonly top: number }>): AppStep {
  if (tops.length < 2) return step;
  const cmd = AnimateSpreadFlip.make({ tops }).pipe(Command.map(() => Msg.Noop()));
  return "run" in step && typeof step.run === "function" ? step.run(cmd) : step;
}

export function commitSpreadDragOnPointerUp($: AppUpdate): AppStep {
  const p = $.model.pendingConvert;
  const from = p?.dragIndex;
  if (!p || !p.anchorRef || from == null) return $.model;
  const to = p.dragOverIndex ?? from;
  if (to === from) {
    return $.evolve({
      pendingConvert: { ...p, dragIndex: null, dragOverIndex: null },
    });
  }
  type Entry = { readonly ref: string; readonly rel: "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see" };
  const pinned: Entry[] = [
    { ref: p.anchorRef, rel: "see" },
    ...(p.evidenceRefs ?? []),
  ];
  if (from < 0 || from >= pinned.length || to < 0 || to >= pinned.length) {
    return $.evolve({
      pendingConvert: { ...p, dragIndex: null, dragOverIndex: null },
    });
  }
  const tops = captureSpreadTops();
  const reordered = [...pinned];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(to, 0, moved);
  const [first, ...rest] = reordered;
  return withSpreadFlipCmd(
    recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: first.ref,
      evidenceRefs: rest,
      dragIndex: null,
      dragOverIndex: null,
    }),
    tops,
  );
}

function recomputePendingConvert(
  $: AppUpdate,
  next: {
    readonly hint: string;
    readonly keepProse: boolean;
    readonly draftText: string;
    readonly anchorRef: string | null;
    readonly evidenceRefs: ReadonlyArray<{
      readonly ref: string;
      readonly rel: "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";
    }>;
    readonly targetLine?: number | null;
    readonly draftIndex?: number;
    readonly syncDraftTextFromFocused?: boolean;
    readonly dateOverride?: string | null;
    readonly dragIndex?: number | null;
    readonly dragOverIndex?: number | null;
  },
) {
  const p = $.model.pendingConvert;
  if (!p) return $.model;
  const baseRawSource = p.mode === "brainstorm" ? next.draftText : p.rawSource;
  const baseDraftLines = p.draftLines ? [...p.draftLines] : [];
  const baseScopedTarget = p.scopedTarget ?? null;
  const targetLine =
    next.targetLine !== undefined ? (next.targetLine ?? undefined) : (p.targetLine ?? undefined);
  const nextDraftIndex = next.draftIndex ?? p.draftIndex ?? 0;
  const nextHintOpen = next.targetLine !== undefined ? false : Boolean(p.hintOpen || next.hint.trim().length > 0);
  const nextDateOverride =
    next.dateOverride !== undefined
      ? next.dateOverride
      : next.targetLine !== undefined
        ? null
        : (p.dateOverride ?? null);

  if (p.mode === "brainstorm" && !next.draftText.trim() && !next.hint.trim() && !next.anchorRef) {
    return $.evolve({
      pendingConvert: {
        ...p,
        rawSource: next.draftText,
        hint: next.hint,
        hintOpen: nextHintOpen,
        keepProse: next.keepProse,
        draftText: next.draftText,
        anchorRef: null,
        evidenceRefs: [],
        preview: "",
        nextSource: "",
        convertedBlocks: 0,
        convertedArtifacts: 0,
        remainingBlocks: 0,
        changed: false,
        hasElidedProse: false,
        paraphraseLinks: [],
        evidenceCandidates: [],
        focusedDraft: null,
        artifacts: [],
        excludedArtifactIndices: [],
        dateOverride: nextDateOverride,
        effectiveDate: nextDateOverride ?? p.effectiveDate ?? todayIsoDate(),
      },
    });
  }

  const inputSource =
    p.mode === "inline"
      ? baseRawSource
      : wrapRawDraftDoc(baseRawSource, activeHumanActor($.model), p.rawEdit?.preservedTags);
  const headerSource = p.mode === "inline" ? (baseScopedTarget?.headerSource ?? undefined) : undefined;
  const humanAnchored = Boolean(next.anchorRef);
  try {
    const res = convertDraftBlocksWasm(inputSource, {
      activeTranslation: $.model.translation,
      today: todayIsoDate(),
      hint: next.hint,
      keepProse: next.keepProse,
      headerSource,
      targetLine,
      draftText: next.syncDraftTextFromFocused ? undefined : next.draftText,
      anchorRef: next.anchorRef ?? undefined,
      evidenceRefs: next.evidenceRefs,
      humanAnchored,
      dateOverride: nextDateOverride ?? undefined,
    });
    const resolvedDraftText = next.syncDraftTextFromFocused
      ? (res.focusedDraft?.text ?? "")
      : next.draftText;
    const nextPending: PendingConvert = {
      ...p,
      rawSource: baseRawSource,
      scopedTarget: baseScopedTarget,
      draftLines: baseDraftLines,
      hint: next.hint,
      hintOpen: nextHintOpen,
      keepProse: next.keepProse,
      targetLine: targetLine ?? null,
      draftIndex: nextDraftIndex,
      artifacts: [...res.artifacts],
      excludedArtifactIndices: [],
      draftText: resolvedDraftText,
      anchorRef: next.anchorRef,
      evidenceRefs: [...next.evidenceRefs],
      preview: res.preview,
      nextSource: res.source,
      convertedBlocks: res.convertedBlocks,
      convertedArtifacts: res.convertedArtifacts,
      remainingBlocks: res.remainingBlocks,
      changed: res.changed,
      hasElidedProse: res.hasElidedProse,
      paraphraseLinks: [...res.paraphraseLinks],
      evidenceCandidates: [...res.evidenceCandidates],
      focusedDraft: res.focusedDraft ?? (next.syncDraftTextFromFocused ? null : (p.focusedDraft ?? null)),
      effectiveDate: res.effectiveDate ?? res.focusedDraft?.date ?? nextDateOverride ?? todayIsoDate(),
      dateOverride: nextDateOverride,
      ...(next.dragIndex !== undefined ? { dragIndex: next.dragIndex } : {}),
      ...(next.dragOverIndex !== undefined ? { dragOverIndex: next.dragOverIndex } : {}),
    };
    const bookCmds = loadBooksForChapters(chaptersForPendingConvert(nextPending), $.model.translation);
    const evolved = $.evolve({ pendingConvert: nextPending });
    return bookCmds.length > 0 ? evolved.run(...bookCmds) : evolved;
  } catch {
    return $.evolve({
      pendingConvert: {
        ...p,
        rawSource: baseRawSource,
        scopedTarget: baseScopedTarget,
        draftLines: baseDraftLines,
        hint: next.hint,
        hintOpen: nextHintOpen,
        keepProse: next.keepProse,
        targetLine: targetLine ?? null,
        draftIndex: nextDraftIndex,
        excludedArtifactIndices: [],
        draftText: next.draftText,
        anchorRef: next.anchorRef,
        evidenceRefs: [...next.evidenceRefs],
      },
    }).run(
      ConvertDraftsWithWasm.make({
        source: inputSource,
        activeTranslation: $.model.translation,
        today: todayIsoDate(),
        hint: next.hint,
        keepProse: next.keepProse,
        headerSource: headerSource ?? null,
        targetLine: targetLine ?? null,
        draftText: next.syncDraftTextFromFocused ? null : (next.draftText || null),
        anchorRef: next.anchorRef,
        evidenceRefs: [...next.evidenceRefs],
        humanAnchored,
        dateOverride: nextDateOverride,
      }).pipe(
        Command.map((res) =>
          Msg.ConvertPreviewReady({
            mode: p.mode,
            filename: p.filename,
            rawSource: baseRawSource,
            hint: next.hint,
            hintOpen: nextHintOpen,
            keepProse: next.keepProse,
            targetLine: targetLine ?? null,
            draftLines: baseDraftLines,
            draftIndex: nextDraftIndex,
            stepAfterApply: Boolean(p.stepAfterApply),
            excludedArtifactIndices: [],
            draftText: next.syncDraftTextFromFocused ? (res.focusedDraft?.text ?? "") : next.draftText,
            anchorRef: next.anchorRef,
            evidenceRefs: [...next.evidenceRefs],
            scopedTarget: baseScopedTarget,
            dateOverride: nextDateOverride,
            ...res,
          }),
        ),
      ),
    );
  }
}

function countRefBlocks(text: string): number {
  let count = 0;
  let lineStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (lineStart && ch === 64) {
      count++;
      lineStart = false;
    } else if (ch === 10) {
      lineStart = true;
    } else if (lineStart && ch !== 13) {
      lineStart = false;
    }
  }
  return count;
}

let cachedGuideKey: {
  readonly source: string;
  readonly diagnostics: ParsedDocument["diagnostics"];
  readonly activeLine: number | undefined;
  readonly currentChapter: string;
  readonly todayIso: string;
  readonly activeActor: string;
} | null = null;
let cachedGuideVal: readonly GuidedDiagnostic[] = [];

/** 1-based line number of `offset` in `text` (no per-render line array allocation). */
function lineNumberAt(text: string, offset: number): number {
  const end = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < end; i = text.indexOf("\n", i + 1)) line++;
  return line;
}
let tabMovesFocus = false;

function getCachedGuidedDiagnostics(
  source: string,
  primaryDoc: ParsedDocument,
  activeLine: number | undefined,
  currentChapter: string,
  todayIso: string,
  activeActor: string,
  tools: StudyTools | null,
): readonly GuidedDiagnostic[] {
  if (!tools || primaryDoc.diagnostics.length === 0) return [];
  const k = cachedGuideKey;
  if (
    k &&
    k.source === source &&
    k.diagnostics === primaryDoc.diagnostics &&
    k.activeLine === activeLine &&
    k.currentChapter === currentChapter &&
    k.todayIso === todayIso &&
    k.activeActor === activeActor
  ) {
    return cachedGuideVal;
  }
  cachedGuideKey = { source, diagnostics: primaryDoc.diagnostics, activeLine, currentChapter, todayIso, activeActor };
  cachedGuideVal = tools.guideDocumentDiagnostics(source, primaryDoc.diagnostics, {
    activeLine,
    currentChapter,
    todayIso,
    activeActor,
  });
  return cachedGuideVal;
}

/**
 * Returns true when `cursor` sits on a blank/whitespace-only line; single-source Rust
 * `completeLeaf(..., manual: false)` decides whether to suggest statements or stay silent.
 */
function isWhitespaceOnlyLine(text: string, cursor: number): boolean {
  const c = Math.max(0, Math.min(cursor, text.length));
  const lineStart = c === 0 ? 0 : text.lastIndexOf("\n", c - 1) + 1;
  const lineEndRaw = text.indexOf("\n", c);
  return text.slice(lineStart, lineEndRaw < 0 ? text.length : lineEndRaw).trim().length === 0;
}

function buildScriptCompleteContext(
  source: string,
  layers: readonly OverlayLayer[],
  translation: Translation,
  currentChapter: string,
  activeActor: string,
  primaryEnabled = true,
): ScriptCompleteContext {
  const ws = getDerivedWorkspace(source, layers, translation, primaryEnabled, [currentChapter]);
  return { currentChapter, tags: ws.allTags, plans: ws.allPlans, activeActor, source };
}

export function computeEditorIntelliSense(
  activeText: string,
  cursor: number,
  translation: Translation,
  scriptCtx: ScriptCompleteContext,
  scope: ScriptScope,
  todayIso: string,
  tools: StudyTools | null,
  manual: boolean,
): CompletionResult {
  const effectiveScope = intelliSenseScope(scope);
  if (tools) {
    return tools.completeScriptRich(activeText, cursor, translation, demoStudyProvider, {
      ...scriptCtx,
      scope: effectiveScope,
      todayIso,
      manual,
    });
  }
  if (!isWasmReady()) return { context: "none", label: "", items: [] };
  return completeLeaf({
    mode: "script",
    text: activeText,
    cursor,
    manual,
    scope: effectiveScope,
    currentChapter: scriptCtx.currentChapter,
    todayIso,
    activeActor: scriptCtx.activeActor ?? "human:reader",
    provider: {
      activeTranslation: translation,
      tags: scriptCtx.tags,
      plans: scriptCtx.plans,
    },
  });
}

type ScriptCoreMsgTag =
  | "VerifyLine"
  | "DeleteLines"
  | "ApplyGuideFix"
  | "ApplyAllGuideFixes"
  | "JumpToScriptLine"
  | "StepGuideSuggestion"
  | "ToggleGuideShowAll"
  | "SetScriptTab"
  | "SetScriptScope"
  | "SetRawWindowStart"
  | "EditorInput"
  | "EditorCursorMoved"
  | "EditorFocusChanged"
  | "EditorBlur"
  | "EditorCompleteMove"
  | "EditorCompleteAccept"
  | "EditorCompleteTrigger"
  | "EditorCompleteClose"
  | "SetRawRefHover"
  | "SetRawUrlHover"
  | "FormatSource"
  | "FormattedSource"
  | "ConvertDraftBlocks"
  | "OpenDraftConvert"
  | "OpenBrainstorm"
  | "OpenRawSelectionInSpread"
  | "ConvertSearchReady"
  | "StageDraftFromOmni"
  | "ConvertPreviewReady"
  | "StepConvertDraft"
  | "ToggleConvertArtifact"
  | "ToggleConvertHint"
  | "SkipConvertDraft"
  | "SetConvertHint"
  | "SetConvertDate"
  | "SetConvertDraftText"
  | "SelectConvertAnchor"
  | "PromoteConvertAnchor"
  | "ToggleConvertEvidence"
  | "CycleConvertEvidenceRel"
  | "PinConvertHintRef"
  | "MoveConvertSpreadRef"
  | "StartConvertSpreadDrag"
  | "HoverConvertSpreadDrag"
  | "ToggleConvertChain"
  | "ToggleConvertPreview"
  | "SetConvertChainTitle"
  | "ToggleConvertKeepProse"
  | "ApplyPendingConvert"
  | "StagePendingConvert"
  | "CancelPendingConvert"
  | "ClearRawFormatNotice"
  | "ApplyOrder"
  | "OrderedSource"
  | "JumpToLastTypedRef";

export type ScriptDrawerMsgTag = ScriptCoreMsgTag | ScriptFindMcMsgTag | ScriptImportExportMsgTag;

export function mapCursorAcrossFormat(prevText: string, prevCursor: number, nextText: string): number {
  const clampedPrev = Math.max(0, Math.min(Math.floor(prevCursor), prevText.length));
  if (nextText.length === 0 || clampedPrev === 0) return 0;
  if (prevText === nextText) return clampedPrev;
  if (clampedPrev === prevText.length) return nextText.length;

  const prevLines = prevText.split("\n");
  const nextLines = nextText.split("\n");

  let lineIdx = 0;
  let lineStart = 0;
  for (let i = 0; i < clampedPrev; i++) {
    if (prevText.charCodeAt(i) === 10) {
      lineIdx++;
      lineStart = i + 1;
    }
  }
  const col = clampedPrev - lineStart;
  const prevLine = prevLines[lineIdx] ?? "";
  const prevTrim = prevLine.trim();
  const prevNorm = prevTrim.startsWith("@") ? prevTrim.toUpperCase() : prevTrim;

  let targetLineIdx = Math.min(lineIdx, nextLines.length - 1);
  if (prevNorm.length > 0) {
    const matches = (idx: number): boolean => {
      if (idx < 0 || idx >= nextLines.length) return false;
      const t = nextLines[idx].trim();
      return (t.startsWith("@") ? t.toUpperCase() : t) === prevNorm;
    };
    if (!matches(targetLineIdx)) {
      const maxDelta = Math.min(40, nextLines.length);
      for (let d = 1; d <= maxDelta; d++) {
        if (matches(lineIdx - d)) {
          targetLineIdx = lineIdx - d;
          break;
        }
        if (matches(lineIdx + d)) {
          targetLineIdx = lineIdx + d;
          break;
        }
      }
    }
  }

  const targetLine = nextLines[targetLineIdx] ?? "";
  const prevIndent = prevLine.length - prevLine.trimStart().length;
  const nextIndent = targetLine.length - targetLine.trimStart().length;
  const nextCol =
    prevNorm.length > 0
      ? Math.max(0, Math.min(col + (nextIndent - prevIndent), targetLine.length))
      : Math.max(0, Math.min(col, targetLine.length));
  return lineStartOffset(nextText, targetLineIdx + 1) + nextCol;
}

function applyFormattedSource(
  $: AppUpdate,
  nextSource: string,
  openPanel = $.model.openPanel,
  preserveLines = false,
  scopeLabel: string | null = null,
) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) return $.model;
  const clearNoticeCmd = FlashRawFormatNotice.make().pipe(
    Command.map(() => Msg.ClearRawFormatNotice()),
  );
  if (nextSource === editTarget.source) {
    return $.evolve({
      openPanel,
      rawFormatNotice: scopeLabel
        ? `${scopeLabel} already formatted`
        : "Already formatted (indentation & order)",
    }).run(clearNoticeCmd);
  }
  const liveScrollEl =
    typeof document !== "undefined"
      ? document.querySelector<HTMLElement>(".raw-editor-host .code-scroll")
      : null;
  const liveTa =
    typeof document !== "undefined"
      ? document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer")
      : null;
  const savedScrollTop = liveScrollEl ? liveScrollEl.scrollTop : null;
  const wasTextareaFocused = Boolean(liveTa && document.activeElement === liveTa);
  const prevCursor =
    wasTextareaFocused && liveTa?.selectionStart !== null && liveTa?.selectionStart !== undefined
      ? liveTa.selectionStart
      : $.model.editorCursor;
  const prevActive = getActiveEditorText($.model);
  const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
  const activeText =
    $.model.scriptScope === "all"
      ? nextSource
      : extractScopedScript(nextSource, $.model.scriptScope, effectiveRawChapter($.model), viewQuery, $.model.translation).text;
  const nextCur = mapCursorAcrossFormat(prevActive, prevCursor, activeText);
  recordRawHistory(
    $.model,
    prevActive,
    [{ anchor: prevCursor, head: prevCursor }],
    nextSource,
    activeText,
    [{ anchor: nextCur, head: nextCur }],
    "discrete",
  );
  const targetPatch = patchForTargetSource($.model, editTarget, nextSource);
  const patch = {
    ...targetPatch,
    chapterEditorDraft: null,
    editorCursor: nextCur,
    rawCanonicalCursor: nextCanonicalCursor($.model, nextCur),
    editorCursors: [],
    openPanel,
    rawFormatNotice: scopeLabel
      ? preserveLines
        ? `Formatted ${scopeLabel} (indentation & syntax)`
        : `Formatted ${scopeLabel} (indentation & order)`
      : preserveLines
        ? "Formatted indentation & syntax"
        : "Formatted indentation & order",
  };
  const extraCmds: AppCmd[] =
    savedScrollTop !== null
      ? [
          PreserveRawPosition.make({
            scrollTop: savedScrollTop,
            cursor: nextCur,
            restoreSelection: wasTextareaFocused,
          }),
        ]
      : [];
  return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }), clearNoticeCmd, ...extraCmds);
}

function safeDraftFenceDelim(body: string): string {
  let colons = 3;
  for (const ln of body.split(/\r?\n/)) {
    const m = /^(:+)\s*$/.exec(ln);
    if (m && m[1].length >= colons) colons = m[1].length + 1;
  }
  return ":".repeat(colons);
}

function wrapRawDraftDoc(
  rawBody: string,
  actor: string,
  tags?: readonly string[],
): string {
  const trimmed = rawBody.trim();
  if (/^:::/m.test(trimmed)) {
    return /^\s*by\s+/im.test(trimmed) ? `${trimmed}\n` : `by ${actor}\n\n${trimmed}\n`;
  }
  const delim = safeDraftFenceDelim(trimmed);
  const tagSuffix = tags && tags.length > 0 ? ` ${tags.join(" ")}` : "";
  return `by ${actor}\n\n${delim}${tagSuffix}\n${trimmed}\n${delim}\n`;
}

function offsetToLine1Based(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

type RawSpreadExtractResult =
  | { readonly kind: "draft"; readonly line: number }
  | { readonly kind: "empty" }
  | {
      readonly kind: "spread";
      readonly startLine: number;
      readonly endLine: number;
      readonly label: string;
      readonly anchorRef: string | null;
      readonly evidenceRefs: ReadonlyArray<{
        readonly ref: string;
        readonly rel: "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";
      }>;
      readonly draftText: string;
      readonly includeChain: boolean;
      readonly chainTitle: string;
      readonly dateOverride: string | null;
      readonly preservedLines: readonly string[];
      readonly preservedTags: readonly string[];
    };

function extractRawSubsectionForSpread(
  activeText: string,
  selStartLine: number,
  selEndLine: number,
): RawSpreadExtractResult {
  const lines = activeText.split("\n");
  if (lines.length === 0 || activeText.trim().length === 0) {
    return { kind: "empty" };
  }
  const hasHeader = /^\s*by\s+/im.test(activeText);
  const parseSrc = hasHeader ? activeText : `by human:temp\n${activeText}`;
  const lineShift = hasHeader ? 0 : 1;
  const parsed = parseDocument(parseSrc);
  const unshift = (n: number) => n - lineShift;

  const drafts = parsed.drafts.map((d) => ({ ...d, line: unshift(d.line), endLine: unshift(d.endLine) }));
  const chains = parsed.chains.map((c) => ({ ...c, line: unshift(c.line), endLine: unshift(c.endLine) }));
  const artifacts = parsed.artifacts.map((a) => ({ ...a, line: unshift(a.line), endLine: unshift(a.endLine) }));

  const clampLine = (n: number) => Math.max(1, Math.min(lines.length, n));
  const sLine = clampLine(Math.min(selStartLine, selEndLine));
  const eLine = clampLine(Math.max(selStartLine, selEndLine));

  const isTopLevelBlockStart = (idx0: number): boolean => {
    const raw = lines[idx0] ?? "";
    const t = raw.trim();
    if (!t) return false;
    return !raw.startsWith(" ") && !raw.startsWith("\t");
  };

  const findAtBlockBounds = (targetLine1: number): { start: number; end: number } | null => {
    let cur = targetLine1 - 1;
    while (cur >= 0) {
      const raw = lines[cur] ?? "";
      if (raw.trim().startsWith("@")) {
        let end = cur;
        for (let k = cur + 1; k < lines.length; k++) {
          if (isTopLevelBlockStart(k)) break;
          if ((lines[k] ?? "").trim().length > 0) end = k;
        }
        return { start: cur + 1, end: end + 1 };
      }
      if (isTopLevelBlockStart(cur)) break;
      cur--;
    }
    return null;
  };

  let subStart = sLine;
  let subEnd = eLine;
  let label = "Edit selection";

  if (sLine === eLine) {
    const hitDraft = drafts.find((d) => sLine >= d.line && sLine <= d.endLine);
    if (hitDraft) {
      // If this ::: draft holds staged canonical .leaf (@REF / chain), reopen it right in the Visual Spread
      const innerLines = lines.slice(hitDraft.line, Math.max(hitDraft.line, hitDraft.endLine - 1));
      const firstInner = innerLines.map((l) => l.trim()).find((l) => l.length > 0) ?? "";
      if (firstInner.startsWith("@") || firstInner.toLowerCase().startsWith('chain "')) {
        const innerText = innerLines.join("\n");
        const innerExtracted = extractRawSubsectionForSpread(innerText, 1, Math.max(1, innerLines.length));
        if (innerExtracted.kind === "spread") {
          const openLine = lines[hitDraft.line - 1] ?? "";
          const dateMatch = /\[[^\]]*\bdate\s+(\d{4}-\d{2}-\d{2})\b[^\]]*\]/i.exec(openLine);
          return {
            ...innerExtracted,
            startLine: hitDraft.line,
            endLine: hitDraft.endLine,
            label: innerExtracted.includeChain ? "Edit draft chain" : "Edit draft spread",
            dateOverride: innerExtracted.dateOverride ?? dateMatch?.[1] ?? null,
          };
        }
      }
      return { kind: "draft", line: hitDraft.line };
    }
    const hitChain = chains.find((c) => sLine >= c.line && sLine <= c.endLine);
    if (hitChain) {
      subStart = hitChain.line;
      subEnd = hitChain.endLine;
      label = "Edit chain";
    } else {
      const atBounds = findAtBlockBounds(sLine);
      if (atBounds) {
        subStart = atBounds.start;
        subEnd = atBounds.end;
        const headerRef = parseRef((lines[atBounds.start - 1] ?? "").trim().replace(/^@/, ""));
        label = headerRef ? `Edit ${humanRefLabel(headerRef.canonical)}` : "Edit passage";
      } else {
        // Cursor on header/blank line: open the full content body (e.g. a scoped chapter/query slice)
        let firstContent = -1;
        let lastContent = -1;
        for (let k = 0; k < lines.length; k++) {
          const t = (lines[k] ?? "").trim();
          if (!t || /^(?:title|v11n|by|date)\s+/i.test(t) || t.startsWith("#")) continue;
          if (firstContent < 0) firstContent = k + 1;
          lastContent = k + 1;
        }
        if (firstContent < 0) return { kind: "empty" };
        subStart = firstContent;
        subEnd = lastContent;
        label = "Edit spread";
      }
    }
  } else {
    // Multi-line selection: expand gently to whole block boundaries so we never chop a block in half
    for (const c of chains) {
      if (c.endLine >= subStart && c.line <= subEnd) {
        subStart = Math.min(subStart, c.line);
        subEnd = Math.max(subEnd, c.endLine);
      }
    }
    for (const a of artifacts) {
      if (a.endLine >= subStart && a.line <= subEnd) {
        subStart = Math.min(subStart, a.line);
        subEnd = Math.max(subEnd, a.endLine);
      }
    }
    const startAt = findAtBlockBounds(subStart);
    if (startAt) subStart = Math.min(subStart, startAt.start);
    const endAt = findAtBlockBounds(subEnd);
    if (endAt) subEnd = Math.max(subEnd, endAt.end);
    // Trim leading/trailing blank lines inside selection
    while (subStart < subEnd && (lines[subStart - 1] ?? "").trim().length === 0) subStart++;
    while (subEnd > subStart && (lines[subEnd - 1] ?? "").trim().length === 0) subEnd--;
  }

  const chainsInRange = chains.filter((c) => c.line >= subStart && c.line <= subEnd);
  const artsInRange = artifacts.filter((a) => a.line >= subStart && a.line <= subEnd);
  const primaryChain = chainsInRange[0] ?? null;

  const consumedLines = new Set<number>();
  if (primaryChain) {
    for (let ln = primaryChain.line; ln <= primaryChain.endLine; ln++) consumedLines.add(ln);
  }
  const notesInRange = artsInRange.filter((a) => a.kind === "note");
  const xrefsInRange = artsInRange.filter((a) => a.kind === "xref");
  for (const a of [...notesInRange, ...xrefsInRange]) {
    for (let ln = a.line; ln <= a.endLine; ln++) consumedLines.add(ln);
  }

  // Collect ordered passages + relationships
  type Rel = "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";
  const orderedRefs: string[] = [];
  const relByRef = new Map<string, Rel>();
  const pushRef = (r: string, rel?: Rel) => {
    const clean = r.trim();
    if (!clean) return;
    if (!orderedRefs.includes(clean)) orderedRefs.push(clean);
    if (rel && !relByRef.has(clean)) relByRef.set(clean, rel);
  };

  if (primaryChain) {
    for (const r of primaryChain.refs) pushRef(r, primaryChain.rel);
  }
  for (const n of notesInRange) pushRef(n.ref);
  for (const x of xrefsInRange) {
    pushRef(x.from);
    pushRef(x.to, x.rel);
  }
  for (const a of artsInRange) {
    if (a.kind === "mark" || a.kind === "read") pushRef(a.ref);
  }
  // Fallback: scan @REF headers in range if there were empty @REF headers
  for (let ln = subStart; ln <= subEnd; ln++) {
    const t = (lines[ln - 1] ?? "").trim();
    if (t.startsWith("@")) {
      const p = parseRef(t.slice(1).trim());
      if (p) pushRef(p.canonical);
    }
  }

  // Preserve any non-spread lines (mark, read, extra chains, rules, comments) verbatim with their @REF owner
  const preservedLines: string[] = [];
  let currentOwnerHeader: string | null = null;
  let emittedOwnerHeader = false;
  for (let ln = subStart; ln <= subEnd; ln++) {
    const raw = lines[ln - 1] ?? "";
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("@")) {
      currentOwnerHeader = trimmed;
      emittedOwnerHeader = false;
      continue;
    }
    if (consumedLines.has(ln)) continue;
    const isIndented = raw.startsWith(" ") || raw.startsWith("\t");
    if (isIndented && currentOwnerHeader && !emittedOwnerHeader) {
      preservedLines.push(currentOwnerHeader);
      emittedOwnerHeader = true;
    }
    preservedLines.push(raw);
  }

  const tagSet = new Set<string>();
  const noteChunks: string[] = [];
  let dateOverride: string | null = null;
  for (const n of notesInRange) {
    for (const t of n.tags) tagSet.add(t);
    if (!dateOverride && n.blame.date) dateOverride = n.blame.date;
    const body = (n.outlineLines && n.outlineLines.length > 0 ? n.outlineLines.join("\n") : n.text).trim();
    if (body) noteChunks.push(body);
  }
  if (!dateOverride) {
    for (const x of xrefsInRange) {
      if (x.blame.date) {
        dateOverride = x.blame.date;
        break;
      }
    }
  }

  const anchorRef = orderedRefs[0] ?? null;
  const evidenceRefs = orderedRefs.slice(1).map((r) => ({
    ref: r,
    rel: relByRef.get(r) ?? ("see" as const),
  }));

  if (!anchorRef && noteChunks.length === 0 && !primaryChain) {
    return { kind: "empty" };
  }

  return {
    kind: "spread",
    startLine: subStart,
    endLine: subEnd,
    label,
    anchorRef,
    evidenceRefs,
    draftText: noteChunks.join("\n\n"),
    includeChain: Boolean(primaryChain),
    chainTitle: primaryChain?.name ?? "",
    dateOverride,
    preservedLines,
    preservedTags: Array.from(tagSet),
  };
}

function applyConvertedDraftBlocks(
  $: AppUpdate,
  res: {
    readonly source: string;
    readonly convertedBlocks: number;
    readonly convertedArtifacts: number;
    readonly remainingBlocks: number;
    readonly changed: boolean;
  },
  nextPendingConvert: PendingConvert | null = null,
  noticeOverride?: string,
  targetOverride?: EditableSpaceTarget & { readonly forceEnablePrimary?: boolean },
) {
  const editTarget = targetOverride ?? resolveRawEditTarget($.model);
  if (!editTarget) return $.evolve({ pendingConvert: null });
  const clearNoticeCmd = FlashRawFormatNotice.make().pipe(
    Command.map(() => Msg.ClearRawFormatNotice()),
  );
  if (!res.changed || res.source === editTarget.source) {
    return $.evolve({
      pendingConvert: null,
      rawFormatNotice: "Could not match passage — add a hint like ::: Rom 8",
    }).run(clearNoticeCmd);
  }
  const notice =
    noticeOverride ??
    (res.convertedArtifacts > 0
      ? res.remainingBlocks > 0
        ? `Proposed ${res.convertedArtifacts} ${res.convertedArtifacts === 1 ? "entry" : "entries"} (${res.remainingBlocks} unmatched kept in draft)`
        : `Proposed ${res.convertedArtifacts} ${res.convertedArtifacts === 1 ? "entry" : "entries"} — verify in Triage`
      : "Removed empty draft block");
  const liveScrollEl =
    typeof document !== "undefined"
      ? document.querySelector<HTMLElement>(".raw-editor-host .code-scroll")
      : null;
  const liveTa =
    typeof document !== "undefined"
      ? document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer")
      : null;
  const savedScrollTop = liveScrollEl ? liveScrollEl.scrollTop : null;
  const wasTextareaFocused = Boolean(liveTa && document.activeElement === liveTa);
  const prevCursor =
    wasTextareaFocused && liveTa?.selectionStart !== null && liveTa?.selectionStart !== undefined
      ? liveTa.selectionStart
      : $.model.editorCursor;
  const prevActive = getActiveEditorText($.model);
  const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
  const activeText =
    $.model.scriptScope === "all"
      ? res.source
      : extractScopedScript(res.source, $.model.scriptScope, effectiveRawChapter($.model), viewQuery, $.model.translation).text;
  const nextCur = mapCursorAcrossFormat(prevActive, prevCursor, activeText);
  recordRawHistory(
    $.model,
    prevActive,
    [{ anchor: prevCursor, head: prevCursor }],
    res.source,
    activeText,
    [{ anchor: nextCur, head: nextCur }],
    "discrete",
  );
  const targetPatch = patchForTargetSource($.model, editTarget, res.source);
  const patch = {
    ...targetPatch,
    ...(targetOverride?.forceEnablePrimary ? { primaryEnabled: true } : {}),
    chapterEditorDraft: null,
    pendingConvert: nextPendingConvert,
    editorCursor: nextCur,
    editorCursors: [],
    rawFormatNotice: notice,
  };
  const preloadCmds = nextPendingConvert
    ? loadBooksForChapters(chaptersForPendingConvert(nextPendingConvert), $.model.translation)
    : [];
  const extraCmds: AppCmd[] = [
    clearNoticeCmd,
    ...(savedScrollTop !== null
      ? [
          PreserveRawPosition.make({
            scrollTop: savedScrollTop,
            cursor: nextCur,
            restoreSelection: wasTextareaFocused,
          }),
        ]
      : []),
    ...preloadCmds,
  ];
  return commitSourceChange($, patch, {
    commitSummary: "Convert draft notes into proposed entries",
    extraCmds,
  });
}

function applyOrderedSource(
  $: AppUpdate,
  nextSource: string,
  mode: OrderModeVal,
  openScript: boolean,
  notice: string | null = null,
) {
  const editTarget = resolveRawEditTarget($.model);
  if (!editTarget) return $.model;
  const savedCanonicalCursor = snapshotCanonicalCursor($.model);
  const prevActive = getActiveEditorText($.model);
  const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
  const rawChapter = effectiveRawChapter($.model);
  const shouldExpandAll =
    $.model.scriptScope !== "all" &&
    $.model.scriptScope !== "view" &&
    countRefBlocks(extractScopedScript(nextSource, $.model.scriptScope, rawChapter, viewQuery, $.model.translation).text) < 2;
  const nextScope = shouldExpandAll ? ("all" as const) : $.model.scriptScope;
  const activeText =
    nextScope === "all"
      ? nextSource
      : extractScopedScript(nextSource, nextScope, rawChapter, viewQuery, $.model.translation).text;
  const shouldPreservePosition =
    !openScript &&
    nextSource === editTarget.source &&
    nextScope === $.model.scriptScope &&
    ($.model.orderMode === mode || notice !== null);
  const landing = shouldPreservePosition
    ? { cursor: $.model.editorCursor, scrollCmd: null }
    : resolveRawLanding({
        isEditableRaw: true,
        scope: nextScope,
        orderMode: mode,
        activeText,
        savedCanonicalCursor,
        focus: true,
      });
  const nextCur = landing.cursor;
  if (nextSource !== editTarget.source || activeText !== prevActive) {
    recordRawHistory(
      $.model,
      prevActive,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      nextSource,
      activeText,
      [{ anchor: nextCur, head: nextCur }],
      "discrete",
    );
  }
  const targetPatch = patchForTargetSource($.model, editTarget, nextSource);
  const patch = {
    ...targetPatch,
    chapterEditorDraft: null,
    orderMode: mode,
    scriptScope: nextScope,
    editorCursor: nextCur,
    rawCanonicalCursor: savedCanonicalCursor,
    editorCursors: [],
    rawFormatNotice: notice,
    openPanel: openScript ? ("none" as const) : $.model.openPanel,
    viewMode: openScript && $.model.viewMode !== "split" ? ("raw" as const) : $.model.viewMode,
  };
  const extraCmds: AppCmd[] = [];
  if (landing.scrollCmd) extraCmds.push(landing.scrollCmd);
  if ($.model.rawLastTypedRef) extraCmds.push(SyncRawJumpFab.make());
  if (notice) {
    extraCmds.push(FlashRawFormatNotice.make().pipe(Command.map(() => Msg.ClearRawFormatNotice())));
  }
  return $.evolve(patch).run(
    persistCmd({ ...$.model, ...patch }),
    ...extraCmds,
  );
}

function isInsideDraftFenceBefore(text: string, lineStartOffset: number): boolean {
  let openColons = 0;
  let openMaxIndent = 0;
  let inNote = false;
  let noteIndent = 0;
  const lines = text.slice(0, lineStartOffset).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    let indent = 0;
    while (indent < line.length && (line.charCodeAt(indent) === 32 || line.charCodeAt(indent) === 9)) {
      indent++;
    }
    let colons = 0;
    while (indent + colons < line.length && line.charCodeAt(indent + colons) === 58) colons++;
    if (openColons > 0) {
      if (indent <= openMaxIndent && colons >= openColons && line.slice(indent + colons).trim().length === 0) {
        openColons = 0;
        openMaxIndent = 0;
      }
      continue;
    }
    const trimmed = line.trim();
    if (inNote) {
      if (trimmed.length === 0) {
        let nextIndent = 0;
        for (let k = i + 1; k < lines.length; k++) {
          const nxt = lines[k].endsWith("\r") ? lines[k].slice(0, -1) : lines[k];
          if (nxt.trim().length > 0) {
            nextIndent = nxt.length - nxt.trimStart().length;
            break;
          }
        }
        if (nextIndent > noteIndent) continue;
        inNote = false;
        continue;
      }
      if (indent > noteIndent) continue;
      inNote = false;
    }
    if (colons >= 3) {
      openColons = colons;
      openMaxIndent = indent;
    } else if (/^note\s*:(?:\s|$)/i.test(trimmed)) {
      inNote = true;
      noteIndent = indent;
    }
  }
  return openColons > 0;
}

export const scriptDrawerHandlers: AppHandlerMap<ScriptDrawerMsgTag> = {
  ...scriptFindMcHandlers,
  ...scriptImportExportHandlers,
  VerifyLine: ($, { line, sourceFile }) => {
    const target = resolveArtifactEditTarget($.model, sourceFile);
    if (!target) return $.model;
    const nextSource = verifyLineInSource(target.source, line, activeHumanActor($.model));
    return commitSourceChange($, patchForTargetSource($.model, target, nextSource), {
      commitSummary: `Verify AI proposal (line ${line})`,
    });
  },
  DeleteLines: ($, { startLine, endLine, sourceFile }) => {
    const target = resolveArtifactEditTarget($.model, sourceFile);
    if (!target) return $.model;
    const nextSource = deleteLinesFromSource(target.source, startLine, endLine);
    return commitSourceChange($, patchForTargetSource($.model, target, nextSource));
  },
  ApplyGuideFix: ($, { line, code, fixId }) => {
    const tools = getStudyTools();
    const editTarget = resolveRawEditTarget($.model);
    if (!tools || !editTarget) return $.model;
    const todayIso = todayIsoDate();
    const activeActor = activeHumanActor($.model);
    const doc = parseDocument(editTarget.source);
    const rawChapter = effectiveRawChapter($.model);
    const guided = tools.guideDocumentDiagnostics(editTarget.source, doc.diagnostics, {
      currentChapter: rawChapter,
      todayIso,
      activeActor,
    });
    const item = guided.find((g) => g.line === line && g.code === code);
    const fix = item?.fixes.find((f) => f.id === fixId) ?? item?.fixes[0];
    if (!fix) return $.model;
    if (fix.kind === "format") {
      return runFormatSource($);
    }
    if (fix.kind === "convert") {
      return runConvertDraftBlocks($);
    }
    const fixedSource = tools.applyGuideFix(editTarget.source, fix, undefined, todayIso);
    const prevActive = getActiveEditorText($.model);
    const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
    const nextActive =
      $.model.scriptScope === "all"
        ? fixedSource
        : extractScopedScript(fixedSource, $.model.scriptScope, rawChapter, viewQuery, $.model.translation).text;
    const clampedNextCur = Math.min($.model.editorCursor, nextActive.length);
    recordRawHistory(
      $.model,
      prevActive,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      fixedSource,
      nextActive,
      [{ anchor: clampedNextCur, head: clampedNextCur }],
      "discrete",
    );
    return commitSourceChange($, {
      ...patchForTargetSource($.model, editTarget, fixedSource),
      chapterEditorDraft: null,
    });
  },
  ApplyAllGuideFixes: ($) => {
    const tools = getStudyTools();
    const editTarget = resolveRawEditTarget($.model);
    if (!tools || !editTarget) return $.model;
    const todayIso = todayIsoDate();
    const activeActor = activeHumanActor($.model);
    const rawChapter = effectiveRawChapter($.model);
    let nextSource = editTarget.source;
    for (let pass = 0; pass < 3; pass++) {
      const doc = parseDocument(nextSource);
      const guided = tools.guideDocumentDiagnostics(nextSource, doc.diagnostics, {
        currentChapter: rawChapter,
        todayIso,
        activeActor,
      });
      let targetGuided: readonly GuidedDiagnostic[] = guided;
      if ($.model.scriptScope !== "all") {
        const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
        const slice = extractScopedScript(nextSource, $.model.scriptScope, rawChapter, viewQuery, $.model.translation);
        const lineMap =
          pass === 0 ? resolveChapterSliceLineMap($.model, slice) : slice.lineMap;
        if (lineMap) {
          const visibleFullLines = new Set(lineMap.filter((n): n is number => n !== null));
          targetGuided = guided.filter((g) => visibleFullLines.has(g.line));
        }
      }
      const updated = tools.applyAllGuideFixes(nextSource, targetGuided, undefined, todayIso);
      if (updated === nextSource) break;
      nextSource = updated;
    }
    if (nextSource === editTarget.source) return $.model;
    const prevActive = getActiveEditorText($.model);
    const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
    const nextActive =
      $.model.scriptScope === "all"
        ? nextSource
        : extractScopedScript(nextSource, $.model.scriptScope, rawChapter, viewQuery, $.model.translation).text;
    const clampedNextCur = Math.min($.model.editorCursor, nextActive.length);
    recordRawHistory(
      $.model,
      prevActive,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      nextSource,
      nextActive,
      [{ anchor: clampedNextCur, head: clampedNextCur }],
      "discrete",
    );
    return commitSourceChange($, {
      ...patchForTargetSource($.model, editTarget, nextSource),
      chapterEditorDraft: null,
    });
  },
  JumpToScriptLine: ($, { line }) => {
    const editTarget = resolveRawEditTarget($.model);
    const fullSource = editTarget?.source ?? $.model.source;
    const targetFullLine = Math.max(1, Math.floor(line));
    let nextScope = $.model.scriptScope;
    let nextDraft = $.model.chapterEditorDraft;
    let targetLocalLine = targetFullLine;
    let targetText = fullSource;
    if ($.model.scriptScope !== "all") {
      const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
      const slice = extractScopedScript(fullSource, $.model.scriptScope, effectiveRawChapter($.model), viewQuery, $.model.translation);
      const lineMap = resolveChapterSliceLineMap($.model, slice);
      const sliceIdx = lineMap ? lineMap.indexOf(targetFullLine) : -1;
      if (sliceIdx !== -1) {
        targetLocalLine = sliceIdx + 1;
        targetText = getActiveEditorText($.model, slice.text);
      } else {
        nextScope = "all";
        nextDraft = null;
      }
    }
    const offset = lineStartOffset(targetText, targetLocalLine);
    return $.evolve({
      scriptScope: nextScope,
      chapterEditorDraft: nextDraft,
      editorCursor: offset,
      rawCanonicalCursor: nextCanonicalCursor($.model, offset, { scriptScope: nextScope }),
      editorFocused: false,
      editorCompleteOpen: false,
    }).run(ScrollRawToLine.make({ line: targetLocalLine, smooth: true }));
  },
  StepGuideSuggestion: ($, { delta }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const ws = getDerivedWorkspace(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.primaryEnabled,
      $.model.visibleChapters,
    );
    const todayIso = new Date().toISOString().slice(0, 10);
    const state = computeScriptDrawerState($.model, ws, todayIso, tools);
    const origToSliceLine =
      state.chapterLineMap !== null
        ? new Map(
            state.chapterLineMap
              .map((origLine, idx) => (origLine !== null ? ([origLine, idx + 1] as const) : null))
              .filter((entry): entry is readonly [number, number] => entry !== null),
          )
        : null;
    const visibleGuided = (
      origToSliceLine !== null
        ? state.primaryGuided.filter((g) => origToSliceLine.has(g.line))
        : state.primaryGuided
    ).filter((g) => !($.model.editorFocused && g.line === state.activeFullLine));
    const count = visibleGuided.length;
    if (count <= 1) return $.model;
    const cur = Math.min(Math.max(0, $.model.guideActiveIndex), count - 1);
    const nextIdx = (((cur + delta) % count) + count) % count;
    return $.evolve({ guideActiveIndex: nextIdx });
  },
  ToggleGuideShowAll: ($) =>
    $.evolve({
      guideShowAll: !$.model.guideShowAll,
    }),
  SetScriptTab: ($, { tab }) => {
    const shouldFetchHistory =
      tab === "history" && $.model.coldBackupConnected && !$.model.coldBackupHistoryLoading;
    const step = $.evolve({
      openPanel: "script",
      scriptTab: tab,
      copiedItem: null,
      recordingShortcutId: null,
      ...(shouldFetchHistory ? { coldBackupHistoryLoading: true } : {}),
    });
    const cmds: AppCmd[] = [];
    if (!getStudyTools()) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (tab === "spec" && $.model.skillMd === null) {
      cmds.push(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))));
    }
    if (shouldFetchHistory) {
      cmds.push(
        FetchColdBackupHistory.make().pipe(
          Command.map((res) =>
            Msg.ColdBackupHistoryLoaded({
              ok: res.ok,
              commits: [...res.commits],
              error: res.error,
            }),
          ),
        ),
      );
    }
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  SetScriptScope: ($, { scope }) => {
    const editTarget = resolveRawEditTarget($.model);
    const isEditableRaw = editTarget !== null;
    const viewQuery = scope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
    const effectiveScope = scope === "view" && !viewQuery ? ("all" as const) : scope;
    if ($.model.scriptScope === effectiveScope && effectiveScope !== "view") {
      return $.model;
    }
    const savedCanonicalCursor = snapshotCanonicalCursor($.model);
    const wasCanonicalAll =
      resolveModelSplitLayout($.model).showsRaw &&
      $.model.scriptScope === "all" &&
      $.model.orderMode === "canonical" &&
      isEditableRaw;
    const fullSource = editTarget?.source ?? $.model.source;
    const rawChapter = effectiveRawChapter($.model);
    const activeText =
      !isEditableRaw
        ? ""
        : effectiveScope === "all"
          ? fullSource
          : $.model.orderMode === "recent"
            ? extractScopedScript(fullSource, effectiveScope, rawChapter, viewQuery, $.model.translation).text
            : "";
    const landing = resolveRawLanding({
      isEditableRaw,
      scope: effectiveScope,
      orderMode: $.model.orderMode,
      activeText,
      savedCanonicalCursor,
      focus: effectiveScope === "all",
    });
    const cmds: AppCmd[] = [];
    if (wasCanonicalAll && effectiveScope !== "all" && needsCanonicalCursorPersist(savedCanonicalCursor)) {
      cmds.push(persistCmd({ ...$.model, rawCanonicalCursor: savedCanonicalCursor }));
    }
    if (landing.scrollCmd) cmds.push(landing.scrollCmd);
    if ($.model.rawLastTypedRef) cmds.push(SyncRawJumpFab.make());
    const step = $.evolve({
      scriptScope: effectiveScope,
      ...(effectiveScope !== "view" ? { activeViewId: null } : {}),
      chapterEditorDraft: null,
      rawWindowStart: 0,
      editorCursor: landing.cursor,
      rawCanonicalCursor: savedCanonicalCursor,
      editorCursors: [],
      multiBatchNotice: null,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    });
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  SetRawWindowStart: ($, { line }) =>
    $.evolve({
      rawWindowStart: Math.max(0, Math.floor(line)),
      rawRefHover: null,
      rawUrlHover: null,
    }).run(HtmlCommand.scrollIntoView(RawTopRef, () => Msg.Noop())),
  EditorInput: ($, { value, cursor }) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    resetRawEscape();
    const tools = getStudyTools();
    const isScoped = $.model.scriptScope !== "all";
    const prevActive = getActiveEditorText($.model);

    // Track explicit user date removals so the editor never fights a manual override.
    trackUserDateRemoval(prevActive, value, cursor);

    // Auto-stamp `[date YYYY-MM-DD]` once when the user finishes a valid statement line with Enter
    // (unless they already hand-stamped a date or explicitly deleted the date from this line),
    // and auto-close column-0 `:::` into `:::\n|\n:::` so users never have to type the closing fence.
    let effectiveValue = value;
    let effectiveCursor = cursor;
    let caretRepositioned = false;
    if (
      value.length === prevActive.length + 1 &&
      cursor >= 1 &&
      value.charCodeAt(cursor - 1) === 10 &&
      value.slice(0, cursor - 1) === prevActive.slice(0, cursor - 1) &&
      value.slice(cursor) === prevActive.slice(cursor - 1)
    ) {
      const stamped = stampLineBeforeNewlineIfEligible(value, prevActive, cursor - 1);
      if (stamped.stamped) {
        effectiveValue = stamped.text;
        effectiveCursor = cursor + stamped.delta;
        caretRepositioned = true;
      }
    } else if (
      value.length === prevActive.length + 1 &&
      cursor >= 3 &&
      value.charCodeAt(cursor - 1) === 58 &&
      value.slice(0, cursor - 1) === prevActive.slice(0, cursor - 1) &&
      value.slice(cursor) === prevActive.slice(cursor - 1)
    ) {
      const lineStart = value.lastIndexOf("\n", cursor - 1) + 1;
      const lineEndIdx = value.indexOf("\n", cursor);
      const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const beforeCaret = value.slice(lineStart, cursor);
      const afterCaret = value.slice(cursor, lineEnd);
      const leadingIndent = beforeCaret.length - beforeCaret.trimStart().length;
      if (
        beforeCaret.trim() === ":::" &&
        leadingIndent <= 2 &&
        afterCaret.trim().length === 0 &&
        !isInsideDraftFenceBefore(value, lineStart)
      ) {
        const pad = leadingIndent > 0 ? "  " : "";
        const openLine = `${pad}::: [date ${todayIsoDate()}]`;
        const replacement = `${openLine}\n${pad}\n${pad}:::`;
        effectiveValue = `${value.slice(0, lineStart)}${replacement}${value.slice(cursor)}`;
        effectiveCursor = lineStart + openLine.length + 1 + pad.length;
        caretRepositioned = true;
      }
    }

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
      ? spliceScopedScript(existingBase, $.model.scriptScope, rawChapter, effectiveValue, viewQuery, $.model.translation)
      : effectiveValue;
    const lenDelta = effectiveValue.length - prevActive.length;
    const insertedChar = lenDelta === 1 && effectiveCursor > 0 ? effectiveValue[effectiveCursor - 1] : "";
    const historyKind: "insert" | "delete" | "discrete" =
      caretRepositioned
        ? "discrete"
        : lenDelta === 1 && insertedChar && !/\s/.test(insertedChar)
          ? "insert"
          : lenDelta === -1
            ? "delete"
            : "discrete";
    recordRawHistory(
      $.model,
      prevActive,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      nextSource,
      effectiveValue,
      [{ anchor: effectiveCursor, head: effectiveCursor }],
      historyKind,
    );
    const targetPatch = patchForTargetSource($.model, editTarget, nextSource);
    const nextRev = $.model.syncEditRev + 1;
    const nextCanonCur = nextCanonicalCursor($.model, effectiveCursor);
    const nextModel: Model = {
      ...$.model,
      ...targetPatch,
      rawCanonicalCursor: nextCanonCur,
      syncEditRev: nextRev,
    };
    const scriptCtx = buildScriptCompleteContext(
      nextModel.source,
      nextModel.layers,
      $.model.translation,
      rawChapter,
      activeHumanActor(nextModel),
    );
    const todayIso = todayIsoDate();
    const { items, searchQuery } = computeEditorIntelliSense(
      effectiveValue,
      effectiveCursor,
      $.model.translation,
      scriptCtx,
      intelliSenseScope($.model.scriptScope),
      todayIso,
      tools,
      false,
    );
    const extraCmds: AppCmd[] = caretRepositioned
      ? [
          HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), {
            start: effectiveCursor,
            end: effectiveCursor,
          }),
        ]
      : [];
    if (searchQuery) {
      if (!tools) {
        extraCmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      if (!isSearchPackLoaded()) {
        extraCmds.push(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
    }
    const typedRef = findEnclosingRefAtCursor(effectiveValue, effectiveCursor);
    const nextLastTypedRef = typedRef ?? $.model.rawLastTypedRef;
    if (nextLastTypedRef) {
      extraCmds.push(SyncRawJumpFab.make());
    }
    return $.evolve({
      ...targetPatch,
      chapterEditorDraft: isScoped
        ? {
            chapter: key,
            baseSource: existingBase,
            sourceSnapshot: nextSource,
            text: effectiveValue,
          }
        : null,
      editorCursor: effectiveCursor,
      rawCanonicalCursor: nextCanonCur,
      rawLastTypedRef: nextLastTypedRef,
      editorCursors: [],
      multiBatchNotice: null,
      editorFocused: true,
      editorCompleteOpen: items.length > 0 || Boolean(searchQuery),
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev), ...extraCmds);
  },
  EditorCursorMoved: ($, { cursor }) => {
    if (cursor === $.model.editorCursor) return $.model;
    let openComplete = false;
    if (isPrimarySoloRaw($.model)) {
      const activeText = getActiveEditorText($.model);
      if (isWhitespaceOnlyLine(activeText, cursor)) {
        const scriptCtx = buildScriptCompleteContext(
          $.model.source,
          $.model.layers,
          $.model.translation,
          $.model.currentChapter,
          activeHumanActor($.model),
          $.model.primaryEnabled,
        );
        const { items } = computeEditorIntelliSense(
          activeText,
          cursor,
          $.model.translation,
          scriptCtx,
          intelliSenseScope($.model.scriptScope),
          todayIsoDate(),
          getStudyTools(),
          false,
        );
        openComplete = items.length > 0;
      }
    }
    return $.evolve({
      editorCursor: cursor,
      rawCanonicalCursor: nextCanonicalCursor($.model, cursor),
      editorCompleteOpen: openComplete,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    });
  },
  EditorFocusChanged: ($, { focused }) => {
    if (!focused) {
      const savedCanonicalCursor = snapshotCanonicalCursor($.model);
      const wasCanonicalAll =
        resolveModelSplitLayout($.model).showsRaw &&
        $.model.scriptScope === "all" &&
        $.model.orderMode === "canonical" &&
        resolveRawEditTarget($.model) !== null;
      const step = $.evolve({
        rawCanonicalCursor: savedCanonicalCursor,
        editorFocused: false,
        editorCompleteOpen: false,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
      });
      return wasCanonicalAll && needsCanonicalCursorPersist(savedCanonicalCursor)
        ? step.run(persistCmd({ ...$.model, rawCanonicalCursor: savedCanonicalCursor }))
        : step;
    }
    let openComplete = $.model.editorCompleteOpen;
    if (!$.model.editorFocused && !openComplete && isPrimarySoloRaw($.model)) {
      const activeText = getActiveEditorText($.model);
      if (isWhitespaceOnlyLine(activeText, $.model.editorCursor)) {
        const scriptCtx = buildScriptCompleteContext(
          $.model.source,
          $.model.layers,
          $.model.translation,
          effectiveRawChapter($.model),
          activeHumanActor($.model),
          $.model.primaryEnabled,
        );
        const { items } = computeEditorIntelliSense(
          activeText,
          $.model.editorCursor,
          $.model.translation,
          scriptCtx,
          intelliSenseScope($.model.scriptScope),
          todayIsoDate(),
          getStudyTools(),
          false,
        );
        openComplete = items.length > 0;
      }
    }
    return $.evolve({
      editorFocused: true,
      ...( $.model.viewMode === "split" ? { splitCompactPane: "raw" as const } : {}),
      editorCompleteOpen: openComplete,
      editorCompleteIndex: openComplete ? $.model.editorCompleteIndex : 0,
    });
  },
  EditorBlur: ($) =>
    $.evolve({
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    }).run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop())),
  EditorCompleteTrigger: ($) => {
    if (!isPrimarySoloRaw($.model)) return $.model;
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      effectiveRawChapter($.model),
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items, searchQuery } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      intelliSenseScope($.model.scriptScope),
      todayIso,
      tools,
      true,
    );
    const hasResults = items.length > 0 || Boolean(searchQuery);
    const step = $.evolve({
      editorFocused: true,
      editorCompleteOpen: hasResults,
      editorCompleteManual: hasResults,
      editorCompleteIndex: 0,
    });
    const triggerCmds: AppCmd[] = [];
    if (searchQuery) {
      if (!tools) {
        triggerCmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      if (!isSearchPackLoaded()) {
        triggerCmds.push(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
    }
    return triggerCmds.length > 0 ? step.run(...triggerCmds) : step;
  },
  EditorCompleteMove: ($, { delta }) => {
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      effectiveRawChapter($.model),
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      intelliSenseScope($.model.scriptScope),
      todayIso,
      tools,
      $.model.editorCompleteManual,
    );
    const visibleCount = Math.min(items.length, INTELLISENSE_MAX_ITEMS);
    if (visibleCount === 0) return $.model;
    return $.evolve({
      editorCompleteIndex: ($.model.editorCompleteIndex + delta + visibleCount) % visibleCount,
    }).run(ScrollActiveIntelliSenseItem.make());
  },
  EditorCompleteAccept: ($, { index }) => {
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) return $.model;
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const rawChapter = effectiveRawChapter($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      rawChapter,
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      intelliSenseScope($.model.scriptScope),
      todayIso,
      tools,
      $.model.editorCompleteManual,
    );
    const picked = items[index] ?? items[0];
    if (!picked) {
      return $.evolve({ editorCompleteOpen: false, editorCompleteManual: false, editorCompleteIndex: 0 });
    }
    const start = Math.max(0, Math.min(picked.replaceStart, activeText.length));
    const end = Math.max(start, Math.min(picked.replaceEnd, activeText.length));
    const nextActiveText = activeText.slice(0, start) + picked.insertText + activeText.slice(end);
    const nextCur = Math.max(0, Math.min(picked.caretOffset, nextActiveText.length));
    const isScoped = $.model.scriptScope !== "all";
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
    const targetPatch = patchForTargetSource($.model, editTarget, nextSource);
    const nextCtxModel: Model = { ...$.model, ...targetPatch };
    const nextCtx = buildScriptCompleteContext(
      nextCtxModel.source,
      nextCtxModel.layers,
      $.model.translation,
      rawChapter,
      activeHumanActor(nextCtxModel),
    );
    const { items: nextItems } = computeEditorIntelliSense(
      nextActiveText,
      nextCur,
      $.model.translation,
      nextCtx,
      intelliSenseScope($.model.scriptScope),
      todayIso,
      tools,
      false,
    );
    const keepOpen = picked.chain && nextItems.length > 0;
    recordRawHistory(
      $.model,
      activeText,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      nextSource,
      nextActiveText,
      [{ anchor: nextCur, head: nextCur }],
      "discrete",
    );
    const typedRef = findEnclosingRefAtCursor(nextActiveText, nextCur);
    const nextLastTypedRef = typedRef ?? $.model.rawLastTypedRef;
    const focusCmds: AppCmd[] = [
      HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
      HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
      ...(nextLastTypedRef ? [SyncRawJumpFab.make()] : []),
    ];
    return commitSourceChange(
      $,
      {
        ...targetPatch,
        chapterEditorDraft: isScoped
          ? {
              chapter: key,
              baseSource: existingBase,
              sourceSnapshot: nextSource,
              text: nextActiveText,
            }
          : null,
        editorCursor: nextCur,
        rawLastTypedRef: nextLastTypedRef,
        editorFocused: true,
        editorCompleteOpen: keepOpen,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
      },
      { extraCmds: focusCmds },
    );
  },
  EditorCompleteClose: ($) => {
    resetRawEscape();
    return $.evolve({ editorCompleteOpen: false, editorCompleteManual: false, editorCompleteIndex: 0 });
  },
  SetRawRefHover: ($, { hover }) => {
    if (!hover || !resolveModelSplitLayout($.model).showsRaw || $.model.editorCursors.length > 1) {
      return $.model.rawRefHover === null ? $.model : $.evolve({ rawRefHover: null });
    }
    const preview = resolveRawRefPreview(hover.ref, $.model.translation);
    if (!preview) return $.model;
    const step = $.evolve({ rawRefHover: hover, rawUrlHover: null });
    const cmds = preview.loading ? loadBooksForChapters(preview.chaptersToLoad, $.model.translation) : [];
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  SetRawUrlHover: ($, { url }) =>
    $.model.rawUrlHover === url && (url === null || $.model.rawRefHover === null)
      ? $.model
      : $.evolve({
          rawUrlHover: resolveModelSplitLayout($.model).showsRaw && $.model.editorCursors.length <= 1 ? url : null,
          ...(url !== null ? { rawRefHover: null } : {}),
        }),
  FormatSource: ($) => runFormatSource($),
  FormattedSource: ($, { source: nextSource }) =>
    applyFormattedSource(
      $,
      nextSource,
      $.model.openPanel,
      false,
      resolveModelSplitLayout($.model).showsRaw ? scopedViewDisplayLabel($.model) : null,
    ),
  ConvertDraftBlocks: ($) => runConvertDraftBlocks($),
  OpenDraftConvert: ($, { line }) => runConvertDraftBlocks($, line),
  OpenBrainstorm: ($, { initialText, anchorRef }) => {
    const seed = (initialText ?? "").trim();
    const initialAnchor = anchorRef?.trim() || null;
    const actor = activeHumanActor($.model);
    let preview = "";
    let nextSource = "";
    let convertedBlocks = 0;
    let convertedArtifacts = 0;
    let remainingBlocks = seed ? 1 : 0;
    let changed = false;
    let hasElidedProse = false;
    let paraphraseLinks: PendingConvert["paraphraseLinks"] = [];
    let evidenceCandidates: NonNullable<PendingConvert["evidenceCandidates"]> = [];
    let focusedDraft: PendingConvert["focusedDraft"] = null;
    let artifacts: NonNullable<PendingConvert["artifacts"]> = [];
    if ((seed || initialAnchor) && isWasmReady()) {
      try {
        const res = convertDraftBlocksWasm(wrapRawDraftDoc(seed, actor), {
          activeTranslation: $.model.translation,
          today: todayIsoDate(),
          hint: "",
          keepProse: false,
          draftText: seed,
          anchorRef: initialAnchor ?? undefined,
          humanAnchored: Boolean(initialAnchor),
        });
        preview = res.preview;
        nextSource = res.source;
        convertedBlocks = res.convertedBlocks;
        convertedArtifacts = res.convertedArtifacts;
        remainingBlocks = res.remainingBlocks;
        changed = res.changed;
        hasElidedProse = res.hasElidedProse;
        paraphraseLinks = [...res.paraphraseLinks];
        evidenceCandidates = [...res.evidenceCandidates];
        focusedDraft = res.focusedDraft ?? null;
        artifacts = [...res.artifacts];
      } catch {
        // Keep empty candidates until search pack / WASM hydrates
      }
    }
    const nextPending: PendingConvert = {
      mode: "brainstorm",
      filename: null,
      rawSource: seed,
      hint: "",
      keepProse: false,
      preview,
      nextSource,
      convertedBlocks,
      convertedArtifacts,
      remainingBlocks,
      changed,
      hasElidedProse,
      paraphraseLinks,
      evidenceCandidates,
      focusedDraft,
      artifacts,
      excludedArtifactIndices: [],
      hintOpen: false,
      targetLine: null,
      draftLines: [],
      draftIndex: 0,
      stepAfterApply: false,
      draftText: seed,
      anchorRef: initialAnchor,
      evidenceRefs: [],
      includeChain: false,
      chainTitle: "",
      dragIndex: null,
      dragOverIndex: null,
      showLeafPreview: false,
      rawEdit: null,
      scopedTarget: null,
      effectiveDate: todayIsoDate(),
      dateOverride: null,
    };
    const cmds: AppCmd[] = [
      HtmlCommand.focus(ConvertDraftInputRef, () => Msg.Noop()),
      ...loadBooksForChapters(chaptersForPendingConvert(nextPending), $.model.translation),
    ];
    if (!isWasmSearchPackLoaded()) {
      cmds.push(EnsureConvertSearchReady.make().pipe(Command.map(() => Msg.ConvertSearchReady())));
    }
    return $.evolve({
      openPanel: "none" as const,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniCompleteOpen: false,
      filterPickerOpen: false,
      pendingConvert: nextPending,
    }).run(...cmds);
  },
  OpenRawSelectionInSpread: ($, { startLine, endLine }) => {
    const activeText = getActiveEditorText($.model);
    const editTarget = resolveRawEditTarget($.model);
    const liveTa =
      typeof document !== "undefined"
        ? document.querySelector<HTMLTextAreaElement>(".script-textarea")
        : null;
    const selStartOffset = liveTa?.selectionStart ?? $.model.editorCursor;
    const selEndOffset = liveTa?.selectionEnd ?? selStartOffset;
    const resolvedStartLine = startLine ?? offsetToLine1Based(activeText, selStartOffset);
    const resolvedEndLine = endLine ?? offsetToLine1Based(activeText, selEndOffset);
    const extracted = extractRawSubsectionForSpread(activeText, resolvedStartLine, resolvedEndLine);

    if (extracted.kind === "draft") {
      return runConvertDraftBlocks($, extracted.line);
    }
    if (extracted.kind === "empty") {
      const curRef = effectiveRawChapter($.model);
      return scriptDrawerHandlers.OpenBrainstorm($, { _tag: "OpenBrainstorm", anchorRef: curRef });
    }

    let scopedTarget: PendingConvertScope | null = null;
    if (editTarget && resolveModelSplitLayout($.model).showsRaw && $.model.scriptScope !== "all") {
      const scope = $.model.scriptScope as "chapter" | "book" | "view";
      const viewQuery = scope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
      const spliceBase = resolveScopedSpliceBase($.model, activeText, viewQuery);
      scopedTarget = {
        scope,
        currentChapter: effectiveRawChapter($.model),
        viewQuery,
        translation: $.model.translation,
        headerSource: editTarget.source,
        spliceBase,
      };
    }

    const rawEdit: PendingConvertRawEdit | null = editTarget
      ? {
          startLine: extracted.startLine,
          endLine: extracted.endLine,
          activeBase: activeText,
          label: extracted.label,
          preservedLines: [...extracted.preservedLines],
          preservedTags: [...extracted.preservedTags],
          scopedTarget,
        }
      : null;

    const actor = activeHumanActor($.model);
    let preview = "";
    let nextSource = "";
    let convertedBlocks = 0;
    let convertedArtifacts = 0;
    let remainingBlocks = 0;
    let changed = false;
    let hasElidedProse = false;
    let paraphraseLinks: PendingConvert["paraphraseLinks"] = [];
    let evidenceCandidates: NonNullable<PendingConvert["evidenceCandidates"]> = [];
    let focusedDraft: PendingConvert["focusedDraft"] = null;
    let artifacts: NonNullable<PendingConvert["artifacts"]> = [];
    if (isWasmReady() && (extracted.draftText || extracted.anchorRef)) {
      try {
        const res = convertDraftBlocksWasm(
          wrapRawDraftDoc(extracted.draftText, actor, extracted.preservedTags),
          {
            activeTranslation: $.model.translation,
            today: todayIsoDate(),
            hint: "",
            keepProse: false,
            draftText: extracted.draftText,
            anchorRef: extracted.anchorRef ?? undefined,
            evidenceRefs: extracted.evidenceRefs,
            humanAnchored: Boolean(extracted.anchorRef),
            dateOverride: extracted.dateOverride ?? undefined,
          },
        );
        preview = res.preview;
        nextSource = res.source;
        convertedBlocks = res.convertedBlocks;
        convertedArtifacts = res.convertedArtifacts;
        remainingBlocks = res.remainingBlocks;
        changed = res.changed;
        hasElidedProse = res.hasElidedProse;
        paraphraseLinks = [...res.paraphraseLinks];
        evidenceCandidates = [...res.evidenceCandidates];
        focusedDraft = res.focusedDraft ?? null;
        artifacts = [...res.artifacts];
      } catch {
        // Keep spread populated even before search pack hydrates
      }
    }

    const nextPending: PendingConvert = {
      mode: "brainstorm",
      filename: null,
      rawSource: extracted.draftText,
      hint: "",
      keepProse: false,
      preview,
      nextSource,
      convertedBlocks,
      convertedArtifacts,
      remainingBlocks,
      changed,
      hasElidedProse,
      paraphraseLinks,
      evidenceCandidates,
      focusedDraft,
      artifacts,
      excludedArtifactIndices: [],
      hintOpen: false,
      targetLine: null,
      draftLines: [],
      draftIndex: 0,
      stepAfterApply: false,
      draftText: extracted.draftText,
      anchorRef: extracted.anchorRef,
      evidenceRefs: [...extracted.evidenceRefs],
      includeChain: extracted.includeChain,
      chainTitle: extracted.chainTitle,
      dragIndex: null,
      dragOverIndex: null,
      showLeafPreview: false,
      rawEdit,
      scopedTarget: null,
      effectiveDate: extracted.dateOverride ?? todayIsoDate(),
      dateOverride: extracted.dateOverride,
    };
    const cmds: AppCmd[] = [
      extracted.includeChain && !extracted.draftText
        ? HtmlCommand.focus(ConvertChainTitleInputRef, () => Msg.Noop())
        : HtmlCommand.focus(ConvertDraftInputRef, () => Msg.Noop()),
      ...loadBooksForChapters(chaptersForPendingConvert(nextPending), $.model.translation),
    ];
    if (!isWasmSearchPackLoaded()) {
      cmds.push(EnsureConvertSearchReady.make().pipe(Command.map(() => Msg.ConvertSearchReady())));
    }
    return $.evolve({
      openPanel: "none" as const,
      pendingConvert: nextPending,
    }).run(...cmds);
  },
  ConvertSearchReady: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const draftText = p.draftText ?? p.focusedDraft?.text ?? "";
    if (p.mode === "brainstorm" && !draftText.trim() && !p.hint.trim() && !p.anchorRef) {
      return $.model;
    }
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText,
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: p.evidenceRefs ?? [],
    });
  },
  StageDraftFromOmni: ($, { text }) => {
    const editTarget = resolveRawEditTarget($.model) ?? resolveGuiWriteTarget($.model);
    const trimmed = text.trim();
    if (!trimmed) {
      return $.evolve({ openPanel: "none" as const });
    }
    const nextSource = stageDraftInSource(editTarget.source, trimmed, {
      actor: activeHumanActor($.model),
      date: todayIsoDate(),
    });
    if (nextSource === editTarget.source) {
      return $.evolve({ openPanel: "none" as const });
    }
    const clearNoticeCmd = FlashRawFormatNotice.make().pipe(
      Command.map(() => Msg.ClearRawFormatNotice()),
    );
    const forcePrimary = "forceEnablePrimary" in editTarget && editTarget.forceEnablePrimary;
    return commitSourceChange(
      $,
      {
        ...patchForTargetSource($.model, editTarget, nextSource),
        ...(forcePrimary ? { primaryEnabled: true } : {}),
        openPanel: "none" as const,
        omniInput: "",
        omniCursor: 0,
        omniIndex: 0,
        chapterEditorDraft: null,
        rawFormatNotice: "Staged in ::: draft",
      },
      {
        commitSummary: "Stage unanchored draft thought",
        extraCmds: [clearNoticeCmd],
      },
    );
  },
  ConvertPreviewReady: ($, payload) => {
    const nextPending: PendingConvert = {
      mode: payload.mode,
      filename: payload.filename,
      rawSource: payload.rawSource,
      hint: payload.hint,
      keepProse: payload.keepProse,
      preview: payload.preview,
      nextSource: payload.source,
      convertedBlocks: payload.convertedBlocks,
      convertedArtifacts: payload.convertedArtifacts,
      remainingBlocks: payload.remainingBlocks,
      changed: payload.changed,
      hasElidedProse: payload.hasElidedProse,
      paraphraseLinks: [...payload.paraphraseLinks],
      evidenceCandidates: payload.evidenceCandidates ? [...payload.evidenceCandidates] : [],
      focusedDraft: payload.focusedDraft ?? null,
      artifacts: payload.artifacts ? [...payload.artifacts] : [],
      excludedArtifactIndices: payload.excludedArtifactIndices ? [...payload.excludedArtifactIndices] : [],
      hintOpen: Boolean(payload.hintOpen || payload.hint.trim().length > 0),
      targetLine: payload.targetLine ?? null,
      draftLines: payload.draftLines ? [...payload.draftLines] : [],
      draftIndex: payload.draftIndex ?? 0,
      stepAfterApply: Boolean(payload.stepAfterApply),
      draftText: payload.draftText ?? payload.focusedDraft?.text ?? "",
      anchorRef: payload.anchorRef ?? null,
      evidenceRefs: payload.evidenceRefs ? [...payload.evidenceRefs] : [],
      includeChain: $.model.pendingConvert?.includeChain ?? false,
      chainTitle: $.model.pendingConvert?.chainTitle ?? "",
      dragIndex: $.model.pendingConvert?.dragIndex ?? null,
      dragOverIndex: $.model.pendingConvert?.dragOverIndex ?? null,
      showLeafPreview: $.model.pendingConvert?.showLeafPreview ?? false,
      rawEdit: $.model.pendingConvert?.rawEdit ?? null,
      scopedTarget: payload.scopedTarget ?? null,
      effectiveDate: payload.effectiveDate ?? payload.focusedDraft?.date ?? payload.dateOverride ?? todayIsoDate(),
      dateOverride: payload.dateOverride ?? null,
    };
    const bookCmds = loadBooksForChapters(chaptersForPendingConvert(nextPending), $.model.translation);
    const evolved = $.evolve({ pendingConvert: nextPending });
    return bookCmds.length > 0 ? evolved.run(...bookCmds) : evolved;
  },
  StepConvertDraft: ($, { delta }) => {
    const p = $.model.pendingConvert;
    const lines = p?.draftLines ?? [];
    if (!p || lines.length <= 1) return $.model;
    const curIdx = p.draftIndex ?? 0;
    const nextIdx = (curIdx + delta + lines.length) % lines.length;
    const nextLine = lines[nextIdx];
    return recomputePendingConvert($, {
      hint: "",
      keepProse: false,
      draftText: "",
      anchorRef: null,
      evidenceRefs: [],
      targetLine: nextLine,
      draftIndex: nextIdx,
      syncDraftTextFromFocused: true,
    });
  },
  ToggleConvertArtifact: ($, { index }) => {
    const p = $.model.pendingConvert;
    const artifacts = p?.artifacts ?? [];
    if (!p || p.anchorRef || artifacts.length <= 1) return $.model;
    const prevExcluded = p.excludedArtifactIndices ?? [];
    const nextExcluded = prevExcluded.includes(index)
      ? prevExcluded.filter((i) => i !== index)
      : [...prevExcluded, index].sort((a, b) => a - b);
    const selectedIndices = artifacts
      .map((a) => a.index)
      .filter((i) => !nextExcluded.includes(i));
    if (selectedIndices.length === 0) {
      return $.evolve({
        pendingConvert: {
          ...p,
          excludedArtifactIndices: nextExcluded,
          preview: "",
          changed: false,
          convertedArtifacts: 0,
        },
      });
    }
    const inputSource =
      p.mode === "inline" ? p.rawSource : wrapRawDraftDoc(p.rawSource, activeHumanActor($.model));
    const headerSource = p.mode === "inline" ? (p.scopedTarget?.headerSource ?? undefined) : undefined;
    try {
      const selRes = convertDraftBlocksWasm(inputSource, {
        activeTranslation: $.model.translation,
        today: todayIsoDate(),
        hint: p.hint,
        keepProse: p.keepProse,
        headerSource,
        targetLine: p.targetLine ?? undefined,
        selectedArtifacts: selectedIndices,
        dateOverride: p.dateOverride ?? undefined,
      });
      return $.evolve({
        pendingConvert: {
          ...p,
          excludedArtifactIndices: nextExcluded,
          preview: selRes.preview,
          nextSource: selRes.source,
          convertedBlocks: selRes.convertedBlocks,
          convertedArtifacts: selRes.convertedArtifacts,
          remainingBlocks: selRes.remainingBlocks,
          changed: selRes.changed,
          hasElidedProse: selRes.hasElidedProse,
          paraphraseLinks: [...selRes.paraphraseLinks],
        },
      });
    } catch {
      return $.model;
    }
  },
  ToggleConvertHint: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const nextOpen = !p.hintOpen;
    if (!nextOpen && p.hint.trim().length > 0) {
      return recomputePendingConvert($, {
        hint: "",
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: p.anchorRef ?? null,
        evidenceRefs: p.evidenceRefs ?? [],
      });
    }
    return $.evolve({
      pendingConvert: {
        ...p,
        hintOpen: nextOpen,
      },
    });
  },
  SkipConvertDraft: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const lines = p.draftLines ?? [];
    if (lines.length > 1) {
      const curIdx = p.draftIndex ?? 0;
      const nextIdx = (curIdx + 1) % lines.length;
      return recomputePendingConvert($, {
        hint: "",
        keepProse: false,
        draftText: "",
        anchorRef: null,
        evidenceRefs: [],
        targetLine: lines[nextIdx],
        draftIndex: nextIdx,
        syncDraftTextFromFocused: true,
      });
    }
    return $.evolve({ pendingConvert: null });
  },
  SetConvertHint: ($, { value }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    return recomputePendingConvert($, {
      hint: value,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: p.evidenceRefs ?? [],
    });
  },
  SetConvertDate: ($, { value }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const trimmed = value.trim();
    const nextOverride = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: p.evidenceRefs ?? [],
      dateOverride: nextOverride,
    });
  },
  SetConvertDraftText: ($, { value }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: value,
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: p.evidenceRefs ?? [],
    });
  },
  SelectConvertAnchor: ($, { ref }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const prevEvidence = p.evidenceRefs ?? [];
    if (p.anchorRef === ref) {
      const [promoted, ...rest] = prevEvidence;
      return recomputePendingConvert($, {
        hint: p.hint,
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: promoted ? promoted.ref : null,
        evidenceRefs: rest,
      });
    }
    const nextEvidence = prevEvidence.filter((e) => e.ref !== ref);
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: ref,
      evidenceRefs: nextEvidence,
    });
  },
  PromoteConvertAnchor: ($, { ref }) => {
    const p = $.model.pendingConvert;
    if (!p || p.anchorRef === ref) return $.model;
    const tops = captureSpreadTops();
    const prevAnchor = p.anchorRef ?? null;
    const remaining = (p.evidenceRefs ?? []).filter((e) => e.ref !== ref);
    const nextEvidence =
      prevAnchor && !remaining.some((e) => e.ref === prevAnchor)
        ? [{ ref: prevAnchor, rel: "see" as const }, ...remaining]
        : remaining;
    return withSpreadFlipCmd(
      recomputePendingConvert($, {
        hint: p.hint,
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: ref,
        evidenceRefs: nextEvidence,
      }),
      tops,
    );
  },
  ToggleConvertEvidence: ($, { ref, defaultRel }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const curAnchor = p.anchorRef ?? null;
    if (!curAnchor) {
      return recomputePendingConvert($, {
        hint: p.hint,
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: ref,
        evidenceRefs: (p.evidenceRefs ?? []).filter((e) => e.ref !== ref),
      });
    }
    if (curAnchor === ref) {
      const [promoted, ...rest] = p.evidenceRefs ?? [];
      return recomputePendingConvert($, {
        hint: p.hint,
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: promoted ? promoted.ref : null,
        evidenceRefs: rest,
      });
    }
    const existing = p.evidenceRefs ?? [];
    const has = existing.some((e) => e.ref === ref);
    const rel = defaultRel ?? ("see" as const);
    const nextEvidence = has
      ? existing.filter((e) => e.ref !== ref)
      : [...existing, { ref, rel }];
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: curAnchor,
      evidenceRefs: nextEvidence,
    });
  },
  CycleConvertEvidenceRel: ($, { ref }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const cycle = ["see", "contrasts", "parallel", "fulfills", "alludes", "quotes"] as const;
    const existing = p.evidenceRefs ?? [];
    const nextEvidence = existing.map((e) => {
      if (e.ref !== ref) return e;
      const idx = cycle.indexOf(e.rel);
      const nextRel = cycle[(idx + 1) % cycle.length];
      return { ref: e.ref, rel: nextRel };
    });
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: nextEvidence,
    });
  },
  PinConvertHintRef: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const raw = p.hint.trim();
    if (!raw) return $.model;
    const parsed = parseRef(raw);
    const targetRef = parsed?.canonical ?? p.evidenceCandidates?.[0]?.ref ?? null;
    if (!targetRef) return $.model;
    const curAnchor = p.anchorRef ?? null;
    const existing = p.evidenceRefs ?? [];
    if (!curAnchor) {
      return recomputePendingConvert($, {
        hint: "",
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: targetRef,
        evidenceRefs: existing.filter((e) => e.ref !== targetRef),
      });
    }
    if (curAnchor === targetRef || existing.some((e) => e.ref === targetRef)) {
      return recomputePendingConvert($, {
        hint: "",
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: curAnchor,
        evidenceRefs: existing,
      });
    }
    return recomputePendingConvert($, {
      hint: "",
      keepProse: p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: curAnchor,
      evidenceRefs: [...existing, { ref: targetRef, rel: "see" as const }],
    });
  },
  MoveConvertSpreadRef: ($, { index, delta }) => {
    const p = $.model.pendingConvert;
    if (!p || !p.anchorRef) return $.model;
    type Entry = { readonly ref: string; readonly rel: "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see" };
    const pinned: Entry[] = [
      { ref: p.anchorRef, rel: "see" },
      ...(p.evidenceRefs ?? []),
    ];
    const target = index + delta;
    if (index < 0 || index >= pinned.length || target < 0 || target >= pinned.length) {
      return $.model;
    }
    const tops = captureSpreadTops();
    const reordered = [...pinned];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    const [first, ...rest] = reordered;
    return withSpreadFlipCmd(
      recomputePendingConvert($, {
        hint: p.hint,
        keepProse: p.keepProse,
        draftText: p.draftText ?? p.focusedDraft?.text ?? "",
        anchorRef: first.ref,
        evidenceRefs: rest,
      }),
      tops,
    );
  },
  StartConvertSpreadDrag: ($, { index }) => {
    const p = $.model.pendingConvert;
    if (!p || !p.anchorRef) return $.model;
    const total = 1 + (p.evidenceRefs?.length ?? 0);
    if (total < 2 || index < 0 || index >= total) return $.model;
    return $.evolve({
      pendingConvert: {
        ...p,
        dragIndex: index,
        dragOverIndex: index,
      },
    });
  },
  HoverConvertSpreadDrag: ($, { index }) => {
    const p = $.model.pendingConvert;
    const from = p?.dragIndex;
    if (!p || !p.anchorRef || from == null || p.dragOverIndex === index) return $.model;
    const total = 1 + (p.evidenceRefs?.length ?? 0);
    if (index < 0 || index >= total) return $.model;
    return $.evolve({
      pendingConvert: {
        ...p,
        dragOverIndex: index,
      },
    });
  },
  ToggleConvertChain: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const nextOn = !p.includeChain;
    const step = $.evolve({
      pendingConvert: {
        ...p,
        includeChain: nextOn,
      },
    });
    return nextOn
      ? step.run(HtmlCommand.focus(ConvertChainTitleInputRef, () => Msg.Noop()))
      : step;
  },
  ToggleConvertPreview: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    return $.evolve({
      pendingConvert: {
        ...p,
        showLeafPreview: !p.showLeafPreview,
      },
    });
  },
  SetConvertChainTitle: ($, { value }) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    return $.evolve({
      pendingConvert: {
        ...p,
        chainTitle: value,
      },
    });
  },
  ToggleConvertKeepProse: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    return recomputePendingConvert($, {
      hint: p.hint,
      keepProse: !p.keepProse,
      draftText: p.draftText ?? p.focusedDraft?.text ?? "",
      anchorRef: p.anchorRef ?? null,
      evidenceRefs: p.evidenceRefs ?? [],
    });
  },
  ApplyPendingConvert: ($) => {
    const p = $.model.pendingConvert;
    if (!p) return $.model;
    const editTarget =
      p.mode === "inline"
        ? resolveRawEditTarget($.model)
        : (resolveRawEditTarget($.model) ?? resolveGuiWriteTarget($.model));
    if (!editTarget) return $.evolve({ pendingConvert: null });

    const humanNotice = p.anchorRef
      ? `Anchored in ${humanRefLabel(p.anchorRef)}`
      : undefined;

    const excluded = p.excludedArtifactIndices ?? [];
    if (p.mode === "inline") {
      if (!p.changed) return $.model;
      const scoped = p.scopedTarget;
      let targetSource = scoped
        ? spliceScopedScript(
            scoped.spliceBase,
            scoped.scope,
            scoped.currentChapter,
            p.nextSource,
            scoped.viewQuery,
            scoped.translation,
          )
        : p.nextSource;
      // If converting a ::: draft emitted an @REF or chain that already exists elsewhere
      // in study.leaf, semantically merge the promoted lines so no duplicate @REF or chain blocks appear.
      if (!scoped && p.preview.trim().length > 0 && p.targetLine != null) {
        const prevDoc = parseDocument(editTarget.source);
        const hitDraft = prevDoc.drafts.find((d) => d.line === p.targetLine);
        if (hitDraft && p.remainingBlocks === 0 && excluded.length === 0) {
          const promotedDoc = parseDocument(`by ${activeHumanActor($.model)}\n\n${p.preview.trim()}\n`);
          const existingRefs = new Set(prevDoc.artifacts.map((a) => (a.kind === "xref" ? a.from : a.ref)));
          const existingChains = new Set(prevDoc.chains.map((c) => c.name.toLowerCase()));
          const overlapsRef = promotedDoc.artifacts.some((a) =>
            existingRefs.has(a.kind === "xref" ? a.from : a.ref),
          );
          const overlapsChain = promotedDoc.chains.some((c) => existingChains.has(c.name.toLowerCase()));
          if (overlapsRef || overlapsChain) {
            const origLines = editTarget.source.split("\n");
            const withoutDraft = [
              ...origLines.slice(0, Math.max(0, hitDraft.line - 1)),
              ...origLines.slice(Math.min(origLines.length, hitDraft.endLine)),
            ].join("\n");
            const merged = mergeLeafForSync(
              withoutDraft,
              `by ${activeHumanActor($.model)}\n\n${p.preview.trim()}\n`,
              null,
            );
            if (merged.merged.trim().length > 0) {
              targetSource = merged.merged;
            }
          }
        }
      }
      let nextPending: PendingConvert | null = null;
      if (!scoped) {
        if (excluded.length > 0) {
          nextPending = buildNextDraftPending(
            $,
            targetSource,
            (p.draftIndex ?? 0) + 1,
            false,
            Boolean(p.stepAfterApply),
          );
        } else {
          const nextLines = parseDocument(targetSource).drafts.map((d) => d.line);
          const prefIdx = Math.min(p.draftIndex ?? 0, Math.max(nextLines.length - 1, 0));
          nextPending = buildNextDraftPending(
            $,
            targetSource,
            prefIdx,
            p.remainingBlocks > 0 && p.convertedArtifacts > 0 && !p.anchorRef,
            Boolean(p.stepAfterApply),
          );
        }
      }
      return applyConvertedDraftBlocks(
        $,
        {
          source: targetSource,
          convertedBlocks: p.convertedBlocks,
          convertedArtifacts: p.convertedArtifacts,
          remainingBlocks: p.remainingBlocks,
          changed: targetSource !== editTarget.source,
        },
        nextPending,
        humanNotice,
      );
    }
    const actor = activeHumanActor($.model);
    const finalSnippet = buildSpreadPreviewText(p.preview, p, actor);
    const pinnedRefs = p.anchorRef
      ? [p.anchorRef, ...(p.evidenceRefs ?? []).map((e) => e.ref)]
      : [];
    const wantsChain = Boolean(p.includeChain) && pinnedRefs.length >= 2;
    if (!finalSnippet) {
      return $.evolve({ pendingConvert: null });
    }
    const resolvedChainTitle = wantsChain
      ? resolveSpreadChainTitle(
          p.chainTitle ?? "",
          p.draftText ?? p.focusedDraft?.text ?? "",
          p.anchorRef ?? null,
        )
      : "";

    if (p.rawEdit) {
      const baseLines = p.rawEdit.activeBase.split("\n");
      const startIdx = Math.max(0, Math.min(p.rawEdit.startLine - 1, baseLines.length));
      const endIdx = Math.max(startIdx, Math.min(p.rawEdit.endLine, baseLines.length));
      const wasDraftFence = (baseLines[startIdx] ?? "").trim().startsWith(":::");
      let formatted: string;
      if (wasDraftFence && !p.rawEdit.scopedTarget) {
        const withoutDraft = [
          ...baseLines.slice(0, startIdx),
          ...baseLines.slice(endIdx),
        ].join("\n");
        const baseDoc = /^\s*by\s+/im.test(withoutDraft)
          ? withoutDraft
          : `by ${actor}\n\n${withoutDraft}`;
        const merged = mergeLeafForSync(baseDoc, `by ${actor}\n\n${finalSnippet}\n`, null);
        formatted = merged.merged.trim().length > 0
          ? merged.merged
          : formatDocument(
              [...baseLines.slice(0, startIdx), ...finalSnippet.split("\n"), ...baseLines.slice(endIdx)].join("\n"),
            );
      } else {
        const replacementLines = finalSnippet.split("\n");
        const replacedActive = [
          ...baseLines.slice(0, startIdx),
          ...replacementLines,
          ...baseLines.slice(endIdx),
        ].join("\n");
        const nextFullRaw = p.rawEdit.scopedTarget
          ? spliceScopedScript(
              p.rawEdit.scopedTarget.spliceBase,
              p.rawEdit.scopedTarget.scope,
              p.rawEdit.scopedTarget.currentChapter,
              replacedActive,
              p.rawEdit.scopedTarget.viewQuery,
              p.rawEdit.scopedTarget.translation,
            )
          : replacedActive;
        formatted = formatDocument(nextFullRaw);
      }
      const editNotice = wantsChain
        ? `Updated chain “${resolvedChainTitle}”`
        : p.rawEdit.label.replace(/^Edit\s+/i, "Updated ");
      return applyConvertedDraftBlocks(
        $,
        {
          source: formatted,
          convertedBlocks: 1,
          convertedArtifacts: Math.max(1, p.convertedArtifacts + (wantsChain ? 1 : 0)),
          remainingBlocks: 0,
          changed: formatted !== editTarget.source,
        },
        null,
        editNotice,
        editTarget,
      );
    }

    const base = editTarget.source.trimEnd();
    const hasHeader = /^\s*by\s+/im.test(base);
    const incomingDoc = `by ${actor}\n\n${finalSnippet}\n`;
    let formatted: string;
    if (base.length === 0) {
      formatted = formatDocument(incomingDoc);
    } else {
      const baseDoc = hasHeader ? `${base}\n` : `by ${actor}\n\n${base}\n`;
      const merged = mergeLeafForSync(baseDoc, incomingDoc, null);
      formatted = merged.merged.trim().length > 0
        ? merged.merged
        : formatDocument(`${baseDoc}\n${finalSnippet}\n`);
    }
    const applyNotice = wantsChain
      ? (p.draftText ?? "").trim().length > 0 && p.anchorRef
        ? `Anchored in ${humanRefLabel(p.anchorRef)} + chain`
        : `Saved chain “${resolvedChainTitle}”`
      : humanNotice;
    return applyConvertedDraftBlocks(
      $,
      {
        source: formatted,
        convertedBlocks: Math.max(p.convertedBlocks, wantsChain ? 1 : 0),
        convertedArtifacts: Math.max(1, p.convertedArtifacts + (wantsChain ? 1 : 0)),
        remainingBlocks: p.remainingBlocks,
        changed: formatted !== editTarget.source,
      },
      null,
      applyNotice,
      editTarget,
    );
  },
  StagePendingConvert: ($) => {
    const p = $.model.pendingConvert;
    const editTarget = resolveRawEditTarget($.model) ?? resolveGuiWriteTarget($.model);
    if (!p) return $.evolve({ pendingConvert: null });
    const rawBody = (p.mode === "brainstorm" ? (p.draftText ?? p.rawSource) : p.rawSource).trim();
    const pinnedRefs = p.anchorRef
      ? [p.anchorRef, ...(p.evidenceRefs ?? []).map((e) => e.ref)]
      : [];
    const actor = activeHumanActor($.model);
    let body = rawBody;
    if (p.mode === "brainstorm" && pinnedRefs.length > 0) {
      const spreadSnippet = buildSpreadPreviewText(p.preview, p, actor).trim();
      if (spreadSnippet) {
        body = spreadSnippet;
      } else if (p.anchorRef) {
        body = rawBody ? `@${p.anchorRef}\n  note:\n    ${rawBody}` : `@${p.anchorRef}`;
      }
    }
    if (!body) return $.evolve({ pendingConvert: null });
    const delim = safeDraftFenceDelim(body);
    const hintText = p.mode === "brainstorm" && pinnedRefs.length > 0 ? "" : p.hint.trim();
    const stageDate = p.dateOverride ?? p.effectiveDate ?? p.focusedDraft?.date ?? todayIsoDate();
    const hasDateBracket = /\[[^\]]*\bdate\s+\d{4}-\d{2}-\d{2}\b[^\]]*\]/i.test(hintText);
    const dateSuffix = stageDate && !hasDateBracket ? `[date ${stageDate}]` : "";
    const openParts = [delim, hintText, dateSuffix].filter(Boolean);
    const openLine = openParts.join(" ");
    const fencedBlock = /^:::/m.test(body) ? body : `${openLine}\n${body}\n${delim}`;
    const base = editTarget.source.trimEnd();
    const hasHeader = /^\s*by\s+/im.test(base);
    const nextSource = base.length > 0
      ? hasHeader
        ? `${base}\n\n${fencedBlock}\n`
        : `by ${activeHumanActor($.model)}\n\n${base}\n\n${fencedBlock}\n`
      : `by ${activeHumanActor($.model)}\n\n${fencedBlock}\n`;
    const prevActive = getActiveEditorText($.model);
    const nextCur = nextSource.length;
    recordRawHistory(
      $.model,
      prevActive,
      [{ anchor: $.model.editorCursor, head: $.model.editorCursor }],
      nextSource,
      nextSource,
      [{ anchor: nextCur, head: nextCur }],
      "discrete",
    );
    const clearNoticeCmd = FlashRawFormatNotice.make().pipe(
      Command.map(() => Msg.ClearRawFormatNotice()),
    );
    const forcePrimary = "forceEnablePrimary" in editTarget && editTarget.forceEnablePrimary;
    return commitSourceChange(
      $,
      {
        ...patchForTargetSource($.model, editTarget, nextSource),
        ...(forcePrimary ? { primaryEnabled: true } : {}),
        scriptScope: "all" as const,
        chapterEditorDraft: null,
        pendingConvert: null,
        editorCursor: nextCur,
        editorCursors: [],
        rawFormatNotice: "Staged in ::: draft block",
      },
      {
        commitSummary: `Stage ${p.filename ?? "notes"} in draft block`,
        extraCmds: [clearNoticeCmd],
      },
    );
  },
  CancelPendingConvert: ($) => $.evolve({ pendingConvert: null }),
  ClearRawFormatNotice: ($) => $.evolve({ rawFormatNotice: null }),
  ApplyOrder: ($, { mode }) => {
    const fromOmni = $.model.openPanel === "omni";
    const editTarget = resolveRawEditTarget($.model);
    if (!editTarget) {
      const nextPatch = {
        orderMode: mode,
        rawWindowStart: 0,
        openPanel: fromOmni ? ("none" as const) : $.model.openPanel,
        ...(fromOmni && $.model.viewMode !== "split" ? { viewMode: "raw" as const } : {}),
      };
      return $.evolve(nextPatch).run(persistCmd({ ...$.model, ...nextPatch }));
    }
    const hasEmpty = hasEmptyRefBlock(editTarget.source);
    if (hasEmpty) {
      return applyOrderedSource(
        $,
        editTarget.source,
        mode,
        fromOmni,
        "Order saved — finish empty @REF block to reorder",
      );
    }
    try {
      const parsed = parseDocument(editTarget.source);
      const hasErrors = parsed.diagnostics.some((d) => d.severity === "error");
      const nextSource = hasErrors ? editTarget.source : orderDocument(editTarget.source, mode);
      const preserveNotice = hasErrors ? "Order saved — fix syntax error to reorder" : null;
      return applyOrderedSource($, nextSource, mode, fromOmni, preserveNotice);
    } catch {
      const savedCanonicalCursor = snapshotCanonicalCursor($.model);
      return $.evolve({
        orderMode: mode,
        rawCanonicalCursor: savedCanonicalCursor,
        openPanel: fromOmni ? ("none" as const) : $.model.openPanel,
        ...(fromOmni && $.model.viewMode !== "split" ? { viewMode: "raw" as const } : {}),
      }).run(
        OrderWithWasm.make({
          source: editTarget.source,
          mode,
          openScript: fromOmni,
        }).pipe(Command.map((res) => Msg.OrderedSource(res))),
      );
    }
  },
  OrderedSource: ($, { source: nextSource, mode, openScript }) =>
    applyOrderedSource($, nextSource, mode, openScript),
  JumpToLastTypedRef: ($) => {
    const ref = $.model.rawLastTypedRef;
    if (!ref) return $.model;
    const isReadOnly = resolveRawEditTarget($.model) === null;
    const activeText = isReadOnly ? composeActiveRawSlice($.model).text : getActiveEditorText($.model);
    const target = findRefBlockInText(activeText, ref);
    if (!target) return $.model;
    return $.evolve({
      editorCursor: target.blockEndOffset,
      rawCanonicalCursor: nextCanonicalCursor($.model, target.blockEndOffset),
      editorCursors: [],
      editorCompleteOpen: false,
    }).run(ScrollRawToLine.make({ line: target.line, smooth: true }));
  },
};

export interface ScriptDrawerState {
  readonly isScriptSourceOpen: boolean;
  readonly isReadOnly: boolean;
  readonly activeEditorText: string;
  readonly chapterLineMap: readonly (number | null)[] | null;
  readonly targetChains: readonly ChainDef[];
  readonly sliceBlockCount: number;
  readonly activeFullLine: number | undefined;
  readonly primaryGuided: readonly GuidedDiagnostic[];
  readonly suggestionCount: number;
  readonly editorIntelliSense: CompletionResult;
  readonly needsCanonicalFormat: boolean;
  readonly hasConvertDrafts: boolean;
  readonly canStampToday: boolean;
}

export function computeScriptDrawerState(
  model: Model,
  ws: DerivedWorkspace,
  todayIso: string,
  tools: StudyTools | null,
): ScriptDrawerState {
  const { primaryDoc, allTags, allPlans, errorCount } = ws;
  const isScriptSourceOpen = resolveModelSplitLayout(model).showsRaw;
  const rawChapter = effectiveRawChapter(model);
  const editTarget = resolveRawEditTarget(model);
  const isReadOnly = editTarget === null;
  if (isScriptSourceOpen && isReadOnly) {
    const composed = composeActiveRawSlice(model);
    return {
      isScriptSourceOpen,
      isReadOnly: true,
      activeEditorText: composed.text,
      chapterLineMap: null,
      targetChains: [],
      sliceBlockCount: composed.blockCount,
      activeFullLine: undefined,
      primaryGuided: [],
      suggestionCount: 0,
      editorIntelliSense: { context: "none", label: "", items: [] },
      needsCanonicalFormat: false,
      hasConvertDrafts: false,
      canStampToday: false,
    };
  }
  const targetSource = editTarget?.source ?? model.source;
  const targetDoc =
    editTarget && editTarget.kind === "layer"
      ? parseDocument(editTarget.source)
      : primaryDoc;
  const targetErrorCount =
    editTarget && editTarget.kind === "layer"
      ? targetDoc.diagnostics.filter((d) => d.severity === "error").length
      : errorCount;
  const viewQuery = model.scriptScope === "view" ? (activeSavedView(model)?.query ?? null) : null;
  const chapterSlice =
    isScriptSourceOpen && model.scriptScope !== "all"
      ? extractScopedScript(targetSource, model.scriptScope, rawChapter, viewQuery, model.translation)
      : null;
  const activeEditorText = isScriptSourceOpen ? getActiveEditorText(model, chapterSlice?.text) : "";
  const chapterLineMap = isScriptSourceOpen ? resolveChapterSliceLineMap(model, chapterSlice) : null;
  const activeSliceLine = isScriptSourceOpen ? lineNumberAt(activeEditorText, model.editorCursor) : undefined;
  const activeFullLine =
    activeSliceLine === undefined
      ? undefined
      : chapterLineMap !== null
        ? (chapterLineMap[activeSliceLine - 1] ?? undefined)
        : activeSliceLine;
  const meActor = activeHumanActor(model);
  const primaryGuided = isScriptSourceOpen
    ? getCachedGuidedDiagnostics(targetSource, targetDoc, activeFullLine, rawChapter, todayIso, meActor, tools)
    : [];
  const suggestionCount = isScriptSourceOpen
    ? primaryGuided.filter((g) => g.tone === "suggestion").length
    : targetErrorCount;
  const editorIntelliSense: CompletionResult =
    isScriptSourceOpen && model.editorCompleteOpen
      ? computeEditorIntelliSense(
          activeEditorText,
          model.editorCursor,
          model.translation,
          {
            currentChapter: rawChapter,
            tags: allTags,
            plans: allPlans,
            activeActor: meActor,
          },
          intelliSenseScope(model.scriptScope),
          todayIso,
          tools,
          model.editorCompleteManual,
        )
      : { context: "none", label: "", items: [] };
  const scopedFmt =
    isScriptSourceOpen && model.scriptScope !== "all"
      ? computeScopedFormat(targetSource, activeEditorText, model.orderMode)
      : null;
  const needsCanonicalFormat = isScriptSourceOpen
    ? scopedFmt !== null
      ? scopedFmt.changed
      : computeNeedsFormat(targetSource, model.orderMode, targetErrorCount > 0 || hasEmptyRefBlock(targetSource))
    : false;
  const hasConvertDrafts = isScriptSourceOpen
    ? scopedFmt !== null
      ? scopedFmt.hasConvertDrafts || targetDoc.drafts.some((d) => !d.ownerRef && !d.hint)
      : targetDoc.drafts.length > 0 || targetDoc.diagnostics.some((d) => d.code === "W007")
    : false;
  const canStampToday = (() => {
    if (!isScriptSourceOpen || activeEditorText.length === 0) return false;
    const stampLines =
      model.editorCursors.length > 1
        ? cursorsToDistinctLines(activeEditorText, model.editorCursors)
        : activeSliceLine !== undefined
          ? [activeSliceLine]
          : [];
    return computeCanStampToday(activeEditorText, stampLines, meActor, todayIso);
  })();
  return {
    isScriptSourceOpen,
    isReadOnly: false,
    activeEditorText,
    chapterLineMap,
    targetChains: targetDoc.chains,
    sliceBlockCount: chapterSlice?.blockCount ?? 0,
    activeFullLine,
    primaryGuided,
    suggestionCount,
    editorIntelliSense,
    needsCanonicalFormat,
    hasConvertDrafts,
    canStampToday,
  };
}

export function renderRawTopPill(
  h: Html.H<Msg>,
  model: Model,
  needsCanonicalFormat: boolean,
  hasConvertDrafts = false,
  canStampToday = false,
  todayIso = todayIsoDate(),
  opts: { readonly embeddedInSplit?: boolean } = {},
) {
  const layout = resolveModelSplitLayout(model);
  if (!layout.showsRaw) return null;
  const rawChapter = effectiveRawChapter(model);
  const chapterLabel = humanRefLabel(rawChapter);
  const isSplit = Boolean(opts.embeddedInSplit && layout.isSplitActive);
  const showUnsyncedStepper = isSplit && !model.splitSyncedToReader && model.scriptScope === "chapter";
  const prevRawChap = showUnsyncedStepper ? prevLoadedChapter(rawChapter) : null;
  const nextRawChap = showUnsyncedStepper ? nextLoadedChapter(rawChapter) : null;

  const uiOrderMode = model.orderMode;

  const isReadOnly = !isPrimarySoloRaw(model);
  const canConvert = !isReadOnly && hasConvertDrafts;
  const canFormat = !isReadOnly && !canConvert && needsCanonicalFormat;
  const fmtShortcut = formatShortcutCombo("alt+shift+f");
  const scopeLabel = scopedViewDisplayLabel(model);
  const fmtTitle = isReadOnly
    ? "Read-only view — switch to My notes solo to format study.leaf"
    : canConvert
      ? scopeLabel
        ? `Convert draft blocks in ${scopeLabel} into proposed @REF entries`
        : "Convert fenced draft blocks into proposed @REF entries"
      : canFormat
        ? scopeLabel
          ? `Format ${scopeLabel} indentation & order (${fmtShortcut})`
          : `Format .leaf indentation & order (${fmtShortcut})`
        : scopeLabel
          ? `${scopeLabel} already formatted (${fmtShortcut})`
          : `Already formatted (${fmtShortcut})`;

  const canStamp = !isReadOnly && canStampToday;
  const stampTitle = isReadOnly
    ? "Read-only view — switch to My notes solo to stamp dates"
    : canStamp
      ? model.editorCursors.length > 1
        ? `Stamp [date ${todayIso}] on selected lines`
        : `Stamp [date ${todayIso}] on current line`
      : "Place cursor on an undated statement to stamp today's date";

  return h.div
    .key("raw:top-pill")
    .class("raw-pill-dock", isSplit && "is-split-embedded")
    .attr("role", "toolbar")
    .attr("aria-label", "Raw .leaf controls")
    .children(
      h.div.key("raw:pill").class("raw-pill").children(
        h.div
          .class("raw-scope-seg")
          .attr("role", "radiogroup")
          .attr("aria-label", "Script scope")
          .children(
            ...(
              [
                { scope: "chapter" as const, label: "Chapter", title: `Current chapter (${chapterLabel})` },
                { scope: "all" as const, label: "All", title: "Full .leaf file" },
              ] as const
            ).map((item) => {
              const active = model.scriptScope === item.scope;
              return h.button
                .key(`scp:${item.scope}`)
                .class("raw-scope-opt", active && "is-active")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", active ? "true" : "false")
                .attr("title", item.title)
                .on("click", Msg.SetScriptScope({ scope: item.scope }))
                .children(item.label);
            }),
          ),
        isSplit
          ? h.button
              .class("pill-ico-btn raw-sync-btn", model.splitSyncedToReader && "is-synced")
              .attr("type", "button")
              .attr("aria-pressed", model.splitSyncedToReader ? "true" : "false")
              .attr(
                "aria-label",
                model.splitSyncedToReader
                  ? "Synced with Reader chapter — click to browse Raw independently"
                  : "Independent Raw chapter — click to sync with Reader",
              )
              .attr(
                "title",
                model.splitSyncedToReader
                  ? "Synced with Reader (click to unlock)"
                  : "Independent Raw chapter (click to sync with Reader)",
              )
              .on("click", Msg.ToggleSplitSync())
              .children(icon(h, model.splitSyncedToReader ? I.link : I.linkBreak, 14))
          : null,
        showUnsyncedStepper
          ? h.div.class("raw-chap-stepper").children(
              h.button
                .class("pill-ico-btn raw-chap-step")
                .attr("type", "button")
                .attr("disabled", prevRawChap ? undefined : "true")
                .attr("aria-label", prevRawChap ? `Previous Raw chapter (${humanRefLabel(prevRawChap)})` : "First chapter")
                .attr("title", prevRawChap ? humanRefLabel(prevRawChap) : "First chapter")
                .on("click", Msg.StepRawChapter({ delta: -1 }))
                .children(icon(h, I.chevLeft, 12)),
              h.span
                .class("raw-chap-lbl")
                .attr("title", `Raw .leaf scoped to ${chapterLabel}`)
                .children(chapterLabel),
              h.button
                .class("pill-ico-btn raw-chap-step")
                .attr("type", "button")
                .attr("disabled", nextRawChap ? undefined : "true")
                .attr("aria-label", nextRawChap ? `Next Raw chapter (${humanRefLabel(nextRawChap)})` : "Last chapter")
                .attr("title", nextRawChap ? humanRefLabel(nextRawChap) : "Last chapter")
                .on("click", Msg.StepRawChapter({ delta: 1 }))
                .children(icon(h, I.chevRight, 12)),
            )
          : null,
        h.span.class("pill-sep").attr("aria-hidden", "true"),
        h.div
          .class("raw-order-seg")
          .attr("role", "radiogroup")
          .attr("aria-label", "Order .leaf blocks")
          .children(
            ...ORDER_OPTIONS.map((opt) => {
              const active = uiOrderMode === opt.mode;
              return h.button
                .key(`ord:${opt.mode}`)
                .class("raw-order-opt", active && "is-active")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", active ? "true" : "false")
                .attr("aria-label", `${opt.label} — ${opt.title}`)
                .attr("title", `${opt.label} (${opt.title})`)
                .on("click", Msg.ApplyOrder({ mode: opt.mode }))
                .children(icon(h, opt.icon, opt.mode === "canonical" ? 13 : 12));
            }),
          ),
        h.span.class("pill-sep").attr("aria-hidden", "true"),
        h.button
          .class("pill-ico-btn raw-upload-btn")
          .attr("type", "button")
          .attr("disabled", isReadOnly ? "true" : undefined)
          .attr("aria-label", "Import or drop files into study.leaf")
          .attr(
            "title",
            isReadOnly
              ? "Read-only view — switch to My notes solo to import into study.leaf"
              : "Import or drop files (.leaf, .md, .txt, .note, .rmdoc, Logos, YouVersion, CSV)",
          )
          .on("click", Msg.ImportLeaf())
          .children(icon(h, I.upload, 14)),
        h.button
          .class("pill-ico-btn raw-find-btn", model.findOpen && "is-open")
          .attr("type", "button")
          .attr("aria-pressed", model.findOpen ? "true" : "false")
          .attr("aria-label", "Find and replace in script")
          .attr("title", `Find & Replace (${formatShortcutCombo("mod+f")})`)
          .on(
            "click",
            model.findOpen
              ? Msg.CloseScriptFind()
              : Msg.OpenScriptFind({ withReplace: false }),
          )
          .children(icon(h, I.search, 14)),
        h.button
          .class("pill-ico-btn raw-spread-btn")
          .attr("type", "button")
          .attr("aria-label", "Open block or selection in visual spread editor")
          .attr("title", "Open current block or selection in visual spread")
          .on("mousedown", Msg.OpenRawSelectionInSpread({}), { preventDefault: true })
          .on("keydown", ({ key }) =>
            key === "Enter" || key === " " ? Msg.OpenRawSelectionInSpread({}) : undefined,
          )
          .children(icon(h, I.note, 14)),
        h.button
          .class("pill-ico-btn raw-stamp-btn", canStamp ? "is-ready" : "is-clean")
          .attr("type", "button")
          .attr("disabled", canStamp ? undefined : "true")
          .attr("aria-label", stampTitle)
          .attr("title", stampTitle)
          .on("click", Msg.EditorStampToday())
          .children(icon(h, I.calendar, 14)),
        h.button
          .class(
            "pill-ico-btn raw-fmt-btn",
            canConvert ? "is-convert" : canFormat ? "is-dirty" : "is-clean",
          )
          .attr("type", "button")
          .attr("disabled", canConvert || canFormat ? undefined : "true")
          .attr("aria-label", fmtTitle)
          .attr("title", fmtTitle)
          .on("click", canConvert ? Msg.ConvertDraftBlocks() : Msg.FormatSource())
          .children(
            icon(h, canConvert ? I.arrow : I.format, 14),
            canConvert
              ? h.span.class("raw-fmt-lbl").children("Convert")
              : null,
          ),
        isSplit
          ? h.button
              .class("pill-ico-btn raw-flip-btn")
              .attr("type", "button")
              .attr("aria-label", "Swap Reader and Raw .leaf sides")
              .attr("title", model.splitRawSide === "trailing" ? "Move Raw .leaf to left" : "Move Raw .leaf to right")
              .on("click", Msg.FlipSplitSide())
              .children(icon(h, I.arrowsLeftRight, 13))
          : null,
      ),
      model.rawFormatNotice
        ? h.div
            .key("raw:format-notice")
            .class("raw-format-notice")
            .attr("role", "status")
            .attr("aria-live", "polite")
            .children(model.rawFormatNotice)
        : null,
    );
}

let lastRoChainsText = "";
let lastRoChains: readonly ChainDef[] = [];
let lastChainLinkCacheKey: {
  readonly chains: readonly ChainDef[];
  readonly lineMap: readonly (number | null)[] | null;
  readonly windowStart: number;
  readonly result: Map<number, RawChainLink> | null;
} | null = null;

function resolveRawChainLinksByLine(
  isReadOnly: boolean,
  activeEditorText: string,
  targetChains: readonly ChainDef[],
  chapterLineMap: readonly (number | null)[] | null,
  origToSliceLine: ReadonlyMap<number, number> | null,
  windowStartLine: number,
): ReadonlyMap<number, RawChainLink> | null {
  let chains: readonly ChainDef[];
  let mapRef: readonly (number | null)[] | null;
  if (isReadOnly) {
    if (!activeEditorText.includes("chain")) return null;
    if (activeEditorText !== lastRoChainsText) {
      lastRoChainsText = activeEditorText;
      lastRoChains = parseDocument(activeEditorText).chains;
    }
    chains = lastRoChains;
    mapRef = null;
  } else {
    chains = targetChains;
    mapRef = chapterLineMap;
  }
  if (chains.length === 0) return null;
  if (
    lastChainLinkCacheKey &&
    lastChainLinkCacheKey.chains === chains &&
    lastChainLinkCacheKey.lineMap === mapRef &&
    lastChainLinkCacheKey.windowStart === windowStartLine
  ) {
    return lastChainLinkCacheKey.result;
  }
  const byLine = new Map<number, RawChainLink>();
  for (const chain of chains) {
    const url = routeBibleChainUrl(chain);
    if (!url) continue;
    const sliceLine = !isReadOnly && origToSliceLine !== null ? origToSliceLine.get(chain.line) : chain.line;
    if (!sliceLine) continue;
    const visibleLine = sliceLine - windowStartLine;
    if (visibleLine >= 1) {
      byLine.set(visibleLine, {
        name: chain.name,
        refs: chain.refs,
        rel: chain.rel,
        url,
      });
    }
  }
  const result = byLine.size > 0 ? byLine : null;
  lastChainLinkCacheKey = { chains, lineMap: mapRef, windowStart: windowStartLine, result };
  return result;
}

function renderRawEditorBody(
  h: Html.H<Msg>,
  model: Model,
  tools: StudyTools | null,
  state: ScriptDrawerState,
) {
  const { activeEditorText, chapterLineMap, activeFullLine, primaryGuided, editorIntelliSense } = state;
  const fullGuideLines = new Set(
    primaryGuided
      .filter((g) => g.tone === "suggestion" && !(model.editorFocused && g.line === activeFullLine))
      .map((g) => g.line),
  );
  const origToSliceLine =
    chapterLineMap !== null
      ? new Map(
          chapterLineMap
            .map((origLine, idx) => (origLine !== null ? ([origLine, idx + 1] as const) : null))
            .filter((entry): entry is readonly [number, number] => entry !== null),
        )
      : null;
  const guideLines =
    origToSliceLine !== null
      ? new Set(
          Array.from(fullGuideLines)
            .map((orig) => origToSliceLine.get(orig) ?? -1)
            .filter((n) => n > 0),
        )
      : fullGuideLines;
  const guideKey = guideLines.size > 0 ? Array.from(guideLines).sort((a, b) => a - b).join(",") : "";
  const isWindowedReadOnly = state.isReadOnly && activeEditorText.length > RAW_WINDOW_CHAR_THRESHOLD;
  const textWindow = isWindowedReadOnly
    ? sliceTextWindow(activeEditorText, model.rawWindowStart, RAW_WINDOW_LINE_SIZE)
    : null;
  const tokenLines = textWindow
    ? getCachedScriptTokens(textWindow.text, tools, textWindow.initialNoteState)
    : getCachedScriptTokens(activeEditorText, tools);
  // Only show syntax hits for finished lines (never flag the line the user is actively typing on)
  const visibleGuided = (
    origToSliceLine !== null
      ? primaryGuided.filter((g) => origToSliceLine.has(g.line))
      : primaryGuided
  ).filter((g) => !(model.editorFocused && g.line === activeFullLine));
  const otherCount =
    origToSliceLine !== null
      ? primaryGuided.filter((g) => !origToSliceLine.has(g.line) && !(model.editorFocused && g.line === activeFullLine)).length
      : 0;
  const fixableCount = visibleGuided.filter(
    (g) => g.tone !== "typing" && g.fixes.length > 0,
  ).length;
  const isItems = editorIntelliSense.items.slice(0, INTELLISENSE_MAX_ITEMS);
  const activeIsIndex = isItems.length > 0 ? Math.min(model.editorCompleteIndex, isItems.length - 1) : 0;
  const caretAnchorPos =
    !isWindowedReadOnly && isItems.length > 0
      ? (() => {
          const cur = Math.max(0, Math.min(model.editorCursor, activeEditorText.length));
          const lineStart = cur > 0 ? activeEditorText.lastIndexOf("\n", cur - 1) + 1 : 0;
          const first = isItems[0];
          const anchorIdx =
            first && first.replaceStart >= lineStart && first.replaceStart <= cur
              ? first.replaceStart
              : cur;
          return measureEditorCaretAnchor(
            activeEditorText,
            anchorIdx,
            isItems.length,
            Boolean(editorIntelliSense.searchQuery),
          );
        })()
      : null;

  const findResult =
    model.findOpen && model.findQuery.length > 0
      ? findAllMatches(activeEditorText, findOptionsFromModel(model))
      : null;
  const findCount = findResult?.matches.length ?? 0;
  const findActiveIdx =
    findCount > 0 ? (((model.findActiveIndex % findCount) + findCount) % findCount) : 0;
  const lineMatchesByLine = (() => {
    if (!findResult || findResult.matches.length === 0) return null;
    if (!textWindow) {
      return buildLineMatchMap(activeEditorText, findResult.matches, findActiveIdx);
    }
    const localMatches: Array<{ readonly start: number; readonly end: number; readonly line: number; readonly col: number }> = [];
    let localActiveIdx = -1;
    for (let i = 0; i < findResult.matches.length; i++) {
      const m = findResult.matches[i];
      if (m.end <= textWindow.startOffset || m.start > textWindow.endOffset) continue;
      if (i === findActiveIdx) localActiveIdx = localMatches.length;
      localMatches.push({
        start: Math.max(0, m.start - textWindow.startOffset),
        end: Math.min(textWindow.endOffset, m.end) - textWindow.startOffset,
        line: m.line - textWindow.startLine,
        col: m.col,
      });
    }
    return localMatches.length > 0
      ? buildLineMatchMap(textWindow.text, localMatches, localActiveIdx)
      : null;
  })();
  const hasMultiCursor = !isWindowedReadOnly && model.editorCursors.length > 1;
  const lineCursorsByLine = hasMultiCursor
    ? buildLineCursorMap(activeEditorText, model.editorCursors)
    : null;
  const modActiveRef = !hasMultiCursor && model.rawRefHover?.mod ? model.rawRefHover.ref : null;
  const modActiveUrl = !hasMultiCursor ? model.rawUrlHover : null;
  const chainLinksByLine = resolveRawChainLinksByLine(
    state.isReadOnly,
    activeEditorText,
    state.targetChains,
    chapterLineMap,
    origToSliceLine,
    textWindow?.startLine ?? 0,
  );
  const activeView = model.scriptScope === "view" ? activeSavedView(model) : null;
  const showViewBanner = Boolean(activeView && !model.findOpen);
  const hasTopBar = model.findOpen || hasMultiCursor || showViewBanner;

  const renderWindowPager = (pos: "top" | "bottom") => {
    if (!textWindow || textWindow.totalLines <= RAW_WINDOW_LINE_SIZE) return null;
    const prevStart = Math.max(0, textWindow.startLine - RAW_WINDOW_LINE_SIZE);
    const nextStart = textWindow.endLine < textWindow.totalLines ? textWindow.endLine : textWindow.startLine;
    const lastPageStart =
      Math.floor((textWindow.totalLines - 1) / RAW_WINDOW_LINE_SIZE) * RAW_WINDOW_LINE_SIZE;
    const canPrev = textWindow.startLine > 0;
    const canNext = textWindow.endLine < textWindow.totalLines;
    return h.div
      .key(`wp:${pos}`)
      .class("raw-window-pager", pos === "bottom" && "is-bottom")
      .attr("role", "navigation")
      .attr("aria-label", "Large .leaf file lines")
      .children(
        h.span.class("raw-window-pager-range").children(
          `Lines ${(textWindow.startLine + 1).toLocaleString()}–${textWindow.endLine.toLocaleString()} of ${textWindow.totalLines.toLocaleString()}`,
        ),
        h.div.class("raw-window-pager-btns").children(
          h.button
            .class("raw-window-pager-btn")
            .attr("type", "button")
            .attr("disabled", canPrev ? undefined : "true")
            .attr("aria-label", "First lines")
            .attr("title", "First lines")
            .on("click", Msg.SetRawWindowStart({ line: 0 }))
            .children(icon(h, I.chevFirst, 13)),
          h.button
            .class("raw-window-pager-btn")
            .attr("type", "button")
            .attr("disabled", canPrev ? undefined : "true")
            .attr("aria-label", "Previous lines")
            .attr("title", "Previous lines")
            .on("click", Msg.SetRawWindowStart({ line: prevStart }))
            .children(icon(h, I.chevLeft, 13)),
          h.button
            .class("raw-window-pager-btn")
            .attr("type", "button")
            .attr("disabled", canNext ? undefined : "true")
            .attr("aria-label", "Next lines")
            .attr("title", "Next lines")
            .on("click", Msg.SetRawWindowStart({ line: nextStart }))
            .children(icon(h, I.chevRight, 13)),
          h.button
            .class("raw-window-pager-btn")
            .attr("type", "button")
            .attr("disabled", canNext ? undefined : "true")
            .attr("aria-label", "Last lines")
            .attr("title", "Last lines")
            .on("click", Msg.SetRawWindowStart({ line: lastPageStart }))
            .children(icon(h, I.chevLast, 13)),
        ),
      );
  };

  return h.div.class("script-body", model.findOpen && "has-find-open", hasTopBar && "has-top-bar").children(
    model.findOpen
      ? renderRawFindWidget(
          h,
          model,
          findCount,
          findActiveIdx,
          findResult?.truncated ?? false,
          findResult?.error ?? null,
        )
      : null,
    showViewBanner && activeView
      ? h.div.class("raw-view-banner").children(
          icon(h, I.bookmarkFill, 12),
          model.savedViews.length > 1
            ? h.select
                .class("raw-view-banner-select")
                .attr("aria-label", "Switch saved query view")
                .attr("title", activeView.query)
                .value(activeView.id)
                .on("change", ({ value }) => Msg.OpenSavedViewInRaw({ id: value }))
                .children(
                  ...model.savedViews.map((v) =>
                    h.option
                      .key(`svo:${v.id}`)
                      .attr("value", v.id)
                      .attr("selected", v.id === activeView.id ? "selected" : undefined)
                      .children(v.name),
                  ),
                )
            : h.span
                .class("raw-view-banner-name")
                .attr("title", activeView.name)
                .children(activeView.name),
          activeView.name !== activeView.query
            ? h.code.class("raw-view-banner-q").attr("title", activeView.query).children(activeView.query)
            : null,
          h.span.class("raw-view-banner-cnt").children(
            `${state.sliceBlockCount} ${state.sliceBlockCount === 1 ? "block" : "blocks"}`,
          ),
          h.button
            .class("raw-view-banner-ico")
            .attr("type", "button")
            .attr("aria-label", "Edit query in search")
            .attr("title", "Edit query in search")
            .on("click", Msg.OmniSetQuery({ query: activeView.query }))
            .children(icon(h, I.search, 12)),
          h.button
            .class("raw-view-banner-ico")
            .attr("type", "button")
            .attr("aria-label", "Exit view and show full .leaf file")
            .attr("title", "Show full .leaf file")
            .on("click", Msg.SetScriptScope({ scope: "all" }))
            .children(icon(h, I.close, 12)),
        )
      : null,
    hasMultiCursor ? renderMultiCursorBar(h, model, activeEditorText) : null,
    h.div.key("raw:editor-wrap").class("code-editor-wrap").children(
      h.div
        .class("code-scroll")
        .on("scroll", () => {
          syncRawJumpFab();
          return model.rawRefHover !== null
            ? Msg.SetRawRefHover({ hover: null })
            : model.rawUrlHover !== null
              ? Msg.SetRawUrlHover({ url: null })
              : undefined;
        })
        .children(
        h.div.ref(RawTopRef).class("raw-top-anchor"),
        textWindow
          ? h.div.class("code-window-view").children(
              renderWindowPager("top"),
              h.div
                .class(
                  "code-stage is-windowed-readonly",
                  (modActiveRef !== null || modActiveUrl !== null) && "is-ref-mod-link",
                )
                .on("pointermove", ({ x, y, meta, ctrl, pointerType }) => {
                  if (pointerType === "touch") return undefined;
                  const hit = findRawLinkAtPoint(x, y);
                  const mod = Boolean(meta || ctrl);
                  if (hit?.kind === "ref") {
                    if (model.rawRefHover?.ref === hit.ref && Boolean(model.rawRefHover?.mod) === mod) {
                      return undefined;
                    }
                    return Msg.SetRawRefHover({ hover: { ref: hit.ref, x, y, mod } });
                  }
                  if (hit?.kind === "url") {
                    const nextUrl = mod || hit.isChain ? hit.url : null;
                    if (model.rawUrlHover !== nextUrl) {
                      return Msg.SetRawUrlHover({ url: nextUrl });
                    }
                    return model.rawRefHover !== null ? Msg.SetRawRefHover({ hover: null }) : undefined;
                  }
                  if (model.rawRefHover !== null) return Msg.SetRawRefHover({ hover: null });
                  if (model.rawUrlHover !== null) return Msg.SetRawUrlHover({ url: null });
                  return undefined;
                })
                .on("pointerleave", () =>
                  model.rawRefHover !== null
                    ? Msg.SetRawRefHover({ hover: null })
                    : model.rawUrlHover !== null
                      ? Msg.SetRawUrlHover({ url: null })
                      : undefined,
                )
                .on("click", ({ x, y, meta, ctrl, alt, shift, button }) => {
                  if (button !== 0 || alt || shift) return undefined;
                  const hit = findRawLinkAtPoint(x, y);
                  if (hit?.kind === "url" && (meta || ctrl || hit.isChain)) {
                    return Msg.OpenExternalUrl({ url: hit.url });
                  }
                  if (!(meta || ctrl)) return undefined;
                  if (hit?.kind === "ref") return Msg.JumpToRef({ ref: hit.ref });
                  return undefined;
                })
                .children(
                  lineMatchesByLine
                    ? renderCodeHighlightLayer(
                        h,
                        tokenLines,
                        "",
                        modActiveRef,
                        modActiveUrl,
                        lineMatchesByLine,
                        null,
                        rawRowCache,
                        chainLinksByLine,
                      )
                    : h.lazy(
                        renderCodeHighlightLayer,
                        tokenLines,
                        "",
                        modActiveRef,
                        modActiveUrl,
                        null,
                        null,
                        rawRowCache,
                        chainLinksByLine,
                      ),
                ),
              renderWindowPager("bottom"),
            )
          : h.div
          .class(
            "code-stage",
            hasMultiCursor && "has-multi-cursor",
            (modActiveRef !== null || modActiveUrl !== null) && "is-ref-mod-link",
          )
          .children(
          lineMatchesByLine || lineCursorsByLine
            ? renderCodeHighlightLayer(
                h,
                tokenLines,
                guideKey,
                modActiveRef,
                modActiveUrl,
                lineMatchesByLine,
                lineCursorsByLine,
                rawRowCache,
                chainLinksByLine,
              )
            : h.lazy(
                renderCodeHighlightLayer,
                tokenLines,
                guideKey,
                modActiveRef,
                modActiveUrl,
                null,
                null,
                rawRowCache,
                chainLinksByLine,
              ),
          h.textarea
            .ref(ScriptEditorRef)
            .class("code-raw-layer", state.isReadOnly && "is-readonly")
            .attr("readonly", state.isReadOnly ? "true" : undefined)
            .attr("spellcheck", "false")
            .attr("autocomplete", "off")
            .attr("autocorrect", "off")
            .attr("autocapitalize", "off")
            .attr("enterkeyhint", "enter")
            .attr(
              "placeholder",
              (() => {
                const rawChapter = effectiveRawChapter(model);
                return state.isReadOnly
                  ? model.scriptScope === "chapter"
                    ? `No entries in ${humanRefLabel(rawChapter)} for the active .leaf files — switch scope to All or toggle another file`
                    : model.scriptScope === "book"
                      ? `No entries in ${currentBookName(rawChapter)} for the active .leaf files — switch scope to All or toggle another file`
                      : model.scriptScope === "view"
                        ? `No entries match "${activeSavedView(model)?.query ?? ""}" in the active .leaf files`
                        : "Active .leaf view is empty"
                  : model.scriptScope === "chapter"
                    ? `No annotations in ${humanRefLabel(rawChapter)} yet — type @${rawChapter}.1 or press Ctrl+Space`
                    : model.scriptScope === "book"
                      ? `No annotations in ${currentBookName(rawChapter)} yet — type @${currentBookCode(rawChapter)} or press Ctrl+Space`
                      : model.scriptScope === "view"
                        ? `No annotations match "${activeSavedView(model)?.query ?? ""}" yet — switch to All or edit the query`
                        : undefined;
              })(),
            )
            .value(activeEditorText)
            .on("input", ({ value, selectionStart }) =>
              state.isReadOnly
                ? undefined
                : Msg.EditorInput({ value, cursor: selectionStart ?? value.length }),
            )
            .on("focus", Msg.EditorFocusChanged({ focused: true }))
            .on("blur", Msg.EditorFocusChanged({ focused: false }))
            .on("pointermove", ({ x, y, meta, ctrl, pointerType }) => {
              if (pointerType === "touch" || model.editorCursors.length > 1) return undefined;
              const hit = findRawLinkAtPoint(x, y);
              const mod = Boolean(meta || ctrl);
              if (hit?.kind === "ref") {
                if (model.rawRefHover?.ref === hit.ref && Boolean(model.rawRefHover?.mod) === mod) {
                  return undefined;
                }
                return Msg.SetRawRefHover({ hover: { ref: hit.ref, x, y, mod } });
              }
              if (hit?.kind === "url") {
                const nextUrl = mod || (state.isReadOnly && hit.isChain) ? hit.url : null;
                if (model.rawUrlHover !== nextUrl) {
                  return Msg.SetRawUrlHover({ url: nextUrl });
                }
                return model.rawRefHover !== null ? Msg.SetRawRefHover({ hover: null }) : undefined;
              }
              if (model.rawRefHover !== null) return Msg.SetRawRefHover({ hover: null });
              if (model.rawUrlHover !== null) return Msg.SetRawUrlHover({ url: null });
              return undefined;
            })
            .on("pointerleave", () =>
              model.rawRefHover !== null
                ? Msg.SetRawRefHover({ hover: null })
                : model.rawUrlHover !== null
                  ? Msg.SetRawUrlHover({ url: null })
                  : undefined,
            )
            .on("mousedown", ({ alt, meta, ctrl, button }) => {
              if (alt && !meta && !ctrl && button === 0) {
                captureAltClickPrevSelection();
              }
              return undefined;
            })
            .on("click", ({ x, y, alt, meta, ctrl, shift, button }) => {
              if (button !== 0) return undefined;
              const live = readRawEditorSelection();
              if ((meta || ctrl) && !alt && !shift) {
                const hit = findRawLinkAtPoint(x, y);
                if (hit?.kind === "ref") return Msg.JumpToRef({ ref: hit.ref });
                if (hit?.kind === "url") return Msg.OpenExternalUrl({ url: hit.url });
                return undefined;
              }
              if (state.isReadOnly && !alt && !shift && !meta && !ctrl) {
                const hit = findRawLinkAtPoint(x, y);
                if (hit?.kind === "url" && hit.isChain) {
                  return Msg.OpenExternalUrl({ url: hit.url });
                }
              }
              if (alt && !meta && !ctrl) {
                const prev = consumeAltClickPrevSelection(model.editorCursor);
                return Msg.ToggleMultiCursorAt({
                  offset: live?.anchor ?? model.editorCursor,
                  prevAnchor: prev.anchor,
                  prevHead: prev.head,
                });
              }
              if (!alt && !shift && model.editorCursors.length > 1) {
                return Msg.ClearMultiCursors({ offset: live?.anchor ?? model.editorCursor });
              }
              if (!alt && !shift && !meta && !ctrl && live && live.head !== model.editorCursor) {
                return Msg.EditorCursorMoved({ cursor: live.head });
              }
              return undefined;
            })
            .on(
              "paste",
              ({ text }) =>
                model.editorCursors.length > 1 ? Msg.MultiCursorPaste({ text }) : undefined,
              { preventDefault: true },
            )
            .on("selectionchange", ({ selectionStart }) =>
              selectionStart !== null && model.editorCursors.length <= 1
                ? Msg.EditorCursorMoved({ cursor: selectionStart })
                : undefined,
            )
            .on("keyup", ({ selectionStart }) =>
              selectionStart !== null && model.editorCursors.length <= 1
                ? Msg.EditorCursorMoved({ cursor: selectionStart })
                : undefined,
            )
            .on(
              "keydown",
              ({ key, code, shift, ctrl, alt, meta, composing, repeat, selectionStart, selectionEnd }) => {
                if (composing) return undefined;
                const mod = meta || ctrl;
                const s0 = selectionStart ?? model.editorCursor;
                const s1 = selectionEnd ?? s0;
                const low = key.toLowerCase();

                // VS Code accessibility toggle: Ctrl+M toggles whether Tab indents or moves focus
                if (ctrl && !meta && !alt && !shift && (low === "m" || code === "KeyM")) {
                  tabMovesFocus = !tabMovesFocus;
                  return Msg.Noop();
                }

                // Undo / Redo across typing + programmatic edits
                if (mod && !alt && !shift && (low === "z" || code === "KeyZ")) {
                  return Msg.EditorUndo();
                }
                if (
                  (mod && shift && !alt && (low === "z" || code === "KeyZ")) ||
                  (ctrl && !meta && !alt && !shift && (low === "y" || code === "KeyY"))
                ) {
                  return Msg.EditorRedo();
                }

                // Format document (Shift+Opt+F / Shift+Alt+F — check `code` for macOS Option dead-key)
                if (alt && shift && !mod && (low === "f" || code === "KeyF")) {
                  return Msg.FormatSource();
                }

                // Go to Scripture reference under caret (F12)
                if (key === "F12" && !mod && !alt && !shift) {
                  return Msg.EditorOpenRefAtCursor({ offset: s1 });
                }

                // Step Find next/prev match right from the editor (Cmd+G / Cmd+Shift+G / F3)
                if (
                  model.findQuery &&
                  ((mod && !alt && (low === "g" || code === "KeyG")) || (key === "F3" && !mod && !alt))
                ) {
                  return Msg.StepScriptFindMatch({ delta: shift ? -1 : 1 });
                }

                // In read-only separate/merged .leaf views, allow navigation/copy/find only
                if (state.isReadOnly) {
                  if (key === "Escape") return repeat ? undefined : Msg.RawEscape({});
                  return undefined;
                }

                // VS Code multi-cursor spawning shortcuts
                if (mod && !alt && !shift && (low === "d" || code === "KeyD")) {
                  return Msg.MultiCursorAddNext({ selStart: s0, selEnd: s1 });
                }
                if (mod && shift && !alt && (low === "l" || code === "KeyL")) {
                  return Msg.MultiCursorSelectAll({ selStart: s0, selEnd: s1 });
                }
                if (alt && mod && !shift && (key === "ArrowUp" || key === "ArrowDown")) {
                  return Msg.MultiCursorAddVertical({
                    direction: key === "ArrowUp" ? -1 : 1,
                    offset: s1,
                  });
                }
                if (alt && shift && !mod && (low === "i" || code === "KeyI")) {
                  return Msg.MultiCursorSplitLines({ selStart: s0, selEnd: s1 });
                }

                // VS Code line-ledger transforms (work uniformly across 1 or N cursors)
                if (alt && !mod && !shift && (key === "ArrowUp" || key === "ArrowDown")) {
                  return Msg.EditorMoveLines({
                    direction: key === "ArrowUp" ? -1 : 1,
                    selStart: s0,
                    selEnd: s1,
                  });
                }
                if (alt && shift && !mod && (key === "ArrowUp" || key === "ArrowDown")) {
                  return Msg.EditorDuplicateLines({
                    direction: key === "ArrowUp" ? -1 : 1,
                    selStart: s0,
                    selEnd: s1,
                  });
                }
                if (mod && shift && !alt && (low === "k" || code === "KeyK")) {
                  return Msg.EditorDeleteLines({ selStart: s0, selEnd: s1 });
                }
                if (mod && !alt && !shift && (key === "/" || code === "Slash")) {
                  return Msg.EditorToggleComment({ selStart: s0, selEnd: s1 });
                }
                if (mod && !alt && key === "Enter") {
                  return Msg.EditorInsertLine({ above: shift, selStart: s0, selEnd: s1 });
                }
                if (
                  mod &&
                  !alt &&
                  !shift &&
                  (key === "]" || code === "BracketRight" || key === "[" || code === "BracketLeft")
                ) {
                  return Msg.EditorIndent({
                    outdent: key === "[" || code === "BracketLeft",
                    forceLine: true,
                    selStart: s0,
                    selEnd: s1,
                  });
                }

                // Simultaneous multi-cursor editing when 2+ cursors are active
                if (model.editorCursors.length > 1) {
                  if (key === "Escape") return Msg.ClearMultiCursors({});
                  if (mod && !alt && !shift && (low === "a" || code === "KeyA")) {
                    return Msg.EditorSelectAll();
                  }
                  if (key === "Backspace") {
                    return Msg.MultiCursorDelete({
                      direction: "backward",
                      unit: meta ? "line" : alt || ctrl ? "word" : "char",
                    });
                  }
                  if (key === "Delete") {
                    return Msg.MultiCursorDelete({
                      direction: "forward",
                      unit: meta ? "line" : alt || ctrl ? "word" : "char",
                    });
                  }
                  if (key === "Enter") return Msg.MultiCursorEnter();
                  if (key === "Tab" && !mod && !alt && !tabMovesFocus) {
                    return Msg.MultiCursorIndent({ outdent: shift });
                  }
                  if (
                    key === "ArrowLeft" ||
                    key === "ArrowRight" ||
                    key === "ArrowUp" ||
                    key === "ArrowDown" ||
                    key === "Home" ||
                    key === "End"
                  ) {
                    return Msg.MultiCursorMove({
                      key,
                      shift,
                      word: alt || (ctrl && !meta),
                      lineBoundary: meta,
                    });
                  }
                  if (mod && !alt && !shift && (low === "c" || code === "KeyC")) {
                    return Msg.MultiCursorCopy({ cut: false });
                  }
                  if (mod && !alt && !shift && (low === "x" || code === "KeyX")) {
                    return Msg.MultiCursorCopy({ cut: true });
                  }
                  if (key.length === 1 && !meta && !ctrl && !alt) {
                    return Msg.MultiCursorInsertText({ text: key });
                  }
                  return undefined;
                }

                if (
                  (ctrl && (key === " " || key === "Spacebar") && !meta && !alt) ||
                  (alt && key === "Escape" && !meta && !ctrl)
                ) {
                  return Msg.EditorCompleteTrigger();
                }
                if (isItems.length > 0) {
                  if (!alt && !mod && !shift && key === "ArrowDown") {
                    return Msg.EditorCompleteMove({ delta: 1 });
                  }
                  if (!alt && !mod && !shift && key === "ArrowUp") {
                    return Msg.EditorCompleteMove({ delta: -1 });
                  }
                  if (!alt && !mod && (key === "Tab" || (key === "Enter" && !shift))) {
                    return Msg.EditorCompleteAccept({ index: activeIsIndex });
                  }
                  if (key === "Escape") return Msg.EditorCompleteClose();
                }
                if (key === "Tab" && !mod && !alt && !tabMovesFocus) {
                  return Msg.EditorIndent({
                    outdent: shift,
                    forceLine: false,
                    selStart: s0,
                    selEnd: s1,
                  });
                }
                if (key === "Enter" && !mod && !alt) {
                  return Msg.EditorNewline({ selStart: s0, selEnd: s1 });
                }
                if (key === "Escape") {
                  return repeat ? undefined : Msg.RawEscape({});
                }
                return undefined;
              },
              { preventDefault: true },
            ),
          renderIntelliSensePopover(
            h,
            editorIntelliSense,
            activeIsIndex,
            (i) => Msg.EditorCompleteAccept({ index: i }),
            {
              extraClass: caretAnchorPos?.flipUp && "is-flip-up",
              style: caretAnchorPos
                ? `left:${caretAnchorPos.left}px;top:${caretAnchorPos.top}px`
                : "left:24px;top:96px",
            },
          ),
        ),
      ),
    ),
    visibleGuided.length > 0 || otherCount > 0
      ? (() => {
          const totalGuided = visibleGuided.length;
          const safeGuideIdx =
            totalGuided > 0 ? Math.min(Math.max(0, model.guideActiveIndex), totalGuided - 1) : 0;
          const showOneByOne = !model.guideShowAll && totalGuided > 1;
          const displayedGuided = showOneByOne ? [visibleGuided[safeGuideIdx]] : visibleGuided;
          return h.div.class("guide-tray", showOneByOne ? "is-single" : "is-all").children(
            h.div.class("guide-tray-head").children(
              h.span.class("guide-tray-title").children(
                icon(h, I.info, 13),
                visibleGuided.every((g) => g.tone === "typing") && otherCount === 0
                  ? "Writing guide"
                  : "Syntax suggestions",
                model.guideShowAll && totalGuided > 1
                  ? h.span.class("guide-tray-count").children(`${totalGuided}`)
                  : null,
              ),
              h.div.class("guide-tray-controls").children(
                showOneByOne
                  ? h.div.class("guide-pager").attr("role", "group").attr("aria-label", "Step through syntax suggestions").children(
                      h.button
                        .class("guide-pager-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Previous suggestion")
                        .attr("title", "Previous suggestion")
                        .on("click", Msg.StepGuideSuggestion({ delta: -1 }))
                        .children(icon(h, I.chevLeft, 12)),
                      h.span.class("guide-pager-count").children(`${safeGuideIdx + 1} / ${totalGuided}`),
                      h.button
                        .class("guide-pager-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Next suggestion")
                        .attr("title", "Next suggestion")
                        .on("click", Msg.StepGuideSuggestion({ delta: 1 }))
                        .children(icon(h, I.chevRight, 12)),
                    )
                  : null,
                totalGuided > 1
                  ? h.button
                      .class("guide-mode-btn")
                      .attr("type", "button")
                      .attr("aria-pressed", model.guideShowAll ? "true" : "false")
                      .attr("title", model.guideShowAll ? "Focus on one suggestion at a time" : "Show all suggestions")
                      .on("click", Msg.ToggleGuideShowAll())
                      .children(model.guideShowAll ? "One by one" : "Show all")
                  : null,
                fixableCount >= 2
                  ? h.button
                      .class("guide-fix-btn is-all")
                      .attr("type", "button")
                      .on("click", Msg.ApplyAllGuideFixes())
                      .children(icon(h, I.check, 12), `Fix all (${fixableCount})`)
                  : null,
              ),
            ),
            h.div.class("guide-list", model.guideShowAll && totalGuided > 1 && "is-all").children(
              ...displayedGuided.map((g: GuidedDiagnostic, i) => {
                const displayLine = origToSliceLine?.get(g.line) ?? g.line;
                const preview = g.fixes[0]?.preview ?? g.example;
                return h.div
                  .key(`gd:${showOneByOne ? safeGuideIdx : i}:${g.line}:${g.code}`)
                  .class(
                    "guide-item",
                    g.tone === "typing" && "is-typing",
                    g.tone === "style" && "is-style",
                  )
                  .children(
                    h.div.class("guide-item-main").children(
                      h.div.class("guide-item-top").children(
                        h.button
                          .class("guide-line-pill")
                          .attr("type", "button")
                          .attr("title", `Jump to line ${displayLine} (${g.code})`)
                          .attr("aria-label", `Jump to line ${displayLine}`)
                          .on("click", Msg.JumpToScriptLine({ line: g.line }))
                          .children(`L${displayLine}`),
                        h.span
                          .class("guide-msg")
                          .children(...renderTextWithAtRefs(h, g.message, `gdm:${i}:${g.line}`)),
                      ),
                      preview
                        ? h.code.class("guide-preview").children(`→ ${preview}`)
                        : null,
                    ),
                    g.fixes.length > 0
                      ? h.div.class("guide-actions").children(
                          ...g.fixes.map((fix) =>
                            h.button
                              .key(fix.id)
                              .class("guide-fix-btn")
                              .attr("type", "button")
                              .on(
                                "click",
                                Msg.ApplyGuideFix({ line: g.line, code: g.code, fixId: fix.id }),
                              )
                              .children(fix.label),
                          ),
                        )
                      : null,
                  );
              }),
              otherCount > 0
                ? h.div.key("gd:other").class("guide-item is-style").children(
                    h.div.class("guide-item-main").children(
                      h.span.class("guide-msg").children(
                        `${otherCount} suggestion${otherCount === 1 ? "" : "s"} elsewhere in this file`,
                      ),
                    ),
                    h.div.class("guide-actions").children(
                      h.button
                        .class("guide-fix-btn")
                        .attr("type", "button")
                        .on("click", Msg.SetScriptScope({ scope: "all" }))
                        .children(icon(h, I.fileText, 12), "Show full file"),
                    ),
                  )
                : null,
            ),
          );
        })()
      : null,
  );
}

function renderConvertQuoteSpans(
  h: Html.H<Msg>,
  text: string,
  phrase: { readonly quote: string; readonly style: string } | null,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  if (!phrase) return [h.text(text)];
  const sp = findPhraseSpan(text, phrase.quote);
  if (!sp) return [h.text(text)];
  const before = text.slice(0, sp.start);
  const match = text.slice(sp.start, sp.end);
  const after = text.slice(sp.end);
  return [
    ...(before ? [h.text(before)] : []),
    h.mark.key(`${keyPrefix}:q`).class("convert-quote-hl", `hl-${phrase.style}`).children(match),
    ...(after ? [h.text(after)] : []),
  ];
}

function renderConvertVerseInline(
  h: Html.H<Msg>,
  ref: string,
  translation: Translation,
  maxVerses: number,
  keyPrefix: string,
  phrase: { readonly quote: string; readonly style: string } | null = null,
): {
  readonly nodes: Array<View.Content<Msg>>;
  readonly loaded: boolean;
  readonly remainingVerses: number;
} {
  const allVerses = expandRefToVerses(ref);
  const slice = allVerses.slice(0, maxVerses);
  const loaded = slice
    .map((vRef) => ({ vRef, entry: VERSE_BY_REF.get(vRef) }))
    .filter((row): row is { vRef: string; entry: NonNullable<typeof row.entry> } => row.entry != null);
  if (loaded.length === 0) {
    return {
      nodes: [h.span.class("convert-verse-loading").children("Loading passage text…")],
      loaded: false,
      remainingVerses: 0,
    };
  }
  const remainingVerses = Math.max(0, allVerses.length - loaded.length);
  const nodes: Array<View.Content<Msg>> = loaded.flatMap((row, idx) => {
    const text = row.entry.text[translation] ?? row.entry.text.BSB;
    return [
      ...(idx > 0 ? [h.text(" ")] : []),
      h.sup.key(`${keyPrefix}:n:${row.vRef}`).class("convert-vnum").children(String(row.entry.verse)),
      ...renderConvertQuoteSpans(h, text, phrase, `${keyPrefix}:${row.vRef}`),
    ];
  });
  if (remainingVerses > 0) {
    nodes.push(h.text(" …"));
  }
  return { nodes, loaded: true, remainingVerses };
}

function summarizeConvertArtifact(art: {
  readonly kind: string;
  readonly preview: string;
}): string {
  const lines = art.preview
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("@"));
  if (lines.length === 0) return "";
  if (art.kind === "note") {
    const first = lines[0];
    if (/^note:/i.test(first)) {
      const body = lines[1] ?? "";
      return body.replace(/^-\s+/, "");
    }
    const quoted = /^note\s+"([^"]*)"/i.exec(first);
    return quoted ? quoted[1] : first;
  }
  if (art.kind === "xref") {
    const m = /^xref\s+(->|<->|--)\s+([^\s\[]+)/i.exec(lines[0]);
    if (m) {
      const arrow = m[1] === "<->" ? "↔" : m[1] === "--" ? "—" : "→";
      return `${arrow} ${humanRefLabel(m[2])}`;
    }
  }
  return lines[0].replace(/\s*\[[^\]]*\]\s*$/, "").trim();
}

function resolveSpreadChainTitle(
  explicitTitle: string,
  draftText: string,
  anchorRef: string | null,
): string {
  const clean = explicitTitle.trim().replace(/"/g, "");
  if (clean.length > 0) return clean;
  const tagMatch = /#([a-z0-9][a-z0-9_-]*)/i.exec(draftText);
  if (tagMatch) {
    return tagMatch[1]
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }
  const firstLine = draftText
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .find((l) => l.length > 0);
  if (firstLine) {
    const words = firstLine
      .replace(/\[\[[^\]]+\]\]/g, "")
      .replace(/#[a-z0-9_-]+/gi, "")
      .replace(/["`]/g, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length > 0) {
      const joined = words.slice(0, 6).join(" ").replace(/[.,;:!?]+$/, "");
      if (joined.length > 0) {
        return joined.length > 44 ? `${joined.slice(0, 43).trimEnd()}…` : joined;
      }
    }
  }
  return anchorRef ? humanRefLabel(anchorRef) : "Study thread";
}

function stripTempLeafHeader(doc: string): string {
  const lines = doc.split("\n");
  let idx = 0;
  while (idx < lines.length) {
    const t = lines[idx].trim();
    if (!t || /^(?:v11n|by)\s+/i.test(t)) {
      idx++;
      continue;
    }
    break;
  }
  return lines.slice(idx).join("\n").trim();
}

function buildSpreadPreviewText(
  basePreview: string,
  p: PendingConvert,
  actor: string,
): string {
  const pinnedRefs = p.anchorRef
    ? [p.anchorRef, ...(p.evidenceRefs ?? []).map((e) => e.ref)]
    : [];
  const wantsChain = Boolean(p.includeChain) && pinnedRefs.length >= 2;
  const hasNote = (p.draftText ?? p.focusedDraft?.text ?? "").trim().length > 0;
  const pureChainMode = wantsChain && !hasNote;
  const preserved = (p.rawEdit?.preservedLines ?? []).join("\n").trim();
  const base = pureChainMode ? "" : basePreview.trim();
  if (!wantsChain && !preserved) return base;

  let generated = `by ${actor}\n`;
  if (base) generated += `\n${base}\n`;
  if (wantsChain) {
    const title = resolveSpreadChainTitle(
      p.chainTitle ?? "",
      p.draftText ?? p.focusedDraft?.text ?? "",
      p.anchorRef ?? null,
    );
    for (const ref of pinnedRefs) {
      generated = appendRefToChainInSource(generated, title, ref, actor);
    }
  }
  const formattedGen = formatDocument(generated);
  if (!preserved) {
    return stripTempLeafHeader(formattedGen);
  }
  const preservedDoc = `by ${actor}\n\n${preserved}\n`;
  const merged = mergeLeafForSync(preservedDoc, formattedGen, null);
  const consolidated = merged.merged.trim().length > 0 ? merged.merged : formatDocument(`${preservedDoc}\n${stripTempLeafHeader(formattedGen)}\n`);
  return stripTempLeafHeader(consolidated);
}

export function renderConvertPreviewModal(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
  tools: StudyTools | null,
) {
  const p = model.pendingConvert;
  if (!p) return null;
  const title =
    p.rawEdit?.label
      ? p.rawEdit.label
      : p.mode === "brainstorm"
        ? "Quick capture"
        : p.mode === "file" && p.filename
          ? `Convert ${p.filename}`
          : "Convert draft";
  const focused = p.focusedDraft ?? null;
  const evidenceCandidates = p.evidenceCandidates ?? [];
  const selectedAnchor = p.anchorRef ?? null;
  const selectedEvidence = p.evidenceRefs ?? [];
  const pinnedRefs = selectedAnchor
    ? [selectedAnchor, ...selectedEvidence.map((e) => e.ref)]
    : [];
  const artifacts = p.artifacts ?? [];
  const excludedSet = new Set(p.excludedArtifactIndices ?? []);
  const showChecklist = p.mode !== "brainstorm" && !selectedAnchor && artifacts.length > 1;
  const includedCount = showChecklist
    ? artifacts.filter((a) => !excludedSet.has(a.index)).length
    : p.convertedArtifacts;

  const displayedParaphraseLinks = p.paraphraseLinks;
  const multiAnchorTies =
    new Set(displayedParaphraseLinks.map((l) => l.fromRef)).size > 1;
  const draftEditValue = p.draftText ?? focused?.text ?? "";
  const draftLines = p.draftLines ?? [];
  const draftTotal = draftLines.length;
  const draftPos = Math.min(Math.max((p.draftIndex ?? 0) + 1, 1), Math.max(draftTotal, 1));
  const showEvidenceWorkbench =
    p.mode === "brainstorm" ||
    Boolean(
      focused &&
        ((artifacts.length === 0 && p.remainingBlocks > 0) ||
          Boolean(selectedAnchor) ||
          selectedEvidence.length > 0 ||
          (artifacts.length === 0 && p.hint.trim().length > 0 && evidenceCandidates.length > 0)),
    );
  const showSpreadLayout = showEvidenceWorkbench && pinnedRefs.length > 0;
  const wantsChain = Boolean(p.includeChain) && pinnedRefs.length >= 2;
  const previewText = buildSpreadPreviewText(p.preview, p, activeHumanActor(model));
  const showPreviewPane =
    !showEvidenceWorkbench ||
    previewText.length > 0 ||
    (p.mode === "brainstorm" && p.convertedArtifacts > 0);
  const showHintBar = !showEvidenceWorkbench && Boolean(p.hintOpen || p.hint.trim().length > 0);
  const convertDateValue = p.dateOverride ?? p.effectiveDate ?? p.focusedDraft?.date ?? todayIsoDate();
  const isCustomDate = Boolean(p.dateOverride);
  const previewTokens = previewText
    ? (tools ? tools.tokenizeScript(previewText) : tokenizeScript(previewText))
    : [];
  const canApply = showChecklist
    ? includedCount > 0 && p.changed
    : p.mode === "inline"
      ? p.changed
      : (p.convertedArtifacts > 0 || wantsChain || Boolean(p.rawEdit)) && previewText.length > 0;
  const applyLabel =
    showChecklist && includedCount > 1
      ? `Apply ${includedCount}`
      : p.mode === "inline" && !previewText && p.changed
        ? "Remove empty draft"
        : p.rawEdit
          ? wantsChain && draftEditValue.trim().length === 0
            ? "Update chain"
            : "Update .leaf"
          : wantsChain && draftEditValue.trim().length === 0
            ? "Save chain"
            : "Apply";

  return h.div
    .class("share-backdrop")
    .on("mousedown", Msg.CancelPendingConvert())
    .children(
      h.div
        .class("convert-modal", showSpreadLayout && "is-spread")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", title)
        .on("mousedown", Msg.Noop())
        .children(
          // 1. Single quiet header row (exact sibling of Triage modal)
          h.div.class("convert-head").children(
            h.div.class("convert-head-left").children(
              h.h2.class("convert-title").children(title),
              draftTotal > 1
                ? h.span.class("convert-counter").children(`${draftPos} / ${draftTotal}`)
                : null,
            ),
            h.div.class("convert-head-actions").children(
              h.input
                .class("convert-date-input", isCustomDate && "is-custom")
                .attr("type", "date")
                .attr("aria-label", "Note date")
                .attr("title", "Note date (defaults to draft creation date)")
                .value(convertDateValue)
                .on("input", ({ value }) => Msg.SetConvertDate({ value }))
                .on("change", ({ value }) => Msg.SetConvertDate({ value })),
              showEvidenceWorkbench
                ? h.button
                    .class("nav-ico-btn", Boolean(p.showLeafPreview) && "is-active")
                    .attr("type", "button")
                    .attr("aria-pressed", p.showLeafPreview ? "true" : "false")
                    .attr("aria-label", p.showLeafPreview ? "Hide .leaf preview" : "Preview .leaf syntax")
                    .attr("title", p.showLeafPreview ? "Hide .leaf preview" : "Preview .leaf syntax")
                    .on("click", Msg.ToggleConvertPreview())
                    .children(icon(h, I.code, 14))
                : null,
              !showEvidenceWorkbench && artifacts.length > 0
                ? h.button
                    .class("convert-hint-toggle", showHintBar && "is-active")
                    .attr("type", "button")
                    .attr("aria-expanded", showHintBar ? "true" : "false")
                    .attr("title", "Override passage or add #tags")
                    .on("click", Msg.ToggleConvertHint())
                    .children("Hint")
                : null,
              draftTotal > 1
                ? h.button
                    .class("nav-ico-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Previous draft")
                    .attr("title", "Previous draft")
                    .on("click", Msg.StepConvertDraft({ delta: -1 }))
                    .children(icon(h, I.chevLeft, 14))
                : null,
              draftTotal > 1
                ? h.button
                    .class("nav-ico-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Next draft")
                    .attr("title", "Next draft")
                    .on("click", Msg.StepConvertDraft({ delta: 1 }))
                    .children(icon(h, I.chevRight, 14))
                : null,
              h.button
                .class("nav-ico-btn")
                .attr("type", "button")
                .attr("aria-label", "Close convert preview")
                .attr("title", "Close (Esc)")
                .on("click", Msg.CancelPendingConvert())
                .children(icon(h, I.close, 16)),
            ),
          ),

          // 2. Optional passage / #tag hint bar (hidden unless toggled or populated)
          showHintBar
            ? h.div.class("convert-hint-bar").children(
                h.input
                  .class("convert-hint-input")
                  .attr("type", "text")
                  .attr("spellcheck", "false")
                  .attr("aria-label", "Passage or tag hint")
                  .attr(
                    "placeholder",
                    `Passage or #tag hint (e.g. ${humanRefLabel(model.currentChapter)} #sermon)`,
                  )
                  .value(p.hint)
                  .on("input", ({ value }) => Msg.SetConvertHint({ value }))
                  .on("keydown", ({ key }) => {
                    if (key === "Enter" && canApply) return Msg.ApplyPendingConvert();
                    return undefined;
                  }),
                p.hint.length > 0
                  ? h.button
                      .class("nav-ico-btn")
                      .attr("type", "button")
                      .attr("aria-label", "Clear hint")
                      .on("click", Msg.SetConvertHint({ value: "" }))
                      .children(icon(h, I.close, 13))
                  : null,
              )
            : null,

          // 3. Original Scripture text preview on Paper (above the Matte Sumi Ink .leaf band, matching Triage)
          !showEvidenceWorkbench && !showChecklist && artifacts.length === 1
            ? (() => {
                const art = artifacts[0];
                const verseRef = convertAttachmentVerseRef(art);
                const phrase = art.kind === "mark" ? extractMarkPhrase(art.preview) : null;
                const excerpt = renderConvertVerseInline(
                  h,
                  verseRef,
                  model.translation,
                  12,
                  `cs:${art.index}`,
                  phrase,
                );
                return h.div.class("convert-scripture-pane").children(
                  h.div.class("convert-scripture-head").children(
                    h.span.class("convert-scripture-ref").children(humanRefLabel(verseRef)),
                    h.div.class("convert-scripture-meta").children(
                      excerpt.remainingVerses > 0
                        ? h.span.class("convert-scripture-more").children(`+${excerpt.remainingVerses} more`)
                        : null,
                      h.span.class("convert-scripture-tr").children(model.translation),
                    ),
                  ),
                  h.p.class("convert-scripture-text").children(...excerpt.nodes),
                );
              })()
            : null,

          // 3b. Full-bleed Matte Sumi Ink .leaf preview (above checklist for inline/file convert; below spread in workbench)
          showPreviewPane && !showEvidenceWorkbench
            ? h.div.class("convert-preview-pane").children(
                previewText
                  ? renderCodeHighlightLayer(h, previewTokens, "", null, null)
                  : h.div.class("convert-preview-empty").children(
                      showChecklist
                        ? "No items selected — draft stays in :::"
                        : "Empty draft block will be removed.",
                    ),
              )
            : null,

          // 4. Multi-item checklist on Fold White with original Scripture preview per attachment
          showChecklist
            ? h.div
                .class("convert-checklist")
                .attr("role", "group")
                .attr("aria-label", "Parsed entries")
                .children(
                  ...artifacts.map((art) => {
                    const included = !excludedSet.has(art.index);
                    const xrefTarget = art.kind === "xref" ? extractXrefTargetRef(art.preview) : null;
                    const verseRef = xrefTarget ?? art.ref;
                    const phrase = art.kind === "mark" ? extractMarkPhrase(art.preview) : null;
                    const excerpt = renderConvertVerseInline(
                      h,
                      verseRef,
                      model.translation,
                      2,
                      `cc:${art.index}`,
                      phrase,
                    );
                    const snippet = art.kind === "xref" ? "" : summarizeConvertArtifact(art);
                    const refTitle = xrefTarget
                      ? `${humanRefLabel(art.ref)} → ${humanRefLabel(xrefTarget)}`
                      : humanRefLabel(art.ref);
                    return h.button
                      .key(`ca:${art.index}`)
                      .class("convert-check-row", !included && "is-excluded")
                      .attr("type", "button")
                      .attr("role", "checkbox")
                      .attr("aria-checked", included ? "true" : "false")
                      .on("click", Msg.ToggleConvertArtifact({ index: art.index }))
                      .children(
                        h.div.class("convert-check-head").children(
                          h.span
                            .class("convert-check-box", included && "is-checked")
                            .attr("aria-hidden", "true")
                            .children(included ? icon(h, I.check, 10) : null),
                          h.span.class("convert-check-ref").children(refTitle),
                          h.span.class("convert-check-kind").children(art.kind),
                        ),
                        h.div.class("convert-check-body").children(
                          h.p.class("convert-check-verse").children(...excerpt.nodes),
                          snippet ? h.span.class("convert-check-snippet").children(snippet) : null,
                        ),
                      );
                  }),
                )
            : null,

          // 5. Quick capture + pinned Study Spread workbench (or full-bleed Matte Sumi Ink .leaf preview when </> is toggled)
          showEvidenceWorkbench && (focused || p.mode === "brainstorm") && !p.showLeafPreview
            ? h.div.key("qc:spread-grid").class("convert-spread-grid", showSpreadLayout && "has-spread").children(
                h.div.key("qc:spread-compose").class("convert-workbench convert-spread-compose").children(
                  h.div.key("qc:search-row").class("convert-search-row").children(
                    h.span.key("qc:search-ico").class("convert-search-ico").attr("aria-hidden", "true").children(icon(h, I.search, 14)),
                    h.input
                      .key("qc:search-input")
                      .class("convert-search-input")
                      .attr("type", "text")
                      .attr("spellcheck", "false")
                      .attr("aria-label", "Add passage reference or search Scripture")
                      .attr(
                        "placeholder",
                        selectedAnchor
                          ? "Pin another passage or search (e.g. Isa 53:5, forgiveness)"
                          : `Pin a passage or search (e.g. ${humanRefLabel(model.currentChapter)}, forgiveness)`,
                      )
                      .value(p.hint)
                      .on("input", ({ value }) => Msg.SetConvertHint({ value }))
                      .on("keydown", ({ key }) => {
                        if (key === "Enter") {
                          if (p.hint.trim().length > 0) return Msg.PinConvertHintRef();
                          if (canApply) return Msg.ApplyPendingConvert();
                        }
                        return undefined;
                      }),
                    !selectedAnchor
                      ? h.button
                          .key("qc:pin-cur")
                          .class("convert-quick-pin-btn")
                          .attr("type", "button")
                          .attr("title", `Pin ${humanRefLabel(model.currentChapter)} into spread`)
                          .on("click", Msg.SelectConvertAnchor({ ref: model.currentChapter }))
                          .children(`+ ${humanRefLabel(model.currentChapter)}`)
                      : p.hint.trim().length > 0 && parseRef(p.hint.trim())
                        ? h.button
                            .key("qc:pin-ref")
                            .class("convert-quick-pin-btn is-ready")
                            .attr("type", "button")
                            .attr("title", "Pin passage (Enter)")
                            .on("click", Msg.PinConvertHintRef())
                            .children("+ Pin")
                        : null,
                  ),
                  h.div.key("qc:draft-editor").class("convert-draft-editor").children(
                    h.textarea
                      .key("qc:draft-input")
                      .ref(ConvertDraftInputRef)
                      .class("convert-draft-input")
                      .attr("rows", p.mode === "brainstorm" ? "6" : "3")
                      .attr("aria-label", p.mode === "brainstorm" ? "Quick note or thought" : "Draft claim text")
                      .attr(
                        "placeholder",
                        p.mode === "brainstorm"
                          ? "Write a thought or note…"
                          : "Draft claim",
                      )
                      .value(draftEditValue)
                      .on("input", ({ value }) => Msg.SetConvertDraftText({ value })),
                    focused && focused.tags.length > 0
                      ? h.div.key("qc:draft-tags").class("convert-draft-tags").children(
                          ...focused.tags.map((t) => h.span.key(`dt:${t}`).class("convert-draft-tag").children(t)),
                        )
                      : null,
                  ),
                  evidenceCandidates.length > 0
                    ? h.div
                        .key("qc:evidence-list")
                        .class("convert-evidence-list")
                        .attr("role", "list")
                        .attr("aria-label", "Scripture witness candidates")
                        .children(
                          ...evidenceCandidates.map((cand) => {
                            const isAnchor = selectedAnchor === cand.ref;
                            const picked = selectedEvidence.find((e) => e.ref === cand.ref);
                            const isContrast = cand.kind === "contrast";
                            return h.div
                              .key(`ev:${cand.kind}:${cand.ref}`)
                              .class(
                                "convert-evidence-row",
                                (isAnchor || picked) && "is-picked",
                                isContrast && "is-contrast",
                              )
                              .attr("role", "listitem")
                              .children(
                                h.div.class("convert-evidence-head").children(
                                  h.div.class("convert-evidence-meta").children(
                                    h.span.class("convert-evidence-ref").children(humanRefLabel(cand.ref)),
                                    h.span
                                      .class("convert-evidence-reason", isContrast && "is-contrast")
                                      .children(cand.reason),
                                  ),
                                  h.div.class("convert-evidence-btns").children(
                                    !selectedAnchor || isAnchor
                                      ? h.button
                                          .class("convert-ev-btn", isAnchor ? "is-anchor" : "")
                                          .attr("type", "button")
                                          .on("click", Msg.SelectConvertAnchor({ ref: cand.ref }))
                                          .children(isAnchor ? "Anchor" : "+ Pin")
                                      : h.button
                                          .class(
                                            "convert-ev-btn",
                                            picked
                                              ? picked.rel === "contrasts"
                                                ? "is-contrasts"
                                                : "is-see"
                                              : isContrast && "is-contrast-suggest",
                                          )
                                          .attr("type", "button")
                                          .on(
                                            "click",
                                            picked
                                              ? Msg.CycleConvertEvidenceRel({ ref: cand.ref })
                                              : Msg.ToggleConvertEvidence({
                                                  ref: cand.ref,
                                                  defaultRel: isContrast ? "contrasts" : "see",
                                                }),
                                          )
                                          .children(picked ? picked.rel : isContrast ? "+ contrasts" : "+ Pin"),
                                  ),
                                ),
                                h.p.class("convert-evidence-verse").children(cand.text),
                              );
                          }),
                        )
                    : null,
                ),

                // Right pane: Live Study Spread — every pinned passage stays readable side-by-side
                showSpreadLayout
                  ? h.div
                      .key("qc:spread-desk")
                      .class("convert-spread-desk")
                      .attr("aria-label", "Pinned study spread")
                      .children(
                        h.div.key("qc:spread-head").class("convert-spread-desk-head").children(
                          wantsChain
                            ? h.div.key("qc:chain-title").class("convert-chain-title-wrap").children(
                                h.span
                                  .class("convert-search-ico")
                                  .attr("aria-hidden", "true")
                                  .children(icon(h, I.pencil, 13)),
                                h.input
                                  .key("qc:chain-input")
                                  .ref(ConvertChainTitleInputRef)
                                  .class("convert-chain-inline-input")
                                  .attr("type", "text")
                                  .attr("list", ws.doc.chains.length > 0 ? "convert-existing-chains" : undefined)
                                  .attr("aria-label", "Chain title")
                                  .attr(
                                    "placeholder",
                                    `Chain name (${resolveSpreadChainTitle("", draftEditValue, selectedAnchor)})`,
                                  )
                                  .value(p.chainTitle ?? "")
                                  .on("input", ({ value }) => Msg.SetConvertChainTitle({ value })),
                                ws.doc.chains.length > 0
                                  ? h.datalist.attr("id", "convert-existing-chains").children(
                                      ...Array.from(new Set(ws.doc.chains.map((c) => c.name))).map((name) =>
                                        h.option.key(`ch:${name}`).attr("value", name),
                                      ),
                                    )
                                  : null,
                              )
                            : h.div.key("qc:spread-title").class("convert-spread-desk-title").children(
                                h.span.children("Study spread"),
                                h.span.class("convert-counter").children(String(pinnedRefs.length)),
                              ),
                          h.div.key("qc:spread-tools").class("convert-spread-desk-tools").children(
                            pinnedRefs.length >= 2
                              ? h.button
                                  .class("convert-chain-toggle", wantsChain && "is-on")
                                  .attr("type", "button")
                                  .attr("aria-pressed", wantsChain ? "true" : "false")
                                  .attr(
                                    "title",
                                    wantsChain
                                      ? "Remove chain output"
                                      : "Also save pinned passages as a topical chain",
                                  )
                                  .on("click", Msg.ToggleConvertChain())
                                  .children(
                                    wantsChain ? icon(h, I.check, 11) : null,
                                    wantsChain ? "Chain" : "+ Chain",
                                  )
                              : null,
                            h.span.class("convert-scripture-tr").children(model.translation),
                          ),
                        ),
                        h.div
                          .class("convert-spread-list", p.dragIndex != null && "is-dragging-spread")
                          .attr("role", "list")
                          .children(
                          ...(() => {
                            const pureChainMode = wantsChain && draftEditValue.trim().length === 0;
                            const totalPinned = pinnedRefs.length;
                            const activeDrag = p.dragIndex ?? null;
                            const overDrag = p.dragOverIndex ?? null;
                            const dropClassFor = (idx: number): string | false => {
                              if (activeDrag == null || overDrag == null || overDrag !== idx || overDrag === activeDrag) {
                                return false;
                              }
                              return overDrag < activeDrag ? "is-drop-before" : "is-drop-after";
                            };
                            const renderDragGrip = (idx: number, label: string) =>
                              totalPinned >= 2
                                ? h.button
                                    .class("convert-spread-grip")
                                    .attr("type", "button")
                                    .attr("aria-label", `Reorder ${label} (drag or use up/down arrow keys)`)
                                    .attr("title", "Drag to reorder")
                                    .on("keydown", ({ key }) => {
                                      if (key === "ArrowUp") return Msg.MoveConvertSpreadRef({ index: idx, delta: -1 });
                                      if (key === "ArrowDown") return Msg.MoveConvertSpreadRef({ index: idx, delta: 1 });
                                      return undefined;
                                    })
                                    .children(
                                      h.svg
                                        .attrs({
                                          viewBox: "0 0 10 14",
                                          width: "9",
                                          height: "13",
                                          fill: "currentColor",
                                          "aria-hidden": "true",
                                        })
                                        .children(
                                          h.path.attrs({
                                            d: "M2.5 2.5h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 6.2h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 9.9h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9z",
                                          }),
                                        ),
                                    )
                                : null;
                            const rows: Array<View.Content<Msg>> = [];
                            if (selectedAnchor) {
                              const anchorLabel = humanRefLabel(selectedAnchor);
                              const excerpt = renderConvertVerseInline(
                                h,
                                selectedAnchor,
                                model.translation,
                                8,
                                `sp:anchor:${selectedAnchor}`,
                              );
                              rows.push(
                                h.div
                                  .key(`sp:${selectedAnchor}`)
                                  .class(
                                    "convert-spread-passage is-anchor",
                                    activeDrag === 0 && "is-dragging",
                                    dropClassFor(0),
                                  )
                                  .attr("data-spread-ref", selectedAnchor)
                                  .attr("role", "listitem")
                                  .on("pointerenter", () =>
                                    activeDrag != null ? Msg.HoverConvertSpreadDrag({ index: 0 }) : Msg.Noop(),
                                  )
                                  .children(
                                    h.div
                                      .class("convert-spread-passage-head")
                                      .children(
                                        h.div
                                          .class("convert-spread-ref-wrap", totalPinned >= 2 && "is-draggable")
                                          .on(
                                            "pointerdown",
                                            ({ button }) =>
                                              totalPinned >= 2 && button === 0
                                                ? Msg.StartConvertSpreadDrag({ index: 0 })
                                                : Msg.Noop(),
                                            { preventDefault: totalPinned >= 2 },
                                          )
                                          .children(
                                            renderDragGrip(0, anchorLabel),
                                            wantsChain
                                              ? h.span.class("convert-spread-step").children("1")
                                              : null,
                                            h.span.class("convert-scripture-ref").children(anchorLabel),
                                          ),
                                        h.div
                                          .class("convert-spread-passage-actions")
                                          .children(
                                            !pureChainMode
                                              ? h.span.class("convert-spread-role is-anchor").children("Anchor")
                                              : null,
                                            totalPinned >= 2
                                              ? h.button
                                                  .class("convert-spread-rm convert-spread-touch-step")
                                                  .attr("type", "button")
                                                  .attr("aria-label", `Move ${anchorLabel} down`)
                                                  .attr("title", "Move down")
                                                  .on("click", Msg.MoveConvertSpreadRef({ index: 0, delta: 1 }))
                                                  .children(icon(h, I.arrowDown, 12))
                                              : null,
                                            h.button
                                              .class("convert-spread-rm")
                                              .attr("type", "button")
                                              .attr("aria-label", `Remove ${anchorLabel}`)
                                              .attr("title", "Remove passage")
                                              .on("click", Msg.SelectConvertAnchor({ ref: selectedAnchor }))
                                              .children(icon(h, I.close, 12)),
                                          ),
                                      ),
                                    h.p.class("convert-spread-passage-text").children(...excerpt.nodes),
                                  ),
                              );
                            }
                            selectedEvidence.forEach((ev, evIdx) => {
                              const stepIndex = evIdx + 1;
                              const isLast = stepIndex === totalPinned - 1;
                              const evLabel = humanRefLabel(ev.ref);
                              const excerpt = renderConvertVerseInline(
                                h,
                                ev.ref,
                                model.translation,
                                8,
                                `sp:ev:${ev.ref}`,
                              );
                              rows.push(
                                h.div
                                  .key(`sp:${ev.ref}`)
                                  .class(
                                    "convert-spread-passage",
                                    !pureChainMode && ev.rel === "contrasts" && "is-contrasts",
                                    activeDrag === stepIndex && "is-dragging",
                                    dropClassFor(stepIndex),
                                  )
                                  .attr("data-spread-ref", ev.ref)
                                  .attr("role", "listitem")
                                  .on("pointerenter", () =>
                                    activeDrag != null ? Msg.HoverConvertSpreadDrag({ index: stepIndex }) : Msg.Noop(),
                                  )
                                  .children(
                                    h.div
                                      .class("convert-spread-passage-head")
                                      .children(
                                        h.div
                                          .class("convert-spread-ref-wrap", totalPinned >= 2 && "is-draggable")
                                          .on(
                                            "pointerdown",
                                            ({ button }) =>
                                              totalPinned >= 2 && button === 0
                                                ? Msg.StartConvertSpreadDrag({ index: stepIndex })
                                                : Msg.Noop(),
                                            { preventDefault: totalPinned >= 2 },
                                          )
                                          .children(
                                            renderDragGrip(stepIndex, evLabel),
                                            wantsChain
                                              ? h.span.class("convert-spread-step").children(String(stepIndex + 1))
                                              : null,
                                            h.span.class("convert-scripture-ref").children(evLabel),
                                          ),
                                        h.div
                                          .class("convert-spread-passage-actions")
                                          .children(
                                            !pureChainMode
                                              ? h.button
                                                  .class("convert-ev-btn", ev.rel === "contrasts" ? "is-contrasts" : "is-see")
                                                  .attr("type", "button")
                                                  .attr(
                                                    "title",
                                                    "Click to cycle relationship (see, contrasts, parallel, fulfills, alludes, quotes)",
                                                  )
                                                  .on("click", Msg.CycleConvertEvidenceRel({ ref: ev.ref }))
                                                  .children(ev.rel)
                                              : null,
                                            !pureChainMode
                                              ? h.button
                                                  .class("convert-ev-btn")
                                                  .attr("type", "button")
                                                  .attr("title", "Make this passage the primary anchor")
                                                  .on("click", Msg.PromoteConvertAnchor({ ref: ev.ref }))
                                                  .children("Anchor")
                                              : null,
                                            h.button
                                              .class("convert-spread-rm convert-spread-touch-step")
                                              .attr("type", "button")
                                              .attr("aria-label", `Move ${evLabel} up`)
                                              .attr("title", "Move up")
                                              .on("click", Msg.MoveConvertSpreadRef({ index: stepIndex, delta: -1 }))
                                              .children(icon(h, I.arrowUp, 12)),
                                            !isLast
                                              ? h.button
                                                  .class("convert-spread-rm convert-spread-touch-step")
                                                  .attr("type", "button")
                                                  .attr("aria-label", `Move ${evLabel} down`)
                                                  .attr("title", "Move down")
                                                  .on("click", Msg.MoveConvertSpreadRef({ index: stepIndex, delta: 1 }))
                                                  .children(icon(h, I.arrowDown, 12))
                                              : null,
                                            h.button
                                              .class("convert-spread-rm")
                                              .attr("type", "button")
                                              .attr("aria-label", `Remove ${evLabel}`)
                                              .attr("title", "Remove passage")
                                              .on("click", Msg.ToggleConvertEvidence({ ref: ev.ref }))
                                              .children(icon(h, I.close, 12)),
                                          ),
                                      ),
                                    h.p.class("convert-spread-passage-text").children(...excerpt.nodes),
                                  ),
                              );
                            });
                            return rows;
                          })(),
                        ),
                      )
                  : null,
              )
            : null,

          // 5b. Full-bleed Matte Sumi Ink .leaf preview replacing the workbench body when </> is toggled
          showEvidenceWorkbench && Boolean(p.showLeafPreview)
            ? h.div.class("convert-preview-pane convert-preview-full").children(
                previewText
                  ? renderCodeHighlightLayer(h, previewTokens, "", null, null)
                  : h.div.class("convert-preview-empty").children(
                      selectedAnchor
                        ? "Pin another passage or write a note to preview .leaf"
                        : "Pin 2+ passages or write a note to preview .leaf",
                    ),
              )
            : null,

          // 6. Paraphrase cross-reference ties with original verse text preview
          displayedParaphraseLinks.length > 0
            ? h.div
                .class("convert-paraphrase-ties")
                .attr("role", "list")
                .attr("aria-label", "Recognized paraphrases tied to cross-references")
                .children(
                  ...displayedParaphraseLinks.map((link, idx) => {
                    const verse = renderConvertVerseInline(
                      h,
                      link.toRef,
                      model.translation,
                      2,
                      `cp:${idx}:${link.toRef}`,
                    );
                    return h.div.class("convert-paraphrase-row").attr("role", "listitem").children(
                      h.div.class("convert-paraphrase-head").children(
                        h.span.class("convert-paraphrase-quote").children(`“${link.paraphrase}”`),
                        h.span.class("convert-paraphrase-tie").children(
                          icon(h, I.arrow, 11),
                          h.span.class("convert-paraphrase-ref").children(humanRefLabel(link.toRef)),
                          link.rel !== "see"
                            ? h.span.class("convert-paraphrase-rel").children(link.rel)
                            : null,
                          multiAnchorTies
                            ? h.span
                                .class("convert-paraphrase-from")
                                .children(`on ${humanRefLabel(link.fromRef)}`)
                            : null,
                        ),
                      ),
                      h.p.class("convert-paraphrase-verse").children(...verse.nodes),
                    );
                  }),
                )
            : null,

          // 7. Flush hairline-divided architectural action bar (Uncut Washi Sheet, 1 filled Vermilion CTA)
          h.div.class("convert-actions").children(
            !p.rawEdit &&
              (p.mode === "file" ||
                (p.mode === "brainstorm" && (draftEditValue.trim().length > 0 || pinnedRefs.length >= 2)))
              ? h.button
                  .class("convert-act")
                  .attr("type", "button")
                  .attr("title", "Save as a ::: draft in study.leaf (includes note, xrefs, and chain)")
                  .on("click", Msg.StagePendingConvert())
                  .children("Draft")
              : null,
            p.hasElidedProse || p.keepProse
              ? h.button
                  .class("convert-act is-toggle", p.keepProse && "is-on")
                  .attr("type", "button")
                  .attr("aria-pressed", p.keepProse ? "true" : "false")
                  .attr("title", "Also keep the draft prose as a note alongside proposed xrefs or marks")
                  .on("click", Msg.ToggleConvertKeepProse())
                  .children(icon(h, I.fileText, 13), "Keep note")
              : null,
            draftTotal > 1
              ? h.button
                  .class("convert-act is-skip")
                  .attr("type", "button")
                  .attr("title", "Leave this draft in ::: and move to the next draft")
                  .on("click", Msg.SkipConvertDraft())
                  .children(icon(h, I.skipForward, 13), "Skip")
              : null,
            h.button
              .class("convert-act is-apply")
              .attr("type", "button")
              .attr("disabled", canApply ? undefined : "true")
              .on("click", Msg.ApplyPendingConvert())
              .children(icon(h, I.check, 14), applyLabel),
          ),
        ),
    );
}

export function renderRawWorkspace(
  h: Html.H<Msg>,
  model: Model,
  tools: StudyTools | null,
  state: ScriptDrawerState,
  embeddedTopPill: View.Content<Msg> | null = null,
  splitInlineStyle?: string,
) {
  const layout = resolveModelSplitLayout(model);
  if (!layout.showsRaw) return null;
  const jumpRef = model.rawLastTypedRef;
  const jumpTarget = jumpRef ? findRefBlockInText(state.activeEditorText, jumpRef) : null;
  const jumpLabel = jumpRef && jumpTarget ? humanRefLabel(jumpRef) : "";
  return h.main
    .key("split:raw-main")
    .class("raw-main", layout.isSplitActive && "is-split")
    .attr("aria-label", "Raw .leaf source")
    .attr("style", splitInlineStyle)
    .children(
      embeddedTopPill,
      h.div.key("raw:editor-host").class("raw-editor-host").children(renderRawEditorBody(h, model, tools, state)),
      jumpTarget && jumpLabel
        ? h.button
            .key("raw:jump-fab")
            .class("raw-jump-fab")
            .attr("type", "button")
            .attr("data-target-line", String(jumpTarget.line))
            .attr("aria-label", `Jump to ${jumpLabel}`)
            .attr("title", `Jump to ${jumpLabel}`)
            .on("click", Msg.JumpToLastTypedRef())
            .children(
              h.span.class("raw-jump-fab-ico is-up").children(icon(h, I.arrowUp, 12)),
              h.span.class("raw-jump-fab-ico is-down").children(icon(h, I.arrowDown, 12)),
              h.span.class("raw-jump-fab-lbl").children(jumpLabel),
            )
        : null,
      layout.isSplitActive ? null : renderRawRefHoverPopover(h, model),
    );
}

export function isFullScreenScriptPanel(model: Model): boolean {
  if (model.openPanel !== "script") return false;
  return Boolean(
    model.pasteImportOpen ||
      model.importError !== null ||
      model.pendingImport !== null ||
      model.yvImporting ||
      model.scriptTab === "history" ||
      model.scriptTab === "ir" ||
      model.scriptTab === "spec" ||
      model.scriptTab === "merge",
  );
}

export function renderScriptDrawer(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
  tools: StudyTools | null,
  _state: ScriptDrawerState,
  renderHistoryTab: () => View.Content<Msg>,
) {
  if (model.openPanel !== "script") return null;
  const { doc, allTags } = ws;
  const historyCount =
    model.coldBackupConnected && model.coldBackupCommits.length > 0
      ? model.coldBackupCommits.length
      : model.commits.length;
  const hasImportOverlay = Boolean(
    model.pasteImportOpen || model.importError || model.pendingImport || model.yvImporting,
  );
  const isLocalHost =
    typeof window !== "undefined" &&
    (window.location.hostname.toLowerCase() === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "[::1]");
  const showYouVersionImport = model.yvOAuthEnabled || isLocalHost || model.yvImporting;
  const fullScreen = isFullScreenScriptPanel(model);

  const drillTitle = hasImportOverlay
    ? "Import"
    : model.scriptTab === "merge"
      ? "Merge .leaf files"
      : model.scriptTab === "export"
        ? "Export"
        : model.scriptTab === "history"
          ? "Sync & History"
          : model.scriptTab === "ir"
            ? "JSON"
            : "Agent Skill";

  const backMsg = model.pasteImportOpen
    ? Msg.ClosePasteImport()
    : model.pendingImport || model.yvImporting
      ? Msg.CancelImport()
      : model.importError
        ? Msg.DismissImportError()
        : model.scriptTab === "merge"
          ? Msg.CloseMergePanel()
          : Msg.SetScriptTab({ tab: "source" });

  const syncSummary = model.accountUserId
    ? model.accountStatus === "connected"
      ? historyCount > 0 ? `Live (${historyCount})` : "Live"
      : "Syncing"
    : model.obsFolderName
      ? `Folder (${historyCount})`
      : `${historyCount}`;
  const isSyncLive = Boolean(model.accountUserId && model.accountStatus === "connected");

  if (fullScreen) {
    return h.div
      .class("washi-sheet")
      .attr("role", "dialog")
      .attr("aria-modal", "true")
      .attr("aria-label", drillTitle)
      .children(
        h.header.class("washi-header").children(
          h.div.class("washi-col washi-topbar").children(
            h.div.class("washi-topbar-left").children(
              !model.pendingImport
                ? h.button
                    .class("washi-back-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Back")
                    .attr("title", "Back")
                    .on("click", backMsg)
                    .children(icon(h, I.arrowLeft, 15))
                : null,
              h.span.class("washi-title").children(drillTitle),
            ),
            h.div.class("washi-topbar-right").children(
              h.button
                .class("spaces-close-btn")
                .attr("type", "button")
                .attr("aria-label", `Close ${drillTitle}`)
                .attr("title", "Close (Esc)")
                .on("click", model.pendingImport || model.yvImporting ? Msg.CancelImport() : Msg.ClosePanels())
                .children(icon(h, I.close, 16)),
            ),
          ),
        ),
        h.div.class("washi-scroll").children(
          h.div.class("washi-col washi-content").children(
            renderYouVersionImportingBar(h, model),
            renderPasteImportBar(h, model),
            renderImportErrorBar(h, model),
            renderPendingImportBar(h, model, allTags, tools),
            hasImportOverlay
              ? null
              : model.scriptTab === "merge"
                ? renderMergeTab(h, model, tools)
                : model.scriptTab === "history"
                  ? renderHistoryTab()
                  : model.scriptTab === "ir"
                    ? (() => {
                        const jsonStr = JSON.stringify(
                          { header: doc.header, artifacts: doc.artifacts, chains: doc.chains, rules: doc.rules },
                          null,
                          2,
                        );
                        const jToks = tools ? tools.tokenizeJson(jsonStr) : [{ kind: "plain" as const, text: jsonStr }];
                        return h.div.class("washi-panel-col").children(
                          h.pre.class("script-pre json-pre").children(
                            ...jToks.map((tok, i) =>
                              tok.kind === "plain"
                                ? h.text(tok.text)
                                : h.span.key(`jt:${i}`).class(`jtok-${tok.kind}`).children(tok.text),
                            ),
                          ),
                        );
                      })()
                    : renderSkillTab(h, model),
          ),
        ),
      );
  }

  const isExportSub = model.scriptTab === "export";
  const capKey = formatShortcutCombo(resolveShortcutCombo("quick_capture", model.keybindings));
  const selRef = activeSelection(model)?.canonical;
  return h.div
    .class("popover-card slip-popover")
    .attr("role", "dialog")
    .attr("aria-label", isExportSub ? drillTitle : "Display and Study controls")
    .children(
      isExportSub
        ? h.div.class("slip-head").children(
            h.button
              .class("nav-ico-btn nav-back-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Back")
              .attr("title", "Back")
              .on("click", Msg.SetScriptTab({ tab: "source" }))
              .children(icon(h, I.arrowLeft, 14)),
            h.span.class("slip-head-title").children(drillTitle),
            h.button
              .class("nav-ico-btn controls-close-btn")
              .attr("type", "button")
              .attr("aria-label", "Close study controls")
              .attr("title", "Close (Esc)")
              .on("click", Msg.ClosePanels())
              .children(icon(h, I.close, 15)),
          )
        : h.div.class("ctrl-pop-head").children(
            h.div
              .class("seg-ctrl ctrl-pop-tabs")
              .attr("role", "tablist")
              .attr("aria-label", "Controls section")
              .children(
                h.button
                  .class("seg-opt")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", "false")
                  .on("click", Msg.TogglePanel({ panel: "display" }))
                  .children("Display"),
                h.button
                  .class("seg-opt is-active")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", "true")
                  .children("Study"),
              ),
          ),
      isExportSub
        ? renderExportTab(h)
        : h.div.class("slip-list").children(
              h.button
                .class("slip-row slip-row-btn")
                .attr("type", "button")
                .on("click", Msg.OpenBrainstorm(selRef ? { anchorRef: selRef } : {}))
                .children(
                  h.span.class("slip-left").children(icon(h, I.note, 14), "Quick capture"),
                  h.span.class("slip-right").children(
                    capKey ? h.span.class("disp-kbd").children(capKey) : null,
                  ),
                ),
              h.button
                .class("slip-row slip-row-btn")
                .attr("type", "button")
                .on("click", Msg.SetScriptTab({ tab: "history" }))
                .children(
                  h.span.class("slip-left").children(icon(h, I.refresh, 14), "Sync & History"),
                  h.span.class("slip-right").children(
                    h.span
                      .class("slip-status", isSyncLive && "is-live")
                      .children(syncSummary),
                    icon(h, I.chevRight, 12),
                  ),
                ),
              h.button
                .class("slip-row slip-row-btn")
                .attr("type", "button")
                .on("click", Msg.OpenShareModal({}))
                .children(
                  h.span.class("slip-left").children(icon(h, I.link, 14), "Share link"),
                  h.span.class("slip-right").children(
                    h.span.class("slip-mono-tag is-accent").children("/s#"),
                  ),
                ),
              h.div.class("slip-row slip-row-stack").children(
                h.span.class("slip-left").children(icon(h, I.upload, 14), "Import"),
                h.span.class("slip-inline-group").children(
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Import .leaf, route.bible, Logos, YouVersion, Obsidian, CSV, HTML, TSK, or JSON")
                    .on("click", Msg.ImportLeaf())
                    .children("File"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Paste study text from clipboard")
                    .on("click", Msg.OpenPasteImport())
                    .children("Paste"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Email notes, scans, voice memos, PDFs, or .leaf files straight to your study")
                    .on("click", Msg.OpenSyncPanel())
                    .children("Email"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Mount open-licensed commentaries, creeds, Church Fathers, and cross-references")
                    .on("click", Msg.OpenLibraryImport())
                    .children("Library"),
                  ...(showYouVersionImport
                    ? [
                        h.button
                          .class("slip-inline-btn")
                          .attr("type", "button")
                          .attr(
                            "title",
                            "One-time OAuth import of your YouVersion notes and chapter highlights (token discarded immediately)",
                          )
                          .on("click", Msg.ImportYouVersion())
                          .children("YouVersion"),
                      ]
                    : []),
                ),
              ),
              h.div.class("slip-row").children(
                h.span.class("slip-left").children(icon(h, I.download, 14), "Export"),
                h.span.class("slip-inline-group").children(
                  h.button
                    .class("slip-mono-btn")
                    .attr("type", "button")
                    .attr("title", "Download canonical .leaf study file")
                    .on("click", Msg.ExportLeaf())
                    .children(".leaf"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "More export formats (HTML, Markdown, Obsidian, CSV, JSON, Git)")
                    .on("click", Msg.SetScriptTab({ tab: "export" }))
                    .children("More", icon(h, I.chevRight, 11)),
                ),
              ),
              h.div.class("slip-row").children(
                h.span.class("slip-left").children(icon(h, I.fileText, 14), "Inspect"),
                h.span.class("slip-inline-group").children(
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .on("click", Msg.SetScriptTab({ tab: "ir" }))
                    .children("JSON"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .on("click", Msg.SetScriptTab({ tab: "spec" }))
                    .children("Skill"),
                ),
              ),
              h.div.class("slip-row slip-row-links").children(
                h.span.class("slip-left").children(icon(h, I.book, 14), "Interleaf"),
                h.span.class("slip-inline-group").children(
                  h.a.class("slip-inline-btn").attr("href", "/landing").children("Landing"),
                  h.a.class("slip-inline-btn").attr("href", "/docs").children("Docs"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .on("click", Msg.OpenGraphView({ tab: "xrefs" }))
                    .children("Graph"),
                ),
              ),
            ),
    );
}
