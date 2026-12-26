/**
 * Unified Typographic Engraver Studio (`src/app/engraver-modal.ts`).
 *
 * Calculator-floor pure typographic press across four scales of a `.leaf` study:
 *   - `Passage` — standalone Scripture verse or range card (PNG)
 *   - `Note`    — one margin note with anchored Scripture & highlights (PNG)
 *   - `Chapter` — full chapter notes sheet or numbered carousel deck (PNG / ZIP)
 *   - `Label`   — canonical Scripture Label (diet, coverage & provenance SVG / 2× PNG,
 *                 lazy-loaded zero-import WASM + QL subset slicing + external `.leaf` drop)
 */

import { Command, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { humanRefLabel, parseRef } from "../core/bible";
import { demoStudyProvider, VERSE_BY_REF } from "../demo-provider";
import {
  ClearEngraveDeckCache,
  CopyEngraveImage,
  DownloadEngraveDeck,
  FlashEngraveNotice,
  NativeShareEngraveDeck,
  RenderEngraveDeck,
} from "../engrave/commands";
import {
  ClearNutritionLabelCache,
  CopyNutritionSvgCmd,
  DownloadNutritionPngCmd,
  DownloadNutritionSvgCmd,
  PickNutritionLeafFileCmd,
  RenderNutritionLabel,
} from "../engrave/nutrition-commands";
import {
  buildEngraveSourceData,
  canCopyPngToClipboard,
  canShareFilesNative,
  ENGRAVE_SHAPES,
  ENGRAVE_THEMES,
  saveEngraveOptions,
  SHAPE_SPECS,
  type EngraveCardMode,
  type EngraveFont,
  type EngraveMode,
  type EngraveOptions,
  type EngraveShape,
  type EngraveTheme,
} from "../engrave/model";
import { SCRIPTURE_LABEL_TITLE } from "../engrave/scripture-label-wasm";
import {
  activeSelection,
  type AppCmd,
  type AppHandlerMap,
  type AppStep,
  type AppUpdate,
  type DerivedWorkspace,
  getDerivedWorkspace,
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
  | "SetEngravePassageRef"
  | "SetEngraveTheme"
  | "SetEngraveShape"
  | "ToggleEngraveFlag"
  | "EngraveDeckRendered"
  | "DownloadEngrave"
  | "CopyEngraveImage"
  | "NativeShareEngrave"
  | "EngraveNoticed"
  | "ClearEngraveNotice"
  | "ToggleEngraveLabelEmbed"
  | "ToggleEngraveLabelZoom"
  | "SetEngraveLabelTitle"
  | "SetEngraveLabelQuery"
  | "PickEngraveLabelFile"
  | "SetEngraveLabelExternalFile"
  | "ClearEngraveLabelExternalFile"
  | "EngraveLabelDropHover"
  | "EngraveLabelRendered"
  | "DownloadEngraveLabelSvg"
  | "DownloadEngraveLabelPng"
  | "CopyEngraveLabelSvg";

function currentEngraveOptions(model: Model): EngraveOptions {
  return {
    theme: model.engraveTheme,
    shape: model.engraveShape,
    showScripture: model.engraveShowScripture,
    showTags: model.engraveShowTags,
    showAuthor: model.engraveShowAuthor,
    includeAi: model.engraveIncludeAi,
  };
}

function resolveEngraveFont(model: Model): EngraveFont {
  return model.font === "literata" || model.font === "sans" ? model.font : "newsreader";
}

export function resolveEngraveLabelSource(model: Model): {
  readonly name: string;
  readonly source: string;
  readonly isExternal: boolean;
} {
  if (model.engraveLabelExternalSource !== null) {
    return {
      name: model.engraveLabelExternalName || "external.leaf",
      source: model.engraveLabelExternalSource,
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

function defaultLabelQueryForModel(model: Model, explicitQuery?: string): string {
  if (explicitQuery !== undefined) return explicitQuery.trim();
  if (model.scriptScope === "view" && model.activeViewId) {
    const view = model.savedViews.find((v) => v.id === model.activeViewId);
    if (view) return view.query;
  }
  return "";
}

function renderDeckCmd(model: Model, mode: EngraveCardMode, nextSeq: number): AppCmd {
  return RenderEngraveDeck.make({
    requestSeq: nextSeq,
    source: model.source,
    layers: [...model.layers],
    translation: model.translation,
    mode,
    targetNoteId: model.engraveNoteId,
    targetChapter: model.engraveChapter || model.currentChapter,
    targetPassageRef: model.engravePassageRef,
    font: resolveEngraveFont(model),
    options: currentEngraveOptions(model),
  }).pipe(Command.map((res) => Msg.EngraveDeckRendered(res)));
}

function renderLabelCmd(model: Model, nextSeq: number): AppCmd {
  const active = resolveEngraveLabelSource(model);
  return RenderNutritionLabel.make({
    requestSeq: nextSeq,
    source: active.source,
    titleOverride: model.engraveLabelTitle,
    query: model.engraveLabelQuery,
    translation: model.translation,
    theme: model.engraveTheme,
    embed: model.engraveLabelEmbed,
  }).pipe(Command.map((res) => Msg.EngraveLabelRendered(res)));
}

function defaultPassageRefForChapter(model: Model, chapter: string): string {
  const sel = activeSelection(model);
  if (sel && !sel.isChapterOrBook) {
    const parsed = parseRef(sel.canonical);
    if (parsed && parsed.chapter !== null && `${parsed.book}.${parsed.chapter}` === chapter) {
      return sel.canonical;
    }
  }
  const keyVerse = demoStudyProvider.keyVerseForChapter?.(chapter);
  if (keyVerse) {
    const parsedKey = parseRef(keyVerse);
    if (parsedKey && parsedKey.chapter !== null && parsedKey.verseStart !== null) {
      return parsedKey.canonical;
    }
  }
  return `${chapter}.1`;
}

function chapterHasNotes(ws: DerivedWorkspace, chapter: string): boolean {
  return ws.allNotes.some((n) => {
    const p = parseRef(n.ref);
    return p !== null && p.chapter !== null && `${p.book}.${p.chapter}` === chapter;
  });
}

export function openEngraverStep(
  $: AppUpdate,
  params: {
    readonly mode?: EngraveMode;
    readonly noteId?: string | null;
    readonly chapter?: string;
    readonly passageRef?: string | null;
    readonly query?: string;
  },
): AppStep {
  const ws = getDerivedWorkspace(
    $.model.source,
    $.model.layers,
    $.model.translation,
    $.model.primaryEnabled,
    $.model.visibleChapters,
  );
  const nextChapter = params.chapter ?? $.model.currentChapter;
  const chapHasNotes = chapterHasNotes(ws, nextChapter);
  const anyNotes = ws.allNotes.length > 0;
  const nextNoteId = params.noteId !== undefined ? params.noteId : $.model.engraveNoteId;

  let nextMode: EngraveMode;
  if (params.mode === "label") {
    nextMode = "label";
  } else if (params.mode === "passage") {
    nextMode = "passage";
  } else if (params.mode === "note") {
    nextMode = nextNoteId || anyNotes ? "note" : "passage";
  } else if (params.mode === "chapter") {
    nextMode = chapHasNotes ? "chapter" : "passage";
  } else {
    nextMode = chapHasNotes ? "chapter" : "passage";
  }

  let nextPassageRef =
    params.passageRef !== undefined ? params.passageRef : $.model.engravePassageRef;
  if (nextPassageRef) {
    const p = parseRef(nextPassageRef);
    const sameChapter = p && p.chapter !== null && `${p.book}.${p.chapter}` === nextChapter;
    if (!sameChapter && params.passageRef === undefined) {
      nextPassageRef = null;
    }
  }
  if (!nextPassageRef) {
    nextPassageRef = defaultPassageRefForChapter($.model, nextChapter);
  }

  const nextLabelQuery = defaultLabelQueryForModel($.model, params.query);
  const isLabel = nextMode === "label";
  const nextDeckSeq = isLabel ? $.model.engraveReqSeq : $.model.engraveReqSeq + 1;
  const nextLabelSeq = isLabel ? $.model.engraveLabelReqSeq + 1 : $.model.engraveLabelReqSeq;

  const nextModel: Model = {
    ...$.model,
    engraveOpen: true,
    shareModalOpen: false,
    openPanel: "none",
    pillHidden: false,
    chapterPickerBook: null,
    recordingShortcutId: null,
    filterPickerOpen: false,
    filterSearch: "",
    engraveMode: nextMode,
    engraveNoteId: nextNoteId,
    engraveChapter: nextChapter,
    engravePassageRef: nextPassageRef,
    engraveReqSeq: nextDeckSeq,
    engraveRendering: !isLabel,
    engraveError: null,
    engraveNotice: null,
    engraveLabelEmbed: false,
    engraveLabelTitle: "",
    engraveLabelQuery: nextLabelQuery,
    engraveLabelExternalName: null,
    engraveLabelExternalSource: null,
    engraveLabelDropActive: false,
    engraveLabelReqSeq: nextLabelSeq,
    engraveLabelRendering: isLabel,
    engraveLabelSvgUrl: isLabel ? null : $.model.engraveLabelSvgUrl,
    engraveLabelStats: isLabel ? "" : $.model.engraveLabelStats,
    engraveLabelError: null,
    engraveLabelZoomed: false,
  };
  return $.set(nextModel).run(
    isLabel
      ? renderLabelCmd(nextModel, nextLabelSeq)
      : renderDeckCmd(nextModel, nextMode as EngraveCardMode, nextDeckSeq),
  );
}

function triggerNoticeCmd(message: string): AppCmd[] {
  if (!message) return [];
  return [FlashEngraveNotice.make().pipe(Command.map(() => Msg.ClearEngraveNotice()))];
}

export const engraverHandlers: AppHandlerMap<EngraverMsgTag> = {
  OpenEngraver: ($, params) => openEngraverStep($, params),

  CloseEngraver: ($) =>
    $.evolve({
      engraveOpen: false,
      engraveRendering: false,
      engraveSlides: [],
      engraveError: null,
      engraveNotice: null,
      engraveLabelDropActive: false,
      engraveLabelRendering: false,
      engraveLabelSvgUrl: null,
      engraveLabelStats: "",
      engraveLabelError: null,
      engraveLabelZoomed: false,
    }).run(ClearEngraveDeckCache.make(), ClearNutritionLabelCache.make()),

  SetEngraveMode: ($, { mode }) => {
    if (mode === "label") {
      const nextLabelSeq = $.model.engraveLabelReqSeq + 1;
      const nextModel: Model = {
        ...$.model,
        engraveMode: "label",
        engraveLabelDropActive: false,
        engraveLabelZoomed: false,
        engraveLabelReqSeq: nextLabelSeq,
        engraveLabelRendering: true,
        engraveLabelError: null,
      };
      return $.set(nextModel).run(renderLabelCmd(nextModel, nextLabelSeq));
    }
    const nextSeq = $.model.engraveReqSeq + 1;
    const chapter = $.model.engraveChapter || $.model.currentChapter;
    const nextPassageRef =
      mode === "passage"
        ? $.model.engravePassageRef || defaultPassageRefForChapter($.model, chapter)
        : $.model.engravePassageRef;
    const nextModel: Model = {
      ...$.model,
      engraveMode: mode,
      engravePassageRef: nextPassageRef,
      engraveLabelDropActive: false,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, mode, nextSeq));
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
    return $.set(nextModel).run(renderDeckCmd(nextModel, "note", nextSeq));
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
    return $.set(nextModel).run(renderDeckCmd(nextModel, "chapter", nextSeq));
  },

  SetEngravePassageRef: ($, { ref }) => {
    const parsed = parseRef(ref);
    const nextChapter =
      parsed && parsed.chapter !== null
        ? `${parsed.book}.${parsed.chapter}`
        : $.model.engraveChapter || $.model.currentChapter;
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveMode: "passage",
      engraveChapter: nextChapter,
      engravePassageRef: parsed ? parsed.canonical : ref,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    return $.set(nextModel).run(renderDeckCmd(nextModel, "passage", nextSeq));
  },

  SetEngraveTheme: ($, { theme }) => {
    if ($.model.engraveMode === "label") {
      const nextLabelSeq = $.model.engraveLabelReqSeq + 1;
      const nextModel: Model = {
        ...$.model,
        engraveTheme: theme,
        engraveLabelReqSeq: nextLabelSeq,
        engraveLabelRendering: true,
        engraveLabelError: null,
      };
      saveEngraveOptions(currentEngraveOptions(nextModel));
      return $.set(nextModel).run(renderLabelCmd(nextModel, nextLabelSeq));
    }
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveTheme: theme,
      engraveReqSeq: nextSeq,
      engraveRendering: true,
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.set(nextModel).run(renderDeckCmd(nextModel, nextModel.engraveMode as EngraveCardMode, nextSeq));
  },

  SetEngraveShape: ($, { shape }) => {
    const cardMode: EngraveCardMode =
      $.model.engraveMode === "label" ? "passage" : $.model.engraveMode;
    const nextSeq = $.model.engraveReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveShape: shape,
      engraveReqSeq: nextSeq,
      engraveRendering: $.model.engraveMode !== "label",
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.model.engraveMode === "label"
      ? $.set(nextModel)
      : $.set(nextModel).run(renderDeckCmd(nextModel, cardMode, nextSeq));
  },

  ToggleEngraveFlag: ($, { flag }) => {
    const cardMode: EngraveCardMode =
      $.model.engraveMode === "label" ? "chapter" : $.model.engraveMode;
    const nextSeq = $.model.engraveReqSeq + 1;
    const patch: Partial<Model> =
      flag === "showScripture"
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
      engraveRendering: $.model.engraveMode !== "label",
      engraveError: null,
    };
    saveEngraveOptions(currentEngraveOptions(nextModel));
    return $.model.engraveMode === "label"
      ? $.set(nextModel)
      : $.set(nextModel).run(renderDeckCmd(nextModel, cardMode, nextSeq));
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

  // Label scope handlers inside unified Engrave studio
  ToggleEngraveLabelZoom: ($) =>
    $.evolve({ engraveLabelZoomed: !$.model.engraveLabelZoomed }),

  ToggleEngraveLabelEmbed: ($) => {
    const nextSeq = $.model.engraveLabelReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveLabelEmbed: !$.model.engraveLabelEmbed,
      engraveLabelReqSeq: nextSeq,
      engraveLabelRendering: true,
      engraveLabelError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  SetEngraveLabelTitle: ($, { value }) => {
    const nextSeq = $.model.engraveLabelReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveLabelTitle: value,
      engraveLabelReqSeq: nextSeq,
      engraveLabelRendering: true,
      engraveLabelError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  SetEngraveLabelQuery: ($, { value }) => {
    const nextSeq = $.model.engraveLabelReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveLabelQuery: value,
      engraveLabelReqSeq: nextSeq,
      engraveLabelRendering: true,
      engraveLabelError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  PickEngraveLabelFile: ($) =>
    $.evolve({}).run(
      PickNutritionLeafFileCmd.make().pipe(
        Command.map((picked) =>
          picked
            ? Msg.SetEngraveLabelExternalFile({
                filename: picked.filename,
                content: picked.content,
              })
            : Msg.Noop(),
        ),
      ),
    ),

  SetEngraveLabelExternalFile: ($, { filename, content }) => {
    if (!content.trim() || content.startsWith("\u0000")) {
      return $.evolve({
        engraveLabelDropActive: false,
        engraveLabelError: `Could not read .leaf annotations from ${filename}.`,
      });
    }
    const nextSeq = $.model.engraveLabelReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveMode: "label",
      engraveLabelExternalName: filename,
      engraveLabelExternalSource: content,
      engraveLabelDropActive: false,
      engraveLabelReqSeq: nextSeq,
      engraveLabelRendering: true,
      engraveLabelError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  ClearEngraveLabelExternalFile: ($) => {
    const nextSeq = $.model.engraveLabelReqSeq + 1;
    const nextModel: Model = {
      ...$.model,
      engraveLabelExternalName: null,
      engraveLabelExternalSource: null,
      engraveLabelDropActive: false,
      engraveLabelReqSeq: nextSeq,
      engraveLabelRendering: true,
      engraveLabelError: null,
    };
    return $.set(nextModel).run(renderLabelCmd(nextModel, nextSeq));
  },

  EngraveLabelDropHover: ($, { active }) =>
    $.model.engraveLabelDropActive === active
      ? $.model
      : $.evolve({ engraveLabelDropActive: active }),

  EngraveLabelRendered: ($, res) => {
    if (res.requestSeq !== $.model.engraveLabelReqSeq) return $.model;
    return $.evolve({
      engraveLabelRendering: false,
      engraveLabelSvgUrl: res.ok ? res.url : $.model.engraveLabelSvgUrl,
      engraveLabelStats: res.ok ? res.stats : $.model.engraveLabelStats,
      engraveLabelError: res.ok ? null : res.error,
    });
  },

  DownloadEngraveLabelSvg: ($) => {
    if (!$.model.engraveLabelSvgUrl || $.model.engraveLabelError || $.model.engraveLabelRendering) {
      return $.model;
    }
    return $.evolve({}).run(
      DownloadNutritionSvgCmd.make().pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    );
  },

  DownloadEngraveLabelPng: ($) => {
    if (!$.model.engraveLabelSvgUrl || $.model.engraveLabelError || $.model.engraveLabelRendering) {
      return $.model;
    }
    return $.evolve({}).run(
      DownloadNutritionPngCmd.make().pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    );
  },

  CopyEngraveLabelSvg: ($) => {
    if (!$.model.engraveLabelSvgUrl || $.model.engraveLabelError || $.model.engraveLabelRendering) {
      return $.model;
    }
    return $.evolve({}).run(
      CopyNutritionSvgCmd.make().pipe(
        Command.map((message) => Msg.EngraveNoticed({ message })),
      ),
    );
  },
};

// ---------------------------------------------------------------------------
// Unified Studio View (Calculator Floor — Passage | Note | Chapter | Label)
// ---------------------------------------------------------------------------

const THEME_LABELS: Record<EngraveTheme, string> = {
  vermilion: "Vermilion",
  paper: "Paper",
  ink: "Ink",
};

const SCOPE_TABS: ReadonlyArray<{ readonly id: EngraveMode; readonly label: string }> = [
  { id: "passage", label: "Passage" },
  { id: "note", label: "Note" },
  { id: "chapter", label: "Chapter" },
  { id: "label", label: "Label" },
];

export function renderEngraverModal(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
): View.Content<Msg> | null {
  if (!model.engraveOpen) return null;

  const isLabelMode = model.engraveMode === "label";
  const isPassageMode = model.engraveMode === "passage";
  const cardMode: EngraveCardMode = isLabelMode ? "chapter" : model.engraveMode;

  const data = isLabelMode
    ? null
    : buildEngraveSourceData({
        doc: ws.doc,
        marksByVerse: ws.marksByVerse,
        verseLookup: VERSE_BY_REF,
        translation: model.translation,
        mode: cardMode,
        targetNoteId: model.engraveNoteId,
        targetChapter: model.engraveChapter || model.currentChapter,
        targetPassageRef: model.engravePassageRef,
        includeAi: model.engraveIncludeAi,
      });

  const activeLabelSource = isLabelMode ? resolveEngraveLabelSource(model) : null;
  const hasLabelPreview = Boolean(model.engraveLabelSvgUrl);
  const canExportLabel =
    hasLabelPreview && !model.engraveLabelError && !model.engraveLabelRendering;
  const trimmedLabelQuery = model.engraveLabelQuery.trim();

  const hasSlides = model.engraveSlides.length > 0;
  const isMulti = model.engraveSlides.length > 1;
  const currentChapHasNotes = chapterHasNotes(ws, model.currentChapter);
  const currentChapLabel = humanRefLabel(model.currentChapter);
  const hasChapterAi =
    data !== null &&
    (data.hiddenAiCount > 0 ||
      data.chapterOverviewNotes.some((n) => n.blame.by.startsWith("ai:") && !n.blame.verifiedBy) ||
      data.chapterVerseNotes.some((n) => n.blame.by.startsWith("ai:") && !n.blame.verifiedBy));
  const shareTitle =
    data === null
      ? SCRIPTURE_LABEL_TITLE
      : isPassageMode && data.selectedPassage
        ? `${data.selectedPassage.refLabel} (${model.translation})`
        : model.engraveMode === "note" && data.selectedNote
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
        .class("engrave-modal", isLabelMode && model.engraveLabelDropActive && "is-drop-active")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr(
          "aria-label",
          isLabelMode
            ? SCRIPTURE_LABEL_TITLE
            : isPassageMode
              ? "Engrave passage"
              : "Engrave study notes",
        )
        .on("mousedown", Msg.Noop())
        .children(
          model.engraveNotice
            ? h.div
                .class("engrave-toast")
                .attr("role", "status")
                .attr("aria-live", "polite")
                .children(icon(h, I.check, 13), model.engraveNotice)
            : null,

          isLabelMode && model.engraveLabelDropActive
            ? h.div.class("nutrition-drop-veil").attr("aria-hidden", "true").children(
                icon(h, I.upload, 22),
                h.span.children("Drop .leaf file"),
              )
            : null,

          // Header Bar
          h.header.class("engrave-head").children(
            h.div.class("engrave-head-left").children(
              interleafBrandIcon(h, 20, "engrave"),
              h.h2.class("engrave-title").children("Engrave"),
            ),
            h.button
              .class("nav-ico-btn")
              .attr("type", "button")
              .attr("aria-label", "Close Engraver")
              .attr("title", "Close (Esc)")
              .on("click", Msg.CloseEngraver())
              .children(icon(h, I.close, 16)),
          ),

          // Body: Left controls + Right live preview
          h.div.class("engrave-body").children(
            // Left Control Rail
            h.aside.class("engrave-controls").children(
              // 1. Unified 4-scale scope: Passage | Note | Chapter | Label + Scope Context
              h.div.class("engrave-group").children(
                h.div
                  .class("engrave-seg")
                  .attr("role", "group")
                  .attr("aria-label", "Engrave scope")
                  .children(
                    ...SCOPE_TABS.map((tab) =>
                      h.button
                        .key(`escope:${tab.id}`)
                        .class("engrave-seg-btn", model.engraveMode === tab.id && "is-active")
                        .attr("type", "button")
                        .attr("aria-pressed", model.engraveMode === tab.id ? "true" : "false")
                        .on("click", Msg.SetEngraveMode({ mode: tab.id }))
                        .children(tab.label),
                    ),
                  ),

                isLabelMode && activeLabelSource
                  ? h.div.class("nutrition-source-bar").children(
                      h.span
                        .class("nutrition-source-name", activeLabelSource.isExternal && "is-file")
                        .attr("title", activeLabelSource.name)
                        .children(activeLabelSource.name),
                      activeLabelSource.isExternal
                        ? h.button
                            .class("nutrition-source-btn")
                            .attr("type", "button")
                            .attr("title", "Return to active study")
                            .on("click", Msg.ClearEngraveLabelExternalFile())
                            .children("Active study")
                        : null,
                      h.button
                        .class("nutrition-source-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Open external .leaf file")
                        .attr("title", "Engrave any .leaf file without changing your study")
                        .on("click", Msg.PickEngraveLabelFile())
                        .children(icon(h, I.upload, 12), "Open file"),
                    )
                  : isPassageMode && data
                    ? (() => {
                        const p = data.selectedPassage;
                        const chapKey = p?.chapterKey ?? data.chapterKey;
                        const maxV = p?.chapterVerseCount ?? 1;
                        const startV = p?.startVerse ?? 1;
                        const endV = p?.endVerse ?? startV;
                        const verseNums = Array.from({ length: maxV }, (_, idx) => idx + 1);
                        const maxEndV = Math.min(maxV, startV + 7);
                        const endVerseNums = Array.from(
                          { length: Math.max(1, maxEndV - startV + 1) },
                          (_, idx) => startV + idx,
                        );
                        return h.div.class("engrave-field is-stacked").children(
                          h.div.class("engrave-field-head").children(
                            h.label
                              .class("engrave-label")
                              .attr("for", "engrave-vstart-select")
                              .children("Passage"),
                            h.span.class("engrave-passage-chap").children(
                              p ? p.refLabel : data.chapterLabel,
                            ),
                          ),
                          h.div.class("engrave-verse-range").children(
                            h.select
                              .class("engrave-select")
                              .attr("id", "engrave-vstart-select")
                              .attr("aria-label", "Start verse")
                              .on("change", ({ value }) => {
                                const nextStart = Math.max(1, Math.min(maxV, Number(value) || 1));
                                const nextEnd = Math.max(nextStart, Math.min(nextStart + 7, endV));
                                return Msg.SetEngravePassageRef({
                                  ref:
                                    nextStart === nextEnd
                                      ? `${chapKey}.${nextStart}`
                                      : `${chapKey}.${nextStart}-${nextEnd}`,
                                });
                              })
                              .children(
                                ...verseNums.map((v) =>
                                  h.option
                                    .key(`evs:${v}`)
                                    .attr("value", String(v))
                                    .attr("selected", v === startV ? "selected" : undefined)
                                    .children(`v. ${v}`),
                                ),
                              ),
                            h.span.class("engrave-range-dash").attr("aria-hidden", "true").children("–"),
                            h.select
                              .class("engrave-select")
                              .attr("id", "engrave-vend-select")
                              .attr("aria-label", "End verse")
                              .on("change", ({ value }) => {
                                const nextEnd = Math.max(startV, Math.min(maxEndV, Number(value) || startV));
                                return Msg.SetEngravePassageRef({
                                  ref:
                                    startV === nextEnd
                                      ? `${chapKey}.${startV}`
                                      : `${chapKey}.${startV}-${nextEnd}`,
                                });
                              })
                              .children(
                                ...endVerseNums.map((v) =>
                                  h.option
                                    .key(`eve:${v}`)
                                    .attr("value", String(v))
                                    .attr("selected", v === endV ? "selected" : undefined)
                                    .children(`v. ${v}`),
                                ),
                              ),
                          ),
                        );
                      })()
                    : model.engraveMode === "note" && data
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
                      : data
                        ? h.div.class("engrave-field is-stacked").children(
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
                                          `${ch.label} (${ch.noteCount} ${ch.noteCount === 1 ? "note" : "notes"})`,
                                        ),
                                    ),
                                  )
                              : h.div
                                  .class("engrave-meta-bar")
                                  .children(`No notes in ${data.chapterLabel} yet`),
                          )
                        : null,

                !isLabelMode && !currentChapHasNotes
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
                          `Start notes on ${currentChapLabel}`,
                        ),
                        icon(h, I.chevRight, 12),
                      )
                  : null,
              ),

              // 1b. Label Filter + Saved Views (Label mode only)
              isLabelMode
                ? h.div.class("engrave-group").children(
                    h.div.class("engrave-field is-stacked").children(
                      h.label
                        .class("engrave-label")
                        .attr("for", "nutrition-ql-input")
                        .children("Filter"),
                      h.div.class("nutrition-input-wrap").children(
                        h.input
                          .class("nutrition-input is-mono", model.engraveLabelQuery.length > 0 && "has-clear")
                          .attr("id", "nutrition-ql-input")
                          .attr("type", "text")
                          .attr("spellcheck", "false")
                          .attr("autocomplete", "off")
                          .attr("placeholder", "#grace, ref in OT, date >= 2025")
                          .value(model.engraveLabelQuery)
                          .on("input", ({ value }) => Msg.SetEngraveLabelQuery({ value })),
                        model.engraveLabelQuery.length > 0
                          ? h.button
                              .class("nutrition-input-clear")
                              .attr("type", "button")
                              .attr("aria-label", "Clear filter")
                              .attr("title", "Clear filter")
                              .on("click", Msg.SetEngraveLabelQuery({ value: "" }))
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
                                trimmedLabelQuery.toLowerCase() === v.query.trim().toLowerCase();
                              return h.button
                                .key(`nsv:${v.id}`)
                                .class("engrave-chip", isSelected && "is-on")
                                .attr("type", "button")
                                .attr("aria-pressed", isSelected ? "true" : "false")
                                .attr("title", v.query)
                                .on(
                                  "click",
                                  Msg.SetEngraveLabelQuery({ value: isSelected ? "" : v.query }),
                                )
                                .children(isSelected ? icon(h, I.check, 11) : null, v.name);
                            }),
                          )
                      : null,

                    model.engraveLabelError
                      ? h.div.class("engrave-err").attr("role", "alert").children(model.engraveLabelError)
                      : null,
                  )
                : null,

              // 2. Shared Theme + Conditional Shape / Label Title & Privacy Embed
              h.div.class("engrave-group").children(
                h.div.class("engrave-field").children(
                  h.span.class("engrave-label").children("Theme"),
                  h.div
                    .class("engrave-seg is-auto-fit")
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
                            h.span.class(`engrave-swatch is-${t}`),
                            THEME_LABELS[t],
                          ),
                      ),
                    ),
                ),

                isLabelMode
                  ? h.div.class("engrave-field").children(
                      h.label
                        .class("engrave-label")
                        .attr("for", "nutrition-title-input")
                        .children("Title"),
                      h.input
                        .class("nutrition-input")
                        .attr("id", "nutrition-title-input")
                        .attr("type", "text")
                        .attr("placeholder", "From .leaf header")
                        .value(model.engraveLabelTitle)
                        .on("input", ({ value }) => Msg.SetEngraveLabelTitle({ value })),
                    )
                  : h.div.class("engrave-field").children(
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

                isLabelMode
                  ? h.button
                      .class("engrave-switch-row")
                      .attr("type", "button")
                      .attr("role", "switch")
                      .attr("aria-checked", model.engraveLabelEmbed ? "true" : "false")
                      .attr(
                        "title",
                        "Attach matching .leaf source inside the exported SVG or PNG so anyone can re-import it",
                      )
                      .on("click", Msg.ToggleEngraveLabelEmbed())
                      .children(
                        h.span.class("engrave-switch-label").children("Embed .leaf"),
                        h.span
                          .class("space-switch", model.engraveLabelEmbed && "is-on")
                          .attr("aria-hidden", "true")
                          .children(h.span.class("space-switch-thumb")),
                      )
                  : null,
              ),

              // 3. Content Toggles (note & chapter modes only)
              !isLabelMode && !isPassageMode && data
                ? h.div.class("engrave-group").children(
                    h.div.class("engrave-field is-stacked").children(
                      h.span.class("engrave-label").children("Include"),
                      h.div.class("engrave-switch-list").attr("role", "group").attr("aria-label", "Content").children(
                        h.button
                          .class("engrave-switch-row")
                          .attr("type", "button")
                          .attr("role", "switch")
                          .attr("aria-checked", model.engraveShowScripture ? "true" : "false")
                          .attr("title", "Show anchored Scripture excerpt and inline highlights above notes")
                          .on("click", Msg.ToggleEngraveFlag({ flag: "showScripture" }))
                          .children(
                            h.span.class("engrave-switch-label").children("Scripture"),
                            h.span
                              .class("space-switch", model.engraveShowScripture && "is-on")
                              .attr("aria-hidden", "true")
                              .children(h.span.class("space-switch-thumb")),
                          ),
                        h.button
                          .class("engrave-switch-row")
                          .attr("type", "button")
                          .attr("role", "switch")
                          .attr("aria-checked", model.engraveShowTags ? "true" : "false")
                          .attr("title", "Show #tags on notes")
                          .on("click", Msg.ToggleEngraveFlag({ flag: "showTags" }))
                          .children(
                            h.span.class("engrave-switch-label").children("Tags"),
                            h.span
                              .class("space-switch", model.engraveShowTags && "is-on")
                              .attr("aria-hidden", "true")
                              .children(h.span.class("space-switch-thumb")),
                          ),
                        h.button
                          .class("engrave-switch-row")
                          .attr("type", "button")
                          .attr("role", "switch")
                          .attr("aria-checked", model.engraveShowAuthor ? "true" : "false")
                          .attr("title", "Show author and date attribution")
                          .on("click", Msg.ToggleEngraveFlag({ flag: "showAuthor" }))
                          .children(
                            h.span.class("engrave-switch-label").children("Author"),
                            h.span
                              .class("space-switch", model.engraveShowAuthor && "is-on")
                              .attr("aria-hidden", "true")
                              .children(h.span.class("space-switch-thumb")),
                          ),
                        model.engraveMode === "chapter" && hasChapterAi
                          ? h.button
                              .class("engrave-switch-row")
                              .attr("type", "button")
                              .attr("role", "switch")
                              .attr("aria-checked", model.engraveIncludeAi ? "true" : "false")
                              .attr("title", "Include unverified AI-proposed notes in this chapter")
                              .on("click", Msg.ToggleEngraveFlag({ flag: "includeAi" }))
                              .children(
                                h.span.class("engrave-switch-label").children(
                                  data.hiddenAiCount > 0 ? `AI notes (+${data.hiddenAiCount})` : "AI notes",
                                ),
                                h.span
                                  .class("space-switch is-ai", model.engraveIncludeAi && "is-on")
                                  .attr("aria-hidden", "true")
                                  .children(h.span.class("space-switch-thumb")),
                              )
                          : null,
                      ),
                    ),
                  )
                : null,

              !isLabelMode && model.engraveError
                ? h.div.class("engrave-err").attr("role", "alert").children(model.engraveError)
                : null,

              // 4. Export Actions Toolbar
              isLabelMode
                ? h.div.class("engrave-actions").children(
                    h.div
                      .class("engrave-action-row")
                      .attr("role", "toolbar")
                      .attr("aria-label", "Export")
                      .children(
                        h.button
                          .class("engrave-btn-primary")
                          .attr("type", "button")
                          .attr("disabled", canExportLabel ? undefined : "true")
                          .attr("title", "Download standalone SVG")
                          .on("click", Msg.DownloadEngraveLabelSvg())
                          .children(icon(h, I.download, 14), "Download SVG"),
                        h.button
                          .class("nutrition-btn-outline")
                          .attr("type", "button")
                          .attr("disabled", canExportLabel ? undefined : "true")
                          .attr("title", "Download 2× PNG")
                          .on("click", Msg.DownloadEngraveLabelPng())
                          .children(icon(h, I.download, 14), "PNG"),
                        h.button
                          .class("engrave-btn-ico")
                          .attr("type", "button")
                          .attr("disabled", canExportLabel ? undefined : "true")
                          .attr("aria-label", "Copy SVG markup")
                          .attr("title", "Copy SVG markup")
                          .on("click", Msg.CopyEngraveLabelSvg())
                          .children(icon(h, I.copy, 15)),
                      ),

                    h.div.class("engrave-meta-bar").children(
                      h.div.class("engrave-meta-parts").children(
                        ...(model.engraveLabelRendering && !hasLabelPreview
                          ? [h.span.children("Engraving…")]
                          : (model.engraveLabelStats || "Ready")
                              .split("\n")
                              .filter(Boolean)
                              .map((part) => h.span.children(part))),
                      ),
                      model.engraveLabelEmbed
                        ? h.span.class("engrave-meta-embed").children(".leaf embedded")
                        : null,
                    ),
                  )
                : h.div.class("engrave-actions").children(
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
                      h.div.class("engrave-meta-parts").children(
                        ...(model.engraveRendering && !hasSlides
                          ? [h.span.children("Engraving…")]
                          : (model.engraveStats || "Ready")
                              .split("\n")
                              .filter(Boolean)
                              .map((part) => h.span.children(part))),
                      ),
                      h.span.children(".leaf embedded"),
                    ),
                  ),
            ),

            // Right Live Preview Stage
            isLabelMode
              ? h.div.class("engrave-stage-wrap").children(
                  model.engraveLabelSvgUrl
                    ? h.button
                        .class("engrave-zoom-btn")
                        .attr("type", "button")
                        .attr(
                          "aria-label",
                          model.engraveLabelZoomed
                            ? "Zoom out to fit full label"
                            : "Zoom in to actual size",
                        )
                        .attr("aria-pressed", model.engraveLabelZoomed ? "true" : "false")
                        .attr(
                          "title",
                          model.engraveLabelZoomed ? "Fit full label" : "Zoom in (1:1)",
                        )
                        .on("click", Msg.ToggleEngraveLabelZoom())
                        .children(icon(h, model.engraveLabelZoomed ? I.zoomOut : I.zoomIn, 15))
                    : null,
                  h.section
                    .class(
                      "engrave-stage is-single",
                      model.engraveLabelZoomed ? "is-label-zoomed" : "is-label-fit",
                      model.engraveLabelRendering && "is-rendering",
                    )
                    .attr("aria-label", `${SCRIPTURE_LABEL_TITLE} preview`)
                    .children(
                      model.engraveLabelSvgUrl
                        ? h.figure.class("engrave-card-frame").children(
                            h.img
                              .class("nutrition-svg-img")
                              .attr("src", model.engraveLabelSvgUrl)
                              .attr("alt", `${SCRIPTURE_LABEL_TITLE} preview`)
                              .attr(
                                "title",
                                model.engraveLabelZoomed
                                  ? "Click to fit full label"
                                  : "Click to zoom in",
                              )
                              .on("click", Msg.ToggleEngraveLabelZoom()),
                          )
                        : h.div.class("engrave-empty-stage").children(
                            model.engraveLabelRendering ? "Engraving…" : "Ready",
                          ),
                    ),
                )
              : h.section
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
                                  .attr("alt", `${sl.label} — engraved Interleaf card`)
                                  .attr("width", String(sl.logicalWidth))
                                  .attr("height", String(sl.logicalHeight)),
                              ),
                              isMulti
                                ? h.div.class("engrave-slide-bar").children(
                                    h.div.class("engrave-slide-meta").children(
                                      h.span.class("engrave-slide-index").children(
                                        `${sl.index + 1} / ${sl.total}`,
                                      ),
                                      h.span.class("engrave-slide-label").children(sl.label),
                                    ),
                                    h.div.class("engrave-slide-tools").children(
                                      canCopyImg
                                        ? h.button
                                            .class("engrave-slide-mini-btn is-ico")
                                            .attr("type", "button")
                                            .attr("aria-label", `Copy card ${sl.index + 1} PNG`)
                                            .attr("title", `Copy card ${sl.index + 1} PNG`)
                                            .on("click", Msg.CopyEngraveImage({ slideIndex: sl.index }))
                                            .children(icon(h, I.copy, 13))
                                        : null,
                                      h.button
                                        .class("engrave-slide-mini-btn is-ico")
                                        .attr("type", "button")
                                        .attr("aria-label", `Download card ${sl.index + 1} PNG`)
                                        .attr("title", `Download card ${sl.index + 1} PNG`)
                                        .on("click", Msg.DownloadEngrave({ slideIndex: sl.index }))
                                        .children(icon(h, I.download, 13)),
                                    ),
                                  )
                                : null,
                            ),
                          ),
                        )
                      : h.div.class("engrave-empty-stage").children(
                          model.engraveRendering
                            ? "Preparing card…"
                            : "Select a passage, note, or chapter to preview your engraved card.",
                        ),
                  ),
          ),
        ),
    );
}
