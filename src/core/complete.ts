import { expandRefToVerses, parseRef, resolveBookCode, type Translation } from "./bible";
import { normalizeInlineInput } from "./guide";
import { todayIsoDate } from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import { searchStrongsLexicon, searchVersesDeterministic } from "./query";
import {
  completeLeaf,
  type IntelliSenseItem,
  type IntelliSenseItemKind,
  type IntelliSenseProviderPayload,
  type IntelliSenseRequestPayload,
  type IntelliSenseResult,
} from "./wasm-bridge";

export type CompletionItem = IntelliSenseItem;
export type CompletionKind = IntelliSenseItemKind;
export type CompletionResult = IntelliSenseResult;

export interface ScriptCompleteContext {
  readonly currentChapter?: string;
  readonly tags?: readonly { readonly tag: string; readonly count: number }[];
  readonly plans?: readonly string[];
  readonly activeActor?: string;
  readonly scope?: "chapter" | "book" | "all";
  readonly todayIso?: string;
  readonly manual?: boolean;
  readonly source?: string;
}

export interface QueryCompleteContext {
  readonly tags?: readonly string[];
  readonly actors?: readonly string[];
  readonly activeActor?: string;
  readonly plans?: readonly string[];
  readonly dates?: readonly string[];
  readonly entities?: readonly string[];
  readonly todayIso?: string;
  readonly manual?: boolean;
  readonly source?: string;
}

export interface InlineCompleteContext {
  readonly tags?: readonly { readonly tag: string; readonly count: number }[];
  readonly chains?: readonly string[];
  readonly plans?: readonly string[];
  readonly activeActor?: string;
  readonly todayIso?: string;
  readonly manual?: boolean;
  readonly source?: string;
}

export type InlineIntent = "note" | "mark" | "xref" | "chain" | "read" | null;

export function detectInlineIntent(input: string): InlineIntent {
  const t = input.trim();
  if (!t || t.startsWith("/")) return null;
  if (/^mark$/i.test(t)) return "mark";
  if (/^(?:xref|->|<->)$/i.test(t)) return "xref";
  if (/^chain$/i.test(t)) return "chain";
  if (/^read$/i.test(t)) return "read";
  const norm = normalizeInlineInput(t);
  return norm ? norm.kind : "note";
}

function defaultTodayIso(): string {
  return todayIsoDate();
}

/**
 * Extracts minimal contextual domain data from `StudyProvider` (TSK xrefs, pericopes,
 * Strong's hits, verse text snippets, entities, plans) for the single-source Rust
 * IntelliSense engine (`wasm_complete_leaf`). Zero `.leaf` grammar logic lives here.
 */
function buildScriptProviderPayload(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider,
  context: ScriptCompleteContext,
  overrideAnchorRef?: string,
): IntelliSenseProviderPayload {
  const before = source.slice(0, cursor);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineText = before.slice(lineStart);

  // Locate active `@REF` block or previous `chain` hop so we only pack relevant xrefs & verse text
  let activeRef: string | null = overrideAnchorRef ?? null;
  let chainPrevRef: string | null = null;
  if (!activeRef) {
    const prevLines = before.slice(0, lineStart).split("\n");
    for (let i = prevLines.length - 1; i >= 0; i--) {
      const t = prevLines[i].trim();
      if (t.startsWith("@")) {
        activeRef = parseRef(t.slice(1).split(/\s+#/)[0])?.canonical ?? null;
        break;
      }
      if (/^rule\s+"/.test(t)) break;
      if (/^chain\s+"/.test(t)) {
        const hopM = /([1-3]?[A-Za-z]+\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?)\s*->\s*[^->]*$/.exec(lineText);
        chainPrevRef = hopM ? parseRef(hopM[1])?.canonical ?? null : null;
        break;
      }
    }
  }

  const verseTexts: Record<string, string> = {};
  const sections: Array<{ ref: string; title: string }> = [];
  const keyVerses: Record<string, string> = {};
  const addedChapters = new Set<string>();

  const addChapterContext = (chap: string | undefined) => {
    if (!chap || addedChapters.has(chap)) return;
    addedChapters.add(chap);
    for (const sec of provider.sectionsForChapter?.(chap) ?? []) {
      sections.push({ ref: sec.ref, title: sec.title });
    }
    const kv = provider.keyVerseForChapter?.(chap);
    if (kv) {
      keyVerses[chap] = kv;
      const v = provider.getVerse(kv);
      if (v) verseTexts[kv] = v.text[activeTranslation];
    }
    // Include loaded verses for this chapter when typing a progressive verse ref
    const bk = chap.split(".")[0];
    const chNum = Number(chap.split(".")[1]);
    if (bk && Number.isFinite(chNum) && chNum >= 1) {
      const maxV = provider.chapterVerseCount(bk, chNum);
      for (let v = 1; v <= maxV; v++) {
        const ref = `${chap}.${v}`;
        const entry = provider.getVerse(ref);
        if (entry) verseTexts[ref] = entry.text[activeTranslation];
      }
    }
  };

  addChapterContext(context.currentChapter);
  // Hydrate pericopes & verse text for every book/chapter ref on the active line (supports multi-ref notes & quote expansion)
  const lineRefRe = /\b([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)[.\s]+(\d+)/g;
  let hydratedChapters = 0;
  for (const m of lineText.matchAll(lineRefRe)) {
    const bk = resolveBookCode(m[1]);
    if (bk) {
      addChapterContext(`${bk}.${Number(m[2])}`);
      hydratedChapters += 1;
      if (hydratedChapters >= 4) break;
    }
  }
  for (const ch of provider.loadedChapters.slice(0, 8)) {
    if (!addedChapters.has(ch)) {
      for (const sec of (provider.sectionsForChapter?.(ch) ?? []).slice(0, 1)) {
        sections.push({ ref: sec.ref, title: sec.title });
      }
    }
  }

  let verseText: string | undefined;
  if (activeRef) {
    const activeVerses = expandRefToVerses(activeRef, provider.chapterVerseCount);
    for (const vr of activeVerses.slice(0, 6)) {
      const entry = provider.getVerse(vr);
      if (entry) {
        const txt = entry.text[activeTranslation];
        if (verseText === undefined) verseText = txt;
        verseTexts[vr] = txt;
      }
    }
  }

  const xrefSourceRef = chainPrevRef ?? activeRef;
  const xrefs =
    xrefSourceRef && provider.suggestXrefs
      ? provider.suggestXrefs(xrefSourceRef).slice(0, 16).map((x) => {
          const firstV = x.ref.split("-")[0];
          const v = provider.getVerse(firstV);
          if (v) verseTexts[firstV] = v.text[activeTranslation];
          return {
            ref: x.ref,
            votes: x.votes,
            source: x.source,
            ...(x.verseHits && x.verseHits > 1 ? { verseHits: x.verseHits } : {}),
          };
        })
      : [];

  // Hydrate first-verse snippets for local `@REF` study blocks in the active `.leaf` doc so
  // personal backlinks & shared-tag candidates participate in Rust lexical reranking & snippets.
  const blockSource = context.source ?? source;
  if (xrefSourceRef && blockSource.includes("@")) {
    let localHydrated = 0;
    const blockRe = /^@([1-3]?[A-Za-z]+\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?)/gm;
    for (const m of blockSource.matchAll(blockRe)) {
      const parsedBlk = parseRef(m[1]);
      if (!parsedBlk || parsedBlk.chapter === null) continue;
      const firstV = parsedBlk.verseStart !== null ? `${parsedBlk.book}.${parsedBlk.chapter}.${parsedBlk.verseStart}` : `${parsedBlk.book}.${parsedBlk.chapter}.1`;
      if (!verseTexts[firstV]) {
        const v = provider.getVerse(firstV);
        if (v) {
          verseTexts[firstV] = v.text[activeTranslation];
          localHydrated += 1;
          if (localHydrated >= 16) break;
        }
      }
    }
  }

  const topics =
    activeRef && provider.suggestTopicsForRef ? [...provider.suggestTopicsForRef(activeRef)] : [];

  // Only search Strong's lexicon when the cursor line mentions `strongs`
  let strongs: Array<{ code: string; lemma: string; translit: string; gloss: string }> = [];
  const strongsM =
    /(?:strongs\s*(?:=|!=)\s*([^\s,)]*)|strongs\s+(?:not\s+)?in\s*\((?:[^)]*,\s*)?([^\s,)]*))$/i.exec(
      lineText,
    );
  if (strongsM) {
    const rawQ = strongsM[1] ?? strongsM[2] ?? "";
    strongs = searchStrongsLexicon(rawQ, provider, 10).map((s) => ({
      code: s.code,
      lemma: s.lemma,
      translit: s.translit,
      gloss: s.gloss,
    }));
  }

  const entities = /entity\s*(?:=|!=)/i.test(lineText)
    ? (provider.entities ?? []).map((e) => ({
        name: e.name,
        kind: e.kind,
        description: e.description,
      }))
    : [];

  const plans = /\bplan\b/i.test(lineText)
    ? Array.from(new Set([...(context.plans ?? []), ...(provider.readingPlans ?? [])]))
    : context.plans ?? [];

  return {
    activeTranslation,
    ...(verseText ? { verseText } : {}),
    verseTexts,
    loadedChapters: provider.loadedChapters,
    sections,
    keyVerses,
    xrefs,
    topics,
    canonicalTopics: provider.canonicalTopics ?? [],
    strongs,
    entities,
    plans,
    tags: context.tags ?? [],
  };
}

function buildQueryProviderPayload(
  query: string,
  cursor: number,
  provider: StudyProvider,
  ctx: QueryCompleteContext,
): IntelliSenseProviderPayload {
  const before = query.slice(0, cursor);
  let strongs: Array<{ code: string; lemma: string; translit: string; gloss: string }> = [];
  const strongsM =
    /(?:strongs\s*(?:=|!=|\s)\s*([^\s,()]*)|strongs\s+(?:not\s+)?in\s*\((?:[^)]*,\s*)?([^\s,)]*))$/i.exec(
      before,
    );
  if (strongsM) {
    const rawQ = strongsM[1] ?? strongsM[2] ?? "";
    strongs = searchStrongsLexicon(rawQ, provider, 10).map((s) => ({
      code: s.code,
      lemma: s.lemma,
      translit: s.translit,
      gloss: s.gloss,
    }));
  }

  const entities = /\bentity\b/i.test(before)
    ? [
        ...(provider.entities ?? []).map((e) => ({
          name: e.name,
          kind: e.kind,
          description: e.description,
        })),
        ...(ctx.entities ?? []).map((name) => ({ name, kind: "entity", description: "biblical entity" })),
      ]
    : [];

  const plans = /\bplan\b/i.test(before)
    ? Array.from(new Set([...(ctx.plans ?? []), ...(provider.readingPlans ?? [])]))
    : ctx.plans ?? [];

  const sections: Array<{ ref: string; title: string }> = [];
  for (const ch of provider.loadedChapters.slice(0, 8)) {
    for (const sec of (provider.sectionsForChapter?.(ch) ?? []).slice(0, 1)) {
      sections.push({ ref: sec.ref, title: sec.title });
    }
  }

  return {
    activeTranslation: "BSB",
    loadedChapters: provider.loadedChapters,
    sections,
    canonicalTopics: provider.canonicalTopics ?? [],
    strongs,
    entities,
    plans,
    tags: (ctx.tags ?? []).map((tag) => ({ tag, count: 0 })),
    actors: ctx.actors ?? [],
    dates: ctx.dates ?? [],
  };
}

function completeWithSearchFallback(
  req: IntelliSenseRequestPayload,
  activeTranslation: Translation,
  provider: StudyProvider,
): CompletionResult {
  const res = completeLeaf(req);
  if (res.items.length > 0 || !res.searchQuery) return res;
  const det = searchVersesDeterministic(res.searchQuery, activeTranslation, provider, 6);
  if (det.items.length === 0) return res;
  return completeLeaf({
    ...req,
    provider: {
      ...req.provider,
      searchHits: det.items.map((item) => ({ ref: item.ref, text: item.snippet })),
    },
  });
}

export function completeScriptRich(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: ScriptCompleteContext = {},
): CompletionResult {
  const providerPayload = buildScriptProviderPayload(source, cursor, activeTranslation, provider, context);
  const fullSource = context.source && context.source !== source ? context.source : undefined;
  return completeWithSearchFallback(
    {
      mode: "script",
      text: source,
      cursor,
      manual: context.manual ?? false,
      scope: context.scope,
      currentChapter: context.currentChapter,
      todayIso: context.todayIso ?? defaultTodayIso(),
      activeActor: context.activeActor ?? "human:reader",
      ...(fullSource ? { source: fullSource } : {}),
      provider: providerPayload,
    },
    activeTranslation,
    provider,
  );
}

export function completeScript(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: ScriptCompleteContext = {},
): readonly CompletionItem[] {
  return completeScriptRich(source, cursor, activeTranslation, provider, context).items;
}

export function completeQueryRich(
  query: string,
  cursor: number,
  provider: StudyProvider = emptyStudyProvider,
  ctx: QueryCompleteContext = {},
): CompletionResult {
  const providerPayload = buildQueryProviderPayload(query, cursor, provider, ctx);
  return completeLeaf({
    mode: "query",
    text: query,
    cursor,
    manual: ctx.manual ?? false,
    todayIso: ctx.todayIso ?? defaultTodayIso(),
    activeActor: ctx.activeActor ?? "human:reader",
    source: ctx.source,
    provider: providerPayload,
  });
}

export function completeQuery(
  query: string,
  cursor: number,
  provider: StudyProvider = emptyStudyProvider,
  ctx: QueryCompleteContext = {},
): readonly CompletionItem[] {
  return completeQueryRich(query, cursor, provider, ctx).items;
}

export function completeInlineVerseRich(
  input: string,
  cursor: number,
  verseRef: string,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: InlineCompleteContext = {},
): CompletionResult {
  const parsedChap = parseRef(verseRef);
  const currentChapter =
    parsedChap && parsedChap.chapter !== null ? `${parsedChap.book}.${parsedChap.chapter}` : undefined;
  const basePayload = buildScriptProviderPayload(
    input,
    cursor,
    activeTranslation,
    provider,
    {
      currentChapter,
      tags: context.tags,
      plans: context.plans,
      activeActor: context.activeActor,
      source: context.source,
    },
    verseRef,
  );
  return completeWithSearchFallback(
    {
      mode: "inline",
      text: input,
      cursor,
      manual: context.manual ?? false,
      verseRef,
      currentChapter,
      todayIso: context.todayIso ?? defaultTodayIso(),
      activeActor: context.activeActor ?? "human:reader",
      source: context.source,
      provider: {
        ...basePayload,
        chains: context.chains ?? [],
      },
    },
    activeTranslation,
    provider,
  );
}

export function completeInlineVerseInput(
  input: string,
  cursor: number,
  verseRef: string,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: InlineCompleteContext = {},
): readonly CompletionItem[] {
  return completeInlineVerseRich(input, cursor, verseRef, activeTranslation, provider, context).items;
}
