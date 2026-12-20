import { Command } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import {
  AnimatePrevChapter,
  BuildShareLink,
  CopyToClipboard,
  FlashArrivalSpotlight,
  LoadFullBsb,
  LoadKjv,
  LoadLibraryCatalog,
  LoadSearchPack,
  LoadSkillMd,
  LoadStudyTools,
  NavigateToUrl,
  OpenUrlInNewTab,
  OrderWithWasm,
  ScrollRawToBottom,
} from "../storage";
import { activeSavedView, extractScopedScript, hasEmptyRefBlock, isPrimarySoloRaw } from "./script-scope";
import { applyShortcutOverride, type ShortcutId } from "../core/shortcuts";
import { makeBlankLeafSource } from "../core/github-sync";
import { orderDocument } from "../core/workspace";
import { getCachedLibraryCatalog } from "../core/leaf-library";
import { isWasmReady } from "../core/wasm-bridge";
import { defaultShareTitle, type ShareScopeKind } from "../core/share";
import { parseRef } from "../core/bible";
import { parseDocument } from "../core/parser";
import {
  isFullBsbLoaded,
  isKjvLoaded,
  isSearchPackLoaded,
  nextLoadedChapter,
  prevLoadedChapter,
  VERSE_BY_REF,
} from "../demo-provider";
import { getStudyTools } from "../study-tools-loader";
import {
  type AppCmd,
  type AppHandlerMap,
  type AppUpdate,
  blankStudyAuthorSlug,
  buildJumpToRefTransition,
  consumeRawEscape,
  currentNavOrigin,
  getDerivedWorkspace,
  graphUrlForModel,
  initialStreamFor,
  loadBooksForChapters,
  Msg,
  OmniInputRef,
  type Panel,
  persistCmd,
  persistSourceCmds,
  pushNavBackStack,
  pushOmniHistory,
  ReaderTopRef,
  resetRawEscape,
  resolveArrivalSpotlightVerses,
  resolveLoadedChapterForRef,
  sanitizeAuthorSlug,
  scheduleWarmSearchIndexes,
  ScriptEditorRef,
  updateHumanHeaderActor,
  VerseRef,
} from "./def";
import { openEngraverStep } from "./engraver-modal";
import { resetPillScrollState } from "./gestures";

export const clearSelectionPatch = {
  selAnchor: null,
  selFocus: null,
  isDragging: false,
  selectedPhrase: null,
  editingNoteStart: null,
  editingNoteEnd: null,
  editingNoteDraft: "",
  sentArtifactKeys: [],
  touchHistoryOpen: false,
  strongsExpandedRef: null,
  quickRule: null,
  xrefPreview: null,
  inlineDraft: "",
  inlineCompleteOpen: false,
};

export function enterReaderFromRaw($: AppUpdate) {
  resetRawEscape();
  resetPillScrollState(true);
  return $.evolve({
    viewMode: "reader" as const,
    pillHidden: false,
    findOpen: false,
    findNotice: null,
    rawFormatNotice: null,
    openPanel:
      $.model.openPanel === "order"
        ? ("none" as const)
        : $.model.openPanel,
    chapterPickerBook: null,
    editorFocused: false,
    editorCompleteOpen: false,
    editorCompleteManual: false,
    editorCompleteIndex: 0,
  });
}

export type ShellMsgTag = "TogglePanel" | "SetViewMode" | "RawEscape" | "SetDockEdge" | "PickChapterBook" | "ClosePanels" | "SelectChapter" | "JumpToRef" | "ClearArrivalSpotlight" | "NavBack" | "NavForward" | "AppendNextChapter" | "PrependPrevChapter" | "ScrollViewportChanged" | "OpenShareModal" | "CloseShareModal" | "SetShareScope" | "SetShareQuery" | "SetShareTitle" | "ToggleSharePreview" | "ShareLinkBuilt" | "CopyShareLink" | "OpenSharePreview" | "DismissWelcome" | "PreviewChapterStarter" | "DismissChapterStarter" | "RestoreChapterStarter" | "FileDropHover" | "OpenGraphView" | "OpenRoute" | "OpenExternalUrl" | "StartBlankStudy" | "SetTranslation" | "SetV11n" | "SetLayout" | "SetMarginNotes" | "SetFont" | "SetTheme" | "ToggleTheme" | "AuthorDraftInput" | "CommitAuthor" | "StartRecordShortcut" | "CancelRecordShortcut" | "SetShortcutBinding" | "ResetShortcuts" | "DataHydrated" | "Noop";

export const shellHandlers: AppHandlerMap<ShellMsgTag> = {
  TogglePanel: ($, { panel }) => {
    const isClosingSpaces =
      panel === "spaces" && ($.model.openPanel === "spaces" || $.model.openPanel === "spaces-sheet");
    const next: Panel = isClosingSpaces || $.model.openPanel === panel ? "none" : panel;
    resetPillScrollState(false);
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const step = $.evolve({
      openPanel: next,
      pillHidden: false,
      arrivalSpotlightVerses: next !== "none" ? [] : $.model.arrivalSpotlightVerses,
      chapterPickerBook: null,
      ...(next === "script" ? { scriptTab: "source" as const } : {}),
      ...(next === "spaces" || next === "spaces-sheet"
        ? {
            spacesTab: "spaces" as const,
            spacesExpandedGroups: [],
            libraryQuery: "",
            libraryLoading: !hasCatalog,
            libraryReady: hasCatalog,
            libraryError: null,
          }
        : {}),
      recordingShortcutId: null,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniSaveViewOpen: false,
      omniSaveViewName: "",
      filterPickerOpen: false,
      filterSearch: "",
    });
    const cmds: AppCmd[] = [];
    if ((next === "spaces" || next === "spaces-sheet") && !hasCatalog) {
      cmds.push(
        LoadLibraryCatalog.make({}).pipe(
          Command.map((res) => Msg.LibraryCatalogLoaded({ ok: res.ok, error: res.error })),
        ),
      );
    }
    if (next === "omni") {
      if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
      if (!isSearchPackLoaded()) cmds.push(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())));
      if ($.model.translation === "KJV" && !isKjvLoaded()) {
        cmds.push(LoadKjv.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      scheduleWarmSearchIndexes($.model.translation);
      cmds.push(
        HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
        HtmlCommand.select(OmniInputRef, () => Msg.Noop()),
      );
    }
    if (next === "script") {
      if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      if ($.model.scriptTab === "spec" && $.model.skillMd === null) {
        cmds.push(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))));
      }
    }
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  SetViewMode: ($, { mode, scope }) => {
    resetRawEscape();
    if (mode === "raw") {
      const isPrimarySolo = isPrimarySoloRaw($.model);
      let nextSource = $.model.source;
      const cmds: AppCmd[] = [];
      if (!getStudyTools()) {
        cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      if (isPrimarySolo) {
        const parsedRaw = parseDocument($.model.source);
        const canAutoOrder = parsedRaw.diagnostics.length === 0 && !hasEmptyRefBlock($.model.source);
        if (canAutoOrder) {
          if (isWasmReady()) {
            try {
              nextSource = orderDocument($.model.source, $.model.orderMode);
            } catch {
              // Keep existing source if ordering fails
            }
          } else {
            cmds.push(
              OrderWithWasm.make({
                source: $.model.source,
                mode: $.model.orderMode,
                openScript: false,
              }).pipe(Command.map((res) => Msg.OrderedSource(res))),
            );
          }
        }
      }
      const nextScope = scope ?? $.model.scriptScope;
      const scopeChanged = nextScope !== $.model.scriptScope;
      const viewQuery = nextScope === "view" ? (activeSavedView($.model)?.query ?? null) : null;
      const effectiveScope = nextScope === "view" && !viewQuery ? ("all" as const) : nextScope;
      const jumpBottom = isPrimarySolo && $.model.orderMode === "recent";
      const activeText =
        !jumpBottom
          ? ""
          : effectiveScope === "all"
            ? nextSource
            : extractScopedScript(nextSource, effectiveScope, $.model.currentChapter, viewQuery, $.model.translation).text;
      if (jumpBottom) {
        cmds.push(ScrollRawToBottom.make({ smooth: false, focus: true }));
      }
      const step = $.evolve({
        viewMode: "raw",
        scriptScope: effectiveScope,
        pillHidden: false,
        arrivalSpotlightVerses: [],
        source: nextSource,
        chapterEditorDraft: nextSource !== $.model.source || scopeChanged ? null : $.model.chapterEditorDraft,
        editorCursor: jumpBottom ? activeText.length : 0,
        rawWindowStart: 0,
        openPanel: "none",
        chapterPickerBook: null,
        selAnchor: null,
        selFocus: null,
        isDragging: false,
        recordingShortcutId: null,
        editorCompleteOpen: false,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
        editorCursors: [],
        multiBatchNotice: null,
      });
      return cmds.length > 0 ? step.run(...cmds) : step;
    }
    return enterReaderFromRaw($);
  },
  RawEscape: ($, { nowMs }) => {
    if ($.model.viewMode !== "raw") {
      resetRawEscape();
      return $.evolve(clearSelectionPatch);
    }
    if (consumeRawEscape(nowMs)) {
      const step = enterReaderFromRaw($);
      return $.model.editorFocused
        ? step.run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop()))
        : step;
    }
    const step = $.evolve({
      ...clearSelectionPatch,
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    });
    return $.model.editorFocused
      ? step.run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop()))
      : step;
  },
  SetDockEdge: ($, { edge }) => {
    if ($.model.dockEdge === edge) return $.model;
    resetPillScrollState(true);
    return $.evolve({
      dockEdge: edge,
      pillHidden: false,
    }).run(persistCmd({ ...$.model, dockEdge: edge }));
  },
  PickChapterBook: ($, { book }) => $.evolve({ chapterPickerBook: book }),
  ClosePanels: ($) => {
    resetRawEscape();
    const nextHistory =
      $.model.openPanel === "omni"
        ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
        : [...$.model.omniHistory];
    const historyChanged =
      nextHistory.length !== $.model.omniHistory.length ||
      nextHistory.some((h, i) => h !== $.model.omniHistory[i]);
    const step = $.evolve({
      openPanel: "none",
      chapterPickerBook: null,
      spacesExpandedGroups: [],
      libraryDownloadingId: null,
      recordingShortcutId: null,
      omniHistory: nextHistory,
      selAnchor: $.model.openPanel === "none" ? null : $.model.selAnchor,
      selFocus: $.model.openPanel === "none" ? null : $.model.selFocus,
      isDragging: false,
      omniCompleteOpen: false,
      omniSaveViewOpen: false,
      omniSaveViewName: "",
      filterPickerOpen: false,
      filterSearch: "",
      editorCompleteOpen: false,
      editorCompleteManual: false,
    });
    return historyChanged ? step.run(persistCmd({ ...$.model, omniHistory: nextHistory })) : step;
  },
  SelectChapter: ($, { chapter }) => {
    resetPillScrollState(true);
    const stream = initialStreamFor(chapter);
    const nextHistory =
      $.model.openPanel === "omni"
        ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
        : [...$.model.omniHistory];
    const nextBackStack = pushNavBackStack($.model.navBackStack, currentNavOrigin($.model), chapter, null);
    const next = { ...$.model, currentChapter: chapter, omniHistory: nextHistory };
    const cmds: AppCmd[] = [
      ...($.model.viewMode === "reader"
        ? [HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop())]
        : []),
      persistCmd(next),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    return $.evolve({
      visibleChapters: stream,
      currentChapter: chapter,
      pillHidden: false,
      pendingScrollRef: null,
      arrivalSpotlightVerses: [],
      rawWindowStart: 0,
      chapterEditorDraft: $.model.currentChapter === chapter ? $.model.chapterEditorDraft : null,
      omniHistory: nextHistory,
      navBackStack: nextBackStack,
      navForwardStack: [],
      openPanel: "none",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },
  JumpToRef: ($, { ref }) => {
    const res = buildJumpToRefTransition($.model, ref);
    if (!res) return $.model;
    resetPillScrollState(true);
    return $.evolve(res.patch).run(...res.cmds);
  },
  ClearArrivalSpotlight: ($, { nonce }) => {
    if ($.model.arrivalSpotlightVerses.length === 0) return $.model;
    if (nonce !== undefined && $.model.arrivalSpotlightNonce !== nonce) return $.model;
    return $.evolve({ arrivalSpotlightVerses: [] });
  },
  NavBack: ($) => {
    if ($.model.navBackStack.length === 0) return $.model;
    resetPillScrollState(true);
    const target = $.model.navBackStack[$.model.navBackStack.length - 1];
    const nextBack = $.model.navBackStack.slice(0, -1);
    const cur = currentNavOrigin($.model);
    const nextFwd = pushNavBackStack($.model.navForwardStack, cur, target.chapter, target.ref);
    const stream = initialStreamFor(target.chapter);
    const targetVerse = target.ref ? (resolveLoadedChapterForRef(target.ref)?.vStart ?? null) : null;
    const canScrollVerseNow = targetVerse !== null && VERSE_BY_REF.has(targetVerse);
    const spotlightVerses = targetVerse !== null ? resolveArrivalSpotlightVerses(target.ref) : [];
    const nextSpotlightNonce =
      spotlightVerses.length > 0 ? $.model.arrivalSpotlightNonce + 1 : $.model.arrivalSpotlightNonce;
    const nextModel = { ...$.model, currentChapter: target.chapter };
    const cmds: AppCmd[] = [
      canScrollVerseNow
        ? HtmlCommand.scrollIntoView(VerseRef.at(targetVerse!), () => Msg.Noop(), { block: "center" })
        : HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
      persistCmd(nextModel),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    if (spotlightVerses.length > 0 && canScrollVerseNow) {
      cmds.push(
        FlashArrivalSpotlight.make({ nonce: nextSpotlightNonce }).pipe(
          Command.map((nonce) => Msg.ClearArrivalSpotlight({ nonce })),
        ),
      );
    }
    return $.evolve({
      visibleChapters: stream,
      currentChapter: target.chapter,
      pillHidden: false,
      pendingScrollRef: targetVerse && !canScrollVerseNow ? targetVerse : null,
      arrivalSpotlightVerses: [...spotlightVerses],
      arrivalSpotlightNonce: nextSpotlightNonce,
      chapterEditorDraft: $.model.currentChapter === target.chapter ? $.model.chapterEditorDraft : null,
      navBackStack: nextBack,
      navForwardStack: nextFwd,
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      xrefPreview: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },
  NavForward: ($) => {
    if ($.model.navForwardStack.length === 0) return $.model;
    resetPillScrollState(true);
    const target = $.model.navForwardStack[$.model.navForwardStack.length - 1];
    const nextFwd = $.model.navForwardStack.slice(0, -1);
    const cur = currentNavOrigin($.model);
    const nextBack = pushNavBackStack($.model.navBackStack, cur, target.chapter, target.ref);
    const stream = initialStreamFor(target.chapter);
    const targetVerse = target.ref ? (resolveLoadedChapterForRef(target.ref)?.vStart ?? null) : null;
    const canScrollVerseNow = targetVerse !== null && VERSE_BY_REF.has(targetVerse);
    const spotlightVerses = targetVerse !== null ? resolveArrivalSpotlightVerses(target.ref) : [];
    const nextSpotlightNonce =
      spotlightVerses.length > 0 ? $.model.arrivalSpotlightNonce + 1 : $.model.arrivalSpotlightNonce;
    const nextModel = { ...$.model, currentChapter: target.chapter };
    const cmds: AppCmd[] = [
      canScrollVerseNow
        ? HtmlCommand.scrollIntoView(VerseRef.at(targetVerse!), () => Msg.Noop(), { block: "center" })
        : HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
      persistCmd(nextModel),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    if (spotlightVerses.length > 0 && canScrollVerseNow) {
      cmds.push(
        FlashArrivalSpotlight.make({ nonce: nextSpotlightNonce }).pipe(
          Command.map((nonce) => Msg.ClearArrivalSpotlight({ nonce })),
        ),
      );
    }
    return $.evolve({
      visibleChapters: stream,
      currentChapter: target.chapter,
      pillHidden: false,
      pendingScrollRef: targetVerse && !canScrollVerseNow ? targetVerse : null,
      arrivalSpotlightVerses: [...spotlightVerses],
      arrivalSpotlightNonce: nextSpotlightNonce,
      chapterEditorDraft: $.model.currentChapter === target.chapter ? $.model.chapterEditorDraft : null,
      navBackStack: nextBack,
      navForwardStack: nextFwd,
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      xrefPreview: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },

  // Infinite scroll: seamlessly append next chapter or prepend previous chapter
  AppendNextChapter: ($) => {
    const last = $.model.visibleChapters[$.model.visibleChapters.length - 1];
    if (!last) return $.model;
    const next = nextLoadedChapter(last);
    if (!next || $.model.visibleChapters.includes(next)) return $.model;
    const step = $.evolve({
      visibleChapters: [...$.model.visibleChapters, next],
    });
    const cmds = loadBooksForChapters([next], $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  PrependPrevChapter: ($) => {
    const first = $.model.visibleChapters[0];
    if (!first) return $.model;
    const prev = prevLoadedChapter(first);
    if (!prev || $.model.visibleChapters.includes(prev)) return $.model;
    resetPillScrollState(true);
    const step = $.evolve({
      visibleChapters: [prev, ...$.model.visibleChapters],
      currentChapter: prev,
      pillHidden: false,
    });
    const cmds: AppCmd[] = [
      ...loadBooksForChapters([prev], $.model.translation),
      AnimatePrevChapter.make({ chapter: prev }),
    ];
    return step.run(...cmds);
  },
  ScrollViewportChanged: ($, { chapter, pillHidden }) =>
    $.model.currentChapter === chapter && $.model.pillHidden === pillHidden
      ? $.model
      : $.evolve({
          currentChapter: chapter,
          pillHidden,
        }),

  // Effortless drag-to-select multiple verses in sequence (plus Shift+Click!)
  OpenShareModal: ($, { scope: optScope, query: optQuery, forceLink }) => {
    const ws = getDerivedWorkspace(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.primaryEnabled,
      $.model.visibleChapters,
    );
    // If a user tries to share without any notes (and didn't explicitly pick the Read-only link tab),
    // assume they want to share a verse or passage card from the current chapter.
    if (!forceLink && ws.allNotes.length === 0) {
      return openEngraverStep($, { mode: "passage", chapter: $.model.currentChapter });
    }
    const scope: ShareScopeKind = optScope ?? "full";
    const defaultQuery = `artifacts where ref in ${$.model.currentChapter}`;
    const nextQuery = optQuery !== undefined && optQuery.trim() ? optQuery : defaultQuery;
    const effectiveQ =
      scope === "query"
        ? nextQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const docTitle = ws.doc.header.title;
    const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      openPanel: "none",
      engraveOpen: false,
      shareModalOpen: true,
      shareScope: scope,
      shareQuery: nextQuery,
      shareTitle: nextTitle,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareUrl: null,
      shareHashChars: 0,
      shareTooLarge: false,
      shareSummary: "",
      sharePreviewLeaf: "",
      sharePreviewOpen: false,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: nextTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  CloseShareModal: ($) => $.evolve({ shareModalOpen: false, shareCopied: false }),
  SetShareScope: ($, { scope }) => {
    const nextQuery =
      scope === "query" && !$.model.shareQuery.trim()
        ? `artifacts where ref in ${$.model.currentChapter}`
        : $.model.shareQuery;
    const effectiveQ =
      scope === "query"
        ? nextQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const docTitle = parseDocument($.model.source).header.title;
    const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareScope: scope,
      shareQuery: nextQuery,
      shareTitle: nextTitle,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: nextTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  SetShareQuery: ($, { value }) => {
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareScope: "query",
      shareQuery: value,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: value,
        titleOverride: $.model.shareTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  SetShareTitle: ($, { value }) => {
    const scope = $.model.shareScope;
    const effectiveQ =
      scope === "query"
        ? $.model.shareQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareTitle: value,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: value,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  ToggleSharePreview: ($) => $.evolve({ sharePreviewOpen: !$.model.sharePreviewOpen }),
  ShareLinkBuilt: ($, res) => {
    if (res.requestSeq !== $.model.shareReqSeq) return $.model;
    return $.evolve({
      shareBuilding: false,
      shareUrl: res.ok ? res.url : null,
      shareHashChars: res.hashChars,
      shareTooLarge: res.tooLarge,
      shareSummary: res.summary,
      sharePreviewLeaf: res.leafSource,
      shareError: res.ok ? null : res.error,
    });
  },
  CopyShareLink: ($) => {
    const url = $.model.shareUrl;
    if (!url || $.model.shareTooLarge) return $.model;
    return $.evolve({ shareCopied: true }).run(CopyToClipboard.make({ text: url }));
  },
  OpenSharePreview: ($) => {
    const url = $.model.shareUrl;
    if (!url || $.model.shareTooLarge) return $.model;
    return $.run(OpenUrlInNewTab.make({ url }));
  },
  DismissWelcome: ($) => $.evolve({ welcomeDismissed: true }),
  PreviewChapterStarter: ($, { chapter, starterId, ref }) => {
    const cur = $.model.previewedStarter;
    const isSame = cur !== null && cur.chapter === chapter && cur.starterId === starterId;
    if (isSame) return $.evolve({ previewedStarter: null });
    const step = $.evolve({ previewedStarter: { chapter, starterId } });
    const parsed = parseRef(ref);
    if (!parsed) return step;
    const targetChap = `${parsed.book}.${parsed.chapter ?? 1}`;
    const cmds = loadBooksForChapters([targetChap], $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  DismissChapterStarter: ($, { chapter }) => {
    const nextPreview =
      $.model.previewedStarter?.chapter === chapter ? null : $.model.previewedStarter;
    return $.model.dismissedChapterStarters.includes(chapter)
      ? $.evolve({ previewedStarter: nextPreview })
      : $.evolve({
          dismissedChapterStarters: [...$.model.dismissedChapterStarters, chapter],
          previewedStarter: nextPreview,
        });
  },
  RestoreChapterStarter: ($, { chapter }) =>
    $.evolve({
      dismissedChapterStarters: $.model.dismissedChapterStarters.filter((c) => c !== chapter),
      openPanel: $.model.openPanel === "omni" ? "none" : $.model.openPanel,
    }),
  FileDropHover: ($, { active }) => $.evolve({ fileDropActive: active }),
  OpenGraphView: ($, { tab }) => {
    const url = graphUrlForModel($.model, tab);
    return $.run(persistCmd($.model), NavigateToUrl.make({ url }));
  },
  OpenRoute: ($, { url }) => $.run(persistCmd($.model), NavigateToUrl.make({ url })),
  OpenExternalUrl: ($, { url }) =>
    $.model.openPanel === "omni"
      ? $.evolve({ openPanel: "none" }).run(OpenUrlInNewTab.make({ url }))
      : $.run(OpenUrlInNewTab.make({ url })),
  StartBlankStudy: ($) => {
    const blank = makeBlankLeafSource(blankStudyAuthorSlug($.model));
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: blank, layers: [], presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: blank,
      layers: [],
      presetId: "saved",
      chapterEditorDraft: null,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  SetTranslation: ($, { translation }) => {
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, translation }),
      ...(translation === "KJV" ? loadBooksForChapters($.model.visibleChapters, "KJV") : []),
    ];
    return $.evolve({ translation }).run(...cmds);
  },
  SetV11n: ($, { v11n }) =>
    $.evolve({ viewV11n: v11n }).run(persistCmd({ ...$.model, viewV11n: v11n })),
  SetLayout: ($, { layout }) =>
    $.evolve({ layout }).run(persistCmd({ ...$.model, layout })),
  SetMarginNotes: ($, { mode }) =>
    $.evolve({ marginNotes: mode }).run(
      persistCmd({ ...$.model, marginNotes: mode }),
    ),
  SetFont: ($, { font }) => $.evolve({ font }).run(persistCmd({ ...$.model, font })),
  SetTheme: ($, { theme }) => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("theme-ink", theme === "ink");
    }
    return $.evolve({ theme }).run(persistCmd({ ...$.model, theme }));
  },
  ToggleTheme: ($) => {
    const nextTheme = $.model.theme === "paper" ? "ink" : "paper";
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("theme-ink", nextTheme === "ink");
    }
    return $.evolve({ theme: nextTheme, openPanel: "none" }).run(
      persistCmd({ ...$.model, theme: nextTheme }),
    );
  },
  AuthorDraftInput: ($, { value }) => $.evolve({ authorDraft: value }),
  CommitAuthor: ($) => {
    const slug = sanitizeAuthorSlug($.model.authorDraft);
    const nextSource = slug ? updateHumanHeaderActor($.model.source, `human:${slug}`) : $.model.source;
    const sourceChanged = nextSource !== $.model.source;
    const nextRev = sourceChanged ? $.model.syncEditRev + 1 : $.model.syncEditRev;
    const nextModel = {
      ...$.model,
      authorId: slug,
      authorDraft: slug,
      source: nextSource,
      presetId: sourceChanged ? "saved" : $.model.presetId,
      syncEditRev: nextRev,
    };
    return $.evolve({
      authorId: slug,
      authorDraft: slug,
      source: nextSource,
      presetId: nextModel.presetId,
      syncEditRev: nextRev,
    }).run(...(sourceChanged ? persistSourceCmds($.model, nextModel, nextRev) : [persistCmd(nextModel)]));
  },
  StartRecordShortcut: ($, { id }) =>
    $.evolve({
      recordingShortcutId: $.model.recordingShortcutId === id ? null : id,
    }),
  CancelRecordShortcut: ($) => $.evolve({ recordingShortcutId: null }),
  SetShortcutBinding: ($, { id, combo }) => {
    const nextBindings = applyShortcutOverride($.model.keybindings, id as ShortcutId, combo);
    return $.evolve({
      keybindings: nextBindings,
      recordingShortcutId: null,
    }).run(persistCmd({ ...$.model, keybindings: nextBindings }));
  },
  ResetShortcuts: ($) =>
    $.evolve({
      keybindings: {},
      recordingShortcutId: null,
    }).run(persistCmd({ ...$.model, keybindings: {} })),
  DataHydrated: ($) => {
    scheduleWarmSearchIndexes($.model.translation);
    const pending = $.model.pendingScrollRef;
    if (pending && VERSE_BY_REF.has(pending)) {
      const cmds: AppCmd[] = [
        HtmlCommand.scrollIntoView(VerseRef.at(pending), () => Msg.Noop(), { block: "center" }),
      ];
      if ($.model.arrivalSpotlightVerses.length > 0) {
        cmds.push(
          FlashArrivalSpotlight.make({ nonce: $.model.arrivalSpotlightNonce }).pipe(
            Command.map((nonce) => Msg.ClearArrivalSpotlight({ nonce })),
          ),
        );
      }
      return $.evolve({ dataRev: $.model.dataRev + 1, pendingScrollRef: null }).run(...cmds);
    }
    return $.evolve({ dataRev: $.model.dataRev + 1 });
  },
  Noop: ($) => $.model,
};
