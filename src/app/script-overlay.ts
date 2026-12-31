import { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  routeBibleChainUrl,
  splitTextWithAtRefs,
  type Translation,
} from "../core/bible";
import type { FindMatch } from "../core/find-replace";
import type { LineCursorOverlay } from "../core/multi-cursor";
import { parseDocument } from "../core/parser";
import { formatShortcutCombo } from "../core/shortcuts";
import { VERSE_BY_REF } from "../demo-provider";
import type { HighlightToken } from "../study-tools-types";
import {
  I,
  icon,
  type Model,
  Msg,
  resolveLoadedChapterForRef,
  resolveModelSplitLayout,
  splitTextWithUrls,
} from "./def";

const { toNode } = View;

export interface CaretAnchorPos {
  readonly left: number;
  readonly top: number;
  readonly flipUp: boolean;
}

const MIRROR_STYLE_PROPS = [
  "direction",
  "box-sizing",
  "width",
  "overflow-x",
  "overflow-y",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-style",
  "font-variant",
  "font-weight",
  "font-stretch",
  "font-size",
  "line-height",
  "font-family",
  "text-align",
  "text-transform",
  "text-indent",
  "letter-spacing",
  "word-spacing",
  "tab-size",
] as const;

let cachedCaretMirror: HTMLDivElement | null = null;

export function measureEditorCaretAnchor(
  text: string,
  anchorIndex: number,
  itemCount: number,
  isSearch = false,
): CaretAnchorPos | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const ta = document.querySelector<HTMLTextAreaElement>(
    ".raw-editor-host .code-raw-layer, .code-stage .code-raw-layer",
  );
  if (!ta) return null;

  // Snapshot computed styles BEFORE touching the DOM so we never interleave
  // live getComputedStyle reads with style mutations (avoids 26x layout thrash
  // and Blink's first-append style-recalc staleness).
  const cs = window.getComputedStyle(ta);
  const styleSnap: Record<string, string> = {};
  for (const prop of MIRROR_STYLE_PROPS) {
    styleSnap[prop] = cs.getPropertyValue(prop);
  }
  const parsedLh = parseFloat(styleSnap["line-height"]);
  const parsedFs = parseFloat(styleSnap["font-size"]) || 13.5;
  const lineHeight = Number.isFinite(parsedLh) ? parsedLh : parsedFs * 1.72;
  const taWidth = ta.clientWidth;
  const taScrollLeft = ta.scrollLeft;
  const taScrollTop = ta.scrollTop;

  const isFresh = !cachedCaretMirror || !cachedCaretMirror.isConnected;
  const mirror = isFresh ? document.createElement("div") : cachedCaretMirror!;
  if (isFresh) {
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.position = "fixed";
    mirror.style.top = "-9999px";
    mirror.style.left = "-9999px";
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.wordWrap = "break-word";
    mirror.style.overflowWrap = "anywhere";
    cachedCaretMirror = mirror;
  }
  for (const prop of MIRROR_STYLE_PROPS) {
    mirror.style.setProperty(prop, styleSnap[prop]);
  }
  if (taWidth > 0) {
    mirror.style.width = `${taWidth}px`;
  }

  const clamped = Math.max(0, Math.min(anchorIndex, text.length));
  mirror.textContent = text.slice(0, clamped);
  const marker = document.createElement("span");
  const nextCh = text.slice(clamped, clamped + 1);
  // Use a real glyph (next character or NBSP) so Chromium never collapses an empty/ZWSP inline box to (0,0)
  marker.textContent = nextCh && nextCh !== "\n" && nextCh !== "\r" ? nextCh : "\u00a0";
  mirror.appendChild(marker);
  if (isFresh) {
    document.body.appendChild(mirror);
  }

  const mirrorRect = mirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const rawLeft = markerRect.left - mirrorRect.left - taScrollLeft;
  const rawTop = markerRect.top - mirrorRect.top - taScrollTop;

  const taRect = ta.getBoundingClientRect();
  const scrollEl = ta.closest<HTMLElement>(".code-scroll");
  const scrollRect = scrollEl?.getBoundingClientRect();
  const vvHeight = window.visualViewport?.height ?? window.innerHeight;
  const dockReserve = window.innerWidth <= 640 ? 24 : 92;
  const safeBottom = Math.min(scrollRect ? scrollRect.bottom : vvHeight, vvHeight - dockReserve);
  const safeTop = Math.max(scrollRect ? scrollRect.top : 0, 68);

  const estimatedPopHeight = isSearch
    ? Math.min(398, Math.max(1, Math.min(itemCount, 6)) * 72 + 34)
    : Math.min(286, Math.max(1, Math.min(itemCount, 8)) * 31 + 38);
  const caretViewportTop = taRect.top + rawTop;
  const caretViewportBottom = caretViewportTop + lineHeight;

  const spaceBelow = safeBottom - caretViewportBottom;
  const spaceAbove = caretViewportTop - safeTop;
  const flipUp = spaceBelow < estimatedPopHeight && spaceAbove > spaceBelow;

  const stageWidth = ta.clientWidth || 320;
  const targetWidth = isSearch ? 460 : 360;
  const popWidth = Math.min(targetWidth, Math.max(220, window.innerWidth - 24));
  const maxLeft = Math.max(8, stageWidth - popWidth - 8);
  const left = Math.max(8, Math.min(rawLeft, maxLeft));
  const top = flipUp ? Math.max(8, rawTop - 5) : rawTop + lineHeight + 5;

  return {
    left: Math.round(left),
    top: Math.round(top),
    flipUp,
  };
}

export interface RawRefPreview {
  readonly label: string;
  readonly translation: Translation;
  readonly chaptersToLoad: readonly string[];
  readonly verses: readonly { readonly ref: string; readonly verse: number; readonly text: string }[];
  readonly remaining: number;
  readonly loading: boolean;
}

export function resolveRawRefPreview(
  canonicalRef: string,
  translation: Translation,
): RawRefPreview | null {
  const parsed = parseRef(canonicalRef);
  if (!parsed) return null;
  const maxShown =
    parsed.chapter === null
      ? 3
      : parsed.verseStart === null
        ? 4
        : (parsed.verseEnd !== null && parsed.verseEnd !== parsed.verseStart) ||
            (parsed.endChapter !== null && parsed.endChapter !== parsed.chapter)
          ? 6
          : 1;
  const allRefs = expandRefToVerses(parsed.chapter === null ? `${parsed.book}.1` : parsed.canonical);
  const sliceRefs = allRefs.slice(0, maxShown);
  const chapters = new Set<string>();
  const verses: { ref: string; verse: number; text: string }[] = [];
  let missingActive = false;

  for (const vr of sliceRefs) {
    const parts = vr.split(".");
    if (parts.length >= 2) chapters.add(`${parts[0]}.${parts[1]}`);
    const entry = VERSE_BY_REF.get(vr);
    const trText = entry?.text[translation];
    if (!trText) missingActive = true;
    const text = trText ?? entry?.text.BSB ?? "";
    if (entry && text) verses.push({ ref: vr, verse: entry.verse, text });
  }
  if (chapters.size === 0) chapters.add(`${parsed.book}.${parsed.chapter ?? 1}`);

  return {
    label: humanRefLabel(parsed.canonical),
    translation,
    chaptersToLoad: Array.from(chapters),
    verses,
    remaining: Math.max(0, allRefs.length - verses.length),
    loading: sliceRefs.length > 0 && (verses.length === 0 || missingActive),
  };
}

export interface RawChainLink {
  readonly name: string;
  readonly refs: readonly string[];
  readonly rel: string;
  readonly url: string;
}

export type RawPointHit =
  | { readonly kind: "ref"; readonly ref: string }
  | { readonly kind: "url"; readonly url: string; readonly isChain?: boolean };

/**
 * O(log N) hit-test against `.code-hl-layer` lines so hover preview and `Cmd+Click`
 * navigation (both `@REF`/`[[REF]]` and `http(s)://` URLs) work while `<textarea>`
 * receives 100% of plain clicks, double-clicks, drags, and `Opt+Click` placement.
 */
export function findRawLinkAtPoint(x: number, y: number): RawPointHit | null {
  if (typeof document === "undefined") return null;
  const hl = document.querySelector<HTMLElement>(".raw-editor-host .code-hl-layer");
  if (!hl) return null;
  const rows = hl.querySelectorAll<HTMLElement>(".code-line");
  if (rows.length === 0) return null;
  let lo = 0;
  let hi = rows.length - 1;
  let hitRow: HTMLElement | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const rect = rows[mid].getBoundingClientRect();
    if (y < rect.top - 1) {
      hi = mid - 1;
    } else if (y > rect.bottom + 1) {
      lo = mid + 1;
    } else {
      hitRow = rows[mid];
      break;
    }
  }
  if (!hitRow) return null;
  const links = hitRow.querySelectorAll<HTMLElement>("[data-raw-ref], [data-raw-url]");
  for (let i = 0; i < links.length; i++) {
    const el = links[i];
    const rects = el.getClientRects();
    for (let j = 0; j < rects.length; j++) {
      const r = rects[j];
      if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) {
        if (el.dataset.rawRef) return { kind: "ref", ref: el.dataset.rawRef };
        if (el.dataset.rawUrl) {
          return {
            kind: "url",
            url: el.dataset.rawUrl,
            ...(el.dataset.rawChain === "1" ? { isChain: true } : {}),
          };
        }
      }
    }
  }
  return null;
}

/**
 * Resolves the `route.bible` chain URL if `offset` sits on a `chain "..."` header line
 * (delegating `.leaf` chain parsing to single-source Rust WASM `parseDocument`).
 */
export function chainUrlAtTextOffset(text: string, offset: number): string | null {
  if (!text || !text.includes("chain")) return null;
  const pos = Math.max(0, Math.min(text.length, Math.floor(offset)));
  let lineNum = 1;
  for (let i = 0; i < pos; i++) {
    if (text.charCodeAt(i) === 10) lineNum++;
  }
  const doc = parseDocument(text);
  const hit = doc.chains.find((c) => c.line === lineNum);
  return hit ? routeBibleChainUrl(hit) : null;
}

/**
 * Resolves a safe `http://` or `https://` URL touching `offset` (for `F12` in RAW).
 */
export function urlAtTextOffset(text: string, offset: number): string | null {
  if (!text || (!text.includes("http://") && !text.includes("https://"))) return null;
  const pos = Math.max(0, Math.min(text.length, Math.floor(offset)));
  const lineStart = Math.max(0, text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1);
  const lineEndRaw = text.indexOf("\n", pos);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  const col = pos - lineStart;
  let cur = 0;
  for (const seg of splitTextWithUrls(line)) {
    const len = seg.kind === "text" ? seg.text.length : seg.url.length;
    if (seg.kind === "url" && col >= cur && col <= cur + len) {
      return seg.url;
    }
    cur += len;
  }
  return null;
}

/**
 * Resolves a canonical Bible reference touching `offset` (for `F12` and `Cmd+Click` fallback)
 * by delegating validation to Rust WASM `parseRef`.
 */
export function refAtTextOffset(text: string, offset: number): string | null {
  if (!text) return null;
  const pos = Math.max(0, Math.min(text.length, Math.floor(offset)));
  const lineStart = Math.max(0, text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1);
  const lineEndRaw = text.indexOf("\n", pos);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  const col = pos - lineStart;

  // 1. Check enclosing `[[...]]` wiki-ref on the current line
  const openWl = line.lastIndexOf("[[", col);
  if (openWl !== -1) {
    const closeWl = line.indexOf("]]", openWl + 2);
    if (closeWl !== -1 && col <= closeWl + 2) {
      const parsed = parseRef(line.slice(openWl + 2, closeWl).trim());
      if (parsed) return parsed.canonical;
    }
  }

  // 2. Check contiguous `@REF` or bare `BOOK.CH.V` token touching `col`
  const isRefTokChar = (ch: string): boolean => /[A-Za-z0-9@.:-]/.test(ch);
  let s = col;
  let e = col;
  if (s < line.length && isRefTokChar(line[s])) {
    while (s > 0 && isRefTokChar(line[s - 1])) s--;
    while (e < line.length && isRefTokChar(line[e])) e++;
  } else if (s > 0 && isRefTokChar(line[s - 1])) {
    s--;
    while (s > 0 && isRefTokChar(line[s - 1])) s--;
  } else {
    return null;
  }
  let candidate = line.slice(s, e);
  const hasAt = candidate.startsWith("@");
  if (hasAt) candidate = candidate.slice(1);
  candidate = candidate.replace(/[.,;:!?)\]]+$/, "");
  if (!candidate) return null;
  // Bare tokens without `@` or `[[...]]` must be canonical `BOOK.CH...` refs (so `.leaf`
  // keywords like `mark` or English words like `job` never false-match book names).
  if (!hasAt && !/^[1-3]?[A-Z]{2,3}\.\d+/.test(candidate)) return null;
  const parsed = parseRef(candidate);
  return parsed ? parsed.canonical : null;
}

export function renderRawRefHoverPopover(h: Html.H<Msg>, model: Model) {
  const hover = model.rawRefHover;
  if (!hover || !resolveModelSplitLayout(model).showsRaw || model.editorCursors.length > 1) return null;
  const preview = resolveRawRefPreview(hover.ref, model.translation);
  if (!preview) return null;

  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;
  const popW = Math.min(376, Math.max(240, winW - 24));
  const left = Math.round(Math.max(12, Math.min(hover.x - 16, winW - popW - 12)));
  const flipUp = winH - hover.y < 220 && hover.y > winH - hover.y;
  const posStyle = flipUp
    ? `left:${left}px;bottom:${Math.round(Math.max(12, winH - hover.y + 14))}px;width:${popW}px`
    : `left:${left}px;top:${Math.round(Math.max(12, hover.y + 16))}px;width:${popW}px`;

  return h.aside
    .class("raw-ref-hover-card")
    .attr("role", "tooltip")
    .attr("style", posStyle)
    .children(
      h.div.class("raw-ref-hover-head").children(
        h.span.class("raw-ref-hover-ref").children(preview.label),
        h.span.class("raw-ref-hover-meta").children(
          h.span.class("raw-ref-hover-hint").children(`${formatShortcutCombo("mod+Click")}`),
          h.span.class("raw-ref-hover-tr").children(preview.translation),
        ),
      ),
      h.div.class("raw-ref-hover-body").children(
        ...(preview.verses.length > 0
          ? preview.verses.map((v) =>
              h.span.key(`rhv:${v.ref}`).children(
                h.sup.class("raw-ref-hover-vnum").children(String(v.verse)),
                `${v.text} `,
              ),
            )
          : [h.span.class("raw-ref-hover-muted").children(preview.loading ? `Loading ${preview.label}…` : "Text unavailable")]),
        preview.verses.length > 0 && preview.remaining > 0
          ? h.div.class("raw-ref-hover-more").children(`+ ${preview.remaining} more verse${preview.remaining === 1 ? "" : "s"}`)
          : null,
      ),
    );
}

export interface LineMatchSpan {
  readonly colStart: number;
  readonly colEnd: number;
  readonly active: boolean;
}

export function buildLineMatchMap(
  text: string,
  matches: readonly FindMatch[],
  activeIdx: number,
): Map<number, LineMatchSpan[]> {
  const byLine = new Map<number, LineMatchSpan[]>();
  const pushSpan = (line: number, colStart: number, colEnd: number, active: boolean) => {
    if (colEnd <= colStart) return;
    let arr = byLine.get(line);
    if (!arr) {
      arr = [];
      byLine.set(line, arr);
    }
    arr.push({ colStart, colEnd, active });
  };
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const active = i === activeIdx;
    if (m.end <= m.start) continue;
    const raw = text.slice(m.start, m.end);
    if (!raw.includes("\n")) {
      pushSpan(m.line, m.col - 1, m.col - 1 + raw.length, active);
    } else {
      const segs = raw.split("\n");
      for (let si = 0; si < segs.length; si++) {
        const c0 = si === 0 ? m.col - 1 : 0;
        pushSpan(m.line + si, c0, c0 + segs[si].length, active);
      }
    }
  }
  return byLine;
}

function renderRawCodeRefSpan(
  h: Html.H<Msg>,
  key: string,
  canon: string,
  label: string,
  cls: string,
  modActiveRef: string | null,
) {
  const loaded = resolveLoadedChapterForRef(canon) !== null;
  return h.span
    .key(key)
    .class(cls, !loaded && "is-unloaded", modActiveRef === canon && "is-mod-active")
    .attr("data-raw-ref", canon)
    .children(label);
}

function renderRawUrlSpans(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  modActiveUrl: string | null,
): Array<View.Content<Msg>> {
  const segs = splitTextWithUrls(text);
  if (segs.length === 1 && segs[0].kind === "text") return [h.text(text)];
  return segs.map((seg, i) =>
    seg.kind === "text"
      ? h.text(seg.text)
      : h.span
          .key(`${keyPrefix}:u:${i}`)
          .class("tok-url-link", modActiveUrl === seg.url && "is-mod-active")
          .attr("data-raw-url", seg.url)
          .children(seg.url),
  );
}

function renderRawAtRefSpans(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  modActiveRef: string | null,
  modActiveUrl: string | null,
): Array<View.Content<Msg>> {
  const segs = splitTextWithAtRefs(text);
  if (segs.length === 1 && segs[0].kind === "text") {
    return renderRawUrlSpans(h, text, keyPrefix, modActiveUrl);
  }
  return segs.flatMap<View.Content<Msg>>((seg, i) =>
    seg.kind === "text"
      ? renderRawUrlSpans(h, seg.text, `${keyPrefix}:t:${i}`, modActiveUrl)
      : [
          renderRawCodeRefSpan(
            h,
            `${keyPrefix}:${i}:${seg.canonical}`,
            seg.canonical,
            seg.text,
            "tok-anchor-link",
            modActiveRef,
          ),
        ],
  );
}

function renderScriptStringToken(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  modActiveRef: string | null,
  modActiveUrl: string | null,
): Array<View.Content<Msg>> {
  if (!text.includes("[[") && !text.includes("@") && !text.includes("http://") && !text.includes("https://")) {
    return [h.text(text)];
  }
  const parts: Array<View.Content<Msg>> = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    if (start > last) {
      parts.push(...renderRawAtRefSpans(h, text.slice(last, start), `${keyPrefix}:a:${last}`, modActiveRef, modActiveUrl));
    }
    const inner = m[1];
    const parsed = parseRef(inner);
    if (parsed) {
      parts.push(
        h.text("[["),
        renderRawCodeRefSpan(h, `${keyPrefix}:w:${start}`, parsed.canonical, inner, "tok-ref-link", modActiveRef),
        h.text("]]"),
      );
    } else {
      parts.push(h.text(m[0]));
    }
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderRawAtRefSpans(h, text.slice(last), `${keyPrefix}:a:${last}`, modActiveRef, modActiveUrl));
  }
  return parts;
}

function renderTextWithOverlays(
  h: Html.H<Msg>,
  text: string,
  tokStart: number,
  lineMatches: readonly LineMatchSpan[] | null,
  lineCursors: LineCursorOverlay | null,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const tokEnd = tokStart + text.length;
  const ptSet = new Set<number>([tokStart, tokEnd]);
  if (lineMatches) {
    for (const m of lineMatches) {
      if (m.colEnd <= tokStart || m.colStart >= tokEnd) continue;
      ptSet.add(Math.max(tokStart, m.colStart));
      ptSet.add(Math.min(tokEnd, m.colEnd));
    }
  }
  const sels = lineCursors?.selections ?? [];
  for (const s of sels) {
    if (s.colEnd <= tokStart || s.colStart >= tokEnd) continue;
    ptSet.add(Math.max(tokStart, s.colStart));
    ptSet.add(Math.min(tokEnd, s.colEnd));
  }
  const caretSet = new Set<number>();
  if (lineCursors) {
    for (const c of lineCursors.carets) {
      if (c >= tokStart && c < tokEnd) {
        ptSet.add(c);
        caretSet.add(c);
      }
    }
  }
  const pts = Array.from(ptSet).sort((a, b) => a - b);
  const out: Array<View.Content<Msg>> = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (a < tokEnd && caretSet.has(a)) {
      out.push(
        h.span
          .key(`${keyPrefix}:mc:${a}`)
          .class("code-mc-caret")
          .attr("aria-hidden", "true"),
      );
    }
    if (i + 1 < pts.length) {
      const b = pts[i + 1];
      if (b > a) {
        const seg = text.slice(a - tokStart, b - tokStart);
        const inMcSel = sels.some((s) => s.colStart <= a && s.colEnd >= b);
        const match = lineMatches?.find((m) => m.colStart <= a && m.colEnd >= b) ?? null;
        if (inMcSel) {
          out.push(
            h.mark
              .key(`${keyPrefix}:ms:${a}`)
              .class("code-mc-sel", match && "code-find-match")
              .children(seg),
          );
        } else if (match) {
          out.push(
            h.mark
              .key(`${keyPrefix}:fm:${a}`)
              .class("code-find-match", match.active && "is-active")
              .children(seg),
          );
        } else {
          out.push(h.text(seg));
        }
      }
    }
  }
  return out.length > 0 ? out : [h.text(text)];
}

function renderCodeRow(
  h: Html.H<Msg>,
  lineToks: readonly HighlightToken[],
  rowKey: string,
  hasGuide: boolean,
  modActiveRef: string | null,
  modActiveUrl: string | null,
  lineMatches: readonly LineMatchSpan[] | null,
  lineCursors: LineCursorOverlay | null,
  chainLink: RawChainLink | null = null,
): View.Node<Msg> {
  let col = 0;
  let linkedChainTitle = false;
  const children: Array<View.Content<Msg>> =
    lineToks.length > 0
      ? lineToks.map((tok, ti) => {
          const tokStart = col;
          const tokEnd = tokStart + tok.text.length;
          col = tokEnd;
          const key = `t:${ti}`;
          const hasMatch =
            lineMatches !== null &&
            lineMatches.some((m) => m.colStart < tokEnd && m.colEnd > tokStart);
          const hasCursor =
            lineCursors !== null &&
            (lineCursors.selections.some((s) => s.colStart < tokEnd && s.colEnd > tokStart) ||
              lineCursors.carets.some((c) => c >= tokStart && c < tokEnd));
          if (hasMatch || hasCursor) {
            const pieces = renderTextWithOverlays(h, tok.text, tokStart, lineMatches, lineCursors, key);
            return tok.kind === "plain"
              ? h.span.key(key).children(...pieces)
              : h.span.key(key).class(`tok-${tok.kind}`).children(...pieces);
          }
          if (tok.kind === "plain") {
            if (tok.text.includes("http://") || tok.text.includes("https://")) {
              return h.span.key(key).children(...renderRawUrlSpans(h, tok.text, `tu:${ti}`, modActiveUrl));
            }
            return h.text(tok.text);
          }
          if (tok.kind === "anchor" && tok.text.startsWith("@")) {
            const parsedAnchor = parseRef(tok.text.slice(1));
            if (parsedAnchor) {
              return renderRawCodeRefSpan(h, key, parsedAnchor.canonical, tok.text, "tok-anchor tok-anchor-link", modActiveRef);
            }
          }
          if (tok.kind === "ref") {
            const parsedRef = parseRef(tok.text);
            if (parsedRef) {
              return renderRawCodeRefSpan(h, key, parsedRef.canonical, tok.text, "tok-ref tok-ref-link", modActiveRef);
            }
          }
          if (chainLink !== null && !linkedChainTitle && tok.kind === "string") {
            linkedChainTitle = true;
            return h.span
              .key(key)
              .class("tok-string tok-chain-link", modActiveUrl === chainLink.url && "is-mod-active")
              .attr("data-raw-url", chainLink.url)
              .attr("data-raw-chain", "1")
              .children(tok.text);
          }
          if (
            tok.kind === "string" &&
            (tok.text.includes("[[") ||
              tok.text.includes("@") ||
              tok.text.includes("http://") ||
              tok.text.includes("https://"))
          ) {
            return h.span
              .key(key)
              .class("tok-string")
              .children(...renderScriptStringToken(h, tok.text, `ts:${ti}`, modActiveRef, modActiveUrl));
          }
          if (tok.kind === "comment" && (tok.text.includes("http://") || tok.text.includes("https://"))) {
            return h.span
              .key(key)
              .class("tok-comment")
              .children(...renderRawUrlSpans(h, tok.text, `tc:${ti}`, modActiveUrl));
          }
          return h.span.key(key).class(`tok-${tok.kind}`).children(tok.text);
        })
      : [h.text("")];
  if (lineCursors && lineCursors.carets.includes(col)) {
    children.push(h.span.key("eol").class("code-mc-caret").attr("aria-hidden", "true"));
  }
  if (chainLink !== null) {
    const label = chainLink.name.trim() || "chain";
    const countLabel = `${chainLink.refs.length} passage${chainLink.refs.length === 1 ? "" : "s"}`;
    children.push(
      h.span
        .key("cl:wrap")
        .class("raw-chain-launch-wrap")
        .children(
          h.a
            .class("raw-chain-launch")
            .attr("href", chainLink.url)
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer")
            .attr("aria-label", `Open chain ${label} in route.bible`)
            .attr("title", `Open chain “${label}” (${countLabel}) in route.bible`)
            .on("mousedown", Msg.Noop(), { preventDefault: true })
            .children(icon(h, I.routeBible, 13)),
        ),
    );
  }
  return toNode(
    h.span
      .key(rowKey)
      .class("code-line", hasGuide && "has-guide", lineCursors !== null && "has-mc-line")
      .children(...children),
  );
}

interface CachedCodeRow {
  readonly tokens: readonly HighlightToken[];
  readonly guide: boolean;
  readonly ref: string | null;
  readonly url: string | null;
  readonly chainUrl: string | null;
  readonly chainCount: number;
  readonly node: View.Node<Msg>;
}

/**
 * Per-editor incremental row memo for `renderCodeHighlightLayer`.
 *
 * Lines keep a stable identity across edits (common prefix/suffix of token-array identities from
 * the per-line tokenizer memo), and each unchanged row reuses its previously built VDOM node, so the
 * renderer skips it by reference. One keystroke rebuilds and patches O(changed lines), not O(file).
 */
export class CodeRowCache {
  private prevTokens: ReadonlyArray<readonly HighlightToken[]> = [];
  private prevIds: number[] = [];
  private nextId = 1;
  private rows = new Map<number, CachedCodeRow>();

  /** Stable ids for `tokenLines`, reusing ids of unchanged leading/trailing lines. */
  idsFor(tokenLines: ReadonlyArray<readonly HighlightToken[]>): readonly number[] {
    const prev = this.prevTokens;
    const prevIds = this.prevIds;
    if (prev === tokenLines) return prevIds;
    const n = tokenLines.length;
    const m = prev.length;
    let p = 0;
    while (p < n && p < m && prev[p] === tokenLines[p]) p++;
    let s = 0;
    while (s < n - p && s < m - p && prev[m - 1 - s] === tokenLines[n - 1 - s]) s++;
    const ids = new Array<number>(n);
    for (let i = 0; i < p; i++) ids[i] = prevIds[i];
    // Edited middle: positionally reuse old ids (patch in place), mint fresh ids for inserted lines.
    const oldMid = m - p - s;
    for (let i = p; i < n - s; i++) ids[i] = i - p < oldMid ? prevIds[i] : this.nextId++;
    for (let i = n - s; i < n; i++) ids[i] = prevIds[m - (n - i)];
    this.prevTokens = tokenLines;
    this.prevIds = ids;
    return ids;
  }

  row(
    h: Html.H<Msg>,
    id: number,
    tokens: readonly HighlightToken[],
    guide: boolean,
    ref: string | null,
    url: string | null,
    chainLink: RawChainLink | null,
    used: Map<number, CachedCodeRow>,
  ): View.Node<Msg> {
    const chainUrl = chainLink?.url ?? null;
    const chainCount = chainLink?.refs.length ?? 0;
    const hit = this.rows.get(id);
    if (
      hit &&
      hit.tokens === tokens &&
      hit.guide === guide &&
      hit.ref === ref &&
      hit.url === url &&
      hit.chainUrl === chainUrl &&
      hit.chainCount === chainCount
    ) {
      used.set(id, hit);
      return hit.node;
    }
    const node = renderCodeRow(h, tokens, `ln:${id}`, guide, ref, url, null, null, chainLink);
    used.set(id, { tokens, guide, ref, url, chainUrl, chainCount, node });
    return node;
  }

  commit(used: Map<number, CachedCodeRow>): void {
    this.rows = used;
  }
}

export function renderCodeHighlightLayer(
  h: Html.H<Msg>,
  tokenLines: ReadonlyArray<readonly HighlightToken[]>,
  guideKey: string,
  modActiveRef: string | null = null,
  modActiveUrl: string | null = null,
  lineMatchesByLine: ReadonlyMap<number, readonly LineMatchSpan[]> | null = null,
  lineCursorsByLine: ReadonlyMap<number, LineCursorOverlay> | null = null,
  rowCache: CodeRowCache | null = null,
  chainLinksByLine: ReadonlyMap<number, RawChainLink> | null = null,
) {
  const guideLines = guideKey ? new Set(guideKey.split(",").map(Number)) : null;
  const ids = rowCache ? rowCache.idsFor(tokenLines) : null;
  const used = new Map<number, CachedCodeRow>();
  const out = new Array<View.Content<Msg>>(tokenLines.length);
  for (let li = 0; li < tokenLines.length; li++) {
    const lineNum = li + 1;
    const lineToks = tokenLines[li];
    const guide = guideLines !== null && guideLines.has(lineNum);
    const lineMatches = lineMatchesByLine?.get(lineNum) ?? null;
    const lineCursors = lineCursorsByLine?.get(lineNum) ?? null;
    const chainLink = chainLinksByLine?.get(lineNum) ?? null;
    out[li] =
      ids && rowCache && lineMatches === null && lineCursors === null
        ? rowCache.row(h, ids[li], lineToks, guide, modActiveRef, modActiveUrl, chainLink, used)
        : renderCodeRow(
            h,
            lineToks,
            `ln:${ids ? ids[li] : li}`,
            guide,
            modActiveRef,
            modActiveUrl,
            lineMatches,
            lineCursors,
            chainLink,
          );
  }
  rowCache?.commit(used);
  return h.pre.class("code-hl-layer").children(...out);
}

