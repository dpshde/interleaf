import { Command, Subscription } from "effect/ui";
import { HtmlCommand, HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
import {
  type AccountEvent,
  FetchLiveSpace,
  HydrateVault,
  LoadRouteBibleSuggestions,
  LoadStudyTools,
  loadSavedWorkspace,
  normalizeSavedOrderMode,
} from "./storage";
import { detectIncomingLiveSpaceUrl } from "./core/live-spaces";
import { parseIncomingLibraryLink } from "./core/leaf-library";
import {
  eventToShortcutCombo,
  formatShortcutCombo,
  parseShortcutCombo,
  resolveShortcutCombo,
  SHORTCUT_CATEGORIES,
  SHORTCUT_COMMANDS,
  type ShortcutId,
} from "./core/shortcuts";
import { formatActorDisplay } from "./core/actor-display";
import { accountProviderLabel, isRouteBibleHosted, loadSavedAccountGrant } from "./core/account-sync";
import { sanitizeStudyCommits } from "./core/workspace";
import { PRESETS } from "./core/presets";
import type { ShareScopeKind } from "./core/share";
import {
  BOOK_BY_CODE,
  chapterDisplayTitle,
  displayVerseNumber,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  routeBibleUrl,
  type Translation,
  type VerseEntry,
} from "./core/bible";
import {
  getChapterNoteStarters,
  isChapterHydrated,
  isSuggestionsLoaded,
  layoutForChapter,
  LOADED_CHAPTER_SET,
  LOADED_CHAPTERS,
  nextLoadedChapter,
  prevLoadedChapter,
  VERSE_BY_REF,
} from "./demo-provider";
import { sanitizeLayerFilename } from "./core/github-sync";
import { type NoteArtifact, type ReadArtifact } from "./core/parser";
import { isUnverifiedAi } from "./core/omnibox-clauses";
import { getStudyTools } from "./study-tools-loader";
import {
  activeHumanActor,
  activeSelection,
  type AppCmd,
  AppDef,
  type AppHandlerMap,
  type AppStep,
  type AppUpdate,
  bookOpenIcon,
  clampDockPos,
  type DockEdge,
  findFirstChapterInSource,
  getDerivedWorkspace,
  I,
  icon,
  initialPreset,
  initialStreamFor,
  interleafBrandIcon,
  isReaderViewActive,
  layersSignature,
  loadBooksForChapters,
  markProgrammaticScroll,
  type Model,
  Msg,
  ReaderTopRef,
  resolveLoadedChapterForRef,
  scrollToChapterCmd,
  VerseRef,
} from "./app/def";
import { makeOmniboxHandlers, renderOmniboxModal } from "./app/omnibox";
import { passageModalHandlers, renderPassageModal } from "./app/passage-modal";
import {
  computeScriptDrawerState,
  isFullScreenScriptPanel,
  renderConvertPreviewModal,
  renderRawTopPill,
  renderRawWorkspace,
  renderScriptDrawer,
  scriptDrawerHandlers,
} from "./app/script-drawer";
import { renderSpacesSheet } from "./app/script-import-export";
import { renderSyncHistoryTab, syncHandlers } from "./app/sync";
import { engraverHandlers, renderEngraverModal } from "./app/engraver-modal";
import { renderTriageModal, triageHandlers } from "./app/triage-modal";
import { loadSavedEngraveOptions } from "./engrave/model";
import "./engrave/engraver.css";

import {
  checkScrollPosition,
  dockEdgeDragStream,
  resolveDockPos,
  resolveNearestDockEdge,
} from "./app/gestures";
import {
  groupChapterBlocksIntoSections,
  renderInlineNote,
  renderInlineVerseText,
  resolveWholeVerseMark,
} from "./app/reader-inline";
import { shellHandlers } from "./app/shell-handlers";

export { resolveDockPos, resolveNearestDockEdge };

const CHAPTERS_BY_BOOK: ReadonlyArray<{
  readonly code: string;
  readonly name: string;
  readonly testament: "OT" | "NT" | "DC";
  readonly chapters: readonly { readonly ref: string; readonly num: number }[];
}> = (() => {
  const map = new Map<string, Array<{ ref: string; num: number }>>();
  for (const ch of LOADED_CHAPTERS) {
    const [code, numStr] = ch.split(".");
    const list = map.get(code) ?? [];
    list.push({ ref: ch, num: Number(numStr) });
    map.set(code, list);
  }
  return Array.from(map.entries()).map(([code, chapters]) => ({
    code,
    name: BOOK_BY_CODE.get(code)?.name ?? code,
    testament: BOOK_BY_CODE.get(code)?.testament ?? "OT",
    chapters,
  }));
})();

const CHAPTERS_BY_BOOK_MAP = new Map(CHAPTERS_BY_BOOK.map((b) => [b.code, b]));
const OT_BOOKS = CHAPTERS_BY_BOOK.filter((b) => b.testament === "OT");
const NT_BOOKS = CHAPTERS_BY_BOOK.filter((b) => b.testament === "NT");


function parseUrlTranslationParam(params: URLSearchParams): Translation | null {
  const raw = (params.get("v") ?? params.get("tr") ?? "").trim().toUpperCase();
  if (raw === "BSB" || raw === "KJV") return raw;
  return null;
}


const dispatchMsg = ($: AppUpdate, msg: Msg): AppStep => {
  const handler = allHandlers[msg._tag] as ($: AppUpdate, m: Msg) => AppStep;
  return handler($, msg);
};

const allHandlers: AppHandlerMap = {
  ...shellHandlers,
  ...makeOmniboxHandlers(dispatchMsg),
  ...passageModalHandlers,
  ...scriptDrawerHandlers,
  ...syncHandlers,
  ...engraverHandlers,
  ...triageHandlers,
};

export const App = AppDef.make({
  init: ($) => {
    const saved = loadSavedWorkspace();
    const incomingLive =
      typeof window !== "undefined" ? detectIncomingLiveSpaceUrl(window.location) : null;
    const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const urlRefParam = urlParams?.get("ref") ?? null;
    const urlOpenLayerRaw = urlParams?.get("openLayer")?.trim() || null;
    const urlOpenLayer = urlOpenLayerRaw ? sanitizeLayerFilename(urlOpenLayerRaw) : null;
    const incomingLibrary = urlOpenLayer ? null : parseIncomingLibraryLink(urlParams);
    if ((urlOpenLayer || incomingLibrary) && typeof window !== "undefined") {
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("openLayer");
        cleanUrl.searchParams.delete("library");
        cleanUrl.searchParams.delete("book");
        cleanUrl.searchParams.delete("mode");
        cleanUrl.searchParams.delete("overlay");
        window.history.replaceState(null, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
      } catch {
        // Ignore restricted history APIs
      }
    }
    const urlTarget = urlRefParam ? resolveLoadedChapterForRef(urlRefParam) : null;
    const urlTranslation = urlParams ? parseUrlTranslationParam(urlParams) : null;
    const startSource = saved?.source ?? initialPreset.source;
    const rawStartLayers = saved?.layers ? [...saved.layers] : [];
    const matchedInitLayer = urlOpenLayer
      ? rawStartLayers.find((l) => sanitizeLayerFilename(l.name) === urlOpenLayer)
      : undefined;
    const startLayers = matchedInitLayer
      ? rawStartLayers.map((l) => ({ ...l, enabled: l.id === matchedInitLayer.id }))
      : rawStartLayers;
    const savedPrimaryEnabled =
      saved?.primaryEnabled === false && startLayers.some((l) => l.enabled) ? false : true;
    const startPrimaryEnabled = matchedInitLayer ? false : savedPrimaryEnabled;
    const startPendingOpenLayer = urlOpenLayer && !matchedInitLayer ? urlOpenLayer : null;
    const baseChapter =
      urlTarget?.chap ??
      (saved?.currentChapter && LOADED_CHAPTER_SET.has(saved.currentChapter)
        ? saved.currentChapter
        : initialPreset.chapter);
    const layerJumpChap =
      matchedInitLayer && !urlTarget
        ? findFirstChapterInSource(
            matchedInitLayer.source,
            baseChapter.split(".")[0]?.toUpperCase() || "",
          )
        : null;
    const startChapter = layerJumpChap ?? baseChapter;
    const startEndChapter = layerJumpChap ? layerJumpChap : (urlTarget?.endChap ?? startChapter);
    const startTranslation = urlTranslation ?? saved?.translation ?? "BSB";
    const startFont = saved?.font ?? "newsreader";
    const savedAccount = loadSavedAccountGrant();
    const savedEngrave = loadSavedEngraveOptions();
    const startCommits =
      saved?.commits && saved.commits.length > 0
        ? sanitizeStudyCommits(saved.commits, layersSignature)
        : [
            {
              id: "c:init",
              message: "Initial study snapshot",
              timestampSec: Math.floor(Date.now() / 1000),
              source: startSource,
              layers: startLayers,
            },
          ];

    const initialModel: Model = {
      presetId: saved ? "saved" : initialPreset.id,
      source: startSource,
      primaryEnabled: startPrimaryEnabled,
      pendingOpenLayer: startPendingOpenLayer,
      pendingLibraryPack: incomingLibrary,
      layers: startLayers,
      commits: startCommits,
      expandedCommitId: null,
      pendingImport: null,
      importMode: "space",
      importSelectedLines: [],
      importPickKind: "all",
      importPickQuery: "",
      importTargetSpaceId: "__primary__",
      importConfirmArmed: false,
      mergePickQuery: "",
      mergePickKind: "all",
      mergeConfirmArmed: false,
      pendingConvert: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      spacesTab: "spaces",
      spacesExpandedGroups: [],
      newSpaceOpen: false,
      newSpaceDraft: "",
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
      followSpaceOpen: false,
      followSpaceDraft: "",
      followSpaceBusy: false,
      followSpaceError: null,
      refreshingLayerId: null,
      pendingFollowBanner: incomingLive
        ? {
            feedUrl: incomingLive.feedUrl,
            host: incomingLive.host,
            title: "Live Space",
            author: "",
            artifactCount: 0,
            bookCount: 0,
            firstChapter: null,
            source: "",
            etag: null,
            loading: true,
            error: null,
          }
        : null,
      pendingDeleteSpaceId: null,
      activeWriteSpaceId: null,
      libraryLoading: false,
      libraryReady: false,
      libraryError: null,
      libraryCategory: "all",
      libraryQuery: "",
      librarySelectedBooks: {},
      libraryDownloadingId: null,
      shareModalOpen: false,
      shareMode: "snapshot",
      shareScope: "full",
      shareQuery: "",
      shareTitle: "",
      shareReqSeq: 0,
      shareBuilding: false,
      shareUrl: null,
      shareHashChars: 0,
      shareTooLarge: false,
      shareSummary: "",
      sharePreviewLeaf: "",
      sharePreviewOpen: false,
      shareError: null,
      shareCopied: false,
      liveShares: [],
      liveSharesLoading: false,
      liveShareBusy: false,
      liveShareCopiedId: null,
      liveShareError: null,
      engraveOpen: false,
      engraveMode: "note",
      engraveNoteId: null,
      engraveChapter: startChapter,
      engravePassageRef: null,
      engraveTheme: savedEngrave.theme,
      engraveShape: savedEngrave.shape,
      engraveShowScripture: savedEngrave.showScripture,
      engraveShowTags: savedEngrave.showTags,
      engraveShowAuthor: savedEngrave.showAuthor,
      engraveIncludeAi: savedEngrave.includeAi,
      engraveReqSeq: 0,
      engraveRendering: false,
      engraveSlides: [],
      engraveStats: "",
      engraveError: null,
      engraveNotice: null,
      triageSkippedKeys: [],
      triageUndoStack: [],
      triageVerifiedCount: 0,
      triageDismissedCount: 0,
      triageNotice: null,
      visibleChapters: initialStreamFor(startChapter, startEndChapter),
      currentChapter: startChapter,
      streamAnchorChapter: startChapter,
      pillHidden: false,
      dockEdge:
        saved?.dockEdge === "top" ||
        saved?.dockEdge === "left" ||
        saved?.dockEdge === "right" ||
        saved?.dockEdge === "bottom"
          ? saved.dockEdge
          : "bottom",
      dockPos: clampDockPos(saved?.dockPos),
      pendingScrollRef: urlTarget?.vStart && !VERSE_BY_REF.has(urlTarget.vStart) ? urlTarget.vStart : null,
      arrivalSpotlightVerses: [],
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      scriptTab: "source",
      scriptScope: "all",
      savedViews: saved?.savedViews
        ? saved.savedViews
            .filter((v) => v && typeof v.id === "string" && typeof v.name === "string" && typeof v.query === "string" && v.query.trim().length > 0)
            .map((v) => ({ id: v.id, name: v.name.trim() || v.query.trim(), query: v.query.trim() }))
        : [],
      activeViewId: null,
      chapterEditorDraft: null,
      selAnchor: urlTarget?.vStart ?? null,
      selFocus: urlTarget?.vEnd ?? null,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteFile: null,
      editingNoteDraft: "",
      sentArtifactKeys: [],
      touchHistoryOpen: false,
      passageRawOpen: false,
      passageRawDraft: "",
      passageRawBase: "",
      passageRawCopied: false,
      passageRawSaved: false,
      strongsExpandedRef: null,
      quickRule: null,
      xrefPreview: null,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      inlineCompleteManual: false,
      inlineCompleteIndex: 0,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniCompleteIndex: 0,
      omniHistory: saved?.omniHistory ? [...saved.omniHistory].slice(0, 8) : [],
      omniSaveViewOpen: false,
      omniSaveViewName: "",
      navBackStack: [],
      navForwardStack: [],
      filterPickerOpen: false,
      filterSearch: "",
      editorCursor: startSource.length,
      rawCanonicalCursor:
        typeof saved?.rawCanonicalCursor === "number" && Number.isFinite(saved.rawCanonicalCursor)
          ? Math.max(0, Math.floor(saved.rawCanonicalCursor))
          : null,
      rawWindowStart: 0,
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      editorCursors: [],
      multiBatchDraft: "",
      multiBatchNotice: null,
      rawRefHover: null,
      rawUrlHover: null,
      findOpen: false,
      findReplaceExpanded: false,
      findQuery: "",
      findReplace: "",
      findCaseSensitive: false,
      findWholeWord: false,
      findUseRegex: false,
      findActiveIndex: 0,
      findNotice: null,
      rawFormatNotice: null,
      guideShowAll: false,
      guideActiveIndex: 0,
      copiedItem: null,
      welcomeDismissed: false,
      fileDropActive: false,
      accountUserId: savedAccount?.userId ?? null,
      accountUserName: savedAccount?.userName ?? null,
      accountStatus: "disconnected",
      accountJustSignedIn: false,
      accountRev: 0,
      accountMarksCount: 0,
      accountNotesCount: 0,
      accountReadsCount: 0,
      accountError: null,
      coldBackupConnected: false,
      coldBackupOwner: null,
      coldBackupRepo: null,
      coldBackupBranch: "main",
      coldBackupPath: "study.leaf",
      coldBackupLastAt: null,
      coldBackupLastCommitSha: null,
      coldBackupBusy: false,
      coldBackupError: null,
      coldBackupCommits: [],
      coldBackupHistoryLoading: false,
      coldBackupHistoryLoaded: false,
      coldBackupDiffRev: 0,
      coldBackupLoadingDiffSha: null,
      emailIngestLoaded: false,
      emailIngestLoading: false,
      emailIngestBusy: false,
      emailIngestEnabled: false,
      emailIngestConfigured: false,
      emailIngestAddress: null,
      emailIngestCopied: false,
      emailIngestRecent: [],
      emailIngestError: null,
      connectHandoffBusy: false,
      connectHandoffSignInUrl: null,
      connectHandoffTerminalCommand: null,
      connectHandoffSshCommand: null,
      connectHandoffCopied: null,
      connectHandoffError: null,
      sshHost: null,
      sshKeysLoaded: false,
      sshKeys: [],
      exportsSectionOpen: false,
      obsFolderName: null,
      obsLastSyncedAt: null,
      obsSyncing: false,
      obsError: null,
      ghOAuthEnabled: false,
      ghOAuthStep: "idle",
      ghLogin: null,
      ghRepos: [],
      ghError: null,
      yvOAuthEnabled: false,
      yvImporting: false,
      mergeConfig: null,
      autoImportNotice: null,
      syncEditRev: 0,
      translation: startTranslation,
      viewV11n: saved?.viewV11n ?? "eng",
      layout: saved?.layout ?? "paragraph",
      marginNotes: saved?.marginNotes ?? "markers",
      theme: saved?.theme ?? "paper",
      font: startFont,
      orderMode: normalizeSavedOrderMode(saved?.orderMode),
      authorId: saved?.authorId ?? "",
      authorDraft: saved?.authorId ?? "",
      keybindings: saved?.keybindings ? { ...saved.keybindings } : {},
      recordingShortcutId: null,
      dataRev: 0,
      skillMd: null,
      dismissedChapterStarters: [],
      previewedStarter: null,
    };

    const cmds: AppCmd[] = [
      HydrateVault.make().pipe(
        Command.map((res) =>
          Msg.VaultHydrated({
            source: res.workspace?.source ?? null,
            ...(res.workspace?.primaryEnabled !== undefined
              ? { primaryEnabled: res.workspace.primaryEnabled }
              : {}),
            ...(typeof res.workspace?.rawCanonicalCursor === "number" &&
            Number.isFinite(res.workspace.rawCanonicalCursor)
              ? { rawCanonicalCursor: Math.max(0, Math.floor(res.workspace.rawCanonicalCursor)) }
              : {}),
            layers: res.workspace?.layers ? [...res.workspace.layers] : [],
            commits: res.commits.length > 0 ? sanitizeStudyCommits(res.commits, layersSignature) : [],
            oauthEnabled: res.oauthEnabled,
            obsidianFolder: res.obsidianFolder,
            account: res.account,
            accountJustSignedIn: res.accountJustSignedIn,
            accountError: res.accountError,
            oauthCode: res.oauthCallback?.code ?? null,
            oauthInstallationId: res.oauthCallback?.installationId ?? null,
            oauthError: res.oauthError,
            yvOAuthEnabled: res.yvOAuthEnabled,
            yvCallback: res.yvCallback
              ? {
                  code: res.yvCallback.code,
                  codeVerifier: res.yvCallback.codeVerifier,
                  redirectUri: res.yvCallback.redirectUri,
                  grantedPermissions: [...res.yvCallback.grantedPermissions],
                }
              : null,
            yvError: res.yvError,
          }),
        ),
      ),
    ];
    if (isReaderViewActive()) {
      if (urlTarget?.vStart && VERSE_BY_REF.has(urlTarget.vStart)) {
        markProgrammaticScroll();
        cmds.push(HtmlCommand.scrollIntoView(VerseRef.at(urlTarget.vStart), () => Msg.Noop(), { block: "center" }));
      } else if (initialModel.visibleChapters[0] !== startChapter) {
        markProgrammaticScroll();
        cmds.push(scrollToChapterCmd(startChapter, initialModel.visibleChapters));
      }
    }
    cmds.push(...loadBooksForChapters(initialModel.visibleChapters, startTranslation));
    if (!isSuggestionsLoaded()) {
      cmds.push(LoadRouteBibleSuggestions.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (startLayers.length > 0 || urlTarget?.vStart) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (incomingLive) {
      cmds.push(
        FetchLiveSpace.make({
          url: incomingLive.feedUrl,
          prevEtag: null,
          intent: "preview",
          layerId: null,
        }).pipe(Command.map((res) => Msg.LiveSpaceFetched(res))),
      );
    }

    return cmds.length > 0 ? $.set(initialModel).run(...cmds) : $.set(initialModel);
  },

  subscriptions: ({ model }) => {
    const shortcutMessageFor = (id: ShortcutId): Msg => {
      switch (id) {
        case "omnibox":
        case "omnibox_slash":
          return Msg.TogglePanel({ panel: "omni" });
        case "chapters":
          return Msg.TogglePanel({ panel: "chapter" });
        case "prev_chapter":
          return Msg.StepChapter({ delta: -1 });
        case "next_chapter":
          return Msg.StepChapter({ delta: 1 });
        case "graph":
          return Msg.OpenGraphView({ tab: "xrefs" });
        case "raw":
          return Msg.SetViewMode({ mode: model.viewMode === "raw" ? "reader" : "raw" });
        case "raw_all":
          return model.viewMode === "raw" && model.scriptScope === "all"
            ? Msg.SetViewMode({ mode: "reader" })
            : Msg.SetViewMode({ mode: "raw", scope: "all" });
        case "script":
          return Msg.TogglePanel({ panel: "script" });
        case "display":
          return Msg.TogglePanel({ panel: "display" });
        case "shortcuts":
          return Msg.TogglePanel({ panel: "shortcuts" });
        case "translation":
          return Msg.SetTranslation({ translation: model.translation === "BSB" ? "KJV" : "BSB" });
        case "theme":
          return Msg.ToggleTheme();
        case "layout":
          return Msg.SetLayout({ layout: model.layout === "paragraph" ? "vbv" : "paragraph" });
        case "mark_read":
          return Msg.MarkReadToday({ ref: model.currentChapter });
        case "triage":
          return model.openPanel === "triage" ? Msg.CloseTriage() : Msg.OpenTriage();
      }
    };

    const userShortcuts: Array<HtmlKeyboard.Shortcut<Msg>> = [];
    for (const cmd of SHORTCUT_COMMANDS) {
      const combo = resolveShortcutCombo(cmd.id, model.keybindings);
      const parsed = parseShortcutCombo(combo);
      if (!parsed) continue;
      const isLetter = /^[a-z]$/i.test(parsed.key);
      userShortcuts.push({
        key: parsed.key,
        mod: parsed.mod || undefined,
        alt: parsed.alt || undefined,
        shift: isLetter ? parsed.shift : parsed.shift ? true : undefined,
        whileTyping: cmd.whileTyping || parsed.mod || undefined,
        whileModal: cmd.whileModal || parsed.mod || undefined,
        message: shortcutMessageFor(cmd.id),
      });
    }

    const recId = model.recordingShortcutId;
    return [
      recId !== null
        ? HtmlSubscription.onDocument(
            "keydown",
            (ev) => {
              if (!isReaderViewActive()) return undefined;
              if (ev.key === "Escape") return Msg.CancelRecordShortcut();
              if (ev.key === "Backspace" || ev.key === "Delete") {
                return Msg.SetShortcutBinding({ id: recId, combo: "" });
              }
              const combo = eventToShortcutCombo(ev);
              return combo ? Msg.SetShortcutBinding({ id: recId, combo }) : undefined;
            },
            { preventDefault: true },
          )
        : HtmlSubscription.onDocument(
            "keydown",
            (() => {
              const tableHandler = HtmlKeyboard.shortcuts([
                ...userShortcuts,
                ...(model.viewMode === "raw" &&
                !model.shareModalOpen &&
                !model.engraveOpen &&
                model.pendingConvert === null &&
                model.openPanel !== "omni"
                  ? [
                      {
                        key: "h",
                        mod: true,
                        whileTyping: true,
                        whileModal: true,
                        message: Msg.OpenScriptFind({ withReplace: true }),
                      },
                      {
                        key: "f",
                        mod: true,
                        whileTyping: true,
                        whileModal: true,
                        message: Msg.OpenScriptFind({ withReplace: false }),
                      },
                    ]
                  : []),
                {
                  key: "Escape",
                  whileTyping:
                    model.xrefPreview !== null ||
                    model.shareModalOpen ||
                    model.engraveOpen ||
                    model.pendingConvert !== null ||
                    model.openPanel === "spaces-sheet" ||
                    isFullScreenScriptPanel(model) ||
                    (model.viewMode === "raw" && (model.findOpen || model.editorCursors.length > 1)),
                  whileModal: true,
                  message:
                    model.pendingConvert !== null
                      ? Msg.CancelPendingConvert()
                      : model.engraveOpen
                        ? Msg.CloseEngraver()
                        : model.shareModalOpen
                          ? Msg.CloseShareModal()
                          : model.xrefPreview !== null
                            ? Msg.CloseXrefPreview()
                            : model.viewMode === "raw" && model.editorCursors.length > 1
                              ? Msg.ClearMultiCursors({})
                              : model.viewMode === "raw" && model.findOpen
                                ? Msg.CloseScriptFind()
                                : model.openPanel === "triage"
                                  ? Msg.CloseTriage()
                                  : model.pendingDeleteSpaceId !== null
                                    ? Msg.CancelDeleteSpace()
                                    : model.renamingSpaceId !== null
                                      ? Msg.CancelRenameSpace()
                                      : model.openPanel === "spaces-sheet" && model.newSpaceOpen
                                        ? Msg.CloseNewSpace()
                                      : model.openPanel === "spaces-sheet" && model.followSpaceOpen
                                        ? Msg.CloseFollowSpace()
                                        : model.importConfirmArmed
                                          ? Msg.SetImportConfirmArmed({ armed: false })
                                          : model.mergeConfirmArmed
                                            ? Msg.SetMergeConfirmArmed({ armed: false })
                                            : model.openPanel === "script" && (model.pendingImport !== null || model.yvImporting)
                                              ? Msg.CancelImport()
                                              : model.openPanel === "script" && model.pasteImportOpen
                                                ? Msg.ClosePasteImport()
                                                : model.openPanel === "script" && model.importError !== null
                                                  ? Msg.DismissImportError()
                                                  : model.openPanel === "script" && model.scriptTab === "merge"
                                                    ? Msg.CloseMergePanel()
                                                    : model.openPanel !== "none"
                                                      ? Msg.ClosePanels()
                                                      : model.viewMode === "raw"
                                                        ? Msg.RawEscape({})
                                                        : Msg.ClearSelection(),
                },
                ...(model.openPanel === "triage"
                  ? [
                      { key: "v", whileTyping: false, whileModal: true, message: Msg.TriageVerifyCurrent() },
                      { key: "Enter", whileTyping: false, whileModal: true, message: Msg.TriageVerifyCurrent() },
                      { key: "d", whileTyping: false, whileModal: true, message: Msg.TriageDismissCurrent() },
                      { key: "Backspace", whileTyping: false, whileModal: true, message: Msg.TriageDismissCurrent() },
                      { key: "s", whileTyping: false, whileModal: true, message: Msg.TriageSkipCurrent() },
                      { key: "ArrowRight", whileTyping: false, whileModal: true, message: Msg.TriageSkipCurrent() },
                      { key: "j", whileTyping: false, whileModal: true, message: Msg.TriageSkipCurrent() },
                      { key: "ArrowLeft", whileTyping: false, whileModal: true, message: Msg.TriagePrevSkipped() },
                      { key: "k", whileTyping: false, whileModal: true, message: Msg.TriagePrevSkipped() },
                      { key: "o", whileTyping: false, whileModal: true, message: Msg.TriageOpenPassage() },
                      { key: "z", whileTyping: false, whileModal: true, message: Msg.TriageUndo() },
                    ]
                  : []),
                ...(model.openPanel === "omni"
                  ? [
                      {
                        key: "Enter",
                        whileTyping: false,
                        whileModal: true,
                        message: Msg.OmniConfirm(),
                      },
                      {
                        key: "ArrowDown",
                        whileTyping: false,
                        whileModal: true,
                        message: Msg.OmniMove({ delta: 1 }),
                      },
                      {
                        key: "ArrowUp",
                        whileTyping: false,
                        whileModal: true,
                        message: Msg.OmniMove({ delta: -1 }),
                      },
                      ...(!model.omniInput.trim() && !model.filterPickerOpen
                        ? [
                            {
                              key: "ArrowRight",
                              whileTyping: false,
                              whileModal: true,
                              message: Msg.OmniMove({ delta: 1 }),
                            },
                            {
                              key: "ArrowLeft",
                              whileTyping: false,
                              whileModal: true,
                              message: Msg.OmniMove({ delta: -1 }),
                            },
                          ]
                        : []),
                    ]
                  : []),
                ...(model.navBackStack.length > 0 && model.openPanel !== "omni"
                  ? [
                      {
                        key: "ArrowLeft",
                        alt: true,
                        whileTyping: false,
                        whileModal: true,
                        message: Msg.NavBack(),
                      },
                    ]
                  : []),
                ...(model.navForwardStack.length > 0 && model.openPanel !== "omni"
                  ? [
                      {
                        key: "ArrowRight",
                        alt: true,
                        whileTyping: false,
                        whileModal: true,
                        message: Msg.NavForward(),
                      },
                    ]
                  : []),
              ]);
              return (ev) => {
                if (!isReaderViewActive()) return undefined;
                if (
                  !ev.defaultPrevented &&
                  !ev.composing &&
                  model.viewMode === "raw" &&
                  !model.shareModalOpen &&
                  !model.engraveOpen &&
                  model.openPanel !== "omni" &&
                  model.openPanel !== "triage"
                ) {
                  const mod = ev.meta !== ev.ctrl;
                  const low = ev.key.toLowerCase();
                  // Check `code` as well as `key` so macOS Option dead-keys ("Ï", "ƒ") fire reliably.
                  if (ev.alt && ev.shift && !ev.meta && !ev.ctrl && (low === "f" || ev.code === "KeyF")) {
                    return Msg.FormatSource();
                  }
                  if (mod && ev.alt && !ev.shift && (low === "f" || ev.code === "KeyF")) {
                    return Msg.OpenScriptFind({ withReplace: true });
                  }
                  if (
                    model.findQuery &&
                    ((mod && !ev.alt && (low === "g" || ev.code === "KeyG")) ||
                      (ev.key === "F3" && !ev.meta && !ev.ctrl && !ev.alt))
                  ) {
                    return Msg.StepScriptFindMatch({ delta: ev.shift ? -1 : 1 });
                  }
                }
                return tableHandler(ev);
              };
            })(),
            { preventDefault: true },
          ),
      HtmlSubscription.onDocument("pointerup", () =>
        isReaderViewActive() ? Msg.DocumentPointerUp() : undefined,
      ),
      HtmlSubscription.onDocument("pointercancel", () =>
        isReaderViewActive() ? Msg.DocumentPointerUp() : undefined,
      ),
      HtmlSubscription.onWindow("scroll", () =>
        checkScrollPosition(
          model.currentChapter,
          model.visibleChapters,
          model.pillHidden,
          model.openPanel !== "none",
        ),
      ),
      HtmlSubscription.onCustomEvent("interleaf:reader-activated", () => Msg.ReaderActivated()),
      HtmlSubscription.onCustomEvent("interleaf:search-updated", () => Msg.DataHydrated()),
      HtmlSubscription.onCustomEvent("interleaf:drop-hover", ({ detail }) =>
        typeof detail === "boolean" ? Msg.FileDropHover({ active: detail }) : undefined,
      ),
      HtmlSubscription.onCustomEvent("interleaf:drop-file", ({ detail }) => {
        if (
          detail &&
          typeof detail === "object" &&
          typeof (detail as { filename?: unknown }).filename === "string" &&
          typeof (detail as { content?: unknown }).content === "string"
        ) {
          const d = detail as { filename: string; content: string };
          return Msg.LoadedLeafFile({ file: { filename: d.filename, content: d.content } });
        }
        return undefined;
      }),
      HtmlSubscription.onCustomEvent("interleaf:account", ({ detail }) => {
        if (!detail || typeof detail !== "object") return undefined;
        const ev = detail as AccountEvent;
        if (!ev.type) return undefined;
        return Msg.AccountEventReceived({
          type: ev.type,
          status: ev.status ?? null,
          rev: ev.rev ?? null,
          source: ev.source ?? null,
          userId: ev.userId ?? null,
          userName: ev.userName ?? null,
          self: Boolean(ev.self),
          marks: ev.stats?.marks ?? null,
          notes: ev.stats?.notes ?? null,
          reads: ev.stats?.reads ?? null,
          coldBackup: ev.coldBackup
            ? {
                configured: ev.coldBackup.configured,
                connected: ev.coldBackup.connected,
                owner: ev.coldBackup.owner,
                repo: ev.coldBackup.repo,
                branch: ev.coldBackup.branch,
                path: ev.coldBackup.path,
                dirty: ev.coldBackup.dirty,
                lastBackedUpAt: ev.coldBackup.lastBackedUpAt,
                lastCommitSha: ev.coldBackup.lastCommitSha,
                nextBackupAt: ev.coldBackup.nextBackupAt,
                lastError: ev.coldBackup.lastError,
              }
            : null,
          error: ev.error ?? null,
        });
      }),
      ...(!model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts" &&
      model.openPanel !== "triage"
        ? [Subscription.make("dock-edge-drag", dockEdgeDragStream)]
        : []),
    ];
  },

  update: dispatchMsg,

  view: (h, model) => {
    const tools = getStudyTools();
    const ws = getDerivedWorkspace(
      model.source,
      model.layers,
      model.translation,
      model.primaryEnabled,
      model.visibleChapters,
    );
    const {
      doc,
      marksByVerse,
      xrefsByVerse,
      incomingXrefsByVerse,
      notesByVerse,
      chainsByVerse,
      readsByVerse,
      chapterNotesByChapter,
      bookNotesByBook,
    } = ws;

    const sel = activeSelection(model);
    const selectedSet = new Set(sel?.verses ?? []);
    const todayIso = new Date().toISOString().slice(0, 10);
    const readsByChapter = new Map<string, ReadArtifact[]>();
    for (const a of doc.artifacts) {
      if (a.kind !== "read" || isUnverifiedAi(a.blame)) continue;
      const p = parseRef(a.ref);
      if (p && p.verseStart === null) {
        const startCh = p.chapter ?? 1;
        const endCh =
          p.chapter === null
            ? (BOOK_BY_CODE.get(p.book)?.chapters ?? 1)
            : (p.endChapter ?? p.chapter);
        for (let ch = startCh; ch <= endCh; ch++) {
          const chapRef = `${p.book}.${ch}`;
          const list = readsByChapter.get(chapRef) ?? [];
          list.push(a);
          readsByChapter.set(chapRef, list);
        }
      } else {
        const list = readsByChapter.get(a.ref) ?? [];
        list.push(a);
        readsByChapter.set(a.ref, list);
      }
    }

    const scriptState = computeScriptDrawerState(model, ws, todayIso, tools);
    const { suggestionCount } = scriptState;

    const firstVisible = model.visibleChapters[0];
    const lastVisible = model.visibleChapters[model.visibleChapters.length - 1];
    const prevChap = firstVisible ? prevLoadedChapter(firstVisible) : null;
    const nextChap = lastVisible ? nextLoadedChapter(lastVisible) : null;
    const prevCurrentChap = prevLoadedChapter(model.currentChapter);
    const nextCurrentChap = nextLoadedChapter(model.currentChapter);
    const bannerHostChapter = model.visibleChapters.includes(model.streamAnchorChapter)
      ? model.streamAnchorChapter
      : (firstVisible ?? model.currentChapter);
    const isMultiVerseDrag = model.isDragging && model.selAnchor !== null && model.selAnchor !== model.selFocus;
    const effectiveDockEdge: DockEdge =
      model.viewMode === "raw" && model.dockEdge === "top" ? "bottom" : model.dockEdge;

    return h.div
      .class(
        "page",
        `theme-${model.theme}`,
        `font-${model.font}`,
        model.viewMode === "raw" && "is-raw-mode",
        model.viewMode === "reader" && effectiveDockEdge === "top" && "has-top-dock",
        model.openPanel === "script" && "is-script-open",
        isMultiVerseDrag && "is-dragging",
      )
      .children(
      h.div.ref(ReaderTopRef).class("top-anchor"),

      // =====================================================================
      // LAYER 0A — FLOATING TOP PILL FOR RAW .LEAF WORKSPACE (matches Reader pill)
      // =====================================================================
      !model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts" &&
      model.openPanel !== "spaces-sheet" &&
      !isFullScreenScriptPanel(model)
        ? renderRawTopPill(h, model, scriptState.needsCanonicalFormat, scriptState.hasConvertDrafts)
        : null,

      // =====================================================================
      // LAYER 0 — FLOATING WHISPER-QUIET PILL + READER/RAW FAB & POPOVERS
      // =====================================================================
      !model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts" &&
      model.openPanel !== "spaces-sheet" &&
      !isFullScreenScriptPanel(model)
        ? h.nav
            .class(
              "float-dock",
              (model.openPanel === "chapter" ||
                model.openPanel === "display" ||
                (model.openPanel === "script" && !isFullScreenScriptPanel(model))) &&
                "has-popover",
              model.pillHidden &&
                model.viewMode === "reader" &&
                model.openPanel === "none" &&
                "is-scroll-hidden",
            )
            .attr("data-dock-edge", effectiveDockEdge)
            .attr("style", `--dock-pos: ${clampDockPos(model.dockPos).toFixed(4)}`)
            .attr("aria-label", "Reader navigation and controls")
            .children(
              model.navBackStack.length > 0
                ? (() => {
                    const back = model.navBackStack[model.navBackStack.length - 1];
                    const backLabel = humanRefLabel(back.ref ?? back.chapter);
                    return h.button
                      .class("raw-fab nav-back-fab")
                      .attr("type", "button")
                      .attr("aria-label", `Back to ${backLabel}`)
                      .attr("title", `Back to ${backLabel} (Alt+Left)`)
                      .on("click", Msg.NavBack())
                      .children(icon(h, I.arrowLeft, 16));
                  })()
                : null,
              h.div.class("float-pill").children(
                (() => {
                  const hasExternalSpace = model.layers.some((l) => l.enabled);
                  return h.button
                    .class(
                      "pill-brand-link",
                      hasExternalSpace && "is-alt-space",
                    )
                    .attr("type", "button")
                    .attr("aria-expanded", "false")
                    .attr(
                      "aria-label",
                      hasExternalSpace
                        ? "Open Spaces and Library (external space active)"
                        : "Open Spaces and Library",
                    )
                    .attr("title", hasExternalSpace ? "Spaces & Library (external space active)" : "Spaces & Library")
                    .on("click", Msg.TogglePanel({ panel: "spaces-sheet" }))
                    .children(h.span.class("nav-brand-mark").children(interleafBrandIcon(h, 20, "nav")));
                })(),
                (() => {
                  const prevKey = formatShortcutCombo(resolveShortcutCombo("prev_chapter", model.keybindings));
                  const prevLabel = prevCurrentChap ? humanRefLabel(prevCurrentChap) : null;
                  const title = prevLabel
                    ? prevKey
                      ? `Previous chapter — ${prevLabel} (${prevKey})`
                      : `Previous chapter — ${prevLabel}`
                    : "First chapter";
                  return h.button
                    .class("pill-ico-btn pill-step-btn pill-step-prev")
                    .attr("type", "button")
                    .attr("disabled", prevCurrentChap ? undefined : "")
                    .attr("aria-label", prevLabel ? `Previous chapter: ${prevLabel}` : "No previous chapter")
                    .attr("title", title)
                    .on("click", Msg.StepChapter({ delta: -1 }))
                    .children(icon(h, I.chevLeft, 13));
                })(),
                h.button
                  .class("pill-passage-btn", model.openPanel === "chapter" && "is-open")
                  .attr("type", "button")
                  .attr("aria-label", `Choose book and chapter (currently ${humanRefLabel(model.currentChapter)})`)
                  .attr("aria-expanded", model.openPanel === "chapter" ? "true" : "false")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("chapters", model.keybindings));
                      const cur = humanRefLabel(model.currentChapter);
                      return k ? `Choose book & chapter — ${cur} (${k})` : `Choose book & chapter — ${cur}`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "chapter" }))
                  .children(
                    h.span.class("pill-passage-label").children(humanRefLabel(model.currentChapter)),
                  ),
                (() => {
                  const nextKey = formatShortcutCombo(resolveShortcutCombo("next_chapter", model.keybindings));
                  const nextLabel = nextCurrentChap ? humanRefLabel(nextCurrentChap) : null;
                  const title = nextLabel
                    ? nextKey
                      ? `Next chapter — ${nextLabel} (${nextKey})`
                      : `Next chapter — ${nextLabel}`
                    : "Last chapter";
                  return h.button
                    .class("pill-ico-btn pill-step-btn pill-step-next")
                    .attr("type", "button")
                    .attr("disabled", nextCurrentChap ? undefined : "")
                    .attr("aria-label", nextLabel ? `Next chapter: ${nextLabel}` : "No next chapter")
                    .attr("title", title)
                    .on("click", Msg.StepChapter({ delta: 1 }))
                    .children(icon(h, I.chevRight, 13));
                })(),
                h.span.class("pill-sep").attr("aria-hidden", "true"),
                h.button
                  .class("pill-ico-btn pill-aa-btn", model.openPanel === "display" && "is-open")
                  .attr("type", "button")
                  .attr("aria-label", `Reading display settings (${model.translation})`)
                  .attr("aria-expanded", model.openPanel === "display" ? "true" : "false")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("display", model.keybindings));
                      return k
                        ? `Display & translation (${model.translation}) (${k})`
                        : `Display & translation (${model.translation})`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "display" }))
                  .children("Aa"),
                h.button
                  .class("pill-ico-btn pill-controls-btn", model.openPanel === "script" && "is-open")
                  .attr("type", "button")
                  .attr("aria-expanded", model.openPanel === "script" ? "true" : "false")
                  .attr("aria-label", "Study controls: files, sync, history, JSON and skill")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("script", model.keybindings));
                      const suffix = k ? ` (${k})` : "";
                      return suggestionCount > 0
                        ? `${suggestionCount} syntax suggestion${suggestionCount === 1 ? "" : "s"} · study controls${suffix}`
                        : model.accountUserId
                          ? `${accountProviderLabel()} · ${model.accountStatus === "connected" ? "Live" : model.accountStatus}${suffix}`
                          : `Study controls, files & history${suffix}`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "script" }))
                  .children(
                    icon(h, I.sliders, 15),
                    model.openPanel !== "script" && suggestionCount > 0
                      ? h.span.class("guide-dot")
                      : model.openPanel !== "script" && model.accountUserId && model.accountStatus === "reconnecting"
                        ? h.span.class("sync-dot is-warn")
                        : null,
                  ),
                (() => {
                  const omniKey =
                    formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) ||
                    formatShortcutCombo("mod+k");
                  return h.button
                    .class("pill-ico-btn pill-search-btn")
                    .attr("type", "button")
                    .attr("aria-label", `Search, jump to passage, or run command (${omniKey})`)
                    .attr("title", `Search & jump (${omniKey})`)
                    .on("click", Msg.TogglePanel({ panel: "omni" }))
                    .children(icon(h, I.search, 15));
                })(),
                h.span
                  .class("pill-drag-grip")
                  .attr("title", "Drag to dock pill on any screen edge")
                  .attr("aria-hidden", "true")
                  .children(
                    h.svg
                      .attrs({
                        viewBox: "0 0 10 14",
                        width: "10",
                        height: "14",
                        fill: "currentColor",
                        "aria-hidden": "true",
                      })
                      .children(
                        h.path.attrs({
                          d: "M2.5 2.5h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 6.2h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 9.9h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9z",
                        }),
                      ),
                  ),
              ),

              // Whisper-quiet sibling FAB: toggles between Reader and Raw .leaf
              (() => {
                const rawKey = formatShortcutCombo(resolveShortcutCombo("raw", model.keybindings));
                const rawSuffix = rawKey ? ` (${rawKey})` : "";
                const isRaw = model.viewMode === "raw";
                return h.button
                  .class("raw-fab", isRaw && "is-raw")
                  .attr("type", "button")
                  .attr("aria-pressed", isRaw ? "true" : "false")
                  .attr("aria-label", isRaw ? "Switch to Reader view" : "Switch to Raw .leaf view")
                  .attr("title", isRaw ? `Reader view${rawSuffix}` : `Raw .leaf view${rawSuffix}`)
                  .on("click", Msg.SetViewMode({ mode: isRaw ? "reader" : "raw" }))
                  .children(isRaw ? bookOpenIcon(h, 16) : icon(h, I.code, 16));
              })(),

        // Compact floating Navigation Popover (Book grid -> Chapter grid)
        model.openPanel === "chapter"
          ? (() => {
              const currentBookCode = model.currentChapter.split(".")[0] ?? "";
              const pickedBook = model.chapterPickerBook
                ? CHAPTERS_BY_BOOK_MAP.get(model.chapterPickerBook) ?? null
                : null;
              const renderBookGroup = (label: string, books: typeof CHAPTERS_BY_BOOK) =>
                h.div.key(`grp:${label}`).class("nav-testament-group").children(
                  h.div.class("nav-testament-label").children(label),
                  h.div.class("nav-book-grid").children(
                    ...books.map((bk) => {
                      const isCurrent = bk.code === currentBookCode;
                      const hasRead = bk.chapters.some((ch) => (readsByChapter.get(ch.ref)?.length ?? 0) > 0);
                      return h.button
                        .key(`bk:${bk.code}`)
                        .class("nav-book-btn", isCurrent && "is-active", hasRead && "is-read")
                        .attr("type", "button")
                        .attr(
                          "title",
                          bk.chapters.length === 1
                            ? `Jump to ${bk.name} 1`
                            : `${bk.name} (${bk.chapters.length} chapters)`,
                        )
                        .on(
                          "click",
                          bk.chapters.length === 1
                            ? Msg.SelectChapter({ chapter: bk.chapters[0].ref })
                            : Msg.PickChapterBook({ book: bk.code }),
                        )
                        .children(h.span.class("nav-book-btn-lbl").children(bk.name));
                    }),
                  ),
                );
              return h.div
                .class("popover-card nav-popover")
                .attr("role", "dialog")
                .attr("aria-label", pickedBook ? `Choose chapter in ${pickedBook.name}` : "Choose book")
                .children(
                      pickedBook
                        ? h.div.class("nav-pop-head").children(
                            h.button
                              .class("nav-ico-btn nav-back-ico-btn")
                              .attr("type", "button")
                              .attr("aria-label", "All books")
                              .attr("title", "All books")
                              .on("click", Msg.PickChapterBook({ book: null }))
                              .children(icon(h, I.arrowLeft, 14)),
                            h.span.class("nav-pop-title").children(pickedBook.name),
                            h.span.class("nav-pop-count").children(`${pickedBook.chapters.length} ch`),
                          )
                        : null,
                  pickedBook
                    ? h.div.class("nav-pop-list nav-pop-chapters").children(
                        h.div.class("nav-chap-grid").children(
                          ...pickedBook.chapters.map((ch) => {
                            const isRead = (readsByChapter.get(ch.ref)?.length ?? 0) > 0;
                            return h.button
                              .key(ch.ref)
                              .class(
                                "nav-chap-btn",
                                model.currentChapter === ch.ref && "is-active",
                                isRead && "is-read",
                              )
                              .attr("type", "button")
                              .attr("title", isRead ? `${humanRefLabel(ch.ref)} · read` : humanRefLabel(ch.ref))
                              .on("click", Msg.SelectChapter({ chapter: ch.ref }))
                              .children(String(ch.num));
                          }),
                        ),
                      )
                    : h.div.class("nav-pop-list nav-pop-books").children(
                        renderBookGroup("Old Testament", OT_BOOKS),
                        renderBookGroup("New Testament", NT_BOOKS),
                      ),
                  h.button
                    .class("nav-pop-foot")
                    .attr("type", "button")
                    .on("click", Msg.TogglePanel({ panel: "omni" }))
                    .children(
                      h.span.children("Jump to any verse or query"),
                      h.span
                        .class("omni-kbd")
                        .children(
                          formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) ||
                            formatShortcutCombo("mod+k"),
                        ),
                    ),
                );
            })()
          : null,

        // Compact floating Study Controls Popover (root menu + Export list only; heavy views use full-screen Washi sheet)
        !isFullScreenScriptPanel(model)
          ? renderScriptDrawer(h, model, ws, tools, scriptState, () => renderSyncHistoryTab(h, model, tools))
          : null,

        // Compact floating Display Popover (4 clean segmented rows, live preview!)
        model.openPanel === "display"
          ? h.div
              .class("popover-card display-popover")
              .attr("role", "dialog")
              .attr("aria-label", "Reading display settings")
              .children(
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Translation"),
                  h.div.class("seg-ctrl").children(
                    ...(["BSB", "KJV"] as const).map((tr) =>
                      h.button
                        .key(`tr:${tr}`)
                        .class("seg-opt", model.translation === tr && "is-active")
                        .attr("type", "button")
                        .on("click", Msg.SetTranslation({ translation: tr }))
                        .children(tr),
                    ),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Layout"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.layout === "paragraph" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "paragraph" }))
                      .children(icon(h, I.prose, 12), "Prose"),
                    h.button
                      .class("seg-opt", model.layout === "vbv" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "vbv" }))
                      .children(icon(h, I.layout, 12), "Verses"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Margins"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.marginNotes === "markers" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "markers" }))
                      .children("Markers"),
                    h.button
                      .class("seg-opt", model.marginNotes === "preview" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "preview" }))
                      .children("Preview"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Typeface"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", (model.font === "newsreader" || model.font === "literata") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "newsreader" }))
                      .children("Serif"),
                    h.button
                      .class("seg-opt", (model.font === "sans" || model.font === "mono") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "sans" }))
                      .children("Sans"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Theme"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.theme === "paper" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "paper" }))
                      .children(icon(h, I.sun, 12), "Paper"),
                    h.button
                      .class("seg-opt", model.theme === "ink" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "ink" }))
                      .children(icon(h, I.moon, 12), "Ink"),
                  ),
                ),
                model.currentChapter === "PSA.51"
                  ? h.div.class("disp-row").children(
                      h.span.class("disp-lbl").children("Numbering"),
                      h.div.class("seg-ctrl").children(
                        h.button
                          .class("seg-opt", model.viewV11n === "eng" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "eng" }))
                          .children("English"),
                        h.button
                          .class("seg-opt", model.viewV11n === "org" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "org" }))
                          .children("Hebrew +2"),
                      ),
                    )
                  : null,
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Author"),
                  h.div.class("disp-author-wrap").children(
                    h.input
                      .class("disp-author-input")
                      .attr("type", "text")
                      .attr("aria-label", "Author name")
                      .attr("spellcheck", "false")
                      .attr("autocomplete", "off")
                      .attr("placeholder", formatActorDisplay(activeHumanActor(model)))
                      .value(model.authorDraft)
                      .on("input", ({ value }) => Msg.AuthorDraftInput({ value }))
                      .on("blur", Msg.CommitAuthor())
                      .on("keydown", ({ key }) => (key === "Enter" ? Msg.CommitAuthor() : undefined)),
                  ),
                ),
                h.div.class("disp-row disp-sync-row").children(
                  h.span.class("disp-lbl").children("Sync"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .attr(
                      "title",
                      isRouteBibleHosted()
                        ? "Live route.bible sync, automatic GitHub backup, and history log"
                        : "Live sync, automatic GitHub backup, and history log",
                    )
                    .on("click", Msg.OpenSyncPanel())
                    .children(
                      h.span.class("disp-sync-label").children(
                        model.accountUserId
                          ? model.accountStatus === "connected"
                            ? "Live"
                            : "Syncing…"
                          : model.obsFolderName
                            ? `${model.obsFolderName}/`
                            : "Sign in…",
                      ),
                    ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Shortcuts"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Customize keyboard shortcuts")
                    .attr("title", "Customize keyboard shortcuts")
                    .on("click", Msg.TogglePanel({ panel: "shortcuts" }))
                    .children(
                      icon(h, I.keyboard, 14),
                      (() => {
                        const k = formatShortcutCombo(resolveShortcutCombo("shortcuts", model.keybindings));
                        return k ? h.span.class("disp-kbd").children(k) : null;
                      })(),
                    ),
                ),
              )
          : null,
            )
        : null,

      // Transparent outside-click catcher for floating popovers (zero dimming of Scripture)
      model.openPanel === "chapter" ||
      model.openPanel === "display" ||
      (model.openPanel === "script" && !isFullScreenScriptPanel(model)) ||
      model.openPanel === "order"
        ? h.div.class("popover-backdrop").on("mousedown", Msg.ClosePanels())
        : null,

      // =====================================================================
      // LAYER 1 — CUSTOMIZABLE KEYBOARD SHORTCUTS MODAL (`?`)
      // =====================================================================
      model.openPanel === "shortcuts"
        ? (() => {
            const hasOverrides = Object.keys(model.keybindings).length > 0;
            return h.div
              .class("omni-backdrop")
              .on("mousedown", Msg.ClosePanels())
              .children(
                h.div
                  .class("shortcuts-modal")
                  .attr("role", "dialog")
                  .attr("aria-label", "Keyboard shortcuts")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("shortcuts-head").children(
                      h.div.class("shortcuts-head-text").children(
                        h.h2.class("shortcuts-title").children("Keyboard shortcuts"),
                        h.span.class("shortcuts-sub").children(
                          model.recordingShortcutId
                            ? "Press a new key combination · Backspace to unbind · Esc to cancel"
                            : "Click any keycap to rebind",
                        ),
                      ),
                      h.div.class("shortcuts-head-actions").children(
                        hasOverrides
                          ? h.button
                              .class("ico-pill")
                              .attr("type", "button")
                              .attr("aria-label", "Reset all shortcuts to defaults")
                              .attr("title", "Reset all shortcuts to defaults")
                              .on("click", Msg.ResetShortcuts())
                              .children(icon(h, I.history, 14))
                          : null,
                        h.button
                          .class("ico-pill")
                          .attr("type", "button")
                          .attr("aria-label", "Close shortcuts")
                          .attr("title", "Close shortcuts (Esc)")
                          .on("click", Msg.ClosePanels())
                          .children(icon(h, I.close, 15)),
                      ),
                    ),
                    h.div.class("shortcuts-body").children(
                      ...SHORTCUT_CATEGORIES.map((cat) => {
                        const cmds = SHORTCUT_COMMANDS.filter((c) => c.category === cat);
                        return h.div.key(`sc:${cat}`).class("shortcuts-group").children(
                          h.div.class("shortcuts-group-lbl").children(cat),
                          ...cmds.map((cmd) => {
                            const activeCombo = resolveShortcutCombo(cmd.id, model.keybindings);
                            const isRecording = model.recordingShortcutId === cmd.id;
                            const isCustomized = Object.prototype.hasOwnProperty.call(model.keybindings, cmd.id);
                            const formatted = formatShortcutCombo(activeCombo);
                            return h.div
                              .key(`sc:${cmd.id}`)
                              .class("shortcut-row", isRecording && "is-recording")
                              .children(
                                h.div.class("shortcut-info").children(
                                  h.span.class("shortcut-label").children(cmd.label),
                                  h.span.class("shortcut-desc").children(cmd.description),
                                ),
                                h.button
                                  .class(
                                    "shortcut-key-btn",
                                    isRecording && "is-recording",
                                    !formatted && !isRecording && "is-unbound",
                                    isCustomized && !isRecording && "is-custom",
                                  )
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    isRecording
                                      ? "Press any key to assign, Backspace to clear, Esc to cancel"
                                      : "Click to customize shortcut",
                                  )
                                  .on("click", Msg.StartRecordShortcut({ id: cmd.id }))
                                  .children(isRecording ? "Press key…" : formatted || "Unbound"),
                              );
                          }),
                        );
                      }),
                    ),
                  ),
              );
          })()
        : null,

      // =====================================================================
      // LAYER 1 — FLOATING ⌘K OMNIBOX
      // =====================================================================
      renderOmniboxModal(h, model, ws, tools),
      renderSpacesSheet(h, model),
      isFullScreenScriptPanel(model)
        ? renderScriptDrawer(h, model, ws, tools, scriptState, () => renderSyncHistoryTab(h, model, tools))
        : null,

      // =====================================================================
      // LAYER 0 — REAL BOOK FLOWING PARAGRAPHS + INFINITE SCROLL
      // =====================================================================
      model.fileDropActive
        ? h.div.class("file-drop-scrim").children(
            h.div.class("file-drop-card").children(
              h.div.class("file-drop-title").children(
                model.viewMode === "raw" ? "Drop into study.leaf" : "Drop to read locally",
              ),
              h.div.class("file-drop-sub").children(
                model.viewMode === "raw"
                  ? "Rough notes (.txt, .md, Supernote .note, reMarkable .rmdoc) preview for Convert · Study exports (.leaf, Logos, YouVersion, Olive Tree, CSV, TSK) preview for Import."
                  : "Supports Logos (.html/.txt), Olive Tree (.csv), YouVersion, route.bible, Obsidian/Markdown, Supernote (.note), reMarkable (.rmdoc), CSV, TSK, and .leaf — zero accounts required.",
              ),
            ),
          )
        : null,

      h.main
        .class("book-main", model.arrivalSpotlightVerses.length > 0 && "has-arrival-spotlight")
        .on("click", () => {
          if (model.arrivalSpotlightVerses.length === 0) return undefined;
          if (typeof window !== "undefined" && (window.getSelection()?.toString().length ?? 0) > 0) {
            return undefined;
          }
          return Msg.ClearArrivalSpotlight();
        })
        .children(
        ...(firstVisible && layoutForChapter(firstVisible).length === 0 && !isChapterHydrated(firstVisible)
          ? model.visibleChapters.slice(0, 1)
          : model.visibleChapters
        ).map((chapKey, chapIdx) => {
          const blocks = layoutForChapter(chapKey);
          const chapBookCode = chapKey.split(".")[0];
          const prevChapBookCode = chapIdx > 0 ? model.visibleChapters[chapIdx - 1].split(".")[0] : null;
          const isFirstChapOfBook = chapBookCode !== prevChapBookCode;
          const isNewBookBreak = chapIdx > 0 && isFirstChapOfBook;
          const chapBookNotes = bookNotesByBook.get(chapBookCode) ?? [];
          const visibleBookNotes = chapBookNotes.filter((n) => !isUnverifiedAi(n.blame));
          const chapReads = readsByChapter.get(chapKey) ?? [];
          const chapReadToday = chapReads.some((r) => r.date === todayIso);
          const chapNotes = chapterNotesByChapter.get(chapKey) ?? [];
          const visibleChapNotes = chapNotes.filter((n) => !isUnverifiedAi(n.blame));
          const hasPendingChapAi = chapNotes.some((n) => isUnverifiedAi(n.blame));
          const chapTotalNoteCount = ws.allNotes.filter((n) => {
            const p = parseRef(n.ref);
            return p !== null && p.chapter !== null && `${p.book}.${p.chapter}` === chapKey;
          }).length;
          const hostTopBanners = chapKey === bannerHostChapter;
          const isLoadingChap = blocks.length === 0 && !isChapterHydrated(chapKey);

          return h.section
            .key(`sec:${chapKey}`)
            .class("chapter-section", isNewBookBreak && "is-new-book", isLoadingChap && "is-loading")
            .attr("data-chapter", chapKey)
            .children(
              h.div
                .class("chapter-scroll-anchor")
                .attr("aria-hidden", "true"),
              hostTopBanners &&
              model.layers.length === 0 &&
              !model.welcomeDismissed &&
              !model.accountUserId &&
              PRESETS.some((p) => p.id === model.presetId)
                ? h.div.class("migration-ribbon").children(
                    h.span.class("migration-ribbon-text").children(
                      "Sample study · Drop a Logos, YouVersion, or Obsidian export anywhere to start locally",
                    ),
                    h.div.class("migration-ribbon-actions").children(
                      h.button
                        .class("drop-pill is-active")
                        .attr("type", "button")
                        .on("click", Msg.AccountStartSignIn())
                        .children(isRouteBibleHosted() ? "Sign in with route.bible" : "Sign in to sync"),
                      h.button
                        .class("drop-pill")
                        .attr("type", "button")
                        .on("click", Msg.ImportLeaf())
                        .children("Import study…"),
                      h.button
                        .class("drop-pill")
                        .attr("type", "button")
                        .on("click", Msg.StartBlankStudy())
                        .children("Start blank"),
                      h.button
                        .class("migration-dismiss-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Dismiss sample study bar")
                        .on("click", Msg.DismissWelcome())
                        .children(icon(h, I.close, 13)),
                    ),
                  )
                : null,
              hostTopBanners && model.pendingFollowBanner
                ? h.div
                    .class("live-follow-banner", model.pendingFollowBanner.error && "is-err")
                    .attr("role", "region")
                    .attr("aria-label", "Follow Live Space")
                    .children(
                      h.div.class("live-follow-meta").children(
                        icon(h, I.link, 13),
                        model.pendingFollowBanner.loading
                          ? h.span.class("live-follow-title").children("Loading Live Space…")
                          : model.pendingFollowBanner.error
                            ? h.span.class("live-follow-title").children(model.pendingFollowBanner.error)
                            : h.span.class("live-follow-title").children(model.pendingFollowBanner.title),
                        !model.pendingFollowBanner.loading &&
                        !model.pendingFollowBanner.error &&
                        model.pendingFollowBanner.author
                          ? h.span.class("live-follow-sub").children(
                              model.pendingFollowBanner.artifactCount > 0
                                ? `${model.pendingFollowBanner.author} · ${model.pendingFollowBanner.artifactCount} ${model.pendingFollowBanner.artifactCount === 1 ? "artifact" : "artifacts"}`
                                : model.pendingFollowBanner.author,
                            )
                          : null,
                      ),
                      h.div.class("live-follow-actions").children(
                        !model.pendingFollowBanner.loading && !model.pendingFollowBanner.error
                          ? h.button
                              .class("drop-pill is-active")
                              .attr("type", "button")
                              .on("click", Msg.ConfirmPendingFollow())
                              .children("Follow")
                          : null,
                        h.button
                          .class("migration-dismiss-btn")
                          .attr("type", "button")
                          .attr("aria-label", "Dismiss Live Space banner")
                          .on("click", Msg.DismissPendingFollow())
                          .children(icon(h, I.close, 13)),
                      ),
                    )
                : null,
              h.div.class("chapter-head-row").children(
                h.h1
                  .class("chapter-heading", sel?.canonical === chapKey && "is-selected")
                  .attr("title", `Click to add or view chapter notes & read dates on ${humanRefLabel(chapKey)}`)
                  .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                  .children(
                    chapterDisplayTitle(chapKey, model.viewV11n),
                    hasPendingChapAi ? h.span.class("chap-ai-dot").children("·") : null,
                  ),
                h.div.class("chapter-head-actions").children(
                  ...(chapIdx === 0 && prevChap
                    ? (() => {
                        const prevParts = prevChap.split(".");
                        const sameBookPrev = prevParts[0] === chapBookCode;
                        const prevFullLabel = humanRefLabel(prevChap);
                        const prevCompactLabel = sameBookPrev && prevParts[1] ? prevParts[1] : prevFullLabel;
                        return [
                          h.button
                            .class("chapter-meta-btn chapter-prev-btn")
                            .attr("type", "button")
                            .attr("aria-label", `Previous chapter: ${prevFullLabel}`)
                            .attr("title", `Previous chapter — ${prevFullLabel} ([)`)
                            .on("click", Msg.SelectChapter({ chapter: prevChap, recordHistory: false, slide: -1 }))
                            .children(
                              icon(h, I.chevLeft, 12),
                              h.span
                                .class("chapter-prev-label", !sameBookPrev && "is-cross-book")
                                .children(prevCompactLabel),
                            ),
                          h.span.class("chapter-head-sep").attr("aria-hidden", "true"),
                        ];
                      })()
                    : []),
                  isFirstChapOfBook && visibleBookNotes.length > 0
                    ? h.button
                        .class("chapter-meta-btn", sel?.canonical === chapBookCode && "is-selected")
                        .attr("type", "button")
                        .attr(
                          "aria-label",
                          `${visibleBookNotes.length} book ${visibleBookNotes.length === 1 ? "note" : "notes"} on ${BOOK_BY_CODE.get(chapBookCode)?.name ?? chapBookCode}`,
                        )
                        .attr(
                          "title",
                          `View or edit ${visibleBookNotes.length} book ${visibleBookNotes.length === 1 ? "note" : "notes"} on ${BOOK_BY_CODE.get(chapBookCode)?.name ?? chapBookCode}`,
                        )
                        .on("click", Msg.SelectScopeRef({ ref: chapBookCode }))
                        .children(icon(h, I.note, 13), String(visibleBookNotes.length))
                    : null,
                  visibleChapNotes.length === 0 &&
                  blocks.length > 0 &&
                  model.dismissedChapterStarters.includes(chapKey)
                    ? h.button
                        .class("chapter-meta-btn")
                        .attr("type", "button")
                        .attr("aria-label", `Show key verse and echo for ${humanRefLabel(chapKey)}`)
                        .attr("title", `Show key verse & echo for ${humanRefLabel(chapKey)}`)
                        .on("click", Msg.RestoreChapterStarter({ chapter: chapKey }))
                        .children(icon(h, I.arrowsLeftRight, 13))
                    : null,
                  h.button
                    .class("chapter-meta-btn")
                    .attr("type", "button")
                    .attr("aria-label", `Open ${humanRefLabel(chapKey)} in raw .leaf`)
                    .attr("title", `Open ${humanRefLabel(chapKey)} in raw .leaf`)
                    .on("click", Msg.SetViewMode({ mode: "raw", scope: "chapter", chapter: chapKey }))
                    .children(icon(h, I.code, 14)),
                  (() => {
                    const rbUrl = routeBibleUrl(chapKey);
                    return rbUrl
                      ? h.a
                          .class("chapter-meta-btn")
                          .attr("href", rbUrl)
                          .attr("target", "_blank")
                          .attr("rel", "noopener noreferrer")
                          .attr("aria-label", `Open ${humanRefLabel(chapKey)} in route.bible`)
                          .attr("title", `Open ${humanRefLabel(chapKey)} in route.bible`)
                          .children(icon(h, I.routeBible, 14))
                      : null;
                  })(),
                  h.button
                    .class("chapter-meta-btn")
                    .attr("type", "button")
                    .attr("aria-label", `Engrave ${humanRefLabel(chapKey)}`)
                    .attr(
                      "title",
                      chapTotalNoteCount > 0
                        ? `Engrave all ${chapTotalNoteCount} ${chapTotalNoteCount === 1 ? "note" : "notes"} in ${humanRefLabel(chapKey)} as shareable image cards`
                        : `Engrave a passage from ${humanRefLabel(chapKey)} as a shareable image card`,
                    )
                    .on(
                      "click",
                      Msg.OpenEngraver({
                        mode: chapTotalNoteCount > 0 ? "chapter" : "passage",
                        chapter: chapKey,
                      }),
                    )
                    .children(icon(h, I.export, 13)),
                  h.button
                    .class("chapter-read-btn", chapReadToday && "is-done", chapReads.length > 0 && "has-reads")
                    .attr("type", "button")
                    .attr(
                      "aria-label",
                      chapReadToday
                        ? chapReads.length > 1
                          ? `${humanRefLabel(chapKey)} read today (${chapReads.length} times)`
                          : `${humanRefLabel(chapKey)} read today`
                        : chapReads.length > 0
                          ? `Mark ${humanRefLabel(chapKey)} read (${chapReads.length} previous)`
                          : `Mark ${humanRefLabel(chapKey)} read`,
                    )
                    .attr(
                      "title",
                      chapReads.length > 0
                        ? `Dates read: ${chapReads.map((r) => (r.plan ? `${r.date} (${r.plan})` : r.date)).join(", ")}`
                        : `Log today (${todayIso}) as read for ${humanRefLabel(chapKey)}`,
                    )
                    .on("click", Msg.MarkReadToday({ ref: chapKey }))
                    .children(
                      icon(h, I.check, 13),
                      chapReads.length > 0 ? `${chapReads.length}×` : null,
                    ),
                ),
              ),

              visibleChapNotes.length > 0
                ? h.div
                    .class("chapter-notes")
                    .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                    .children(
                      ...visibleChapNotes.map((cn) =>
                        h.div.key(cn.id).class("chapter-note-item").children(renderInlineNote(h, cn.text, cn.tags, cn.computedTags)),
                      ),
                    )
                : (model.primaryEnabled ||
                    !model.layers.some((l) => l.enabled) ||
                    model.layers.some((l) => l.enabled && l.editable)) &&
                    blocks.length > 0 &&
                    !model.dismissedChapterStarters.includes(chapKey)
                  ? (() => {
                      const starters = getChapterNoteStarters(chapKey);
                      const activeStarter =
                        model.previewedStarter?.chapter === chapKey
                          ? starters.find((s) => s.id === model.previewedStarter?.starterId) ?? null
                          : null;
                      const keyStarter = starters.find((s) => s.kind === "key" && s.ref);
                      const crossStarter = starters.find(
                        (s) => (s.kind === "echo" || s.kind === "cross") && s.ref,
                      );
                      const activeRef = activeStarter?.ref;
                      const comparePair = activeStarter && activeRef
                        ? activeStarter.kind === "key"
                          ? crossStarter?.ref
                            ? {
                                anchorRef: activeRef,
                                targetRef: crossStarter.ref,
                                targetRole: crossStarter.badge,
                              }
                            : null
                          : {
                              anchorRef: keyStarter?.ref ?? chapKey,
                              targetRef: activeRef,
                              targetRole: activeStarter.badge,
                            }
                        : null;

                      return h.div
                        .key(`starter:${chapKey}`)
                        .class("chapter-note-starter")
                        .children(
                          h.div.class("chapter-starter-head").children(
                            h.span.class("chapter-starter-lead").children("No chapter notes yet"),
                            h.div.class("chapter-starter-head-actions").children(
                              model.layers.length === 0
                                ? h.button
                                    .class("chapter-starter-lib-btn")
                                    .attr("type", "button")
                                    .attr("aria-label", "Browse Open .leaf Library")
                                    .attr("title", "Browse Open .leaf Library")
                                    .on("click", Msg.OpenLibraryImport())
                                    .children(icon(h, I.book, 12), "Library")
                                : null,
                              h.button
                                .class("chapter-starter-dismiss")
                                .attr("type", "button")
                                .attr("aria-label", `Hide note suggestions for ${humanRefLabel(chapKey)}`)
                                .attr("title", "Dismiss")
                                .on("click", Msg.DismissChapterStarter({ chapter: chapKey }))
                                .children(icon(h, I.close, 12)),
                            ),
                          ),
                          h.div.class("chapter-starter-band").children(
                            h.div.class("chapter-starter-chips").children(
                              ...starters.map((st) => {
                                const isActive = activeStarter?.id === st.id;
                                return h.button
                                  .key(st.id)
                                  .class(
                                    "chapter-starter-chip",
                                    st.kind === "echo" && "is-echo",
                                    isActive && "is-active",
                                  )
                                  .attr("type", "button")
                                  .attr("aria-expanded", st.ref ? (isActive ? "true" : "false") : undefined)
                                  .attr(
                                    "title",
                                    st.ref
                                      ? `Preview ${st.label} (${st.badge})`
                                      : `Start a chapter note prefilled with: ${st.prefill}`,
                                  )
                                  .on(
                                    "click",
                                    st.ref
                                      ? Msg.PreviewChapterStarter({
                                          chapter: chapKey,
                                          starterId: st.id,
                                          ref: st.ref,
                                        })
                                      : Msg.StartChapterNote({ ref: chapKey, prefill: st.prefill }),
                                  )
                                  .children(
                                    h.span.class("chapter-starter-badge").children(st.badge),
                                    h.span.class("chapter-starter-label").children(st.label),
                                  );
                              }),
                            ),
                            activeStarter && activeRef
                              ? (() => {
                                  const allVerses = expandRefToVerses(activeRef);
                                  const slice = allVerses.slice(0, 4);
                                  const loaded = slice
                                    .map((vr) => VERSE_BY_REF.get(vr))
                                    .filter((v): v is VerseEntry => v !== undefined);
                                  const truncated = allVerses.length > 4;
                                  const parsed = parseRef(activeRef);
                                  const targetChap = parsed ? `${parsed.book}.${parsed.chapter ?? 1}` : "";
                                  const loading =
                                    loaded.length === 0 && targetChap !== "" && !isChapterHydrated(targetChap);
                                  return h.div.class("chapter-starter-preview").children(
                                    h.div.class("chapter-starter-preview-head").children(
                                      h.div.class("chapter-starter-preview-meta").children(
                                        h.span.class("chapter-starter-preview-ref").children(activeStarter.label),
                                        h.span.class("chapter-starter-preview-role").children(activeStarter.badge),
                                      ),
                                      h.span.class("chapter-starter-preview-tr").children(model.translation),
                                    ),
                                    loading
                                      ? h.p.class("chapter-starter-preview-loading").children(`Loading ${activeStarter.label}…`)
                                      : loaded.length > 0
                                        ? h.p.class("chapter-starter-preview-text").children(
                                            ...loaded.flatMap((v, idx) => [
                                              ...(idx > 0 ? [h.text(" ")] : []),
                                              h.sup.class("chapter-starter-vnum").children(String(v.verse)),
                                              h.text(v.text[model.translation]),
                                            ]),
                                            ...(truncated ? [h.text(" …")] : []),
                                          )
                                        : h.p.class("chapter-starter-preview-loading").children("Verse text unavailable."),
                                    h.div.class("chapter-starter-preview-actions").children(
                                      h.button
                                        .class("chapter-starter-btn is-primary")
                                        .attr("type", "button")
                                        .on(
                                          "click",
                                          Msg.StartChapterNote({
                                            ref: activeStarter.kind === "key" ? activeRef : chapKey,
                                            prefill: activeStarter.prefill,
                                          }),
                                        )
                                        .children(icon(h, I.note, 12), "Start note"),
                                      comparePair
                                        ? h.button
                                            .class("chapter-starter-btn")
                                            .attr("type", "button")
                                            .attr(
                                              "title",
                                              `Compare ${humanRefLabel(comparePair.anchorRef)} and ${humanRefLabel(comparePair.targetRef)}`,
                                            )
                                            .on(
                                              "click",
                                              Msg.OpenStarterCompare({
                                                chapterRef: activeStarter.kind === "key" ? activeRef : chapKey,
                                                anchorRef: comparePair.anchorRef,
                                                targetRef: comparePair.targetRef,
                                                targetRole: comparePair.targetRole,
                                                prefill: activeStarter.prefill,
                                              }),
                                            )
                                            .children(icon(h, I.arrowsLeftRight, 12), "Compare")
                                        : null,
                                      h.button
                                        .class("chapter-starter-btn is-icon")
                                        .attr("type", "button")
                                        .attr("aria-label", `Open ${activeStarter.label} in reader`)
                                        .attr("title", `Open ${activeStarter.label} in reader`)
                                        .on("click", Msg.JumpToRef({ ref: activeRef }))
                                        .children(icon(h, I.arrowUpRight, 12)),
                                    ),
                                  );
                                })()
                              : null,
                          ),
                        );
                    })()
                  : null,

              isLoadingChap
                ? h.p.class("chapter-loading").children(`Loading ${humanRefLabel(chapKey)}…`)
                : null,

              ...(() => {
                const isVbv = model.layout === "vbv";
                const spotlightSet = new Set(model.arrivalSpotlightVerses);
                const hasArrivalSpotlight = spotlightSet.size > 0;

                const resolveVerseBgWash = (vr: string): string | null => {
                  const v = VERSE_BY_REF.get(vr);
                  if (!v) return null;
                  if (selectedSet.has(vr)) return "selected";
                  const staticMarks = (marksByVerse.get(vr) ?? []).filter((m) => !m.ruleName);
                  const { wrapMark } = resolveWholeVerseMark(v, model.translation, staticMarks);
                  return wrapMark && wrapMark.style !== "underline" ? wrapMark.style : null;
                };

                const renderVerseNode = (
                  vr: string,
                  joinPrev = false,
                  joinNext = false,
                ) => {
                  const v = VERSE_BY_REF.get(vr);
                  if (!v) return null;
                  const vMarks = marksByVerse.get(vr) ?? [];
                  const staticMarks = vMarks.filter((m) => !m.ruleName);
                  const ruleMarks = vMarks.filter((m) => m.ruleName);
                  const vNotes = notesByVerse.get(vr) ?? [];
                  const vXrefs = xrefsByVerse.get(vr) ?? [];
                  const vInXrefs = incomingXrefsByVerse.get(vr) ?? [];
                  const vChains = chainsByVerse.get(vr) ?? [];
                  const vReads = readsByVerse.get(vr) ?? [];
                  const hasHumanArtifact =
                    vNotes.some((n) => !isUnverifiedAi(n.blame)) ||
                    vXrefs.some((x) => !isUnverifiedAi(x.blame)) ||
                    vInXrefs.some((x) => !isUnverifiedAi(x.blame)) ||
                    vChains.some((c) => !isUnverifiedAi(c.blame)) ||
                    vReads.some((r) => !isUnverifiedAi(r.blame));
                  const hasPendingAi =
                    vNotes.some((n) => isUnverifiedAi(n.blame)) ||
                    vXrefs.some((x) => isUnverifiedAi(x.blame)) ||
                    vInXrefs.some((x) => isUnverifiedAi(x.blame)) ||
                    vChains.some((c) => isUnverifiedAi(c.blame)) ||
                    vReads.some((r) => isUnverifiedAi(r.blame));
                  const isSelected = selectedSet.has(vr);
                  const numDisp = displayVerseNumber(v, model.viewV11n);
                  const { wrapMark, translationFallbackMark } = resolveWholeVerseMark(
                    v,
                    model.translation,
                    staticMarks,
                  );
                  const outerHighlightStyle =
                    !isVbv && wrapMark && wrapMark.style !== "underline" ? wrapMark.style : null;

                  return h.span
                    .key(vr)
                    .ref(VerseRef.at(vr))
                    .class(
                      "v-inline",
                      outerHighlightStyle && `book-hl hl-${outerHighlightStyle}`,
                      isSelected && "is-selected",
                      spotlightSet.has(vr) && "is-arrival-spotlight",
                      joinPrev && "hl-join-prev",
                      joinNext && "hl-join-next",
                    )
                    .attr(
                      "title",
                      outerHighlightStyle && translationFallbackMark
                        ? translationFallbackMark.tr
                          ? `Anchored in ${translationFallbackMark.tr}: "${translationFallbackMark.quote}"`
                          : `Phrase: "${translationFallbackMark.quote}"`
                        : undefined,
                    )
                    .on("pointerdown", ({ shift, button, pointerType }) => {
                      if (pointerType === "touch" || button !== 0) return undefined;
                      // While Spotlight is active with no selection dock open, let a click dismiss Spotlight
                      // cleanly via `.book-main` without hijacking drags or popping up the selection dock.
                      if (hasArrivalSpotlight && model.selAnchor === null) return undefined;
                      return Msg.VersePointerDown({ ref: vr, shift });
                    })
                    .on("pointerenter", ({ pointerType }) =>
                      pointerType === "touch" ? undefined : Msg.VersePointerEnter({ ref: vr }),
                    )
                    .on("click", ({ pointerType }) => {
                      if (pointerType !== "touch") return undefined;
                      if (hasArrivalSpotlight && model.selAnchor === null) {
                        return Msg.ClearArrivalSpotlight();
                      }
                      if (
                        model.selAnchor === vr &&
                        model.selFocus === vr &&
                        !model.editingNoteStart &&
                        !model.inlineDraft
                      ) {
                        return Msg.ClearSelection();
                      }
                      return Msg.OpenVerseDock({ ref: vr });
                    })
                    .children(
                      h.sup
                        .class(
                          "v-sup",
                          numDisp.shifted && "is-shifted",
                          hasHumanArtifact && "has-note",
                          !hasHumanArtifact && hasPendingAi && "has-ai",
                        )
                        .attr(
                          "title",
                          numDisp.note ??
                            (hasHumanArtifact || hasPendingAi
                              ? `${humanRefLabel(vr)} — click to view study artifacts`
                              : humanRefLabel(vr)),
                        )
                        .children(numDisp.label),
                      renderInlineVerseText(
                        h,
                        v,
                        model.translation,
                        staticMarks,
                        ruleMarks,
                        isVbv,
                      ),
                      joinNext ? h.text(" ") : null,
                    );
                };

                const renderVbvSidenote = ({
                  ref,
                  verseLabel,
                  notes,
                }: {
                  ref: string;
                  verseLabel: string;
                  notes: NoteArtifact[];
                }) => {
                  const isExpanded = model.marginNotes === "preview";
                  const noteCountLabel = notes.length > 1 ? `${notes.length} notes` : "note";
                  return h.div
                    .key(`sn:${ref}`)
                    .class("sidenote", isExpanded ? "is-open" : "is-collapsed")
                    .children(
                      h.div.class("sidenote-head").children(
                        h.button
                          .class("sidenote-toggle")
                          .attr("type", "button")
                          .attr("aria-label", `Open margin ${noteCountLabel} for verse ${verseLabel}`)
                          .attr("title", `Open ${noteCountLabel} on v. ${verseLabel}`)
                          .on("click", Msg.OpenVerseDock({ ref }))
                          .children(
                            icon(h, I.note, 12),
                            notes.length > 1
                              ? h.span.class("sn-count").children(String(notes.length))
                              : null,
                          ),
                      ),
                      isExpanded
                        ? h.div
                            .class("sidenote-body")
                            .attr("role", "button")
                            .attr("tabindex", "0")
                            .attr("title", `Open ${noteCountLabel} on v. ${verseLabel}`)
                            .on("click", Msg.OpenVerseDock({ ref }))
                            .on(
                              "keydown",
                              ({ key }) =>
                                key === "Enter" || key === " "
                                  ? Msg.OpenVerseDock({ ref })
                                  : undefined,
                              { preventDefault: true },
                            )
                            .children(
                              ...notes.map((note) =>
                                h.div
                                  .key(`sn-item:${note.id}`)
                                  .class("sidenote-item")
                                  .children(
                                    renderInlineNote(
                                      h,
                                      note.text,
                                      note.tags,
                                      note.computedTags,
                                    ),
                                  ),
                              ),
                            )
                        : null,
                    );
                };

                const seenChapterNoteIds = new Set<string>();
                return groupChapterBlocksIntoSections(chapKey, blocks).map((section) => {
                  const sectionGroups: Array<{
                    ref: string;
                    verseLabel: string;
                    notes: NoteArtifact[];
                  }> = [];
                  const sideNotesByRef = new Map<
                    string,
                    { ref: string; verseLabel: string; notes: NoteArtifact[] }
                  >();
                  let totalSectionNotes = 0;

                  for (const vr of section.verses) {
                    const v = VERSE_BY_REF.get(vr);
                    if (!v) continue;
                    for (const n of notesByVerse.get(vr) ?? []) {
                      if (isUnverifiedAi(n.blame) || seenChapterNoteIds.has(n.id)) continue;
                      // Anchor sidenote on the first verse of its range
                      if (expandRefToVerses(n.ref)[0] !== vr) continue;
                      seenChapterNoteIds.add(n.id);
                      let group = sideNotesByRef.get(vr);
                      if (!group) {
                        group = {
                          ref: vr,
                          verseLabel: displayVerseNumber(v, model.viewV11n).label,
                          notes: [],
                        };
                        sideNotesByRef.set(vr, group);
                        sectionGroups.push(group);
                      }
                      group.notes.push(n);
                      totalSectionNotes++;
                    }
                  }

                  const headingEl = section.heading
                    ? h.h2.key(`h:${section.id}`).class("section-heading").children(section.heading)
                    : null;

                  if (isVbv) {
                    return h.div
                      .key(section.id)
                      .class("usfm-section")
                      .children(
                        headingEl,
                        ...section.paragraphs.map((para) =>
                          h.div
                            .key(`p:${chapKey}:${para.blockIdx}`)
                            .class("para-row", para.poetry && "is-poetry", "is-vbv")
                            .children(
                              h.div.class("bible-para").children(
                                ...para.verses.map((vr) => {
                                  const node = renderVerseNode(vr);
                                  if (!node) return null;
                                  const sn = sideNotesByRef.get(vr);
                                  const hasOpenSn = Boolean(
                                    sn && model.marginNotes === "preview",
                                  );
                                  return h.div
                                    .key(`vr:${vr}`)
                                    .class("vbv-row", hasOpenSn && "has-open-sidenote")
                                    .children(
                                      node,
                                      sn
                                        ? h.aside
                                            .class("wide-margin is-vbv-margin")
                                            .children(renderVbvSidenote(sn))
                                        : null,
                                    );
                                }),
                              ),
                            ),
                        ),
                      );
                  }

                  const isExpanded = model.marginNotes === "preview";
                  const hasOpenSectionSn = totalSectionNotes > 0 && isExpanded;
                  const sectionLabel = section.heading ?? humanRefLabel(section.canonicalRef);
                  const sectionCountLabel =
                    totalSectionNotes > 1 ? `${totalSectionNotes} notes` : "note";

                  return h.div
                    .key(section.id)
                    .class("usfm-section")
                    .children(
                      headingEl,
                      h.div
                        .class("usfm-section-body", hasOpenSectionSn && "has-open-sidenote")
                        .children(
                          h.div.class("usfm-section-paras").children(
                            ...section.paragraphs.map((para) => {
                              const paraWashes = para.verses.map(resolveVerseBgWash);
                              return h.div
                                .key(`p:${chapKey}:${para.blockIdx}`)
                                .class("para-row", para.poetry && "is-poetry")
                                .children(
                                  h.p.class("bible-para").children(
                                    ...para.verses.flatMap((vr, vIdx) => {
                                      const wash = paraWashes[vIdx];
                                      const isSpot = spotlightSet.has(vr);
                                      const joinPrev = Boolean(
                                        wash &&
                                          vIdx > 0 &&
                                          paraWashes[vIdx - 1] === wash &&
                                          (!hasArrivalSpotlight ||
                                            isSpot === spotlightSet.has(para.verses[vIdx - 1])),
                                      );
                                      const joinNext = Boolean(
                                        wash &&
                                          vIdx < para.verses.length - 1 &&
                                          paraWashes[vIdx + 1] === wash &&
                                          (!hasArrivalSpotlight ||
                                            isSpot === spotlightSet.has(para.verses[vIdx + 1])),
                                      );
                                      const node = renderVerseNode(vr, joinPrev, joinNext);
                                      if (!node) return [];
                                      return vIdx < para.verses.length - 1 && !joinNext
                                        ? [node, h.text(" ")]
                                        : [node];
                                    }),
                                  ),
                                );
                            }),
                          ),

                          // Single grouped wide-margin sidenote cue per USFM section (desktop only)
                          totalSectionNotes > 0
                            ? h.aside.class("wide-margin is-section-margin").children(
                                h.div
                                  .key(`sn:${section.id}`)
                                  .class("sidenote", isExpanded ? "is-open" : "is-collapsed")
                                  .children(
                                    h.div.class("sidenote-head").children(
                                      h.button
                                        .class("sidenote-toggle")
                                        .attr("type", "button")
                                        .attr("aria-label", `Open ${sectionCountLabel} in ${sectionLabel}`)
                                        .attr("title", `Open ${sectionCountLabel} in ${sectionLabel}`)
                                        .on("click", Msg.OpenVerseDock({ ref: section.canonicalRef }))
                                        .children(
                                          icon(h, I.note, 12),
                                          totalSectionNotes > 1
                                            ? h.span.class("sn-count").children(String(totalSectionNotes))
                                            : null,
                                        ),
                                    ),
                                    isExpanded
                                      ? h.div.class("sidenote-groups").children(
                                          ...sectionGroups.map((grp) => {
                                            const grpCount =
                                              grp.notes.length > 1
                                                ? `${grp.notes.length} notes`
                                                : "note";
                                            return h.div
                                              .key(`sng:${grp.ref}`)
                                              .class("sidenote-body is-section-group")
                                              .attr("role", "button")
                                              .attr("tabindex", "0")
                                              .attr("title", `Open ${grpCount} on v. ${grp.verseLabel}`)
                                              .on("click", Msg.OpenVerseDock({ ref: grp.ref }))
                                              .on(
                                                "keydown",
                                                ({ key }) =>
                                                  key === "Enter" || key === " "
                                                    ? Msg.OpenVerseDock({ ref: grp.ref })
                                                    : undefined,
                                                { preventDefault: true },
                                              )
                                              .children(
                                                h.span.class("sn-num").children(`v. ${grp.verseLabel}`),
                                                ...grp.notes.map((note) =>
                                                  h.div
                                                    .key(`sn-item:${note.id}`)
                                                    .class("sidenote-item")
                                                    .children(
                                                      renderInlineNote(
                                                        h,
                                                        note.text,
                                                        note.tags,
                                                        note.computedTags,
                                                      ),
                                                    ),
                                                ),
                                              );
                                          }),
                                        )
                                      : null,
                                  ),
                              )
                            : null,
                        ),
                    );
                });
              })(),
              !isLoadingChap
                ? (() => {
                    const chapPrev = prevLoadedChapter(chapKey);
                    const chapNext = nextLoadedChapter(chapKey);
                    return h.nav
                      .class("chapter-foot-nav")
                      .attr("aria-label", `${humanRefLabel(chapKey)} chapter navigation`)
                      .children(
                        chapPrev
                          ? h.button
                              .class("chapter-foot-btn is-prev")
                              .attr("type", "button")
                              .attr("aria-label", `Previous chapter: ${humanRefLabel(chapPrev)}`)
                              .attr("title", `Go to ${humanRefLabel(chapPrev)} ([)`)
                              .on("click", Msg.SelectChapter({ chapter: chapPrev, recordHistory: false, slide: -1 }))
                              .children(
                                icon(h, I.chevLeft, 13),
                                h.span.children(humanRefLabel(chapPrev)),
                              )
                          : h.span.class("chapter-foot-spacer").attr("aria-hidden", "true"),
                        chapNext
                          ? h.button
                              .class("chapter-foot-btn is-next")
                              .attr("type", "button")
                              .attr("aria-label", `Next chapter: ${humanRefLabel(chapNext)}`)
                              .attr("title", `Go to ${humanRefLabel(chapNext)} (])`)
                              .on("click", Msg.SelectChapter({ chapter: chapNext, recordHistory: false, slide: 1 }))
                              .children(
                                h.span.children(humanRefLabel(chapNext)),
                                icon(h, I.chevRight, 13),
                              )
                          : h.span.class("chapter-foot-spacer").attr("aria-hidden", "true"),
                      );
                  })()
                : null,
            );
        }),

        // Quiet end-of-canon note once the user reaches Revelation 22
        !nextChap
          ? h.div
              .class("scroll-end")
              .children(
                `End of Scripture · ${formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) || formatShortcutCombo("mod+k")} to jump anywhere`,
              )
          : null,
      ),


      // =====================================================================
      // LAYER 0B — FULL-PAGE RAW .LEAF MODE (alternates cleanly with Reader)
      // =====================================================================
      renderRawWorkspace(h, model, tools, scriptState),

      // =====================================================================
      // LAYER 1 — UNIFIED FOCUSED PASSAGE MODAL (Study + Side-by-Side Compare)
      // =====================================================================
      renderPassageModal(h, model, ws, tools, sel, todayIso),

      // =====================================================================
      // CONVERT DRAFT PREVIEW MODAL (preview-before-apply .leaf confirmation)
      // =====================================================================
      renderConvertPreviewModal(h, model, tools),

      // =====================================================================
      // READ-ONLY SHARE LINK MODAL (`/s#v1.<payload>`)
      // =====================================================================
      model.shareModalOpen
        ? (() => {
            const chapterLabel = humanRefLabel(model.currentChapter);
            const bookCode = parseRef(model.currentChapter)?.book ?? "";
            const bookLabel = BOOK_BY_CODE.get(bookCode)?.name ?? (bookCode || "Book");
            const sizeKb =
              model.shareHashChars > 0 ? `${(model.shareHashChars / 1024).toFixed(1)} KB link` : "";
            const canCopy = Boolean(model.shareUrl && !model.shareTooLarge && !model.shareBuilding);
            const scopeItems: ReadonlyArray<{ id: ShareScopeKind; label: string }> = [
              { id: "full", label: "Full study" },
              { id: "chapter", label: chapterLabel },
              { id: "book", label: bookLabel },
              { id: "query", label: "Query" },
            ];
            return h.div
              .class("share-backdrop")
              .on("mousedown", Msg.CloseShareModal())
              .children(
                h.div
                  .class("share-modal")
                  .attr("role", "dialog")
                  .attr("aria-modal", "true")
                  .attr("aria-label", "Share read-only link")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("share-modal-head").children(
                      h.div.class("share-modal-title-group").children(
                        h.h2.class("share-modal-title").children(
                          model.shareMode === "live" ? "Live Space link" : "Share study",
                        ),
                      ),
                      h.button
                        .class("nav-ico-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Close share dialog")
                        .on("click", Msg.CloseShareModal())
                        .children(icon(h, I.close, 16)),
                    ),
                    h.div
                      .class("share-mode-seg")
                      .attr("role", "tablist")
                      .attr("aria-label", "Share link mode")
                      .children(
                        h.button
                          .class("share-scope-btn", model.shareMode === "snapshot" && "is-active")
                          .attr("type", "button")
                          .attr("role", "tab")
                          .attr("aria-selected", model.shareMode === "snapshot" ? "true" : "false")
                          .on("click", Msg.SetShareMode({ mode: "snapshot" }))
                          .children("Snapshot"),
                        h.button
                          .class("share-scope-btn", model.shareMode === "live" && "is-active")
                          .attr("type", "button")
                          .attr("role", "tab")
                          .attr("aria-selected", model.shareMode === "live" ? "true" : "false")
                          .on("click", Msg.SetShareMode({ mode: "live" }))
                          .children("Live"),
                      ),
                    h.div
                      .class("share-scope-seg")
                      .attr("role", "group")
                      .attr("aria-label", "Share scope")
                      .children(
                        ...scopeItems.map((item) =>
                          h.button
                            .key(`ss:${item.id}`)
                            .class("share-scope-btn", model.shareScope === item.id && "is-active")
                            .attr("type", "button")
                            .attr("aria-pressed", model.shareScope === item.id ? "true" : "false")
                            .on("click", Msg.SetShareScope({ scope: item.id }))
                            .children(item.label),
                        ),
                      ),
                    model.shareScope === "query"
                      ? h.div.class("share-field").children(
                          h.label.class("share-label").attr("for", "share-query-input").children("Subsection query"),
                          h.input
                            .class("share-input")
                            .attr("id", "share-query-input")
                            .attr("type", "text")
                            .attr("spellcheck", "false")
                            .attr(
                              "placeholder",
                              model.shareMode === "live"
                                ? "#question, #romans-2027, Romans 8, or notes where tag = #sermon"
                                : 'Romans 8, #question, #justification, verses where text ~ "grace", or G4151',
                            )
                            .value(model.shareQuery)
                            .on("input", ({ value }) => Msg.SetShareQuery({ value })),
                        )
                      : null,
                    h.div.class("share-field").children(
                      h.label.class("share-label").attr("for", "share-title-input").children("Title"),
                      h.input
                        .class("share-input")
                        .attr("id", "share-title-input")
                        .attr("type", "text")
                        .attr("placeholder", "Title shown to readers")
                        .value(model.shareTitle)
                        .on("input", ({ value }) => Msg.SetShareTitle({ value })),
                    ),
                    model.shareMode === "live"
                      ? h.div.class("share-live-panel").children(
                          model.liveShareError
                            ? h.div.class("share-status is-err").attr("role", "alert").children(model.liveShareError)
                            : null,
                          !model.accountUserId
                            ? h.div.class("share-modal-actions").children(
                                h.button
                                  .class("share-cta-primary")
                                  .attr("type", "button")
                                  .on("click", Msg.AccountStartSignIn())
                                  .children(
                                    isRouteBibleHosted()
                                      ? "Sign in with route.bible"
                                      : "Sign in to create Live link",
                                  ),
                              )
                            : h.div.class("share-modal-actions").children(
                                h.button
                                  .class("share-cta-primary")
                                  .attr("type", "button")
                                  .attr("disabled", model.liveShareBusy ? "true" : undefined)
                                  .attr("title", "Create a live updating .leaf link")
                                  .on("click", Msg.CreateLiveShareClick())
                                  .children(
                                    icon(h, I.link, 13),
                                    model.liveShareBusy ? "Creating…" : "Create",
                                  ),
                              ),
                          model.accountUserId && (model.liveSharesLoading || model.liveShares.length > 0)
                            ? h.div.class("share-live-list").children(
                                model.liveSharesLoading && model.liveShares.length === 0
                                  ? h.div.class("share-status").children("Loading Live links…")
                                  : null,
                                ...model.liveShares.map((item) =>
                                  h.div.key(item.id).class("share-live-row").children(
                                    h.div.class("share-live-row-main").children(
                                      h.span.class("share-live-row-title").children(item.title),
                                      h.span.class("share-live-row-scope").children(
                                        item.scopeKind === "full"
                                          ? "Full"
                                          : item.scopeRef || item.scopeKind,
                                      ),
                                    ),
                                    h.div.class("share-live-row-actions").children(
                                      h.button
                                        .class("space-row-export")
                                        .attr("type", "button")
                                        .attr("aria-label", `Copy ${item.title} Live link`)
                                        .attr("title", model.liveShareCopiedId === item.id ? "Copied" : "Copy Live link")
                                        .on("click", Msg.CopyLiveShareLink({ id: item.id, token: item.token }))
                                        .children(icon(h, model.liveShareCopiedId === item.id ? I.check : I.copy, 12)),
                                      h.button
                                        .class("space-row-remove")
                                        .attr("type", "button")
                                        .attr("aria-label", `Revoke ${item.title}`)
                                        .attr("title", "Revoke Live link")
                                        .on("click", Msg.RevokeLiveShareClick({ id: item.id }))
                                        .children(icon(h, I.close, 12)),
                                    ),
                                  ),
                                ),
                              )
                            : null,
                        )
                      : null,
                    model.shareMode === "snapshot"
                      ? model.shareError
                        ? h.div.class("share-status is-err").attr("role", "alert").children(model.shareError)
                        : model.shareTooLarge
                          ? h.div.class("share-status is-err").children(
                              h.span.children(
                                `Too large for a snapshot link (${sizeKb}). Use Live, narrow the scope, or export HTML.`,
                              ),
                              h.button
                                .class("drop-pill")
                                .attr("type", "button")
                                .on("click", Msg.SetShareMode({ mode: "live" }))
                                .children("Live"),
                              h.button
                                .class("drop-pill")
                                .attr("type", "button")
                                .on("click", Msg.ExportHtml())
                                .children(".html"),
                            )
                          : h.div.class("share-status").children(
                              h.span.class("share-status-meta").children(
                                model.shareBuilding
                                  ? "Preparing link…"
                                  : `${model.shareSummary}${sizeKb ? ` · ${sizeKb}` : ""}`,
                              ),
                              model.sharePreviewLeaf
                                ? h.button
                                    .class("ico-pill share-preview-ico", model.sharePreviewOpen && "is-active")
                                    .attr("type", "button")
                                    .attr("aria-expanded", model.sharePreviewOpen ? "true" : "false")
                                    .attr("aria-label", model.sharePreviewOpen ? "Hide .leaf source" : "Inspect .leaf source")
                                    .attr("title", model.sharePreviewOpen ? "Hide .leaf source" : "Inspect .leaf source")
                                    .on("click", Msg.ToggleSharePreview())
                                    .children(icon(h, I.code, 14))
                                : null,
                            )
                      : null,
                    model.shareMode === "snapshot" && model.sharePreviewOpen && model.sharePreviewLeaf
                      ? h.pre.class("share-raw-preview").children(model.sharePreviewLeaf)
                      : null,
                    !ws.allNotes.some((n) => {
                      const p = parseRef(n.ref);
                      return p !== null && p.chapter !== null && `${p.book}.${p.chapter}` === model.currentChapter;
                    })
                      ? h.button
                          .class("engrave-start-notes-cta")
                          .attr("type", "button")
                          .on(
                            "click",
                            Msg.StartChapterNote({ ref: model.currentChapter, prefill: "" }),
                          )
                          .children(
                            h.span.class("engrave-cta-left").children(
                              icon(h, I.note, 13),
                              `Start notes on ${humanRefLabel(model.currentChapter)}`,
                            ),
                            icon(h, I.chevRight, 12),
                          )
                      : null,
                    model.shareMode === "snapshot"
                      ? h.div.class("share-modal-actions").children(
                          h.button
                            .class("share-cta-primary")
                            .attr("type", "button")
                            .attr("disabled", canCopy ? undefined : "true")
                            .attr("title", "Copy shareable link")
                            .on("click", Msg.CopyShareLink())
                            .children(
                              icon(h, model.shareCopied ? I.check : I.copy, 13),
                              model.shareCopied ? "Copied" : "Copy",
                            ),
                          h.button
                            .class("share-cta-ico")
                            .attr("type", "button")
                            .attr("disabled", canCopy ? undefined : "true")
                            .attr("aria-label", "Open link preview")
                            .attr("title", "Open link preview")
                            .on("click", Msg.OpenSharePreview())
                            .children(icon(h, I.arrowUpRight, 15)),
                        )
                      : null,
                  ),
              );
          })()
        : null,

      // =====================================================================
      // INLINE TYPOGRAPHIC WASHI NOTE ENGRAVER STUDIO
      // =====================================================================
      renderEngraverModal(h, model, ws),

      // =====================================================================
      // PROPOSAL TRIAGE DESK
      // =====================================================================
      renderTriageModal(h, model, ws),
    );
  },
});
