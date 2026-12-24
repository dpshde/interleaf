import { formatActorDisplay } from "./actor-display";
import { BOOK_BY_CODE, humanRefLabel, parseRef, refInScope, type Translation, type VerseEntry } from "./bible";
import type { OmniHighlightSpec } from "./omniHighlight";
import {
  type Artifact,
  type Blame,
  type ChainDef,
  formatActor,
  MARK_STYLES,
  type ParsedDocument,
  XREF_RELS,
} from "./parser";
import type { StudyProvider } from "./provider";

export const QUERY_TARGETS = [
  "verses",
  "marks",
  "xrefs",
  "notes",
  "reads",
  "artifacts",
  "chapters",
  "chains",
  "drafts",
] as const;

export const GROUP_BY_FIELDS = ["book", "chapter", "by", "via", "rel", "tag", "style", "plan", "date", "file"] as const;
const QUERY_HAS_VALUES = [
  "note",
  "question",
  "mark",
  "xref",
  "read",
  "draft",
  "ai",
  "unverified",
  "backlink",
  "chain",
  "tag",
  "quote",
  "plan",
  "date",
  "tr",
  "any",
] as const;
const QUERY_SCOPE_VALUES = [
  "OT",
  "NT",
  "DC",
  "Torah",
  "Wisdom",
  "Prophets",
  "Major Prophets",
  "Minor Prophets",
  "Gospels",
  "Epistles",
  "Pauline Epistles",
  "General Epistles",
] as const;
export const CUSTOM_ENUM_SENTINEL = "__interleaf_custom__";

export type QuickRuleMode = "strongs" | "phrase";
export type QuickRuleScope = "all" | "book" | "chapter";

export interface QuickRuleDraftInput {
  readonly mode: QuickRuleMode;
  readonly strongsCode: string | null;
  readonly phrase: string | null;
  readonly scope: QuickRuleScope;
}

export interface EnumClauseSpec {
  readonly field: string;
  readonly op: string;
  readonly prefixLabel: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly customLabel: string | null;
}

export interface ArrowClauseSpec {
  readonly lhs: string;
  readonly arrow: "->" | "<->" | "--";
  readonly rhs: string;
  readonly leadingOnly: boolean;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export const STRONGS_WORD_PATTERNS: Readonly<Record<string, RegExp>> = {
  G5485: /\bgrace\b/gi,
  G4102: /\b(?:faith|faithful|believe|believes|believed|believeth)\b/gi,
  G4151: /\bspirit\b/gi,
  G4561: /\b(?:flesh|fleshly|carnal)\b/gi,
  G26: /\b(?:love|loved|loveth)\b/gi,
  G1343: /\b(?:righteous|righteousness|justified|justifies)\b/gi,
  G2631: /\bcondemnation\b/gi,
  G3056: /\bword\b/gi,
  G5206: /\b(?:adoption|sonship)\b/gi,
  G5: /\babba\b/gi,
  G5457: /\blight\b/gi,
  G2222: /\b(?:life|living)\b/gi,
  G3306: /\b(?:abide|abides|abideth|abiding|remain|remains|remained|remaining|dwell|dwells|dwelleth)\b/gi,
  G2909: /\b(?:better|superior|greater)\b/gi,
  G1242: /\b(?:covenant|covenants|testament)\b/gi,
  H2617: /\b(?:loving devotion|lovingkindness|mercy|steadfast love|unfailing love)\b/gi,
  H2620: /\b(?:take refuge|takes refuge|took refuge|refuge|trust|trusteth)\b/gi,
  H4268: /\b(?:refuge|shelter)\b/gi,
  H530: /\b(?:faithfulness|faithful|truth)\b/gi,
  H1285: /\b(?:covenant|covenants)\b/gi,
  H2233: /\b(?:offspring|seed|descendants)\b/gi,
  H1288: /\b(?:bless|blessed|blesses|blessing|blessings)\b/gi,
  H5650: /\b(?:servant|servants)\b/gi,
  H5162: /\b(?:comfort|comforted|comforts|comforting|console)\b/gi,
  H3444: /\b(?:salvation|deliverance)\b/gi,
  H8668: /\b(?:salvation|deliverance|victory)\b/gi,
  H7307: /\bspirit\b/gi,
  H5771: /\b(?:iniquity|iniquities)\b/gi,
  H7965: /\bpeace\b/gi,
};

export function isUnverifiedAi(b: Blame): boolean {
  return (b.actorKind === "ai" || b.status === "proposed") && !b.verifiedBy;
}

export function buildScopeSelectOptions(
  loadedChapters: readonly string[],
  extraValues: readonly string[] = [],
): Array<{ value: string; label: string }> {
  const scopes = new Set<string>(["OT", "NT", "*", ...QUERY_SCOPE_VALUES]);
  for (const ch of loadedChapters) scopes.add(ch.split(".")[0]);
  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const v of scopes) {
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ value: v, label: v === "*" ? "* (any)" : v });
  }
  for (const cur of extraValues) {
    if (!cur) continue;
    const key = cur.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      options.unshift({ value: cur, label: cur === "*" ? "* (any)" : cur });
    }
  }
  return options;
}

export function parseArrowClause(
  clause: string,
  loadedChapters: readonly string[],
): ArrowClauseSpec | null {
  const trimmed = clause.trim();
  const leadM = /^(<->|->|--)\s*(\*|[A-Za-z0-9.:-]+)$/.exec(trimmed);
  if (leadM) {
    const arrow = leadM[1] as "->" | "<->" | "--";
    const rhs = leadM[2];
    const options = buildScopeSelectOptions(loadedChapters, [rhs]);
    const rhsMatched = options.find((o) => o.value.toLowerCase() === rhs.toLowerCase())?.value ?? rhs;
    return { lhs: "*", arrow, rhs: rhsMatched, leadingOnly: true, options };
  }
  const m = /^(\*|[A-Za-z0-9.:-]+)\s*(<->|->|--)\s*(\*|[A-Za-z0-9.:-]+)$/.exec(trimmed);
  if (!m) return null;
  const lhs = m[1];
  const arrow = m[2] as "->" | "<->" | "--";
  const rhs = m[3];
  const options = buildScopeSelectOptions(loadedChapters, [lhs, rhs]);
  const lhsMatched = options.find((o) => o.value.toLowerCase() === lhs.toLowerCase())?.value ?? lhs;
  const rhsMatched = options.find((o) => o.value.toLowerCase() === rhs.toLowerCase())?.value ?? rhs;
  return { lhs: lhsMatched, arrow, rhs: rhsMatched, leadingOnly: false, options };
}

export function parseEnumClause(
  clause: string,
  ctx: {
    readonly doc: ParsedDocument;
    readonly allTags: readonly { readonly tag: string; readonly count: number }[];
    readonly allPlans: readonly string[];
    readonly activeActor: string;
    readonly provider: Pick<StudyProvider, "loadedChapters" | "strongsLexicon" | "lookupStrongs">;
  },
): EnumClauseSpec | null {
  const trimmed = clause.trim();
  // Canonical `has` prefix predicates (`has note`, `has no read`, `not has read`) + legacy `has =`/`!=`
  const hasM = /^(not\s+has|has(?:\s+no|\s*=|\s*!=)?)\s+([a-z]+)$/i.exec(trimmed);
  if (hasM) {
    const lead = hasM[1].replace(/\s+/g, " ").toLowerCase();
    const value = hasM[2].trim();
    const prefixLabel =
      lead === "not has" ? "not has" : lead === "has no" || lead === "has !=" ? "has no" : "has";
    const op = prefixLabel === "has no" ? "no" : "";
    const options: Array<{ value: string; label: string }> = QUERY_HAS_VALUES.map((v) => ({
      value: v,
      label: v,
    }));
    const matched = options.find((o) => o.value.toLowerCase() === value.toLowerCase());
    if (!matched) options.unshift({ value, label: value });
    return {
      field: "has",
      op,
      prefixLabel,
      value: matched ? matched.value : value,
      options,
      customLabel: null,
    };
  }

  const m = /^([a-z_]+)\s+(=|!=|in)\s+(.+)$/i.exec(trimmed);
  if (!m) return null;
  const field = m[1].toLowerCase();
  const op = m[2].toLowerCase();
  const value = m[3].trim();
  const outsideQuotes = value.replace(/"(?:[^"\\]|\\.)*"/g, "");
  if (!value || /\s+(?:and|or)\s+/i.test(outsideQuotes) || outsideQuotes.includes("(") || outsideQuotes.includes(")")) {
    return null;
  }

  let rawOptions: Array<{ value: string; label: string }> | null = null;
  let customLabel: string | null = null;

  if (field === "style" && op !== "in") {
    rawOptions = MARK_STYLES.map((s) => ({ value: s, label: s }));
  } else if (field === "trusted" && op !== "in") {
    rawOptions = [
      { value: "true", label: "true" },
      { value: "false", label: "false" },
    ];
  } else if (field === "rel" && op !== "in") {
    rawOptions = XREF_RELS.map((r) => ({ value: r, label: r }));
    customLabel = "+ New relation…";
  } else if (field === "tag" && op !== "in") {
    rawOptions = ctx.allTags.map((t) => ({ value: t.tag, label: t.tag }));
    customLabel = "+ New tag…";
  } else if (field === "by" && op !== "in") {
    const actors = new Set<string>([ctx.activeActor, "ai:*", "source:tsk"]);
    for (const a of ctx.doc.artifacts) actors.add(a.blame.by);
    rawOptions = Array.from(actors).map((v) => ({
      value: v.includes("*") ? v : formatActor(v),
      label: formatActorDisplay(v),
    }));
    customLabel = "+ Custom author…";
  } else if (field === "via" && op !== "in") {
    const mediators = new Set<string>(["tool:convert", "tool:capture", "ai:*", "none"]);
    for (const a of ctx.doc.artifacts) {
      if (a.blame.via) mediators.add(a.blame.via);
    }
    rawOptions = Array.from(mediators).map((v) => ({
      value: v === "none" || v.includes("*") ? v : formatActor(v),
      label: v === "none" ? "direct (none)" : formatActorDisplay(v),
    }));
    customLabel = "+ Custom mediator…";
  } else if (field === "verified" && op !== "in") {
    const verifiers = new Set<string>(["none", ctx.activeActor, "human:*"]);
    for (const a of ctx.doc.artifacts) {
      if (a.blame.verifiedBy) verifiers.add(a.blame.verifiedBy);
    }
    rawOptions = Array.from(verifiers).map((v) => ({
      value: v === "none" || v.includes("*") ? v : formatActor(v),
      label: v === "none" ? "unverified" : formatActorDisplay(v),
    }));
    customLabel = "+ Custom verifier…";
  } else if (field === "plan" && op !== "in") {
    const plans = new Set<string>(["Church 2026", ...ctx.allPlans]);
    rawOptions = Array.from(plans).map((p) => {
      const quoted = p.startsWith('"') && p.endsWith('"') ? p : `"${p}"`;
      return { value: quoted, label: p.replace(/^"|"$/g, "") };
    });
    customLabel = "+ New plan…";
  } else if ((field === "ref" || field === "from" || field === "to") && op === "in") {
    const scopes = new Set<string>(QUERY_SCOPE_VALUES);
    for (const ch of ctx.provider.loadedChapters) scopes.add(ch.split(".")[0]);
    rawOptions = Array.from(scopes).map((v) => ({ value: v, label: v }));
    customLabel = "+ Custom scope…";
  } else if (field === "strongs" && op !== "in") {
    rawOptions = ctx.provider.strongsLexicon.slice(0, 60).map((s) => ({
      value: s.code,
      label: `${s.code} · ${s.translit}`,
    }));
    const activeEntry = ctx.provider.lookupStrongs(value.toUpperCase());
    if (activeEntry && !rawOptions.some((o) => o.value.toUpperCase() === activeEntry.code)) {
      rawOptions.unshift({
        value: activeEntry.code,
        label: `${activeEntry.code} · ${activeEntry.translit}`,
      });
    }
    customLabel = "+ Custom Strong's…";
  }

  if (!rawOptions) return null;

  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const opt of rawOptions) {
    const key = opt.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(opt);
  }
  const currentKey = value.toLowerCase();
  const matched = options.find((o) => o.value.toLowerCase() === currentKey);
  if (!matched) {
    const cleanLabel =
      field === "by" || field === "verified"
        ? value === "none"
          ? "unverified"
          : formatActorDisplay(value)
        : value.replace(/^"|"$/g, "");
    options.unshift({ value, label: cleanLabel });
  }
  return {
    field,
    op,
    prefixLabel: `${field} ${op}`,
    value: matched ? matched.value : value,
    options,
    customLabel,
  };
}

export function replaceClauseInQuery(
  rawQuery: string,
  oldClause: string,
  replacement: string,
): { readonly next: string; readonly insertStart: number } {
  const exactIdx = rawQuery.indexOf(oldClause);
  const idx = exactIdx !== -1 ? exactIdx : rawQuery.toLowerCase().indexOf(oldClause.toLowerCase());
  if (idx === -1) {
    return { next: rawQuery, insertStart: rawQuery.length };
  }
  return {
    next: rawQuery.slice(0, idx) + replacement + rawQuery.slice(idx + oldClause.length),
    insertStart: idx,
  };
}

export function translitToTag(translit: string): string {
  const slug = translit
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return slug ? `#${slug}` : "";
}

export interface StrongsRootLink {
  readonly code: string;
  readonly lemma: string;
  readonly translit: string;
  readonly gloss: string;
}

function extractStrongsRootLinks(
  code: string,
  derivation: string | undefined,
  provider: Pick<StudyProvider, "lookupStrongs">,
  limit = 3,
): readonly StrongsRootLink[] {
  if (!derivation) return [];
  const selfCode = code.toUpperCase();
  const seen = new Set<string>([selfCode]);
  const out: StrongsRootLink[] = [];
  for (const m of derivation.matchAll(/\b([GH])0*(\d+)\b/gi)) {
    const refCode = `${m[1].toUpperCase()}${Number(m[2])}`;
    if (seen.has(refCode)) continue;
    seen.add(refCode);
    const hit = provider.lookupStrongs(refCode);
    if (!hit) continue;
    out.push({
      code: hit.code,
      lemma: hit.lemma,
      translit: hit.translit,
      gloss: cleanStrongsGloss(hit.gloss, hit.translit).split(",")[0]?.trim() || hit.translit,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function describeQuickRule(
  draft: QuickRuleDraftInput,
  selCanonical: string,
  translation: Translation,
  provider: Pick<StudyProvider, "verses" | "lookupStrongs">,
): {
  readonly name: string;
  readonly where: string;
  readonly tags: readonly string[];
  readonly matchCount: number;
  readonly bookCode: string | null;
  readonly bookLabel: string | null;
  readonly chapterRef: string | null;
  readonly chapterLabel: string | null;
  readonly labelText: string;
  readonly glossText: string | null;
  readonly definitionText: string | null;
  readonly derivationText: string | null;
  readonly rootLinks: readonly StrongsRootLink[];
} | null {
  const parsed = parseRef(selCanonical);
  const bookCode = parsed?.book ?? null;
  const bookLabel = bookCode ? BOOK_BY_CODE.get(bookCode)?.name ?? bookCode : null;
  const chapterRef = parsed && parsed.chapter !== null ? `${parsed.book}.${parsed.chapter}` : null;
  const chapterLabel = chapterRef ? humanRefLabel(chapterRef) : null;

  const scopeClause =
    draft.scope === "chapter" && chapterRef
      ? `ref in ${chapterRef}`
      : draft.scope === "book" && bookCode
        ? `ref in ${bookCode}`
        : "";
  const scopeSuffix =
    draft.scope === "chapter" && chapterLabel
      ? ` in ${chapterLabel}`
      : draft.scope === "book" && bookLabel
        ? ` in ${bookLabel}`
        : "";

  const matchesScope = (v: VerseEntry): boolean => {
    if (draft.scope === "chapter" && parsed && parsed.chapter !== null) {
      return v.book === parsed.book && v.chapter === parsed.chapter;
    }
    if (draft.scope === "book" && bookCode) {
      return v.book === bookCode;
    }
    return true;
  };

  if (draft.mode === "strongs" && draft.strongsCode) {
    const code = draft.strongsCode.toUpperCase();
    const entry = provider.lookupStrongs(code);
    const cleanedGloss = entry ? cleanStrongsGloss(entry.gloss, entry.translit) : "";
    const primaryGloss = cleanedGloss ? cleanedGloss.split(",")[0]?.trim() ?? cleanedGloss : code;
    const capGloss = primaryGloss.charAt(0).toUpperCase() + primaryGloss.slice(1);
    const coreClause = `strongs = ${code}`;
    const where = scopeClause ? `${scopeClause} and ${coreClause}` : coreClause;
    const tag = entry ? translitToTag(entry.translit) : "";
    const matchCount = provider.verses.filter(
      (v) => matchesScope(v) && v.strongs.includes(code),
    ).length;
    return {
      name: `${capGloss} (${code})${scopeSuffix}`,
      where,
      tags: tag ? [tag] : [],
      matchCount,
      bookCode,
      bookLabel,
      chapterRef,
      chapterLabel,
      labelText: entry ? `${code} ${entry.lemma} (${entry.translit})` : code,
      glossText: cleanedGloss || entry?.gloss || null,
      definitionText: entry?.definition ?? null,
      derivationText: entry?.derivation ?? null,
      rootLinks: extractStrongsRootLinks(code, entry?.derivation, provider),
    };
  }

  if (draft.phrase) {
    const clean = draft.phrase.trim().replace(/"/g, "'");
    if (!clean) return null;
    const coreClause = `text contains "${clean}"`;
    const where = scopeClause ? `${scopeClause} and ${coreClause}` : coreClause;
    const needle = clean.toLowerCase();
    const matchCount = provider.verses.filter(
      (v) => matchesScope(v) && (v.text[translation] ?? "").toLowerCase().includes(needle),
    ).length;
    return {
      name: `"${clean}"${scopeSuffix}`,
      where,
      tags: [],
      matchCount,
      bookCode,
      bookLabel,
      chapterRef,
      chapterLabel,
      labelText: `“${clean}”`,
      glossText: null,
      definitionText: null,
      derivationText: null,
      rootLinks: [],
    };
  }

  return null;
}

export function extractPositiveHasKinds(query: string): readonly string[] {
  const out: string[] = [];
  const re =
    /(?:^|\b(?:where|and|or)\s+|\(\s*)(not\s+)?has\s+(?:(no|!=|not\s+in)\s+|(?:=|in)\s+)?(?:\(([^)]+)\)|([a-z]+))/gi;
  for (const m of query.matchAll(re)) {
    if (m[1] || m[2]) continue; // skip negated `not has`, `has no`, `has !=`, `has not in`
    const vals = m[3] ? m[3].split(",").map((s) => s.trim().toLowerCase()) : [m[4].toLowerCase()];
    for (const v of vals) {
      if (v && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

export function buildVerseContextHint(
  verseRef: string,
  hasKinds: readonly string[],
  artifacts: readonly Artifact[],
  chains: readonly ChainDef[],
): { readonly label: string; readonly text: string; readonly isAi?: boolean } | undefined {
  if (hasKinds.length === 0) return undefined;
  const overlaps = (a: string, b: string) => refInScope(a, b) || refInScope(b, a);
  for (const want of hasKinds) {
    if (want === "note") {
      const n = artifacts.find((a) => a.kind === "note" && overlaps(verseRef, a.ref));
      if (n && n.kind === "note") {
        const firstLine = n.text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? n.text.trim();
        const isAi = isUnverifiedAi(n.blame);
        return { label: isAi ? "proposed note" : "note", text: firstLine, isAi };
      }
    } else if (want === "question") {
      const qNotes = artifacts.filter((a): a is Extract<Artifact, { kind: "note" }> => a.kind === "note" && overlaps(verseRef, a.ref));
      for (const n of qNotes) {
        const qLine = n.text
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^-\s+/, ""))
          .find((l) => (l.includes("?") || l.includes("？")) && !l.includes("://") && !l.includes("(?)") && !l.includes("[?]"));
        if (qLine) {
          const isAi = isUnverifiedAi(n.blame);
          return { label: isAi ? "proposed question" : "question", text: qLine, isAi };
        }
      }
    } else if (want === "mark" || want === "highlight") {
      const mk = artifacts.find((a) => a.kind === "mark" && overlaps(verseRef, a.ref));
      if (mk && mk.kind === "mark") {
        const isAi = isUnverifiedAi(mk.blame);
        return {
          label: isAi ? "proposed mark" : "mark",
          text: mk.quote ? `${mk.style} · "${mk.quote}"` : mk.style,
          isAi,
        };
      }
    } else if (want === "xref") {
      const xr = artifacts.find(
        (a) =>
          a.kind === "xref" &&
          (overlaps(verseRef, a.from) || (a.bidirectional && overlaps(verseRef, a.to))),
      );
      if (xr && xr.kind === "xref") {
        const isAi = isUnverifiedAi(xr.blame);
        const targetRef = overlaps(verseRef, xr.from) ? xr.to : xr.from;
        return {
          label: isAi ? "proposed xref" : "xref",
          text: `${xr.bidirectional ? "↔" : "→"} ${humanRefLabel(targetRef)} · ${xr.rel}`,
          isAi,
        };
      }
    } else if (want === "read") {
      const reads = artifacts.filter((a) => a.kind === "read" && overlaps(verseRef, a.ref));
      const latest = reads.sort((a, b) =>
        (b.kind === "read" ? b.date : "").localeCompare(a.kind === "read" ? a.date : ""),
      )[0];
      if (latest && latest.kind === "read") {
        return {
          label: "read",
          text: latest.plan ? `${latest.date} · ${latest.plan}` : latest.date,
        };
      }
    } else if (want === "ai" || want === "unverified") {
      const a = artifacts.find((art) => {
        const touches =
          art.kind === "xref"
            ? overlaps(verseRef, art.from) || (art.bidirectional && overlaps(verseRef, art.to))
            : overlaps(verseRef, art.ref);
        if (!touches || art.blame.actorKind !== "ai") return false;
        return want === "unverified" ? !art.blame.verifiedBy : true;
      });
      if (a) {
        const isAi = isUnverifiedAi(a.blame);
        const summary =
          a.kind === "note"
            ? a.text.split(/\r?\n/)[0]?.trim() ?? a.text
            : a.kind === "xref"
              ? `${a.bidirectional ? "↔" : "→"} ${humanRefLabel(overlaps(verseRef, a.from) ? a.to : a.from)} (${a.rel})`
              : a.kind === "mark"
                ? a.quote
                  ? `${a.style} · "${a.quote}"`
                  : a.style
                : a.date;
        return { label: isAi ? `proposed ${a.kind}` : a.kind, text: summary, isAi };
      }
    } else if (want === "chain") {
      const ch = chains.find((c) => c.refs.some((r) => overlaps(verseRef, r)));
      if (ch) return { label: "chain", text: ch.name };
    }
  }
  return undefined;
}

export function cleanStrongsGloss(gloss: string, fallback = ""): string {
  const parts = gloss
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !/^v{2,}$/i.test(p));
  return parts.length > 0 ? parts.join(", ") : fallback;
}

export function makeKwicSnippet(text: string, spec: OmniHighlightSpec | null, maxChars = 116): string {
  if (!spec || text.length <= maxChars) return text;
  const lower = text.toLowerCase();
  let matchIdx = -1;
  for (const p of spec.phrases) {
    const idx = lower.indexOf(p.toLowerCase());
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) matchIdx = idx;
  }
  if (matchIdx === -1) {
    for (const t of spec.terms) {
      const idx = lower.indexOf(t.toLowerCase());
      if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) matchIdx = idx;
    }
  }
  if (matchIdx === -1 || matchIdx <= 42) return text;
  let start = Math.max(0, matchIdx - 34);
  if (start > 0) {
    const nextSpace = text.indexOf(" ", start);
    if (nextSpace !== -1 && nextSpace < matchIdx - 4) start = nextSpace + 1;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start)}`;
}
