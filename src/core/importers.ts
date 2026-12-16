import { BOOKS, parseRef } from "./bible";
import {
  formatDocument,
  parseActor,
  parseDocument,
  type MarkStyle,
  type XrefRel,
} from "./parser";
import {
  combineDocumentsToSource,
  normalizeTag,
  tagFromFilename,
} from "./workspace";

export type ImportFormat =
  | "auto"
  | "leaf"
  | "route-bible"
  | "markdown"
  | "obsidian"
  | "csv"
  | "tsv"
  | "youversion"
  | "logos"
  | "tsk"
  | "json";

export interface ImportOptions {
  readonly format?: ImportFormat;
  readonly filename?: string;
  readonly by?: string;
  readonly title?: string;
  readonly defaultStyle?: MarkStyle;
  readonly defaultTr?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly minVotes?: number;
}

export interface ImportResult {
  readonly format: Exclude<ImportFormat, "auto">;
  readonly source: string;
  readonly importedMarks: number;
  readonly importedNotes: number;
  readonly importedXrefs: number;
  readonly importedReads: number;
  readonly skipped: number;
  readonly warnings: readonly string[];
}

interface RawEntry {
  ref: string;
  kind: "mark" | "note" | "xref" | "read";
  style?: MarkStyle;
  quote?: string | null;
  text?: string;
  to?: string;
  bidirectional?: boolean;
  rel?: XrefRel;
  date?: string | null;
  plan?: string | null;
  tr?: string | null;
  tags: string[];
  by?: string | null;
}

// ---------- Shared normalization helpers ----------

export function mapColorToStyle(raw: string | null | undefined, fallback: MarkStyle = "gold"): MarkStyle {
  if (!raw) return fallback;
  const s = raw.trim().toLowerCase();
  if (!s) return fallback;
  if (s === "gold" || s === "blue" || s === "green" || s === "pink" || s === "purple" || s === "orange" || s === "underline") {
    return s;
  }
  if (/(yellow|gold|amber|cream|ochre|lemon|ffe|ffd|f5c|eab|fef)/.test(s)) return "gold";
  if (/(blue|cyan|teal|aqua|sky|navy|indigo|3b8|256|60a|0ea|93c)/.test(s)) return "blue";
  if (/(green|emerald|lime|mint|sage|olive|22c|16a|4ad|86e|10b)/.test(s)) return "green";
  if (/(pink|red|rose|coral|magenta|crimson|ruby|f43|ec4|ef4|f87|fb7)/.test(s)) return "pink";
  if (/(purple|violet|lavender|plum|lilac|a85|933|8b5|c08)/.test(s)) return "purple";
  if (/(orange|peach|apricot|brown|tan|rust|f97|ea5|fb9)/.test(s)) return "orange";
  if (/(under|line|box|gray|grey|black|silver|strike)/.test(s)) return "underline";
  return fallback;
}

const MONTHS: Record<string, string> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

export function normalizeDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    const mo = Number(iso[2]);
    const dy = Number(iso[3]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }
  const slashYmd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(s);
  if (slashYmd) {
    const mo = slashYmd[2].padStart(2, "0");
    const dy = slashYmd[3].padStart(2, "0");
    return `${slashYmd[1]}-${mo}-${dy}`;
  }
  const slashMdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (slashMdy) {
    const mo = slashMdy[1].padStart(2, "0");
    const dy = slashMdy[2].padStart(2, "0");
    return `${slashMdy[3]}-${mo}-${dy}`;
  }
  const named = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (named) {
    const mo = MONTHS[named[1].toLowerCase()];
    if (mo) return `${named[3]}-${mo}-${named[2].padStart(2, "0")}`;
  }
  return null;
}

function normalizeTrCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, "").toUpperCase();
  if (cleaned.length >= 2 && cleaned.length <= 12 && /^[A-Z0-9]/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Normalizes cross-app Bible reference forms (including OpenBible `Jhn.1.1-Jhn.1.3`,
 * YouVersion `ROM.8.1+ROM.8.2` or `["ROM.8.1","ROM.8.2"]`, and human `Romans 8:1–2 (ESV)`)
 * into canonical Interleaf refs (`ROM.8.1-2`) plus optional extracted translation code.
 */
export function normalizeExternalRef(raw: string): { ref: string; tr: string | null } | null {
  let s = raw.trim();
  if (!s) return null;

  // Strip leading labels like "Bible:" or "Ref:"
  s = s.replace(/^(?:bible|ref|reference|passage|verse)\s*:\s*/i, "").trim();
  // Strip outer wikilinks [[...]] or markdown bold/headings
  s = s.replace(/^#+\s*/, "").replace(/^\[\[|\]\]$/g, "").replace(/^\*+|\*+$/g, "").trim();

  // Extract trailing translation code e.g. "Romans 8:1 (ESV)" or "Romans 8:1 ESV"
  let tr: string | null = null;
  const parenTr = /\s*\(([A-Z][A-Z0-9_-]{1,10})\)\s*$/.exec(s);
  if (parenTr) {
    tr = parenTr[1].toUpperCase();
    s = s.slice(0, parenTr.index).trim();
  } else {
    const tailTr = /\s+([A-Z]{2,6}\d?)$/.exec(s);
    if (tailTr && !parseRef(s)) {
      const candidate = s.slice(0, tailTr.index).trim();
      if (parseRef(candidate)) {
        tr = tailTr[1].toUpperCase();
        s = candidate;
      }
    }
  }

  // Handle YouVersion `+` contiguous refs like `ROM.8.1+ROM.8.2`
  if (s.includes("+")) {
    const parts = s.split("+").map((x) => parseRef(x.trim())).filter((x): x is NonNullable<typeof x> => x !== null);
    if (parts.length > 0) {
      const merged = collapseContiguousRefs(parts.map((p) => p.canonical));
      if (merged) return { ref: merged, tr };
    }
  }

  // Handle OpenBible / USFM repeated-book range: `Gen.1.1-Gen.1.3` or `Isa.52.13-Isa.53.12`
  const normDash = s.replace(/[–—]/g, "-");
  const dashIdx = normDash.indexOf("-");
  if (dashIdx > 0) {
    const leftRaw = normDash.slice(0, dashIdx).trim();
    const rightRaw = normDash.slice(dashIdx + 1).trim();
    const lp = parseRef(leftRaw);
    const rp = parseRef(rightRaw);
    if (lp && rp && lp.book === rp.book && lp.chapter && rp.chapter) {
      if (lp.chapter === rp.chapter && lp.verseStart && rp.verseStart) {
        const range =
          lp.verseStart === rp.verseStart
            ? `${lp.book}.${lp.chapter}.${lp.verseStart}`
            : `${lp.book}.${lp.chapter}.${lp.verseStart}-${rp.verseStart}`;
        const verified = parseRef(range);
        if (verified) return { ref: verified.canonical, tr };
      } else if (lp.verseStart && rp.verseStart) {
        const range = `${lp.book}.${lp.chapter}.${lp.verseStart}-${rp.chapter}.${rp.verseStart}`;
        const verified = parseRef(range);
        if (verified) return { ref: verified.canonical, tr };
      }
    }
  }

  const direct = parseRef(s);
  if (direct) return { ref: direct.canonical, tr };
  return null;
}

function collapseContiguousRefs(refs: readonly string[]): string | null {
  const parsed = refs.map((r) => parseRef(r)).filter((x): x is NonNullable<typeof x> => x !== null);
  if (parsed.length === 0) return null;
  if (parsed.length === 1) return parsed[0].canonical;
  const first = parsed[0];
  const last = parsed[parsed.length - 1];
  if (first.book === last.book && first.chapter && last.chapter && first.verseStart && last.verseStart) {
    const candidate =
      first.chapter === last.chapter
        ? `${first.book}.${first.chapter}.${first.verseStart}-${last.verseEnd ?? last.verseStart}`
        : `${first.book}.${first.chapter}.${first.verseStart}-${last.endChapter ?? last.chapter}.${last.verseEnd ?? last.verseStart}`;
    return parseRef(candidate)?.canonical ?? first.canonical;
  }
  return first.canonical;
}

function parseTagsList(raw: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") {
        const t = normalizeTag(item);
        if (t && !out.includes(t)) out.push(t);
      }
    }
  } else if (typeof raw === "string") {
    for (const seg of raw.split(/[,;\s]+/)) {
      const t = normalizeTag(seg);
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

function extractInlineTags(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)(#[A-Za-z][A-Za-z0-9_-]*)/g)) {
    const t = normalizeTag(m[1]);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

// ---------- Format detection ----------

export function detectImportFormat(content: string, filename?: string): Exclude<ImportFormat, "auto"> {
  const ext = (filename?.split(".").pop() ?? "").toLowerCase();
  const head = content.trimStart().slice(0, 2000);

  if (ext === "leaf") return "leaf";
  if (/^(?:title\s+"|v11n\s+(?:eng|org|lxx)|by\s+(?:human|source|ai|group):)/m.test(head) && /^@[A-Z1-3]{3}/m.test(content)) {
    return "leaf";
  }

  if (ext === "jsonl" || ext === "ndjson") {
    if (/"selah-vault"\s*:\s*2|"kind"\s*:\s*"(?:highlight|note\.block|passage|schedule|color|srs|library)\./.test(head)) {
      return "route-bible";
    }
  }
  if (/"selah-vault"\s*:\s*2/.test(head)) return "route-bible";
  if (head.startsWith("{") && /"kind"\s*:\s*"(?:highlight\.set|note\.block\.set|passage\.saved|schedule\.day\.set)"/.test(head)) {
    return "route-bible";
  }

  if (ext === "json" || head.startsWith("{") || head.startsWith("[")) {
    if (/"(?:highlights|blocks|passages)"/.test(head) && /"(?:seq|library|completedByPlan)"/.test(head)) {
      return "route-bible";
    }
    if (/"(?:human_reference|version_abbreviation|usfm|references)"/.test(head)) return "youversion";
    if (/"(?:anchor|notebook|highlightStyle)"/i.test(head)) return "logos";
    return "json";
  }

  if (ext === "tsv" || /^From Verse\tTo Verse/i.test(head)) {
    if (/^From Verse\tTo Verse/i.test(head)) return "tsk";
    return "csv";
  }

  if (ext === "csv") {
    const firstLine = head.split(/\r?\n/, 1)[0]?.toLowerCase() ?? "";
    if (firstLine.includes("anchor") && (firstLine.includes("notebook") || firstLine.includes("style"))) {
      return "logos";
    }
    return "csv";
  }

  // Plain text / Markdown heuristics
  if (/^[A-Za-z0-9 ]+\.\d+\.\d+\t[A-Za-z0-9 ]+\.\d+\.\d+/m.test(head)) return "tsk";
  if (/^(?:Bible|Anchor)\s*:/im.test(head) && /^(?:Highlight|Notebook|Created)\s*:/im.test(head)) {
    return "logos";
  }
  if (/^[^\n]+\s+(?:NIV|ESV|NLT|KJV|NKJV|NASB|CSB|BSB|AMP|MSG|WEB|NRSV)\s*\n["“]/m.test(head)) {
    return "youversion";
  }
  if (ext === "md" || ext === "markdown") return "markdown";
  return "markdown";
}

// ---------- RFC 4180 CSV / TSV parser ----------

function parseDelimitedRows(content: string, delimiter: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      continue;
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

// ---------- Individual format parsers ----------

function importCsvOrLogosTable(
  content: string,
  defaultStyle: MarkStyle,
  defaultTr: string | null,
  warnings: string[],
): { entries: RawEntry[]; skipped: number } {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  const delim: "," | "\t" = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows = parseDelimitedRows(content, delim);
  if (rows.length < 2) return { entries: [], skipped: 0 };

  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  const col = (...names: string[]): number => headers.findIndex((h) => names.includes(h));

  const cRef = col("ref", "reference", "anchor", "verse", "passage", "location", "scripture", "bible_reference");
  const cKind = col("kind", "type", "artifact", "category");
  const cNote = col("note", "notes", "content", "body", "comment", "text");
  const cQuote = col("quote", "highlight", "selected_text", "selection", "excerpt", "passage_text");
  const cStyle = col("style", "color", "highlight_color", "highlight_style", "marker");
  const cTags = col("tags", "tag", "labels", "label", "notebook", "folder", "topic");
  const cDate = col("date", "created", "created_at", "updated", "updated_at", "highlighted_at", "timestamp");
  const cTr = col("tr", "translation", "version", "bible_version");
  const cPlan = col("plan", "reading_plan");
  const cXref = col("xref", "xrefs", "cross_reference", "cross_references", "to", "target");
  const cRel = col("rel", "relation", "relationship");
  const cBy = col("by", "author", "source");

  if (cRef === -1) {
    warnings.push("CSV/TSV missing a recognized reference column (expected Reference, Ref, Anchor, Verse, or Passage).");
    return { entries: [], skipped: rows.length - 1 };
  }

  const entries: RawEntry[] = [];
  let skipped = 0;

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const rawRef = cells[cRef]?.trim() ?? "";
    const norm = normalizeExternalRef(rawRef);
    if (!norm) {
      skipped++;
      warnings.push(`Row ${r + 1}: skipped unrecognized Bible reference '${rawRef}'.`);
      continue;
    }

    const kindRaw = (cKind >= 0 ? cells[cKind] : "")?.trim().toLowerCase() ?? "";
    const noteText = (cNote >= 0 ? cells[cNote] : "")?.trim() ?? "";
    const quoteText = (cQuote >= 0 ? cells[cQuote] : "")?.trim() ?? "";
    const styleRaw = (cStyle >= 0 ? cells[cStyle] : "")?.trim() ?? "";
    const tags = parseTagsList(cTags >= 0 ? cells[cTags] : "");
    const date = normalizeDate(cDate >= 0 ? cells[cDate] : null);
    const tr = normalizeTrCode(cTr >= 0 ? cells[cTr] : null) ?? norm.tr ?? defaultTr;
    const plan = (cPlan >= 0 ? cells[cPlan] : "")?.trim() || null;
    const xrefRaw = (cXref >= 0 ? cells[cXref] : "")?.trim() ?? "";
    const relRaw = (cRel >= 0 ? cells[cRel] : "")?.trim().toLowerCase() as XrefRel | "";
    const rel: XrefRel =
      relRaw && ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"].includes(relRaw)
        ? relRaw
        : "see";
    const byRaw = (cBy >= 0 ? cells[cBy] : "")?.trim() ?? "";
    const by = byRaw && parseActor(byRaw) ? byRaw : null;

    if (kindRaw === "read" || (!noteText && !quoteText && !styleRaw && !xrefRaw && plan)) {
      if (date) {
        entries.push({ ref: norm.ref, kind: "read", date, plan, tr, tags: [], by });
      } else {
        skipped++;
      }
      continue;
    }

    let emittedAny = false;
    if (xrefRaw) {
      for (const target of xrefRaw.split(/[;,]+/)) {
        const tn = normalizeExternalRef(target);
        if (tn) {
          entries.push({ ref: norm.ref, kind: "xref", to: tn.ref, rel, date, tags: [], by });
          emittedAny = true;
        }
      }
    }
    if (quoteText || styleRaw || kindRaw === "highlight" || kindRaw === "mark") {
      entries.push({
        ref: norm.ref,
        kind: "mark",
        style: mapColorToStyle(styleRaw, defaultStyle),
        quote: quoteText || null,
        tr,
        date,
        tags,
        by,
      });
      emittedAny = true;
    }
    if (noteText) {
      entries.push({
        ref: norm.ref,
        kind: "note",
        text: noteText,
        date,
        tags: [...tags, ...extractInlineTags(noteText)],
        by,
      });
      emittedAny = true;
    }
    if (!emittedAny) {
      entries.push({ ref: norm.ref, kind: "mark", style: defaultStyle, quote: null, tr, date, tags, by });
    }
  }

  return { entries, skipped };
}

function importTsk(
  content: string,
  minVotes: number,
  warnings: string[],
): { entries: RawEntry[]; skipped: number } {
  const entries: RawEntry[] = [];
  let skipped = 0;

  for (const [idx, rawLine] of content.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || /^from\s+verse\b/i.test(line)) continue;

    // Supports both OpenBible TSV (`Gen.1.1\tJhn.1.1-Jhn.1.3\t123`) and `ROM.8.1 -> ISA.53.5, JHN.3.18`
    if (line.includes("\t")) {
      const parts = line.split("\t");
      if (parts.length < 2) {
        skipped++;
        continue;
      }
      if (parts.length >= 3) {
        const votes = Number(parts[2].trim());
        if (!Number.isNaN(votes) && votes < minVotes) {
          skipped++;
          continue;
        }
      }
      const from = normalizeExternalRef(parts[0]);
      const to = normalizeExternalRef(parts[1]);
      if (!from || !to) {
        skipped++;
        warnings.push(`Line ${idx + 1}: skipped TSK pair '${parts[0]} -> ${parts[1]}'.`);
        continue;
      }
      entries.push({ ref: from.ref, kind: "xref", to: to.ref, rel: "see", tags: [] });
    } else if (line.includes("->") || line.includes("<->")) {
      const bidir = line.includes("<->");
      const [lhs, rhs] = line.split(bidir ? "<->" : "->");
      const from = normalizeExternalRef(lhs ?? "");
      if (!from || !rhs) {
        skipped++;
        continue;
      }
      for (const t of rhs.split(",")) {
        const to = normalizeExternalRef(t);
        if (to) {
          entries.push({ ref: from.ref, kind: "xref", to: to.ref, bidirectional: bidir, rel: "see", tags: [] });
        } else {
          skipped++;
        }
      }
    }
  }

  return { entries, skipped };
}

function importYouVersionJson(
  data: unknown,
  defaultStyle: MarkStyle,
  defaultTr: string | null,
  warnings: string[],
): { entries: RawEntry[]; skipped: number } {
  const entries: RawEntry[] = [];
  let skipped = 0;

  const collectArray = (arr: unknown[], fallbackKind: "mark" | "note" | "auto") => {
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const refCandidates: string[] = [];
      if (typeof obj.human_reference === "string") refCandidates.push(obj.human_reference);
      if (typeof obj.usfm === "string") refCandidates.push(obj.usfm);
      if (typeof obj.ref === "string") refCandidates.push(obj.ref);
      if (typeof obj.reference === "string") refCandidates.push(obj.reference);
      if (Array.isArray(obj.references)) {
        const usfms = obj.references
          .map((r) => (typeof r === "string" ? r : (r as Record<string, unknown>)?.usfm ?? (r as Record<string, unknown>)?.human))
          .filter((x): x is string => typeof x === "string");
        const collapsed = collapseContiguousRefs(usfms);
        if (collapsed) refCandidates.unshift(collapsed);
      }

      let resolvedRef: { ref: string; tr: string | null } | null = null;
      for (const c of refCandidates) {
        resolvedRef = normalizeExternalRef(c);
        if (resolvedRef) break;
      }
      if (!resolvedRef) {
        skipped++;
        continue;
      }

      const date = normalizeDate(
        (obj.created_dt ?? obj.updated_dt ?? obj.created_at ?? obj.date) as string | undefined,
      );
      const tr =
        normalizeTrCode((obj.version_abbreviation ?? obj.translation ?? obj.tr ?? obj.version) as string | undefined) ??
        resolvedRef.tr ??
        defaultTr;
      const tags = parseTagsList(obj.tags ?? obj.labels);
      const color = (obj.color ?? obj.style ?? obj.highlight_color) as string | undefined;
      const quote = ((obj.quote ?? obj.verse_text ?? obj.selected_text ?? obj.highlight) as string | undefined)?.trim() || null;
      const noteText = ((obj.note ?? obj.content ?? obj.body ?? obj.text) as string | undefined)?.trim() || "";

      if (fallbackKind === "mark" || color || quote) {
        entries.push({
          ref: resolvedRef.ref,
          kind: "mark",
          style: mapColorToStyle(color, defaultStyle),
          quote,
          tr,
          date,
          tags,
        });
      }
      if (noteText && (fallbackKind === "note" || (!quote && !color) || obj.note || obj.content)) {
        entries.push({
          ref: resolvedRef.ref,
          kind: "note",
          text: noteText,
          date,
          tags: [...tags, ...extractInlineTags(noteText)],
        });
      }
    }
  };

  if (Array.isArray(data)) {
    collectArray(data, "auto");
  } else if (data && typeof data === "object") {
    const root = data as Record<string, unknown>;
    if (Array.isArray(root.highlights)) collectArray(root.highlights, "mark");
    if (Array.isArray(root.notes)) collectArray(root.notes, "note");
    if (Array.isArray(root.bookmarks)) collectArray(root.bookmarks, "mark");
    if (Array.isArray(root.items)) collectArray(root.items, "auto");
    if (Array.isArray(root.results)) {
      // Readwise JSON shape: { results: [{ title, highlights: [...] }] }
      for (const book of root.results) {
        if (book && typeof book === "object" && Array.isArray((book as Record<string, unknown>).highlights)) {
          collectArray((book as Record<string, unknown>).highlights as unknown[], "auto");
        }
      }
    }
  } else {
    warnings.push("Unrecognized JSON root value.");
  }

  return { entries, skipped };
}

function importGenericJson(
  content: string,
  defaultStyle: MarkStyle,
  defaultTr: string | null,
  warnings: string[],
): { entries: RawEntry[]; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (e) {
    warnings.push(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    return { entries: [], skipped: 1 };
  }

  // Handle Interleaf ParsedDocument IR JSON directly if present
  if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).artifacts)) {
    const entries: RawEntry[] = [];
    let skipped = 0;
    for (const a of (data as Record<string, unknown>).artifacts as Record<string, unknown>[]) {
      const kind = String(a.kind ?? "");
      const blameBy = typeof (a.blame as Record<string, unknown> | undefined)?.by === "string"
        ? ((a.blame as Record<string, unknown>).by as string)
        : null;
      const blameDate = normalizeDate((a.blame as Record<string, unknown> | undefined)?.date as string | undefined);
      if (kind === "mark" && typeof a.ref === "string") {
        entries.push({
          ref: a.ref,
          kind: "mark",
          style: mapColorToStyle(String(a.style ?? ""), defaultStyle),
          quote: typeof a.quote === "string" ? a.quote : null,
          tr: normalizeTrCode(a.tr as string | undefined) ?? defaultTr,
          date: blameDate,
          tags: parseTagsList(a.tags),
          by: blameBy,
        });
      } else if (kind === "note" && typeof a.ref === "string" && typeof a.text === "string") {
        entries.push({
          ref: a.ref,
          kind: "note",
          text: a.text,
          date: blameDate,
          tags: parseTagsList(a.tags),
          by: blameBy,
        });
      } else if (kind === "xref" && typeof a.from === "string" && typeof a.to === "string") {
        entries.push({
          ref: a.from,
          kind: "xref",
          to: a.to,
          bidirectional: Boolean(a.bidirectional),
          rel: (a.rel as XrefRel) ?? "see",
          date: blameDate,
          tags: [],
          by: blameBy,
        });
      } else if (kind === "read" && typeof a.ref === "string" && typeof a.date === "string") {
        entries.push({
          ref: a.ref,
          kind: "read",
          date: a.date,
          plan: typeof a.plan === "string" ? a.plan : null,
          tr: normalizeTrCode(a.tr as string | undefined) ?? defaultTr,
          tags: [],
          by: blameBy,
        });
      } else {
        skipped++;
      }
    }
    return { entries, skipped };
  }

  return importYouVersionJson(data, defaultStyle, defaultTr, warnings);
}

/**
 * Parses Markdown / Obsidian notes, YouVersion plain-text shares, and Logos text exports.
 * Anchors notes, blockquotes (as highlights), and inline `#tags` under headings or leading Bible refs.
 */
function importMarkdownOrText(
  content: string,
  defaultStyle: MarkStyle,
  defaultTr: string | null,
  warnings: string[],
): { entries: RawEntry[]; skipped: number } {
  const lines = content.split(/\r?\n/);
  const entries: RawEntry[] = [];
  let skipped = 0;

  let docTags: string[] = [];
  let docDate: string | null = null;
  let startIdx = 0;

  // Parse optional YAML frontmatter (`--- ... ---`)
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === "---") {
        startIdx = i + 1;
        break;
      }
      const tagM = /^tags?\s*:\s*(.+)$/i.exec(t);
      if (tagM) {
        docTags.push(...parseTagsList(tagM[1].replace(/^\[|\]$/g, "")));
      }
      const dateM = /^(?:date|created)\s*:\s*(.+)$/i.exec(t);
      if (dateM) {
        docDate = normalizeDate(dateM[1]) ?? docDate;
      }
    }
  }

  let currentRef: string | null = null;
  let currentTr: string | null = defaultTr;
  let currentDate: string | null = docDate;
  let currentStyle: MarkStyle | null = null;
  let currentTags: string[] = [...docTags];
  let noteBuf: string[] = [];

  const flushNote = () => {
    const trimmedLines = noteBuf.map((l) => l.trimEnd());
    while (trimmedLines.length > 0 && !trimmedLines[0].trim()) trimmedLines.shift();
    while (trimmedLines.length > 0 && !trimmedLines[trimmedLines.length - 1].trim()) trimmedLines.pop();
    if (currentRef && trimmedLines.length > 0) {
      const text = trimmedLines.join("\n");
      const tags = [...currentTags, ...extractInlineTags(text)];
      entries.push({
        ref: currentRef,
        kind: "note",
        text,
        date: currentDate,
        tags,
      });
    } else if (currentRef && currentStyle) {
      entries.push({
        ref: currentRef,
        kind: "mark",
        style: currentStyle,
        quote: null,
        tr: currentTr,
        date: currentDate,
        tags: currentTags,
      });
    }
    noteBuf = [];
    currentStyle = null;
  };

  // Build fast book-name prefix check for plain reference lines (e.g., `Romans 8:1 ESV`)
  const bookStarts = new Set<string>();
  for (const b of BOOKS) {
    bookStarts.add(b.code.toLowerCase());
    bookStarts.add(b.name.toLowerCase().split(" ")[0]);
    for (const a of b.aliases) bookStarts.add(a.split(" ")[0]);
  }

  const tryExtractRefLine = (raw: string): { ref: string; tr: string | null; rest: string } | null => {
    const t = raw.trim();
    if (!t) return null;

    // 1. Markdown heading (`## Romans 8:1-2`, `### [[ROM.8.1]] — Union in Christ`)
    const headingM = /^#{1,6}\s+(.+)$/.exec(t);
    if (headingM) {
      const h = headingM[1].trim();
      const splitM = /^(.+?)\s+[—–-]\s+(.+)$/.exec(h);
      if (splitM) {
        const left = normalizeExternalRef(splitM[1]);
        if (left) return { ref: left.ref, tr: left.tr, rest: splitM[2].trim() };
      }
      const direct = normalizeExternalRef(h);
      if (direct) return { ref: direct.ref, tr: direct.tr, rest: "" };
      return null;
    }

    // 2. Explicit Logos / YouVersion label (`Bible: Romans 8:1-2`, `Anchor: ROM.8.1`)
    const labelM = /^(?:Bible|Anchor|Reference|Passage)\s*:\s*(.+)$/i.exec(t);
    if (labelM) {
      const n = normalizeExternalRef(labelM[1]);
      if (n) return { ref: n.ref, tr: n.tr, rest: "" };
    }

    // 3. Standalone reference line (`Romans 8:1 ESV`, `Ps 23:1-3`, `ROM.8.1-2`)
    const firstWord = t.replace(/^\[\[|\]\]$/g, "").split(/[\s.:]/)[0]?.toLowerCase() ?? "";
    if (bookStarts.has(firstWord) || /^[1-3]$/.test(firstWord)) {
      const direct = normalizeExternalRef(t);
      if (direct) return { ref: direct.ref, tr: direct.tr, rest: "" };
      // Inline `Romans 8:1 — note text` or `ROM.8.1: note text`
      const sepM = /^([1-3]?\s*[A-Za-z.]+\s*\d+(?:[:.]\d+(?:\s*[-–]\s*(?:\d+[:.])?\d+)?)?(?:\s+[A-Z]{2,6})?)\s*(?:—|–|:|-)\s+(.+)$/.exec(t);
      if (sepM) {
        const n = normalizeExternalRef(sepM[1]);
        if (n) return { ref: n.ref, tr: n.tr, rest: sepM[2].trim() };
      }
    }

    return null;
  };

  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushNote();
      continue;
    }

    const refHit = tryExtractRefLine(trimmed);
    if (refHit) {
      flushNote();
      currentRef = refHit.ref;
      currentTr = refHit.tr ?? defaultTr;
      currentDate = docDate;
      currentTags = [...docTags];
      if (refHit.rest) noteBuf.push(refHit.rest);
      continue;
    }

    if (!currentRef) {
      if (trimmed && !trimmed.startsWith("#")) skipped++;
      continue;
    }

    // Logos / YouVersion structured metadata lines inside a passage block
    const hlM = /^(?:Highlight|Color|Style)\s*:\s*(.+)$/i.exec(trimmed);
    if (hlM) {
      currentStyle = mapColorToStyle(hlM[1], defaultStyle);
      continue;
    }
    const dtM = /^(?:Date|Created|Updated)\s*:\s*(.+)$/i.exec(trimmed);
    if (dtM) {
      currentDate = normalizeDate(dtM[1]) ?? currentDate;
      continue;
    }
    const tgM = /^(?:Tags?|Labels?|Notebook)\s*:\s*(.+)$/i.exec(trimmed);
    if (tgM) {
      currentTags.push(...parseTagsList(tgM[1]));
      continue;
    }
    const xrefM = /^(?:Xref|Cross-?Ref(?:erences?)?|See)\s*:\s*(.+)$/i.exec(trimmed);
    if (xrefM) {
      for (const seg of xrefM[1].split(/[,;]+/)) {
        const tn = normalizeExternalRef(seg);
        if (tn) {
          entries.push({ ref: currentRef, kind: "xref", to: tn.ref, rel: "see", date: currentDate, tags: [] });
        }
      }
      continue;
    }

    // Quoted passage highlight (`> "no condemnation"` or `"There is therefore now..."`)
    const bqM = /^>\s*(.+)$/.exec(trimmed);
    if (bqM) {
      const q = bqM[1].trim().replace(/^["“]|["”]$/g, "").trim();
      if (q) {
        entries.push({
          ref: currentRef,
          kind: "mark",
          style: currentStyle ?? defaultStyle,
          quote: q,
          tr: currentTr,
          date: currentDate,
          tags: [...currentTags],
        });
        currentStyle = null;
      }
      continue;
    }
    const quoteLineM = /^["“]([^"”]{4,160})["”]$/.exec(trimmed);
    if (quoteLineM && noteBuf.length === 0) {
      entries.push({
        ref: currentRef,
        kind: "mark",
        style: currentStyle ?? defaultStyle,
        quote: quoteLineM[1].trim(),
        tr: currentTr,
        date: currentDate,
        tags: [...currentTags],
      });
      currentStyle = null;
      continue;
    }

    const notePrefixM = /^Note\s*:\s*(.+)$/i.exec(trimmed);
    if (notePrefixM) {
      noteBuf.push(notePrefixM[1].trim());
      continue;
    }

    if (trimmed || noteBuf.length > 0) {
      noteBuf.push(trimmed);
    }
  }

  flushNote();

  if (entries.length === 0 && content.trim()) {
    warnings.push("No Bible reference headings or passage anchors found in text/Markdown input.");
  }

  return { entries, skipped };
}

// ---------- Main entry point ----------

function isoDateFromMs(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

function addDaysIso(startIso: string, deltaDays: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Imports a `route.bible` / Selah Vault v2 export:
 * - Streamed `.jsonl` / `.ndjson` backups (`GET /v2/export`, `route-bible-account-*.jsonl`, `route-bible-vault-*.jsonl`)
 *   replayed with deterministic `(ts, id)` LWW convergence per `selah-vault/SPEC.md`
 * - Materialized `/v2/bootstrap` JSON snapshots
 */
function importRouteBible(
  content: string,
  defaultStyle: MarkStyle,
  defaultTr: string | null,
  warnings: string[],
): { entries: RawEntry[]; skipped: number; detectedTitle?: string } {
  const trimmed = content.trim();
  if (!trimmed) return { entries: [], skipped: 0 };

  interface VaultEventLike {
    id: string;
    ts: number;
    kind: string;
    ref?: string | null;
    tags?: readonly string[];
    data?: Record<string, unknown>;
  }

  let detectedTitle: string | undefined;
  const events: VaultEventLike[] = [];
  let bootstrapObj: Record<string, unknown> | null = null;
  let skipped = 0;

  // Try single JSON document first (e.g. `/v2/bootstrap`), otherwise parse line-by-line NDJSON (`.jsonl`)
  const rawLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length === 1 && trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.kind === "string") {
        events.push({
          id: String(parsed.id ?? "ev_0"),
          ts: Number(parsed.ts ?? 0),
          kind: parsed.kind,
          ref: typeof parsed.ref === "string" ? parsed.ref : null,
          tags: Array.isArray(parsed.tags) ? (parsed.tags as string[]) : [],
          data: (parsed.data && typeof parsed.data === "object" ? parsed.data : {}) as Record<string, unknown>,
        });
      } else {
        bootstrapObj = parsed;
      }
    } catch (e) {
      warnings.push(`Invalid route.bible JSON: ${e instanceof Error ? e.message : String(e)}`);
      return { entries: [], skipped: 1 };
    }
  } else {
    // Check if multi-line pretty-printed single JSON object (bootstrap)
    let parsedWhole: Record<string, unknown> | null = null;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>;
        if (obj && typeof obj === "object" && !Array.isArray(obj) && ("highlights" in obj || "blocks" in obj || "passages" in obj)) {
          parsedWhole = obj;
        }
      } catch {
        // Expected for multi-line NDJSON `.jsonl`
      }
    }

    if (parsedWhole) {
      bootstrapObj = parsedWhole;
    } else {
      for (let i = 0; i < rawLines.length; i++) {
        try {
          const obj = JSON.parse(rawLines[i]) as Record<string, unknown>;
          if (!obj || typeof obj !== "object") continue;
          if ("selah-vault" in obj) {
            if (typeof obj.name === "string" && obj.name.trim()) {
              detectedTitle = obj.name.trim();
            }
            continue;
          }
          if (typeof obj.kind === "string") {
            events.push({
              id: String(obj.id ?? `ev_${i}`),
              ts: Number(obj.ts ?? 0),
              kind: obj.kind,
              ref: typeof obj.ref === "string" ? obj.ref : null,
              tags: Array.isArray(obj.tags) ? (obj.tags as string[]) : [],
              data: (obj.data && typeof obj.data === "object" ? obj.data : {}) as Record<string, unknown>,
            });
          }
        } catch {
          skipped++;
          warnings.push(`Line ${i + 1}: skipped malformed JSONL line.`);
        }
      }
    }
  }

  // State maps populated either by `(ts, id)` replay or `/v2/bootstrap` snapshot
  const colors = new Map<string, { name: string; hex?: string | null }>();
  const highlights = new Map<string, { ref: string; color: string; quote: string | null; date: string | null; tags: string[] }>();
  const savedPassages = new Map<string, { ref: string; date: string | null }>();
  interface BlockState {
    id: string;
    outlineId: string;
    parentId: string | null;
    rank: string;
    text: string;
    bullet: boolean;
    date: string | null;
    tags: string[];
  }
  const blocks = new Map<string, BlockState>();
  interface PlanState {
    id: string;
    name: string;
    readings: Array<{ day?: number; date?: string; reading: string }>;
  }
  const plans = new Map<string, PlanState>();
  const completedDays = new Map<string, Map<string, boolean>>(); // planId -> date -> done
  let scheduleStartDate: string | null = null;

  const filterUserTags = (rawTags: readonly string[] | undefined): string[] => {
    const out: string[] = [];
    for (const t of rawTags ?? []) {
      if (typeof t !== "string") continue;
      if (/^(?:book|card|plan):/i.test(t)) continue;
      const n = normalizeTag(t);
      if (n && !out.includes(n)) out.push(n);
    }
    return out;
  };

  if (bootstrapObj) {
    const lib = bootstrapObj.library as Record<string, unknown> | undefined;
    if (typeof lib?.name === "string" && lib.name.trim()) detectedTitle = lib.name.trim();

    if (Array.isArray(bootstrapObj.colors)) {
      for (const c of bootstrapObj.colors as Record<string, unknown>[]) {
        if (typeof c.id === "string") {
          colors.set(c.id, { name: String(c.name ?? c.id), hex: typeof c.hex === "string" ? c.hex : null });
        }
      }
    }
    if (Array.isArray(bootstrapObj.highlights)) {
      for (const h of bootstrapObj.highlights as Record<string, unknown>[]) {
        const norm = typeof h.ref === "string" ? normalizeExternalRef(h.ref) : null;
        if (!norm) {
          skipped++;
          continue;
        }
        highlights.set(norm.ref, {
          ref: norm.ref,
          color: String(h.color ?? ""),
          quote: typeof h.quote === "string" && h.quote.trim() ? h.quote.trim() : null,
          date: isoDateFromMs(Number(h.updatedTs ?? h.createdTs ?? 0)),
          tags: [],
        });
      }
    }
    if (Array.isArray(bootstrapObj.passages)) {
      for (const p of bootstrapObj.passages as Record<string, unknown>[]) {
        const refStr = typeof p === "string" ? p : typeof p?.ref === "string" ? p.ref : "";
        const norm = normalizeExternalRef(refStr);
        if (norm) {
          savedPassages.set(norm.ref, {
            ref: norm.ref,
            date: typeof p === "object" && p ? isoDateFromMs(Number(p.createdTs ?? p.updatedTs ?? 0)) : null,
          });
        }
      }
    }
    if (Array.isArray(bootstrapObj.blocks)) {
      for (const b of bootstrapObj.blocks as Record<string, unknown>[]) {
        const id = typeof b.id === "string" ? b.id : "";
        const outlineRaw = typeof b.outlineId === "string" ? b.outlineId : typeof b.ref === "string" ? b.ref : "";
        const norm = normalizeExternalRef(outlineRaw);
        const text = typeof b.text === "string" ? b.text.trim() : "";
        if (!id || !norm || !text) continue;
        const apps = b.apps as Record<string, unknown> | undefined;
        blocks.set(id, {
          id,
          outlineId: norm.ref,
          parentId: typeof b.parentId === "string" ? b.parentId : null,
          rank: typeof b.rank === "string" ? b.rank : "",
          text,
          bullet: apps?.bullet !== false,
          date: isoDateFromMs(Number(b.updatedTs ?? b.createdTs ?? 0)),
          tags: extractInlineTags(text),
        });
      }
    }
    const sched = bootstrapObj.schedules as Record<string, unknown> | undefined;
    if (sched && typeof sched === "object") {
      const prefs = sched.prefs as Record<string, unknown> | undefined;
      if (typeof prefs?.startDate === "string") scheduleStartDate = normalizeDate(prefs.startDate);
      if (Array.isArray(sched.plans)) {
        for (const pl of sched.plans as Record<string, unknown>[]) {
          if (typeof pl.id === "string" && Array.isArray(pl.readings)) {
            plans.set(pl.id, {
              id: pl.id,
              name: typeof pl.name === "string" && pl.name.trim() ? pl.name.trim() : pl.id,
              readings: pl.readings as Array<{ day?: number; date?: string; reading: string }>,
            });
          }
        }
      }
      if (sched.completedByPlan && typeof sched.completedByPlan === "object") {
        for (const [planId, dates] of Object.entries(sched.completedByPlan as Record<string, unknown>)) {
          const map = new Map<string, boolean>();
          if (Array.isArray(dates)) {
            for (const d of dates) {
              const nd = normalizeDate(typeof d === "string" ? d : null);
              if (nd) map.set(nd, true);
            }
          }
          completedDays.set(planId, map);
        }
      }
    }
  } else {
    // Deterministic `(ts, id)` replay order per Selah Vault v2 SPEC.md §3.3
    events.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    for (const ev of events) {
      const d = ev.data ?? {};
      const evDate = isoDateFromMs(ev.ts);
      switch (ev.kind) {
        case "library.renamed": {
          if (typeof d.name === "string" && d.name.trim()) detectedTitle = d.name.trim();
          break;
        }
        case "color.set": {
          if (typeof d.id === "string") {
            colors.set(d.id, { name: String(d.name ?? d.id), hex: typeof d.hex === "string" ? d.hex : null });
          }
          break;
        }
        case "color.removed": {
          if (typeof d.id === "string") colors.delete(d.id);
          break;
        }
        case "highlight.set": {
          const norm = ev.ref ? normalizeExternalRef(ev.ref) : null;
          if (!norm) {
            skipped++;
            break;
          }
          highlights.set(norm.ref, {
            ref: norm.ref,
            color: String(d.color ?? ""),
            quote: typeof d.quote === "string" && d.quote.trim() ? d.quote.trim() : null,
            date: evDate,
            tags: filterUserTags(ev.tags),
          });
          break;
        }
        case "highlight.removed": {
          const norm = ev.ref ? normalizeExternalRef(ev.ref) : null;
          if (norm) highlights.delete(norm.ref);
          break;
        }
        case "passage.saved": {
          const norm = ev.ref ? normalizeExternalRef(ev.ref) : null;
          if (norm) savedPassages.set(norm.ref, { ref: norm.ref, date: evDate });
          break;
        }
        case "passage.removed": {
          const norm = ev.ref ? normalizeExternalRef(ev.ref) : null;
          if (norm) savedPassages.delete(norm.ref);
          break;
        }
        case "note.block.set": {
          const id = typeof d.id === "string" ? d.id : "";
          const outlineRaw = typeof d.outlineId === "string" ? d.outlineId : ev.ref ?? "";
          const norm = normalizeExternalRef(outlineRaw);
          const text = typeof d.text === "string" ? d.text.trim() : "";
          if (!id || !norm) {
            skipped++;
            break;
          }
          if (!text) {
            blocks.delete(id);
            break;
          }
          const apps = d.apps as Record<string, unknown> | undefined;
          blocks.set(id, {
            id,
            outlineId: norm.ref,
            parentId: typeof d.parentId === "string" ? d.parentId : null,
            rank: typeof d.rank === "string" ? d.rank : "",
            text,
            bullet: apps?.bullet !== false,
            date: evDate,
            tags: [...filterUserTags(ev.tags), ...extractInlineTags(text)],
          });
          break;
        }
        case "note.block.deleted": {
          if (typeof d.id === "string") blocks.delete(d.id);
          break;
        }
        case "schedule.plan.set": {
          if (typeof d.id === "string" && Array.isArray(d.readings)) {
            plans.set(d.id, {
              id: d.id,
              name: typeof d.name === "string" && d.name.trim() ? d.name.trim() : d.id,
              readings: d.readings as Array<{ day?: number; date?: string; reading: string }>,
            });
          }
          break;
        }
        case "schedule.plan.removed": {
          if (typeof d.id === "string") plans.delete(d.id);
          break;
        }
        case "schedule.prefs.set": {
          if (typeof d.startDate === "string") {
            scheduleStartDate = normalizeDate(d.startDate) ?? scheduleStartDate;
          }
          break;
        }
        case "schedule.day.set": {
          const planId = typeof d.planId === "string" ? d.planId : "";
          const dt = normalizeDate(typeof d.date === "string" ? d.date : null);
          if (planId && dt) {
            let map = completedDays.get(planId);
            if (!map) {
              map = new Map();
              completedDays.set(planId, map);
            }
            if (d.done === true) map.set(dt, true);
            else map.delete(dt);
          }
          break;
        }
        case "schedule.progress.cleared": {
          if (typeof d.planId === "string") completedDays.delete(d.planId);
          break;
        }
        default:
          // Forward-compatible: ignore srs.* and future additive event kinds cleanly
          break;
      }
    }
  }

  const entries: RawEntry[] = [];

  // 1. Resolve highlight colors (custom `c-*` -> color name/hex) & merge contiguous single-verse runs
  const resolveStyle = (rawColor: string): MarkStyle => {
    const custom = colors.get(rawColor);
    if (custom) {
      return mapColorToStyle(custom.name, mapColorToStyle(custom.hex, defaultStyle));
    }
    return mapColorToStyle(rawColor, defaultStyle);
  };

  interface SingleVerseHl {
    book: string;
    chapter: number;
    verse: number;
    style: MarkStyle;
    date: string | null;
    tags: string[];
  }
  const singleVerseHls: SingleVerseHl[] = [];
  const highlightedRefs = new Set<string>();

  for (const h of highlights.values()) {
    highlightedRefs.add(h.ref);
    const style = resolveStyle(h.color);
    const p = parseRef(h.ref);
    if (
      !h.quote &&
      p &&
      p.chapter !== null &&
      p.verseStart !== null &&
      (p.verseEnd === null || p.verseEnd === p.verseStart) &&
      (p.endChapter === null || p.endChapter === p.chapter)
    ) {
      singleVerseHls.push({
        book: p.book,
        chapter: p.chapter,
        verse: p.verseStart,
        style,
        date: h.date,
        tags: h.tags,
      });
    } else {
      entries.push({
        ref: h.ref,
        kind: "mark",
        style,
        quote: h.quote,
        tr: defaultTr,
        date: h.date,
        tags: h.tags,
      });
    }
  }

  // Group contiguous single-verse highlights with matching (book, chapter, style, tags) into ranges like JHN.3.16-18
  singleVerseHls.sort((a, b) =>
    a.book !== b.book
      ? a.book.localeCompare(b.book)
      : a.chapter !== b.chapter
        ? a.chapter - b.chapter
        : a.verse - b.verse,
  );
  let i = 0;
  while (i < singleVerseHls.length) {
    const first = singleVerseHls[i];
    let last = first;
    let latestDate = first.date;
    const tagSig = first.tags.join(",");
    while (
      i + 1 < singleVerseHls.length &&
      singleVerseHls[i + 1].book === first.book &&
      singleVerseHls[i + 1].chapter === first.chapter &&
      singleVerseHls[i + 1].verse === last.verse + 1 &&
      singleVerseHls[i + 1].style === first.style &&
      singleVerseHls[i + 1].tags.join(",") === tagSig
    ) {
      i++;
      last = singleVerseHls[i];
      if (last.date && (!latestDate || last.date > latestDate)) latestDate = last.date;
    }
    const ref =
      first.verse === last.verse
        ? `${first.book}.${first.chapter}.${first.verse}`
        : `${first.book}.${first.chapter}.${first.verse}-${last.verse}`;
    entries.push({
      ref,
      kind: "mark",
      style: first.style,
      quote: null,
      tr: defaultTr,
      date: latestDate,
      tags: first.tags,
    });
    i++;
  }

  // 2. Saved passages not already highlighted -> `mark underline #saved`
  for (const sp of savedPassages.values()) {
    if (!highlightedRefs.has(sp.ref)) {
      entries.push({
        ref: sp.ref,
        kind: "mark",
        style: "underline",
        quote: null,
        tr: null,
        date: sp.date,
        tags: ["#saved"],
      });
    }
  }

  // 3. Project note block trees per `outlineId` in `(rank ASC, id ASC)` order
  const blocksByOutline = new Map<string, BlockState[]>();
  for (const b of blocks.values()) {
    const list = blocksByOutline.get(b.outlineId) ?? [];
    list.push(b);
    blocksByOutline.set(b.outlineId, list);
  }
  for (const [outlineRef, outlineBlocks] of blocksByOutline) {
    const byId = new Map(outlineBlocks.map((b) => [b.id, b]));
    const childrenMap = new Map<string | null, BlockState[]>();
    for (const b of outlineBlocks) {
      const parentKey = b.parentId && byId.has(b.parentId) ? b.parentId : null;
      const list = childrenMap.get(parentKey) ?? [];
      list.push(b);
      childrenMap.set(parentKey, list);
    }
    for (const list of childrenMap.values()) {
      list.sort((a, b) => (a.rank !== b.rank ? (a.rank < b.rank ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }

    const ordered: Array<{ depth: number; block: BlockState }> = [];
    const visited = new Set<string>();
    const walk = (parentId: string | null, depth: number) => {
      for (const child of childrenMap.get(parentId) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        ordered.push({ depth, block: child });
        walk(child.id, depth + 1);
      }
    };
    walk(null, 0);

    if (ordered.length === 0) continue;

    const allTags: string[] = [];
    let latestDate: string | null = null;
    for (const { block } of ordered) {
      for (const t of block.tags) {
        if (!allTags.includes(t)) allTags.push(t);
      }
      if (block.date && (!latestDate || block.date > latestDate)) latestDate = block.date;
    }

    const text =
      ordered.length === 1 && ordered[0].depth === 0
        ? ordered[0].block.text
        : ordered
            .map(({ depth, block }) => {
              if (!block.bullet) return block.text;
              const prefix = depth === 0 ? "- " : `${"-".repeat(Math.min(depth + 1, 4))} `;
              return `${prefix}${block.text}`;
            })
            .join("\n");

    entries.push({
      ref: outlineRef,
      kind: "note",
      text,
      date: latestDate,
      tags: allTags,
    });
  }

  // 4. Completed reading schedule days -> `read YYYY-MM-DD [plan "<name>"]`
  for (const [planId, dayMap] of completedDays) {
    const plan = plans.get(planId);
    if (!plan) continue;
    const dateToReading = new Map<string, string>();
    for (const r of plan.readings) {
      if (r.date) {
        const nd = normalizeDate(r.date);
        if (nd) dateToReading.set(nd, r.reading);
      } else if (typeof r.day === "number" && scheduleStartDate) {
        const dt = addDaysIso(scheduleStartDate, r.day - 1);
        if (dt) dateToReading.set(dt, r.reading);
      }
    }
    for (const [dt, done] of dayMap) {
      if (!done) continue;
      const readingStr = dateToReading.get(dt);
      if (!readingStr) continue;
      for (const part of readingStr.split(/[;,]+/)) {
        const norm = normalizeExternalRef(part);
        if (norm) {
          entries.push({
            ref: norm.ref,
            kind: "read",
            date: dt,
            plan: plan.name,
            tr: defaultTr,
            tags: [],
          });
        }
      }
    }
  }

  return { entries, skipped, detectedTitle };
}

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function entriesToLeafSource(
  entries: readonly RawEntry[],
  headerBy: string,
  title: string | null,
  extraTags: readonly string[],
): string {
  const lines: string[] = [];
  if (title) lines.push(`title "${escapeQuoted(title)}"`);
  lines.push("v11n eng");
  lines.push(`by ${headerBy}`);

  const byRef = new Map<string, RawEntry[]>();
  for (const e of entries) {
    const list = byRef.get(e.ref) ?? [];
    list.push(e);
    byRef.set(e.ref, list);
  }

  for (const [ref, list] of byRef) {
    lines.push("");
    lines.push(`@${ref}`);
    for (const e of list) {
      const meta: string[] = [];
      if (e.kind === "xref" && e.rel && e.rel !== "see") meta.push(`rel ${e.rel}`);
      if (e.kind === "read" && e.plan) meta.push(`plan "${escapeQuoted(e.plan)}"`);
      if (e.by && e.by !== headerBy) meta.push(`by ${e.by}`);
      if (e.kind !== "read" && e.date) meta.push(`date ${e.date}`);
      if ((e.kind === "mark" || e.kind === "read") && e.tr) meta.push(`tr ${e.tr}`);
      const metaStr = meta.length > 0 ? ` [${meta.join(", ")}]` : "";

      const allTags: string[] = [];
      for (const t of [...e.tags, ...extraTags]) {
        const n = normalizeTag(t);
        if (n && !allTags.includes(n)) allTags.push(n);
      }
      const tagStr = allTags.length > 0 ? ` ${allTags.join(" ")}` : "";

      if (e.kind === "mark") {
        const q = e.quote ? ` "${escapeQuoted(e.quote.replace(/\s+/g, " ").trim())}"` : "";
        lines.push(`  mark ${e.style ?? "gold"}${q}${tagStr}${metaStr}`);
      } else if (e.kind === "xref" && e.to) {
        lines.push(`  xref ${e.bidirectional ? "<->" : "->"} ${e.to}${metaStr}`);
      } else if (e.kind === "read" && e.date) {
        lines.push(`  read ${e.date}${metaStr}`);
      } else if (e.kind === "note" && e.text) {
        const text = e.text.trim();
        if (text.includes("\n") || text.includes('"')) {
          lines.push(`  note:${tagStr}${metaStr}`);
          for (const nl of text.split(/\r?\n/)) {
            lines.push(nl.trim() ? `    ${nl.trim()}` : "");
          }
        } else {
          lines.push(`  note "${escapeQuoted(text)}"${tagStr}${metaStr}`);
        }
      }
    }
  }

  // Run through combineDocumentsToSource to sort canonically by Scripture order, dedupe, and format idempotently
  const raw = lines.join("\n");
  return combineDocumentsToSource([{ name: "import.leaf", source: raw }], {
    title: title ?? undefined,
    by: headerBy,
    dedupe: true,
  }).source;
}

export function importToLeaf(content: string, options: ImportOptions = {}): ImportResult {
  const detected =
    !options.format || options.format === "auto"
      ? detectImportFormat(content, options.filename)
      : options.format;

  const warnings: string[] = [];
  const defaultStyle = options.defaultStyle ?? "gold";
  const defaultTr = normalizeTrCode(options.defaultTr);
  const defaultBy =
    options.by && parseActor(options.by)
      ? options.by
      : detected === "tsk"
        ? "source:tsk"
        : "human:dylan";

  const extraTags: string[] = [];
  for (const t of options.extraTags ?? []) {
    const n = normalizeTag(t);
    if (n && !extraTags.includes(n)) extraTags.push(n);
  }
  if (options.tagFromFilename && options.filename) {
    const ft = tagFromFilename(options.filename);
    if (ft && !extraTags.includes(ft)) extraTags.push(ft);
  }

  if (detected === "leaf") {
    const formatted =
      extraTags.length > 0 || options.by || options.title
        ? combineDocumentsToSource([{ name: options.filename ?? "imported.leaf", source: content }], {
            title: options.title,
            by: options.by,
            extraTags,
            dedupe: true,
          }).source
        : formatDocument(content);
    const parsed = parseDocument(formatted);
    return {
      format: "leaf",
      source: formatted,
      importedMarks: parsed.artifacts.filter((a) => a.kind === "mark").length,
      importedNotes: parsed.artifacts.filter((a) => a.kind === "note").length,
      importedXrefs: parsed.artifacts.filter((a) => a.kind === "xref").length,
      importedReads: parsed.artifacts.filter((a) => a.kind === "read").length,
      skipped: 0,
      warnings: parsed.diagnostics.filter((d) => d.severity === "error").map((d) => `Line ${d.line} [${d.code}]: ${d.message}`),
    };
  }

  let parsedEntries: { entries: RawEntry[]; skipped: number; detectedTitle?: string };
  switch (detected) {
    case "route-bible":
      parsedEntries = importRouteBible(content, defaultStyle, defaultTr, warnings);
      break;
    case "csv":
    case "tsv":
      parsedEntries = importCsvOrLogosTable(content, defaultStyle, defaultTr, warnings);
      break;
    case "logos":
      if (content.trimStart().startsWith("{") || content.trimStart().startsWith("[")) {
        parsedEntries = importGenericJson(content, defaultStyle, defaultTr, warnings);
      } else if (/^[^,\n]+,[^,\n]+/m.test(content.split(/\r?\n/, 1)[0] ?? "")) {
        parsedEntries = importCsvOrLogosTable(content, defaultStyle, defaultTr, warnings);
      } else {
        parsedEntries = importMarkdownOrText(content, defaultStyle, defaultTr, warnings);
      }
      break;
    case "youversion":
      if (content.trimStart().startsWith("{") || content.trimStart().startsWith("[")) {
        parsedEntries = importGenericJson(content, defaultStyle, defaultTr, warnings);
      } else {
        parsedEntries = importMarkdownOrText(content, defaultStyle, defaultTr, warnings);
      }
      break;
    case "tsk":
      parsedEntries = importTsk(content, options.minVotes ?? 0, warnings);
      break;
    case "json":
      parsedEntries = importGenericJson(content, defaultStyle, defaultTr, warnings);
      break;
    case "markdown":
    case "obsidian":
    default:
      parsedEntries = importMarkdownOrText(content, defaultStyle, defaultTr, warnings);
      break;
  }

  const title =
    options.title ??
    parsedEntries.detectedTitle ??
    (options.filename
      ? `Imported from ${options.filename.split(/[\\/]/).pop()}`
      : `Imported (${detected})`);

  const source = entriesToLeafSource(parsedEntries.entries, defaultBy, title, extraTags);
  const verify = parseDocument(source);

  return {
    format: detected,
    source,
    importedMarks: verify.artifacts.filter((a) => a.kind === "mark").length,
    importedNotes: verify.artifacts.filter((a) => a.kind === "note").length,
    importedXrefs: verify.artifacts.filter((a) => a.kind === "xref").length,
    importedReads: verify.artifacts.filter((a) => a.kind === "read").length,
    skipped: parsedEntries.skipped,
    warnings,
  };
}
