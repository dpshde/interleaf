import { Command, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  CopySkillFromUrl,
  CopyToClipboard,
  ExportCsvFile,
  ExportGitBundle,
  ExportHtmlFile,
  ExportJsonFile,
  ExportLeafFile,
  ExportMarkdownFile,
  FetchColdBackupHistory,
  FormatWithWasm,
  ImportLeafFile,
  ImportWithWasm,
  LoadSkillMd,
  LoadStudyTools,
  OrderWithWasm,
  ScrollActiveIntelliSenseItem,
  ScrollRawFindMatch,
  ScrollRawToLine,
} from "../storage";
import { BOOK_BY_CODE, expandRefToVerses, humanRefLabel, parseRef, type Translation } from "../core/bible";
import {
  findAllMatches,
  replaceAllMatches,
  replaceMatchAt,
  type FindMatch,
  type FindReplaceOptions,
} from "../core/find-replace";
import {
  addCursorVertical,
  addNextOccurrence,
  applyMultiDelete,
  applyMultiEnter,
  applyMultiIndent,
  applyMultiInsert,
  buildLineCursorMap,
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
  type LineCursorOverlay,
} from "../core/multi-cursor";
import { formatDocument } from "../core/format";
import { completeLeaf, isWasmReady } from "../core/wasm-bridge";
import { sanitizeLayerFilename } from "../core/github-sync";
import { orderDocument } from "../core/workspace";
import { demoStudyProvider, VERSE_BY_REF } from "../demo-provider";
import {
  batchApplyLinesInSource,
  deleteLinesFromSource,
  extractBookScript,
  extractChapterScript,
  type ParsedDocument,
  parseDocument,
  spliceBookScript,
  spliceChapterScript,
  stampStatementLineDateInSource,
  todayIsoDate,
  verifyLineInSource,
} from "../core/parser";
import type {
  CompletionResult,
  GuidedDiagnostic,
  HighlightToken,
  ScriptCompleteContext,
  StudyTools,
} from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  appendCommitIfChanged,
  type DerivedWorkspace,
  FindInputRef,
  getCachedScriptTokens,
  getDerivedWorkspace,
  I,
  icon,
  INTELLISENSE_MAX_ITEMS,
  loadBooksForChapters,
  type Model,
  Msg,
  MultiBatchInputRef,
  type OrderModeVal,
  type OverlayLayer,
  persistCmd,
  persistSourceCmds,
  PRIMARY_FILE_NAME,
  RawTopRef,
  renderIntelliSensePopover,
  renderRefLink,
  renderTextWithAtRefs,
  ReplaceInputRef,
  resetRawEscape,
  ScriptEditorRef,
  type ScriptScope,
  type ScriptTab,
  type StudyCommit,
  SWATCHES,
} from "./def";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

type SortGroupKey = "canonical" | "date";

interface SortGroupSpec {
  readonly key: SortGroupKey;
  readonly label: string;
  readonly descMode: OrderModeVal;
  readonly ascMode?: OrderModeVal;
  readonly descTitle: string;
  readonly ascTitle?: string;
}

const SORT_GROUPS: readonly SortGroupSpec[] = [
  {
    key: "date",
    label: "Recent",
    descMode: "recent",
    ascMode: "chronological",
    descTitle: "Newest activity first — click again for oldest",
    ascTitle: "Oldest activity first — click again for newest",
  },
  {
    key: "canonical",
    label: "Canonical",
    descMode: "canonical",
    descTitle: "Sort in Bible order (Genesis → Revelation)",
  },
];

function nextOrderForGroup(group: SortGroupSpec, current: OrderModeVal): OrderModeVal {
  if (!group.ascMode) return group.descMode;
  return current === group.descMode ? group.ascMode : group.descMode;
}

function currentBookCode(chapterRef: string): string {
  return chapterRef.split(".")[0]?.trim().toUpperCase() ?? "";
}

function currentBookName(chapterRef: string): string {
  const code = currentBookCode(chapterRef);
  return BOOK_BY_CODE.get(code)?.name ?? (code || "Book");
}

function scopeDraftKey(scope: ScriptScope, currentChapter: string): string {
  return scope === "book" ? `book:${currentBookCode(currentChapter)}` : `chap:${currentChapter}`;
}

function extractScopedScript(source: string, scope: ScriptScope, currentChapter: string) {
  return scope === "book"
    ? extractBookScript(source, currentChapter)
    : extractChapterScript(source, currentChapter);
}

function spliceScopedScript(source: string, scope: ScriptScope, currentChapter: string, value: string): string {
  return scope === "book"
    ? spliceBookScript(source, currentChapter, value)
    : spliceChapterScript(source, currentChapter, value);
}

let cachedFmtSource = "";
let cachedFmtMode: OrderModeVal = "recent";
let cachedFmtHasErrors = false;
let cachedNeedsFormat = false;

function computeNeedsFormat(source: string, mode: OrderModeVal, hasErrors: boolean): boolean {
  if (source === cachedFmtSource && mode === cachedFmtMode && hasErrors === cachedFmtHasErrors) {
    return cachedNeedsFormat;
  }
  const norm = (s: string) => s.replace(/\r\n/g, "\n").trim();
  let dirty = false;
  if (norm(source).length > 0) {
    try {
      const target = hasErrors ? formatDocument(source) : orderDocument(source, mode);
      dirty = norm(source) !== norm(target);
    } catch {
      dirty = false;
    }
  }
  cachedFmtSource = source;
  cachedFmtMode = mode;
  cachedFmtHasErrors = hasErrors;
  cachedNeedsFormat = dirty;
  return dirty;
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

let cachedGuideKey = "";
let cachedGuideVal: readonly GuidedDiagnostic[] = [];
const userClearedDateLines = new Set<string>();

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
  const key = `${source.length}:${activeLine ?? -1}:${currentChapter}:${todayIso}:${activeActor}:${primaryDoc.diagnostics.length}:${source}`;
  if (key === cachedGuideKey) return cachedGuideVal;
  cachedGuideKey = key;
  cachedGuideVal = tools.guideDocumentDiagnostics(source, primaryDoc.diagnostics, {
    activeLine,
    currentChapter,
    todayIso,
    activeActor,
  });
  return cachedGuideVal;
}

function renderScriptStringToken(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  if (!text.includes("[[") && !text.includes("@")) return [h.text(text)];
  const parts: Array<View.Content<Msg>> = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    if (start > last) {
      parts.push(
        ...renderTextWithAtRefs(h, text.slice(last, start), `${keyPrefix}:a:${last}`, "tok-anchor-link", true),
      );
    }
    const inner = m[1];
    const parsed = parseRef(inner);
    if (parsed) {
      parts.push(
        h.text("[["),
        renderRefLink(h, `${keyPrefix}:w:${start}`, parsed.canonical, inner, "tok-ref-link", {
          hoverPreview: true,
        }),
        h.text("]]"),
      );
    } else {
      parts.push(h.text(m[0]));
    }
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderTextWithAtRefs(h, text.slice(last), `${keyPrefix}:a:${last}`, "tok-anchor-link", true));
  }
  return parts;
}

function fallbackNormalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return null;
  return /^[a-z]/.test(cleaned) ? `#${cleaned}` : `#t-${cleaned}`;
}

function parseImportTags(raw: string): string[] {
  const norm = getStudyTools()?.normalizeTag ?? fallbackNormalizeTag;
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const t = norm(part);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function applyImportTags(p: { readonly filename: string; readonly leafSource: string; readonly tag: string }): string {
  const tools = getStudyTools();
  const extraTags = parseImportTags(p.tag);
  return extraTags.length > 0 && tools
    ? tools.combineDocumentsToSource([{ name: p.filename, source: p.leafSource }], {
        extraTags,
        dedupe: true,
      }).source
    : p.leafSource;
}

function buildScriptCompleteContext(
  source: string,
  layers: readonly OverlayLayer[],
  translation: Translation,
  currentChapter: string,
  activeActor: string,
): ScriptCompleteContext {
  const ws = getDerivedWorkspace(source, layers, translation);
  return { currentChapter, tags: ws.allTags, plans: ws.allPlans, activeActor };
}

function getActiveEditorText(model: Model, precomputedSlice?: string): string {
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

function resolveChapterSliceLineMap(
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
  if (tools) {
    return tools.completeScriptRich(activeText, cursor, translation, demoStudyProvider, {
      ...scriptCtx,
      scope,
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
    scope,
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

interface CaretAnchorPos {
  readonly left: number;
  readonly top: number;
  readonly flipUp: boolean;
}

const MIRROR_STYLE_PROPS = [
  "direction",
  "box-sizing",
  "width",
  "overflow-x",
  "overflow-y",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-style",
  "font-variant",
  "font-weight",
  "font-stretch",
  "font-size",
  "line-height",
  "font-family",
  "text-align",
  "text-transform",
  "text-indent",
  "letter-spacing",
  "word-spacing",
  "tab-size",
] as const;

let cachedCaretMirror: HTMLDivElement | null = null;

function measureEditorCaretAnchor(
  text: string,
  anchorIndex: number,
  itemCount: number,
): CaretAnchorPos | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(
    ".raw-editor-host .code-raw-layer, .code-stage .code-raw-layer",
  );
  if (!ta) return null;

  // Snapshot computed styles BEFORE touching the DOM so we never interleave
  // live getComputedStyle reads with style mutations (avoids 26× layout thrash
  // and Blink's first-append style-recalc staleness).
  const cs = window.getComputedStyle(ta);
  const styleSnap: Record<string, string> = {};
  for (const prop of MIRROR_STYLE_PROPS) {
    styleSnap[prop] = cs.getPropertyValue(prop);
  }
  const parsedLh = parseFloat(styleSnap["line-height"]);
  const parsedFs = parseFloat(styleSnap["font-size"]) || 13.5;
  const lineHeight = Number.isFinite(parsedLh) ? parsedLh : parsedFs * 1.72;
  const taWidth = ta.clientWidth;
  const taScrollLeft = ta.scrollLeft;
  const taScrollTop = ta.scrollTop;

  const isFresh = !cachedCaretMirror || !cachedCaretMirror.isConnected;
  const mirror = isFresh ? document.createElement("div") : cachedCaretMirror!;
  if (isFresh) {
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.position = "fixed";
    mirror.style.top = "-9999px";
    mirror.style.left = "-9999px";
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.wordWrap = "break-word";
    mirror.style.overflowWrap = "break-word";
    cachedCaretMirror = mirror;
  }
  for (const prop of MIRROR_STYLE_PROPS) {
    mirror.style.setProperty(prop, styleSnap[prop]);
  }
  if (taWidth > 0) {
    mirror.style.width = `${taWidth}px`;
  }

  const clamped = Math.max(0, Math.min(anchorIndex, text.length));
  mirror.textContent = text.slice(0, clamped);
  const marker = document.createElement("span");
  const nextCh = text.slice(clamped, clamped + 1);
  // Use a real glyph (next character or NBSP) so Chromium never collapses an empty/ZWSP inline box to (0,0)
  marker.textContent = nextCh && nextCh !== "\n" && nextCh !== "\r" ? nextCh : "\u00a0";
  mirror.appendChild(marker);
  if (isFresh) {
    document.body.appendChild(mirror);
  }

  const mirrorRect = mirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const rawLeft = markerRect.left - mirrorRect.left - taScrollLeft;
  const rawTop = markerRect.top - mirrorRect.top - taScrollTop;

  const taRect = ta.getBoundingClientRect();
  const scrollEl = ta.closest<HTMLElement>(".code-scroll");
  const scrollRect = scrollEl?.getBoundingClientRect();
  const vvHeight = window.visualViewport?.height ?? window.innerHeight;
  const dockReserve = window.innerWidth <= 640 ? 24 : 92;
  const safeBottom = Math.min(scrollRect ? scrollRect.bottom : vvHeight, vvHeight - dockReserve);
  const safeTop = Math.max(scrollRect ? scrollRect.top : 0, 68);

  const estimatedPopHeight = Math.min(286, Math.max(1, Math.min(itemCount, 8)) * 31 + 38);
  const caretViewportTop = taRect.top + rawTop;
  const caretViewportBottom = caretViewportTop + lineHeight;

  const spaceBelow = safeBottom - caretViewportBottom;
  const spaceAbove = caretViewportTop - safeTop;
  const flipUp = spaceBelow < estimatedPopHeight && spaceAbove > spaceBelow;

  const stageWidth = ta.clientWidth || 320;
  const popWidth = Math.min(360, Math.max(220, window.innerWidth - 24));
  const maxLeft = Math.max(8, stageWidth - popWidth - 8);
  const left = Math.max(8, Math.min(rawLeft, maxLeft));
  const top = flipUp ? Math.max(8, rawTop - 5) : rawTop + lineHeight + 5;

  return {
    left: Math.round(left),
    top: Math.round(top),
    flipUp,
  };
}

export interface RawRefPreview {
  readonly label: string;
  readonly translation: Translation;
  readonly chaptersToLoad: readonly string[];
  readonly verses: readonly { readonly ref: string; readonly verse: number; readonly text: string }[];
  readonly remaining: number;
  readonly loading: boolean;
}

export function resolveRawRefPreview(
  canonicalRef: string,
  translation: Translation,
): RawRefPreview | null {
  const parsed = parseRef(canonicalRef);
  if (!parsed) return null;
  const maxShown =
    parsed.chapter === null
      ? 3
      : parsed.verseStart === null
        ? 4
        : (parsed.verseEnd !== null && parsed.verseEnd !== parsed.verseStart) ||
            (parsed.endChapter !== null && parsed.endChapter !== parsed.chapter)
          ? 6
          : 1;
  const allRefs = expandRefToVerses(parsed.chapter === null ? `${parsed.book}.1` : parsed.canonical);
  const sliceRefs = allRefs.slice(0, maxShown);
  const chapters = new Set<string>();
  const verses: { ref: string; verse: number; text: string }[] = [];
  let missingActive = false;

  for (const vr of sliceRefs) {
    const parts = vr.split(".");
    if (parts.length >= 2) chapters.add(`${parts[0]}.${parts[1]}`);
    const entry = VERSE_BY_REF.get(vr);
    const trText = entry?.text[translation];
    if (!trText) missingActive = true;
    const text = trText ?? entry?.text.BSB ?? "";
    if (entry && text) verses.push({ ref: vr, verse: entry.verse, text });
  }
  if (chapters.size === 0) chapters.add(`${parsed.book}.${parsed.chapter ?? 1}`);

  return {
    label: humanRefLabel(parsed.canonical),
    translation,
    chaptersToLoad: Array.from(chapters),
    verses,
    remaining: Math.max(0, allRefs.length - verses.length),
    loading: sliceRefs.length > 0 && (verses.length === 0 || missingActive),
  };
}

export type ScriptDrawerMsgTag = "VerifyLine" | "DeleteLines" | "ApplyGuideFix" | "ApplyAllGuideFixes" | "JumpToScriptLine" | "StepGuideSuggestion" | "ToggleGuideShowAll" | "SetScriptTab" | "SetScriptScope" | "EditorInput" | "EditorCursorMoved" | "EditorFocusChanged" | "EditorBlur" | "EditorCompleteMove" | "EditorCompleteAccept" | "EditorCompleteTrigger" | "EditorCompleteClose" | "OpenScriptFind" | "CloseScriptFind" | "ToggleScriptFindReplace" | "SetScriptFindQuery" | "SetScriptFindReplace" | "ToggleScriptFindOption" | "StepScriptFindMatch" | "ReplaceScriptFindCurrent" | "ReplaceScriptFindAll" | "ToggleMultiCursorAt" | "ClearMultiCursors" | "MultiCursorAddNext" | "MultiCursorSelectAll" | "MultiCursorAddVertical" | "MultiCursorSplitLines" | "MultiCursorSelectFindMatches" | "MultiCursorSnapLineEnds" | "MultiCursorInsertText" | "MultiCursorEnter" | "MultiCursorDelete" | "MultiCursorIndent" | "MultiCursorMove" | "MultiCursorPaste" | "MultiCursorCopy" | "SetMultiBatchDraft" | "ApplyMultiBatchOp" | "SetRawRefHover" | "FormatSource" | "FormattedSource" | "ApplyOrder" | "OrderedSource" | "ExportLeaf" | "ExportMarkdown" | "ExportHtml" | "ExportCsv" | "ExportJson" | "ToggleExportMenu" | "OpenExportMenu" | "CloseExportMenu" | "DismissImportError" | "ExportGitRepo" | "ImportLeaf" | "OpenPasteImport" | "ClosePasteImport" | "PasteImportInput" | "SubmitPasteImport" | "LoadedLeafFile" | "ImportReady" | "SetImportTag" | "CommitImportMerge" | "CommitImportLayer" | "CommitImportReplace" | "CancelImport" | "ToggleLayer" | "RemoveLayer" | "FoldLayerIntoPrimary" | "CopySkillCurl" | "CopySkillMd" | "SkillMdLoaded";

let pendingAltClickPrev: CursorRange | null = null;

function readRawEditorSelection(): CursorRange | null {
  if (typeof document === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
  if (!ta) return null;
  return { anchor: ta.selectionStart ?? 0, head: ta.selectionEnd ?? 0 };
}

function captureAltClickPrevSelection(): void {
  pendingAltClickPrev = readRawEditorSelection();
}

function consumeAltClickPrevSelection(fallback: number): CursorRange {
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

function commitMultiCursorTextEdit(
  $: Parameters<AppHandlerMap<"MultiCursorInsertText">["MultiCursorInsertText"]>[0],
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
  const nextRev = $.model.syncEditRev + 1;
  const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
  const cmds: AppCmd[] = [
    ...syncPrimaryCursorCmds(normalized, Boolean(opts.focusEditor)),
    ...(opts.extraCmds ?? []),
  ];
  return $.evolve({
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
    syncEditRev: nextRev,
  }).run(...persistSourceCmds($.model, nextModel, nextRev, cmds));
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
  const ownerAtHeaders: string[] = [];
  const seen = new Set<string>();
  for (const ln of prevLines1Based) {
    let idx = Math.max(0, Math.min(prevSplit.length - 1, ln - 1));
    while (idx >= 0) {
      const raw = prevSplit[idx];
      const t = raw.trim();
      if (t.startsWith("@") && !raw.startsWith(" ") && !raw.startsWith("\t")) {
        if (!seen.has(t)) {
          seen.add(t);
          ownerAtHeaders.push(t);
        }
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

function findOptionsFromModel(m: Model): FindReplaceOptions {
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

export const scriptDrawerHandlers: AppHandlerMap<ScriptDrawerMsgTag> = {
  VerifyLine: ($, { line }) => {
    const nextSource = verifyLineInSource($.model.source, line, activeHumanActor($.model));
    const nextCommits = appendCommitIfChanged($.model.commits, `Verify AI proposal (line ${line})`, nextSource, $.model.layers);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      commits: nextCommits,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  DeleteLines: ($, { startLine, endLine }) => {
    const nextSource = deleteLinesFromSource($.model.source, startLine, endLine);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  ApplyGuideFix: ($, { line, code, fixId }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const doc = parseDocument($.model.source);
    const guided = tools.guideDocumentDiagnostics($.model.source, doc.diagnostics, {
      currentChapter: $.model.currentChapter,
    });
    const item = guided.find((g) => g.line === line && g.code === code);
    const fix = item?.fixes.find((f) => f.id === fixId) ?? item?.fixes[0];
    if (!fix) return $.model;
    if (fix.kind === "format") {
      return $.run(
        FormatWithWasm.make({ source: $.model.source, mode: $.model.orderMode }).pipe(
          Command.map((source) => Msg.FormattedSource({ source })),
        ),
      );
    }
    const nextSource = tools.applyGuideFix($.model.source, fix);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  ApplyAllGuideFixes: ($) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    let nextSource = $.model.source;
    for (let pass = 0; pass < 3; pass++) {
      const doc = parseDocument(nextSource);
      const guided = tools.guideDocumentDiagnostics(nextSource, doc.diagnostics, {
        currentChapter: $.model.currentChapter,
      });
      let targetGuided: readonly GuidedDiagnostic[] = guided;
      if ($.model.scriptScope !== "all") {
        const slice = extractScopedScript(nextSource, $.model.scriptScope, $.model.currentChapter);
        const lineMap =
          pass === 0 ? resolveChapterSliceLineMap($.model, slice) : slice.lineMap;
        if (lineMap) {
          const visibleFullLines = new Set(lineMap.filter((n): n is number => n !== null));
          targetGuided = guided.filter((g) => visibleFullLines.has(g.line));
        }
      }
      const updated = tools.applyAllGuideFixes(nextSource, targetGuided);
      if (updated === nextSource) break;
      nextSource = updated;
    }
    if (nextSource === $.model.source) return $.model;
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  JumpToScriptLine: ($, { line }) => {
    const targetFullLine = Math.max(1, Math.floor(line));
    let nextScope = $.model.scriptScope;
    let nextDraft = $.model.chapterEditorDraft;
    let targetLocalLine = targetFullLine;
    let targetText = $.model.source;
    if ($.model.scriptScope !== "all") {
      const slice = extractScopedScript($.model.source, $.model.scriptScope, $.model.currentChapter);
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
      editorFocused: false,
      editorCompleteOpen: false,
      openPanel: $.model.openPanel === "scope" || $.model.openPanel === "order" ? ("none" as const) : $.model.openPanel,
    }).run(ScrollRawToLine.make({ line: targetLocalLine, smooth: true }));
  },
  StepGuideSuggestion: ($, { delta }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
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
      exportMenuOpen: false,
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
  SetScriptScope: ($, { scope }) =>
    $.evolve({
      scriptScope: scope,
      openPanel: $.model.openPanel === "scope" ? ("none" as const) : $.model.openPanel,
      chapterEditorDraft: null,
      editorCursors: [],
      multiBatchNotice: null,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    }),
  EditorInput: ($, { value, cursor }) => {
    resetRawEscape();
    const tools = getStudyTools();
    const isScoped = $.model.scriptScope !== "all";
    const prevActive = getActiveEditorText($.model);

    // Track explicit user date removals so the editor never fights a manual override.
    if (value.length < prevActive.length) {
      const prevLineStart = Math.max(0, prevActive.lastIndexOf("\n", Math.max(0, cursor) - 1) + 1);
      const prevLineEndRaw = prevActive.indexOf("\n", prevLineStart);
      const prevLine = prevActive.slice(prevLineStart, prevLineEndRaw < 0 ? prevActive.length : prevLineEndRaw);
      const nextLineStart = Math.max(0, value.lastIndexOf("\n", Math.max(0, cursor) - 1) + 1);
      const nextLineEndRaw = value.indexOf("\n", nextLineStart);
      const nextLine = value.slice(nextLineStart, nextLineEndRaw < 0 ? value.length : nextLineEndRaw);
      if (/\bdate\s+\d{4}-\d{2}-\d{2}\b/.test(prevLine) && !/\bdate\s+\d{4}-\d{2}-\d{2}\b/.test(nextLine)) {
        const keyTrimmed = nextLine.trim();
        if (keyTrimmed) {
          let clearedLineNum = 1;
          for (let i = 0; i < nextLineStart; i++) {
            if (value.charCodeAt(i) === 10) clearedLineNum++;
          }
          const keyLine = `${clearedLineNum}:${keyTrimmed}`;
          if (userClearedDateLines.size >= 64) {
            const oldest = userClearedDateLines.values().next().value;
            if (oldest !== undefined) userClearedDateLines.delete(oldest);
          }
          userClearedDateLines.add(keyLine);
        }
      }
    }

    // Auto-stamp `[date YYYY-MM-DD]` once when the user finishes a valid statement line with Enter
    // (unless they already hand-stamped a date or explicitly deleted the date from this line).
    let effectiveValue = value;
    let effectiveCursor = cursor;
    let stampedOnNewline = false;
    if (
      value.length === prevActive.length + 1 &&
      cursor >= 1 &&
      value.charCodeAt(cursor - 1) === 10 &&
      value.slice(0, cursor - 1) === prevActive.slice(0, cursor - 1) &&
      value.slice(cursor) === prevActive.slice(cursor - 1)
    ) {
      const nextNlRaw = prevActive.indexOf("\n", cursor - 1);
      const nextNl = nextNlRaw < 0 ? prevActive.length : nextNlRaw;
      if (prevActive.slice(cursor - 1, nextNl).trim().length === 0) {
        const prevNl = prevActive.lastIndexOf("\n", cursor - 2);
        const lineStart = prevNl < 0 ? 0 : prevNl + 1;
        const finishedLine = prevActive.slice(lineStart, cursor - 1).trim();
        let lineNum = 1;
        for (let i = 0; i < cursor - 1; i++) {
          if (value.charCodeAt(i) === 10) lineNum++;
        }
        if (finishedLine && !userClearedDateLines.has(`${lineNum}:${finishedLine}`)) {
          const stamped = stampStatementLineDateInSource(value, lineNum, todayIsoDate());
          if (stamped !== value) {
            effectiveValue = stamped;
            effectiveCursor = cursor + (stamped.length - value.length);
            stampedOnNewline = true;
          }
        }
      }
    }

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
      ? spliceScopedScript(existingBase, $.model.scriptScope, $.model.currentChapter, effectiveValue)
      : effectiveValue;
    const scriptCtx = buildScriptCompleteContext(
      nextSource,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      effectiveValue,
      effectiveCursor,
      $.model.translation,
      scriptCtx,
      $.model.scriptScope,
      todayIso,
      tools,
      false,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    const extraCmds: AppCmd[] = stampedOnNewline
      ? [
          HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), {
            start: effectiveCursor,
            end: effectiveCursor,
          }),
        ]
      : [];
    if (isScoped) {
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: {
          chapter: key,
          baseSource: existingBase,
          sourceSnapshot: nextSource,
          text: effectiveValue,
        },
        editorCursor: effectiveCursor,
        editorCursors: [],
        multiBatchNotice: null,
        editorFocused: true,
        editorCompleteOpen: items.length > 0,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
        syncEditRev: nextRev,
      }).run(...persistSourceCmds($.model, nextModel, nextRev), ...extraCmds);
    }
    return $.evolve({
      source: effectiveValue,
      presetId: "saved",
      chapterEditorDraft: null,
      editorCursor: effectiveCursor,
      editorCursors: [],
      multiBatchNotice: null,
      editorFocused: true,
      editorCompleteOpen: items.length > 0,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      syncEditRev: nextRev,
    }).run(
      ...persistSourceCmds($.model, { ...$.model, source: effectiveValue, presetId: "saved", syncEditRev: nextRev }, nextRev),
      ...extraCmds,
    );
  },
  EditorCursorMoved: ($, { cursor }) =>
    cursor === $.model.editorCursor
      ? $.model
      : $.evolve({
          editorCursor: cursor,
          editorCompleteOpen: false,
          editorCompleteManual: false,
          editorCompleteIndex: 0,
        }),
  EditorFocusChanged: ($, { focused }) =>
    focused
      ? $.evolve({ editorFocused: true })
      : $.evolve({
          editorFocused: false,
          editorCompleteOpen: false,
          editorCompleteManual: false,
          editorCompleteIndex: 0,
        }),
  EditorBlur: ($) =>
    $.evolve({
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    }).run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop())),
  EditorCompleteTrigger: ($) => {
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      $.model.scriptScope,
      todayIso,
      tools,
      true,
    );
    return $.evolve({
      editorFocused: true,
      editorCompleteOpen: items.length > 0,
      editorCompleteManual: items.length > 0,
      editorCompleteIndex: 0,
    });
  },
  EditorCompleteMove: ($, { delta }) => {
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      $.model.scriptScope,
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
    const tools = getStudyTools();
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor($.model),
    );
    const todayIso = todayIsoDate();
    const { items } = computeEditorIntelliSense(
      activeText,
      $.model.editorCursor,
      $.model.translation,
      scriptCtx,
      $.model.scriptScope,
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
    const nextCtx = buildScriptCompleteContext(
      nextSource,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
    );
    const { items: nextItems } = computeEditorIntelliSense(
      nextActiveText,
      nextCur,
      $.model.translation,
      nextCtx,
      $.model.scriptScope,
      todayIso,
      tools,
      false,
    );
    const keepOpen = picked.chain && nextItems.length > 0;
    const nextRev = $.model.syncEditRev + 1;
    const focusCmds: AppCmd[] = [
      HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
      HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
    ];
    if (isScoped) {
      const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: {
          chapter: key,
          baseSource: existingBase,
          sourceSnapshot: nextSource,
          text: nextActiveText,
        },
        editorCursor: nextCur,
        editorFocused: true,
        editorCompleteOpen: keepOpen,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
        syncEditRev: nextRev,
      }).run(...persistSourceCmds($.model, nextModel, nextRev, focusCmds));
    }
    const nextAllModel = { ...$.model, source: nextActiveText, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextActiveText,
      presetId: "saved",
      chapterEditorDraft: null,
      editorCursor: nextCur,
      editorFocused: true,
      editorCompleteOpen: keepOpen,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextAllModel, nextRev, focusCmds));
  },
  EditorCompleteClose: ($) => {
    resetRawEscape();
    return $.evolve({ editorCompleteOpen: false, editorCompleteManual: false, editorCompleteIndex: 0 });
  },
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
    const isScoped = $.model.scriptScope !== "all";
    const text = isScoped ? $.model.source : getActiveEditorText($.model);
    const res = findAllMatches(text, opts);
    if (res.error || res.matches.length === 0) return $.model;
    const idx = ((($.model.findActiveIndex % res.matches.length) + res.matches.length) % res.matches.length);
    const target = res.matches[idx];
    const replaced = replaceMatchAt(text, target, $.model.findReplace, opts);
    if (replaced.error || replaced.text === text) return $.model;

    const nextMatches = findAllMatches(replaced.text, opts).matches;
    const nextIdx = nextMatches.length > 0 ? Math.min(idx, nextMatches.length - 1) : 0;
    const nextRev = $.model.syncEditRev + 1;
    const nextCommits = appendCommitIfChanged(
      $.model.commits,
      `Replace "${opts.query}" in .leaf`,
      replaced.text,
      $.model.layers,
    );
    const nextModel = {
      ...$.model,
      source: replaced.text,
      presetId: "saved",
      commits: nextCommits,
      syncEditRev: nextRev,
    };
    return $.evolve({
      source: replaced.text,
      scriptScope: "all" as const,
      chapterEditorDraft: null,
      presetId: "saved",
      commits: nextCommits,
      syncEditRev: nextRev,
      findActiveIndex: nextIdx,
      findNotice: nextMatches.length === 0 ? "Replaced last match" : null,
    }).run(
      ...persistSourceCmds($.model, nextModel, nextRev, [
        ...(nextMatches.length > 0 ? [ScrollRawFindMatch.make({ smooth: true })] : []),
      ]),
    );
  },
  ReplaceScriptFindAll: ($) => {
    const opts = findOptionsFromModel($.model);
    if (!opts.query) return $.model;
    const text = $.model.source;
    const res = replaceAllMatches(text, $.model.findReplace, opts);
    if (res.error || res.count === 0) {
      return $.evolve({
        findNotice: res.error ? null : "No matches to replace",
      });
    }
    const nextRev = $.model.syncEditRev + 1;
    const summary = `Replace ${res.count} occurrence${res.count === 1 ? "" : "s"} of "${opts.query}"`;
    const nextCommits = appendCommitIfChanged($.model.commits, summary, res.text, $.model.layers);
    const nextModel = {
      ...$.model,
      source: res.text,
      presetId: "saved",
      commits: nextCommits,
      syncEditRev: nextRev,
    };
    return $.evolve({
      source: res.text,
      scriptScope: "all" as const,
      chapterEditorDraft: null,
      presetId: "saved",
      commits: nextCommits,
      syncEditRev: nextRev,
      findActiveIndex: 0,
      findNotice: `Replaced ${res.count} occurrence${res.count === 1 ? "" : "s"}`,
      editorCursors: [],
      multiBatchNotice: null,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  ToggleMultiCursorAt: ($, { offset, prevAnchor, prevHead }) => {
    const activeText = getActiveEditorText($.model);
    const next = toggleCursorAtOffset(activeText, $.model.editorCursors, offset, prevAnchor, prevHead);
    const activeCursors = next.length > 1 ? [...next] : [];
    const primary = next[next.length - 1] ?? { anchor: offset, head: offset };
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: activeCursors,
      editorFocused: true,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(next, true));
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
    const activeText = getActiveEditorText($.model);
    const res = addNextOccurrence(activeText, $.model.editorCursors, selStart, selEnd);
    if (!res) return $.model;
    const activeCursors = res.cursors.length > 1 ? [...res.cursors] : [];
    const primary = res.cursors[res.cursors.length - 1];
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: activeCursors,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(res.cursors, false));
  },
  MultiCursorSelectAll: ($, { selStart, selEnd }) => {
    const activeText = getActiveEditorText($.model);
    const next = selectAllOccurrences(activeText, $.model.editorCursors, selStart, selEnd);
    if (next.length === 0) return $.model;
    const primary = next[next.length - 1];
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: next.length > 1 ? [...next] : [],
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(next, true));
  },
  MultiCursorAddVertical: ($, { direction, offset }) => {
    const activeText = getActiveEditorText($.model);
    const next = addCursorVertical(activeText, $.model.editorCursors, offset, direction);
    if (next.length <= 1) return $.model;
    const primary = next[next.length - 1];
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: [...next],
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(next, false));
  },
  MultiCursorSplitLines: ($, { selStart, selEnd }) => {
    const activeText = getActiveEditorText($.model);
    const next = splitSelectionIntoLineEnds(activeText, selStart, selEnd);
    if (next.length === 0) return $.model;
    const primary = next[next.length - 1];
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: next.length > 1 ? [...next] : [],
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(next, true));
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
    const primary = ranges[ranges.length - 1];
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: ranges.length > 1 ? [...ranges] : [],
      editorFocused: true,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(ranges, true));
  },
  MultiCursorSnapLineEnds: ($) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const snapped = snapCursorsToLineEnds(activeText, $.model.editorCursors);
    const primary = snapped[snapped.length - 1];
    return $.evolve({
      editorCursor: primary?.head ?? $.model.editorCursor,
      editorCursors: snapped.length > 1 ? [...snapped] : [],
      multiBatchNotice: null,
    }).run(...syncPrimaryCursorCmds(snapped, true));
  },
  MultiCursorInsertText: ($, { text }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const edited = applyMultiInsert(activeText, $.model.editorCursors, text);
    return commitMultiCursorTextEdit($, edited.text, edited.cursors);
  },
  MultiCursorEnter: ($) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const edited = applyMultiEnter(activeText, $.model.editorCursors);
    return commitMultiCursorTextEdit($, edited.text, edited.cursors);
  },
  MultiCursorDelete: ($, { direction, unit }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const edited = applyMultiDelete(activeText, $.model.editorCursors, direction, unit);
    return commitMultiCursorTextEdit($, edited.text, edited.cursors);
  },
  MultiCursorIndent: ($, { outdent }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const edited = applyMultiIndent(activeText, $.model.editorCursors, outdent);
    return commitMultiCursorTextEdit($, edited.text, edited.cursors);
  },
  MultiCursorMove: ($, { key, shift, word, lineBoundary }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const moved = moveMultiCursors(activeText, $.model.editorCursors, key, {
      shift,
      word,
      lineBoundary,
    });
    const primary = moved[moved.length - 1] ?? { anchor: 0, head: 0 };
    return $.evolve({
      editorCursor: primary.head,
      editorCursors: moved.length > 1 ? [...moved] : [],
    }).run(...syncPrimaryCursorCmds(moved, false));
  },
  MultiCursorPaste: ($, { text }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const clean = text.replace(/\r\n/g, "\n");
    const pasteLines = clean.split("\n");
    const payload =
      pasteLines.length === $.model.editorCursors.length ? pasteLines : clean;
    const edited = applyMultiInsert(activeText, $.model.editorCursors, payload);
    return commitMultiCursorTextEdit($, edited.text, edited.cursors);
  },
  MultiCursorCopy: ($, { cut }) => {
    if ($.model.editorCursors.length <= 1) return $.model;
    const activeText = getActiveEditorText($.model);
    const copied = copyMultiCursorText(activeText, $.model.editorCursors);
    const copyCmd = CopyToClipboard.make({ text: copied });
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
  SetRawRefHover: ($, { hover }) => {
    if (!hover || $.model.viewMode !== "raw" || $.model.editorCursors.length > 1) {
      return $.model.rawRefHover === null ? $.model : $.evolve({ rawRefHover: null });
    }
    const preview = resolveRawRefPreview(hover.ref, $.model.translation);
    if (!preview) return $.model;
    const step = $.evolve({ rawRefHover: hover });
    const cmds = preview.loading ? loadBooksForChapters(preview.chaptersToLoad, $.model.translation) : [];
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  FormatSource: ($) => {
    try {
      const hasErrors = parseDocument($.model.source).diagnostics.some((d) => d.severity === "error");
      const nextSource = hasErrors ? formatDocument($.model.source) : orderDocument($.model.source, $.model.orderMode);
      const nextOpenPanel =
        $.model.openPanel === "order" || $.model.openPanel === "scope" ? ("none" as const) : $.model.openPanel;
      const nextModel = {
        ...$.model,
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: null,
        openPanel: nextOpenPanel,
      };
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: null,
        openPanel: nextOpenPanel,
      }).run(
        persistCmd(nextModel),
        HtmlCommand.scrollIntoView(RawTopRef, () => Msg.Noop()),
      );
    } catch {
      return $.run(
        FormatWithWasm.make({ source: $.model.source, mode: $.model.orderMode }).pipe(
          Command.map((source) => Msg.FormattedSource({ source })),
        ),
      );
    }
  },
  FormattedSource: ($, { source: nextSource }) => {
    const nextModel = {
      ...$.model,
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
    };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
    }).run(
      persistCmd(nextModel),
      HtmlCommand.scrollIntoView(RawTopRef, () => Msg.Noop()),
    );
  },
  ApplyOrder: ($, { mode }) => {
    const fromOmni = $.model.openPanel === "omni";
    try {
      const nextSource = orderDocument($.model.source, mode);
      const shouldExpandAll =
        $.model.scriptScope !== "all" &&
        countRefBlocks(extractScopedScript(nextSource, $.model.scriptScope, $.model.currentChapter).text) < 2;
      const nextScope = shouldExpandAll ? ("all" as const) : $.model.scriptScope;
      const nextOpenPanel = fromOmni || $.model.openPanel === "order" ? ("none" as const) : $.model.openPanel;
      const nextViewMode = fromOmni ? ("raw" as const) : $.model.viewMode;
      const nextModel = {
        ...$.model,
        source: nextSource,
        orderMode: mode,
        scriptScope: nextScope,
        presetId: "saved",
        chapterEditorDraft: null,
        openPanel: nextOpenPanel,
        viewMode: nextViewMode,
      };
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: null,
        orderMode: mode,
        scriptScope: nextScope,
        openPanel: nextOpenPanel,
        viewMode: nextViewMode,
      }).run(
        persistCmd(nextModel),
        HtmlCommand.scrollIntoView(RawTopRef, () => Msg.Noop()),
      );
    } catch {
      return $.evolve({
        orderMode: mode,
        openPanel: fromOmni || $.model.openPanel === "order" ? ("none" as const) : $.model.openPanel,
        ...(fromOmni ? { viewMode: "raw" as const } : {}),
      }).run(
        OrderWithWasm.make({
          source: $.model.source,
          mode,
          openScript: fromOmni,
        }).pipe(Command.map((res) => Msg.OrderedSource(res))),
      );
    }
  },
  OrderedSource: ($, { source: nextSource, mode, openScript }) => {
    const shouldExpandAll =
      $.model.scriptScope !== "all" &&
      countRefBlocks(extractScopedScript(nextSource, $.model.scriptScope, $.model.currentChapter).text) < 2;
    const nextScope = shouldExpandAll ? ("all" as const) : $.model.scriptScope;
    const nextOpenPanel = openScript || $.model.openPanel === "order" ? ("none" as const) : $.model.openPanel;
    const nextViewMode = openScript ? ("raw" as const) : $.model.viewMode;
    const nextModel = {
      ...$.model,
      source: nextSource,
      orderMode: mode,
      scriptScope: nextScope,
      presetId: "saved",
      chapterEditorDraft: null,
      openPanel: nextOpenPanel,
      viewMode: nextViewMode,
    };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      orderMode: mode,
      scriptScope: nextScope,
      openPanel: nextOpenPanel,
      viewMode: nextViewMode,
    }).run(
      persistCmd(nextModel),
      HtmlCommand.scrollIntoView(RawTopRef, () => Msg.Noop()),
    );
  },
  ExportLeaf: ($) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportLeafFile.make({ filename: "interleaf-study.leaf", source: $.model.source }),
    ),
  ExportMarkdown: ($, { wikilinks }) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportMarkdownFile.make({
        filename: wikilinks ? "interleaf-obsidian.md" : "interleaf-study.md",
        source: $.model.source,
        wikilinks,
      }),
    ),
  ExportHtml: ($) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportHtmlFile.make({ filename: "interleaf-study.html", source: $.model.source }),
    ),
  ExportCsv: ($) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportCsvFile.make({ filename: "interleaf-study.csv", source: $.model.source }),
    ),
  ExportJson: ($) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportJsonFile.make({ filename: "interleaf-study.json", source: $.model.source }),
    ),
  ToggleExportMenu: ($) => $.evolve({ exportMenuOpen: !$.model.exportMenuOpen }),
  OpenExportMenu: ($) => $.evolve({ openPanel: "script", scriptTab: "source", exportMenuOpen: true }),
  CloseExportMenu: ($) => $.evolve({ exportMenuOpen: false }),
  DismissImportError: ($) => $.evolve({ importError: null }),
  ExportGitRepo: ($) => {
    const author = activeHumanActor($.model);
    return $.evolve({ exportMenuOpen: false }).run(
      ExportGitBundle.make({
        filename: "interleaf-study.bundle",
        authorName: author,
        commits: [...$.model.commits],
        currentSource: $.model.source,
        currentLayers: [...$.model.layers],
      }),
    );
  },
  ImportLeaf: ($) =>
    $.evolve({ exportMenuOpen: false, pasteImportOpen: false }).run(
      ImportLeafFile.make().pipe(Command.map((file) => Msg.LoadedLeafFile({ file }))),
    ),
  OpenPasteImport: ($) => {
    const fromOmni = $.model.openPanel === "omni";
    return $.evolve({
      openPanel: "script",
      scriptTab: "source",
      pasteImportOpen: fromOmni ? true : !$.model.pasteImportOpen,
      ...(fromOmni ? { pendingImport: null } : {}),
      exportMenuOpen: false,
      importError: null,
    });
  },
  ClosePasteImport: ($) => $.evolve({ pasteImportOpen: false, pasteImportDraft: "" }),
  PasteImportInput: ($, { value }) => $.evolve({ pasteImportDraft: value }),
  SubmitPasteImport: ($) => {
    const raw = $.model.pasteImportDraft;
    if (!raw.trim()) {
      return $.evolve({
        importError: {
          filename: "pasted-study.txt",
          format: "empty",
          error: "Nothing to import yet.",
          hint: "Paste highlights, margin notes, HTML, CSV, or plain text with Bible references (e.g. Romans 8:1-2).",
          warnings: [],
        },
      });
    }
    return $.evolve({ pasteImportOpen: false }).run(
      ImportWithWasm.make({ filename: "pasted-study.txt", content: raw }).pipe(
        Command.map((pending) => Msg.ImportReady({ pending })),
      ),
    );
  },
  LoadedLeafFile: ($, { file }) => {
    if (!file) return $.model;
    if (!file.content.trim()) {
      return $.evolve({
        pendingImport: null,
        importError: {
          filename: file.filename,
          format: "empty",
          error: `"${file.filename}" is empty.`,
          hint: "Choose a file containing Bible highlights, notes, cross-references, or reading logs.",
          warnings: [],
        },
        openPanel: "script",
        scriptTab: "source",
      });
    }
    return $.run(
      ImportWithWasm.make({ filename: file.filename, content: file.content }).pipe(
        Command.map((pending) => Msg.ImportReady({ pending })),
      ),
    );
  },
  ImportReady: ($, { pending }) =>
    pending.ok
      ? $.evolve({
          pendingImport: pending,
          importError: null,
          pasteImportOpen: false,
          pasteImportDraft: "",
          openPanel: "script",
          scriptTab: "source",
          dataRev: $.model.dataRev + 1,
        })
      : $.evolve({
          pendingImport: null,
          importError: {
            filename: pending.filename,
            format: pending.format,
            error: pending.error ?? `Could not import "${pending.filename}".`,
            hint:
              pending.hint ??
              "Supported formats: .leaf, route.bible (.leaf, .jsonl), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.",
            warnings: [...pending.warnings],
          },
          openPanel: "script",
          scriptTab: "source",
        }),
  SetImportTag: ($, { tag }) =>
    $.model.pendingImport
      ? $.evolve({ pendingImport: { ...$.model.pendingImport, tag } })
      : $.model,
  CommitImportMerge: ($) => {
    const p = $.model.pendingImport;
    const tools = getStudyTools();
    if (!p || !tools) return $.model;
    const importedTagged = applyImportTags(p);
    const combined = tools.combineDocumentsToSource(
      [
        { name: PRIMARY_FILE_NAME, source: $.model.source },
        { name: p.filename, source: importedTagged },
      ],
      { dedupe: true },
    ).source;
    const nextCommits = appendCommitIfChanged(
      $.model.commits,
      `Import & merge ${p.filename} (${p.format})`,
      combined,
      $.model.layers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: combined, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: combined,
      commits: nextCommits,
      presetId: "saved",
      pendingImport: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      exportMenuOpen: false,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  CommitImportLayer: ($) => {
    const p = $.model.pendingImport;
    if (!p) return $.model;
    const layerSource = applyImportTags(p);
    const layerName = sanitizeLayerFilename(
      p.filename.endsWith(".leaf") ? p.filename : `${p.filename.replace(/\.[^.]+$/, "")}.leaf`,
    );
    const nextLayers = [
      ...$.model.layers.filter((l) => sanitizeLayerFilename(l.name) !== layerName),
      { id: `layer:${layerName}`, name: layerName, source: layerSource, enabled: true },
    ];
    const nextCommits = appendCommitIfChanged(
      $.model.commits,
      `Mount layer ${layerName}`,
      $.model.source,
      nextLayers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, layers: nextLayers, commits: nextCommits, syncEditRev: nextRev };
    return $.evolve({
      layers: nextLayers,
      commits: nextCommits,
      pendingImport: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      exportMenuOpen: false,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  CommitImportReplace: ($) => {
    const p = $.model.pendingImport;
    if (!p) return $.model;
    const nextSource = applyImportTags(p);
    const hasErr = parseDocument(nextSource).diagnostics.some((d) => d.severity === "error");
    const nextCommits = appendCommitIfChanged(
      $.model.commits,
      `Replace with ${p.filename} (${p.format})`,
      nextSource,
      $.model.layers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      commits: nextCommits,
      presetId: "saved",
      pendingImport: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      exportMenuOpen: false,
      openPanel: hasErr ? "script" : "none",
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  CancelImport: ($) => $.evolve({ pendingImport: null }),
  ToggleLayer: ($, { id }) => {
    const nextLayers = $.model.layers.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l));
    return $.evolve({ layers: nextLayers }).run(persistCmd({ ...$.model, layers: nextLayers }));
  },
  RemoveLayer: ($, { id }) => {
    const nextLayers = $.model.layers.filter((l) => l.id !== id);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, layers: nextLayers, syncEditRev: nextRev };
    return $.evolve({
      layers: nextLayers,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  FoldLayerIntoPrimary: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    const tools = getStudyTools();
    if (!target || !tools) return $.model;
    const layerTag = tools.tagFromFilename(target.name);
    const taggedLayer = layerTag
      ? tools.combineDocumentsToSource([{ name: target.name, source: target.source }], {
          extraTags: [layerTag],
          dedupe: true,
        }).source
      : target.source;
    const combined = tools.combineDocumentsToSource(
      [
        { name: PRIMARY_FILE_NAME, source: $.model.source },
        { name: target.name, source: taggedLayer },
      ],
      { dedupe: true },
    ).source;
    const nextLayers = $.model.layers.filter((l) => l.id !== id);
    const nextCommits = appendCommitIfChanged(
      $.model.commits,
      `Fold layer ${target.name} into primary file`,
      combined,
      nextLayers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = {
      ...$.model,
      source: combined,
      layers: nextLayers,
      commits: nextCommits,
      presetId: "saved",
      syncEditRev: nextRev,
    };
    return $.evolve({
      source: combined,
      presetId: "saved",
      layers: nextLayers,
      commits: nextCommits,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  CopySkillCurl: ($) =>
    $.evolve({ copiedItem: "curl" }).run(CopyToClipboard.make({ text: SKILL_INSTALL_CURL })),
  CopySkillMd: ($) =>
    $.evolve({ copiedItem: "skill" }).run(CopySkillFromUrl.make()),
  SkillMdLoaded: ($, { content }) => $.evolve({ skillMd: content }),
};

export interface ScriptDrawerState {
  readonly isScriptSourceOpen: boolean;
  readonly activeEditorText: string;
  readonly chapterLineMap: readonly (number | null)[] | null;
  readonly activeFullLine: number | undefined;
  readonly primaryGuided: readonly GuidedDiagnostic[];
  readonly suggestionCount: number;
  readonly editorIntelliSense: CompletionResult;
  readonly needsCanonicalFormat: boolean;
}

export function computeScriptDrawerState(
  model: Model,
  ws: DerivedWorkspace,
  todayIso: string,
  tools: StudyTools | null,
): ScriptDrawerState {
  const { primaryDoc, allTags, allPlans, errorCount } = ws;
  const isScriptSourceOpen = model.viewMode === "raw";
  const chapterSlice =
    isScriptSourceOpen && model.scriptScope !== "all"
      ? extractScopedScript(model.source, model.scriptScope, model.currentChapter)
      : null;
  const activeEditorText = isScriptSourceOpen ? getActiveEditorText(model, chapterSlice?.text) : "";
  const chapterLineMap = isScriptSourceOpen ? resolveChapterSliceLineMap(model, chapterSlice) : null;
  const activeSliceLine = isScriptSourceOpen
    ? activeEditorText.slice(0, model.editorCursor).split("\n").length
    : undefined;
  const activeFullLine =
    activeSliceLine === undefined
      ? undefined
      : chapterLineMap !== null
        ? (chapterLineMap[activeSliceLine - 1] ?? undefined)
        : activeSliceLine;
  const meActor = activeHumanActor(model);
  const primaryGuided = isScriptSourceOpen
    ? getCachedGuidedDiagnostics(model.source, primaryDoc, activeFullLine, model.currentChapter, todayIso, meActor, tools)
    : [];
  const suggestionCount = isScriptSourceOpen
    ? primaryGuided.filter((g) => g.tone === "suggestion").length
    : errorCount;
  const editorIntelliSense: CompletionResult =
    isScriptSourceOpen && model.editorCompleteOpen
      ? computeEditorIntelliSense(
          activeEditorText,
          model.editorCursor,
          model.translation,
          {
            currentChapter: model.currentChapter,
            tags: allTags,
            plans: allPlans,
            activeActor: meActor,
          },
          model.scriptScope,
          todayIso,
          tools,
          model.editorCompleteManual,
        )
      : { context: "none", label: "", items: [] };
  const needsCanonicalFormat = isScriptSourceOpen
    ? computeNeedsFormat(model.source, model.orderMode, errorCount > 0)
    : false;
  return {
    isScriptSourceOpen,
    activeEditorText,
    chapterLineMap,
    activeFullLine,
    primaryGuided,
    suggestionCount,
    editorIntelliSense,
    needsCanonicalFormat,
  };
}

export function renderRawTopPill(h: Html.H<Msg>, model: Model, needsCanonicalFormat: boolean) {
  if (model.viewMode !== "raw") return null;
  const scopeOpen = model.openPanel === "scope";
  const orderOpen = model.openPanel === "order";
  const chapterLabel = humanRefLabel(model.currentChapter);
  const bookLabel = currentBookName(model.currentChapter);
  const activeScopeLabel =
    model.scriptScope === "chapter" ? chapterLabel : model.scriptScope === "book" ? bookLabel : "All";

  const uiOrderMode = model.orderMode;
  const activeSortGroup =
    SORT_GROUPS.find((g) => g.descMode === uiOrderMode || g.ascMode === uiOrderMode) ?? SORT_GROUPS[0];
  const sortIsAsc = Boolean(activeSortGroup.ascMode && uiOrderMode === activeSortGroup.ascMode);
  const sortHasDir = Boolean(activeSortGroup.ascMode);
  const activeSortLabel = sortIsAsc ? "Oldest" : activeSortGroup.label;

  const fmtTitle = needsCanonicalFormat ? "Format .leaf script" : "Formatted";

  return h.div
    .class("raw-pill-dock", (scopeOpen || orderOpen) && "has-popover")
    .attr("role", "toolbar")
    .attr("aria-label", "Raw .leaf controls")
    .children(
      h.div.class("raw-pill").children(
        h.button
          .class("raw-pill-trigger raw-scope-trigger", scopeOpen && "is-open")
          .attr("type", "button")
          .attr("aria-haspopup", "menu")
          .attr("aria-expanded", scopeOpen ? "true" : "false")
          .attr("aria-label", `Script scope: ${activeScopeLabel}`)
          .attr("title", `Scope: ${activeScopeLabel}`)
          .on("click", Msg.TogglePanel({ panel: "scope" }))
          .children(
            h.span.class("raw-pill-lbl").children(activeScopeLabel),
            icon(h, I.caret, 11),
          ),
        h.span.class("pill-sep").attr("aria-hidden", "true"),
        h.button
          .class("raw-pill-trigger raw-order-btn", orderOpen && "is-open", sortHasDir && "has-dir")
          .attr("type", "button")
          .attr("aria-haspopup", "menu")
          .attr("aria-expanded", orderOpen ? "true" : "false")
          .attr(
            "aria-label",
            `Order .leaf blocks: ${activeSortGroup.label}${sortHasDir ? (sortIsAsc ? " ascending" : " descending") : ""}`,
          )
          .attr(
            "title",
            sortHasDir
              ? sortIsAsc
                ? (activeSortGroup.ascTitle ?? activeSortGroup.label)
                : activeSortGroup.descTitle
              : activeSortGroup.descTitle,
          )
          .on("click", Msg.TogglePanel({ panel: "order" }))
          .children(
            h.span.class("raw-pill-lbl").children(activeSortLabel),
            sortHasDir
              ? icon(h, sortIsAsc ? I.arrowUp : I.arrowDown, 12)
              : icon(h, I.caret, 11),
          ),
        h.span.class("pill-sep").attr("aria-hidden", "true"),
        h.button
          .class("pill-ico-btn raw-find-btn", model.findOpen && "is-open")
          .attr("type", "button")
          .attr("aria-pressed", model.findOpen ? "true" : "false")
          .attr("aria-label", "Find and replace in script")
          .attr("title", "Find & Replace (⌘F)")
          .on(
            "click",
            model.findOpen
              ? Msg.CloseScriptFind()
              : Msg.OpenScriptFind({ withReplace: false }),
          )
          .children(icon(h, I.search, 14)),
        h.button
          .class(
            "pill-ico-btn raw-fmt-btn",
            needsCanonicalFormat ? "is-dirty" : "is-clean",
          )
          .attr("type", "button")
          .attr("aria-label", fmtTitle)
          .attr("title", fmtTitle)
          .on("click", Msg.FormatSource())
          .children(
            icon(h, I.sparkles, 14),
            needsCanonicalFormat ? h.span.class("fmt-dot").attr("aria-hidden", "true") : null,
          ),
      ),
      scopeOpen
        ? h.div
            .class("raw-sub-pill is-scope")
            .attr("role", "menu")
            .attr("aria-label", "Script scope")
            .children(
              ...(
                [
                  { scope: "chapter" as const, label: chapterLabel },
                  { scope: "book" as const, label: bookLabel },
                  { scope: "all" as const, label: "All" },
                ] as const
              ).map((item) => {
                const active = model.scriptScope === item.scope;
                return h.button
                  .key(`scp:${item.scope}`)
                  .class("raw-sub-opt", active && "is-active")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", active ? "true" : "false")
                  .on("click", Msg.SetScriptScope({ scope: item.scope }))
                  .children(h.span.class("raw-pill-lbl").children(item.label));
              }),
            )
        : null,
      orderOpen
        ? h.div
            .class("raw-sub-pill is-order")
            .attr("role", "menu")
            .attr("aria-label", "Order .leaf blocks")
            .children(
              ...SORT_GROUPS.map((group) => {
                const isDesc = uiOrderMode === group.descMode;
                const isAsc = Boolean(group.ascMode && uiOrderMode === group.ascMode);
                const active = isDesc || isAsc;
                const targetMode = nextOrderForGroup(group, model.orderMode);
                const title = active
                  ? isAsc
                    ? (group.ascTitle ?? group.descTitle)
                    : group.descTitle
                  : group.descTitle;
                return h.button
                  .key(`ord:${group.key}`)
                  .class("raw-sub-opt", active && "is-active")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", active ? "true" : "false")
                  .attr("title", title)
                  .on("click", Msg.ApplyOrder({ mode: targetMode }))
                  .children(
                    h.span.class("raw-pill-lbl").children(active && isAsc ? "Oldest" : group.label),
                    active && group.ascMode
                      ? icon(h, isAsc ? I.arrowUp : I.arrowDown, 12)
                      : null,
                  );
              }),
            )
        : null,
    );
}

interface LineMatchSpan {
  readonly colStart: number;
  readonly colEnd: number;
  readonly active: boolean;
}

function buildLineMatchMap(
  text: string,
  matches: readonly FindMatch[],
  activeIdx: number,
): Map<number, LineMatchSpan[]> {
  const byLine = new Map<number, LineMatchSpan[]>();
  const pushSpan = (line: number, colStart: number, colEnd: number, active: boolean) => {
    if (colEnd <= colStart) return;
    let arr = byLine.get(line);
    if (!arr) {
      arr = [];
      byLine.set(line, arr);
    }
    arr.push({ colStart, colEnd, active });
  };
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const active = i === activeIdx;
    if (m.end <= m.start) continue;
    const raw = text.slice(m.start, m.end);
    if (!raw.includes("\n")) {
      pushSpan(m.line, m.col - 1, m.col - 1 + raw.length, active);
    } else {
      const segs = raw.split("\n");
      for (let si = 0; si < segs.length; si++) {
        const c0 = si === 0 ? m.col - 1 : 0;
        pushSpan(m.line + si, c0, c0 + segs[si].length, active);
      }
    }
  }
  return byLine;
}

function renderTextWithOverlays(
  h: Html.H<Msg>,
  text: string,
  tokStart: number,
  lineMatches: readonly LineMatchSpan[] | null,
  lineCursors: LineCursorOverlay | null,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const tokEnd = tokStart + text.length;
  const ptSet = new Set<number>([tokStart, tokEnd]);
  if (lineMatches) {
    for (const m of lineMatches) {
      if (m.colEnd <= tokStart || m.colStart >= tokEnd) continue;
      ptSet.add(Math.max(tokStart, m.colStart));
      ptSet.add(Math.min(tokEnd, m.colEnd));
    }
  }
  const sels = lineCursors?.selections ?? [];
  for (const s of sels) {
    if (s.colEnd <= tokStart || s.colStart >= tokEnd) continue;
    ptSet.add(Math.max(tokStart, s.colStart));
    ptSet.add(Math.min(tokEnd, s.colEnd));
  }
  const caretSet = new Set<number>();
  if (lineCursors) {
    for (const c of lineCursors.carets) {
      if (c >= tokStart && c < tokEnd) {
        ptSet.add(c);
        caretSet.add(c);
      }
    }
  }
  const pts = Array.from(ptSet).sort((a, b) => a - b);
  const out: Array<View.Content<Msg>> = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (a < tokEnd && caretSet.has(a)) {
      out.push(
        h.span
          .key(`${keyPrefix}:mc:${a}`)
          .class("code-mc-caret")
          .attr("aria-hidden", "true"),
      );
    }
    if (i + 1 < pts.length) {
      const b = pts[i + 1];
      if (b > a) {
        const seg = text.slice(a - tokStart, b - tokStart);
        const inMcSel = sels.some((s) => s.colStart <= a && s.colEnd >= b);
        const match = lineMatches?.find((m) => m.colStart <= a && m.colEnd >= b) ?? null;
        if (inMcSel) {
          out.push(
            h.mark
              .key(`${keyPrefix}:ms:${a}`)
              .class("code-mc-sel", match && "code-find-match")
              .children(seg),
          );
        } else if (match) {
          out.push(
            h.mark
              .key(`${keyPrefix}:fm:${a}`)
              .class("code-find-match", match.active && "is-active")
              .children(seg),
          );
        } else {
          out.push(h.text(seg));
        }
      }
    }
  }
  return out.length > 0 ? out : [h.text(text)];
}

function renderCodeHighlightLayer(
  h: Html.H<Msg>,
  tokenLines: ReadonlyArray<readonly HighlightToken[]>,
  guideKey: string,
  lineMatchesByLine: ReadonlyMap<number, readonly LineMatchSpan[]> | null = null,
  lineCursorsByLine: ReadonlyMap<number, LineCursorOverlay> | null = null,
) {
  const guideLines = guideKey ? new Set(guideKey.split(",").map(Number)) : null;
  let lineOffset = 0;
  return h.pre.class("code-hl-layer").children(
    ...tokenLines.flatMap((lineToks, li) => {
      const lineNum = li + 1;
      const curLineStart = lineOffset;
      const lineMatches = lineMatchesByLine?.get(lineNum) ?? null;
      const lineCursors = lineCursorsByLine?.get(lineNum) ?? null;
      let col = 0;
      const children: Array<View.Content<Msg>> =
        lineToks.length > 0
          ? lineToks.map((tok, ti) => {
              const tokStart = col;
              const tokEnd = tokStart + tok.text.length;
              col = tokEnd;
              const hasMatch =
                lineMatches !== null &&
                lineMatches.some((m) => m.colStart < tokEnd && m.colEnd > tokStart);
              const hasCursor =
                lineCursors !== null &&
                (lineCursors.selections.some((s) => s.colStart < tokEnd && s.colEnd > tokStart) ||
                  lineCursors.carets.some((c) => c >= tokStart && c < tokEnd));
              if (hasMatch || hasCursor) {
                const pieces = renderTextWithOverlays(
                  h,
                  tok.text,
                  tokStart,
                  lineMatches,
                  lineCursors,
                  `t:${li}:${ti}`,
                );
                return tok.kind === "plain"
                  ? h.span.key(`t:${li}:${ti}`).children(...pieces)
                  : h.span.key(`t:${li}:${ti}`).class(`tok-${tok.kind}`).children(...pieces);
              }
              if (tok.kind === "plain") return h.text(tok.text);
              if (tok.kind === "anchor" && tok.text.startsWith("@")) {
                const parsedAnchor = parseRef(tok.text.slice(1));
                if (parsedAnchor) {
                  return renderRefLink(
                    h,
                    `t:${li}:${ti}`,
                    parsedAnchor.canonical,
                    tok.text,
                    "tok-anchor tok-anchor-link",
                    { altClickOffset: curLineStart + tokEnd, hoverPreview: true },
                  );
                }
              }
              if (tok.kind === "ref") {
                const parsedRef = parseRef(tok.text);
                if (parsedRef) {
                  return renderRefLink(
                    h,
                    `t:${li}:${ti}`,
                    parsedRef.canonical,
                    tok.text,
                    "tok-ref tok-ref-link",
                    { altClickOffset: curLineStart + tokEnd, hoverPreview: true },
                  );
                }
              }
              if (tok.kind === "string" && (tok.text.includes("[[") || tok.text.includes("@"))) {
                return h.span
                  .key(`t:${li}:${ti}`)
                  .class("tok-string")
                  .children(...renderScriptStringToken(h, tok.text, `ts:${li}:${ti}`));
              }
              return h.span.key(`t:${li}:${ti}`).class(`tok-${tok.kind}`).children(tok.text);
            })
          : [h.text("")];
      if (lineCursors && lineCursors.carets.includes(col)) {
        children.push(
          h.span
            .key(`ln:${li}:eol`)
            .class("code-mc-caret")
            .attr("aria-hidden", "true"),
        );
      }
      lineOffset += col + 1;
      const row = h.span
        .key(`ln:${li}`)
        .class(
          "code-line",
          guideLines !== null && guideLines.has(lineNum) && "has-guide",
          lineCursors !== null && "has-mc-line",
        )
        .attr("data-line", String(lineNum))
        .children(...children);
      return [row, h.text("\n")];
    }),
  );
}

function renderRawFindWidget(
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
        .attr("title", model.findReplaceExpanded ? "Hide replace" : "Toggle replace (⌘⌥F)")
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
              .attr("title", "Select all matches as cursors (⌥Enter)")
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
                  .attr("title", "Replace all matches across full script (⌘Enter)")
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

function renderMultiCursorBar(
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
            .children("→ Ref"),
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
  const tokenLines = getCachedScriptTokens(activeEditorText, tools);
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
    isItems.length > 0
      ? (() => {
          const cur = Math.max(0, Math.min(model.editorCursor, activeEditorText.length));
          const lineStart = cur > 0 ? activeEditorText.lastIndexOf("\n", cur - 1) + 1 : 0;
          const first = isItems[0];
          const anchorIdx =
            first && first.replaceStart >= lineStart && first.replaceStart <= cur
              ? first.replaceStart
              : cur;
          return measureEditorCaretAnchor(activeEditorText, anchorIdx, isItems.length);
        })()
      : null;

  const findResult =
    model.findOpen && model.findQuery.length > 0
      ? findAllMatches(activeEditorText, findOptionsFromModel(model))
      : null;
  const findCount = findResult?.matches.length ?? 0;
  const findActiveIdx =
    findCount > 0 ? (((model.findActiveIndex % findCount) + findCount) % findCount) : 0;
  const lineMatchesByLine =
    findResult && findResult.matches.length > 0
      ? buildLineMatchMap(activeEditorText, findResult.matches, findActiveIdx)
      : null;
  const hasMultiCursor = model.editorCursors.length > 1;
  const lineCursorsByLine = hasMultiCursor
    ? buildLineCursorMap(activeEditorText, model.editorCursors)
    : null;
  const hasTopBar = model.findOpen || hasMultiCursor;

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
    hasMultiCursor ? renderMultiCursorBar(h, model, activeEditorText) : null,
    h.div.class("code-editor-wrap").children(
      h.div
        .class("code-scroll")
        .on("scroll", () => (model.rawRefHover !== null ? Msg.SetRawRefHover({ hover: null }) : undefined))
        .children(
        h.div.ref(RawTopRef).class("raw-top-anchor"),
        h.div.class("code-stage", hasMultiCursor && "has-multi-cursor").children(
          lineMatchesByLine || lineCursorsByLine
            ? renderCodeHighlightLayer(h, tokenLines, guideKey, lineMatchesByLine, lineCursorsByLine)
            : h.lazy(renderCodeHighlightLayer, tokenLines, guideKey),
          h.textarea
            .ref(ScriptEditorRef)
            .class("code-raw-layer")
            .attr("spellcheck", "false")
            .attr("autocomplete", "off")
            .attr("autocorrect", "off")
            .attr("autocapitalize", "off")
            .attr("enterkeyhint", "enter")
            .attr(
              "placeholder",
              model.scriptScope === "chapter"
                ? `No annotations in ${humanRefLabel(model.currentChapter)} yet — type @${model.currentChapter}.1 or press Ctrl+Space`
                : model.scriptScope === "book"
                  ? `No annotations in ${currentBookName(model.currentChapter)} yet — type @${currentBookCode(model.currentChapter)} or press Ctrl+Space`
                  : undefined,
            )
            .value(activeEditorText)
            .on("input", ({ value, selectionStart }) =>
              Msg.EditorInput({ value, cursor: selectionStart ?? value.length }),
            )
            .on("focus", Msg.EditorFocusChanged({ focused: true }))
            .on("blur", Msg.EditorFocusChanged({ focused: false }))
            .on("mousedown", ({ alt, meta, ctrl, button }) => {
              if (alt && !meta && !ctrl && button === 0) {
                captureAltClickPrevSelection();
              }
              return undefined;
            })
            .on("click", ({ alt, meta, ctrl, shift, button }) => {
              if (button !== 0) return undefined;
              const live = readRawEditorSelection();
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
              ({ key, shift, ctrl, alt, meta, composing, repeat, selectionStart, selectionEnd }) => {
                if (composing) return undefined;
                const mod = meta || ctrl;
                const s0 = selectionStart ?? model.editorCursor;
                const s1 = selectionEnd ?? s0;
                const low = key.toLowerCase();

                // VS Code multi-cursor spawning shortcuts
                if (mod && !alt && !shift && low === "d") {
                  return Msg.MultiCursorAddNext({ selStart: s0, selEnd: s1 });
                }
                if (mod && shift && !alt && low === "l") {
                  return Msg.MultiCursorSelectAll({ selStart: s0, selEnd: s1 });
                }
                if (alt && mod && !shift && (key === "ArrowUp" || key === "ArrowDown")) {
                  return Msg.MultiCursorAddVertical({
                    direction: key === "ArrowUp" ? -1 : 1,
                    offset: s1,
                  });
                }
                if (alt && shift && !mod && low === "i") {
                  return Msg.MultiCursorSplitLines({ selStart: s0, selEnd: s1 });
                }

                // Simultaneous multi-cursor editing when 2+ cursors are active
                if (model.editorCursors.length > 1) {
                  if (key === "Escape") return Msg.ClearMultiCursors({});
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
                  if (key === "Tab") return Msg.MultiCursorIndent({ outdent: shift });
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
                  if (mod && !alt && !shift && low === "c") {
                    return Msg.MultiCursorCopy({ cut: false });
                  }
                  if (mod && !alt && !shift && low === "x") {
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
                  if (key === "ArrowDown") return Msg.EditorCompleteMove({ delta: 1 });
                  if (key === "ArrowUp") return Msg.EditorCompleteMove({ delta: -1 });
                  if (key === "Tab" || (key === "Enter" && !shift)) {
                    return Msg.EditorCompleteAccept({ index: activeIsIndex });
                  }
                  if (key === "Escape") return Msg.EditorCompleteClose();
                } else if (key === "Escape") {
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
                      .children(icon(h, I.sparkles, 12), `Fix all (${fixableCount})`)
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

function renderRawRefHoverPopover(h: Html.H<Msg>, model: Model) {
  const hover = model.rawRefHover;
  if (!hover || model.viewMode !== "raw" || model.editorCursors.length > 1) return null;
  const preview = resolveRawRefPreview(hover.ref, model.translation);
  if (!preview) return null;

  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;
  const popW = Math.min(376, Math.max(240, winW - 24));
  const left = Math.round(Math.max(12, Math.min(hover.x - 16, winW - popW - 12)));
  const flipUp = winH - hover.y < 220 && hover.y > winH - hover.y;
  const posStyle = flipUp
    ? `left:${left}px;bottom:${Math.round(Math.max(12, winH - hover.y + 14))}px;width:${popW}px`
    : `left:${left}px;top:${Math.round(Math.max(12, hover.y + 16))}px;width:${popW}px`;

  return h.aside
    .class("raw-ref-hover-card")
    .attr("role", "tooltip")
    .attr("style", posStyle)
    .children(
      h.div.class("raw-ref-hover-head").children(
        h.span.class("raw-ref-hover-ref").children(preview.label),
        h.span.class("raw-ref-hover-tr").children(preview.translation),
      ),
      h.div.class("raw-ref-hover-body").children(
        ...(preview.verses.length > 0
          ? preview.verses.map((v) =>
              h.span.key(`rhv:${v.ref}`).children(
                h.sup.class("raw-ref-hover-vnum").children(String(v.verse)),
                `${v.text} `,
              ),
            )
          : [h.span.class("raw-ref-hover-muted").children(preview.loading ? `Loading ${preview.label}…` : "Text unavailable")]),
        preview.verses.length > 0 && preview.remaining > 0
          ? h.div.class("raw-ref-hover-more").children(`+ ${preview.remaining} more verse${preview.remaining === 1 ? "" : "s"}`)
          : null,
      ),
    );
}

export function renderRawWorkspace(
  h: Html.H<Msg>,
  model: Model,
  tools: StudyTools | null,
  state: ScriptDrawerState,
) {
  if (model.viewMode !== "raw") return null;
  return h.main
    .class("raw-main")
    .attr("aria-label", "Raw .leaf source")
    .children(
      h.div.class("raw-editor-host").children(renderRawEditorBody(h, model, tools, state)),
      renderRawRefHoverPopover(h, model),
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
  const hasImportOverlay = Boolean(model.pasteImportOpen || model.importError || model.pendingImport);
  const isDrilledIn = model.scriptTab !== "source" || hasImportOverlay;
  const isWide =
    model.scriptTab === "history" ||
    model.scriptTab === "ir" ||
    model.scriptTab === "spec" ||
    hasImportOverlay;

  const drillTitle = hasImportOverlay
    ? "Import"
    : model.scriptTab === "export"
      ? "Export"
      : model.scriptTab === "history"
        ? "Sync & History"
        : model.scriptTab === "ir"
          ? "JSON"
          : "Agent Skill";

  const backMsg = model.pasteImportOpen
    ? Msg.ClosePasteImport()
    : model.pendingImport
      ? Msg.CancelImport()
      : model.importError
        ? Msg.DismissImportError()
        : Msg.SetScriptTab({ tab: "source" });

  const syncSummary = model.accountUserId
    ? model.accountStatus === "connected"
      ? historyCount > 0 ? `Live · ${historyCount}` : "Live"
      : "Syncing"
    : model.obsFolderName
      ? `Folder · ${historyCount}`
      : `${historyCount}`;
  const isSyncLive = Boolean(model.accountUserId && model.accountStatus === "connected");

  return h.div
    .class("popover-card slip-popover", isWide && "is-wide")
    .attr("role", "dialog")
    .attr("aria-label", isDrilledIn ? drillTitle : "Study controls")
    .children(
      isDrilledIn
        ? h.div.class("slip-head").children(
            h.button
              .class("nav-back-btn")
              .attr("type", "button")
              .on("click", backMsg)
              .children(icon(h, I.arrowLeft, 13), "Back"),
            h.span.class("slip-head-title").children(drillTitle),
            h.button
              .class("nav-ico-btn controls-close-btn")
              .attr("type", "button")
              .attr("aria-label", "Close study controls")
              .on("click", Msg.ClosePanels())
              .children(icon(h, I.close, 15)),
          )
        : null,

      model.pasteImportOpen
        ? h.div.class("import-bar paste-import-bar").children(
            h.div.class("import-bar-head").children(
              h.span.class("import-bar-title").children("Paste study text"),
              h.span.class("import-bar-meta").children("Auto-detects text, Markdown, HTML, CSV, JSON & .leaf"),
            ),
            h.textarea
              .class("paste-import-input")
              .attr("rows", "5")
              .attr("aria-label", "Paste highlights or notes to import")
              .attr(
                "placeholder",
                "Paste highlights or notes from YouVersion, Bible Gateway, ESV.org, Accordance, Logos, or Markdown…",
              )
              .value(model.pasteImportDraft)
              .on("input", ({ value }) => Msg.PasteImportInput({ value })),
            h.div.class("import-bar-controls").children(
              h.button
                .class("drop-pill is-active")
                .attr("type", "button")
                .on("click", Msg.SubmitPasteImport())
                .children("Preview import"),
              h.button
                .class("drop-pill")
                .attr("type", "button")
                .on("click", Msg.ImportLeaf())
                .children("Choose file…"),
              h.button
                .class("drop-pill")
                .attr("type", "button")
                .on("click", Msg.ClosePasteImport())
                .children("Cancel"),
            ),
          )
        : null,

      model.importError
        ? h.div.class("import-error-bar").attr("role", "alert").children(
            h.div.class("import-bar-head").children(
              h.span.class("import-error-title").children(
                icon(h, I.info, 14),
                h.span.children("Import could not be parsed"),
              ),
              h.span.class("import-fmt-pill is-err").children(model.importError.format),
            ),
            h.div.class("import-error-msg").children(model.importError.error),
            h.div.class("import-error-hint").children(model.importError.hint),
            (() => {
              const extraWarnings = model.importError.warnings.filter(
                (w) => !model.importError!.error.includes(w),
              );
              return extraWarnings.length > 0
                ? h.div.class("import-error-warns").children(
                    ...extraWarnings.map((w, i) =>
                      h.div.key(`iew:${i}`).class("import-error-warn-line").children(w),
                    ),
                  )
                : null;
            })(),
            h.div.class("import-error-formats").children(
              "Supported: .leaf · route.bible (.leaf, .jsonl) · Obsidian/Markdown (.md) · HTML (.html) · Olive Tree/Readwise CSV · YouVersion · Logos · TSK · JSON",
            ),
            h.div.class("import-bar-controls").children(
              h.button
                .class("drop-pill is-active")
                .attr("type", "button")
                .on("click", Msg.ImportLeaf())
                .children("Try another file"),
              h.button
                .class("drop-pill")
                .attr("type", "button")
                .on("click", Msg.OpenPasteImport())
                .children("Paste text"),
              h.button
                .class("drop-pill")
                .attr("type", "button")
                .on("click", Msg.DismissImportError())
                .children("Dismiss"),
            ),
          )
        : null,

      model.pendingImport
        ? (() => {
            const p = model.pendingImport;
            const activeTags = parseImportTags(p.tag);
            const formatTag =
              p.format !== "leaf" ? (tools?.normalizeTag ?? fallbackNormalizeTag)(p.format) : null;
            const fileTag = tools
              ? tools.tagFromFilename(p.filename)
              : fallbackNormalizeTag(p.filename.replace(/\.[^.]+$/, ""));
            const suggestedTags: Array<{ label: string; value: string; title: string }> = [
              { label: "No tag", value: "", title: "Omit import tag completely" },
            ];
            const seen = new Set<string>();
            const pushChoice = (tag: string | null, title: string) => {
              if (!tag || seen.has(tag)) return;
              seen.add(tag);
              suggestedTags.push({ label: tag, value: tag, title });
            };
            pushChoice(formatTag, `Tag with source format (${formatTag})`);
            pushChoice(fileTag, `Tag from filename (${fileTag})`);
            for (const { tag } of allTags.slice(0, 4)) {
              pushChoice(tag, `Tag with existing study tag (${tag})`);
            }
            return h.div.class("import-bar").children(
              h.div.class("import-bar-head").children(
                h.span.class("import-bar-title").children(
                  `${p.filename} `,
                  h.span.class("import-fmt-pill").children(p.format),
                ),
                h.span.class("import-bar-meta").children(p.summary),
              ),
              h.div.class("import-tag-section").children(
                h.div
                  .class("import-tag-presets")
                  .attr("role", "group")
                  .attr("aria-label", "Import tag options")
                  .children(
                    h.span.class("import-tag-lbl").children("Tag"),
                    ...suggestedTags.map((opt) => {
                      const isSelected =
                        opt.value === ""
                          ? activeTags.length === 0
                          : activeTags.length === 1 && activeTags[0] === opt.value;
                      return h.button
                        .key(`itp:${opt.label}`)
                        .class("import-tag-chip", isSelected && "is-active")
                        .attr("type", "button")
                        .attr("title", opt.title)
                        .on("click", Msg.SetImportTag({ tag: opt.value }))
                        .children(opt.label);
                    }),
                  ),
                h.input
                  .class("import-tag-input")
                  .attr("type", "text")
                  .attr("aria-label", "Import tag (leave blank to omit)")
                  .attr("placeholder", "No tag — or type #custom-tag to rename/add")
                  .value(p.tag)
                  .on("input", ({ value }) => Msg.SetImportTag({ tag: value })),
              ),
              h.div.class("import-bar-controls").children(
                h.button
                  .class("drop-pill is-active")
                  .attr("type", "button")
                  .attr(
                    "title",
                    activeTags.length > 0
                      ? `Merge into your .leaf file tagged ${activeTags.join(" ")}`
                      : "Merge into your .leaf file without adding a tag",
                  )
                  .on("click", Msg.CommitImportMerge())
                  .children("Merge into file"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .attr("title", "Keep separate as a toggleable overlay layer")
                  .on("click", Msg.CommitImportLayer())
                  .children("Mount layer"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.CommitImportReplace())
                  .children("Replace"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.CancelImport())
                  .children("Cancel"),
              ),
            );
          })()
        : null,

      !hasImportOverlay && model.layers.length > 0 && model.scriptTab === "source"
        ? h.div.class("layers-bar").children(
            h.span.class("layers-label").children("Layers"),
            ...model.layers.map((layer) =>
              h.span.key(layer.id).class("layer-chip", layer.enabled && "is-active").children(
                h.button
                  .class("layer-toggle")
                  .attr("type", "button")
                  .attr("title", layer.enabled ? "Click to hide layer" : "Click to show layer")
                  .on("click", Msg.ToggleLayer({ id: layer.id }))
                  .children(layer.name),
                h.button
                  .class("layer-act")
                  .attr("type", "button")
                  .attr("aria-label", `Merge layer ${layer.name} into study file`)
                  .attr("title", "Merge this layer into your single .leaf file (tagged by filename)")
                  .on("click", Msg.FoldLayerIntoPrimary({ id: layer.id }))
                  .children(icon(h, I.gitMerge, 12)),
                h.button
                  .class("layer-act")
                  .attr("type", "button")
                  .attr("aria-label", `Remove layer ${layer.name}`)
                  .attr("title", `Remove layer ${layer.name}`)
                  .on("click", Msg.RemoveLayer({ id: layer.id }))
                  .children(icon(h, I.close, 11)),
              ),
            ),
          )
        : null,

      hasImportOverlay
        ? null
        : model.scriptTab === "source"
          ? h.div.class("slip-list").children(
              h.button
                .class("slip-row slip-row-btn")
                .attr("type", "button")
                .on("click", Msg.SetScriptTab({ tab: "history" }))
                .children(
                  h.span.class("slip-left").children(icon(h, I.refresh, 14), "Sync & History"),
                  h.span.class("slip-right").children(
                    h.span
                      .class("slip-status", isSyncLive && "is-live")
                      .children(
                        isSyncLive ? h.span.class("slip-live-dot").attr("aria-hidden", "true") : null,
                        syncSummary,
                      ),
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
              h.div.class("slip-row").children(
                h.span.class("slip-left").children(icon(h, I.upload, 14), "Import"),
                h.span.class("slip-inline-group").children(
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Import .leaf, route.bible, Logos, YouVersion, Obsidian, CSV, HTML, TSK, or JSON")
                    .on("click", Msg.ImportLeaf())
                    .children("File"),
                  h.span.class("slip-dot").attr("aria-hidden", "true").children("·"),
                  h.button
                    .class("slip-inline-btn")
                    .attr("type", "button")
                    .attr("title", "Paste study text from clipboard")
                    .on("click", Msg.OpenPasteImport())
                    .children("Paste"),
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
                  h.span.class("slip-dot").attr("aria-hidden", "true").children("·"),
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
                  h.span.class("slip-dot").attr("aria-hidden", "true").children("·"),
                  h.a.class("slip-inline-btn").attr("href", "/docs").children("Docs"),
                  h.span.class("slip-dot").attr("aria-hidden", "true").children("·"),
                  h.a.class("slip-inline-btn").attr("href", "/graph").children("Graph"),
                ),
              ),
            )
          : model.scriptTab === "export"
            ? h.div.class("slip-list").children(
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportLeaf())
                  .children(
                    h.span.class("slip-left").children("Interleaf study"),
                    h.span.class("slip-mono-tag").children(".leaf"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportHtml())
                  .children(
                    h.span.class("slip-left").children("Printable HTML"),
                    h.span.class("slip-mono-tag").children(".html"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportMarkdown({ wikilinks: false }))
                  .children(
                    h.span.class("slip-left").children("Markdown"),
                    h.span.class("slip-mono-tag").children(".md"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportMarkdown({ wikilinks: true }))
                  .children(
                    h.span.class("slip-left").children("Obsidian Markdown"),
                    h.span.class("slip-mono-tag").children("[[md]]"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportCsv())
                  .children(
                    h.span.class("slip-left").children("Spreadsheet CSV"),
                    h.span.class("slip-mono-tag").children(".csv"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportJson())
                  .children(
                    h.span.class("slip-left").children("Structured JSON"),
                    h.span.class("slip-mono-tag").children(".json"),
                  ),
                h.button
                  .class("slip-row slip-row-btn")
                  .attr("type", "button")
                  .on("click", Msg.ExportGitRepo())
                  .children(
                    h.span.class("slip-left").children("Git repository"),
                    h.span.class("slip-mono-tag").children(".bundle"),
                  ),
              )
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
                    return h.div.class("drawer-panel-col").children(
                      h.div.class("drawer-caption").children(
                        "Structured JSON parsed from your .leaf file — the canonical data contract consumed by apps, iOS, and MCP.",
                      ),
                      h.pre.class("script-pre json-pre").children(
                        ...jToks.map((tok, i) =>
                          tok.kind === "plain"
                            ? h.text(tok.text)
                            : h.span.key(`jt:${i}`).class(`jtok-${tok.kind}`).children(tok.text),
                        ),
                      ),
                    );
                  })()
                : h.div.class("drawer-panel-col").children(
                    h.div.class("skill-install-box").children(
                      h.div.class("skill-install-head").children(
                        h.span.class("skill-install-title").children("Install globally into ~/.agents/skills/interleaf"),
                        h.div.class("skill-install-btns").children(
                          h.a
                            .class("drop-pill")
                            .attr("href", "/docs")
                            .attr("style", "text-decoration:none")
                            .children("Docs", icon(h, I.arrowUpRight, 12)),
                          h.button
                            .class("drop-pill", model.copiedItem === "curl" && "is-active")
                            .attr("type", "button")
                            .attr("title", "Copy curl install command")
                            .on("click", Msg.CopySkillCurl())
                            .children(icon(h, model.copiedItem === "curl" ? I.check : I.copy, 12), "curl"),
                          h.button
                            .class("drop-pill", model.copiedItem === "skill" && "is-active")
                            .attr("type", "button")
                            .attr("title", "Copy SKILL.md")
                            .on("click", Msg.CopySkillMd())
                            .children(icon(h, model.copiedItem === "skill" ? I.check : I.copy, 12), "SKILL.md"),
                        ),
                      ),
                      h.pre.class("skill-curl-pre").children(SKILL_INSTALL_CURL),
                    ),
                    h.pre
                      .class("script-pre skill-md-pre")
                      .children(...renderTextWithAtRefs(h, model.skillMd ?? "Loading SKILL.md…", "skill")),
                  ),
    );
}
