/**
 * Zero-dependency single-source-of-truth `.leaf` syntax tokenizer.
 *
 * Intentionally kept free of WASM imports so browser bundlers can tree-shake
 * or import `interleaf/highlight` without pulling in `interleaf_wasm.wasm`.
 */

const LEAF_AT_REF_PATTERN =
  "@[1-4]?\\s*[A-Za-z]+(?:\\s+(?:of|and|the)\\s+[A-Za-z]+)*\\s+\\d+(?::\\d+(?:-\\d+(?::\\d+)?)?|-\\d+)?|@(?:[1-4]?[A-Za-z]+|S3Y|PS2)(?:\\.\\d+(?:\\.\\d+(?:-\\d+(?:\\.\\d+)?)?|-\\d+)?)?";

const LEAF_STYLE_WORDS = new Set(["gold", "blue", "green", "pink", "purple", "orange", "underline"]);
const LEAF_HEADER_KWS = new Set(["title", "v11n", "by", "status", "date"]);
const LEAF_STMT_KWS = new Set([
  "mark",
  "xref",
  "note",
  "read",
  "chain",
  "rule",
  "where",
  "tag",
  "rel",
  "plan",
  "tr",
  "verified",
]);
const LEAF_QUERY_OPS = new Set(["in", "and", "or", "not", "group"]);

const LEAF_MASTER_RE = new RegExp(
  `("(?:[^"\\\\]|\\\\.)*")|(\\/(?:[^/\\\\]|\\\\.)+\\/[gimsuy]*)|(${LEAF_AT_REF_PATTERN})|(\\b(?:human|source|group):"(?:[^"\\\\]|\\\\.)*"|\\b(?:ai|human|source|group|rule|tool):[A-Za-z0-9._-]+\\b)|(\\b\\d{4}-\\d{2}-\\d{2}\\b)|(\\b[GH]\\d{1,5}\\b)|(\\b(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\\.\\d+(?:\\.\\d+(?:-\\d+(?:\\.\\d+)?)?|-\\d+)?\\b)|(#\\p{L}[\\p{L}\\p{N}\\p{M}_-]*)|(<->|->|--|!=|[=~])|(\\[|\\])|(\\bnote:|\\b[A-Za-z][A-Za-z0-9_-]*\\b)`,
  "gu",
);

const EMPTY_TOKENS = Object.freeze([]);

const LEAF_NOTE_BODY_REF_RE = new RegExp(`(\\[\\[[^\\]]+\\]\\])|(${LEAF_AT_REF_PATTERN})`, "g");
const CANON_BOOK_RE = /^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)$/;

function splitLeafComment(line) {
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

/**
 * Single-pass deterministic `.leaf` line syntax tokenizer shared across Web, Embed, Docs,
 * Capture, and standalone JS/TS consumers.
 */
export function tokenizeLeafLine(line, parseRefFn = null) {
  const src = String(line ?? "");
  const openInfo = draftFenceOpenInfo(src);
  if (openInfo) {
    return tokenizeDraftFenceOpenLine(src, openInfo.indent, openInfo.colons);
  }
  const { code, comment } = splitLeafComment(src);
  const tokens = [];
  const isTopLevel = !/^\s+/.test(src);

  if (isTopLevel && code.startsWith("@") && typeof parseRefFn === "function") {
    const trimmedAnchor = code.trimEnd();
    const rawRef = trimmedAnchor.slice(1).trim();
    if (rawRef && parseRefFn(rawRef)) {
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

  for (const m of code.matchAll(LEAF_MASTER_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      tokens.push({ kind: "plain", text: code.slice(last, idx) });
    }
    const text = m[0];
    let kind = "plain";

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
      } else if (!firstWordSeen && isTopLevel && LEAF_HEADER_KWS.has(lower)) {
        kind = "header-kw";
        prevKeyword = lower;
      } else if (LEAF_STMT_KWS.has(lower) && (prevKeyword !== "status" || lower === "verified")) {
        kind = lower === "verified" ? "blame-human" : "kw";
        prevKeyword = lower;
      } else if (lower === "by" || lower === "via" || lower === "status") {
        kind = "header-kw";
        prevKeyword = lower;
      } else if (prevKeyword === "status" && (lower === "proposed" || lower === "draft")) {
        kind = "blame-ai";
      } else if (prevKeyword === "status" && lower === "verified") {
        kind = "blame-human";
      } else if (prevKeyword === "mark" && LEAF_STYLE_WORDS.has(lower)) {
        kind = `style-${lower}`;
      } else if (prevKeyword === "where" && lower === "has") {
        kind = "kw";
      } else if (prevKeyword === "where" && prevWordLower === "has" && lower === "no") {
        kind = "op";
      } else if (LEAF_QUERY_OPS.has(lower)) {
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

/**
 * Highlights an indented prose line inside a `note:` block (coloring only `[[REF]]` and valid `@REF`).
 */
export function tokenizeLeafNoteBodyLine(line, parseRefFn = null) {
  const src = String(line ?? "");
  if (!src) return [];
  const tokens = [];
  let last = 0;

  for (const m of src.matchAll(LEAF_NOTE_BODY_REF_RE)) {
    const idx = m.index ?? 0;
    if (m[2]) {
      if (idx > 0 && /[A-Za-z0-9._%+-]/.test(src[idx - 1])) continue;
      const rawRef = m[2].slice(1);
      if (typeof parseRefFn === "function") {
        const parsed = parseRefFn(rawRef);
        if (!parsed || (parsed.chapter === null && !CANON_BOOK_RE.test(rawRef))) continue;
      }
    }
    if (idx > last) {
      tokens.push({ kind: "plain", text: src.slice(last, idx) });
    }
    if (m[1]) {
      const inner = m[1].slice(2, -2);
      if (typeof parseRefFn !== "function" || parseRefFn(inner)) {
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

  if (last < src.length) {
    tokens.push({ kind: "plain", text: src.slice(last) });
  }
  return tokens;
}

function draftFenceOpenInfo(line) {
  let indent = 0;
  while (indent < line.length && (line.charCodeAt(indent) === 32 || line.charCodeAt(indent) === 9)) {
    indent++;
  }
  let colons = 0;
  while (indent + colons < line.length && line.charCodeAt(indent + colons) === 58) colons++;
  return colons >= 3 ? { indent, colons } : null;
}

function tokenizeDraftFenceOpenLine(line, indent, colons) {
  const tokens = [];
  if (indent > 0) tokens.push({ kind: "plain", text: line.slice(0, indent) });
  tokens.push({ kind: "blame-ai", text: line.slice(indent, indent + colons) });
  const rest = line.slice(indent + colons);
  if (!rest) return tokens;
  let last = 0;
  for (const m of rest.matchAll(/(#\p{L}[\p{L}\p{N}\p{M}_-]*)|(:{3,})|(\.{3})|(\S+)/gu)) {
    const idx = m.index ?? 0;
    if (idx > last) tokens.push({ kind: "plain", text: rest.slice(last, idx) });
    if (m[1]) tokens.push({ kind: "tag", text: m[1] });
    else if (m[2]) tokens.push({ kind: "blame-ai", text: m[2] });
    else if (m[3]) tokens.push({ kind: "plain", text: m[3] });
    else tokens.push({ kind: "anchor", text: m[0] });
    last = idx + m[0].length;
  }
  if (last < rest.length) tokens.push({ kind: "plain", text: rest.slice(last) });
  return tokens;
}

/**
 * Tokenize a multi-line `.leaf` document into syntax-highlighted rows, preserving note-body
 * and column-0 fenced draft blocks.
 */
export function tokenizeLeafScript(source, options = {}) {
  const lines = String(source ?? "").split(/\r?\n/);
  const parseRefFn = typeof options?.parseRef === "function" ? options.parseRef : null;
  const rawNoteBodyFn =
    typeof options?.tokenizeNoteBodyLine === "function"
      ? options.tokenizeNoteBodyLine
      : (ln) => tokenizeLeafNoteBodyLine(ln, parseRefFn);
  // Optional caller-owned per-line memo: each line tokenizer is a pure function of the line text,
  // so unchanged lines return the identical token array across calls (cheap re-tokenize + stable
  // identity for incremental renderers). Callers must use one cache per parseRef/noteBody config.
  const cache = options?.lineCache instanceof Map ? options.lineCache : null;
  const memo = (tag, line, fn) => {
    if (!cache) return fn(line);
    const key = tag + line;
    let hit = cache.get(key);
    if (hit === undefined) {
      hit = fn(line);
      cache.set(key, hit);
    }
    return hit;
  };
  const noteBodyFn = (ln) => memo("n", ln, rawNoteBodyFn);
  const leafLineFn = (ln) => memo("l", ln, (s) => tokenizeLeafLine(s, parseRefFn));
  const result = new Array(lines.length);
  let inNote = Boolean(options?.initialNoteState?.inNote);
  let noteIndent = Number(options?.initialNoteState?.noteIndent ?? 0);
  let draftFenceLen = options?.initialNoteState?.inDraftFence ? 3 : 0;
  let draftFenceMaxIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;

    if (draftFenceLen > 0) {
      const closeInfo = draftFenceOpenInfo(line);
      if (
        closeInfo &&
        closeInfo.indent <= draftFenceMaxIndent &&
        closeInfo.colons >= draftFenceLen &&
        line.slice(closeInfo.indent + closeInfo.colons).trim().length === 0
      ) {
        const closeIndent = closeInfo.indent;
        result[i] = memo("c", line, (s) =>
          closeIndent > 0
            ? [
                { kind: "plain", text: s.slice(0, closeIndent) },
                { kind: "blame-ai", text: s.slice(closeIndent) },
              ]
            : [{ kind: "blame-ai", text: s }],
        );
        draftFenceLen = 0;
        draftFenceMaxIndent = 0;
      } else {
        result[i] = noteBodyFn(line);
      }
      continue;
    }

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
          result[i] = EMPTY_TOKENS;
          continue;
        }
        inNote = false;
      } else if (indent > noteIndent) {
        result[i] = noteBodyFn(line);
        continue;
      } else {
        inNote = false;
      }
    }

    const openInfo = draftFenceOpenInfo(line);
    if (openInfo) {
      result[i] = memo("o", line, (s) => tokenizeDraftFenceOpenLine(s, openInfo.indent, openInfo.colons));
      draftFenceLen = openInfo.colons;
      draftFenceMaxIndent = openInfo.indent;
      continue;
    }

    result[i] = /^-\s+\S/.test(trimmed) ? noteBodyFn(line) : leafLineFn(line);
    if (/^note\s*:(?:\s|$)/i.test(trimmed)) {
      inNote = true;
      noteIndent = indent;
    }
  }
  return result;
}
