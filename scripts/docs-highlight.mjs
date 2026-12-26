// Zero-dependency build-time syntax highlighters for Interleaf Docs.
// Delegates `.leaf` tokenization to the single-source `packages/interleaf/highlight.js`.
// Every highlighter preserves exact input text byte-for-byte when tags are stripped.

import {
  tokenizeLeafLine,
  tokenizeLeafNoteBodyLine,
  tokenizeLeafScript,
} from "../packages/interleaf/highlight.js";

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function span(cls, text) {
  return cls ? `<span class="${cls}">${escapeHtml(text)}</span>` : escapeHtml(text);
}

// ============================================================================
// Interleaf (.leaf) — delegates to packages/interleaf/highlight.js
// ============================================================================
const DOCS_LEAF_TOK_CLASS = {
  comment: "tok-comment",
  "header-kw": "tok-header",
  anchor: "tok-anchor",
  kw: "tok-kw",
  op: "tok-op",
  bracket: "tok-punct",
  ref: "tok-ref",
  strongs: "tok-strongs",
  string: "tok-str",
  regex: "tok-str",
  tag: "tok-tag",
  "blame-ai": "tok-ai",
  "blame-human": "tok-ok",
  "blame-source": "tok-ok",
  date: "tok-date",
};

function renderLeafTokensHtml(tokens) {
  let out = "";
  for (const tok of tokens) {
    const cls = DOCS_LEAF_TOK_CLASS[tok.kind] ?? (tok.kind.startsWith("style-") ? "tok-kw" : "");
    out += span(cls, tok.text);
  }
  return out;
}

const NOTE_STRONGS_RE = /\b[GH]\d{1,5}\b/g;

function tokenizeDocsNoteBodyLine(line) {
  const base = tokenizeLeafNoteBodyLine(line);
  const out = [];
  for (const tok of base) {
    if (tok.kind !== "plain" || !/[GH]\d/.test(tok.text)) {
      out.push(tok);
      continue;
    }
    let last = 0;
    for (const m of tok.text.matchAll(NOTE_STRONGS_RE)) {
      const idx = m.index ?? 0;
      if (idx > last) out.push({ kind: "plain", text: tok.text.slice(last, idx) });
      out.push({ kind: "strongs", text: m[0] });
      last = idx + m[0].length;
    }
    if (last < tok.text.length) out.push({ kind: "plain", text: tok.text.slice(last) });
  }
  return out;
}

export function highlightInterleafLine(line) {
  return renderLeafTokensHtml(tokenizeLeafLine(line));
}

export function highlightInterleaf(code) {
  const rows = tokenizeLeafScript(code, { tokenizeNoteBodyLine: tokenizeDocsNoteBodyLine });
  return rows.map(renderLeafTokensHtml).join("\n");
}

// ============================================================================
// Interleaf Part II Query Language (`query`)
// ============================================================================
const QUERY_TOKEN_RE =
  /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?:[^/\\]|\\.)+\/[a-z]*|\b(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains|where|group by|order by|limit|has no|has|and|or|not|in|asc|desc|contains)\b|\bai:[a-zA-Z0-9._*-]+|\b(?:human|source|group|rule|tool):[a-zA-Z0-9._*-]+|\b[GH]\d{1,5}\b|\b\d{4}-\d{2}-\d{2}\b|#[a-zA-Z0-9_*-]+|\b(?:OT|NT|DC|GEN|EXO|LEV|NUM|DEU|JOS|JDG|RUT|1SA|2SA|1KI|2KI|1CH|2CH|EZR|NEH|EST|JOB|PSA|PRO|ECC|SNG|ISA|JER|LAM|EZK|DAN|HOS|JOL|AMO|OBA|JON|MIC|NAM|HAB|ZEP|HAG|ZEC|MAL|MAT|MRK|LUK|JHN|ACT|ROM|1CO|2CO|GAL|EPH|PHP|COL|1TH|2TH|1TI|2TI|TIT|PHM|HEB|JAS|1PE|2PE|1JN|2JN|3JN|JUD|REV|TOB|JDT|ESG|WIS|SIR|BAR|LJE|S3Y|SUS|BEL|1MA|2MA|1ES|MAN|PS2|3MA|2ES|4MA|DAG)(?:\.\d+(?:-\d+)?(?:\.\d+(?:-\d+)?)?)?\b|<->|->|--|!=|<=|>=|[=<>~])/g;

const QUERY_KW_RE =
  /^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains|where|group by|order by|limit|has no|has|and|or|not|in|asc|desc|contains)$/;

export function highlightQueryLine(line) {
  if (/^\s*#/.test(line)) {
    return span("tok-comment", line);
  }
  let out = "";
  let last = 0;
  for (const m of line.matchAll(QUERY_TOKEN_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(line.slice(last, idx));
    const tok = m[0];
    let cls = "tok-ref";
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("/")) cls = "tok-str";
    else if (QUERY_KW_RE.test(tok)) cls = "tok-kw";
    else if (tok.startsWith("ai:")) cls = "tok-ai";
    else if (/^(?:human|source|group|rule|tool):/.test(tok)) cls = "tok-ok";
    else if (/^[GH]\d{1,5}$/.test(tok)) cls = "tok-strongs";
    else if (/^\d{4}-\d{2}-\d{2}$/.test(tok)) cls = "tok-date";
    else if (tok.startsWith("#")) cls = "tok-tag";
    else if (/^(?:<->|->|--|!=|<=|>=|[=<>~])$/.test(tok)) cls = "tok-op";
    out += span(cls, tok);
    last = idx + tok.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

// ============================================================================
// Bash / Shell (`bash`, `sh`, `zsh`, `shell`, `console`)
// ============================================================================
const BASH_VAR_RE = /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/g;

function highlightBashDoubleQuoted(str) {
  let out = "";
  let last = 0;
  for (const m of str.matchAll(BASH_VAR_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out += span("tok-str", str.slice(last, idx));
    out += span("tok-strongs", m[0]);
    last = idx + m[0].length;
  }
  if (last < str.length) out += span("tok-str", str.slice(last));
  return out;
}

export function highlightBash(code) {
  const lines = code.split("\n");
  let continued = false;
  return lines
    .map((line) => {
      if (/^\s*#/.test(line)) {
        continued = false;
        return span("tok-comment", line);
      }
      let out = "";
      let i = 0;
      const n = line.length;
      let expectCmd = !continued;
      continued = false;

      while (i < n) {
        const ch = line[i];

        // Whitespace
        if (ch === " " || ch === "\t") {
          const start = i;
          while (i < n && (line[i] === " " || line[i] === "\t")) i++;
          out += line.slice(start, i);
          continue;
        }

        // Inline comment: `#` preceded by whitespace (or start) and followed by whitespace/EOL/#
        if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
          const next = line[i + 1] ?? "";
          if (next === "" || next === " " || next === "\t" || next === "#") {
            out += span("tok-comment", line.slice(i));
            break;
          }
          // #tag argument
          const m = /^#[A-Za-z0-9_-]+/.exec(line.slice(i));
          if (m) {
            out += span("tok-tag", m[0]);
            i += m[0].length;
            expectCmd = false;
            continue;
          }
        }

        // ANSI-C string $'...'
        if (ch === "$" && line[i + 1] === "'") {
          const start = i;
          i += 2;
          while (i < n) {
            if (line[i] === "\\" && i + 1 < n) {
              i += 2;
              continue;
            }
            if (line[i] === "'") {
              i++;
              break;
            }
            i++;
          }
          out += span("tok-str", line.slice(start, i));
          expectCmd = false;
          continue;
        }

        // Single-quoted string
        if (ch === "'") {
          const start = i;
          i++;
          while (i < n && line[i] !== "'") i++;
          if (i < n) i++;
          out += span("tok-str", line.slice(start, i));
          expectCmd = false;
          continue;
        }

        // Double-quoted string (with $VAR highlighting inside)
        if (ch === '"') {
          const start = i;
          i++;
          while (i < n) {
            if (line[i] === "\\" && i + 1 < n) {
              i += 2;
              continue;
            }
            if (line[i] === '"') {
              i++;
              break;
            }
            i++;
          }
          out += highlightBashDoubleQuoted(line.slice(start, i));
          expectCmd = false;
          continue;
        }

        // Trailing line continuation backslash
        if (ch === "\\" && i === n - 1) {
          out += span("tok-op", "\\");
          continued = true;
          i++;
          continue;
        }

        // Shell operators
        if (
          (ch === "&" && line[i + 1] === "&") ||
          (ch === "|" && line[i + 1] === "|") ||
          (ch === ">" && line[i + 1] === ">")
        ) {
          const op = line.slice(i, i + 2);
          out += span("tok-op", op);
          i += 2;
          if (op === "&&" || op === "||") expectCmd = true;
          continue;
        }
        if (ch === "|" || ch === ";" || ch === ">" || ch === "<") {
          out += span("tok-op", ch);
          i++;
          if (ch === "|" || ch === ";") expectCmd = true;
          continue;
        }

        // Environment variable $VAR / ${VAR}
        if (ch === "$") {
          const m = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/.exec(line.slice(i));
          if (m) {
            out += span("tok-strongs", m[0]);
            i += m[0].length;
            expectCmd = false;
            continue;
          }
        }

        // Read contiguous unquoted shell word (stopping before whitespace/operators/quotes)
        const start = i;
        while (i < n && !/[\s|&;><"'\\]/.test(line[i])) i++;
        const word = line.slice(start, i);

        // Env assignment before command: FOO=bar
        if (expectCmd && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
          const eq = word.indexOf("=");
          out += span("tok-ref", word.slice(0, eq));
          out += span("tok-op", "=");
          out += escapeHtml(word.slice(eq + 1));
          continue;
        }

        // Command word
        if (expectCmd) {
          out += span("tok-fn", word);
          expectCmd = false;
          continue;
        }

        // CLI flag (--flag or -f / -fsSL, not bare `-` stdin sentinel)
        if (/^--?[A-Za-z0-9][A-Za-z0-9_-]*$/.test(word)) {
          out += span("tok-flag", word);
          continue;
        }

        out += escapeHtml(word);
      }

      return out;
    })
    .join("\n");
}

// ============================================================================
// JavaScript / TypeScript (`js`, `javascript`, `ts`, `typescript`, `jsx`, `tsx`)
// ============================================================================
const JS_KEYWORDS = new Set([
  "import",
  "export",
  "from",
  "as",
  "default",
  "const",
  "let",
  "var",
  "function",
  "return",
  "async",
  "await",
  "if",
  "else",
  "for",
  "of",
  "in",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "typeof",
  "instanceof",
  "void",
  "delete",
  "class",
  "extends",
  "super",
  "this",
  "static",
  "get",
  "set",
  "yield",
  "type",
  "interface",
  "enum",
  "implements",
  "readonly",
  "declare",
  "satisfies",
  "keyof",
  "infer",
  "namespace",
  "abstract",
  "public",
  "private",
  "protected",
]);

const JS_CONSTANTS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const JS_BUILTINS = new Set([
  "document",
  "window",
  "console",
  "Promise",
  "Array",
  "Object",
  "Map",
  "Set",
  "URL",
  "Response",
  "Request",
  "Error",
  "JSON",
  "Math",
  "Date",
  "RegExp",
  "CustomEvent",
  "HTMLElement",
  "Event",
  "fetch",
]);

const JS_MULTI_OPS = ["===", "!==", ">>>", "...", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/="];

function peekNonSpace(src, idx) {
  let j = idx;
  while (j < src.length && (src[j] === " " || src[j] === "\t")) j++;
  return j < src.length ? src[j] : "";
}

export function highlightJs(code) {
  let out = "";
  let i = 0;
  const n = code.length;
  let prevSig = ""; // last non-whitespace char or token marker

  while (i < n) {
    const ch = code[i];

    // Whitespace
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(code[i])) i++;
      out += code.slice(start, i);
      continue;
    }

    // Line comment
    if (ch === "/" && code[i + 1] === "/") {
      const start = i;
      while (i < n && code[i] !== "\n") i++;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }

    // Block comment
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i < n) i += 2;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }

    // Strings ("..." or '...')
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n && code[i] !== "\n") {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += span("tok-str", code.slice(start, i));
      prevSig = "str";
      continue;
    }

    // Template literal (`...`)
    if (ch === "`") {
      let segStart = i;
      i++;
      while (i < n) {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === "$" && code[i + 1] === "{") {
          out += span("tok-str", code.slice(segStart, i));
          out += span("tok-punct", "${");
          i += 2;
          const exprStart = i;
          let depth = 1;
          while (i < n && depth > 0) {
            if (code[i] === "{") depth++;
            else if (code[i] === "}") depth--;
            if (depth > 0) i++;
          }
          out += highlightJs(code.slice(exprStart, i));
          if (i < n && code[i] === "}") {
            out += span("tok-punct", "}");
            i++;
          }
          segStart = i;
          continue;
        }
        if (code[i] === "`") {
          i++;
          break;
        }
        i++;
      }
      if (segStart < i) out += span("tok-str", code.slice(segStart, i));
      prevSig = "str";
      continue;
    }

    // Number literal
    if (/\d/.test(ch) || (ch === "." && /\d/.test(code[i + 1] ?? ""))) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)n?/.exec(
        code.slice(i),
      );
      if (m) {
        out += span("tok-strongs", m[0]);
        i += m[0].length;
        prevSig = "num";
        continue;
      }
    }

    // Identifier / keyword / function / property
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(code[i])) i++;
      const word = code.slice(start, i);
      const nextCh = peekNonSpace(code, i);

      let cls = "";
      if (JS_KEYWORDS.has(word) && prevSig !== ".") {
        cls = "tok-kw";
      } else if (JS_CONSTANTS.has(word) && prevSig !== ".") {
        cls = "tok-ai";
      } else if (nextCh === "(") {
        cls = "tok-fn";
      } else if (nextCh === ":" && code[i + 1] !== ":" && (prevSig === "{" || prevSig === ",")) {
        cls = "tok-ref";
      } else if (prevSig !== "." && JS_BUILTINS.has(word)) {
        cls = "tok-ref";
      }
      out += span(cls, word);
      prevSig = "id";
      continue;
    }

    // Multi-char operators
    let matchedOp = "";
    for (const op of JS_MULTI_OPS) {
      if (code.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      out += span("tok-op", matchedOp);
      i += matchedOp.length;
      prevSig = matchedOp;
      continue;
    }

    // Single-char operators
    if (/[=+\-*/%!<>?:&|^~]/.test(ch)) {
      out += span("tok-op", ch);
      i++;
      prevSig = ch;
      continue;
    }

    // Punctuation
    if (/[{}()[\];,.]/.test(ch)) {
      out += span("tok-punct", ch);
      i++;
      prevSig = ch;
      continue;
    }

    out += escapeHtml(ch);
    i++;
    prevSig = ch;
  }

  return out;
}

// ============================================================================
// JSON / JSONC (`json`, `jsonc`)
// ============================================================================
export function highlightJson(code) {
  let out = "";
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i];

    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(code[i])) i++;
      out += code.slice(start, i);
      continue;
    }

    // JSONC comments
    if (ch === "/" && code[i + 1] === "/") {
      const start = i;
      while (i < n && code[i] !== "\n") i++;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i < n) i += 2;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }

    // String (key if followed by `:`, value otherwise)
    if (ch === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      const raw = code.slice(start, i);
      let j = i;
      while (j < n && /\s/.test(code[j])) j++;
      const isKey = code[j] === ":";
      out += span(isKey ? "tok-ref" : "tok-str", raw);
      continue;
    }

    // Number
    if (ch === "-" || /\d/.test(ch)) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(code.slice(i));
      if (m) {
        out += span("tok-strongs", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // true / false / null
    const lit = /^(?:true|false|null)\b/.exec(code.slice(i));
    if (lit) {
      out += span("tok-ai", lit[0]);
      i += lit[0].length;
      continue;
    }

    if (ch === ":") {
      out += span("tok-op", ":");
      i++;
      continue;
    }

    if (/[{}[\],]/.test(ch)) {
      out += span("tok-punct", ch);
      i++;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

// ============================================================================
// CSS / SCSS (`css`, `scss`)
// ============================================================================
const CSS_VALUE_KEYWORDS = new Set([
  "transparent",
  "none",
  "inherit",
  "initial",
  "unset",
  "revert",
  "auto",
  "currentColor",
  "block",
  "inline",
  "inline-block",
  "inline-flex",
  "flex",
  "grid",
  "hidden",
  "visible",
  "solid",
  "dashed",
  "dotted",
  "bold",
  "normal",
  "italic",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "serif",
  "sans-serif",
  "monospace",
]);

export function highlightCss(code) {
  let out = "";
  let i = 0;
  const n = code.length;
  let braceDepth = 0;
  let inValue = false;
  let inPseudoParens = false;

  while (i < n) {
    const ch = code[i];

    // Whitespace
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(code[i])) i++;
      out += code.slice(start, i);
      continue;
    }

    // Block comment
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i < n) i += 2;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }

    // String
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n && code[i] !== "\n") {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += span("tok-str", code.slice(start, i));
      continue;
    }

    // Structural braces / delimiters
    if (ch === "{") {
      out += span("tok-punct", "{");
      braceDepth++;
      inValue = false;
      inPseudoParens = false;
      i++;
      continue;
    }
    if (ch === "}") {
      out += span("tok-punct", "}");
      braceDepth = Math.max(0, braceDepth - 1);
      inValue = false;
      inPseudoParens = false;
      i++;
      continue;
    }
    if (ch === ";") {
      out += span("tok-punct", ";");
      inValue = false;
      i++;
      continue;
    }
    if (ch === "(") {
      out += span("tok-punct", "(");
      i++;
      continue;
    }
    if (ch === ")") {
      out += span("tok-punct", ")");
      inPseudoParens = false;
      i++;
      continue;
    }
    if (ch === ",") {
      out += span("tok-punct", ",");
      i++;
      continue;
    }

    // Selector context (outside `{ ... }`)
    if (braceDepth === 0) {
      if (ch === "@") {
        const m = /^@[a-zA-Z-]+/.exec(code.slice(i));
        if (m) {
          out += span("tok-kw", m[0]);
          i += m[0].length;
          continue;
        }
      }
      if (ch === ":") {
        const m = /^::?[a-zA-Z-]+/.exec(code.slice(i));
        if (m) {
          out += span("tok-ai", m[0]);
          i += m[0].length;
          if (code[i] === "(") inPseudoParens = true;
          continue;
        }
      }
      if (ch === "." || ch === "#") {
        const m = /^[.#][a-zA-Z_-][a-zA-Z0-9_-]*/.exec(code.slice(i));
        if (m) {
          out += span("tok-tag", m[0]);
          i += m[0].length;
          continue;
        }
      }
      if (/[a-zA-Z_-]/.test(ch)) {
        const m = /^[a-zA-Z_-][a-zA-Z0-9_-]*/.exec(code.slice(i));
        if (m) {
          out += span(inPseudoParens ? "tok-ref" : "tok-anchor", m[0]);
          i += m[0].length;
          continue;
        }
      }
      out += escapeHtml(ch);
      i++;
      continue;
    }

    // Declaration context (inside `{ ... }`)
    if (!inValue) {
      if (ch === ":") {
        out += span("tok-op", ":");
        inValue = true;
        i++;
        continue;
      }
      if (ch === "-" && code[i + 1] === "-") {
        const m = /^--[a-zA-Z0-9_-]+/.exec(code.slice(i));
        if (m) {
          out += span("tok-ref", m[0]);
          i += m[0].length;
          continue;
        }
      }
      if (/[a-zA-Z-]/.test(ch)) {
        const m = /^[a-zA-Z-][a-zA-Z0-9_-]*/.exec(code.slice(i));
        if (m) {
          out += span("tok-kw", m[0]);
          i += m[0].length;
          continue;
        }
      }
      out += escapeHtml(ch);
      i++;
      continue;
    }

    // Declaration value context (after `:`)
    if (ch === "#") {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(code.slice(i));
      if (m) {
        out += span("tok-strongs", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (ch === "-" && code[i + 1] === "-") {
      const m = /^--[a-zA-Z0-9_-]+/.exec(code.slice(i));
      if (m) {
        out += span("tok-ref", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (/\d/.test(ch) || ((ch === "." || ch === "-") && /\d/.test(code[i + 1] ?? ""))) {
      const m = /^-?(?:\d+\.?\d*|\.\d+)(?:[a-zA-Z%]+)?/.exec(code.slice(i));
      if (m) {
        out += span("tok-strongs", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (ch === "!" && /^!important\b/.test(code.slice(i))) {
      out += span("tok-kw", "!important");
      i += "!important".length;
      continue;
    }

    if (/[a-zA-Z_-]/.test(ch)) {
      const m = /^[a-zA-Z_-][a-zA-Z0-9_-]*/.exec(code.slice(i));
      if (m) {
        const word = m[0];
        const next = code[i + word.length] ?? "";
        if (next === "(") {
          out += span("tok-fn", word);
        } else if (CSS_VALUE_KEYWORDS.has(word)) {
          out += span("tok-ai", word);
        } else {
          out += escapeHtml(word);
        }
        i += word.length;
        continue;
      }
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

// ============================================================================
// HTML / XML / SVG (`html`, `htm`, `xml`, `svg`)
// Highlights embedded `.leaf` inside `<interleaf-passage><pre>...</pre></interleaf-passage>`,
// plus embedded `<script>` (JS) and `<style>` (CSS) blocks.
// ============================================================================
function highlightHtmlTag(rawTag) {
  let out = "";
  let i = 0;
  const n = rawTag.length;

  // Opening `<` or `</`
  if (rawTag.startsWith("</")) {
    out += span("tok-punct", "</");
    i = 2;
  } else {
    out += span("tok-punct", "<");
    i = 1;
  }

  // Tag name
  const nameMatch = /^[A-Za-z][A-Za-z0-9:._-]*/.exec(rawTag.slice(i));
  if (nameMatch) {
    out += span("tok-anchor", nameMatch[0]);
    i += nameMatch[0].length;
  }

  while (i < n) {
    const ch = rawTag[i];

    // Closing `/>` or `>`
    if (rawTag.slice(i) === "/>") {
      out += span("tok-punct", "/>");
      break;
    }
    if (rawTag.slice(i) === ">") {
      out += span("tok-punct", ">");
      break;
    }

    // Whitespace
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(rawTag[i])) i++;
      out += rawTag.slice(start, i);
      continue;
    }

    // Attribute name
    const attrMatch = /^[A-Za-z_:][A-Za-z0-9:._-]*/.exec(rawTag.slice(i));
    if (attrMatch) {
      out += span("tok-ref", attrMatch[0]);
      i += attrMatch[0].length;
      continue;
    }

    if (ch === "=") {
      out += span("tok-op", "=");
      i++;
      continue;
    }

    // Quoted attribute value
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n && rawTag[i] !== quote) i++;
      if (i < n) i++;
      out += span("tok-str", rawTag.slice(start, i));
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

export function highlightHtml(code) {
  let out = "";
  let i = 0;
  const n = code.length;
  let interleafDepth = 0;

  while (i < n) {
    // HTML comment <!-- ... -->
    if (code.startsWith("<!--", i)) {
      const end = code.indexOf("-->", i + 4);
      const stop = end === -1 ? n : end + 3;
      out += span("tok-comment", code.slice(i, stop));
      i = stop;
      continue;
    }

    // Doctype <!DOCTYPE ...>
    if (/^<!doctype\b/i.test(code.slice(i))) {
      const end = code.indexOf(">", i);
      const stop = end === -1 ? n : end + 1;
      out += span("tok-kw", code.slice(i, stop));
      i = stop;
      continue;
    }

    // Tag <...>
    if (code[i] === "<" && /^<\/?[A-Za-z]/.test(code.slice(i))) {
      // Find matching `>` outside attribute quotes
      let j = i + 1;
      let quote = "";
      while (j < n) {
        const c = code[j];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ">") {
          j++;
          break;
        }
        j++;
      }
      const rawTag = code.slice(i, j);
      const tagMeta = /^<(\/?)([A-Za-z][A-Za-z0-9:._-]*)/.exec(rawTag);
      const isClosing = Boolean(tagMeta?.[1]);
      const tagName = (tagMeta?.[2] || "").toLowerCase();
      const isSelfClosing = rawTag.endsWith("/>");

      out += highlightHtmlTag(rawTag);
      i = j;

      if (tagName === "interleaf-passage" && !isSelfClosing) {
        interleafDepth = isClosing ? Math.max(0, interleafDepth - 1) : interleafDepth + 1;
      }

      // Highlight embedded `.leaf` inside `<interleaf-passage><pre>...</pre></interleaf-passage>`
      if (!isClosing && !isSelfClosing && tagName === "pre" && interleafDepth > 0) {
        const closeIdx = code.toLowerCase().indexOf("</pre>", i);
        if (closeIdx !== -1) {
          const inner = code.slice(i, closeIdx);
          const trimmed = inner.trim();
          out += trimmed && trimmed !== "..." ? highlightInterleaf(inner) : escapeHtml(inner);
          i = closeIdx;
        }
      } else if (!isClosing && !isSelfClosing && (tagName === "script" || tagName === "style")) {
        const closeTag = `</${tagName}>`;
        const closeIdx = code.toLowerCase().indexOf(closeTag, i);
        if (closeIdx !== -1) {
          const inner = code.slice(i, closeIdx);
          out += tagName === "script" ? highlightJs(inner) : highlightCss(inner);
          i = closeIdx;
        }
      }
      continue;
    }

    // Plain text between tags
    const nextLt = code.indexOf("<", i + 1);
    const stop = nextLt === -1 ? n : nextLt;
    out += escapeHtml(code.slice(i, stop));
    i = stop;
  }

  return out;
}

const PYTHON_KEYWORDS = new Set([
  "import", "from", "as", "def", "class", "return", "if", "elif", "else", "for", "in",
  "while", "try", "except", "finally", "with", "yield", "lambda", "pass", "break",
  "continue", "raise", "assert", "and", "or", "not", "is", "async", "await", "del",
]);
const PYTHON_CONSTANTS = new Set(["True", "False", "None"]);

const SWIFT_KOTLIN_KEYWORDS = new Set([
  "import", "let", "var", "val", "func", "fun", "return", "if", "else", "for", "in",
  "while", "switch", "when", "case", "guard", "try", "catch", "throw", "throws",
  "async", "await", "struct", "class", "enum", "object", "data", "protocol", "interface",
  "public", "private", "internal", "static", "override", "extension", "as", "is", "do",
]);
const SWIFT_KOTLIN_CONSTANTS = new Set(["true", "false", "nil", "null"]);

const BLOOD_KEYWORDS = new Set([
  "namespace", "pub", "fn", "let", "var", "mut", "const", "struct", "enum", "type",
  "impl", "trait", "where", "if", "else", "match", "for", "in", "while", "loop",
  "return", "break", "continue", "use", "mod", "as", "is", "assert", "test", "try",
  "catch", "throw", "effect", "handle", "with", "perform", "resume", "region",
]);
const BLOOD_CONSTANTS = new Set(["true", "false", "Some", "None", "Ok", "Err", "self"]);

export function highlightCLike(code, { keywords, constants, hashComments = false }) {
  let out = "";
  let i = 0;
  const n = code.length;
  let prevSig = "";

  while (i < n) {
    const ch = code[i];
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(code[i])) i++;
      out += code.slice(start, i);
      continue;
    }
    if ((hashComments && ch === "#") || (!hashComments && ch === "/" && code[i + 1] === "/")) {
      const start = i;
      while (i < n && code[i] !== "\n") i++;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }
    if (!hashComments && ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      if (i < n) i += 2;
      out += span("tok-comment", code.slice(start, i));
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n && code[i] !== "\n") {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += span("tok-str", code.slice(start, i));
      prevSig = "str";
      continue;
    }
    if (/\d/.test(ch)) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?)/.exec(code.slice(i));
      if (m) {
        out += span("tok-strongs", m[0]);
        i += m[0].length;
        prevSig = "num";
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_]/.test(code[i])) i++;
      const word = code.slice(start, i);
      const nextCh = peekNonSpace(code, i);
      let cls = "";
      if (keywords.has(word) && prevSig !== ".") cls = "tok-kw";
      else if (constants.has(word) && prevSig !== ".") cls = "tok-ai";
      else if (nextCh === "(") cls = "tok-fn";
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) cls = "tok-ref";
      out += span(cls, word);
      prevSig = "id";
      continue;
    }
    if (/[=+\-*/%!<>?:&|^~]/.test(ch)) {
      out += span("tok-op", ch);
      i++;
      prevSig = ch;
      continue;
    }
    if (/[{}()[\];,.]/.test(ch)) {
      out += span("tok-punct", ch);
      i++;
      prevSig = ch;
      continue;
    }
    out += escapeHtml(ch);
    i++;
    prevSig = ch;
  }
  return out;
}

// ============================================================================
// Unified dispatcher for fenced docs code blocks
// ============================================================================
export function highlightCode(lang, code) {
  const normalized = String(lang || "").trim().toLowerCase();
  switch (normalized) {
    case "interleaf":
    case "leaf":
      return highlightInterleaf(code);
    case "query":
      return code.split("\n").map(highlightQueryLine).join("\n");
    case "bash":
    case "sh":
    case "zsh":
    case "shell":
    case "console":
      return highlightBash(code);
    case "js":
    case "javascript":
    case "mjs":
    case "cjs":
    case "ts":
    case "typescript":
    case "jsx":
    case "tsx":
      return highlightJs(code);
    case "python":
    case "py":
      return highlightCLike(code, { keywords: PYTHON_KEYWORDS, constants: PYTHON_CONSTANTS, hashComments: true });
    case "swift":
    case "kotlin":
    case "kt":
      return highlightCLike(code, { keywords: SWIFT_KOTLIN_KEYWORDS, constants: SWIFT_KOTLIN_CONSTANTS, hashComments: false });
    case "blood":
      return highlightCLike(code, { keywords: BLOOD_KEYWORDS, constants: BLOOD_CONSTANTS, hashComments: false });
    case "html":
    case "htm":
    case "xml":
    case "svg":
      return highlightHtml(code);
    case "css":
    case "scss":
      return highlightCss(code);
    case "json":
    case "jsonc":
      return highlightJson(code);
    default:
      return escapeHtml(code);
  }
}
