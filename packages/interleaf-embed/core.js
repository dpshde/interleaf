/**
 * interleaf-embed — thin consumer Web Component (<interleaf-passage>) combining:
 *   - `interleaf` (single-source-of-truth Rust/WASM `.leaf` parser & `v11n: eng` engine)
 *   - `@faith-tools/bible-sdk` (Scripture text providers, attribution, cache TTL, lazy previews)
 *
 * Zero duplicated parser or versification logic. Light DOM holds plain `.leaf` text as durable fallback.
 */

import { aoLabProvider } from "@faith-tools/bible-sdk/providers/ao-lab";

export const INTERLEAF_PASSAGE_TAG = "interleaf-passage";

const MAX_CHAPTERS_PER_BLOCK = 3;
const SKIP_MARK_SELECTOR =
  ".scripture-verse-number, .scripture-heading, .scripture-subtitle, .scripture-note, .il-ch-break, sup";

const ARROW_RIGHT_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/></svg>`;
const ARROW_BIDIR_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3"/></svg>`;

const ICON_NOTE_SVG = `<svg class="il-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8.75v3.5a1.5 1.5 0 0 1-1.5 1.5H3.75a1.5 1.5 0 0 1-1.5-1.5V5.5A1.5 1.5 0 0 1 3.75 4h3.5"/><path d="M12.25 2.25a1.414 1.414 0 0 1 2 2L8.25 10.25l-2.5.5.5-2.5 6-6Z"/></svg>`;
const ICON_XREF_SVG = `<svg class="il-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5.25h10M10.25 2.75 13 5.25l-2.75 2.5M13 10.75H3M5.75 8.25 3 10.75l2.75 2.5"/></svg>`;
const ICON_READ_SVG = `<svg class="il-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m5.5 8.2 1.7 1.7 3.3-3.5"/></svg>`;
const ICON_CHAIN_SVG = `<svg class="il-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M5 7 3.8 8.2a2.4 2.4 0 0 0 3.4 3.4L8.4 10.4M11 9l1.2-1.2a2.4 2.4 0 0 0-3.4-3.4L7.6 5.6"/></svg>`;
const ICON_RAW_SVG = `<svg class="il-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.25 4.5 2 8l3.25 3.5M10.75 4.5 14 8l-3.25 3.5M9 3.5 7 12.5"/></svg>`;

export const _EMBED_ICONS = {
  note: ICON_NOTE_SVG,
  xref: ICON_XREF_SVG,
  read: ICON_READ_SVG,
  chain: ICON_CHAIN_SVG,
  raw: ICON_RAW_SVG,
  arrowRight: ARROW_RIGHT_SVG,
  arrowBidir: ARROW_BIDIR_SVG,
};

const defaults = {
  engine: null,
  provider: aoLabProvider,
  source: null,
};

let defaultEngineLoader = null;
let sharedEnginePromise = null;
let bibleSdkComponentPromise = null;

export function _setDefaultEngineLoader(loader) {
  defaultEngineLoader = loader;
}

async function resolveDefaultEngine() {
  if (defaults.engine) return defaults.engine;
  if (!defaultEngineLoader) {
    throw new Error(
      "No Interleaf engine configured. Import from 'interleaf-embed' or pass { engine } to defineInterleafPassage().",
    );
  }
  if (!sharedEnginePromise) {
    sharedEnginePromise = Promise.resolve().then(() => defaultEngineLoader());
  }
  return sharedEnginePromise;
}

async function ensureBibleSdkPassageDefined() {
  if (!bibleSdkComponentPromise) {
    bibleSdkComponentPromise = import("@faith-tools/bible-sdk").then((mod) => {
      mod.defineScripturePassage();
      return mod.BIBLE_SDK_PASSAGE_TAG;
    });
  }
  return bibleSdkComponentPromise;
}

/**
 * Splits any Interleaf reference into single-chapter USFM passage IDs accepted by
 * `@faith-tools/bible-sdk`, delegating bounds lookup to the Rust/WASM `v11n: eng` engine.
 */
export function splitRefForBibleSdk(engine, canonOrRaw, maxChapters = MAX_CHAPTERS_PER_BLOCK) {
  const p = engine.parseRef(canonOrRaw);
  if (!p || p.chapter === null || p.chapter === undefined) return [];

  const endCh = p.endChapter ?? p.chapter;
  const segments = [];

  if (p.verseStart === null || p.verseStart === undefined) {
    const limit = Math.min(endCh, p.chapter + maxChapters - 1);
    for (let ch = p.chapter; ch <= limit; ch++) {
      segments.push(`${p.book}.${ch}`);
    }
    return segments;
  }

  const endV = p.verseEnd ?? p.verseStart;
  if (endCh === p.chapter) {
    return [
      endV === p.verseStart
        ? `${p.book}.${p.chapter}.${p.verseStart}`
        : `${p.book}.${p.chapter}.${p.verseStart}-${endV}`,
    ];
  }

  const limit = Math.min(endCh, p.chapter + maxChapters - 1);
  for (let ch = p.chapter; ch <= limit; ch++) {
    const maxV = engine.engMaxVerse(p.book, ch);
    if (!maxV) continue;
    const from = ch === p.chapter ? p.verseStart : 1;
    const to = ch === endCh ? endV : maxV;
    segments.push(from === to ? `${p.book}.${ch}.${from}` : `${p.book}.${ch}.${from}-${to}`);
  }
  return segments;
}

/**
 * Creates a TTL-aware, cross-chapter `ScriptureSource` adapter over any
 * `@faith-tools/bible-sdk` `BibleProvider` (defaults to AO Lab Free Use Bible API).
 */
export function createBibleSdkSource(engine, provider = aoLabProvider) {
  const syncCache = new Map();

  const cacheKey = (canonRef, versionId) => {
    const parsed = engine.parseRef(canonRef);
    const vid = (versionId && versionId.trim()) || provider.defaultVersionId;
    return `${vid}::${parsed?.canonical ?? canonRef}`;
  };

  return {
    id: provider.id,
    defaultVersionId: provider.defaultVersionId,
    bibleProvider: provider,
    peek(canonRef, versionId) {
      const key = cacheKey(canonRef, versionId);
      const entry = syncCache.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
        syncCache.delete(key);
        return undefined;
      }
      return entry;
    },
    async getPassage(canonRef, versionId) {
      const parsed = engine.parseRef(canonRef);
      const segments = splitRefForBibleSdk(engine, canonRef, MAX_CHAPTERS_PER_BLOCK);
      if (!parsed || segments.length === 0) {
        throw new Error(`No fetchable chapter or verse range for '${canonRef}'.`);
      }

      const endCh = parsed.endChapter ?? parsed.chapter;
      const truncatedChapters = endCh - parsed.chapter + 1 > MAX_CHAPTERS_PER_BLOCK;
      const vid = (versionId && versionId.trim()) || provider.defaultVersionId;

      const displays = await Promise.all(segments.map((seg) => provider.getPassage(vid, seg)));

      let html = "";
      if (displays.length === 1) {
        html = displays[0].html;
      } else {
        html = displays
          .map((d, idx) => {
            const chNum = parsed.chapter + idx;
            const divider = idx > 0 ? `<div class="il-ch-break" aria-label="Chapter ${chNum}">Chapter ${chNum}</div>` : "";
            return `${divider}${d.html}`;
          })
          .join("");
      }

      const first = displays[0];
      const expiresAt = displays.reduce((min, d) => {
        const exp = d.cache?.expiresAt;
        if (exp === undefined) return min;
        return min === undefined ? exp : Math.min(min, exp);
      }, undefined);

      const fetched = {
        ref: parsed.canonical,
        html,
        versionAbbreviation: first.version.abbreviation || first.version.id,
        versionTitle: first.version.title || first.version.id,
        attributionText: first.attribution,
        attributionHtml: first.attributionHtml,
        direction: first.direction ?? "ltr",
        containerClass: first.containerAttributes?.class || "scripture-bible",
        expiresAt,
        truncatedChapters,
      };
      syncCache.set(cacheKey(parsed.canonical, vid), fetched);
      return fetched;
    },
  };
}

// --- Display-only syntax highlighting delegates to engine.tokenizeScript (single source in `interleaf`) ---

function tokenizeLeafFallback(source) {
  return String(source ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line ? [{ kind: "plain", text: line }] : []));
}

// --- Inline TreeWalker mark overlay ---

function formatActorDisplay(by) {
  if (!by) return "";
  if (by.startsWith("human:")) return by.slice(6);
  if (by.startsWith("source:")) return by.slice(7);
  if (by.startsWith("group:")) return by.slice(6);
  if (by.startsWith("tool:")) return by.slice(5);
  if (by.startsWith("rule:")) return "rule";
  return by;
}

function isInsideSkipped(node, root) {
  let cur = node.parentNode;
  while (cur && cur !== root) {
    if (cur instanceof Element && cur.matches(SKIP_MARK_SELECTOR)) return true;
    cur = cur.parentNode;
  }
  return false;
}

function collectTextSlices(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const slices = [];
  let rawText = "";
  let prevBlock = null;
  let current = walker.nextNode();
  while (current) {
    if (current.data.length > 0 && !isInsideSkipped(current, root)) {
      const curBlock = current.parentElement?.closest("p, div, li, blockquote") ?? null;
      if (
        rawText.length > 0 &&
        prevBlock !== curBlock &&
        !/\s$/.test(rawText) &&
        !/^\s/.test(current.data)
      ) {
        rawText += " ";
      }
      const start = rawText.length;
      rawText += current.data;
      slices.push({ node: current, start, end: rawText.length });
      prevBlock = curBlock;
    }
    current = walker.nextNode();
  }
  return { rawText, slices };
}

function isProposedBlame(blame) {
  return blame?.status === "proposed";
}

function isMediatedOrAutomatedBlame(blame) {
  return Boolean(
    blame &&
      (blame.actorKind === "ai" || blame.actorKind === "tool" || blame.via || blame.status === "proposed"),
  );
}

function formatBlameBadge(blame) {
  if (!blame) return "";
  const subject = blame.via
    ? `${formatActorDisplay(blame.by)} via ${formatActorDisplay(blame.via)}`
    : blame.by;
  if (blame.verifiedBy) {
    return `${subject} · verified ${formatActorDisplay(blame.verifiedBy)}`;
  }
  if (isProposedBlame(blame)) {
    return `${subject} · proposed`;
  }
  return subject;
}

function markTooltip(mark) {
  const parts = [];
  if (mark.tags?.length) parts.push(mark.tags.join(" "));
  if (isMediatedOrAutomatedBlame(mark.blame)) {
    parts.push(formatBlameBadge(mark.blame));
  } else if (mark.blame?.actorKind && mark.blame.actorKind !== "human") {
    parts.push(mark.blame.by);
  }
  if (mark.tr) parts.push(mark.tr);
  return parts.join(" · ");
}

function wrapTextSlice(textNode, startOffset, endOffset, mark) {
  if (startOffset >= endOffset || startOffset < 0 || endOffset > textNode.data.length) return;
  const parent = textNode.parentNode;
  if (!parent) return;

  const before = textNode.data.slice(0, startOffset);
  const middle = textNode.data.slice(startOffset, endOffset);
  const after = textNode.data.slice(endOffset);

  const el = document.createElement("mark");
  el.className = `il-hl il-hl-${mark.style}`;
  el.setAttribute("part", `mark mark-${mark.style}`);
  if (isProposedBlame(mark.blame)) {
    el.dataset.aiProposed = "true";
  } else if (isMediatedOrAutomatedBlame(mark.blame) && mark.blame.verifiedBy) {
    el.dataset.aiVerified = "true";
  }
  const tip = markTooltip(mark);
  if (tip) el.title = tip;
  el.textContent = middle;

  const frag = document.createDocumentFragment();
  if (before) frag.append(document.createTextNode(before));
  frag.append(el);
  if (after) frag.append(document.createTextNode(after));
  parent.replaceChild(frag, textNode);
}

function applyMarksToContainer(container, marks, engine) {
  const unmatchedMarks = [];
  const wholeMarks = marks.filter((m) => !m.quote && m.style !== "none");
  if (wholeMarks.length > 0) {
    const primary = wholeMarks[0];
    container.dataset.wholeMark = primary.style;
    if (isProposedBlame(primary.blame)) {
      container.dataset.wholeMarkAiProposed = "true";
    }
  }

  for (const mark of marks.filter((m) => Boolean(m.quote) && m.style !== "none")) {
    const { rawText, slices } = collectTextSlices(container);
    const span = engine.findPhraseSpan(rawText, mark.quote ?? "");
    if (!span) {
      unmatchedMarks.push(mark);
      continue;
    }
    const targets = [];
    for (const s of slices) {
      if (s.end <= span.start || s.start >= span.end) continue;
      const origStart = Math.max(0, span.start - s.start);
      const origEnd = Math.min(s.end - s.start, span.end - s.start);
      targets.push({ node: s.node, origStart, origEnd });
    }
    for (let k = targets.length - 1; k >= 0; k--) {
      const t = targets[k];
      wrapTextSlice(t.node, t.origStart, t.origEnd, mark);
    }
  }
  return { unmatchedMarks };
}

// --- Shadow DOM Stylesheet (full --il-* tokens + ::part hooks + icon slots) ---

const WIDGET_STYLES = `
:host {
  display: block;
  font-family: var(--il-font-sans, "Source Sans 3", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  color-scheme: light;
}

.il-sheet {
  --bg: var(--il-bg, transparent);
  --hover: var(--il-hover, rgba(26, 26, 26, 0.045));
  --border: var(--il-border, rgba(26, 26, 26, 0.12));
  --border-strong: var(--il-border-strong, rgba(26, 26, 26, 0.24));
  --rule-top: var(--il-rule-top, rgba(195, 61, 41, 0.45));
  --ink: var(--il-ink, #1a1a1a);
  --ink-soft: var(--il-ink-soft, #5c5851);
  --ink-faint: var(--il-ink-faint, #7d786f);
  --accent: var(--il-accent, #c33d29);
  --accent-ink: var(--il-accent-ink, #9d2b1b);
  --ai: var(--il-ai, #683ea1);
  --ai-soft: var(--il-ai-soft, rgba(104, 62, 161, 0.09));
  --ok: var(--il-ok, #1d6840);
  --red-letter: var(--il-red-letter, #9d2b1b);
  --popover-bg: var(--il-popover-bg, #fdfcf9);

  --hl-gold: var(--il-hl-gold, rgba(201, 152, 46, 0.24));
  --hl-blue: var(--il-hl-blue, rgba(78, 144, 224, 0.22));
  --hl-green: var(--il-hl-green, rgba(54, 158, 102, 0.21));
  --hl-pink: var(--il-hl-pink, rgba(214, 96, 128, 0.21));
  --hl-purple: var(--il-hl-purple, rgba(138, 98, 204, 0.21));
  --hl-orange: var(--il-hl-orange, rgba(224, 132, 62, 0.23));

  --sumi-bg: var(--il-raw-bg, #1b1a18);
  --sumi-text: var(--il-raw-ink, #f2ede2);
  --sumi-muted: var(--il-raw-muted, #a8a094);
  --sumi-anchor: #f07867;
  --sumi-ai: #c2a0f2;
  --sumi-ok: #6cd09a;

  background: var(--bg);
  color: var(--ink);
  border-top: 2px solid var(--rule-top);
  border-bottom: 1px solid var(--border-strong);
  max-width: var(--il-max-width, 44rem);
  box-sizing: border-box;
}

.il-sheet[data-theme="dark"] {
  color-scheme: dark;
  --bg: var(--il-bg, transparent);
  --hover: var(--il-hover, rgba(242, 237, 226, 0.06));
  --border: var(--il-border, rgba(242, 237, 226, 0.13));
  --border-strong: var(--il-border-strong, rgba(242, 237, 226, 0.24));
  --rule-top: var(--il-rule-top, rgba(240, 120, 103, 0.5));
  --ink: var(--il-ink, #f2ede2);
  --ink-soft: var(--il-ink-soft, #a8a094);
  --ink-faint: var(--il-ink-faint, #7d766b);
  --accent: var(--il-accent, #f07867);
  --accent-ink: var(--il-accent-ink, #f07867);
  --ai: var(--il-ai, #c2a0f2);
  --ai-soft: var(--il-ai-soft, rgba(194, 160, 242, 0.14));
  --ok: var(--il-ok, #6cd09a);
  --red-letter: var(--il-red-letter, #f08a7b);
  --popover-bg: var(--il-popover-bg, #24221f);

  --hl-gold: var(--il-hl-gold, rgba(224, 178, 76, 0.24));
  --hl-blue: var(--il-hl-blue, rgba(104, 168, 244, 0.25));
  --hl-green: var(--il-hl-green, rgba(84, 196, 136, 0.22));
  --hl-pink: var(--il-hl-pink, rgba(235, 118, 150, 0.24));
  --hl-purple: var(--il-hl-purple, rgba(176, 136, 236, 0.24));
  --hl-orange: var(--il-hl-orange, rgba(238, 152, 86, 0.24));
}

@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) .il-sheet:not([data-theme="light"]) {
    color-scheme: dark;
    --bg: var(--il-bg, transparent);
    --hover: var(--il-hover, rgba(242, 237, 226, 0.06));
    --border: var(--il-border, rgba(242, 237, 226, 0.13));
    --border-strong: var(--il-border-strong, rgba(242, 237, 226, 0.24));
    --rule-top: var(--il-rule-top, rgba(240, 120, 103, 0.5));
    --ink: var(--il-ink, #f2ede2);
    --ink-soft: var(--il-ink-soft, #a8a094);
    --ink-faint: var(--il-ink-faint, #7d766b);
    --accent: var(--il-accent, #f07867);
    --accent-ink: var(--il-accent-ink, #f07867);
    --ai: var(--il-ai, #c2a0f2);
    --ai-soft: var(--il-ai-soft, rgba(194, 160, 242, 0.14));
    --ok: var(--il-ok, #6cd09a);
    --red-letter: var(--il-red-letter, #f08a7b);
    --popover-bg: var(--il-popover-bg, #24221f);
    --hl-gold: var(--il-hl-gold, rgba(224, 178, 76, 0.24));
    --hl-blue: var(--il-hl-blue, rgba(104, 168, 244, 0.25));
    --hl-green: var(--il-hl-green, rgba(84, 196, 136, 0.22));
    --hl-pink: var(--il-hl-pink, rgba(235, 118, 150, 0.24));
    --hl-purple: var(--il-hl-purple, rgba(176, 136, 236, 0.24));
    --hl-orange: var(--il-hl-orange, rgba(238, 152, 86, 0.24));
  }
}

.il-doc-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem 1rem;
  padding: 0.65rem 0 0.55rem;
  border-bottom: 1px solid var(--border);
}

.il-doc-title {
  font-family: var(--il-font-serif, "Literata", "Newsreader", Georgia, serif);
  font-size: 1.02rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ink);
}

.il-doc-meta { font-size: 0.74rem; color: var(--ink-soft); }

.il-block { padding: 0.9rem 0 0; }
.il-block + .il-block { border-top: 1px solid var(--border-strong); }

.il-block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem 0.75rem;
  margin-bottom: 0.5rem;
}

.il-ref-group { display: flex; align-items: baseline; gap: 0.45rem; }
.il-ref-link { font-size: 0.875rem; font-weight: 600; letter-spacing: -0.01em; color: var(--ink); text-decoration: none; }
.il-ref-link:hover { color: var(--accent-ink); }
.il-version-tag { font-size: 0.71rem; font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; color: var(--ink-faint); }
.il-author-meta { font-size: 0.74rem; color: var(--ink-soft); }

.il-scripture-wrap { padding-bottom: 0.8rem; }
.il-scripture {
  font-family: var(--il-font-serif, "Literata", "Newsreader", Georgia, serif);
  font-size: var(--il-font-size, 1.08rem);
  line-height: var(--il-line-height, 1.68);
  color: var(--ink);
  overflow-wrap: break-word;
}

.il-scripture[data-whole-mark] { padding: 0.35rem 0.6rem; }
.il-scripture[data-whole-mark="gold"] { background: var(--hl-gold); }
.il-scripture[data-whole-mark="blue"] { background: var(--hl-blue); }
.il-scripture[data-whole-mark="green"] { background: var(--hl-green); }
.il-scripture[data-whole-mark="pink"] { background: var(--hl-pink); }
.il-scripture[data-whole-mark="purple"] { background: var(--hl-purple); }
.il-scripture[data-whole-mark="orange"] { background: var(--hl-orange); }
.il-scripture[data-whole-mark="underline"] { text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 3px; padding: 0; }
.il-scripture[data-whole-mark-ai-proposed="true"] { background: var(--ai-soft); border-inline-start: 2px dotted var(--ai); padding-inline-start: 0.65rem; }

.il-scripture .scripture-verse-number,
.il-scripture sup[data-v] {
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.64em;
  font-weight: 500;
  color: var(--ink-faint);
  vertical-align: super;
  line-height: 1;
  margin-inline-end: 0.16em;
  user-select: none;
}
:host([verse-numbers="hide"]) .il-scripture .scripture-verse-number,
:host([verse-numbers="hide"]) .il-scripture sup[data-v] { display: none; }

.il-scripture .scripture-heading {
  display: block;
  margin: 0.8em 0 0.3em;
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.79rem;
  font-weight: 600;
  color: var(--ink-soft);
}
.il-scripture > .scripture-heading:first-child { margin-top: 0; }
:host([headings="hide"]) .il-scripture .scripture-heading { display: none; }

.il-scripture .scripture-subtitle { margin: 0 0 0.45em; font-style: italic; font-size: 0.92em; color: var(--ink-soft); }
.il-scripture .scripture-jesus, .il-scripture .fb-wj { color: var(--red-letter); }
:host([red-letter="off"]) .il-scripture .scripture-jesus,
:host([red-letter="off"]) .il-scripture .fb-wj { color: inherit; }
.il-scripture .scripture-poetry { display: block; padding-inline-start: calc(var(--indent, 1) * 1.35em); }
.il-scripture .scripture-break { height: 0.55em; }

.il-ch-break {
  margin: 0.8rem 0 0.4rem;
  padding-top: 0.45rem;
  border-top: 1px solid var(--border);
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.il-scripture .scripture-note { display: inline; user-select: none; }
:host([publisher-notes="hide"]) .il-scripture .scripture-note { display: none; }
.il-scripture .scripture-note-button {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.05em;
  height: 1.05em;
  margin-inline: 0.06em;
  vertical-align: 0.35em;
  border-radius: 3px;
  color: var(--ink-faint);
  font-size: 0.7em;
}
.il-scripture .scripture-note-button:hover { color: var(--ink); background: var(--hover); }
.il-scripture .scripture-note-button svg { width: 0.72em; height: 0.72em; }
.il-scripture .scripture-note-text,
.il-attr-popover {
  max-width: min(21rem, calc(100vw - 24px));
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  background: var(--popover-bg);
  color: var(--ink);
  box-shadow: 0 8px 24px -6px rgba(0, 0, 0, 0.16);
  font: 12.5px/1.5 var(--il-font-sans, system-ui, sans-serif);
  white-space: normal;
}
.il-attr-popover a { color: var(--accent-ink); text-decoration: none; }

mark.il-hl { color: inherit; border-radius: 2px; padding: 0.03em 0.12em; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
mark.il-hl-gold { background: var(--hl-gold); }
mark.il-hl-blue { background: var(--hl-blue); }
mark.il-hl-green { background: var(--hl-green); }
mark.il-hl-pink { background: var(--hl-pink); }
mark.il-hl-purple { background: var(--hl-purple); }
mark.il-hl-orange { background: var(--hl-orange); }
mark.il-hl-underline { background: transparent; padding: 0; text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 1.6px; text-underline-offset: 3px; }
mark.il-hl[data-ai-proposed="true"] { background: var(--ai-soft); text-decoration: underline dotted var(--ai); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }

.il-degraded-marks { margin-top: 0.45rem; display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; align-items: center; font-size: 0.75rem; color: var(--ink-soft); }
.il-degraded-item { display: inline-flex; align-items: center; gap: 0.35rem; }
.il-swatch { width: 0.5rem; height: 0.5rem; border-radius: 1px; display: inline-block; flex-shrink: 0; }
.il-swatch-gold { background: #c9982e; }
.il-swatch-blue { background: #4e90e0; }
.il-swatch-green { background: #369e66; }
.il-swatch-pink { background: #d66080; }
.il-swatch-purple { background: #8a62cc; }
.il-swatch-orange { background: #e0843e; }
.il-swatch-underline { background: var(--accent); }

.il-loading { font-size: 0.84rem; color: var(--ink-faint); padding: 0.25rem 0; }
.il-error { font-size: 0.82rem; color: var(--accent-ink); padding: 0.25rem 0; }

.il-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-top: 1px solid var(--border);
  min-height: 2.25rem;
}

.il-tabs { display: flex; align-items: center; gap: 0.9rem; overflow-x: auto; scrollbar-width: none; }
.il-tabs::-webkit-scrollbar { display: none; }

.il-tab {
  all: unset;
  position: relative;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  padding: 0.55rem 0.1rem;
  font-size: 0.74rem;
  font-weight: 500;
  color: var(--ink-soft);
  white-space: nowrap;
  transition: color 120ms ease;
}
.il-tab-icon, .il-tab slot::slotted(*) { width: 0.95rem; height: 0.95rem; display: block; flex-shrink: 0; }
.il-tab:hover { color: var(--ink); }
.il-tab[aria-expanded="true"] { color: var(--accent-ink); }
.il-tab[aria-expanded="true"]::before { content: ""; position: absolute; top: -1px; left: 0; right: 0; height: 2px; background: var(--accent); }
.il-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.il-tab-count { font-size: 0.72rem; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ink-faint); }
.il-tab[aria-expanded="true"] .il-tab-count { color: var(--accent-ink); }

.il-row-end { display: flex; align-items: center; gap: 0.7rem; flex-shrink: 0; }
.il-source-btn { all: unset; cursor: pointer; font-size: 0.71rem; color: var(--ink-faint); white-space: nowrap; padding: 0.2rem 0; }
.il-source-btn:hover { color: var(--ink-soft); }
.il-source-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.il-panel { padding: 0.75rem 0 0.85rem; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 0.6rem; }
.il-panel[hidden] { display: none; }

.il-note-item { font-size: 0.9rem; line-height: 1.58; color: var(--ink); }
.il-note-item + .il-note-item { padding-top: 0.55rem; border-top: 1px solid var(--border); }
.il-note-item p { margin: 0 0 0.35rem; }
.il-note-item p:last-child { margin-bottom: 0; }
.il-note-item ul { margin: 0.1rem 0 0.25rem; padding-left: 1.1rem; }
.il-note-item li { margin-bottom: 0.25rem; }
.il-note-item li:last-child { margin-bottom: 0; }

.il-meta-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.55rem; margin-top: 0.3rem; font-size: 0.72rem; color: var(--ink-faint); }
.il-tag { font-size: 0.72rem; color: var(--ink-faint); font-family: var(--il-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.il-prov { font-size: 0.72rem; color: var(--ink-faint); }
.il-prov.is-ai { color: var(--ai); font-weight: 500; }
.il-prov.is-verified { color: var(--ok); font-weight: 500; }

.il-ref-inline {
  all: unset;
  cursor: pointer;
  color: var(--accent-ink);
  font-weight: 500;
  border-radius: 2px;
  padding: 0 0.12em;
  margin: 0 -0.12em;
  transition: background-color 120ms ease;
}
.il-ref-inline:hover, .il-ref-inline[aria-expanded="true"] { background: var(--hover); }
.il-ref-inline:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.il-xref-list { display: flex; flex-direction: column; }
.il-xref-row { padding: 0.42rem 0; }
.il-xref-row:first-child { padding-top: 0; }
.il-xref-row:last-child { padding-bottom: 0; }
.il-xref-row + .il-xref-row { border-top: 1px solid var(--border); }
.il-xref-trigger {
  all: unset;
  cursor: pointer;
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.15rem 0.75rem;
  padding: 0.1rem 0;
}
.il-xref-trigger:hover .il-xref-ref, .il-xref-trigger[aria-expanded="true"] .il-xref-ref { color: var(--accent-ink); }
.il-xref-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.il-xref-main { display: inline-flex; align-items: center; gap: 0.38rem; }
.il-xref-main svg { width: 0.8rem; height: 0.8rem; color: var(--ink-faint); flex-shrink: 0; }
.il-xref-ref { font-size: 0.85rem; font-weight: 600; color: var(--ink); transition: color 120ms ease; }
.il-xref-meta { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.45rem; font-size: 0.72rem; color: var(--ink-faint); }
.il-rel { text-transform: lowercase; font-style: italic; color: var(--ink-soft); }

.il-preview { margin: 0.5rem 0 0.15rem; padding: 0.05rem 0 0.05rem 0.85rem; border-inline-start: 2px solid var(--border-strong); }
.il-preview[hidden] { display: none; }
.il-preview bible-sdk-passage {
  --scripture-font-size: 0.94rem;
  --scripture-line-height: 1.58;
  --scripture-font-family: var(--il-font-serif, "Literata", "Newsreader", Georgia, serif);
  --scripture-max-width: 100%;
}

.il-chain-item + .il-chain-item { padding-top: 0.5rem; border-top: 1px solid var(--border); }
.il-chain-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem 0.5rem; margin-bottom: 0.3rem; font-size: 0.82rem; }
.il-chain-name { font-weight: 600; color: var(--ink); }
.il-chain-hops { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.4rem; font-size: 0.84rem; }
.il-hop-arrow { color: var(--ink-faint); font-size: 0.76rem; user-select: none; }
.il-read-line { font-size: 0.82rem; color: var(--ink-soft); }

.il-raw-wrap { position: relative; background: var(--sumi-bg); }
.il-raw-wrap[hidden] { display: none; }
.il-raw-actions { position: absolute; top: 0.45rem; right: 0.6rem; display: flex; align-items: center; gap: 0.25rem; z-index: 1; }
.il-raw-btn { all: unset; cursor: pointer; font-size: 0.71rem; font-weight: 500; color: var(--sumi-muted); padding: 0.2rem 0.45rem; border-radius: 3px; }
.il-raw-btn:hover { color: var(--sumi-text); background: rgba(242, 237, 226, 0.08); }
.il-raw-btn[hidden] { display: none; }
.il-raw-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.il-raw-scroll { max-height: 24rem; overflow: auto; }
.il-raw-stage { display: grid; min-height: 9rem; }
.il-raw-backdrop, .il-raw-editor {
  grid-area: 1 / 1;
  width: 100%;
  box-sizing: border-box;
  margin: 0;
  border: 0;
  padding: 2rem 1rem 0.9rem;
  font-family: var(--il-font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 0.79rem;
  line-height: 1.62;
  letter-spacing: 0;
  tab-size: 2;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: break-word;
}
.il-raw-backdrop { pointer-events: none; color: var(--sumi-text); overflow: hidden; user-select: none; }
.il-raw-backdrop span { font-weight: 400 !important; font-style: normal !important; }
.il-raw-editor { outline: none; resize: none; overflow: hidden; background: transparent; color: transparent; -webkit-text-fill-color: transparent; caret-color: var(--sumi-text); }
.il-raw-editor::selection { background: rgba(240, 120, 103, 0.3); }

.il-raw-pane {
  color: var(--sumi-text);
  padding: 2rem 1rem 0.9rem;
  overflow-x: auto;
  font-family: var(--il-font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 0.79rem;
  line-height: 1.62;
  margin: 0;
}

.tok-comment { color: #787167; font-style: italic; }
.tok-header-kw { color: #d6c5a3; font-weight: 600; }
.tok-anchor { color: var(--sumi-anchor); font-weight: 600; }
.tok-kw { color: #e2b868; }
.tok-op { color: var(--sumi-muted); }
.tok-ref { color: #8ab8f0; }
.tok-strongs { color: #e2b868; font-weight: 600; }
.tok-string { color: #b7d9a8; }
.tok-regex { color: #f0a169; }
.tok-tag { color: var(--sumi-anchor); }
.tok-bracket { color: var(--sumi-muted); }
.tok-date { color: var(--sumi-muted); }
.tok-blame-ai { color: var(--sumi-ai); }
.tok-blame-human { color: var(--sumi-ok); }
.tok-blame-source { color: #d6b684; }
.tok-style-gold { color: #e5b856; font-weight: 600; }
.tok-style-blue { color: #7cb6f7; font-weight: 600; }
.tok-style-green { color: #6cd09a; font-weight: 600; }
.tok-style-pink { color: #f08ca8; font-weight: 600; }
.tok-style-purple { color: #c2a0f2; font-weight: 600; }
.tok-style-orange { color: #f0a268; font-weight: 600; }
.tok-style-underline { color: var(--sumi-anchor); text-decoration: underline; }
.tok-md-marker { color: var(--sumi-muted); opacity: 0.72; }
.tok-md-bold { font-weight: 700; }
.tok-md-italic { font-style: italic; }
.tok-md-bold-italic { font-weight: 700; font-style: italic; }

.il-diag-bar { padding: 0.5rem 0; border-top: 1px solid var(--border); font-size: 0.75rem; color: var(--accent-ink); display: flex; flex-direction: column; gap: 0.15rem; }
`;

// --- DOM helpers & Custom Element ---

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function dedent(raw) {
  const lines = String(raw ?? "").replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let minIndent = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines.join("\n");
  return lines.map((l) => (l.trim() ? l.slice(minIndent) : "")).join("\n");
}

function routeBibleUrl(engine, canonOrRaw) {
  const p = engine.parseRef(canonOrRaw);
  if (!p || p.chapter === null || p.chapter === undefined) return null;
  const book = p.book.toLowerCase();
  const endCh = p.endChapter ?? p.chapter;
  if (p.verseStart === null || p.verseStart === undefined) {
    return `https://route.bible/${book}.${p.chapter}${endCh !== p.chapter ? `-${endCh}` : ""}`;
  }
  const endV = p.verseEnd ?? p.verseStart;
  if (endCh !== p.chapter) return `https://route.bible/${book}.${p.chapter}.${p.verseStart}-${book}.${endCh}.${endV}`;
  if (endV !== p.verseStart) return `https://route.bible/${book}.${p.chapter}.${p.verseStart}-${endV}`;
  return `https://route.bible/${book}.${p.chapter}.${p.verseStart}`;
}

function groupPassageBlocks(doc) {
  const map = new Map();
  const ensure = (ref) => {
    let g = map.get(ref);
    if (!g) {
      g = { ref, marks: [], notes: [], xrefs: [], reads: [] };
      map.set(ref, g);
    }
    return g;
  };
  for (const a of doc.artifacts ?? []) {
    if (a.kind === "xref" && typeof a.id === "string" && a.id.startsWith("chain:")) continue;
    if (a.kind === "mark") ensure(a.ref).marks.push(a);
    else if (a.kind === "note") ensure(a.ref).notes.push(a);
    else if (a.kind === "xref") ensure(a.from).xrefs.push(a);
    else if (a.kind === "read") ensure(a.ref).reads.push(a);
  }
  return [...map.values()];
}

function buildProvenanceSpan(blame, headerBy) {
  if (!blame) return null;
  if (isMediatedOrAutomatedBlame(blame)) {
    const label = formatBlameBadge(blame);
    return el("span", `il-prov ${blame.verifiedBy ? "is-verified" : "is-ai"}`, label);
  }
  if (headerBy !== blame.by && blame.by !== "human:anonymous") {
    return el("span", "il-prov", formatActorDisplay(blame.by));
  }
  return null;
}

function wirePublisherNotes(container) {
  for (const note of container.querySelectorAll(".scripture-note")) {
    const btn = note.querySelector(".scripture-note-button");
    const txt = note.querySelector(".scripture-note-text");
    if (!btn || !txt || !("popover" in txt)) continue;
    txt.popover = "auto";
    btn.popoverTargetElement = txt;
    txt.addEventListener("beforetoggle", (ev) => {
      btn.setAttribute("aria-expanded", String(ev.newState === "open"));
    });
  }
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class InterleafPassageElement extends BaseHTMLElement {
  static observedAttributes = [
    "version",
    "theme",
    "expand",
    "source",
    "editable",
    "verse-numbers",
    "headings",
    "red-letter",
    "publisher-notes",
  ];

  constructor() {
    super();
    for (const dsdTpl of this.querySelectorAll("template[shadowrootmode]")) {
      dsdTpl.remove();
    }
    this._hadPreRenderedShadow = Boolean(this.shadowRoot && this.shadowRoot.childElementCount > 0);
    this._shadow = this.shadowRoot || this.attachShadow({ mode: "open" });
    this._styleEl = document.createElement("style");
    this._styleEl.textContent = WIDGET_STYLES;
    this._sheet = el("section", "il-sheet");
    this._sheet.setAttribute("part", "sheet");
    this._sheet.setAttribute("aria-label", "Interleaf passage study");
    this._blocksHost = el("div", "il-blocks-host");
    this._rawWrap = el("div", "il-raw-wrap");
    this._rawWrap.setAttribute("part", "panel panel-raw raw");
    this._rawWrap.hidden = true;
    this._sheet.append(this._blocksHost, this._rawWrap);
    this._mountedLiveSheet = false;
    this._hasSettled = false;

    this._engine = null;
    this._customProvider = null;
    this._customSource = null;
    this._cachedSourceFor = null;
    this._explicitLeafSource = null;
    this._baselineSource = null;
    this._activeTab = null;
    this._renderGen = 0;
    this._copiedTimer = null;
    this._editTimer = null;
    this._rawEditor = null;
    this._rawBackdrop = null;
    this._resetBtn = null;
    this._rawBuiltEditable = null;
    this._systemMedia = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    this._onSystemTheme = () => this._syncTheme();
  }

  get editable() {
    return this.hasAttribute("editable");
  }
  set editable(value) {
    if (value) this.setAttribute("editable", "");
    else this.removeAttribute("editable");
  }

  get engine() {
    return this._engine ?? defaults.engine;
  }
  set engine(value) {
    this._engine = value;
    this._cachedSourceFor = null;
    this._scheduleRender(false);
  }

  get leafSource() {
    if (this._explicitLeafSource !== null) return this._explicitLeafSource;
    const attr = this.getAttribute("source");
    if (attr !== null) return attr;
    const pre = this.querySelector("pre, script[type='text/interleaf'], template:not([shadowrootmode])");
    if (typeof HTMLTemplateElement !== "undefined" && pre instanceof HTMLTemplateElement) {
      return dedent(pre.content.textContent ?? "");
    }
    if (pre) return dedent(pre.textContent ?? "");
    let rawText = "";
    for (const node of this.childNodes) {
      if (node instanceof Element && node.hasAttribute("slot")) continue;
      rawText += node.textContent ?? "";
    }
    return dedent(rawText);
  }
  set leafSource(value) {
    this._explicitLeafSource = value;
    this._baselineSource = value;
    this._scheduleRender(false);
  }

  get bibleProvider() {
    return this._customProvider ?? defaults.provider ?? aoLabProvider;
  }
  set bibleProvider(provider) {
    this._customProvider = provider;
    this._customSource = null;
    this._cachedSourceFor = null;
    this._scheduleRender(false);
  }

  get scriptureSource() {
    return this._customSource ?? defaults.source;
  }
  set scriptureSource(source) {
    this._customSource = source;
    this._scheduleRender(false);
  }

  _resolveSource(engine) {
    if (this._customSource) return this._customSource;
    if (defaults.source) return defaults.source;
    const provider = this._customProvider ?? defaults.provider ?? aoLabProvider;
    if (!this._cachedSourceFor || this._cachedSourceFor.provider !== provider || this._cachedSourceFor.engine !== engine) {
      this._cachedSourceFor = { provider, engine, source: createBibleSdkSource(engine, provider) };
    }
    return this._cachedSourceFor.source;
  }

  _getVersionId(source) {
    return this.getAttribute("version")?.trim() || source.defaultVersionId;
  }

  _getInitialTab() {
    const raw = (this.getAttribute("expand") ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .find(Boolean);
    return raw ?? null;
  }

  _syncTheme() {
    const attr = (this.getAttribute("theme") ?? "light").toLowerCase();
    const dark = attr === "dark" || (attr === "auto" && Boolean(this._systemMedia?.matches));
    const resolved = dark ? "dark" : "light";
    this._sheet.dataset.theme = resolved;
    const preSheet = !this._mountedLiveSheet ? this._shadow.querySelector(".il-sheet") : null;
    if (preSheet && preSheet !== this._sheet) {
      preSheet.dataset.theme = resolved;
    }
    for (const child of this._sheet.querySelectorAll("bible-sdk-passage")) {
      child.setAttribute("theme", resolved);
    }
  }

  connectedCallback() {
    this._systemMedia?.addEventListener("change", this._onSystemTheme);
    this._syncTheme();
    if (this._baselineSource === null) {
      this._baselineSource = this.leafSource;
    }
    this._activeTab = this._getInitialTab();
    this._scheduleRender(false);
  }

  disconnectedCallback() {
    this._systemMedia?.removeEventListener("change", this._onSystemTheme);
    if (this._copiedTimer !== null) clearTimeout(this._copiedTimer);
    if (this._editTimer !== null) clearTimeout(this._editTimer);
    this._renderGen += 1;
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal || !this.isConnected) return;
    if (name === "theme") {
      this._syncTheme();
      return;
    }
    if (name === "verse-numbers" || name === "headings" || name === "red-letter" || name === "publisher-notes") {
      return;
    }
    if (name === "expand") this._activeTab = this._getInitialTab();
    if (name === "source") this._baselineSource = newVal ?? "";
    this._scheduleRender(false);
  }

  _scheduleRender(fromRawEdit) {
    if (!this.isConnected) return;
    const gen = ++this._renderGen;
    void this._render(gen, fromRawEdit);
  }

  _mountLazyPreview(slot, engine, source, canonRef) {
    if (slot.dataset.loaded === "true") return;
    slot.dataset.loaded = "true";
    slot.replaceChildren();

    const versionId = this._getVersionId(source);
    const cached = source.peek?.(canonRef, versionId);
    if (cached) {
      const body = el("div", "il-scripture");
      body.dir = cached.direction;
      body.innerHTML = cached.html;
      wirePublisherNotes(body);
      slot.append(body);
      return;
    }

    const segments = splitRefForBibleSdk(engine, canonRef, 2);
    const theme = this._sheet.dataset.theme === "dark" ? "dark" : "light";

    if (segments.length === 1) {
      slot.append(el("div", "il-loading", "Loading…"));
      ensureBibleSdkPassageDefined()
        .then((tag) => {
          slot.replaceChildren();
          const passageEl = document.createElement(tag);
          passageEl.bibleProvider = source.bibleProvider;
          passageEl.setAttribute("bible-version-id", versionId);
          passageEl.setAttribute("passage-id", segments[0]);
          passageEl.setAttribute("reference", "heading");
          passageEl.setAttribute("theme", theme);
          slot.append(passageEl);
        })
        .catch(() => {
          slot.replaceChildren(el("div", "il-error", `Unavailable in ${versionId}.`));
        });
      return;
    }

    slot.append(el("div", "il-loading", "Loading…"));
    source
      .getPassage(canonRef, versionId)
      .then((fetched) => {
        slot.replaceChildren();
        const body = el("div", "il-scripture");
        body.dir = fetched.direction;
        body.innerHTML = fetched.html;
        wirePublisherNotes(body);
        slot.append(body);
      })
      .catch(() => {
        slot.replaceChildren(el("div", "il-error", `Unavailable in ${versionId}.`));
      });
  }

  _renderNoteBody(text, engine, source, previewHost) {
    const frag = document.createDocumentFragment();
    let listEl = null;
    let paraLines = [];

    const appendInline = (parent, line) => {
      const re = /\[\[([^\]]+)\]\]/g;
      let cursor = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        if (m.index > cursor) parent.append(document.createTextNode(line.slice(cursor, m.index)));
        const parsed = engine.parseRef(m[1].trim());
        if (parsed && parsed.chapter !== null && parsed.chapter !== undefined) {
          const btn = el("button", "il-ref-inline", engine.humanRefLabel(parsed.canonical));
          btn.type = "button";
          btn.setAttribute("aria-expanded", "false");
          btn.addEventListener("click", () => {
            const isSameOpen = previewHost.dataset.activeRef === parsed.canonical && !previewHost.hidden;
            if (isSameOpen) {
              previewHost.hidden = true;
              btn.setAttribute("aria-expanded", "false");
            } else {
              previewHost.dataset.activeRef = parsed.canonical;
              previewHost.dataset.loaded = "false";
              previewHost.hidden = false;
              btn.setAttribute("aria-expanded", "true");
              this._mountLazyPreview(previewHost, engine, source, parsed.canonical);
            }
          });
          parent.append(btn);
        } else {
          parent.append(document.createTextNode(m[0]));
        }
        cursor = m.index + m[0].length;
      }
      if (cursor < line.length) parent.append(document.createTextNode(line.slice(cursor)));
    };

    const flushPara = () => {
      if (!paraLines.length) return;
      const p = el("p");
      paraLines.forEach((ln, idx) => {
        if (idx > 0) p.append(document.createElement("br"));
        appendInline(p, ln);
      });
      frag.append(p);
      paraLines = [];
    };

    for (const raw of String(text ?? "").split("\n")) {
      const t = raw.trim();
      if (!t) {
        flushPara();
        listEl = null;
        continue;
      }
      if (t.startsWith("- ") || t.startsWith("* ")) {
        flushPara();
        if (!listEl) {
          listEl = el("ul");
          frag.append(listEl);
        }
        const li = el("li");
        appendInline(li, t.slice(2).trim());
        listEl.append(li);
      } else {
        listEl = null;
        paraLines.push(t);
      }
    }
    flushPara();
    return frag;
  }

  _buildNotesPanel(notes, headerBy, engine, source) {
    const panel = el("div", "il-panel");
    panel.setAttribute("part", "panel panel-notes");
    panel.hidden = true;
    const inlinePreview = el("div", "il-preview");
    inlinePreview.setAttribute("part", "preview");
    inlinePreview.hidden = true;

    for (const note of notes) {
      const item = el("div", "il-note-item");
      item.setAttribute("part", "note");
      item.append(this._renderNoteBody(note.text, engine, source, inlinePreview));
      const metaLine = el("div", "il-meta-line");
      const prov = buildProvenanceSpan(note.blame, headerBy);
      if (prov) metaLine.append(prov);
      for (const tag of note.tags ?? []) metaLine.append(el("span", "il-tag", tag));
      if (metaLine.childElementCount > 0) item.append(metaLine);
      panel.append(item);
    }
    panel.append(inlinePreview);
    return panel;
  }

  _buildXrefsPanel(xrefs, headerBy, engine, source) {
    const panel = el("div", "il-panel");
    panel.setAttribute("part", "panel panel-xrefs");
    panel.hidden = true;
    const list = el("div", "il-xref-list");

    for (const xr of xrefs) {
      const row = el("div", "il-xref-row");
      row.setAttribute("part", "xref");
      const preview = el("div", "il-preview");
      preview.setAttribute("part", "preview");
      preview.hidden = true;

      const trigger = el("button", "il-xref-trigger");
      trigger.type = "button";
      trigger.setAttribute("aria-expanded", "false");

      const main = el("span", "il-xref-main");
      main.innerHTML = `${xr.bidirectional ? ARROW_BIDIR_SVG : ARROW_RIGHT_SVG}<span class="il-xref-ref">${engine.humanRefLabel(xr.to)}</span>`;

      const meta = el("span", "il-xref-meta");
      if (xr.rel && xr.rel !== "see") meta.append(el("span", "il-rel", xr.rel));
      const prov = buildProvenanceSpan(xr.blame, headerBy);
      if (prov) meta.append(prov);

      trigger.append(main, meta);
      trigger.addEventListener("click", () => {
        const open = preview.hidden;
        preview.hidden = !open;
        trigger.setAttribute("aria-expanded", String(open));
        if (open) this._mountLazyPreview(preview, engine, source, xr.to);
      });

      row.append(trigger, preview);
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  _buildReadsPanel(reads) {
    const panel = el("div", "il-panel");
    panel.setAttribute("part", "panel panel-reads");
    panel.hidden = true;
    for (const r of reads) {
      const parts = [r.date];
      if (r.tags && r.tags.length > 0) parts.push(r.tags.join(" "));
      if (r.plan) parts.push(r.plan);
      if (r.tr) parts.push(r.tr);
      panel.append(el("div", "il-read-line", parts.join(" · ")));
    }
    return panel;
  }

  _buildChainsPanel(chains, headerBy, engine, source) {
    const panel = el("div", "il-panel");
    panel.setAttribute("part", "panel panel-chains");
    panel.hidden = true;

    for (const chain of chains) {
      const item = el("div", "il-chain-item");
      item.setAttribute("part", "chain");
      const head = el("div", "il-chain-head");
      head.append(el("span", "il-chain-name", chain.name));
      if (chain.rel && chain.rel !== "see") head.append(el("span", "il-rel", chain.rel));
      const prov = buildProvenanceSpan(chain.blame, headerBy);
      if (prov) head.append(prov);
      item.append(head);

      const hopsRow = el("div", "il-chain-hops");
      const preview = el("div", "il-preview");
      preview.setAttribute("part", "preview");
      preview.hidden = true;

      (chain.refs ?? []).forEach((ref, idx) => {
        if (idx > 0) hopsRow.append(el("span", "il-hop-arrow", "→"));
        const btn = el("button", "il-ref-inline", engine.humanRefLabel(ref));
        btn.type = "button";
        btn.addEventListener("click", () => {
          const sameOpen = preview.dataset.activeRef === ref && !preview.hidden;
          if (sameOpen) {
            preview.hidden = true;
          } else {
            preview.dataset.activeRef = ref;
            preview.dataset.loaded = "false";
            preview.hidden = false;
            this._mountLazyPreview(preview, engine, source, ref);
          }
        });
        hopsRow.append(btn);
      });
      item.append(hopsRow, preview);
      panel.append(item);
    }
    return panel;
  }

  _renderHighlightedPre(pre, source, trailingSpacer, engine) {
    const frag = document.createDocumentFragment();
    const lines =
      typeof engine?.tokenizeScript === "function"
        ? engine.tokenizeScript(source)
        : tokenizeLeafFallback(source);
    lines.forEach((row, idx) => {
      for (const tok of row) {
        if (tok.kind === "plain") frag.append(document.createTextNode(tok.text));
        else frag.append(el("span", `tok-${tok.kind}`, tok.text));
      }
      if (idx < lines.length - 1) frag.append(document.createTextNode("\n"));
    });
    if (trailingSpacer && (source.endsWith("\n") || source.length === 0)) {
      frag.append(document.createTextNode("\u200b"));
    }
    pre.replaceChildren(frag);
  }

  _syncRawPanel(rawLeaf, fromRawEdit, engine) {
    const isEditable = this.editable;
    const dirty = this._baselineSource !== null && rawLeaf !== this._baselineSource;

    if (isEditable && fromRawEdit && this._rawEditor && this._rawBuiltEditable === true) {
      if (this._resetBtn) this._resetBtn.hidden = !dirty;
      return;
    }

    if (isEditable && this._rawBuiltEditable === true && this._rawEditor && this._rawBackdrop) {
      if (this._rawEditor.value !== rawLeaf) {
        this._rawEditor.value = rawLeaf;
        this._renderHighlightedPre(this._rawBackdrop, rawLeaf, true, engine);
      }
      if (this._resetBtn) this._resetBtn.hidden = !dirty;
      return;
    }

    this._rawWrap.replaceChildren();
    this._rawEditor = null;
    this._rawBackdrop = null;
    this._resetBtn = null;
    this._rawBuiltEditable = isEditable;

    const actions = el("div", "il-raw-actions");

    if (isEditable) {
      const resetBtn = el("button", "il-raw-btn", "Reset");
      resetBtn.type = "button";
      resetBtn.hidden = !dirty;
      resetBtn.addEventListener("click", () => {
        const base = this._baselineSource ?? "";
        this._explicitLeafSource = base;
        if (this._rawEditor) this._rawEditor.value = base;
        if (this._rawBackdrop) this._renderHighlightedPre(this._rawBackdrop, base, true, engine);
        resetBtn.hidden = true;
        this._emitChange(base, engine);
        this._scheduleRender(true);
      });
      this._resetBtn = resetBtn;
      actions.append(resetBtn);
    }

    const copyBtn = el("button", "il-raw-btn", "Copy");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(this.leafSource);
        copyBtn.textContent = "Copied";
        if (this._copiedTimer !== null) clearTimeout(this._copiedTimer);
        this._copiedTimer = window.setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1200);
      } catch {
        copyBtn.textContent = "Failed";
      }
    });
    actions.append(copyBtn);

    if (isEditable) {
      const scroll = el("div", "il-raw-scroll");
      const stage = el("div", "il-raw-stage");

      const backdrop = el("pre", "il-raw-backdrop");
      backdrop.setAttribute("part", "raw-code");
      backdrop.setAttribute("aria-hidden", "true");
      this._renderHighlightedPre(backdrop, rawLeaf, true, engine);

      const textarea = document.createElement("textarea");
      textarea.className = "il-raw-editor";
      textarea.setAttribute("part", "raw-editor");
      textarea.spellcheck = false;
      textarea.autocomplete = "off";
      textarea.setAttribute("autocorrect", "off");
      textarea.setAttribute("autocapitalize", "off");
      textarea.setAttribute("aria-label", "Edit .leaf source");
      textarea.value = rawLeaf;
      textarea.addEventListener("input", () => {
        const next = textarea.value;
        this._explicitLeafSource = next;
        this._renderHighlightedPre(backdrop, next, true, engine);
        if (this._resetBtn) {
          this._resetBtn.hidden = this._baselineSource === null || next === this._baselineSource;
        }
        this._emitChange(next, engine);
        if (this._editTimer !== null) window.clearTimeout(this._editTimer);
        this._editTimer = window.setTimeout(() => {
          this._scheduleRender(true);
        }, 220);
      });

      this._rawBackdrop = backdrop;
      this._rawEditor = textarea;
      stage.append(backdrop, textarea);
      scroll.append(stage);
      this._rawWrap.append(actions, scroll);
    } else {
      const pre = el("pre", "il-raw-pane");
      pre.setAttribute("part", "raw-code");
      this._renderHighlightedPre(pre, rawLeaf, false, engine);
      this._rawWrap.append(actions, pre);
    }
  }

  _emitChange(source, engine) {
    this.dispatchEvent(
      new CustomEvent("interleaf-change", {
        bubbles: true,
        composed: true,
        detail: { source, document: engine.parse(source) },
      }),
    );
  }

  _mountTabRow(host, tabs, initialTab, trackActiveState, endSlot) {
    const row = el("div", "il-row");
    row.setAttribute("part", "bar");
    const tabsEl = el("div", "il-tabs");
    const buttons = new Map();
    let current = null;

    const select = (id) => {
      current = id;
      if (trackActiveState) this._activeTab = id;
      for (const tab of tabs) {
        const isOpen = tab.id === current;
        tab.panel.hidden = !isOpen;
        const btn = buttons.get(tab.id);
        if (btn) {
          btn.setAttribute("aria-expanded", String(isOpen));
          btn.setAttribute("part", isOpen ? `tab tab-${tab.id} tab-active` : `tab tab-${tab.id}`);
        }
      }
    };

    for (const tab of tabs) {
      const btn = el("button", "il-tab");
      btn.type = "button";
      btn.setAttribute("part", `tab tab-${tab.id}`);
      btn.setAttribute("aria-expanded", "false");
      const accessible = tab.count !== undefined ? `${tab.label} (${tab.count})` : tab.label;
      btn.setAttribute("aria-label", accessible);
      btn.title = accessible;
      const iconSlot = document.createElement("slot");
      iconSlot.name = `icon-${tab.id}`;
      iconSlot.innerHTML = tab.iconSvg;
      btn.append(iconSlot);
      if (tab.count !== undefined) {
        btn.append(el("span", "il-tab-count", String(tab.count)));
      }
      btn.addEventListener("click", () => select(current === tab.id ? null : tab.id));
      buttons.set(tab.id, btn);
      tabsEl.append(btn);
    }

    row.append(tabsEl);
    if (endSlot) row.append(endSlot);
    host.append(row);
    for (const tab of tabs) {
      if (!tab.externalPanel) host.append(tab.panel);
    }

    if (initialTab && buttons.has(initialTab)) {
      select(initialTab);
    } else if (trackActiveState) {
      select(null);
    }
  }

  _commitLiveSheet() {
    if (!this._mountedLiveSheet) {
      this._shadow.replaceChildren(this._styleEl, this._sheet);
      this._mountedLiveSheet = true;
    }
  }

  async _render(gen, fromRawEdit) {
    let engine = this._engine ?? defaults.engine;
    if (!engine) {
      try {
        engine = await resolveDefaultEngine();
      } catch (err) {
        if (gen !== this._renderGen) return;
        const msg = err instanceof Error ? err.message : "Unable to load Interleaf WASM engine.";
        this._blocksHost.replaceChildren(el("div", "il-error", msg));
        this._commitLiveSheet();
        return;
      }
    }
    if (gen !== this._renderGen) return;

    const rawLeaf = this.leafSource;
    const doc = engine.parse(rawLeaf);
    const blocks = groupPassageBlocks(doc);
    const source = this._resolveSource(engine);
    const versionId = this._getVersionId(source);
    const singleBlock = blocks.length === 1;

    // Never render half-built chrome ("Loading…" + tabs + raw editor first, then Scripture
    // popping in and shifting layout) on initial mount. Pre-resolve uncached passages off-DOM
    // so the widget commits 100% settled in a single synchronous frame.
    const prefetched = new Map();
    if (!this._hasSettled && !fromRawEdit) {
      const uncachedRefs = [];
      const seenRefs = new Set();
      for (const block of blocks) {
        const parsed = engine.parseRef(block.ref);
        if (!parsed || parsed.chapter === null || parsed.chapter === undefined) continue;
        if (source.peek?.(block.ref, versionId)) continue;
        if (seenRefs.has(block.ref)) continue;
        seenRefs.add(block.ref);
        uncachedRefs.push(block.ref);
      }
      if (uncachedRefs.length > 0) {
        await Promise.all(
          uncachedRefs.map((ref) =>
            source
              .getPassage(ref, versionId)
              .then((fetched) => {
                prefetched.set(ref, { ok: true, fetched });
              })
              .catch((err) => {
                prefetched.set(ref, { ok: false, err });
              }),
          ),
        );
        if (gen !== this._renderGen) return;
      }
    }

    this._syncRawPanel(rawLeaf, fromRawEdit, engine);
    const nextBlocksFrag = document.createDocumentFragment();

    const endSlot = el("div", "il-row-end");
    const sourceBtn = el("button", "il-source-btn", versionId);
    sourceBtn.type = "button";
    sourceBtn.setAttribute("part", "source");
    sourceBtn.hidden = true;
    const attrPopover = el("div", "il-attr-popover");
    if ("popover" in attrPopover) {
      attrPopover.popover = "auto";
      sourceBtn.popoverTargetElement = attrPopover;
    }
    endSlot.append(sourceBtn, attrPopover);

    const seenAttributions = new Set();
    const recordAttribution = (fetched) => {
      sourceBtn.textContent = fetched.versionAbbreviation;
      sourceBtn.hidden = false;
      if (seenAttributions.has(fetched.attributionText)) return;
      seenAttributions.add(fetched.attributionText);
      const item = el("div");
      if (fetched.attributionHtml) {
        item.innerHTML = fetched.attributionHtml;
        for (const a of item.querySelectorAll("a")) {
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        }
      } else {
        item.textContent = fetched.attributionText;
      }
      attrPopover.append(item);
    };

    if (doc.header?.title || blocks.length > 1) {
      const docBar = el("header", "il-doc-bar");
      docBar.setAttribute("part", "doc-header");
      docBar.append(el("div", "il-doc-title", doc.header?.title ?? "Interleaf"));
      const metaBits = [];
      if (doc.header?.by) metaBits.push(formatActorDisplay(doc.header.by));
      metaBits.push(versionId);
      docBar.append(el("div", "il-doc-meta", metaBits.join(" · ")));
      nextBlocksFrag.append(docBar);
    }

    const fetchJobs = [];

    for (const block of blocks) {
      const article = el("article", "il-block");
      article.setAttribute("part", "block");
      const head = el("div", "il-block-head");
      head.setAttribute("part", "header");
      const refGroup = el("div", "il-ref-group");

      const rbUrl = routeBibleUrl(engine, block.ref);
      const label = engine.humanRefLabel(block.ref);
      const refEl = rbUrl ? el("a", "il-ref-link", label) : el("span", "il-ref-link", label);
      refEl.setAttribute("part", "ref");
      if (rbUrl && refEl.tagName === "A") {
        refEl.href = rbUrl;
        refEl.target = "_blank";
        refEl.rel = "noopener noreferrer";
      }
      refGroup.append(refEl);

      const versionTag = el("span", "il-version-tag", versionId);
      versionTag.setAttribute("part", "version");
      refGroup.append(versionTag);
      head.append(refGroup);

      if (!doc.header?.title && singleBlock && doc.header?.by) {
        const author = el("div", "il-author-meta", formatActorDisplay(doc.header.by));
        author.setAttribute("part", "author");
        head.append(author);
      }
      article.append(head);

      const parsed = engine.parseRef(block.ref);
      if (parsed && parsed.chapter !== null && parsed.chapter !== undefined) {
        const scripWrap = el("div", "il-scripture-wrap");
        const scripContent = el("div");
        scripWrap.append(scripContent);
        article.append(scripWrap);

        const paintFetched = (fetched) => {
          versionTag.textContent = fetched.versionAbbreviation;
          recordAttribution(fetched);

          const body = el("div", `il-scripture ${fetched.containerClass}`);
          body.setAttribute("part", "scripture");
          body.dir = fetched.direction;
          body.innerHTML = fetched.html;
          wirePublisherNotes(body);

          const { unmatchedMarks } = applyMarksToContainer(body, block.marks, engine);
          scripContent.replaceChildren(body);

          if (unmatchedMarks.length > 0) {
            const degraded = el("div", "il-degraded-marks");
            for (const m of unmatchedMarks) {
              const item = el("span", "il-degraded-item");
              item.append(el("span", `il-swatch il-swatch-${m.style}`));
              const trLabel = m.tr ? ` (${m.tr})` : "";
              item.append(document.createTextNode(`“${m.quote}”${trLabel}`));
              if (m.blame?.actorKind === "ai" && m.blame.status === "proposed") {
                item.append(el("span", "il-prov is-ai", "· proposed"));
              }
              degraded.append(item);
            }
            scripContent.append(degraded);
          }
        };

        const cached = source.peek?.(block.ref, versionId);
        const pre = prefetched.get(block.ref);
        if (cached) {
          paintFetched(cached);
        } else if (pre?.ok) {
          paintFetched(pre.fetched);
        } else if (pre && !pre.ok) {
          const msg = pre.err instanceof Error ? pre.err.message : "Unable to load passage.";
          scripContent.replaceChildren(el("div", "il-error", msg));
        } else {
          scripContent.append(el("div", "il-loading", "Loading…"));
          fetchJobs.push(
            source
              .getPassage(block.ref, versionId)
              .then((fetched) => {
                if (gen !== this._renderGen) return;
                paintFetched(fetched);
              })
              .catch((err) => {
                if (gen !== this._renderGen) return;
                const msg = err instanceof Error ? err.message : "Unable to load passage.";
                scripContent.replaceChildren(el("div", "il-error", msg));
              }),
          );
        }
      }

      const tabs = [];
      if (block.notes.length > 0) {
        tabs.push({
          id: "notes",
          label: block.notes.length === 1 ? "Note" : "Notes",
          iconSvg: ICON_NOTE_SVG,
          count: block.notes.length,
          panel: this._buildNotesPanel(block.notes, doc.header?.by ?? null, engine, source),
        });
      }
      if (block.xrefs.length > 0) {
        tabs.push({
          id: "xrefs",
          label: block.xrefs.length === 1 ? "Cross-reference" : "Cross-references",
          iconSvg: ICON_XREF_SVG,
          count: block.xrefs.length,
          panel: this._buildXrefsPanel(block.xrefs, doc.header?.by ?? null, engine, source),
        });
      }
      if (block.reads.length > 0) {
        tabs.push({
          id: "reads",
          label: "Read log",
          iconSvg: ICON_READ_SVG,
          count: block.reads.length,
          panel: this._buildReadsPanel(block.reads),
        });
      }

      if (singleBlock) {
        if ((doc.chains ?? []).length > 0) {
          tabs.push({
            id: "chains",
            label: doc.chains.length === 1 ? "Chain" : "Chains",
            iconSvg: ICON_CHAIN_SVG,
            count: doc.chains.length,
            panel: this._buildChainsPanel(doc.chains, doc.header?.by ?? null, engine, source),
          });
        }
        tabs.push({
          id: "raw",
          label: this.editable ? "Edit .leaf" : "Raw .leaf",
          iconSvg: ICON_RAW_SVG,
          panel: this._rawWrap,
          externalPanel: true,
        });
        this._mountTabRow(article, tabs, this._activeTab, true, endSlot);
      } else if (tabs.length > 0) {
        this._mountTabRow(article, tabs, null, false);
      }

      nextBlocksFrag.append(article);
    }

    if (!singleBlock) {
      const docTabs = [];
      if ((doc.chains ?? []).length > 0) {
        docTabs.push({
          id: "chains",
          label: doc.chains.length === 1 ? "Chain" : "Chains",
          iconSvg: ICON_CHAIN_SVG,
          count: doc.chains.length,
          panel: this._buildChainsPanel(doc.chains, doc.header?.by ?? null, engine, source),
        });
      }
      docTabs.push({
        id: "raw",
        label: this.editable ? "Edit .leaf" : "Raw .leaf",
        iconSvg: ICON_RAW_SVG,
        panel: this._rawWrap,
        externalPanel: true,
      });
      this._mountTabRow(nextBlocksFrag, docTabs, this._activeTab, true, endSlot);
    }

    const errors = (doc.diagnostics ?? []).filter((d) => d.severity === "error");
    if (errors.length > 0) {
      const diagBar = el("div", "il-diag-bar");
      for (const e of errors.slice(0, 4)) {
        diagBar.append(el("div", undefined, `Line ${e.line} [${e.code}]: ${e.message}`));
      }
      nextBlocksFrag.append(diagBar);
    }

    this._blocksHost.replaceChildren(nextBlocksFrag);
    this._commitLiveSheet();
    this._hasSettled = true;

    await Promise.allSettled(fetchJobs);
    if (gen === this._renderGen) {
      this.dispatchEvent(
        new CustomEvent("interleaf-load", {
          detail: { blocks: blocks.length, artifacts: (doc.artifacts ?? []).length, versionId },
        }),
      );
    }
  }
}

export const _INTERLEAF_EMBED_STYLES = WIDGET_STYLES;

export function defineInterleafPassage(options = {}) {
  if (options.engine) defaults.engine = options.engine;
  if (options.provider) defaults.provider = options.provider;
  if (options.source) defaults.source = options.source;
  const tag = options.tag || INTERLEAF_PASSAGE_TAG;
  if (typeof customElements !== "undefined" && !customElements.get(tag)) {
    customElements.define(tag, InterleafPassageElement);
  }
}

// --- Drop-in Scripture auto-linker (`autolinkScripture` + `findScriptureRefs`) ---
// Builds its matcher dynamically from `engine.booksCatalog()` and validates every
// candidate through Rust `engine.parseRef()` — zero duplicated book tables or v11n bounds.

const AUTOLINK_SKIP_SELECTOR =
  "a, button, code, pre, script, style, textarea, input, select, noscript, svg, [contenteditable], interleaf-passage, bible-sdk-passage, [data-interleaf-ignore], [data-interleaf-popover]";

const ICON_COPY_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.25"/><path d="M3.5 10.5H3A1.25 1.25 0 0 1 1.75 9.25V3A1.25 1.25 0 0 1 3 1.75h6.25A1.25 1.25 0 0 1 10.5 3v.5"/></svg>`;
const ICON_CHECK_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.25 8.5 6.5 11.75 12.75 4.75"/></svg>`;
const ICON_EXTERNAL_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h6v6M12.5 3.5 6 10"/><path d="M10.5 9.5v2.25A1.25 1.25 0 0 1 9.25 13H4.25A1.25 1.25 0 0 1 3 11.75V6.75A1.25 1.25 0 0 1 4.25 5.5H6.5"/></svg>`;
const ICON_CLOSE_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;

const POPOVER_STYLES = `
:host {
  --bg: var(--il-popover-bg, #fdfcf9);
  --ink: var(--il-ink, #18181a);
  --ink-soft: var(--il-ink-soft, #575654);
  --ink-faint: var(--il-ink-faint, #7d7c78);
  --hover: var(--il-hover, #ebebea);
  --border: var(--il-border, rgba(24, 24, 26, 0.11));
  --border-strong: var(--il-border-strong, rgba(24, 24, 26, 0.22));
  --accent: var(--il-accent, #c33d29);
  --accent-ink: var(--il-accent-ink, #9d2b1b);
  --ok: var(--il-ok, #1d6840);
  --red-letter: var(--il-red-letter, #9e3124);
  position: fixed;
  z-index: 2147483000;
  pointer-events: none;
  font-family: var(--il-font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
}
:host([theme="dark"]) {
  --bg: var(--il-popover-bg, #1b1a18);
  --ink: var(--il-ink, #f2ede2);
  --ink-soft: var(--il-ink-soft, #a8a094);
  --ink-faint: var(--il-ink-faint, #787167);
  --hover: var(--il-hover, #2c2925);
  --border: var(--il-border, rgba(242, 237, 226, 0.13));
  --border-strong: var(--il-border-strong, rgba(242, 237, 226, 0.24));
  --accent: var(--il-accent, #f07867);
  --accent-ink: var(--il-accent-ink, #f07867);
  --ok: var(--il-ok, #6cd09a);
  --red-letter: var(--il-red-letter, #f08a7e);
}
@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) {
    --bg: var(--il-popover-bg, #1b1a18);
    --ink: var(--il-ink, #f2ede2);
    --ink-soft: var(--il-ink-soft, #a8a094);
    --ink-faint: var(--il-ink-faint, #787167);
    --hover: var(--il-hover, #2c2925);
    --border: var(--il-border, rgba(242, 237, 226, 0.13));
    --border-strong: var(--il-border-strong, rgba(242, 237, 226, 0.24));
    --accent: var(--il-accent, #f07867);
    --accent-ink: var(--il-accent-ink, #f07867);
    --ok: var(--il-ok, #6cd09a);
    --red-letter: var(--il-red-letter, #f08a7e);
  }
}
.il-pop {
  pointer-events: auto;
  width: min(26rem, calc(100vw - 24px));
  max-height: min(24rem, calc(100vh - 24px));
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--ink);
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  box-shadow: 0 12px 32px -8px rgba(0, 0, 0, 0.2);
  overflow: hidden;
}
.il-pop[hidden] { display: none; }
.il-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.55rem 0.7rem 0.5rem 0.85rem;
  border-bottom: 1px solid var(--border);
}
.il-pop-title {
  display: inline-flex;
  align-items: baseline;
  gap: 0.45rem;
  min-width: 0;
}
.il-pop-ref {
  font-size: 0.85rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.il-pop-ver {
  font-size: 0.69rem;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ink-faint);
}
.il-pop-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  flex-shrink: 0;
}
.il-pop-btn {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.65rem;
  height: 1.65rem;
  border-radius: 3px;
  color: var(--ink-soft);
  transition: background-color 120ms ease, color 120ms ease;
}
.il-pop-btn:hover { background: var(--hover); color: var(--ink); }
.il-pop-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.il-pop-btn[data-copied="true"] { color: var(--ok); }
.il-pop-btn svg { width: 0.92rem; height: 0.92rem; display: block; }
.il-pop-body {
  padding: 0.7rem 0.85rem;
  overflow-y: auto;
  font-family: var(--il-font-serif, "Literata", "Newsreader", Georgia, serif);
  font-size: 0.96rem;
  line-height: 1.62;
  color: var(--ink);
}
.il-pop-body .scripture-verse-number,
.il-pop-body sup[data-v] {
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.64em;
  font-weight: 500;
  color: var(--ink-faint);
  vertical-align: super;
  line-height: 1;
  margin-inline-end: 0.16em;
  user-select: none;
}
.il-pop-body .scripture-heading {
  display: block;
  margin: 0.65em 0 0.25em;
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--ink-soft);
}
.il-pop-body > .scripture-heading:first-child { margin-top: 0; }
.il-pop-body .scripture-subtitle { margin: 0 0 0.4em; font-style: italic; font-size: 0.9em; color: var(--ink-soft); }
.il-pop-body .scripture-jesus, .il-pop-body .fb-wj { color: var(--red-letter); }
.il-pop-body .scripture-poetry { display: block; padding-inline-start: calc(var(--indent, 1) * 1.25em); }
.il-pop-body .scripture-note { display: none; }
.il-pop-body .il-ch-break {
  margin: 0.7rem 0 0.35rem;
  padding-top: 0.4rem;
  border-top: 1px solid var(--border);
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-faint);
}
.il-pop-status {
  font-family: var(--il-font-sans, system-ui, sans-serif);
  font-size: 0.82rem;
  color: var(--ink-faint);
}
.il-pop-foot {
  padding: 0.38rem 0.85rem;
  border-top: 1px solid var(--border);
  font-size: 0.69rem;
  color: var(--ink-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.il-pop-foot:empty { display: none; }
.il-pop-foot a { color: var(--ink-soft); text-decoration: none; }
.il-pop-foot a:hover { color: var(--accent-ink); }
`;

const refScannerCache = new WeakMap();

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRefScanners(engine) {
  let cached = refScannerCache.get(engine);
  if (cached) return cached;
  if (typeof engine?.booksCatalog !== "function") {
    throw new Error("findScriptureRefs requires an Interleaf engine with booksCatalog() and parseRef().");
  }
  const seen = new Set();
  const tokens = [];
  for (const book of engine.booksCatalog()) {
    const rawList = [book.name, book.code, ...(book.aliases ?? [])];
    for (const raw of rawList) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (trimmed.length < 2) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tokens.push(trimmed);
    }
  }
  // Sort longest-first so multi-word names match before abbreviations
  tokens.sort((a, b) => b.length - a.length);
  const bookAlt = tokens
    .map((t) => escapeRegex(t).replace(/\s+/g, "\\s+"))
    .join("|");

  // Verse/range/cross-chapter pericope pattern (e.g. `Romans 8:1-2`, `Isa. 52:13–53:12`, `1 Cor 13:4-7`)
  const versePat = `(?:${bookAlt})\\.?\\s+\\d{1,3}:\\d{1,3}(?:\\s*[-\\u2013\\u2014]\\s*(?:\\d{1,3}:)?\\d{1,3})?`;
  // Optional chapter-only pattern (e.g. `Psalm 23`, `Romans 8`, `Isaiah 52-53`)
  const chapPat = `(?:${bookAlt})\\.?\\s+\\d{1,3}(?::\\d{1,3}(?:\\s*[-\\u2013\\u2014]\\s*(?:\\d{1,3}:)?\\d{1,3})?|\\s*[-\\u2013\\u2014]\\s*\\d{1,3})?`;

  cached = {
    verseOnly: new RegExp(`(?<![A-Za-z0-9_/.:])(${versePat})(?![A-Za-z0-9_:])`, "gi"),
    withChapters: new RegExp(`(?<![A-Za-z0-9_/.:])(${chapPat})(?![A-Za-z0-9_:])`, "gi"),
  };
  refScannerCache.set(engine, cached);
  return cached;
}

function isLikelyProseBookToken(rawMatch) {
  // Split leading book phrase before the trailing chapter/verse numbers
  const split = /^(.*?)\s+\d/.exec(rawMatch);
  if (!split) return false;
  const bookPart = split[1].trim();
  // Require TitleCase or uppercase initial (after optional leading ordinal digit) to avoid
  // lowercase English word collisions (`mark 2:1`, `job 3`, `acts 2`).
  if (!/^(?:[1-4]\s*)?[A-Z]/.test(bookPart)) return false;
  const hasDot = bookPart.endsWith(".");
  const bare = hasDot ? bookPart.slice(0, -1) : bookPart;
  // Two-letter alphabetic tokens containing a vowel (e.g. `Is`, `Re`, `Ex`, `Ge`) require a
  // trailing period (`Is. 53:5`, `Ex. 20:1`) so prose like `Is 3:15 good?` never false-positives.
  if (bare.length === 2 && /^[A-Za-z]{2}$/.test(bare) && /[aeiou]/i.test(bare) && !hasDot) {
    return false;
  }
  return true;
}

/**
 * Finds and validates Scripture references in plain prose using Rust `engine.booksCatalog()`
 * and `engine.parseRef()` (`v11n: eng` chapter/verse bounds — zero duplicated book tables).
 */
export function findScriptureRefs(engine, text, options = {}) {
  if (!text || typeof text !== "string") return [];
  const scanners = buildRefScanners(engine);
  const re = options.matchChapters ? scanners.withChapters : scanners.verseOnly;
  re.lastIndex = 0;

  const matches = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1];
    if (!isLikelyProseBookToken(raw)) continue;
    // Normalize typographic dashes and trailing abbreviation periods before Rust parseRef()
    const normalizedInput = raw.replace(/\.\s+/, " ").replace(/[\u2013\u2014]/g, "-");
    const parsed = engine.parseRef(normalizedInput);
    if (!parsed || parsed.chapter === null || parsed.chapter === undefined) continue;
    matches.push({
      start: m.index,
      end: m.index + raw.length,
      raw,
      canonical: parsed.canonical,
      label: engine.humanRefLabel(parsed.canonical),
    });
  }
  return matches;
}

function ensureAutolinkPageStyles() {
  if (typeof document === "undefined") return;
  if (document.querySelector("style[data-interleaf-autolink]")) return;
  const st = document.createElement("style");
  st.setAttribute("data-interleaf-autolink", "");
  st.textContent =
    `a.il-autolink-ref{color:inherit;text-decoration:underline;text-decoration-color:rgba(195,61,41,0.45);text-decoration-thickness:1px;text-underline-offset:2px;transition:text-decoration-color 120ms ease,color 120ms ease}` +
    `a.il-autolink-ref:hover,a.il-autolink-ref:focus-visible{text-decoration-color:#c33d29;color:var(--il-accent-ink,#9d2b1b)}`;
  (document.head || document.documentElement).append(st);
}

function createAutolinkPopover(engine, source, opts) {
  const host = document.createElement("div");
  host.setAttribute("data-interleaf-popover", "");
  if (opts.theme) host.setAttribute("theme", opts.theme);
  const shadow = host.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = POPOVER_STYLES;

  const card = document.createElement("div");
  card.className = "il-pop";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Scripture passage preview");
  card.hidden = true;

  const head = document.createElement("div");
  head.className = "il-pop-head";
  const titleWrap = document.createElement("div");
  titleWrap.className = "il-pop-title";
  const refEl = document.createElement("span");
  refEl.className = "il-pop-ref";
  const verEl = document.createElement("span");
  verEl.className = "il-pop-ver";
  titleWrap.append(refEl, verEl);

  const actions = document.createElement("div");
  actions.className = "il-pop-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "il-pop-btn";
  copyBtn.setAttribute("aria-label", "Copy .leaf anchor");
  copyBtn.title = "Copy .leaf anchor";
  copyBtn.innerHTML = ICON_COPY_SVG;

  const openLink = document.createElement("a");
  openLink.className = "il-pop-btn";
  openLink.target = "_blank";
  openLink.rel = "noopener";
  openLink.setAttribute("aria-label", "Open in Interleaf");
  openLink.title = "Open in Interleaf";
  openLink.innerHTML = ICON_EXTERNAL_SVG;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "il-pop-btn";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.title = "Close (Esc)";
  closeBtn.innerHTML = ICON_CLOSE_SVG;

  actions.append(copyBtn, openLink, closeBtn);
  head.append(titleWrap, actions);

  const body = document.createElement("div");
  body.className = "il-pop-body";
  const foot = document.createElement("div");
  foot.className = "il-pop-foot";

  card.append(head, body, foot);
  shadow.append(styleEl, card);
  document.body.append(host);

  let activeAnchor = null;
  let activeCanon = "";
  let hideTimer = null;
  let reqGen = 0;

  const cancelHide = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const hide = () => {
    cancelHide();
    activeAnchor = null;
    card.hidden = true;
  };

  const scheduleHide = () => {
    cancelHide();
    hideTimer = setTimeout(hide, 180);
  };

  const positionFor = (anchor) => {
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = Math.min(416, vw - 24);
    const left = Math.max(12, Math.min(rect.left, vw - popW - 12));
    const spaceBelow = vh - rect.bottom - 12;
    const placeAbove = spaceBelow < 220 && rect.top > spaceBelow;
    host.style.left = `${left}px`;
    if (placeAbove) {
      host.style.top = "auto";
      host.style.bottom = `${Math.max(12, vh - rect.top + 6)}px`;
    } else {
      host.style.bottom = "auto";
      host.style.top = `${Math.max(12, rect.bottom + 6)}px`;
    }
  };

  const show = async (anchor, canonRef) => {
    cancelHide();
    activeAnchor = anchor;
    activeCanon = canonRef;
    const gen = ++reqGen;
    const label = engine.humanRefLabel(canonRef);
    const ver = opts.version || source.defaultVersionId || "BSB";
    const origin = (opts.readerOrigin || "https://interleaf.bible").replace(/\/$/, "");

    refEl.textContent = label;
    verEl.textContent = ver;
    openLink.href = `${origin}/?ref=${encodeURIComponent(canonRef)}`;
    copyBtn.removeAttribute("data-copied");
    copyBtn.innerHTML = ICON_COPY_SVG;
    card.hidden = false;
    positionFor(anchor);

    const cached = source.peek?.(canonRef, ver);
    if (cached) {
      verEl.textContent = cached.versionAbbreviation;
      body.dir = cached.direction;
      body.innerHTML = cached.html;
      foot.innerHTML = cached.attributionHtml || "";
      if (!cached.attributionHtml) foot.textContent = cached.attributionText || "";
      return;
    }

    const statusEl = document.createElement("div");
    statusEl.className = "il-pop-status";
    statusEl.textContent = `Loading ${label}…`;
    body.replaceChildren(statusEl);
    foot.textContent = "";
    try {
      const fetched = await source.getPassage(canonRef, ver);
      if (gen !== reqGen) return;
      verEl.textContent = fetched.versionAbbreviation;
      body.dir = fetched.direction;
      body.innerHTML = fetched.html;
      foot.innerHTML = fetched.attributionHtml || "";
      if (!fetched.attributionHtml) foot.textContent = fetched.attributionText || "";
    } catch {
      if (gen !== reqGen) return;
      const errEl = document.createElement("div");
      errEl.className = "il-pop-status";
      errEl.textContent = `Could not load ${label}.`;
      body.replaceChildren(errEl);
    }
  };

  copyBtn.addEventListener("click", () => {
    if (!activeCanon || typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard.writeText(`@${activeCanon}\n`).then(
      () => {
        copyBtn.setAttribute("data-copied", "true");
        copyBtn.innerHTML = ICON_CHECK_SVG;
        setTimeout(() => {
          copyBtn.removeAttribute("data-copied");
          copyBtn.innerHTML = ICON_COPY_SVG;
        }, 1200);
      },
      () => {},
    );
  });
  closeBtn.addEventListener("click", hide);
  card.addEventListener("pointerenter", cancelHide);
  card.addEventListener("pointerleave", scheduleHide);

  const onKeyDown = (e) => {
    if (e.key === "Escape" && !card.hidden) hide();
  };
  const onDocPointerDown = (e) => {
    if (card.hidden) return;
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (path.includes(host) || (activeAnchor && path.includes(activeAnchor))) return;
    hide();
  };
  const onScrollOrResize = () => {
    if (!card.hidden && activeAnchor) positionFor(activeAnchor);
  };
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("pointerdown", onDocPointerDown);
  window.addEventListener("scroll", onScrollOrResize, { passive: true });
  window.addEventListener("resize", onScrollOrResize, { passive: true });

  return {
    show,
    scheduleHide,
    hide,
    destroy() {
      hide();
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onDocPointerDown);
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
      host.remove();
    },
  };
}

/**
 * Drop-in Scripture auto-linker (`RefTagger` alternative): scans a DOM subtree for bare
 * Bible references via Rust `booksCatalog()` + `parseRef()`, wraps them in progressive-enhancement
 * links, and attaches an Uncut Washi Shadow-DOM hover/click passage card with one-click `.leaf` copy.
 */
export async function autolinkScripture(options = {}) {
  if (typeof document === "undefined") {
    return { count: 0, refs: [], disconnect() {} };
  }
  const engine = options.engine || (await resolveDefaultEngine());
  const source =
    options.source ||
    (options.provider ? createBibleSdkSource(engine, options.provider) : null) ||
    defaults.source ||
    createBibleSdkSource(engine, defaults.provider);
  const root = options.root || document.body;
  if (!root) return { count: 0, refs: [], disconnect() {} };

  ensureAutolinkPageStyles();
  const skipSel = options.skipSelector
    ? `${AUTOLINK_SKIP_SELECTOR}, ${options.skipSelector}`
    : AUTOLINK_SKIP_SELECTOR;
  const readerOrigin = (options.readerOrigin || "https://interleaf.bible").replace(/\/$/, "");
  const popover = createAutolinkPopover(engine, source, {
    version: options.version,
    theme: options.theme || "light",
    readerOrigin,
  });

  const foundRefs = [];
  let linkCount = 0;

  const isSkippedElement = (node) => {
    let cur = node.parentNode;
    while (cur && cur !== root) {
      if (cur instanceof Element && cur.matches(skipSel)) return true;
      cur = cur.parentNode;
    }
    return false;
  };

  const scanNode = (container) => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const pending = [];
    let cur = walker.nextNode();
    while (cur) {
      if (cur.data && cur.data.length >= 4 && !isSkippedElement(cur)) {
        const matches = findScriptureRefs(engine, cur.data, {
          matchChapters: Boolean(options.matchChapters),
        });
        if (matches.length > 0) pending.push({ node: cur, matches });
      }
      cur = walker.nextNode();
    }

    for (const { node, matches } of pending) {
      const parent = node.parentNode;
      if (!parent) continue;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const m of matches) {
        if (m.start > cursor) {
          frag.append(document.createTextNode(node.data.slice(cursor, m.start)));
        }
        const a = document.createElement("a");
        a.className = "il-autolink-ref";
        a.href = `${readerOrigin}/?ref=${encodeURIComponent(m.canonical)}`;
        a.target = "_blank";
        a.rel = "noopener";
        a.setAttribute("data-interleaf-ref", m.canonical);
        a.textContent = m.raw;
        a.addEventListener("pointerenter", () => popover.show(a, m.canonical));
        a.addEventListener("pointerleave", () => popover.scheduleHide());
        a.addEventListener("focus", () => popover.show(a, m.canonical));
        a.addEventListener("blur", () => popover.scheduleHide());
        a.addEventListener("click", (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          popover.show(a, m.canonical);
        });
        frag.append(a);
        foundRefs.push(m.canonical);
        linkCount++;
        cursor = m.end;
      }
      if (cursor < node.data.length) {
        frag.append(document.createTextNode(node.data.slice(cursor)));
      }
      parent.replaceChild(frag, node);
    }
  };

  scanNode(root);

  let observer = null;
  if (options.observe && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver((records) => {
      for (const rec of records) {
        for (const added of rec.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE && !added.matches?.(skipSel)) {
            scanNode(added);
          }
        }
      }
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  return {
    count: linkCount,
    refs: foundRefs,
    disconnect() {
      observer?.disconnect();
      popover.destroy();
    },
  };
}
