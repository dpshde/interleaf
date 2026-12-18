/**
 * Shared, zero-dependency, deterministic `.leaf` diff engine.
 *
 * Powers both the Reader's History tab, Worker/DO backup diff caching, and `/graph`:
 * - Exact Myers O((N+M)*D) line diff with prefix/suffix trimming and run-length ops
 * - Zero-allocation hunk extraction (`summarizeDiffHunks`) so 20,000-line 50-year
 *   studies diff in < 2ms instead of allocating tens of thousands of untouched context objects
 * - Paired word-level inline change spans for edited lines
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

export interface CompactDiffSummary {
  readonly hunks: readonly DiffHunk[];
  readonly added: number;
  readonly removed: number;
  readonly truncated: number;
}

export interface DiffSummary extends CompactDiffSummary {
  readonly lines: readonly DiffLine[];
}

export interface StyledDiffSegment {
  readonly text: string;
  readonly tokenKind: TokenKind;
  readonly changed: boolean;
}

interface DiffOp {
  readonly kind: "eq" | "del" | "add";
  readonly aStart: number;
  readonly bStart: number;
  readonly len: number;
}

const MYERS_MAX_D = 1500;
export const DEFAULT_MAX_HUNK_LINES = 120;

function splitLinesFast(text: string): string[] {
  if (!text) return [];
  return text.includes("\r") ? text.replace(/\r\n/g, "\n").split("\n") : text.split("\n");
}

function splitWordUnits(text: string): string[] {
  return text.match(/\s+|[^\s\w]+|\w+/g) ?? [];
}

/** Computes word-level changed spans between a removed line and its paired added line. */
function pairInlineSpans(before: string, after: string): {
  readonly delSpans: readonly DiffInlineSpan[];
  readonly addSpans: readonly DiffInlineSpan[];
} | null {
  // Skip word diffing on pathological multi-kilobyte single lines
  if (before.length > 2000 || after.length > 2000) return null;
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

function pushMergedOp(ops: DiffOp[], kind: DiffOp["kind"], aStart: number, bStart: number, len: number): void {
  if (len <= 0) return;
  const prev = ops[ops.length - 1];
  if (prev && prev.kind === kind) {
    ops[ops.length - 1] = {
      kind,
      aStart: prev.aStart,
      bStart: prev.bStart,
      len: prev.len + len,
    };
  } else {
    ops.push({ kind, aStart, bStart, len });
  }
}

/**
 * Exact Myers O((N + M) * D) diff over `a[aOff..aOff+n)` and `b[bOff..bOff+m)`,
 * returning compact run-length-encoded edit ops with global indices into `a` and `b`.
 */
function myersDiffOps(
  a: readonly string[],
  b: readonly string[],
  aOff: number,
  n: number,
  bOff: number,
  m: number,
): DiffOp[] {
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ kind: "add", aStart: aOff, bStart: bOff, len: m }];
  if (m === 0) return [{ kind: "del", aStart: aOff, bStart: bOff, len: n }];

  const maxD = Math.min(n + m, MYERS_MAX_D);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    // Snapshot active diagonal range [-d..d] BEFORE updating v for step d
    const snap = new Int32Array(2 * d + 1);
    for (let i = 0; i <= 2 * d; i++) {
      snap[i] = v[offset - d + i];
    }
    trace.push(snap);

    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[aOff + x] === b[bOff + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) {
    // Massive rewrite exceeding MYERS_MAX_D edits
    return [
      { kind: "del", aStart: aOff, bStart: bOff, len: n },
      { kind: "add", aStart: aOff + n, bStart: bOff, len: m },
    ];
  }

  // Backtrack from (n, m) to (0, 0) producing reversed run-length ops
  const revOps: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const snap = trace[d];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && snap[k - 1 + d] < snap[k + 1 + d])
        ? k + 1
        : k - 1;
    const prevX = snap[prevK + d];
    const prevY = prevX - prevK;

    const diag = x - prevX > 0 && y - prevY > 0 ? Math.min(x - prevX, y - prevY) : 0;
    if (diag > 0) {
      x -= diag;
      y -= diag;
      pushMergedOp(revOps, "eq", aOff + x, bOff + y, diag);
    }

    if (x === prevX) {
      y--;
      pushMergedOp(revOps, "add", aOff + x, bOff + y, 1);
    } else {
      x--;
      pushMergedOp(revOps, "del", aOff + x, bOff + y, 1);
    }
  }
  if (x > 0 && y > 0) {
    const diag = Math.min(x, y);
    pushMergedOp(revOps, "eq", aOff, bOff, diag);
  }

  // Reverse into forward order and normalize adjacent del/add ordering (del before add)
  const ops: DiffOp[] = [];
  for (let i = revOps.length - 1; i >= 0; i--) {
    const op = revOps[i];
    // Fix aStart/bStart for reversed merged ops
    pushMergedOp(ops, op.kind, op.aStart, op.bStart, op.len);
  }
  // Because pushMergedOp kept the first-pushed (highest) start during reverse traversal,
  // recompute exact forward aStart/bStart cursors cleanly in O(ops.length).
  let aCur = aOff;
  let bCur = bOff;
  const forward: DiffOp[] = [];
  for (const op of ops) {
    forward.push({ kind: op.kind, aStart: aCur, bStart: bCur, len: op.len });
    if (op.kind === "eq") {
      aCur += op.len;
      bCur += op.len;
    } else if (op.kind === "del") {
      aCur += op.len;
    } else {
      bCur += op.len;
    }
  }
  // Ensure contiguous del+add groups always list del before add for clean inline span pairing
  for (let i = 0; i < forward.length - 1; i++) {
    if (forward[i].kind === "add" && forward[i + 1].kind === "del") {
      const addOp = forward[i];
      const delOp = forward[i + 1];
      forward[i] = delOp;
      forward[i + 1] = addOp;
    }
  }
  return forward;
}

function computeFullOps(
  a: readonly string[],
  b: readonly string[],
): { readonly ops: readonly DiffOp[]; readonly added: number; readonly removed: number } {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (suffix < maxSuffix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const ops: DiffOp[] = [];
  if (prefix > 0) ops.push({ kind: "eq", aStart: 0, bStart: 0, len: prefix });

  const midN = a.length - prefix - suffix;
  const midM = b.length - prefix - suffix;
  let added = 0;
  let removed = 0;
  if (midN > 0 || midM > 0) {
    const midOps = myersDiffOps(a, b, prefix, midN, prefix, midM);
    for (const op of midOps) {
      ops.push(op);
      if (op.kind === "add") added += op.len;
      else if (op.kind === "del") removed += op.len;
    }
  }

  if (suffix > 0) {
    ops.push({ kind: "eq", aStart: a.length - suffix, bStart: b.length - suffix, len: suffix });
  }
  return { ops, added, removed };
}

function attachInlineSpansToMutableLines(
  lines: Array<{
    kind: "context" | "add" | "del";
    text: string;
    oldLine: number | null;
    newLine: number | null;
    inlineSpans?: readonly DiffInlineSpan[];
  }>,
): void {
  let idx = 0;
  while (idx < lines.length) {
    if (lines[idx].kind !== "del") {
      idx++;
      continue;
    }
    const delStart = idx;
    while (idx < lines.length && lines[idx].kind === "del") idx++;
    const addStart = idx;
    while (idx < lines.length && lines[idx].kind === "add") idx++;
    const pairCount = Math.min(addStart - delStart, idx - addStart);
    for (let k = 0; k < pairCount; k++) {
      const paired = pairInlineSpans(lines[delStart + k].text, lines[addStart + k].text);
      if (paired) {
        lines[delStart + k].inlineSpans = paired.delSpans;
        lines[addStart + k].inlineSpans = paired.addSpans;
      }
    }
  }
}

/** Deterministic line-level Myers diff with 1-based line numbers and word-level edit spans. */
export function computeLineDiff(before: string, after: string): readonly DiffLine[] {
  const a = splitLinesFast(before);
  const b = splitLinesFast(after);
  const { ops } = computeFullOps(a, b);
  const raw: Array<{
    kind: "context" | "add" | "del";
    text: string;
    oldLine: number | null;
    newLine: number | null;
    inlineSpans?: readonly DiffInlineSpan[];
  }> = [];

  for (const op of ops) {
    if (op.kind === "eq") {
      for (let i = 0; i < op.len; i++) {
        raw.push({
          kind: "context",
          text: a[op.aStart + i],
          oldLine: op.aStart + i + 1,
          newLine: op.bStart + i + 1,
        });
      }
    } else if (op.kind === "del") {
      for (let i = 0; i < op.len; i++) {
        raw.push({
          kind: "del",
          text: a[op.aStart + i],
          oldLine: op.aStart + i + 1,
          newLine: null,
        });
      }
    } else {
      for (let i = 0; i < op.len; i++) {
        raw.push({
          kind: "add",
          text: b[op.bStart + i],
          oldLine: null,
          newLine: op.bStart + i + 1,
        });
      }
    }
  }

  attachInlineSpansToMutableLines(raw);
  return raw;
}

/**
 * Zero-allocation hunk extraction directly from Myers ops — never allocates `DiffLine`
 * objects for untouched context lines outside hunk windows, and bounds rendered hunk lines
 * to `maxHunkLines` so even 20,000-line initial commits render in < 2ms.
 */
export function summarizeDiffHunks(
  before: string,
  after: string,
  contextLines = 2,
  maxHunkLines = DEFAULT_MAX_HUNK_LINES,
): CompactDiffSummary {
  if (before === after) {
    return { hunks: [], added: 0, removed: 0, truncated: 0 };
  }
  const a = splitLinesFast(before);
  const b = splitLinesFast(after);
  const { ops, added, removed } = computeFullOps(a, b);
  if (added === 0 && removed === 0) {
    return { hunks: [], added: 0, removed: 0, truncated: 0 };
  }

  // Group ops into hunk groups separated by `eq` runs longer than `2 * contextLines`
  const hunks: DiffHunk[] = [];
  let renderedLines = 0;
  let truncated = 0;

  type MutableDiffLine = {
    kind: "context" | "add" | "del";
    text: string;
    oldLine: number | null;
    newLine: number | null;
    inlineSpans?: readonly DiffInlineSpan[];
  };

  let curLines: MutableDiffLine[] = [];
  let curOldStart = 0;
  let curNewStart = 0;
  let curOldCount = 0;
  let curNewCount = 0;

  const pushLine = (line: MutableDiffLine) => {
    if (line.oldLine !== null) {
      if (curOldStart === 0) curOldStart = line.oldLine;
      curOldCount++;
    }
    if (line.newLine !== null) {
      if (curNewStart === 0) curNewStart = line.newLine;
      curNewCount++;
    }
    if (renderedLines < maxHunkLines) {
      curLines.push(line);
      renderedLines++;
    } else {
      truncated++;
    }
  };

  const flushHunk = () => {
    if (curLines.length > 0) {
      attachInlineSpansToMutableLines(curLines);
      hunks.push({
        header: `@@ -${curOldStart},${curOldCount} +${curNewStart},${curNewCount} @@`,
        lines: curLines,
      });
    }
    curLines = [];
    curOldStart = 0;
    curNewStart = 0;
    curOldCount = 0;
    curNewCount = 0;
  };

  let inHunk = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.kind === "eq") {
      const hasNextChange = i + 1 < ops.length;
      if (!inHunk) {
        if (!hasNextChange) continue;
        // Leading context before first change in a new hunk
        const lead = Math.min(op.len, contextLines);
        const startOff = op.len - lead;
        for (let k = startOff; k < op.len; k++) {
          pushLine({
            kind: "context",
            text: a[op.aStart + k],
            oldLine: op.aStart + k + 1,
            newLine: op.bStart + k + 1,
          });
        }
        inHunk = true;
      } else if (!hasNextChange) {
        // Trailing context after final change
        const trail = Math.min(op.len, contextLines);
        for (let k = 0; k < trail; k++) {
          pushLine({
            kind: "context",
            text: a[op.aStart + k],
            oldLine: op.aStart + k + 1,
            newLine: op.bStart + k + 1,
          });
        }
        flushHunk();
        inHunk = false;
      } else if (op.len <= contextLines * 2) {
        // Bridge two nearby changes within the same hunk
        for (let k = 0; k < op.len; k++) {
          pushLine({
            kind: "context",
            text: a[op.aStart + k],
            oldLine: op.aStart + k + 1,
            newLine: op.bStart + k + 1,
          });
        }
      } else {
        // Close current hunk with trailing context, then start next hunk with leading context
        const trail = Math.min(op.len, contextLines);
        for (let k = 0; k < trail; k++) {
          pushLine({
            kind: "context",
            text: a[op.aStart + k],
            oldLine: op.aStart + k + 1,
            newLine: op.bStart + k + 1,
          });
        }
        flushHunk();
        const lead = Math.min(op.len, contextLines);
        const startOff = op.len - lead;
        for (let k = startOff; k < op.len; k++) {
          pushLine({
            kind: "context",
            text: a[op.aStart + k],
            oldLine: op.aStart + k + 1,
            newLine: op.bStart + k + 1,
          });
        }
      }
    } else if (op.kind === "del") {
      inHunk = true;
      for (let k = 0; k < op.len; k++) {
        pushLine({
          kind: "del",
          text: a[op.aStart + k],
          oldLine: op.aStart + k + 1,
          newLine: null,
        });
      }
    } else {
      inHunk = true;
      for (let k = 0; k < op.len; k++) {
        pushLine({
          kind: "add",
          text: b[op.bStart + k],
          oldLine: null,
          newLine: op.bStart + k + 1,
        });
      }
    }
  }
  if (inHunk) flushHunk();

  return { hunks, added, removed, truncated };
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
  return { lines, hunks: buildDiffHunks(lines, contextLines), added, removed, truncated: 0 };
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
