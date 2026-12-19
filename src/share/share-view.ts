/**
 * Standalone, read-only Interleaf share preview (`/s#v1.<payload>`).
 *
 * - Decodes a self-contained compressed `.leaf` payload directly from `location.hash`.
 * - Never shows how the subset was queried — the recipient simply reads the shared study.
 * - One-click toggle between calm Pretty rendering (Fold White paper + live BSB Scripture
 *   context with inline phrase highlights) and full-bleed Matte Sumi Ink Raw `.leaf` syntax.
 */

import { formatActorDisplay } from "../core/actor-display";
import {
  BOOK_BY_CODE,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
} from "../core/bible";
import { splitNoteEmphasis, tokenizeScript } from "../core/highlight";
import {
  parseDocument,
  type Blame,
  type ChainDef,
  type MarkArtifact,
  type NoteArtifact,
  type ParsedDocument,
  type ReadArtifact,
  type XrefArtifact,
} from "../core/parser";
import { compareCanonicalRef } from "../core/query";
import { decodeShareHash, slugifyFilename } from "../core/share";
import { loadBookBsb, VERSE_BY_REF } from "../demo-provider";
import { copyTextToClipboard, downloadBlobFile } from "../storage";
import "./share-view.css";

type ShareViewMode = "pretty" | "raw";

const ROUTE_BIBLE_BASE = "https://route.bible";
const MAX_INLINE_VERSES = 12;

interface RefSection {
  readonly ref: string;
  readonly marks: MarkArtifact[];
  readonly notes: NoteArtifact[];
  readonly xrefs: XrefArtifact[];
  readonly reads: ReadArtifact[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(markup: string, className: string): SVGSVGElement {
  const wrap = document.createElement("span");
  wrap.innerHTML = markup;
  const svg = wrap.firstElementChild as SVGSVGElement;
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

const INTERLEAF_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none"><rect width="100" height="100" rx="22" fill="#F8F6E7"/><g transform="translate(-0.34 0.15) rotate(14 50 50)"><path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"/><defs><clipPath id="il-share-nib"><path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"/></clipPath></defs><g clip-path="url(#il-share-nib)"><polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"/><polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"/><polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"/><polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"/><g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)"><path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"/></g><polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"/></g></g><rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5"/></svg>`;

const ARROW_RIGHT_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/></svg>`;
const ARROW_BIDIR_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3"/></svg>`;

function routeBibleUrl(canonRef: string): string | null {
  const p = parseRef(canonRef);
  if (!p || !p.chapter) return null;
  const book = p.book.toLowerCase();
  const ech = p.endChapter ?? p.chapter;
  if (!p.verseStart) {
    return `${ROUTE_BIBLE_BASE}/${book}.${p.chapter}${ech !== p.chapter ? `-${ech}` : ""}`;
  }
  const ve = p.verseEnd ?? p.verseStart;
  if (ech !== p.chapter) {
    return `${ROUTE_BIBLE_BASE}/${book}.${p.chapter}.${p.verseStart}-${book}.${ech}.${ve}`;
  }
  if (ve !== p.verseStart) {
    return `${ROUTE_BIBLE_BASE}/${book}.${p.chapter}.${p.verseStart}-${ve}`;
  }
  return `${ROUTE_BIBLE_BASE}/${book}.${p.chapter}.${p.verseStart}`;
}

function passageAnchorId(canonRef: string): string {
  return `ref-${canonRef.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

function formatProvenanceBadge(
  blame: Blame,
  headerBy: string | null,
  headerDate: string | null,
  includeDate: boolean,
): HTMLElement | null {
  const parts: string[] = [];
  const isAi = blame.by.startsWith("ai:");
  const diffAuthor = headerBy !== blame.by;
  if (isAi) {
    if (blame.verifiedBy) {
      const verifier = formatActorDisplay(blame.verifiedBy);
      parts.push(
        blame.verifiedDate
          ? `${formatActorDisplay(blame.by)} · verified ${verifier} ${blame.verifiedDate}`
          : `${formatActorDisplay(blame.by)} · verified ${verifier}`,
      );
    } else {
      parts.push(`${formatActorDisplay(blame.by)} · proposed`);
    }
  } else if (diffAuthor) {
    parts.push(formatActorDisplay(blame.by));
  }
  if (includeDate && blame.date && blame.date !== headerDate) {
    parts.push(blame.date);
  }
  if (parts.length === 0) return null;

  const badge = el("span", "sh-prov", parts.join(" · "));
  if (isAi) {
    badge.classList.add(blame.verifiedBy ? "is-verified" : "is-ai");
  }
  return badge;
}

function buildRefLinkNode(
  canonRef: string,
  presentRefs: ReadonlySet<string>,
  displayText?: string,
): HTMLElement {
  const label = displayText ?? humanRefLabel(canonRef);
  if (presentRefs.has(canonRef)) {
    const a = el("a", "sh-inline-ref", label);
    a.href = `#${passageAnchorId(canonRef)}`;
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      document.getElementById(passageAnchorId(canonRef))?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return a;
  }
  const url = routeBibleUrl(canonRef);
  if (url) {
    const a = el("a", "sh-inline-ref", label);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  return el("span", "sh-inline-ref", label);
}

function appendInlineRefsChunk(
  parent: HTMLElement,
  raw: string,
  presentRefs: ReadonlySet<string>,
): void {
  const re = /\[\[([^\]]+)\]\]/g;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > cursor) {
      parent.append(document.createTextNode(raw.slice(cursor, m.index)));
    }
    const inner = m[1].trim();
    const parsed = parseRef(inner);
    if (parsed) {
      parent.append(buildRefLinkNode(parsed.canonical, presentRefs));
    } else {
      parent.append(document.createTextNode(m[0]));
    }
    cursor = m.index + m[0].length;
  }
  if (cursor < raw.length) {
    parent.append(document.createTextNode(raw.slice(cursor)));
  }
}

function appendInlineNoteText(
  parent: HTMLElement,
  raw: string,
  presentRefs: ReadonlySet<string>,
): void {
  for (const seg of splitNoteEmphasis(raw)) {
    if (seg.kind === "marker") continue;
    if (seg.kind === "bold") {
      const strong = document.createElement("strong");
      appendInlineRefsChunk(strong, seg.text, presentRefs);
      parent.append(strong);
    } else if (seg.kind === "italic") {
      const em = document.createElement("em");
      appendInlineRefsChunk(em, seg.text, presentRefs);
      parent.append(em);
    } else if (seg.kind === "bold-italic") {
      const strong = document.createElement("strong");
      const em = document.createElement("em");
      appendInlineRefsChunk(em, seg.text, presentRefs);
      strong.append(em);
      parent.append(strong);
    } else {
      appendInlineRefsChunk(parent, seg.text, presentRefs);
    }
  }
}

function renderNoteBody(text: string, presentRefs: ReadonlySet<string>): DocumentFragment {
  const frag = document.createDocumentFragment();
  let listEl: HTMLUListElement | null = null;
  let paraLines: string[] = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    const p = el("p");
    paraLines.forEach((ln, idx) => {
      if (idx > 0) p.append(document.createElement("br"));
      appendInlineNoteText(p, ln, presentRefs);
    });
    frag.append(p);
    paraLines = [];
  };

  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      listEl = null;
      continue;
    }
    let bulletText: string | null = null;
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      bulletText = trimmed.slice(2).trim();
    } else {
      const m = /^(-{2,6})\s+(.*)$/.exec(trimmed);
      if (m) bulletText = m[2].trim();
    }
    if (bulletText !== null) {
      flushPara();
      if (!listEl) {
        listEl = el("ul");
        frag.append(listEl);
      }
      const li = el("li");
      appendInlineNoteText(li, bulletText, presentRefs);
      listEl.append(li);
    } else {
      listEl = null;
      paraLines.push(trimmed);
    }
  }
  flushPara();
  return frag;
}

function renderHighlightedVerseText(
  verseText: string,
  marks: readonly MarkArtifact[],
): DocumentFragment {
  const frag = document.createDocumentFragment();
  const wholeMark = marks.find((m) => !m.quote);
  const phraseMarks = marks.filter((m) => Boolean(m.quote));

  // Find non-overlapping phrase highlight spans inside this verse text
  const spans: Array<{ start: number; end: number; style: string }> = [];
  const lower = verseText.toLowerCase();
  for (const m of phraseMarks) {
    const needle = (m.quote ?? "").trim().toLowerCase();
    if (needle.length < 2) continue;
    const idx = lower.indexOf(needle);
    if (idx >= 0) {
      const end = idx + needle.length;
      if (!spans.some((s) => idx < s.end && end > s.start)) {
        spans.push({ start: idx, end, style: m.style });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start);

  if (spans.length === 0) {
    if (wholeMark) {
      const span = el("span", `sh-hl-span sh-hl-${wholeMark.style}`, verseText);
      frag.append(span);
    } else {
      frag.append(document.createTextNode(verseText));
    }
    return frag;
  }

  let cursor = 0;
  for (const s of spans) {
    if (s.start > cursor) {
      const chunk = verseText.slice(cursor, s.start);
      frag.append(
        wholeMark ? el("span", `sh-hl-span sh-hl-${wholeMark.style}`, chunk) : document.createTextNode(chunk),
      );
    }
    frag.append(el("span", `sh-hl-span sh-hl-${s.style}`, verseText.slice(s.start, s.end)));
    cursor = s.end;
  }
  if (cursor < verseText.length) {
    const tail = verseText.slice(cursor);
    frag.append(
      wholeMark ? el("span", `sh-hl-span sh-hl-${wholeMark.style}`, tail) : document.createTextNode(tail),
    );
  }
  return frag;
}

function groupSectionsByBook(doc: ParsedDocument): {
  readonly sectionsByRef: Map<string, RefSection>;
  readonly books: Array<{
    readonly code: string;
    readonly name: string;
    readonly order: number;
    readonly sections: RefSection[];
  }>;
  readonly bookCodesToHydrate: string[];
} {
  const sectionsByRef = new Map<string, RefSection>();
  const ensure = (ref: string): RefSection => {
    let sec = sectionsByRef.get(ref);
    if (!sec) {
      sec = { ref, marks: [], notes: [], xrefs: [], reads: [] };
      sectionsByRef.set(ref, sec);
    }
    return sec;
  };

  for (const a of doc.artifacts) {
    if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
    if (a.kind === "mark") ensure(a.ref).marks.push(a);
    else if (a.kind === "note") ensure(a.ref).notes.push(a);
    else if (a.kind === "xref") ensure(a.from).xrefs.push(a);
    else if (a.kind === "read") ensure(a.ref).reads.push(a);
  }

  const byBook = new Map<
    string,
    { code: string; name: string; order: number; sections: RefSection[] }
  >();
  for (const sec of sectionsByRef.values()) {
    const parsed = parseRef(sec.ref);
    const code = parsed?.book ?? sec.ref.split(".")[0] ?? "MISC";
    const meta = BOOK_BY_CODE.get(code);
    let group = byBook.get(code);
    if (!group) {
      group = {
        code,
        name: meta?.name ?? code,
        order: meta?.order ?? 999,
        sections: [],
      };
      byBook.set(code, group);
    }
    group.sections.push(sec);
  }

  const books = [...byBook.values()].sort((a, b) => a.order - b.order);
  for (const b of books) {
    b.sections.sort((a, c) => compareCanonicalRef(a.ref, c.ref));
  }
  const bookCodesToHydrate = books
    .filter((b) => BOOK_BY_CODE.get(b.code)?.testament !== "DC")
    .map((b) => b.code);

  return { sectionsByRef, books, bookCodesToHydrate };
}

function renderPrettyView(doc: ParsedDocument): HTMLElement {
  const main = el("main", "sh-pretty-main");
  const { sectionsByRef, books } = groupSectionsByBook(doc);
  const presentRefs = new Set<string>(sectionsByRef.keys());

  const title = doc.header.title ?? "Shared Bible Study";
  const headerBy = doc.header.by;
  const headerDate = doc.header.date;

  // Header
  const head = el("header", "sh-doc-header");
  head.append(el("h1", "sh-doc-title", title));

  const metaParts: string[] = [];
  if (headerBy) metaParts.push(formatActorDisplay(headerBy));
  if (headerDate) metaParts.push(headerDate);
  if (books.length > 0) {
    metaParts.push(`${books.length} ${books.length === 1 ? "book" : "books"}`);
  }
  if (sectionsByRef.size > 0) {
    metaParts.push(`${sectionsByRef.size} ${sectionsByRef.size === 1 ? "passage" : "passages"}`);
  }
  if (doc.chains.length > 0) {
    metaParts.push(`${doc.chains.length} ${doc.chains.length === 1 ? "chain" : "chains"}`);
  }
  if (doc.rules.length > 0) {
    metaParts.push(`${doc.rules.length} ${doc.rules.length === 1 ? "rule" : "rules"}`);
  }

  const metaRow = el("div", "sh-doc-meta");
  metaParts.forEach((part, idx) => {
    if (idx > 0) metaRow.append(el("span", "sh-doc-meta-sep", "·"));
    metaRow.append(el("span", undefined, part));
  });
  head.append(metaRow);
  main.append(head);

  // Books & passage blocks
  for (const book of books) {
    const sectionEl = el("section", "sh-book");
    sectionEl.append(el("h2", "sh-book-title", book.name));

    for (const sec of book.sections) {
      const article = el("article", "sh-passage");
      article.id = passageAnchorId(sec.ref);

      const pHead = el("div", "sh-passage-head");
      const label = humanRefLabel(sec.ref);
      const rbUrl = routeBibleUrl(sec.ref);
      if (rbUrl) {
        const a = el("a", "sh-passage-ref", label);
        a.href = rbUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        pHead.append(a);
      } else {
        pHead.append(el("span", "sh-passage-ref", label));
      }
      pHead.append(el("span", "sh-passage-canon", `@${sec.ref}`));
      article.append(pHead);

      // Bundled BSB Scripture context for verse/range refs (capped cleanly at 12 verses)
      const parsed = parseRef(sec.ref);
      const isVerseLevel = Boolean(parsed?.verseStart);
      const allVerseRefs = isVerseLevel ? expandRefToVerses(sec.ref) : [];
      const verseRefs = allVerseRefs.slice(0, MAX_INLINE_VERSES);
      const hydratedVerses = verseRefs
        .map((vr) => VERSE_BY_REF.get(vr))
        .filter((v): v is NonNullable<typeof v> => Boolean(v));

      let renderedScripture = false;
      if (hydratedVerses.length > 0) {
        renderedScripture = true;
        const scrip = el("div", "sh-scripture");
        for (const v of hydratedVerses) {
          const vp = el("p", "sh-scripture-verse");
          vp.append(el("span", "sh-vnum", String(v.verse)));
          vp.append(renderHighlightedVerseText(v.text.BSB, sec.marks));
          scrip.append(vp);
        }
        const trNote =
          allVerseRefs.length > MAX_INLINE_VERSES
            ? `BSB · showing first ${MAX_INLINE_VERSES} of ${allVerseRefs.length} verses`
            : "BSB";
        scrip.append(el("div", "sh-scripture-tr", trNote));
        article.append(scrip);
      }

      // Marks metadata (or full quote card when Scripture wasn't rendered inline)
      for (const m of sec.marks) {
        const hasVisibleQuote = !renderedScripture && Boolean(m.quote);
        const hasMeta =
          hasVisibleQuote ||
          !renderedScripture ||
          m.tags.length > 0 ||
          Boolean(m.tr) ||
          m.blame.by !== headerBy ||
          m.blame.by.startsWith("ai:") ||
          Boolean(m.blame.date && m.blame.date !== headerDate);
        if (!hasMeta) continue;

        const row = el("div", "sh-mark-row");
        if (m.quote && !renderedScripture) {
          const quoteSpan = el("span", `sh-hl-span sh-hl-${m.style}`, `“${m.quote}”`);
          row.append(quoteSpan);
        } else {
          const swatch = el("span", `sh-hl-span sh-hl-${m.style}`, m.quote ? `“${m.quote}”` : `Highlight (${m.style})`);
          row.append(swatch);
        }

        const mMeta = el("div", "sh-mark-meta");
        mMeta.append(el("span", undefined, m.style));
        if (m.tr) mMeta.append(el("span", undefined, m.tr));
        for (const t of m.tags) {
          mMeta.append(el("span", "sh-tag", t));
        }
        const prov = formatProvenanceBadge(m.blame, headerBy, headerDate, true);
        if (prov) mMeta.append(prov);
        row.append(mMeta);
        article.append(row);
      }

      // Margin notes
      for (const n of sec.notes) {
        const noteEl = el("div", "sh-note");
        noteEl.append(renderNoteBody(n.text, presentRefs));
        const foot = el("div", "sh-note-foot");
        for (const t of n.tags) {
          if (!n.text.includes(t)) {
            foot.append(el("span", "sh-tag", t));
          }
        }
        const prov = formatProvenanceBadge(n.blame, headerBy, headerDate, true);
        if (prov) foot.append(prov);
        if (foot.childNodes.length > 0) {
          noteEl.append(foot);
        }
        article.append(noteEl);
      }

      // Cross-references & Reads
      if (sec.xrefs.length > 0 || sec.reads.length > 0) {
        const metaList = el("div", "sh-meta-list");
        for (const x of sec.xrefs) {
          const item = el("div", "sh-meta-item");
          item.append(el("span", "sh-meta-label", "Xref"));
          item.append(svgEl(x.bidirectional ? ARROW_BIDIR_SVG : ARROW_RIGHT_SVG, "sh-arrow-svg"));
          item.append(buildRefLinkNode(x.to, presentRefs));
          if (x.rel !== "see") item.append(el("span", "sh-rel-pill", x.rel));
          const prov = formatProvenanceBadge(x.blame, headerBy, headerDate, true);
          if (prov) item.append(prov);
          metaList.append(item);
        }
        for (const r of sec.reads) {
          const item = el("div", "sh-meta-item");
          item.append(el("span", "sh-meta-label", "Read"));
          item.append(el("span", "sh-prov", r.date));
          if (r.plan) item.append(el("span", "sh-rel-pill", r.plan));
          if (r.tr) item.append(el("span", "sh-rel-pill", r.tr));
          const prov = formatProvenanceBadge(r.blame, headerBy, headerDate, false);
          if (prov) item.append(prov);
          metaList.append(item);
        }
        article.append(metaList);
      }

      sectionEl.append(article);
    }

    main.append(sectionEl);
  }

  // Chains
  if (doc.chains.length > 0) {
    const chainSec = el("section", "sh-book");
    chainSec.append(el("h2", "sh-book-title", "Chains"));
    for (const c of doc.chains as readonly ChainDef[]) {
      const row = el("div", "sh-chain");
      row.append(el("h3", "sh-chain-name", c.name));
      const hops = el("div", "sh-chain-hops");
      c.refs.forEach((r, idx) => {
        if (idx > 0) hops.append(svgEl(ARROW_RIGHT_SVG, "sh-arrow-svg"));
        hops.append(buildRefLinkNode(r, presentRefs));
      });
      if (c.rel !== "see") hops.append(el("span", "sh-rel-pill", c.rel));
      const prov = formatProvenanceBadge(c.blame, headerBy, headerDate, true);
      if (prov) hops.append(prov);
      row.append(hops);
      chainSec.append(row);
    }
    main.append(chainSec);
  }

  // Rules (when sharing full study files that include rules)
  if (doc.rules.length > 0) {
    const ruleSec = el("section", "sh-book");
    ruleSec.append(el("h2", "sh-book-title", "Rules"));
    for (const r of doc.rules) {
      const row = el("div", "sh-rule-item");
      row.append(el("strong", undefined, r.name));
      row.append(document.createTextNode("  "));
      row.append(el("code", "sh-rule-code", `where ${r.whereExpr}`));
      if (r.style) {
        row.append(document.createTextNode(` · mark ${r.style}`));
      }
      for (const t of [...r.tags, ...r.applyTags]) {
        row.append(document.createTextNode(" "));
        row.append(el("span", "sh-tag", t));
      }
      const prov = formatProvenanceBadge(r.blame, headerBy, headerDate, true);
      if (prov) {
        row.append(document.createTextNode(" "));
        row.append(prov);
      }
      ruleSec.append(row);
    }
    main.append(ruleSec);
  }

  // Quiet colophon
  const colophon = el("footer", "sh-colophon");
  colophon.append(el("span", undefined, "Read-only Interleaf preview · Plain-text .leaf format"));
  const openLink = el("a", undefined, "Open Interleaf Reader");
  openLink.href = "/";
  colophon.append(openLink);
  main.append(colophon);

  return main;
}

function renderRawView(source: string): HTMLElement {
  const main = el("main", "sh-raw-main");
  const inner = el("div", "sh-raw-inner");
  const pre = el("pre", "sh-raw-pre");
  const tokenizedLines = tokenizeScript(source.replace(/\r\n/g, "\n"));

  tokenizedLines.forEach((tokens, idx) => {
    const row = el("div", "sh-raw-line");
    row.append(el("span", "sh-raw-num", String(idx + 1)));
    const code = el("span", "sh-raw-code");
    if (tokens.length === 0) {
      code.append(document.createTextNode(" "));
    } else {
      for (const tok of tokens) {
        if (tok.kind === "plain") {
          code.append(document.createTextNode(tok.text));
        } else {
          code.append(el("span", `tok-${tok.kind}`, tok.text));
        }
      }
    }
    row.append(code);
    pre.append(row);
  });

  inner.append(pre);
  main.append(inner);
  return main;
}

export function mountShareView(root: HTMLElement): void {
  // Always render share preview in Paper ground by default (raw mode flips full-bleed Sumi Ink)
  document.documentElement.classList.remove("theme-ink");
  document.documentElement.classList.add("theme-paper");

  let mode: ShareViewMode = "pretty";
  let currentSource: string | null = null;
  let currentDoc: ParsedDocument | null = null;
  let copyConfirmed = false;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const render = (errorMsg?: string | null) => {
    root.innerHTML = "";
    const shell = el("div", mode === "raw" && currentSource ? "sh-shell is-raw" : "sh-shell");

    // Sticky topbar
    const topbar = el("header", "sh-topbar");
    const brand = el("div", "sh-brand");
    const brandLink = el("a", "sh-brand-link");
    brandLink.href = "/";
    brandLink.append(svgEl(INTERLEAF_MARK_SVG, "sh-brand-mark"));
    brandLink.append(el("span", "sh-brand-wordmark", "Interleaf"));
    brand.append(brandLink);
    brand.append(el("span", "sh-ro-tag", "Read-only"));
    topbar.append(brand);

    if (currentSource && currentDoc) {
      // Pretty / Raw .leaf segmented toggle
      const seg = el("div", "sh-mode-seg");
      seg.setAttribute("role", "tablist");
      seg.setAttribute("aria-label", "Preview display mode");

      const prettyBtn = el("button", "sh-mode-btn", "Pretty");
      prettyBtn.type = "button";
      prettyBtn.setAttribute("role", "tab");
      prettyBtn.setAttribute("aria-selected", mode === "pretty" ? "true" : "false");
      prettyBtn.addEventListener("click", () => {
        if (mode !== "pretty") {
          mode = "pretty";
          render();
        }
      });

      const rawBtn = el("button", "sh-mode-btn", "Raw .leaf");
      rawBtn.type = "button";
      rawBtn.setAttribute("role", "tab");
      rawBtn.setAttribute("aria-selected", mode === "raw" ? "true" : "false");
      rawBtn.addEventListener("click", () => {
        if (mode !== "raw") {
          mode = "raw";
          render();
        }
      });

      seg.append(prettyBtn, rawBtn);
      topbar.append(seg);

      // Right actions: Copy, Download .leaf, Print
      const actions = el("div", "sh-actions");
      const copyBtn = el("button", "sh-btn", copyConfirmed ? "Copied" : "Copy");
      copyBtn.type = "button";
      copyBtn.title = "Copy raw .leaf source";
      copyBtn.addEventListener("click", () => {
        if (!currentSource) return;
        void copyTextToClipboard(currentSource).then((ok) => {
          if (!ok) return;
          copyConfirmed = true;
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copyConfirmed = false;
            render();
          }, 1600);
          render();
        });
      });

      const dlBtn = el("button", "sh-btn", "Download");
      dlBtn.type = "button";
      dlBtn.title = "Download canonical .leaf file";
      dlBtn.addEventListener("click", () => {
        if (!currentSource || !currentDoc) return;
        const name = `${slugifyFilename(currentDoc.header.title ?? "interleaf-share")}.leaf`;
        downloadBlobFile(name, currentSource, "text/plain;charset=utf-8");
      });

      const printBtn = el("button", "sh-btn is-ghost sh-print-btn", "Print");
      printBtn.type = "button";
      printBtn.title = "Print or save as PDF";
      printBtn.addEventListener("click", () => {
        if (mode === "raw") {
          mode = "pretty";
          render();
          requestAnimationFrame(() => window.print());
        } else {
          window.print();
        }
      });

      actions.append(copyBtn, dlBtn, printBtn);
      topbar.append(actions);
    } else {
      topbar.append(el("span"));
      const actions = el("div", "sh-actions");
      const home = el("a", "sh-btn is-solid", "Open Reader");
      home.href = "/";
      home.style.textDecoration = "none";
      actions.append(home);
      topbar.append(actions);
    }

    shell.append(topbar);

    if (currentSource && currentDoc) {
      shell.append(mode === "raw" ? renderRawView(currentSource) : renderPrettyView(currentDoc));
    } else {
      const box = el("main", "sh-empty");
      box.append(el("h1", undefined, "Unable to open shared study"));
      box.append(
        el(
          "p",
          undefined,
          errorMsg ?? "This link does not contain a valid Interleaf (.leaf) study preview.",
        ),
      );
      const back = el("a", "sh-btn is-solid", "Open Interleaf Reader");
      back.href = "/";
      back.style.textDecoration = "none";
      box.append(back);
      shell.append(box);
    }

    root.append(shell);
  };

  const loadFromHash = async () => {
    const decoded = await decodeShareHash(window.location.hash);
    if (!decoded.ok) {
      currentSource = null;
      currentDoc = null;
      document.title = "Interleaf | Shared Study";
      render(decoded.error);
      return;
    }
    currentSource = decoded.source;
    currentDoc = parseDocument(decoded.source);
    const title = currentDoc.header.title ?? "Shared Bible Study";
    document.title = `${title} | Interleaf`;
    render();

    // Lazily hydrate bundled BSB Scripture for any books present in the shared study
    const { bookCodesToHydrate } = groupSectionsByBook(currentDoc);
    if (bookCodesToHydrate.length > 0) {
      const results = await Promise.all(bookCodesToHydrate.map((bk) => loadBookBsb(bk).catch(() => false)));
      if (results.some(Boolean) && mode === "pretty") {
        render();
      }
    }
  };

  // Keyboard shortcuts: `1` = Pretty, `2` = Raw .leaf
  window.addEventListener("keydown", (ev) => {
    if (!currentSource || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === "1" && mode !== "pretty") {
      mode = "pretty";
      render();
    } else if (ev.key === "2" && mode !== "raw") {
      mode = "raw";
      render();
    }
  });

  window.addEventListener("hashchange", () => {
    mode = "pretty";
    void loadFromHash();
  });

  void loadFromHash();
}
