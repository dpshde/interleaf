import {
  BOOK_BY_CODE,
  expandRefToVerses,
  parseRef,
  refInScope,
  type Translation,
  type VerseEntry,
} from "./bible";
import type {
  Artifact,
  Blame,
  MarkArtifact,
  MarkStyle,
  ParsedDocument,
  XrefRel,
} from "./parser";
import { defaultStudyProvider, type StudyProvider } from "./provider";

interface EvalContext {
  readonly ref: string;
  readonly from?: string;
  readonly to?: string;
  readonly verse?: VerseEntry;
  readonly artifact?: Artifact;
  readonly activeTranslation: Translation;
  readonly docArtifacts?: readonly Artifact[];
  readonly provider: StudyProvider;
}

type Token =
  | { type: "lparen" | "rparen" | "and" | "or" | "not" }
  | { type: "op"; value: "=" | "!=" | "in" | "~" }
  | { type: "regex"; pattern: string; flags: string }
  | { type: "string"; value: string }
  | { type: "ident"; value: string };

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
    if (expr[i] === "!" && expr[i + 1] === "=") {
      tokens.push({ type: "op", value: "!=" });
      i += 2;
      continue;
    }
    if (expr[i] === "=" || expr[i] === "~") {
      tokens.push({ type: "op", value: expr[i] as "=" | "~" });
      i++;
      continue;
    }
    if (expr[i] === '"') {
      let j = i + 1;
      let val = "";
      while (j < expr.length && expr[j] !== '"') {
        if (expr[j] === "\\" && j + 1 < expr.length) {
          val += expr[j + 1];
          j += 2;
        } else {
          val += expr[j];
          j++;
        }
      }
      tokens.push({ type: "string", value: val });
      i = j + 1;
      continue;
    }
    if (expr[i] === "/") {
      let j = i + 1;
      let pat = "";
      while (j < expr.length && expr[j] !== "/") {
        if (expr[j] === "\\" && j + 1 < expr.length) {
          pat += "\\" + expr[j + 1];
          j += 2;
        } else {
          pat += expr[j];
          j++;
        }
      }
      j++;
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
    while (j < expr.length && !/[\s()=~!]/.test(expr[j])) j++;
    const word = expr.slice(i, j);
    const lower = word.toLowerCase();
    if (lower === "and") tokens.push({ type: "and" });
    else if (lower === "or") tokens.push({ type: "or" });
    else if (lower === "not") tokens.push({ type: "not" });
    else if (lower === "in") tokens.push({ type: "op", value: "in" });
    else tokens.push({ type: "ident", value: word });
    i = j;
  }
  return tokens;
}

function matchWildcard(actual: string, expected: string): boolean {
  if (expected.endsWith("*")) {
    return actual.toLowerCase().startsWith(expected.slice(0, -1).toLowerCase());
  }
  return actual.toLowerCase() === expected.toLowerCase();
}

function evalComparison(field: string, op: "=" | "!=" | "in" | "~", rhs: Token, ctx: EvalContext): boolean {
  const f = field.toLowerCase();
  const rhsStr =
    rhs.type === "string" || rhs.type === "ident"
      ? rhs.value
      : rhs.type === "regex"
        ? rhs.pattern
        : "";

  const textTrMatch = /^text\[(bsb|kjv)\]$/i.exec(field);
  if (f === "text" || textTrMatch) {
    const tr: Translation = textTrMatch
      ? (textTrMatch[1].toUpperCase() as Translation)
      : ctx.activeTranslation;
    const expanded = expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount);
    const verseText =
      ctx.verse?.text[tr] ??
      expanded
        .map((r) => ctx.provider.getVerse(r)?.text[tr] ?? "")
        .filter(Boolean)
        .join(" ");
    const artifactText =
      ctx.artifact?.kind === "note"
        ? ctx.artifact.text
        : ctx.artifact?.kind === "mark"
          ? ctx.artifact.quote ?? ""
          : "";
    const haystack = `${verseText} ${artifactText}`.trim();
    if (rhs.type === "regex") {
      try {
        return new RegExp(rhs.pattern, rhs.flags).test(haystack);
      } catch {
        return false;
      }
    }
    // `~` means substring/regex containment; `=` means exact equality
    if (op === "~") return haystack.toLowerCase().includes(rhsStr.toLowerCase());
    const eq = haystack.toLowerCase() === rhsStr.toLowerCase();
    return op === "!=" ? !eq : eq;
  }

  if (f === "ref" || f === "from" || f === "to") {
    const targetRef = f === "from" ? ctx.from ?? ctx.ref : f === "to" ? ctx.to ?? "" : ctx.ref;
    if (!targetRef) return false;
    const inside = refInScope(targetRef, rhsStr);
    return op === "!=" ? !inside : inside;
  }

  if (f === "testament" || f === "book" || f === "section") {
    const p = parseRef(ctx.ref);
    const book = p ? BOOK_BY_CODE.get(p.book) : undefined;
    if (!book) return false;
    const actual = f === "testament" ? book.testament : f === "book" ? book.code : book.section;
    const eq = matchWildcard(actual, rhsStr);
    return op === "!=" ? !eq : eq;
  }

  if (f === "strongs") {
    const codes = ctx.verse
      ? ctx.verse.strongs
      : expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount).flatMap(
          (r) => ctx.provider.getVerse(r)?.strongs ?? [],
        );
    const has = codes.some((c) => c.toUpperCase() === rhsStr.toUpperCase());
    return op === "!=" ? !has : has;
  }

  if (f === "entity") {
    const ents = ctx.verse
      ? ctx.verse.entities
      : expandRefToVerses(ctx.ref, ctx.provider.chapterVerseCount).flatMap(
          (r) => ctx.provider.getVerse(r)?.entities ?? [],
        );
    const has = ents.some((e) => e.toLowerCase() === rhsStr.toLowerCase());
    return op === "!=" ? !has : has;
  }

  if (f === "has" && ctx.docArtifacts) {
    const want = rhsStr.toLowerCase();
    const matches = ctx.docArtifacts.some((art) => {
      const refs =
        art.kind === "xref"
          ? expandRefToVerses(art.from, ctx.provider.chapterVerseCount)
          : expandRefToVerses(art.ref, ctx.provider.chapterVerseCount);
      if (!refs.includes(ctx.ref)) return false;
      if (want === "any" || want === "artifact") return true;
      if (want === "mark" || want === "highlight") return art.kind === "mark";
      if (want === "note") return art.kind === "note";
      if (want === "xref") return art.kind === "xref";
      if (want === "read") return art.kind === "read";
      if (want === "ai") return art.blame.actorKind === "ai";
      if (want === "unverified") return art.blame.actorKind === "ai" && !art.blame.verifiedBy;
      return false;
    });
    return op === "!=" ? !matches : matches;
  }

  const a = ctx.artifact;
  if (!a) return false;

  if (f === "by") {
    const eq = matchWildcard(a.blame.by, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "actor") {
    const eq = matchWildcard(a.blame.actorKind, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "verified") {
    const actual = a.blame.verifiedBy ?? "none";
    const eq = rhsStr.toLowerCase() === "none" ? actual === "none" : matchWildcard(actual, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "trusted") {
    const isTrusted = a.blame.status === "verified";
    const want = rhsStr.toLowerCase() === "true";
    return op === "!=" ? isTrusted !== want : isTrusted === want;
  }
  if (f === "style") {
    if (a.kind !== "mark") return false;
    const eq = matchWildcard(a.style, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "tag") {
    const tags = a.kind === "mark" || a.kind === "note" ? a.tags : [];
    const want = rhsStr.startsWith("#") ? rhsStr.toLowerCase() : `#${rhsStr.toLowerCase()}`;
    const has = tags.some((t) => t.toLowerCase() === want);
    return op === "!=" ? !has : has;
  }
  if (f === "rel") {
    if (a.kind !== "xref") return false;
    const eq = matchWildcard(a.rel, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "plan") {
    if (a.kind !== "read" || !a.plan) return op === "!=";
    const eq = matchWildcard(a.plan, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "date") {
    const actual = a.kind === "read" ? a.date : a.blame.date ?? "";
    if (!actual) return op === "!=";
    const eq = matchWildcard(actual, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  if (f === "kind") {
    const eq = matchWildcard(a.kind, rhsStr);
    return op === "!=" ? !eq : eq;
  }
  return false;
}

export function evalWhereExpression(
  expr: string,
  ctx: EvalContext,
): { ok: true; value: boolean } | { ok: false; error: string } {
  const trimmed = expr.trim();
  if (!trimmed) return { ok: true, value: true };
  const tokens = tokenizeExpr(trimmed);
  let pos = 0;

  function parseOr(): boolean {
    let left = parseAnd();
    while (tokens[pos]?.type === "or") {
      pos++;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd(): boolean {
    let left = parseUnary();
    while (tokens[pos]?.type === "and") {
      pos++;
      const right = parseUnary();
      left = left && right;
    }
    return left;
  }

  function parseUnary(): boolean {
    if (tokens[pos]?.type === "not") {
      pos++;
      return !parseUnary();
    }
    if (tokens[pos]?.type === "lparen") {
      pos++;
      const val = parseOr();
      if (tokens[pos]?.type !== "rparen") throw new Error("Expected closing ')'");
      pos++;
      return val;
    }
    const lhs = tokens[pos++];
    if (!lhs || lhs.type !== "ident") throw new Error(`Expected field name near position ${pos}`);
    const opTok = tokens[pos++];
    if (!opTok || opTok.type !== "op") throw new Error(`Expected operator (=, !=, in, ~) after '${lhs.value}'`);
    const rhs = tokens[pos++];
    if (!rhs || (rhs.type !== "ident" && rhs.type !== "string" && rhs.type !== "regex")) {
      throw new Error(`Expected value after '${lhs.value} ${opTok.value}'`);
    }
    return evalComparison(lhs.value, opTok.value, rhs, ctx);
  }

  try {
    const value = parseOr();
    if (pos < tokens.length) return { ok: false, error: `Unexpected token near '${JSON.stringify(tokens[pos])}'` };
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function evaluateRules(
  doc: ParsedDocument,
  activeTranslation: Translation,
  provider: StudyProvider = defaultStudyProvider,
): readonly MarkArtifact[] {
  const out: MarkArtifact[] = [];
  for (const rule of doc.rules) {
    const ruleSlug = rule.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const strongsMentioned = Array.from(rule.whereExpr.matchAll(/\b([GH]\d+)\b/gi)).map((m) =>
      m[1].toUpperCase(),
    );

    for (const verse of provider.verses) {
      const res = evalWhereExpression(rule.whereExpr, {
        ref: verse.ref,
        verse,
        activeTranslation,
        docArtifacts: doc.artifacts,
        provider,
      });
      if (res.ok && res.value) {
        const matchedStrongs = strongsMentioned.filter((code) => verse.strongs.includes(code));
        out.push({
          kind: "mark",
          id: `rule:${rule.line}:${verse.ref}`,
          line: rule.line,
          endLine: rule.endLine,
          ref: verse.ref,
          style: rule.style,
          quote: null,
          translation: activeTranslation,
          tags: rule.tags,
          blame: {
            by: `rule:${ruleSlug || "unnamed"}`,
            actorKind: "rule",
            actorId: ruleSlug || "unnamed",
            status: rule.blame.status,
            verifiedBy: rule.blame.verifiedBy,
            verifiedDate: rule.blame.verifiedDate,
            date: rule.blame.date,
          },
          ruleName: rule.name,
          matchedStrongs,
        });
      }
    }
  }
  return out;
}

export interface QueryResultItem {
  readonly kind: "mark" | "xref" | "note" | "read" | "verse" | "chain";
  readonly id: string;
  readonly ref: string;
  readonly toRef?: string;
  readonly title: string;
  readonly snippet: string;
  readonly style?: MarkStyle;
  readonly rel?: XrefRel;
  readonly blame?: Blame;
  readonly strongs?: readonly string[];
  readonly groupKey: string;
  readonly sourceLine?: number;
}

export interface QueryResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly target: string;
  readonly groupBy: string | null;
  readonly items: readonly QueryResultItem[];
}

export function evaluateQuery(
  rawQuery: string,
  doc: ParsedDocument,
  computedMarks: readonly MarkArtifact[],
  activeTranslation: Translation,
  provider: StudyProvider = defaultStudyProvider,
): QueryResult {
  const q = rawQuery.trim();
  if (!q) return { ok: true, target: "artifacts", groupBy: null, items: [] };

  const m =
    /^(artifacts|marks|xrefs|notes|reads|verses|chains)(?:\s+where\s+([\s\S]+?))?(?:\s+group\s+by\s+(\S+))?$/i.exec(
      q,
    );
  if (!m) {
    return {
      ok: false,
      error: "Start a query with: verses | marks | xrefs | notes | reads | artifacts | chains [where <expr>] [group by <field>]",
      target: "unknown",
      groupBy: null,
      items: [],
    };
  }

  const target = m[1].toLowerCase();
  const whereExpr = (m[2] ?? "").trim();
  const groupBy = m[3]?.toLowerCase() ?? null;
  const allArtifacts: readonly Artifact[] = [...doc.artifacts, ...computedMarks];

  const groupKeyFor = (
    ref: string,
    blame?: Blame,
    extra?: { style?: string; rel?: string; plan?: string | null; date?: string },
  ): string => {
    if (!groupBy) return "All";
    const p = parseRef(ref);
    if (groupBy === "book") return p ? BOOK_BY_CODE.get(p.book)?.name ?? p.book : "Other";
    if (groupBy === "chapter") return p && p.chapter ? `${p.book}.${p.chapter}` : ref;
    if (groupBy === "by") return blame?.by ?? "unknown";
    if (groupBy === "style") return extra?.style ?? "none";
    if (groupBy === "rel") return extra?.rel ?? "none";
    if (groupBy === "plan") return extra?.plan ?? "Unplanned";
    if (groupBy === "date") return extra?.date ?? "Undated";
    return "All";
  };

  const items: QueryResultItem[] = [];

  if (target === "verses") {
    for (const v of provider.verses) {
      const res = evalWhereExpression(whereExpr, {
        ref: v.ref,
        verse: v,
        activeTranslation,
        docArtifacts: allArtifacts,
        provider,
      });
      if (!res.ok) return { ok: false, error: res.error, target, groupBy, items: [] };
      if (res.value) {
        items.push({
          kind: "verse",
          id: `v:${v.ref}`,
          ref: v.ref,
          title: v.ref,
          snippet: v.text[activeTranslation],
          strongs: v.strongs,
          groupKey: groupKeyFor(v.ref),
        });
      }
    }
    return { ok: true, target, groupBy, items };
  }

  if (target === "chains") {
    for (const c of doc.chains) {
      items.push({
        kind: "chain",
        id: `c:${c.line}`,
        ref: c.refs[0] ?? "GEN.3.15",
        title: c.name,
        snippet: c.refs.join(" -> "),
        blame: c.blame,
        groupKey: groupKeyFor(c.refs[0] ?? "", c.blame),
        sourceLine: c.line,
      });
    }
    return { ok: true, target, groupBy, items };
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
    const res = evalWhereExpression(whereExpr, {
      ref,
      from: a.kind === "xref" ? a.from : undefined,
      to: a.kind === "xref" ? a.to : undefined,
      verse: provider.getVerse(ref),
      artifact: a,
      activeTranslation,
      docArtifacts: allArtifacts,
      provider,
    });
    if (!res.ok) return { ok: false, error: res.error, target, groupBy, items: [] };
    if (!res.value) continue;

    if (a.kind === "mark") {
      const firstVerse = expandRefToVerses(a.ref, provider.chapterVerseCount)[0];
      const vText = provider.getVerse(firstVerse)?.text[activeTranslation] ?? "";
      items.push({
        kind: "mark",
        id: a.id,
        ref: a.ref,
        title: a.ruleName ? `${a.ref} (${a.ruleName})` : a.ref,
        snippet: a.quote ? `"${a.quote}" — ${vText}` : vText,
        style: a.style,
        blame: a.blame,
        strongs: a.matchedStrongs,
        groupKey: groupKeyFor(a.ref, a.blame, { style: a.style }),
        sourceLine: a.line,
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
        groupKey: groupKeyFor(a.from, a.blame, { rel: a.rel }),
        sourceLine: a.line,
      });
    } else if (a.kind === "read") {
      items.push({
        kind: "read",
        id: a.id,
        ref: a.ref,
        title: a.ref,
        snippet: a.plan ? `Read ${a.date} · plan "${a.plan}"` : `Read ${a.date}`,
        blame: a.blame,
        groupKey: groupKeyFor(a.ref, a.blame, { plan: a.plan, date: a.date }),
        sourceLine: a.line,
      });
    } else {
      items.push({
        kind: "note",
        id: a.id,
        ref: a.ref,
        title: a.ref,
        snippet: a.text,
        blame: a.blame,
        groupKey: groupKeyFor(a.ref, a.blame),
        sourceLine: a.line,
      });
    }
  }

  return { ok: true, target, groupBy, items };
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
      else if (depth === 0 && /^\s+and\s+/i.test(expr.slice(i))) {
        const matchLen = /^\s+and\s+/i.exec(expr.slice(i))![0].length;
        parts.push(expr.slice(start, i).trim());
        i += matchLen - 1;
        start = i + 1;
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
}

export function parseQueryParts(rawQuery: string): ParsedQueryParts {
  const trimmed = rawQuery.trim();
  const m =
    /^(artifacts|marks|xrefs|notes|reads|verses|chains)(?:\s+where\s+([\s\S]+?))?(?:\s+group\s+by\s+(\S+))?$/i.exec(
      trimmed,
    );
  if (!m) return { isStructured: false, target: "verses", clauses: [], groupBy: null };
  const whereStr = m[2]?.trim() ?? "";
  return {
    isStructured: true,
    target: m[1].toLowerCase(),
    clauses: whereStr ? splitTopLevelAnd(whereStr) : [],
    groupBy: m[3]?.toLowerCase() ?? null,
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
  return out;
}

export function liftShorthandToQuery(
  raw: string,
  provider: StudyProvider = defaultStudyProvider,
): { readonly label: string; readonly query: string } | null {
  const s = raw.trim();
  if (!s || /^(artifacts|marks|xrefs|notes|reads|verses|chains)\b/i.test(s)) return null;
  const lower = s.toLowerCase();

  if (/\bunverified\b|\bai\s*(draft|proposed|suggestions?)\b/.test(lower)) {
    return { label: "Unverified AI suggestions", query: "artifacts where by = ai:* and verified = none" };
  }
  if (/\b(my\s+reads?|reading\s+log|read\s+history)\b/.test(lower)) {
    return { label: "Reading history", query: "reads group by book" };
  }
  const yearRead = /^read\s+in\s+(\d{4})$/i.exec(s);
  if (yearRead) {
    return { label: `Passages read in ${yearRead[1]}`, query: `reads where date = ${yearRead[1]}-*` };
  }
  if (/\bnt\s*(->|to)\s*ot\b/.test(lower)) {
    return { label: "NT → OT cross-references", query: "xrefs where from in NT and to in OT" };
  }
  if (/\bot\s*(->|to)\s*nt\b/.test(lower)) {
    return { label: "OT → NT cross-references", query: "xrefs where from in OT and to in NT" };
  }
  if (/\bmy\s+(highlights?|marks?)\b/.test(lower)) {
    return { label: "My highlights", query: "marks where by = human:dylan" };
  }
  if (/\bmy\s+notes?\b/.test(lower)) {
    return { label: "My margin notes", query: "notes where by = human:dylan" };
  }

  const inMatch = /^(.+?)\s+in\s+(.+)$/i.exec(s);
  const term = (inMatch ? inMatch[1] : s).trim().toLowerCase();
  const scopeRaw = inMatch ? inMatch[2].trim() : null;

  let scopeClause: string | null = null;
  let scopeLabel = "";
  if (scopeRaw) {
    const up = scopeRaw.toUpperCase();
    if (up === "OT" || up === "NT") {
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

  const matchedStrongs = provider.strongsLexicon.find(
    (entry) =>
      entry.translit.toLowerCase() === term ||
      entry.gloss.toLowerCase().split(/,\s*/).some((g) => g === term),
  );
  if (matchedStrongs) {
    const clauses = [...(scopeClause ? [scopeClause] : []), `strongs = ${matchedStrongs.code}`];
    return {
      label: `${matchedStrongs.code} ${matchedStrongs.translit}${scopeLabel ? ` in ${scopeLabel}` : ""}`,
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
  const m =
    /^(?:artifacts|marks|xrefs|notes|reads|verses|chains)\s+where\s+([\s\S]+?)(?:\s+group\s+by\s+\S+)?$/i.exec(
      rawQuery.trim(),
    );
  return m ? m[1].trim() : null;
}
