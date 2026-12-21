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
  LIBRARY_CATEGORIES,
  type LibraryPack,
  makeCustomSpaceLeafSource,
  orderedPackBookCodes,
  pickDefaultBookForPack,
  QUICK_SPACES_LIMIT,
  quickPickerSpaces,
  quickSpaceLabel,
  resolveLibraryUrl,
  resolvePackSelection,
  SPACE_GROUP_PREVIEW_LIMIT,
  uniqueSpaceFilename,
} from "../core/leaf-library";
import {
  computeLeafMergePreview,
  defaultLeafMergeConfig,
  executeLeafMerge,
  listAllLeafFiles,
  PRIMARY_LEAF_ID,
} from "../core/leaf-merge";
import {
  formatSpaceDeletePrompt,
  parseDocument,
  summarizeSpaceDeletion,
  todayIsoDate,
} from "../core/parser";
import { normalizeTag, tagFromFilename } from "../core/workspace";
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
  type Model,
  Msg,
  NewSpaceInputRef,
  persistCmd,
  PRIMARY_FILE_NAME,
  renderTextWithAtRefs,
  spaceDisplayName,
} from "./def";
import { commitSourceChange } from "./script-scope";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

const CLEAR_IMPORT_STATE = {
  pendingImport: null,
  importError: null,
  pasteImportOpen: false,
  pasteImportDraft: "",
  libraryDownloadingId: null,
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
  | "OpenSpacesSheet"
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
  | "DownloadLibraryPack"
  | "LibraryPackDownloaded"
  | "LoadedLeafFile"
  | "ImportReady"
  | "SetImportTag"
  | "CommitImportMerge"
  | "CommitImportLayer"
  | "CommitImportReplace"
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
  | "FoldLayerIntoPrimary"
  | "ExportLayerLeaf"
  | "OpenMergeLeafPanel"
  | "UpdateMergeConfig"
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
      openPanel: $.model.openPanel === "spaces" || $.model.openPanel === "spaces-sheet" ? "none" : $.model.openPanel,
      libraryDownloadingId: null,
    }),
  OpenSpacesSheet: ($, { tab }) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const resolvedTab = tab ?? ($.model.layers.length === 0 ? "library" : "spaces");
    const next = $.evolve({
      openPanel: "spaces-sheet",
      spacesTab: resolvedTab,
      spacesExpandedGroups: [],
      newSpaceOpen: false,
      newSpaceDraft: "",
      pendingDeleteSpaceId: null,
      libraryQuery: "",
      libraryLoading: !hasCatalog,
      libraryReady: hasCatalog,
      libraryError: null,
    });
    if (hasCatalog) return next;
    return next.run(
      LoadLibraryCatalog.make({}).pipe(
        Command.map((res) => Msg.LibraryCatalogLoaded({ ok: res.ok, error: res.error })),
      ),
    );
  },
  OpenNewSpace: ($) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      openPanel: "spaces-sheet",
      spacesTab: "spaces",
      spacesExpandedGroups: [],
      newSpaceOpen: true,
      newSpaceDraft: "",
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
    const displayTitle = raw || (fallbackNum ? `Space ${fallbackNum}` : "Space 1");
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
      ...(jumpChap ? { currentChapter: jumpChap, visibleChapters: nextChapters } : {}),
      dataRev: $.model.dataRev + 1,
    };
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap ? loadBooksForChapters(nextChapters, $.model.translation) : []),
    ];
    return $.evolve(patch).run(...cmds);
  },
  SetActiveWriteSpace: ($, { id }) => $.evolve({ activeWriteSpaceId: id }),
  SetSpacesTab: ($, { tab }) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      spacesTab: tab,
      pendingDeleteSpaceId: null,
      ...(tab === "library" ? { newSpaceOpen: false, libraryLoading: !hasCatalog, libraryReady: hasCatalog, libraryError: null } : {}),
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
      ...(jumpChap ? { currentChapter: jumpChap, visibleChapters: nextChapters } : {}),
      ...CLEAR_IMPORT_STATE,
      openPanel: "none" as const,
      viewMode: "reader" as const,
      dataRev: $.model.dataRev + 1,
    };
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap ? loadBooksForChapters(nextChapters, $.model.translation) : []),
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
            "Supported formats: .leaf, route.bible (.leaf, .jsonl), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.",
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
      ? $.evolve({ pendingImport: { ...$.model.pendingImport, tag } })
      : $.model,
  CommitImportMerge: ($) => {
    const p = $.model.pendingImport;
    const tools = getStudyTools();
    if (!p || !tools) return $.model;
    const combined = tools.combineDocumentsToSource(
      [
        { name: PRIMARY_FILE_NAME, source: $.model.source },
        { name: p.filename, source: applyImportTags(p) },
      ],
      { dedupe: true },
    ).source;
    return commitSourceChange(
      $,
      { source: combined, presetId: "saved", ...CLEAR_IMPORT_STATE },
      { commitSummary: `Import & merge ${p.filename} (${p.format})` },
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
      { layers: nextLayers, ...CLEAR_IMPORT_STATE },
      { commitSummary: `Save separate file ${layerName}` },
    );
  },
  CommitImportReplace: ($) => {
    const p = $.model.pendingImport;
    if (!p) return $.model;
    const nextSource = applyImportTags(p);
    const hasErr = parseDocument(nextSource).diagnostics.some((d) => d.severity === "error");
    return commitSourceChange(
      $,
      {
        source: nextSource,
        presetId: "saved",
        ...CLEAR_IMPORT_STATE,
        openPanel: hasErr ? "script" : "none",
      },
      { commitSummary: `Replace with ${p.filename} (${p.format})` },
    );
  },
  CancelImport: ($) => $.evolve({ pendingImport: null, yvImporting: false }),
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
      ...(jumpChap ? { currentChapter: jumpChap, visibleChapters: nextChapters } : {}),
      ...(closePanel ? { openPanel: "none" as const } : {}),
    };
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, ...patch }),
      ...(jumpChap ? loadBooksForChapters(nextChapters, $.model.translation) : []),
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
      return $.evolve({ pendingDeleteSpaceId: id, newSpaceOpen: false });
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
      chapterEditorDraft: null,
      rawWindowStart: 0,
      mergeConfig: nextMerge,
      ...(nextLayers.length === 0 && $.model.scriptTab === "merge" ? { scriptTab: "source" as const } : {}),
    });
  },
  FoldLayerIntoPrimary: ($, { id }) => {
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    const cfg = defaultLeafMergeConfig($.model.layers, target.id, PRIMARY_LEAF_ID);
    const step = $.evolve({
      openPanel: "script",
      scriptTab: "merge",
      mergeConfig: cfg,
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
    return $.evolve({
      mergeConfig: {
        ...base,
        ...patch,
        sourceId: nextSourceId,
        targetId: nextTargetId,
        removeSource:
          nextSourceId === PRIMARY_LEAF_ID ? false : (patch.removeSource ?? base.removeSource),
      },
    });
  },
  ExecuteLeafMerge: ($) => {
    const cfg = $.model.mergeConfig;
    const tools = getStudyTools();
    if (!cfg || !tools) return $.model;
    const outcome = executeLeafMerge(PRIMARY_LEAF_ID ? PRIMARY_FILE_NAME : PRIMARY_FILE_NAME, $.model.source, $.model.layers, cfg, tools);
    if (!outcome.ok) return $.model;
    return commitSourceChange(
      $,
      {
        source: outcome.nextPrimarySource,
        layers: [...outcome.nextLayers],
        presetId: outcome.nextPrimarySource !== $.model.source ? "saved" : $.model.presetId,
        scriptTab: "source",
        mergeConfig: null,
        autoImportNotice: null,
      },
      { commitSummary: outcome.commitSummary },
    );
  },
  CloseMergePanel: ($) =>
    $.evolve({
      scriptTab: "source",
      mergeConfig: null,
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
  const existing = layersByName.get(sanitizeLayerFilename(sel.filename));
  const isViewingSolo = Boolean(
    existing && !model.primaryEnabled && existing.enabled && enabledLayerCount === 1,
  );
  const counts = formatLibraryCounts(sel.notes, sel.xrefs, sel.chains);
  const wireSize = formatLibraryBytes(sel.brBytes);
  return h.div.key(`lpack:${pack.id}`).class("library-pack-row").children(
    h.div.class("library-pack-top").children(
      h.span.class("library-pack-name").children(pack.shortTitle),
      h.span.class("library-pack-license").children(formatCompactLicense(pack.license)),
    ),
    h.div.class("library-pack-desc").children(pack.description),
    h.div.class("library-pack-meta").children(`${counts} · ${wireSize} br`),
    h.div.class("library-pack-foot").children(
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
        : h.span.class("library-pack-scope").children("Full work"),
      h.div.class("library-pack-actions").children(
        h.a
          .class("drop-pill library-dl-btn")
          .attr("href", resolveLibraryUrl(sel.path, true))
          .attr("download", sel.filename)
          .attr("aria-label", `Download ${sel.filename}`)
          .attr(
            "title",
            `Download ${sel.filename} (${wireSize} br → ${formatLibraryBytes(sel.rawBytes)} plain .leaf)`,
          )
          .children(icon(h, I.download, 13)),
        h.button
          .class("drop-pill library-mount-btn", !isViewingSolo && "is-active")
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
      "Supported: .leaf · route.bible (.leaf, .jsonl) · Obsidian/Markdown (.md) · HTML (.html) · Olive Tree/Readwise CSV · YouVersion · Logos · TSK · JSON",
    ),
    h.div.class("import-bar-controls").children(
      isYvOAuth
        ? h.button
            .class("drop-pill is-active")
            .attr("type", "button")
            .on("click", Msg.ImportYouVersion())
            .children("Retry YouVersion")
        : h.button
            .class("drop-pill is-active")
            .attr("type", "button")
            .on("click", Msg.ImportLeaf())
            .children("Try another file"),
      isYvOAuth
        ? h.button
            .class("drop-pill")
            .attr("type", "button")
            .on("click", Msg.ImportLeaf())
            .children("Choose file…")
        : null,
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
  const maxPreviewLines = 24;
  const previewText =
    previewLines.length > maxPreviewLines
      ? `${previewLines.slice(0, maxPreviewLines).join("\n")}\n… (${previewLines.length - maxPreviewLines} more lines)`
      : p.leafSource;

  return h.div.class("import-bar").children(
    h.div.class("import-bar-head").children(
      h.span.class("import-bar-title").children(
        `${p.filename} `,
        h.span.class("import-fmt-pill").children(p.format),
      ),
      h.span.class("import-bar-meta").children(p.summary),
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
    p.leafSource.trim().length > 0
      ? h.pre.class("import-preview-pre").children(previewText)
      : null,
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
        .attr("title", "Save as a separate .leaf file (toggleable & mergeable anytime)")
        .on("click", Msg.CommitImportLayer())
        .children("Save as .leaf"),
      h.button
        .class("drop-pill")
        .attr("type", "button")
        .attr(
          "title",
          activeTags.length > 0
            ? `Merge into ${PRIMARY_FILE_NAME} tagged ${activeTags.join(" ")}`
            : `Merge into ${PRIMARY_FILE_NAME} without adding a tag`,
        )
        .on("click", Msg.CommitImportMerge())
        .children("Merge into primary"),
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
}

function renderSpaceSwitchVisual(h: Html.H<Msg>, on: boolean) {
  return h.span
    .class("space-switch", on && "is-on")
    .attr("aria-hidden", "true")
    .children(h.span.class("space-switch-thumb"));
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

export function renderSpacesQuickPicker(h: Html.H<Msg>, model: Model) {
  if (model.openPanel !== "spaces") return null;
  const catalog = getCachedLibraryCatalog();
  const enabledLayers = model.layers.filter((l) => l.enabled);
  const effectivePrimary = model.primaryEnabled || enabledLayers.length === 0;
  const isPrimarySolo = effectivePrimary && enabledLayers.length === 0;
  const recentSpaces = quickPickerSpaces(model.layers);
  const allSpacesLabel =
    model.layers.length === 0
      ? "Spaces & Library…"
      : model.layers.length > QUICK_SPACES_LIMIT
        ? `All Spaces (${model.layers.length})…`
        : "All Spaces…";

  return h.div
    .class("popover-card spaces-quick-picker")
    .attr("role", "dialog")
    .attr("aria-label", "Quick spaces picker")
    .children(
      h.div.class("spaces-quick-list").children(
        h.button
          .class("space-row space-row-toggle space-quick-row", effectivePrimary && "is-active")
          .attr("type", "button")
          .attr("role", "switch")
          .attr("aria-checked", effectivePrimary ? "true" : "false")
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
            renderSpaceSwitchVisual(h, effectivePrimary),
          ),
        ...recentSpaces.map((layer) => {
          const label = quickSpaceLabel(layer.name, catalog, layer.source, layer.editable);
          return h.button
            .key(layer.id)
            .class("space-row space-row-toggle space-quick-row", layer.enabled && "is-active")
            .attr("type", "button")
            .attr("role", "switch")
            .attr("aria-checked", layer.enabled ? "true" : "false")
            .attr(
              "title",
              layer.enabled ? `Toggle ${label} off (${layer.name})` : `Toggle ${label} on (${layer.name})`,
            )
            .on("click", Msg.ToggleLayer({ id: layer.id }))
            .children(
              h.span.class("space-row-label").children(label),
              renderSpaceSwitchVisual(h, layer.enabled),
            );
        }),
      ),
      h.div.class("spaces-quick-divider"),
      h.button
        .class("space-quick-all-btn")
        .attr("type", "button")
        .on("click", Msg.OpenNewSpace())
        .children(
          icon(h, I.plus, 12),
          h.span.class("space-row-label").children("New .leaf space…"),
        ),
      h.button
        .class("space-quick-all-btn")
        .attr("type", "button")
        .on("click", Msg.OpenSpacesSheet({ tab: model.layers.length === 0 ? "library" : "spaces" }))
        .children(
          icon(h, I.book, 12),
          h.span.class("space-row-label").children(allSpacesLabel),
          icon(h, I.chevRight, 11),
        ),
    );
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
      ? catalog.packs.filter((p) => {
          if (categoryFilter !== "all" && p.category !== categoryFilter) return false;
          if (!q) return true;
          return (
            p.shortTitle.toLowerCase().includes(q) ||
            p.title.toLowerCase().includes(q) ||
            p.author.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q) ||
            p.by.toLowerCase().includes(q)
          );
        })
      : [];

  const libraryTabPacks = model.spacesTab === "library" ? filterCatalogPacks(model.libraryCategory) : [];
  const crossSearchLibraryPacks = model.spacesTab === "spaces" && q ? filterCatalogPacks("all") : [];

  return h.div
    .class("popover-card spaces-sheet")
    .attr("role", "dialog")
    .attr("aria-label", "Spaces")
    .children(
      // Sheet header: Spaces | Library segmented toggle + New Space + Import + Close
      h.div.class("spaces-sheet-head").children(
        h.div.class("seg-control spaces-seg").attr("role", "tablist").attr("aria-label", "Spaces sections").children(
          h.button
            .class("seg-opt", model.spacesTab === "spaces" && "is-active")
            .attr("type", "button")
            .attr("role", "tab")
            .attr("aria-selected", model.spacesTab === "spaces" ? "true" : "false")
            .on("click", Msg.SetSpacesTab({ tab: "spaces" }))
            .children("Spaces"),
          h.button
            .class("seg-opt", model.spacesTab === "library" && "is-active")
            .attr("type", "button")
            .attr("role", "tab")
            .attr("aria-selected", model.spacesTab === "library" ? "true" : "false")
            .on("click", Msg.SetSpacesTab({ tab: "library" }))
            .children("Library"),
        ),
        h.div.class("spaces-head-actions").children(
          h.button
            .class("spaces-new-btn", model.newSpaceOpen && "is-active")
            .attr("type", "button")
            .attr("title", "Create a new .leaf space")
            .on("click", model.newSpaceOpen ? Msg.CloseNewSpace() : Msg.OpenNewSpace())
            .children(icon(h, I.plus, 12), "New"),
          h.button
            .class("nav-ico-btn controls-close-btn", model.followSpaceOpen && "is-active")
            .attr("type", "button")
            .attr("aria-label", "Follow live .leaf URL")
            .attr("title", "Follow a Live Space or .leaf HTTPS URL")
            .on("click", model.followSpaceOpen ? Msg.CloseFollowSpace() : Msg.OpenFollowSpace())
            .children(icon(h, I.link, 14)),
          h.button
            .class("nav-ico-btn controls-close-btn")
            .attr("type", "button")
            .attr("aria-label", "Import .leaf file")
            .attr("title", "Import a .leaf, Markdown, HTML, CSV, JSON, Logos, or YouVersion file")
            .on("click", Msg.ImportLeaf())
            .children(icon(h, I.upload, 14)),
          h.button
            .class("nav-ico-btn controls-close-btn")
            .attr("type", "button")
            .attr("aria-label", "Close spaces")
            .on("click", Msg.ClosePanels())
            .children(icon(h, I.close, 15)),
        ),
      ),

      // Single unified search bar filtering both loaded spaces & open library
      h.div.class("spaces-search-wrap").children(
        h.span.class("spaces-search-ico").attr("aria-hidden", "true").children(icon(h, I.search, 13)),
        h.input
          .class("library-search-input spaces-search-input")
          .attr("type", "search")
          .attr("aria-label", "Search spaces and open .leaf library")
          .attr("placeholder", "Search spaces & open library…")
          .value(model.libraryQuery)
          .on("input", ({ value }) => Msg.SetLibraryQuery({ query: value })),
        model.libraryQuery
          ? h.button
              .class("spaces-search-clear")
              .attr("type", "button")
              .attr("aria-label", "Clear search")
              .on("click", Msg.SetLibraryQuery({ query: "" }))
              .children(icon(h, I.close, 12))
          : null,
      ),

      model.libraryError || model.followSpaceError
        ? h.div.class("spaces-error-line").children(model.followSpaceError ?? model.libraryError)
        : null,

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
                      .class("drop-pill is-active spaces-create-submit")
                      .attr("type", "submit")
                      .attr("disabled", model.followSpaceBusy ? "true" : undefined)
                      .children(model.followSpaceBusy ? "…" : "Follow"),
                    h.button
                      .class("space-row-remove")
                      .attr("type", "button")
                      .attr("aria-label", "Cancel follow URL")
                      .on("click", Msg.CloseFollowSpace())
                      .children(icon(h, I.close, 12)),
                  )
              : null,

            // Inline New .leaf Space creator (zero nested modals)
            model.newSpaceOpen
              ? h.form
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
                    h.button
                      .class("drop-pill is-active spaces-create-submit")
                      .attr("type", "submit")
                      .children("Create"),
                    h.button
                      .class("space-row-remove")
                      .attr("type", "button")
                      .attr("aria-label", "Cancel new space")
                      .on("click", Msg.CloseNewSpace())
                      .children(icon(h, I.close, 12)),
                  )
              : null,

            // Pinned personal core (always fixed at top; toggleable ON/OFF alongside other spaces)
            showMyNotes
              ? h.div.class("spaces-pinned-section").children(
                  h.button
                    .class("space-row space-row-primary space-row-toggle", effectivePrimary && "is-active")
                    .attr("type", "button")
                    .attr("role", "switch")
                    .attr("aria-checked", effectivePrimary ? "true" : "false")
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
                      h.span.class("space-row-meta").children("Personal"),
                      renderSpaceSwitchVisual(h, effectivePrimary),
                    ),
                )
              : null,

            // Auto-grouped loaded spaces (My Spaces + Local & Imported + Library categories)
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
                      const isConfirmingDelete = Boolean(
                        entry.editable && model.pendingDeleteSpaceId === entry.id,
                      );
                      const deleteSource = isConfirmingDelete
                        ? (model.layers.find((l) => l.id === entry.id)?.source ?? "")
                        : null;
                      const deleteSummary =
                        deleteSource !== null ? summarizeSpaceDeletion(deleteSource) : null;
                      return [
                        h.div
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
                                  : entry.editable
                                    ? h.span.class("space-row-scope").children(entry.name)
                                    : null,
                              ),
                            entry.feedUrl
                              ? h.button
                                  .class("space-row-export", model.refreshingLayerId === entry.id && "is-spinning")
                                  .attr("type", "button")
                                  .attr("aria-label", `Refresh ${work.title}`)
                                  .attr("title", `Refresh ${work.title}`)
                                  .on("click", Msg.RefreshLiveSpace({ id: entry.id }))
                                  .children(icon(h, I.refresh, 12))
                              : null,
                            entry.feedUrl
                              ? h.button
                                  .class("space-row-export")
                                  .attr("type", "button")
                                  .attr("aria-label", `Duplicate ${work.title} to My Spaces`)
                                  .attr("title", "Duplicate editable copy to My Spaces")
                                  .on("click", Msg.DuplicateLiveSpace({ id: entry.id }))
                                  .children(icon(h, I.copy, 12))
                              : null,
                            entry.editable
                              ? h.button
                                  .class("space-row-export")
                                  .attr("type", "button")
                                  .attr("aria-label", `Download ${entry.name}`)
                                  .attr("title", `Download ${entry.name}`)
                                  .on("click", Msg.ExportLayerLeaf({ id: entry.id }))
                                  .children(icon(h, I.download, 12))
                              : null,
                            h.button
                              .class("space-row-remove")
                              .attr("type", "button")
                              .attr("aria-label", entry.editable ? `Delete ${work.title}` : entry.feedUrl ? `Unfollow ${work.title}` : `Remove ${work.title}`)
                              .attr("title", entry.editable ? `Delete ${work.title}` : entry.feedUrl ? `Unfollow ${work.title}` : `Remove ${work.title}`)
                              .on("click", Msg.RequestRemoveLayer({ id: entry.id }))
                              .children(icon(h, I.close, 12)),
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

                    // Multi-shard work collapsed into ONE grouped work card with toggleable scope chips
                    return [
                      h.div
                        .key(work.key)
                        .class("space-work-card", work.hasActive && "is-active")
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
            model.layers.length === 0 && !q && !model.newSpaceOpen
              ? h.div.class("spaces-empty-gateway").children(
                  h.p.class("spaces-empty-copy").children(
                    "Create your own .leaf spaces, or open commentaries and creeds.",
                  ),
                  h.div.class("spaces-empty-actions").children(
                    h.button
                      .class("drop-pill is-active")
                      .attr("type", "button")
                      .on("click", Msg.OpenNewSpace())
                      .children(icon(h, I.plus, 12), "New space"),
                    h.button
                      .class("drop-pill")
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
              ? h.div.class("library-empty-state").children(`No spaces or library packs match “${model.libraryQuery.trim()}”.`)
              : null,
          )
        : // Library tab (category filter rail + catalog packs)
          h.div.class("spaces-library-panel").children(
            h.div.class("library-controls-head spaces-lib-subhead").children(
              h.div
                .class("library-cat-row")
                .attr("role", "group")
                .attr("aria-label", "Library categories")
                .children(
                  ...LIBRARY_CATEGORIES.map((cat) =>
                    h.button
                      .key(`lcat:${cat.id}`)
                      .class("drop-pill library-cat-pill", model.libraryCategory === cat.id && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLibraryCategory({ category: cat.id }))
                      .children(cat.label),
                  ),
                ),
              h.div.class("library-summary-line").children(
                catalog
                  ? `${catalog.totals.packs} packs · ${catalog.totals.files} .leaf files · ${formatLibraryBytes(catalog.totals.brBytes)} Brotli-11`
                  : "Hosted compressed on R2",
              ),
            ),
            model.libraryLoading
              ? h.div.class("library-empty-state").children("Loading open .leaf library…")
              : libraryTabPacks.length === 0
                ? h.div.class("library-empty-state").children("No matching library packs.")
                : h.div.class("library-pack-list").children(
                    ...libraryTabPacks.map((pack) =>
                      renderLibraryPackRow(h, model, pack, currentBook, layersByName, enabledLayers.length),
                    ),
                  ),
          ),
    );
}

export function renderMergeTab(h: Html.H<Msg>, model: Model, tools: StudyTools | null) {
  if (model.layers.length === 0) {
    return h.div.class("import-bar").children(
      h.div.class("import-error-msg").children("Import or add another .leaf file first to merge files."),
    );
  }

  const allFiles = listAllLeafFiles(PRIMARY_FILE_NAME, model.source, model.layers);
  const cfg = model.mergeConfig ?? defaultLeafMergeConfig(model.layers);
  const srcFile = allFiles.find((f) => f.id === cfg.sourceId) ?? allFiles[1] ?? allFiles[0];
  const srcTag = (tools?.tagFromFilename ?? tagFromFilename)(srcFile.name) ?? "#import";

  const preview = tools
    ? computeLeafMergePreview(PRIMARY_FILE_NAME, model.source, model.layers, cfg, tools)
    : null;
  const previewLines = preview?.ok ? preview.combinedSource.split("\n") : [];
  const maxPreviewLines = 22;
  const previewSnippet =
    previewLines.length > maxPreviewLines
      ? `${previewLines.slice(0, maxPreviewLines).join("\n")}\n… (${previewLines.length - maxPreviewLines} more lines)`
      : (preview?.combinedSource ?? "");

  return h.div.class("import-bar merge-panel").children(
    model.autoImportNotice
      ? h.div.class("merge-auto-banner").children(
          h.div.class("import-bar-head").children(
            h.span.class("import-bar-title").children(
              `Saved as ${model.autoImportNotice.filename} `,
              h.span.class("import-fmt-pill is-ok").children("separate .leaf"),
            ),
            h.span.class("import-bar-meta").children(model.autoImportNotice.summary),
          ),
          h.div.class("import-report-list").children(
            ...model.autoImportNotice.details.map((line, i) =>
              h.div.key(`amd:${i}`).class("import-report-line").children(line),
            ),
            ...model.autoImportNotice.warnings.map((line, i) =>
              h.div.key(`amw:${i}`).class("import-report-line is-warn").children(line),
            ),
          ),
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

    preview
      ? preview.ok
        ? h.div.class("merge-preview-block").children(
            h.div.class("merge-preview-meta").children(
              `Preview -> ${preview.outputName} · ${preview.added} merged · ${preview.skippedDuplicates} duplicates skipped · ${preview.appliedTags.length > 0 ? preview.appliedTags.join(" ") : "no added tags"}`,
            ),
            h.pre.class("import-preview-pre").children(previewSnippet),
          )
        : h.div.class("import-report-line is-warn").children(preview.error ?? "Choose two different .leaf files.")
      : h.div.class("import-report-line").children("Loading Rust WASM merge preview…"),

    h.div.class("import-bar-controls").children(
      h.button
        .class("drop-pill is-active")
        .attr("type", "button")
        .prop("disabled", !preview?.ok)
        .on("click", Msg.ExecuteLeafMerge())
        .children(
          cfg.writeAsNewFile
            ? `Create ${preview?.outputName ?? "merged.leaf"}`
            : `Merge into ${preview?.outputName ?? "target"}`,
        ),
      h.button
        .class("drop-pill")
        .attr("type", "button")
        .on("click", Msg.CloseMergePanel())
        .children(model.autoImportNotice ? "Keep separate" : "Cancel"),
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
