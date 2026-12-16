/**
 * Shared, zero-dependency, deterministic `.leaf` diff engine.
 *
 * Powers both the Reader's History tab and the optional `/graph` extra view:
 * - Line-level LCS diff with 1-based old/new line numbers
 * - Paired word-level inline change spans for edited lines
 * - Unified hunk grouping with configurable context
 * - Token intersection with `tokenizeScriptLine` for Paper/Ink syntax coloring
 */

import { tokenizeScriptLine, type HighlightToken, type TokenKind } from "./highlight";

export interface DiffInlineSpan {
  readonly text: string;
  readonly changed: boolean;
}

export interface DiffLine {
  readonly kind: "context" | "add" | "del";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly inlineSpans?: readonly DiffInlineSpan[];
}

export interface DiffHunk {
  readonly header: string;
  readonly lines: readonly DiffLine[];
}

export interface DiffSummary {
  readonly lines: readonly DiffLine[];
  readonly hunks: readonly DiffHunk[];
  readonly added: number;
  readonly removed: number;
}

export interface StyledDiffSegment {
  readonly text: string;
  readonly tokenKind: TokenKind;
  readonly changed: boolean;
}

function splitWordUnits(text: string): string[] {
  return text.match(/\s+|[^\s\w]+|\w+/g) ?? [];
}

/** Computes word-level changed spans between a removed line and its paired added line. */
function pairInlineSpans(before: string, after: string): {
  readonly delSpans: readonly DiffInlineSpan[];
  readonly addSpans: readonly DiffInlineSpan[];
} | null {
  const a = splitWordUnits(before);
  const b = splitWordUnits(after);
  if (a.length === 0 || b.length === 0) return null;

  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) {
    suf++;
  }

  // Only show inline highlights when the lines share meaningful context
  if (pre === 0 && suf === 0) return null;

  const build = (units: string[]): DiffInlineSpan[] => {
    const out: DiffInlineSpan[] = [];
    const preText = units.slice(0, pre).join("");
    const midText = units.slice(pre, units.length - suf).join("");
    const sufText = suf > 0 ? units.slice(units.length - suf).join("") : "";
    if (preText) out.push({ text: preText, changed: false });
    if (midText) out.push({ text: midText, changed: true });
    if (sufText) out.push({ text: sufText, changed: false });
    return out;
  };

  return { delSpans: build(a), addSpans: build(b) };
}

/** Deterministic line-level LCS diff with 1-based line numbers and word-level edit spans. */
export function computeLineDiff(before: string, after: string): readonly DiffLine[] {
  const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
  const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const raw: { kind: "context" | "add" | "del"; text: string; oldLine: number | null; newLine: number | null; inlineSpans?: readonly DiffInlineSpan[] }[] = [];

  let oldNo = 1;
  let newNo = 1;
  for (let i = 0; i < prefix; i++) {
    raw.push({ kind: "context", text: a[i], oldLine: oldNo++, newLine: newNo++ });
  }

  if (aMid.length * bMid.length > 250_000) {
    for (const line of aMid) raw.push({ kind: "del", text: line, oldLine: oldNo++, newLine: null });
    for (const line of bMid) raw.push({ kind: "add", text: line, oldLine: null, newLine: newNo++ });
  } else {
    const m = aMid.length;
    const n = bMid.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        raw.push({ kind: "context", text: aMid[i++], oldLine: oldNo++, newLine: newNo++ });
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        raw.push({ kind: "del", text: aMid[i++], oldLine: oldNo++, newLine: null });
      } else {
        raw.push({ kind: "add", text: bMid[j++], oldLine: null, newLine: newNo++ });
      }
    }
    while (i < m) raw.push({ kind: "del", text: aMid[i++], oldLine: oldNo++, newLine: null });
    while (j < n) raw.push({ kind: "add", text: bMid[j++], oldLine: null, newLine: newNo++ });
  }

  for (let i = a.length - suffix; i < a.length; i++) {
    raw.push({ kind: "context", text: a[i], oldLine: oldNo++, newLine: newNo++ });
  }

  // Pair contiguous del/add runs 1:1 to attach crisp inline word-level change spans
  let idx = 0;
  while (idx < raw.length) {
    if (raw[idx].kind !== "del") {
      idx++;
      continue;
    }
    const delStart = idx;
    while (idx < raw.length && raw[idx].kind === "del") idx++;
    const addStart = idx;
    while (idx < raw.length && raw[idx].kind === "add") idx++;
    const pairCount = Math.min(addStart - delStart, idx - addStart);
    for (let k = 0; k < pairCount; k++) {
      const paired = pairInlineSpans(raw[delStart + k].text, raw[addStart + k].text);
      if (paired) {
        raw[delStart + k].inlineSpans = paired.delSpans;
        raw[addStart + k].inlineSpans = paired.addSpans;
      }
    }
  }

  return raw;
}

/** Groups changed diff lines into unified hunks with `contextLines` of surrounding context. */
export function buildDiffHunks(lines: readonly DiffLine[], contextLines = 2): readonly DiffHunk[] {
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].kind === "context") continue;
    const start = Math.max(0, i - contextLines);
    const end = Math.min(lines.length - 1, i + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) prev.end = Math.max(prev.end, end);
    else ranges.push({ start, end });
  }

  return ranges.map(({ start, end }) => {
    const slice = lines.slice(start, end + 1);
    const firstOld = slice.find((l) => l.oldLine !== null)?.oldLine ?? 0;
    const firstNew = slice.find((l) => l.newLine !== null)?.newLine ?? 0;
    const oldCount = slice.filter((l) => l.oldLine !== null).length;
    const newCount = slice.filter((l) => l.newLine !== null).length;
    return {
      header: `@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`,
      lines: slice,
    };
  });
}

export function summarizeDiff(before: string, after: string, contextLines = 2): DiffSummary {
  const lines = computeLineDiff(before, after);
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === "add") added++;
    else if (l.kind === "del") removed++;
  }
  return { lines, hunks: buildDiffHunks(lines, contextLines), added, removed };
}

/**
 * Intersects `.leaf` syntax tokens with optional inline word-change spans so every
 * diff line keeps Paper/Ink syntax highlighting AND crisp word-level change emphasis.
 */
export function styleLeafDiffLine(
  line: DiffLine,
  tokenize: (text: string) => readonly HighlightToken[] = tokenizeScriptLine,
): readonly StyledDiffSegment[] {
  const tokens = tokenize(line.text);
  if (!line.inlineSpans || line.inlineSpans.length === 0) {
    return tokens.map((t) => ({ text: t.text, tokenKind: t.kind, changed: false }));
  }

  const out: StyledDiffSegment[] = [];
  let spanIdx = 0;
  let spanOff = 0;

  for (const tok of tokens) {
    let tokOff = 0;
    while (tokOff < tok.text.length && spanIdx < line.inlineSpans.length) {
      const span = line.inlineSpans[spanIdx];
      const take = Math.min(tok.text.length - tokOff, span.text.length - spanOff);
      if (take > 0) {
        out.push({
          text: tok.text.slice(tokOff, tokOff + take),
          tokenKind: tok.kind,
          changed: span.changed,
        });
      }
      tokOff += take;
      spanOff += take;
      if (spanOff >= span.text.length) {
        spanIdx++;
        spanOff = 0;
      }
    }
    if (tokOff < tok.text.length) {
      out.push({ text: tok.text.slice(tokOff), tokenKind: tok.kind, changed: false });
    }
  }
  return out;
}
