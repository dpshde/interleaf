/**
 * Pure, zero-dependency VS Code–grade Find & Replace engine with full Regex support
 * for the Raw `.leaf` workspace.
 *
 * - Supports Match Case (`Aa`), Whole Word (`\b`), Regular Expression (`.*`),
 *   multiline `^`/`$` anchors, capture-group replacements (`$1`, `$&`, `$$`, `\n`, `\t`),
 *   literal `$` preservation when regex is off, and infinite-loop protection on zero-length matches.
 */

export interface FindReplaceOptions {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly useRegex: boolean;
}

export interface FindMatch {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
}

export interface FindResult {
  readonly matches: readonly FindMatch[];
  readonly truncated: boolean;
  readonly error: string | null;
}

export interface ReplaceAllResult {
  readonly text: string;
  readonly count: number;
  readonly error: string | null;
}

export function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wrapWholeWord(pattern: string, rawQuery: string, useRegex: boolean): string {
  if (!useRegex) {
    const startsWord = /^\w/.test(rawQuery);
    const endsWord = /\w$/.test(rawQuery);
    const left = startsWord ? "\\b" : "(?:^|(?<=\\s|[\\[\\](),\"']))";
    const right = endsWord ? "\\b" : "(?:$|(?=\\s|[\\[\\](),\"']))";
    return `${left}(?:${pattern})${right}`;
  }
  return `\\b(?:${pattern})\\b`;
}

export function compileFindRegex(
  opts: FindReplaceOptions,
): { readonly regex: RegExp | null; readonly error: string | null } {
  if (!opts.query) return { regex: null, error: null };
  const base = opts.useRegex ? opts.query : escapeRegexLiteral(opts.query);
  const pattern = opts.wholeWord ? wrapWholeWord(base, opts.query, opts.useRegex) : base;
  const flags = opts.caseSensitive ? "gm" : "gim";
  try {
    return { regex: new RegExp(pattern, flags), error: null };
  } catch (err) {
    return {
      regex: null,
      error: err instanceof Error ? err.message : "Invalid regular expression",
    };
  }
}

/**
 * Unescapes VS Code–style escape sequences (`\n`, `\r`, `\t`, `\\`) inside a regex replacement string
 * while preserving `$1`, `$&`, `$$`, etc. for `String.prototype.replace`.
 */
function expandRegexReplacementEscapes(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n") {
        out += "\n";
        i++;
        continue;
      }
      if (next === "t") {
        out += "\t";
        i++;
        continue;
      }
      if (next === "r") {
        out += "\r";
        i++;
        continue;
      }
      if (next === "\\") {
        out += "\\";
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

let cachedLineOffsetsText = "";
let cachedLineOffsets: Int32Array = new Int32Array([0]);

/**
 * Computes (and memoizes for the active text) the 0-based UTF-16 offset of every line start.
 * Allows O(log L) offset->line lookup and O(1) windowed line slicing even on 40+ MB `.leaf` files.
 */
export function getLineStartOffsets(text: string): Int32Array {
  if (text === cachedLineOffsetsText) return cachedLineOffsets;
  // Use native `indexOf("\n")` (SIMD memchr in JSC/V8) instead of a per-char loop.
  let lineCount = 1;
  let pos = 0;
  while ((pos = text.indexOf("\n", pos)) !== -1) {
    lineCount++;
    pos++;
  }
  const offsets = new Int32Array(lineCount);
  let idx = 1;
  pos = 0;
  while ((pos = text.indexOf("\n", pos)) !== -1) {
    offsets[idx++] = pos + 1;
    pos++;
  }
  cachedLineOffsetsText = text;
  cachedLineOffsets = offsets;
  return offsets;
}

let cachedFindText = "";
let cachedFindKey = "";
let cachedFindResult: FindResult | null = null;

export function findAllMatches(
  text: string,
  opts: FindReplaceOptions,
  limit = 10_000,
): FindResult {
  if (!opts.query) {
    return { matches: [], truncated: false, error: null };
  }
  const key = `${opts.caseSensitive ? 1 : 0}:${opts.wholeWord ? 1 : 0}:${opts.useRegex ? 1 : 0}:${limit}:${opts.query}`;
  if (cachedFindResult && cachedFindText === text && cachedFindKey === key) {
    return cachedFindResult;
  }
  const { regex, error } = compileFindRegex(opts);
  if (error || !regex) {
    return { matches: [], truncated: false, error };
  }

  // Precompute line start offsets once for O(log L) line/col mapping.
  const lineStarts = getLineStartOffsets(text);
  const locate = (offset: number): { line: number; col: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - lineStarts[lo] + 1 };
  };

  const matches: FindMatch[] = [];
  let truncated = false;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    const loc = locate(start);
    matches.push({ start, end, line: loc.line, col: loc.col });
    if (m[0].length === 0) {
      if (regex.lastIndex >= text.length) break;
      regex.lastIndex += 1;
    }
  }
  const result: FindResult = { matches, truncated, error: null };
  cachedFindText = text;
  cachedFindKey = key;
  cachedFindResult = result;
  return result;
}

export function replaceMatchAt(
  text: string,
  match: FindMatch,
  replacement: string,
  opts: FindReplaceOptions,
): { readonly text: string; readonly nextCursor: number; readonly error: string | null } {
  let repText = replacement;
  if (opts.useRegex) {
    const { regex, error } = compileFindRegex(opts);
    if (error || !regex) return { text, nextCursor: match.start, error };
    const singleFlags = opts.caseSensitive ? "m" : "im";
    const single = new RegExp(regex.source, singleFlags);
    const slice = text.slice(match.start, match.end);
    repText = slice.replace(single, expandRegexReplacementEscapes(replacement));
  }
  const next = text.slice(0, match.start) + repText + text.slice(match.end);
  return { text: next, nextCursor: match.start + repText.length, error: null };
}

export function replaceAllMatches(
  text: string,
  replacement: string,
  opts: FindReplaceOptions,
): ReplaceAllResult {
  if (!opts.query) return { text, count: 0, error: null };
  const { regex, error } = compileFindRegex(opts);
  if (error || !regex) return { text, count: 0, error };

  const expandedRep = opts.useRegex ? expandRegexReplacementEscapes(replacement) : replacement;
  const singleFlags = opts.caseSensitive ? "m" : "im";
  const singleRegex = opts.useRegex ? new RegExp(regex.source, singleFlags) : null;

  let count = 0;
  let out = "";
  let lastEnd = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    out += text.slice(lastEnd, start);
    if (singleRegex) {
      out += m[0].replace(singleRegex, expandedRep);
    } else {
      out += expandedRep;
    }
    count++;
    lastEnd = end;
    if (m[0].length === 0) {
      if (regex.lastIndex >= text.length) break;
      regex.lastIndex += 1;
    }
  }
  if (count === 0) return { text, count: 0, error: null };
  out += text.slice(lastEnd);
  return { text: out, count, error: null };
}
