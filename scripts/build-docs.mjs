import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { DOCS_CSS, DOCS_JS } from "./docs-assets.mjs";

const ROOT = process.cwd();
const DOCS_SRC = path.join(ROOT, "docs");
const DOCS_OUT = path.join(ROOT, "public", "docs");
const SITE_ORIGIN = (process.env.INTERLEAF_ORIGIN || "https://interleaf.bible").replace(/\/$/, "");

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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
    } else if (/^\d+(?:\.\d+)?$/.test(val)) {
      val = Number(val);
    }
    meta[kv[1]] = val;
  }
  return { meta, body: match[2].trim() };
}

// ============================================================================
// Build-time syntax highlighters (zero dependencies, pre-rendered HTML spans)
// ============================================================================
function highlightInterleafLine(line) {
  if (/^\s*#/.test(line)) {
    return `<span class="tok-comment">${escapeHtml(line)}</span>`;
  }
  // Passage anchor @REF
  const anchorMatch = /^(@\S+)(.*)$/.exec(line);
  if (anchorMatch) {
    return `<span class="tok-anchor">${escapeHtml(anchorMatch[1])}</span>${highlightInterleafInline(anchorMatch[2])}`;
  }
  // Header directives
  const headerMatch = /^(title|v11n|by|date|translation)(\s+)(.*)$/.exec(line);
  if (headerMatch) {
    return `<span class="tok-header">${escapeHtml(headerMatch[1])}</span>${headerMatch[2]}${highlightInterleafInline(headerMatch[3])}`;
  }
  // Block headers: chain / rule
  const blockMatch = /^(chain|rule)(\s+)(.*)$/.exec(line);
  if (blockMatch) {
    return `<span class="tok-kw">${escapeHtml(blockMatch[1])}</span>${blockMatch[2]}${highlightInterleafInline(blockMatch[3])}`;
  }
  // Indented statements: mark, xref, note:, note, read, where, tag
  const stmtMatch = /^(\s+)(note:(?=\s|$)|(?:mark|xref|note|read|where|tag)\b)(.*)$/.exec(line);
  if (stmtMatch) {
    return `${stmtMatch[1]}<span class="tok-kw">${escapeHtml(stmtMatch[2])}</span>${highlightInterleafInline(stmtMatch[3])}`;
  }
  return highlightInterleafInline(line);
}

function highlightInterleafInline(text) {
  const tokenRe =
    /("(?:[^"\\]|\\.)*"|\/(?:[^/\\]|\\.)+\/[a-z]*|\bai:[a-zA-Z0-9._*-]+|\b(?:human|source|group|rule):[a-zA-Z0-9._*-]+|\b[GH]\d{1,5}\b|\b\d{4}-\d{2}-\d{2}\b|\[\[[A-Z0-9.\s:-]+\]\]|\b(?:OT|NT|DC|GEN|EXO|LEV|NUM|DEU|JOS|JDG|RUT|1SA|2SA|1KI|2KI|1CH|2CH|EZR|NEH|EST|JOB|PSA|PRO|ECC|SNG|ISA|JER|LAM|EZK|DAN|HOS|JOL|AMO|OBA|JON|MIC|NAM|HAB|ZEP|HAG|ZEC|MAL|MAT|MRK|LUK|JHN|ACT|ROM|1CO|2CO|GAL|EPH|PHP|COL|1TH|2TH|1TI|2TI|TIT|PHM|HEB|JAS|1PE|2PE|1JN|2JN|3JN|JUD|REV|TOB|JDT|ESG|WIS|SIR|BAR|LJE|S3Y|SUS|BEL|1MA|2MA|1ES|MAN|PS2|3MA|2ES|4MA|DAG)(?:\.\d+(?:-\d+)?(?:\.\d+(?:-\d+(?:\.\d+)?)?)?)?\b|#[a-zA-Z0-9_-]+|<->|->|!=|<=|>=|[=<>~]|\b(?:and|or|not|in|where|verified|rel|plan|tr|by|status)\b)/g;

  let out = "";
  let last = 0;
  for (const m of text.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(text.slice(last, idx));
    const tok = m[0];
    let cls = "";
    if (tok.startsWith('"') || tok.startsWith("/")) cls = "tok-str";
    else if (tok.startsWith("ai:")) cls = "tok-ai";
    else if (/^(human|source|group|rule):/.test(tok)) cls = "tok-ok";
    else if (/^[GH]\d{1,5}$/.test(tok)) cls = "tok-strongs";
    else if (/^\d{4}-\d{2}-\d{2}$/.test(tok)) cls = "tok-date";
    else if (tok.startsWith("[[")) cls = "tok-ref";
    else if (tok.startsWith("#")) cls = "tok-tag";
    else if (/^(<->|->|!=|<=|>=|[=<>~])$/.test(tok)) cls = "tok-op";
    else if (/^(and|or|not|in|where|verified|rel|plan|tr|by|status)$/.test(tok)) cls = "tok-kw";
    else cls = "tok-ref";
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = idx + tok.length;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out;
}

function highlightQueryLine(line) {
  if (/^\s*#/.test(line)) {
    return `<span class="tok-comment">${escapeHtml(line)}</span>`;
  }
  const tokenRe =
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?:[^/\\]|\\.)+\/[a-z]*|\b(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains|where|group by|order by|limit|has no|has|and|or|not|in|asc|desc|contains)\b|\bai:[a-zA-Z0-9._*-]+|\b(?:human|source|group|rule):[a-zA-Z0-9._*-]+|\b[GH]\d{1,5}\b|\b\d{4}-\d{2}-\d{2}\b|#[a-zA-Z0-9_*-]+|\b(?:OT|NT|DC|GEN|EXO|LEV|NUM|DEU|PSA|ISA|JHN|ROM|GAL|MAT|MRK|LUK|REV)(?:\.\d+(?:-\d+)?(?:\.\d+(?:-\d+)?)?)?\b|<->|->|--|!=|<=|>=|[=<>~])/g;
  let out = "";
  let last = 0;
  for (const m of line.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(line.slice(last, idx));
    const tok = m[0];
    let cls = "tok-ref";
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("/")) cls = "tok-str";
    else if (/^(verses|chapters|marks|xrefs|notes|reads|artifacts|chains|where|group by|order by|limit|has no|has|and|or|not|in|asc|desc|contains)$/.test(tok)) cls = "tok-kw";
    else if (tok.startsWith("ai:")) cls = "tok-ai";
    else if (/^(human|source|group|rule):/.test(tok)) cls = "tok-ok";
    else if (/^[GH]\d{1,5}$/.test(tok)) cls = "tok-strongs";
    else if (/^\d{4}-\d{2}-\d{2}$/.test(tok)) cls = "tok-date";
    else if (tok.startsWith("#")) cls = "tok-tag";
    else if (/^(<->|->|--|!=|<=|>=|[=<>~])$/.test(tok)) cls = "tok-op";
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = idx + tok.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

const INLINE_QUERY_RE =
  /^(?:(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\s+(?:where|group by|order by)|(?:where\s+)?(?:ref|strongs|tag|by|date|text(?:\[[A-Z0-9_-]+\])?|word(?:\[[A-Z0-9_-]+\])?|plan|rel|style|kind|trusted|verified|links)\s+(?:in|not in|contains|not contains|[=!<>~]))/;

const INLINE_LEAF_RE =
  /^(?:@[A-Z0-9]|(?:rule|chain|mark|xref|read|by|verified|title|v11n)\s|note:(?:\s|$)|(?:human|source|group|ai|rule):[a-zA-Z0-9._*-]+$|\[(?:tr|by|rel|plan|date|verified)\s|[A-Z0-9]{3}\.\d+.*\s(?:->|<->)\s|\[\[[A-Z0-9.\s:-]+\]\]$|[GH]\d{1,5}$|#[a-zA-Z][a-zA-Z0-9_-]*$)/;

function highlightInlineSnippet(code) {
  const t = code.trim();
  if (!t || /^(?:leaf|curl|mise|npm|bun|git|cargo|go|https?:|\/|<|--|-)/.test(t)) {
    return null;
  }
  if (INLINE_QUERY_RE.test(t)) {
    return highlightQueryLine(code);
  }
  if (INLINE_LEAF_RE.test(t)) {
    const stmtMatch = /^(note:(?=\s|$)|(?:mark|xref|note|read|where|tag)\b)(.*)$/.exec(code);
    if (stmtMatch) {
      return `<span class="tok-kw">${escapeHtml(stmtMatch[1])}</span>${highlightInterleafInline(stmtMatch[2])}`;
    }
    return highlightInterleafLine(code);
  }
  return null;
}

function highlightBashLine(line) {
  if (/^\s*#/.test(line)) {
    return `<span class="tok-comment">${escapeHtml(line)}</span>`;
  }
  // Split trailing inline comment outside quotes
  let codePart = line;
  let commentPart = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      // Only treat as comment if preceded by >= 2 spaces or not a #tag arg
      if (i >= 2 && line[i - 1] === " " && line[i - 2] === " ") {
        codePart = line.slice(0, i);
        commentPart = line.slice(i);
        break;
      }
    }
  }

  const tokenRe = /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\b(?:interleaf|leaf|mise|go|git|bun|cargo|curl|mkdir|cd)\b|--?[a-zA-Z0-9-]+|#[a-zA-Z0-9_-]+)/g;
  let out = "";
  let last = 0;
  for (const m of codePart.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(codePart.slice(last, idx));
    const tok = m[0];
    let cls = "";
    if (tok.startsWith("'") || tok.startsWith('"')) cls = "tok-str";
    else if (/^(interleaf|leaf|mise|go|git|bun|cargo|curl|mkdir|cd)$/.test(tok)) cls = "tok-fn";
    else if (tok.startsWith("-")) cls = "tok-flag";
    else if (tok.startsWith("#")) cls = "tok-tag";
    out += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    last = idx + tok.length;
  }
  if (last < codePart.length) out += escapeHtml(codePart.slice(last));
  if (commentPart) out += `<span class="tok-comment">${escapeHtml(commentPart)}</span>`;
  return out;
}

function highlightNoteBodyLine(line) {
  const tokenRe = /(\[\[[A-Z0-9.\s:-]+\]\]|\b[GH]\d{1,5}\b)/g;
  let out = "";
  let last = 0;
  for (const m of line.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(line.slice(last, idx));
    const tok = m[0];
    const cls = tok.startsWith("[[") ? "tok-ref" : "tok-strongs";
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = idx + tok.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

function highlightCode(lang, code) {
  const lines = code.split("\n");
  if (lang === "interleaf" || lang === "leaf") {
    let noteIndent = null;
    return lines
      .map((line) => {
        if (noteIndent !== null) {
          if (!line.trim()) return "";
          const indent = (line.match(/^(\s*)/) || ["", ""])[1].length;
          if (indent > noteIndent) return highlightNoteBodyLine(line);
          noteIndent = null;
        }
        const noteStart = /^(\s+)note:(?:\s|$)/.exec(line);
        if (noteStart) {
          noteIndent = noteStart[1].length;
        }
        return highlightInterleafLine(line);
      })
      .join("\n");
  }
  if (lang === "query") {
    return lines.map(highlightQueryLine).join("\n");
  }
  if (lang === "bash" || lang === "sh") {
    return lines.map(highlightBashLine).join("\n");
  }
  return escapeHtml(code);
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

const SEARCH_ICON_SVG =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"></circle><path d="m10.5 10.5 3.25 3.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path></svg>';

const BRAND_ICON_SVG =
  '<svg viewBox="0 0 100 100" fill="none" aria-hidden="true"><rect width="100" height="100" rx="22" fill="#F8F6E7"></rect><g transform="translate(-0.34 0.15) rotate(14 50 50)"><path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"></path><defs><clipPath id="il-docs-nib"><path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"></path></clipPath></defs><g clip-path="url(#il-docs-nib)"><polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"></polygon><polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"></polygon><polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"></polygon><polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"></polyline><g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)"><path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"></path></g><polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"></polygon></g></g><rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5"></rect></svg>';

function parseMarkdown(body, pageSection) {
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
      const isLive = (lang === "interleaf" || lang === "leaf") && flags.includes("live");
      i++;
      const codeLines = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      const rawCode = codeLines.join("\n");
      if (isLive) {
        blocks.push(
          `<interleaf-passage version="BSB" theme="auto" editable expand="raw"><pre>${escapeHtml(rawCode)}</pre></interleaf-passage>`,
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
      const splitRow = (r) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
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
    .replace(/^```(interleaf|leaf)\s+live\b.*$/gm, "```$1")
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
      const heading = group.name ? `<h2>${escapeHtml(group.name)}</h2>` : "";
      const items = group.pages
        .map((p) => {
          const isCurrent = p.slug === activePage.slug;
          const href = `/docs/${p.slug}`;
          const branchHtml = includeBranches && isCurrent ? renderBranchHtml(p.slug, href, p.headings) : "";
          return `<li data-nav-slug="${escapeHtml(p.slug)}"><a href="${href}"${isCurrent ? ' aria-current="page"' : ""} class="nav-link">${escapeHtml(p.title)}</a>${branchHtml}</li>`;
        })
        .join("");
      return `<div class="nav-group">${heading}<ul>${items}</ul></div>`;
    })
    .join("");
}

function renderDocPageHtml(page, pages, groups, isIndex = false) {
  const idx = pages.findIndex((p) => p.slug === page.slug);
  const prev = idx > 0 ? pages[idx - 1] : null;
  const next = idx < pages.length - 1 ? pages[idx + 1] : null;
  const canonicalUrl = `${SITE_ORIGIN}/docs/${page.slug}`;
  const mdHref = `/docs/${page.slug}.md`;
  const fullTitle = `${page.title} · Interleaf Docs`;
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
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Interleaf Docs" />
    <meta property="og:title" content="${escapeHtml(fullTitle)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image" content="${SITE_ORIGIN}/og.png" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="${SITE_ORIGIN}/og.png" />
    <meta name="twitter:title" content="${escapeHtml(fullTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(page.description)}" />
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
    <style id="docs-inline-css">${MINIFIED_DOCS_CSS}</style>
    <link rel="prefetch" href="/docs/docs.css" as="style" />
    <script type="speculationrules">{"prerender":[{"urls":["/"],"eagerness":"eager"}],"prefetch":[{"urls":["/"],"eagerness":"immediate"},{"where":{"href_matches":"/docs/*"},"eagerness":"moderate"}]}</script>
  </head>
  <body data-doc-slug="${escapeHtml(page.slug)}" data-site-origin="${escapeHtml(SITE_ORIGIN)}">
    <div id="docs-progress" class="docs-progress" aria-hidden="true"></div>
    <header class="docs-nav">
      <a href="/docs" class="brand-link">
        <span class="brand-mark">${BRAND_ICON_SVG}</span>
        <span>Interleaf</span>
      </a>
      <div class="nav-links-wrap">
        <nav aria-label="Interleaf" class="docs-links">
          <a href="/docs" aria-current="location">Docs</a>
          <a href="/SPEC.md">Spec</a>
          <a href="/about">About</a>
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
        <a href="/SPEC.md">Spec</a>
        <a href="/about">About</a>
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
          <span>Interleaf v0.1 · MIT · DPS Labs</span>
          <div class="doc-footer-links">
            <a href="${mdHref}" data-doc-md>View as Markdown</a>
            <a href="/openapi.json">openapi.json</a>
            <a href="/docs/llms-full.txt">llms-full.txt</a>
            <a href="/skills/interleaf/SKILL.md">SKILL.md</a>
            <a href="https://github.com/dpshde/interleaf/blob/main/docs/${page.slug}.md" target="_blank" rel="noopener noreferrer" data-doc-edit>Edit page</a>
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

    <script src="/docs/docs.js" defer></script>
  </body>
</html>
`;
}

export function buildDocs() {
  if (!fs.existsSync(DOCS_SRC)) {
    return { pages: [], slugs: [] };
  }

  // Clean output directory to avoid stale routes
  fs.rmSync(DOCS_OUT, { recursive: true, force: true });
  ensureDir(DOCS_OUT);

  // Load and parse every markdown file in docs/
  const rawFiles = walkMarkdown(DOCS_SRC);
  const pages = rawFiles
    .map(({ full, slug }) => {
      const raw = fs.readFileSync(full, "utf8");
      const { meta, body } = parseFrontmatter(raw);
      const section = typeof meta.section === "string" ? meta.section : "";
      const parsed = parseMarkdown(body, section);
      return {
        slug,
        title: String(meta.title || slug),
        description: String(meta.description || ""),
        section,
        order: typeof meta.order === "number" ? meta.order : 999,
        reference: typeof meta.reference === "string" ? meta.reference : "",
        body,
        html: parsed.html,
        headings: parsed.headings,
        sections: parsed.sections,
      };
    })
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));

  const groups = buildNavGroups(pages);

  // Write shared CSS & JS
  fs.writeFileSync(path.join(DOCS_OUT, "docs.css"), DOCS_CSS);
  fs.writeFileSync(path.join(DOCS_OUT, "docs.js"), DOCS_JS);

  // Bundle lazy <interleaf-passage> hydrator for live docs blocks (reuses /interleaf-core.mjs + WASM)
  const embedEntry = path.join(ROOT, "scripts", "docs-embed-entry.js");
  if (fs.existsSync(embedEntry) && fs.existsSync(path.join(ROOT, "packages", "interleaf-embed", "core.js"))) {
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
  }

  // Emit HTML + .md mirrors + collect llms-full.txt & search.json
  const llmsFullParts = [];
  const searchEntries = [];

  for (const page of pages) {
    const htmlDir = path.join(DOCS_OUT, page.slug);
    ensureDir(htmlDir);
    fs.writeFileSync(path.join(htmlDir, "index.html"), renderDocPageHtml(page, pages, groups, false));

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
      });
    }
  }

  // Emit /docs/index.html & /docs/index.md from the landing page ("what-is-interleaf")
  const landing = pages.find((p) => p.slug === "what-is-interleaf") || pages[0];
  if (landing) {
    fs.writeFileSync(path.join(DOCS_OUT, "index.html"), renderDocPageHtml(landing, pages, groups, true));
    fs.writeFileSync(path.join(DOCS_OUT, "index.md"), renderMarkdownMirror(landing));
  }

  // Emit /docs/llms-full.txt, /docs/search.json, and /docs/pages.json (instant client router bundle)
  const pagesBundle = {
    defaultSlug: landing ? landing.slug : pages[0]?.slug || "what-is-interleaf",
    order: pages.map((p) => p.slug),
    pages: Object.fromEntries(
      pages.map((p, i) => [
        p.slug,
        {
          slug: p.slug,
          title: p.title,
          description: p.description,
          section: p.section,
          reference: p.reference,
          html: p.html,
          headings: p.headings,
          prev: i > 0 ? { slug: pages[i - 1].slug, title: pages[i - 1].title } : null,
          next: i < pages.length - 1 ? { slug: pages[i + 1].slug, title: pages[i + 1].title } : null,
        },
      ]),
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
  buildDocs();
}
