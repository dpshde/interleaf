import {
  expandRefToVerses,
  parseRef,
  type Versification,
} from "./bible";
import { callWasm } from "./wasm-bridge";

export type ActorKind = "human" | "source" | "ai" | "group" | "rule";
export type BlameStatus = "verified" | "proposed";
export type MarkStyle = "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline";
export type XrefRel = "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";

export const MARK_STYLES: readonly MarkStyle[] = [
  "gold",
  "blue",
  "green",
  "pink",
  "purple",
  "orange",
  "underline",
];

export const XREF_RELS: readonly XrefRel[] = [
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
  "see",
];

export interface Blame {
  readonly by: string;
  readonly actorKind: ActorKind;
  readonly actorId: string;
  readonly status: BlameStatus;
  readonly verifiedBy: string | null;
  readonly verifiedDate: string | null;
  readonly date: string | null;
}

export interface MarkArtifact {
  readonly kind: "mark";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly style: MarkStyle;
  readonly quote: string | null;
  readonly tr: string | null;
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
  readonly ruleName?: string;
  readonly matchedStrongs?: readonly string[];
}

export interface XrefArtifact {
  readonly kind: "xref";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly from: string;
  readonly to: string;
  readonly bidirectional: boolean;
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface NoteArtifact {
  readonly kind: "note";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly text: string;
  readonly outlineLines?: readonly string[];
  readonly inlineRefs: readonly string[];
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface ReadArtifact {
  readonly kind: "read";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly date: string;
  readonly plan: string | null;
  readonly tr: string | null;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export type Artifact = MarkArtifact | XrefArtifact | NoteArtifact | ReadArtifact;

export interface ChainDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly refs: readonly string[];
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface RuleDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly whereExpr: string;
  readonly style: MarkStyle | null;
  readonly tags: readonly string[];
  readonly applyTags: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface Diagnostic {
  readonly line: number;
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  readonly sourceFile?: string;
  readonly fixLabel?: string;
  readonly fixKind?: "add-header-by" | "strip-status" | "strip-translation" | "normalize-ref";
}

export interface DocHeader {
  readonly title: string | null;
  readonly v11n: Versification;
  readonly by: string | null;
  readonly date: string | null;
}

export interface ParsedDocument {
  readonly header: DocHeader;
  readonly artifacts: readonly Artifact[];
  readonly chains: readonly ChainDef[];
  readonly rules: readonly RuleDef[];
  readonly diagnostics: readonly Diagnostic[];
}

export function parseActor(raw: string): { kind: ActorKind; id: string } | null {
  const m = /^(human|source|ai|group|rule):([a-zA-Z0-9._-]+)$/.exec(raw.trim());
  if (!m) return null;
  return { kind: m[1] as ActorKind, id: m[2] };
}

/**
 * Attaches optional 1-click UI repair metadata to diagnostics returned by
 * the single-source-of-truth Rust WASM parser (`crates/interleaf-core`).
 */
export function enrichDiagnostics(raw: readonly Diagnostic[]): readonly Diagnostic[] {
  return raw.map((d) => {
    if (d.code === "E001") {
      return { ...d, fixLabel: "Add 'by human:reader'", fixKind: "add-header-by" as const };
    }
    if (d.code === "E003") {
      return { ...d, fixLabel: "Remove illegal status", fixKind: "strip-status" as const };
    }
    if (d.code === "W005") {
      return { ...d, fixLabel: "Remove redundant status", fixKind: "strip-status" as const };
    }
    if (d.code === "W002") {
      return { ...d, fixLabel: "Remove file-level translation", fixKind: "strip-translation" as const };
    }
    if (d.code === "W003") {
      return { ...d, fixLabel: "Normalize reference", fixKind: "normalize-ref" as const };
    }
    return d;
  });
}

// Small LRU cache so repeated renders of unchanged `.leaf` source are O(1)
const parseCache = new Map<string, ParsedDocument>();
const MAX_PARSE_CACHE = 8;

/**
 * Parses a `.leaf` document via the single-source-of-truth Rust WASM engine
 * (`crates/interleaf-core`). Zero duplicate parser logic in TypeScript.
 */
export function parseDocument(source: string): ParsedDocument {
  const cached = parseCache.get(source);
  if (cached) return cached;

  const json = callWasm("wasm_parse_document", source);
  const raw = JSON.parse(json) as ParsedDocument;
  const doc: ParsedDocument = {
    ...raw,
    diagnostics: enrichDiagnostics(raw.diagnostics),
  };

  if (parseCache.size >= MAX_PARSE_CACHE) {
    const firstKey = parseCache.keys().next().value;
    if (firstKey !== undefined) parseCache.delete(firstKey);
  }
  parseCache.set(source, doc);
  return doc;
}

/**
 * Splits a trailing `[meta, ...]` suffix from a single `.leaf` statement line
 * while respecting double quotes (used by 2-way GUI note/read line updaters).
 */
function splitTrailingBracketRaw(line: string): { body: string; bracket: string } {
  const trimmed = line.trim();
  if (!trimmed.endsWith("]")) return { body: trimmed, bracket: "" };
  let inQuote = false;
  let openIdx = -1;
  for (let i = 0; i < trimmed.length - 1; i++) {
    const ch = trimmed[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote && ch === "[") openIdx = i;
  }
  if (inQuote || openIdx === -1) return { body: trimmed, bracket: "" };
  return {
    body: trimmed.slice(0, openIdx).trim(),
    bracket: trimmed.slice(openIdx),
  };
}

// ---------------------------------------------------------------------------
// True 2-Way GUI ↔ Source Mutations (Toggle/Replace/Delete + Verify)
// ---------------------------------------------------------------------------

const TODAY = "2026-12-15";

export function insertIntoRefBlock(source: string, ref: string, stmt: string): string {
  const lines = source.split(/\r?\n/);
  const blockHeader = `@${ref}`;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === blockHeader) {
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === "")) {
        if (lines[j].trim() === "") break;
        j++;
      }
      lines.splice(j, 0, stmt);
      return lines.join("\n");
    }
  }
  return `${source.trimEnd()}\n\n${blockHeader}\n${stmt}\n`;
}

/**
 * True 2-way highlight toggle/replace:
 * - If this exact ref already has a whole-verse human mark of the SAME style -> removes it!
 * - If it has a whole-verse human mark of a DIFFERENT style -> replaces its style in place!
 * - Otherwise -> inserts a clean new `mark <style>` line.
 */
export function applyGuiMarkToSource(
  source: string,
  ref: string,
  style: MarkStyle,
  actor = "human:reader",
): string {
  const doc = parseDocument(source);
  const existing = doc.artifacts.find(
    (a): a is MarkArtifact =>
      a.kind === "mark" &&
      a.ref === ref &&
      a.quote === null &&
      !a.ruleName &&
      a.blame.actorKind === "human",
  );
  if (existing) {
    if (existing.style === style) {
      return deleteLinesFromSource(source, existing.line, existing.endLine);
    }
    const lines = source.split(/\r?\n/);
    const idx = existing.line - 1;
    if (lines[idx]) {
      lines[idx] = lines[idx].replace(/^(\s*mark\s+)\S+/, `$1${style}`);
      return lines.join("\n");
    }
  }
  const needBy = doc.header.by !== actor;
  const meta = needBy ? ` [by ${actor}]` : "";
  return insertIntoRefBlock(source, ref, `  mark ${style}${meta}`);
}

/**
 * Adds a directed (`->`) or bidirectional (`<->`) `xref` under `@<anchorRef>`
 * if one does not already link those two references.
 */
export function applyGuiXrefToSource(
  source: string,
  anchorRef: string,
  targetRef: string,
  actor = "human:reader",
  bidirectional = false,
): string {
  const doc = parseDocument(source);
  const exists = doc.artifacts.some(
    (a) =>
      a.kind === "xref" &&
      ((a.from === anchorRef && a.to === targetRef) ||
        (a.bidirectional && a.from === targetRef && a.to === anchorRef)),
  );
  if (exists) return source;
  const needBy = doc.header.by !== actor;
  const meta = needBy ? ` [by ${actor}]` : "";
  const arrow = bidirectional ? "<->" : "->";
  return insertIntoRefBlock(source, anchorRef, `  xref ${arrow} ${targetRef}${meta}`);
}

export function applyGuiPhraseMarkToSource(
  source: string,
  ref: string,
  style: MarkStyle,
  phrase: string,
  actor = "human:reader",
  tr?: string | null,
): string {
  const cleanPhrase = phrase.trim().replace(/"/g, '\\"');
  if (!cleanPhrase) return applyGuiMarkToSource(source, ref, style, actor);
  const doc = parseDocument(source);
  const metaParts: string[] = [];
  if (doc.header.by !== actor) metaParts.push(`by ${actor}`);
  if (tr && /^[A-Za-z0-9][A-Za-z0-9_-]{1,11}$/.test(tr)) metaParts.push(`tr ${tr.toUpperCase()}`);
  const meta = metaParts.length > 0 ? ` [${metaParts.join(", ")}]` : "";
  return insertIntoRefBlock(source, ref, `  mark ${style} "${cleanPhrase}"${meta}`);
}

export function updateNoteLinesInSource(
  source: string,
  startLine: number,
  endLine: number,
  nextText: string,
): string {
  const cleaned = nextText.trim();
  if (!cleaned) return deleteLinesFromSource(source, startLine, endLine);
  const lines = source.split(/\r?\n/);
  const sIdx = Math.max(0, startLine - 1);
  const count = Math.max(1, endLine - startLine + 1);
  const origHeader = lines[sIdx] ?? "";
  const { body, bracket } = splitTrailingBracketRaw(origHeader);
  const metaStr = bracket ? ` ${bracket}` : "";

  // Preserve existing #tags from the original note header
  const existingTags: string[] = [];
  const afterQuoteOrColon = body.startsWith("note:")
    ? body.slice(5)
    : body.replace(/^note\s+"(?:[^"\\]|\\.)*"/, "");
  for (const tok of afterQuoteOrColon.split(/\s+/).filter((t) => t.startsWith("#"))) {
    if (!existingTags.includes(tok)) existingTags.push(tok);
  }
  existingTags.sort();
  const tagStr = existingTags.length > 0 ? ` ${existingTags.join(" ")}` : "";

  let replacement: string[];
  if (cleaned.includes('"') || cleaned.includes("\n")) {
    const bodyLines = cleaned.split(/\r?\n/).map((l) => (l.trim() ? `    ${l.trim()}` : ""));
    replacement = [`  note:${tagStr}${metaStr}`, ...bodyLines];
  } else {
    replacement = [`  note "${cleaned}"${tagStr}${metaStr}`];
  }
  lines.splice(sIdx, count, ...replacement);
  return lines.join("\n");
}

export function deleteLinesFromSource(source: string, startLine: number, endLine = startLine): string {
  const lines = source.split(/\r?\n/);
  const sIdx = Math.max(0, startLine - 1);
  const count = Math.max(1, endLine - startLine + 1);
  lines.splice(sIdx, count);

  // Clean up an orphaned `@REF` header if deleting its last child left it empty
  if (sIdx > 0 && lines[sIdx - 1]?.trim().startsWith("@")) {
    const next = lines[sIdx];
    if (!next || !/^\s+\S/.test(next)) {
      lines.splice(sIdx - 1, 1);
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function appendRefToChainInSource(
  source: string,
  chainName: string,
  ref: string,
  actor = "human:reader",
): string {
  const cleanName = chainName.trim().replace(/^"|"$/g, "");
  if (!cleanName) return source;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^chain\s+"([^"]+)"/.exec(lines[i].trim());
    if (m && m[1].toLowerCase() === cleanName.toLowerCase()) {
      let j = i + 1;
      while (j < lines.length && /^\s+\S/.test(lines[j])) j++;
      const targetIdx = j - 1;
      if (targetIdx > i) {
        lines[targetIdx] = `${lines[targetIdx].trimEnd()} -> ${ref}`;
      } else {
        lines.splice(i + 1, 0, `  ${ref}`);
      }
      return lines.join("\n");
    }
  }
  const doc = parseDocument(source);
  const meta = doc.header.by !== actor ? ` [by ${actor}]` : "";
  return `${source.trimEnd()}\n\nchain "${cleanName}"${meta}\n  ${ref}\n`;
}

export function applyGuiReadToSource(
  source: string,
  ref: string,
  date = TODAY,
  plan?: string | null,
  actor = "human:reader",
): string {
  const doc = parseDocument(source);
  const existing = doc.artifacts.filter(
    (a): a is ReadArtifact =>
      a.kind === "read" &&
      a.ref === ref &&
      a.plan === (plan ?? null) &&
      a.blame.by === actor,
  );
  // Idempotent: already marked read on this exact date under this plan
  if (existing.some((r) => r.date === date)) return source;

  // Compact: append onto an existing matching `read` line for this ref + plan!
  if (existing.length > 0) {
    const lines = source.split(/\r?\n/);
    const idx = existing[existing.length - 1].line - 1;
    const line = lines[idx];
    if (line) {
      const { body, bracket } = splitTrailingBracketRaw(line);
      lines[idx] = `  ${body}, ${date}${bracket ? ` ${bracket}` : ""}`;
      return lines.join("\n");
    }
  }

  const metaParts: string[] = [];
  if (plan) metaParts.push(`plan "${plan}"`);
  if (doc.header.by !== actor) metaParts.push(`by ${actor}`);
  const suffix = metaParts.length > 0 ? ` [${metaParts.join(", ")}]` : "";
  return insertIntoRefBlock(source, ref, `  read ${date}${suffix}`);
}

export interface TouchEvent {
  readonly date: string;
  readonly kind: "read" | "mark" | "note" | "xref" | "verified";
  readonly plan?: string | null;
}

/**
 * Returns every date the user touched a passage (explicit `read` logs + dated annotations),
 * sorted newest-first.
 */
export function passageTouchHistory(doc: ParsedDocument, ref: string): readonly TouchEvent[] {
  const targetVerses = new Set(expandRefToVerses(ref));
  const touches: TouchEvent[] = [];
  const seen = new Set<string>();

  const matchesRef = (aRef: string) => {
    if (aRef === ref) return true;
    return expandRefToVerses(aRef).some((v) => targetVerses.has(v));
  };

  for (const a of doc.artifacts) {
    const aRef = a.kind === "xref" ? a.from : a.ref;
    if (!matchesRef(aRef)) continue;
    if (a.kind === "read") {
      const key = `read:${a.date}:${a.plan ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        touches.push({ date: a.date, kind: "read", plan: a.plan });
      }
      continue;
    }
    if (a.blame.verifiedDate) {
      const key = `verified:${a.blame.verifiedDate}`;
      if (!seen.has(key)) {
        seen.add(key);
        touches.push({ date: a.blame.verifiedDate, kind: "verified" });
      }
    }
    if (a.blame.date && a.blame.actorKind === "human") {
      const key = `${a.kind}:${a.blame.date}`;
      if (!seen.has(key)) {
        seen.add(key);
        touches.push({ date: a.blame.date, kind: a.kind });
      }
    }
  }

  return touches.sort((a, b) => b.date.localeCompare(a.date));
}

export function verifyLineInSource(
  source: string,
  lineNum: number,
  verifier = "human:reader",
): string {
  const lines = source.split(/\r?\n/);
  const idx = lineNum - 1;
  if (idx < 0 || idx >= lines.length) return source;
  const line = lines[idx];
  const m = /\s*\[([^\]]+)\]\s*$/.exec(line);
  if (m) {
    const parts = m[1]
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p && !/^status\s+/.test(p) && !/^verified\s+/.test(p));
    parts.push(`verified ${verifier} ${TODAY}`);
    lines[idx] = `${line.slice(0, m.index)} [${parts.join(", ")}]`;
  } else {
    lines[idx] = `${line.trimEnd()} [verified ${verifier} ${TODAY}]`;
  }
  return lines.join("\n");
}

export function applyRuleToSource(
  source: string,
  ruleName: string,
  whereExpr: string,
  style: MarkStyle,
  actor = "human:reader",
  tags: readonly string[] = [],
): string {
  const cleanName = ruleName.trim().replace(/"/g, "'") || "Custom Study Layer";
  const cleanWhere = whereExpr.trim();
  if (!cleanWhere) return source;
  const doc = parseDocument(source);
  const normWhere = cleanWhere.replace(/\s+/g, " ").toLowerCase();
  const cleanTags = Array.from(
    new Set(
      tags
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => (t.startsWith("#") ? t : `#${t.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase()}`))
        .filter((t) => t.length > 1),
    ),
  ).sort();
  const tagSuffix = cleanTags.length > 0 ? ` ${cleanTags.join(" ")}` : "";

  // Smart upsert: if a human rule with the same `where` clause already exists, update its style/tags in place
  const existing = doc.rules.find(
    (r) =>
      r.blame.actorKind === "human" &&
      r.whereExpr.replace(/\s+/g, " ").trim().toLowerCase() === normWhere &&
      r.style !== null,
  );
  if (existing) {
    const lines = source.split(/\r?\n/);
    for (let i = existing.line - 1; i < Math.min(lines.length, existing.endLine); i++) {
      const m = /^(\s+)mark\s+\S+(.*)$/.exec(lines[i]);
      if (m) {
        const preservedTags =
          cleanTags.length > 0
            ? tagSuffix
            : m[2].trim()
              ? ` ${m[2].trim()}`
              : "";
        lines[i] = `${m[1]}mark ${style}${preservedTags}`;
        return lines.join("\n");
      }
    }
  }

  const meta = doc.header.by !== actor ? ` [by ${actor}]` : "";
  return `${source.trimEnd()}\n\nrule "${cleanName}"${meta}\n  where ${cleanWhere}\n  mark ${style}${tagSuffix}\n`;
}

export function extractAllTags(
  doc: ParsedDocument,
  computedMarks: readonly MarkArtifact[],
): readonly { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of [...doc.artifacts, ...computedMarks]) {
    if (a.kind === "mark" || a.kind === "note") {
      for (const t of a.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function chainsContainingVerse(
  doc: ParsedDocument,
  verseRef: string,
): readonly { readonly name: string; readonly prev: string | null; readonly next: string | null }[] {
  const out: Array<{ name: string; prev: string | null; next: string | null }> = [];
  for (const c of doc.chains) {
    const idx = c.refs.findIndex((r) => expandRefToVerses(r).includes(verseRef));
    if (idx !== -1) {
      out.push({
        name: c.name,
        prev: idx > 0 ? c.refs[idx - 1] : null,
        next: idx + 1 < c.refs.length ? c.refs[idx + 1] : null,
      });
    }
  }
  return out;
}

interface TopLevelSegment {
  readonly kind: "header" | "anchor" | "other";
  readonly startLine: number;
  readonly endLine: number;
  readonly matchesScope: boolean;
}

function anchorMatchesChapter(rawAnchor: string, chapterRef: string): boolean {
  const [chapBook, chapNumStr] = chapterRef.split(".");
  const chapNum = Number(chapNumStr);
  if (!chapBook || !Number.isFinite(chapNum)) return false;
  const parsed = parseRef(rawAnchor);
  if (!parsed || parsed.book !== chapBook || parsed.chapter === null) return false;
  const endChap = parsed.endChapter ?? parsed.chapter;
  return chapNum >= parsed.chapter && chapNum <= endChap;
}

function anchorMatchesBook(rawAnchor: string, bookRef: string): boolean {
  const bookCode = bookRef.split(".")[0]?.trim().toUpperCase() ?? "";
  if (!bookCode) return false;
  const parsed = parseRef(rawAnchor);
  return Boolean(parsed && parsed.book === bookCode);
}

function partitionTopLevelSegments(
  lines: readonly string[],
  matchesAnchor: (rawAnchor: string) => boolean,
): TopLevelSegment[] {
  const segments: TopLevelSegment[] = [];
  const isBlockStart = (line: string) =>
    line.startsWith("@") || /^chain\s+/i.test(line) || /^rule\s+/i.test(line);

  let i = 0;
  // Leading header (title, v11n, by, status, date, comments) before the first @/chain/rule block
  const headerStart = i;
  while (i < lines.length && !isBlockStart(lines[i])) {
    i++;
  }
  // If contiguous `#` comments immediately precede the first block (no blank line), attach them to that block
  if (i < lines.length && isBlockStart(lines[i])) {
    while (i > headerStart && lines[i - 1].startsWith("#")) {
      i--;
    }
  }
  let headerEnd = i;
  while (headerEnd > headerStart && lines[headerEnd - 1].trim() === "") headerEnd--;
  if (headerEnd > headerStart) {
    segments.push({ kind: "header", startLine: headerStart, endLine: headerEnd, matchesScope: false });
  }

  while (i < lines.length) {
    if (lines[i].trim() === "") {
      i++;
      continue;
    }
    const start = i;
    // Attach contiguous leading `#` comment lines directly above an `@Ref` anchor to that anchor block
    let anchorIdx: number | null = null;
    if (lines[i].startsWith("@")) {
      anchorIdx = i;
    } else if (lines[i].startsWith("#")) {
      let c = i;
      while (c < lines.length && lines[c].startsWith("#")) c++;
      if (c < lines.length && lines[c].startsWith("@")) {
        anchorIdx = c;
      }
    }

    i = (anchorIdx ?? start) + 1;
    while (i < lines.length) {
      const cur = lines[i];
      if (cur.trim() !== "" && !/^\s/.test(cur)) break;
      i++;
    }
    let end = i;
    while (end > start && lines[end - 1].trim() === "") end--;

    if (anchorIdx !== null) {
      const rawAnchor = lines[anchorIdx].slice(1).split(/\s+#/)[0].trim();
      segments.push({
        kind: "anchor",
        startLine: start,
        endLine: end,
        matchesScope: matchesAnchor(rawAnchor),
      });
    } else {
      segments.push({
        kind: "other",
        startLine: start,
        endLine: end,
        matchesScope: false,
      });
    }
  }
  return segments;
}

export interface ChapterScriptSlice {
  readonly text: string;
  /** Maps 1-based line numbers in `text` back to 1-based line numbers in the full source. */
  readonly lineMap: readonly (number | null)[];
  readonly blockCount: number;
}

function extractScopedSlice(
  source: string,
  matchesAnchor: (rawAnchor: string) => boolean,
): ChapterScriptSlice {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const segments = partitionTopLevelSegments(lines, matchesAnchor);
  const matched = segments.filter((s) => s.matchesScope);
  if (matched.length === 0) {
    return { text: "", lineMap: [], blockCount: 0 };
  }

  const outLines: string[] = [];
  const lineMap: Array<number | null> = [];
  matched.forEach((seg, idx) => {
    if (idx > 0) {
      outLines.push("");
      lineMap.push(null);
    }
    for (let li = seg.startLine; li < seg.endLine; li++) {
      outLines.push(lines[li]);
      lineMap.push(li + 1);
    }
  });
  return { text: outLines.join("\n"), lineMap, blockCount: matched.length };
}

function spliceScopedSlice(
  fullSource: string,
  matchesAnchor: (rawAnchor: string) => boolean,
  editedText: string,
): string {
  const lines = fullSource.replace(/\r\n/g, "\n").split("\n");
  const segments = partitionTopLevelSegments(lines, matchesAnchor);
  const segText = (seg: TopLevelSegment) => lines.slice(seg.startLine, seg.endLine).join("\n");

  const firstMatchIdx = segments.findIndex((s) => s.matchesScope);
  let before: TopLevelSegment[];
  let after: TopLevelSegment[];

  if (firstMatchIdx !== -1) {
    before = segments.slice(0, firstMatchIdx).filter((s) => !s.matchesScope);
    after = segments.slice(firstMatchIdx).filter((s) => !s.matchesScope);
  } else {
    let lastAnchorIdx = -1;
    for (let k = segments.length - 1; k >= 0; k--) {
      if (segments[k].kind === "anchor") {
        lastAnchorIdx = k;
        break;
      }
    }
    const insertIdx =
      lastAnchorIdx !== -1
        ? lastAnchorIdx + 1
        : segments[0]?.kind === "header"
          ? 1
          : 0;
    before = segments.slice(0, insertIdx);
    after = segments.slice(insertIdx);
  }

  const editedTrimmed = editedText.replace(/\r\n/g, "\n").trim();
  const parts: string[] = [];
  for (const s of before) parts.push(segText(s));
  if (editedTrimmed) parts.push(editedTrimmed);
  for (const s of after) parts.push(segText(s));

  return parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
}

/**
 * Extracts only the `@REF` blocks belonging to `chapterRef` (e.g. `"ROM.8"`) from a full `.leaf` document.
 */
export function extractChapterScript(source: string, chapterRef: string): ChapterScriptSlice {
  return extractScopedSlice(source, (rawAnchor) => anchorMatchesChapter(rawAnchor, chapterRef));
}

/**
 * Extracts all `@REF` blocks belonging to the book of `bookOrChapterRef` (e.g. `"ROM"` or `"ROM.8"`),
 * including book-level (`@ROM`), chapter-level (`@ROM.8`), and verse-level blocks.
 */
export function extractBookScript(source: string, bookOrChapterRef: string): ChapterScriptSlice {
  return extractScopedSlice(source, (rawAnchor) => anchorMatchesBook(rawAnchor, bookOrChapterRef));
}

/**
 * Splices edited chapter-scoped `.leaf` text back into the full `.leaf` document
 * without disturbing the header, other chapters, chains, or rules.
 */
export function spliceChapterScript(
  fullSource: string,
  chapterRef: string,
  editedChapterText: string,
): string {
  return spliceScopedSlice(
    fullSource,
    (rawAnchor) => anchorMatchesChapter(rawAnchor, chapterRef),
    editedChapterText,
  );
}

/**
 * Splices edited book-scoped `.leaf` text back into the full `.leaf` document
 * without disturbing the header, other books, chains, or rules.
 */
export function spliceBookScript(
  fullSource: string,
  bookOrChapterRef: string,
  editedBookText: string,
): string {
  return spliceScopedSlice(
    fullSource,
    (rawAnchor) => anchorMatchesBook(rawAnchor, bookOrChapterRef),
    editedBookText,
  );
}
