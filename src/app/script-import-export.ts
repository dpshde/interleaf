import { Command } from "effect/ui";
import { type Html, HtmlCommand } from "effect/ui/html";
import { sanitizeLayerFilename } from "../core/github-sync";
import {
  bookDisplayName,
  extractSpaceTitleFromSource,
  formatCompactLicense,
  formatLibraryBytes,
  formatLibraryCounts,
  FULL_PACK_BOOK_CODE,
  fullWorkOptionLabel,
  getCachedLibraryCatalog,
  groupLoadedSpaces,
  isLibraryPackStarred,
  LIBRARY_CATEGORIES,
  LIBRARY_GITHUB_REPO_URL,
  LIBRARY_GITHUB_REQUESTS_URL,
  LIBRARY_GITHUB_SUBMIT_URL,
  type LibraryPack,
  makeCustomSpaceLeafSource,
  orderedPackBookCodes,
  pickDefaultBookForPack,
  resolveLibraryUrl,
  resolvePackSelection,
  sortLibraryPacksWithStarred,
  SPACE_GROUP_PREVIEW_LIMIT,
  toggleStarredLibraryPack,
  uniqueSpaceFilename,
} from "../core/leaf-library";
import {
  actorsDiffer,
  computeLeafMergePreview,
  defaultLeafMergeConfig,
  executeLeafMerge,
  listAllLeafFiles,
  listSelectableAnnotations,
  PRIMARY_LEAF_ID,
  type SelectableAnnotation,
  type SelectableAnnotationKind,
} from "../core/leaf-merge";
import { tokenizeScript } from "../core/highlight";
import {
  formatActor,
  formatSpaceDeletePrompt,
  parseDocument,
  sliceSelectedArtifacts,
  summarizeSpaceDeletion,
  todayIsoDate,
  updateDocumentTitle,
} from "../core/parser";
import { combineDocumentsToSource, normalizeTag, tagFromFilename } from "../core/workspace";
import {
  CopySkillFromUrl,
  CopyToClipboard,
  ExportCsvFile,
  ExportGitBundle,
  ExportHtmlFile,
  ExportJsonFile,
  ExportLeafFile,
  ExportMarkdownFile,
  FetchLibraryLeaf,
  FetchLiveSpace,
  ImportLeafFile,
  ImportWithWasm,
  LoadLibraryCatalog,
  LoadStudyTools,
  StartYouVersionOAuth,
} from "../storage";
import { deriveLiveLayerIdentity } from "../core/live-spaces";
import { getStudyTools } from "../study-tools-loader";
import type { StudyTools } from "../study-tools-types";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  findFirstChapterInSource,
  FollowSpaceInputRef,
  I,
  icon,
  initialStreamFor,
  loadBooksForChapters,
  markProgrammaticScroll,
  type Model,
  Msg,
  NewSpaceInputRef,
  persistCmd,
  PRIMARY_FILE_NAME,
  RenameSpaceInputRef,
  renderTextWithAtRefs,
  scrollToChapterCmd,
  spaceDisplayName,
} from "./def";
import { commitSourceChange } from "./script-scope";
import { renderCodeHighlightLayer } from "./script-overlay";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

const CLEAR_IMPORT_STATE = {
  pendingImport: null,
  importError: null,
  pasteImportOpen: false,
  pasteImportDraft: "",
  libraryDownloadingId: null,
  importMode: "space" as const,
  importSelectedLines: [] as number[],
  importPickKind: "all",
  importPickQuery: "",
  importTargetSpaceId: PRIMARY_LEAF_ID,
  importConfirmArmed: false,
} as const;

export type ScriptImportExportMsgTag =
  | "ExportLeaf"
  | "ExportMarkdown"
  | "ExportHtml"
  | "ExportCsv"
  | "ExportJson"
  | "OpenExportMenu"
  | "DismissImportError"
  | "ExportGitRepo"
  | "ImportLeaf"
  | "OpenPasteImport"
  | "ClosePasteImport"
  | "PasteImportInput"
  | "SubmitPasteImport"
  | "OpenLibraryImport"
  | "CloseLibraryImport"
  | "OpenNewSpace"
  | "CloseNewSpace"
  | "NewSpaceInput"
  | "CreateSpace"
  | "OpenFollowSpace"
  | "CloseFollowSpace"
  | "FollowSpaceInput"
  | "SubmitFollowSpace"
  | "RefreshLiveSpace"
  | "DuplicateLiveSpace"
  | "LiveSpaceFetched"
  | "SetActiveWriteSpace"
  | "SetSpacesTab"
  | "ToggleSpacesGroup"
  | "LibraryCatalogLoaded"
  | "SetLibraryCategory"
  | "SetLibraryQuery"
  | "SetLibraryBook"
  | "ToggleStarLibraryPack"
  | "DownloadLibraryPack"
  | "LibraryPackDownloaded"
  | "LoadedLeafFile"
  | "ImportReady"
  | "SetImportTag"
  | "SetImportMode"
  | "ToggleImportLine"
  | "SetImportSelectedLines"
  | "SetImportPickKind"
  | "SetImportPickQuery"
  | "SetImportTargetSpace"
  | "SetImportConfirmArmed"
  | "CommitImportSelected"
  | "CommitImportLayer"
  | "CancelImport"
  | "ImportYouVersion"
  | "YouVersionOAuthFailed"
  | "YouVersionImportCompleted"
  | "ViewLeafSolo"
  | "TogglePrimaryOverlay"
  | "ToggleLayer"
  | "RequestRemoveLayer"
  | "CancelDeleteSpace"
  | "RemoveLayer"
  | "StartRenameSpace"
  | "RenameSpaceTitleInput"
  | "RenameSpaceFileInput"
  | "CancelRenameSpace"
  | "CommitRenameSpace"
  | "FoldLayerIntoPrimary"
  | "ExportLayerLeaf"
  | "OpenMergeLeafPanel"
  | "UpdateMergeConfig"
  | "SetMergePickQuery"
  | "SetMergePickKind"
  | "SetMergeConfirmArmed"
  | "ExecuteLeafMerge"
  | "CloseMergePanel"
  | "DismissAutoImportNotice"
  | "CopySkillCurl"
  | "CopySkillMd"
  | "SkillMdLoaded";

function parseImportTags(raw: string): string[] {
  const norm = getStudyTools()?.normalizeTag ?? normalizeTag;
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

export const scriptImportExportHandlers: AppHandlerMap<ScriptImportExportMsgTag> = {
  ExportLeaf: ($) =>
    $.run(
      ExportLeafFile.make({ filename: "interleaf-study.leaf", source: $.model.source }),
    ),
  ExportMarkdown: ($, { wikilinks }) =>
    $.run(
      ExportMarkdownFile.make({
        filename: wikilinks ? "interleaf-obsidian.md" : "interleaf-study.md",
        source: $.model.source,
        wikilinks,
      }),
    ),
  ExportHtml: ($) =>
    $.run(
      ExportHtmlFile.make({ filename: "interleaf-study.html", source: $.model.source }),
    ),
  ExportCsv: ($) =>
    $.run(
      ExportCsvFile.make({ filename: "interleaf-study.csv", source: $.model.source }),
    ),
  ExportJson: ($) =>
    $.run(
      ExportJsonFile.make({ filename: "interleaf-study.json", source: $.model.source }),
    ),
  OpenExportMenu: ($) => $.evolve({ openPanel: "script", scriptTab: "export" }),
  DismissImportError: ($) => $.evolve({ importError: null }),
  ExportGitRepo: ($) =>
    $.run(
      ExportGitBundle.make({
        filename: "interleaf-study.bundle",
        authorName: activeHumanActor($.model),
        commits: [...$.model.commits],
        currentSource: $.model.source,
        currentLayers: [...$.model.layers],
      }),
    ),
  ImportLeaf: ($) =>
    $.evolve({ pasteImportOpen: false }).run(
      ImportLeafFile.make().pipe(Command.map((file) => Msg.LoadedLeafFile({ file }))),
    ),
  ImportYouVersion: ($) =>
    $.evolve({
      openPanel: "script",
      scriptTab: "source",
      pasteImportOpen: false,
      pendingImport: null,
      importError: null,
      yvImporting: true,
    }).run(
      StartYouVersionOAuth.make().pipe(
        Command.map((res) => (res.error ? Msg.YouVersionOAuthFailed({ error: res.error }) : Msg.Noop())),
      ),
    ),
  YouVersionOAuthFailed: ($, { error }) =>
    $.evolve({
      yvImporting: false,
      openPanel: "script",
      scriptTab: "source",
      importError: {
        filename: "youversion-account.json",
        format: "youversion-oauth",
        error,
        hint: "You can retry YouVersion OAuth, choose an exported file, or paste text directly.",
        warnings: [],
      },
    }),
  YouVersionImportCompleted: ($, { ok, filename, jsonText, error, details, warnings }) => {
    if (!ok || !jsonText) {
      return $.evolve({
        yvImporting: false,
        openPanel: "script",
        scriptTab: "source",
        importError: {
          filename,
          format: "youversion-oauth",
          error: error ?? "Could not import notes from YouVersion.",
          hint: "You can retry YouVersion OAuth, or paste/upload a YouVersion export file instead.",
          warnings: [...details, ...warnings],
        },
      });
    }
    return $.evolve({ yvImporting: false, importError: null }).run(
      ImportWithWasm.make({
        filename,
        content: jsonText,
        extraDetails: [...details],
        extraWarnings: [...warnings],
        autoMountLayer: true,
      }).pipe(
        Command.map((pending) => Msg.ImportReady({ pending })),
      ),
    );
  },
  OpenPasteImport: ($) => {
    const fromOmni = $.model.openPanel === "omni";
    return $.evolve({
      openPanel: "script",
      scriptTab: "source",
      pasteImportOpen: fromOmni ? true : !$.model.pasteImportOpen,
      ...(fromOmni ? { pendingImport: null } : {}),
      importError: null,
    });
  },
  ClosePasteImport: ($) => $.evolve({ pasteImportOpen: false, pasteImportDraft: "" }),
  PasteImportInput: ($, { value }) => $.evolve({ pasteImportDraft: value }),
  OpenLibraryImport: ($) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      openPanel: "spaces-sheet",
      spacesTab: "library",
      spacesExpandedGroups: [],
      libraryLoading: !hasCatalog,
      libraryReady: hasCatalog,
      libraryError: null,
      pasteImportOpen: false,
      importError: null,
    });
    if (hasCatalog) return next;
    return next.run(
      LoadLibraryCatalog.make({}).pipe(
        Command.map((res) => Msg.LibraryCatalogLoaded({ ok: res.ok, error: res.error })),
      ),
    );
  },
  CloseLibraryImport: ($) =>
    $.evolve({
      openPanel: $.model.openPanel === "spaces-sheet" ? "none" : $.model.openPanel,
      libraryDownloadingId: null,
    }),
  OpenNewSpace: ($) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      openPanel: "spaces-sheet",
      spacesTab: "spaces",
      spacesExpandedGroups: [],
      newSpaceOpen: true,
      newSpaceDraft: "",
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
      followSpaceOpen: false,
      followSpaceError: null,
      pendingDeleteSpaceId: null,
      libraryQuery: "",
      libraryLoading: !hasCatalog,
      libraryReady: hasCatalog,
      libraryError: null,
    });
    const cmds: AppCmd[] = [HtmlCommand.focus(NewSpaceInputRef, () => Msg.Noop())];
    if (!hasCatalog) {
      cmds.push(
        LoadLibraryCatalog.make({}).pipe(
          Command.map((res) => Msg.LibraryCatalogLoaded({ ok: res.ok, error: res.error })),
        ),
      );
    }
    return next.run(...cmds);
  },
  CloseNewSpace: ($) => $.evolve({ newSpaceOpen: false, newSpaceDraft: "" }),
  NewSpaceInput: ($, { value }) => $.evolve({ newSpaceDraft: value }),
  CreateSpace: ($, { name }) => {
    const raw = (name ?? $.model.newSpaceDraft).replace(/[\r\n]+/g, " ").trim();
    const existingNames = $.model.layers.map((l) => l.name);
    const filename = uniqueSpaceFilename(raw || "Space", existingNames);
    const fallbackNum = filename.match(/-(\d+)\.leaf$/)?.[1];
    const displayTitle =
      raw && /\.leaf$/i.test(raw)
        ? spaceDisplayName(filename)
        : raw || (fallbackNum ? `Space ${fallbackNum}` : "Space 1");
    const actor = activeHumanActor($.model);
    const leafSource = makeCustomSpaceLeafSource(displayTitle, actor, todayIsoDate());
    const layerId = `layer:${filename}`;
    const nextLayers = [
      { id: layerId, name: filename, source: leafSource, enabled: true, editable: true },
      ...$.model.layers.map((l) => (l.enabled ? { ...l, enabled: false } : l)),
    ];
    const patch = {
      layers: nextLayers,
      primaryEnabled: false,
      activeWriteSpaceId: layerId,
      newSpaceOpen: false,
      newSpaceDraft: "",
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
      pendingDeleteSpaceId: null,
      chapterEditorDraft: null,
      rawWindowStart: 0,
      openPanel: "none" as const,
      dataRev: $.model.dataRev + 1,
    };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
  OpenFollowSpace: ($) =>
    $.evolve({
      openPanel: "spaces-sheet",
      spacesTab: "spaces",
      newSpaceOpen: false,
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
      followSpaceOpen: true,
      followSpaceError: null,
      pendingDeleteSpaceId: null,
    }).run(HtmlCommand.focus(FollowSpaceInputRef, () => Msg.Noop())),
  CloseFollowSpace: ($) =>
    $.evolve({ followSpaceOpen: false, followSpaceDraft: "", followSpaceBusy: false, followSpaceError: null }),
  FollowSpaceInput: ($, { value }) => $.evolve({ followSpaceDraft: value, followSpaceError: null }),
  SubmitFollowSpace: ($) => {
    const raw = $.model.followSpaceDraft.trim();
    if (!raw || $.model.followSpaceBusy) return $.model;
    return $.evolve({ followSpaceBusy: true, followSpaceError: null }).run(
      FetchLiveSpace.make({
        url: raw,
        prevEtag: null,
        intent: "follow",
        layerId: null,
      }).pipe(Command.map((res) => Msg.LiveSpaceFetched(res))),
    );
  },
  RefreshLiveSpace: ($, { id }) => {
    const layer = $.model.layers.find((l) => l.id === id);
    if (!layer?.feedUrl || $.model.refreshingLayerId === id) return $.model;
    return $.evolve({ refreshingLayerId: id, followSpaceError: null }).run(
      FetchLiveSpace.make({
        url: layer.feedUrl,
        prevEtag: layer.feedEtag ?? null,
        intent: "refresh",
        layerId: id,
      }).pipe(Command.map((res) => Msg.LiveSpaceFetched(res))),
    );
  },
  DuplicateLiveSpace: ($, { id }) => {
    const layer = $.model.layers.find((l) => l.id === id);
    if (!layer) return $.model;
    const baseTitle = extractSpaceTitleFromSource(layer.source) ?? spaceDisplayName(layer.name);
    const filename = uniqueSpaceFilename(`${baseTitle} copy`, $.model.layers.map((l) => l.name));
    const nextId = `layer:${filename}`;
    const copyLayer = {
      id: nextId,
      name: filename,
      source: layer.source,
      enabled: true,
      editable: true,
    };
    const nextLayers = [
      copyLayer,
      ...$.model.layers.map((l) => (l.id === id ? { ...l, enabled: false } : l)),
    ];
    const patch = {
      layers: nextLayers,
      activeWriteSpaceId: nextId,
      rawWindowStart: 0,
      dataRev: $.model.dataRev + 1,
    };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
  LiveSpaceFetched: ($, res) => {
    if (res.intent === "preview") {
      if (!res.ok) {
        return $.evolve({
          pendingFollowBanner: {
            feedUrl: res.feedUrl,
            host: res.host,
            title: "Live Space",
            author: "",
            artifactCount: 0,
            bookCount: 0,
            firstChapter: null,
            source: "",
            etag: null,
            loading: false,
            error: res.error ?? "Could not load Live Space.",
          },
        });
      }
      return $.evolve({
        pendingFollowBanner: {
          feedUrl: res.feedUrl,
          host: res.host,
          title: res.title,
          author: res.author,
          artifactCount: res.artifactCount,
          bookCount: res.bookCount,
          firstChapter: res.firstChapter,
          source: res.source,
          etag: res.etag,
          loading: false,
          error: null,
        },
      });
    }

    if (res.intent === "refresh") {
      if (!res.ok) {
        return $.evolve({
          refreshingLayerId: null,
          followSpaceError: res.error ?? "Could not refresh Live Space.",
        });
      }
      if (res.status === "not_modified" || !res.layerId) {
        const nowSec = Math.floor(Date.now() / 1000);
        const nextLayers = $.model.layers.map((l) =>
          l.id === res.layerId ? { ...l, feedSyncedAt: nowSec } : l,
        );
        const patch = { layers: nextLayers, refreshingLayerId: null, followSpaceError: null };
        return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const nextLayers = $.model.layers.map((l) =>
        l.id === res.layerId
          ? {
              ...l,
              source: res.source,
              ...(res.etag ? { feedEtag: res.etag } : {}),
              feedSyncedAt: nowSec,
            }
          : l,
      );
      const patch = {
        layers: nextLayers,
        refreshingLayerId: null,
        followSpaceError: null,
        dataRev: $.model.dataRev + 1,
      };
      return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
    }

    // intent === "follow" (submitted from Spaces sheet Follow URL input)
    if (!res.ok || !res.source.trim()) {
      return $.evolve({
        followSpaceBusy: false,
        followSpaceError: res.error ?? "Could not follow Live Space URL.",
      });
    }
    const { id, filename } = deriveLiveLayerIdentity(res.title, res.feedUrl);
    const nowSec = Math.floor(Date.now() / 1000);
    const nextLayer = {
      id,
      name: filename,
      source: res.source,
      enabled: true,
      feedUrl: res.feedUrl,
      ...(res.etag ? { feedEtag: res.etag } : {}),
      feedSyncedAt: nowSec,
    };
    const otherLayers = $.model.layers.filter((l) => l.id !== id && l.feedUrl !== res.feedUrl);
    const nextLayers = [nextLayer, ...otherLayers];
    const jumpChap = res.firstChapter;
    const nextChapters = jumpChap ? initialStreamFor(jumpChap) : $.model.visibleChapters;
    const patch = {
      layers: nextLayers,
      followSpaceOpen: false,
      followSpaceDraft: "",
      followSpaceBusy: false,
      followSpaceError: null,
      rawWindowStart: 0,
      openPanel: "none" as const,
      viewMode: "reader" as const,
      ...(jumpChap
        ? {
            currentChapter: jumpChap,
            streamAnchorChapter: jumpChap,
            visibleChapters: nextChapters,
          }
        : {}),
      dataRev: $.model.dataRev + 1,
    };
    if (jumpChap) markProgrammaticScroll();
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap
        ? [
            scrollToChapterCmd(jumpChap, nextChapters),
            ...loadBooksForChapters(nextChapters, $.model.translation),
          ]
        : []),
    ];
    return $.evolve(patch).run(...cmds);
  },
  SetActiveWriteSpace: ($, { id }) => $.evolve({ activeWriteSpaceId: id }),
  SetSpacesTab: ($, { tab }) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      spacesTab: tab,
      pendingDeleteSpaceId: null,
      ...(tab === "library"
        ? {
            newSpaceOpen: false,
            followSpaceOpen: false,
            followSpaceError: null,
            libraryLoading: !hasCatalog,
            libraryReady: hasCatalog,
            libraryError: null,
          }
        : {}),
    });
    if (tab === "library" && !hasCatalog) {
      return next.run(
        LoadLibraryCatalog.make({}).pipe(
          Command.map((res) => Msg.LibraryCatalogLoaded({ ok: res.ok, error: res.error })),
        ),
      );
    }
    return next;
  },
  ToggleSpacesGroup: ($, { group }) => {
    const cur = $.model.spacesExpandedGroups;
    const next = cur.includes(group) ? cur.filter((g) => g !== group) : [...cur, group];
    return $.evolve({ spacesExpandedGroups: next });
  },
  LibraryCatalogLoaded: ($, { ok, error }) =>
    $.evolve({
      libraryLoading: false,
      libraryReady: ok,
      libraryError: ok ? null : (error ?? "Could not load open .leaf library."),
    }),
  SetLibraryCategory: ($, { category }) => $.evolve({ libraryCategory: category }),
  SetLibraryQuery: ($, { query }) => $.evolve({ libraryQuery: query }),
  SetLibraryBook: ($, { packId, book }) =>
    $.evolve({
      librarySelectedBooks: { ...$.model.librarySelectedBooks, [packId]: book },
    }),
  ToggleStarLibraryPack: ($, { packId }) => {
    const nextStarred = toggleStarredLibraryPack($.model.starredLibraryPacks, packId);
    return $.evolve({ starredLibraryPacks: nextStarred }).run(
      persistCmd({ ...$.model, starredLibraryPacks: nextStarred }),
    );
  },
  DownloadLibraryPack: ($, { packId, relPath, filename, label, mode }) =>
    $.evolve({
      libraryDownloadingId: packId,
      libraryError: null,
    }).run(
      FetchLibraryLeaf.make({
        packId,
        relPath,
        filename,
        label,
        mode: mode ?? "solo",
      }).pipe(
        Command.map((res) =>
          Msg.LibraryPackDownloaded({
            ok: res.ok,
            packId: res.packId,
            filename: res.filename,
            label: res.label,
            source: res.source,
            mode: res.mode,
            error: res.error,
          }),
        ),
      ),
    ),
  LibraryPackDownloaded: ($, { ok, filename, label, source, mode, error }) => {
    if (!ok || !source.trim()) {
      return $.evolve({
        libraryDownloadingId: null,
        libraryError: error ?? `Could not download ${label}.`,
      });
    }
    const layerName = sanitizeLayerFilename(
      filename.endsWith(".leaf") ? filename : `${filename.replace(/\.[^.]+$/, "")}.leaf`,
    );
    const layerId = `layer:${layerName}`;
    // Library .leaf files from R2 are already verified canonical & idempotent during build.
    const normalized = source.endsWith("\n") ? source : `${source}\n`;
    const isSolo = mode === "solo";
    const otherLayers = $.model.layers
      .filter((l) => sanitizeLayerFilename(l.name) !== layerName)
      .map((l) => (isSolo ? { ...l, enabled: false } : l));
    // Place newly opened layer at index 0 (MRU order) without adding extra persisted fields.
    const nextLayers = [{ id: layerId, name: layerName, source: normalized, enabled: true }, ...otherLayers];
    const nextPrimaryEnabled = isSolo ? false : $.model.primaryEnabled;

    const currentBook = $.model.currentChapter.split(".")[0]?.toUpperCase() || "";
    const jumpChap = isSolo ? findFirstChapterInSource(normalized, currentBook) : null;
    const nextChapters = jumpChap ? initialStreamFor(jumpChap) : $.model.visibleChapters;
    const patch = {
      layers: nextLayers,
      primaryEnabled: nextPrimaryEnabled,
      rawWindowStart: 0,
      ...(jumpChap
        ? {
            currentChapter: jumpChap,
            streamAnchorChapter: jumpChap,
            visibleChapters: nextChapters,
          }
        : {}),
      ...CLEAR_IMPORT_STATE,
      openPanel: "none" as const,
      viewMode: "reader" as const,
      dataRev: $.model.dataRev + 1,
    };
    if (jumpChap) markProgrammaticScroll();
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap
        ? [
            scrollToChapterCmd(jumpChap, nextChapters),
            ...loadBooksForChapters(nextChapters, $.model.translation),
          ]
        : []),
    ];
    return $.evolve(patch).run(...cmds);
  },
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
      ImportWithWasm.make({
        filename: file.filename,
        content: file.content,
        preferConvertPreview: $.model.viewMode === "raw",
      }).pipe(Command.map((pending) => Msg.ImportReady({ pending }))),
    );
  },
  ImportReady: ($, { pending }) => {
    if (!pending.ok) {
      return $.evolve({
        pendingImport: null,
        importError: {
          filename: pending.filename,
          format: pending.format,
          error: pending.error ?? `Could not import "${pending.filename}".`,
          hint:
            pending.hint ??
            "Supported formats: .leaf, route.bible (.leaf, .jsonl), bible-rs (.json, .md), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.",
          warnings: [...pending.warnings],
        },
        openPanel: "script",
        scriptTab: "source",
      });
    }

    if (pending.format === "draft-preview" && typeof pending.rawDraftText === "string") {
      return $.evolve({
        ...CLEAR_IMPORT_STATE,
        openPanel: "none" as const,
        pendingConvert: {
          mode: "file" as const,
          filename: pending.filename,
          rawSource: pending.rawDraftText,
          hint: "",
          keepProse: false,
          preview: pending.preview ?? "",
          nextSource: pending.leafSource,
          convertedBlocks: pending.convertedBlocks ?? 0,
          convertedArtifacts: pending.convertedArtifacts ?? 0,
          remainingBlocks: pending.remainingBlocks ?? 0,
          changed: Boolean(pending.changed),
          hasElidedProse: Boolean(pending.hasElidedProse),
          paraphraseLinks: pending.paraphraseLinks ? [...pending.paraphraseLinks] : [],
          evidenceCandidates: [],
          focusedDraft: null,
          artifacts: pending.artifacts ? [...pending.artifacts] : [],
          artifactIndex: 0,
          acceptedArtifactIndices: [],
          skippedArtifactIndices: [],
          fileBaseSource: null,
          targetLine: null,
          draftText: "",
          anchorRef: null,
          evidenceRefs: [],
        },
      });
    }

    if (pending.autoMountLayer) {
      const layerName = sanitizeLayerFilename(
        pending.filename.endsWith(".leaf")
          ? pending.filename
          : `${pending.filename.replace(/\.[^.]+$/, "")}.leaf`,
      );
      const layerId = `layer:${layerName}`;
      const nextLayers = [
        ...$.model.layers.filter((l) => sanitizeLayerFilename(l.name) !== layerName),
        { id: layerId, name: layerName, source: pending.leafSource, enabled: true },
      ];
      const mergeConfig = defaultLeafMergeConfig(nextLayers, layerId, PRIMARY_LEAF_ID);
      const extraCmds = getStudyTools()
        ? []
        : [LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated()))];
      return commitSourceChange(
        $,
        {
          layers: nextLayers,
          ...CLEAR_IMPORT_STATE,
          openPanel: "script",
          scriptTab: "merge",
          mergeConfig,
          autoImportNotice: {
            filename: layerName,
            summary: pending.summary,
            details: [...(pending.details ?? [])],
            warnings: [...pending.warnings],
          },
          dataRev: $.model.dataRev + 1,
        },
        {
          commitSummary: `Import separate file ${layerName} (${pending.format})`,
          extraCmds,
        },
      );
    }

    return $.evolve({
      pendingImport: pending,
      importMode: "space" as const,
      importSelectedLines: [],
      importPickKind: "all",
      importPickQuery: "",
      importTargetSpaceId: PRIMARY_LEAF_ID,
      importConfirmArmed: false,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      openPanel: "script",
      scriptTab: "source",
      dataRev: $.model.dataRev + 1,
    });
  },
  SetImportTag: ($, { tag }) =>
    $.model.pendingImport
      ? $.evolve({ pendingImport: { ...$.model.pendingImport, tag }, importConfirmArmed: false })
      : $.model,
  SetImportMode: ($, { mode }) =>
    $.evolve({ importMode: mode, importConfirmArmed: false }),
  ToggleImportLine: ($, { line }) => {
    const cur = $.model.importSelectedLines;
    const next = cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line];
    return $.evolve({ importSelectedLines: next, importConfirmArmed: false });
  },
  SetImportSelectedLines: ($, { lines }) =>
    $.evolve({ importSelectedLines: [...lines], importConfirmArmed: false }),
  SetImportPickKind: ($, { kind }) =>
    $.evolve({ importPickKind: kind }),
  SetImportPickQuery: ($, { query }) =>
    $.evolve({ importPickQuery: query }),
  SetImportTargetSpace: ($, { targetId }) =>
    $.evolve({ importTargetSpaceId: targetId, importConfirmArmed: false }),
  SetImportConfirmArmed: ($, { armed }) =>
    $.evolve({ importConfirmArmed: armed }),
  CommitImportSelected: ($) => {
    const p = $.model.pendingImport;
    const lines = $.model.importSelectedLines;
    if (!p || lines.length === 0) return $.model;
    const extraTags = parseImportTags(p.tag);
    const sliced = sliceSelectedArtifacts(p.leafSource, lines, extraTags);
    if (!sliced.trim()) return $.model;

    const targetId = $.model.importTargetSpaceId || PRIMARY_LEAF_ID;
    const countLabel = `${lines.length} ${lines.length === 1 ? "annotation" : "annotations"}`;

    if (targetId === PRIMARY_LEAF_ID) {
      const combined = combineDocumentsToSource(
        [
          { name: PRIMARY_FILE_NAME, source: $.model.source },
          { name: p.filename, source: sliced },
        ],
        { dedupe: true },
      ).source;
      return commitSourceChange(
        $,
        { source: combined, presetId: "saved", openPanel: "none" as const, ...CLEAR_IMPORT_STATE },
        { commitSummary: `Import ${countLabel} from ${p.filename}` },
      );
    }

    const targetLayer = $.model.layers.find((l) => l.id === targetId && l.editable);
    if (!targetLayer) return $.model;
    const combined = combineDocumentsToSource(
      [
        { name: targetLayer.name, source: targetLayer.source },
        { name: p.filename, source: sliced },
      ],
      { dedupe: true },
    ).source;
    const nextLayers = $.model.layers.map((l) =>
      l.id === targetLayer.id ? { ...l, source: combined, enabled: true } : l,
    );
    return commitSourceChange(
      $,
      { layers: nextLayers, openPanel: "none" as const, ...CLEAR_IMPORT_STATE },
      { commitSummary: `Import ${countLabel} from ${p.filename} into ${targetLayer.name}` },
    );
  },
  CommitImportLayer: ($) => {
    const p = $.model.pendingImport;
    if (!p) return $.model;
    const layerName = sanitizeLayerFilename(
      p.filename.endsWith(".leaf") ? p.filename : `${p.filename.replace(/\.[^.]+$/, "")}.leaf`,
    );
    const nextLayers = [
      { id: `layer:${layerName}`, name: layerName, source: applyImportTags(p), enabled: true },
      ...$.model.layers.filter((l) => sanitizeLayerFilename(l.name) !== layerName),
    ];
    return commitSourceChange(
      $,
      { layers: nextLayers, openPanel: "none" as const, ...CLEAR_IMPORT_STATE },
      { commitSummary: `Open separate space ${layerName}` },
    );
  },
  CancelImport: ($) =>
    $.evolve({
      ...CLEAR_IMPORT_STATE,
      yvImporting: false,
      openPanel: "none" as const,
    }),
  ViewLeafSolo: ($, { id, closePanel }) => {
    if (id === PRIMARY_LEAF_ID) {
      const nextLayers = $.model.layers.map((l) => (l.enabled ? { ...l, enabled: false } : l));
      const patch = {
        primaryEnabled: true,
        layers: nextLayers,
        activeWriteSpaceId: PRIMARY_LEAF_ID,
        chapterEditorDraft: null,
        rawWindowStart: 0,
        newSpaceOpen: false,
        newSpaceDraft: "",
        ...(closePanel ? { openPanel: "none" as const } : {}),
      };
      return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
    }
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    // Move selected space to index 0 (MRU order) so recently visited spaces stay surfaced
    const nextLayers = [
      { ...target, enabled: true },
      ...$.model.layers.filter((l) => l.id !== id).map((l) => (l.enabled ? { ...l, enabled: false } : l)),
    ];
    const currentBook = $.model.currentChapter.split(".")[0]?.toUpperCase() || "";
    const jumpChap = target.editable ? null : findFirstChapterInSource(target.source, currentBook);
    const nextChapters = jumpChap ? initialStreamFor(jumpChap) : $.model.visibleChapters;
    const patch = {
      primaryEnabled: false,
      layers: nextLayers,
      ...(target.editable ? { activeWriteSpaceId: target.id } : {}),
      chapterEditorDraft: null,
      rawWindowStart: 0,
      newSpaceOpen: false,
      newSpaceDraft: "",
      ...(jumpChap
        ? {
            currentChapter: jumpChap,
            streamAnchorChapter: jumpChap,
            visibleChapters: nextChapters,
          }
        : {}),
      ...(closePanel ? { openPanel: "none" as const } : {}),
    };
    if (jumpChap && $.model.viewMode === "reader") markProgrammaticScroll();
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap
        ? [
            ...($.model.viewMode === "reader" ? [scrollToChapterCmd(jumpChap, nextChapters)] : []),
            ...loadBooksForChapters(nextChapters, $.model.translation),
          ]
        : []),
    ];
    return $.evolve(patch).run(...cmds);
  },
  TogglePrimaryOverlay: ($) => {
    if ($.model.primaryEnabled) {
      if (!$.model.layers.some((l) => l.enabled)) return $.model;
      const patch = { primaryEnabled: false, chapterEditorDraft: null, rawWindowStart: 0 };
      return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
    }
    const patch = { primaryEnabled: true, chapterEditorDraft: null, rawWindowStart: 0 };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
  ToggleLayer: ($, { id, closePanel }) => {
    const toggled = $.model.layers.find((l) => l.id === id);
    const turningOn = Boolean(toggled && !toggled.enabled);
    const nextLayers = $.model.layers.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l));
    const anyLayerOn = nextLayers.some((l) => l.enabled);
    const nextPrimaryEnabled = $.model.primaryEnabled || !anyLayerOn;
    const patch = {
      layers: nextLayers,
      primaryEnabled: nextPrimaryEnabled,
      ...(turningOn && toggled?.editable && !nextPrimaryEnabled ? { activeWriteSpaceId: toggled.id } : {}),
      chapterEditorDraft: null,
      rawWindowStart: 0,
      ...(closePanel ? { openPanel: "none" as const, viewMode: "reader" as const } : {}),
    };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
  RequestRemoveLayer: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    if (target.editable) {
      return $.evolve({
        pendingDeleteSpaceId: id,
        newSpaceOpen: false,
        renamingSpaceId: null,
        renameSpaceTitleDraft: "",
        renameSpaceFileDraft: "",
        renameSpaceFileTouched: false,
      });
    }
    const nextLayers = $.model.layers.filter((l) => l.id !== id);
    const nextPrimaryEnabled = $.model.primaryEnabled || !nextLayers.some((l) => l.enabled);
    const nextMerge =
      $.model.mergeConfig &&
      ($.model.mergeConfig.sourceId === id || $.model.mergeConfig.targetId === id)
        ? nextLayers.length > 0
          ? defaultLeafMergeConfig(nextLayers)
          : null
        : $.model.mergeConfig;
    return commitSourceChange($, {
      layers: nextLayers,
      primaryEnabled: nextPrimaryEnabled,
      ...($.model.activeWriteSpaceId === id ? { activeWriteSpaceId: null } : {}),
      pendingDeleteSpaceId: $.model.pendingDeleteSpaceId === id ? null : $.model.pendingDeleteSpaceId,
      ...($.model.renamingSpaceId === id
        ? {
            renamingSpaceId: null,
            renameSpaceTitleDraft: "",
            renameSpaceFileDraft: "",
            renameSpaceFileTouched: false,
          }
        : {}),
      chapterEditorDraft: null,
      rawWindowStart: 0,
      mergeConfig: nextMerge,
      ...(nextLayers.length === 0 && $.model.scriptTab === "merge" ? { scriptTab: "source" as const } : {}),
    });
  },
  CancelDeleteSpace: ($) => $.evolve({ pendingDeleteSpaceId: null }),
  RemoveLayer: ($, { id }) => {
    const nextLayers = $.model.layers.filter((l) => l.id !== id);
    const nextPrimaryEnabled = $.model.primaryEnabled || !nextLayers.some((l) => l.enabled);
    const nextMerge =
      $.model.mergeConfig &&
      ($.model.mergeConfig.sourceId === id || $.model.mergeConfig.targetId === id)
        ? nextLayers.length > 0
          ? defaultLeafMergeConfig(nextLayers)
          : null
        : $.model.mergeConfig;
    return commitSourceChange($, {
      layers: nextLayers,
      primaryEnabled: nextPrimaryEnabled,
      ...($.model.activeWriteSpaceId === id ? { activeWriteSpaceId: null } : {}),
      pendingDeleteSpaceId: $.model.pendingDeleteSpaceId === id ? null : $.model.pendingDeleteSpaceId,
      ...($.model.renamingSpaceId === id
        ? {
            renamingSpaceId: null,
            renameSpaceTitleDraft: "",
            renameSpaceFileDraft: "",
            renameSpaceFileTouched: false,
          }
        : {}),
      chapterEditorDraft: null,
      rawWindowStart: 0,
      mergeConfig: nextMerge,
      ...(nextLayers.length === 0 && $.model.scriptTab === "merge" ? { scriptTab: "source" as const } : {}),
    });
  },
  StartRenameSpace: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    if (!target || target.feedUrl) return $.model;
    const currentTitle = extractSpaceTitleFromSource(target.source) ?? spaceDisplayName(target.name);
    return $.evolve({
      renamingSpaceId: id,
      renameSpaceTitleDraft: currentTitle,
      renameSpaceFileDraft: target.name,
      renameSpaceFileTouched: false,
      newSpaceOpen: false,
      followSpaceOpen: false,
      pendingDeleteSpaceId: null,
    }).run(HtmlCommand.focus(RenameSpaceInputRef, () => Msg.Noop()));
  },
  RenameSpaceTitleInput: ($, { value }) => {
    const targetId = $.model.renamingSpaceId;
    if (!targetId) return $.evolve({ renameSpaceTitleDraft: value });
    if ($.model.renameSpaceFileTouched) {
      return $.evolve({ renameSpaceTitleDraft: value });
    }
    const target = $.model.layers.find((l) => l.id === targetId);
    const otherNames = $.model.layers.filter((l) => l.id !== targetId).map((l) => l.name);
    const clean = value.replace(/[\r\n]+/g, " ").trim();
    const nextFile = clean ? uniqueSpaceFilename(clean, otherNames) : (target?.name ?? "space.leaf");
    return $.evolve({
      renameSpaceTitleDraft: value,
      renameSpaceFileDraft: nextFile,
    });
  },
  RenameSpaceFileInput: ($, { value }) =>
    $.evolve({
      renameSpaceFileDraft: value,
      renameSpaceFileTouched: true,
    }),
  CancelRenameSpace: ($) =>
    $.evolve({
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
    }),
  CommitRenameSpace: ($, { id, title, filename }) => {
    const targetId = id ?? $.model.renamingSpaceId;
    if (!targetId) return $.model;
    const target = $.model.layers.find((l) => l.id === targetId);
    if (!target || target.feedUrl) {
      return $.evolve({
        renamingSpaceId: null,
        renameSpaceTitleDraft: "",
        renameSpaceFileDraft: "",
        renameSpaceFileTouched: false,
      });
    }
    const otherNames = $.model.layers.filter((l) => l.id !== targetId).map((l) => l.name);
    const rawTitle = (title ?? $.model.renameSpaceTitleDraft).replace(/[\r\n]+/g, " ").trim();
    const rawFile = (filename ?? ($.model.renameSpaceFileTouched ? $.model.renameSpaceFileDraft : "")).trim();
    const nextFilename = uniqueSpaceFilename(rawFile || rawTitle || target.name, otherNames);
    const nextTitle =
      rawTitle && !(/\.leaf$/i.test(rawTitle) && !rawFile)
        ? rawTitle
        : spaceDisplayName(nextFilename);
    const nextSource = updateDocumentTitle(target.source, nextTitle);
    const nextId = `layer:${nextFilename}`;
    const nextLayers = $.model.layers.map((l) =>
      l.id === targetId ? { ...l, id: nextId, name: nextFilename, source: nextSource } : l,
    );
    const nextMerge = $.model.mergeConfig
      ? {
          ...$.model.mergeConfig,
          sourceId: $.model.mergeConfig.sourceId === targetId ? nextId : $.model.mergeConfig.sourceId,
          targetId: $.model.mergeConfig.targetId === targetId ? nextId : $.model.mergeConfig.targetId,
        }
      : null;
    const patch = {
      layers: nextLayers,
      ...($.model.activeWriteSpaceId === targetId ? { activeWriteSpaceId: nextId } : {}),
      ...($.model.importTargetSpaceId === targetId ? { importTargetSpaceId: nextId } : {}),
      ...($.model.editingNoteFile === target.name ? { editingNoteFile: nextFilename } : {}),
      mergeConfig: nextMerge,
      renamingSpaceId: null,
      renameSpaceTitleDraft: "",
      renameSpaceFileDraft: "",
      renameSpaceFileTouched: false,
      pendingDeleteSpaceId: null,
      chapterEditorDraft: null,
      rawWindowStart: 0,
      dataRev: $.model.dataRev + 1,
    };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
  FoldLayerIntoPrimary: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    const cfg = defaultLeafMergeConfig($.model.layers, target.id, PRIMARY_LEAF_ID);
    const step = $.evolve({
      openPanel: "script",
      scriptTab: "merge",
      mergeConfig: cfg,
      mergePickQuery: "",
      mergePickKind: "all",
      mergeConfirmArmed: false,
      autoImportNotice: null,
    });
    return getStudyTools()
      ? step
      : step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
  },
  ExportLayerLeaf: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    return $.run(ExportLeafFile.make({ filename: target.name, source: target.source }));
  },
  OpenMergeLeafPanel: ($, { sourceId, targetId }) => {
    if ($.model.layers.length === 0) return $.model;
    const cfg = defaultLeafMergeConfig($.model.layers, sourceId, targetId);
    const step = $.evolve({
      openPanel: "script",
      scriptTab: "merge",
      mergeConfig: cfg,
      mergePickQuery: "",
      mergePickKind: "all",
      mergeConfirmArmed: false,
      autoImportNotice: null,
    });
    return getStudyTools()
      ? step
      : step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
  },
  UpdateMergeConfig: ($, patch) => {
    const base = $.model.mergeConfig ?? defaultLeafMergeConfig($.model.layers);
    let nextSourceId = patch.sourceId ?? base.sourceId;
    let nextTargetId = patch.targetId ?? base.targetId;
    if (nextSourceId === nextTargetId) {
      if (patch.sourceId !== undefined) {
        nextTargetId = base.sourceId !== nextSourceId ? base.sourceId : PRIMARY_LEAF_ID;
      } else if (patch.targetId !== undefined) {
        nextSourceId = base.targetId !== nextTargetId ? base.targetId : PRIMARY_LEAF_ID;
      }
    }
    const sourceChanged = nextSourceId !== base.sourceId;
    const nextSelectedLines =
      patch.selectedLines !== undefined
        ? patch.selectedLines === null
          ? null
          : [...patch.selectedLines]
        : sourceChanged && base.selectedLines !== null && base.selectedLines !== undefined
          ? []
          : base.selectedLines;
    return $.evolve({
      mergeConfirmArmed: false,
      mergeConfig: {
        ...base,
        ...patch,
        sourceId: nextSourceId,
        targetId: nextTargetId,
        selectedLines: nextSelectedLines,
        removeSource:
          nextSourceId === PRIMARY_LEAF_ID ? false : (patch.removeSource ?? base.removeSource),
      },
    });
  },
  SetMergePickQuery: ($, { query }) => $.evolve({ mergePickQuery: query }),
  SetMergePickKind: ($, { kind }) => $.evolve({ mergePickKind: kind }),
  SetMergeConfirmArmed: ($, { armed }) => $.evolve({ mergeConfirmArmed: armed }),
  ExecuteLeafMerge: ($) => {
    const cfg = $.model.mergeConfig;
    if (!cfg) return $.model;
    const tools = getStudyTools();
    const engine = tools ?? {
      combineDocumentsToSource,
      normalizeTag,
      tagFromFilename,
      sliceSelectedArtifacts,
    };
    const outcome = executeLeafMerge(PRIMARY_FILE_NAME, $.model.source, $.model.layers, cfg, engine);
    if (!outcome.ok) return $.model;
    return commitSourceChange(
      $,
      {
        source: outcome.nextPrimarySource,
        layers: [...outcome.nextLayers],
        presetId: outcome.nextPrimarySource !== $.model.source ? "saved" : $.model.presetId,
        scriptTab: "source",
        openPanel: "none" as const,
        mergeConfig: null,
        mergeConfirmArmed: false,
        mergePickQuery: "",
        mergePickKind: "all",
        autoImportNotice: null,
      },
      { commitSummary: outcome.commitSummary },
    );
  },
  CloseMergePanel: ($) =>
    $.evolve({
      scriptTab: "source",
      mergeConfig: null,
      mergeConfirmArmed: false,
      mergePickQuery: "",
      mergePickKind: "all",
      autoImportNotice: null,
    }),
  DismissAutoImportNotice: ($) => $.evolve({ autoImportNotice: null }),
  CopySkillCurl: ($) =>
    $.evolve({ copiedItem: "curl" }).run(CopyToClipboard.make({ text: SKILL_INSTALL_CURL })),
  CopySkillMd: ($) =>
    $.evolve({ copiedItem: "skill" }).run(CopySkillFromUrl.make()),
  SkillMdLoaded: ($, { content }) => $.evolve({ skillMd: content }),
};

function renderLibraryPackRow(
  h: Html.H<Msg>,
  model: Model,
  pack: LibraryPack,
  currentBook: string,
  layersByName: ReadonlyMap<string, Model["layers"][number]>,
  enabledLayerCount: number,
) {
  const chosenBook =
    pack.kind === "sharded"
      ? (model.librarySelectedBooks[pack.id] ?? pickDefaultBookForPack(pack, currentBook))
      : null;
  const sel = resolvePackSelection(pack, chosenBook);
  if (!sel) return null;
  const bookCodes = pack.kind === "sharded" ? orderedPackBookCodes(pack) : [];
  const isBusy = model.libraryDownloadingId === pack.id;
  const isStarred = isLibraryPackStarred(model.starredLibraryPacks, pack.id);
  const existing = layersByName.get(sanitizeLayerFilename(sel.filename));
  const isViewingSolo = Boolean(
    existing && !model.primaryEnabled && existing.enabled && enabledLayerCount === 1,
  );
  const counts = formatLibraryCounts(sel.notes, sel.xrefs, sel.chains, sel.rules);
  const wireSize = formatLibraryBytes(sel.brBytes);
  const license = formatCompactLicense(pack.license);
  return h.div.key(`lpack:${pack.id}`).class("library-pack-row").children(
    h.div.class("library-pack-info").children(
      h.div.class("library-pack-top").children(
        h.span.class("library-pack-name").children(pack.shortTitle),
        h.span.class("library-pack-meta").children(`${license} · ${counts}`),
      ),
      h.div.class("library-pack-desc").children(pack.description),
    ),
    h.div.class("library-pack-controls").children(
      pack.kind === "sharded" && bookCodes.length > 0
        ? h.select
            .class("library-book-select")
            .attr("aria-label", `Scope or book for ${pack.shortTitle}`)
            .value(chosenBook ?? "")
            .on("change", ({ value }) => Msg.SetLibraryBook({ packId: pack.id, book: value }))
            .children(
              pack.path
                ? h.option
                    .key("bk:ALL")
                    .attr("value", FULL_PACK_BOOK_CODE)
                    .children(fullWorkOptionLabel(pack))
                : null,
              ...bookCodes.map((code) =>
                h.option.key(`bk:${code}`).attr("value", code).children(bookDisplayName(code)),
              ),
            )
        : null,
      h.div.class("library-pack-actions").children(
        h.button
          .class("library-star-btn", isStarred && "is-starred")
          .attr("type", "button")
          .attr("aria-pressed", isStarred ? "true" : "false")
          .attr("aria-label", isStarred ? `Unstar ${pack.shortTitle}` : `Star ${pack.shortTitle}`)
          .attr("title", isStarred ? `Remove ${pack.shortTitle} from starred` : `Pin ${pack.shortTitle} to top of Library`)
          .on("click", Msg.ToggleStarLibraryPack({ packId: pack.id }))
          .children(icon(h, isStarred ? I.starFill : I.star, 14)),
        h.a
          .class("library-dl-btn")
          .attr("href", resolveLibraryUrl(sel.path, true))
          .attr("download", sel.filename)
          .attr("aria-label", `Download ${sel.filename}`)
          .attr(
            "title",
            `Download ${sel.filename} (${wireSize} br → ${formatLibraryBytes(sel.rawBytes)} plain .leaf)`,
          )
          .children(icon(h, I.download, 14)),
        h.button
          .class("library-mount-btn", isViewingSolo && "is-viewing")
          .attr("type", "button")
          .attr("disabled", isBusy ? "true" : undefined)
          .attr("title", `Open ${sel.label} as a space`)
          .on(
            "click",
            existing
              ? Msg.ViewLeafSolo({ id: existing.id, closePanel: true })
              : Msg.DownloadLibraryPack({
                  packId: pack.id,
                  relPath: sel.path,
                  filename: sel.filename,
                  label: sel.label,
                  mode: "solo",
                }),
          )
          .children(isBusy ? "Loading…" : isViewingSolo ? "Viewing" : "Open"),
      ),
    ),
  );
}

export function renderPasteImportBar(h: Html.H<Msg>, model: Model) {
  if (!model.pasteImportOpen) return null;
  return h.div.class("import-bar paste-import-bar").children(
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
        "Paste highlights, rough sermon notes, or exports from YouVersion, Bible Gateway, Logos, or Markdown…",
      )
      .value(model.pasteImportDraft)
      .on("input", ({ value }) => Msg.PasteImportInput({ value })),
    h.div.class("import-bar-controls").children(
      h.button
        .class("spaces-form-submit")
        .attr("type", "button")
        .on("click", Msg.SubmitPasteImport())
        .children("Preview"),
      h.button
        .class("library-mount-btn")
        .attr("type", "button")
        .attr("title", "Choose a file from disk")
        .on("click", Msg.ImportLeaf())
        .children(icon(h, I.upload, 13), "File"),
    ),
  );
}

export function renderYouVersionImportingBar(h: Html.H<Msg>, model: Model) {
  if (!model.yvImporting) return null;
  return h.div.class("import-bar").attr("role", "status").children(
    h.div.class("import-bar-head").children(
      h.span.class("import-bar-title").children(
        "Importing from YouVersion… ",
        h.span.class("import-fmt-pill").children("oauth"),
      ),
      h.span.class("import-bar-meta").children("One-time read · token discarded immediately"),
    ),
  );
}

export function renderImportErrorBar(h: Html.H<Msg>, model: Model) {
  if (!model.importError) return null;
  const err = model.importError;
  const isYvOAuth = err.format === "youversion-oauth";
  const extraWarnings = err.warnings.filter((w) => !err.error.includes(w));
  return h.div.class("import-error-bar").attr("role", "alert").children(
    h.div.class("import-bar-head").children(
      h.span.class("import-error-title").children(
        icon(h, I.info, 14),
        h.span.children(isYvOAuth ? "YouVersion import" : "Import could not be parsed"),
      ),
      h.span.class("import-fmt-pill is-err").children(isYvOAuth ? "youversion" : err.format),
    ),
    h.div.class("import-error-msg").children(err.error),
    h.div.class("import-error-hint").children(err.hint),
    extraWarnings.length > 0
      ? h.div.class("import-error-warns").children(
          ...extraWarnings.map((w, i) =>
            h.div.key(`iew:${i}`).class("import-error-warn-line").children(w),
          ),
        )
      : null,
    h.div.class("import-error-formats").children(
      "Supported: .leaf · route.bible (.leaf, .jsonl) · bible-rs (.json, .md) · Obsidian/Markdown (.md) · HTML (.html) · Olive Tree/Readwise CSV · YouVersion · Logos · TSK · JSON",
    ),
    h.div.class("import-bar-controls").children(
      isYvOAuth
        ? h.button
            .class("spaces-form-submit")
            .attr("type", "button")
            .on("click", Msg.ImportYouVersion())
            .children(icon(h, I.refresh, 13), "Retry")
        : h.button
            .class("spaces-form-submit")
            .attr("type", "button")
            .on("click", Msg.ImportLeaf())
            .children(icon(h, I.upload, 13), "File"),
      isYvOAuth
        ? h.button
            .class("library-mount-btn")
            .attr("type", "button")
            .on("click", Msg.ImportLeaf())
            .children(icon(h, I.upload, 13), "File")
        : null,
      h.button
        .class("library-mount-btn")
        .attr("type", "button")
        .on("click", Msg.OpenPasteImport())
        .children("Paste"),
      h.button
        .class("library-mount-btn")
        .attr("type", "button")
        .on("click", Msg.DismissImportError())
        .children("Dismiss"),
    ),
  );
}

const PICK_KIND_LABELS: ReadonlyArray<{ readonly id: "all" | SelectableAnnotationKind; readonly label: string }> = [
  { id: "all", label: "All" },
  { id: "note", label: "Notes" },
  { id: "mark", label: "Marks" },
  { id: "xref", label: "Cross-refs" },
  { id: "read", label: "Reads" },
  { id: "chain", label: "Chains" },
  { id: "rule", label: "Rules" },
];

const PICK_KIND_BADGE: Readonly<Record<SelectableAnnotationKind, string>> = {
  note: "note",
  mark: "mark",
  xref: "xref",
  read: "read",
  chain: "chain",
  rule: "rule",
};

const MAX_PICK_VISIBLE_ROWS = 120;

function renderAnnotationPicker(
  h: Html.H<Msg>,
  opts: {
    readonly items: readonly SelectableAnnotation[];
    readonly counts: Readonly<Record<SelectableAnnotationKind, number>>;
    readonly selectedLines: readonly number[];
    readonly activeKind: string;
    readonly query: string;
    readonly onQuery: (value: string) => Msg;
    readonly onKind: (kind: string) => Msg;
    readonly onToggleLine: (line: number) => Msg;
    readonly onSetLines: (lines: number[]) => Msg;
  },
) {
  const selectedSet = new Set(opts.selectedLines);
  const q = opts.query.trim().toLowerCase();
  const visible = opts.items.filter((it) => {
    if (opts.activeKind !== "all" && it.kind !== opts.activeKind) return false;
    if (!q) return true;
    return it.searchText.includes(q);
  });
  const rendered = visible.slice(0, MAX_PICK_VISIBLE_ROWS);
  const visibleLines = visible.map((it) => it.line);
  const allVisibleSelected =
    visibleLines.length > 0 && visibleLines.every((ln) => selectedSet.has(ln));

  const kindTabs = PICK_KIND_LABELS.filter(
    (k) => k.id === "all" || opts.counts[k.id] > 0,
  );

  return h.div.class("pick-section").children(
    h.div.class("spaces-search-bar pick-search-bar").children(
      h.span.class("spaces-search-ico").attr("aria-hidden", "true").children(icon(h, I.search, 14)),
      h.input
        .class("spaces-search-input")
        .attr("type", "search")
        .attr("aria-label", "Filter annotations by passage, text, or tag")
        .attr("placeholder", "Filter by passage, text, or #tag…")
        .value(opts.query)
        .on("input", ({ value }) => opts.onQuery(value)),
      opts.query
        ? h.button
            .class("spaces-search-clear")
            .attr("type", "button")
            .attr("aria-label", "Clear filter")
            .on("click", opts.onQuery(""))
            .children(icon(h, I.close, 13))
        : null,
    ),

    h.div.class("pick-toolbar").children(
      h.div.class("spaces-cat-links").attr("role", "group").attr("aria-label", "Annotation kinds").children(
        ...kindTabs.map((k) => {
          const count = k.id === "all" ? opts.items.length : opts.counts[k.id];
          const isActive = opts.activeKind === k.id;
          return h.button
            .key(`pk:${k.id}`)
            .class("spaces-cat-link", isActive && "is-active")
            .attr("type", "button")
            .attr("aria-pressed", isActive ? "true" : "false")
            .on("click", opts.onKind(k.id))
            .children(`${k.label} `, h.span.class("pick-kind-num").children(String(count)));
        }),
      ),
      h.div.class("pick-bulk-actions").children(
        visibleLines.length > 0
          ? h.button
              .class("pick-bulk-btn")
              .attr("type", "button")
              .on(
                "click",
                opts.onSetLines(
                  allVisibleSelected
                    ? opts.selectedLines.filter((ln) => !visibleLines.includes(ln))
                    : Array.from(new Set([...opts.selectedLines, ...visibleLines])),
                ),
              )
              .children(allVisibleSelected ? "Unselect visible" : `Select visible (${visibleLines.length})`)
          : null,
        opts.selectedLines.length > 0
          ? h.button
              .class("pick-bulk-btn")
              .attr("type", "button")
              .on("click", opts.onSetLines([]))
              .children("Clear")
          : null,
      ),
    ),

    rendered.length === 0
      ? h.div.class("library-empty-state").children(
          opts.items.length === 0
            ? "No selectable annotations found in this file."
            : "No annotations match this filter.",
        )
      : h.div.class("pick-list").attr("role", "list").children(
          ...rendered.map((item) => {
            const checked = selectedSet.has(item.line);
            return h.button
              .key(`pi:${item.line}`)
              .class("pick-row", checked && "is-selected")
              .attr("type", "button")
              .attr("role", "checkbox")
              .attr("aria-checked", checked ? "true" : "false")
              .on("click", opts.onToggleLine(item.line))
              .children(
                h.span.class("pick-check", checked && "is-on").attr("aria-hidden", "true").children(
                  checked ? icon(h, I.check, 11) : null,
                ),
                h.span.class("pick-row-body").children(
                  h.span.class("pick-row-top").children(
                    h.span.class("pick-row-ref").children(item.refLabel),
                    h.span.class("pick-row-kind", item.style ? `is-mark-${item.style}` : undefined).children(
                      PICK_KIND_BADGE[item.kind],
                    ),
                    item.detail ? h.span.class("pick-row-detail").children(item.detail) : null,
                    item.date && item.kind !== "read"
                      ? h.span.class("pick-row-date").children(item.date)
                      : null,
                  ),
                  item.summary ? h.span.class("pick-row-summary").children(item.summary) : null,
                  item.tags.length > 0
                    ? h.span.class("pick-row-tags").children(item.tags.join(" "))
                    : null,
                ),
              );
          }),
          visible.length > MAX_PICK_VISIBLE_ROWS
            ? h.div.class("pick-more-note").children(
                `Showing first ${MAX_PICK_VISIBLE_ROWS} of ${visible.length} matches — narrow filter to browse remaining items.`,
              )
            : null,
        ),
  );
}

export function renderPendingImportBar(
  h: Html.H<Msg>,
  model: Model,
  allTags: readonly { readonly tag: string }[],
  tools: StudyTools | null,
) {
  const p = model.pendingImport;
  if (!p) return null;
  const selectable = listSelectableAnnotations(p.leafSource);
  const editableTargets = [
    { id: PRIMARY_LEAF_ID, name: PRIMARY_FILE_NAME, label: `${PRIMARY_FILE_NAME} (My notes)`, source: model.source },
    ...model.layers
      .filter((l) => l.editable)
      .map((l) => ({ id: l.id, name: l.name, label: l.name, source: l.source })),
  ];
  const resolvedTarget =
    editableTargets.find((t) => t.id === model.importTargetSpaceId) ?? editableTargets[0];
  const targetDocBy = parseDocument(resolvedTarget.source).header.by;
  const diffAuthor = actorsDiffer(selectable.by, targetDocBy);
  const authorLabel = selectable.by ? formatActor(selectable.by) : null;

  const activeTags = parseImportTags(p.tag);
  const formatTag = p.format !== "leaf" ? (tools?.normalizeTag ?? normalizeTag)(p.format) : null;
  const fileTag = (tools?.tagFromFilename ?? tagFromFilename)(p.filename);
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

  const detailsList = p.details ?? [];
  const warningList = p.warnings ?? [];
  const previewLines = p.leafSource.split("\n");
  const maxPreviewLines = 48;
  const previewText =
    previewLines.length > maxPreviewLines
      ? `${previewLines.slice(0, maxPreviewLines).join("\n")}\n… (${previewLines.length - maxPreviewLines} more lines)`
      : p.leafSource;
  const previewTokens =
    model.importMode === "space" && previewText.trim().length > 0
      ? (tools ? tools.tokenizeScript(previewText) : tokenizeScript(previewText))
      : [];

  const selectedCount = model.importSelectedLines.length;
  const countWord = selectedCount === 1 ? "annotation" : "annotations";

  return h.div.class("import-ledger").children(
    h.div.class("import-ledger-head").children(
      h.div.class("import-ledger-title-row").children(
        h.h2.class("import-ledger-title").children(selectable.title ?? p.filename),
        h.span.class("import-fmt-pill").children(p.format),
      ),
      h.div.class("import-ledger-meta").children(
        [
          selectable.title ? p.filename : null,
          p.summary,
          authorLabel ? `by ${authorLabel}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    ),

    detailsList.length > 0 || warningList.length > 0
      ? h.div.class("import-report-list").children(
          ...detailsList.map((line, i) =>
            h.div.key(`ird:${i}`).class("import-report-line").children(line),
          ),
          ...warningList.map((line, i) =>
            h.div.key(`irw:${i}`).class("import-report-line is-warn").children(line),
          ),
        )
      : null,

    h.div.class("import-mode-tabs").attr("role", "tablist").attr("aria-label", "Import mode").children(
      h.button
        .class("spaces-tab", model.importMode === "space" && "is-active")
        .attr("type", "button")
        .attr("role", "tab")
        .attr("aria-selected", model.importMode === "space" ? "true" : "false")
        .on("click", Msg.SetImportMode({ mode: "space" }))
        .children("Open as space"),
      h.button
        .class("spaces-tab", model.importMode === "pick" && "is-active")
        .attr("type", "button")
        .attr("role", "tab")
        .attr("aria-selected", model.importMode === "pick" ? "true" : "false")
        .on("click", Msg.SetImportMode({ mode: "pick" }))
        .children(
          selectedCount > 0 ? `Pick annotations (${selectedCount})` : "Pick annotations",
        ),
    ),

    model.importMode === "space"
      ? h.div.class("import-space-pane").children(
          previewText.trim().length > 0
            ? h.div.class("import-code-preview").children(
                renderCodeHighlightLayer(h, previewTokens, "", null, null),
              )
            : null,
          h.div.class("import-ledger-foot").children(
            h.span.class("import-safe-hint").children(
              `Separate .leaf space · ${PRIMARY_FILE_NAME} untouched`,
            ),
            h.div.class("import-ledger-actions").children(
              h.button
                .class("spaces-form-submit")
                .attr("type", "button")
                .attr("title", `Open ${p.filename} as its own toggleable .leaf space`)
                .on("click", Msg.CommitImportLayer())
                .children("Open as space"),
            ),
          ),
        )
      : h.div.class("import-pick-pane").children(
          renderAnnotationPicker(h, {
            items: selectable.items,
            counts: selectable.counts,
            selectedLines: model.importSelectedLines,
            activeKind: model.importPickKind,
            query: model.importPickQuery,
            onQuery: (query) => Msg.SetImportPickQuery({ query }),
            onKind: (kind) => Msg.SetImportPickKind({ kind }),
            onToggleLine: (line) => Msg.ToggleImportLine({ line }),
            onSetLines: (lines) => Msg.SetImportSelectedLines({ lines }),
          }),

          h.div.class("pick-footer").children(
            h.div.class("pick-dest-row").children(
              h.label.class("merge-field merge-field--inline pick-dest-field").children(
                h.span.class("merge-field-lbl").children("Into"),
                h.select
                  .class("merge-select")
                  .attr("aria-label", "Destination .leaf space")
                  .value(resolvedTarget.id)
                  .on("change", ({ value }) => Msg.SetImportTargetSpace({ targetId: value }))
                  .children(
                    ...editableTargets.map((t) =>
                      h.option.key(`itgt:${t.id}`).attr("value", t.id).children(t.label),
                    ),
                  ),
              ),
              diffAuthor && authorLabel
                ? h.span.class("pick-author-note").children(
                    `Attribution preserved (${authorLabel})`,
                  )
                : null,
            ),

            selectedCount > 0
              ? h.div.class("import-tag-section pick-tag-section").children(
                  h.div
                    .class("import-tag-presets")
                    .attr("role", "group")
                    .attr("aria-label", "Tag selected annotations")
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
                    .attr("aria-label", "Optional tag for imported annotations")
                    .attr("placeholder", "Optional #tag for selected items")
                    .value(p.tag)
                    .on("input", ({ value }) => Msg.SetImportTag({ tag: value })),
                )
              : null,

            model.importConfirmArmed && selectedCount > 0
              ? h.div
                  .class("confirm-gate")
                  .attr("role", "alertdialog")
                  .attr("aria-label", `Confirm importing ${selectedCount} ${countWord} into ${resolvedTarget.name}`)
                  .children(
                    h.p.class("confirm-gate-msg").children(
                      `Add ${selectedCount} ${countWord} from ${p.filename} into ${resolvedTarget.name}?`,
                      diffAuthor && authorLabel
                        ? ` Original author (${authorLabel}) stays attached.`
                        : "",
                    ),
                    h.div.class("confirm-gate-actions").children(
                      h.button
                        .class("library-mount-btn")
                        .attr("type", "button")
                        .on("click", Msg.SetImportConfirmArmed({ armed: false }))
                        .children("Cancel"),
                      h.button
                        .class("spaces-form-submit")
                        .attr("type", "button")
                        .on("click", Msg.CommitImportSelected())
                        .children("Confirm import"),
                    ),
                  )
              : h.div.class("import-ledger-foot").children(
                  h.span.class("import-safe-hint").children(
                    selectedCount === 0
                      ? "Select one or more annotations above"
                      : `${selectedCount} ${countWord} selected → ${resolvedTarget.name}`,
                  ),
                  h.div.class("import-ledger-actions").children(
                    h.button
                      .class("spaces-form-submit")
                      .attr("type", "button")
                      .attr("disabled", selectedCount === 0 ? "true" : undefined)
                      .on("click", Msg.SetImportConfirmArmed({ armed: true }))
                      .children(
                        selectedCount === 0
                          ? "Import selected…"
                          : `Import ${selectedCount} ${countWord}…`,
                      ),
                  ),
                ),
          ),
        ),
  );
}

function renderSpaceSwitch(
  h: Html.H<Msg>,
  opts: {
    readonly on: boolean;
    readonly disabled?: boolean;
    readonly label: string;
    readonly title: string;
    readonly onToggle: Msg;
  },
) {
  return h.button
    .class("space-switch", opts.on && "is-on")
    .attr("type", "button")
    .attr("role", "switch")
    .attr("aria-checked", opts.on ? "true" : "false")
    .attr("aria-label", opts.label)
    .attr("title", opts.title)
    .attr("disabled", opts.disabled ? "true" : undefined)
    .on("click", opts.onToggle)
    .children(h.span.class("space-switch-thumb"));
}

export function renderSpacesSheet(h: Html.H<Msg>, model: Model) {
  if (model.openPanel !== "spaces-sheet") return null;
  const catalog = getCachedLibraryCatalog();
  const currentBook = model.currentChapter.split(".")[0]?.toUpperCase() || "ROM";
  const q = model.libraryQuery.trim().toLowerCase();
  const enabledLayers = model.layers.filter((l) => l.enabled);
  const effectivePrimary = model.primaryEnabled || enabledLayers.length === 0;
  const isPrimarySolo = effectivePrimary && enabledLayers.length === 0;
  const layersByName = new Map(model.layers.map((l) => [sanitizeLayerFilename(l.name), l]));
  const expandedSet = new Set(model.spacesExpandedGroups);

  const groupedSpaces = groupLoadedSpaces(model.layers, catalog, model.libraryQuery, expandedSet);
  const showMyNotes = !q || "my notes personal study.leaf".includes(q);

  const filterCatalogPacks = (categoryFilter: string) =>
    catalog
      ? sortLibraryPacksWithStarred(
          catalog.packs.filter((p) => {
            if (categoryFilter !== "all" && p.category !== categoryFilter) return false;
            if (!q) return true;
            return (
              p.shortTitle.toLowerCase().includes(q) ||
              p.title.toLowerCase().includes(q) ||
              p.author.toLowerCase().includes(q) ||
              p.description.toLowerCase().includes(q) ||
              p.by.toLowerCase().includes(q)
            );
          }),
          model.starredLibraryPacks,
        )
      : [];

  const libraryTabPacks = model.spacesTab === "library" ? filterCatalogPacks(model.libraryCategory) : [];
  const crossSearchLibraryPacks = model.spacesTab === "spaces" && q ? filterCatalogPacks("all") : [];

  return h.div
    .class("spaces-sheet")
    .attr("role", "dialog")
    .attr("aria-modal", "true")
    .attr("aria-label", "Spaces and Library")
    .children(
      h.header.class("spaces-header").children(
        h.div.class("spaces-col spaces-topbar").children(
          h.div.class("spaces-tabs").attr("role", "tablist").attr("aria-label", "Spaces sections").children(
            h.button
              .class("spaces-tab", model.spacesTab === "spaces" && "is-active")
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", model.spacesTab === "spaces" ? "true" : "false")
              .on("click", Msg.SetSpacesTab({ tab: "spaces" }))
              .children("Spaces"),
            h.button
              .class("spaces-tab", model.spacesTab === "library" && "is-active")
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", model.spacesTab === "library" ? "true" : "false")
              .on("click", Msg.SetSpacesTab({ tab: "library" }))
              .children("Library"),
          ),
          h.div.class("spaces-topbar-actions").children(
            h.button
              .class("spaces-ico-btn", model.newSpaceOpen && "is-active")
              .attr("type", "button")
              .attr("aria-label", "New .leaf space")
              .attr("title", "Create a new .leaf space")
              .on("click", model.newSpaceOpen ? Msg.CloseNewSpace() : Msg.OpenNewSpace())
              .children(icon(h, I.plus, 15)),
            h.button
              .class("spaces-ico-btn", model.followSpaceOpen && "is-active")
              .attr("type", "button")
              .attr("aria-label", "Follow live .leaf URL")
              .attr("title", "Follow a Live Space or .leaf HTTPS URL")
              .on("click", model.followSpaceOpen ? Msg.CloseFollowSpace() : Msg.OpenFollowSpace())
              .children(icon(h, I.link, 15)),
            h.button
              .class("spaces-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Import study file")
              .attr("title", "Import a .leaf, Markdown, HTML, CSV, JSON, Logos, or YouVersion file")
              .on("click", Msg.ImportLeaf())
              .children(icon(h, I.upload, 15)),
            h.button
              .class("spaces-close-btn")
              .attr("type", "button")
              .attr("aria-label", "Close spaces")
              .attr("title", "Close (Esc)")
              .on("click", Msg.ClosePanels())
              .children(icon(h, I.close, 16)),
          ),
        ),

        h.div.class("spaces-col spaces-search-bar").children(
          h.span.class("spaces-search-ico").attr("aria-hidden", "true").children(icon(h, I.search, 14)),
          h.input
            .class("spaces-search-input")
            .attr("type", "search")
            .attr("aria-label", "Search spaces and open .leaf library")
            .attr(
              "placeholder",
              model.spacesTab === "library"
                ? "Filter commentaries, creeds, cross-references…"
                : "Search spaces & open library…",
            )
            .value(model.libraryQuery)
            .on("input", ({ value }) => Msg.SetLibraryQuery({ query: value })),
          model.libraryQuery
            ? h.button
                .class("spaces-search-clear")
                .attr("type", "button")
                .attr("aria-label", "Clear search")
                .on("click", Msg.SetLibraryQuery({ query: "" }))
                .children(icon(h, I.close, 13))
            : null,
        ),

        model.libraryError || model.followSpaceError
          ? h.div.class("spaces-col").children(
              h.div.class("spaces-error-line").children(model.followSpaceError ?? model.libraryError),
            )
          : null,
      ),

      h.div.class("spaces-scroll").children(
        h.div.class("spaces-col spaces-content").children(
          model.spacesTab === "spaces"
            ? h.div.class("spaces-body").children(
                // Inline Follow Live Space URL form (zero nested modals)
                model.followSpaceOpen
                  ? h.form
                      .class("spaces-new-form")
                      .on("submit", Msg.SubmitFollowSpace())
                      .children(
                        h.input
                          .ref(FollowSpaceInputRef)
                          .class("spaces-new-input")
                          .attr("type", "url")
                          .attr("spellcheck", "false")
                          .attr("aria-label", "Live Space or .leaf URL")
                          .attr("placeholder", "https://…/study.leaf")
                          .value(model.followSpaceDraft)
                          .on("input", ({ value }) => Msg.FollowSpaceInput({ value }))
                          .on("keydown", ({ key }) => (key === "Escape" ? Msg.CloseFollowSpace() : undefined)),
                        h.button
                          .class("spaces-form-submit")
                          .attr("type", "submit")
                          .attr("disabled", model.followSpaceBusy ? "true" : undefined)
                          .children(model.followSpaceBusy ? "…" : "Follow"),
                        h.button
                          .class("space-row-remove")
                          .attr("type", "button")
                          .attr("aria-label", "Cancel follow URL")
                          .on("click", Msg.CloseFollowSpace())
                          .children(icon(h, I.close, 13)),
                      )
                  : null,

                // Inline New .leaf Space creator (zero nested modals)
                model.newSpaceOpen
                  ? (() => {
                      const previewFile = model.newSpaceDraft.trim()
                        ? uniqueSpaceFilename(model.newSpaceDraft, model.layers.map((l) => l.name))
                        : null;
                      return h.form
                        .class("spaces-new-form")
                        .on("submit", Msg.CreateSpace({}))
                        .children(
                          h.input
                            .ref(NewSpaceInputRef)
                            .class("spaces-new-input")
                            .attr("type", "text")
                            .attr("aria-label", "New .leaf space name")
                            .attr("placeholder", "Space name (e.g. Sermon Prep)…")
                            .value(model.newSpaceDraft)
                            .on("input", ({ value }) => Msg.NewSpaceInput({ value }))
                            .on("keydown", ({ key }) => (key === "Escape" ? Msg.CloseNewSpace() : undefined)),
                          previewFile
                            ? h.span.class("spaces-new-slug").attr("title", "Derived .leaf filename").children(previewFile)
                            : null,
                          h.button
                            .class("spaces-form-submit")
                            .attr("type", "submit")
                            .children("Create"),
                          h.button
                            .class("space-row-remove")
                            .attr("type", "button")
                            .attr("aria-label", "Cancel new space")
                            .on("click", Msg.CloseNewSpace())
                            .children(icon(h, I.close, 13)),
                        );
                    })()
                  : null,

                // Pinned personal core (always fixed at top; toggleable ON/OFF & downloadable as .leaf)
                showMyNotes
                  ? h.div.class("spaces-pinned-section").children(
                      h.div
                        .class("space-row space-row-primary", effectivePrimary && "is-active")
                        .children(
                          h.button
                            .class("space-row-main")
                            .attr("type", "button")
                            .attr("aria-pressed", effectivePrimary ? "true" : "false")
                            .attr("disabled", isPrimarySolo ? "true" : undefined)
                            .attr(
                              "title",
                              isPrimarySolo
                                ? "Turn on another space to hide My notes"
                                : effectivePrimary
                                  ? "Toggle My notes off (study.leaf)"
                                  : "Toggle My notes on (study.leaf)",
                            )
                            .on("click", Msg.TogglePrimaryOverlay())
                            .children(
                              h.span.class("space-row-label").children("My notes"),
                              h.span.class("space-row-meta").children("study.leaf"),
                            ),
                          h.div.class("space-row-tools").children(
                            h.button
                              .class("space-row-export")
                              .attr("type", "button")
                              .attr("aria-label", "Download study.leaf")
                              .attr("title", "Download study.leaf")
                              .on("click", Msg.ExportLeaf())
                              .children(icon(h, I.download, 13)),
                          ),
                          renderSpaceSwitch(h, {
                            on: effectivePrimary,
                            disabled: isPrimarySolo,
                            label: effectivePrimary ? "Hide My notes" : "Show My notes",
                            title: isPrimarySolo
                              ? "Turn on another space to hide My notes"
                              : effectivePrimary
                                ? "Toggle My notes off"
                                : "Toggle My notes on",
                            onToggle: Msg.TogglePrimaryOverlay(),
                          }),
                        ),
                    )
                  : null,

                // Auto-grouped loaded spaces (My Spaces + Following + Local & Imported + Library categories)
                ...groupedSpaces.map((group) =>
                  h.div.key(`sgrp:${group.id}`).class("spaces-group").children(
                    h.div.class("spaces-group-head").children(
                      h.span.class("spaces-group-label").children(group.label),
                      h.span.class("spaces-group-count").children(`${group.totalWorks}`),
                    ),
                    h.div.class("spaces-group-list").children(
                      ...group.works.flatMap((work) => {
                        if (work.entries.length === 1) {
                          const entry = work.entries[0];
                          const canRename = Boolean(entry.editable || (group.id === "local" && !entry.feedUrl));
                          const isRenaming = canRename && model.renamingSpaceId === entry.id;
                          const isConfirmingDelete = Boolean(
                            entry.editable && model.pendingDeleteSpaceId === entry.id,
                          );
                          const deleteSource = isConfirmingDelete
                            ? (model.layers.find((l) => l.id === entry.id)?.source ?? "")
                            : null;
                          const deleteSummary =
                            deleteSource !== null ? summarizeSpaceDeletion(deleteSource) : null;
                          return [
                            isRenaming
                              ? h.form
                                  .key(`ren:${entry.id}`)
                                  .class("space-row space-rename-form")
                                  .on("submit", Msg.CommitRenameSpace({}))
                                  .children(
                                    h.input
                                      .ref(RenameSpaceInputRef)
                                      .class("space-rename-title")
                                      .attr("type", "text")
                                      .attr("aria-label", "Space display name")
                                      .attr("placeholder", "Space name")
                                      .value(model.renameSpaceTitleDraft)
                                      .on("input", ({ value }) => Msg.RenameSpaceTitleInput({ value }))
                                      .on("keydown", ({ key }) => (key === "Escape" ? Msg.CancelRenameSpace() : undefined)),
                                    h.input
                                      .class("space-rename-file")
                                      .attr("type", "text")
                                      .attr("spellcheck", "false")
                                      .attr("aria-label", ".leaf filename")
                                      .attr("placeholder", "space.leaf")
                                      .value(model.renameSpaceFileDraft)
                                      .on("input", ({ value }) => Msg.RenameSpaceFileInput({ value }))
                                      .on("keydown", ({ key }) => (key === "Escape" ? Msg.CancelRenameSpace() : undefined)),
                                    h.div.class("space-row-tools").children(
                                      h.button
                                        .class("space-rename-save")
                                        .attr("type", "submit")
                                        .attr("aria-label", "Save space name")
                                        .attr("title", "Save (Enter)")
                                        .children(icon(h, I.check, 14)),
                                      h.button
                                        .class("space-row-remove")
                                        .attr("type", "button")
                                        .attr("aria-label", "Cancel rename")
                                        .attr("title", "Cancel (Esc)")
                                        .on("click", Msg.CancelRenameSpace())
                                        .children(icon(h, I.close, 13)),
                                    ),
                                  )
                              : h.div
                                  .key(entry.id)
                                  .class("space-row", entry.enabled && "is-active")
                                  .children(
                                    h.button
                                      .class("space-row-main")
                                      .attr("type", "button")
                                      .attr("aria-pressed", entry.enabled ? "true" : "false")
                                      .attr(
                                        "title",
                                        entry.enabled
                                          ? `Toggle ${work.title} off (${entry.name})`
                                          : `Toggle ${work.title} on (${entry.name})`,
                                      )
                                      .on("click", Msg.ToggleLayer({ id: entry.id }))
                                      .children(
                                        h.span.class("space-row-label").children(work.title),
                                        entry.scopeLabel
                                          ? h.span.class("space-row-scope").children(entry.scopeLabel)
                                          : canRename
                                            ? h.span.class("space-row-scope").children(entry.name)
                                            : null,
                                      ),
                                    h.div.class("space-row-tools").children(
                                      entry.feedUrl
                                        ? h.button
                                            .class("space-row-export", model.refreshingLayerId === entry.id && "is-spinning")
                                            .attr("type", "button")
                                            .attr("aria-label", `Refresh ${work.title}`)
                                            .attr("title", `Refresh ${work.title}`)
                                            .on("click", Msg.RefreshLiveSpace({ id: entry.id }))
                                            .children(icon(h, I.refresh, 13))
                                        : null,
                                      entry.feedUrl
                                        ? h.button
                                            .class("space-row-export")
                                            .attr("type", "button")
                                            .attr("aria-label", `Duplicate ${work.title} to My Spaces`)
                                            .attr("title", "Duplicate editable copy to My Spaces")
                                            .on("click", Msg.DuplicateLiveSpace({ id: entry.id }))
                                            .children(icon(h, I.copy, 13))
                                        : null,
                                      canRename
                                        ? h.button
                                            .class("space-row-export")
                                            .attr("type", "button")
                                            .attr("aria-label", `Rename ${work.title}`)
                                            .attr("title", `Rename ${work.title} (${entry.name})`)
                                            .on("click", Msg.StartRenameSpace({ id: entry.id }))
                                            .children(icon(h, I.pencil, 13))
                                        : null,
                                      h.button
                                        .class("space-row-export")
                                        .attr("type", "button")
                                        .attr("aria-label", `Download ${entry.name}`)
                                        .attr("title", `Download ${entry.name}`)
                                        .on("click", Msg.ExportLayerLeaf({ id: entry.id }))
                                        .children(icon(h, I.download, 13)),
                                      h.button
                                        .class("space-row-remove")
                                        .attr("type", "button")
                                        .attr("aria-label", entry.editable ? `Delete ${work.title}` : entry.feedUrl ? `Unfollow ${work.title}` : `Remove ${work.title}`)
                                        .attr("title", entry.editable ? `Delete ${work.title}` : entry.feedUrl ? `Unfollow ${work.title}` : `Remove ${work.title}`)
                                        .on("click", Msg.RequestRemoveLayer({ id: entry.id }))
                                        .children(icon(h, I.close, 13)),
                                    ),
                                    renderSpaceSwitch(h, {
                                      on: entry.enabled,
                                      label: entry.enabled ? `Hide ${work.title}` : `Show ${work.title}`,
                                      title: entry.enabled ? `Toggle ${work.title} off` : `Toggle ${work.title} on`,
                                      onToggle: Msg.ToggleLayer({ id: entry.id }),
                                    }),
                                  ),
                            deleteSummary
                              ? h.div
                                  .key(`del:${entry.id}`)
                                  .class("space-delete-confirm")
                                  .attr("role", "alertdialog")
                                  .attr("aria-label", `Confirm permanent deletion of ${work.title}`)
                                  .children(
                                    h.p
                                      .class("space-delete-confirm-msg")
                                      .children(formatSpaceDeletePrompt(work.title, deleteSummary)),
                                    h.div.class("space-delete-confirm-actions").children(
                                      h.button
                                        .class("drop-pill")
                                        .attr("type", "button")
                                        .on("click", Msg.CancelDeleteSpace())
                                        .children("Cancel"),
                                      h.button
                                        .class("drop-pill is-danger")
                                        .attr("type", "button")
                                        .on("click", Msg.RemoveLayer({ id: entry.id }))
                                        .children("Delete"),
                                    ),
                                  )
                              : null,
                          ];
                        }

                        // Multi-shard work collapsed into ONE clean hairline ledger row with scope chips
                        return [
                          h.div
                            .key(work.key)
                            .class("space-work-row", work.hasActive && "is-active")
                            .children(
                              h.div.class("space-work-head").children(
                                h.span.class("space-work-title").children(work.title),
                                h.span.class("space-work-count").children(`${work.entries.length} scopes`),
                              ),
                              h.div.class("space-shard-rail").children(
                                ...work.entries.map((entry) => {
                                  const chipLabel = entry.scopeLabel ?? spaceDisplayName(entry.name);
                                  return h.div
                                    .key(entry.id)
                                    .class("space-shard-chip", entry.enabled && "is-active")
                                    .children(
                                      h.button
                                        .class("space-shard-open")
                                        .attr("type", "button")
                                        .attr("aria-pressed", entry.enabled ? "true" : "false")
                                        .attr("title", `Toggle ${work.title} — ${chipLabel} ${entry.enabled ? "off" : "on"}`)
                                        .on("click", Msg.ToggleLayer({ id: entry.id }))
                                        .children(
                                          entry.enabled ? icon(h, I.check, 11) : null,
                                          h.span.children(chipLabel),
                                        ),
                                      h.button
                                        .class("space-shard-export")
                                        .attr("type", "button")
                                        .attr("aria-label", `Download ${entry.name}`)
                                        .attr("title", `Download ${entry.name}`)
                                        .on("click", Msg.ExportLayerLeaf({ id: entry.id }))
                                        .children(icon(h, I.download, 10)),
                                      h.button
                                        .class("space-shard-remove")
                                        .attr("type", "button")
                                        .attr("aria-label", `Remove ${work.title} ${chipLabel}`)
                                        .on("click", Msg.RequestRemoveLayer({ id: entry.id }))
                                        .children(icon(h, I.close, 10)),
                                    );
                                }),
                              ),
                            ),
                        ];
                      }),
                      group.hiddenCount > 0
                        ? h.button
                            .class("spaces-more-btn")
                            .attr("type", "button")
                            .on("click", Msg.ToggleSpacesGroup({ group: group.id }))
                            .children(`Show ${group.hiddenCount} more`)
                        : !q && group.totalWorks > SPACE_GROUP_PREVIEW_LIMIT && expandedSet.has(group.id)
                          ? h.button
                              .class("spaces-more-btn")
                              .attr("type", "button")
                              .on("click", Msg.ToggleSpacesGroup({ group: group.id }))
                              .children("Show less")
                          : null,
                    ),
                  ),
                ),

                // Quiet gateway when no external spaces are loaded yet
                model.layers.length === 0 && !q && !model.newSpaceOpen && !model.followSpaceOpen
                  ? h.div.class("spaces-empty-gateway").children(
                      h.p.class("spaces-empty-copy").children(
                        "Create a .leaf space for a sermon or class, follow a live link, or browse commentaries and creeds.",
                      ),
                      h.div.class("spaces-empty-actions").children(
                        h.button
                          .class("library-mount-btn")
                          .attr("type", "button")
                          .on("click", Msg.OpenNewSpace())
                          .children(icon(h, I.plus, 13), "New space"),
                        h.button
                          .class("library-mount-btn")
                          .attr("type", "button")
                          .on("click", Msg.SetSpacesTab({ tab: "library" }))
                          .children("Browse Library"),
                      ),
                    )
                  : null,

                // Cross-search inline Open Library matches while typing in Spaces
                q && crossSearchLibraryPacks.length > 0
                  ? h.div.class("spaces-group spaces-library-inline").children(
                      h.div.class("spaces-group-head").children(
                        h.span.class("spaces-group-label").children("From Open Library"),
                        h.span.class("spaces-group-count").children(`${crossSearchLibraryPacks.length}`),
                      ),
                      h.div.class("library-pack-list").children(
                        ...crossSearchLibraryPacks
                          .slice(0, 6)
                          .map((pack) =>
                            renderLibraryPackRow(h, model, pack, currentBook, layersByName, enabledLayers.length),
                          ),
                      ),
                      crossSearchLibraryPacks.length > 6
                        ? h.button
                            .class("spaces-more-btn")
                            .attr("type", "button")
                            .on("click", Msg.SetSpacesTab({ tab: "library" }))
                            .children(`View all ${crossSearchLibraryPacks.length} in Library`)
                        : null,
                    )
                  : null,

                q && !showMyNotes && groupedSpaces.length === 0 && crossSearchLibraryPacks.length === 0
                  ? h.div.class("library-empty-state").children(`No spaces or library works match “${model.libraryQuery.trim()}”.`)
                  : null,
              )
            : // Library tab (single-row inline category links + hairline-separated catalog ledger)
              h.div.class("spaces-library-panel").children(
                h.div.class("spaces-cat-bar").children(
                  h.div
                    .class("spaces-cat-links")
                    .attr("role", "group")
                    .attr("aria-label", "Library categories")
                    .children(
                      ...LIBRARY_CATEGORIES.map((cat) =>
                        h.button
                          .key(`lcat:${cat.id}`)
                          .class("spaces-cat-link", model.libraryCategory === cat.id && "is-active")
                          .attr("type", "button")
                          .attr("aria-pressed", model.libraryCategory === cat.id ? "true" : "false")
                          .on("click", Msg.SetLibraryCategory({ category: cat.id }))
                          .children(cat.label),
                      ),
                    ),
                  !model.libraryLoading && catalog
                    ? h.span.class("spaces-cat-count").children(
                        `${libraryTabPacks.length} ${libraryTabPacks.length === 1 ? "work" : "works"}`,
                      )
                    : null,
                ),
                model.libraryLoading
                  ? h.div.class("library-empty-state").children("Loading open .leaf library…")
                  : libraryTabPacks.length === 0
                    ? h.div.class("library-empty-state").children("No matching library works.")
                    : h.div.class("library-pack-list").children(
                        ...libraryTabPacks.map((pack) =>
                          renderLibraryPackRow(h, model, pack, currentBook, layersByName, enabledLayers.length),
                        ),
                      ),
                h.div.class("library-footer-bar").children(
                  h.a
                    .class("library-footer-link is-repo")
                    .attr("href", LIBRARY_GITHUB_REPO_URL)
                    .attr("target", "_blank")
                    .attr("rel", "noreferrer")
                    .attr("title", "Canonical Open .leaf Library on GitHub")
                    .children("dpshde/interleaf-library", icon(h, I.arrowUpRight, 11)),
                  h.div.class("library-footer-links").children(
                    h.a
                      .class("library-footer-link")
                      .attr("href", LIBRARY_GITHUB_REQUESTS_URL)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .attr("title", "Upvote open work requests on GitHub")
                      .children("Requests", icon(h, I.arrowUpRight, 11)),
                    h.a
                      .class("library-footer-link")
                      .attr("href", LIBRARY_GITHUB_SUBMIT_URL)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .attr("title", "Request a work or submit a .leaf on GitHub")
                      .children("Submit .leaf", icon(h, I.arrowUpRight, 11)),
                  ),
                ),
              ),
        ),
      ),
    );
}

export function renderMergeTab(h: Html.H<Msg>, model: Model, tools: StudyTools | null) {
  if (model.layers.length === 0) {
    return h.div.class("import-ledger").children(
      h.div.class("library-empty-state").children("Open or import another .leaf space first to merge files."),
    );
  }

  const allFiles = listAllLeafFiles(PRIMARY_FILE_NAME, model.source, model.layers);
  const cfg = model.mergeConfig ?? defaultLeafMergeConfig(model.layers);
  const srcFile = allFiles.find((f) => f.id === cfg.sourceId) ?? allFiles[1] ?? allFiles[0];
  const dstFile = allFiles.find((f) => f.id === cfg.targetId) ?? allFiles[0];
  const srcTag = (tools?.tagFromFilename ?? tagFromFilename)(srcFile.name) ?? "#import";
  const srcSelectable = listSelectableAnnotations(srcFile.source);
  const dstDocBy = parseDocument(dstFile.source).header.by;
  const diffAuthor = actorsDiffer(srcSelectable.by, dstDocBy);
  const srcAuthorLabel = srcSelectable.by ? formatActor(srcSelectable.by) : null;
  const isPickingSpecific = cfg.selectedLines !== null && cfg.selectedLines !== undefined;
  const selectedLines = cfg.selectedLines ?? [];

  const engine = tools ?? {
    combineDocumentsToSource,
    normalizeTag,
    tagFromFilename,
    sliceSelectedArtifacts,
  };
  const preview = computeLeafMergePreview(PRIMARY_FILE_NAME, model.source, model.layers, cfg, engine);
  const previewLines = preview.ok ? preview.combinedSource.split("\n") : [];
  const maxPreviewLines = 28;
  const previewSnippet =
    previewLines.length > maxPreviewLines
      ? `${previewLines.slice(0, maxPreviewLines).join("\n")}\n… (${previewLines.length - maxPreviewLines} more lines)`
      : preview.combinedSource;
  const previewTokens =
    preview.ok && previewSnippet.trim().length > 0
      ? (tools ? tools.tokenizeScript(previewSnippet) : tokenizeScript(previewSnippet))
      : [];

  return h.div.class("import-ledger merge-panel").children(
    model.autoImportNotice
      ? h.div.class("merge-auto-banner").children(
          h.div.class("import-bar-head").children(
            h.span.class("import-bar-title").children(
              `Saved as ${model.autoImportNotice.filename} `,
              h.span.class("import-fmt-pill is-ok").children("separate .leaf"),
            ),
            h.span.class("import-bar-meta").children(model.autoImportNotice.summary),
          ),
          model.autoImportNotice.details.length > 0 || model.autoImportNotice.warnings.length > 0
            ? h.div.class("import-report-list").children(
                ...model.autoImportNotice.details.map((line, i) =>
                  h.div.key(`amd:${i}`).class("import-report-line").children(line),
                ),
                ...model.autoImportNotice.warnings.map((line, i) =>
                  h.div.key(`amw:${i}`).class("import-report-line is-warn").children(line),
                ),
              )
            : null,
        )
      : null,

    h.div.class("merge-select-grid").children(
      h.label.class("merge-field").children(
        h.span.class("merge-field-lbl").children("From (.leaf)"),
        h.select
          .class("merge-select")
          .value(cfg.sourceId)
          .on("change", ({ value }) => Msg.UpdateMergeConfig({ sourceId: value }))
          .children(
            ...allFiles.map((f) =>
              h.option
                .key(`msrc:${f.id}`)
                .attr("value", f.id)
                .children(f.isPrimary ? `${f.name} (primary)` : f.name),
            ),
          ),
      ),
      h.label.class("merge-field").children(
        h.span.class("merge-field-lbl").children("Into (.leaf)"),
        h.select
          .class("merge-select")
          .value(cfg.targetId)
          .on("change", ({ value }) => Msg.UpdateMergeConfig({ targetId: value }))
          .children(
            ...allFiles.map((f) =>
              h.option
                .key(`mdst:${f.id}`)
                .attr("value", f.id)
                .children(f.isPrimary ? `${f.name} (primary)` : f.name),
            ),
          ),
      ),
    ),

    diffAuthor && srcAuthorLabel
      ? h.div.class("merge-author-notice").children(
          `Different author (${srcAuthorLabel}) — keeping ${srcFile.name} as a separate space avoids blending authors into ${dstFile.name}. If you merge, original attribution stays on imported items.`,
        )
      : null,

    h.div.class("import-mode-tabs").attr("role", "tablist").attr("aria-label", "Merge scope").children(
      h.button
        .class("spaces-tab", isPickingSpecific && "is-active")
        .attr("type", "button")
        .attr("role", "tab")
        .attr("aria-selected", isPickingSpecific ? "true" : "false")
        .on("click", Msg.UpdateMergeConfig({ selectedLines: isPickingSpecific ? [...selectedLines] : [] }))
        .children(
          isPickingSpecific && selectedLines.length > 0
            ? `Pick annotations (${selectedLines.length})`
            : "Pick annotations",
        ),
      h.button
        .class("spaces-tab", !isPickingSpecific && "is-active")
        .attr("type", "button")
        .attr("role", "tab")
        .attr("aria-selected", !isPickingSpecific ? "true" : "false")
        .on("click", Msg.UpdateMergeConfig({ selectedLines: null }))
        .children(`Entire file (${srcSelectable.items.length})`),
    ),

    isPickingSpecific
      ? renderAnnotationPicker(h, {
          items: srcSelectable.items,
          counts: srcSelectable.counts,
          selectedLines,
          activeKind: model.mergePickKind,
          query: model.mergePickQuery,
          onQuery: (query) => Msg.SetMergePickQuery({ query }),
          onKind: (kind) => Msg.SetMergePickKind({ kind }),
          onToggleLine: (line) => {
            const next = selectedLines.includes(line)
              ? selectedLines.filter((l) => l !== line)
              : [...selectedLines, line];
            return Msg.UpdateMergeConfig({ selectedLines: next });
          },
          onSetLines: (lines) => Msg.UpdateMergeConfig({ selectedLines: lines }),
        })
      : null,

    h.div.class("import-tag-section").children(
      h.div
        .class("import-tag-presets")
        .attr("role", "group")
        .attr("aria-label", "Incoming artifact tags")
        .children(
          h.span.class("import-tag-lbl").children("Tag"),
          h.button
            .class("import-tag-chip", cfg.tagMode === "none" && "is-active")
            .attr("type", "button")
            .on("click", Msg.UpdateMergeConfig({ tagMode: "none" }))
            .children("No tags"),
          h.button
            .class("import-tag-chip", cfg.tagMode === "source-tag" && "is-active")
            .attr("type", "button")
            .on("click", Msg.UpdateMergeConfig({ tagMode: "source-tag" }))
            .children(srcTag),
          h.button
            .class("import-tag-chip", cfg.tagMode === "custom" && "is-active")
            .attr("type", "button")
            .on("click", Msg.UpdateMergeConfig({ tagMode: "custom" }))
            .children("Custom"),
        ),
      cfg.tagMode === "custom"
        ? h.input
            .class("import-tag-input")
            .attr("type", "text")
            .attr("aria-label", "Custom merge tags")
            .attr("placeholder", "#youversion #sermon")
            .value(cfg.customTag)
            .on("input", ({ value }) => Msg.UpdateMergeConfig({ customTag: value }))
        : null,
    ),

    h.div.class("merge-options-grid").children(
      h.label.class("merge-check").children(
        h.input
          .attr("type", "checkbox")
          .prop("checked", cfg.dedupe)
          .on("change", () => Msg.UpdateMergeConfig({ dedupe: !cfg.dedupe })),
        h.span.children("Deduplicate identical artifacts"),
      ),
      h.label.class("merge-field merge-field--inline").children(
        h.span.class("merge-field-lbl").children("Order"),
        h.select
          .class("merge-select")
          .value(cfg.order)
          .on("change", ({ value }) =>
            Msg.UpdateMergeConfig({
              order: value === "recent" || value === "chronological" ? value : "canonical",
            }),
          )
          .children(
            h.option.attr("value", "canonical").children("Canonical"),
            h.option.attr("value", "recent").children("Recent"),
            h.option.attr("value", "chronological").children("Chronological"),
          ),
      ),
      h.label.class("merge-check").children(
        h.input
          .attr("type", "checkbox")
          .prop("checked", cfg.writeAsNewFile)
          .on("change", () => Msg.UpdateMergeConfig({ writeAsNewFile: !cfg.writeAsNewFile })),
        h.span.children("Save result as a new separate .leaf file"),
      ),
      cfg.writeAsNewFile
        ? h.input
            .class("import-tag-input")
            .attr("type", "text")
            .attr("aria-label", "New merged .leaf filename")
            .attr("placeholder", "merged-study.leaf")
            .value(cfg.newFileName)
            .on("input", ({ value }) => Msg.UpdateMergeConfig({ newFileName: value }))
        : null,
      cfg.sourceId !== PRIMARY_LEAF_ID
        ? h.label.class("merge-check").children(
            h.input
              .attr("type", "checkbox")
              .prop("checked", cfg.removeSource)
              .on("change", () => Msg.UpdateMergeConfig({ removeSource: !cfg.removeSource })),
            h.span.children(`Remove ${srcFile.name} after merge`),
          )
        : null,
    ),

    preview.ok
      ? h.div.class("merge-preview-block").children(
          h.div.class("merge-preview-meta").children(
            `Preview -> ${preview.outputName} · ${preview.added} merged · ${preview.skippedDuplicates} duplicates skipped · ${preview.appliedTags.length > 0 ? preview.appliedTags.join(" ") : "no added tags"}`,
          ),
          h.div.class("import-code-preview is-compact").children(
            renderCodeHighlightLayer(h, previewTokens, "", null, null),
          ),
        )
      : h.div.class("import-report-line is-warn").children(preview.error ?? "Choose two different .leaf files."),

    !cfg.writeAsNewFile && model.mergeConfirmArmed && preview.ok
      ? h.div
          .class("confirm-gate")
          .attr("role", "alertdialog")
          .attr("aria-label", `Confirm modifying ${preview.outputName}`)
          .children(
            h.p.class("confirm-gate-msg").children(
              `Modify ${preview.outputName} in place (+${preview.added} merged, ${preview.skippedDuplicates} duplicates skipped)?`,
              cfg.removeSource ? ` ${srcFile.name} will also be removed.` : "",
            ),
            h.div.class("confirm-gate-actions").children(
              h.button
                .class("library-mount-btn")
                .attr("type", "button")
                .on("click", Msg.SetMergeConfirmArmed({ armed: false }))
                .children("Cancel"),
              h.button
                .class("spaces-form-submit")
                .attr("type", "button")
                .on("click", Msg.ExecuteLeafMerge())
                .children("Confirm merge"),
            ),
          )
      : h.div.class("import-ledger-foot").children(
          h.span.class("import-safe-hint").children(
            cfg.writeAsNewFile
              ? `Creates new separate ${preview.outputName}`
              : preview.ok
                ? `Modifies ${preview.outputName} in place`
                : "",
          ),
          h.div.class("import-ledger-actions").children(
            h.button
              .class("library-mount-btn")
              .attr("type", "button")
              .on("click", Msg.CloseMergePanel())
              .children(model.autoImportNotice ? "Keep separate" : "Cancel"),
            h.button
              .class("spaces-form-submit")
              .attr("type", "button")
              .attr("disabled", !preview.ok ? "true" : undefined)
              .on(
                "click",
                cfg.writeAsNewFile
                  ? Msg.ExecuteLeafMerge()
                  : Msg.SetMergeConfirmArmed({ armed: true }),
              )
              .children(
                cfg.writeAsNewFile
                  ? `Create ${preview.outputName}`
                  : `Merge into ${preview.outputName}…`,
              ),
          ),
        ),
  );
}

const EXPORT_ITEMS: ReadonlyArray<{ readonly label: string; readonly ext: string; readonly msg: () => Msg }> = [
  { label: "Interleaf study", ext: ".leaf", msg: () => Msg.ExportLeaf() },
  { label: "Printable HTML", ext: ".html", msg: () => Msg.ExportHtml() },
  { label: "Markdown", ext: ".md", msg: () => Msg.ExportMarkdown({ wikilinks: false }) },
  { label: "Obsidian Markdown", ext: "[[md]]", msg: () => Msg.ExportMarkdown({ wikilinks: true }) },
  { label: "Spreadsheet CSV", ext: ".csv", msg: () => Msg.ExportCsv() },
  { label: "Structured JSON", ext: ".json", msg: () => Msg.ExportJson() },
  { label: "Git repository", ext: ".bundle", msg: () => Msg.ExportGitRepo() },
];

export function renderExportTab(h: Html.H<Msg>) {
  return h.div.class("slip-list").children(
    ...EXPORT_ITEMS.map((item) =>
      h.button
        .key(`exp:${item.ext}`)
        .class("slip-row slip-row-btn")
        .attr("type", "button")
        .on("click", item.msg())
        .children(
          h.span.class("slip-left").children(item.label),
          h.span.class("slip-mono-tag").children(item.ext),
        ),
    ),
  );
}

export function renderSkillTab(h: Html.H<Msg>, model: Model) {
  return h.div.class("drawer-panel-col").children(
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
  );
}
