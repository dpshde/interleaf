/**
 * Inline Note Engraver Studio Modal (`src/app/engraver-modal.ts`).
 *
 * Pure typographic Uncut Washi Sheet image studio for sharing one note or a full
 * chapter's worth of notes (Fit study sheet or auto-paginated carousel deck).
 */

import { Command, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { VERSE_BY_REF } from "../demo-provider";
import {
  CopyEngraveImage,
  CopyEngraveShareLink,
  ClearEngraveDeckCache,
  DownloadEngraveDeck,
  FlashEngraveNotice,
  NativeShareEngraveDeck,
  RenderEngraveDeck,
} from "../engrave/commands";
import {
  buildEngraveSourceData,
  canCopyPngToClipboard,
  canShareFilesNative,
  countChangedAdvancedOptions,
  DEFAULT_ENGRAVE_OPTIONS,
  ENGRAVE_CORNERS,
  ENGRAVE_FONTS,
  ENGRAVE_SCALES,
  ENGRAVE_SHAPES,
  ENGRAVE_TEXT_SIZES,
  ENGRAVE_THEMES,
  normalizeHex,
  prefersLightInk,
  saveEngraveOptions,
  SHAPE_SPECS,
  type EngraveCorners,
  type EngraveFont,
  type EngraveMode,
  type EngraveOptions,
  type EngraveScale,
  type EngraveShape,
  type EngraveTextSize,
  type EngraveTheme,
} from "../engrave/model";
import {
  type AppCmd,
  type AppHandlerMap,
  type DerivedWorkspace,
  I,
  icon,
  interleafBrandIcon,
  type Model,
  Msg,
} from "./def";

export type EngraverMsgTag =
  | "OpenEngraver"
  | "CloseEngraver"
  | "SetEngraveMode"
  | "SetEngraveNote"
  | "SetEngraveChapter"
  | "SetEngraveTheme"
  | "SetEngraveCustomBg"
  | "EditEngraveCustomBg"
  | "SetEngraveShape"
  | "SetEngraveFont"
  | "SetEngraveTextSize"
  | "SetEngraveCorners"
  | "SetEngraveScale"
  | "ToggleEngraveFlag"
  | "ToggleEngraveAdvanced"
  | "ResetEngraveAdvanced"
  | "EngraveDeckRendered"
  | "DownloadEngrave"
  | "CopyEngraveImage"
  | "CopyEngraveLink"
  | "NativeShareEngrave"
  | "EngraveNoticed"
  | "ClearEngraveNotice";

export function currentEngraveOptions(model: Model): EngraveOptions {
  return {
    theme: model.engraveTheme,
    customBg: model.engraveCustomBg,
    shape: model.engraveShape,
    font: model.engraveFont,
    textSize: model.engraveTextSize,
    corners: model.engraveCorners,
    scale: model.engraveScale,
    grain: model.engraveGrain,
    foldRules: model.engraveFoldRules,
    showScripture: model.engraveShowScripture,
    showTags: model.engraveShowTags,
    showAuthor: model.engraveShowAuthor,
    includeAi: model.engraveIncludeAi,
  };
}

function renderDeckCmd(model: Model, nextSeq: number): AppCmd {
  return RenderEngraveDeck.make({
    requestSeq: nextSeq,
    source: model.source,
    layers: [...model.layers],
    translation: model.translation,
    mode: model.engraveMode,
    targetNoteId: model.engraveNoteId,
    targetChapter: model.engraveChapter || model.currentChapter,
    options: currentEngraveOptions(model),
  }).pipe(Command.map((res) => Msg.EngraveDeckRendered(res)));
}

function triggerNoticeCmd(message: string): AppCmd[] {
  if (!message) return [];
  return [FlashEngraveNotice.make().pipe(Command.map(() => Msg.ClearEngraveNotice()))];
}

export const engraverHandlers: AppHandlerMap<EngraverMsgTag> = {
  OpenEngraver: ($, { mode, noteId, chapter }) => {
    const nextMode: EngraveMode = mode ?? $.model.engraveMode;
    const nextChapter = chapter ?? $.model.currentChapter;
    const nextNoteId = noteId !== undefined ? noteId : $.model.engraveNoteId;
    const nextSeq = $.model.engraveReqSeq + 1;
    // Default chapter mode to Fit if opening chapter notes from a verse card? Keep user's chosen shape
    // unless they haven't set one; user controls shape with one click right in the studio.
    const nextModel: Model = {
      ...$.model,
      engraveOpen: true,
      shareModalOpen: false,
      openPanel: "none",
      engraveMode: nextMode,
      engraveNoteId: nextNoteId,
      engraveChapter: nextChapter,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
      engraveNotice: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  CloseEngraver: ($) =>
    $.evolve({
      engraveOpen: false,
      engraveRendering: false,
      engraveSlides: [],
      engraveError: null,
      engraveNotice: null,
    }).run(ClearEngraveDeckCache.make()),

  SetEngraveMode: ($, { mode }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveMode: mode,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveNote: ($, { noteId }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveMode: "note",
      engraveNoteId: noteId,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveChapter: ($, { chapter }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveMode: "chapter",
      engraveChapter: chapter,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveTheme: ($, { theme }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveTheme: theme,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveCustomBg: ($, { hex }) => {
    const clean = normalizeHex(hex) ?? $.model.engraveCustomBg;
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveTheme: "custom",
      engraveCustomBg: clean,
      engraveCustomBgInput: clean,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  EditEngraveCustomBg: ($, { value }) => {
    const parsed = normalizeHex(value);
    if (!parsed) {
      return $.evolve({ engraveCustomBgInput: value });
    }
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveTheme: "custom",
      engraveCustomBg: parsed,
      engraveCustomBgInput: value,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveShape: ($, { shape }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveShape: shape,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveFont: ($, { font }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveFont: font,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveTextSize: ($, { textSize }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveTextSize: textSize,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveCorners: ($, { corners }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveCorners: corners,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  SetEngraveScale: ($, { scale }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveScale: scale,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  ToggleEngraveFlag: ($, { flag }) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const patch: Partial<Model> =
      flag === "grain"
        ? { engraveGrain: !$.model.engraveGrain }
        : flag === "foldRules"
          ? { engraveFoldRules: !$.model.engraveFoldRules }
          : flag === "showScripture"
            ? { engraveShowScripture: !$.model.engraveShowScripture }
            : flag === "showTags"
              ? { engraveShowTags: !$.model.engraveShowTags }
              : flag === "showAuthor"
                ? { engraveShowAuthor: !$.model.engraveShowAuthor }
                : { engraveIncludeAi: !$.model.engraveIncludeAi };
    const nextModel: Model = {
      ...$.model,
      ...patch,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  ToggleEngraveAdvanced: ($) => $.evolve({ engraveAdvancedOpen: !$.model.engraveAdvancedOpen }),

  ResetEngraveAdvanced: ($) => {
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveFont: DEFAULT_ENGRAVE_OPTIONS.font,
      engraveCorners: DEFAULT_ENGRAVE_OPTIONS.corners,
      engraveScale: DEFAULT_ENGRAVE_OPTIONS.scale,
      engraveGrain: DEFAULT_ENGRAVE_OPTIONS.grain,
      engraveFoldRules: DEFAULT_ENGRAVE_OPTIONS.foldRules,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextSeq));
  },

  EngraveDeckRendered: ($, res) => {
    if (res.requestSeq !== $.model.engraveReqSeq) return $.model;
    return $.evolve({
      engraveRendering: false,
      engraveSlides: res.ok ? [...res.slides] : $.model.engraveSlides,
      engraveStats: res.ok ? res.stats : $.model.engraveStats,
      engraveError: res.ok ? null : res.error,
    });
  },

  DownloadEngrave: ($, { slideIndex }) =>
    $.evolve({}).run(
      DownloadEngraveDeck.make({ slideIndex }).pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    ),

  CopyEngraveImage: ($, { slideIndex }) =>
    $.evolve({}).run(
      CopyEngraveImage.make({ slideIndex }).pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    ),

  CopyEngraveLink: ($) =>
    $.evolve({}).run(
      CopyEngraveShareLink.make({
        source: $.model.source,
        layers: [...$.model.layers],
        translation: $.model.translation,
        mode: $.model.engraveMode,
        targetNoteId: $.model.engraveNoteId,
        targetChapter: $.model.engraveChapter || $.model.currentChapter,
        includeAi: $.model.engraveIncludeAi,
      }).pipe(Command.map((message) => Msg.EngraveNoticed({ message }))),
    ),

  NativeShareEngrave: ($, { title }) =>
    $.evolve({}).run(
      NativeShareEngraveDeck.make({ title }).pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    ),

  EngraveNoticed: ($, { message }) => {
    if (!message) return $.model;
    return $.evolve({ engraveNotice: message }).run(...triggerNoticeCmd(message));
  },

  ClearEngraveNotice: ($) => $.evolve({ engraveNotice: null }),
};

// ---------------------------------------------------------------------------
// Studio View
// ---------------------------------------------------------------------------

const THEME_LABELS: Record<EngraveTheme, string> = {
  paper: "Paper",
  ink: "Ink",
  vermilion: "Vermilion",
  custom: "Custom",
};

const FONT_LABELS: Record<EngraveFont, string> = {
  newsreader: "Newsreader",
  literata: "Literata",
  sans: "Source Sans 3",
};

const TEXT_SIZE_LABELS: Record<EngraveTextSize, string> = {
  small: "Small",
  auto: "Auto",
  large: "Large",
};

const CORNER_LABELS: Record<EngraveCorners, string> = {
  square: "Square",
  soft: "Soft",
  round: "Round",
};

export function renderEngraverModal(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
): View.Content<Msg> | null {
  if (!model.engraveOpen) return null;

  const opts = currentEngraveOptions(model);
  const data = buildEngraveSourceData({
    doc: ws.doc,
    marksByVerse: ws.marksByVerse,
    verseLookup: VERSE_BY_REF,
    translation: model.translation,
    mode: model.engraveMode,
    targetNoteId: model.engraveNoteId,
    targetChapter: model.engraveChapter || model.currentChapter,
    includeAi: model.engraveIncludeAi,
  });

  const changedAdv = countChangedAdvancedOptions(opts);
  const hasSlides = model.engraveSlides.length > 0;
  const isMulti = model.engraveSlides.length > 1;
  const totalNotesInChapter = data.chapterOverviewNotes.length + data.chapterVerseNotes.length;
  const hasChapterAi =
    data.hiddenAiCount > 0 ||
    data.chapterOverviewNotes.some((n) => n.blame.by.startsWith("ai:") && !n.blame.verifiedBy) ||
    data.chapterVerseNotes.some((n) => n.blame.by.startsWith("ai:") && !n.blame.verifiedBy);
  const shareTitle =
    model.engraveMode === "note" && data.selectedNote
      ? `${data.selectedNote.refLabel} — ${data.studyTitle}`
      : `${data.chapterLabel} Notes — ${data.studyTitle}`;
  const canCopyImg = canCopyPngToClipboard();
  const canShareFiles = canShareFilesNative();

  const downloadLabel = isMulti
    ? `Download ZIP (${model.engraveSlides.length})`
    : "Download PNG";

  return h.div
    .class("engrave-backdrop")
    .on("mousedown", Msg.CloseEngraver())
    .children(
      h.div
        .class("engrave-modal")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", "Engrave study notes")
        .on("mousedown", Msg.Noop())
        .children(
          model.engraveNotice
            ? h.div
                .class("engrave-toast")
                .attr("role", "status")
                .attr("aria-live", "polite")
                .children(icon(h, I.check, 13), model.engraveNotice)
            : null,

          // Header Bar
          h.header.class("engrave-head").children(
            h.div.class("engrave-head-left").children(
              interleafBrandIcon(h, 18),
              h.h2.class("engrave-title").children("Engrave"),
              h.span.class("engrave-head-badge").children("Washi sheet"),
            ),
            h.div
              .class("share-top-seg")
              .attr("role", "tablist")
              .attr("aria-label", "Share format")
              .children(
                h.button
                  .class("share-top-seg-btn is-active")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", "true")
                  .children("Image card"),
                h.button
                  .class("share-top-seg-btn")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", "false")
                  .on(
                    "click",
                    Msg.OpenShareModal({
                      scope: model.engraveMode === "chapter" ? "chapter" : "full",
                    }),
                  )
                  .children("Read-only link"),
              ),
            h.div.class("engrave-head-right").children(
              h.button
                .class("nav-ico-btn")
                .attr("type", "button")
                .attr("aria-label", "Close note engraver")
                .attr("title", "Close (Esc)")
                .on("click", Msg.CloseEngraver())
                .children(icon(h, I.close, 16)),
            ),
          ),

          // Body: Left controls + Right live preview deck
          h.div.class("engrave-body").children(
            // Left Control Rail
            h.aside.class("engrave-controls").children(
              // 1. Source: One Note vs Chapter Notes + Selector
              h.div.class("engrave-group").children(
                h.div
                  .class("engrave-seg")
                  .attr("role", "group")
                  .attr("aria-label", "Engrave scope")
                  .children(
                    h.button
                      .class("engrave-seg-btn", model.engraveMode === "note" && "is-active")
                      .attr("type", "button")
                      .attr("aria-pressed", model.engraveMode === "note" ? "true" : "false")
                      .on("click", Msg.SetEngraveMode({ mode: "note" }))
                      .children("One note"),
                    h.button
                      .class("engrave-seg-btn", model.engraveMode === "chapter" && "is-active")
                      .attr("type", "button")
                      .attr("aria-pressed", model.engraveMode === "chapter" ? "true" : "false")
                      .on("click", Msg.SetEngraveMode({ mode: "chapter" }))
                      .children("Chapter notes"),
                  ),

                model.engraveMode === "note"
                  ? h.div.class("engrave-field is-stacked").children(
                      h.label
                        .class("engrave-label")
                        .attr("for", "engrave-note-select")
                        .children("Note"),
                      data.allNotes.length > 0
                        ? h.select
                            .class("engrave-select")
                            .attr("id", "engrave-note-select")
                            .on("change", ({ value }) => Msg.SetEngraveNote({ noteId: value }))
                            .children(
                              ...data.allNotes.map((n) =>
                                h.option
                                  .key(`en:${n.id}`)
                                  .attr("value", n.id)
                                  .attr(
                                    "selected",
                                    data.selectedNote?.id === n.id ? "selected" : undefined,
                                  )
                                  .children(
                                    `${n.refLabel}${n.isAi ? " (ai)" : ""} — ${n.preview || "Note"}`,
                                  ),
                              ),
                            )
                        : h.div.class("engrave-meta-bar").children("No notes in this study yet"),
                    )
                  : h.div.class("engrave-field is-stacked").children(
                      h.label
                        .class("engrave-label")
                        .attr("for", "engrave-chapter-select")
                        .children("Chapter"),
                      data.chaptersWithNotes.length > 0
                        ? h.select
                            .class("engrave-select")
                            .attr("id", "engrave-chapter-select")
                            .on("change", ({ value }) => Msg.SetEngraveChapter({ chapter: value }))
                            .children(
                              ...data.chaptersWithNotes.map((ch) =>
                                h.option
                                  .key(`ec:${ch.chapter}`)
                                  .attr("value", ch.chapter)
                                  .attr(
                                    "selected",
                                    data.chapterKey === ch.chapter ? "selected" : undefined,
                                  )
                                  .children(
                                    `${ch.label} · ${ch.noteCount} ${ch.noteCount === 1 ? "note" : "notes"}`,
                                  ),
                              ),
                            )
                        : h.div
                            .class("engrave-meta-bar")
                            .children(`No notes in ${data.chapterLabel} yet`),
                    ),
              ),

              // 2. Washi Theme + Custom Color
              h.div.class("engrave-group").children(
                h.div.class("engrave-field").children(
                  h.span.class("engrave-label").children("Theme"),
                  h.div
                    .class("engrave-seg")
                    .attr("role", "group")
                    .attr("aria-label", "Card theme")
                    .children(
                      ...ENGRAVE_THEMES.map((t) =>
                        h.button
                          .key(`et:${t}`)
                          .class("engrave-seg-btn", model.engraveTheme === t && "is-active")
                          .attr("type", "button")
                          .attr("aria-pressed", model.engraveTheme === t ? "true" : "false")
                          .on("click", Msg.SetEngraveTheme({ theme: t }))
                          .children(
                            t === "custom"
                              ? h.span
                                  .class("engrave-swatch")
                                  .attr("style", `background:${model.engraveCustomBg}`)
                              : h.span.class(`engrave-swatch is-${t}`),
                            THEME_LABELS[t],
                          ),
                      ),
                    ),
                ),

                model.engraveTheme === "custom"
                  ? h.div.class("engrave-custom-row").children(
                      h.label
                        .class("engrave-color-well")
                        .attr("title", "Pick custom background color")
                        .children(
                          h.input
                            .attr("type", "color")
                            .attr("aria-label", "Pick custom background color")
                            .value(model.engraveCustomBg)
                            .on("input", ({ value }) => Msg.SetEngraveCustomBg({ hex: value }))
                            .on("change", ({ value }) => Msg.SetEngraveCustomBg({ hex: value })),
                          h.span
                            .class("engrave-color-well-fill")
                            .attr("style", `background:${model.engraveCustomBg}`),
                        ),
                      h.input
                        .class("engrave-hex-input")
                        .attr("type", "text")
                        .attr("aria-label", "Custom hex color")
                        .attr("spellcheck", "false")
                        .attr("placeholder", "#1d3557")
                        .value(model.engraveCustomBgInput)
                        .on("input", ({ value }) => Msg.EditEngraveCustomBg({ value })),
                      h.span
                        .class("engrave-contrast-note")
                        .children(prefersLightInk(model.engraveCustomBg) ? "Light ink" : "Dark ink"),
                    )
                  : null,
              ),

              // 3. Shape + Text Size
              h.div.class("engrave-group").children(
                h.div.class("engrave-field").children(
                  h.span.class("engrave-label").children("Shape"),
                  h.div
                    .class("engrave-seg")
                    .attr("role", "group")
                    .attr("aria-label", "Card shape")
                    .children(
                      ...ENGRAVE_SHAPES.map((s: EngraveShape) =>
                        h.button
                          .key(`es:${s}`)
                          .class("engrave-seg-btn", model.engraveShape === s && "is-active")
                          .attr("type", "button")
                          .attr("title", SHAPE_SPECS[s].title)
                          .attr("aria-pressed", model.engraveShape === s ? "true" : "false")
                          .on("click", Msg.SetEngraveShape({ shape: s }))
                          .children(SHAPE_SPECS[s].label),
                      ),
                    ),
                ),

                h.div.class("engrave-field").children(
                  h.span.class("engrave-label").children("Text"),
                  h.div
                    .class("engrave-seg")
                    .attr("role", "group")
                    .attr("aria-label", "Text size")
                    .children(
                      ...ENGRAVE_TEXT_SIZES.map((sz: EngraveTextSize) =>
                        h.button
                          .key(`esz:${sz}`)
                          .class("engrave-seg-btn", model.engraveTextSize === sz && "is-active")
                          .attr("type", "button")
                          .attr("aria-pressed", model.engraveTextSize === sz ? "true" : "false")
                          .on("click", Msg.SetEngraveTextSize({ textSize: sz }))
                          .children(TEXT_SIZE_LABELS[sz]),
                      ),
                    ),
                ),
              ),

              // 4. Content Toggles
              h.div.class("engrave-group").children(
                h.div.class("engrave-field is-stacked").children(
                  h.span.class("engrave-label").children("Include"),
                  h.div.class("engrave-chips").attr("role", "group").attr("aria-label", "Content").children(
                    h.button
                      .class("engrave-chip", model.engraveShowScripture && "is-on")
                      .attr("type", "button")
                      .attr("aria-pressed", model.engraveShowScripture ? "true" : "false")
                      .attr("title", "Show anchored Scripture excerpt and inline highlights above notes")
                      .on("click", Msg.ToggleEngraveFlag({ flag: "showScripture" }))
                      .children(model.engraveShowScripture ? icon(h, I.check, 11) : null, "Scripture"),
                    h.button
                      .class("engrave-chip", model.engraveShowTags && "is-on")
                      .attr("type", "button")
                      .attr("aria-pressed", model.engraveShowTags ? "true" : "false")
                      .attr("title", "Show #tags on notes")
                      .on("click", Msg.ToggleEngraveFlag({ flag: "showTags" }))
                      .children(model.engraveShowTags ? icon(h, I.check, 11) : null, "Tags"),
                    h.button
                      .class("engrave-chip", model.engraveShowAuthor && "is-on")
                      .attr("type", "button")
                      .attr("aria-pressed", model.engraveShowAuthor ? "true" : "false")
                      .attr("title", "Show author and date attribution")
                      .on("click", Msg.ToggleEngraveFlag({ flag: "showAuthor" }))
                      .children(model.engraveShowAuthor ? icon(h, I.check, 11) : null, "Author"),
                    model.engraveMode === "chapter" && hasChapterAi
                      ? h.button
                          .class("engrave-chip is-ai", model.engraveIncludeAi && "is-on")
                          .attr("type", "button")
                          .attr("aria-pressed", model.engraveIncludeAi ? "true" : "false")
                          .attr("title", "Include unverified AI-proposed notes in this chapter")
                          .on("click", Msg.ToggleEngraveFlag({ flag: "includeAi" }))
                          .children(
                            model.engraveIncludeAi ? icon(h, I.check, 11) : null,
                            data.hiddenAiCount > 0 ? `AI notes (+${data.hiddenAiCount})` : "AI notes",
                          )
                      : null,
                  ),
                ),
              ),

              // 5. Collapsible Advanced Controls
              h.div.class("engrave-group").children(
                h.div.class("engrave-adv-bar").children(
                  h.button
                    .class("engrave-adv-toggle")
                    .attr("type", "button")
                    .attr("aria-expanded", model.engraveAdvancedOpen ? "true" : "false")
                    .on("click", Msg.ToggleEngraveAdvanced())
                    .children(
                      icon(h, model.engraveAdvancedOpen ? I.caretUp : I.chevRight, 12),
                      "Advanced",
                      changedAdv > 0
                        ? h.span.class("engrave-adv-count").children(`${changedAdv} changed`)
                        : null,
                    ),
                  changedAdv > 0
                    ? h.button
                        .class("engrave-adv-reset")
                        .attr("type", "button")
                        .on("click", Msg.ResetEngraveAdvanced())
                        .children("Reset")
                    : null,
                ),

                model.engraveAdvancedOpen
                  ? h.div.class("engrave-adv-body").children(
                      h.div.class("engrave-field").children(
                        h.label
                          .class("engrave-label")
                          .attr("for", "engrave-font-select")
                          .children("Font"),
                        h.select
                          .class("engrave-select")
                          .attr("id", "engrave-font-select")
                          .on("change", ({ value }) =>
                            Msg.SetEngraveFont({ font: value as EngraveFont }),
                          )
                          .children(
                            ...ENGRAVE_FONTS.map((f) =>
                              h.option
                                .key(`ef:${f}`)
                                .attr("value", f)
                                .attr("selected", model.engraveFont === f ? "selected" : undefined)
                                .children(FONT_LABELS[f]),
                            ),
                          ),
                      ),

                      h.div.class("engrave-field").children(
                        h.span.class("engrave-label").children("Paper"),
                        h.div.class("engrave-chips").children(
                          h.button
                            .class("engrave-chip", model.engraveGrain && "is-on")
                            .attr("type", "button")
                            .attr("aria-pressed", model.engraveGrain ? "true" : "false")
                            .on("click", Msg.ToggleEngraveFlag({ flag: "grain" }))
                            .children(model.engraveGrain ? icon(h, I.check, 11) : null, "Kozo grain"),
                          h.button
                            .class("engrave-chip", model.engraveFoldRules && "is-on")
                            .attr("type", "button")
                            .attr("aria-pressed", model.engraveFoldRules ? "true" : "false")
                            .on("click", Msg.ToggleEngraveFlag({ flag: "foldRules" }))
                            .children(
                              model.engraveFoldRules ? icon(h, I.check, 11) : null,
                              "Fold rules",
                            ),
                        ),
                      ),

                      h.div.class("engrave-field").children(
                        h.span.class("engrave-label").children("Corners"),
                        h.div.class("engrave-seg").children(
                          ...ENGRAVE_CORNERS.map((c: EngraveCorners) =>
                            h.button
                              .key(`ecrn:${c}`)
                              .class("engrave-seg-btn", model.engraveCorners === c && "is-active")
                              .attr("type", "button")
                              .attr("aria-pressed", model.engraveCorners === c ? "true" : "false")
                              .on("click", Msg.SetEngraveCorners({ corners: c }))
                              .children(CORNER_LABELS[c]),
                          ),
                        ),
                      ),

                      h.div.class("engrave-field").children(
                        h.span.class("engrave-label").children("Scale"),
                        h.div.class("engrave-seg").children(
                          ...ENGRAVE_SCALES.map((sc: EngraveScale) =>
                            h.button
                              .key(`esc:${sc}`)
                              .class("engrave-seg-btn", model.engraveScale === sc && "is-active")
                              .attr("type", "button")
                              .attr("aria-pressed", model.engraveScale === sc ? "true" : "false")
                              .on("click", Msg.SetEngraveScale({ scale: sc }))
                              .children(`${sc}×`),
                          ),
                        ),
                      ),
                    )
                  : null,
              ),

              model.engraveError
                ? h.div.class("engrave-err").attr("role", "alert").children(model.engraveError)
                : null,

              // 6. Export Actions Toolbar
              h.div.class("engrave-actions").children(
                h.div.class("engrave-action-row").attr("role", "toolbar").attr("aria-label", "Export").children(
                  h.button
                    .class("engrave-btn-primary")
                    .attr("type", "button")
                    .attr("disabled", hasSlides ? undefined : "true")
                    .on("click", Msg.DownloadEngrave({ slideIndex: null }))
                    .children(icon(h, I.download, 14), downloadLabel),

                  canCopyImg
                    ? h.button
                        .class("engrave-btn-ico")
                        .attr("type", "button")
                        .attr("disabled", hasSlides ? undefined : "true")
                        .attr("aria-label", isMulti ? "Copy first card image" : "Copy image")
                        .attr("title", isMulti ? "Copy first card PNG to clipboard" : "Copy PNG to clipboard")
                        .on("click", Msg.CopyEngraveImage({ slideIndex: 0 }))
                        .children(icon(h, I.copy, 15))
                    : null,

                  h.button
                    .class("engrave-btn-ico")
                    .attr("type", "button")
                    .attr(
                      "disabled",
                      (model.engraveMode === "note" ? Boolean(data.selectedNote) : totalNotesInChapter > 0)
                        ? undefined
                        : "true",
                    )
                    .attr("aria-label", "Copy read-only share link")
                    .attr("title", "Copy zero-server /s#v1. read-only link")
                    .on("click", Msg.CopyEngraveLink())
                    .children(icon(h, I.link, 15)),

                  canShareFiles
                    ? h.button
                        .class("engrave-btn-ico")
                        .attr("type", "button")
                        .attr("disabled", hasSlides ? undefined : "true")
                        .attr("aria-label", "Share image")
                        .attr("title", "Share via system sheet")
                        .on("click", Msg.NativeShareEngrave({ title: shareTitle }))
                        .children(icon(h, I.export, 15))
                    : null,
                ),

                h.div.class("engrave-meta-bar").children(
                  h.span.children(
                    model.engraveRendering && !hasSlides
                      ? "Engraving…"
                      : model.engraveStats || "Ready",
                  ),
                  h.span.children("On-device · PNG"),
                ),
              ),
            ),

            // Right Live Preview Stage
            h.section
              .class(
                "engrave-stage",
                !isMulti && "is-single",
                model.engraveRendering && "is-rendering",
                model.engraveShape === "fit" && "is-fit-sheet",
                model.engraveShape === "slide" && "is-slide-shape",
              )
              .attr("aria-label", "Engraved card preview")
              .children(
                hasSlides
                  ? h.div.class("engrave-deck-list").children(
                      ...model.engraveSlides.map((sl) =>
                        h.div.key(`sl:${sl.index}`).class("engrave-slide-wrap").children(
                          h.figure.class("engrave-card-frame").children(
                            h.img
                              .class("engrave-card-img")
                              .attr("src", sl.url)
                              .attr("alt", `${sl.label} — engraved Interleaf note card`)
                              .attr("width", String(sl.logicalWidth))
                              .attr("height", String(sl.logicalHeight)),
                          ),
                          isMulti
                            ? h.div.class("engrave-slide-bar").children(
                                h.span.class("engrave-slide-label").children(
                                  `${String(sl.index + 1).padStart(2, "0")} / ${String(sl.total).padStart(2, "0")} · ${sl.label}`,
                                ),
                                h.div.class("engrave-slide-tools").children(
                                  canCopyImg
                                    ? h.button
                                        .class("engrave-slide-mini-btn")
                                        .attr("type", "button")
                                        .attr("title", `Copy card ${sl.index + 1} PNG`)
                                        .on("click", Msg.CopyEngraveImage({ slideIndex: sl.index }))
                                        .children(icon(h, I.copy, 12), "Copy")
                                    : null,
                                  h.button
                                    .class("engrave-slide-mini-btn")
                                    .attr("type", "button")
                                    .attr("title", `Download card ${sl.index + 1} PNG`)
                                    .on("click", Msg.DownloadEngrave({ slideIndex: sl.index }))
                                    .children(icon(h, I.download, 12), "PNG"),
                                ),
                              )
                            : null,
                        ),
                      ),
                    )
                  : h.div.class("engrave-empty-stage").children(
                      model.engraveRendering
                        ? "Preparing Washi sheet…"
                        : "Select a note or chapter to preview your engraved card.",
                    ),
              ),
          ),
        ),
    );
}
