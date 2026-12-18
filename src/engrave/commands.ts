/**
 * Effect UI Commands & active-deck cache for Interleaf's Note Engraver.
 *
 * Keeps Blob / ObjectURL references out of Effect Schema `Model`, revokes superseded
 * ObjectURLs cleanly, and lazy-loads `card-renderer.ts` + `zip.ts` so the initial
 * Reader bundle pays zero overhead until the user opens the Engraver.
 */

import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { buildShareUrl } from "../core/share";
import { copyTextToClipboard, downloadBlobFile } from "../storage";
import type { RenderedEngraveDeck } from "./card-renderer";
import {
  buildEngravedLeafSlice,
  buildEngraveSourceData,
  type EngraveOptions,
} from "./model";
import { demoStudyProvider, loadBookBsb, loadBookKjv, VERSE_BY_REF } from "../demo-provider";
import { parseRef, type Translation } from "../core/bible";
import { getDerivedWorkspace, type OverlayLayer } from "../app/def";

let activeDeck: RenderedEngraveDeck | null = null;
let activeDeckSeq = 0;

export interface EngraveSlideViewData {
  readonly index: number;
  readonly total: number;
  readonly label: string;
  readonly url: string;
  readonly name: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
}

export interface EngraveRenderOutcome {
  readonly ok: boolean;
  readonly requestSeq: number;
  readonly slides: readonly EngraveSlideViewData[];
  readonly stats: string;
  readonly error: string | null;
}

const EngraveLayerArg = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
});

const EngraveOptionsArg = Schema.Struct({
  theme: Schema.Literals(["vermilion", "paper", "ink", "custom"]),
  customBg: Schema.String,
  shape: Schema.Literals(["fit", "portrait", "square", "story", "slide"]),
  font: Schema.Literals(["newsreader", "literata", "sans"]),
  textSize: Schema.Literals(["small", "auto", "large"]),
  corners: Schema.Literals(["square", "soft", "round"]),
  scale: Schema.Literals([2, 3]),
  grain: Schema.Boolean,
  foldRules: Schema.Boolean,
  showScripture: Schema.Boolean,
  showTags: Schema.Boolean,
  showAuthor: Schema.Boolean,
  includeAi: Schema.Boolean,
});

async function ensureBookHydratedForRefs(
  refs: readonly string[],
  translation: Translation,
): Promise<void> {
  const books = new Set<string>();
  for (const r of refs) {
    const p = parseRef(r);
    if (p) books.add(p.book);
  }
  const tasks: Array<Promise<unknown>> = [];
  for (const b of books) {
    tasks.push(loadBookBsb(b).catch(() => false));
    if (translation === "KJV") tasks.push(loadBookKjv(b).catch(() => false));
  }
  if (tasks.length > 0) await Promise.all(tasks);
}

export const RenderEngraveDeck = Command.make(
  "RenderEngraveDeck",
  {
    args: {
      requestSeq: Schema.Number,
      source: Schema.String,
      layers: Schema.Array(EngraveLayerArg),
      translation: Schema.Literals(["BSB", "KJV"]),
      mode: Schema.Literals(["passage", "note", "chapter"]),
      targetNoteId: Schema.NullOr(Schema.String),
      targetChapter: Schema.String,
      targetPassageRef: Schema.NullOr(Schema.String),
      options: EngraveOptionsArg,
    },
  },
  (args) =>
    Effect.promise<EngraveRenderOutcome>(async () => {
      try {
        const ws = getDerivedWorkspace(
          args.source,
          args.layers as readonly OverlayLayer[],
          args.translation,
        );
        // Hydrate Scripture verses for the target chapter/note/passage if not yet loaded
        const refsToHydrate: string[] = [args.targetChapter];
        if (args.targetPassageRef) refsToHydrate.push(args.targetPassageRef);
        if (args.targetNoteId) {
          const hit = ws.allNotes.find((n) => n.id === args.targetNoteId);
          if (hit) refsToHydrate.push(hit.ref);
        }
        await ensureBookHydratedForRefs(refsToHydrate, args.translation);

        const data = buildEngraveSourceData({
          doc: ws.doc,
          marksByVerse: ws.marksByVerse,
          verseLookup: VERSE_BY_REF,
          translation: args.translation,
          mode: args.mode,
          targetNoteId: args.targetNoteId,
          targetChapter: args.targetChapter,
          targetPassageRef: args.targetPassageRef,
          includeAi: args.options.includeAi,
        });

        const renderer = await import("./card-renderer");
        const rendered = await renderer.renderEngravedDeck(data, args.options as EngraveOptions);

        // If a newer request already finished, discard this stale deck cleanly
        if (args.requestSeq < activeDeckSeq) {
          renderer.revokeRenderedDeck(rendered);
          return {
            ok: false,
            requestSeq: args.requestSeq,
            slides: [],
            stats: "",
            error: null,
          };
        }

        const prev = activeDeck;
        activeDeck = rendered;
        activeDeckSeq = args.requestSeq;
        if (prev) {
          // Delay revoking previous Object URLs by one animation frame so the live <img> swaps without flicker
          setTimeout(() => renderer.revokeRenderedDeck(prev), 250);
        }

        return {
          ok: true,
          requestSeq: args.requestSeq,
          slides: rendered.slides.map((s) => ({
            index: s.index,
            total: s.total,
            label: s.label,
            url: s.url,
            name: s.name,
            widthPx: s.widthPx,
            heightPx: s.heightPx,
            logicalWidth: s.logicalWidth,
            logicalHeight: s.logicalHeight,
          })),
          stats: rendered.statsText,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          requestSeq: args.requestSeq,
          slides: [],
          stats: "",
          error: err instanceof Error ? err.message : "Could not render note card.",
        };
      }
    }),
);

export const ClearEngraveDeckCache = Command.make("ClearEngraveDeckCache", {}, () =>
  Effect.promise(async () => {
    const prev = activeDeck;
    activeDeck = null;
    if (prev) {
      const renderer = await import("./card-renderer");
      renderer.revokeRenderedDeck(prev);
    }
    return Component.noop;
  }),
);

export const DownloadEngraveDeck = Command.make(
  "DownloadEngraveDeck",
  { args: { slideIndex: Schema.NullOr(Schema.Number) } },
  ({ slideIndex }) =>
    Effect.promise<string>(async () => {
      const deck = activeDeck;
      if (!deck || deck.slides.length === 0) return "No card ready to download";

      if (slideIndex !== null) {
        const target = deck.slides[slideIndex];
        if (!target) return "Card not found";
        downloadBlobFile(target.name, new Uint8Array(await target.blob.arrayBuffer()), "image/png");
        return `Saved ${target.name}`;
      }

      if (deck.slides.length === 1) {
        const only = deck.slides[0];
        downloadBlobFile(only.name, new Uint8Array(await only.blob.arrayBuffer()), "image/png");
        return "PNG downloaded";
      }

      const { zipPngCards } = await import("./zip");
      const zipBlob = await zipPngCards(deck.slides.map((s) => ({ name: s.name, blob: s.blob })));
      downloadBlobFile(`${deck.fileBase}.zip`, new Uint8Array(await zipBlob.arrayBuffer()), "application/zip");
      return `Downloaded ${deck.slides.length} cards (.zip)`;
    }),
);

export const CopyEngraveImage = Command.make(
  "CopyEngraveImage",
  { args: { slideIndex: Schema.Number } },
  ({ slideIndex }) =>
    Effect.promise<string>(async () => {
      const deck = activeDeck;
      const target = deck?.slides[slideIndex];
      if (!target) return "No card ready to copy";
      const { copyPngBlobToClipboard } = await import("./card-renderer");
      const ok = await copyPngBlobToClipboard(target.blob);
      return ok ? (deck.slides.length > 1 ? `Card ${slideIndex + 1} copied` : "Image copied") : "Clipboard image copy unavailable in this browser";
    }),
);

export const CopyEngraveShareLink = Command.make(
  "CopyEngraveShareLink",
  {
    args: {
      source: Schema.String,
      layers: Schema.Array(EngraveLayerArg),
      translation: Schema.Literals(["BSB", "KJV"]),
      mode: Schema.Literals(["passage", "note", "chapter"]),
      targetNoteId: Schema.NullOr(Schema.String),
      targetChapter: Schema.String,
      targetPassageRef: Schema.NullOr(Schema.String),
      includeAi: Schema.Boolean,
    },
  },
  (args) =>
    Effect.promise<string>(async () => {
      const ws = getDerivedWorkspace(
        args.source,
        args.layers as readonly OverlayLayer[],
        args.translation,
      );
      const data = buildEngraveSourceData({
        doc: ws.doc,
        marksByVerse: ws.marksByVerse,
        verseLookup: VERSE_BY_REF,
        translation: args.translation,
        mode: args.mode,
        targetNoteId: args.targetNoteId,
        targetChapter: args.targetChapter,
        targetPassageRef: args.targetPassageRef,
        includeAi: args.includeAi,
      });
      const leaf = buildEngravedLeafSlice(data);
      const origin =
        typeof window !== "undefined" && window.location?.origin
          ? window.location.origin
          : "https://interleaf.dpshade.workers.dev";
      const built = await buildShareUrl(leaf, origin);
      if (built.tooLarge) {
        return "Selection too large for URL link — download PNG instead";
      }
      const ok = await copyTextToClipboard(built.url);
      return ok ? "Read-only link copied" : "Could not copy link";
    }),
);

export const NativeShareEngraveDeck = Command.make(
  "NativeShareEngraveDeck",
  { args: { title: Schema.String } },
  ({ title }) =>
    Effect.promise<string>(async () => {
      const deck = activeDeck;
      if (!deck || deck.slides.length === 0) return "";
      const { sharePngSlidesNative } = await import("./card-renderer");
      const ok = await sharePngSlidesNative(deck.slides, title);
      return ok ? "Shared" : "";
    }),
);

export const FlashEngraveNotice = Command.make("FlashEngraveNotice", {}, () =>
  Effect.promise(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    return null;
  }),
);

export { demoStudyProvider };
