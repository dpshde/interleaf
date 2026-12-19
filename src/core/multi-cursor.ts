/**
 * Zero-dependency VS Code–grade multi-cursor text engine for the Web Raw `.leaf` editor.
 *
 * Operates purely on UTF-16 character offsets (`{ anchor, head }`) — contains zero `.leaf`
 * language, canon, or semantic mutation logic (all `.leaf` batch operations live in Rust core).
 */

export interface CursorRange {
  readonly anchor: number;
  readonly head: number;
}

export interface MultiEditResult {
  readonly text: string;
  readonly cursors: readonly CursorRange[];
}

export interface LineCursorSpan {
  readonly colStart: number;
  readonly colEnd: number;
}

export interface LineCursorOverlay {
  readonly selections: readonly LineCursorSpan[];
  readonly carets: readonly number[];
}

export type CursorMoveKey =
  | "ArrowLeft"
  | "ArrowRight"
  | "ArrowUp"
  | "ArrowDown"
  | "Home"
  | "End";

export interface CursorMoveOptions {
  readonly shift: boolean;
  readonly word: boolean;
  readonly lineBoundary: boolean;
}

const MAX_MULTI_CURSORS = 500;

export function rangeStart(c: CursorRange): number {
  return Math.min(c.anchor, c.head);
}

export function rangeEnd(c: CursorRange): number {
  return Math.max(c.anchor, c.head);
}

function clampOffset(textLen: number, pos: number): number {
  if (!Number.isFinite(pos)) return 0;
  return Math.max(0, Math.min(textLen, Math.floor(pos)));
}

/**
 * Clamps, sorts ascending by start offset, deduplicates identical carets, and merges
 * overlapping selections (preserving direction of the earlier range on merge).
 */
export function normalizeCursors(
  textLen: number,
  raw: readonly CursorRange[],
): readonly CursorRange[] {
  if (raw.length === 0) return [];
  const sorted = raw
    .map((c) => ({
      anchor: clampOffset(textLen, c.anchor),
      head: clampOffset(textLen, c.head),
    }))
    .sort((a, b) => {
      const ds = rangeStart(a) - rangeStart(b);
      if (ds !== 0) return ds;
      return rangeEnd(a) - rangeEnd(b);
    });

  const merged: CursorRange[] = [];
  for (const c of sorted) {
    if (merged.length === 0) {
      merged.push(c);
      continue;
    }
    const prev = merged[merged.length - 1];
    const prevS = rangeStart(prev);
    const prevE = rangeEnd(prev);
    const curS = rangeStart(c);
    const curE = rangeEnd(c);

    // Exact duplicate collapsed caret
    if (prevS === prevE && curS === curE && prevS === curS) {
      continue;
    }
    // Overlapping ranges (or collapsed caret inside a selection)
    const overlaps =
      (prevS < prevE && curS < curE && curS < prevE) ||
      (prevS < prevE && curS === curE && curS >= prevS && curS <= prevE) ||
      (prevS === prevE && curS < curE && prevS >= curS && prevS <= curE);

    if (overlaps) {
      const nextS = Math.min(prevS, curS);
      const nextE = Math.max(prevE, curE);
      const reversed = prev.anchor > prev.head;
      merged[merged.length - 1] = reversed
        ? { anchor: nextE, head: nextS }
        : { anchor: nextS, head: nextE };
    } else {
      merged.push(c);
    }
    if (merged.length >= MAX_MULTI_CURSORS) break;
  }
  return merged;
}

function isTokenChar(ch: string): boolean {
  return /[A-Za-z0-9_@#.:-]/.test(ch);
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/**
 * Finds the token span around `offset` for Cmd/Ctrl+D when nothing is selected.
 * Recognizes `#tag-name`, `@REF.1.2`, `human:actor`, and standard words.
 */
export function tokenRangeAt(text: string, offset: number): CursorRange {
  const pos = clampOffset(text.length, offset);
  let s = pos;
  let e = pos;
  // Prefer touching token to the right or immediately to the left
  if (s < text.length && isTokenChar(text[s])) {
    while (s > 0 && isTokenChar(text[s - 1])) s--;
    while (e < text.length && isTokenChar(text[e])) e++;
    return { anchor: s, head: e };
  }
  if (s > 0 && isTokenChar(text[s - 1])) {
    s--;
    while (s > 0 && isTokenChar(text[s - 1])) s--;
    return { anchor: s, head: e };
  }
  return { anchor: pos, head: pos };
}

/**
 * Option/Alt+Click: toggles a cursor at `offset` (removing if an existing cursor already
 * sits at `offset`, otherwise adding while preserving the prior primary selection).
 */
export function toggleCursorAtOffset(
  text: string,
  existing: readonly CursorRange[],
  offset: number,
  prevAnchor: number,
  prevHead: number,
): readonly CursorRange[] {
  const pos = clampOffset(text.length, offset);
  const base: readonly CursorRange[] =
    existing.length > 0
      ? existing
      : [{ anchor: clampOffset(text.length, prevAnchor), head: clampOffset(text.length, prevHead) }];

  const hitIdx = base.findIndex((c) => {
    const s = rangeStart(c);
    const e = rangeEnd(c);
    return s === e ? s === pos : pos >= s && pos <= e;
  });

  if (hitIdx !== -1) {
    if (base.length <= 1) return base;
    return normalizeCursors(
      text.length,
      base.filter((_, i) => i !== hitIdx),
    );
  }
  return normalizeCursors(text.length, [...base, { anchor: pos, head: pos }]);
}

/**
 * Cmd+D / Ctrl+D: selects token under cursor if collapsed, otherwise adds the next
 * non-overlapping occurrence of the active selection across the document (wrapping cleanly).
 */
export function addNextOccurrence(
  text: string,
  existing: readonly CursorRange[],
  fallbackStart: number,
  fallbackEnd: number,
): { readonly cursors: readonly CursorRange[]; readonly addedOffset: number } | null {
  const base = normalizeCursors(
    text.length,
    existing.length > 0 ? existing : [{ anchor: fallbackStart, head: fallbackEnd }],
  );
  if (base.length === 0) return null;

  // If single collapsed caret, select the token under cursor first
  if (base.length === 1 && base[0].anchor === base[0].head) {
    const tok = tokenRangeAt(text, base[0].head);
    if (tok.anchor === tok.head) return null;
    return { cursors: [tok], addedOffset: tok.head };
  }

  // Pick needle from the first non-empty selection
  const seed = base.find((c) => rangeStart(c) < rangeEnd(c));
  if (!seed) return null;
  const needle = text.slice(rangeStart(seed), rangeEnd(seed));
  if (!needle) return null;

  const overlapsExisting = (s: number, e: number): boolean =>
    base.some((c) => s < rangeEnd(c) && e > rangeStart(c));

  const searchFrom = rangeEnd(base[base.length - 1]);
  // Forward from last cursor to EOF, then wrap from 0
  let idx = text.indexOf(needle, searchFrom);
  while (idx !== -1 && overlapsExisting(idx, idx + needle.length)) {
    idx = text.indexOf(needle, idx + 1);
  }
  if (idx === -1) {
    idx = text.indexOf(needle, 0);
    while (idx !== -1 && idx < searchFrom && overlapsExisting(idx, idx + needle.length)) {
      idx = text.indexOf(needle, idx + 1);
    }
    if (idx !== -1 && idx >= searchFrom) idx = -1;
  }
  if (idx === -1) return null;

  const next = normalizeCursors(text.length, [...base, { anchor: idx, head: idx + needle.length }]);
  return { cursors: next, addedOffset: idx + needle.length };
}

/**
 * Cmd+Shift+L / Ctrl+Shift+L: selects every non-overlapping occurrence of the current
 * selection (or token under cursor if collapsed).
 */
export function selectAllOccurrences(
  text: string,
  existing: readonly CursorRange[],
  fallbackStart: number,
  fallbackEnd: number,
): readonly CursorRange[] {
  const base = normalizeCursors(
    text.length,
    existing.length > 0 ? existing : [{ anchor: fallbackStart, head: fallbackEnd }],
  );
  if (base.length === 0) return [];
  let needle = "";
  const seed = base.find((c) => rangeStart(c) < rangeEnd(c));
  if (seed) {
    needle = text.slice(rangeStart(seed), rangeEnd(seed));
  } else {
    const tok = tokenRangeAt(text, base[0].head);
    needle = text.slice(tok.anchor, tok.head);
  }
  if (!needle) return [];

  const found: CursorRange[] = [];
  let pos = 0;
  while (pos <= text.length - needle.length && found.length < MAX_MULTI_CURSORS) {
    const hit = text.indexOf(needle, pos);
    if (hit === -1) break;
    found.push({ anchor: hit, head: hit + needle.length });
    pos = hit + Math.max(1, needle.length);
  }
  return normalizeCursors(text.length, found);
}

/** Computes line start offsets for fast line/column conversions. */
function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineEndForIndex(text: string, starts: readonly number[], lineIdx: number): number {
  if (lineIdx + 1 < starts.length) return starts[lineIdx + 1] - 1;
  return text.length;
}

function offsetToLineCol(starts: readonly number[], offset: number): { lineIdx: number; col: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { lineIdx: lo, col: offset - starts[lo] };
}

/**
 * Alt+Cmd+Up / Alt+Cmd+Down: adds a new cursor directly above the topmost cursor
 * or directly below the bottommost cursor, preserving column position.
 */
export function addCursorVertical(
  text: string,
  existing: readonly CursorRange[],
  fallbackOffset: number,
  direction: -1 | 1,
): readonly CursorRange[] {
  const base = normalizeCursors(
    text.length,
    existing.length > 0 ? existing : [{ anchor: fallbackOffset, head: fallbackOffset }],
  );
  if (base.length === 0) return [];
  const starts = computeLineStarts(text);
  const edge = direction < 0 ? base[0] : base[base.length - 1];
  const { lineIdx, col } = offsetToLineCol(starts, edge.head);
  const targetLine = lineIdx + direction;
  if (targetLine < 0 || targetLine >= starts.length) return base;
  const targetLen = lineEndForIndex(text, starts, targetLine) - starts[targetLine];
  const nextPos = starts[targetLine] + Math.min(col, targetLen);
  return normalizeCursors(text.length, [...base, { anchor: nextPos, head: nextPos }]);
}

/**
 * Alt+Shift+I: splits a multi-line selection into one cursor at the end of every touched line.
 */
export function splitSelectionIntoLineEnds(
  text: string,
  selStart: number,
  selEnd: number,
): readonly CursorRange[] {
  const s = clampOffset(text.length, Math.min(selStart, selEnd));
  const e = clampOffset(text.length, Math.max(selStart, selEnd));
  const starts = computeLineStarts(text);
  const firstLine = offsetToLineCol(starts, s).lineIdx;
  const lastLine = offsetToLineCol(starts, e).lineIdx;
  const nonEmpty: CursorRange[] = [];
  const all: CursorRange[] = [];
  for (let li = firstLine; li <= lastLine && all.length < MAX_MULTI_CURSORS; li++) {
    const ls = starts[li];
    const le = lineEndForIndex(text, starts, li);
    const c = { anchor: le, head: le };
    all.push(c);
    if (text.slice(ls, le).trim().length > 0) nonEmpty.push(c);
  }
  return normalizeCursors(text.length, nonEmpty.length > 0 ? nonEmpty : all);
}

/**
 * Snaps every cursor to the end of its line (useful before manually typing trailing tags).
 */
export function snapCursorsToLineEnds(
  text: string,
  cursors: readonly CursorRange[],
): readonly CursorRange[] {
  const starts = computeLineStarts(text);
  return normalizeCursors(
    text.length,
    cursors.map((c) => {
      const { lineIdx } = offsetToLineCol(starts, c.head);
      const le = lineEndForIndex(text, starts, lineIdx);
      return { anchor: le, head: le };
    }),
  );
}

/**
 * Inserts text (uniform string or per-cursor array for multi-line paste) at every cursor simultaneously.
 */
export function applyMultiInsert(
  text: string,
  cursors: readonly CursorRange[],
  insert: string | readonly string[],
): MultiEditResult {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return { text, cursors: [] };
  let out = "";
  let prev = 0;
  let delta = 0;
  const nextCursors: CursorRange[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const s = rangeStart(c);
    const e = rangeEnd(c);
    const piece = Array.isArray(insert) ? (insert[i] ?? "") : insert;
    out += text.slice(prev, s) + piece;
    const nextPos = s + delta + piece.length;
    nextCursors.push({ anchor: nextPos, head: nextPos });
    delta += piece.length - (e - s);
    prev = e;
  }
  out += text.slice(prev);
  return { text: out, cursors: normalizeCursors(out.length, nextCursors) };
}

/**
 * Inserts a newline at every cursor while inheriting each cursor line's leading whitespace.
 */
export function applyMultiEnter(text: string, cursors: readonly CursorRange[]): MultiEditResult {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return { text, cursors: [] };
  const starts = computeLineStarts(text);
  const pieces = sorted.map((c) => {
    const s = rangeStart(c);
    const { lineIdx } = offsetToLineCol(starts, s);
    const ls = starts[lineIdx];
    const before = text.slice(ls, s);
    const indentMatch = /^[ \t]*/.exec(before);
    return `\n${indentMatch ? indentMatch[0] : ""}`;
  });
  return applyMultiInsert(text, sorted, pieces);
}

function prevWordOffset(text: string, offset: number): number {
  let i = clampOffset(text.length, offset);
  if (i === 0) return 0;
  if (text.charCodeAt(i - 1) === 10) return i - 1;
  while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
  if (i === 0 || text.charCodeAt(i - 1) === 10) return i;
  const word = isWordChar(text[i - 1]);
  while (i > 0 && text.charCodeAt(i - 1) !== 10 && text[i - 1] !== " " && text[i - 1] !== "\t" && isWordChar(text[i - 1]) === word) {
    i--;
  }
  return i;
}

function nextWordOffset(text: string, offset: number): number {
  let i = clampOffset(text.length, offset);
  if (i >= text.length) return text.length;
  if (text.charCodeAt(i) === 10) return i + 1;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  if (i >= text.length || text.charCodeAt(i) === 10) return i;
  const word = isWordChar(text[i]);
  while (i < text.length && text.charCodeAt(i) !== 10 && text[i] !== " " && text[i] !== "\t" && isWordChar(text[i]) === word) {
    i++;
  }
  return i;
}

/**
 * Deletes backward or forward at every cursor simultaneously (char, word, or line boundary).
 */
export function applyMultiDelete(
  text: string,
  cursors: readonly CursorRange[],
  direction: "backward" | "forward",
  unit: "char" | "word" | "line",
): MultiEditResult {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return { text, cursors: [] };
  const starts = computeLineStarts(text);
  const deleteRanges: CursorRange[] = sorted.map((c) => {
    const s = rangeStart(c);
    const e = rangeEnd(c);
    if (s < e) return { anchor: s, head: e };
    if (direction === "backward") {
      if (s === 0) return { anchor: 0, head: 0 };
      if (unit === "line") {
        const { lineIdx } = offsetToLineCol(starts, s);
        const ls = starts[lineIdx];
        return { anchor: s > ls ? ls : Math.max(0, s - 1), head: s };
      }
      if (unit === "word") {
        return { anchor: prevWordOffset(text, s), head: s };
      }
      return { anchor: Math.max(0, s - 1), head: s };
    } else {
      if (e >= text.length) return { anchor: text.length, head: text.length };
      if (unit === "line") {
        const { lineIdx } = offsetToLineCol(starts, e);
        const le = lineEndForIndex(text, starts, lineIdx);
        return { anchor: e, head: e < le ? le : Math.min(text.length, e + 1) };
      }
      if (unit === "word") {
        return { anchor: e, head: nextWordOffset(text, e) };
      }
      return { anchor: e, head: Math.min(text.length, e + 1) };
    }
  });
  return applyMultiInsert(text, normalizeCursors(text.length, deleteRanges), "");
}

/**
 * Tab / Shift+Tab across all cursor lines (2-space indent matching canonical `.leaf` style).
 */
export function applyMultiIndent(
  text: string,
  cursors: readonly CursorRange[],
  outdent: boolean,
): MultiEditResult {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return { text, cursors: [] };
  if (!outdent && sorted.every((c) => c.anchor === c.head)) {
    return applyMultiInsert(text, sorted, "  ");
  }
  const starts = computeLineStarts(text);
  const touchedLines = new Set<number>();
  for (const c of sorted) {
    const l0 = offsetToLineCol(starts, rangeStart(c)).lineIdx;
    const l1 = offsetToLineCol(starts, rangeEnd(c)).lineIdx;
    for (let li = l0; li <= l1; li++) touchedLines.add(li);
  }
  const lines = text.split("\n");
  const lineDeltas = new Array<number>(lines.length).fill(0);
  for (const li of touchedLines) {
    if (outdent) {
      if (lines[li].startsWith("  ")) {
        lines[li] = lines[li].slice(2);
        lineDeltas[li] = -2;
      } else if (lines[li].startsWith(" ") || lines[li].startsWith("\t")) {
        lines[li] = lines[li].slice(1);
        lineDeltas[li] = -1;
      }
    } else {
      lines[li] = `  ${lines[li]}`;
      lineDeltas[li] = 2;
    }
  }
  const nextText = lines.join("\n");
  const nextStarts = computeLineStarts(nextText);
  const shiftPos = (pos: number): number => {
    const { lineIdx, col } = offsetToLineCol(starts, pos);
    const nextCol = Math.max(0, col + lineDeltas[lineIdx]);
    const maxCol = lineEndForIndex(nextText, nextStarts, lineIdx) - nextStarts[lineIdx];
    return nextStarts[lineIdx] + Math.min(nextCol, maxCol);
  };
  const nextCursors = normalizeCursors(
    nextText.length,
    sorted.map((c) => ({ anchor: shiftPos(c.anchor), head: shiftPos(c.head) })),
  );
  return { text: nextText, cursors: nextCursors };
}

/**
 * Option/Alt+Up or Option/Alt+Down: moves the line(s) containing each cursor/selection
 * up or down by one line, merging adjacent/overlapping cursor blocks and preserving
 * exact cursor columns and selection ranges.
 */
export function applyMultiMoveLines(
  text: string,
  cursors: readonly CursorRange[],
  direction: -1 | 1,
): MultiEditResult {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return { text, cursors: [] };
  const starts = computeLineStarts(text);
  const lines = text.split("\n");
  if (lines.length <= 1) return { text, cursors: sorted };

  interface LineBlock {
    start: number;
    end: number;
    cursorIndices: number[];
  }
  const blocks: LineBlock[] = [];
  for (let idx = 0; idx < sorted.length; idx++) {
    const c = sorted[idx];
    const s = rangeStart(c);
    const e = rangeEnd(c);
    const startPos = offsetToLineCol(starts, s);
    const endPos = offsetToLineCol(starts, e);
    const firstLine = startPos.lineIdx;
    const lastLine =
      s < e && endPos.col === 0 && endPos.lineIdx > firstLine
        ? endPos.lineIdx - 1
        : endPos.lineIdx;
    const prev = blocks[blocks.length - 1];
    if (prev && firstLine <= prev.end + 1) {
      prev.end = Math.max(prev.end, lastLine);
      prev.cursorIndices.push(idx);
    } else {
      blocks.push({ start: firstLine, end: lastLine, cursorIndices: [idx] });
    }
  }

  const cursorDeltas = new Array<number>(sorted.length).fill(0);
  let movedAny = false;

  if (direction < 0) {
    let minAllowed = 0;
    for (const block of blocks) {
      if (block.start <= minAllowed) {
        minAllowed = block.end + 1;
        continue;
      }
      const swapLine = lines[block.start - 1];
      lines.splice(block.start - 1, 1);
      lines.splice(block.end, 0, swapLine);
      const delta = -(swapLine.length + 1);
      for (const ci of block.cursorIndices) cursorDeltas[ci] = delta;
      minAllowed = block.end;
      movedAny = true;
    }
  } else {
    let maxAllowed = lines.length - 1;
    for (let bi = blocks.length - 1; bi >= 0; bi--) {
      const block = blocks[bi];
      if (block.end >= maxAllowed) {
        maxAllowed = block.start - 1;
        continue;
      }
      const swapLine = lines[block.end + 1];
      lines.splice(block.end + 1, 1);
      lines.splice(block.start, 0, swapLine);
      const delta = swapLine.length + 1;
      for (const ci of block.cursorIndices) cursorDeltas[ci] = delta;
      maxAllowed = block.start;
      movedAny = true;
    }
  }

  if (!movedAny) return { text, cursors: sorted };

  const nextText = lines.join("\n");
  const nextCursors = normalizeCursors(
    nextText.length,
    sorted.map((c, i) => ({
      anchor: c.anchor + cursorDeltas[i],
      head: c.head + cursorDeltas[i],
    })),
  );
  return { text: nextText, cursors: nextCursors };
}

/**
 * Moves all cursors simultaneously for ArrowLeft/Right/Up/Down, Home, End
 * with optional Shift (extend selection), Alt/Ctrl (word jump), or Cmd (line boundary).
 */
export function moveMultiCursors(
  text: string,
  cursors: readonly CursorRange[],
  key: CursorMoveKey,
  opts: CursorMoveOptions,
): readonly CursorRange[] {
  const sorted = normalizeCursors(text.length, cursors);
  if (sorted.length === 0) return [];
  const starts = computeLineStarts(text);

  const moved = sorted.map((c) => {
    const s = rangeStart(c);
    const e = rangeEnd(c);
    let nextHead = c.head;

    if (key === "ArrowLeft") {
      if (!opts.shift && s < e && !opts.word && !opts.lineBoundary) {
        nextHead = s;
      } else if (opts.lineBoundary) {
        const { lineIdx } = offsetToLineCol(starts, c.head);
        nextHead = starts[lineIdx];
      } else if (opts.word) {
        nextHead = prevWordOffset(text, c.head);
      } else {
        nextHead = Math.max(0, c.head - 1);
      }
    } else if (key === "ArrowRight") {
      if (!opts.shift && s < e && !opts.word && !opts.lineBoundary) {
        nextHead = e;
      } else if (opts.lineBoundary) {
        const { lineIdx } = offsetToLineCol(starts, c.head);
        nextHead = lineEndForIndex(text, starts, lineIdx);
      } else if (opts.word) {
        nextHead = nextWordOffset(text, c.head);
      } else {
        nextHead = Math.min(text.length, c.head + 1);
      }
    } else if (key === "Home") {
      const { lineIdx } = offsetToLineCol(starts, c.head);
      nextHead = starts[lineIdx];
    } else if (key === "End") {
      const { lineIdx } = offsetToLineCol(starts, c.head);
      nextHead = lineEndForIndex(text, starts, lineIdx);
    } else if (key === "ArrowUp") {
      const { lineIdx, col } = offsetToLineCol(starts, c.head);
      if (lineIdx === 0) {
        nextHead = 0;
      } else {
        const prevLen = lineEndForIndex(text, starts, lineIdx - 1) - starts[lineIdx - 1];
        nextHead = starts[lineIdx - 1] + Math.min(col, prevLen);
      }
    } else if (key === "ArrowDown") {
      const { lineIdx, col } = offsetToLineCol(starts, c.head);
      if (lineIdx + 1 >= starts.length) {
        nextHead = text.length;
      } else {
        const nextLen = lineEndForIndex(text, starts, lineIdx + 1) - starts[lineIdx + 1];
        nextHead = starts[lineIdx + 1] + Math.min(col, nextLen);
      }
    }

    return opts.shift ? { anchor: c.anchor, head: nextHead } : { anchor: nextHead, head: nextHead };
  });

  return normalizeCursors(text.length, moved);
}

/**
 * Returns sorted unique 1-based line numbers touched by all active cursors.
 */
export function cursorsToDistinctLines(
  text: string,
  cursors: readonly CursorRange[],
): readonly number[] {
  if (cursors.length === 0) return [];
  const starts = computeLineStarts(text);
  const lines = new Set<number>();
  for (const c of cursors) {
    const l0 = offsetToLineCol(starts, rangeStart(c)).lineIdx;
    const l1 = offsetToLineCol(starts, rangeEnd(c)).lineIdx;
    for (let li = l0; li <= l1; li++) lines.add(li + 1);
  }
  return Array.from(lines).sort((a, b) => a - b);
}

/**
 * Maps 1-based line numbers back onto line-end cursors in `nextText` so users can
 * chain multiple batch operations while keeping every cursor cleanly positioned.
 */
export function cursorsForLinesAtEnd(
  text: string,
  oneBasedLines: readonly number[],
): readonly CursorRange[] {
  if (oneBasedLines.length === 0) return [];
  const starts = computeLineStarts(text);
  const next: CursorRange[] = [];
  for (const ln of oneBasedLines) {
    const li = Math.max(0, Math.min(starts.length - 1, Math.floor(ln) - 1));
    const le = lineEndForIndex(text, starts, li);
    next.push({ anchor: le, head: le });
  }
  return normalizeCursors(text.length, next);
}

/**
 * Collects copied text across all cursors joined by `\n` (matching VS Code multi-cursor copy).
 */
export function copyMultiCursorText(text: string, cursors: readonly CursorRange[]): string {
  const sorted = normalizeCursors(text.length, cursors);
  const starts = computeLineStarts(text);
  return sorted
    .map((c) => {
      const s = rangeStart(c);
      const e = rangeEnd(c);
      if (s < e) return text.slice(s, e);
      const { lineIdx } = offsetToLineCol(starts, s);
      return text.slice(starts[lineIdx], lineEndForIndex(text, starts, lineIdx));
    })
    .join("\n");
}

/**
 * Builds per-line selection spans and caret columns for zero-drift rendering inside `.code-hl-layer`.
 */
export function buildLineCursorMap(
  text: string,
  cursors: readonly CursorRange[],
): ReadonlyMap<number, LineCursorOverlay> {
  const byLine = new Map<number, { selections: LineCursorSpan[]; carets: number[] }>();
  if (cursors.length === 0) return byLine;
  const starts = computeLineStarts(text);

  const ensure = (lineNum: number) => {
    let entry = byLine.get(lineNum);
    if (!entry) {
      entry = { selections: [], carets: [] };
      byLine.set(lineNum, entry);
    }
    return entry;
  };

  for (const c of cursors) {
    const s = rangeStart(c);
    const e = rangeEnd(c);
    const headPos = offsetToLineCol(starts, clampOffset(text.length, c.head));
    const headEntry = ensure(headPos.lineIdx + 1);
    if (!headEntry.carets.includes(headPos.col)) {
      headEntry.carets.push(headPos.col);
    }
    if (s < e) {
      const startPos = offsetToLineCol(starts, s);
      const endPos = offsetToLineCol(starts, e);
      for (let li = startPos.lineIdx; li <= endPos.lineIdx; li++) {
        const lineLen = lineEndForIndex(text, starts, li) - starts[li];
        const c0 = li === startPos.lineIdx ? startPos.col : 0;
        const c1 = li === endPos.lineIdx ? endPos.col : lineLen;
        if (c1 > c0) {
          ensure(li + 1).selections.push({ colStart: c0, colEnd: c1 });
        }
      }
    }
  }

  for (const entry of byLine.values()) {
    entry.selections.sort((a, b) => a.colStart - b.colStart);
    entry.carets.sort((a, b) => a - b);
  }
  return byLine;
}
