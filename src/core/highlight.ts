import { AT_REF_PATTERN, parseRef } from "./bible";
import { isWasmReady } from "./wasm-bridge";

export type TokenKind =
  | "plain"
  | "comment"
  | "header-kw"
  | "anchor"
  | "kw"
  | "op"
  | "ref"
  | "strongs"
  | "string"
  | "regex"
  | "tag"
  | "style-gold"
  | "style-blue"
  | "style-green"
  | "style-pink"
  | "style-purple"
  | "style-orange"
  | "style-underline"
  | "bracket"
  | "blame-ai"
  | "blame-human"
  | "blame-source"
  | "date";

export interface HighlightToken {
  readonly kind: TokenKind;
  readonly text: string;
}

const STYLE_WORDS = new Set(["gold", "blue", "green", "pink", "purple", "orange", "underline"]);
const HEADER_KWS = new Set(["title", "v11n", "by", "status", "date"]);
const STMT_KWS = new Set(["mark", "xref", "note", "read", "chain", "rule", "where", "tag", "rel", "plan", "tr", "verified"]);
const QUERY_OPS = new Set(["in", "and", "or", "not", "group"]);

// Single-pass deterministic regex tokenizer for syntax highlighting
const MASTER_RE = new RegExp(
  `("(?:[^"\\\\]|\\\\.)*")|(\\/(?:[^/\\\\]|\\\\.)+\\/[gimsuy]*)|(${AT_REF_PATTERN})|(\\b(?:ai|human|source|group|rule):[A-Za-z0-9._-]+\\b)|(\\b\\d{4}-\\d{2}-\\d{2}\\b)|(\\b[GH]\\d{1,5}\\b)|(\\b[1-3]?[A-Z]{2,3}\\.\\d+(?:\\.\\d+(?:-\\d+(?:\\.\\d+)?)?)?\\b)|(#[A-Za-z][A-Za-z0-9_-]*)|(<->|->|--|!=|[=~])|(\\[|\\])|(\\bnote:|\\b[A-Za-z][A-Za-z0-9_-]*\\b)`,
  "g",
);

function splitComment(line: string): { code: string; comment: string } {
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
        return { code: line.slice(0, i), comment: line.slice(i) };
      }
    }
  }
  return { code: line, comment: "" };
}

export function tokenizeScriptLine(line: string): readonly HighlightToken[] {
  const { code, comment } = splitComment(line);
  const tokens: HighlightToken[] = [];
  const isTopLevel = !/^\s+/.test(line);
  // Parse full top-level `@...` line as a single Bible ref anchor (e.g. `@HAG 1 5`, `@1 Cor 13 4-7`)
  if (isTopLevel && code.startsWith("@") && isWasmReady()) {
    const trimmedAnchor = code.trimEnd();
    const rawRef = trimmedAnchor.slice(1).trim();
    if (rawRef && parseRef(rawRef)) {
      tokens.push({ kind: "anchor", text: trimmedAnchor });
      if (trimmedAnchor.length < code.length) {
        tokens.push({ kind: "plain", text: code.slice(trimmedAnchor.length) });
      }
      if (comment) tokens.push({ kind: "comment", text: comment });
      return tokens;
    }
  }
  let last = 0;
  let firstWordSeen = false;
  let prevKeyword = "";
  let prevWordLower = "";

  for (const m of code.matchAll(MASTER_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      tokens.push({ kind: "plain", text: code.slice(last, idx) });
    }
    const text = m[0];
    let kind: TokenKind = "plain";

    if (m[1]) {
      kind = "string";
    } else if (m[2]) {
      kind = "regex";
    } else if (m[3]) {
      kind = "anchor";
    } else if (m[4]) {
      if (text.startsWith("ai:")) kind = "blame-ai";
      else if (text.startsWith("human:")) kind = "blame-human";
      else kind = "blame-source";
    } else if (m[5]) {
      kind = "date";
    } else if (m[6]) {
      kind = "strongs";
    } else if (m[7]) {
      kind = "ref";
    } else if (m[8]) {
      kind = "tag";
    } else if (m[9]) {
      kind = "op";
    } else if (m[10]) {
      kind = "bracket";
    } else if (m[11]) {
      const lower = text.toLowerCase();
      if (lower === "note:") {
        kind = "kw";
        prevKeyword = "note";
      } else if (!firstWordSeen && isTopLevel && HEADER_KWS.has(lower)) {
        kind = "header-kw";
        prevKeyword = lower;
      } else if (STMT_KWS.has(lower) && (prevKeyword !== "status" || lower === "verified")) {
        kind = lower === "verified" ? "blame-human" : "kw";
        prevKeyword = lower;
      } else if (lower === "by" || lower === "status") {
        kind = "header-kw";
        prevKeyword = lower;
      } else if (prevKeyword === "status" && (lower === "proposed" || lower === "draft")) {
        kind = "blame-ai";
      } else if (prevKeyword === "status" && lower === "verified") {
        kind = "blame-human";
      } else if (prevKeyword === "mark" && STYLE_WORDS.has(lower)) {
        kind = `style-${lower}` as TokenKind;
      } else if (prevKeyword === "where" && lower === "has") {
        kind = "kw";
      } else if (prevKeyword === "where" && prevWordLower === "has" && lower === "no") {
        kind = "op";
      } else if (QUERY_OPS.has(lower)) {
        kind = "op";
      } else if (text === "BSB" || text === "KJV" || text === "OT" || text === "NT" || text === "DC") {
        kind = "ref";
      }
      prevWordLower = lower;
      firstWordSeen = true;
    } else {
      prevWordLower = "";
    }

    tokens.push({ kind, text });
    last = idx + text.length;
  }

  if (last < code.length) {
    tokens.push({ kind: "plain", text: code.slice(last) });
  }
  if (comment) {
    tokens.push({ kind: "comment", text: comment });
  }
  return tokens;
}

const NOTE_BODY_REF_RE = new RegExp(`(\\[\\[[^\\]]+\\]\\])|(${AT_REF_PATTERN})`, "g");

/**
 * Highlights an indented prose line inside a `note:` block without coloring English words
 * like `and`, `or`, `mark`, `read`, or `"quoted Scripture"` as `.leaf` code syntax.
 * Only intentional Scripture links (`[[REF]]` and valid `@REF`) are highlighted.
 */
export function tokenizeNoteBodyLine(line: string): readonly HighlightToken[] {
  if (!line) return [];
  const tokens: HighlightToken[] = [];
  let last = 0;
  for (const m of line.matchAll(NOTE_BODY_REF_RE)) {
    const idx = m.index ?? 0;
    if (m[2]) {
      if (idx > 0 && /[A-Za-z0-9._%+-]/.test(line[idx - 1])) continue;
      const rawRef = m[2].slice(1);
      const parsed = parseRef(rawRef);
      if (!parsed || (parsed.chapter === null && !/^[1-3]?[A-Z]{2,3}$/.test(rawRef))) continue;
    }
    if (idx > last) {
      tokens.push({ kind: "plain", text: line.slice(last, idx) });
    }
    if (m[1]) {
      const inner = m[1].slice(2, -2);
      if (parseRef(inner)) {
        tokens.push({ kind: "bracket", text: "[[" });
        tokens.push({ kind: "ref", text: inner });
        tokens.push({ kind: "bracket", text: "]]" });
      } else {
        tokens.push({ kind: "plain", text: m[1] });
      }
    } else if (m[2]) {
      tokens.push({ kind: "anchor", text: m[2] });
    }
    last = idx + m[0].length;
  }
  if (last < line.length) {
    tokens.push({ kind: "plain", text: line.slice(last) });
  }
  return tokens;
}

export function tokenizeScript(
  source: string,
  initialNoteState?: { readonly inNote: boolean; readonly noteIndent: number },
): ReadonlyArray<readonly HighlightToken[]> {
  const lines = source.split(/\r?\n/);
  const result: Array<readonly HighlightToken[]> = new Array(lines.length);
  let inNote = initialNoteState?.inNote ?? false;
  let noteIndent = initialNoteState?.noteIndent ?? 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;

    if (inNote) {
      if (trimmed.length === 0) {
        let nextIndent = 0;
        for (let k = i + 1; k < lines.length; k++) {
          if (lines[k].trim().length > 0) {
            nextIndent = lines[k].length - lines[k].trimStart().length;
            break;
          }
        }
        if (nextIndent > noteIndent) {
          result[i] = [];
          continue;
        }
        inNote = false;
      } else if (indent > noteIndent) {
        result[i] = tokenizeNoteBodyLine(line);
        continue;
      } else {
        inNote = false;
      }
    }

    result[i] = /^-\s+\S/.test(trimmed) ? tokenizeNoteBodyLine(line) : tokenizeScriptLine(line);
    if (/^note\s*:(?:\s|$)/i.test(trimmed)) {
      inNote = true;
      noteIndent = indent;
    }
  }
  return result;
}

const QL_TARGETS = new Set(["verses", "marks", "xrefs", "notes", "reads", "artifacts", "chains", "chapters"]);
const QL_KWS = new Set(["where", "group", "order", "limit", "asc", "desc"]);
const QL_OPS = new Set(["and", "or", "not", "in", "contains"]);
const QL_FIELDS = new Set([
  "ref",
  "from",
  "to",
  "links",
  "scope",
  "strongs",
  "has",
  "text",
  "word",
  "entity",
  "testament",
  "section",
  "book",
  "by",
  "actor",
  "verified",
  "trusted",
  "style",
  "tag",
  "rel",
  "plan",
  "tr",
  "date",
  "kind",
  "file",
  "bidirectional",
]);

const QL_RE =
  /("(?:[^"\\]|\\.)*")|(\/(?:[^/\\]|\\.)+\/[gimsuy]*)|(\b(?:ai|human|source|group|rule):[A-Za-z0-9._*-]+\b)|(\b\d{4}-\d{2}-(?:\d{2}|\*)|\b\d{4}-\*)|(\b[GH]\d{1,5}\b)|(\b(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?\b)|(#[A-Za-z][A-Za-z0-9_-]*)|(<->|->|--|!=|!~|>=|<=|[=~<>()])|(\b(?:text|word)\[[A-Za-z0-9_-]{2,12}\])|(\b[A-Za-z][A-Za-z0-9_-]*\b)/gi;

/**
 * Highlights live Omnibox QL queries (`verses where ref in ROM and strongs = G5485 group by book`)
 * as well as `#tags`, Strong's codes, actors, and canonical refs.
 */
export function tokenizeQueryInput(input: string): readonly HighlightToken[] {
  if (!input) return [];
  const out: HighlightToken[] = [];
  let last = 0;
  let tokenIdx = 0;
  let prevWordLower = "";

  for (const m of input.matchAll(QL_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: "plain", text: input.slice(last, idx) });
    const text = m[0];
    let kind: TokenKind = "plain";

    if (m[1]) {
      kind = "string";
      prevWordLower = "";
    } else if (m[2]) {
      kind = "regex";
      prevWordLower = "";
    } else if (m[3]) {
      if (text.toLowerCase().startsWith("ai:")) kind = "blame-ai";
      else if (text.toLowerCase().startsWith("human:")) kind = "blame-human";
      else kind = "blame-source";
      prevWordLower = "";
    } else if (m[4]) {
      kind = "date";
      prevWordLower = "";
    } else if (m[5]) {
      kind = "strongs";
      prevWordLower = "";
    } else if (m[6]) {
      kind = "ref";
      prevWordLower = "";
    } else if (m[7]) {
      kind = "tag";
      prevWordLower = "";
    } else if (m[8]) {
      kind = "op";
      prevWordLower = "";
    } else if (m[9]) {
      kind = "kw";
      prevWordLower = "";
    } else if (m[10]) {
      const lower = text.toLowerCase();
      if (tokenIdx === 0 && QL_TARGETS.has(lower)) kind = "anchor";
      else if (QL_KWS.has(lower)) kind = "header-kw";
      else if (QL_OPS.has(lower) || (prevWordLower === "has" && lower === "no")) kind = "op";
      else if (QL_FIELDS.has(lower)) kind = "kw";
      else if (STYLE_WORDS.has(lower)) kind = `style-${lower}` as TokenKind;
      else if (
        text === "OT" ||
        text === "NT" ||
        text === "DC" ||
        text === "BSB" ||
        text === "KJV" ||
        /^(ROM|GEN|PSA|ISA|JHN|GAL|REV|MAT|MRK|LUK|ACT|EPH|PHP|COL|HEB|TOB|JDT|ESG|WIS|SIR|BAR|LJE|S3Y|SUS|BEL|1MA|2MA|1ES|MAN|PS2|3MA|2ES|4MA|DAG)$/i.test(text)
      ) {
        kind = "ref";
      }
      prevWordLower = lower;
    }

    out.push({ kind, text });
    last = idx + text.length;
    tokenIdx++;
  }

  if (last < input.length) out.push({ kind: "plain", text: input.slice(last) });
  return out;
}

/**
 * Highlights live Passage Omnibox input (`/mark`, `mark blue "..."`, `-> ROM.5.1`, `#tag`, `[by ...]`, `read 2026-12-15`).
 * Plain prose stays calm uncolored text except for inline `#tags` and `[[REF]]` links.
 */
export function tokenizeInlineInput(input: string): readonly HighlightToken[] {
  if (!input) return [];
  const trimmed = input.trimStart();
  if (trimmed.startsWith("/")) {
    const m = /^(\s*)(\/[a-z]*)(.*)$/i.exec(input);
    if (m) {
      const toks: HighlightToken[] = [];
      if (m[1]) toks.push({ kind: "plain", text: m[1] });
      toks.push({ kind: "anchor", text: m[2] });
      if (m[3]) toks.push({ kind: "plain", text: m[3] });
      return toks;
    }
  }
  const isStructuredCmd =
    /^(?:->|<->)(?:\s|$)/.test(trimmed) ||
    /^(?:xref|chain)(?:\s|$)/i.test(trimmed) ||
    /^mark(?:\s+(?:gold|blue|green|pink|purple|orange|underline|yellow|red|violet|teal|")|$)/i.test(trimmed) ||
    /^read(?:\s+(?:\d|today|yesterday)|$)/i.test(trimmed) ||
    /^note(?::|\s+"|$)/i.test(trimmed);
  if (isStructuredCmd) {
    return tokenizeScriptLine(`  ${input}`).map((t, i) =>
      i === 0 && t.text.startsWith("  ") ? { ...t, text: t.text.slice(2) } : t,
    );
  }
  // Plain note prose: highlight only inline `#tags`, `[[REFs]]`, `@Refs`, and trailing `[meta]`
  const inlineRe = new RegExp(
    `(\\[\\[[^\\]]+\\]\\])|(${AT_REF_PATTERN})|(#[A-Za-z][A-Za-z0-9_-]*)|(\\[(?:by|rel|verified|plan|date)[^\\]]*\\])`,
    "g",
  );
  const out: HighlightToken[] = [];
  let last = 0;
  for (const m of input.matchAll(inlineRe)) {
    const idx = m.index ?? 0;
    if (m[2]) {
      // Skip emails and invalid `@word` tokens in plain note prose
      if (idx > 0 && /[A-Za-z0-9._%+-]/.test(input[idx - 1])) continue;
      const rawRef = m[2].slice(1);
      const parsed = parseRef(rawRef);
      if (!parsed || (parsed.chapter === null && !/^[1-3]?[A-Z]{2,3}$/.test(rawRef))) continue;
    }
    if (idx > last) out.push({ kind: "plain", text: input.slice(last, idx) });
    if (m[1]) out.push({ kind: "ref", text: m[1] });
    else if (m[2]) out.push({ kind: "anchor", text: m[2] });
    else if (m[3]) out.push({ kind: "tag", text: m[3] });
    else if (m[4]) out.push(...tokenizeScriptLine(`  ${m[4]}`).map((t, i) => (i === 0 ? { ...t, text: t.text.trimStart() } : t)));
    last = idx + m[0].length;
  }
  if (last < input.length) out.push({ kind: "plain", text: input.slice(last) });
  return out;
}

export type JsonTokenKind = "plain" | "key" | "string" | "number" | "bool" | "null" | "punct";

export interface JsonToken {
  readonly kind: JsonTokenKind;
  readonly text: string;
}

const JSON_RE =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b|([{}[\],:])/g;

export function tokenizeJson(json: string): readonly JsonToken[] {
  const out: JsonToken[] = [];
  let last = 0;
  for (const m of json.matchAll(JSON_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: "plain", text: json.slice(last, idx) });
    if (m[1]) {
      out.push({ kind: m[2] ? "key" : "string", text: m[1] });
      if (m[2]) out.push({ kind: "punct", text: m[2] });
    } else if (m[3]) {
      out.push({ kind: "number", text: m[3] });
    } else if (m[4]) {
      out.push({ kind: "bool", text: m[4] });
    } else if (m[5]) {
      out.push({ kind: "null", text: m[5] });
    } else if (m[6]) {
      out.push({ kind: "punct", text: m[6] });
    }
    last = idx + m[0].length;
  }
  if (last < json.length) out.push({ kind: "plain", text: json.slice(last) });
  return out;
}
