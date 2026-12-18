import { Command } from "effect/ui";
import type { Html } from "effect/ui/html";
import { sanitizeLayerFilename } from "../core/github-sync";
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
  ImportLeafFile,
  ImportWithWasm,
  StartYouVersionOAuth,
} from "../storage";
import { getStudyTools } from "../study-tools-loader";
import type { StudyTools } from "../study-tools-types";
import {
  activeHumanActor,
  type AppHandlerMap,
  I,
  icon,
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
  | "ToggleLayer"
  | "RemoveLayer"
  | "FoldLayerIntoPrimary"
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
      { commitSummary: `Mount layer ${layerName}` },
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
  ToggleLayer: ($, { id }) => {
    const nextLayers = $.model.layers.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l));
    return $.evolve({ layers: nextLayers }).run(persistCmd({ ...$.model, layers: nextLayers }));
  },
  RemoveLayer: ($, { id }) =>
    commitSourceChange($, { layers: $.model.layers.filter((l) => l.id !== id) }),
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
    return commitSourceChange(
      $,
      {
        source: combined,
        presetId: "saved",
        layers: $.model.layers.filter((l) => l.id !== id),
      },
      { commitSummary: `Fold layer ${target.name} into primary file` },
    );
  },
  CopySkillCurl: ($) =>
    $.evolve({ copiedItem: "curl" }).run(CopyToClipboard.make({ text: SKILL_INSTALL_CURL })),
  CopySkillMd: ($) =>
    $.evolve({ copiedItem: "skill" }).run(CopySkillFromUrl.make()),
  SkillMdLoaded: ($, { content }) => $.evolve({ skillMd: content }),
};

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
}

export function renderLayersBar(h: Html.H<Msg>, model: Model) {
  if (model.layers.length === 0) return null;
  return h.div.class("layers-bar").children(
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
