/**
 * Pure typographic Uncut Washi Sheet Canvas 2D renderer for Interleaf's Note Engraver.
 *
 * - Draws directly at retina resolution (`2×` or `3×`) on-device with zero server calls.
 * - Uses Interleaf's real kozo paper plates (`assets/plates/washi-cream.png` &
 *   `vermilion-kozo.png`) plus deterministic fine paper/sumi grain for Ink and Custom grounds.
 * - Renders architectural fold creases, Vermilion register ticks, inline translucent highlight
 *   washes, outline bullets, inline `[[REF]]` & Strong's spans, strict human–AI provenance
 *   badges, and the geometric Interleaf crease mark in the colophon footer.
 */

import washiCreamUrl from "../../assets/plates/washi-cream.webp";
import vermilionKozoUrl from "../../assets/plates/vermilion-kozo.webp";
import { ensureFontStylesheet } from "../study-tools-loader";
import {
  layoutEngravedDeck,
  resolveFontFamilyCss,
  type CardElement,
  type CardSlideLayout,
  type FontStyleSpec,
  type TextMeasurer,
  type WrappedLine,
} from "./layout";
import {
  buildEngravedLeafSlice,
  buildEngraveFileBase,
  ENGRAVE_SCALE,
  resolveCardPalette,
  type CardPalette,
  type EngraveFont,
  type EngraveOptions,
  type EngraveSourceData,
} from "./model";
import { embedLeafInPng } from "./png-meta";

export interface RenderedEngraveSlide {
  readonly index: number;
  readonly total: number;
  readonly label: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly name: string;
  readonly blob: Blob;
  readonly url: string;
}

export interface RenderedEngraveDeck {
  readonly slides: readonly RenderedEngraveSlide[];
  readonly noteCount: number;
  readonly fileBase: string;
  readonly statsText: string;
}

// ---------------------------------------------------------------------------
// Asset caches: Kozo paper plates & deterministic procedural grain tile
// ---------------------------------------------------------------------------

const plateCache = new Map<"cream" | "vermilion", Promise<HTMLImageElement | null>>();
let proceduralGrainCanvas: HTMLCanvasElement | null = null;
let measureCtx: CanvasRenderingContext2D | null = null;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function getKozoPlate(kind: "cream" | "vermilion"): Promise<HTMLImageElement | null> {
  const existing = plateCache.get(kind);
  if (existing) return existing;
  const p = loadImage(kind === "cream" ? washiCreamUrl : vermilionKozoUrl);
  plateCache.set(kind, p);
  return p;
}

/** Deterministic fine mineral/paper grain tile (256×256) for Ink & Custom grounds. */
function getProceduralGrainTile(): HTMLCanvasElement | null {
  if (proceduralGrainCanvas) return proceduralGrainCanvas;
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  // Deterministic Mulberry32 PRNG — fine balanced paper texture with zero flicker
  let state = 0x453a3eff;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < d.length; i += 4) {
    // Triangular distribution around mid-grey for soft filmic grain
    const v = Math.round(((nextRand() + nextRand()) * 0.5) * 255);
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  proceduralGrainCanvas = canvas;
  return canvas;
}

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx;
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 4;
  measureCtx = c.getContext("2d");
  return measureCtx;
}

function cssFontString(font: FontStyleSpec, readingFont: EngraveFont): string {
  const italic = font.italic ? "italic " : "";
  const family = resolveFontFamilyCss(font.family, readingFont);
  return `${italic}${font.weight} ${font.size}px ${family}`;
}

async function ensureFontsReady(readingFont: EngraveFont): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  if (readingFont === "literata") {
    ensureFontStylesheet("literata");
  }
  const loads: Array<Promise<unknown>> = [
    document.fonts.load('400 18px "Newsreader"'),
    document.fonts.load('600 24px "Newsreader"'),
    document.fonts.load('italic 400 16px "Newsreader"'),
    document.fonts.load('400 14px "Source Sans 3"'),
    document.fonts.load('600 14px "Source Sans 3"'),
    document.fonts.load('400 12px "Helix Mono"'),
    document.fonts.load('500 12px "Helix Mono"'),
    document.fonts.load('600 12px "Helix Mono"'),
  ];
  if (readingFont === "literata") {
    loads.push(
      document.fonts.load('400 18px "Literata"'),
      document.fonts.load('italic 400 16px "Literata"'),
    );
  }
  await Promise.race([
    Promise.allSettled(loads).then(() => document.fonts.ready),
    new Promise((resolve) => setTimeout(resolve, 650)),
  ]);
}

function makeCanvasMeasurer(readingFont: EngraveFont): TextMeasurer {
  const ctx = getMeasureContext();
  if (!ctx) {
    return (text, font) => text.length * font.size * 0.52;
  }
  return (text, font) => {
    ctx.font = cssFontString(font, readingFont);
    return ctx.measureText(text).width;
  };
}

// ---------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  trackingPx: number,
  align: "left" | "right" = "left",
): number {
  if (!text) return 0;
  if (Math.abs(trackingPx) < 0.05) {
    const w = ctx.measureText(text).width;
    ctx.fillText(text, align === "right" ? x - w : x, y);
    return w;
  }
  const chars = Array.from(text);
  let total = 0;
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  for (let i = 0; i < widths.length; i++) {
    total += widths[i] + (i < widths.length - 1 ? trackingPx : 0);
  }
  let curX = align === "right" ? x - total : x;
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], curX, y);
    curX += widths[i] + trackingPx;
  }
  return total;
}

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  trackingPx = 0,
): string {
  const measure = (s: string) =>
    ctx.measureText(s).width + Math.max(0, Array.from(s).length - 1) * trackingPx;
  if (measure(text) <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && measure(`${chars.join("")}…`) > maxWidth) {
    chars.pop();
  }
  return `${chars.join("").trimEnd()}…`;
}

/** Draws the canonical 9I Interleaf fountain-pen nib brand mark in pure vector Canvas 2D. */
function drawInterleafMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  _palette: CardPalette,
): void {
  const s = size / 100;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  // Fold-White rounded tile
  ctx.beginPath();
  ctx.roundRect(0, 0, 100, 100, 22);
  ctx.fillStyle = "#F8F6E7";
  ctx.fill();

  // Rotated +14° fountain-pen nib
  ctx.save();
  ctx.translate(-0.34 + 50, 0.15 + 50);
  ctx.rotate((14 * Math.PI) / 180);
  ctx.translate(-50, -50);

  // Sumi ferrule collar
  ctx.beginPath();
  ctx.moveTo(36, 15);
  ctx.arcTo(36, 12, 61, 12, 3);
  ctx.arcTo(64, 12, 64, 18.7, 3);
  ctx.arcTo(64, 20.5, 37.8, 20.5, 1.8);
  ctx.arcTo(36, 20.5, 36, 15, 1.8);
  ctx.closePath();
  ctx.fillStyle = "#1B1A18";
  ctx.fill();

  // Clipped faceted nib silhouette
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(35.947, 25.383);
  ctx.arcTo(36.5, 24, 63.5, 24, 2.2);
  ctx.arcTo(63.5, 24, 73.5, 49, 2.2);
  ctx.arcTo(73.5, 49, 50, 88.5, 3.6);
  ctx.arcTo(50, 88.5, 26.5, 49, 2.2);
  ctx.arcTo(26.5, 49, 36.5, 24, 3.6);
  ctx.closePath();
  ctx.clip();

  // Two-tone Vermilion upper facets + 14k Gold tip
  ctx.beginPath();
  ctx.moveTo(15, 20);
  ctx.lineTo(50, 20);
  ctx.lineTo(50, 69);
  ctx.lineTo(15, 63.5);
  ctx.closePath();
  ctx.fillStyle = "#C33D29";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(50, 20);
  ctx.lineTo(85, 20);
  ctx.lineTo(85, 63.5);
  ctx.lineTo(50, 69);
  ctx.closePath();
  ctx.fillStyle = "#942818";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(15, 63.5);
  ctx.lineTo(50, 69);
  ctx.lineTo(85, 63.5);
  ctx.lineTo(50, 92);
  ctx.closePath();
  ctx.fillStyle = "#C9A24E";
  ctx.fill();

  // Fold-White chevron crease
  ctx.beginPath();
  ctx.moveTo(20, 63.5);
  ctx.lineTo(50, 69);
  ctx.lineTo(80, 63.5);
  ctx.strokeStyle = "#F8F6E7";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Negative-space flame-leaf breather (75% scale around (50, 46.5))
  ctx.save();
  ctx.translate(50, 46.5);
  ctx.scale(0.75, 0.75);
  ctx.translate(-50, -46.5);
  ctx.beginPath();
  ctx.moveTo(51.5, 30.5);
  ctx.bezierCurveTo(56.2, 37.5, 59, 43, 58.8, 49);
  ctx.bezierCurveTo(58.6, 54.8, 54.6, 58.4, 50, 59.4);
  ctx.bezierCurveTo(44.8, 58.4, 40.8, 54.4, 41.2, 48.5);
  ctx.bezierCurveTo(41.4, 45.5, 42.4, 43, 43.8, 41.2);
  ctx.bezierCurveTo(43.8, 44, 45, 45.2, 45.6, 45.4);
  ctx.bezierCurveTo(45.2, 41.2, 47.6, 35.5, 51.5, 30.5);
  ctx.closePath();
  ctx.fillStyle = "#F8F6E7";
  ctx.fill();
  ctx.restore();

  // Tapered nib slit
  ctx.beginPath();
  ctx.moveTo(48.4, 53.63);
  ctx.lineTo(51.6, 53.63);
  ctx.lineTo(51.0, 90);
  ctx.lineTo(49.0, 90);
  ctx.closePath();
  ctx.fillStyle = "#F8F6E7";
  ctx.fill();

  ctx.restore();
  ctx.restore();

  // Hairline tile border
  ctx.beginPath();
  ctx.roundRect(0.75, 0.75, 98.5, 98.5, 21.25);
  ctx.strokeStyle = "rgba(26,26,26,0.12)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.restore();
}

/** Draws subtle architectural Washi fold lines: left binding crease, subtle paper-fold margin, and cover cross-crease. */
function drawFoldRules(
  ctx: CanvasRenderingContext2D,
  slide: CardSlideLayout,
  palette: CardPalette,
): void {
  ctx.save();
  const gutterX = slide.width >= 900 ? 28 : 22;

  // 1. Subtle binding-margin leaf fold wash along the left edge (evoking a bound interleaved leaf)
  ctx.fillStyle = palette.isDark ? "rgba(248, 246, 231, 0.025)" : "rgba(26, 26, 26, 0.022)";
  ctx.fillRect(0, 0, gutterX, slide.height);

  // Crisp vertical binding crease hairline
  ctx.strokeStyle = palette.foldCrease;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gutterX + 0.5, 0);
  ctx.lineTo(gutterX + 0.5, slide.height);
  ctx.stroke();

  // Quiet Vermilion / accent vertical register bar aligned with the opening masthead
  const masthead = slide.elements.find(
    (e) => e.kind === "eyebrow" || e.kind === "title" || e.kind === "noteHead",
  );
  const regH = slide.isCover ? 48 : 30;
  const regY = masthead
    ? Math.max(
        slide.paddingY,
        Math.min(slide.footer.ruleY - regH - 12, Math.round(masthead.y - 14)),
      )
    : slide.paddingY + 2;
  ctx.fillStyle = palette.accent;
  ctx.fillRect(gutterX - 1, regY, 2.5, regH);

  // Subtle horizontal & diagonal architectural crease hairlines on Chapter Cover cards
  if (slide.isCover) {
    ctx.strokeStyle = palette.foldCrease;
    ctx.lineWidth = 1;
    // Quiet diagonal crease across upper-right corner (echoing Uncut Washi Sheet)
    const cx = slide.width - slide.paddingX;
    ctx.beginPath();
    ctx.moveTo(cx - 120, 0);
    ctx.lineTo(slide.width, 120);
    ctx.moveTo(slide.width - 68, 0);
    ctx.lineTo(slide.width - 68, 68);
    ctx.lineTo(slide.width, 68);
    ctx.stroke();
  }

  ctx.restore();
}

function drawWrappedLines(
  ctx: CanvasRenderingContext2D,
  lines: readonly WrappedLine[],
  startX: number,
  startY: number,
  baseFont: FontStyleSpec,
  lineHeight: number,
  readingFont: EngraveFont,
  palette: CardPalette,
  baseColor: string,
): void {
  const ascentOffset = baseFont.size * 0.84;

  for (let lIdx = 0; lIdx < lines.length; lIdx++) {
    const line = lines[lIdx];
    const baselineY = startY + lIdx * lineHeight + ascentOffset;
    let curX = startX;

    for (const run of line.runs) {
      if (run.kind === "verseNum") {
        const numFont: FontStyleSpec = {
          family: "mono",
          size: Math.max(9.5, baseFont.size * 0.64),
          weight: 600,
        };
        ctx.font = cssFontString(numFont, readingFont);
        ctx.fillStyle = palette.inkFaint;
        ctx.fillText(run.text, curX, baselineY - baseFont.size * 0.28);
        curX += run.width;
        continue;
      }

      if (run.kind === "ref" || run.kind === "strongs") {
        const monoFont: FontStyleSpec = {
          family: "mono",
          size: baseFont.size * 0.84,
          weight: 500,
        };
        ctx.font = cssFontString(monoFont, readingFont);
        ctx.fillStyle = run.kind === "ref" ? palette.accentInk : palette.inkSoft;
        ctx.fillText(run.text, curX, baselineY);
        if (run.kind === "ref") {
          ctx.save();
          ctx.strokeStyle = palette.accentInk;
          ctx.globalAlpha = 0.34;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(curX, baselineY + 2.5);
          ctx.lineTo(curX + run.width, baselineY + 2.5);
          ctx.stroke();
          ctx.restore();
        }
        curX += run.width;
        continue;
      }

      // Highlight wash / underline behind or beneath Scripture phrases
      if (run.highlight) {
        if (run.highlight === "underline") {
          ctx.save();
          ctx.strokeStyle = palette.highlights.underline;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(curX, baselineY + 2.5);
          ctx.lineTo(curX + run.width, baselineY + 2.5);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.save();
          ctx.fillStyle = palette.highlights[run.highlight];
          ctx.fillRect(
            curX - 1.5,
            baselineY - baseFont.size * 0.86,
            run.width + 3,
            baseFont.size * 1.14,
          );
          ctx.restore();
        }
      }

      const runFont: FontStyleSpec =
        run.bold || run.italic
          ? {
              ...baseFont,
              weight: run.bold ? (baseFont.weight >= 600 ? 700 : 600) : baseFont.weight,
              italic: run.italic || baseFont.italic,
            }
          : baseFont;
      ctx.font = cssFontString(runFont, readingFont);
      ctx.fillStyle = baseColor;
      ctx.fillText(run.text, curX, baselineY);
      curX += run.width;
    }
  }
}

function drawElement(
  ctx: CanvasRenderingContext2D,
  el: CardElement,
  readingFont: EngraveFont,
  palette: CardPalette,
): void {
  switch (el.kind) {
    case "eyebrow": {
      const font: FontStyleSpec = { family: "mono", size: el.size, weight: 500 };
      ctx.font = cssFontString(font, readingFont);
      const tracking = el.size * 0.08;
      let rightWidth = 0;
      if (el.rightText && el.rightX !== undefined) {
        ctx.fillStyle = palette.inkFaint;
        rightWidth = drawTrackedText(ctx, el.rightText, el.rightX, el.y, el.size * 0.04, "right");
      }
      ctx.fillStyle = palette.inkSoft;
      const maxLeftW =
        el.rightX !== undefined ? Math.max(80, el.rightX - el.x - rightWidth - 16) : 9999;
      const safeLeft = truncateToWidth(ctx, el.text, maxLeftW, tracking);
      drawTrackedText(ctx, safeLeft, el.x, el.y, tracking, "left");
      return;
    }

    case "title": {
      const font: FontStyleSpec = { family: "serif", size: el.size, weight: 600 };
      drawWrappedLines(
        ctx,
        el.lines,
        el.x,
        el.y,
        font,
        el.lineHeight,
        readingFont,
        palette,
        el.accent ? palette.accentInk : palette.ink,
      );
      return;
    }

    case "subtitle": {
      const font: FontStyleSpec = { family: "serif", size: el.size, weight: 400 };
      drawWrappedLines(
        ctx,
        el.lines,
        el.x,
        el.y,
        font,
        el.lineHeight,
        readingFont,
        palette,
        palette.inkSoft,
      );
      return;
    }

    case "rule": {
      ctx.save();
      if (el.tone === "accent") {
        ctx.fillStyle = palette.accent;
        ctx.fillRect(el.x, el.y, el.width, el.thickness);
      } else {
        ctx.fillStyle = palette.rule;
        ctx.fillRect(el.x, el.y, el.width, el.thickness);
        if (el.accentTickWidth && el.accentTickWidth > 0) {
          ctx.fillStyle = palette.accent;
          ctx.fillRect(el.x, el.y - 0.5, el.accentTickWidth, 2);
        }
      }
      ctx.restore();
      return;
    }

    case "scripture": {
      ctx.save();
      // Quiet inset paper block with square 2px Vermilion margin rule (DESIGN.md §1 rule 6)
      ctx.fillStyle = palette.insetBg;
      ctx.fillRect(el.x, el.y, el.width, el.height);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(el.barX, el.y, 2, el.height);

      const quoteFont: FontStyleSpec = {
        family: "serif",
        size: el.size,
        weight: 400,
        italic: true,
      };
      drawWrappedLines(
        ctx,
        el.lines,
        el.x + 15,
        el.y + 11,
        quoteFont,
        el.lineHeight,
        readingFont,
        palette,
        palette.ink,
      );

      // Quiet translation mark
      const trFont: FontStyleSpec = { family: "mono", size: 9.5, weight: 500 };
      ctx.font = cssFontString(trFont, readingFont);
      ctx.fillStyle = palette.inkFaint;
      drawTrackedText(ctx, el.trLabel.toUpperCase(), el.x + 15, el.trY, 0.6, "left");
      ctx.restore();
      return;
    }

    case "noteHead": {
      const refFont: FontStyleSpec = { family: "serif", size: el.size, weight: 600 };
      ctx.font = cssFontString(refFont, readingFont);
      ctx.fillStyle = palette.accentInk;
      const headText = el.continuation ? `${el.refLabel} (cont.)` : el.refLabel;
      ctx.fillText(headText, el.x, el.y);

      const canonFont: FontStyleSpec = { family: "mono", size: 10.5, weight: 500 };
      ctx.font = cssFontString(canonFont, readingFont);
      ctx.fillStyle = palette.inkFaint;
      drawTrackedText(ctx, el.canonRef, el.rightX, el.y - 1, 0.2, "right");
      return;
    }

    case "noteLines": {
      if (el.bulletMarker && el.bulletX !== undefined) {
        const bFont: FontStyleSpec = { family: "mono", size: el.size * 0.85, weight: 600 };
        ctx.font = cssFontString(bFont, readingFont);
        ctx.fillStyle = palette.accentInk;
        ctx.fillText(el.bulletMarker, el.bulletX, el.y + el.size * 0.84);
      }
      const bodyFont: FontStyleSpec = { family: "serif", size: el.size, weight: 400 };
      drawWrappedLines(
        ctx,
        el.lines,
        el.x,
        el.y,
        bodyFont,
        el.lineHeight,
        readingFont,
        palette,
        palette.ink,
      );
      return;
    }

    case "metaRow": {
      ctx.save();
      const monoFont: FontStyleSpec = { family: "mono", size: el.size, weight: 500 };
      ctx.font = cssFontString(monoFont, readingFont);
      let curX = el.x;
      const maxRight = el.x + el.maxWidth;

      // Render tags
      for (const tag of el.tags) {
        const w = ctx.measureText(tag).width;
        if (curX + w > maxRight) break;
        ctx.fillStyle = palette.accentInk;
        ctx.fillText(tag, curX, el.y);
        curX += w + 10;
      }

      // Render strict AI provenance badge when present (never blurs human & AI!)
      if (el.aiBadge) {
        const badgeFont: FontStyleSpec = { family: "mono", size: 10.5, weight: 600 };
        ctx.font = cssFontString(badgeFont, readingFont);
        const textW = ctx.measureText(el.aiBadge.label).width;
        const padX = 7;
        const badgeW = textW + padX * 2;
        const badgeH = 19;
        const badgeY = el.y - 13.5;

        if (curX + badgeW <= maxRight + 2) {
          traceRoundedRect(ctx, curX, badgeY, badgeW, badgeH, 4);
          ctx.fillStyle = el.aiBadge.verified ? palette.okSoft : palette.aiSoft;
          ctx.fill();
          ctx.strokeStyle = el.aiBadge.verified ? palette.ok : palette.ai;
          ctx.globalAlpha = 0.36;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = el.aiBadge.verified ? palette.ok : palette.ai;
          ctx.fillText(el.aiBadge.label, curX + padX, el.y - 0.5);
          curX += badgeW + 10;
        }
      }

      // Quiet human author / date right-aligned on multi-note entries
      const rightParts: string[] = [];
      if (el.authorText) rightParts.push(el.authorText);
      if (el.dateText) rightParts.push(el.dateText);
      if (rightParts.length > 0) {
        const rightStr = rightParts.join(" · ");
        ctx.font = cssFontString(monoFont, readingFont);
        const rw = ctx.measureText(rightStr).width;
        if (curX + rw + 8 <= maxRight) {
          ctx.fillStyle = palette.inkFaint;
          ctx.fillText(rightStr, maxRight - rw, el.y);
        }
      }
      ctx.restore();
      return;
    }
  }
}

function drawFooter(
  ctx: CanvasRenderingContext2D,
  slide: CardSlideLayout,
  readingFont: EngraveFont,
  palette: CardPalette,
): void {
  const { footer, paddingX, width } = slide;
  const rightEdge = width - paddingX;

  ctx.save();
  // Quiet hairline above footer
  ctx.fillStyle = palette.rule;
  ctx.fillRect(paddingX, footer.ruleY, rightEdge - paddingX, 1);

  const metaFont: FontStyleSpec = { family: "mono", size: 11, weight: 500 };
  ctx.font = cssFontString(metaFont, readingFont);

  // Right side: optional page folio + Interleaf geometric crease mark + INTERLEAF wordmark
  let cursorRight = rightEdge;
  const brandFont: FontStyleSpec = { family: "mono", size: 10.5, weight: 600 };
  ctx.font = cssFontString(brandFont, readingFont);
  ctx.fillStyle = palette.inkSoft;
  const wordW = drawTrackedText(ctx, footer.rightText, cursorRight, footer.baselineY, 1.3, "right");
  cursorRight -= wordW + 7;

  const markSize = 12.5;
  drawInterleafMark(ctx, cursorRight - markSize, footer.baselineY - markSize + 2, markSize, palette);
  cursorRight -= markSize + 12;

  if (footer.folioText) {
    ctx.font = cssFontString(metaFont, readingFont);
    ctx.fillStyle = palette.accentInk;
    const folioW = drawTrackedText(ctx, footer.folioText, cursorRight, footer.baselineY, 0.4, "right");
    cursorRight -= folioW + 12;
  }

  // Left side: author · date · translation metadata (safely truncated before right cluster)
  if (footer.leftText) {
    ctx.font = cssFontString(metaFont, readingFont);
    ctx.fillStyle = palette.inkSoft;
    const maxLeft = Math.max(60, cursorRight - paddingX - 8);
    const safeLeft = truncateToWidth(ctx, footer.leftText, maxLeft, 0.2);
    drawTrackedText(ctx, safeLeft, paddingX, footer.baselineY, 0.2, "left");
  }
  ctx.restore();
}

async function paintCardBackground(
  ctx: CanvasRenderingContext2D,
  slide: CardSlideLayout,
  palette: CardPalette,
): Promise<void> {
  // Base solid ground
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, slide.width, slide.height);

  // Real kozo fiber plate for Paper & Vermilion
  if (palette.kozoPlate) {
    const img = await getKozoPlate(palette.kozoPlate);
    if (img) {
      ctx.save();
      ctx.globalAlpha = palette.grainAlpha;
      ctx.globalCompositeOperation = palette.grainBlend;
      const tileSize = 420;
      for (let ty = 0; ty < slide.height; ty += tileSize) {
        for (let tx = 0; tx < slide.width; tx += tileSize) {
          ctx.drawImage(img, tx, ty, tileSize, tileSize);
        }
      }
      ctx.restore();
      return;
    }
  }

  // Procedural fine paper/mineral grain for Ink
  const tile = getProceduralGrainTile();
  if (tile) {
    ctx.save();
    ctx.globalAlpha = palette.grainAlpha;
    ctx.globalCompositeOperation = palette.grainBlend;
    const tileSize = 180;
    for (let ty = 0; ty < slide.height; ty += tileSize) {
      for (let tx = 0; tx < slide.width; tx += tileSize) {
        ctx.drawImage(tile, tx, ty, tileSize, tileSize);
      }
    }
    ctx.restore();
  }
}

async function renderSlideToBlob(
  slide: CardSlideLayout,
  font: EngraveFont,
  palette: CardPalette,
  embeddedLeaf: string,
): Promise<{ readonly blob: Blob; readonly widthPx: number; readonly heightPx: number }> {
  const widthPx = Math.round(slide.width * ENGRAVE_SCALE);
  const heightPx = Math.round(slide.height * ENGRAVE_SCALE);

  const canvas = document.createElement("canvas");
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable.");

  ctx.save();
  ctx.scale(ENGRAVE_SCALE, ENGRAVE_SCALE);

  // 1. Washi paper ground + kozo grain
  await paintCardBackground(ctx, slide, palette);

  // 2. Architectural fold rules (binding crease + Vermilion register mark)
  drawFoldRules(ctx, slide, palette);

  // 3. Positioned typographic elements
  for (const el of slide.elements) {
    drawElement(ctx, el, font, palette);
  }

  // 4. Colophon footer
  drawFooter(ctx, slide, font, palette);

  ctx.restore();

  const rawBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Failed to encode PNG card."));
    }, "image/png");
  });

  // Embed plain UTF-8 `.leaf` study payload into a standard PNG `iTXt` chunk
  const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
  const withLeaf = embedLeafInPng(rawBytes, embeddedLeaf);
  const blob =
    withLeaf === rawBytes
      ? rawBlob
      : new Blob([withLeaf.slice()], { type: "image/png" });

  return { blob, widthPx, heightPx };
}

/**
 * Renders the full passage/note card or auto-paginated chapter deck to high-resolution PNG blobs
 * with embedded `.leaf` metadata (`iTXt` chunk) + Object URLs.
 */
export async function renderEngravedDeck(
  data: EngraveSourceData,
  options: EngraveOptions,
  font: EngraveFont = "newsreader",
): Promise<RenderedEngraveDeck> {
  await ensureFontsReady(font);
  const measurer = makeCanvasMeasurer(font);
  const palette = resolveCardPalette(options.theme);
  const deck = layoutEngravedDeck(data, options, measurer);
  const fileBase = buildEngraveFileBase(data, options);
  const embeddedLeaf = buildEngravedLeafSlice(data);

  const slides: RenderedEngraveSlide[] = [];
  for (let i = 0; i < deck.slides.length; i++) {
    const sl = deck.slides[i];
    const { blob, widthPx, heightPx } = await renderSlideToBlob(sl, font, palette, embeddedLeaf);
    const suffix = deck.slides.length > 1 ? `-${String(i + 1).padStart(2, "0")}` : "";
    const name = `${fileBase}${suffix}.png`;
    const url = URL.createObjectURL(blob);
    slides.push({
      index: i,
      total: deck.slides.length,
      label: sl.label,
      widthPx,
      heightPx,
      logicalWidth: sl.width,
      logicalHeight: sl.height,
      name,
      blob,
      url,
    });
  }

  const first = slides[0];
  const dimText = first ? `${first.widthPx} × ${first.heightPx}` : "";
  const countText =
    slides.length > 1
      ? `${slides.length} cards`
      : deck.noteCount > 1
        ? `1 sheet · ${deck.noteCount} notes`
        : "1 card";
  const statsText = dimText ? `${dimText} · ${countText}` : countText;

  return {
    slides,
    noteCount: deck.noteCount,
    fileBase,
    statsText,
  };
}

export function revokeRenderedDeck(deck: RenderedEngraveDeck | null): void {
  if (!deck) return;
  for (const s of deck.slides) {
    try {
      URL.revokeObjectURL(s.url);
    } catch {
      // Ignore already-revoked URLs
    }
  }
}

/** Copies a single rendered PNG blob to the system clipboard (modern ClipboardItem API). */
export async function copyPngBlobToClipboard(blob: Blob): Promise<boolean> {
  try {
    const ClipboardItemCtor = (globalThis as unknown as { ClipboardItem?: typeof ClipboardItem })
      .ClipboardItem;
    if (!navigator.clipboard?.write || !ClipboardItemCtor) return false;
    await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

/** Triggers native Web Share API with PNG file(s) when supported (e.g. iOS Safari / macOS Safari). */
export async function sharePngSlidesNative(
  slides: readonly RenderedEngraveSlide[],
  title: string,
): Promise<boolean> {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function" || slides.length === 0) {
    return false;
  }
  try {
    const files = slides.map((s) => new File([s.blob], s.name, { type: "image/png" }));
    if (typeof navigator.canShare === "function" && !navigator.canShare({ files })) {
      return false;
    }
    await navigator.share({ title, files });
    return true;
  } catch {
    return false;
  }
}

export function canCopyPngToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem === "function"
  );
}

export function canShareFilesNative(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], "card.png", { type: "image/png" })] });
  } catch {
    return false;
  }
}
