// Shared synchronous BSB passage & Declarative Shadow DOM renderer for Interleaf Docs.
// Used at build time (`scripts/build-docs.mjs`) and in the client hydrator (`scripts/docs-embed-entry.js`)
// so live `<interleaf-passage>` blocks render 100% complete on byte 1 with zero network waterfalls.

import {
  _EMBED_ICONS,
  _INTERLEAF_EMBED_STYLES,
} from "../packages/interleaf-embed/core.js";

const BSB_ATTRIBUTION_TEXT =
  "The Holy Bible, Berean Standard Bible, BSB is produced in cooperation with Bible Hub, Discovery Bible, OpenBible.com, and the Berean Bible Translation Committee. This text of God's Word has been dedicated to the public domain (CC0).";

const BSB_ATTRIBUTION_HTML =
  'Berean Standard Bible (<a href="https://berean.bible/">BSB</a>) — Public Domain (CC0)';

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatActorDisplay(by) {
  if (!by) return "";
  if (by.startsWith("human:")) return by.slice(6);
  if (by.startsWith("source:")) return by.slice(7);
  if (by.startsWith("group:")) return by.slice(6);
  if (by.startsWith("tool:")) return by.slice(5);
  if (by.startsWith("rule:")) return "rule";
  return by;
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

function collectSeededVerses(engine, chapterMap, canonRef) {
  const p = engine.parseRef(canonRef);
  if (!p || p.chapter === null || p.chapter === undefined) return null;
  const endCh = p.endChapter ?? p.chapter;
  if (endCh - p.chapter + 1 > 3) return null;

  const chapters = [];
  for (let ch = p.chapter; ch <= endCh; ch++) {
    const chObj = chapterMap[`${p.book}.${ch}`];
    if (!chObj) return null;
    const maxV = engine.engMaxVerse(p.book, ch);
    if (!maxV) return null;
    const from = p.verseStart === null || p.verseStart === undefined ? 1 : ch === p.chapter ? p.verseStart : 1;
    const to =
      p.verseStart === null || p.verseStart === undefined
        ? maxV
        : ch === endCh
          ? (p.verseEnd ?? p.verseStart)
          : maxV;
    const verses = [];
    for (let v = from; v <= to; v++) {
      const txt = chObj[String(v)];
      if (!txt) return null;
      verses.push({ v, text: txt });
    }
    chapters.push({ ch, verses });
  }
  return { parsed: p, chapters };
}

/**
 * Synchronously build a `FetchedPassage` from the seeded BSB chapter map, or `undefined` if not seeded.
 */
export function lookupSeededBsbPassage(engine, chapterMap, canonRef, versionId = "BSB") {
  const vid = (versionId && versionId.trim()) || "BSB";
  if (vid.toUpperCase() !== "BSB") return undefined;
  const data = collectSeededVerses(engine, chapterMap, canonRef);
  if (!data) return undefined;

  const html = data.chapters
    .map((c, idx) => {
      const divider =
        idx > 0 ? `<div class="il-ch-break" aria-label="Chapter ${c.ch}">Chapter ${c.ch}</div>` : "";
      const vHtml = c.verses
        .map(
          ({ v, text }, vIdx) =>
            `<span class="scripture-verse"><sup class="scripture-verse-number" data-v="${v}">${v}</sup>${escapeHtml(text)}${vIdx < c.verses.length - 1 ? " " : ""}</span>`,
        )
        .join("");
      return `${divider}${vHtml}`;
    })
    .join("");

  return {
    ref: data.parsed.canonical,
    html,
    versionAbbreviation: "BSB",
    versionTitle: "Berean Standard Bible",
    attributionText: BSB_ATTRIBUTION_TEXT,
    attributionHtml: BSB_ATTRIBUTION_HTML,
    direction: "ltr",
    containerClass: "scripture-bible",
    truncatedChapters: false,
  };
}

function renderTextWithMarksHtml(text, startBase, spans) {
  // Collect non-overlapping spans inside [startBase, startBase + text.length)
  const local = [];
  for (const sp of spans) {
    const s = Math.max(0, sp.start - startBase);
    const e = Math.min(text.length, sp.end - startBase);
    if (s < e) local.push({ start: s, end: e, mark: sp.mark });
  }
  local.sort((a, b) => a.start - b.start || b.end - a.end);

  let out = "";
  let pos = 0;
  for (const item of local) {
    if (item.start < pos) continue;
    if (item.start > pos) out += escapeHtml(text.slice(pos, item.start));
    const m = item.mark;
    const tip = markTooltip(m);
    const attrs = [
      `class="il-hl il-hl-${escapeHtml(m.style)}"`,
      `part="mark mark-${escapeHtml(m.style)}"`,
    ];
    if (isProposedBlame(m.blame)) attrs.push('data-ai-proposed="true"');
    else if (isMediatedOrAutomatedBlame(m.blame) && m.blame.verifiedBy) attrs.push('data-ai-verified="true"');
    if (tip) attrs.push(`title="${escapeHtml(tip)}"`);
    out += `<mark ${attrs.join(" ")}>${escapeHtml(text.slice(item.start, item.end))}</mark>`;
    pos = item.end;
  }
  if (pos < text.length) out += escapeHtml(text.slice(pos));
  return out;
}

function groupPassageBlocks(doc) {
  const map = new Map();
  const order = [];
  const ensure = (ref) => {
    let b = map.get(ref);
    if (!b) {
      b = { ref, marks: [], notes: [], xrefs: [], reads: [] };
      map.set(ref, b);
      order.push(b);
    }
    return b;
  };
  for (const art of doc.artifacts ?? []) {
    if (art.kind === "xref" && typeof art.id === "string" && art.id.startsWith("chain:")) continue;
    const ref = art.kind === "xref" ? art.from : art.ref;
    if (!ref) continue;
    const b = ensure(ref);
    if (art.kind === "mark") b.marks.push(art);
    else if (art.kind === "note") b.notes.push(art);
    else if (art.kind === "xref") b.xrefs.push(art);
    else if (art.kind === "read") b.reads.push(art);
  }
  return order;
}

function routeBibleUrl(engine, ref) {
  const p = engine.parseRef(ref);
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

function renderEmbedTokensHtml(engine, rawLeaf) {
  const lines = engine.tokenizeScript(rawLeaf);
  return lines
    .map((toks) =>
      toks
        .map((t) =>
          t.kind === "plain"
            ? escapeHtml(t.text)
            : `<span class="tok-${escapeHtml(t.kind)}">${escapeHtml(t.text)}</span>`,
        )
        .join(""),
    )
    .join("\n");
}

/**
 * Build-time Declarative Shadow DOM (`<template shadowrootmode="open">...</template>`)
 * matching `InterleafPassageElement` pixel-for-pixel on first HTML byte.
 */
export function renderInterleafPassageDeclarativeShadowHtml(
  engine,
  chapterMap,
  rawLeaf,
  { editable = true, expand = "raw", version = "BSB" } = {},
) {
  const doc = engine.parse(rawLeaf);
  const blocks = groupPassageBlocks(doc);
  const singleBlock = blocks.length === 1;

  let blocksHtml = "";
  if (doc.header?.title || blocks.length > 1) {
    const metaBits = [];
    if (doc.header?.by) metaBits.push(formatActorDisplay(doc.header.by));
    metaBits.push(version);
    blocksHtml +=
      `<header class="il-doc-bar" part="doc-header">` +
      `<div class="il-doc-title">${escapeHtml(doc.header?.title ?? "Interleaf")}</div>` +
      `<div class="il-doc-meta">${escapeHtml(metaBits.join(" · "))}</div>` +
      `</header>`;
  }

  const renderTabButtons = (tabs, activeId) =>
    tabs
      .map((t) => {
        const isOpen = t.id === activeId;
        const accessible = t.count !== undefined ? `${t.label} (${t.count})` : t.label;
        const partAttr = isOpen ? `tab tab-${t.id} tab-active` : `tab tab-${t.id}`;
        const countHtml = t.count !== undefined ? `<span class="il-tab-count">${t.count}</span>` : "";
        return (
          `<button type="button" class="il-tab" part="${partAttr}" aria-expanded="${isOpen}" aria-label="${escapeHtml(accessible)}" title="${escapeHtml(accessible)}">` +
          `<slot name="icon-${t.id}">${t.iconSvg}</slot>${countHtml}</button>`
        );
      })
      .join("");

  const endSlotHtml =
    `<div class="il-row-end">` +
    `<button type="button" class="il-source-btn" part="source">${escapeHtml(version)}</button>` +
    `</div>`;

  for (const block of blocks) {
    const rbUrl = routeBibleUrl(engine, block.ref);
    const label = engine.humanRefLabel(block.ref);
    const refHtml = rbUrl
      ? `<a class="il-ref-link" part="ref" href="${escapeHtml(rbUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
      : `<span class="il-ref-link" part="ref">${escapeHtml(label)}</span>`;
    const authorHtml =
      !doc.header?.title && singleBlock && doc.header?.by
        ? `<div class="il-author-meta" part="author">${escapeHtml(formatActorDisplay(doc.header.by))}</div>`
        : "";

    let scripHtml = "";
    const data = collectSeededVerses(engine, chapterMap, block.ref);
    if (data) {
      // Flatten raw verse texts with single-space separators to match runtime TreeWalker
      const verseSlices = [];
      let rawText = "";
      for (const c of data.chapters) {
        for (let idx = 0; idx < c.verses.length; idx++) {
          const v = c.verses[idx];
          const suffix = idx < c.verses.length - 1 ? " " : "";
          const full = v.text + suffix;
          const start = rawText.length;
          rawText += full;
          verseSlices.push({ ch: c.ch, v: v.v, text: full, start, end: rawText.length, isFirstInCh: idx === 0 });
        }
      }

      const matchedSpans = [];
      const unmatchedMarks = [];
      for (const mark of block.marks.filter((m) => Boolean(m.quote))) {
        const sp = engine.findPhraseSpan(rawText, mark.quote ?? "");
        if (sp) matchedSpans.push({ start: sp.start, end: sp.end, mark });
        else unmatchedMarks.push(mark);
      }

      const wholeMarks = block.marks.filter((m) => !m.quote);
      const wholeAttrs = [];
      if (wholeMarks.length > 0) {
        wholeAttrs.push(`data-whole-mark="${escapeHtml(wholeMarks[0].style)}"`);
        if (isProposedBlame(wholeMarks[0].blame)) wholeAttrs.push('data-whole-mark-ai-proposed="true"');
      }

      let innerVersesHtml = "";
      let chapterIdx = -1;
      let lastCh = null;
      for (const sl of verseSlices) {
        if (sl.ch !== lastCh) {
          chapterIdx++;
          lastCh = sl.ch;
          if (chapterIdx > 0) {
            innerVersesHtml += `<div class="il-ch-break" aria-label="Chapter ${sl.ch}">Chapter ${sl.ch}</div>`;
          }
        }
        innerVersesHtml +=
          `<span class="scripture-verse"><sup class="scripture-verse-number" data-v="${sl.v}">${sl.v}</sup>` +
          `${renderTextWithMarksHtml(sl.text, sl.start, matchedSpans)}</span>`;
      }

      let degradedHtml = "";
      if (unmatchedMarks.length > 0) {
        degradedHtml =
          `<div class="il-degraded-marks">` +
          unmatchedMarks
            .map((m) => {
              const trLabel = m.tr ? ` (${escapeHtml(m.tr)})` : "";
              const prop =
                m.blame?.actorKind === "ai" && m.blame.status === "proposed"
                  ? `<span class="il-prov is-ai">· proposed</span>`
                  : "";
              return `<span class="il-degraded-item"><span class="il-swatch il-swatch-${escapeHtml(m.style)}"></span>“${escapeHtml(m.quote)}”${trLabel}${prop}</span>`;
            })
            .join("") +
          `</div>`;
      }

      scripHtml =
        `<div class="il-scripture-wrap"><div>` +
        `<div class="il-scripture scripture-bible" part="scripture" dir="ltr"${wholeAttrs.length ? " " + wholeAttrs.join(" ") : ""}>${innerVersesHtml}</div>` +
        `${degradedHtml}</div></div>`;
    }

    const tabs = [];
    if (block.notes.length > 0) {
      tabs.push({
        id: "notes",
        label: block.notes.length === 1 ? "Note" : "Notes",
        iconSvg: _EMBED_ICONS.note,
        count: block.notes.length,
      });
    }
    if (block.xrefs.length > 0) {
      tabs.push({
        id: "xrefs",
        label: block.xrefs.length === 1 ? "Cross-reference" : "Cross-references",
        iconSvg: _EMBED_ICONS.xref,
        count: block.xrefs.length,
      });
    }
    if (block.reads.length > 0) {
      tabs.push({ id: "reads", label: "Read log", iconSvg: _EMBED_ICONS.read, count: block.reads.length });
    }

    let rowHtml = "";
    if (singleBlock) {
      if ((doc.chains ?? []).length > 0) {
        tabs.push({
          id: "chains",
          label: doc.chains.length === 1 ? "Chain" : "Chains",
          iconSvg: _EMBED_ICONS.chain,
          count: doc.chains.length,
        });
      }
      tabs.push({ id: "raw", label: editable ? "Edit .leaf" : "Raw .leaf", iconSvg: _EMBED_ICONS.raw });
      rowHtml = `<div class="il-row" part="bar"><div class="il-tabs">${renderTabButtons(tabs, expand)}</div>${endSlotHtml}</div>`;
    } else if (tabs.length > 0) {
      rowHtml = `<div class="il-row" part="bar"><div class="il-tabs">${renderTabButtons(tabs, null)}</div></div>`;
    }

    blocksHtml +=
      `<article class="il-block" part="block">` +
      `<div class="il-block-head" part="header"><div class="il-ref-group">${refHtml}<span class="il-version-tag" part="version">${escapeHtml(version)}</span></div>${authorHtml}</div>` +
      `${scripHtml}${rowHtml}</article>`;
  }

  if (!singleBlock) {
    const docTabs = [];
    if ((doc.chains ?? []).length > 0) {
      docTabs.push({
        id: "chains",
        label: doc.chains.length === 1 ? "Chain" : "Chains",
        iconSvg: _EMBED_ICONS.chain,
        count: doc.chains.length,
      });
    }
    docTabs.push({ id: "raw", label: editable ? "Edit .leaf" : "Raw .leaf", iconSvg: _EMBED_ICONS.raw });
    blocksHtml += `<div class="il-row" part="bar"><div class="il-tabs">${renderTabButtons(docTabs, expand)}</div>${endSlotHtml}</div>`;
  }

  const rawOpen = expand === "raw";
  const highlightedRaw = renderEmbedTokensHtml(engine, rawLeaf);
  const trailingSpacer = rawLeaf.endsWith("\n") || rawLeaf.length === 0 ? "\u200b" : "";
  const rawInnerHtml = editable
    ? `<div class="il-raw-actions"><button type="button" class="il-raw-btn" hidden>Reset</button><button type="button" class="il-raw-btn">Copy</button></div>` +
      `<div class="il-raw-scroll"><div class="il-raw-stage">` +
      `<pre class="il-raw-backdrop" part="raw-code" aria-hidden="true">${highlightedRaw}${trailingSpacer}</pre>` +
      `<textarea class="il-raw-editor" part="raw-editor" spellcheck="false" autocomplete="off" aria-label="Edit .leaf source">${escapeHtml(rawLeaf)}</textarea>` +
      `</div></div>`
    : `<div class="il-raw-actions"><button type="button" class="il-raw-btn">Copy</button></div>` +
      `<pre class="il-raw-pane" part="raw-code">${highlightedRaw}</pre>`;

  return (
    `<template shadowrootmode="open">` +
    `<style>${_INTERLEAF_EMBED_STYLES}</style>` +
    `<section class="il-sheet" part="sheet" aria-label="Interleaf passage study">` +
    `<div class="il-blocks-host">${blocksHtml}</div>` +
    `<div class="il-raw-wrap" part="panel panel-raw raw"${rawOpen ? "" : " hidden"}>${rawInnerHtml}</div>` +
    `</section>` +
    `</template>`
  );
}

/**
 * Format a `QueryResult` into static SSR HTML (`{ countText, rowsHtml }`) shared across SSR & live hydration.
 */
export function formatQueryBadge(blame) {
  const actor = String(blame?.by || "");
  const via = blame?.via || "";
  if (blame?.status === "proposed") {
    const label = via && (via.startsWith("ai:") || via.startsWith("tool:")) ? `via ${via}` : actor;
    return { text: `${label} · proposed`, cls: "is-ai" };
  }
  if (blame?.verifiedBy && (actor.startsWith("ai:") || actor.startsWith("tool:") || via)) {
    const origin = via ? `via ${via}` : actor;
    return { text: `${origin} · verified`, cls: "is-ok" };
  }
  if (actor.startsWith("human:")) return { text: actor.slice(6), cls: "" };
  if (actor.startsWith("source:")) return { text: actor.slice(7), cls: "" };
  if (actor.startsWith("group:")) return { text: actor.slice(6), cls: "" };
  return { text: actor, cls: "" };
}

export function summarizeQueryResultItem(item) {
  if (item.kind === "xref" && item.toRef) {
    const rel = item.rel && item.rel !== "see" ? ` (${item.rel})` : "";
    return `-> ${item.toRef}${rel}`;
  }
  return item.snippet || item.title || item.toRef || item.ref || "";
}

export const QUERY_SAMPLE_LEAF = `by human:dylan

@ROM.8
  read 2026-12-19 [plan "Romans Study"]

@ROM.8.1-3
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ROM.5.1 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    Forensic acquittal answers [[ROM.5.16]].

@PRO.16.9
  note: #sermon [via tool:capture, date 2026-12-20]
    Plans are good, but ultimately it's God who establishes our steps.

@ISA.52.13-53.5
  xref -> ROM.8.32 [rel fulfills]
  note: #servant [by ai:claude-sonnet-4, verified human:dylan 2026-12-19]
    Fourth Servant Song spans 52:13 into ch. 53.
`;

export function renderQueryResultsSsr(engine, leafSource, queryExpr) {
  const res = engine.query(leafSource, queryExpr);
  if (!res || res.ok === false || res.error) {
    return {
      countText: "invalid query",
      rowsHtml: `<li class="live-query-err">${escapeHtml((res && res.error) || "Invalid query expression.")}</li>`,
    };
  }
  const items = Array.isArray(res.items) ? res.items : [];
  const total = typeof res.total === "number" ? res.total : items.length;
  const countText = `${total} ${total === 1 ? "match" : "matches"}`;
  if (items.length === 0) {
    return {
      countText,
      rowsHtml: `<li class="live-query-empty">No matching artifacts in the sample .leaf file.</li>`,
    };
  }
  const rowsHtml = items
    .slice(0, 6)
    .map((item) => {
      let provHtml = "";
      if (item.blame) {
        const b = formatQueryBadge(item.blame);
        if (b.text) {
          provHtml = `<span class="live-query-prov${b.cls ? ` ${b.cls}` : ""}">${escapeHtml(b.text)}</span>`;
        }
      }
      return (
        `<li class="live-query-row">` +
        `<span class="live-query-kind">${escapeHtml(item.kind || "item")}</span>` +
        `<span class="live-query-ref">${escapeHtml(item.ref || "")}</span>` +
        `<span class="live-query-summary">${escapeHtml(summarizeQueryResultItem(item))}</span>` +
        `${provHtml}</li>`
      );
    })
    .join("");
  return { countText, rowsHtml };
}
