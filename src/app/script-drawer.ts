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
  FormatWithWasm,
  ImportLeafFile,
  ImportWithWasm,
  LoadSkillMd,
  OrderWithWasm,
} from "../storage";
import { humanRefLabel, parseRef, type Translation } from "../core/bible";
import { sanitizeLayerFilename } from "../core/github-sync";
import { demoStudyProvider } from "../demo-provider";
import {
  deleteLinesFromSource,
  extractChapterScript,
  type ParsedDocument,
  parseDocument,
  spliceChapterScript,
  verifyLineInSource,
} from "../core/parser";
import type {
  CompletionItem,
  GuidedDiagnostic,
  ScriptCompleteContext,
  StudyTools,
} from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  type AppHandlerMap,
  appendCommitIfChanged,
  type DerivedWorkspace,
  getCachedScriptTokens,
  getDerivedWorkspace,
  I,
  icon,
  isGitHubConnected,
  type Model,
  Msg,
  nextSyncStatusAfterEdit,
  type OrderModeVal,
  type OverlayLayer,
  persistCmd,
  persistSourceCmds,
  PRIMARY_FILE_NAME,
  renderAcList,
  renderRefLink,
  renderTextWithAtRefs,
  ScriptEditorRef,
  type ScriptTab,
  smartCaretAfterInsert,
} from "./def";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

let cachedGuideKey = "";
let cachedGuideVal: readonly GuidedDiagnostic[] = [];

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
      parts.push(...renderTextWithAtRefs(h, text.slice(last, start), `${keyPrefix}:a:${last}`, "tok-anchor-link"));
    }
    const inner = m[1];
    const parsed = parseRef(inner);
    if (parsed) {
      parts.push(
        h.text("[["),
        renderRefLink(h, `${keyPrefix}:w:${start}`, parsed.canonical, inner, "tok-ref-link"),
        h.text("]]"),
      );
    } else {
      parts.push(h.text(m[0]));
    }
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderTextWithAtRefs(h, text.slice(last), `${keyPrefix}:a:${last}`, "tok-anchor-link"));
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
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === model.currentChapter &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    return model.chapterEditorDraft.text;
  }
  return precomputedSlice ?? extractChapterScript(model.source, model.currentChapter).text;
}

function resolveChapterSliceLineMap(
  model: Model,
  chapterSlice: { readonly lineMap: readonly (number | null)[] } | null,
): readonly (number | null)[] | null {
  if (model.scriptScope !== "chapter") return null;
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === model.currentChapter &&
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

export type ScriptDrawerMsgTag = "VerifyLine" | "DeleteLines" | "ApplyGuideFix" | "ApplyAllGuideFixes" | "SetScriptTab" | "SetScriptScope" | "EditorInput" | "EditorCursorMoved" | "EditorCompleteMove" | "EditorCompleteAccept" | "EditorCompleteClose" | "FormatSource" | "FormattedSource" | "ApplyOrder" | "OrderedSource" | "ExportLeaf" | "ExportMarkdown" | "ExportHtml" | "ExportCsv" | "ExportJson" | "ToggleExportMenu" | "OpenExportMenu" | "CloseExportMenu" | "DismissImportError" | "ExportGitRepo" | "ImportLeaf" | "OpenPasteImport" | "ClosePasteImport" | "PasteImportInput" | "SubmitPasteImport" | "LoadedLeafFile" | "ImportReady" | "SetImportTag" | "CommitImportMerge" | "CommitImportLayer" | "CommitImportReplace" | "CancelImport" | "ToggleLayer" | "RemoveLayer" | "FoldLayerIntoPrimary" | "CopySkillCurl" | "CopySkillMd" | "SkillMdLoaded";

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
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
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
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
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
      return $.run(FormatWithWasm.make({ source: $.model.source }).pipe(Command.map((source) => Msg.FormattedSource({ source }))));
    }
    const nextSource = tools.applyGuideFix($.model.source, fix);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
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
      if ($.model.scriptScope === "chapter") {
        const slice = extractChapterScript(nextSource, $.model.currentChapter);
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
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  SetScriptTab: ($, { tab }) => {
    const step = $.evolve({ scriptTab: tab, copiedItem: null, exportMenuOpen: false });
    return tab === "spec" && $.model.skillMd === null
      ? step.run(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))))
      : step;
  },
  SetScriptScope: ($, { scope }) =>
    $.evolve({
      scriptScope: scope,
      chapterEditorDraft: null,
      editorCompleteOpen: false,
      editorCompleteIndex: 0,
    }),
  EditorInput: ($, { value, cursor }) => {
    const tools = getStudyTools();
    const nextSource =
      $.model.scriptScope === "chapter"
        ? spliceChapterScript($.model.source, $.model.currentChapter, value)
        : value;
    const scriptCtx = buildScriptCompleteContext(
      nextSource,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
    );
    const items = tools ? tools.completeScript(value, cursor, $.model.translation, demoStudyProvider, scriptCtx) : [];
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
    if ($.model.scriptScope === "chapter") {
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: {
          chapter: $.model.currentChapter,
          sourceSnapshot: nextSource,
          text: value,
        },
        editorCursor: cursor,
        editorCompleteOpen: items.length > 0,
        editorCompleteIndex: 0,
        syncEditRev: nextRev,
        ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
      }).run(...persistSourceCmds($.model, nextModel, nextRev));
    }
    return $.evolve({
      source: value,
      presetId: "saved",
      chapterEditorDraft: null,
      editorCursor: cursor,
      editorCompleteOpen: items.length > 0,
      editorCompleteIndex: 0,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, value),
    }).run(...persistSourceCmds($.model, { ...$.model, source: value, presetId: "saved", syncEditRev: nextRev }, nextRev));
  },
  EditorCursorMoved: ($, { cursor }) => $.evolve({ editorCursor: cursor }),
  EditorCompleteMove: ($, { delta }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor($.model),
    );
    const items = tools.completeScript(activeText, $.model.editorCursor, $.model.translation, demoStudyProvider, scriptCtx);
    if (items.length === 0) return $.model;
    return $.evolve({
      editorCompleteIndex: ($.model.editorCompleteIndex + delta + items.length) % items.length,
    });
  },
  EditorCompleteAccept: ($, { index }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const activeText = getActiveEditorText($.model);
    const scriptCtx = buildScriptCompleteContext(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor($.model),
    );
    const items = tools.completeScript(activeText, $.model.editorCursor, $.model.translation, demoStudyProvider, scriptCtx);
    const picked = items[index] ?? items[0];
    if (!picked) return $.evolve({ editorCompleteOpen: false });
    const nextActiveText =
      activeText.slice(0, picked.replaceStart) +
      picked.insertText +
      activeText.slice(picked.replaceEnd);
    const nextCur = smartCaretAfterInsert(picked.replaceStart, picked.insertText);
    const nextSource =
      $.model.scriptScope === "chapter"
        ? spliceChapterScript($.model.source, $.model.currentChapter, nextActiveText)
        : nextActiveText;
    const nextCtx = buildScriptCompleteContext(
      nextSource,
      $.model.layers,
      $.model.translation,
      $.model.currentChapter,
      activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
    );
    const nextItems = tools.completeScript(nextActiveText, nextCur, $.model.translation, demoStudyProvider, nextCtx);
    const keepOpen =
      nextItems.length > 0 &&
      (picked.insertText.endsWith(" ") ||
        picked.insertText.endsWith("#") ||
        picked.insertText.endsWith('"') ||
        picked.insertText.endsWith("["));
    const nextRev = $.model.syncEditRev + 1;
    if ($.model.scriptScope === "chapter") {
      const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: {
          chapter: $.model.currentChapter,
          sourceSnapshot: nextSource,
          text: nextActiveText,
        },
        editorCursor: nextCur,
        editorCompleteOpen: keepOpen,
        editorCompleteIndex: 0,
        syncEditRev: nextRev,
        ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
      }).run(
        ...persistSourceCmds($.model, nextModel, nextRev, [
          HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
          HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
        ]),
      );
    }
    const nextAllModel = { ...$.model, source: nextActiveText, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextActiveText,
      presetId: "saved",
      chapterEditorDraft: null,
      editorCursor: nextCur,
      editorCompleteOpen: keepOpen,
      editorCompleteIndex: 0,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, nextActiveText),
    }).run(
      ...persistSourceCmds($.model, nextAllModel, nextRev, [
        HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
        HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
      ]),
    );
  },
  EditorCompleteClose: ($) => $.evolve({ editorCompleteOpen: false }),
  FormatSource: ($) =>
    $.run(
      FormatWithWasm.make({ source: $.model.source }).pipe(
        Command.map((source) => Msg.FormattedSource({ source })),
      ),
    ),
  FormattedSource: ($, { source: nextSource }) => {
    const nextCommits = appendCommitIfChanged($.model.commits, "Format canonically", nextSource, $.model.layers);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      commits: nextCommits,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  ApplyOrder: ($, { mode }) =>
    $.run(
      OrderWithWasm.make({
        source: $.model.source,
        mode,
        commits: [...$.model.commits],
        openScript: $.model.openPanel === "omni",
      }).pipe(Command.map((res) => Msg.OrderedSource(res))),
    ),
  OrderedSource: ($, { source: nextSource, mode, openScript }) => {
    const nextCommits = appendCommitIfChanged($.model.commits, `Order script: ${mode}`, nextSource, $.model.layers);
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: nextSource, orderMode: mode, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: nextSource,
      presetId: "saved",
      chapterEditorDraft: null,
      orderMode: mode,
      commits: nextCommits,
      openPanel: openScript ? "script" : $.model.openPanel,
      scriptTab: openScript ? "source" : $.model.scriptTab,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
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
      ghStatus: nextSyncStatusAfterEdit($.model, combined),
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
      ghStatus: nextSyncStatusAfterEdit($.model, $.model.source, nextLayers),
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
      ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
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
      ghStatus: nextSyncStatusAfterEdit($.model, $.model.source, nextLayers),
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
      ghStatus: nextSyncStatusAfterEdit($.model, combined, nextLayers),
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
  readonly editorCompletions: readonly CompletionItem[];
}

export function computeScriptDrawerState(
  model: Model,
  ws: DerivedWorkspace,
  todayIso: string,
  tools: StudyTools | null,
): ScriptDrawerState {
  const { primaryDoc, allTags, allPlans, errorCount } = ws;
    const isScriptSourceOpen = model.openPanel === "script" && model.scriptTab === "source";
    const chapterSlice =
      isScriptSourceOpen && model.scriptScope === "chapter"
        ? extractChapterScript(model.source, model.currentChapter)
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
    const editorCompletions =
      isScriptSourceOpen && model.editorCompleteOpen && tools
        ? tools.completeScript(activeEditorText, model.editorCursor, model.translation, demoStudyProvider, {
            currentChapter: model.currentChapter,
            tags: allTags,
            plans: allPlans,
            activeActor: meActor,
          })
        : [];
  return {
    isScriptSourceOpen,
    activeEditorText,
    chapterLineMap,
    activeFullLine,
    primaryGuided,
    suggestionCount,
    editorCompletions,
  };
}

export function renderScriptDrawer(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
  tools: StudyTools | null,
  state: ScriptDrawerState,
  renderHistoryTab: () => View.Content<Msg>,
) {
  if (model.openPanel !== "script") return null;
  const { doc, allTags } = ws;
  const { activeEditorText, chapterLineMap, activeFullLine, primaryGuided, editorCompletions } = state;
  return (
      model.openPanel === "script"
        ? h.aside.class("script-drawer").children(
            h.div.class("script-head").children(
              h.div.class("script-head-top").children(
                h.div.class("script-tabs").children(
                  ...(
                    [
                      ["source", "Script", null],
                      [
                        "history",
                        "History",
                        isGitHubConnected(model) && model.ghRemoteCommits.length > 0
                          ? model.ghRemoteCommits.length
                          : model.commits.length,
                      ],
                      ["ir", "JSON", null],
                      ["spec", "Skill", null],
                    ] as ReadonlyArray<[ScriptTab, string, number | null]>
                  ).map(([tab, label, count]) =>
                    h.button
                      .key(tab)
                      .class("tab-btn", model.scriptTab === tab && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetScriptTab({ tab }))
                      .children(
                        label,
                        count !== null ? h.span.class("tab-count").children(String(count)) : null,
                      ),
                  ),
                  h.a
                    .class("tab-btn")
                    .attr("href", "/graph")
                    .attr("style", "text-decoration:none")
                    .attr("title", "Open optional Graph View (cross-references & version history)")
                    .children("Graph", icon(h, I.arrowUpRight, 12)),
                ),
                h.div.class("script-head-actions").children(
                  h.button
                    .class("script-head-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Import study file")
                    .attr("title", "Import .leaf, route.bible, Obsidian/MD, HTML, Olive Tree/Readwise CSV, YouVersion, Logos, TSK, or JSON (or press ⌘V to paste)")
                    .on("click", Msg.ImportLeaf())
                    .children(icon(h, I.upload, 14), h.span.class("script-head-lbl").children("Import")),
                  h.div.class("export-menu-wrap").children(
                    h.button
                      .class("script-head-btn", model.exportMenuOpen && "is-active")
                      .attr("type", "button")
                      .attr("aria-haspopup", "menu")
                      .attr("aria-expanded", model.exportMenuOpen ? "true" : "false")
                      .attr("aria-label", "Export study file")
                      .attr("title", "Choose export format")
                      .on("click", Msg.ToggleExportMenu())
                      .children(
                        icon(h, I.download, 14),
                        h.span.class("script-head-lbl").children("Export"),
                        h.span.class("script-head-caret").children(icon(h, I.caret, 10)),
                      ),
                    model.exportMenuOpen
                      ? h.div
                          .class("export-menu-backdrop")
                          .on("click", Msg.CloseExportMenu())
                      : null,
                    model.exportMenuOpen
                      ? h.div.class("export-menu").attr("role", "menu").children(
                          h.div.class("export-menu-head").children("Share & export"),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.OpenShareModal({}))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Share read-only link"),
                                h.span.class("export-menu-ext").children("/s#"),
                              ),
                              h.span.class("export-menu-desc").children("Full file or query slice · pretty & raw toggle"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportLeaf())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Interleaf study"),
                                h.span.class("export-menu-ext").children(".leaf"),
                              ),
                              h.span.class("export-menu-desc").children("Canonical plain-text archive (lossless)"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportHtml())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Printable HTML"),
                                h.span.class("export-menu-ext").children(".html"),
                              ),
                              h.span.class("export-menu-desc").children("Self-contained book layout (prints to paper or PDF)"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportMarkdown({ wikilinks: false }))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Markdown"),
                                h.span.class("export-menu-ext").children(".md"),
                              ),
                              h.span.class("export-menu-desc").children("Clean notes, highlights & cross-references"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportMarkdown({ wikilinks: true }))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Obsidian Markdown"),
                                h.span.class("export-menu-ext").children("[[md]]"),
                              ),
                              h.span.class("export-menu-desc").children("With [[wikilinks]] & YAML frontmatter"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportCsv())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Spreadsheet CSV"),
                                h.span.class("export-menu-ext").children(".csv"),
                              ),
                              h.span.class("export-menu-desc").children("For Excel, Numbers, Google Sheets & Anki"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportJson())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Structured JSON"),
                                h.span.class("export-menu-ext").children(".json"),
                              ),
                              h.span.class("export-menu-desc").children("Parsed document IR for scripts & agents"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportGitRepo())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Git repository"),
                                h.span.class("export-menu-ext").children(".bundle"),
                              ),
                              h.span.class("export-menu-desc").children("Full offline commit history (git clone)"),
                            ),
                        )
                      : null,
                  ),
                  h.button
                    .class("nav-ico-btn script-close-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Close script drawer")
                    .on("click", Msg.ClosePanels())
                    .children(icon(h, I.close, 16)),
                ),
              ),
              model.scriptTab === "source"
                ? h.div.class("script-actions").children(
                    h.div.class("scope-seg").attr("role", "group").attr("aria-label", "Script scope").children(
                      h.button
                        .class("scope-seg-btn", model.scriptScope === "chapter" && "is-active")
                        .attr("type", "button")
                        .attr("title", `Show only ${humanRefLabel(model.currentChapter)} blocks`)
                        .on("click", Msg.SetScriptScope({ scope: "chapter" }))
                        .children(humanRefLabel(model.currentChapter)),
                      h.button
                        .class("scope-seg-btn", model.scriptScope === "all" && "is-active")
                        .attr("type", "button")
                        .attr("title", "Show the entire .leaf file (header, all chapters, chains & rules)")
                        .on("click", Msg.SetScriptScope({ scope: "all" }))
                        .children("All"),
                    ),
                    h.select
                      .class("order-select")
                      .attr("aria-label", "Order .leaf blocks")
                      .attr("title", "Order .leaf passage blocks")
                      .value(model.orderMode)
                      .on("change", ({ value }) => Msg.ApplyOrder({ mode: value as OrderModeVal }))
                      .children(
                        h.option.attr("value", "canonical").children("Canonical"),
                        h.option.attr("value", "chronological").children("Chronological"),
                        h.option.attr("value", "recent").children("Recent"),
                        h.option.attr("value", "date-added").children("Date added"),
                        h.option.attr("value", "date-modified").children("Date modified"),
                      ),
                    h.button
                      .class("ico-pill script-fmt-btn")
                      .attr("type", "button")
                      .attr("aria-label", "Format study script")
                      .attr("title", "Format .leaf script canonically")
                      .on("click", Msg.FormatSource())
                      .children(icon(h, I.sparkles, 14)),
                  )
                : null,
            ),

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
                  const fileTag = tools ? tools.tagFromFilename(p.filename) : fallbackNormalizeTag(p.filename.replace(/\.[^.]+$/, ""));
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

            model.layers.length > 0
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

            model.scriptTab === "source"
              ? (() => {
                  const fullGuideLines = new Set(
                    primaryGuided.filter((g) => g.tone === "suggestion").map((g) => g.line),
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
                  const tokenLines = getCachedScriptTokens(activeEditorText, tools);
                  const visibleGuided = (
                    origToSliceLine !== null
                      ? primaryGuided.filter((g) => origToSliceLine.has(g.line))
                      : primaryGuided
                  ).filter(
                    (g) => !(editorCompletions.length > 0 && g.tone === "typing" && g.line === activeFullLine),
                  );
                  const otherCount =
                    origToSliceLine !== null
                      ? primaryGuided.filter((g) => !origToSliceLine.has(g.line)).length
                      : 0;
                  const fixableCount = visibleGuided.filter(
                    (g) => g.tone !== "typing" && g.fixes.length > 0,
                  ).length;

                  return h.div.class("script-body").children(
                    h.div.class("code-editor-wrap").children(
                      h.div.class("code-scroll").children(
                        h.div.class("code-stage").children(
                          h.pre
                            .class("code-hl-layer")
                            .children(
                              ...tokenLines.flatMap((lineToks, li) => {
                                const lineNum = li + 1;
                                const row = h.span
                                  .key(`ln:${li}`)
                                  .class("code-line", guideLines.has(lineNum) && "has-guide")
                                  .children(
                                    ...(lineToks.length > 0
                                      ? lineToks.map((tok, ti) => {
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
                                      : [h.text("")]),
                                  );
                                return li < tokenLines.length - 1 ? [row, h.text("\n")] : [row, h.text("\n")];
                              }),
                            ),
                          h.textarea
                            .ref(ScriptEditorRef)
                            .class("code-raw-layer")
                            .attr("spellcheck", "false")
                            .attr("autocomplete", "off")
                            .attr("autocapitalize", "off")
                            .attr(
                              "placeholder",
                              model.scriptScope === "chapter"
                                ? `No annotations in ${humanRefLabel(model.currentChapter)} yet — type @${model.currentChapter}.1 or switch to All`
                                : undefined,
                            )
                            .value(activeEditorText)
                            .on("input", ({ value, selectionStart }) =>
                              Msg.EditorInput({ value, cursor: selectionStart ?? value.length }),
                            )
                            .on("selectionchange", ({ selectionStart }) =>
                              selectionStart !== null ? Msg.EditorCursorMoved({ cursor: selectionStart }) : undefined,
                            )
                            .on(
                              "keydown",
                              ({ key, composing }) => {
                                if (composing) return undefined;
                                if (editorCompletions.length > 0) {
                                  if (key === "ArrowDown") return Msg.EditorCompleteMove({ delta: 1 });
                                  if (key === "ArrowUp") return Msg.EditorCompleteMove({ delta: -1 });
                                  if (key === "Tab" || key === "Enter") {
                                    return Msg.EditorCompleteAccept({ index: model.editorCompleteIndex });
                                  }
                                  if (key === "Escape") return Msg.EditorCompleteClose();
                                }
                                return undefined;
                              },
                              { preventDefault: true },
                            ),
                        ),
                      ),
                      renderAcList(
                        h,
                        editorCompletions,
                        model.editorCompleteIndex,
                        (i) => Msg.EditorCompleteAccept({ index: i }),
                        "ac-bottom",
                      ),
                    ),
                    visibleGuided.length > 0 || otherCount > 0
                      ? h.div.class("guide-tray").children(
                          h.div.class("guide-tray-head").children(
                            h.span.class("guide-tray-title").children(
                              icon(h, I.info, 13),
                              visibleGuided.every((g) => g.tone === "typing") && otherCount === 0
                                ? "Writing guide"
                                : "Syntax suggestions",
                            ),
                            fixableCount >= 2
                              ? h.button
                                  .class("guide-fix-btn is-all")
                                  .attr("type", "button")
                                  .on("click", Msg.ApplyAllGuideFixes())
                                  .children(icon(h, I.sparkles, 12), `Fix all (${fixableCount})`)
                              : null,
                          ),
                          ...visibleGuided.map((g: GuidedDiagnostic, i) => {
                            const displayLine = origToSliceLine?.get(g.line) ?? g.line;
                            const preview = g.fixes[0]?.preview ?? g.example;
                            return h.div
                              .key(`gd:${i}:${g.line}:${g.code}`)
                              .class(
                                "guide-item",
                                g.tone === "typing" && "is-typing",
                                g.tone === "style" && "is-style",
                              )
                              .children(
                                h.div.class("guide-item-main").children(
                                  h.div.class("guide-item-top").children(
                                    h.span
                                      .class("guide-line-pill")
                                      .attr("title", `Line ${displayLine} (${g.code})`)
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
                        )
                      : null,
                  );
                })()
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
          )
        : null
  );
}
