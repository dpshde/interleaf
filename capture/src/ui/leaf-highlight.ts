import {
  tokenizeLeafLine as coreTokenizeLeafLine,
  tokenizeLeafNoteBodyLine as coreTokenizeLeafNoteBodyLine,
  tokenizeLeafScript as coreTokenizeLeafScript,
  type LeafHighlightToken,
  type LeafHighlightTokenKind,
} from "../../../packages/interleaf/highlight.js";
import type { InterleafEngine } from "../../../packages/interleaf/index.js";

export type LeafTokenKind = LeafHighlightTokenKind;
export type { LeafHighlightToken };

export function tokenizeLeafLine(
  line: string,
  engine?: InterleafEngine | null,
): readonly LeafHighlightToken[] {
  return coreTokenizeLeafLine(line, engine ? (raw) => engine.parseRef(raw) : null);
}

export function tokenizeLeafNoteBodyLine(
  line: string,
  engine?: InterleafEngine | null,
): readonly LeafHighlightToken[] {
  return coreTokenizeLeafNoteBodyLine(line, engine ? (raw) => engine.parseRef(raw) : null);
}

export function tokenizeLeafScript(
  source: string,
  engine?: InterleafEngine | null,
): ReadonlyArray<readonly LeafHighlightToken[]> {
  return coreTokenizeLeafScript(source, {
    parseRef: engine ? (raw) => engine.parseRef(raw) : null,
  });
}

export const INTERLEAF_READER_ORIGIN = "https://interleaf.bible";

/** Build a canonical Interleaf Reader deep link (e.g. `https://interleaf.bible/?ref=1SA.14.6`). */
export function interleafReaderUrl(canonicalRef: string): string {
  const clean = canonicalRef.trim().replace(/^@/, "");
  return `${INTERLEAF_READER_ORIGIN}/?ref=${encodeURIComponent(clean)}`;
}

/** Resolve a canonical ref URL for clickable `.leaf` syntax tokens (`anchor` and `ref`). */
export function tokenReaderHref(
  tok: LeafHighlightToken,
  engine?: InterleafEngine | null,
): string | null {
  if (tok.kind !== "anchor" && tok.kind !== "ref") return null;
  const raw = tok.kind === "anchor" ? tok.text.slice(1) : tok.text;
  if (!raw) return null;
  if (engine) {
    const parsed = engine.parseRef(raw);
    return parsed ? interleafReaderUrl(parsed.canonical) : null;
  }
  return /^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d/.test(raw) ? interleafReaderUrl(raw) : null;
}

/** Safely render highlighted `.leaf` tokens into a `<pre>` element using DOM nodes (zero innerHTML). */
export function renderHighlightedLeaf(
  target: HTMLElement,
  source: string,
  engine?: InterleafEngine | null,
): void {
  const frag = document.createDocumentFragment();
  const tokenizedLines = tokenizeLeafScript(source, engine);
  for (let i = 0; i < tokenizedLines.length; i++) {
    const lineTokens = tokenizedLines[i];
    for (const tok of lineTokens) {
      if (tok.kind === "plain") {
        frag.appendChild(document.createTextNode(tok.text));
      } else {
        const href = tokenReaderHref(tok, engine);
        if (href) {
          const link = document.createElement("a");
          link.className = `tok-${tok.kind} tok-link`;
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener";
          link.title = `Open ${tok.text.replace(/^@/, "")} in Interleaf Reader`;
          link.textContent = tok.text;
          frag.appendChild(link);
        } else {
          const span = document.createElement("span");
          span.className = `tok-${tok.kind}`;
          span.textContent = tok.text;
          frag.appendChild(span);
        }
      }
    }
    if (i < tokenizedLines.length - 1) {
      frag.appendChild(document.createTextNode("\n"));
    }
  }
  target.replaceChildren(frag);
}
