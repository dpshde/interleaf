/**
 * Scripture Label Micro-App (`src/app/nutrition-modal.ts`).
 *
 * Launched via the `⌘K` / `/` Omnibox (or directly from any QL query).
 * Renders a live canonical nutrition label SVG via the lazy-loaded zero-import WASM engine,
 * supports arbitrary Part II QL subset slicing through Interleaf's Rust engine, external
 * `.leaf` drag/drop or file inspection without mutating the active study, `Paper` / `Ink` /
 * `Vermilion` themes, opt-in `Embed .leaf` (default OFF), and SVG / 2× PNG / Copy export.
 */

import { Command, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ClearNutritionLabelCache,
  CopyNutritionSvgCmd,
  DownloadNutritionPngCmd,
  DownloadNutritionSvgCmd,
  FlashNutritionNotice,
  PickNutritionLeafFileCmd,
  RenderNutritionLabel,
} from "../engrave/nutrition-commands";
import {
  SCRIPTURE_LABEL_THEMES,
  SCRIPTURE_LABEL_TITLE,
  type ScriptureLabelTheme,
} from "../engrave/scripture-label-wasm";
import {
  type AppCmd,
  type AppHandlerMap,
  I,
  icon,
  interleafBrandIcon,
  type Model,
  Msg,
} from "./def";

export type NutritionMsgTag =
  | "OpenNutritionLabel"
  | "CloseNutritionLabel"
  | "SetNutritionTheme"
  | "ToggleNutritionEmbed"
  | "SetNutritionTitleOverride"
  | "SetNutritionQuery"
  | "PickNutritionFile"
  | "SetNutritionExternalFile"
  | "ClearNutritionExternalFile"
  | "NutritionDropHover"
  | "NutritionLabelRendered"
  | "DownloadNutritionSvg"
  | "DownloadNutritionPng"
  | "CopyNutritionSvg"
  | "NutritionNoticed"
  | "ClearNutritionNotice";

const THEME_LABELS: Record<ScriptureLabelTheme, string> = {
  paper: "Paper",
  ink: "Ink",
  vermilion: "Vermilion",
};

export function resolveNutritionActiveSource(model: Model): {
  readonly name: string;
  readonly source: string;
  readonly isExternal: boolean;
} {
  if (model.nutritionExternalSource !== null) {
    return {
      name: model.nutritionExternalName || "external.leaf",
      source: model.nutritionExternalSource,
      isExternal: true,
    };
  }
  const soloLayer = !model.primaryEnabled ? model.layers.find((l) => l.enabled) : null;
  if (soloLayer) {
    return {
      name: soloLayer.name,
      source: soloLayer.source,
      isExternal: false,
    };
  }
  return {
    name: "Active study",
    source: model.source,
    isExternal: false,
  };
}

function renderLabelCmd(model: Model, nextSeq: number): AppCmd {
  const active = resolveNutritionActiveSource(model);
  return RenderNutritionLabel.make({
    requestSeq: nextSeq,
    source: active.source,
    titleOverride: model.nutritionTitleOverride,
    query: model.nutritionQuery,
    translation: model.translation,
    theme: model.nutritionTheme,
    embed: model.nutritionEmbed,
  }).pipe(Command.map((res) => Msg.NutritionLabelRendered(res)));
}

function defaultQueryForModel(model: Model, explicitQuery?: string): string {
  if (explicitQuery !== undefined) return explicitQuery.trim();
  if (model.scriptScope === "view" && model.activeViewId) {
    const view = model.savedViews.find((v) => v.id === model.activeViewId);
    if (view) return view.query;
  }
  return "";
}

function triggerNoticeCmd(message: string): AppCmd[] {
  if (!message) return [];
  return [FlashNutritionNotice.make().pipe(Command.map(() => Msg.ClearNutritionNotice()))];
}

export const nutritionHandlers: AppHandlerMap<NutritionMsgTag> = {
  OpenNutritionLabel: ($, { query }) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const initialTheme: ScriptureLabelTheme = $.model.theme === "ink" ? "ink" : "paper";
    const initialQuery = defaultQueryForModel($.model, query);
    const nextModel: Model = {
      ...$.model,
      openPanel: "nutrition",
      engraveOpen: false,
      shareModalOpen: false,
      pillHidden: false,
      chapterPickerBook: null,
      recordingShortcutId: null,
      filterPickerOpen: false,
      filterSearch: "",
      nutritionTheme: initialTheme,
      nutritionEmbed: false,
      nutritionTitleOverride: "",
      nutritionQuery: initialQuery,
      nutritionExternalName: null,
      nutritionExternalSource: null,
      nutritionDropActive: false,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionSvgUrl: null,
      nutritionStats: "",
      nutritionError: null,
      nutritionNotice: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  CloseNutritionLabel: ($) =>
    $.evolve({
      openPanel: $.model.openPanel === "nutrition" ? ("none" as const) : $.model.openPanel,
      nutritionDropActive: false,
      nutritionRendering: false,
      nutritionSvgUrl: null,
      nutritionStats: "",
      nutritionError: null,
      nutritionNotice: null,
    }).run(ClearNutritionLabelCache.make()),

  SetNutritionTheme: ($, { theme }) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionTheme: theme,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  ToggleNutritionEmbed: ($) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionEmbed: !$.model.nutritionEmbed,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  SetNutritionTitleOverride: ($, { value }) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionTitleOverride: value,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  SetNutritionQuery: ($, { value }) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionQuery: value,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  PickNutritionFile: ($) =>
    $.evolve({}).run(
      PickNutritionLeafFileCmd.make().pipe(
        Command.map((picked) =>
          picked
            ? Msg.SetNutritionExternalFile({
                filename: picked.filename,
                content: picked.content,
              })
            : Msg.Noop(),
        ),
      ),
    ),

  SetNutritionExternalFile: ($, { filename, content }) => {
    if (!content.trim() || content.startsWith("\u0000")) {
      return $.evolve({
        nutritionDropActive: false,
        nutritionError: `Could not read .leaf annotations from ${filename}.`,
      });
    }
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionExternalName: filename,
      nutritionExternalSource: content,
      nutritionDropActive: false,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  ClearNutritionExternalFile: ($) => {
    const nextSeq = $.model.nutritionReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      nutritionExternalName: null,
      nutritionExternalSource: null,
      nutritionDropActive: false,
      nutritionReqSeq: nextSeq,
      nutritionRendering: true,
      nutritionError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  NutritionDropHover: ($, { active }) =>
    $.model.nutritionDropActive === active
      ? $.model
      : $.evolve({ nutritionDropActive: active }),

  NutritionLabelRendered: ($, res) => {
    if (res.requestSeq !== $.model.nutritionReqSeq) return $.model;
    return $.evolve({
      nutritionRendering: false,
      nutritionSvgUrl: res.ok ? res.url : $.model.nutritionSvgUrl,
      nutritionStats: res.ok ? res.stats : $.model.nutritionStats,
      nutritionError: res.ok ? null : res.error,
    });
  },

  DownloadNutritionSvg: ($) => {
    if (!$.model.nutritionSvgUrl || $.model.nutritionError || $.model.nutritionRendering) return $.model;
    return $.evolve({}).run(
      DownloadNutritionSvgCmd.make().pipe(
        Command.map((message) => Msg.NutritionNoticed({ message })),
      ),
    );
  },

  DownloadNutritionPng: ($) => {
    if (!$.model.nutritionSvgUrl || $.model.nutritionError || $.model.nutritionRendering) return $.model;
    return $.evolve({}).run(
      DownloadNutritionPngCmd.make().pipe(
        Command.map((message) => Msg.NutritionNoticed({ message })),
      ),
    );
  },

  CopyNutritionSvg: ($) => {
    if (!$.model.nutritionSvgUrl || $.model.nutritionError || $.model.nutritionRendering) return $.model;
    return $.evolve({}).run(
      CopyNutritionSvgCmd.make().pipe(
        Command.map((message) => Msg.NutritionNoticed({ message })),
      ),
    );
  },

  NutritionNoticed: ($, { message }) => {
    if (!message) return $.model;
    return $.evolve({ nutritionNotice: message }).run(...triggerNoticeCmd(message));
  },

  ClearNutritionNotice: ($) => $.evolve({ nutritionNotice: null }),
};

// ---------------------------------------------------------------------------
// Micro-App View (DESIGN.md — icons over text, zero verbose chrome)
// ---------------------------------------------------------------------------

export function renderNutritionModal(
  h: Html.H<Msg>,
  model: Model,
): View.Content<Msg> | null {
  if (model.openPanel !== "nutrition") return null;

  const active = resolveNutritionActiveSource(model);
  const hasPreview = Boolean(model.nutritionSvgUrl);
  const canExport = hasPreview && !model.nutritionError && !model.nutritionRendering;
  const trimmedQuery = model.nutritionQuery.trim();

  return h.div
    .class("engrave-backdrop")
    .on("mousedown", Msg.CloseNutritionLabel())
    .children(
      h.div
        .class("engrave-modal", model.nutritionDropActive && "is-drop-active")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", SCRIPTURE_LABEL_TITLE)
        .on("mousedown", Msg.Noop())
        .children(
          model.nutritionNotice
            ? h.div
                .class("engrave-toast")
                .attr("role", "status")
                .attr("aria-live", "polite")
                .children(icon(h, I.check, 13), model.nutritionNotice)
            : null,

          model.nutritionDropActive
            ? h.div.class("nutrition-drop-veil").attr("aria-hidden", "true").children(
                icon(h, I.upload, 22),
                h.span.children("Drop .leaf file"),
              )
            : null,

          // Header Bar
          h.header.class("engrave-head").children(
            h.div.class("engrave-head-left").children(
              interleafBrandIcon(h, 20, "nutrition"),
              h.h2.class("engrave-title").children(SCRIPTURE_LABEL_TITLE),
            ),
            h.button
              .class("nav-ico-btn")
              .attr("type", "button")
              .attr("aria-label", `Close ${SCRIPTURE_LABEL_TITLE}`)
              .attr("title", "Close (Esc)")
              .on("click", Msg.CloseNutritionLabel())
              .children(icon(h, I.close, 16)),
          ),

          // Body: Left controls + Right live SVG preview
          h.div.class("engrave-body").children(
            h.aside.class("engrave-controls").children(
              // 1. Source (Active study vs external .leaf file)
              h.div.class("engrave-group").children(
                h.div.class("nutrition-source-bar").children(
                  h.span
                    .class("nutrition-source-name")
                    .attr("title", active.name)
                    .children(active.name),
                  active.isExternal
                    ? h.button
                        .class("nutrition-source-btn")
                        .attr("type", "button")
                        .attr("title", "Return to active study")
                        .on("click", Msg.ClearNutritionExternalFile())
                        .children("Active study")
                    : null,
                  h.button
                    .class("nutrition-source-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Open external .leaf file")
                    .attr("title", "Engrave any .leaf file without changing your study")
                    .on("click", Msg.PickNutritionFile())
                    .children(icon(h, I.upload, 12), "Open"),
                ),
              ),

              // 2. QL Subset Filter + Saved Views
              h.div.class("engrave-group").children(
                h.div.class("engrave-field is-stacked").children(
                  h.label
                    .class("engrave-label")
                    .attr("for", "nutrition-ql-input")
                    .children("QL"),
                  h.div.class("nutrition-input-wrap").children(
                    h.input
                      .class("nutrition-input is-mono", model.nutritionQuery.length > 0 && "has-clear")
                      .attr("id", "nutrition-ql-input")
                      .attr("type", "text")
                      .attr("spellcheck", "false")
                      .attr("autocomplete", "off")
                      .attr("placeholder", "#grace, ref in OT, date >= 2025")
                      .value(model.nutritionQuery)
                      .on("input", ({ value }) => Msg.SetNutritionQuery({ value })),
                    model.nutritionQuery.length > 0
                      ? h.button
                          .class("nutrition-input-clear")
                          .attr("type", "button")
                          .attr("aria-label", "Clear QL filter")
                          .attr("title", "Clear QL filter")
                          .on("click", Msg.SetNutritionQuery({ value: "" }))
                          .children(icon(h, I.close, 12))
                      : null,
                  ),
                ),

                model.savedViews.length > 0
                  ? h.div
                      .class("engrave-chips")
                      .attr("role", "group")
                      .attr("aria-label", "Saved views")
                      .children(
                        ...model.savedViews.slice(0, 6).map((v) => {
                          const isSelected =
                            trimmedQuery.toLowerCase() === v.query.trim().toLowerCase();
                          return h.button
                            .key(`nsv:${v.id}`)
                            .class("engrave-chip", isSelected && "is-on")
                            .attr("type", "button")
                            .attr("aria-pressed", isSelected ? "true" : "false")
                            .attr("title", v.query)
                            .on(
                              "click",
                              Msg.SetNutritionQuery({ value: isSelected ? "" : v.query }),
                            )
                            .children(isSelected ? icon(h, I.check, 11) : null, v.name);
                        }),
                      )
                  : null,

                model.nutritionError
                  ? h.div.class("engrave-err").attr("role", "alert").children(model.nutritionError)
                  : null,
              ),

              // 3. Theme + Optional Title + Privacy Embed toggle
              h.div.class("engrave-group").children(
                h.div.class("engrave-field").children(
                  h.span.class("engrave-label").children("Theme"),
                  h.div
                    .class("engrave-seg is-auto-fit")
                    .attr("role", "group")
                    .attr("aria-label", "Label theme")
                    .children(
                      ...SCRIPTURE_LABEL_THEMES.map((t) =>
                        h.button
                          .key(`nt:${t}`)
                          .class("engrave-seg-btn", model.nutritionTheme === t && "is-active")
                          .attr("type", "button")
                          .attr("aria-pressed", model.nutritionTheme === t ? "true" : "false")
                          .on("click", Msg.SetNutritionTheme({ theme: t }))
                          .children(
                            h.span.class(`engrave-swatch is-${t}`),
                            THEME_LABELS[t],
                          ),
                      ),
                    ),
                ),

                h.div.class("engrave-field").children(
                  h.label
                    .class("engrave-label")
                    .attr("for", "nutrition-title-input")
                    .children("Title"),
                  h.input
                    .class("nutrition-input")
                    .attr("id", "nutrition-title-input")
                    .attr("type", "text")
                    .attr("placeholder", "From .leaf header")
                    .value(model.nutritionTitleOverride)
                    .on("input", ({ value }) => Msg.SetNutritionTitleOverride({ value })),
                ),

                h.div.class("engrave-chips").attr("role", "group").attr("aria-label", "Privacy").children(
                  h.button
                    .class("engrave-chip", model.nutritionEmbed && "is-on")
                    .attr("type", "button")
                    .attr("aria-pressed", model.nutritionEmbed ? "true" : "false")
                    .attr(
                      "title",
                      "Embed canonical .leaf inside SVG metadata and PNG iTXt (off by default)",
                    )
                    .on("click", Msg.ToggleNutritionEmbed())
                    .children(model.nutritionEmbed ? icon(h, I.check, 11) : null, "Embed .leaf"),
                ),
              ),

              // 4. Export Toolbar
              h.div.class("engrave-actions").children(
                h.div
                  .class("engrave-action-row")
                  .attr("role", "toolbar")
                  .attr("aria-label", "Export")
                  .children(
                    h.button
                      .class("engrave-btn-primary")
                      .attr("type", "button")
                      .attr("disabled", canExport ? undefined : "true")
                      .attr("title", "Download standalone SVG")
                      .on("click", Msg.DownloadNutritionSvg())
                      .children(icon(h, I.download, 14), "SVG"),
                    h.button
                      .class("nutrition-btn-outline")
                      .attr("type", "button")
                      .attr("disabled", canExport ? undefined : "true")
                      .attr("title", "Download 2× PNG")
                      .on("click", Msg.DownloadNutritionPng())
                      .children(icon(h, I.download, 14), "PNG"),
                    h.button
                      .class("nutrition-btn-outline")
                      .attr("type", "button")
                      .attr("disabled", canExport ? undefined : "true")
                      .attr("title", "Copy SVG markup")
                      .on("click", Msg.CopyNutritionSvg())
                      .children(icon(h, I.copy, 14), "Copy"),
                  ),

                h.div.class("engrave-meta-bar").children(
                  h.span.children(
                    model.nutritionRendering && !hasPreview
                      ? "Engraving…"
                      : model.nutritionStats || "Ready",
                  ),
                  h.span.children(
                    model.nutritionEmbed ? "SVG · 2× PNG · .leaf" : "SVG · 2× PNG",
                  ),
                ),
              ),
            ),

            // Right Preview Stage
            h.section
              .class(
                "engrave-stage is-single",
                model.nutritionRendering && "is-rendering",
              )
              .attr("aria-label", `${SCRIPTURE_LABEL_TITLE} preview`)
              .children(
                model.nutritionSvgUrl
                  ? h.figure.class("engrave-card-frame").children(
                      h.img
                        .class("nutrition-svg-img")
                        .attr("src", model.nutritionSvgUrl)
                        .attr("alt", `${SCRIPTURE_LABEL_TITLE} preview`),
                    )
                  : h.div.class("engrave-empty-stage").children(
                      model.nutritionRendering ? "Engraving…" : "Ready",
                    ),
              ),
          ),
        ),
    );
}
