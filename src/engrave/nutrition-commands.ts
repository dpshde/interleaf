/**
 * Effect UI Commands & module-scoped SVG/PNG cache for the Scripture Label micro-app.
 *
 * Keeps Blob / ObjectURLs and SVG strings out of Effect Schema `Model`, revokes superseded
 * ObjectURLs cleanly, rasterizes 2× Retina PNGs on demand, and embeds canonical QL-sliced
 * `.leaf` into PNG `iTXt` ONLY when the user explicitly turns `Embed .leaf` ON.
 */

import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { formatDocument } from "../core/format";
import { parseDocument } from "../core/parser";
import { slugifyFilename } from "../core/share";
import {
  demoStudyProvider,
  isFullBsbLoaded,
  loadFullBsbCorpus,
  loadKjvTranslation,
} from "../demo-provider";
import { downloadBlobFile } from "../storage";
import { embedLeafInPng, extractLeafFromPng } from "./png-meta";
import {
  engraveScriptureLabelSvg,
  initScriptureLabelWasm,
  type ScriptureLabelTheme,
  sliceLeafForScriptureLabel,
} from "./scripture-label-wasm";

interface RenderedNutritionArtifact {
  readonly svg: string;
  readonly url: string | null;
  readonly width: number;
  readonly height: number;
  readonly fileBase: string;
  readonly embedLeaf: string;
  readonly embed: boolean;
}

let activeArtifact: RenderedNutritionArtifact | null = null;
let activeArtifactSeq = 0;

function revokeObjectUrl(url: string | null): void {
  if (!url || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already-revoked URLs
  }
}

export interface NutritionRenderOutcome {
  readonly ok: boolean;
  readonly requestSeq: number;
  readonly url: string | null;
  readonly stats: string;
  readonly error: string | null;
}

export const RenderNutritionLabel = Command.make(
  "RenderNutritionLabel",
  {
    args: {
      requestSeq: Schema.Number,
      source: Schema.String,
      titleOverride: Schema.String,
      query: Schema.String,
      translation: Schema.Literals(["BSB", "KJV"]),
      theme: Schema.Literals(["paper", "ink", "vermilion"]),
      embed: Schema.Boolean,
    },
  },
  (args) =>
    Effect.promise<NutritionRenderOutcome>(async () => {
      try {
        await initScriptureLabelWasm();

        const trimmedQuery = args.query.trim();
        if (trimmedQuery.length > 0 && typeof window !== "undefined") {
          if (!isFullBsbLoaded()) {
            await loadFullBsbCorpus().catch(() => false);
          }
          if (args.translation === "KJV") {
            await loadKjvTranslation().catch(() => false);
          }
        }

        const sliced = sliceLeafForScriptureLabel(
          args.source,
          trimmedQuery,
          args.translation,
          demoStudyProvider,
        );
        if (!sliced.ok) {
          return {
            ok: false,
            requestSeq: args.requestSeq,
            url: null,
            stats: "",
            error: sliced.error ?? "Invalid QL query.",
          };
        }

        const rendered = engraveScriptureLabelSvg({
          source: sliced.slicedLeaf,
          titleOverride: args.titleOverride,
          scopeLabel: sliced.scopeLabel,
          theme: args.theme as ScriptureLabelTheme,
          embed: args.embed,
        });

        if (args.requestSeq < activeArtifactSeq) {
          return {
            ok: false,
            requestSeq: args.requestSeq,
            url: null,
            stats: "",
            error: null,
          };
        }

        const url =
          typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(new Blob([rendered.svg], { type: "image/svg+xml;charset=utf-8" }))
            : null;

        const docTitle =
          args.titleOverride.trim() ||
          parseDocument(sliced.slicedLeaf).header.title ||
          "scripture-label";
        const slug = slugifyFilename(docTitle);
        const fileBase = `interleaf-${slug}-${args.theme}`;
        const embedLeaf = args.embed ? formatDocument(sliced.slicedLeaf) : "";

        const prevUrl = activeArtifact?.url ?? null;
        activeArtifact = {
          svg: rendered.svg,
          url,
          width: rendered.width,
          height: rendered.height,
          fileBase,
          embedLeaf,
          embed: args.embed,
        };
        activeArtifactSeq = args.requestSeq;
        if (prevUrl) {
          setTimeout(() => revokeObjectUrl(prevUrl), 250);
        }

        const kb = (rendered.svgBytes / 1024).toFixed(1);
        return {
          ok: true,
          requestSeq: args.requestSeq,
          url,
          stats: `${rendered.width} × ${rendered.height} · ${kb} KB`,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          requestSeq: args.requestSeq,
          url: null,
          stats: "",
          error: err instanceof Error ? err.message : "Could not engrave Scripture Label.",
        };
      }
    }),
);

export const ClearNutritionLabelCache = Command.make("ClearNutritionLabelCache", {}, () =>
  Effect.sync(() => {
    const prevUrl = activeArtifact?.url ?? null;
    activeArtifact = null;
    revokeObjectUrl(prevUrl);
    return Component.noop;
  }),
);

export const DownloadNutritionSvgCmd = Command.make("DownloadNutritionSvgCmd", {}, () =>
  Effect.sync<string>(() => {
    const art = activeArtifact;
    if (!art) return "No label ready to download";
    const bytes = new TextEncoder().encode(art.svg);
    downloadBlobFile(`${art.fileBase}.svg`, bytes, "image/svg+xml;charset=utf-8");
    return art.embed ? "SVG downloaded (.leaf embedded)" : "SVG downloaded";
  }),
);

async function rasterizeSvgToPng2x(
  svg: string,
  width: number,
  height: number,
): Promise<Uint8Array> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("Canvas rasterization is unavailable in this environment.");
  }
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = "async";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode SVG for PNG export."));
      el.src = svgUrl;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context is unavailable.");
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error("Could not encode PNG image."));
      }, "image/png");
    });
    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    revokeObjectUrl(svgUrl);
  }
}

export const DownloadNutritionPngCmd = Command.make("DownloadNutritionPngCmd", {}, () =>
  Effect.promise<string>(async () => {
    const art = activeArtifact;
    if (!art) return "No label ready to download";
    try {
      const rawPng = await rasterizeSvgToPng2x(art.svg, art.width, art.height);
      const finalPng =
        art.embed && art.embedLeaf.trim().length > 0
          ? embedLeafInPng(rawPng, art.embedLeaf)
          : rawPng;
      downloadBlobFile(`${art.fileBase}.png`, finalPng, "image/png");
      return art.embed ? "2× PNG downloaded (.leaf embedded)" : "2× PNG downloaded";
    } catch (err) {
      return err instanceof Error ? err.message : "Could not export PNG";
    }
  }),
);

export const CopyNutritionSvgCmd = Command.make("CopyNutritionSvgCmd", {}, () =>
  Effect.promise<string>(async () => {
    const art = activeArtifact;
    if (!art) return "No label ready to copy";
    try {
      if (!navigator.clipboard?.writeText) {
        return "Clipboard copy unavailable in this browser";
      }
      await navigator.clipboard.writeText(art.svg);
      return "SVG copied";
    } catch {
      return "Clipboard copy unavailable in this browser";
    }
  }),
);

export const PickNutritionLeafFileCmd = Command.make("PickNutritionLeafFileCmd", {}, () =>
  Effect.promise<{ readonly filename: string; readonly content: string } | null>(async () => {
    if (typeof document === "undefined") return null;
    return await new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".leaf,.txt,text/plain,.png,image/png";
      let settled = false;
      const done = (val: { readonly filename: string; readonly content: string } | null) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        if (!file) {
          done(null);
          return;
        }
        void (async () => {
          try {
            const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
            if (isPng) {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const extracted = extractLeafFromPng(bytes);
              if (extracted) {
                done({
                  filename: file.name.replace(/\.png$/i, ".leaf"),
                  content: extracted,
                });
                return;
              }
              done(null);
              return;
            }
            const content = await file.text();
            done({ filename: file.name, content });
          } catch {
            done(null);
          }
        })();
      });
      input.addEventListener("cancel", () => done(null));
      input.click();
    });
  }),
);

export const FlashNutritionNotice = Command.make("FlashNutritionNotice", {}, () =>
  Effect.promise(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    return null;
  }),
);
