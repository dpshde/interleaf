/**
 * Shared, zero-dependency, deterministic `.leaf` diff engine + Paper/Ink syntax styling.
 *
 * Pure Myers diffing lives in `./diff-core` so Cloudflare Workers can precompute hunks
 * without pulling in syntax highlighting or top-level WASM modules.
 */

import { tokenizeScriptLine, type HighlightToken, type TokenKind } from "./highlight";
import type { DiffLine } from "./diff-core";

export {
  buildDiffHunks,
  computeLineDiff,
  DEFAULT_MAX_HUNK_LINES,
  summarizeDiff,
  summarizeDiffHunks,
  type CompactDiffSummary,
  type DiffHunk,
  type DiffInlineSpan,
  type DiffLine,
  type DiffSummary,
} from "./diff-core";

export interface StyledDiffSegment {
  readonly text: string;
  readonly tokenKind: TokenKind;
  readonly changed: boolean;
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
