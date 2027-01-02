import { Command } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  CaptureSelectedPhrase,
  CopyToClipboard,
  LoadFullBsb,
  LoadSearchPack,
  LoadStudyTools,
  ScrollActiveIntelliSenseItem,
  ScrollRawToLine,
} from "../storage";
import { formatActorDisplay } from "../core/actor-display";
import { commitSpreadDragOnPointerUp } from "./script-drawer";
import { tokenizeScript } from "../core/highlight";
import { ClearEngraveDeckCache } from "../engrave/commands";
import {
  BOOK_BY_CODE,
  expandRefToVerses,
  extractProseRefs,
  humanRefLabel,
  parseRef,
  refInScope,
  routeBibleUrl,
  type VerseEntry,
} from "../core/bible";
import {
  demoStudyProvider,
  isBookStrongsLoaded,
  isChapterHydrated,
  isFullBsbLoaded,
  isSearchPackLoaded,
  STRONGS_BY_CODE,
  VERSE_BY_REF,
} from "../demo-provider";
import {
  applyGuiMarkToSource,
  applyGuiPhraseMarkToSource,
  applyGuiReadToSource,
  applyRuleToSource,
  chainsContainingVerse,
  extractRefScript,
  type MarkArtifact,
  type MarkStyle,
  type NoteArtifact,
  type ReadArtifact,
  parseDocument,
  passageTouchHistory,
  sendArtifactToLeaf,
  setGuiXrefDirectionInSource,
  spliceRefScript,
  todayIsoDate,
  updateNoteLinesInSource,
  type XrefArtifact,
  type XrefDirection,
} from "../core/parser";
import { PRIMARY_LEAF_ID } from "../core/leaf-merge";
import { matchStrongsForPhrase } from "../core/query";
import { describeQuickRule, isUnverifiedAi } from "../core/omnibox-clauses";
import { formatShortcutCombo, resolveShortcutCombo } from "../core/shortcuts";
import { completeLeaf, isWasmReady } from "../core/wasm-bridge";
import type { CompletionResult, StudyTools } from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  activeSelection,
  type AppCmd,
  type AppHandlerMap,
  blamePill,
  type DerivedWorkspace,
  getDerivedWorkspace,
  I,
  icon,
  InlineInputRef,
  INTELLISENSE_MAX_ITEMS,
  isEditableSourceFile,
  loadBooksForChapters,
  type Model,
  Msg,
  type ViewMode,
  PassageRawEditorRef,
  persistCmd,
  persistSourceCmds,
  renderIntelliSensePopover,
  sendTargetSpaces,
  SWATCHES,
} from "./def";
import {
  activeSavedView,
  commitSourceChange,
  enabledEditableSpaces,
  extractPassageRawSlice,
  extractScopedScript,
  getActiveEditorText,
  lineStartOffset,
  nextCanonicalCursor,
  patchForTargetSource,
  resolveArtifactEditTarget,
  resolveChapterSliceLineMap,
  resolveGuiWriteTarget,
  resolveRawEditTarget,
} from "./script-scope";
import { formatNoteVerseBadge, renderNoteRichLines } from "./reader-inline";

export interface LinkedPairNote {
  readonly note: NoteArtifact;
  readonly direction: "anchor" | "target";
}

function refsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (refInScope(a, b) || refInScope(b, a)) return true;
  const va = expandRefToVerses(a);
  if (va.length === 0) return false;
  const vb = expandRefToVerses(b);
  if (vb.length === 0) return false;
  const setA = new Set(va);
  return vb.some((v) => setA.has(v));
}

function inspectPassageRawDraft(
  draft: string,
  base: string,
  canonicalRef: string,
  isChapterOrBook: boolean,
): {
  readonly diagnostic: {
    readonly line: number;
    readonly severity: "error" | "warning";
    readonly message: string;
  } | null;
  readonly refNotice: string | null;
} {
  const trimmed = draft.trim();
  if (trimmed.length === 0) {
    return {
      diagnostic: null,
      refNotice: base.trim().length > 0 ? "Removes block on save" : null,
    };
  }
  const parsed = parseDocument(`by human:preview\n\n${draft}`);
  const firstDiag =
    parsed.diagnostics.find((d) => d.severity === "error") ??
    parsed.diagnostics.find((d) => d.severity === "warning") ??
    null;
  const diagnostic = firstDiag
    ? {
        line: Math.max(1, firstDiag.line - 2),
        severity: firstDiag.severity,
        message: firstDiag.message,
      }
    : null;
  if (diagnostic?.severity === "error") {
    return { diagnostic, refNotice: null };
  }
  const refs = new Set<string>();
  for (const a of parsed.artifacts) {
    if (a.kind === "xref") refs.add(a.from);
    else if ("ref" in a && typeof a.ref === "string") refs.add(a.ref);
  }
  if (refs.size > 0) {
    const coversTarget = [...refs].some((r) =>
      isChapterOrBook ? r === canonicalRef : refsOverlap(r, canonicalRef),
    );
    if (!coversTarget) {
      const targetRefs = [...refs];
      const refNotice =
        targetRefs.length === 1
          ? `Moves block to ${humanRefLabel(targetRefs[0])}`
          : `Moves outside ${humanRefLabel(canonicalRef)}`;
      return { diagnostic, refNotice };
    }
  }
  return { diagnostic, refNotice: null };
}

const resetPassageRawPatch = {
  passageRawOpen: false,
  passageRawDraft: "",
  passageRawBase: "",
  passageRawCopied: false,
  passageRawSaved: false,
};

export function xrefLinkNotePrefill(targetRef: string): string {
  return `[[${targetRef}]] `;
}

export function summarizeNoteSnippet(text: string): string {
  const firstLine =
    text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim().replace(/^-{1,3}\s+/, ""))
      .find((l) => l.length > 0) ?? "";
  return firstLine
    .replace(/\[\[([A-Z0-9]{3}(?:\.\d+(?:\.\d+(?:-\d+)?)?)?)\]\]/g, (_, ref: string) =>
      humanRefLabel(ref),
    )
    .replace(/\s+/g, " ")
    .trim();
}

export function collectLinkedNotesForPair(
  allNotes: readonly NoteArtifact[],
  anchorRef: string,
  targetRef: string,
): readonly LinkedPairNote[] {
  const out: LinkedPairNote[] = [];
  const seen = new Set<string>();
  for (const n of allNotes) {
    if (n.inlineRefs.length === 0) continue;
    if (refsOverlap(n.ref, anchorRef) && n.inlineRefs.some((ir) => refsOverlap(ir, targetRef))) {
      if (!seen.has(n.id)) {
        seen.add(n.id);
        out.push({ note: n, direction: "anchor" });
      }
      continue;
    }
    if (refsOverlap(n.ref, targetRef) && n.inlineRefs.some((ir) => refsOverlap(ir, anchorRef))) {
      if (!seen.has(n.id)) {
        seen.add(n.id);
        out.push({ note: n, direction: "target" });
      }
    }
  }
  return out;
}

function shortTouchDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!y || !m || !d || m < 1 || m > 12) return iso;
  return `${months[m - 1]} ${d}, ${y}`;
}

function summarizeTouchDates(
  touches: readonly { readonly date: string; readonly kind: string; readonly plan?: string | null }[],
): readonly { readonly date: string; readonly label: string; readonly summary: string }[] {
  const byDate = new Map<string, string[]>();
  for (const t of touches) {
    const list = byDate.get(t.date) ?? [];
    const tag = t.plan ? `read (${t.plan})` : t.kind;
    if (!list.includes(tag)) list.push(tag);
    byDate.set(t.date, list);
  }
  return Array.from(byDate.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, kinds]) => ({
      date,
      label: shortTouchDate(date),
      summary: kinds.join(", "),
    }));
}

function computeInlineIntelliSense(
  model: Model,
  verseRef: string,
  value: string,
  cursor: number,
  manual: boolean,
  todayIso: string,
  tools: StudyTools | null,
): CompletionResult {
  const ws = getDerivedWorkspace(
    model.source,
    model.layers,
    model.translation,
    model.primaryEnabled,
    model.visibleChapters,
  );
  const me = activeHumanActor(model);
  if (tools) {
    return tools.completeInlineVerseRich(value, cursor, verseRef, model.translation, demoStudyProvider, {
      tags: ws.allTags,
      chains: ws.doc.chains.map((c) => c.name),
      plans: ws.allPlans,
      activeActor: me,
      todayIso,
      manual,
      source: model.source,
    });
  }
  if (!isWasmReady()) return { context: "none", label: "", items: [] };
  return completeLeaf({
    mode: "inline",
    text: value,
    cursor,
    manual,
    verseRef,
    currentChapter: model.currentChapter,
    todayIso,
    activeActor: me,
    source: model.source,
    provider: {
      activeTranslation: model.translation,
      tags: ws.allTags,
      chains: ws.doc.chains.map((c) => c.name),
      plans: ws.allPlans,
    },
  });
}

const STRONGS_PLACEHOLDER_SPAN_RE = /^v{2,}$/i;
const STRONGS_LEADING_CONJ_RE = /^(?:when|then|and|but|for|so|now|yet|that|also|even)\s+/i;
const STRONGS_BARE_PRONOUNS = new Set([
  "he", "him", "his", "she", "her", "hers", "it", "its",
  "they", "them", "their", "theirs", "who", "whom", "whose",
  "which", "that", "this", "these", "those", "one", "ones",
  "i", "me", "my", "we", "us", "our", "you", "your",
]);

function cleanStrongsAnchorPhrase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || STRONGS_PLACEHOLDER_SPAN_RE.test(trimmed)) return "";
  const stripped = trimmed.replace(STRONGS_LEADING_CONJ_RE, "").trim();
  return stripped.length >= 2 ? stripped : trimmed;
}

function formatDistinctStrongsPhrases(phrases: readonly string[]): string {
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const p of phrases) {
    const low = p.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    deduped.push(p);
  }
  const nonPronouns = deduped.filter((p) => !STRONGS_BARE_PRONOUNS.has(p.toLowerCase()));
  const chosen = nonPronouns.length > 0 ? nonPronouns : deduped;
  if (chosen.length === 0) return "";
  const first = chosen[0];
  if (chosen.length >= 2) {
    const joined = `${first} / ${chosen[1]}`;
    if (joined.length <= 26) return joined;
  }
  return first.length > 26 ? `${first.slice(0, 25)}…` : first;
}

export function strongsAnchorWordForSelection(
  code: string,
  verseRefs: readonly string[],
  translation: "BSB" | "KJV",
): string | null {
  const matchedInText: string[] = [];
  const anyAligned: string[] = [];
  for (const vr of verseRefs) {
    const lowerVerse = (VERSE_BY_REF.get(vr)?.text[translation] ?? "").toLowerCase();
    for (const [rawSpan, wCode] of demoStudyProvider.strongsWordsForVerse?.(vr) ?? []) {
      if (wCode !== code) continue;
      const cleaned = cleanStrongsAnchorPhrase(rawSpan);
      if (!cleaned) continue;
      anyAligned.push(cleaned);
      if (lowerVerse.includes(cleaned.toLowerCase())) {
        matchedInText.push(cleaned);
      }
    }
  }
  if (matchedInText.length > 0) return formatDistinctStrongsPhrases(matchedInText);

  const entry = STRONGS_BY_CODE.get(code);
  if (entry?.gloss) {
    const combinedLower = verseRefs
      .map((vr) => VERSE_BY_REF.get(vr)?.text[translation] ?? "")
      .join(" ")
      .toLowerCase();
    for (const part of entry.gloss.split(/[,;]/)) {
      const g = part.trim();
      if (g.length < 2) continue;
      const escaped = g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(combinedLower)) {
        return g.length > 26 ? `${g.slice(0, 25)}…` : g;
      }
    }
  }

  if (anyAligned.length > 0) return formatDistinctStrongsPhrases(anyAligned);

  if (entry?.gloss) {
    const firstGloss = entry.gloss.split(/[,;]/)[0]?.trim() ?? "";
    if (firstGloss) return firstGloss.length > 26 ? `${firstGloss.slice(0, 25)}…` : firstGloss;
  }
  return null;
}

export type PassageMsgTag = "VersePointerDown" | "OpenVerseDock" | "SelectScopeRef" | "StartChapterNote" | "OpenStarterCompare" | "VersePointerEnter" | "DocumentPointerUp" | "CapturedPhrase" | "ClearPhrase" | "ClearSelection" | "ToggleTouchHistory" | "TogglePassageRaw" | "PassageRawInput" | "PassageRawTab" | "SavePassageRaw" | "ResetPassageRaw" | "CopyPassageRaw" | "OpenPassageInScript" | "ToggleStrongsExpand" | "StartEditNote" | "EditNoteInput" | "SaveEditNote" | "CancelEditNote" | "InlineInput" | "InlineOpenSlash" | "InlineCompleteTrigger" | "InlineCompleteMove" | "InlineCompleteAccept" | "InlineCompleteClose" | "SubmitInline" | "QuickMark" | "SetXrefPreviewDir" | "SaveXrefDirection" | "OpenXrefPreview" | "CloseXrefPreview" | "OpenQuickRule" | "SetQuickRuleScope" | "SetQuickRuleMode" | "CloseQuickRule" | "ApplyQuickRule" | "MarkReadToday" | "SendArtifactToLeaf" | "QuickAddChapterNote";

export const passageModalHandlers: AppHandlerMap<PassageMsgTag> = {
  VersePointerDown: ($, { ref, shift }) => {
    const step =
      shift && $.model.selAnchor
        ? $.evolve({
            selFocus: ref,
            isDragging: false,
            arrivalSpotlightVerses: [],
            selectedPhrase: null,
            editingNoteStart: null,
            ...resetPassageRawPatch,
            quickRule: null,
            xrefPreview: null,
            openPanel: "none",
          })
        : $.evolve({
            selAnchor: ref,
            selFocus: ref,
            isDragging: true,
            arrivalSpotlightVerses: [],
            selectedPhrase: null,
            editingNoteStart: null,
            ...resetPassageRawPatch,
            quickRule: null,
            xrefPreview: null,
            openPanel: "none",
            inlineDraft: "",
            inlineCursor: 0,
            inlineCompleteOpen: false,
          });
    return !getStudyTools()
      ? step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())))
      : step;
  },
  OpenVerseDock: ($, { ref }) => {
    const parsedRef = parseRef(ref);
    const expanded = parsedRef && parsedRef.verseStart !== null ? expandRefToVerses(ref) : [];
    const selAnchor = expanded.length > 0 ? expanded[0] : ref;
    const selFocus = expanded.length > 0 ? expanded[expanded.length - 1] : ref;
    const step = $.evolve({
      selAnchor,
      selFocus,
      isDragging: false,
      arrivalSpotlightVerses: [],
      selectedPhrase: null,
      editingNoteStart: null,
      ...resetPassageRawPatch,
      quickRule: null,
      xrefPreview: null,
      openPanel: "none",
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
    });
    return !getStudyTools()
      ? step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())))
      : step;
  },
  SelectScopeRef: ($, { ref }) => {
    if ($.model.arrivalSpotlightVerses.length > 0 && $.model.selAnchor === null) {
      return $.evolve({ arrivalSpotlightVerses: [] });
    }
    const cmds: AppCmd[] = [HtmlCommand.focus(InlineInputRef, () => Msg.Noop())];
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    return $.evolve({
      selAnchor: $.model.selAnchor === ref ? null : ref,
      selFocus: $.model.selAnchor === ref ? null : ref,
      isDragging: false,
      arrivalSpotlightVerses: [],
      selectedPhrase: null,
      editingNoteStart: null,
      ...resetPassageRawPatch,
      quickRule: null,
      xrefPreview: null,
      openPanel: "none",
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
    }).run(...cmds);
  },
  StartChapterNote: ($, { ref, prefill }) => {
    const caret = prefill.length;
    const parsedRef = parseRef(ref);
    const expanded = parsedRef && parsedRef.verseStart !== null ? expandRefToVerses(ref) : [];
    const selAnchor = expanded.length > 0 ? expanded[0] : ref;
    const selFocus = expanded.length > 0 ? expanded[expanded.length - 1] : ref;
    const cmds: AppCmd[] = [
      HtmlCommand.focus(InlineInputRef, () => Msg.Noop()),
      HtmlCommand.select(InlineInputRef, () => Msg.Noop(), { start: caret, end: caret }),
    ];
    if ($.model.engraveOpen) cmds.push(ClearEngraveDeckCache.make());
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    return $.evolve({
      selAnchor,
      selFocus,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      ...resetPassageRawPatch,
      quickRule: null,
      xrefPreview: null,
      openPanel: "none",
      engraveOpen: false,
      engraveRendering: false,
      engraveSlides: [],
      engraveError: null,
      engraveNotice: null,
      engraveLabelDropActive: false,
      shareModalOpen: false,
      inlineDraft: prefill,
      inlineCursor: caret,
      inlineCompleteOpen: false,
      inlineCompleteIndex: 0,
    }).run(...cmds);
  },
  OpenStarterCompare: ($, { chapterRef, anchorRef, targetRef, targetRole, prefill }) => {
    const step = $.evolve({
      selAnchor: chapterRef,
      selFocus: chapterRef,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      ...resetPassageRawPatch,
      quickRule: null,
      openPanel: "none",
      xrefPreview: { anchorRef, targetRef, targetRole, notePrefill: prefill },
    });
    const chapters: string[] = [];
    for (const ref of [anchorRef, targetRef]) {
      const p = parseRef(ref);
      if (p) chapters.push(`${p.book}.${p.chapter ?? 1}`);
    }
    const cmds = loadBooksForChapters(chapters, $.model.translation);
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  VersePointerEnter: ($, { ref }) => {
    if (!$.model.isDragging || !$.model.selAnchor) return $.model;
    const aChap = $.model.selAnchor.split(".").slice(0, 2).join(".");
    const rChap = ref.split(".").slice(0, 2).join(".");
    if (aChap !== rChap) return $.model;
    return $.evolve({ selFocus: ref, selectedPhrase: null });
  },
  DocumentPointerUp: ($) => {
    const hasSpreadDrag = $.model.pendingConvert?.dragIndex != null;
    if (!$.model.isDragging && !hasSpreadDrag) return $.model;
    if (hasSpreadDrag && !$.model.isDragging) {
      return commitSpreadDragOnPointerUp($);
    }
    const singleVerse = $.model.selAnchor !== null && $.model.selAnchor === $.model.selFocus;
    const step = $.evolve({ isDragging: false });
    return singleVerse
      ? step.run(CaptureSelectedPhrase.make().pipe(Command.map((phrase) => Msg.CapturedPhrase({ phrase }))))
      : step;
  },
  CapturedPhrase: ($, { phrase }) => {
    if (!phrase || !$.model.selAnchor || $.model.selAnchor !== $.model.selFocus) {
      return $.evolve({ selectedPhrase: null });
    }
    const verseText = VERSE_BY_REF.get($.model.selAnchor)?.text[$.model.translation] ?? "";
    const validSub = verseText.toLowerCase().includes(phrase.toLowerCase()) && phrase.length < verseText.length;
    return $.evolve({ selectedPhrase: validSub ? phrase : null });
  },
  ClearPhrase: ($) => $.evolve({ selectedPhrase: null, quickRule: null }),
  ClearSelection: ($) =>
    $.evolve({
      selAnchor: null,
      selFocus: null,
      isDragging: false,
      arrivalSpotlightVerses: [],
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteFile: null,
      editingNoteDraft: "",
      sentArtifactKeys: [],
      touchHistoryOpen: false,
      ...resetPassageRawPatch,
      strongsExpandedRef: null,
      quickRule: null,
      xrefPreview: null,
      inlineDraft: "",
      inlineCompleteOpen: false,
    }),
  ToggleTouchHistory: ($) => $.evolve({ touchHistoryOpen: !$.model.touchHistoryOpen }),
  TogglePassageRaw: ($) => {
    const nextOpen = !$.model.passageRawOpen;
    if (!nextOpen) {
      return $.evolve({
        passageRawOpen: false,
        passageRawCopied: false,
        passageRawSaved: false,
      });
    }
    const sel = activeSelection($.model);
    if (!sel) return $.model;
    const editTarget = resolveRawEditTarget($.model);
    const slice = extractPassageRawSlice($.model, sel.canonical);
    const isEmpty = slice.text.trim().length === 0;
    if (!editTarget && isEmpty) return $.model;
    const keepDirtyDraft =
      editTarget !== null &&
      $.model.passageRawDraft !== $.model.passageRawBase &&
      $.model.passageRawBase.length > 0;
    const initial = editTarget
      ? isEmpty
        ? `@${sel.canonical}\n  `
        : slice.text
      : slice.text;
    const nextBase = keepDirtyDraft ? $.model.passageRawBase : initial;
    const nextDraft = keepDirtyDraft ? $.model.passageRawDraft : initial;
    const step = $.evolve({
      passageRawOpen: true,
      passageRawBase: nextBase,
      passageRawDraft: nextDraft,
      passageRawCopied: false,
      passageRawSaved: false,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteFile: null,
      editingNoteDraft: "",
      quickRule: null,
      inlineCompleteOpen: false,
    });
    return editTarget
      ? step.run(
          HtmlCommand.focus(PassageRawEditorRef, () => Msg.Noop()),
          ...(isEmpty && !keepDirtyDraft
            ? [
                HtmlCommand.select(PassageRawEditorRef, () => Msg.Noop(), {
                  start: nextDraft.length,
                  end: nextDraft.length,
                }),
              ]
            : []),
        )
      : step;
  },
  PassageRawInput: ($, { value }) =>
    $.evolve({
      passageRawDraft: value,
      passageRawCopied: false,
      passageRawSaved: false,
    }),
  PassageRawTab: ($, { start, end, outdent }) => {
    const val = $.model.passageRawDraft;
    const s0 = Math.max(0, Math.min(start, val.length));
    const s1 = Math.max(s0, Math.min(end, val.length));
    let nextVal = val;
    let nextStart = s0;
    let nextEnd = s1;
    if (outdent) {
      const lineStart = val.lastIndexOf("\n", Math.max(0, s0 - 1)) + 1;
      const lineSlice = val.slice(lineStart);
      const rm = lineSlice.startsWith("  ") ? 2 : lineSlice.startsWith("\t") || lineSlice.startsWith(" ") ? 1 : 0;
      if (rm > 0) {
        nextVal = val.slice(0, lineStart) + val.slice(lineStart + rm);
        nextStart = Math.max(lineStart, s0 - rm);
        nextEnd = Math.max(nextStart, s1 - rm);
      }
    } else {
      nextVal = `${val.slice(0, s0)}  ${val.slice(s1)}`;
      nextStart = s0 + 2;
      nextEnd = nextStart;
    }
    return $.evolve({
      passageRawDraft: nextVal,
      passageRawCopied: false,
      passageRawSaved: false,
    }).run(
      HtmlCommand.focus(PassageRawEditorRef, () => Msg.Noop()),
      HtmlCommand.select(PassageRawEditorRef, () => Msg.Noop(), { start: nextStart, end: nextEnd }),
    );
  },
  ResetPassageRaw: ($) =>
    $.evolve({
      passageRawDraft: $.model.passageRawBase,
      passageRawCopied: false,
      passageRawSaved: false,
    }).run(HtmlCommand.focus(PassageRawEditorRef, () => Msg.Noop())),
  SavePassageRaw: ($) => {
    const sel = activeSelection($.model);
    const editTarget = resolveRawEditTarget($.model);
    if (!sel || !editTarget) return $.model;
    if ($.model.passageRawDraft === $.model.passageRawBase) return $.model;
    const nextSource = spliceRefScript(editTarget.source, sel.canonical, $.model.passageRawDraft);
    const freshSlice = extractRefScript(nextSource, sel.canonical).text;
    const stillInPassage = freshSlice.trim().length > 0;
    return commitSourceChange(
      $,
      {
        ...patchForTargetSource($.model, editTarget, nextSource),
        chapterEditorDraft: null,
        ...(stillInPassage
          ? {
              passageRawBase: freshSlice,
              passageRawDraft: freshSlice,
              passageRawSaved: true,
              passageRawCopied: false,
            }
          : resetPassageRawPatch),
      },
      { commitSummary: `Edit ${humanRefLabel(sel.canonical)} (.leaf)` },
    );
  },
  CopyPassageRaw: ($, { text }) =>
    $.evolve({ passageRawCopied: true }).run(CopyToClipboard.make({ text })),
  OpenPassageInScript: ($, { line }) => {
    const editTarget = resolveRawEditTarget($.model);
    let nextScope = $.model.scriptScope;
    let nextDraft = $.model.chapterEditorDraft;
    let targetLocalLine: number | null = null;
    let targetOffset = $.model.editorCursor;
    if (editTarget && line !== null) {
      const fullSource = editTarget.source;
      const targetFullLine = Math.max(1, Math.floor(line));
      targetLocalLine = targetFullLine;
      let targetText = fullSource;
      if ($.model.scriptScope !== "all") {
        const viewQuery = $.model.scriptScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
        const slice = extractScopedScript(
          fullSource,
          $.model.scriptScope,
          $.model.currentChapter,
          viewQuery,
          $.model.translation,
        );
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
      targetOffset = lineStartOffset(targetText, targetLocalLine);
    }
    const cmds: AppCmd[] = [];
    if (targetLocalLine !== null) {
      cmds.push(ScrollRawToLine.make({ line: targetLocalLine, smooth: true }));
    }
    if (!getStudyTools()) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    const step = $.evolve({
      selAnchor: null,
      selFocus: null,
      isDragging: false,
      arrivalSpotlightVerses: [],
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteFile: null,
      editingNoteDraft: "",
      sentArtifactKeys: [],
      touchHistoryOpen: false,
      ...resetPassageRawPatch,
      strongsExpandedRef: null,
      quickRule: null,
      xrefPreview: null,
      inlineDraft: "",
      inlineCompleteOpen: false,
      viewMode: ($.model.viewMode === "split" ? "split" : "raw") as ViewMode,
      splitCompactPane: "raw" as const,
      scriptTab: "source" as const,
      openPanel: "none" as const,
      pillHidden: false,
      scriptScope: nextScope,
      chapterEditorDraft: nextDraft,
      editorCursor: targetOffset,
      rawCanonicalCursor: nextCanonicalCursor($.model, targetOffset, {
        viewMode: $.model.viewMode === "split" ? "split" : "raw",
        scriptScope: nextScope,
      }),
      editorFocused: false,
      editorCompleteOpen: false,
    });
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  ToggleStrongsExpand: ($, { ref }) => {
    const nextRef = $.model.strongsExpandedRef === ref ? null : ref;
    const step = $.evolve({ strongsExpandedRef: nextRef });
    if (!nextRef || isFullBsbLoaded()) return step;
    const parsed = parseRef(nextRef);
    if (!parsed) return step;
    const isSeededRom8 =
      parsed.book === "ROM" &&
      parsed.chapter === 8 &&
      (parsed.endChapter === null || parsed.endChapter === 8);
    if (isSeededRom8 || isBookStrongsLoaded(parsed.book)) return step;
    return step.run(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
  },
  StartEditNote: ($, { startLine, endLine, text, sourceFile }) =>
    $.evolve({
      xrefPreview: null,
      ...resetPassageRawPatch,
      editingNoteStart: startLine,
      editingNoteEnd: endLine,
      editingNoteFile: sourceFile ?? null,
      editingNoteDraft: text,
    }),
  EditNoteInput: ($, { value }) => $.evolve({ editingNoteDraft: value }),
  SaveEditNote: ($) => {
    if ($.model.editingNoteStart === null || $.model.editingNoteEnd === null) return $.model;
    const target = resolveArtifactEditTarget($.model, $.model.editingNoteFile);
    if (!target) return $.model;
    const nextSource = updateNoteLinesInSource(
      target.source,
      $.model.editingNoteStart,
      $.model.editingNoteEnd,
      $.model.editingNoteDraft,
    );
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.kind === "primary" && !$.model.primaryEnabled,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteFile: null,
      editingNoteDraft: "",
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  CancelEditNote: ($) =>
    $.evolve({ editingNoteStart: null, editingNoteEnd: null, editingNoteFile: null, editingNoteDraft: "" }),
  InlineInput: ($, { value, cursor }) => {
    const sel = activeSelection($.model);
    const tools = getStudyTools();
    const todayIso = todayIsoDate();
    const res = sel
      ? computeInlineIntelliSense($.model, sel.canonical, value, cursor, false, todayIso, tools)
      : { context: "none", label: "", items: [] };
    const step = $.evolve({
      inlineDraft: value,
      inlineCursor: cursor,
      inlineCompleteOpen: (res.items.length > 0 || Boolean(res.searchQuery)) && value.trim().length > 0,
      inlineCompleteManual: false,
      inlineCompleteIndex: 0,
    });
    return res.searchQuery && !isSearchPackLoaded()
      ? step.run(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())))
      : step;
  },
  InlineOpenSlash: ($) =>
    $.evolve({
      inlineDraft: "/",
      inlineCursor: 1,
      inlineCompleteOpen: true,
      inlineCompleteManual: false,
      inlineCompleteIndex: 0,
    }).run(
      HtmlCommand.focus(InlineInputRef, () => Msg.Noop()),
      HtmlCommand.select(InlineInputRef, () => Msg.Noop(), { start: 1, end: 1 }),
    ),
  InlineCompleteTrigger: ($) => {
    const sel = activeSelection($.model);
    if (!sel) return $.model;
    const tools = getStudyTools();
    const todayIso = todayIsoDate();
    const res = computeInlineIntelliSense(
      $.model,
      sel.canonical,
      $.model.inlineDraft,
      $.model.inlineCursor,
      true,
      todayIso,
      tools,
    );
    const hasResults = res.items.length > 0 || Boolean(res.searchQuery);
    const step = $.evolve({
      inlineCompleteOpen: hasResults,
      inlineCompleteManual: hasResults,
      inlineCompleteIndex: 0,
    });
    return res.searchQuery && !isSearchPackLoaded()
      ? step.run(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())))
      : step;
  },
  InlineCompleteMove: ($, { delta }) => {
    const sel = activeSelection($.model);
    if (!sel) return $.model;
    const tools = getStudyTools();
    const todayIso = todayIsoDate();
    const { items } = computeInlineIntelliSense(
      $.model,
      sel.canonical,
      $.model.inlineDraft,
      $.model.inlineCursor,
      $.model.inlineCompleteManual,
      todayIso,
      tools,
    );
    const visibleCount = Math.min(items.length, INTELLISENSE_MAX_ITEMS);
    if (visibleCount === 0) return $.model;
    return $.evolve({
      inlineCompleteIndex: ($.model.inlineCompleteIndex + delta + visibleCount) % visibleCount,
    }).run(ScrollActiveIntelliSenseItem.make());
  },
  InlineCompleteAccept: ($, { index }) => {
    const sel = activeSelection($.model);
    if (!sel) return $.model;
    const tools = getStudyTools();
    const todayIso = todayIsoDate();
    const { items } = computeInlineIntelliSense(
      $.model,
      sel.canonical,
      $.model.inlineDraft,
      $.model.inlineCursor,
      $.model.inlineCompleteManual,
      todayIso,
      tools,
    );
    const picked = items[index] ?? items[0];
    if (!picked) {
      return $.evolve({ inlineCompleteOpen: false, inlineCompleteManual: false, inlineCompleteIndex: 0 });
    }
    const start = Math.max(0, Math.min(picked.replaceStart, $.model.inlineDraft.length));
    const end = Math.max(start, Math.min(picked.replaceEnd, $.model.inlineDraft.length));
    const nextVal = $.model.inlineDraft.slice(0, start) + picked.insertText + $.model.inlineDraft.slice(end);
    const nextCur = Math.max(0, Math.min(picked.caretOffset, nextVal.length));
    const { items: nextItems } = computeInlineIntelliSense(
      $.model,
      sel.canonical,
      nextVal,
      nextCur,
      false,
      todayIso,
      tools,
    );
    const keepOpen = picked.chain && nextItems.length > 0;
    return $.evolve({
      inlineDraft: nextVal,
      inlineCursor: nextCur,
      inlineCompleteOpen: keepOpen,
      inlineCompleteManual: false,
      inlineCompleteIndex: 0,
    }).run(
      HtmlCommand.focus(InlineInputRef, () => Msg.Noop()),
      HtmlCommand.select(InlineInputRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
    );
  },
  InlineCompleteClose: ($) =>
    $.evolve({ inlineCompleteOpen: false, inlineCompleteManual: false, inlineCompleteIndex: 0 }),
  SubmitInline: ($) => {
    const sel = activeSelection($.model);
    const draft = $.model.inlineDraft.trim();
    if (!sel || !draft) return $.model;
    const tools = getStudyTools();
    const me = activeHumanActor($.model);
    const target = resolveGuiWriteTarget($.model);
    const nextSource = tools
      ? tools.applyInlineInputToSource(target.source, sel.canonical, draft, me)
      : `${target.source.trimEnd()}\n\n@${sel.canonical}\n  note:\n${draft
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((l) => (l.trim() ? `    ${l}` : ""))
          .join("\n")}\n`;
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  QuickMark: ($, { style }) => {
    const sel = activeSelection($.model);
    if (!sel) return $.model;
    const me = activeHumanActor($.model);
    const target = resolveGuiWriteTarget($.model);
    const nextSource = $.model.selectedPhrase
      ? applyGuiPhraseMarkToSource(
          target.source,
          sel.canonical,
          style as MarkStyle,
          $.model.selectedPhrase,
          me,
          $.model.translation,
        )
      : applyGuiMarkToSource(target.source, sel.canonical, style as MarkStyle, me);
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      selAnchor: null,
      selFocus: null,
      selectedPhrase: null,
      quickRule: null,
      xrefPreview: null,
      isDragging: false,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  SetXrefPreviewDir: ($, { dir }) =>
    $.model.xrefPreview
      ? $.evolve({ xrefPreview: { ...$.model.xrefPreview, dir } })
      : $.model,
  SaveXrefDirection: ($, { anchorRef, targetRef, dir }) => {
    const me = activeHumanActor($.model);
    const target = resolveGuiWriteTarget($.model);
    const nextSource = setGuiXrefDirectionInSource(
      target.source,
      anchorRef,
      targetRef,
      dir,
      me,
    );
    const clearedPreview = $.model.xrefPreview
      ? {
          anchorRef: $.model.xrefPreview.anchorRef,
          targetRef: $.model.xrefPreview.targetRef,
          ...($.model.xrefPreview.targetRole !== undefined
            ? { targetRole: $.model.xrefPreview.targetRole }
            : {}),
          ...($.model.xrefPreview.notePrefill !== undefined
            ? { notePrefill: $.model.xrefPreview.notePrefill }
            : {}),
        }
      : null;
    if (nextSource === target.source) {
      return $.evolve({ xrefPreview: clearedPreview });
    }
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      xrefPreview: clearedPreview,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  OpenXrefPreview: ($, { anchorRef, targetRef, targetRole }) => {
    const cur = $.model.xrefPreview;
    const isSame = cur !== null && cur.anchorRef === anchorRef && cur.targetRef === targetRef;
    if (isSame) return $.evolve({ xrefPreview: null });
    const step = $.evolve({
      xrefPreview: targetRole ? { anchorRef, targetRef, targetRole } : { anchorRef, targetRef },
      ...resetPassageRawPatch,
      quickRule: null,
    });
    const chapters: string[] = [];
    for (const ref of [anchorRef, targetRef]) {
      const p = parseRef(ref);
      if (p) chapters.push(`${p.book}.${p.chapter ?? 1}`);
    }
    const cmds = loadBooksForChapters(chapters, $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  CloseXrefPreview: ($) => $.evolve({ xrefPreview: null }),
  OpenQuickRule: ($, { mode, strongsCode, phrase }) => {
    const cur = $.model.quickRule;
    const isSame =
      cur !== null &&
      cur.mode === mode &&
      cur.strongsCode === strongsCode &&
      cur.phrase === phrase;
    const step = $.evolve({
      quickRule: isSame
        ? null
        : {
            mode,
            strongsCode,
            phrase,
            scope: cur?.scope ?? "all",
          },
      xrefPreview: isSame ? $.model.xrefPreview : null,
    });
    return !isSame && !isFullBsbLoaded()
      ? step.run(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())))
      : step;
  },
  SetQuickRuleScope: ($, { scope }) =>
    $.model.quickRule
      ? $.evolve({ quickRule: { ...$.model.quickRule, scope } })
      : $.model,
  SetQuickRuleMode: ($, { mode }) =>
    $.model.quickRule
      ? $.evolve({ quickRule: { ...$.model.quickRule, mode } })
      : $.model,
  CloseQuickRule: ($) => $.evolve({ quickRule: null }),
  ApplyQuickRule: ($, { style }) => {
    const sel = activeSelection($.model);
    if (!sel || !$.model.quickRule) return $.model;
    const info = describeQuickRule($.model.quickRule, sel.canonical, $.model.translation, demoStudyProvider);
    if (!info) return $.model;
    const target = resolveGuiWriteTarget($.model);
    const nextSource = applyRuleToSource(
      target.source,
      info.name,
      info.where,
      style as MarkStyle,
      activeHumanActor($.model),
      info.tags,
    );
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  MarkReadToday: ($, { ref }) => {
    const today = todayIsoDate();
    const target = resolveGuiWriteTarget($.model);
    const nextSource = applyGuiReadToSource(target.source, ref, today, null, activeHumanActor($.model));
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  SendArtifactToLeaf: ($, msg) => {
    const key = `${msg.artifactKey}:${msg.targetId}`;
    const nextSent = $.model.sentArtifactKeys.includes(key)
      ? [...$.model.sentArtifactKeys]
      : [...$.model.sentArtifactKeys, key];
    const params = {
      kind: msg.kind,
      ref: msg.ref,
      text: msg.text,
      ruleName: msg.ruleName,
      whereExpr: msg.whereExpr,
      applyTags: msg.applyTags,
      to: msg.to,
      bidirectional: msg.bidirectional,
      rel: msg.rel,
      style: msg.style,
      quote: msg.quote,
      tr: msg.tr,
      tags: msg.tags,
      by: msg.by,
      date: msg.date,
      verifiedBy: msg.verifiedBy,
      verifiedDate: msg.verifiedDate,
      originFile: msg.originFile,
    };
    if (msg.targetId === PRIMARY_LEAF_ID) {
      const res = sendArtifactToLeaf($.model.source, params);
      if (!res.added) {
        return $.evolve({ sentArtifactKeys: nextSent });
      }
      const originSuffix = msg.originFile ? ` from ${msg.originFile}` : "";
      return commitSourceChange(
        $,
        {
          source: res.source,
          presetId: "saved",
          sentArtifactKeys: nextSent,
          // Keep current space view intact when sending from an external space into study.leaf
          primaryEnabled: $.model.primaryEnabled,
        },
        { commitSummary: `Sent ${msg.kind}${originSuffix}` },
      );
    }
    const idx = $.model.layers.findIndex((l) => l.id === msg.targetId);
    if (idx < 0) return $.model;
    const res = sendArtifactToLeaf($.model.layers[idx].source, params);
    if (!res.added) {
      return $.evolve({ sentArtifactKeys: nextSent });
    }
    const nextLayers = $.model.layers.map((l, i) => (i === idx ? { ...l, source: res.source } : l));
    const patch = { layers: nextLayers, sentArtifactKeys: nextSent };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },

  // ⌘K Omnibox handlers
  QuickAddChapterNote: ($) => {
    const firstVerse = `${$.model.currentChapter}.1`;
    return $.evolve({
      openPanel: "none",
      selAnchor: firstVerse,
      selFocus: firstVerse,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
    }).run(HtmlCommand.focus(InlineInputRef, () => Msg.Noop()));
  },
};

export interface PassageTagItem {
  readonly tag: string;
  readonly isAuto: boolean;
  readonly fromMark: boolean;
  readonly fromNote: boolean;
  readonly fromRead?: boolean;
  readonly fromRule: boolean;
}

/**
 * Collects deduplicated tags across highlights (marks), notes, reading logs, and matching rules
 * on the selected verse/passage so every tag attached to a passage is visible in
 * `.study-modal-body` — including mark-only tags (`mark #memory`, `mark gold #grace`) and
 * tagged reading logs (`read 2027-01-01 #mens-bstudy`).
 */
export function collectPassageTags(
  marks: readonly MarkArtifact[],
  notes: readonly NoteArtifact[],
  rules: readonly MarkArtifact[],
  reads: readonly ReadArtifact[] = [],
): readonly PassageTagItem[] {
  const byKey = new Map<
    string,
    {
      tag: string;
      hasExplicit: boolean;
      fromMark: boolean;
      fromNote: boolean;
      fromRead: boolean;
      fromRule: boolean;
    }
  >();

  const upsert = (
    rawTag: string,
    opts: { explicit: boolean; fromMark?: boolean; fromNote?: boolean; fromRead?: boolean; fromRule?: boolean },
  ) => {
    const key = rawTag.toLowerCase();
    const cur = byKey.get(key);
    if (cur) {
      if (opts.explicit) cur.hasExplicit = true;
      if (opts.fromMark) cur.fromMark = true;
      if (opts.fromNote) cur.fromNote = true;
      if (opts.fromRead) cur.fromRead = true;
      if (opts.fromRule) cur.fromRule = true;
    } else {
      byKey.set(key, {
        tag: rawTag,
        hasExplicit: opts.explicit,
        fromMark: Boolean(opts.fromMark),
        fromNote: Boolean(opts.fromNote),
        fromRead: Boolean(opts.fromRead),
        fromRule: Boolean(opts.fromRule),
      });
    }
  };

  for (const m of marks) {
    const computedSet = new Set((m.computedTags ?? []).map((t) => t.toLowerCase()));
    for (const t of m.tags) {
      const isComputed = computedSet.has(t.toLowerCase());
      upsert(t, { explicit: !isComputed, fromMark: !isComputed, fromRule: isComputed });
    }
  }
  for (const n of notes) {
    const computedSet = new Set((n.computedTags ?? []).map((t) => t.toLowerCase()));
    for (const t of n.tags) {
      const isComputed = computedSet.has(t.toLowerCase());
      upsert(t, { explicit: !isComputed, fromNote: !isComputed, fromRule: isComputed });
    }
  }
  for (const r of reads) {
    const computedSet = new Set((r.computedTags ?? []).map((t) => t.toLowerCase()));
    for (const t of r.tags) {
      const isComputed = computedSet.has(t.toLowerCase());
      upsert(t, { explicit: !isComputed, fromRead: !isComputed, fromRule: isComputed });
    }
  }
  for (const rm of rules) {
    for (const t of rm.tags) {
      upsert(t, { explicit: false, fromRule: true });
    }
  }

  const explicit: PassageTagItem[] = [];
  const auto: PassageTagItem[] = [];
  for (const item of byKey.values()) {
    const entry: PassageTagItem = {
      tag: item.tag,
      isAuto: !item.hasExplicit,
      fromMark: item.fromMark,
      fromNote: item.fromNote,
      fromRead: item.fromRead,
      fromRule: item.fromRule,
    };
    if (entry.isAuto) auto.push(entry);
    else explicit.push(entry);
  }
  return [...explicit, ...auto];
}

function renderSendToLeafControl(
  h: Html.H<Msg>,
  model: Model,
  opts: {
    readonly artifactKey: string;
    readonly sourceFile?: string;
    readonly compact: boolean;
    readonly buildMsg: (targetId: string) => Msg;
  },
) {
  const targets = sendTargetSpaces(model.layers, opts.sourceFile);
  if (targets.length === 0) return null;
  if (targets.length === 1) {
    const only = targets[0];
    const sentKey = `${opts.artifactKey}:${only.id}`;
    const isSent = model.sentArtifactKeys.includes(sentKey);
    return h.button
      .key(`send:${sentKey}`)
      .class("send-leaf-btn is-compact", isSent && "is-sent")
      .attr("type", "button")
      .attr("aria-label", isSent ? `Sent to ${only.name}` : `Send to ${only.name}`)
      .attr("title", isSent ? `Sent to ${only.name}` : `Send to ${only.name} with author, source, and tags`)
      .on("click", opts.buildMsg(only.id))
      .children(icon(h, isSent ? I.check : I.paperPlane, 12));
  }
  const anySent = targets.some((t) => model.sentArtifactKeys.includes(`${opts.artifactKey}:${t.id}`));
  return h.select
    .key(`sendsel:${opts.artifactKey}`)
    .class("send-leaf-select", opts.compact && "is-compact", anySent && "is-sent")
    .attr("aria-label", "Send to another .leaf file")
    .attr("title", "Send with author, source, and tags")
    .value("")
    .on("change", ({ value }) => (value ? opts.buildMsg(value) : undefined))
    .children(
      h.option.key("opt:prompt").attr("value", "").children(anySent ? "Sent…" : "Send to…"),
      ...targets.map((t) => {
        const sent = model.sentArtifactKeys.includes(`${opts.artifactKey}:${t.id}`);
        return h.option
          .key(`opt:${t.id}`)
          .attr("value", t.id)
          .children(sent ? `Sent to ${t.name}` : `Send to ${t.name}`);
      }),
    );
}

export function renderPassageModal(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
  tools: StudyTools | null,
  sel: { readonly canonical: string; readonly verses: readonly string[]; readonly isChapterOrBook: boolean } | null,
  todayIso: string,
) {
  if (!sel || model.isDragging || model.openPanel !== "none") return null;
  const {
    doc,
    allMarks,
    allXrefs,
    allInlineBacklinks,
    allNotes,
    marksByVerse,
    xrefsByVerse,
    incomingXrefsByVerse,
    notesByVerse,
    readsByVerse,
    bookNotesByBook,
  } = ws;
    const selTouches = sel ? summarizeTouchDates(passageTouchHistory(doc, sel.canonical)) : [];

    // Collect deduplicated marks, notes, reads, xrefs, incoming backlinks, chains, and Strong's across the selected ref/range!
    const selMarks: MarkArtifact[] = [];
    const selNotes: NoteArtifact[] = [];
    const selReads: ReadArtifact[] = [];
    const selXrefs: XrefArtifact[] = [];
    const selIncomingXrefs: XrefArtifact[] = [];
    const selStrongs = new Set<string>();
    const selRules: MarkArtifact[] = [];
    const selChains: Array<{ name: string; prev: string | null; next: string | null }> = [];
    const existingHumanMark = sel
      ? doc.artifacts.find(
          (a): a is MarkArtifact =>
            a.kind === "mark" &&
            a.style !== "none" &&
            a.ref === sel.canonical &&
            a.quote === null &&
            !a.ruleName &&
            a.blame.actorKind === "human",
        )
      : undefined;
    if (sel) {
      if (sel.isChapterOrBook) {
        for (const m of allMarks) {
          if (!m.ruleName && m.ref === sel.canonical && !selMarks.some((x) => x.id === m.id)) {
            selMarks.push(m);
          }
        }
        for (const n of allNotes) {
          if (n.ref === sel.canonical) selNotes.push(n);
        }
        for (const a of doc.artifacts) {
          if (a.kind === "read" && a.ref === sel.canonical && !selReads.some((x) => x.id === a.id)) {
            selReads.push(a);
          }
        }
        for (const x of allXrefs) {
          if (x.from === sel.canonical || (x.bidirectional && x.to === sel.canonical)) {
            selXrefs.push(x);
          } else if (!x.bidirectional && x.to === sel.canonical) {
            selIncomingXrefs.push(x);
          }
        }
        for (const x of allInlineBacklinks) {
          if (x.to === sel.canonical && !selIncomingXrefs.some((y) => y.id === x.id)) {
            selIncomingXrefs.push(x);
          }
        }
      }
      for (const vr of sel.verses) {
        for (const n of notesByVerse.get(vr) ?? []) {
          if (!selNotes.some((x) => x.id === n.id)) selNotes.push(n);
        }
        for (const r of readsByVerse.get(vr) ?? []) {
          if (!selReads.some((x) => x.id === r.id)) selReads.push(r);
        }
        for (const x of xrefsByVerse.get(vr) ?? []) {
          if (!selXrefs.some((y) => y.id === x.id)) selXrefs.push(x);
        }
        for (const x of incomingXrefsByVerse.get(vr) ?? []) {
          if (!selXrefs.some((y) => y.id === x.id) && !selIncomingXrefs.some((y) => y.id === x.id)) {
            selIncomingXrefs.push(x);
          }
        }
        for (const m of marksByVerse.get(vr) ?? []) {
          if (m.ruleName) {
            if (!selRules.some((r) => r.line === m.line && r.ruleName === m.ruleName)) {
              selRules.push(m);
            }
          } else if (!selMarks.some((x) => x.id === m.id)) {
            selMarks.push(m);
          }
        }
        for (const ch of chainsContainingVerse(doc, vr)) {
          if (!selChains.some((x) => x.name === ch.name)) selChains.push(ch);
        }
        for (const s of VERSE_BY_REF.get(vr)?.strongs ?? []) selStrongs.add(s);
      }
    }
    const selPassageTags = collectPassageTags(selMarks, selNotes, selRules, selReads);

    const matchedPhraseStrongs =
      sel && model.selectedPhrase
        ? matchStrongsForPhrase(
            model.selectedPhrase,
            Array.from(selStrongs),
            demoStudyProvider,
            sel.verses[0],
          )
        : null;
    const orderedSelStrongs = Array.from(selStrongs);
    if (matchedPhraseStrongs) {
      const mIdx = orderedSelStrongs.indexOf(matchedPhraseStrongs.entry.code);
      if (mIdx > 0) {
        orderedSelStrongs.splice(mIdx, 1);
        orderedSelStrongs.unshift(matchedPhraseStrongs.entry.code);
      } else if (mIdx === -1) {
        orderedSelStrongs.unshift(matchedPhraseStrongs.entry.code);
      }
    }
    const activeQuickRule = model.quickRule;
    const quickRuleInfo =
      sel && activeQuickRule
        ? describeQuickRule(activeQuickRule, sel.canonical, model.translation, demoStudyProvider)
        : null;
    const existingQuickRule = quickRuleInfo
      ? doc.rules.find(
          (r) =>
            r.blame.actorKind === "human" &&
            r.whereExpr.replace(/\s+/g, " ").trim().toLowerCase() === quickRuleInfo.where.toLowerCase(),
        )
      : undefined;

    const inlineIntelliSense: CompletionResult =
      model.inlineCompleteOpen && sel
        ? computeInlineIntelliSense(
            model,
            sel.canonical,
            model.inlineDraft,
            model.inlineCursor,
            model.inlineCompleteManual,
            todayIso,
            tools,
          )
        : { context: "none", label: "", items: [] };
    const inlineCompletions = inlineIntelliSense.items;
    const inlineIntent =
      sel && model.inlineDraft.trim() && tools ? tools.detectInlineIntent(model.inlineDraft) : null;
    const inlineHint =
      sel && inlineCompletions.length === 0 && model.inlineDraft.trim() && tools
        ? tools.guideInlineInput(model.inlineDraft, todayIso)
        : null;

    // Quiet 1-click xref recommendations for bare Scripture mentions in notes & note drafts
    const existingLinkedRefs = new Set<string>();
    for (const x of selXrefs) {
      existingLinkedRefs.add(x.from);
      existingLinkedRefs.add(x.to);
    }
    for (const x of selIncomingXrefs) {
      existingLinkedRefs.add(x.from);
      existingLinkedRefs.add(x.to);
    }
    for (const n of selNotes) {
      for (const r of n.inlineRefs) existingLinkedRefs.add(r);
    }
    const isSelfMention = (anchorRef: string, targetRef: string): boolean => {
      if (targetRef === anchorRef) return true;
      const ap = parseRef(anchorRef);
      return ap !== null && ap.verseStart !== null && refInScope(targetRef, anchorRef);
    };
    const draftSuggestedXrefs: Array<{ anchorRef: string; targetRef: string }> = [];
    const seenSuggestedTargets = new Set<string>();
    if (
      sel &&
      inlineCompletions.length === 0 &&
      !inlineHint &&
      model.inlineDraft.trim() &&
      !model.inlineDraft.trim().startsWith("/") &&
      (!inlineIntent || inlineIntent === "note")
    ) {
      for (const targetRef of extractProseRefs(model.inlineDraft)) {
        if (
          existingLinkedRefs.has(targetRef) ||
          seenSuggestedTargets.has(targetRef) ||
          isSelfMention(sel.canonical, targetRef)
        ) {
          continue;
        }
        seenSuggestedTargets.add(targetRef);
        draftSuggestedXrefs.push({ anchorRef: sel.canonical, targetRef });
        if (draftSuggestedXrefs.length >= 4) break;
      }
    }
    const noteSuggestedByNoteId = new Map<string, Array<{ anchorRef: string; targetRef: string }>>();
    if (sel) {
      for (const n of selNotes) {
        const anchorRef = n.ref;
        const recs: Array<{ anchorRef: string; targetRef: string }> = [];
        for (const targetRef of extractProseRefs(n.text)) {
          if (
            existingLinkedRefs.has(targetRef) ||
            seenSuggestedTargets.has(targetRef) ||
            isSelfMention(anchorRef, targetRef) ||
            isSelfMention(sel.canonical, targetRef)
          ) {
            continue;
          }
          seenSuggestedTargets.add(targetRef);
          recs.push({ anchorRef, targetRef });
          if (recs.length >= 6) break;
        }
        if (recs.length > 0) noteSuggestedByNoteId.set(n.id, recs);
      }
    }
    const activeXrefPreview = model.xrefPreview;
    const rawEditTarget = !activeXrefPreview ? resolveRawEditTarget(model) : null;
    const isRawEditable = rawEditTarget !== null;
    const passageRawSlice = !activeXrefPreview ? extractPassageRawSlice(model, sel.canonical) : null;
    const hasRawLeaf = passageRawSlice !== null && passageRawSlice.text.trim().length > 0;
    const canToggleRaw = !activeXrefPreview && (hasRawLeaf || isRawEditable);
    const showPassageRaw = canToggleRaw && model.passageRawOpen;
    const activeRawText = showPassageRaw
      ? isRawEditable
        ? model.passageRawDraft
        : (passageRawSlice?.text ?? "")
      : "";
    const isPassageRawDirty =
      showPassageRaw && isRawEditable && model.passageRawDraft !== model.passageRawBase;
    const passageRawCheck =
      showPassageRaw && isRawEditable && isPassageRawDirty
        ? inspectPassageRawDraft(
            model.passageRawDraft,
            model.passageRawBase,
            sel.canonical,
            sel.isChapterOrBook,
          )
        : { diagnostic: null, refNotice: null };
    const studyVerseQuoteNode =
      sel.verses.length > 0
        ? (() => {
            const slice = sel.verses.slice(0, 4);
            const loaded = slice
              .map((vr) => VERSE_BY_REF.get(vr))
              .filter((v): v is VerseEntry => v !== undefined);
            if (loaded.length === 0) return null;
            return h.blockquote.class("study-verse-quote").children(
              ...loaded.flatMap((v, idx) => [
                ...(idx > 0 ? [h.text(" ")] : []),
                h.sup.class("xc-vnum is-focus").children(String(v.verse)),
                h.text(v.text[model.translation]),
              ]),
              ...(sel.verses.length > 4 ? [h.text(" …")] : []),
            );
          })()
        : null;
    const compareNotes = activeXrefPreview
      ? collectLinkedNotesForPair(allNotes, activeXrefPreview.anchorRef, activeXrefPreview.targetRef)
      : [];
    const compareLinkState = activeXrefPreview
      ? (() => {
          let hasOut = false;
          let hasIn = false;
          let rel: string | null = null;
          let existingAnchor: string | null = null;
          let existingTarget: string | null = null;
          for (const x of allXrefs) {
            const fwd =
              refsOverlap(x.from, activeXrefPreview.anchorRef) &&
              refsOverlap(x.to, activeXrefPreview.targetRef);
            const rev =
              refsOverlap(x.from, activeXrefPreview.targetRef) &&
              refsOverlap(x.to, activeXrefPreview.anchorRef);
            if (fwd) {
              hasOut = true;
              if (x.bidirectional) hasIn = true;
              if (!existingAnchor) {
                existingAnchor = x.from;
                existingTarget = x.to;
              }
              if (!rel && x.rel && x.rel !== "see") rel = x.rel;
            }
            if (rev) {
              hasIn = true;
              if (x.bidirectional) hasOut = true;
              if (!existingAnchor) {
                existingAnchor = x.to;
                existingTarget = x.from;
              }
              if (!rel && x.rel && x.rel !== "see") rel = x.rel;
            }
          }
          const currentDir: "none" | XrefDirection =
            hasOut && hasIn ? "bidir" : hasOut ? "out" : hasIn ? "in" : "none";
          return {
            hasOut,
            hasIn,
            hasBidir: hasOut && hasIn,
            currentDir,
            rel,
            existingAnchor,
            existingTarget,
          };
        })()
      : null;
    const renderPreviewPassage = (ref: string, roleLabel: string) => {
      const allVerses = expandRefToVerses(ref);
      const maxVerses = 6;
      const slice = allVerses.slice(0, maxVerses);
      const loaded = slice
        .map((vr) => VERSE_BY_REF.get(vr))
        .filter((v): v is VerseEntry => v !== undefined);
      const truncated = allVerses.length > maxVerses;
      const p = parseRef(ref);
      const chapKey = p ? `${p.book}.${p.chapter ?? 1}` : "";
      const isLoading = loaded.length === 0 && chapKey !== "" && !isChapterHydrated(chapKey);

      const firstV = loaded[0];
      const lastV = loaded[loaded.length - 1];
      const prevCtx =
        firstV && firstV.verse > 1
          ? VERSE_BY_REF.get(`${firstV.book}.${firstV.chapter}.${firstV.verse - 1}`)
          : undefined;
      const nextCtx = lastV
        ? VERSE_BY_REF.get(`${lastV.book}.${lastV.chapter}.${lastV.verse + 1}`)
        : undefined;

      const colRbUrl = routeBibleUrl(ref);
      return h.article.class("xc-col").children(
        h.header.class("xc-col-head").children(
          h.span.class("xc-col-role").children(roleLabel),
          h.h3.class("xc-col-ref").children(humanRefLabel(ref)),
          colRbUrl
            ? h.a
                .class("xc-col-rb")
                .attr("href", colRbUrl)
                .attr("target", "_blank")
                .attr("rel", "noopener noreferrer")
                .attr("aria-label", `Open ${humanRefLabel(ref)} in route.bible`)
                .attr("title", `Open ${humanRefLabel(ref)} in route.bible`)
                .children(icon(h, I.routeBible, 13))
            : null,
        ),
        h.div.class("xc-col-body").children(
          isLoading
            ? h.p.class("xc-loading").children(`Loading ${humanRefLabel(ref)}…`)
            : loaded.length > 0
              ? h.div.class("xc-prose").children(
                  prevCtx
                    ? h.p.class("xc-ctx").children(
                        h.sup.class("xc-vnum").children(String(prevCtx.verse)),
                        h.text(prevCtx.text[model.translation]),
                      )
                    : null,
                  h.p.class("xc-focus").children(
                    ...loaded.flatMap((v, idx) => [
                      ...(idx > 0 ? [h.text(" ")] : []),
                      h.sup.class("xc-vnum is-focus").children(String(v.verse)),
                      h.text(v.text[model.translation]),
                    ]),
                    ...(truncated ? [h.text(" …")] : []),
                  ),
                  nextCtx
                    ? h.p.class("xc-ctx").children(
                        h.sup.class("xc-vnum").children(String(nextCtx.verse)),
                        h.text(nextCtx.text[model.translation]),
                      )
                    : null,
                )
              : h.p.class("xc-loading").children("Verse text unavailable."),
        ),
      );
    };

    const renderXrefRecPill = (
      key: string,
      rec: { readonly anchorRef: string; readonly targetRef: string },
    ) => {
      const targetLabel = humanRefLabel(rec.targetRef);
      const isOpen =
        activeXrefPreview !== null &&
        activeXrefPreview.anchorRef === rec.anchorRef &&
        activeXrefPreview.targetRef === rec.targetRef;
      return h.button
        .key(key)
        .class("xref-rec-btn", isOpen && "is-open")
        .attr("type", "button")
        .attr("aria-expanded", isOpen ? "true" : "false")
        .attr("title", `Compare ${humanRefLabel(rec.anchorRef)} and ${targetLabel} to add cross-reference`)
        .on(
          "click",
          Msg.OpenXrefPreview({
            anchorRef: rec.anchorRef,
            targetRef: rec.targetRef,
          }),
        )
        .children(targetLabel);
    };
  return (
      sel && !model.isDragging && model.openPanel === "none"
        ? h.div
            .class("xc-backdrop")
            .on("mousedown", activeXrefPreview ? Msg.CloseXrefPreview() : Msg.ClearSelection())
            .children(
              h.div
                .class("xc-modal", activeXrefPreview ? "is-compare" : "is-study", showPassageRaw && "is-raw")
                .attr("role", "dialog")
                .attr("aria-modal", "true")
                .attr(
                  "aria-label",
                  activeXrefPreview
                    ? `Compare ${humanRefLabel(activeXrefPreview.anchorRef)} and ${humanRefLabel(activeXrefPreview.targetRef)}`
                    : humanRefLabel(sel.canonical),
                )
                .on("mousedown", Msg.Noop())
                .children(
                  ...(activeXrefPreview
                    ? [
                        h.div.class("xc-modal-head").children(
                          h.div.class("xc-modal-title-wrap").children(
                            h.button
                              .class("nav-ico-btn")
                              .attr("type", "button")
                              .attr("aria-label", `Back to ${humanRefLabel(sel.canonical)}`)
                              .attr("title", `Back to ${humanRefLabel(sel.canonical)}`)
                              .on("click", Msg.CloseXrefPreview())
                              .children(icon(h, I.arrowLeft, 14)),
                            h.span.class("qrs-kicker").children("Compare passages"),
                          ),
                          h.div.class("xc-head-actions").children(
                            h.button
                              .class("xc-jump-btn")
                              .attr("type", "button")
                              .attr("title", `Open ${humanRefLabel(activeXrefPreview.targetRef)} in reader`)
                              .on("click", Msg.JumpToRef({ ref: activeXrefPreview.targetRef }))
                              .children(humanRefLabel(activeXrefPreview.targetRef), icon(h, I.arrowUpRight, 12)),
                            h.button
                              .class("ico-pill")
                              .attr("type", "button")
                              .attr("aria-label", "Close comparison")
                              .attr("title", "Close comparison (Esc)")
                              .on("click", Msg.CloseXrefPreview())
                              .children(icon(h, I.close, 15)),
                          ),
                        ),
                        h.div.class("xc-spread").children(
                          renderPreviewPassage(activeXrefPreview.anchorRef, "Reading"),
                          renderPreviewPassage(
                            activeXrefPreview.targetRef,
                            activeXrefPreview.targetRole ?? "Mentioned",
                          ),
                        ),
                        compareNotes.length > 0
                          ? h.section.class("xc-link-notes").children(
                              h.div.class("xc-link-notes-head").children(
                                icon(h, I.note, 12),
                                h.span.children(
                                  compareNotes.length === 1
                                    ? "Note on this link"
                                    : `Notes on this link (${compareNotes.length})`,
                                ),
                              ),
                              h.div.class("xc-link-notes-list").children(
                                ...compareNotes.map((ln) => {
                                  const canEdit =
                                    ln.direction === "anchor" &&
                                    isEditableSourceFile(model.layers, ln.note.sourceFile);
                                  const pendingAi = isUnverifiedAi(ln.note.blame);
                                  return h.article
                                    .key(`xcn:${ln.note.id}`)
                                    .class(
                                      "xc-link-note",
                                      pendingAi && "is-ai",
                                      !pendingAi && ln.note.blame.verifiedBy && "is-verified",
                                    )
                                    .children(
                                      h.div
                                        .class("xc-link-note-body")
                                        .children(
                                          ...renderNoteRichLines(h, ln.note.text, `xcn:${ln.note.id}`),
                                        ),
                                      h.div.class("xc-link-note-foot").children(
                                        ln.direction === "target"
                                          ? h.span
                                              .class("xc-link-note-origin")
                                              .children(`From ${humanRefLabel(ln.note.ref)}`)
                                          : h.span.class("xc-link-note-origin"),
                                        h.div.class("dock-note-meta").children(
                                          renderSendToLeafControl(h, model, {
                                            artifactKey: `lnote:${ln.note.id}`,
                                            sourceFile: ln.note.sourceFile,
                                            compact: false,
                                            buildMsg: (targetId) =>
                                              Msg.SendArtifactToLeaf({
                                                artifactKey: `lnote:${ln.note.id}`,
                                                targetId,
                                                kind: "note",
                                                ref: ln.note.ref,
                                                text: ln.note.text,
                                                tags: [...ln.note.tags],
                                                by: ln.note.blame.by,
                                                date: ln.note.blame.date ?? null,
                                                verifiedBy: ln.note.blame.verifiedBy ?? null,
                                                verifiedDate: ln.note.blame.verifiedDate ?? null,
                                                originFile: ln.note.sourceFile ?? null,
                                              }),
                                          }),
                                          canEdit
                                            ? h.button
                                                .class("dock-note-edit-btn")
                                                .attr("type", "button")
                                                .attr("aria-label", "Edit note")
                                                .attr("title", "Edit note")
                                                .on(
                                                  "click",
                                                  Msg.StartEditNote({
                                                    startLine: ln.note.line,
                                                    endLine: ln.note.endLine,
                                                    text: ln.note.text,
                                                    sourceFile: ln.note.sourceFile ?? null,
                                                  }),
                                                )
                                                .children(icon(h, I.pencil, 12))
                                            : null,
                                          blamePill(
                                            h,
                                            ln.note.blame,
                                            ln.note.line,
                                            ln.note.endLine,
                                            ln.note.sourceFile,
                                            isEditableSourceFile(model.layers, ln.note.sourceFile),
                                            [activeHumanActor(model), doc.header.by],
                                          ),
                                        ),
                                      ),
                                    );
                                }),
                              ),
                            )
                          : null,
                        (() => {
                          const notePrefill =
                            activeXrefPreview.notePrefill !== undefined
                              ? activeXrefPreview.notePrefill
                              : xrefLinkNotePrefill(activeXrefPreview.targetRef);
                          const noteAnchor =
                            activeXrefPreview.notePrefill !== undefined
                              ? sel.canonical
                              : activeXrefPreview.anchorRef;
                          const noteBtnLabel =
                            activeXrefPreview.notePrefill !== undefined
                              ? "Start note"
                              : compareNotes.length > 0
                                ? "Add note"
                                : "Note on link";
                          const currentDir = compareLinkState?.currentDir ?? "none";
                          const selectedDir: XrefDirection =
                            activeXrefPreview.dir ?? (currentDir === "none" ? "out" : currentDir);
                          const isSaved = currentDir !== "none" && selectedDir === currentDir;
                          const relSuffix = compareLinkState?.rel ? ` (${compareLinkState.rel})` : "";
                          const saveAnchor =
                            compareLinkState?.existingAnchor ?? activeXrefPreview.anchorRef;
                          const saveTarget =
                            compareLinkState?.existingTarget ?? activeXrefPreview.targetRef;
                          const anchorLbl = humanRefLabel(activeXrefPreview.anchorRef);
                          const targetLbl = humanRefLabel(activeXrefPreview.targetRef);
                          const dirOptions: ReadonlyArray<{
                            readonly id: XrefDirection;
                            readonly iconPath: string;
                            readonly title: string;
                            readonly aria: string;
                          }> = [
                            {
                              id: "in",
                              iconPath: I.arrowLeft,
                              title: `Incoming: ${targetLbl} → ${anchorLbl}`,
                              aria: `Incoming link from ${targetLbl} to ${anchorLbl}`,
                            },
                            {
                              id: "out",
                              iconPath: I.arrow,
                              title: `Outgoing: ${anchorLbl} → ${targetLbl}`,
                              aria: `Outgoing link from ${anchorLbl} to ${targetLbl}`,
                            },
                            {
                              id: "bidir",
                              iconPath: I.arrowsLeftRight,
                              title: `Bidirectional: ${anchorLbl} ↔ ${targetLbl}`,
                              aria: `Bidirectional link between ${anchorLbl} and ${targetLbl}`,
                            },
                          ];
                          const commitLabel =
                            currentDir === "none" ? "Link" : isSaved ? "Linked" : "Update";
                          const commitTitle =
                            currentDir === "none"
                              ? selectedDir === "in"
                                ? `Link ${targetLbl} → ${anchorLbl}`
                                : selectedDir === "bidir"
                                  ? `Link ${anchorLbl} ↔ ${targetLbl}`
                                  : `Link ${anchorLbl} → ${targetLbl}`
                              : isSaved
                                ? `Already linked${relSuffix}`
                                : selectedDir === "in"
                                  ? `Update link to ${targetLbl} → ${anchorLbl}`
                                  : selectedDir === "bidir"
                                    ? `Update link to ${anchorLbl} ↔ ${targetLbl}`
                                    : `Update link to ${anchorLbl} → ${targetLbl}`;
                          return h.div.class("xc-modal-foot").children(
                            h.span.class("xc-foot-label").children(
                              currentDir === "bidir"
                                ? [icon(h, I.arrowsLeftRight, 12), `Linked${relSuffix}`]
                                : currentDir === "out"
                                  ? [icon(h, I.arrow, 12), `Linked${relSuffix}`]
                                  : currentDir === "in"
                                    ? [icon(h, I.arrowLeft, 12), `Linked${relSuffix}`]
                                    : activeXrefPreview.notePrefill !== undefined
                                      ? "Study actions"
                                      : "Cross-reference",
                            ),
                            h.div.class("xc-actions").children(
                              h.div
                                .class("xc-dir-seg")
                                .attr("role", "radiogroup")
                                .attr("aria-label", "Cross-reference direction")
                                .children(
                                  ...dirOptions.map((opt) =>
                                    h.button
                                      .key(`xdir:${opt.id}`)
                                      .class("xc-dir-seg-btn", selectedDir === opt.id && "is-active")
                                      .attr("type", "button")
                                      .attr("role", "radio")
                                      .attr("aria-checked", selectedDir === opt.id ? "true" : "false")
                                      .attr("aria-label", opt.aria)
                                      .attr("title", opt.title)
                                      .on("click", Msg.SetXrefPreviewDir({ dir: opt.id }))
                                      .children(icon(h, opt.iconPath, 13)),
                                  ),
                                ),
                              h.button
                                .class("xc-dir-btn xc-link-commit-btn", isSaved && "is-settled")
                                .attr("type", "button")
                                .attr("disabled", isSaved ? "true" : undefined)
                                .attr("title", commitTitle)
                                .on(
                                  "click",
                                  Msg.SaveXrefDirection({
                                    anchorRef: saveAnchor,
                                    targetRef: saveTarget,
                                    dir: selectedDir,
                                  }),
                                )
                                .children(
                                  ...(isSaved ? [icon(h, I.check, 12)] : []),
                                  commitLabel,
                                ),
                              h.button
                                .class("xc-dir-btn is-primary")
                                .attr("type", "button")
                                .attr(
                                  "title",
                                  notePrefill
                                    ? `Write a note on ${humanRefLabel(noteAnchor)} prefilled with ${notePrefill.trim()}`
                                    : `Start a note on ${humanRefLabel(noteAnchor)}`,
                                )
                                .on(
                                  "click",
                                  Msg.StartChapterNote({
                                    ref: noteAnchor,
                                    prefill: notePrefill,
                                  }),
                                )
                                .children(icon(h, I.note, 13), noteBtnLabel),
                            ),
                          );
                        })(),
                      ]
                    : [
                        h.div.class("xc-modal-head study-modal-head").children(
                          h.span.class("dock-ref").children(
                            model.navBackStack.length > 0
                              ? (() => {
                                  const back = model.navBackStack[model.navBackStack.length - 1];
                                  const backLabel = humanRefLabel(back.ref ?? back.chapter);
                                  return h.button
                                    .class("nav-ico-btn modal-nav-back-btn")
                                    .attr("type", "button")
                                    .attr("aria-label", `Back to ${backLabel}`)
                                    .attr("title", `Back to ${backLabel} (Alt+Left)`)
                                    .on("click", Msg.NavBack())
                                    .children(icon(h, I.arrowLeft, 14));
                                })()
                              : null,
                            h.span.class("study-modal-ref").children(humanRefLabel(sel.canonical)),
                            ...(() => {
                              if (!sel.isChapterOrBook) return [];
                              const scopeParsed = parseRef(sel.canonical);
                              if (!scopeParsed) return [];
                              const scopeBook = scopeParsed.book;
                              const scopeBookName = BOOK_BY_CODE.get(scopeBook)?.name ?? scopeBook;
                              const scopeBookNoteCount = (bookNotesByBook.get(scopeBook) ?? []).length;
                              if (scopeParsed.chapter !== null) {
                                return [
                                  h.button
                                    .class("dock-scope-btn")
                                    .attr("type", "button")
                                    .attr("title", `Switch to book-level notes for ${scopeBookName}`)
                                    .on("click", Msg.SelectScopeRef({ ref: scopeBook }))
                                    .children(
                                      scopeBookNoteCount > 0
                                        ? `Book (${scopeBookNoteCount})`
                                        : "Book notes",
                                    ),
                                  h.button
                                    .class("dock-scope-btn")
                                    .attr("type", "button")
                                    .attr("aria-label", `Engrave ${humanRefLabel(sel.canonical)}`)
                                    .attr("title", `Engrave ${humanRefLabel(sel.canonical)} as an image card`)
                                    .on("click", Msg.OpenEngraver({ chapter: sel.canonical }))
                                    .children(icon(h, I.export, 12)),
                                ];
                              }
                              const curChapMatchesBook = model.currentChapter.startsWith(`${scopeBook}.`);
                              return [
                                h.span.class("dock-count").children("Book"),
                                ...(curChapMatchesBook
                                  ? [
                                      h.button
                                        .class("dock-scope-btn")
                                        .attr("type", "button")
                                        .attr("title", `Back to ${humanRefLabel(model.currentChapter)}`)
                                        .on("click", Msg.SelectScopeRef({ ref: model.currentChapter }))
                                        .children(`← ${humanRefLabel(model.currentChapter)}`),
                                    ]
                                  : []),
                              ];
                            })(),
                            selTouches.length > 0 && !model.selectedPhrase
                              ? h.button
                                  .class("dock-touch-pill", model.touchHistoryOpen && "is-open")
                                  .attr("type", "button")
                                  .attr("title", `Touched on ${selTouches.length} date${selTouches.length === 1 ? "" : "s"} — tap to inspect`)
                                  .on("click", Msg.ToggleTouchHistory())
                                  .children(`${selTouches.length}×`)
                              : null,
                            model.selectedPhrase
                              ? h.button
                                  .class("dock-phrase-chip")
                                  .attr("type", "button")
                                  .attr("title", "Click a color dot to highlight this phrase, or clear to mark whole verse")
                                  .on("click", Msg.ClearPhrase())
                                  .children(
                                    `“${model.selectedPhrase.length > 34 ? `${model.selectedPhrase.slice(0, 34)}…` : model.selectedPhrase}”`,
                                    icon(h, I.close, 11),
                                  )
                              : null,
                            model.selectedPhrase
                              ? h.button
                                  .class("dock-rule-trigger", activeQuickRule !== null && "is-open")
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    matchedPhraseStrongs
                                      ? `Create a live rule highlighting all ${matchedPhraseStrongs.entry.code} (${matchedPhraseStrongs.entry.translit} — ${matchedPhraseStrongs.entry.gloss})`
                                      : `Create a live rule highlighting all occurrences of "${model.selectedPhrase}"`,
                                  )
                                  .on(
                                    "click",
                                    Msg.OpenQuickRule({
                                      mode: matchedPhraseStrongs ? "strongs" : "phrase",
                                      strongsCode: matchedPhraseStrongs ? matchedPhraseStrongs.entry.code : null,
                                      phrase: model.selectedPhrase,
                                    }),
                                  )
                                  .children(
                                    icon(h, I.pencil, 12),
                                    matchedPhraseStrongs
                                      ? matchedPhraseStrongs.entry.code
                                      : "Rule",
                                  )
                              : null,
                          ),
                          h.div.class("xc-head-actions").children(
                            !showPassageRaw
                              ? h.div.class("dock-swatches").children(
                                  ...SWATCHES.map((st) =>
                                    h.button
                                      .key(st)
                                      .class(`dot dot-${st}`, !model.selectedPhrase && existingHumanMark?.style === st && "is-current")
                                      .attr("type", "button")
                                      .attr(
                                        "title",
                                        model.selectedPhrase
                                          ? `Highlight phrase "${model.selectedPhrase}" (${st})`
                                          : existingHumanMark?.style === st
                                            ? `Remove ${st} highlight from ${humanRefLabel(sel.canonical)}`
                                            : `Highlight ${humanRefLabel(sel.canonical)} (${st})`,
                                      )
                                      .on("click", Msg.QuickMark({ style: st }))
                                      .children(st === "underline" ? "U" : ""),
                                  ),
                                )
                              : null,
                            !showPassageRaw ? h.span.class("study-head-sep").attr("aria-hidden", "true") : null,
                            canToggleRaw
                              ? h.button
                                  .class("ico-pill study-raw-toggle", showPassageRaw && "is-active")
                                  .attr("type", "button")
                                  .attr("aria-pressed", showPassageRaw ? "true" : "false")
                                  .attr("aria-label", showPassageRaw ? "Back to study view" : isRawEditable ? "Edit raw .leaf" : "View raw .leaf")
                                  .attr("title", showPassageRaw ? "Back to study view" : isRawEditable ? "Edit raw .leaf inline" : "View raw .leaf inline")
                                  .on("click", Msg.TogglePassageRaw())
                                  .children(icon(h, I.code, 15))
                              : null,
                            (() => {
                              const rbUrl = routeBibleUrl(sel.canonical);
                              return rbUrl
                                ? h.a
                                    .class("ico-pill")
                                    .attr("href", rbUrl)
                                    .attr("target", "_blank")
                                    .attr("rel", "noopener noreferrer")
                                    .attr("aria-label", `Open ${humanRefLabel(sel.canonical)} in route.bible`)
                                    .attr("title", `Open ${humanRefLabel(sel.canonical)} in route.bible`)
                                    .children(icon(h, I.routeBible, 15))
                                : null;
                            })(),
                            !sel.isChapterOrBook
                              ? h.button
                                  .class("ico-pill")
                                  .attr("type", "button")
                                  .attr("aria-label", `Engrave ${humanRefLabel(sel.canonical)}`)
                                  .attr("title", `Engrave ${humanRefLabel(sel.canonical)} as a shareable image card`)
                                  .on(
                                    "click",
                                    Msg.OpenEngraver({
                                      mode: "passage",
                                      chapter: (() => {
                                        const p = parseRef(sel.canonical);
                                        return p && p.chapter !== null
                                          ? `${p.book}.${p.chapter}`
                                          : model.currentChapter;
                                      })(),
                                      passageRef: sel.canonical,
                                    }),
                                  )
                                  .children(icon(h, I.export, 14))
                              : null,
                            h.button
                              .class("ico-pill")
                              .attr("type", "button")
                              .attr("aria-label", "Close passage modal")
                              .attr("title", "Close passage modal (Esc)")
                              .on("click", Msg.ClearSelection())
                              .children(icon(h, I.close, 15)),
                          ),
                        ),
                        ...(showPassageRaw
                          ? [
                              studyVerseQuoteNode
                                ? h.div.class("study-raw-quote-band").children(studyVerseQuoteNode)
                                : null,
                              (() => {
                                const tokenizedLines = tokenizeScript(activeRawText);
                                const renderedTokens = [
                                  ...tokenizedLines.flatMap((row, rowIdx) => [
                                    ...row.map((tok, tokIdx) =>
                                      tok.kind === "plain"
                                        ? h.text(tok.text)
                                        : h.span
                                            .key(`sr:${rowIdx}:${tokIdx}`)
                                            .class(`tok-${tok.kind}`)
                                            .children(tok.text),
                                    ),
                                    ...(rowIdx < tokenizedLines.length - 1 ? [h.text("\n")] : []),
                                  ]),
                                  ...(isRawEditable && (activeRawText.endsWith("\n") || activeRawText.length === 0)
                                    ? [h.text("\u200b")]
                                    : []),
                                ];
                                const showFoot = isRawEditable && (isPassageRawDirty || model.passageRawSaved);
                                return h.div.class("study-raw-pane", isPassageRawDirty && "is-dirty").children(
                                  h.div.class("study-raw-actions").children(
                                    h.button
                                      .class("study-raw-btn", model.passageRawCopied && "is-copied")
                                      .attr("type", "button")
                                      .attr("aria-label", model.passageRawCopied ? "Copied raw .leaf" : "Copy raw .leaf")
                                      .attr("title", model.passageRawCopied ? "Copied" : "Copy raw .leaf")
                                      .on("click", Msg.CopyPassageRaw({ text: activeRawText }))
                                      .children(icon(h, model.passageRawCopied ? I.check : I.copy, 13)),
                                    h.button
                                      .class("study-raw-btn")
                                      .attr("type", "button")
                                      .attr("aria-label", "Open in Script")
                                      .attr("title", "Open in Script")
                                      .on(
                                        "click",
                                        Msg.OpenPassageInScript({
                                          line: passageRawSlice?.firstLine ?? null,
                                        }),
                                      )
                                      .children(icon(h, I.arrowUpRight, 13)),
                                  ),
                                  h.div.class("study-raw-scroll").children(
                                    isRawEditable
                                      ? h.div.class("study-raw-stage").children(
                                          h.pre
                                            .class("study-raw-code study-raw-backdrop")
                                            .attr("aria-hidden", "true")
                                            .children(...renderedTokens),
                                          h.textarea
                                            .ref(PassageRawEditorRef)
                                            .class("study-raw-code study-raw-editor")
                                            .attr("spellcheck", "false")
                                            .attr("autocomplete", "off")
                                            .attr("autocorrect", "off")
                                            .attr("autocapitalize", "off")
                                            .attr("aria-label", `Edit .leaf source for ${humanRefLabel(sel.canonical)}`)
                                            .value(activeRawText)
                                            .on("input", ({ value }) => Msg.PassageRawInput({ value }))
                                            .on(
                                              "keydown",
                                              ({ key, meta, ctrl, alt, shift, composing, selectionStart, selectionEnd }) => {
                                                if (composing) return undefined;
                                                const mod = meta || ctrl;
                                                if (mod && !alt && (key === "Enter" || key.toLowerCase() === "s")) {
                                                  return isPassageRawDirty ? Msg.SavePassageRaw() : Msg.Noop();
                                                }
                                                if (key === "Tab" && !mod && !alt) {
                                                  return Msg.PassageRawTab({
                                                    start: selectionStart ?? activeRawText.length,
                                                    end: selectionEnd ?? activeRawText.length,
                                                    outdent: shift,
                                                  });
                                                }
                                                if (key === "Escape" && !isPassageRawDirty) {
                                                  return Msg.TogglePassageRaw();
                                                }
                                                return undefined;
                                              },
                                              { preventDefault: true },
                                            ),
                                        )
                                      : h.pre.class("study-raw-code").children(...renderedTokens),
                                  ),
                                  showFoot
                                    ? h.div.class("study-raw-foot").children(
                                        h.span
                                          .class(
                                            "study-raw-status",
                                            passageRawCheck.diagnostic?.severity === "error"
                                              ? "is-err"
                                              : passageRawCheck.diagnostic || passageRawCheck.refNotice
                                                ? "is-warn"
                                                : model.passageRawSaved && !isPassageRawDirty
                                                  ? "is-saved"
                                                  : null,
                                          )
                                          .children(
                                            passageRawCheck.diagnostic
                                              ? `L${passageRawCheck.diagnostic.line}: ${passageRawCheck.diagnostic.message}`
                                              : passageRawCheck.refNotice
                                                ? passageRawCheck.refNotice
                                                : isPassageRawDirty
                                                  ? `Unsaved (${formatShortcutCombo("mod+Enter")})`
                                                  : [icon(h, I.check, 12), "Saved"],
                                          ),
                                        isPassageRawDirty
                                          ? h.div.class("study-raw-foot-actions").children(
                                              h.button
                                                .class("study-raw-reset")
                                                .attr("type", "button")
                                                .attr("title", "Discard unsaved changes")
                                                .on("click", Msg.ResetPassageRaw())
                                                .children("Reset"),
                                              h.button
                                                .class("study-raw-save")
                                                .attr("type", "button")
                                                .attr("title", `Save changes (${formatShortcutCombo("mod+Enter")})`)
                                                .on("click", Msg.SavePassageRaw())
                                                .children(icon(h, I.check, 12), "Save"),
                                            )
                                          : null,
                                      )
                                    : null,
                                );
                              })(),
                            ]
                          : [
                              h.div.class("study-modal-body").children(
                                studyVerseQuoteNode,
                                selPassageTags.length > 0
                                  ? h.div.class("dock-passage-tags").attr("aria-label", "Passage tags").children(
                                      ...selPassageTags.map((pt) => {
                                        const sourceLabel = pt.isAuto
                                          ? "Auto-tagged by rule"
                                          : pt.fromMark && pt.fromNote
                                            ? "Tagged on highlight & note"
                                            : pt.fromMark
                                              ? "Tagged on highlight"
                                              : pt.fromNote
                                                ? "Tagged on note"
                                                : "Tagged on reading log";
                                        return h.button
                                          .key(`ptg:${pt.tag.toLowerCase()}`)
                                          .class("dock-note-tag", pt.isAuto && "is-auto")
                                          .attr("type", "button")
                                          .attr("title", `${sourceLabel} — click to query ${pt.tag}`)
                                          .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${pt.tag}` }))
                                          .children(pt.tag);
                                      }),
                                    )
                                  : null,
                                model.touchHistoryOpen && selTouches.length > 0
                                  ? h.div.class("touch-list").children(
                                      ...selTouches.map((t) =>
                                        h.div.key(`td:${t.date}`).class("touch-line").children(
                                          h.span.class("touch-date").children(t.label),
                                          h.span.class("touch-kinds").children(t.summary),
                                        ),
                                      ),
                                    )
                                  : null,
                                selNotes.length > 0
                                  ? (() => {
                                      const showNoteVerseBadges =
                                        !sel.isChapterOrBook && sel.verses.length > 1;
                                      const passageTagSet = new Set(
                                        selPassageTags.map((pt) => pt.tag.toLowerCase()),
                                      );
                                      const dedupeSingleNoteTags = selNotes.length === 1;
                                      return h.div.class("dock-notes-section").children(
                                        h.div
                                          .class("dock-notes-list", showNoteVerseBadges && "has-verse-refs")
                                          .children(
                                            ...selNotes.map((n) => {
                                              const canEdit = isEditableSourceFile(model.layers, n.sourceFile);
                                              const pendingAi = isUnverifiedAi(n.blame);
                                              const computedSet = new Set((n.computedTags ?? []).map((t) => t.toLowerCase()));
                                              const visibleTags = dedupeSingleNoteTags
                                                ? n.tags.filter((t) => !passageTagSet.has(t.toLowerCase()))
                                                : n.tags;
                                              const verseBadge = showNoteVerseBadges
                                                ? formatNoteVerseBadge(n.ref, model.viewV11n)
                                                : null;
                                              if (
                                                model.editingNoteStart === n.line &&
                                                (model.editingNoteFile ?? null) === (n.sourceFile ?? null)
                                              ) {
                                                return h.form
                                                  .key(`edit:${n.id}`)
                                                  .class("dock-note is-editing note-edit-form")
                                                  .on("submit", Msg.SaveEditNote())
                                                  .children(
                                                    verseBadge
                                                      ? h.span.class("dock-note-edit-ref").children(verseBadge)
                                                      : null,
                                                    h.textarea
                                                      .class("note-edit-area")
                                                      .attr("rows", String(Math.min(6, Math.max(2, n.text.split("\n").length))))
                                                      .value(model.editingNoteDraft)
                                                      .on("input", ({ value }) => Msg.EditNoteInput({ value }))
                                                      .on(
                                                        "keydown",
                                                        ({ key, meta, ctrl }) => {
                                                          if (key === "Escape") return Msg.CancelEditNote();
                                                          if (key === "Enter" && (meta || ctrl)) return Msg.SaveEditNote();
                                                          return undefined;
                                                        },
                                                        { preventDefault: true },
                                                      ),
                                                    h.div.class("note-edit-actions").children(
                                                      h.button
                                                        .class("ico-pill note-edit-save-btn")
                                                        .attr("type", "submit")
                                                        .attr("aria-label", "Save note")
                                                        .attr("title", `Save note (${formatShortcutCombo("mod+Enter")})`)
                                                        .children(icon(h, I.check, 13)),
                                                      h.button
                                                        .class("ico-pill")
                                                        .attr("type", "button")
                                                        .attr("aria-label", "Cancel edit")
                                                        .attr("title", "Cancel edit (Esc)")
                                                        .on("click", Msg.CancelEditNote())
                                                        .children(icon(h, I.close, 13)),
                                                      h.span
                                                        .class("note-edit-hint")
                                                        .children(
                                                          h.span.children(formatShortcutCombo("mod+Enter")),
                                                          h.span.children("Esc"),
                                                        ),
                                                    ),
                                                  );
                                              }
                                              const noteBodyAndFoot = [
                                                canEdit
                                                  ? h.div
                                                      .class("dock-note-body is-editable")
                                                      .attr("role", "button")
                                                      .attr("tabindex", "0")
                                                      .attr("title", "Click to edit note")
                                                      .on(
                                                        "click",
                                                        Msg.StartEditNote({
                                                          startLine: n.line,
                                                          endLine: n.endLine,
                                                          text: n.text,
                                                          sourceFile: n.sourceFile ?? null,
                                                        }),
                                                      )
                                                      .on(
                                                        "keydown",
                                                        ({ key }) =>
                                                          key === "Enter" || key === " "
                                                            ? Msg.StartEditNote({
                                                                startLine: n.line,
                                                                endLine: n.endLine,
                                                                text: n.text,
                                                                sourceFile: n.sourceFile ?? null,
                                                              })
                                                            : undefined,
                                                        { preventDefault: true },
                                                      )
                                                      .children(...renderNoteRichLines(h, n.text, n.id))
                                                  : h.div
                                                      .class("dock-note-body")
                                                      .children(...renderNoteRichLines(h, n.text, n.id)),
                                                (noteSuggestedByNoteId.get(n.id)?.length ?? 0) > 0
                                                  ? h.div.class("xref-rec-row is-in-note").children(
                                                      h.span.class("xref-rec-label").children("Add xref"),
                                                      ...(noteSuggestedByNoteId.get(n.id) ?? []).map((rec) =>
                                                        renderXrefRecPill(`nrec:${n.id}:${rec.targetRef}`, rec),
                                                      ),
                                                    )
                                                  : null,
                                                h.div.class("dock-note-foot", visibleTags.length === 0 && "no-tags").children(
                                                  visibleTags.length > 0
                                                    ? h.div.class("dock-note-tags").children(
                                                        ...visibleTags.map((t) => {
                                                          const isAuto = computedSet.has(t.toLowerCase());
                                                          return h.button
                                                            .key(`ntg:${t}`)
                                                            .class("dock-note-tag", isAuto && "is-auto")
                                                            .attr("type", "button")
                                                            .attr(
                                                              "title",
                                                              isAuto ? `Auto-tagged by rule — click to query ${t}` : `Click to query ${t}`,
                                                            )
                                                            .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
                                                            .children(t);
                                                        }),
                                                      )
                                                    : null,
                                                  h.div.class("dock-note-meta").children(
                                                    renderSendToLeafControl(h, model, {
                                                      artifactKey: `note:${n.id}`,
                                                      sourceFile: n.sourceFile,
                                                      compact: false,
                                                      buildMsg: (targetId) =>
                                                        Msg.SendArtifactToLeaf({
                                                          artifactKey: `note:${n.id}`,
                                                          targetId,
                                                          kind: "note",
                                                          ref: n.ref,
                                                          text: n.text,
                                                          tags: [...n.tags],
                                                          by: n.blame.by,
                                                          date: n.blame.date ?? null,
                                                          verifiedBy: n.blame.verifiedBy ?? null,
                                                          verifiedDate: n.blame.verifiedDate ?? null,
                                                          originFile: n.sourceFile ?? null,
                                                        }),
                                                    }),
                                                    h.button
                                                      .class("dock-note-share-btn")
                                                      .attr("type", "button")
                                                      .attr("aria-label", "Engrave note as image card")
                                                      .attr("title", "Engrave note as Washi image card")
                                                      .on("click", Msg.OpenEngraver({ mode: "note", noteId: n.id }))
                                                      .children(icon(h, I.export, 12)),
                                                    blamePill(
                                                      h,
                                                      n.blame,
                                                      n.line,
                                                      n.endLine,
                                                      n.sourceFile,
                                                      isEditableSourceFile(model.layers, n.sourceFile),
                                                      [activeHumanActor(model), doc.header.by],
                                                    ),
                                                  ),
                                                ),
                                              ];
                                              return h.article
                                                .key(n.id)
                                                .class(
                                                  "dock-note",
                                                  verseBadge && "has-ref",
                                                  canEdit && "is-editable",
                                                  pendingAi && "is-ai",
                                                  !pendingAi && n.blame.verifiedBy && "is-verified",
                                                )
                                                .children(
                                                  ...(verseBadge
                                                    ? [
                                                        h.button
                                                          .class("dock-note-ref")
                                                          .attr("type", "button")
                                                          .attr("title", `Focus ${humanRefLabel(n.ref)}`)
                                                          .on("click", Msg.OpenVerseDock({ ref: n.ref }))
                                                          .children(verseBadge),
                                                        h.div.class("dock-note-content").children(...noteBodyAndFoot),
                                                      ]
                                                    : noteBodyAndFoot),
                                                );
                                            }),
                                          ),
                                      );
                                    })()
                                  : null,
                                (() => {
                                  const writeCandidates = enabledEditableSpaces(model);
                                  const writeTarget = resolveGuiWriteTarget(model);
                                  if (writeCandidates.length <= 1 && writeTarget.kind === "primary") {
                                    return null;
                                  }
                                  if (writeCandidates.length >= 2) {
                                    return h.div.class("dock-space-target").children(
                                      h.span.class("dock-space-lbl").children("Space"),
                                      h.select
                                        .class("dock-space-select")
                                        .attr("aria-label", "Destination .leaf space for new notes and marks")
                                        .value(writeTarget.id)
                                        .on("change", ({ value }) => Msg.SetActiveWriteSpace({ id: value }))
                                        .children(
                                          ...writeCandidates.map((c) =>
                                            h.option.key(`wt:${c.id}`).attr("value", c.id).children(c.label),
                                          ),
                                        ),
                                    );
                                  }
                                  return h.div.class("dock-space-target").children(
                                    h.span.class("dock-space-pill").children(writeTarget.label),
                                  );
                                })(),
                                // Passage Omnibox: calm plain-prose input + `/` slash command palette + live intent pill
                                h.div.class("dock-composer-wrap").children(
                h.form
                  .class("dock-composer")
                  .on("submit", Msg.SubmitInline())
                  .children(
                    h.div.class("hl-input-stage dock-input-stage").children(
                      h.div
                        .class("hl-input-underlay dock-underlay")
                        .attr("aria-hidden", "true")
                        .children(
                          ...(model.inlineDraft
                            ? [
                                ...(tools
                                  ? tools.tokenizeInlineInput(model.inlineDraft).map((tok, i) =>
                                      tok.kind === "plain"
                                        ? h.text(tok.text)
                                        : h.span.key(`iq:${i}`).class(`tok-${tok.kind}`).children(tok.text),
                                    )
                                  : [h.text(model.inlineDraft)]),
                                ...(model.inlineDraft.endsWith("\n") ? [h.text("\u200b")] : []),
                              ]
                            : [h.text("\u200b")]),
                        ),
                      h.textarea
                        .ref(InlineInputRef)
                        .class("composer-field hl-input-raw")
                        .attr("rows", "1")
                        .attr("spellcheck", "false")
                        .attr("autocomplete", "off")
                        .attr("placeholder", "Add a note…")
                        .value(model.inlineDraft)
                        .on("input", ({ value, selectionStart }) =>
                          Msg.InlineInput({ value, cursor: selectionStart ?? value.length }),
                        )
                        .on(
                          "keydown",
                          ({ key, shift, ctrl, alt, meta, composing }) => {
                            if (composing) return undefined;
                            if (
                              (ctrl && (key === " " || key === "Spacebar") && !meta && !alt) ||
                              (alt && key === "Escape" && !meta && !ctrl)
                            ) {
                              return Msg.InlineCompleteTrigger();
                            }
                            if (inlineCompletions.length > 0) {
                              if (key === "ArrowDown") return Msg.InlineCompleteMove({ delta: 1 });
                              if (key === "ArrowUp") return Msg.InlineCompleteMove({ delta: -1 });
                              if (key === "Tab" || (key === "Enter" && !shift)) {
                                return Msg.InlineCompleteAccept({ index: model.inlineCompleteIndex });
                              }
                              if (key === "Escape") return Msg.InlineCompleteClose();
                            } else if (key === "Enter" && !shift) {
                              return Msg.SubmitInline();
                            } else if (key === "Escape") {
                              return Msg.ClearSelection();
                            }
                            return undefined;
                          },
                          { preventDefault: true },
                        ),
                    ),
                    inlineIntent
                      ? h.button
                          .class(
                            `intent-pill intent-${inlineIntent}`,
                            inlineIntent === "note" && "is-icon-only",
                          )
                          .attr("type", "submit")
                          .attr("aria-label", `Save ${inlineIntent}`)
                          .attr("title", `Save ${inlineIntent} (Enter)`)
                          .children(
                            icon(h, I.check, inlineIntent === "note" ? 12 : 11),
                            inlineIntent === "note" ? null : inlineIntent,
                          )
                      : h.button
                          .class("slash-btn")
                          .attr("type", "button")
                          .attr("title", "Open passage commands (/mark, /xref, /tag, /link, /chain, /read, /blame) or press Ctrl+Space")
                          .on("click", Msg.InlineOpenSlash())
                          .children("/"),
                  ),
                renderIntelliSensePopover(
                  h,
                  inlineIntelliSense,
                  model.inlineCompleteIndex,
                  (i) => Msg.InlineCompleteAccept({ index: i }),
                  { extraClass: "is-inline-up" },
                ),
                inlineHint
                  ? h.div.class("dock-guide-hint").children(
                      h.span.class("dock-guide-text").children(inlineHint.text),
                      inlineHint.preview
                        ? h.code.class("dock-guide-code").children(inlineHint.preview)
                        : null,
                    )
                  : draftSuggestedXrefs.length > 0
                    ? h.div.class("xref-rec-row is-composer").children(
                        h.span.class("xref-rec-label").children("Add xref"),
                        ...draftSuggestedXrefs.map((rec) =>
                          renderXrefRecPill(`drec:${rec.targetRef}`, rec),
                        ),
                      )
                    : null,
              ),

              // Secondary study references: cross-refs, incoming backlinks, chains, rules, and Strong's
              selXrefs.length > 0 || selIncomingXrefs.length > 0 || selRules.length > 0 || selChains.length > 0 || orderedSelStrongs.length > 0
                ? h.div.class("dock-details study-secondary-band").children(
                    ...selChains.map((ch) =>
                      h.div.key(`ch:${ch.name}`).class("d-item chain-hop-row").children(
                        h.span.class("chain-hop-lbl").children(`Chain: ${ch.name}`),
                        h.span.class("chain-hop-links").children(
                          ch.prev
                            ? h.button
                                .class("qm-xref")
                                .attr("type", "button")
                                .on("click", Msg.JumpToRef({ ref: ch.prev }))
                                .children(`← ${humanRefLabel(ch.prev)}`)
                            : null,
                          ch.next
                            ? h.button
                                .class("qm-xref")
                                .attr("type", "button")
                                .on("click", Msg.JumpToRef({ ref: ch.next }))
                                .children(`${humanRefLabel(ch.next)} →`)
                            : null,
                        ),
                      ),
                    ),
                    selXrefs.length > 0 || selIncomingXrefs.length > 0
                      ? (() => {
                          type XrefEntry = {
                            readonly key: string;
                            readonly x: XrefArtifact;
                            readonly target: string;
                            readonly isIncoming: boolean;
                            readonly isInlineBacklink: boolean;
                            readonly relSuffix: string;
                            readonly targetRole: string;
                            readonly linkedNotes: readonly LinkedPairNote[];
                            readonly firstSnippet: string;
                          };
                          const entries: XrefEntry[] = [
                            ...selXrefs.map((x) => {
                              const target =
                                sel.verses.some((v) => expandRefToVerses(x.from).includes(v)) ||
                                x.from === sel.canonical
                                  ? x.to
                                  : x.from;
                              const relSuffix = x.rel && x.rel !== "see" ? ` (${x.rel})` : "";
                              const targetRole = x.rel && x.rel !== "see" ? x.rel : "Cross-ref";
                              const linkedNotes = collectLinkedNotesForPair(allNotes, sel.canonical, target);
                              const firstSnippet = linkedNotes[0]
                                ? summarizeNoteSnippet(linkedNotes[0].note.text)
                                : "";
                              return {
                                key: x.id,
                                x,
                                target,
                                isIncoming: false,
                                isInlineBacklink: false,
                                relSuffix,
                                targetRole,
                                linkedNotes,
                                firstSnippet,
                              };
                            }),
                            ...selIncomingXrefs.map((x) => {
                              const isInlineBacklink = x.id.startsWith("inline:");
                              const relSuffix = isInlineBacklink
                                ? " (note)"
                                : x.rel && x.rel !== "see"
                                  ? ` (${x.rel})`
                                  : "";
                              const targetRole = isInlineBacklink
                                ? "Incoming (note)"
                                : x.rel && x.rel !== "see"
                                  ? `Incoming (${x.rel})`
                                  : "Incoming";
                              const linkedNotes = collectLinkedNotesForPair(allNotes, sel.canonical, x.from);
                              const firstSnippet = linkedNotes[0]
                                ? summarizeNoteSnippet(linkedNotes[0].note.text)
                                : "";
                              return {
                                key: `in:${x.id}`,
                                x,
                                target: x.from,
                                isIncoming: true,
                                isInlineBacklink,
                                relSuffix,
                                targetRole,
                                linkedNotes,
                                firstSnippet,
                              };
                            }),
                          ];
                          const compactEntries = entries.filter((e) => !e.firstSnippet);
                          const linkedEntries = entries.filter((e) => Boolean(e.firstSnippet));

                          const renderCompactChip = (e: XrefEntry) => {
                            const { x, target, isIncoming, isInlineBacklink, relSuffix, targetRole } = e;
                            const pendingAi = isUnverifiedAi(x.blame);
                            const canMutate = !isInlineBacklink && isEditableSourceFile(model.layers, x.sourceFile);
                            const actorLabel =
                              formatActorDisplay(x.blame.by, { compactAi: true }) || x.blame.actorId;
                            const tipParts = [
                              isIncoming
                                ? `Compare incoming link from ${humanRefLabel(target)}`
                                : `Compare with ${humanRefLabel(target)}`,
                            ];
                            if (x.rel && x.rel !== "see") tipParts.push(x.rel);
                            if (actorLabel) tipParts.push(actorLabel);
                            const arrowPath = isIncoming
                              ? I.arrowLeft
                              : x.bidirectional
                                ? I.arrowsLeftRight
                                : I.arrow;
                            return h.span
                              .key(e.key)
                              .class(
                                "study-xref-chip",
                                pendingAi && "is-ai",
                                !pendingAi && x.blame.verifiedBy && "is-verified",
                              )
                              .children(
                                h.button
                                  .class("qm-xref", isIncoming && "is-incoming")
                                  .attr("type", "button")
                                  .attr("title", tipParts.join(" — "))
                                  .on(
                                    "click",
                                    Msg.OpenXrefPreview({
                                      anchorRef: sel.canonical,
                                      targetRef: target,
                                      targetRole,
                                    }),
                                  )
                                  .children(
                                    icon(h, arrowPath, 11),
                                    isInlineBacklink
                                      ? `${humanRefLabel(target)}${relSuffix}`
                                      : humanRefLabel(target),
                                  ),
                                pendingAi
                                  ? h.span
                                      .class("study-chip-ai")
                                      .attr("title", `${formatActorDisplay(x.blame.by)} (proposed)`)
                                      .children(actorLabel)
                                  : null,
                                pendingAi && canMutate
                                  ? h.button
                                      .class("study-chip-verify")
                                      .attr("type", "button")
                                      .attr("aria-label", `Verify ${humanRefLabel(target)}`)
                                      .attr("title", "Verify AI suggestion as your own")
                                      .on(
                                        "click",
                                        Msg.VerifyLine({
                                          line: x.line,
                                          sourceFile: x.sourceFile ?? null,
                                        }),
                                      )
                                      .children(icon(h, I.check, 11))
                                  : null,
                                pendingAi && canMutate
                                  ? h.button
                                      .class("study-chip-dismiss")
                                      .attr("type", "button")
                                      .attr("aria-label", `Dismiss ${humanRefLabel(target)}`)
                                      .attr("title", "Dismiss AI suggestion")
                                      .on(
                                        "click",
                                        Msg.DeleteLines({
                                          startLine: x.line,
                                          endLine: x.endLine,
                                          sourceFile: x.sourceFile ?? null,
                                        }),
                                      )
                                      .children(icon(h, I.close, 10))
                                  : null,
                              );
                          };

                          const renderLinkedRow = (e: XrefEntry) => {
                            const { x, target, isIncoming, isInlineBacklink, relSuffix, targetRole, linkedNotes, firstSnippet } = e;
                            const arrowPath = isIncoming
                              ? I.arrowLeft
                              : x.bidirectional
                                ? I.arrowsLeftRight
                                : I.arrow;
                            return h.div.key(e.key).class("d-item is-xref-row").children(
                              h.div.class("d-xref-main").children(
                                h.button
                                  .class("qm-xref", isIncoming && "is-incoming")
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    isIncoming
                                      ? `Compare incoming link from ${humanRefLabel(target)}`
                                      : x.rel && x.rel !== "see"
                                        ? `Compare with ${humanRefLabel(target)} (${x.rel})`
                                        : `Compare with ${humanRefLabel(target)}`,
                                  )
                                  .on(
                                    "click",
                                    Msg.OpenXrefPreview({
                                      anchorRef: sel.canonical,
                                      targetRef: target,
                                      targetRole,
                                    }),
                                  )
                                  .children(icon(h, arrowPath, 12), `${humanRefLabel(target)}${relSuffix}`),
                                h.div.class("d-xref-actions").children(
                                  isInlineBacklink
                                    ? null
                                    : renderSendToLeafControl(h, model, {
                                        artifactKey: `${isIncoming ? "inxref" : "xref"}:${x.id}`,
                                        sourceFile: x.sourceFile,
                                        compact: true,
                                        buildMsg: (targetId) =>
                                          Msg.SendArtifactToLeaf({
                                            artifactKey: `${isIncoming ? "inxref" : "xref"}:${x.id}`,
                                            targetId,
                                            kind: "xref",
                                            ref: x.from,
                                            to: x.to,
                                            bidirectional: x.bidirectional,
                                            rel: x.rel,
                                            by: x.blame.by,
                                            date: x.blame.date ?? null,
                                            verifiedBy: x.blame.verifiedBy ?? null,
                                            verifiedDate: x.blame.verifiedDate ?? null,
                                            originFile: x.sourceFile ?? null,
                                          }),
                                      }),
                                  h.button
                                    .class("xref-note-btn")
                                    .attr("type", "button")
                                    .attr("aria-label", `Note on link to ${humanRefLabel(target)}`)
                                    .attr("title", `Write a note linking ${humanRefLabel(target)}`)
                                    .on(
                                      "click",
                                      Msg.StartChapterNote({
                                        ref: sel.canonical,
                                        prefill: xrefLinkNotePrefill(target),
                                      }),
                                    )
                                    .children(icon(h, I.note, 12)),
                                  blamePill(
                                    h,
                                    x.blame,
                                    x.line,
                                    isInlineBacklink ? undefined : x.endLine,
                                    x.sourceFile,
                                    isEditableSourceFile(model.layers, x.sourceFile),
                                    [activeHumanActor(model), doc.header.by],
                                  ),
                                ),
                              ),
                              h.button
                                .class("xref-note-preview")
                                .attr("type", "button")
                                .attr("title", `Compare ${humanRefLabel(sel.canonical)} and ${humanRefLabel(target)}`)
                                .on(
                                  "click",
                                  Msg.OpenXrefPreview({
                                    anchorRef: sel.canonical,
                                    targetRef: target,
                                    targetRole,
                                  }),
                                )
                                .children(
                                  h.span.class("xref-note-preview-text").children(
                                    linkedNotes[0].direction === "target"
                                      ? `${humanRefLabel(linkedNotes[0].note.ref)}: ${firstSnippet}`
                                      : firstSnippet,
                                  ),
                                  linkedNotes.length > 1
                                    ? h.span
                                        .class("xref-note-preview-more")
                                        .children(`+${linkedNotes.length - 1}`)
                                    : null,
                                ),
                            );
                          };

                          return h.div.class("study-xref-list").children(
                            compactEntries.length > 0
                              ? h.div.class("study-xref-flow").children(...compactEntries.map(renderCompactChip))
                              : null,
                            ...linkedEntries.map(renderLinkedRow),
                          );
                        })()
                      : null,
                    selRules.length > 0
                      ? h.div.class("study-rules-list").children(
                          ...selRules.map((rm) => {
                            const pendingAi = isUnverifiedAi(rm.blame);
                            const canMutate = isEditableSourceFile(model.layers, rm.sourceFile);
                            const ruleDef =
                              doc.rules.find(
                                (r) =>
                                  r.line === rm.line &&
                                  (r.sourceFile ?? undefined) === (rm.sourceFile ?? undefined) &&
                                  r.name === rm.ruleName,
                              ) ?? doc.rules.find((r) => r.name === rm.ruleName);
                            const viaActor = rm.blame.via
                              ? formatActorDisplay(rm.blame.via, { compactAi: true })
                              : formatActorDisplay(rm.blame.by, { compactAi: true });
                            return h.span
                              .key(rm.id)
                              .class("study-rule-chip", pendingAi && "is-ai")
                              .children(
                                h.span.class(`dot dot-xs dot-${rm.style}`),
                                h.span.class("rule-label").children(rm.ruleName ?? "Rule"),
                                !canMutate && ruleDef
                                  ? renderSendToLeafControl(h, model, {
                                      artifactKey: `rule:${rm.sourceFile ?? ""}:${ruleDef.line}:${ruleDef.name}`,
                                      sourceFile: rm.sourceFile,
                                      compact: true,
                                      buildMsg: (targetId) =>
                                        Msg.SendArtifactToLeaf({
                                          artifactKey: `rule:${rm.sourceFile ?? ""}:${ruleDef.line}:${ruleDef.name}`,
                                          targetId,
                                          kind: "rule",
                                          ref: "",
                                          ruleName: ruleDef.name,
                                          whereExpr: ruleDef.whereExpr,
                                          style: ruleDef.style ?? rm.style,
                                          tags: [...ruleDef.tags],
                                          applyTags: [...ruleDef.applyTags],
                                          by: ruleDef.blame.by,
                                          date: ruleDef.blame.date ?? null,
                                          verifiedBy: ruleDef.blame.verifiedBy ?? null,
                                          verifiedDate: ruleDef.blame.verifiedDate ?? null,
                                          originFile: rm.sourceFile ?? null,
                                        }),
                                    })
                                  : null,
                                pendingAi
                                  ? h.span
                                      .class("study-chip-ai")
                                      .attr("title", `${viaActor} (proposed rule)`)
                                      .children(viaActor)
                                  : null,
                                pendingAi && canMutate
                                  ? h.button
                                      .class("study-chip-verify")
                                      .attr("type", "button")
                                      .attr("aria-label", `Verify rule ${rm.ruleName ?? ""}`)
                                      .attr("title", "Verify AI rule as your own")
                                      .on(
                                        "click",
                                        Msg.VerifyLine({
                                          line: rm.line,
                                          sourceFile: rm.sourceFile ?? null,
                                        }),
                                      )
                                      .children(icon(h, I.check, 11))
                                  : null,
                                canMutate
                                  ? h.button
                                      .class("study-chip-dismiss")
                                      .attr("type", "button")
                                      .attr("aria-label", `Remove rule ${rm.ruleName ?? ""}`)
                                      .attr("title", pendingAi ? "Dismiss AI rule" : "Remove rule")
                                      .on(
                                        "click",
                                        Msg.DeleteLines({
                                          startLine: rm.line,
                                          endLine: rm.endLine,
                                          sourceFile: rm.sourceFile ?? null,
                                        }),
                                      )
                                      .children(icon(h, I.close, 10))
                                  : null,
                              );
                          }),
                        )
                      : null,
                    orderedSelStrongs.length > 0
                      ? (() => {
                          const isStrongsRuleOpen = activeQuickRule?.mode === "strongs";
                          const isExpanded =
                            model.strongsExpandedRef === sel.canonical || isStrongsRuleOpen;
                          return h.div.class("verse-strongs-section").children(
                            h.button
                              .key("ds:more")
                              .class("strongs-disclosure-btn", isExpanded && "is-open")
                              .attr("type", "button")
                              .attr("aria-expanded", isExpanded ? "true" : "false")
                              .on("click", Msg.ToggleStrongsExpand({ ref: sel.canonical }))
                              .children(
                                h.span.class("strongs-disclosure-label").children("Original language"),
                                h.span.class("strongs-disclosure-meta").children(
                                  icon(h, isExpanded ? I.caret : I.chevRight, 12),
                                ),
                              ),
                            isExpanded
                              ? h.div.class("verse-strongs").children(
                                  ...orderedSelStrongs.map((code) => {
                                    const s = STRONGS_BY_CODE.get(code);
                                    const anchorWord = strongsAnchorWordForSelection(
                                      code,
                                      sel.verses,
                                      model.translation,
                                    );
                                    const isRuleOpen =
                                      activeQuickRule?.mode === "strongs" &&
                                      activeQuickRule.strongsCode === code;
                                    const isMatched = matchedPhraseStrongs?.entry.code === code;
                                    const tooltip = s
                                      ? `${code} ${s.lemma} (${s.translit}) — ${s.definition ? `${s.definition} (${s.gloss})` : s.gloss}`
                                      : `${code} — click to inspect & create highlight rule`;
                                    return h.button
                                      .key(`ds:${code}`)
                                      .class("strongs-btn", isRuleOpen && "is-active", isMatched && "is-matched")
                                      .attr("type", "button")
                                      .attr("title", tooltip)
                                      .on(
                                        "click",
                                        Msg.OpenQuickRule({
                                          mode: "strongs",
                                          strongsCode: code,
                                          phrase: isMatched ? model.selectedPhrase : null,
                                        }),
                                      )
                                      .children(
                                        anchorWord
                                          ? h.span.class("strongs-word").children(anchorWord)
                                          : null,
                                        s
                                          ? h.span.class("strongs-lemma").children(s.lemma)
                                          : null,
                                        h.span.class("strongs-code").children(code),
                                      );
                                  }),
                                )
                              : null,
                          );
                        })()
                      : null,
                  )
                : null,
              // Whisper-quiet inline Strong's Lexicon & Quick Rule card (directly underneath Strong's list)
              activeQuickRule && quickRuleInfo
                ? h.div.class("quick-rule-strip").children(
                    h.div.class("qrs-top").children(
                      h.div.class("qrs-title-wrap").children(
                        h.span.class("qrs-kicker").children(
                          existingQuickRule
                            ? "Active rule"
                            : activeQuickRule.mode === "strongs"
                              ? "Lexicon"
                              : "Rule",
                        ),
                        h.span.class("qrs-title").children(quickRuleInfo.labelText),
                        h.span.class("qrs-count").children(
                          `${quickRuleInfo.matchCount.toLocaleString()} ${quickRuleInfo.matchCount === 1 ? "verse" : "verses"}`,
                        ),
                      ),
                      h.button
                        .class("qrs-close")
                        .attr("type", "button")
                        .attr("aria-label", "Close quick rule")
                        .on("click", Msg.CloseQuickRule())
                        .children(icon(h, I.close, 13)),
                    ),
                    quickRuleInfo.definitionText || quickRuleInfo.glossText || quickRuleInfo.derivationText
                      ? h.div.class("qrs-lexicon").children(
                          quickRuleInfo.definitionText
                            ? h.p.class("qrs-def").children(quickRuleInfo.definitionText)
                            : quickRuleInfo.glossText
                              ? h.p.class("qrs-def").children(quickRuleInfo.glossText)
                              : null,
                          quickRuleInfo.glossText &&
                          quickRuleInfo.definitionText &&
                          quickRuleInfo.glossText.toLowerCase() !==
                            quickRuleInfo.definitionText.replace(/\.$/, "").toLowerCase()
                            ? h.div.class("qrs-lex-meta").children(
                                h.span.class("qrs-lex-label").children("Rendered"),
                                h.span.class("qrs-lex-val").children(quickRuleInfo.glossText),
                              )
                            : null,
                          quickRuleInfo.derivationText
                            ? h.div.class("qrs-lex-meta").children(
                                h.span.class("qrs-lex-label").children("Origin"),
                                h.span.class("qrs-lex-val").children(quickRuleInfo.derivationText),
                              )
                            : null,
                          quickRuleInfo.rootLinks.length > 0
                            ? h.div.class("qrs-roots").children(
                                ...quickRuleInfo.rootLinks.map((root) =>
                                  h.button
                                    .key(`qroot:${root.code}`)
                                    .class("qrs-root-btn")
                                    .attr("type", "button")
                                    .attr("title", `Inspect root ${root.code} (${root.translit} — ${root.gloss})`)
                                    .on(
                                      "click",
                                      Msg.OpenQuickRule({
                                        mode: "strongs",
                                        strongsCode: root.code,
                                        phrase: null,
                                      }),
                                    )
                                    .children(`${root.code} ${root.lemma} — ${root.gloss}`),
                                ),
                              )
                            : null,
                        )
                      : null,
                    h.div.class("qrs-controls").children(
                      activeQuickRule.strongsCode && activeQuickRule.phrase
                        ? h.div.class("qrs-seg").children(
                            h.button
                              .class("qrs-pill", activeQuickRule.mode === "strongs" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleMode({ mode: "strongs" }))
                              .children(`Strong's ${activeQuickRule.strongsCode}`),
                            h.button
                              .class("qrs-pill", activeQuickRule.mode === "phrase" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleMode({ mode: "phrase" }))
                              .children("Word"),
                          )
                        : null,
                      h.div.class("qrs-seg").children(
                        h.button
                          .class("qrs-pill", activeQuickRule.scope === "all" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetQuickRuleScope({ scope: "all" }))
                          .children("All"),
                        quickRuleInfo.bookLabel
                          ? h.button
                              .class("qrs-pill", activeQuickRule.scope === "book" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleScope({ scope: "book" }))
                              .children(quickRuleInfo.bookLabel)
                          : null,
                        quickRuleInfo.chapterLabel
                          ? h.button
                              .class("qrs-pill", activeQuickRule.scope === "chapter" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleScope({ scope: "chapter" }))
                              .children(quickRuleInfo.chapterLabel)
                          : null,
                      ),
                      h.div.class("qrs-swatches").children(
                        ...SWATCHES.map((st) =>
                          h.button
                            .key(`qr:${st}`)
                            .class(`dot dot-sm dot-${st}`, existingQuickRule?.style === st && "is-current")
                            .attr("type", "button")
                            .attr(
                              "title",
                              existingQuickRule
                                ? `Update rule highlight to ${st}`
                                : `Highlight all ${quickRuleInfo.matchCount} matching verses (${st})`,
                            )
                            .on("click", Msg.ApplyQuickRule({ style: st }))
                            .children(st === "underline" ? "U" : ""),
                        ),
                      ),
                      h.div.class("qrs-actions").children(
                        existingQuickRule
                          ? h.button
                              .class("qrs-ico-btn is-danger")
                              .attr("type", "button")
                              .attr("aria-label", "Remove rule")
                              .attr("title", "Remove this rule from your .leaf file")
                              .on(
                                "click",
                                Msg.DeleteLines({
                                  startLine: existingQuickRule.line,
                                  endLine: existingQuickRule.endLine,
                                  sourceFile: existingQuickRule.sourceFile ?? null,
                                }),
                              )
                              .children(icon(h, I.trash, 13))
                          : null,
                        h.button
                          .class("qrs-ico-btn")
                          .attr("type", "button")
                          .attr("aria-label", "Browse matching verses in Omnibox")
                          .attr(
                            "title",
                            `Browse all matching verses in Omnibox (${formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) || formatShortcutCombo("mod+k")})`,
                          )
                          .on("click", Msg.OmniSetQuery({ query: `verses where ${quickRuleInfo.where}` }))
                          .children(icon(h, I.search, 13)),
                      ),
                    ),
                  )
                : null,
                              ),
                            ]),
                      ]),
                ),
            )
        : null
  );
}
