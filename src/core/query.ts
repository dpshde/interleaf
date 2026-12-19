import {
  BOOK_BY_CODE,
  parseRef,
  refInScope,
  type StrongsEntry,
  type Translation,
  type VerseEntry,
} from "./bible";
import type {
  Blame,
  MarkArtifact,
  MarkStyle,
  ParsedDocument,
  XrefRel,
} from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import {
  callWasm,
  ensureWasmCorpusSynced,
  isWasmReady,
  isWasmSearchPackLoaded,
  searchScriptureWasm,
} from "./wasm-bridge";
import {
  isSearchWorkerActive,
  isSearchWorkerReady,
  querySearchWorker,
} from "./search-client";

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

export interface QueryResultItem {
  readonly kind: "verse" | "chapter" | "mark" | "xref" | "note" | "read" | "chain";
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
  readonly orderBy: QueryOrderBy | null;
  readonly limit: number | null;
  readonly totalBeforeLimit?: number;
  readonly items: readonly QueryResultItem[];
}

export function validateWhereExpression(expr: string): { ok: true } | { ok: false; error: string } {
  const err = callWasm("wasm_validate_where", expr);
  return err ? { ok: false, error: err } : { ok: true };
}

export function compareCanonicalRef(a: string, b: string): number {
  return Number(callWasm("wasm_compare_canonical_ref", JSON.stringify({ a, b }))) || 0;
}

// ---------------------------------------------------------------------------
// Rule Evaluation, Tag Rules, and Structured Queries (Single-Source Rust/WASM)
// ---------------------------------------------------------------------------

interface RuleEvalCacheEntry {
  readonly key: string;
  readonly marks: readonly MarkArtifact[];
}

const ruleEvalCache = new WeakMap<ParsedDocument, RuleEvalCacheEntry>();

export function evaluateRules(
  doc: ParsedDocument,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
): readonly MarkArtifact[] {
  if (doc.rules.length === 0 || provider.verses.length === 0) return [];
  const sig = ensureWasmCorpusSynced(provider.verses);
  const key = `${activeTranslation}\0${sig}`;
  const cached = ruleEvalCache.get(doc);
  if (cached && cached.key === key) return cached.marks;

  const json = callWasm("wasm_evaluate_rules", JSON.stringify({ doc, activeTranslation }));
  const marks = json ? (JSON.parse(json) as MarkArtifact[]) : [];
  ruleEvalCache.set(doc, { key, marks });
  return marks;
}

const tagRuleCache = new WeakMap<ParsedDocument, { readonly key: string; readonly doc: ParsedDocument }>();

export function applyTagRules(
  doc: ParsedDocument,
  activeTranslation: Translation = "BSB",
  provider: StudyProvider = emptyStudyProvider,
): ParsedDocument {
  if (!doc.rules.some((r) => r.applyTags.length > 0)) return doc;
  const sig = ensureWasmCorpusSynced(provider.verses);
  const key = `${activeTranslation}\0${sig}`;
  const cached = tagRuleCache.get(doc);
  if (cached && cached.key === key) return cached.doc;

  const json = callWasm("wasm_apply_tag_rules", JSON.stringify({ doc, activeTranslation }));
  const tagged = json ? (JSON.parse(json) as ParsedDocument) : doc;
  tagRuleCache.set(doc, { key, doc: tagged });
  return tagged;
}

export function liftTargetlessQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lifted = callWasm("wasm_lift_query", trimmed);
  return lifted ? lifted : null;
}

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

  ensureWasmCorpusSynced(provider.verses);
  const json = callWasm(
    "wasm_evaluate_query",
    JSON.stringify({
      query: q,
      doc,
      activeTranslation,
      includeComputedRules: computedMarks.length > 0,
    }),
  );
  if (!json) {
    return {
      ok: false,
      error: "Query evaluation failed.",
      target: "unknown",
      groupBy: null,
      orderBy: null,
      limit: null,
      items: [],
    };
  }
  return JSON.parse(json) as QueryResult;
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
  if (!trimmed) return { isStructured: false, target: "verses", clauses: [], groupBy: null };
  const json = callWasm("wasm_parse_query_parts", trimmed);
  if (json) {
    const parsed = JSON.parse(json) as {
      ok: boolean;
      isStructured: boolean;
      target: string;
      whereExpr: string;
      clauses: string[];
      groupBy: string | null;
      orderBy: QueryOrderBy | null;
      limit: number | null;
    };
    if (parsed.ok) {
      return {
        isStructured: true,
        target: parsed.target,
        clauses: parsed.clauses,
        groupBy: parsed.groupBy,
        orderBy: parsed.orderBy,
        limit: parsed.limit,
      };
    }
  }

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
    clauses: whereStr ? [whereStr] : [],
    groupBy: loose[3]?.toLowerCase() ?? null,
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
  const clauses = [...parts.clauses];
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

export function extractQueryWhereExpr(rawQuery: string): string | null {
  const trimmed = rawQuery.trim();
  const json = callWasm("wasm_parse_query_parts", trimmed);
  if (json) {
    const parsed = JSON.parse(json) as { ok: boolean; whereExpr: string };
    if (parsed.ok) return parsed.whereExpr || null;
  }
  const m =
    /^(?:artifacts|marks|xrefs|notes|reads|verses|chapters|chains)\s+where\s+([\s\S]+?)(?:\s+(?:group\s+by|order\s+by|limit)\b[\s\S]*)?$/i.exec(
      trimmed,
    );
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Client-Side Omnibox UI Helpers (Plain-Text Substring Search & Strong's Lexicon)
// ---------------------------------------------------------------------------

interface VerseSearchIndex {
  readonly count: number;
  byStrongs: Map<string, VerseEntry[]> | null;
  lowerBsb: string[] | null;
  lowerBsbFirst: string;
  lowerBsbLast: string;
  lowerKjv: string[] | null;
  lowerKjvFirst: string;
  lowerKjvLast: string;
  lastPlainTr: Translation | null;
  lastPlainQuery: string;
  lastPlainIndices: number[] | null;
}

const verseSearchIndexCache = new WeakMap<readonly VerseEntry[], VerseSearchIndex>();

function getVerseSearchIndex(provider: StudyProvider): VerseSearchIndex {
  const verses = provider.verses;
  const cached = verseSearchIndexCache.get(verses);
  if (cached && cached.count === verses.length) return cached;

  const idx: VerseSearchIndex = {
    count: verses.length,
    byStrongs: null,
    lowerBsb: null,
    lowerBsbFirst: "",
    lowerBsbLast: "",
    lowerKjv: null,
    lowerKjvFirst: "",
    lowerKjvLast: "",
    lastPlainTr: null,
    lastPlainQuery: "",
    lastPlainIndices: null,
  };
  verseSearchIndexCache.set(verses, idx);
  return idx;
}

function getStrongsVerseMap(provider: StudyProvider): Map<string, VerseEntry[]> {
  const idx = getVerseSearchIndex(provider);
  if (idx.byStrongs) return idx.byStrongs;
  const verses = provider.verses;
  const byStrongs = new Map<string, VerseEntry[]>();
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    const codes = v.strongs;
    for (let s = 0; s < codes.length; s++) {
      const code = codes[s].toUpperCase();
      let bucket = byStrongs.get(code);
      if (!bucket) {
        bucket = [v];
        byStrongs.set(code, bucket);
      } else {
        bucket.push(v);
      }
    }
  }
  idx.byStrongs = byStrongs;
  return byStrongs;
}

function getLowerVerseTexts(provider: StudyProvider, tr: Translation): readonly string[] {
  const verses = provider.verses;
  const idx = getVerseSearchIndex(provider);
  const first = verses.length > 0 ? (verses[0].text[tr] ?? "") : "";
  const last = verses.length > 0 ? (verses[verses.length - 1].text[tr] ?? "") : "";

  if (tr === "BSB") {
    if (idx.lowerBsb && idx.lowerBsbFirst === first && idx.lowerBsbLast === last) return idx.lowerBsb;
    const arr = new Array<string>(verses.length);
    for (let i = 0; i < verses.length; i++) arr[i] = (verses[i].text.BSB ?? "").toLowerCase();
    idx.lowerBsb = arr;
    idx.lowerBsbFirst = first;
    idx.lowerBsbLast = last;
    idx.lastPlainIndices = null;
    return arr;
  }

  if (idx.lowerKjv && idx.lowerKjvFirst === first && idx.lowerKjvLast === last) return idx.lowerKjv;
  const arr = new Array<string>(verses.length);
  for (let i = 0; i < verses.length; i++) arr[i] = (verses[i].text.KJV ?? "").toLowerCase();
  idx.lowerKjv = arr;
  idx.lowerKjvFirst = first;
  idx.lowerKjvLast = last;
  idx.lastPlainIndices = null;
  return arr;
}

export function countStrongsVerses(
  code: string,
  scopeRef: string | null,
  provider: StudyProvider = emptyStudyProvider,
): number {
  const bucket = getStrongsVerseMap(provider).get(code.toUpperCase());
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

export interface DeterministicVerseSearchResult {
  readonly totalCount: number;
  readonly items: readonly QueryResultItem[];
  readonly packLoaded: boolean;
  readonly exactLiteral: boolean;
  readonly snapped: readonly string[];
}

/**
 * Default Omnibox free-text Scripture search powered by single-source Rust `interleaf-core`
 * `v6-Det` (`SearchPackV3`, 0-ML).
 *
 * Separation by condition:
 *   - Quoted queries (`"..."`) or single-character inputs run strict literal substring search
 *     (`searchVersesPlainText`) so exact concordance matching & counts stay 100% verbatim.
 *   - Unquoted multi-character queries run `v6-Det` ranked deterministic search over the full
 *     corpus (falling back cleanly to literal substring search if WASM is not yet hydrated or
 *     if a raw punctuation substring returns 0 lexical hits).
 */
export function searchVersesDeterministic(
  rawQuery: string,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  maxItems = 24,
): DeterministicVerseSearchResult {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { totalCount: 0, items: [], packLoaded: false, exactLiteral: false, snapped: [] };
  }

  const isQuoted =
    trimmed.length >= 3 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")));
  if (isQuoted || trimmed.length < 2) {
    const needle = isQuoted ? trimmed.slice(1, -1).trim() : trimmed;
    const plain = searchVersesPlainText(needle, activeTranslation, provider, maxItems);
    return {
      totalCount: plain.totalCount,
      items: plain.items,
      packLoaded: isSearchWorkerReady() || isWasmSearchPackLoaded(),
      exactLiteral: true,
      snapped: [],
    };
  }

  const inBrowser = typeof window !== "undefined" && typeof document !== "undefined";
  if (inBrowser && isSearchWorkerActive()) {
    const workerRes = querySearchWorker(trimmed, activeTranslation, maxItems);
    if (workerRes && workerRes.ok && workerRes.results.length > 0) {
      const items: QueryResultItem[] = workerRes.results.map((hit) => {
        const v = provider.getVerse(hit.ref);
        return {
          kind: "verse",
          id: `v:${hit.ref}`,
          ref: hit.ref,
          title: hit.ref,
          snippet: hit.text || v?.text[activeTranslation] || "",
          strongs: v?.strongs,
          groupKey: "All",
        };
      });
      return {
        totalCount: items.length,
        items,
        packLoaded: workerRes.packLoaded,
        exactLiteral: false,
        snapped: workerRes.snapped,
      };
    }
    const plain = searchVersesPlainText(trimmed, activeTranslation, provider, maxItems);
    return {
      totalCount: plain.totalCount,
      items: plain.items,
      packLoaded: workerRes?.packLoaded ?? isSearchWorkerReady(),
      exactLiteral: true,
      snapped: workerRes?.snapped ?? [],
    };
  }

  if (provider.verses.length === 0 || (inBrowser && !isWasmReady())) {
    const plain = searchVersesPlainText(trimmed, activeTranslation, provider, maxItems);
    return {
      totalCount: plain.totalCount,
      items: plain.items,
      packLoaded: false,
      exactLiteral: true,
      snapped: [],
    };
  }

  ensureWasmCorpusSynced(provider.verses);
  const res = searchScriptureWasm(trimmed, activeTranslation, maxItems);
  if (res.ok && res.results.length > 0) {
    const items: QueryResultItem[] = res.results.map((hit) => {
      const v = provider.getVerse(hit.ref);
      return {
        kind: "verse",
        id: `v:${hit.ref}`,
        ref: hit.ref,
        title: hit.ref,
        snippet: hit.text || v?.text[activeTranslation] || "",
        strongs: v?.strongs,
        groupKey: "All",
      };
    });
    return {
      totalCount: items.length,
      items,
      packLoaded: res.packLoaded,
      exactLiteral: false,
      snapped: res.snapped,
    };
  }

  const plain = searchVersesPlainText(trimmed, activeTranslation, provider, maxItems);
  return {
    totalCount: plain.totalCount,
    items: plain.items,
    packLoaded: res.packLoaded,
    exactLiteral: true,
    snapped: res.snapped,
  };
}

export function warmStrongsLexiconIndex(provider: StudyProvider = emptyStudyProvider): void {
  getIndexedStrongsLexicon(provider);
}

export function warmPlainTextIndex(
  provider: StudyProvider = emptyStudyProvider,
  activeTranslation: Translation = "BSB",
): void {
  getLowerVerseTexts(provider, activeTranslation);
}

export function warmSearchIndexes(
  provider: StudyProvider = emptyStudyProvider,
  activeTranslation: Translation = "BSB",
): void {
  getLowerVerseTexts(provider, activeTranslation);
  getIndexedStrongsLexicon(provider);
  if (!isSearchWorkerActive()) {
    ensureWasmCorpusSynced(provider.verses);
    if (isWasmSearchPackLoaded() && provider.verses.length >= 30_000) {
      searchScriptureWasm("hope", activeTranslation, 1);
    }
  }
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

function hasNonAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 127) return true;
  }
  return false;
}

function splitAsciiWords(s: string): string[] {
  const words: string[] = [];
  let start = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const isAlnum = (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
    if (isAlnum) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      words.push(s.slice(start, i));
      start = -1;
    }
  }
  if (start !== -1) words.push(s.slice(start));
  return words;
}

interface IndexedStrongsEntry {
  readonly entry: StrongsEntry;
  readonly order: number;
  readonly code: string;
  readonly translit: string;
  lemma: string;
  readonly gloss: string;
  readonly glossWords: readonly string[];
}

interface StrongsLexiconIndex {
  readonly len: number;
  readonly items: readonly IndexedStrongsEntry[];
  readonly byPrefix2: Map<string, IndexedStrongsEntry[]>;
  lemmasFolded: boolean;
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
    const gloss = foldDiacritics(entry.gloss);
    const glossWords = splitAsciiWords(gloss);
    const indexedItem: IndexedStrongsEntry = {
      entry,
      order,
      code,
      translit,
      lemma: "",
      gloss,
      glossWords,
    };
    items[order] = indexedItem;
    addPrefix2(byPrefix2, code, indexedItem);
    addPrefix2(byPrefix2, translit, indexedItem);
    for (let w = 0; w < glossWords.length; w++) {
      addPrefix2(byPrefix2, glossWords[w], indexedItem);
    }
  }
  const idx: StrongsLexiconIndex = { len: lexicon.length, items, byPrefix2, lemmasFolded: false };
  strongsIndexCache.set(lexicon, idx);
  return idx;
}

function ensureStrongsLemmasFolded(index: StrongsLexiconIndex): void {
  if (index.lemmasFolded) return;
  index.lemmasFolded = true;
  const items = index.items;
  const byPrefix2 = index.byPrefix2;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const lemma = foldDiacritics(item.entry.lemma);
    item.lemma = lemma;
    addPrefix2(byPrefix2, lemma, item);
  }
}

function scoreStrongsCandidate(item: IndexedStrongsEntry, q: string, matchLemma: boolean): number {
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
  if (matchLemma && item.lemma.startsWith(q)) return 70;
  if (item.gloss.indexOf(q) !== -1) return 55;
  if (
    item.translit.indexOf(q) !== -1 ||
    item.code.indexOf(q) !== -1 ||
    (matchLemma && item.lemma.indexOf(q) !== -1)
  ) {
    return 45;
  }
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
  const matchLemma = hasNonAscii(q);
  if (matchLemma) ensureStrongsLemmasFolded(index);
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

  if (q.length >= 2) {
    const bucket = index.byPrefix2.get(q.slice(0, 2));
    if (bucket && bucket.length > 0) {
      for (let i = 0; i < bucket.length; i++) {
        const item = bucket[i];
        const score = scoreStrongsCandidate(item, q, matchLemma);
        if (score >= 70) pushTop(item.entry, score, item.order);
      }
      if (top.length >= limit) {
        return top.map((x) => x.entry);
      }
    }
  }

  top.length = 0;
  const items = index.items;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const score = scoreStrongsCandidate(item, q, matchLemma);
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
    const minLen = Math.min(a.length, b.length);
    let prefix = 0;
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
    if (prefix >= 5) return 72;
  }
  return 0;
}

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
  const questionsInM = /^(?:study\s+|my\s+)?questions?\s+in\s+(.+)$/i.exec(s);
  if (questionsInM) {
    const scopeRaw = questionsInM[1].trim();
    const up = scopeRaw.toUpperCase();
    const scope = up === "OT" || up === "NT" || up === "DC" ? up : parseRef(scopeRaw)?.canonical ?? null;
    if (scope) {
      return {
        label: `Study questions in ${scope}`,
        query: `notes where ref in ${scope} and has question`,
      };
    }
  }
  if (/^my\s+questions?$/i.test(s)) {
    return { label: "My study questions", query: `notes where by = ${activeActor} and has question` };
  }
  if (/^(?:study\s+)?questions$/i.test(s)) {
    return { label: "Study questions", query: "notes where has question" };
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
