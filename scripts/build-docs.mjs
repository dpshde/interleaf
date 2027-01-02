import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { loadInterleaf } from "../packages/interleaf/index.js";
import { DOCS_CSS, DOCS_JS } from "./docs-assets.mjs";
import {
  QUERY_SAMPLE_LEAF,
  renderInterleafPassageDeclarativeShadowHtml,
  renderQueryResultsSsr,
} from "./docs-bsb.mjs";
import {
  escapeHtml,
  highlightCode,
  highlightInterleafLine,
  highlightQueryLine,
} from "./docs-highlight.mjs";
import { getVersionInfo } from "./version.mjs";

const ROOT = process.cwd();
const DOCS_SRC = path.join(ROOT, "docs");
const DOCS_OUT = path.join(ROOT, "public", "docs");
const SITE_ORIGIN = (process.env.INTERLEAF_ORIGIN || "https://interleaf.bible").replace(/\/$/, "");

const SEEDED_BSB_CHAPTERS = new Set([
  "ROM.5",
  "ROM.8",
  "ISA.52",
  "ISA.53",
  "JHN.1",
  "JHN.3",
  "PSA.23",
  "PRO.16",
  "LEV.4",
  "GAL.4",
  "MRK.10",
  "1PE.2",
]);

function buildBsbChapterSeed() {
  const corpusPath = path.join(ROOT, "src", "data", "corpus.json");
  if (!fs.existsSync(corpusPath)) return {};
  const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));
  const out = {};
  for (const row of corpus.verses || []) {
    const ref = row[0];
    const bsbText = row[1];
    if (!ref || !bsbText) continue;
    const lastDot = ref.lastIndexOf(".");
    if (lastDot === -1) continue;
    const chKey = ref.slice(0, lastDot);
    if (!SEEDED_BSB_CHAPTERS.has(chKey)) continue;
    const verseNum = ref.slice(lastDot + 1);
    if (!out[chKey]) out[chKey] = {};
    out[chKey][verseNum] = bsbText;
  }
  return out;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function stripInlineMarkdown(md) {
  return md
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function walkMarkdown(dir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkMarkdown(full, rel));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push({ full, rel, slug: rel.replace(/\.md$/, "") });
    }
  }
  return out;
}

function parseFrontmatter(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else if (val === "true") {
      val = true;
    } else if (val === "false") {
      val = false;
    } else if (/^\d+(?:\.\d+)?$/.test(val)) {
      val = Number(val);
    }
    meta[kv[1]] = val;
  }
  return { meta, body: match[2].trim() };
}

const INLINE_QUERY_RE =
  /^(?:(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains|drafts)\s+(?:where|group by|order by)|(?:where\s+)?(?:ref|strongs|tag|by|via|date|text(?:\[[A-Z0-9_-]+\])?|word(?:\[[A-Z0-9_-]+\])?|plan|rel|style|kind|trusted|verified|links)\s+(?:in|not in|contains|not contains|[=!<>~]))/;

const INLINE_LEAF_RE =
  /^(?:::{2,}(?:\s|$)|@[A-Z0-9]|(?:rule|chain|mark|xref|read|by|via|verified|title|v11n)\s|note:(?:\s|$)|(?:human|source|group|ai|rule|tool):[a-zA-Z0-9._*-]+$|\[(?:tr|by|via|rel|plan|date|verified)\s|[A-Z0-9]{3}\.\d+.*\s(?:->|<->)\s|\[\[[A-Z0-9.\s:-]+\]\]$|[GH]\d{1,5}$|#[a-zA-Z][a-zA-Z0-9_-]*$)/;

function highlightInlineSnippet(code) {
  const t = code.trim();
  if (!t || /^(?:leaf|curl|mise|npm|bun|git|cargo|go|https?:|\/|<|--|-)/.test(t)) {
    return null;
  }
  if (INLINE_QUERY_RE.test(t)) {
    return highlightQueryLine(code);
  }
  if (INLINE_LEAF_RE.test(t)) {
    return highlightInterleafLine(code);
  }
  return null;
}

// ============================================================================
// Inline & block Markdown renderer
// ============================================================================
function renderInline(md) {
  // Stash inline code spans first so brackets/asterisks inside code aren't mangled
  const codeSpans = [];
  let text = md.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    const hl = highlightInlineSnippet(code);
    codeSpans.push(hl ? `<code class="code-hl">${hl}</code>` : `<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Escape raw HTML in remaining prose
  text = escapeHtml(text);

  // Links [label](href)
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const isExt = /^https?:\/\//.test(href);
    const attrs = isExt ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${escapeHtml(href)}"${attrs}>${label}</a>`;
  });

  // Bold **...** and italic *...*
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");

  // Restore inline code spans
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]);
  return text;
}

const HEADING_LINK_SVG =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5a2.8 2.8 0 0 0 4 0l2.2-2.2a2.8 2.8 0 0 0-4-4l-.7.7"></path><path d="M9.5 6.5a2.8 2.8 0 0 0-4 0L3.3 8.7a2.8 2.8 0 0 0 4 4l.7-.7"></path></svg>';

const COPY_BTN_HTML =
  '<button type="button" class="copy-code" aria-label="Copy code"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g class="copy-idle"><rect x="5.5" y="5.5" width="8" height="8" rx="2"></rect><path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1"></path></g><path class="copy-done" d="M3.5 8.5l3 3 6-7"></path></svg></button>';

const CHEVRON_SVG =
  '<svg class="page-section-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg>';

const NAV_GROUP_CHEVRON_SVG =
  '<svg class="nav-group-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"></path></svg>';

const SEARCH_ICON_SVG =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"></circle><path d="m10.5 10.5 3.25 3.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path></svg>';

const BRAND_ICON_SVG =
  '<svg viewBox="0 0 100 100" fill="none" aria-hidden="true"><rect width="100" height="100" rx="22" fill="#F8F6E7"></rect><g transform="translate(-0.34 0.15) rotate(14 50 50)"><path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"></path><defs><clipPath id="il-docs-nib"><path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"></path></clipPath></defs><g clip-path="url(#il-docs-nib)"><polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"></polygon><polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"></polygon><polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"></polygon><polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"></polyline><g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)"><path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"></path></g><polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"></polygon></g></g><rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5"></rect></svg>';

function parseMarkdown(body, pageSection, ssrCtx) {
  const lines = body.split(/\r?\n/);
  const blocks = [];
  const headings = []; // { level: 2 | 3, id, text }
  const sections = []; // for search index: { heading, id, textParts[] }
  let currentSearchSection = { heading: "", id: "", textParts: [] };
  sections.push(currentSearchSection);

  let i = 0;
  let seenH1 = false;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (supports ```interleaf live for interactive <interleaf-passage>)
    const fence = /^```([a-zA-Z0-9_-]*)(?:\s+(.*))?$/.exec(line);
    if (fence) {
      const lang = fence[1].toLowerCase();
      const flags = (fence[2] || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
      const isLiveLeaf = (lang === "interleaf" || lang === "leaf") && flags.includes("live");
      const hasPresets = isLiveLeaf && flags.includes("presets");
      const isLiveQuery = lang === "query" && flags.includes("live");
      i++;
      const codeLines = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      const rawCode = codeLines.join("\n");
      if (isLiveLeaf) {
        const dsdHtml = renderInterleafPassageDeclarativeShadowHtml(
          ssrCtx.engine,
          ssrCtx.bsbChapterMap,
          rawCode,
          { editable: true, expand: "raw", version: "BSB" },
        );
        if (hasPresets) {
          blocks.push(
            `<figure class="live-demo" data-live-presets>` +
              `<figcaption class="live-demo-head is-presets-head">` +
              `<div class="wb-presets" role="group" aria-label="Interactive .leaf examples">` +
              `<button type="button" class="wb-preset-btn" data-wb-preset="marks" aria-pressed="true">Marks &amp; Notes</button>` +
              `<button type="button" class="wb-preset-btn" data-wb-preset="provenance" aria-pressed="false">AI vs. Verified</button>` +
              `<button type="button" class="wb-preset-btn" data-wb-preset="chain" aria-pressed="false">Pericope &amp; Chain</button>` +
              `</div>` +
              `<span class="live-demo-tag">&lt;interleaf-passage&gt;</span>` +
              `</figcaption>` +
              `<interleaf-passage version="BSB" theme="auto" editable expand="raw">${dsdHtml}<pre>${highlightCode(lang, rawCode)}</pre></interleaf-passage>` +
              `</figure>`,
          );
        } else {
          blocks.push(
            `<figure class="live-demo">` +
              `<figcaption class="live-demo-head"><span class="live-demo-tag">&lt;interleaf-passage&gt;</span><span class="live-demo-meta">Live widget</span></figcaption>` +
              `<interleaf-passage version="BSB" theme="auto" editable expand="raw">${dsdHtml}<pre>${highlightCode(lang, rawCode)}</pre></interleaf-passage>` +
              `</figure>`,
          );
        }
      } else if (isLiveQuery) {
        const initialQuery = rawCode.trim() || "artifacts where trusted = false";
        const ssr = renderQueryResultsSsr(ssrCtx.engine, QUERY_SAMPLE_LEAF, initialQuery);
        const chips = [
          { label: "Unverified", q: "artifacts where trusted = false" },
          { label: "#justification notes", q: "notes where tag = #justification" },
          { label: "Fulfills xrefs", q: "xrefs where rel = fulfills" },
          { label: "Unread Romans chapters", q: "chapters where ref in ROM and has no read" },
        ];
        const chipsHtml = chips
          .map(
            (c) =>
              `<button type="button" class="wb-qchip" data-ql-chip="${escapeHtml(c.q)}" aria-pressed="${c.q === initialQuery ? "true" : "false"}">${escapeHtml(c.label)}</button>`,
          )
          .join("");
        blocks.push(
          `<figure class="query-demo" data-live-query>` +
            `<figcaption class="query-demo-head">` +
            `<span class="query-demo-title">Part II Query Runner</span>` +
            `<span class="live-demo-meta">Offline WASM · 0 DB</span>` +
            `</figcaption>` +
            `<div class="query-demo-body">` +
            `<div class="live-query-bar">` +
            `<label class="live-query-label" for="docs-ql-input">QL</label>` +
            `<input id="docs-ql-input" type="text" class="live-query-input" data-ql-input value="${escapeHtml(initialQuery)}" spellcheck="false" autocomplete="off" aria-label="Run a live Interleaf query against sample study.leaf" />` +
            `<span class="live-query-count" data-ql-count>${escapeHtml(ssr.countText)}</span>` +
            `</div>` +
            `<div class="live-query-chips" role="group" aria-label="Sample queries">${chipsHtml}</div>` +
            `<ul class="live-query-results" data-ql-results>${ssr.rowsHtml}</ul>` +
            `</div>` +
            `<details class="query-sample-details">` +
            `<summary class="query-sample-summary"><span>Inspect sample study.leaf</span>${NAV_GROUP_CHEVRON_SVG}</summary>` +
            `<pre class="query-sample-pre"><code class="language-interleaf">${highlightCode("interleaf", QUERY_SAMPLE_LEAF.trim())}</code></pre>` +
            `</details>` +
            `</figure>`,
        );
      } else {
        const highlighted = highlightCode(lang, rawCode);
        blocks.push(`<div class="code-block"><pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ""}>${highlighted}</code></pre>${COPY_BTN_HTML}</div>`);
      }
      continue;
    }

    // Heading (#, ##, ###)
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const rawHeading = hMatch[2].trim();
      const plainHeading = stripInlineMarkdown(rawHeading);
      const id = slugify(plainHeading);
      if (level === 1 && !seenH1) {
        seenH1 = true;
        const prefix = pageSection
          ? `<span class="page-section">${escapeHtml(pageSection)}${CHEVRON_SVG}</span>`
          : "";
        blocks.push(`<h1 id="${id}">${prefix}${renderInline(rawHeading)}</h1>`);
      } else {
        if (level === 2) {
          headings.push({ level, id, text: plainHeading });
        }
        currentSearchSection = { heading: plainHeading, id, textParts: [] };
        sections.push(currentSearchSection);
        blocks.push(
          `<h${level} id="${id}">${renderInline(rawHeading)}<a class="heading-link" href="#${id}" aria-label="Copy link to ${escapeHtml(plainHeading)}">${HEADING_LINK_SVG}</a></h${level}>`,
        );
      }
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      const qLines = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        qLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      const qText = qLines.join(" ").trim();
      currentSearchSection.textParts.push(stripInlineMarkdown(qText));
      blocks.push(`<blockquote><p>${renderInline(qText)}</p></blockquote>`);
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (r) => {
        const s = r.trim().replace(/^\|/, "").replace(/\|$/, "");
        const cells = [];
        let cur = "";
        let inCode = false;
        for (let k = 0; k < s.length; k++) {
          const ch = s[k];
          if (ch === "\\" && s[k + 1] === "|") {
            cur += "|";
            k++;
          } else if (ch === "`") {
            inCode = !inCode;
            cur += ch;
          } else if (ch === "|" && !inCode) {
            cells.push(cur.trim());
            cur = "";
          } else {
            cur += ch;
          }
        }
        cells.push(cur.trim());
        return cells;
      };
      const headers = splitRow(line);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitRow(lines[i]));
        i++;
      }
      for (const row of rows) {
        currentSearchSection.textParts.push(row.map(stripInlineMarkdown).join(" — "));
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      blocks.push(`<div class="table-panel"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        let itemText = lines[i].replace(/^[-*]\s+/, "");
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^[-*]\s+/.test(lines[i].trim())) {
          itemText += " " + lines[i].trim();
          i++;
        }
        items.push(itemText);
        currentSearchSection.textParts.push(stripInlineMarkdown(itemText));
      }
      blocks.push(`<ul>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        let itemText = lines[i].replace(/^\d+\.\s+/, "");
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i])) {
          itemText += " " + lines[i].trim();
          i++;
        }
        items.push(itemText);
        currentSearchSection.textParts.push(stripInlineMarkdown(itemText));
      }
      blocks.push(`<ol>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^```/.test(lines[i]) &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !lines[i].startsWith(">") &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i])
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    const pText = pLines.join(" ");
    currentSearchSection.textParts.push(stripInlineMarkdown(pText));
    blocks.push(`<p>${renderInline(pText)}</p>`);
  }

  return {
    html: blocks.join("\n"),
    headings,
    sections: sections
      .map((s) => ({
        heading: s.heading,
        id: s.id,
        text: s.textParts.join(" ").replace(/\s+/g, " ").trim(),
      }))
      .filter((s) => s.text.length > 0 || s.heading.length > 0),
  };
}

// Convert internal /docs/... links in Markdown mirrors to absolute .md links (matching Rex .md mirrors)
function renderMarkdownMirror(page) {
  const canonicalUrl = `${SITE_ORIGIN}/docs/${page.slug}`;
  const rewrittenBody = page.body
    .replace(/^```(interleaf|leaf|query)\s+live\b.*$/gm, "```$1")
    .replace(/\]\((\/docs\/[a-z0-9/_-]+)(#[a-z0-9-]+)?\)/gi, (_, p, hash = "") => {
    const clean = p.replace(/\/$/, "");
    const target = clean.endsWith(".md") || clean.endsWith(".txt") || clean.endsWith(".json") ? clean : `${clean}.md`;
    return `](${SITE_ORIGIN}${target}${hash})`;
  });
  return `---\ntitle: "${page.title.replace(/"/g, '\\"')}"\ncanonical_url: ${canonicalUrl}\n---\n\n${rewrittenBody}\n`;
}

function buildNavGroups(pages) {
  const groups = [];
  const bySection = new Map();
  for (const page of pages) {
    const key = page.section || "";
    if (!bySection.has(key)) {
      const g = { name: key, pages: [] };
      bySection.set(key, g);
      groups.push(g);
    }
    bySection.get(key).pages.push(page);
  }
  return groups;
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\r?\n/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s*([{};,])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

const MINIFIED_DOCS_CSS = minifyCss(DOCS_CSS);

function renderBranchHtml(slug, href, headings) {
  if (!headings || headings.length === 0) return "";
  return `<div class="branch-wrap is-open" data-branch-slug="${escapeHtml(slug)}"><div class="branch-inner"><span class="branch-rail" aria-hidden="true"></span><ul class="branch-list">${headings
    .map(
      (h) =>
        `<li class="branch"><a href="${href}#${h.id}" class="nav-link">${escapeHtml(h.text)}</a></li>`,
    )
    .join("")}</ul></div></div>`;
}

function renderSidebarNav(groups, activePage, includeBranches = true) {
  return groups
    .map((group) => {
      const items = group.pages
        .map((p) => {
          const isCurrent = p.slug === activePage.slug;
          const href = `/docs/${p.slug}`;
          const branchHtml = includeBranches && isCurrent ? renderBranchHtml(p.slug, href, p.headings) : "";
          return `<li data-nav-slug="${escapeHtml(p.slug)}"><a href="${href}"${isCurrent ? ' aria-current="page"' : ""} class="nav-link">${escapeHtml(p.title)}</a>${branchHtml}</li>`;
        })
        .join("");
      if (!group.name) {
        return `<div class="nav-group"><ul>${items}</ul></div>`;
      }
      const hasActive = group.pages.some((p) => p.slug === activePage.slug);
      const openByDefault =
        hasActive || (!activePage.section && (group.name === "For Bible Apps" || group.name === "For Readers"));
      return `<details class="nav-group nav-group-collapsible" data-nav-section="${escapeHtml(group.name)}"${openByDefault ? " open" : ""}><summary class="nav-group-summary"><span>${escapeHtml(group.name)}</span>${NAV_GROUP_CHEVRON_SVG}</summary><ul>${items}</ul></details>`;
    })
    .join("");
}

function formatFullDocTitle(page) {
  const base = page.seoTitle || page.title;
  return base.includes("Interleaf") ? base : `${base} · Interleaf Docs`;
}

function buildDocBreadcrumbJsonLd(page, canonicalUrl) {
  const items = [
    { "@type": "ListItem", position: 1, name: "Interleaf", item: `${SITE_ORIGIN}/` },
  ];
  if (page.slug === "learn-in-y-minutes") {
    items.push({ "@type": "ListItem", position: 2, name: "Interleaf Docs", item: canonicalUrl });
  } else {
    items.push({ "@type": "ListItem", position: 2, name: "Docs", item: `${SITE_ORIGIN}/docs/learn-in-y-minutes` });
    items.push({ "@type": "ListItem", position: 3, name: page.title, item: canonicalUrl });
  }
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items,
  }).replace(/<\//g, "<\\/");
}

function renderDocPageHtml(page, visiblePages, groups, isIndex = false, assetVer = "") {
  const verQuery = assetVer ? `?v=${encodeURIComponent(assetVer)}` : "";
  const idx = page.hidden ? -1 : visiblePages.findIndex((p) => p.slug === page.slug);
  const prev = idx > 0 ? visiblePages[idx - 1] : null;
  const next = idx >= 0 && idx < visiblePages.length - 1 ? visiblePages[idx + 1] : null;
  const canonicalUrl = `${SITE_ORIGIN}/docs/${page.slug}`;
  const mdHref = `/docs/${page.slug}.md`;
  const editSourcePath = page.sourcePath || `docs/${page.slug}.md`;
  const fullTitle = formatFullDocTitle(page);
  const jsonLd = buildDocBreadcrumbJsonLd(page, canonicalUrl);
  const sidebarNavHtml = renderSidebarNav(groups, page, true);
  const mobileNavHtml = renderSidebarNav(groups, page, false);

  const pagerHtml =
    prev || next
      ? `<nav class="doc-pager" aria-label="Pagination">${
          prev
            ? `<a class="pager-link" href="/docs/${prev.slug}"><span class="pager-label">Previous</span><span class="pager-title">${escapeHtml(prev.title)}</span></a>`
            : ""
        }${
          next
            ? `<a class="pager-link is-next" href="/docs/${next.slug}"><span class="pager-label">Next</span><span class="pager-title">${escapeHtml(next.title)}</span></a>`
            : ""
        }</nav>`
      : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(fullTitle)}</title>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="Interleaf" />
    <meta property="og:title" content="${escapeHtml(fullTitle)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image" content="${SITE_ORIGIN}/og.png" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Interleaf — Plain-text .leaf Bible study format and documentation" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="${SITE_ORIGIN}/og.png" />
    <meta name="twitter:image:alt" content="Interleaf — Plain-text .leaf Bible study format and documentation" />
    <meta name="twitter:title" content="${escapeHtml(fullTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(page.description)}" />
    <script type="application/ld+json">${jsonLd}</script>
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content="#fdfcf9" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=9i" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=9i" />
    <link rel="shortcut icon" href="/favicon.ico?v=9i" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=9i" />
    <meta name="theme-color" content="#fdfcf9" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#1b1a18" media="(prefers-color-scheme: dark)" />
    <link rel="canonical" href="${canonicalUrl}" />
    <link rel="alternate" type="text/markdown" href="${mdHref}" title="Markdown mirror" />
    <link rel="describedby" href="/docs/llms-full.txt" type="text/plain" title="Full docs for LLMs" />
    <link rel="service-desc" href="/openapi.json" type="application/openapi+json" title="OpenAPI 3.1 specification" />
    <link rel="preload" href="/fonts/SourceSans3-Variable.woff2" as="font" type="font/woff2" crossorigin />
    ${
      page.html.includes("<interleaf-passage") || page.html.includes("data-live-query")
        ? `<link rel="modulepreload" href="/docs/docs-embed.js${verQuery}" />\n    <link rel="preload" href="/interleaf_wasm.wasm" as="fetch" crossorigin />`
        : ""
    }
    <style id="docs-inline-css">${MINIFIED_DOCS_CSS}</style>
    <link rel="prefetch" href="/docs/docs.css${verQuery}" as="style" />
    <script type="speculationrules">{"prerender":[{"urls":["/"],"eagerness":"eager"}],"prefetch":[{"urls":["/"],"eagerness":"immediate"},{"where":{"href_matches":"/docs/*"},"eagerness":"moderate"}]}</script>
  </head>
  <body data-doc-slug="${escapeHtml(page.slug)}" data-site-origin="${escapeHtml(SITE_ORIGIN)}" data-docs-ver="${escapeHtml(assetVer)}">
    <div id="docs-progress" class="docs-progress" aria-hidden="true"></div>
    <header class="docs-nav">
      <a href="/docs" class="brand-link">
        <span class="brand-mark">${BRAND_ICON_SVG}</span>
        <span>Interleaf</span>
      </a>
      <div class="nav-links-wrap">
        <nav aria-label="Interleaf" class="docs-links">
          <a href="/docs" aria-current="location">Docs</a>
          <a href="/landing">Overview</a>
          <a href="/SPEC.md">Spec</a>
          <a href="https://github.com/dpshde/interleaf" target="_blank" rel="noopener noreferrer">GitHub<span class="ext-arrow" aria-hidden="true">↗</span></a>
          <a href="/" class="nav-cta">Open Reader</a>
        </nav>
      </div>
      <button type="button" id="docs-menu-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="docs-mobile-menu" class="menu-toggle">
        <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path class="bar-top" d="M3.5 7.25h13"></path>
          <path class="bar-bottom" d="M3.5 12.75h13"></path>
        </svg>
      </button>
    </header>

    <div id="docs-mobile-menu" class="mobile-menu" aria-label="Mobile navigation">
      <div class="mobile-top-links">
        <a href="/">Open Reader</a>
        <a href="/landing">Overview</a>
        <a href="/SPEC.md">Spec</a>
        <a href="https://github.com/dpshde/interleaf" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
      </div>
      <button type="button" class="search-trigger" data-open-search style="margin-left:0;width:100%;">
        ${SEARCH_ICON_SVG}
        <span>Search docs</span>
        <kbd>Cmd+K</kbd>
      </button>
      <nav aria-label="Documentation" class="sidebar-nav">
        ${mobileNavHtml}
      </nav>
    </div>

    <div class="docs-shell">
      <aside class="sidebar">
        <button type="button" class="search-trigger" data-open-search>
          ${SEARCH_ICON_SVG}
          <span>Search</span>
          <kbd>Cmd+K</kbd>
        </button>
        <nav aria-label="Documentation" class="sidebar-nav">
          ${sidebarNavHtml}
        </nav>
      </aside>

      <main id="docs-main">
        <article id="docs-article" class="article${page.reference ? ` reference-page ${escapeHtml(page.reference)}` : ""}">
          ${page.html}
        </article>
        <div id="docs-pager-slot">${pagerHtml}</div>
        <footer class="doc-footer">
          <span>Interleaf · Part I v1.0-rc1 · MIT · DPS Labs</span>
          <div class="doc-footer-links">
            <a href="/landing">Overview</a>
            <a href="${mdHref}" data-doc-md>View as Markdown</a>
            <a href="/openapi.json">openapi.json</a>
            <a href="/docs/llms-full.txt">llms-full.txt</a>
            <a href="/skills/interleaf/SKILL.md">SKILL.md</a>
            <a href="https://github.com/dpshde/interleaf/blob/main/${editSourcePath}" target="_blank" rel="noopener noreferrer" data-doc-edit>Edit page</a>
          </div>
        </footer>
      </main>
    </div>

    <dialog id="docs-search-dialog" aria-label="Search the docs" class="search-dialog">
      <div class="search-inner">
        <div class="search-head">
          ${SEARCH_ICON_SVG}
          <input id="docs-search-input" class="search-input" type="text" placeholder="Search Interleaf docs" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="docs-search-results" />
          <button type="button" id="docs-search-close" class="search-esc" aria-label="Close search">esc</button>
        </div>
        <ul id="docs-search-results" class="search-results" role="listbox"></ul>
        <div class="search-foot">
          <span>Up/Down navigate · Enter open</span>
          <span>/docs/search.json</span>
        </div>
      </div>
    </dialog>

    <script src="/docs/docs.js${verQuery}" defer></script>
  </body>
</html>
`;
}

function extractSpecConstitutionPage(ssrCtx) {
  const specPath = path.join(ROOT, "SPEC.md");
  const specRaw = fs.readFileSync(specPath, "utf8");
  const match = /(?:^|\r?\n)## Constitution\r?\n([\s\S]*?)(?=\r?\n#{1,2} |$)/.exec(specRaw);
  if (!match || !match[1].trim()) {
    throw new Error("SPEC.md must define a non-empty `## Constitution` section (single source for /docs/constitution)");
  }
  const inner = match[1]
    .trim()
    .replace(/^### /gm, "## ")
    .replace(/\]\(\.\/STABILITY\.md\)/g, "](https://github.com/dpshde/interleaf/blob/main/STABILITY.md)");
  const body =
    `# .leaf Constitution\n\n${inner}\n\n` +
    `> Source of truth: [\`SPEC.md\`](/SPEC.md) · [What's Interleaf](/docs/what-is-interleaf) · [Stability Policy](https://github.com/dpshde/interleaf/blob/main/STABILITY.md)`;
  const parsed = parseMarkdown(body, "", ssrCtx);
  return {
    slug: "constitution",
    title: ".leaf Constitution",
    seoTitle: ".leaf Syntax Constitution | Design Principles & Non-Goals",
    description:
      "Natural-language constitution for the .leaf plain-text Bible study format: founding principles, Part I vs. Part II boundary rules, and explicit non-goals.",
    section: "",
    order: 999,
    hidden: true,
    sourcePath: "SPEC.md",
    reference: "",
    body,
    html: parsed.html,
    headings: parsed.headings,
    sections: parsed.sections,
  };
}

export async function buildDocs() {
  if (!fs.existsSync(DOCS_SRC)) {
    return { pages: [], slugs: [] };
  }

  // Clean output directory to avoid stale routes
  fs.rmSync(DOCS_OUT, { recursive: true, force: true });
  ensureDir(DOCS_OUT);

  const srcWasmPath = path.join(ROOT, "src", "core", "interleaf_wasm.wasm");
  const pkgWasmPath = path.join(ROOT, "packages", "interleaf", "interleaf_wasm.wasm");
  if (!fs.existsSync(pkgWasmPath) && fs.existsSync(srcWasmPath)) {
    fs.copyFileSync(srcWasmPath, pkgWasmPath);
  }
  const engine = await loadInterleaf(fs.existsSync(srcWasmPath) ? srcWasmPath : undefined);
  const bsbChapterMap = buildBsbChapterSeed();
  const ssrCtx = { engine, bsbChapterMap };
  const assetVer = getVersionInfo().sha;

  // Load and parse every markdown file in docs/
  const rawFiles = walkMarkdown(DOCS_SRC);
  const pages = rawFiles
    .map(({ full, slug }) => {
      const raw = fs.readFileSync(full, "utf8");
      const { meta, body } = parseFrontmatter(raw);
      const section = typeof meta.section === "string" ? meta.section : "";
      const parsed = parseMarkdown(body, section, ssrCtx);
      return {
        slug,
        title: String(meta.title || slug),
        seoTitle: typeof meta.seoTitle === "string" ? meta.seoTitle : "",
        description: String(meta.description || ""),
        section,
        order: typeof meta.order === "number" ? meta.order : 999,
        hidden: meta.hidden === true,
        sourcePath: "",
        reference: typeof meta.reference === "string" ? meta.reference : "",
        body,
        html: parsed.html,
        headings: parsed.headings,
        sections: parsed.sections,
      };
    })
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));

  // Derive hidden /docs/constitution directly from SPEC.md (zero duplication)
  pages.push(extractSpecConstitutionPage(ssrCtx));

  const visiblePages = pages.filter((p) => !p.hidden);
  const groups = buildNavGroups(visiblePages);

  // Write shared CSS & JS
  fs.writeFileSync(path.join(DOCS_OUT, "docs.css"), DOCS_CSS);
  fs.writeFileSync(path.join(DOCS_OUT, "docs.js"), DOCS_JS);

  // Bundle <interleaf-passage> + query hydrator with seeded offline BSB chapters (0 network waterfall)
  const embedEntry = path.join(ROOT, "scripts", "docs-embed-entry.js");
  const seedTmpPath = path.join(ROOT, "scripts", ".docs-bsb-seed.json");
  if (fs.existsSync(embedEntry) && fs.existsSync(path.join(ROOT, "packages", "interleaf-embed", "core.js"))) {
    fs.writeFileSync(seedTmpPath, JSON.stringify(bsbChapterMap));
    try {
      execFileSync(
        "bun",
        [
          "build",
          embedEntry,
          "--outfile",
          path.join(DOCS_OUT, "docs-embed.js"),
          "--target=browser",
          "--format=esm",
          "--minify",
        ],
        { cwd: ROOT, stdio: "inherit" },
      );
    } finally {
      fs.rmSync(seedTmpPath, { force: true });
    }
  }

  // Emit HTML + .md mirrors + collect llms-full.txt & search.json
  const llmsFullParts = [];
  const searchEntries = [];

  for (const page of pages) {
    const htmlDir = path.join(DOCS_OUT, page.slug);
    ensureDir(htmlDir);
    fs.writeFileSync(path.join(htmlDir, "index.html"), renderDocPageHtml(page, visiblePages, groups, false, assetVer));

    const mdMirror = renderMarkdownMirror(page);
    const mdPath = path.join(DOCS_OUT, `${page.slug}.md`);
    ensureDir(path.dirname(mdPath));
    fs.writeFileSync(mdPath, mdMirror);

    llmsFullParts.push(mdMirror.trim());

    for (const sec of page.sections) {
      const hash = sec.id ? `#${sec.id}` : "";
      searchEntries.push({
        url: `${SITE_ORIGIN}/docs/${page.slug}${hash}`,
        path: `/docs/${page.slug}${hash}`,
        markdown: `${SITE_ORIGIN}/docs/${page.slug}.md${hash}`,
        page: page.title,
        section: page.section,
        heading: sec.heading,
        text: sec.text,
        ...(page.hidden ? { hidden: true } : {}),
      });
    }
  }

  // Emit /docs/index.html & /docs/index.md from the interactive landing page ("learn-in-y-minutes")
  const landing = visiblePages.find((p) => p.slug === "learn-in-y-minutes") || visiblePages[0];
  if (landing) {
    fs.writeFileSync(path.join(DOCS_OUT, "index.html"), renderDocPageHtml(landing, visiblePages, groups, true, assetVer));
    fs.writeFileSync(path.join(DOCS_OUT, "index.md"), renderMarkdownMirror(landing));
  }

  // Emit /docs/llms-full.txt, /docs/search.json, and /docs/pages.json (instant client router bundle)
  const visibleIndexBySlug = new Map(visiblePages.map((p, i) => [p.slug, i]));
  const pagesBundle = {
    defaultSlug: landing ? landing.slug : visiblePages[0]?.slug || "learn-in-y-minutes",
    order: visiblePages.map((p) => p.slug),
    pages: Object.fromEntries(
      pages.map((p) => {
        const visIdx = visibleIndexBySlug.has(p.slug) ? visibleIndexBySlug.get(p.slug) : -1;
        const prev = visIdx > 0 ? visiblePages[visIdx - 1] : null;
        const next = visIdx >= 0 && visIdx < visiblePages.length - 1 ? visiblePages[visIdx + 1] : null;
        return [
          p.slug,
          {
            slug: p.slug,
            title: p.title,
            seoTitle: p.seoTitle,
            description: p.description,
            section: p.section,
            reference: p.reference,
            ...(p.hidden ? { hidden: true } : {}),
            ...(p.sourcePath ? { sourcePath: p.sourcePath } : {}),
            html: p.html,
            headings: p.headings,
            prev: prev ? { slug: prev.slug, title: prev.title } : null,
            next: next ? { slug: next.slug, title: next.title } : null,
          },
        ];
      }),
    ),
  };

  fs.writeFileSync(path.join(DOCS_OUT, "llms-full.txt"), llmsFullParts.join("\n\n") + "\n");
  fs.writeFileSync(path.join(DOCS_OUT, "search.json"), JSON.stringify(searchEntries));
  fs.writeFileSync(path.join(DOCS_OUT, "pages.json"), JSON.stringify(pagesBundle));

  console.log(`Built Interleaf docs into public/docs/ (${pages.length} pages, ${searchEntries.length} search sections)`);
  return {
    pages,
    slugs: pages.map((p) => p.slug),
  };
}

// Allow running standalone via `node scripts/build-docs.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
  await buildDocs();
}
