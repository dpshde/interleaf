import { Command } from "effect/ui";
import type { Html } from "effect/ui/html";
import { sanitizeLayerFilename } from "../core/github-sync";
import {
  bookDisplayName,
  formatCompactLicense,
  formatLibraryBytes,
  formatLibraryCounts,
  FULL_PACK_BOOK_CODE,
  fullWorkOptionLabel,
  getCachedLibraryCatalog,
  LIBRARY_CATEGORIES,
  orderedPackBookCodes,
  pickDefaultBookForPack,
  resolveLibraryUrl,
  resolvePackSelection,
} from "../core/leaf-library";
import {
  computeLeafMergePreview,
  defaultLeafMergeConfig,
  executeLeafMerge,
  listAllLeafFiles,
  PRIMARY_LEAF_ID,
} from "../core/leaf-merge";
import { parseDocument } from "../core/parser";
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
  ImportLeafFile,
  ImportWithWasm,
  LoadLibraryCatalog,
  LoadStudyTools,
  StartYouVersionOAuth,
} from "../storage";
import { getStudyTools } from "../study-tools-loader";
import type { StudyTools } from "../study-tools-types";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  findFirstChapterInSource,
  I,
  icon,
  initialStreamFor,
  loadBooksForChapters,
  type Model,
  Msg,
  persistCmd,
  PRIMARY_FILE_NAME,
  renderTextWithAtRefs,
} from "./def";
import { commitSourceChange } from "./script-scope";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

const CLEAR_IMPORT_STATE = {
  pendingImport: null,
  importError: null,
  pasteImportOpen: false,
  pasteImportDraft: "",
  libraryOpen: false,
  libraryDownloadingId: null,
  exportMenuOpen: false,
} as const;

export type ScriptImportExportMsgTag =
  | "ExportLeaf"
  | "ExportMarkdown"
  | "ExportHtml"
  | "ExportCsv"
  | "ExportJson"
  | "ToggleExportMenu"
  | "OpenExportMenu"
  | "CloseExportMenu"
  | "DismissImportError"
  | "ExportGitRepo"
  | "ImportLeaf"
  | "OpenPasteImport"
  | "ClosePasteImport"
  | "PasteImportInput"
  | "SubmitPasteImport"
  | "OpenLibraryImport"
  | "CloseLibraryImport"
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

export const scriptImportExportHandlers: AppHandlerMap<ScriptImportExportMsgTag> = {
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
  ExportGitRepo: ($) =>
    $.evolve({ exportMenuOpen: false }).run(
      ExportGitBundle.make({
        filename: "interleaf-study.bundle",
        authorName: activeHumanActor($.model),
        commits: [...$.model.commits],
        currentSource: $.model.source,
        currentLayers: [...$.model.layers],
      }),
    ),
  ImportLeaf: ($) =>
    $.evolve({ exportMenuOpen: false, pasteImportOpen: false }).run(
      ImportLeafFile.make().pipe(Command.map((file) => Msg.LoadedLeafFile({ file }))),
    ),
  ImportYouVersion: ($) =>
    $.evolve({
      openPanel: "script",
      scriptTab: "source",
      exportMenuOpen: false,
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
      exportMenuOpen: false,
      importError: null,
    });
  },
  ClosePasteImport: ($) => $.evolve({ pasteImportOpen: false, pasteImportDraft: "" }),
  PasteImportInput: ($, { value }) => $.evolve({ pasteImportDraft: value }),
  OpenLibraryImport: ($) => {
    const hasCatalog = Boolean(getCachedLibraryCatalog());
    const next = $.evolve({
      openPanel: "script",
      scriptTab: "source",
      libraryOpen: true,
      libraryLoading: !hasCatalog,
      libraryReady: hasCatalog,
      libraryError: null,
      pasteImportOpen: false,
      importError: null,
      exportMenuOpen: false,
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
      libraryOpen: false,
      libraryDownloadingId: null,
    }),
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
    const nextLayers = [...otherLayers, { id: layerId, name: layerName, source: normalized, enabled: true }];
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
      ImportWithWasm.make({ filename: file.filename, content: file.content }).pipe(
        Command.map((pending) => Msg.ImportReady({ pending })),
      ),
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
      ...$.model.layers.filter((l) => sanitizeLayerFilename(l.name) !== layerName),
      { id: `layer:${layerName}`, name: layerName, source: applyImportTags(p), enabled: true },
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
        rawWindowStart: 0,
        ...(closePanel ? { openPanel: "none" as const, libraryOpen: false } : {}),
      };
      return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
    }
    const target = $.model.layers.find((l) => l.id === id);
    if (!target) return $.model;
    const nextLayers = $.model.layers.map((l) => ({ ...l, enabled: l.id === id }));
    const currentBook = $.model.currentChapter.split(".")[0]?.toUpperCase() || "";
    const jumpChap = findFirstChapterInSource(target.source, currentBook);
    const nextChapters = jumpChap ? initialStreamFor(jumpChap) : $.model.visibleChapters;
    const patch = {
      primaryEnabled: false,
      layers: nextLayers,
      rawWindowStart: 0,
      ...(jumpChap ? { currentChapter: jumpChap, visibleChapters: nextChapters } : {}),
      ...(closePanel ? { openPanel: "none" as const, libraryOpen: false, viewMode: "reader" as const } : {}),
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
      return $.evolve({ primaryEnabled: false, rawWindowStart: 0 });
    }
    return $.evolve({ primaryEnabled: true, rawWindowStart: 0 });
  },
  ToggleLayer: ($, { id, closePanel }) => {
    const nextLayers = $.model.layers.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l));
    const anyLayerOn = nextLayers.some((l) => l.enabled);
    const nextPrimaryEnabled = $.model.primaryEnabled || !anyLayerOn;
    const patch = {
      layers: nextLayers,
      primaryEnabled: nextPrimaryEnabled,
      rawWindowStart: 0,
      ...(closePanel ? { openPanel: "none" as const, libraryOpen: false, viewMode: "reader" as const } : {}),
    };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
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

export function renderLibraryImportBar(h: Html.H<Msg>, model: Model) {
  if (!model.libraryOpen) return null;
  const catalog = getCachedLibraryCatalog();
  const currentBook = model.currentChapter.split(".")[0]?.toUpperCase() || "ROM";
  const q = model.libraryQuery.trim().toLowerCase();
  const layersByName = new Map(model.layers.map((l) => [sanitizeLayerFilename(l.name), l]));
  const enabledLayerCount = model.layers.filter((l) => l.enabled).length;

  const filteredPacks = catalog
    ? catalog.packs.filter((p) => {
        if (model.libraryCategory !== "all" && p.category !== model.libraryCategory) return false;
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

  return h.div.class("import-bar library-import-bar").children(
    h.div.class("library-controls-head").children(
      h.input
        .class("library-search-input")
        .attr("type", "search")
        .attr("aria-label", "Filter open .leaf library packs")
        .attr("placeholder", "Filter commentaries, creeds, Church Fathers…")
        .value(model.libraryQuery)
        .on("input", ({ value }) => Msg.SetLibraryQuery({ query: value })),
      h.div.class("library-cat-row").attr("role", "group").attr("aria-label", "Library categories").children(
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
      model.libraryError
        ? h.div.class("import-report-line is-warn").children(model.libraryError)
        : null,
    ),
    model.libraryLoading
      ? h.div.class("library-empty-state").children("Loading open .leaf library…")
      : filteredPacks.length === 0
        ? h.div.class("library-empty-state").children("No matching library packs.")
        : h.div.class("library-pack-list").children(
            ...filteredPacks.map((pack) => {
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
              const isInOverlay = Boolean(existing && existing.enabled && !isViewingSolo);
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
                      .class("drop-pill library-overlay-btn", isInOverlay && "is-active")
                      .attr("type", "button")
                      .attr("disabled", isBusy ? "true" : undefined)
                      .attr(
                        "title",
                        isInOverlay
                          ? `Remove ${sel.label} from ephemeral overlay`
                          : `Overlay ${sel.label} alongside current view without modifying study.leaf`,
                      )
                      .on(
                        "click",
                        existing
                          ? Msg.ToggleLayer({ id: existing.id, closePanel: !existing.enabled })
                          : Msg.DownloadLibraryPack({
                              packId: pack.id,
                              relPath: sel.path,
                              filename: sel.filename,
                              label: sel.label,
                              mode: "overlay",
                            }),
                      )
                      .children(isInOverlay ? "Overlaid" : "Overlay"),
                    h.button
                      .class("drop-pill library-mount-btn", !isViewingSolo && "is-active")
                      .attr("type", "button")
                      .attr("disabled", isBusy ? "true" : undefined)
                      .attr(
                        "title",
                        `Open ${sel.label} as its own page view (personal notes off)`,
                      )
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
            }),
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
  const formatTag = p.format !== "leaf" ? (tools?.normalizeTag ?? fallbackNormalizeTag)(p.format) : null;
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

export function renderLeafSwitcherBar(
  h: Html.H<Msg>,
  model: Model,
  opts: { readonly inRaw: boolean },
) {
  if (model.layers.length === 0) return null;
  const enabledLayers = model.layers.filter((l) => l.enabled);
  const effectivePrimary = model.primaryEnabled || enabledLayers.length === 0;
  const activeCount = (effectivePrimary ? 1 : 0) + enabledLayers.length;
  const isPrimarySolo = enabledLayers.length === 0;
  if (!opts.inRaw && isPrimarySolo) return null;
  const isCrowded = model.layers.length >= 4;

  return h.div
    .class("leaf-switcher-bar", opts.inRaw && "is-raw", isCrowded && "is-crowded")
    .attr("role", "region")
    .attr("aria-label", "Active .leaf files")
    .children(
      h.div
        .class("leaf-toggle-chips", isCrowded && "is-scroll-rail")
        .attr("role", "group")
        .attr("aria-label", "Toggle .leaf files in view")
        .children(
          h.button
            .key("ltog:__primary__")
            .class("leaf-toggle-chip", effectivePrimary && "is-on")
            .attr("type", "button")
            .attr("aria-pressed", effectivePrimary ? "true" : "false")
            .attr(
              "title",
              isPrimarySolo
                ? "Your personal study.leaf (active)"
                : effectivePrimary
                  ? "Click to hide study.leaf · double-click to view solo"
                  : "Click to include study.leaf · double-click to view solo",
            )
            .on("click", Msg.TogglePrimaryOverlay())
            .on("dblclick", Msg.ViewLeafSolo({ id: PRIMARY_LEAF_ID }))
            .children(
              effectivePrimary ? icon(h, I.check, 11) : null,
              h.span.class("leaf-toggle-chip-label").children("My notes"),
            ),
          ...model.layers.map((layer) =>
            h.button
              .key(`ltog:${layer.id}`)
              .class("leaf-toggle-chip", layer.enabled && "is-on")
              .attr("type", "button")
              .attr("aria-pressed", layer.enabled ? "true" : "false")
              .attr(
                "title",
                layer.enabled
                  ? `Click to turn off ${layer.name} · double-click to view solo`
                  : `Click to include ${layer.name} · double-click to view solo`,
              )
              .on("click", Msg.ToggleLayer({ id: layer.id }))
              .on("dblclick", Msg.ViewLeafSolo({ id: layer.id }))
              .children(
                layer.enabled ? icon(h, I.check, 11) : null,
                h.span.class("leaf-toggle-chip-label is-mono").children(layer.name),
              ),
          ),
        ),
      opts.inRaw && !isPrimarySolo
        ? h.div.class("leaf-switcher-right").children(
            h.span
              .class("leaf-switcher-status")
              .children(activeCount > 1 ? `Merged (${activeCount}) · read-only` : "Read-only"),
            h.button
              .class("leaf-edit-primary-btn")
              .attr("type", "button")
              .attr("title", "Switch to study.leaf solo so you can edit directly")
              .on("click", Msg.ViewLeafSolo({ id: PRIMARY_LEAF_ID }))
              .children("Edit study.leaf"),
          )
        : !opts.inRaw
          ? h.div.class("leaf-switcher-right").children(
              activeCount > 1
                ? h.span.class("leaf-switcher-status").children(`Merged (${activeCount})`)
                : null,
              h.button
                .class("leaf-dismiss-btn")
                .attr("type", "button")
                .attr("aria-label", "Close external views and return to My notes")
                .attr("title", "Close external views and return to personal study.leaf")
                .on("click", Msg.ViewLeafSolo({ id: PRIMARY_LEAF_ID }))
                .children(icon(h, I.close, 12)),
            )
          : null,
    );
}

export function renderLayersBar(h: Html.H<Msg>, model: Model) {
  if (model.layers.length === 0) return null;
  const enabledLayers = model.layers.filter((l) => l.enabled);
  const effectivePrimary = model.primaryEnabled || enabledLayers.length === 0;
  const isPrimarySolo = effectivePrimary && enabledLayers.length === 0;

  return h.div.class("leaf-files-bar").children(
    h.div.class("leaf-files-head").children(
      h.span.class("layers-label").children(`.leaf views (${model.layers.length + 1})`),
      h.button
        .class("slip-inline-btn")
        .attr("type", "button")
        .attr("title", "Permanently merge one .leaf file into another")
        .on("click", Msg.OpenMergeLeafPanel({}))
        .children(icon(h, I.gitMerge, 12), "Merge…"),
    ),
    h.div.class("leaf-files-list").children(
      h.div.class("leaf-file-row is-primary", effectivePrimary && "is-active").children(
        h.button
          .class("leaf-file-toggle")
          .attr("type", "button")
          .attr("title", "View your personal study.leaf solo")
          .on("click", Msg.ViewLeafSolo({ id: PRIMARY_LEAF_ID }))
          .children(
            h.span.class("leaf-file-name").children(PRIMARY_FILE_NAME),
            h.span.class("leaf-file-sub").children("My notes"),
          ),
        h.span.class("leaf-file-actions").children(
          isPrimarySolo
            ? h.span.class("leaf-file-badge is-viewing").children("Viewing")
            : h.button
                .class("leaf-overlay-pill", effectivePrimary && "is-on")
                .attr("type", "button")
                .attr(
                  "title",
                  effectivePrimary
                    ? "Hide personal notes from this view"
                    : "Overlay personal notes ephemerally alongside this view",
                )
                .on("click", Msg.TogglePrimaryOverlay())
                .children(effectivePrimary ? "Overlaid" : "Overlay"),
        ),
      ),
      ...model.layers.map((layer) => {
        const isLayerSolo = !effectivePrimary && layer.enabled && enabledLayers.length === 1;
        return h.div.key(layer.id).class("leaf-file-row", layer.enabled && "is-active").children(
          h.button
            .class("leaf-file-toggle")
            .attr("type", "button")
            .attr("title", `View ${layer.name} solo (turns off personal notes)`)
            .on("click", Msg.ViewLeafSolo({ id: layer.id }))
            .children(h.span.class("leaf-file-name").children(layer.name)),
          h.span.class("leaf-file-actions").children(
            isLayerSolo
              ? h.span.class("leaf-file-badge is-viewing").children("Viewing")
              : h.button
                  .class("leaf-overlay-pill", layer.enabled && "is-on")
                  .attr("type", "button")
                  .attr(
                    "title",
                    layer.enabled
                      ? `Remove ${layer.name} from ephemeral overlay`
                      : `Overlay ${layer.name} ephemerally alongside current view`,
                  )
                  .on("click", Msg.ToggleLayer({ id: layer.id }))
                  .children(layer.enabled ? "Overlaid" : "Overlay"),
            h.button
              .class("layer-act")
              .attr("type", "button")
              .attr("aria-label", `Download ${layer.name}`)
              .attr("title", `Download ${layer.name}`)
              .on("click", Msg.ExportLayerLeaf({ id: layer.id }))
              .children(icon(h, I.download, 12)),
            h.button
              .class("layer-act")
              .attr("type", "button")
              .attr("aria-label", `Remove ${layer.name}`)
              .attr("title", `Remove ${layer.name}`)
              .on("click", Msg.RemoveLayer({ id: layer.id }))
              .children(icon(h, I.close, 11)),
          ),
        );
      }),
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
  const srcTag =
    (tools?.tagFromFilename ?? ((n: string) => fallbackNormalizeTag(n.replace(/\.[^.]+$/, ""))))(
      srcFile.name,
    ) ?? "#import";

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
