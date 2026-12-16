import {
  expandRefToVerses,
  parseRef,
  type Versification,
} from "./bible";
import { validateWhereExpression } from "./query";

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
  readonly style: MarkStyle;
  readonly tags: readonly string[];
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

interface ParsedMeta {
  by?: string;
  deprecatedStatus?: string;
  verifiedBy?: string;
  verifiedDate?: string;
  rel?: XrefRel;
  date?: string;
  plan?: string;
  tr?: string;
  invalidParts: string[];
}

function splitMetaParts(raw: string): string[] {
  const parts: string[] = [];
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== "\\") inQuote = !inQuote;
    else if (ch === "," && !inQuote) {
      const seg = raw.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function isIsoDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return false;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31;
}

function parseMetaBracket(raw: string): ParsedMeta {
  const out: ParsedMeta = { invalidParts: [] };
  for (const part of splitMetaParts(raw)) {
    const byM = /^by\s+(\S+)$/.exec(part);
    if (byM) {
      out.by = byM[1];
      continue;
    }
    const statusM = /^status\s+(\S+)$/.exec(part);
    if (statusM) {
      out.deprecatedStatus = statusM[1];
      continue;
    }
    const verM = /^verified\s+(\S+)(?:\s+(\d{4}-\d{2}-\d{2}))?$/.exec(part);
    if (verM) {
      out.verifiedBy = verM[1];
      out.verifiedDate = verM[2];
      continue;
    }
    const relM = /^rel\s+(\S+)$/.exec(part);
    if (relM) {
      if ((XREF_RELS as readonly string[]).includes(relM[1])) out.rel = relM[1] as XrefRel;
      else out.invalidParts.push(`unknown rel '${relM[1]}'`);
      continue;
    }
    const dateM = /^date\s+(\d{4}-\d{2}-\d{2})$/.exec(part);
    if (dateM) {
      out.date = dateM[1];
      continue;
    }
    const planM = /^plan\s+"([^"]+)"$/.exec(part);
    if (planM) {
      out.plan = planM[1];
      continue;
    }
    const trM = /^(?:tr|translation)\s+([A-Za-z0-9][A-Za-z0-9_-]{1,11})$/i.exec(part);
    if (trM) {
      out.tr = trM[1].toUpperCase();
      continue;
    }
    out.invalidParts.push(part);
  }
  return out;
}

/**
 * Quote-aware trailing `[...]` scanner (matches Rust core — never mistakes brackets inside `"..."` for metadata).
 */
function extractTrailingBracket(line: string): {
  body: string;
  meta: ParsedMeta | null;
  error: string | null;
} {
  const trimmed = line.trimEnd();
  if (!trimmed.endsWith("]")) {
    return { body: trimmed.trim(), meta: null, error: null };
  }
  let inQuote = false;
  let escaped = false;
  let openIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuote) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote && ch === "[") {
      openIdx = i;
    }
  }
  if (inQuote) {
    return { body: trimmed.trim(), meta: null, error: "Unterminated quote before ']'" };
  }
  if (openIdx === -1) {
    return { body: trimmed.trim(), meta: null, error: "Unmatched ']'" };
  }
  return {
    body: trimmed.slice(0, openIdx).trim(),
    meta: parseMetaBracket(trimmed.slice(openIdx + 1, -1)),
    error: null,
  };
}

function parseTagsStrict(
  raw: string,
  lineNum: number,
  diagnostics: Diagnostic[],
): string[] {
  const tags: string[] = [];
  for (const tok of raw.split(/\s+/).map((t) => t.trim()).filter(Boolean)) {
    if (/^#[A-Za-z][A-Za-z0-9_-]*$/.test(tok)) {
      tags.push(tok);
    } else {
      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E018",
        message: `Unrecognized trailing token '${tok}'. Only #tags or [...] metadata are allowed here.`,
      });
    }
  }
  return tags;
}

/**
 * Trust is derived structurally from provenance so illegal blame states are unrepresentable:
 * - human:*, source:*, group:* -> verified by default
 * - ai:* -> ALWAYS proposed until `verified human:<id>` is stamped
 * - Any legacy `status verified` on an AI actor raises E003 with 1-click removal.
 */
function resolveBlame(
  header: DocHeader,
  meta: ParsedMeta | null,
  lineNum: number,
  diagnostics: Diagnostic[],
): Blame {
  const rawBy = meta?.by ?? header.by ?? "human:unknown";
  const parsed = parseActor(rawBy);
  if (meta?.by && !parsed) {
    diagnostics.push({
      line: lineNum,
      severity: "error",
      code: "E002",
      message: `Invalid actor '${rawBy}'. Use human:<id>, source:<id>, ai:<model>, or group:<id>.`,
    });
  }
  const actorKind: ActorKind = parsed?.kind ?? "human";
  const actorId = parsed?.id ?? rawBy;
  const verifiedBy = meta?.verifiedBy ?? null;
  const verifiedDate = meta?.verifiedDate ?? null;

  if (verifiedBy) {
    const vp = parseActor(verifiedBy);
    if (!vp || vp.kind !== "human") {
      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E005",
        message: `Only a human:<id> actor can verify an artifact (got '${verifiedBy}').`,
      });
    }
  }

  if (meta?.deprecatedStatus) {
    if (actorKind === "ai" && meta.deprecatedStatus === "verified" && !verifiedBy) {
      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E003",
        message: `Strict blame violation: AI actor '${rawBy}' cannot claim 'status verified'. Remove 'status' (AI is proposed until 'verified human:<id>').`,
        fixLabel: "Remove illegal status",
        fixKind: "strip-status",
      });
    } else {
      diagnostics.push({
        line: lineNum,
        severity: "warning",
        code: "W005",
        message: `'status ${meta.deprecatedStatus}' is redundant — trust is derived automatically from 'by' + 'verified'.`,
        fixLabel: "Remove redundant status",
        fixKind: "strip-status",
      });
    }
  }

  const status: BlameStatus = actorKind === "ai" && !verifiedBy ? "proposed" : "verified";

  return {
    by: rawBy,
    actorKind,
    actorId,
    status,
    verifiedBy,
    verifiedDate,
    date: meta?.date ?? header.date ?? null,
  };
}

function stripInlineComment(line: string): string {
  let inQuote = false;
  let inRegex = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && !inRegex && line[i - 1] !== "\\") inQuote = !inQuote;
    else if (ch === "/" && !inQuote && line[i - 1] !== "\\") inRegex = !inRegex;
    else if (ch === "#" && !inQuote && !inRegex) {
      const prev = i === 0 ? " " : line[i - 1];
      const next = line[i + 1] ?? "";
      if ((i === 0 || /\s/.test(prev)) && (next === " " || next === "\t" || next === "" || next === "#")) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function extractInlineRefs(text: string): string[] {
  const out: string[] = [];
  for (const rm of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const p = parseRef(rm[1]);
    if (p) out.push(p.canonical);
  }
  return out;
}

export function parseDocument(source: string): ParsedDocument {
  const lines = source.split(/\r?\n/);
  const diagnostics: Diagnostic[] = [];
  const artifacts: Artifact[] = [];
  const chains: ChainDef[] = [];
  const rules: RuleDef[] = [];

  let title: string | null = null;
  let v11n: Versification = "eng";
  let headerBy: string | null = null;
  let headerDate: string | null = null;

  let currentBlock:
    | { kind: "ref"; ref: string }
    | { kind: "chain"; name: string; line: number; endLine: number; rel: XrefRel; blame: Blame; refs: string[] }
    | {
        kind: "rule";
        name: string;
        line: number;
        endLine: number;
        blame: Blame;
        whereExpr: string;
        style: MarkStyle | null;
        tags: string[];
      }
    | null = null;

  let openNote:
    | {
        ref: string;
        line: number;
        endLine: number;
        indent: number;
        tags: string[];
        blame: Blame;
        lines: string[];
      }
    | null = null;

  const getHeader = (): DocHeader => ({ title, v11n, by: headerBy, date: headerDate });

  const flushNote = () => {
    if (!openNote) return;
    if (openNote.lines.length === 0) {
      diagnostics.push({
        line: openNote.line,
        severity: "warning",
        code: "W006",
        message: "Empty multi-line 'note:' block — add indented text or bullet lines below it.",
      });
    } else {
      const text = openNote.lines.join("\n");
      artifacts.push({
        kind: "note",
        id: `note:${openNote.line}`,
        line: openNote.line,
        endLine: openNote.endLine,
        ref: openNote.ref,
        text,
        outlineLines: openNote.lines,
        inlineRefs: extractInlineRefs(text),
        tags: openNote.tags,
        blame: openNote.blame,
      });
    }
    openNote = null;
  };

  const flushBlock = () => {
    flushNote();
    if (!currentBlock) return;
    if (currentBlock.kind === "chain") {
      if (currentBlock.refs.length < 2) {
        diagnostics.push({
          line: currentBlock.line,
          severity: "warning",
          code: "W001",
          message: `Chain "${currentBlock.name}" needs at least 2 references connected by ->.`,
        });
      } else {
        chains.push({
          name: currentBlock.name,
          line: currentBlock.line,
          endLine: currentBlock.endLine,
          refs: currentBlock.refs,
          rel: currentBlock.rel,
          blame: currentBlock.blame,
        });
        for (let i = 0; i < currentBlock.refs.length - 1; i++) {
          artifacts.push({
            kind: "xref",
            id: `chain:${currentBlock.line}:${i}`,
            line: currentBlock.line,
            endLine: currentBlock.endLine,
            from: currentBlock.refs[i],
            to: currentBlock.refs[i + 1],
            bidirectional: false,
            rel: currentBlock.rel,
            blame: currentBlock.blame,
          });
        }
      }
    } else if (currentBlock.kind === "rule") {
      if (!currentBlock.whereExpr || !currentBlock.style) {
        diagnostics.push({
          line: currentBlock.line,
          severity: "error",
          code: "E006",
          message: `Rule "${currentBlock.name}" requires both a 'where ...' line and a 'mark <style>' line.`,
        });
      } else {
        rules.push({
          name: currentBlock.name,
          line: currentBlock.line,
          endLine: currentBlock.endLine,
          whereExpr: currentBlock.whereExpr,
          style: currentBlock.style,
          tags: currentBlock.tags,
          blame: currentBlock.blame,
        });
      }
    }
    currentBlock = null;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx];
    const indentLen = (/^\s*/.exec(rawLine)?.[0] ?? "").length;

    // If collecting a multi-line `note:` block, preserve blank lines when followed by deeper-indented prose!
    if (openNote) {
      if (!rawLine.trim()) {
        let nextIndent = 0;
        for (let k = idx + 1; k < lines.length; k++) {
          if (lines[k].trim()) {
            nextIndent = (/^\s*/.exec(lines[k])?.[0] ?? "").length;
            break;
          }
        }
        if (nextIndent > openNote.indent) {
          openNote.lines.push("");
          openNote.endLine = lineNum;
          continue;
        }
        flushNote();
        continue;
      }
      if (indentLen > openNote.indent) {
        openNote.lines.push(rawLine.trim());
        openNote.endLine = lineNum;
        continue;
      }
      flushNote();
    }

    const clean = stripInlineComment(rawLine).trimEnd();
    if (!clean.trim()) continue;

    const isIndented = indentLen > 0;
    const trimmed = clean.trim();

    if (!isIndented) {
      flushBlock();

      const titleM = /^title\s+"([^"]+)"$/.exec(trimmed);
      if (titleM) {
        title = titleM[1];
        continue;
      }
      const v11nM = /^v11n\s+(\S+)$/.exec(trimmed);
      if (v11nM) {
        if (v11nM[1] === "eng" || v11nM[1] === "org" || v11nM[1] === "lxx") v11n = v11nM[1];
        else {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E007",
            message: `Unknown versification '${v11nM[1]}'. Expected eng, org, or lxx.`,
          });
        }
        continue;
      }
      const trM = /^translation\s+(\S+)$/.exec(trimmed);
      if (trM) {
        diagnostics.push({
          line: lineNum,
          severity: "warning",
          code: "W002",
          message: `File-level 'translation ${trM[1]}' is deprecated — Interleaf files are translation-agnostic. Use per-statement [tr ${trM[1].toUpperCase()}] on phrase marks or reads instead.`,
          fixLabel: "Remove file-level translation",
          fixKind: "strip-translation",
        });
        continue;
      }
      const byM = /^by\s+(\S+)$/.exec(trimmed);
      if (byM) {
        headerBy = byM[1];
        if (!parseActor(byM[1])) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E002",
            message: `Invalid header actor '${byM[1]}'. Use human:<id>, source:<id>, ai:<model>, or group:<id>.`,
          });
        }
        continue;
      }
      const statusM = /^status\s+(\S+)$/.exec(trimmed);
      if (statusM) {
        const parsedHdr = headerBy ? parseActor(headerBy) : null;
        if (parsedHdr?.kind === "ai" && statusM[1] === "verified") {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E003",
            message: `Strict blame violation: AI header '${headerBy}' cannot set 'status verified'. Remove 'status' — AI items are always proposed until verified by a human.`,
            fixLabel: "Remove illegal status",
            fixKind: "strip-status",
          });
        } else {
          diagnostics.push({
            line: lineNum,
            severity: "warning",
            code: "W005",
            message: `Header 'status ${statusM[1]}' is redundant — trust is derived automatically from 'by' + 'verified'.`,
            fixLabel: "Remove redundant status",
            fixKind: "strip-status",
          });
        }
        continue;
      }
      const dateM = /^date\s+(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
      if (dateM) {
        headerDate = dateM[1];
        continue;
      }

      if (trimmed.startsWith("@")) {
        const rawRef = trimmed.slice(1).trim();
        const parsed = parseRef(rawRef);
        if (!parsed) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E004",
            message: `Invalid Bible reference '@${rawRef}'. Examples: @ROM.8.1-4, @ISA.52.13-53.12`,
          });
        } else {
          if (parsed.canonical !== rawRef) {
            diagnostics.push({
              line: lineNum,
              severity: "warning",
              code: "W003",
              message: `Non-canonical reference '@${rawRef}' — canonical form is '@${parsed.canonical}'.`,
              fixLabel: `Normalize to @${parsed.canonical}`,
              fixKind: "normalize-ref",
            });
          }
          currentBlock = { kind: "ref", ref: parsed.canonical };
        }
        continue;
      }

      const chainM = /^chain\s+"([^"]+)"(.*)$/.exec(trimmed);
      if (chainM) {
        const { meta } = extractTrailingBracket(trimmed);
        const blame = resolveBlame(getHeader(), meta, lineNum, diagnostics);
        currentBlock = {
          kind: "chain",
          name: chainM[1],
          line: lineNum,
          endLine: lineNum,
          rel: meta?.rel ?? "see",
          blame,
          refs: [],
        };
        continue;
      }

      const ruleM = /^rule\s+"([^"]+)"(.*)$/.exec(trimmed);
      if (ruleM) {
        const { meta } = extractTrailingBracket(trimmed);
        const blame = resolveBlame(getHeader(), meta, lineNum, diagnostics);
        currentBlock = {
          kind: "rule",
          name: ruleM[1],
          line: lineNum,
          endLine: lineNum,
          blame,
          whereExpr: "",
          style: null,
          tags: [],
        };
        continue;
      }

      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E009",
        message: `Unexpected top-level statement '${trimmed}'.`,
      });
      continue;
    }

    // Indented body statements
    if (!currentBlock) {
      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E010",
        message: "Indented statement outside of an @REF, chain, or rule block.",
      });
      continue;
    }

    if (currentBlock.kind === "chain") {
      currentBlock.endLine = lineNum;
      for (const p of trimmed.split(/\s*->\s*/).map((x) => x.trim()).filter(Boolean)) {
        const parsed = parseRef(p);
        if (!parsed) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E004",
            message: `Invalid reference '${p}' in chain "${currentBlock.name}".`,
          });
        } else {
          currentBlock.refs.push(parsed.canonical);
        }
      }
      continue;
    }

    if (currentBlock.kind === "rule") {
      currentBlock.endLine = lineNum;
      if (trimmed.startsWith("where ")) {
        const expr = trimmed.slice(6).trim();
        const check = validateWhereExpression(expr);
        if (!check.ok) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E016",
            message: `Invalid where expression: ${check.error}`,
          });
        }
        currentBlock.whereExpr = expr;
        continue;
      }
      if (trimmed.startsWith("mark ")) {
        const tokens = trimmed.slice(5).trim().split(/\s+/);
        const style = tokens[0] as MarkStyle;
        if (!(MARK_STYLES as readonly string[]).includes(style)) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E011",
            message: `Unknown mark style '${style}'. Expected: ${MARK_STYLES.join(", ")}.`,
          });
        } else {
          currentBlock.style = style;
          currentBlock.tags = tokens.slice(1).filter((t) => t.startsWith("#"));
        }
        continue;
      }
      diagnostics.push({
        line: lineNum,
        severity: "error",
        code: "E012",
        message: `Inside rule "${currentBlock.name}", expected 'where <expr>' or 'mark <style>'.`,
      });
      continue;
    }

    // Inside @REF block
    const { body, meta, error: bracketErr } = extractTrailingBracket(trimmed);
    if (bracketErr) {
      diagnostics.push({ line: lineNum, severity: "error", code: "E017", message: bracketErr });
      continue;
    }
    if (meta?.invalidParts.length) {
      diagnostics.push({
        line: lineNum,
        severity: "warning",
        code: "W004",
        message: `Unrecognized metadata: ${meta.invalidParts.join(", ")}`,
      });
    }
    const blame = resolveBlame(getHeader(), meta, lineNum, diagnostics);

    if (body.startsWith("mark ")) {
      const m = /^(\S+)(?:\s+"([^"]+)")?(.*)$/.exec(body.slice(5).trim());
      if (!m || !(MARK_STYLES as readonly string[]).includes(m[1])) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          code: "E011",
          message: `Invalid mark style. Expected: ${MARK_STYLES.join(", ")}.`,
        });
        continue;
      }
      const tags = parseTagsStrict(m[3] ?? "", lineNum, diagnostics);
      artifacts.push({
        kind: "mark",
        id: `mark:${lineNum}`,
        line: lineNum,
        endLine: lineNum,
        ref: currentBlock.ref,
        style: m[1] as MarkStyle,
        quote: m[2] ?? null,
        tr: meta?.tr ?? null,
        tags,
        blame,
      });
      continue;
    }

    if (body.startsWith("xref ")) {
      const m = /^xref\s+(->|<->)\s+(.+)$/.exec(body);
      if (!m) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          code: "E013",
          message: "Malformed xref. Example: xref -> ROM.5.1, JHN.5.24 [rel parallel]",
        });
        continue;
      }
      const bidirectional = m[1] === "<->";
      const targets = m[2].split(",").map((t) => t.trim()).filter(Boolean);
      for (let ti = 0; ti < targets.length; ti++) {
        const parsed = parseRef(targets[ti]);
        if (!parsed) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E004",
            message: `Invalid cross-reference target '${targets[ti]}'.`,
          });
        } else {
          artifacts.push({
            kind: "xref",
            id: `xref:${lineNum}:${ti}`,
            line: lineNum,
            endLine: lineNum,
            from: currentBlock.ref,
            to: parsed.canonical,
            bidirectional,
            rel: meta?.rel ?? "see",
            blame,
          });
        }
      }
      continue;
    }

    // Multi-line / outline note block: `note: #tag [meta]`
    if (body === "note:" || body.startsWith("note: ")) {
      const tags = parseTagsStrict(body.slice(5), lineNum, diagnostics);
      openNote = {
        ref: currentBlock.ref,
        line: lineNum,
        endLine: lineNum,
        indent: indentLen,
        tags,
        blame,
        lines: [],
      };
      continue;
    }

    // Single-line note: `note "Text" #tag [meta]`
    if (body.startsWith("note ")) {
      const m = /^note\s+"((?:[^"\\]|\\.)*)"(.*)$/.exec(body);
      if (!m) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          code: "E014",
          message: 'Malformed note. Use `note "Text"` for 1-liners or `note:` for multi-line outlines.',
        });
        continue;
      }
      const text = m[1].replace(/\\"/g, '"');
      const tags = parseTagsStrict(m[2] ?? "", lineNum, diagnostics);
      artifacts.push({
        kind: "note",
        id: `note:${lineNum}`,
        line: lineNum,
        endLine: lineNum,
        ref: currentBlock.ref,
        text,
        inlineRefs: extractInlineRefs(text),
        tags,
        blame,
      });
      continue;
    }

    // Reading touch log: `read YYYY-MM-DD[, YYYY-MM-DD...] [plan "Church 2026"]`
    if (body.startsWith("read ")) {
      const rawDates = body
        .slice(5)
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      if (rawDates.length === 0) {
        diagnostics.push({
          line: lineNum,
          severity: "error",
          code: "E019",
          message: "Expected one or more ISO dates after 'read' (e.g. read 2026-12-15).",
        });
        continue;
      }
      for (let di = 0; di < rawDates.length; di++) {
        const dt = rawDates[di];
        if (!isIsoDate(dt)) {
          diagnostics.push({
            line: lineNum,
            severity: "error",
            code: "E019",
            message: `Invalid read date '${dt}'. Expected YYYY-MM-DD.`,
          });
        } else {
          artifacts.push({
            kind: "read",
            id: `read:${lineNum}:${di}`,
            line: lineNum,
            endLine: lineNum,
            ref: currentBlock.ref,
            date: dt,
            plan: meta?.plan ?? null,
            tr: meta?.tr ?? null,
            blame: { ...blame, date: dt },
          });
        }
      }
      continue;
    }

    diagnostics.push({
      line: lineNum,
      severity: "error",
      code: "E015",
      message: `Unknown statement '${body}'. Inside @REF, use: mark, xref, note "...", note:, or read.`,
    });
  }

  flushBlock();

  if (!headerBy) {
    diagnostics.unshift({
      line: 1,
      severity: "error",
      code: "E001",
      message: "Strict blame required: missing top-level 'by <actor>' header (e.g. 'by human:dylan').",
      fixLabel: "Add 'by human:dylan'",
      fixKind: "add-header-by",
    });
  }

  return { header: getHeader(), artifacts, chains, rules, diagnostics };
}

function formatMeta(meta: ParsedMeta): string {
  const parts: string[] = [];
  if (meta.rel) parts.push(`rel ${meta.rel}`);
  if (meta.plan) parts.push(`plan "${meta.plan}"`);
  if (meta.by) parts.push(`by ${meta.by}`);
  if (meta.verifiedBy) {
    parts.push(`verified ${meta.verifiedBy}${meta.verifiedDate ? ` ${meta.verifiedDate}` : ""}`);
  }
  if (meta.date) parts.push(`date ${meta.date}`);
  if (meta.tr) parts.push(`tr ${meta.tr}`);
  return parts.join(", ");
}

export function formatDocument(source: string): string {
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  let inMultilineNote = false;
  let noteIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const indentLen = (/^\s*/.exec(raw)?.[0] ?? "").length;
    const trimmed = raw.trim();

    if (inMultilineNote) {
      if (!trimmed) {
        let nextIndent = 0;
        for (let k = i + 1; k < lines.length; k++) {
          if (lines[k].trim()) {
            nextIndent = (/^\s*/.exec(lines[k])?.[0] ?? "").length;
            break;
          }
        }
        if (nextIndent > noteIndent) {
          out.push("");
          continue;
        }
        inMultilineNote = false;
        if (out.length > 0 && out[out.length - 1] !== "") out.push("");
        continue;
      }
      if (indentLen > noteIndent) {
        out.push(`    ${trimmed}`);
        continue;
      }
      inMultilineNote = false;
    }

    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      continue;
    }
    if (trimmed.startsWith("#")) {
      out.push(trimmed);
      continue;
    }
    if (/^(?:status|translation)\s+\S+$/.test(trimmed)) {
      // Strip deprecated top-level status or file-level translation line on canonical format
      continue;
    }
    if (/^(title|v11n|by|date)\s+/.test(trimmed)) {
      const m = /^(\S+)\s+(.+)$/.exec(trimmed)!;
      out.push(`${m[1]} ${m[2].trim()}`);
      continue;
    }
    if (trimmed.startsWith("@")) {
      const parsed = parseRef(trimmed.slice(1));
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      out.push(`@${parsed ? parsed.canonical : trimmed.slice(1).trim()}`);
      continue;
    }
    if (/^(chain|rule)\s+"/.test(trimmed)) {
      const { body, meta } = extractTrailingBracket(trimmed);
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      const fmtMeta = meta ? formatMeta(meta) : "";
      out.push(fmtMeta ? `${body} [${fmtMeta}]` : body);
      continue;
    }
    if (trimmed.startsWith("note:")) {
      const { body, meta } = extractTrailingBracket(trimmed);
      const fmtMeta = meta ? formatMeta(meta) : "";
      out.push(fmtMeta ? `  ${body} [${fmtMeta}]` : `  ${body}`);
      inMultilineNote = true;
      noteIndent = indentLen;
      continue;
    }
    if (trimmed.startsWith("xref ")) {
      const { body, meta } = extractTrailingBracket(trimmed);
      const xm = /^xref\s+(->|<->)\s+(.+)$/.exec(body);
      if (xm) {
        const canonTargets = xm[2]
          .split(",")
          .map((t) => parseRef(t.trim())?.canonical ?? t.trim())
          .join(", ");
        const fmtMeta = meta ? formatMeta(meta) : "";
        out.push(`  xref ${xm[1]} ${canonTargets}${fmtMeta ? ` [${fmtMeta}]` : ""}`);
        continue;
      }
    }
    if (trimmed.includes("->") && !trimmed.startsWith("note ") && !trimmed.startsWith("where ")) {
      const canonChain = trimmed
        .split(/\s*->\s*/)
        .map((t) => parseRef(t.trim())?.canonical ?? t.trim())
        .join(" -> ");
      out.push(`  ${canonChain}`);
      continue;
    }
    const { body, meta } = extractTrailingBracket(trimmed);
    const fmtMeta = meta ? formatMeta(meta) : "";
    out.push(fmtMeta ? `  ${body} [${fmtMeta}]` : `  ${body}`);
  }
  return out.join("\n").trim() + "\n";
}

// ---------------------------------------------------------------------------
// True 2-Way GUI ↔ Source Mutations (Toggle/Replace/Delete + Verify)
// ---------------------------------------------------------------------------

const TODAY = "2026-12-15";

function insertIntoRefBlock(source: string, ref: string, stmt: string): string {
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
  actor = "human:dylan",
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

export function applyGuiPhraseMarkToSource(
  source: string,
  ref: string,
  style: MarkStyle,
  phrase: string,
  actor = "human:dylan",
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
  const { body, meta } = extractTrailingBracket(origHeader.trim());
  const fmtMeta = meta ? formatMeta(meta) : "";
  const metaStr = fmtMeta ? ` [${fmtMeta}]` : "";

  // Preserve existing #tags from the original note header
  const existingTags: string[] = [];
  const afterQuoteOrColon = body.startsWith("note:")
    ? body.slice(5)
    : body.replace(/^note\s+"(?:[^"\\]|\\.)*"/, "");
  for (const tok of afterQuoteOrColon.split(/\s+/).filter((t) => t.startsWith("#"))) {
    existingTags.push(tok);
  }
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
  actor = "human:dylan",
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
  actor = "human:dylan",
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
      const { body, meta } = extractTrailingBracket(line);
      const fmtMeta = meta ? formatMeta(meta) : "";
      lines[idx] = `  ${body}, ${date}${fmtMeta ? ` [${fmtMeta}]` : ""}`;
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

export function applyInlineInputToSource(
  source: string,
  ref: string,
  rawInput: string,
  actor = "human:dylan",
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return source;
  const doc = parseDocument(source);
  const needBy = doc.header.by !== actor;

  const chainM = /^chain\s+"?([^"]+)"?$/i.exec(trimmed);
  if (chainM) {
    return appendRefToChainInSource(source, chainM[1], ref, actor);
  }
  if (/^read\s+/i.test(trimmed)) {
    const { body, meta } = extractTrailingBracket(trimmed);
    const dates = body
      .slice(5)
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    if (dates.length === 1 && isIsoDate(dates[0]) && !meta?.by) {
      return applyGuiReadToSource(source, ref, dates[0], meta?.plan ?? null, actor);
    }
    const suffix = needBy && !meta?.by ? ` [by ${actor}]` : "";
    return insertIntoRefBlock(source, ref, `  ${trimmed}${suffix}`);
  }
  if (/^(mark|xref|note)\s+/i.test(trimmed)) {
    const hasBracket = /\[[^\]]+\]\s*$/.test(trimmed);
    const suffix = needBy && !hasBracket ? ` [by ${actor}]` : "";
    return insertIntoRefBlock(source, ref, `  ${trimmed}${suffix}`);
  }
  if (/^(->|<->)\s+/.test(trimmed)) {
    const hasBracket = /\[[^\]]+\]\s*$/.test(trimmed);
    const suffix = needBy && !hasBracket ? ` [by ${actor}]` : "";
    return insertIntoRefBlock(source, ref, `  xref ${trimmed}${suffix}`);
  }
  const tags: string[] = [];
  const cleanText = trimmed
    .replace(/(?:^|\s)(#[a-zA-Z0-9_-]+)(?=\s|$)/g, (_, tag) => {
      tags.push(tag);
      return "";
    })
    .trim();
  const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
  const meta = needBy ? ` [by ${actor}]` : "";
  if (cleanText.includes('"') || cleanText.includes("\n")) {
    const bodyLines = cleanText
      .split(/\r?\n/)
      .map((l) => `    ${l.trim()}`)
      .join("\n");
    return insertIntoRefBlock(source, ref, `  note:${tagStr}${meta}\n${bodyLines}`);
  }
  return insertIntoRefBlock(source, ref, `  note "${cleanText || trimmed}"${tagStr}${meta}`);
}

export function verifyLineInSource(
  source: string,
  lineNum: number,
  verifier = "human:dylan",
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
  actor = "human:dylan",
): string {
  const cleanName = ruleName.trim().replace(/"/g, "'") || "Custom Study Layer";
  const cleanWhere = whereExpr.trim();
  if (!cleanWhere) return source;
  const doc = parseDocument(source);
  const meta = doc.header.by !== actor ? ` [by ${actor}]` : "";
  return `${source.trimEnd()}\n\nrule "${cleanName}"${meta}\n  where ${cleanWhere}\n  mark ${style}\n`;
}

export function applyDiagnosticFix(source: string, diag: Diagnostic): string {
  const lines = source.split(/\r?\n/);
  if (diag.fixKind === "add-header-by") {
    return `by human:dylan\n${source}`;
  }
  if (diag.fixKind === "strip-status") {
    const idx = Math.max(0, diag.line - 1);
    const line = lines[idx] ?? "";
    if (/^status\s+\S+$/.test(line.trim())) {
      lines.splice(idx, 1);
      return lines.join("\n");
    }
    const bm = /\s*\[([^\]]+)\]\s*$/.exec(line);
    if (bm) {
      const kept = bm[1]
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p && !/^status\s+/.test(p));
      lines[idx] = kept.length > 0 ? `${line.slice(0, bm.index)} [${kept.join(", ")}]` : line.slice(0, bm.index);
      return lines.join("\n");
    }
  }
  if (diag.fixKind === "strip-translation") {
    const idx = Math.max(0, diag.line - 1);
    const line = lines[idx] ?? "";
    if (/^translation\s+\S+$/.test(line.trim())) {
      lines.splice(idx, 1);
      return lines.join("\n");
    }
  }
  if (diag.fixKind === "normalize-ref") {
    return formatDocument(source);
  }
  return source;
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
