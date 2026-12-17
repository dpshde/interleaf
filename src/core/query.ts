import {
  BOOK_BY_CODE,
  BOOKS,
  bookSections,
  CATHOLIC_DC_CODES,
  expandRefToVerses,
  humanRefLabel,
  isValidSectionName,
  parseRef,
  refInScope,
  resolveBookCode,
  type StrongsEntry,
  type Translation,
  type VerseEntry,
} from "./bible";
import type {
  Artifact,
  Blame,
  ChainDef,
  MarkArtifact,
  MarkStyle,
  ParsedDocument,
  XrefRel,
} from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import { callWasm, getEngVerseCounts } from "./wasm-bridge";

export interface EvalContext {
  readonly ref: string;
  readonly from?: string;
  readonly to?: string;
  readonly verse?: VerseEntry;
  readonly artifact?: Artifact;
  readonly chain?: ChainDef;
  readonly activeTranslation: Translation;
  readonly docArtifacts?: readonly Artifact[];
  readonly docChains?: readonly ChainDef[];
  readonly provider: StudyProvider;
}

export const QUERY_TARGET_LIST = [
  "verses",
  "chapters",
  "marks",
  "xrefs",
  "notes",
  "reads",
  "artifacts",
  "chains",
] as const;

export type QueryTarget = (typeof QUERY_TARGET_LIST)[number];

export const VALID_GROUP_BY_FIELDS = new Set([
  "book",
  "chapter",
  "testament",
  "section",
  "by",
  "actor",
  "verified",
  "trusted",
  "style",
  "rel",
  "plan",
  "tr",
  "date",
  "tag",
  "kind",
  "file",
]);

export const VALID_ORDER_BY_FIELDS = new Set([
  "ref",
  "date",
  "by",
  "book",
  "kind",
  "line",
  "title",
  "file",
]);

const REF_FIELDS = new Set(["ref", "from", "to", "links"]);
const RANGE_FIELDS = new Set(["date", "ref", "from", "to"]);
const KNOWN_SCALAR_FIELDS = new Set([
  "ref",
  "from",
  "to",
  "links",
  "scope",
  "book",
  "testament",
  "section",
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
  "has",
  "bidirectional",
  "text",
  "word",
  "strongs",
  "entity",
]);

const HAS_VALUES = new Set([
  "any",
  "artifact",
  "mark",
  "highlight",
  "note",
  "xref",
  "read",
  "ai",
  "unverified",
  "backlink",
  "chain",
  "tag",
  "quote",
  "plan",
  "date",
  "tr",
]);

const STYLE_VALUES = new Set(["gold", "blue", "green", "pink", "purple", "orange", "underline"]);
const REL_VALUES = new Set(["quotes", "alludes", "fulfills", "parallel", "contrasts", "see", "none"]);
const KIND_VALUES = new Set(["mark", "note", "xref", "read", "chain"]);
const SCOPE_VALUES = new Set(["book", "chapter", "verse", "range"]);
const TESTAMENT_VALUES = new Set(["ot", "nt", "dc"]);
const ACTOR_VALUES = new Set(["human", "source", "ai", "group", "rule"]);
const BOOL_VALUES = new Set(["true", "false"]);

type CompareOp = "=" | "!=" | "in" | "not in" | "~" | "!~" | "<" | "<=" | ">" | ">=";
type ArrowKind = "->" | "<->" | "--";

type Token =
  | { readonly type: "lparen" | "rparen" | "comma" | "and" | "or" | "not" | "contains" }
  | { readonly type: "op"; readonly value: "=" | "!=" | "in" | "~" | "!~" | "<" | "<=" | ">" | ">=" }
  | { readonly type: "arrow"; readonly value: ArrowKind }
  | { readonly type: "regex"; readonly pattern: string; readonly flags: string }
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "ident"; readonly value: string };

type RhsValue =
  | { readonly kind: "scalar"; readonly value: string; readonly isString: boolean }
  | { readonly kind: "regex"; readonly pattern: string; readonly flags: string; readonly re: RegExp }
  | { readonly kind: "list"; readonly values: readonly string[] };

export type WhereAst =
  | { readonly kind: "true" }
  | { readonly kind: "or"; readonly left: WhereAst; readonly right: WhereAst }
  | { readonly kind: "and"; readonly left: WhereAst; readonly right: WhereAst }
  | { readonly kind: "not"; readonly expr: WhereAst }
  | { readonly kind: "cmp"; readonly field: string; readonly op: CompareOp; readonly rhs: RhsValue };

function isTextField(field: string): boolean {
  return field.toLowerCase() === "text" || /^text\[[a-z0-9_-]{2,12}\]$/i.test(field);
}

function isWordField(field: string): boolean {
  return field.toLowerCase() === "word" || /^word\[[a-z0-9_-]{2,12}\]$/i.test(field);
}

function isKnownField(field: string): boolean {
  return KNOWN_SCALAR_FIELDS.has(field.toLowerCase()) || isTextField(field) || isWordField(field);
}

function tokenizeExpr(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    if (/\s/.test(expr[i])) {
      i++;
      continue;
    }
    if (expr[i] === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (expr[i] === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (expr[i] === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if (expr[i] === "!" && expr[i + 1] === "=") {
      tokens.push({ type: "op", value: "!=" });
      i += 2;
      continue;
    }
    if (expr[i] === "!" && expr[i + 1] === "~") {
      tokens.push({ type: "op", value: "!~" });
      i += 2;
      continue;
    }
    if (expr[i] === "<" && expr[i + 1] === "-" && expr[i + 2] === ">") {
      tokens.push({ type: "arrow", value: "<->" });
      i += 3;
      continue;
    }
    if (expr[i] === "-" && expr[i + 1] === ">") {
      tokens.push({ type: "arrow", value: "->" });
      i += 2;
      continue;
    }
    if (expr[i] === "-" && expr[i + 1] === "-") {
      tokens.push({ type: "arrow", value: "--" });
      i += 2;
      continue;
    }
    if (expr[i] === "<" && expr[i + 1] === "=") {
      tokens.push({ type: "op", value: "<=" });
      i += 2;
      continue;
    }
    if (expr[i] === ">" && expr[i + 1] === "=") {
      tokens.push({ type: "op", value: ">=" });
      i += 2;
      continue;
    }
    if (expr[i] === "=" || expr[i] === "~" || expr[i] === "<" || expr[i] === ">") {
      tokens.push({ type: "op", value: expr[i] as "=" | "~" | "<" | ">" });
      i++;
      continue;
    }
    if (expr[i] === '"') {
      let j = i + 1;
      let val = "";
      let closed = false;
      while (j < expr.length) {
        if (expr[j] === "\\" && j + 1 < expr.length) {
          val += expr[j + 1];
          j += 2;
        } else if (expr[j] === '"') {
          closed = true;
          j++;
          break;
        } else {
          val += expr[j];
          j++;
        }
      }
      if (!closed) throw new Error("Unterminated string literal in where expression");
      tokens.push({ type: "string", value: val });
      i = j;
      continue;
    }
    if (expr[i] === "/") {
      let j = i + 1;
      let pat = "";
      let closed = false;
      while (j < expr.length) {
        if (expr[j] === "\\" && j + 1 < expr.length) {
          pat += "\\" + expr[j + 1];
          j += 2;
        } else if (expr[j] === "/") {
          closed = true;
          j++;
          break;
        } else {
          pat += expr[j];
          j++;
        }
      }
      if (!closed) throw new Error("Unterminated regex literal in where expression");
      let flags = "";
      while (j < expr.length && /[gimsuy]/.test(expr[j])) {
        flags += expr[j];
        j++;
      }
      tokens.push({ type: "regex", pattern: pat, flags });
      i = j;
      continue;
    }
    let j = i;
    while (
      j < expr.length &&
      !/[\s(),=~!<>]/.test(expr[j]) &&
      !(expr[j] === "-" && (expr[j + 1] === ">" || expr[j + 1] === "-"))
    ) {
      j++;
    }
    if (j === i) {
      throw new Error(`Unexpected character '${expr[i]}' in where expression`);
    }
    const word = expr.slice(i, j);
    const lower = word.toLowerCase();
    if (lower === "and") tokens.push({ type: "and" });
    else if (lower === "or") tokens.push({ type: "or" });
    else if (lower === "not") tokens.push({ type: "not" });
    else if (lower === "in") tokens.push({ type: "op", value: "in" });
    else if (lower === "contains") tokens.push({ type: "contains" });
    else tokens.push({ type: "ident", value: word });
    i = j;
  }
  return tokens;
}

function isValidIsoDateValue(s: string, allowWildcard: boolean): boolean {
  const t = s.trim();
  if (!t) return false;
  if (allowWildcard && t.toLowerCase() === "none") return true;
  if (allowWildcard && t.endsWith("*")) {
    const prefix = t.slice(0, -1);
    return prefix.length >= 1 && prefix.length <= 10 && /^\d[\d-]*$/.test(prefix);
  }
  const parts = t.split("-");
  if (parts.length === 1) return /^\d{4}$/.test(parts[0]);
  if (parts.length === 2) {
    const mo = Number(parts[1]);
    return /^\d{4}$/.test(parts[0]) && /^\d{2}$/.test(parts[1]) && mo >= 1 && mo <= 12;
  }
  if (parts.length === 3) {
    const mo = Number(parts[1]);
    const dy = Number(parts[2]);
    return (
      /^\d{4}$/.test(parts[0]) &&
      /^\d{2}$/.test(parts[1]) &&
      /^\d{2}$/.test(parts[2]) &&
      mo >= 1 &&
      mo <= 12 &&
      dy >= 1 &&
      dy <= 31
    );
  }
  return false;
}

function isValidStrongsAtom(s: string): boolean {
  return /^[GH](?:\d{1,5}|\d{0,5}\*)$/i.test(s.trim());
}

function rhsScalarValues(rhs: RhsValue): readonly string[] {
  return rhs.kind === "list" ? rhs.values : rhs.kind === "scalar" ? [rhs.value] : [];
}

function validateComparison(field: string, op: CompareOp, rhs: RhsValue): void {
  const f = field.toLowerCase();
  if (!isKnownField(field)) {
    throw new Error(
      `Unknown query field '${field}'. Valid fields: ref, from, to, links, scope, book, testament, section, by, actor, verified, trusted, style, tag, rel, plan, tr, date, kind, has, bidirectional, text, text[<TR>], word, word[<TR>], strongs, entity.`,
    );
  }
  if (rhs.kind === "regex" && op !== "~" && op !== "!~") {
    throw new Error(`Regex literal '/${rhs.pattern}/${rhs.flags}' can only be used with '~', '!~', or 'contains' (got '${op}')`);
  }
  if ((op === "<" || op === "<=" || op === ">" || op === ">=") && !RANGE_FIELDS.has(f)) {
    throw new Error(`Range operator '${op}' is only supported on date, ref, from, or to (got '${field}')`);
  }
  if (rhs.kind === "list" && op !== "in" && op !== "not in") {
    throw new Error(`Value list '(...)' requires 'in' or 'not in' (got '${op}')`);
  }
  if ((op === "in" || op === "not in") && rhs.kind !== "list" && !REF_FIELDS.has(f)) {
    throw new Error(`Operator '${op}' on '${field}' expects a parenthesized list, e.g. ${field} ${op} (a, b)`);
  }
  if (REF_FIELDS.has(f)) {
    if (op === "~" || op === "!~") {
      throw new Error(
        `Operator '${op}' is not supported on '${field}'. Use 'in' for scope matching or 'ref in <scope> contains "..."' to search text within a scope.`,
      );
    }
    for (const v of rhsScalarValues(rhs)) {
      if (op === "in" || op === "not in") {
        if (!isValidScopeAtom(v)) {
          throw new Error(
            `Unknown passage scope '${v}' on '${field}'. Expected OT, NT, DC, a section, or a Bible reference (e.g. ROM.8, ISA.53).`,
          );
        }
      } else if (op === "=" || op === "!=") {
        const isWild = v.endsWith("*") && v.length >= 2;
        if (!isWild && !parseRef(v)) {
          throw new Error(
            `Invalid Bible reference '${v}' on '${field}'. Expected a canonical reference (e.g. ROM.8.1) or use '${field} in' for scopes.`,
          );
        }
      } else if (!parseRef(v)) {
        throw new Error(`Invalid Bible reference '${v}' in range comparison on '${field}'.`);
      }
    }
  }
  if (f === "has") {
    if (op === "~" || op === "!~") {
      throw new Error("Operator '~' is not supported on 'has'. Use 'has note' or 'has no read'.");
    }
    for (const v of rhsScalarValues(rhs)) {
      if (!HAS_VALUES.has(v.toLowerCase())) {
        throw new Error(
          `Unknown 'has' value '${v}'. Expected: any, mark, note, xref, read, ai, unverified, backlink, chain, tag, quote, plan, date, tr.`,
        );
      }
    }
  }
  if (f === "date") {
    if (op === "~" || op === "!~") {
      throw new Error(`Operator '${op}' is not supported on 'date'. Use 'date = 2026-*' or range operators ('>=', '<=').`);
    }
    const allowWild = op === "=" || op === "!=" || op === "in" || op === "not in";
    for (const v of rhsScalarValues(rhs)) {
      if (!isValidIsoDateValue(v, allowWild)) {
        throw new Error(`Invalid date '${v}'. Expected ISO YYYY-MM-DD, a wildcard like 2026-*, or 'none'.`);
      }
    }
  }
  if (
    f === "style" ||
    f === "rel" ||
    f === "kind" ||
    f === "scope" ||
    f === "testament" ||
    f === "actor" ||
    f === "trusted" ||
    f === "bidirectional"
  ) {
    if (op === "~" || op === "!~") {
      throw new Error(`Operator '${op}' is not supported on '${field}'. Use '=' or 'in'.`);
    }
    const allowed =
      f === "style"
        ? STYLE_VALUES
        : f === "rel"
          ? REL_VALUES
          : f === "kind"
            ? KIND_VALUES
            : f === "scope"
              ? SCOPE_VALUES
              : f === "testament"
                ? TESTAMENT_VALUES
                : f === "actor"
                  ? ACTOR_VALUES
                  : BOOL_VALUES;
    for (const v of rhsScalarValues(rhs)) {
      if (v.endsWith("*")) continue;
      if (!allowed.has(v.toLowerCase())) {
        throw new Error(`Unknown '${field}' value '${v}'. Expected: ${Array.from(allowed).join(", ")}.`);
      }
    }
  }
  if (f === "book") {
    if (op === "~" || op === "!~") {
      throw new Error(`Operator '${op}' is not supported on 'book'. Use '=' or 'in' (e.g. book = ROM).`);
    }
    for (const v of rhsScalarValues(rhs)) {
      if (v.endsWith("*")) continue;
      if (!resolveBookCode(v)) {
        throw new Error(`Unknown book '${v}'. Expected a USFM book code or book name (e.g. ROM, PSA, Genesis).`);
      }
    }
  }
  if (f === "section" && op !== "~" && op !== "!~") {
    for (const v of rhsScalarValues(rhs)) {
      if (v.endsWith("*")) continue;
      if (!isValidSectionName(v)) {
        throw new Error(
          `Unknown section '${v}'. Expected: Torah (Pentateuch), History, Wisdom (Poetry), Prophets (Major/Minor Prophets), Gospels, Acts, Epistles (Pauline/General Epistles), Apocalyptic, or Deuterocanon.`,
        );
      }
    }
  }
  if (f === "strongs" && op !== "~" && op !== "!~") {
    for (const v of rhsScalarValues(rhs)) {
      if (!isValidStrongsAtom(v)) {
        throw new Error(`Invalid Strong's code '${v}'. Expected a Greek or Hebrew code like G4151 or H2617.`);
      }
    }
  }
  if (f === "tr" && op !== "~" && op !== "!~") {
    for (const v of rhsScalarValues(rhs)) {
      if (v.endsWith("*") || v.toLowerCase() === "none") continue;
      if (!/^[A-Za-z0-9_-]{2,12}$/.test(v)) {
        throw new Error(`Invalid translation code '${v}' on 'tr'. Expected a 2–12 character code like BSB, ESV, KJV, or 'none'.`);
      }
    }
  }
}

function isValidScopeAtom(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed) return false;
  const up = trimmed.toUpperCase();
  if (up === "OT" || up === "NT" || up === "DC") return true;
  if (isValidSectionName(trimmed)) return true;
  return parseRef(trimmed) !== null;
}

function validateArrowScope(val: RhsValue | null, arrow: ArrowKind): void {
  if (!val) return;
  if (val.kind === "regex") {
    throw new Error(`Regex literal is not valid in '${arrow}' passage scope.`);
  }
  const vals = val.kind === "list" ? val.values : [val.value];
  for (const v of vals) {
    if (!isValidScopeAtom(v)) {
      throw new Error(
        `Unknown passage scope '${v}' in '${arrow}' filter. Expected OT, NT, DC, a section, or a Bible reference (e.g. ROM.8, ISA.53).`,
      );
    }
  }
}

function buildArrowAst(lhs: RhsValue | null, arrow: ArrowKind, rhs: RhsValue | null): WhereAst {
  validateArrowScope(lhs, arrow);
  validateArrowScope(rhs, arrow);

  const cmp = (field: string, op: CompareOp, val: RhsValue): WhereAst => ({ kind: "cmp", field, op, rhs: val });
  const bidirTrue = (): WhereAst => cmp("bidirectional", "=", { kind: "scalar", value: "true", isString: false });
  const kindXref = (): WhereAst => cmp("kind", "=", { kind: "scalar", value: "xref", isString: false });
  const and = (left: WhereAst, right: WhereAst): WhereAst => ({ kind: "and", left, right });
  const or = (left: WhereAst, right: WhereAst): WhereAst => ({ kind: "or", left, right });

  // Model B: `->` is directed & inclusive of `<->`; `<->` is strictly bidirectional; `--` is undirected
  if (arrow === "->") {
    if (lhs && rhs) {
      const fwd = and(cmp("from", "in", lhs), cmp("to", "in", rhs));
      const revBi = and(bidirTrue(), and(cmp("from", "in", rhs), cmp("to", "in", lhs)));
      return or(fwd, revBi);
    }
    if (lhs) {
      return and(kindXref(), or(cmp("from", "in", lhs), and(bidirTrue(), cmp("to", "in", lhs))));
    }
    if (rhs) {
      return or(cmp("to", "in", rhs), and(bidirTrue(), cmp("from", "in", rhs)));
    }
    return kindXref();
  }
  if (arrow === "<->") {
    if (lhs && rhs) {
      return and(
        bidirTrue(),
        or(and(cmp("from", "in", lhs), cmp("to", "in", rhs)), and(cmp("from", "in", rhs), cmp("to", "in", lhs))),
      );
    }
    const side = lhs ?? rhs;
    if (side) {
      return and(bidirTrue(), or(cmp("from", "in", side), cmp("to", "in", side)));
    }
    return bidirTrue();
  }
  // Undirected `--`
  if (lhs && rhs) {
    return or(and(cmp("from", "in", lhs), cmp("to", "in", rhs)), and(cmp("from", "in", rhs), cmp("to", "in", lhs)));
  }
  const side = lhs ?? rhs;
  if (side) {
    return and(kindXref(), or(cmp("from", "in", side), cmp("to", "in", side)));
  }
  return kindXref();
}

export function parseWhereAst(
  expr: string,
): { readonly ok: true; readonly ast: WhereAst } | { readonly ok: false; readonly error: string } {
  const trimmed = expr.trim();
  if (!trimmed) return { ok: true, ast: { kind: "true" } };

  try {
    const tokens = tokenizeExpr(trimmed);
    let pos = 0;

    function parseOr(): WhereAst {
      let left = parseAnd();
      while (tokens[pos]?.type === "or") {
        pos++;
        const right = parseAnd();
        left = { kind: "or", left, right };
      }
      return left;
    }

    function parseAnd(): WhereAst {
      let left = parseUnary();
      while (true) {
        if (tokens[pos]?.type === "and") {
          pos++;
          const right = parseUnary();
          left = { kind: "and", left, right };
        } else if (
          tokens[pos]?.type === "contains" ||
          (tokens[pos]?.type === "not" && tokens[pos + 1]?.type === "contains")
        ) {
          const right = parseUnary();
          left = { kind: "and", left, right };
        } else {
          break;
        }
      }
      return left;
    }

    function parseMultiIdentMatch(maxLen: number, pred: (cand: string) => boolean): string | null {
      const idents: string[] = [];
      let k = pos;
      while (idents.length < maxLen) {
        const tk = tokens[k];
        if (tk?.type === "ident" && tk.value.toLowerCase() !== "has") {
          idents.push(tk.value);
          k++;
        } else {
          break;
        }
      }
      if (idents.length < 2) return null;
      for (let len = idents.length; len >= 2; len--) {
        const joined = idents.slice(0, len).join(" ");
        if (pred(joined)) {
          pos += len;
          return joined;
        }
      }
      return null;
    }

    function parseList(allowMultiIdent = false): RhsValue {
      // Consumes '(' already seen at tokens[pos]
      pos++;
      const values: string[] = [];
      if (tokens[pos]?.type === "rparen") {
        throw new Error("Empty value list '()' is not allowed");
      }
      while (pos < tokens.length) {
        const tok = tokens[pos++];
        if (!tok || (tok.type !== "ident" && tok.type !== "string")) {
          throw new Error("Expected value inside '(...)' list");
        }
        if (tok.type === "ident" && allowMultiIdent) {
          const parts = [tok.value];
          while (tokens[pos]?.type === "ident") {
            parts.push((tokens[pos++] as { type: "ident"; value: string }).value);
          }
          values.push(parts.join(" "));
        } else {
          values.push(tok.value);
        }
        if (tokens[pos]?.type === "comma") {
          pos++;
          continue;
        }
        if (tokens[pos]?.type === "rparen") {
          pos++;
          return { kind: "list", values };
        }
        throw new Error("Expected ',' or ')' in value list");
      }
      throw new Error("Expected closing ')' for value list");
    }

    function parseRhsForField(field: string, op: CompareOp, context: string): RhsValue {
      const f = field.toLowerCase();
      const isRef = REF_FIELDS.has(f);
      const isSection = f === "section";
      const isBook = f === "book";
      const rhsTok = tokens[pos];
      if (!rhsTok) {
        throw new Error(`Expected value after '${context}'`);
      }
      if (rhsTok.type === "lparen") {
        return parseList(isRef || isSection || isBook);
      }
      if (rhsTok.type === "regex") {
        pos++;
        let re: RegExp;
        try {
          re = new RegExp(rhsTok.pattern, rhsTok.flags);
        } catch (err) {
          throw new Error(`Invalid regex '/${rhsTok.pattern}/${rhsTok.flags}': ${err instanceof Error ? err.message : String(err)}`);
        }
        return { kind: "regex", pattern: rhsTok.pattern, flags: rhsTok.flags, re };
      }
      if (rhsTok.type === "string") {
        pos++;
        return { kind: "scalar", value: rhsTok.value, isString: true };
      }
      if (rhsTok.type === "ident") {
        if (isRef) {
          const requireRef = op !== "in" && op !== "not in";
          const joined = parseMultiIdentMatch(5, (cand) => (requireRef ? parseRef(cand) !== null : isValidScopeAtom(cand)));
          if (joined) return { kind: "scalar", value: joined, isString: false };
        } else if (isSection) {
          const joined = parseMultiIdentMatch(3, isValidSectionName);
          if (joined) return { kind: "scalar", value: joined, isString: false };
        } else if (isBook) {
          const joined = parseMultiIdentMatch(4, (cand) => resolveBookCode(cand) !== null);
          if (joined) return { kind: "scalar", value: joined, isString: false };
        }
        pos++;
        return { kind: "scalar", value: rhsTok.value, isString: false };
      }
      throw new Error(`Expected value after '${context}'`);
    }

    function parseArrowRhs(arrow: ArrowKind): RhsValue | null {
      const tok = tokens[pos];
      if (!tok) {
        throw new Error(`Expected a passage scope after '${arrow}' (e.g. OT, ISA.53, or *)`);
      }
      if (tok.type === "lparen") {
        return parseList(true);
      }
      if (tok.type === "ident" && tok.value === "*") {
        pos++;
        return null;
      }
      if (tok.type === "string") {
        pos++;
        return { kind: "scalar", value: tok.value, isString: true };
      }
      if (tok.type === "ident") {
        const joined = parseMultiIdentMatch(5, isValidScopeAtom);
        if (joined) return { kind: "scalar", value: joined, isString: false };
        pos++;
        return { kind: "scalar", value: tok.value, isString: false };
      }
      throw new Error(`Expected a passage scope after '${arrow}' (e.g. OT, ISA.53, or *)`);
    }

    function isParenScopeListBeforeArrow(start: number): boolean {
      let k = start + 1;
      if (tokens[k]?.type === "rparen") return false;
      while (k < tokens.length) {
        const tk = tokens[k];
        if (!tk) return false;
        if (tk.type === "string") {
          k++;
        } else if (tk.type === "ident") {
          k++;
          while (tokens[k]?.type === "ident") k++;
        } else {
          return false;
        }
        if (tokens[k]?.type === "comma") {
          k++;
          continue;
        }
        if (tokens[k]?.type === "rparen") {
          return tokens[k + 1]?.type === "arrow";
        }
        return false;
      }
      return false;
    }

    function parseUnary(): WhereAst {
      if (tokens[pos]?.type === "not") {
        pos++;
        return { kind: "not", expr: parseUnary() };
      }
      // Prefix `contains "..."` / `contains /.../` predicate (defaults LHS to `text`)
      if (tokens[pos]?.type === "contains") {
        pos++;
        const rhs = parseRhsForField("text", "~", "contains");
        validateComparison("text", "~", rhs);
        return { kind: "cmp", field: "text", op: "~", rhs };
      }
      // Leading arrow shorthand: `-> ISA.53`, `<-> ROM.8`, `-- ISA.53`
      const curTok = tokens[pos];
      if (curTok?.type === "arrow") {
        pos++;
        const rhs = parseArrowRhs(curTok.value);
        return buildArrowAst(null, curTok.value, rhs);
      }
      if (curTok?.type === "lparen") {
        if (isParenScopeListBeforeArrow(pos)) {
          const lhsList = parseList(true);
          const arrowTok = tokens[pos++];
          if (arrowTok?.type !== "arrow") throw new Error("Expected arrow operator");
          const rhs = parseArrowRhs(arrowTok.value);
          return buildArrowAst(lhsList, arrowTok.value, rhs);
        }
        pos++;
        const inner = parseOr();
        if (tokens[pos]?.type !== "rparen") throw new Error("Expected closing ')'");
        pos++;
        return inner;
      }

      // Quoted scope on LHS of arrow: `"Pauline Epistles" -> OT`
      if (curTok?.type === "string" && tokens[pos + 1]?.type === "arrow") {
        const arrowTok = tokens[pos + 1] as { type: "arrow"; value: ArrowKind };
        pos += 2;
        const rhs = parseArrowRhs(arrowTok.value);
        return buildArrowAst({ kind: "scalar", value: curTok.value, isString: true }, arrowTok.value, rhs);
      }

      // Unquoted multi-token scope on LHS of arrow: `rom 8 -> isa 53`, `Pauline Epistles -> OT`
      if (curTok?.type === "ident") {
        let k = pos;
        const parts: string[] = [];
        while (parts.length < 5 && tokens[k]?.type === "ident") {
          parts.push((tokens[k] as { type: "ident"; value: string }).value);
          k++;
        }
        if (parts.length >= 2 && tokens[k]?.type === "arrow") {
          const arrowTok = tokens[k] as { type: "arrow"; value: ArrowKind };
          pos = k + 1;
          const rhs = parseArrowRhs(arrowTok.value);
          return buildArrowAst({ kind: "scalar", value: parts.join(" "), isString: false }, arrowTok.value, rhs);
        }
      }

      const lhs = tokens[pos++];
      if (!lhs || lhs.type !== "ident") {
        throw new Error(`Expected field name near position ${pos}`);
      }

      // Infix arrow predicate: `NT -> OT`, `ROM.8 <-> GAL.4`, `ROM.8 -- *`, `* -> ISA.53`
      const afterLhs = tokens[pos];
      if (afterLhs?.type === "arrow") {
        pos++;
        const lhsVal: RhsValue | null =
          lhs.value === "*" ? null : { kind: "scalar", value: lhs.value, isString: false };
        const rhs = parseArrowRhs(afterLhs.value);
        return buildArrowAst(lhsVal, afterLhs.value, rhs);
      }

      // Canonical `has` prefix predicate (+ legacy `has =`/`!=`/`in`/`not in` aliases)
      if (lhs.value.toLowerCase() === "has") {
        let op: CompareOp;
        let rhs: RhsValue;
        const next = tokens[pos];
        if (next?.type === "not" && tokens[pos + 1]?.type === "op" && (tokens[pos + 1] as { value: string }).value === "in") {
          pos += 2;
          op = "not in";
          rhs = parseRhsForField("has", op, "has not in");
        } else if (next?.type === "not" && tokens[pos + 1]?.type === "contains") {
          pos += 2;
          op = "!~";
          rhs = parseRhsForField("has", op, "has not contains");
        } else if (next?.type === "contains") {
          pos++;
          op = "~";
          rhs = parseRhsForField("has", op, "has contains");
        } else if (next?.type === "op") {
          pos++;
          op = next.value;
          rhs = parseRhsForField("has", op, `has ${op}`);
        } else if (next?.type === "ident" && next.value.toLowerCase() === "no") {
          pos++;
          const negTok = tokens[pos];
          if (negTok?.type === "lparen") {
            op = "not in";
            rhs = parseList(false);
          } else if (negTok?.type === "string" || negTok?.type === "ident") {
            pos++;
            op = "!=";
            rhs = { kind: "scalar", value: negTok.value, isString: negTok.type === "string" };
          } else {
            throw new Error("Expected a value after 'has no' (e.g. has no read, has no note)");
          }
        } else if (next?.type === "lparen") {
          op = "in";
          rhs = parseList(false);
        } else if (next?.type === "string" || next?.type === "ident") {
          pos++;
          op = "=";
          rhs = { kind: "scalar", value: next.value, isString: next.type === "string" };
        } else {
          throw new Error("Expected a value after 'has' (e.g. has note, has no read)");
        }
        validateComparison(lhs.value, op, rhs);
        return { kind: "cmp", field: lhs.value, op, rhs };
      }

      let op: CompareOp;
      const next = tokens[pos];
      if (next?.type === "not" && tokens[pos + 1]?.type === "op" && (tokens[pos + 1] as { value: string }).value === "in") {
        pos += 2;
        op = "not in";
      } else if (
        next?.type === "not" &&
        (tokens[pos + 1]?.type === "contains" ||
          (tokens[pos + 1]?.type === "op" && (tokens[pos + 1] as { value: string }).value === "~"))
      ) {
        pos += 2;
        op = "!~";
      } else if (next?.type === "contains") {
        pos++;
        op = "~";
      } else if (next?.type === "op") {
        pos++;
        op = next.value;
      } else {
        throw new Error(`Expected operator (=, !=, in, not in, ~, !~, contains, not contains, <, <=, >, >=) after '${lhs.value}'`);
      }

      const rhs = parseRhsForField(lhs.value, op, `${lhs.value} ${op}`);
      validateComparison(lhs.value, op, rhs);
      return { kind: "cmp", field: lhs.value, op, rhs };
    }

    const ast = parseOr();
    if (pos < tokens.length) {
      return { ok: false, error: `Unexpected token near '${JSON.stringify(tokens[pos])}'` };
    }
    return { ok: true, ast };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function validateWhereExpression(
  expr: string,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (!expr.trim()) return { ok: false, error: "Empty where expression" };
  const err = callWasm("wasm_validate_where", expr);
  return err ? { ok: false, error: err } : { ok: true };
}

function extractWords(text: string): string[] {
  const m = text.match(/[\p{L}\p{N}]+/gu);
  return m ? m.map((w) => w.toLowerCase()) : [];
}

function matchWildcard(actual: string, expected: string): boolean {
  if (expected.endsWith("*")) {
    return actual.toLowerCase().startsWith(expected.slice(0, -1).toLowerCase());
  }
  return actual.toLowerCase() === expected.toLowerCase();
}

function matchScalarOp(actual: string, op: CompareOp, rhs: RhsValue): boolean {
  if (op === "~" || op === "!~") {
    let hit = false;
    if (rhs.kind === "regex") hit = rhs.re.test(actual);
    else if (rhs.kind === "scalar") hit = actual.toLowerCase().includes(rhs.value.toLowerCase());
    return op === "!~" ? !hit : hit;
  }
  if (op === "in" || op === "not in") {
    const vals = rhs.kind === "list" ? rhs.values : rhs.kind === "scalar" ? [rhs.value] : [];
    const hit = vals.some((v) => matchWildcard(actual, v));
    return op === "not in" ? !hit : hit;
  }
  if (rhs.kind !== "scalar") return false;
  const eq = matchWildcard(actual, rhs.value);
  return op === "!=" ? !eq : eq;
}

function matchNullableScalar(actual: string | null | undefined, op: CompareOp, rhs: RhsValue): boolean {
  if (actual) return matchScalarOp(actual, op, rhs);
  const asksNone =
    rhs.kind === "scalar"
      ? rhs.value.toLowerCase() === "none"
      : rhs.kind === "list"
        ? rhs.values.some((v) => v.toLowerCase() === "none")
        : false;
  if (asksNone) return op === "=" || op === "in";
  return op === "!=" || op === "not in" || op === "!~";
}

function matchSetOp(actualValues: readonly string[], op: CompareOp, rhs: RhsValue, normalize?: (v: string) => string): boolean {
  const norm = normalize ?? ((v: string) => v);
  if (op === "~" || op === "!~") {
    let hit = false;
    if (rhs.kind === "regex") hit = actualValues.some((v) => rhs.re.test(v));
    else if (rhs.kind === "scalar") {
      const needle = rhs.value.toLowerCase();
      hit = actualValues.some((v) => v.toLowerCase().includes(needle));
    }
    return op === "!~" ? !hit : hit;
  }
  if (op === "in" || op === "not in") {
    const vals = (rhs.kind === "list" ? rhs.values : rhs.kind === "scalar" ? [rhs.value] : []).map(norm);
    const hit = actualValues.some((a) => vals.some((v) => matchWildcard(a, v)));
    return op === "not in" ? !hit : hit;
  }
  if (rhs.kind !== "scalar") return false;
  const expected = norm(rhs.value);
  const hit = actualValues.some((a) => matchWildcard(a, expected));
  return op === "!=" ? !hit : hit;
}

export function canonicalRefOrderKey(ref: string): readonly [number, number, number, number, number] {
  const p = parseRef(ref);
  if (!p) return [999, 0, 0, 0, 0];
  const book = BOOK_BY_CODE.get(p.book);
  return [
    book?.order ?? 999,
    p.chapter ?? 0,
    p.verseStart ?? 0,
    p.endChapter ?? p.chapter ?? 0,
    p.verseEnd ?? p.verseStart ?? 0,
  ];
}

export function compareCanonicalRef(a: string, b: string): number {
  const ka = canonicalRefOrderKey(a);
  const kb = canonicalRefOrderKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return a.localeCompare(b);
}

function classifyRefScope(ref: string): "book" | "chapter" | "verse" | "range" | "" {
  const p = parseRef(ref);
  if (!p) return "";
  if (p.chapter === null) return "book";
  if (p.verseStart === null) return p.endChapter !== null && p.endChapter !== p.chapter ? "range" : "chapter";
  if ((p.endChapter !== null && p.endChapter !== p.chapter) || (p.verseEnd !== null && p.verseEnd !== p.verseStart)) {
    return "range";
  }
  return "verse";
}

function refEqualsCanonical(actualRef: string, expectedRaw: string): boolean {
  if (expectedRaw.endsWith("*")) {
    const p = parseRef(actualRef);
    return matchWildcard(p?.canonical ?? actualRef, expectedRaw);
  }
  const pa = parseRef(actualRef);
  const pb = parseRef(expectedRaw);
  if (pa && pb) return pa.canonical === pb.canonical;
  return actualRef.toUpperCase() === expectedRaw.toUpperCase();
}

function evalRefListComparison(refs: readonly string[], op: CompareOp, rhs: RhsValue): boolean {
  if (refs.length === 0) {
    return op === "!=" || op === "not in";
  }
  if (op === "in" || op === "not in") {
    const scopes = rhs.kind === "list" ? rhs.values : rhs.kind === "scalar" ? [rhs.value] : [];
    const hit = refs.some((r) => scopes.some((s) => refInScope(r, s)));
    return op === "not in" ? !hit : hit;
  }
  if (rhs.kind !== "scalar") return false;
  if (op === "=" || op === "!=") {
    const hit = refs.some((r) => refEqualsCanonical(r, rhs.value));
    return op === "!=" ? !hit : hit;
  }
  if (op === "<" || op === "<=" || op === ">" || op === ">=") {
    if (!parseRef(rhs.value)) return false;
    return refs.some((r) => {
      if (!parseRef(r)) return false;
      const cmp = compareCanonicalRef(r, rhs.value);
      if (op === "<") return cmp < 0;
      if (op === "<=") return cmp <= 0;
      if (op === ">") return cmp > 0;
      return cmp >= 0;
    });
  }
  return false;
}

function compareDate(actual: string, op: CompareOp, rhs: RhsValue): boolean {
  if (!actual) return matchNullableScalar(null, op, rhs);
  if (op === "<" || op === "<=" || op === ">" || op === ">=") {
    if (rhs.kind !== "scalar") return false;
    const cmp = actual.localeCompare(rhs.value);
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    return cmp >= 0;
  }
  return matchScalarOp(actual, op, rhs);
}

function refOverlaps(a: string, b: string): boolean {
  return refInScope(a, b) || refInScope(b, a);
}

function artifactHasMetadata(art: Artifact, field: string): boolean {
  if (field === "tag") return (art.kind === "mark" || art.kind === "note") && art.tags.length > 0;
  if (field === "quote") return art.kind === "mark" && Boolean(art.quote);
  if (field === "plan") return art.kind === "read" && Boolean(art.plan);
  if (field === "date") return art.kind === "read" ? Boolean(art.date) : Boolean(art.blame.date);
  if (field === "tr") return (art.kind === "mark" || art.kind === "read") && Boolean(art.tr);
  return false;
}

function evalHasValue(want: string, ctx: EvalContext): boolean {
  const w = want.toLowerCase();
  if (w === "tag" || w === "quote" || w === "plan" || w === "date" || w === "tr") {
    if (ctx.artifact) return artifactHasMetadata(ctx.artifact, w);
    if (ctx.chain) return w === "date" && Boolean(ctx.chain.blame.date);
    return (ctx.docArtifacts ?? []).some((art) => {
      const touches =
        art.kind === "xref"
          ? refOverlaps(ctx.ref, art.from) || (art.bidirectional && refOverlaps(ctx.ref, art.to))
          : refOverlaps(ctx.ref, art.ref);
      return touches && artifactHasMetadata(art, w);
    });
  }
  if (w === "chain") {
    return (ctx.docChains ?? []).some((c) => c.refs.some((r) => refOverlaps(ctx.ref, r)));
  }
  if (w === "backlink") {
    const fromArtifacts = (ctx.docArtifacts ?? []).some((art) => {
      if (art.kind === "xref") {
        if (refOverlaps(ctx.ref, art.to)) return true;
        if (art.bidirectional && refOverlaps(ctx.ref, art.from)) return true;
        return false;
      }
      if (art.kind === "note") {
        return art.inlineRefs.some((r) => refOverlaps(ctx.ref, r));
      }
      return false;
    });
    if (fromArtifacts) return true;
    return (ctx.docChains ?? []).some((c) => c.refs.some((r) => refOverlaps(ctx.ref, r)));
  }
  if (!ctx.docArtifacts) return false;
  return ctx.docArtifacts.some((art) => {
    const touches =
      art.kind === "xref"
        ? refOverlaps(ctx.ref, art.from) || (art.bidirectional && refOverlaps(ctx.ref, art.to))
        : refOverlaps(ctx.ref, art.ref);
    if (!touches) return false;
    if (w === "any" || w === "artifact") return true;
    if (w === "mark" || w === "highlight") return art.kind === "mark";
    if (w === "note") return art.kind === "note";
    if (w === "xref") return art.kind === "xref";
    if (w === "read") return art.kind === "read";
    if (w === "ai") return art.blame.actorKind === "ai";
    if (w === "unverified") return art.blame.actorKind === "ai" && !art.blame.verifiedBy;
    return false;
  });
}

function linkedRefsForContext(ctx: EvalContext): readonly string[] {
  if (ctx.chain) return ctx.chain.refs;
  const a = ctx.artifact;
  if (a) {
    if (a.kind === "note") return a.inlineRefs;
    if (a.kind === "xref") return a.bidirectional ? [a.to, a.from] : [a.to];
    return [];
  }
  // For verse / chapter targets, collect refs linked from or to this scope
  const out: string[] = [];
  for (const art of ctx.docArtifacts ?? []) {
    if (art.kind === "xref") {
      if (refOverlaps(ctx.ref, art.from)) out.push(art.to);
      if (art.bidirectional && refOverlaps(ctx.ref, art.to)) out.push(art.from);
    } else if (art.kind === "note" && refOverlaps(ctx.ref, art.ref)) {
      out.push(...art.inlineRefs);
    }
  }
  return out;
}

function haystackForTextField(field: string, trMatch: RegExpExecArray | null, ctx: EvalContext): string {
  if (ctx.chain) {
    return trMatch ? "" : ctx.chain.name;
  }
  const tr = (trMatch ? trMatch[1].toUpperCase() : ctx.activeTranslation) as Translation;
  let verseText = "";
  if (ctx.verse) {
    verseText = ctx.verse.text[tr] ?? "";
  } else if (ctx.provider.verses.length > 0) {
    const expanded = expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount);
    verseText = expanded
      .map((r) => ctx.provider.getVerse(r)?.text[tr] ?? "")
      .filter(Boolean)
      .join(" ");
  }
  const artifactText = trMatch
    ? ""
    : ctx.artifact?.kind === "note"
      ? ctx.artifact.text
      : ctx.artifact?.kind === "mark"
        ? ctx.artifact.quote ?? ""
        : "";
  void field;
  return !trMatch && ctx.artifact?.kind === "note"
    ? artifactText
    : !trMatch && ctx.artifact?.kind === "mark" && artifactText
      ? artifactText
      : `${verseText} ${artifactText}`.trim();
}

function evalComparison(field: string, op: CompareOp, rhs: RhsValue, ctx: EvalContext): boolean {
  const f = field.toLowerCase();

  const textTrMatch = /^text\[([a-z0-9_-]{2,12})\]$/i.exec(field);
  if (f === "text" || textTrMatch) {
    const haystack = haystackForTextField(field, textTrMatch, ctx);
    return matchScalarOp(haystack, op, rhs);
  }
  const wordTrMatch = /^word\[([a-z0-9_-]{2,12})\]$/i.exec(field);
  if (f === "word" || wordTrMatch) {
    const haystack = haystackForTextField(field, wordTrMatch, ctx);
    return matchSetOp(extractWords(haystack), op, rhs, (v) => v.toLowerCase());
  }

  if (f === "ref") {
    const refs = ctx.chain ? ctx.chain.refs : ctx.ref ? [ctx.ref] : [];
    return evalRefListComparison(refs, op, rhs);
  }
  if (f === "from") {
    const refs = ctx.from ? [ctx.from] : ctx.ref ? [ctx.ref] : [];
    return evalRefListComparison(refs, op, rhs);
  }
  if (f === "to") {
    const refs = ctx.to ? [ctx.to] : [];
    return evalRefListComparison(refs, op, rhs);
  }
  if (f === "links") {
    return evalRefListComparison(linkedRefsForContext(ctx), op, rhs);
  }

  if (f === "scope") {
    const scopes = ctx.chain
      ? ctx.chain.refs.map(classifyRefScope).filter(Boolean)
      : [classifyRefScope(ctx.ref)].filter(Boolean);
    return matchSetOp(scopes, op, rhs);
  }

  if (f === "testament" || f === "book" || f === "section") {
    const refList = ctx.chain ? ctx.chain.refs : [ctx.ref];
    const actuals: string[] = [];
    for (const r of refList) {
      const p = parseRef(r);
      const book = p ? BOOK_BY_CODE.get(p.book) : undefined;
      if (!book) continue;
      if (f === "testament") actuals.push(book.testament);
      else if (f === "book") actuals.push(book.code);
      else actuals.push(...bookSections(book));
    }
    if (actuals.length === 0) return op === "!=" || op === "not in" || op === "!~";
    if (f === "book") {
      return matchSetOp(actuals, op, rhs, (v) => (v.endsWith("*") ? v : resolveBookCode(v) ?? v));
    }
    return matchSetOp(actuals, op, rhs);
  }

  if (f === "strongs") {
    const codes = ctx.verse
      ? ctx.verse.strongs
      : ctx.provider.verses.length > 0
        ? expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount).flatMap(
            (r) => ctx.provider.getVerse(r)?.strongs ?? [],
          )
        : [];
    return matchSetOp(codes, op, rhs, (v) => v.toUpperCase());
  }

  if (f === "entity") {
    const ents = ctx.verse
      ? ctx.verse.entities
      : ctx.provider.verses.length > 0
        ? expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount).flatMap(
            (r) => ctx.provider.getVerse(r)?.entities ?? [],
          )
        : [];
    return matchSetOp(ents, op, rhs);
  }

  if (f === "has") {
    if (op === "in" || op === "not in") {
      const vals = rhs.kind === "list" ? rhs.values : rhs.kind === "scalar" ? [rhs.value] : [];
      const hit = vals.some((v) => evalHasValue(v, ctx));
      return op === "not in" ? !hit : hit;
    }
    if (rhs.kind !== "scalar") return false;
    const hit = evalHasValue(rhs.value, ctx);
    return op === "!=" ? !hit : hit;
  }

  const blame: Blame | undefined = ctx.artifact?.blame ?? ctx.chain?.blame;
  if (!blame) {
    return op === "!=" || op === "not in";
  }

  if (f === "by") return matchScalarOp(blame.by, op, rhs);
  if (f === "actor") return matchScalarOp(blame.actorKind, op, rhs);
  if (f === "verified") {
    const actual = blame.verifiedBy ?? "none";
    return matchScalarOp(actual, op, rhs);
  }
  if (f === "trusted") {
    const actual = blame.status === "verified" ? "true" : "false";
    return matchScalarOp(actual, op, rhs);
  }
  if (f === "date") {
    const actual = ctx.artifact?.kind === "read" ? ctx.artifact.date : blame.date ?? "";
    return compareDate(actual, op, rhs);
  }
  if (f === "kind") {
    const actual = ctx.chain ? "chain" : ctx.artifact?.kind ?? "";
    return matchScalarOp(actual, op, rhs);
  }
  if (f === "file") {
    const actual = ctx.chain?.sourceFile ?? ctx.artifact?.sourceFile ?? null;
    return matchNullableScalar(actual, op, rhs);
  }
  if (f === "rel") {
    const actual = ctx.chain ? ctx.chain.rel : ctx.artifact?.kind === "xref" ? ctx.artifact.rel : null;
    return matchNullableScalar(actual, op, rhs);
  }

  const a = ctx.artifact;
  if (!a) return op === "!=" || op === "not in" || op === "!~";

  if (f === "style") {
    if (a.kind !== "mark") return op === "!=" || op === "not in" || op === "!~";
    return matchScalarOp(a.style, op, rhs);
  }
  if (f === "tag") {
    const tags = a.kind === "mark" || a.kind === "note" ? a.tags : [];
    const normTag = (v: string) => (v.startsWith("#") ? v.toLowerCase() : `#${v.toLowerCase()}`);
    return matchSetOp(tags, op, rhs, normTag);
  }
  if (f === "plan") {
    const actual = a.kind === "read" ? a.plan : null;
    return matchNullableScalar(actual, op, rhs);
  }
  if (f === "tr") {
    const actual = a.kind === "mark" || a.kind === "read" ? a.tr : null;
    return matchNullableScalar(actual, op, rhs);
  }
  if (f === "bidirectional") {
    if (a.kind !== "xref") return op === "!=" || op === "not in" || op === "!~";
    return matchScalarOp(a.bidirectional ? "true" : "false", op, rhs);
  }
  return false;
}

export function evalWhereAst(ast: WhereAst, ctx: EvalContext): boolean {
  switch (ast.kind) {
    case "true":
      return true;
    case "or":
      return evalWhereAst(ast.left, ctx) || evalWhereAst(ast.right, ctx);
    case "and":
      return evalWhereAst(ast.left, ctx) && evalWhereAst(ast.right, ctx);
    case "not":
      return !evalWhereAst(ast.expr, ctx);
    case "cmp":
      return evalComparison(ast.field, ast.op, ast.rhs, ctx);
  }
}

export function evalWhereExpression(
  expr: string,
  ctx: EvalContext,
): { readonly ok: true; readonly value: boolean } | { readonly ok: false; readonly error: string } {
  const parsed = parseWhereAst(expr);
  if (!parsed.ok) return parsed;
  return { ok: true, value: evalWhereAst(parsed.ast, ctx) };
}

function astDependsOnDoc(ast: WhereAst): boolean {
  switch (ast.kind) {
    case "true":
      return false;
    case "not":
      return astDependsOnDoc(ast.expr);
    case "and":
    case "or":
      return astDependsOnDoc(ast.left) || astDependsOnDoc(ast.right);
    case "cmp": {
      const f = ast.field.toLowerCase();
      return f === "has" || f === "links";
    }
  }
}

export function evaluateRules(
  doc: ParsedDocument,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
): readonly MarkArtifact[] {
  if (doc.rules.length === 0) return [];
  const out: MarkArtifact[] = [];
  const verses = provider.verses;
  const idx = verses.length > 0 ? getVerseSearchIndex(provider) : null;
  const firstText = verses.length > 0 ? (verses[0].text[activeTranslation] ?? "") : "";
  const lastText = verses.length > 0 ? (verses[verses.length - 1].text[activeTranslation] ?? "") : "";

  for (const rule of doc.rules) {
    if (!rule.style) continue;
    const parsed = parseWhereAst(rule.whereExpr);
    if (!parsed.ok) continue;

    const ruleSlug = rule.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const strongsMentioned = Array.from(rule.whereExpr.matchAll(/\b([GH]\d+)\b/gi)).map((m) =>
      m[1].toUpperCase(),
    );
    const textMatch =
      /(?:^|\b(?:and|or)\s+|\(\s*)(?:(?:text(?:\[[A-Za-z0-9_-]+\])?\s*(?:~|contains)|contains|word(?:\[[A-Za-z0-9_-]+\])?\s*=)\s*"([^"]+)")/i.exec(
        rule.whereExpr,
      ) ?? /\btext(?:\[[A-Za-z0-9_-]+\])?\s*(?:~|contains)\s*"([^"]+)"/i.exec(rule.whereExpr);
    const rulePhraseQuote = strongsMentioned.length === 0 && textMatch ? textMatch[1] : null;
    const cacheable = idx !== null && !astDependsOnDoc(parsed.ast);
    const cacheKey = cacheable ? `${activeTranslation}\0${rule.whereExpr}` : "";

    let matchedVerses: readonly CachedRuleMatch[] | null = null;
    if (cacheable && idx) {
      const hit = idx.ruleMatches.get(cacheKey);
      if (hit && hit.first === firstText && hit.last === lastText) {
        matchedVerses = hit.matches;
      }
    }

    if (matchedVerses === null) {
      const requiredStrongs = extractRequiredStrongsCode(parsed.ast);
      const candidates =
        requiredStrongs && idx
          ? (idx.byStrongs.get(requiredStrongs) ?? [])
          : verses;
      const computed: CachedRuleMatch[] = [];
      const ctx: {
        ref: string;
        verse: VerseEntry | undefined;
        activeTranslation: Translation;
        docArtifacts: readonly Artifact[];
        docChains: readonly ChainDef[];
        provider: StudyProvider;
      } = {
        ref: "",
        verse: undefined,
        activeTranslation,
        docArtifacts: doc.artifacts,
        docChains: doc.chains,
        provider,
      };
      for (let i = 0; i < candidates.length; i++) {
        const verse = candidates[i];
        ctx.ref = verse.ref;
        ctx.verse = verse;
        if (evalWhereAst(parsed.ast, ctx)) {
          const matchedStrongs =
            strongsMentioned.length > 0
              ? strongsMentioned.filter((code) => verse.strongs.includes(code))
              : [];
          computed.push({ ref: verse.ref, matchedStrongs });
        }
      }
      matchedVerses = computed;
      if (cacheable && idx) {
        if (idx.ruleMatches.size >= 64) {
          const oldest = idx.ruleMatches.keys().next().value;
          if (oldest !== undefined) idx.ruleMatches.delete(oldest);
        }
        idx.ruleMatches.set(cacheKey, { first: firstText, last: lastText, matches: computed });
      }
    }

    const blame: Blame = {
      by: `rule:${ruleSlug || "unnamed"}`,
      actorKind: "rule",
      actorId: ruleSlug || "unnamed",
      status: rule.blame.status,
      verifiedBy: rule.blame.verifiedBy,
      verifiedDate: rule.blame.verifiedDate,
      date: rule.blame.date,
    };
    const idPrefix = rule.sourceFile ? `rule:${rule.sourceFile}:${rule.line}:` : `rule:${rule.line}:`;
    for (let i = 0; i < matchedVerses.length; i++) {
      const m = matchedVerses[i];
      out.push({
        kind: "mark",
        id: `${idPrefix}${m.ref}`,
        line: rule.line,
        endLine: rule.endLine,
        ref: m.ref,
        style: rule.style,
        quote: rulePhraseQuote,
        tr: null,
        tags: rule.tags,
        sourceFile: rule.sourceFile,
        blame,
        ruleName: rule.name,
        matchedStrongs: m.matchedStrongs,
      });
    }
  }
  return out;
}

/**
 * Deterministically evaluates `rule` blocks with `tag #...` actions against existing
 * `note` and `mark` artifacts (single pass in rule declaration order). Computed tags are
 * appended to `tags` (deduplicated) and recorded in `computedTags` so callers and UI can
 * distinguish rule-derived tags from human-authored tags while keeping `.leaf` files pure.
 */
export function applyTagRules(
  doc: ParsedDocument,
  activeTranslation: Translation = "BSB",
  provider: StudyProvider = emptyStudyProvider,
): ParsedDocument {
  const tagRules = doc.rules.filter((r) => r.applyTags.length > 0);
  if (tagRules.length === 0) return doc;

  let artifacts: Artifact[] = [...doc.artifacts];
  for (const rule of tagRules) {
    const parsed = parseWhereAst(rule.whereExpr);
    if (!parsed.ok) continue;

    artifacts = artifacts.map((a) => {
      if (a.kind !== "note" && a.kind !== "mark") return a;
      const matched = evalWhereAst(parsed.ast, {
        ref: a.ref,
        verse: provider.getVerse(a.ref),
        artifact: a,
        activeTranslation,
        docArtifacts: artifacts,
        docChains: doc.chains,
        provider,
      });
      if (!matched) return a;

      const existingLower = new Set(a.tags.map((t) => t.toLowerCase()));
      const added: string[] = [];
      for (const t of rule.applyTags) {
        if (!existingLower.has(t.toLowerCase())) {
          existingLower.add(t.toLowerCase());
          added.push(t);
        }
      }
      if (added.length === 0) return a;
      return {
        ...a,
        tags: [...a.tags, ...added],
        computedTags: [...(a.computedTags ?? []), ...added],
      };
    });
  }

  return { ...doc, artifacts };
}

export interface QueryResultItem {
  readonly kind: "mark" | "xref" | "note" | "read" | "verse" | "chapter" | "chain";
  readonly id: string;
  readonly ref: string;
  readonly toRef?: string;
  readonly title: string;
  readonly snippet: string;
  readonly style?: MarkStyle;
  readonly rel?: XrefRel;
  readonly blame?: Blame;
  readonly date?: string;
  readonly strongs?: readonly string[];
  readonly groupKey: string;
  readonly sourceLine?: number;
  readonly sourceFile?: string;
}

export interface QueryOrderBy {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

export interface QueryResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly target: string;
  readonly groupBy: string | null;
  readonly orderBy?: QueryOrderBy | null;
  readonly limit?: number | null;
  readonly totalBeforeLimit?: number;
  readonly items: readonly QueryResultItem[];
}

interface ParsedTopLevelQuery {
  readonly target: QueryTarget;
  readonly whereExpr: string;
  readonly groupBy: string | null;
  readonly orderBy: QueryOrderBy | null;
  readonly limit: number | null;
}

/**
 * Quote-, regex-, and paren-aware top-level query splitter for:
 * `<target> [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]`
 */
function parseTopLevelQuery(
  rawQuery: string,
): { readonly ok: true; readonly parsed: ParsedTopLevelQuery } | { readonly ok: false; readonly error: string } {
  const q = rawQuery.trim();
  const targetM = /^([a-z]+)(?:\s+([\s\S]*))?$/i.exec(q);
  if (!targetM) {
    return {
      ok: false,
      error:
        "Start a query with: verses | chapters | marks | xrefs | notes | reads | artifacts | chains [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]",
    };
  }
  const targetLower = targetM[1].toLowerCase();
  if (!(QUERY_TARGET_LIST as readonly string[]).includes(targetLower)) {
    return {
      ok: false,
      error: `Unknown query target '${targetM[1]}'. Expected: ${QUERY_TARGET_LIST.join(" | ")}.`,
    };
  }
  const target = targetLower as QueryTarget;
  const rest = (targetM[2] ?? "").trim();
  if (!rest) {
    return { ok: true, parsed: { target, whereExpr: "", groupBy: null, orderBy: null, limit: null } };
  }

  type ClauseKind = "where" | "group by" | "order by" | "limit";
  const markers: Array<{ kind: ClauseKind; start: number; bodyStart: number }> = [];

  let depth = 0;
  let inQuote = false;
  let inRegex = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '"' && !inRegex && rest[i - 1] !== "\\") {
      inQuote = !inQuote;
      continue;
    }
    if (ch === "/" && !inQuote && rest[i - 1] !== "\\") {
      inRegex = !inRegex;
      continue;
    }
    if (inQuote || inRegex) continue;
    if (ch === "(") {
      depth++;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;

    // Must be at start of rest or preceded by whitespace
    if (i > 0 && !/\s/.test(rest[i - 1])) continue;

    const tail = rest.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^where(?=\s|$)/i.exec(tail))) {
      markers.push({ kind: "where", start: i, bodyStart: i + m[0].length });
      i += m[0].length - 1;
    } else if ((m = /^group\s+by(?=\s|$)/i.exec(tail))) {
      markers.push({ kind: "group by", start: i, bodyStart: i + m[0].length });
      i += m[0].length - 1;
    } else if ((m = /^order\s+by(?=\s|$)/i.exec(tail))) {
      markers.push({ kind: "order by", start: i, bodyStart: i + m[0].length });
      i += m[0].length - 1;
    } else if ((m = /^limit(?=\s|$)/i.exec(tail))) {
      markers.push({ kind: "limit", start: i, bodyStart: i + m[0].length });
      i += m[0].length - 1;
    }
  }

  if (markers.length === 0 || markers[0].start > 0) {
    const unexpected = markers.length === 0 ? rest : rest.slice(0, markers[0].start).trim();
    return {
      ok: false,
      error: `Unexpected tokens '${unexpected}' after '${target}'. Expected where, group by, order by, or limit.`,
    };
  }

  let whereExpr = "";
  let groupBy: string | null = null;
  let orderBy: QueryOrderBy | null = null;
  let limit: number | null = null;
  const seen = new Set<ClauseKind>();

  for (let idx = 0; idx < markers.length; idx++) {
    const cur = markers[idx];
    if (seen.has(cur.kind)) {
      return { ok: false, error: `Duplicate '${cur.kind}' clause.` };
    }
    seen.add(cur.kind);
    const end = idx + 1 < markers.length ? markers[idx + 1].start : rest.length;
    const body = rest.slice(cur.bodyStart, end).trim();

    if (cur.kind === "where") {
      if (!body) return { ok: false, error: "Expected filter expression after 'where'." };
      whereExpr = body;
    } else if (cur.kind === "group by") {
      const f = body.toLowerCase();
      if (!f || /\s/.test(f)) {
        return { ok: false, error: `Expected a single field after 'group by' (got '${body}').` };
      }
      if (!VALID_GROUP_BY_FIELDS.has(f)) {
        return {
          ok: false,
          error: `Unknown 'group by' field '${body}'. Valid fields: ${Array.from(VALID_GROUP_BY_FIELDS).join(", ")}.`,
        };
      }
      groupBy = f;
    } else if (cur.kind === "order by") {
      const parts = body.split(/\s+/).filter(Boolean);
      if (parts.length < 1 || parts.length > 2) {
        return { ok: false, error: `Expected 'order by <field> [asc|desc]' (got '${body}').` };
      }
      const field = parts[0].toLowerCase();
      if (!VALID_ORDER_BY_FIELDS.has(field)) {
        return {
          ok: false,
          error: `Unknown 'order by' field '${parts[0]}'. Valid fields: ${Array.from(VALID_ORDER_BY_FIELDS).join(", ")}.`,
        };
      }
      const dirRaw = parts[1]?.toLowerCase() ?? "asc";
      if (dirRaw !== "asc" && dirRaw !== "desc") {
        return { ok: false, error: `Invalid sort direction '${parts[1]}'. Expected 'asc' or 'desc'.` };
      }
      orderBy = { field, direction: dirRaw };
    } else if (cur.kind === "limit") {
      if (!/^\d+$/.test(body)) {
        return { ok: false, error: `Expected a positive integer after 'limit' (got '${body}').` };
      }
      const n = Number(body);
      if (n < 1) {
        return { ok: false, error: `'limit' must be at least 1 (got ${n}).` };
      }
      limit = n;
    }
  }

  return { ok: true, parsed: { target, whereExpr, groupBy, orderBy, limit } };
}

function sortResultItems(items: QueryResultItem[], orderBy: QueryOrderBy): void {
  const dir = orderBy.direction === "desc" ? -1 : 1;
  items.sort((a, b) => {
    switch (orderBy.field) {
      case "ref":
        return compareCanonicalRef(a.ref, b.ref) * dir;
      case "book": {
        const pa = parseRef(a.ref);
        const pb = parseRef(b.ref);
        const oa = pa ? BOOK_BY_CODE.get(pa.book)?.order ?? 999 : 999;
        const ob = pb ? BOOK_BY_CODE.get(pb.book)?.order ?? 999 : 999;
        return oa !== ob ? (oa - ob) * dir : compareCanonicalRef(a.ref, b.ref) * dir;
      }
      case "date": {
        const da = a.date ?? a.blame?.date ?? "";
        const db = b.date ?? b.blame?.date ?? "";
        if (!da && !db) return 0;
        if (!da) return 1; // undated always last
        if (!db) return -1;
        return da.localeCompare(db) * dir;
      }
      case "by":
        return (a.blame?.by ?? "").localeCompare(b.blame?.by ?? "") * dir;
      case "kind":
        return a.kind.localeCompare(b.kind) * dir;
      case "line": {
        const la = a.sourceLine ?? Number.MAX_SAFE_INTEGER;
        const lb = b.sourceLine ?? Number.MAX_SAFE_INTEGER;
        return (la - lb) * dir;
      }
      case "title":
        return a.title.localeCompare(b.title) * dir;
      case "file":
        return (a.sourceFile ?? "").localeCompare(b.sourceFile ?? "") * dir;
      default:
        return 0;
    }
  });
}

interface CachedRuleMatch {
  readonly ref: string;
  readonly matchedStrongs: readonly string[];
}

interface VerseSearchIndex {
  readonly len: number;
  readonly byStrongs: Map<string, VerseEntry[]>;
  readonly lowerByTr: Map<string, { readonly first: string; readonly last: string; readonly lower: string[] }>;
  readonly ruleMatches: Map<
    string,
    { readonly first: string; readonly last: string; readonly matches: readonly CachedRuleMatch[] }
  >;
  lastPlainTr: string;
  lastPlainQuery: string;
  lastPlainIndices: number[] | null;
}

const verseSearchIndexCache = new WeakMap<readonly VerseEntry[], VerseSearchIndex>();

function getVerseSearchIndex(provider: StudyProvider): VerseSearchIndex {
  const verses = provider.verses;
  const cached = verseSearchIndexCache.get(verses);
  if (cached && cached.len === verses.length) return cached;
  const byStrongs = new Map<string, VerseEntry[]>();
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    const codes = v.strongs;
    for (let j = 0; j < codes.length; j++) {
      const up = codes[j].toUpperCase();
      let bucket = byStrongs.get(up);
      if (!bucket) {
        bucket = [];
        byStrongs.set(up, bucket);
      }
      bucket.push(v);
    }
  }
  const next: VerseSearchIndex = {
    len: verses.length,
    byStrongs,
    lowerByTr: new Map(),
    ruleMatches: new Map(),
    lastPlainTr: "",
    lastPlainQuery: "",
    lastPlainIndices: null,
  };
  verseSearchIndexCache.set(verses, next);
  return next;
}

function getLowerVerseTexts(provider: StudyProvider, translation: Translation): readonly string[] {
  const idx = getVerseSearchIndex(provider);
  const verses = provider.verses;
  const len = verses.length;
  const first = len > 0 ? verses[0].text[translation] : "";
  const last = len > 0 ? verses[len - 1].text[translation] : "";
  const cached = idx.lowerByTr.get(translation);
  if (cached && cached.first === first && cached.last === last && cached.lower.length === len) {
    return cached.lower;
  }
  const lower = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    lower[i] = verses[i].text[translation].toLowerCase();
  }
  idx.lowerByTr.set(translation, { first, last, lower });
  idx.lastPlainTr = "";
  idx.lastPlainQuery = "";
  idx.lastPlainIndices = null;
  return lower;
}

function extractRequiredStrongsCode(ast: WhereAst): string | null {
  if (ast.kind === "cmp") {
    if (ast.field.toLowerCase() === "strongs" && ast.op === "=" && ast.rhs.kind === "scalar") {
      const v = ast.rhs.value.trim().toUpperCase();
      if (/^[GH]\d+$/.test(v)) return v;
    }
    return null;
  }
  if (ast.kind === "and") {
    return extractRequiredStrongsCode(ast.left) ?? extractRequiredStrongsCode(ast.right);
  }
  return null;
}

/**
 * O(hits) Strong's verse counter using the cached inverted Strong's index.
 * Avoids scanning all 31,102 verses for Omnibox Strong's autosuggest counts.
 */
export function countStrongsVerses(
  code: string,
  scopeRef: string | null,
  provider: StudyProvider = emptyStudyProvider,
): number {
  const bucket = getVerseSearchIndex(provider).byStrongs.get(code.toUpperCase());
  if (!bucket || bucket.length === 0) return 0;
  if (!scopeRef) return bucket.length;
  const up = scopeRef.toUpperCase();
  let count = 0;
  for (let i = 0; i < bucket.length; i++) {
    const v = bucket[i];
    if (up === "OT" || up === "NT") {
      const book = BOOK_BY_CODE.get(v.book);
      if (book?.testament === up) count++;
    } else if (refInScope(v.ref, scopeRef)) {
      count++;
    }
  }
  return count;
}

/**
 * Fast plain-text substring search over pre-lowercased verse text arrays with
 * incremental prefix narrowing (typing "l" -> "li" -> "lig" -> "light" narrows
 * the previous match list instead of rescanning all 31,102 verses).
 */
export function searchVersesPlainText(
  needle: string,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  maxItems = 24,
): { readonly totalCount: number; readonly items: readonly QueryResultItem[] } {
  const q = needle.toLowerCase();
  if (!q) return { totalCount: 0, items: [] };
  const verses = provider.verses;
  const lower = getLowerVerseTexts(provider, activeTranslation);
  const idx = getVerseSearchIndex(provider);
  const items: QueryResultItem[] = [];
  const matchedIndices: number[] = [];

  if (
    idx.lastPlainIndices !== null &&
    idx.lastPlainTr === activeTranslation &&
    idx.lastPlainQuery.length > 0 &&
    q.indexOf(idx.lastPlainQuery) !== -1
  ) {
    const prev = idx.lastPlainIndices;
    for (let k = 0; k < prev.length; k++) {
      const i = prev[k];
      if (lower[i].indexOf(q) !== -1) {
        matchedIndices.push(i);
        if (items.length < maxItems) {
          const v = verses[i];
          items.push({
            kind: "verse",
            id: `v:${v.ref}`,
            ref: v.ref,
            title: v.ref,
            snippet: v.text[activeTranslation],
            strongs: v.strongs,
            groupKey: "All",
          });
        }
      }
    }
  } else {
    for (let i = 0; i < lower.length; i++) {
      if (lower[i].indexOf(q) !== -1) {
        matchedIndices.push(i);
        if (items.length < maxItems) {
          const v = verses[i];
          items.push({
            kind: "verse",
            id: `v:${v.ref}`,
            ref: v.ref,
            title: v.ref,
            snippet: v.text[activeTranslation],
            strongs: v.strongs,
            groupKey: "All",
          });
        }
      }
    }
  }

  idx.lastPlainTr = activeTranslation;
  idx.lastPlainQuery = q;
  idx.lastPlainIndices = matchedIndices;
  return { totalCount: matchedIndices.length, items };
}

/**
 * Lazily warms verse text, Strong's inverted index, and Strong's lexicon prefix index
 * during idle time so the very first Omnibox keystroke has zero cold-start penalty.
 */
export function warmSearchIndexes(
  provider: StudyProvider = emptyStudyProvider,
  activeTranslation: Translation = "BSB",
): void {
  getLowerVerseTexts(provider, activeTranslation);
  getIndexedStrongsLexicon(provider);
}

/**
 * Lifts a targetless or `all` query (e.g. `ref in ROM.8 contains "condemnation"`, `NT -> OT`,
 * `by = ai:* and verified = none`) into a full canonical Part II query via the single-source-of-truth
 * Rust/WASM engine. Returns `null` for plain prose or invalid expressions.
 */
export function liftTargetlessQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lifted = callWasm("wasm_lift_query", trimmed);
  return lifted ? lifted : null;
}

/**
 * Heuristic detector for in-progress or complete targetless Part II queries in `⌘K` Omnibox
 * (e.g. `ref in ROM.8 contains "`, `word = "sin"`, `NT -> OT`, `has note`, `by = ai:*`),
 * so typing a targetless query routes to structured query evaluation & Query Coach rather than
 * literal BSB verse-text search.
 */
export function looksLikeTargetlessQuery(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (/^(?:where|all)\s+/i.test(s)) return true;
  if (/(?:<->|->|--)/.test(s)) return true;
  if (/^(?:not\s+)?contains\s+["/]/i.test(s)) return true;
  if (
    /^(?:not\s+)?has\s+(?:no(?:\s|$)|\(|(?:any|artifact|mark|highlight|note|xref|read|ai|unverified|backlink|chain|tag|quote|plan|date|tr)\b)/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /^(?:ref|from|to|links|scope|book|testament|section|by|actor|verified|trusted|style|tag|rel|plan|tr|date|kind|file|bidirectional|text(?:\[[A-Za-z0-9_-]{2,12}\])?|word(?:\[[A-Za-z0-9_-]{2,12}\])?|strongs|entity)\s*(?:!=|!~|<=|>=|=|~|<|>|\b(?:in|not\s+in|contains|not\s+contains)\b)/i.test(
      s,
    )
  ) {
    return true;
  }
  return false;
}

export function evaluateQuery(
  rawQuery: string,
  doc: ParsedDocument,
  computedMarks: readonly MarkArtifact[],
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
): QueryResult {
  const q = rawQuery.trim();
  if (!q) return { ok: true, target: "artifacts", groupBy: null, orderBy: null, limit: null, items: [] };

  let top = parseTopLevelQuery(q);
  if (!top.ok) {
    const lifted = liftTargetlessQuery(q);
    if (lifted && lifted !== q) {
      top = parseTopLevelQuery(lifted);
    }
  }
  if (!top.ok) {
    return {
      ok: false,
      error: top.error,
      target: "unknown",
      groupBy: null,
      orderBy: null,
      limit: null,
      items: [],
    };
  }

  const { target, whereExpr, groupBy, orderBy, limit } = top.parsed;
  const parsedWhere = parseWhereAst(whereExpr);
  if (!parsedWhere.ok) {
    return {
      ok: false,
      error: parsedWhere.error,
      target,
      groupBy,
      orderBy,
      limit,
      items: [],
    };
  }
  const whereAst = parsedWhere.ast;
  const effectiveDoc = doc.rules.some((r) => r.applyTags.length > 0)
    ? applyTagRules(doc, activeTranslation, provider)
    : doc;
  const allArtifacts: readonly Artifact[] = [...effectiveDoc.artifacts, ...computedMarks];

  const groupKeyFor = (
    ref: string,
    blame?: Blame,
    extra?: {
      style?: string;
      rel?: string;
      plan?: string | null;
      tr?: string | null;
      date?: string;
      tags?: readonly string[];
      kind?: string;
      sourceFile?: string;
    },
  ): string => {
    if (!groupBy) return "All";
    const p = parseRef(ref);
    const book = p ? BOOK_BY_CODE.get(p.book) : undefined;
    if (groupBy === "book") return book?.name ?? p?.book ?? "Other";
    if (groupBy === "chapter") return p && p.chapter ? `${p.book}.${p.chapter}` : ref;
    if (groupBy === "testament") return book?.testament ?? "Other";
    if (groupBy === "section") return book?.section ?? "Other";
    if (groupBy === "by") return blame?.by ?? "unknown";
    if (groupBy === "actor") return blame?.actorKind ?? "unknown";
    if (groupBy === "verified") return blame?.verifiedBy ?? "Unverified";
    if (groupBy === "trusted") return blame ? (blame.status === "verified" ? "Trusted" : "Proposed") : "Unknown";
    if (groupBy === "style") return extra?.style ?? "none";
    if (groupBy === "rel") return extra?.rel ?? "none";
    if (groupBy === "plan") return extra?.plan ?? "Unplanned";
    if (groupBy === "tr") return extra?.tr ?? "Any";
    if (groupBy === "date") return extra?.date ?? blame?.date ?? "Undated";
    if (groupBy === "tag") return extra?.tags?.[0] ?? "Untagged";
    if (groupBy === "kind") return extra?.kind ?? target;
    if (groupBy === "file") return extra?.sourceFile ?? "Primary";
    return "All";
  };

  const finalize = (items: QueryResultItem[]): QueryResult => {
    if (orderBy) sortResultItems(items, orderBy);
    const totalBeforeLimit = items.length;
    const sliced = limit !== null ? items.slice(0, limit) : items;
    return { ok: true, target, groupBy, orderBy, limit, totalBeforeLimit, items: sliced };
  };

  const items: QueryResultItem[] = [];

  if (target === "verses") {
    const requiredStrongs = extractRequiredStrongsCode(whereAst);
    const candidates = requiredStrongs
      ? (getVerseSearchIndex(provider).byStrongs.get(requiredStrongs) ?? [])
      : provider.verses;
    const ctx: {
      ref: string;
      verse: VerseEntry | undefined;
      activeTranslation: Translation;
      docArtifacts: readonly Artifact[];
      docChains: readonly ChainDef[];
      provider: StudyProvider;
    } = {
      ref: "",
      verse: undefined,
      activeTranslation,
      docArtifacts: allArtifacts,
      docChains: doc.chains,
      provider,
    };
    for (let i = 0; i < candidates.length; i++) {
      const v = candidates[i];
      ctx.ref = v.ref;
      ctx.verse = v;
      if (evalWhereAst(whereAst, ctx)) {
        items.push({
          kind: "verse",
          id: `v:${v.ref}`,
          ref: v.ref,
          title: v.ref,
          snippet: v.text[activeTranslation],
          strongs: v.strongs,
          groupKey: groupKeyFor(v.ref, undefined, { kind: "verse" }),
        });
      }
    }
    return finalize(items);
  }

  if (target === "chapters") {
    const v11n = doc.header.v11n;
    const queryMentionsDc = astMentionsDeuterocanon(whereAst);
    for (const book of BOOKS) {
      if (book.testament === "DC" && !queryMentionsDc) {
        const inV11n = v11n === "lxx" || (v11n === "cath" && CATHOLIC_DC_CODES.has(book.code));
        if (!inV11n) continue;
      }
      const counts = getEngVerseCounts()[book.code] ?? [];
      for (let ch = 1; ch <= counts.length; ch++) {
        const chapRef = `${book.code}.${ch}`;
        const matched = evalWhereAst(whereAst, {
          ref: chapRef,
          activeTranslation,
          docArtifacts: allArtifacts,
          docChains: doc.chains,
          provider,
        });
        if (!matched) continue;

        let reads = 0;
        let notes = 0;
        let marks = 0;
        let xrefs = 0;
        let latestDate = "";
        for (const a of allArtifacts) {
          const touches =
            a.kind === "xref"
              ? refOverlaps(chapRef, a.from) || (a.bidirectional && refOverlaps(chapRef, a.to))
              : refOverlaps(chapRef, a.ref);
          if (!touches) continue;
          if (a.kind === "read") {
            reads++;
            if (a.date > latestDate) latestDate = a.date;
          } else if (a.kind === "note") {
            notes++;
          } else if (a.kind === "mark") {
            marks++;
          } else if (a.kind === "xref") {
            xrefs++;
          }
        }

        const parts = [`${counts[ch - 1]} vv`];
        if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`);
        if (notes > 0) parts.push(`${notes} ${notes === 1 ? "note" : "notes"}`);
        if (marks > 0) parts.push(`${marks} ${marks === 1 ? "mark" : "marks"}`);
        if (xrefs > 0) parts.push(`${xrefs} ${xrefs === 1 ? "xref" : "xrefs"}`);
        if (reads === 0 && notes === 0 && marks === 0 && xrefs === 0) parts.push("unread");

        items.push({
          kind: "chapter",
          id: `ch:${chapRef}`,
          ref: chapRef,
          title: humanRefLabel(chapRef),
          snippet: parts.join(" · "),
          date: latestDate || undefined,
          groupKey: groupKeyFor(chapRef, undefined, { date: latestDate || undefined, kind: "chapter" }),
        });
      }
    }
    return finalize(items);
  }

  if (target === "chains") {
    for (const c of doc.chains) {
      const firstRef = c.refs[0] ?? "";
      const matched = evalWhereAst(whereAst, {
        ref: firstRef,
        chain: c,
        activeTranslation,
        docArtifacts: allArtifacts,
        docChains: doc.chains,
        provider,
      });
      if (!matched) continue;
      items.push({
        kind: "chain",
        id: c.sourceFile ? `c:${c.sourceFile}:${c.line}` : `c:${c.line}`,
        ref: firstRef || "GEN.3.15",
        title: c.name,
        snippet: c.refs.join(" -> "),
        rel: c.rel,
        blame: c.blame,
        date: c.blame.date ?? undefined,
        groupKey: groupKeyFor(firstRef, c.blame, {
          rel: c.rel,
          date: c.blame.date ?? undefined,
          kind: "chain",
          sourceFile: c.sourceFile,
        }),
        sourceLine: c.line,
        sourceFile: c.sourceFile,
      });
    }
    return finalize(items);
  }

  const pool = allArtifacts.filter((a) => {
    if (target === "marks") return a.kind === "mark";
    if (target === "xrefs") return a.kind === "xref";
    if (target === "notes") return a.kind === "note";
    if (target === "reads") return a.kind === "read";
    return true;
  });

  for (const a of pool) {
    const ref = a.kind === "xref" ? a.from : a.ref;
    const matched = evalWhereAst(whereAst, {
      ref,
      from: a.kind === "xref" ? a.from : undefined,
      to: a.kind === "xref" ? a.to : undefined,
      verse: provider.getVerse(ref),
      artifact: a,
      activeTranslation,
      docArtifacts: allArtifacts,
      docChains: doc.chains,
      provider,
    });
    if (!matched) continue;

    if (a.kind === "mark") {
      const firstVerse = expandRefToVerses(a.ref, provider.chapterVerseCount)[0];
      const vText = provider.getVerse(firstVerse)?.text[activeTranslation] ?? "";
      items.push({
        kind: "mark",
        id: a.id,
        ref: a.ref,
        title: a.ruleName ? `${a.ref} (${a.ruleName})` : a.ref,
        snippet: a.quote ? (vText ? `"${a.quote}" — ${vText}` : `"${a.quote}"`) : vText,
        style: a.style,
        blame: a.blame,
        date: a.blame.date ?? undefined,
        strongs: a.matchedStrongs,
        groupKey: groupKeyFor(a.ref, a.blame, {
          style: a.style,
          tr: a.tr,
          tags: a.tags,
          date: a.blame.date ?? undefined,
          kind: "mark",
          sourceFile: a.sourceFile,
        }),
        sourceLine: a.line,
        sourceFile: a.sourceFile,
      });
    } else if (a.kind === "xref") {
      const targetVerse = provider.getVerse(expandRefToVerses(a.to, provider.chapterVerseCount)[0]);
      items.push({
        kind: "xref",
        id: a.id,
        ref: a.from,
        toRef: a.to,
        title: `${a.from} ${a.bidirectional ? "<->" : "->"} ${a.to}`,
        snippet: targetVerse ? targetVerse.text[activeTranslation] : a.to,
        rel: a.rel,
        blame: a.blame,
        date: a.blame.date ?? undefined,
        groupKey: groupKeyFor(a.from, a.blame, {
          rel: a.rel,
          date: a.blame.date ?? undefined,
          kind: "xref",
          sourceFile: a.sourceFile,
        }),
        sourceLine: a.line,
        sourceFile: a.sourceFile,
      });
    } else if (a.kind === "read") {
      items.push({
        kind: "read",
        id: a.id,
        ref: a.ref,
        title: a.ref,
        snippet: a.plan ? `Read ${a.date} · plan "${a.plan}"` : `Read ${a.date}`,
        blame: a.blame,
        date: a.date,
        groupKey: groupKeyFor(a.ref, a.blame, {
          plan: a.plan,
          tr: a.tr,
          date: a.date,
          kind: "read",
          sourceFile: a.sourceFile,
        }),
        sourceLine: a.line,
        sourceFile: a.sourceFile,
      });
    } else {
      items.push({
        kind: "note",
        id: a.id,
        ref: a.ref,
        title: a.ref,
        snippet: a.text,
        blame: a.blame,
        date: a.blame.date ?? undefined,
        groupKey: groupKeyFor(a.ref, a.blame, {
          tags: a.tags,
          date: a.blame.date ?? undefined,
          kind: "note",
          sourceFile: a.sourceFile,
        }),
        sourceLine: a.line,
        sourceFile: a.sourceFile,
      });
    }
  }

  return finalize(items);
}

/**
 * Splits top-level `and` clauses WITHOUT breaking parenthesized `(a or b)` groups or quoted strings.
 */
function splitTopLevelAnd(expr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let inRegex = false;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '"' && !inRegex && expr[i - 1] !== "\\") inQuote = !inQuote;
    else if (ch === "/" && !inQuote && expr[i - 1] !== "\\") inRegex = !inRegex;
    else if (!inQuote && !inRegex) {
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        const tail = expr.slice(i);
        const andM = /^\s+and\s+/i.exec(tail);
        if (andM) {
          parts.push(expr.slice(start, i).trim());
          i += andM[0].length - 1;
          start = i + 1;
          continue;
        }
        const impContainsM = /^\s+(?:not\s+)?contains(?=\s|$)/i.exec(tail);
        if (impContainsM) {
          const prevChunk = expr.slice(start, i).trim();
          // Only split as an implicit `and` if the preceding chunk is already a complete clause (not a lone field name like `text`)
          if (prevChunk && !isKnownField(prevChunk)) {
            parts.push(prevChunk);
            const wsLen = /^\s+/.exec(tail)![0].length;
            start = i + wsLen;
            i = start;
          }
        }
      }
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.filter(Boolean);
}

export interface ParsedQueryParts {
  readonly isStructured: boolean;
  readonly target: string;
  readonly clauses: readonly string[];
  readonly groupBy: string | null;
  readonly orderBy?: QueryOrderBy | null;
  readonly limit?: number | null;
}

export function parseQueryParts(rawQuery: string): ParsedQueryParts {
  const trimmed = rawQuery.trim();
  let top = parseTopLevelQuery(trimmed);
  if (!top.ok) {
    const lifted = liftTargetlessQuery(trimmed);
    if (lifted && lifted !== trimmed) {
      top = parseTopLevelQuery(lifted);
    }
  }
  if (!top.ok) {
    // Graceful partial parse for in-progress UI typing like `verses where `
    const loose =
      /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains)(?:\s+where\s+([\s\S]+?))?(?:\s+group\s+by\s+(\S+))?$/i.exec(
        trimmed,
      );
    if (!loose) return { isStructured: false, target: "verses", clauses: [], groupBy: null };
    const whereStr = loose[2]?.trim() ?? "";
    return {
      isStructured: true,
      target: loose[1].toLowerCase(),
      clauses: whereStr ? splitTopLevelAnd(whereStr) : [],
      groupBy: loose[3]?.toLowerCase() ?? null,
    };
  }
  return {
    isStructured: true,
    target: top.parsed.target,
    clauses: top.parsed.whereExpr ? splitTopLevelAnd(top.parsed.whereExpr) : [],
    groupBy: top.parsed.groupBy,
    orderBy: top.parsed.orderBy,
    limit: top.parsed.limit,
  };
}

export function composeQueryParts(
  rawQuery: string,
  action:
    | { kind: "setTarget"; target: string }
    | { kind: "toggleClause"; clause: string; defaultTarget?: string }
    | { kind: "setGroupBy"; groupBy: string | null },
): string {
  const parts = parseQueryParts(rawQuery);
  let target = parts.isStructured ? parts.target : "verses";
  let clauses = [...parts.clauses];
  let groupBy = parts.groupBy;

  if (action.kind === "setTarget") {
    target = action.target;
  } else if (action.kind === "setGroupBy") {
    groupBy = action.groupBy;
  } else if (action.kind === "toggleClause") {
    if (!parts.isStructured && action.defaultTarget) target = action.defaultTarget;
    const idx = clauses.findIndex((c) => c.toLowerCase() === action.clause.toLowerCase());
    if (idx !== -1) clauses.splice(idx, 1);
    else clauses.push(action.clause);
  }

  let out = target;
  if (clauses.length > 0) out += ` where ${clauses.join(" and ")}`;
  if (groupBy) out += ` group by ${groupBy}`;
  if (parts.orderBy) {
    out += ` order by ${parts.orderBy.field}${parts.orderBy.direction === "desc" ? " desc" : ""}`;
  }
  if (parts.limit) out += ` limit ${parts.limit}`;
  return out;
}

function foldDiacritics(raw: string): string {
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 127) {
      return raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    }
  }
  return raw.toLowerCase();
}

/**
 * Searches Strong's lexicon by English gloss, transliteration (diacritic-insensitive, e.g.
 * `agape` matches `agapē`), original Greek/Hebrew lemma, or Strong's code (`G4151`, `H2617`).
 * Ranks exact/prefix matches first so users never need to memorize Strong's numbers.
 */
interface IndexedStrongsEntry {
  readonly entry: StrongsEntry;
  readonly order: number;
  readonly code: string;
  readonly translit: string;
  readonly lemma: string;
  readonly gloss: string;
  readonly glossWords: readonly string[];
}

interface StrongsLexiconIndex {
  readonly len: number;
  readonly items: readonly IndexedStrongsEntry[];
  readonly byPrefix2: Map<string, IndexedStrongsEntry[]>;
}

const strongsIndexCache = new WeakMap<readonly StrongsEntry[], StrongsLexiconIndex>();

function addPrefix2(map: Map<string, IndexedStrongsEntry[]>, key: string, item: IndexedStrongsEntry): void {
  if (key.length < 2) return;
  const p = key.slice(0, 2);
  let list = map.get(p);
  if (!list) {
    list = [item];
    map.set(p, list);
  } else if (list[list.length - 1] !== item) {
    list.push(item);
  }
}

function getIndexedStrongsLexicon(provider: StudyProvider): StrongsLexiconIndex {
  const lexicon = provider.strongsLexicon;
  const cached = strongsIndexCache.get(lexicon);
  if (cached && cached.len === lexicon.length) return cached;
  const items = new Array<IndexedStrongsEntry>(lexicon.length);
  const byPrefix2 = new Map<string, IndexedStrongsEntry[]>();
  for (let order = 0; order < lexicon.length; order++) {
    const entry = lexicon[order];
    const code = entry.code.toLowerCase();
    const translit = foldDiacritics(entry.translit);
    const lemma = foldDiacritics(entry.lemma);
    const gloss = foldDiacritics(entry.gloss);
    const glossWords = gloss.split(/[^a-z0-9]+/).filter(Boolean);
    const indexedItem: IndexedStrongsEntry = {
      entry,
      order,
      code,
      translit,
      lemma,
      gloss,
      glossWords,
    };
    items[order] = indexedItem;
    addPrefix2(byPrefix2, code, indexedItem);
    addPrefix2(byPrefix2, translit, indexedItem);
    addPrefix2(byPrefix2, lemma, indexedItem);
    for (let w = 0; w < glossWords.length; w++) {
      addPrefix2(byPrefix2, glossWords[w], indexedItem);
    }
  }
  const idx: StrongsLexiconIndex = { len: lexicon.length, items, byPrefix2 };
  strongsIndexCache.set(lexicon, idx);
  return idx;
}

function scoreStrongsCandidate(item: IndexedStrongsEntry, q: string): number {
  if (item.code === q || item.translit === q) return 100;
  const words = item.glossWords;
  let startsWord = false;
  for (let w = 0; w < words.length; w++) {
    const word = words[w];
    if (word === q) return 100;
    if (!startsWord && word.startsWith(q)) startsWord = true;
  }
  if (startsWord) return 85;
  if (item.translit.startsWith(q)) return 80;
  if (item.code.startsWith(q)) return 75;
  if (item.lemma.startsWith(q)) return 70;
  if (item.gloss.indexOf(q) !== -1) return 55;
  if (item.translit.indexOf(q) !== -1 || item.code.indexOf(q) !== -1 || item.lemma.indexOf(q) !== -1) return 45;
  return 0;
}

export function searchStrongsLexicon(
  query: string,
  provider: StudyProvider = emptyStudyProvider,
  limit = 6,
): readonly StrongsEntry[] {
  const q = foldDiacritics(query.trim());
  if (!q) return provider.strongsLexicon.slice(0, limit);

  const index = getIndexedStrongsLexicon(provider);
  const top: Array<{ entry: StrongsEntry; score: number; order: number }> = [];
  const pushTop = (entry: StrongsEntry, score: number, order: number) => {
    if (top.length < limit) {
      top.push({ entry, score, order });
      if (top.length === limit) {
        top.sort((a, b) => b.score - a.score || a.order - b.order);
      }
      return;
    }
    const worst = top[limit - 1];
    if (score > worst.score || (score === worst.score && order < worst.order)) {
      top[limit - 1] = { entry, score, order };
      top.sort((a, b) => b.score - a.score || a.order - b.order);
    }
  };

  // Fast path: 2-char prefix bucket narrows 14,197 Strong's entries to ~40–200 candidates.
  // Since prefix matches always score >= 70 (beating substring matches <= 55), once we have
  // `limit` hits >= 70 we never need to scan non-prefix entries!
  if (q.length >= 2) {
    const bucket = index.byPrefix2.get(q.slice(0, 2));
    if (bucket && bucket.length > 0) {
      for (let i = 0; i < bucket.length; i++) {
        const item = bucket[i];
        const score = scoreStrongsCandidate(item, q);
        if (score >= 70) pushTop(item.entry, score, item.order);
      }
      if (top.length >= limit) {
        return top.map((x) => x.entry);
      }
    }
  }

  // Fallback full scan (only when fewer than `limit` prefix hits exist, e.g. 1-char or infix query)
  top.length = 0;
  const items = index.items;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const score = scoreStrongsCandidate(item, q);
    if (score > 0) pushTop(item.entry, score, item.order);
  }
  top.sort((a, b) => b.score - a.score || a.order - b.order);
  return top.map((x) => x.entry);
}

const PHRASE_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "has", "have",
  "he", "her", "him", "his", "i", "if", "in", "into", "is", "it", "its", "me", "my", "no",
  "not", "of", "on", "or", "our", "out", "she", "so", "that", "the", "their", "them", "there",
  "they", "this", "those", "to", "us", "was", "we", "were", "what", "which", "who", "will",
  "with", "you", "your",
]);

function stemOverlap(a: string, b: string): number {
  if (a === b) return 100;
  if (a.length >= 4 && b.length >= 4) {
    if (b.startsWith(a) || a.startsWith(b)) return 82;
    // Share a 5+ char root (e.g. condemn/condemnation, righteous/righteousness, adopt/adoption, spirit/spiritual)
    const minLen = Math.min(a.length, b.length);
    let prefix = 0;
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
    if (prefix >= 5) return 72;
  }
  return 0;
}

/**
 * Matches a selected English word or phrase in a verse against the Strong's entries anchored
 * to the selected verse(s), falling back to the full Strong's lexicon only if no verse entry matches.
 */
export function matchStrongsForPhrase(
  phrase: string,
  verseStrongsCodes: readonly string[],
  provider: StudyProvider = emptyStudyProvider,
  verseRef?: string,
): { readonly entry: StrongsEntry; readonly onVerse: boolean } | null {
  const cleanPhrase = foldDiacritics(phrase).replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
  const words = cleanPhrase
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !PHRASE_STOPWORDS.has(w));
  if (words.length === 0) return null;

  // 0. Exact BSB word-to-Strong's alignment lookup for this verse (100% accurate!)
  if (verseRef && provider.strongsWordsForVerse) {
    const aligned = provider.strongsWordsForVerse(verseRef);
    let bestAligned: { entry: StrongsEntry; score: number } | null = null;
    for (const [alignedPhrase, code] of aligned) {
      const entry = provider.lookupStrongs(code);
      if (!entry) continue;
      const normAligned = foldDiacritics(alignedPhrase).replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
      let score = 0;
      if (normAligned === cleanPhrase) score = 120;
      else if (cleanPhrase.includes(normAligned) && normAligned.length >= 3) score = 108;
      else if (normAligned.includes(cleanPhrase) && cleanPhrase.length >= 3) score = 104;
      else {
        const aWords = normAligned.split(/\s+/).filter((w) => w.length >= 2 && !PHRASE_STOPWORDS.has(w));
        for (const w of words) {
          for (const aw of aWords) {
            score = Math.max(score, stemOverlap(w, aw));
          }
        }
      }
      if (score > 0 && (!bestAligned || score > bestAligned.score)) {
        bestAligned = { entry, score };
      }
    }
    if (bestAligned) return { entry: bestAligned.entry, onVerse: true };
  }

  const scoreCandidate = (entry: StrongsEntry): number => {
    const code = entry.code.toLowerCase();
    const translit = foldDiacritics(entry.translit);
    const glossWords = foldDiacritics(entry.gloss)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !PHRASE_STOPWORDS.has(w));
    let best = 0;
    for (const w of words) {
      if (w === code || w === translit) best = Math.max(best, 100);
      else best = Math.max(best, stemOverlap(w, translit));
      for (const gw of glossWords) {
        best = Math.max(best, stemOverlap(w, gw));
      }
    }
    return best;
  };

  // 1. Prefer Strong's entries actually tagged on the selected verse(s)
  let bestVerse: { entry: StrongsEntry; score: number } | null = null;
  for (const code of verseStrongsCodes) {
    const entry = provider.lookupStrongs(code);
    if (!entry) continue;
    const score = scoreCandidate(entry);
    if (score > 0 && (!bestVerse || score > bestVerse.score)) {
      bestVerse = { entry, score };
    }
  }
  if (bestVerse) return { entry: bestVerse.entry, onVerse: true };

  // 2. Fallback: exact/strong lexicon match (e.g. user selected "grace" on a verse whose seed metadata didn't list G5485)
  let bestLex: { entry: StrongsEntry; score: number } | null = null;
  for (const entry of provider.strongsLexicon) {
    const score = scoreCandidate(entry);
    if (score >= 82 && (!bestLex || score > bestLex.score)) {
      bestLex = { entry, score };
    }
  }
  if (bestLex) return { entry: bestLex.entry, onVerse: false };

  return null;
}

function valueMentionsDeuterocanon(val: string): boolean {
  const t = val.trim();
  const up = t.toUpperCase();
  if (up === "DC" || up === "DEUTEROCANON" || up === "APOCRYPHA") return true;
  const p = parseRef(t);
  return Boolean(p && BOOK_BY_CODE.get(p.book)?.testament === "DC");
}

function astMentionsDeuterocanon(ast: WhereAst): boolean {
  if (ast.kind === "true") return false;
  if (ast.kind === "or" || ast.kind === "and") {
    return astMentionsDeuterocanon(ast.left) || astMentionsDeuterocanon(ast.right);
  }
  if (ast.kind === "not") return astMentionsDeuterocanon(ast.expr);
  const f = ast.field.toLowerCase();
  if (f !== "ref" && f !== "book" && f !== "testament" && f !== "section") return false;
  if (ast.rhs.kind === "scalar") return valueMentionsDeuterocanon(ast.rhs.value);
  if (ast.rhs.kind === "list") return ast.rhs.values.some(valueMentionsDeuterocanon);
  return false;
}

export function liftShorthandToQuery(
  raw: string,
  provider: StudyProvider = emptyStudyProvider,
  activeActor = "human:reader",
): { readonly label: string; readonly query: string } | null {
  const s = raw.trim();
  if (!s || /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains)\b/i.test(s)) return null;
  const lower = s.toLowerCase();

  if (/\bunverified\b|\bai\s*(draft|proposed|suggestions?)\b/.test(lower)) {
    return { label: "Unverified AI suggestions", query: "artifacts where by = ai:* and verified = none" };
  }
  if (/\b(my\s+reads?|reading\s+log|read\s+history)\b/.test(lower)) {
    return { label: "Reading history", query: "reads order by date desc" };
  }
  const unreadM = /^unread(?:\s+chapters)?\s+in\s+(.+)$/i.exec(s);
  if (unreadM) {
    const scopeRaw = unreadM[1].trim();
    const up = scopeRaw.toUpperCase();
    const scope = up === "OT" || up === "NT" || up === "DC" ? up : parseRef(scopeRaw)?.canonical ?? null;
    if (scope) {
      return {
        label: `Unread chapters in ${scope}`,
        query: `chapters where ref in ${scope} and has no read`,
      };
    }
  }
  const backlinksM = /^(?:backlinks|links\s+to)\s+(.+)$/i.exec(s);
  if (backlinksM) {
    const p = parseRef(backlinksM[1].trim());
    if (p) {
      return {
        label: `Artifacts linking to ${p.canonical}`,
        query: `artifacts where links in ${p.canonical}`,
      };
    }
  }
  const yearRead = /^read\s+in\s+(\d{4})$/i.exec(s);
  if (yearRead) {
    return { label: `Passages read in ${yearRead[1]}`, query: `reads where date = ${yearRead[1]}-*` };
  }
  if (/\bnt\s*(->|to)\s*ot\b/.test(lower)) {
    return { label: "NT → OT cross-references", query: "xrefs where NT -> OT" };
  }
  if (/\bot\s*(->|to)\s*nt\b/.test(lower)) {
    return { label: "OT → NT cross-references", query: "xrefs where OT -> NT" };
  }
  if (/\bmy\s+(highlights?|marks?)\b/.test(lower)) {
    return { label: "My highlights", query: `marks where by = ${activeActor}` };
  }
  if (/\bmy\s+notes?\b/.test(lower)) {
    return { label: "My margin notes", query: `notes where by = ${activeActor}` };
  }

  const inMatch = /^(.+?)\s+in\s+(.+)$/i.exec(s);
  const term = (inMatch ? inMatch[1] : s).trim().toLowerCase();
  const scopeRaw = inMatch ? inMatch[2].trim() : null;

  let scopeClause: string | null = null;
  let scopeLabel = "";
  if (scopeRaw) {
    const up = scopeRaw.toUpperCase();
    if (up === "OT" || up === "NT" || up === "DC") {
      scopeClause = `ref in ${up}`;
      scopeLabel = up;
    } else {
      const p = parseRef(scopeRaw);
      if (p) {
        scopeClause = `ref in ${p.canonical}`;
        scopeLabel = p.canonical;
      }
    }
  }

  const matchedStrongs = searchStrongsLexicon(term, provider, 1)[0];
  if (matchedStrongs && term.length >= 2) {
    const clauses = [...(scopeClause ? [scopeClause] : []), `strongs = ${matchedStrongs.code}`];
    return {
      label: `${matchedStrongs.gloss.split(",")[0].trim()} · ${matchedStrongs.code} (${matchedStrongs.translit})${scopeLabel ? ` in ${scopeLabel}` : ""}`,
      query: `verses where ${clauses.join(" and ")}`,
    };
  }

  if (scopeClause && term.length >= 2) {
    return {
      label: `"${term}" in ${scopeLabel}`,
      query: `verses where ${scopeClause} and text ~ "${term.replace(/"/g, "")}"`,
    };
  }

  return null;
}

export function extractQueryWhereExpr(rawQuery: string): string | null {
  const top = parseTopLevelQuery(rawQuery.trim());
  if (top.ok) return top.parsed.whereExpr || null;
  const m =
    /^(?:artifacts|marks|xrefs|notes|reads|verses|chapters|chains)\s+where\s+([\s\S]+?)(?:\s+(?:group\s+by|order\s+by|limit)\b[\s\S]*)?$/i.exec(
      rawQuery.trim(),
    );
  return m ? m[1].trim() : null;
}
