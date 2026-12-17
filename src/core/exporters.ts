/**
 * Clean Markdown & Obsidian vault exporters — thin typed wrapper over the
 * single-source-of-truth Rust engine (`crates/interleaf-import` via `crates/interleaf-wasm`),
 * plus `grab-bcv` Bible-reference auto-linking matching `route.bible`.
 */

import { findAnyPassage } from "grab-bcv/find";
import { callWasm } from "./wasm-bridge";

const ROUTE_BIBLE_BASE = "https://route.bible";

// Modeled on route.bible's `extension/src/matcher.ts` + `static/src/vault-notes-text.ts`
// Lookahead on numbered books ensures `"21:21 and 1 Corinthians 5:13"` or `"chapter 1 and 2 John 1:5"`
// never swallows the leading digit of `1 Corinthians` / `2 John`.
const NUMBERED_REF_RE =
  /(?=(\b[1-3]\s+[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?\s+\d+(?:(?::|\s)\d+(?:\s*[‐‑‒–—-]\s*(?:\d+:\d+|\d+))?)?))/g;
const GENERAL_REF_RE =
  /\b[1-3]?[A-Za-z]{2,}\.\d+(?:\.\d+)?(?:-[1-3]?[A-Za-z]{2,}\.\d+\.\d+|-\d+)?(?:\.[A-Za-z0-9]{2,8})?|\b[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?\s+\d+(?:(?::|\s)\d+(?:\s*[‐‑‒–—-]\s*(?:\d+:\d+|\d+))?)?/g;
const LEADING_WRAP_RE = /^[([{"'`]+/;
const TRAILING_WRAP_RE = /[)\]}",;.!?'`]+$/;
const WORD_CHAR_RE = /[A-Za-z0-9]/;
const URLISH_RE = /(?:https?:\/\/|www\.)/i;
const PROTECTED_INLINE_RE = /`[^`\n]*`|\[\[[^\]]+\]\]|\[[^\]]*\]\([^)]+\)|https?:\/\/[^\s<>"'`)\]]+/gi;

export interface ExportMarkdownOptions {
  readonly wikilinks?: boolean;
  readonly includeRules?: boolean;
  readonly includeFrontmatter?: boolean;
}

export interface ObsidianVaultFile {
  readonly path: string;
  readonly content: string;
}

export interface ObsidianVaultExport {
  readonly files: readonly ObsidianVaultFile[];
  readonly bookCount: number;
  readonly chainCount: number;
  readonly artifactCount: number;
}

function collectProtectedSpans(line: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  PROTECTED_INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PROTECTED_INLINE_RE.exec(line)) !== null) {
    spans.push([m.index, m.index + m[0].length]);
  }
  return spans;
}

function overlapsAny(start: number, end: number, spans: readonly [number, number][]): boolean {
  for (const [a, b] of spans) {
    if (start < b && end > a) return true;
  }
  return false;
}

function isStandalone(line: string, start: number, end: number): boolean {
  const before = start > 0 ? line[start - 1] ?? "" : "";
  const after = end < line.length ? line[end] ?? "" : "";
  return !WORD_CHAR_RE.test(before) && !WORD_CHAR_RE.test(after);
}

function isWithinUrlToken(line: string, start: number, end: number): boolean {
  let s = start;
  let e = end;
  while (s > 0 && !/\s/.test(line[s - 1] ?? "")) s -= 1;
  while (e < line.length && !/\s/.test(line[e] ?? "")) e += 1;
  return URLISH_RE.test(line.slice(s, e));
}

function linkifyLine(line: string): string {
  if (!/[A-Za-z]/.test(line) || !/\d/.test(line)) return line;

  const protectedSpans = collectProtectedSpans(line);
  const candidates = new Map<string, { start: number; end: number }>();

  const scan = (re: RegExp, captureGroup = 0) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const text = m[captureGroup];
      if (text) {
        const start = m.index;
        const end = start + text.length;
        candidates.set(`${start}:${end}`, { start, end });
      }
      if (m[0].length === 0) re.lastIndex += 1;
    }
  };
  scan(NUMBERED_REF_RE, 1);
  scan(GENERAL_REF_RE, 0);

  const ordered = Array.from(candidates.values()).sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );
  const replacements: Array<{ start: number; end: number; md: string }> = [];

  for (const cand of ordered) {
    let { start, end } = cand;
    while (start < end && LEADING_WRAP_RE.test(line[start] ?? "")) start += 1;
    while (end > start && TRAILING_WRAP_RE.test(line[end - 1] ?? "")) end -= 1;
    if (start >= end) continue;
    if (!isStandalone(line, start, end) || isWithinUrlToken(line, start, end)) continue;
    if (overlapsAny(start, end, protectedSpans)) continue;
    if (replacements.some((r) => start < r.end && end > r.start)) continue;

    const raw = line.slice(start, end);
    const parsed = findAnyPassage(raw);
    if (!parsed) continue;
    const href = `${ROUTE_BIBLE_BASE}/${encodeURIComponent(parsed.canonical.toLowerCase())}`;
    replacements.push({ start, end, md: `[${raw}](${href})` });
  }

  if (replacements.length === 0) return line;
  replacements.sort((a, b) => a.start - b.start);

  let out = "";
  let cursor = 0;
  for (const r of replacements) {
    if (r.start > cursor) out += line.slice(cursor, r.start);
    out += r.md;
    cursor = r.end;
  }
  if (cursor < line.length) out += line.slice(cursor);
  return out;
}

/**
 * Auto-links all Bible passage references in Markdown to canonical `https://route.bible/<ref>` URLs
 * using `grab-bcv` (matching route.bible's linkifier), while leaving frontmatter, ToC blocks,
 * code spans/fences, existing Markdown links, and Obsidian `[[wikilinks]]` untouched.
 */
export function linkifyMarkdownRefs(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = new Array(lines.length);
  let i = 0;

  // 1. Skip YAML frontmatter
  if (lines[0]?.trim() === "---") {
    out[0] = lines[0];
    i = 1;
    while (i < lines.length) {
      out[i] = lines[i];
      if (lines[i].trim() === "---") {
        i += 1;
        break;
      }
      i += 1;
    }
  }

  let inFence = false;
  let inDetailsToc = false;
  let inCalloutToc = false;
  let seenBodyHeading = false;

  for (; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      out[i] = line;
      continue;
    }
    if (inFence) {
      out[i] = line;
      continue;
    }

    if (inDetailsToc) {
      out[i] = line;
      if (trimmed.toLowerCase() === "</details>") inDetailsToc = false;
      continue;
    }
    if (inCalloutToc) {
      if (trimmed.startsWith(">")) {
        out[i] = line;
        continue;
      }
      inCalloutToc = false;
    }

    if (!seenBodyHeading) {
      const low = trimmed.toLowerCase();
      if (low.startsWith("<details")) {
        inDetailsToc = true;
        out[i] = line;
        continue;
      }
      if (trimmed.startsWith("> [!")) {
        inCalloutToc = true;
        out[i] = line;
        continue;
      }
    }

    if (trimmed.startsWith("## ") || trimmed.startsWith("### ")) {
      seenBodyHeading = true;
    }

    // Leave H1 document title, book-only H2s, and highlight/read metadata lines intact
    if (trimmed.startsWith("# ") && !trimmed.startsWith("##")) {
      out[i] = line;
      continue;
    }
    if (trimmed.startsWith("> — *Highlight:") || trimmed.startsWith("- ==Highlight==")) {
      out[i] = line;
      continue;
    }

    out[i] = linkifyLine(line);
  }

  return out.join("\n");
}

/**
 * Exports a `.leaf` study file to a single clean Markdown document with YAML frontmatter,
 * collapsible Table of Contents, `==highlight==` markup, and `grab-bcv` route.bible auto-links.
 */
export function exportToMarkdown(source: string, options: ExportMarkdownOptions = {}): string {
  const raw = callWasm("wasm_export_markdown", JSON.stringify({ source, options }));
  return linkifyMarkdownRefs(raw);
}

/**
 * Exports a `.leaf` study file to a multi-file Obsidian vault structure
 * (`Index.md`, `Books/<Book>.md`, `Chains/<Chain>.md`) with `[[wikilinks]]` and
 * `grab-bcv` auto-linked inline Bible references.
 */
export function exportToObsidianVault(
  source: string,
  options: ExportMarkdownOptions = {},
): ObsidianVaultExport {
  const raw = callWasm("wasm_export_obsidian", JSON.stringify({ source, options }));
  const vault = JSON.parse(raw) as ObsidianVaultExport;
  return {
    ...vault,
    files: vault.files.map((f) =>
      f.path.startsWith("Books/") ? { ...f, content: linkifyMarkdownRefs(f.content) } : f,
    ),
  };
}

/**
 * Exports a `.leaf` study file to a single self-contained, zero-dependency archival HTML5
 * document with clean book typography and `@media print` styling for saving as PDF or printing.
 */
export function exportToHtml(
  source: string,
  options: { readonly includeRules?: boolean } = {},
): string {
  return callWasm("wasm_export_html", JSON.stringify({ source, options }));
}

/**
 * Exports all direct `.leaf` artifacts to RFC 4180 CSV for spreadsheets, Airtable,
 * Notion, Anki, and round-trip re-import.
 */
export function exportToCsv(source: string): string {
  return callWasm("wasm_export_csv", source);
}

/**
 * Exports the parsed `.leaf` document IR as structured JSON (symmetric with `import --from json`).
 */
export function exportToJson(source: string): string {
  return callWasm("wasm_export_json", source);
}
