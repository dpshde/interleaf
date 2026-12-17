import {
  BOOK_BY_CODE,
  BOOKS,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  resolveBookCode,
  type Translation,
} from "./bible";
import { normalizeInlineInput } from "./guide";
import { MARK_STYLES, XREF_RELS } from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import { searchStrongsLexicon } from "./query";

export interface CompletionItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly kind: "keyword" | "ref" | "style" | "strongs" | "actor" | "field" | "quote";
  readonly replaceStart: number;
  readonly replaceEnd: number;
}

export interface ScriptCompleteContext {
  readonly currentChapter?: string;
  readonly tags?: readonly { readonly tag: string; readonly count: number }[];
  readonly plans?: readonly string[];
  readonly activeActor?: string;
}

function primaryEnglishGloss(gloss: string): string {
  return gloss.split(",")[0]?.trim() || gloss;
}

function truncateText(text: string, maxLen = 54): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > 24 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, "")}…`;
}

function suggestTags(
  rawPrefix: string,
  replaceStart: number,
  cursor: number,
  currentRef: string | null,
  provider: StudyProvider,
  userTags: readonly { readonly tag: string; readonly count: number }[] = [],
  appendSpace = true,
): CompletionItem[] {
  const cleanPrefix = rawPrefix.startsWith("#") ? rawPrefix.toLowerCase() : `#${rawPrefix.toLowerCase()}`;
  const bare = cleanPrefix.slice(1);
  const suffix = appendSpace ? " " : "";
  const seen = new Set<string>();
  const prefixHits: CompletionItem[] = [];
  const containsHits: CompletionItem[] = [];

  const pushTag = (tag: string, detail: string) => {
    const low = tag.toLowerCase();
    if (seen.has(low)) return;
    if (bare && !low.includes(bare)) return;
    seen.add(low);
    const item: CompletionItem = {
      label: tag,
      insertText: `${tag}${suffix}`,
      detail,
      kind: "keyword",
      replaceStart,
      replaceEnd: cursor,
    };
    if (!bare || low.startsWith(cleanPrefix)) prefixHits.push(item);
    else containsHits.push(item);
  };

  // 1. User's existing study tags first (keeps personal taxonomy consistent)
  for (const t of userTags) {
    pushTag(t.tag, t.count > 0 ? `used ${t.count}× in study` : "tag in your study");
  }

  // 2. Passage-specific route.bible topics for the anchored ref
  if (currentRef && provider.suggestTopicsForRef) {
    const refLabel = humanRefLabel(currentRef);
    for (const tag of provider.suggestTopicsForRef(currentRef)) {
      pushTag(tag, `topic for ${refLabel}`);
    }
  }

  // 3. Curated canonical Bible study topics from route.bible
  for (const tag of provider.canonicalTopics ?? []) {
    pushTag(tag, "Bible study topic");
  }

  return [...prefixHits, ...containsHits].slice(0, 8);
}

function suggestEntities(
  rawVal: string,
  replaceStart: number,
  cursor: number,
  provider: StudyProvider,
  extraNames: readonly string[] = [],
  appendSpace = true,
): CompletionItem[] {
  const q = rawVal.replace(/^"/, "").toLowerCase();
  const suffix = appendSpace ? " " : "";
  const seen = new Set<string>();
  const prefixHits: CompletionItem[] = [];
  const containsHits: CompletionItem[] = [];

  const pushEntity = (name: string, detail: string) => {
    const low = name.toLowerCase();
    if (seen.has(low)) return;
    const matchName = !q || low.includes(q);
    const matchDetail = q.length >= 2 && detail.toLowerCase().includes(q);
    if (!matchName && !matchDetail) return;
    seen.add(low);
    const item: CompletionItem = {
      label: `"${name}"`,
      insertText: `"${name}"${suffix}`,
      detail,
      kind: "quote",
      replaceStart,
      replaceEnd: cursor,
    };
    if (!q || low.startsWith(q)) prefixHits.push(item);
    else containsHits.push(item);
  };

  // 1. Rich route.bible entities (people, places, groups with descriptions)
  for (const e of provider.entities ?? []) {
    const detail = e.description ? `${e.kind} · ${e.description}` : `${e.kind} · biblical entity`;
    pushEntity(e.name, detail);
  }

  // 2. Any extra corpus/workspace entities not already covered
  for (const name of extraNames) {
    pushEntity(name, "biblical entity");
  }

  return [...prefixHits, ...containsHits].slice(0, 8);
}

function suggestPlans(
  rawVal: string,
  replaceStart: number,
  cursor: number,
  provider: StudyProvider,
  userPlans: readonly string[] = [],
  appendSpace = false,
): CompletionItem[] {
  const q = rawVal.replace(/^"/, "").toLowerCase();
  const suffix = appendSpace ? " " : "";
  const seen = new Set<string>();
  const out: CompletionItem[] = [];

  const pushPlan = (name: string, detail: string) => {
    const low = name.toLowerCase();
    if (seen.has(low)) return;
    if (q && !low.includes(q)) return;
    seen.add(low);
    out.push({
      label: `"${name}"`,
      insertText: `"${name}"${suffix}`,
      detail,
      kind: "quote",
      replaceStart,
      replaceEnd: cursor,
    });
  };

  for (const p of userPlans) pushPlan(p, "reading plan in file");
  for (const p of provider.readingPlans ?? []) pushPlan(p, "route.bible reading plan");
  pushPlan("Church 2026", "reading plan");
  return out.slice(0, 6);
}

function matchesRefFilter(canonical: string, q: string): boolean {
  if (!q) return true;
  const low = q.toLowerCase().trim();
  if (canonical.toLowerCase().startsWith(low)) return true;
  const label = humanRefLabel(canonical).toLowerCase();
  if (label.startsWith(low) || label.includes(low)) return true;
  const code = canonical.split(".")[0];
  const book = BOOK_BY_CODE.get(code);
  if (book?.aliases.some((a) => a.startsWith(low))) return true;
  return false;
}

/**
 * Progressive grab-bcv + route.bible dataset reference autocomplete.
 * Surfaces voted TSK/OpenBible cross-refs, chapter pericope outlines, key verses,
 * and valid v11n-bounded verse/range completions across all 66 books & 1,189 chapters.
 */
function suggestRefs(
  rawQuery: string,
  replaceStart: number,
  cursor: number,
  mode: "anchor" | "xref" | "chain" | "scope",
  opts: {
    readonly currentRef: string | null;
    readonly chainPrevRef: string | null;
    readonly currentChapter?: string;
    readonly activeTranslation: Translation;
    readonly provider: StudyProvider;
    readonly appendSpace?: boolean;
  },
): CompletionItem[] {
  const { provider, activeTranslation, appendSpace = false } = opts;
  const suffix = appendSpace ? " " : "";
  const trimmed = rawQuery.trimStart();
  const q = trimmed.toLowerCase();
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  const pushRef = (canonical: string, detail: string, labelOverride?: string) => {
    if (seen.has(canonical)) return;
    seen.add(canonical);
    items.push({
      label: labelOverride ?? canonical,
      insertText: `${canonical}${suffix}`,
      detail,
      kind: "ref",
      replaceStart,
      replaceEnd: cursor,
    });
  };

  // 1. Context-first route.bible cross-references for `xref -> `, `-> `, `[[`, and `chain` hops
  if (mode === "xref" || mode === "chain") {
    const sourceRef = mode === "chain" ? opts.chainPrevRef : opts.currentRef;
    if (sourceRef && provider.suggestXrefs) {
      for (const x of provider.suggestXrefs(sourceRef)) {
        if (!matchesRefFilter(x.ref, q)) continue;
        const label = humanRefLabel(x.ref);
        const loadedV = provider.getVerse(x.ref.split("-")[0]);
        const srcTag =
          x.source === "OT/NT echo"
            ? "OT/NT echo"
            : x.votes
              ? `TSK xref · ${x.votes}`
              : "TSK xref";
        const detail = loadedV
          ? `${label} (${srcTag}) — "${truncateText(loadedV.text[activeTranslation], 34)}"`
          : `${label} · ${srcTag}`;
        pushRef(x.ref, detail);
        if (items.length >= 6) break;
      }
    }
  }

  // 2. Empty `@` anchor inside a chapter -> suggest real pericope sections & chapter key verse
  if (mode === "anchor" && !q && opts.currentChapter) {
    const chap = opts.currentChapter;
    for (const sec of provider.sectionsForChapter?.(chap) ?? []) {
      pushRef(sec.ref, `${sec.title} · ${humanRefLabel(sec.ref)}`);
    }
    const keyV = provider.keyVerseForChapter?.(chap);
    if (keyV) {
      const v = provider.getVerse(keyV);
      pushRef(
        keyV,
        v
          ? `Key verse · "${truncateText(v.text[activeTranslation], 40)}"`
          : `Key verse · ${humanRefLabel(keyV)}`,
      );
    }
    if (items.length > 0) return items.slice(0, 8);
  }

  // 3a. Progressive verse-range completion (`ROM.8.1-` or `Rom 8:1-`)
  const rangeM = /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)[.\s]+(\d+)[:.](\d+)\s*-\s*(\d*)$/.exec(trimmed);
  if (rangeM) {
    const bookCode = resolveBookCode(rangeM[1]);
    const ch = Number(rangeM[2]);
    const startV = Number(rangeM[3]);
    const endPref = rangeM[4] ?? "";
    const book = bookCode ? BOOK_BY_CODE.get(bookCode) : undefined;
    if (book && ch >= 1 && ch <= book.chapters) {
      const maxV = provider.chapterVerseCount(book.code, ch);
      if (startV >= 1 && startV <= maxV) {
        const chapKey = `${book.code}.${ch}`;
        // Matching pericope section starting at startV first (e.g. ROM.8.1-11 "Flesh vs. Spirit")
        for (const sec of provider.sectionsForChapter?.(chapKey) ?? []) {
          const secM = new RegExp(`^${book.code}\\.${ch}\\.${startV}-(\\d+)$`).exec(sec.ref);
          if (secM && (!endPref || secM[1].startsWith(endPref))) {
            pushRef(sec.ref, `${sec.title} · ${humanRefLabel(sec.ref)}`);
          }
        }
        for (let endV = startV + 1; endV <= maxV && items.length < 8; endV++) {
          if (endPref && !String(endV).startsWith(endPref)) continue;
          const canon = `${chapKey}.${startV}-${endV}`;
          pushRef(canon, humanRefLabel(canon));
        }
        if (items.length > 0) return items.slice(0, 8);
      }
    }
  }

  // 3b. Progressive verse-in-chapter completion (`ROM.8.`, `ROM.8.1`, `Rom 8:`, `Rom 8:1`)
  const verseM = /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)[.\s]+(\d+)\s*[:.]\s*(\d*)$/.exec(trimmed);
  if (verseM) {
    const bookCode = resolveBookCode(verseM[1]);
    const ch = Number(verseM[2]);
    const vPref = verseM[3] ?? "";
    const book = bookCode ? BOOK_BY_CODE.get(bookCode) : undefined;
    if (book && ch >= 1 && ch <= book.chapters) {
      const chapKey = `${book.code}.${ch}`;
      const maxV = provider.chapterVerseCount(book.code, ch);
      // Include matching pericope sections for this chapter
      for (const sec of provider.sectionsForChapter?.(chapKey) ?? []) {
        const secStart = sec.ref.split(".")[2]?.split("-")[0] ?? "";
        if (!vPref || secStart.startsWith(vPref)) {
          pushRef(sec.ref, `${sec.title} · ${humanRefLabel(sec.ref)}`);
        }
        if (items.length >= 4) break;
      }
      for (let v = 1; v <= maxV && items.length < 8; v++) {
        if (vPref && !String(v).startsWith(vPref)) continue;
        const canon = `${chapKey}.${v}`;
        const entry = provider.getVerse(canon);
        pushRef(
          canon,
          entry
            ? `"${truncateText(entry.text[activeTranslation], 48)}"`
            : `${humanRefLabel(canon)} (of ${maxV})`,
        );
      }
      if (items.length > 0) return items.slice(0, 8);
    }
  }

  // 3c. Progressive chapter-in-book completion (`ROM.`, `ROM.8`, `Rom 8`, `Isa 5`)
  const chapM = /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)(?:[.\s]+(\d*))$/.exec(trimmed);
  if (chapM) {
    const bookCode = resolveBookCode(chapM[1]);
    const chPref = chapM[2] ?? "";
    const book = bookCode ? BOOK_BY_CODE.get(bookCode) : undefined;
    if (book) {
      // Exact chapter typed (e.g. `ROM.8` or `Rom 8`) -> surface its pericopes & key verse first
      if (chPref && Number(chPref) >= 1 && Number(chPref) <= book.chapters) {
        const chapKey = `${book.code}.${Number(chPref)}`;
        for (const sec of provider.sectionsForChapter?.(chapKey) ?? []) {
          pushRef(sec.ref, `${sec.title} · ${humanRefLabel(sec.ref)}`);
          if (items.length >= 4) break;
        }
        const keyV = provider.keyVerseForChapter?.(chapKey);
        if (keyV) {
          const entry = provider.getVerse(keyV);
          pushRef(
            keyV,
            entry
              ? `Key verse · "${truncateText(entry.text[activeTranslation], 38)}"`
              : `Key verse · ${humanRefLabel(keyV)}`,
          );
        }
        const firstCanon = `${chapKey}.1`;
        const firstEntry = provider.getVerse(firstCanon);
        pushRef(
          firstCanon,
          firstEntry
            ? `"${truncateText(firstEntry.text[activeTranslation], 48)}"`
            : `${book.name} ${Number(chPref)}:1`,
        );
      }
      for (let ch = 1; ch <= book.chapters && items.length < 8; ch++) {
        if (chPref && !String(ch).startsWith(chPref)) continue;
        const chapKey = `${book.code}.${ch}`;
        const maxV = provider.chapterVerseCount(book.code, ch);
        const canon = mode === "scope" ? chapKey : `${chapKey}.1`;
        pushRef(canon, `${book.name} ch. ${ch} (${maxV} vv.)`);
      }
      if (items.length > 0) return items.slice(0, 8);
    }
  }

  // 3d. Loaded chapters & pericope sections matching query
  for (const chap of provider.loadedChapters) {
    if (items.length >= 8) break;
    const book = BOOK_BY_CODE.get(chap.split(".")[0]);
    const matches =
      !q ||
      chap.toLowerCase().startsWith(q) ||
      book?.name.toLowerCase().startsWith(q) ||
      book?.code.toLowerCase().startsWith(q) ||
      book?.aliases.some((a) => a.startsWith(q));
    if (!matches) continue;

    // When filtering a specific book/chapter, surface its first pericope section if available
    if (q) {
      const secs = provider.sectionsForChapter?.(chap) ?? [];
      if (secs.length > 0 && items.length < 7) {
        pushRef(secs[0].ref, `${secs[0].title} · ${humanRefLabel(secs[0].ref)}`);
      }
    }
    const canon = mode === "scope" ? chap : `${chap}.1`;
    pushRef(canon, `${book?.name ?? chap} ch. ${chap.split(".")[1]}`);
  }

  // 3e. All 66 canonical books (codes, full names, and grab-bcv aliases like `ps`, `jn`, `1 cor`)
  if (q.length >= 1) {
    for (const b of BOOKS) {
      if (items.length >= 8) break;
      const hit =
        b.code.toLowerCase().startsWith(q) ||
        b.name.toLowerCase().startsWith(q) ||
        b.aliases.some((a) => a.startsWith(q));
      if (hit && !items.some((x) => x.label.startsWith(`${b.code}.`) || x.label === b.code)) {
        const canon = mode === "scope" ? b.code : `${b.code}.1.1`;
        pushRef(canon, `${b.name} (${b.testament} · ${b.chapters} ch.)`);
      }
    }
  }

  return items.slice(0, 8);
}

export function completeScript(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: ScriptCompleteContext = {},
): readonly CompletionItem[] {
  const before = source.slice(0, cursor);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineText = before.slice(lineStart);

  let currentRef: string | null = null;
  let inRuleBlock = false;
  let inChainBlock = false;
  const prevLines = before.slice(0, lineStart).split("\n");
  for (let i = prevLines.length - 1; i >= 0; i--) {
    const t = prevLines[i].trim();
    if (t.startsWith("@")) {
      currentRef = parseRef(t.slice(1).split(/\s+#/)[0])?.canonical ?? null;
      break;
    }
    if (/^rule\s+"/.test(t)) {
      inRuleBlock = true;
      break;
    }
    if (/^chain\s+"/.test(t)) {
      inChainBlock = true;
      break;
    }
  }

  // 1. Inside [ ... ] metadata bracket (no redundant `status` keyword!)
  const openBracket = lineText.lastIndexOf("[");
  const closeBracket = lineText.lastIndexOf("]");
  if (openBracket !== -1 && openBracket > closeBracket) {
    const inside = lineText.slice(openBracket + 1);
    const segMatch = /(?:^|,)\s*([^,]*)$/.exec(inside);
    const seg = segMatch ? segMatch[1] : "";
    const segStart = lineStart + openBracket + 1 + inside.length - seg.length;

    const byM = /^(by|verified)\s+(\S*)$/.exec(seg);
    if (byM) {
      const prefix = byM[2].toLowerCase();
      const repStart = cursor - byM[2].length;
      const me = context.activeActor ?? "human:reader";
      const actors =
        byM[1] === "verified"
          ? [`${me} 2026-12-15`, "human:pastor-mark 2026-12-15"]
          : [me, "human:pastor-mark", "source:tsk", "ai:gemini-4-neon", "ai:claude-sonnet-4"];
      return actors
        .filter((a) => a.toLowerCase().startsWith(prefix))
        .map((a) => ({
          label: a,
          insertText: a,
          detail: byM[1] === "verified" ? "human verifier" : "strict blame actor",
          kind: "actor" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    const relM = /^rel\s+(\S*)$/.exec(seg);
    if (relM) {
      const repStart = cursor - relM[1].length;
      return XREF_RELS.filter((r) => r.startsWith(relM[1].toLowerCase())).map((r) => ({
        label: r,
        insertText: r,
        detail: "xref relation",
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
    }

    const planM = /^plan\s+("?[^"]*)$/.exec(seg);
    if (planM) {
      const repStart = cursor - planM[1].length;
      return suggestPlans(planM[1], repStart, cursor, provider, context.plans ?? [], false);
    }

    const keys = [
      { label: "by ", detail: "actor (human:/source:/ai:)" },
      { label: "verified ", detail: "human:<id> YYYY-MM-DD" },
      { label: "tr ", detail: "optional translation code (BSB, ESV, KJV...)" },
      { label: 'plan "', detail: 'optional plan context (e.g. plan "The Bible in a Year")' },
      { label: "rel ", detail: "quotes | alludes | fulfills | parallel | contrasts" },
      { label: "date 2026-12-15", detail: "ISO date stamp" },
    ];
    return keys
      .filter((k) => k.label.startsWith(seg.toLowerCase()))
      .map((k) => ({
        label: k.label.trim(),
        insertText: k.label,
        detail: k.detail,
        kind: "keyword" as const,
        replaceStart: segStart,
        replaceEnd: cursor,
      }));
  }

  // 2. Strong's completion (supports `strongs = <word>`, `strongs != <word>`, and `strongs in (..., <word>`)
  const strongsM =
    /(?:strongs\s*(?:=|!=)\s*([^\s,)]*)|strongs\s+(?:not\s+)?in\s*\((?:[^)]*,\s*)?([^\s,)]*))$/i.exec(
      lineText,
    );
  if (strongsM) {
    const rawQ = strongsM[1] ?? strongsM[2] ?? "";
    const repStart = cursor - rawQ.length;
    return searchStrongsLexicon(rawQ, provider, 8).map((s) => ({
      label: `${primaryEnglishGloss(s.gloss)} · ${s.code}`,
      insertText: s.code,
      detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
      kind: "strongs" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }

  // 2b. Biblical entity completion inside `where`: `entity = <word>` / `entity = "<word>`
  const entityM = /entity\s*(?:=|!=)\s*("?[^"\s,)]*)$/i.exec(lineText);
  if (entityM) {
    const rawQ = entityM[1];
    const repStart = cursor - rawQ.length;
    return suggestEntities(rawQ, repStart, cursor, provider, [], false);
  }

  // 2c. Canonical `has` value completion inside `where` (`where ... has `, `where ... has no `)
  const whereHasNegM = /^\s+where\s+.*?\bhas\s+no\s+([A-Za-z]*)$/i.exec(lineText);
  if (whereHasNegM) {
    const q = whereHasNegM[1].toLowerCase();
    const repStart = cursor - whereHasNegM[1].length;
    return HAS_COMPLETION_VALUES.filter((x) => x.label.startsWith(q)).map((x) => ({
      label: x.label,
      insertText: `${x.label} `,
      detail: `passages without ${x.label}`,
      kind: "keyword" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }
  const whereHasM = /^\s+where\s+.*?\bhas\s+(?:(?:=|!=)\s+)?([A-Za-z]*)$/i.exec(lineText);
  if (whereHasM) {
    const q = whereHasM[1].toLowerCase();
    const repStart = cursor - whereHasM[1].length;
    const pool = [...HAS_COMPLETION_VALUES, { label: "no", detail: "negate — e.g. has no read" }];
    return pool
      .filter((x) => x.label.startsWith(q))
      .map((x) => ({
        label: x.label,
        insertText: `${x.label} `,
        detail: x.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 3. `where ` query field completion
  const whereM = /^\s+where\s+.*?(?:^|\s|and\s+|or\s+)([A-Za-z]*)$/i.exec(lineText);
  if (whereM && !/(?:=|!=|~|\bin\s+|\bhas(?:\s+no)?\s+)\S*$/i.test(lineText)) {
    const prefix = whereM[1].toLowerCase();
    const repStart = cursor - whereM[1].length;
    const fields = [
      { label: "ref in ", detail: "OT | NT | ROM | ISA.52.13-53.12" },
      { label: 'contains ""', detail: "Case-insensitive substring or regex match" },
      { label: "word = ", detail: 'Whole-word match (e.g. word = "sin", word = faith*)' },
      { label: "strongs = ", detail: "Strong's code (G5485, H2617...)" },
      { label: "entity = ", detail: 'Biblical person or place ("David", "Jerusalem", "Paul")' },
      { label: 'text ~ ""', detail: "Substring match on active translation" },
      { label: "text ~ //i", detail: "Regex on active translation" },
      { label: "has ", detail: "note | mark | xref | read | tag | quote | ai | no …" },
    ];
    return fields
      .filter((f) => f.label.toLowerCase().startsWith(prefix))
      .map((f) => ({
        label: f.label.trim(),
        insertText: f.label,
        detail: f.detail,
        kind: "field" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 3b. Contextual `#tag` completion on statement lines (never inside `# comment` lines!)
  if (!/^\s*#/.test(lineText)) {
    const tagM = /\s(#[A-Za-z0-9_-]*)$/.exec(lineText);
    if (tagM) {
      const repStart = cursor - tagM[1].length;
      return suggestTags(tagM[1], repStart, cursor, currentRef, provider, context.tags ?? [], true);
    }
  }

  // 4a. Top-level `@` anchor completion (pericopes + key verse + grab-bcv progressive refs!)
  const anchorM = /^@([1-3]?[A-Za-z0-9.:-]*(?:\s+[A-Za-z0-9.:-]*){0,3})$/.exec(lineText);
  if (anchorM) {
    const repStart = cursor - anchorM[1].length;
    return suggestRefs(anchorM[1], repStart, cursor, "anchor", {
      currentRef,
      chainPrevRef: null,
      currentChapter: context.currentChapter,
      activeTranslation,
      provider,
    });
  }

  // 4b. Chain hop completion (`GEN.3.15 -> ...`) -> route.bible xrefs from the previous hop!
  if (inChainBlock) {
    const chainHopM = /^(?:\s+(?:.+?\s*->\s*)*)([1-3]?[A-Za-z0-9.:-]*(?:\s+[A-Za-z0-9.:-]*){0,2})$/.exec(lineText);
    if (chainHopM && /^\s+/.test(lineText)) {
      const beforeFrag = lineText.slice(0, lineText.length - chainHopM[1].length);
      const prevHopM = /([1-3]?[A-Za-z]+\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?)\s*->\s*$/.exec(beforeFrag);
      const chainPrevRef = prevHopM ? parseRef(prevHopM[1])?.canonical ?? null : null;
      const repStart = cursor - chainHopM[1].length;
      return suggestRefs(chainHopM[1], repStart, cursor, "chain", {
        currentRef,
        chainPrevRef,
        currentChapter: context.currentChapter,
        activeTranslation,
        provider,
      });
    }
  }

  // 4c. Cross-reference & inline link completion (`xref -> `, `-> `, `<-> `, `[[`, `, `)
  const xrefTrigger = /(?:(?:->|<->|,)\s+|\[\[)([1-3]?[A-Za-z0-9.:-]*(?:\s+[A-Za-z0-9.:-]*){0,2})$/.exec(lineText);
  if (xrefTrigger) {
    const repStart = cursor - xrefTrigger[1].length;
    return suggestRefs(xrefTrigger[1], repStart, cursor, "xref", {
      currentRef,
      chainPrevRef: null,
      currentChapter: context.currentChapter,
      activeTranslation,
      provider,
    });
  }

  // 4d. Scope ref completion inside `where ref in ...`
  const scopeTrigger = /\bin\s+([1-3]?[A-Za-z0-9.:-]*)$/.exec(lineText);
  if (scopeTrigger) {
    const repStart = cursor - scopeTrigger[1].length;
    return suggestRefs(scopeTrigger[1], repStart, cursor, "scope", {
      currentRef,
      chainPrevRef: null,
      currentChapter: context.currentChapter,
      activeTranslation,
      provider,
    });
  }

  // 5. After `mark ` -> styles or verse phrase quotes
  const markStyleM = /^\s+mark\s+(\S*)$/.exec(lineText);
  if (markStyleM) {
    const q = markStyleM[1].toLowerCase();
    const repStart = cursor - markStyleM[1].length;
    return MARK_STYLES.filter((s) => s.startsWith(q)).map((s) => ({
      label: s,
      insertText: `${s} `,
      detail: s === "underline" ? "underline mark" : `${s} highlight`,
      kind: "style" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }

  // 5b. Immediately after `mark <style> ` (even before opening quote!) -> suggest real verse phrases
  const markAfterStyleM = /^\s+mark\s+(gold|blue|green|pink|purple|orange|underline)\s+$/.exec(lineText);
  if (markAfterStyleM && currentRef) {
    const firstVerse = expandRefToVerses(currentRef, provider.chapterVerseCount)[0];
    const verse = provider.getVerse(firstVerse);
    if (verse) {
      const phrases = verse.text[activeTranslation]
        .split(/[,;:.!?—]+/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 6 && c.length <= 72)
        .slice(0, 5)
        .map((c) => ({
          label: `"${c}"`,
          insertText: `"${c}" `,
          detail: `${activeTranslation} phrase from ${humanRefLabel(firstVerse)}`,
          kind: "quote" as const,
          replaceStart: cursor,
          replaceEnd: cursor,
        }));
      if (phrases.length > 0) return phrases;
    }
  }

  const markQuoteM = /^\s+mark\s+\S+\s+"([^"]*)$/.exec(lineText);
  if (markQuoteM && currentRef) {
    const firstVerse = expandRefToVerses(currentRef, provider.chapterVerseCount)[0];
    const verse = provider.getVerse(firstVerse);
    if (verse) {
      const q = markQuoteM[1].toLowerCase();
      const repStart = cursor - markQuoteM[1].length;
      return verse.text[activeTranslation]
        .split(/[,;:.!?—]+/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 6 && c.length <= 72 && c.toLowerCase().includes(q))
        .slice(0, 6)
        .map((c) => ({
          label: `"${c}"`,
          insertText: `${c}"`,
          detail: `${activeTranslation} phrase from ${humanRefLabel(firstVerse)}`,
          kind: "quote" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }
  }

  // 6. Header actor completion
  const hdrByM = /^by\s+(\S*)$/.exec(lineText);
  if (hdrByM) {
    const q = hdrByM[1].toLowerCase();
    const repStart = cursor - hdrByM[1].length;
    const me = context.activeActor ?? "human:reader";
    return [me, "human:pastor-mark", "source:tsk", "ai:gemini-4-neon", "ai:claude-sonnet-4"]
      .filter((a) => a.startsWith(q))
      .map((a) => ({
        label: a,
        insertText: a,
        detail: "document default actor",
        kind: "actor" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 7. Indented statement keywords inside @REF or rule
  const indentKw = /^\s+([a-z]*)$/.exec(lineText);
  if (indentKw && inRuleBlock) {
    const q = indentKw[1].toLowerCase();
    const repStart = cursor - indentKw[1].length;
    return [
      { label: "where ", detail: "filter verses, notes, or marks (supports strongs = )" },
      { label: "mark gold #", detail: "highlight matching verses with style + optional #tag" },
      { label: "tag #", detail: "auto-tag matching notes or marks without adding a highlight" },
    ]
      .filter((c) => c.label.startsWith(q))
      .map((c) => ({
        label: c.label.trim(),
        insertText: c.label,
        detail: c.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }
  if (indentKw && currentRef) {
    const q = indentKw[1].toLowerCase();
    const repStart = cursor - indentKw[1].length;
    const topXref = provider.suggestXrefs?.(currentRef)?.[0];
    return [
      { label: "mark ", detail: 'mark <style> ["phrase"] [#tag]' },
      {
        label: "xref -> ",
        detail: topXref
          ? `directed cross-reference (e.g. ${topXref.ref} · ${humanRefLabel(topXref.ref)})`
          : "directed cross-reference",
      },
      { label: "xref <-> ", detail: "bidirectional cross-reference" },
      { label: 'note ""', detail: "single-line note" },
      { label: "note:\n    - ", detail: "multi-line outline note" },
      { label: "read 2026-12-15", detail: "log date you actually read this passage" },
    ]
      .filter((c) => c.label.startsWith(q))
      .map((c) => ({
        label: c.label.trim(),
        insertText: c.label,
        detail: c.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 8. Top-level keywords
  const topKw = /^([a-z@]*)$/.exec(lineText);
  if (topKw && topKw[1].length > 0) {
    const q = topKw[1].toLowerCase();
    const repStart = cursor - topKw[1].length;
    const defaultAnchor = context.currentChapter ? `@${context.currentChapter}.1` : "@ROM.8.1";
    const me = context.activeActor ?? "human:reader";
    return [
      { label: defaultAnchor, detail: "anchor a verse, pericope, or cross-chapter range" },
      { label: 'chain ""', detail: "ordered cross-reference chain" },
      { label: 'rule ""', detail: "declarative highlight or auto-tag rule" },
      { label: `by ${me}`, detail: "strict-blame document actor" },
      { label: "v11n eng", detail: "versification (eng | org | lxx | cath)" },
    ]
      .filter((t) => t.label.toLowerCase().startsWith(q))
      .map((t) => ({
        label: t.label,
        insertText: t.label,
        detail: t.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  return [];
}

export interface QueryCompleteContext {
  readonly tags?: readonly string[];
  readonly actors?: readonly string[];
  readonly activeActor?: string;
  readonly plans?: readonly string[];
  readonly dates?: readonly string[];
  readonly entities?: readonly string[];
}

const HAS_COMPLETION_VALUES: ReadonlyArray<{ readonly label: string; readonly detail: string }> = [
  { label: "note", detail: "passages with a margin note" },
  { label: "mark", detail: "passages with a highlight" },
  { label: "xref", detail: "passages with a cross-reference" },
  { label: "read", detail: "passages you actually read" },
  { label: "ai", detail: "passages with an AI suggestion" },
  { label: "unverified", detail: "passages with unverified AI artifacts" },
  { label: "backlink", detail: "passages linked from another passage" },
  { label: "chain", detail: "passages in a chain" },
  { label: "tag", detail: "artifacts or passages carrying a #tag" },
  { label: "quote", detail: "phrase-quoted highlights" },
  { label: "plan", detail: "reads belonging to a reading plan" },
  { label: "date", detail: "artifacts carrying a date" },
  { label: "tr", detail: "artifacts carrying a [tr <CODE>] tag" },
  { label: "any", detail: "passages with any study artifact" },
];

const HAS_NEGATED_COMPLETION_VALUES: ReadonlyArray<{ readonly label: string; readonly detail: string }> = [
  { label: "read", detail: "passages not yet read" },
  { label: "note", detail: "passages without a margin note" },
  { label: "mark", detail: "passages without a highlight" },
  { label: "xref", detail: "passages without a cross-reference" },
  { label: "tag", detail: "untagged notes or marks" },
  { label: "quote", detail: "whole-verse marks without a quoted phrase" },
  { label: "plan", detail: "reads without a reading plan" },
  { label: "date", detail: "undated artifacts" },
  { label: "tr", detail: "artifacts without a translation tag" },
  { label: "ai", detail: "passages without AI suggestions" },
  { label: "unverified", detail: "passages without unverified AI artifacts" },
  { label: "backlink", detail: "passages with no backlinks" },
  { label: "chain", detail: "passages not in any chain" },
  { label: "any", detail: "passages with zero study artifacts" },
];

const TARGET_FIELDS: Readonly<
  Record<string, ReadonlyArray<{ readonly label: string; readonly insert: string; readonly detail: string }>>
> = {
  verses: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | book | chapter | pericope" },
    { label: 'contains ""', insert: 'contains ""', detail: "case-insensitive substring or regex match" },
    { label: "word =", insert: 'word = "', detail: 'whole-word match ("sin", faith*)' },
    { label: "strongs =", insert: "strongs = ", detail: "Greek/Hebrew Strong's number (G5485, H2617)" },
    { label: "has", insert: "has ", detail: "note | mark | xref | read | tag | ai | no …" },
    { label: 'text ~ ""', insert: 'text ~ ""', detail: "case-insensitive substring match" },
    { label: "text ~ //i", insert: "text ~ //i", detail: "regex on active translation" },
    { label: "text[KJV] ~", insert: 'text[KJV] ~ ""', detail: "search specifically in KJV" },
    { label: "entity =", insert: 'entity = "', detail: 'biblical person or place ("David", "Jerusalem")' },
    { label: "testament =", insert: "testament = ", detail: "OT | NT" },
    { label: "section =", insert: "section = ", detail: "Torah | Wisdom | Prophets | Gospels | Pauline Epistles" },
    { label: "not ", insert: "not ", detail: "negate next condition" },
  ],
  chapters: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | DC | book | section" },
    { label: "has", insert: "has ", detail: "read | note | mark | xref | ai | no …" },
    { label: "has no", insert: "has no ", detail: "unread chapters (has no read) or missing artifacts" },
    { label: "testament =", insert: "testament = ", detail: "OT | NT | DC" },
    { label: "section =", insert: "section = ", detail: "Torah | Wisdom | Prophets | Gospels | Epistles" },
    { label: "book =", insert: "book = ", detail: "3-letter book code (ROM, PSA, GEN)" },
    { label: "not ", insert: "not ", detail: "negate next condition" },
  ],
  xrefs: [
    { label: "NT -> OT", insert: "NT -> OT ", detail: "directed cross-references from NT to OT (includes <->)" },
    { label: "OT -> NT", insert: "OT -> NT ", detail: "directed cross-references from OT to NT (includes <->)" },
    { label: "->", insert: "-> ", detail: "cross-references pointing to a passage (e.g. -> ISA.53)" },
    { label: "rel =", insert: "rel = ", detail: "quotes | alludes | fulfills | parallel | contrasts | see" },
    { label: "by =", insert: "by = ", detail: "human:reader | ai:* | source:tsk" },
    { label: "verified =", insert: "verified = ", detail: "none | human:reader" },
    { label: "trusted =", insert: "trusted = ", detail: "true | false" },
    { label: "links in", insert: "links in ", detail: "cross-references linked to/from a passage" },
    { label: "from in", insert: "from in ", detail: "source passage scope (NT, ROM, ROM.8)" },
    { label: "to in", insert: "to in ", detail: "target passage scope (OT, ISA, PSA)" },
  ],
  marks: [
    { label: "style =", insert: "style = ", detail: "gold | blue | green | pink | purple | orange | underline" },
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | PSA.51" },
    { label: "tag =", insert: "tag = ", detail: "#justification | #chesed | #spirit" },
    { label: "tr =", insert: "tr = ", detail: "BSB | KJV | ESV (source translation of quote)" },
    { label: "by =", insert: "by = ", detail: "human:reader | ai:* | rule:*" },
    { label: "verified =", insert: "verified = ", detail: "none | human:reader" },
    { label: "text ~", insert: 'text ~ ""', detail: "match highlighted verse or quote text" },
  ],
  notes: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | ROM.8" },
    { label: "tag =", insert: "tag = ", detail: "#justification | #overview | #intro" },
    { label: 'text ~ ""', insert: 'text ~ ""', detail: "search note prose" },
    { label: "by =", insert: "by = ", detail: "human:reader | ai:* | human:pastor-mark" },
    { label: "verified =", insert: "verified = ", detail: "none | human:reader" },
    { label: "date =", insert: "date = ", detail: "2026-* | 2026-12-15" },
  ],
  reads: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | PSA" },
    { label: "date =", insert: "date = ", detail: "2026-* | 2025-* | YYYY-MM-DD" },
    { label: "plan =", insert: 'plan = "', detail: 'reading plan name (e.g. "The Bible in a Year")' },
    { label: "tr =", insert: "tr = ", detail: "BSB | KJV | ESV (translation read)" },
    { label: "by =", insert: "by = ", detail: "human:reader" },
  ],
  artifacts: [
    { label: "by =", insert: "by = ", detail: "human:reader | ai:* | source:tsk" },
    { label: "verified =", insert: "verified = ", detail: "none | human:reader" },
    { label: "trusted =", insert: "trusted = ", detail: "true | false" },
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | PSA.51" },
    { label: "kind =", insert: "kind = ", detail: "mark | xref | note | read" },
    { label: "tag =", insert: "tag = ", detail: "#justification | #chesed" },
    { label: "date =", insert: "date = ", detail: "2026-* | YYYY-MM-DD" },
  ],
};

const ALL_FIELDS = [
  "ref",
  "from",
  "to",
  "strongs",
  "has",
  "text",
  "text[BSB]",
  "text[KJV]",
  "word",
  "word[BSB]",
  "word[KJV]",
  "entity",
  "testament",
  "section",
  "book",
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
];

export function completeQuery(
  query: string,
  cursor: number,
  provider: StudyProvider = emptyStudyProvider,
  ctx: QueryCompleteContext = {},
): readonly CompletionItem[] {
  const before = query.slice(0, cursor);

  // 0. Bare `#tag` prefix at start of omnibox (`#`, `#pn`, `#chesed`)
  const bareTagM = /^(#[A-Za-z0-9_-]*)$/.exec(before);
  if (bareTagM) {
    const userTags = (ctx.tags ?? []).map((tag) => ({ tag, count: 0 }));
    const hits = suggestTags(bareTagM[1], 0, cursor, null, provider, userTags, false);
    if (hits.length === 1 && hits[0].label.toLowerCase() === bareTagM[1].toLowerCase()) return [];
    return hits;
  }

  // 0b. `@` anchor sigil at start of omnibox (`@`, `@rom 8`, `@ps 51`)
  const bareAtM = /^@(.*)$/.exec(before);
  if (bareAtM) {
    const rawRef = bareAtM[1];
    if (!rawRef.trim()) {
      return provider.loadedChapters.slice(0, 6).map((ch) => ({
        label: `@${ch}`,
        insertText: `@${ch}`,
        detail: humanRefLabel(ch),
        kind: "ref" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      }));
    }
    const hits = suggestRefs(rawRef, 1, cursor, "anchor", {
      currentRef: null,
      chainPrevRef: null,
      activeTranslation: "BSB",
      provider,
      appendSpace: false,
    });
    if (hits.length > 0) {
      return hits.map((h) => ({ ...h, label: `@${h.label}` }));
    }
    return [];
  }

  // 1. Target position (beginning of query, e.g. "v", "xr", "re", "ma")
  const startM = /^([a-z]+)$/i.exec(before);
  if (startM) {
    const q = startM[1].toLowerCase();
    const targets = [
      { label: "verses where", insertText: "verses where ", detail: "search Scripture text, Strong's & has" },
      { label: "chapters where", insertText: "chapters where ", detail: "filter all 1,189 chapters (e.g. has no read)" },
      { label: "marks where", insertText: "marks where ", detail: "filter static + computed rule highlights" },
      { label: "xrefs where", insertText: "xrefs where ", detail: "filter cross-references (NT -> OT, --, rel)" },
      { label: "notes where", insertText: "notes where ", detail: "filter margin notes & outlines" },
      { label: "reads where", insertText: "reads where ", detail: "filter completed reading dates & plans" },
      { label: "artifacts where", insertText: "artifacts where ", detail: "filter all marks, xrefs, notes & reads" },
      { label: "chains", insertText: "chains", detail: "list named cross-reference chains" },
    ];
    return targets
      .filter((t) => t.label.startsWith(q) && t.label.split(" ")[0] !== q)
      .map((t) => ({
        label: t.label,
        insertText: t.insertText,
        detail: t.detail,
        kind: "keyword" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      }));
  }

  // Must start with a valid QL target to engage full grammar-aware completion
  const targetM = /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains)\b/i.exec(before);
  if (!targetM) return [];
  const target = targetM[1].toLowerCase();
  const afterTarget = before.slice(targetM[0].length);

  // 2. Immediately after `<target> ` -> suggest `where ` or `group by ` (or `where ref in ...` if `<target> in <ref>`)
  const targetInRefM = /^\s+in\s+([1-3]?\s*[A-Za-z][^()"=<>!~]*)$/i.exec(afterTarget);
  if (targetInRefM) {
    const rawVal = targetInRefM[1].trim();
    const parsed = parseRef(rawVal);
    if (parsed) {
      return [
        {
          label: `where ref in ${parsed.canonical}`,
          insertText: ` where ref in ${parsed.canonical} `,
          detail: `${humanRefLabel(parsed.canonical)} · grab-bcv`,
          kind: "ref" as const,
          replaceStart: targetM[0].length,
          replaceEnd: cursor,
        },
      ];
    }
  }

  const postTargetM = /^\s+([a-z]*)$/i.exec(afterTarget);
  if (postTargetM) {
    const q = postTargetM[1].toLowerCase();
    const repStart = cursor - postTargetM[1].length;
    return [
      { label: "where", insertText: "where ", detail: "filter results with declarative conditions" },
      { label: "group by", insertText: "group by ", detail: "group results by book, by, rel, plan, or date" },
      { label: "order by", insertText: "order by ", detail: "sort results by ref, date, by, or book" },
      { label: "limit", insertText: "limit ", detail: "cap the number of returned results" },
    ]
      .filter((c) => c.label.startsWith(q))
      .map((c) => ({
        label: c.label,
        insertText: c.insertText,
        detail: c.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 3. Clause tails: `group `, `group by <prefix>`, `order `, `order by <prefix>`, `limit <prefix>`
  // Checked BEFORE field/operator rules so `order by ` never matches `by` as an author field!
  if (/\bgroup\s+$/i.test(before)) {
    return [
      { label: "by", insertText: "by ", detail: "group results by book, by, rel, tag, or date", kind: "keyword", replaceStart: cursor, replaceEnd: cursor },
    ];
  }

  const groupM = /\bgroup\s+by\s+([a-z]*)$/i.exec(before);
  if (groupM) {
    const q = groupM[1].toLowerCase();
    const repStart = cursor - groupM[1].length;
    return [
      { label: "book", detail: "group by Bible book" },
      { label: "chapter", detail: "group by chapter (ROM.8)" },
      { label: "by", detail: "group by strict-blame author" },
      { label: "style", detail: "group by highlight style" },
      { label: "rel", detail: "group by xref relation" },
      { label: "plan", detail: "group by reading plan" },
      { label: "date", detail: "group by read date" },
      { label: "tag", detail: "group by first #tag" },
      { label: "file", detail: "group by source .leaf file / layer" },
    ]
      .filter((g) => g.label.startsWith(q))
      .map((g) => ({
        label: g.label,
        insertText: `${g.label} `,
        detail: g.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  if (/\border\s+$/i.test(before)) {
    return [
      { label: "by", insertText: "by ", detail: "sort results by ref, date, by, or book", kind: "keyword", replaceStart: cursor, replaceEnd: cursor },
    ];
  }

  const orderM = /\border\s+by\s+([a-z]*)$/i.exec(before);
  if (orderM) {
    const q = orderM[1].toLowerCase();
    const repStart = cursor - orderM[1].length;
    return [
      { label: "ref", insertText: "ref ", detail: "canonical Bible order" },
      { label: "date desc", insertText: "date desc ", detail: "most recent first" },
      { label: "date", insertText: "date ", detail: "oldest first" },
      { label: "by", insertText: "by ", detail: "sort by author" },
      { label: "book", insertText: "book ", detail: "sort by book" },
      { label: "kind", insertText: "kind ", detail: "sort by artifact kind" },
    ]
      .filter((o) => o.label.startsWith(q))
      .map((o) => ({
        label: o.label,
        insertText: o.insertText,
        detail: o.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  const limitM = /\blimit\s+(\d*)$/i.exec(before);
  if (limitM) {
    const q = limitM[1];
    const repStart = cursor - q.length;
    return ["10", "25", "50", "100"]
      .filter((n) => n.startsWith(q))
      .map((n) => ({
        label: n,
        insertText: n,
        detail: `show at most ${n} results`,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 4a. Strong's list value position: `strongs in (G4151, <partial>`
  const strongsInM = /strongs\s+(?:not\s+)?in\s*\((?:[^)]*,\s*)?([^\s,)]*)$/i.exec(before);
  if (strongsInM) {
    const rawVal = strongsInM[1];
    const repStart = cursor - rawVal.length;
    return searchStrongsLexicon(rawVal, provider, 8).map((s) => ({
      label: `${primaryEnglishGloss(s.gloss)} · ${s.code}`,
      insertText: s.code,
      detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
      kind: "strongs" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }

  // 4a2. `has` list value position: `has (note, <partial>`, `has no (read, <partial>`, `has in (note, <partial>`
  const hasListM = /\bhas\s+(?:no\s+|(?:not\s+)?in\s+)?\((?:[^)]*,\s*)?([A-Za-z]*)$/i.exec(before);
  if (hasListM) {
    const q = hasListM[1].toLowerCase();
    const repStart = cursor - hasListM[1].length;
    return HAS_COMPLETION_VALUES.filter((x) => x.label.startsWith(q)).map((x) => ({
      label: x.label,
      insertText: x.label,
      detail: x.detail,
      kind: "keyword" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }

  // 4a3. Arrow RHS completion: `NT -> <partial>`, `ROM.8 <-> <partial>`, `ROM.8 -- <partial>`, `-> <partial>`
  const arrowRhsM = /(?:<->|->|--)\s*("?[^"\s()]*)$/i.exec(before);
  if (arrowRhsM) {
    const rawVal = arrowRhsM[1];
    const q = rawVal.replace(/^"/, "").toLowerCase();
    const repStart = cursor - rawVal.length;
    if (/[.:0-9]/.test(rawVal)) {
      const prog = suggestRefs(rawVal, repStart, cursor, "scope", {
        currentRef: null,
        chainPrevRef: null,
        activeTranslation: "BSB",
        provider,
        appendSpace: true,
      });
      if (prog.length > 0) return prog;
    }
    const scopes: Array<{ label: string; insert: string; detail: string }> = [
      { label: "OT", insert: "OT ", detail: "Old Testament" },
      { label: "NT", insert: "NT ", detail: "New Testament" },
      { label: "*", insert: "* ", detail: "any passage (wildcard)" },
      { label: "DC", insert: "DC ", detail: "Deuterocanon (USFM 3.0)" },
      { label: "Torah", insert: "Torah ", detail: "Genesis–Deuteronomy" },
      { label: "Wisdom", insert: "Wisdom ", detail: "Job–Song of Solomon" },
      { label: "Prophets", insert: "Prophets ", detail: "Isaiah–Malachi" },
      { label: "Gospels", insert: "Gospels ", detail: "Matthew–John" },
      { label: "Epistles", insert: "Epistles ", detail: "Romans–Jude" },
      ...provider.loadedChapters.slice(0, 12).map((ch) => ({
        label: ch,
        insert: `${ch} `,
        detail: `${BOOK_BY_CODE.get(ch.split(".")[0])?.name ?? ch} ch. ${ch.split(".")[1]}`,
      })),
      ...BOOKS.map((b) => ({
        label: b.code,
        insert: `${b.code} `,
        detail: `${b.name} (${b.testament})`,
      })),
    ];
    const seen = new Set<string>();
    return scopes
      .filter((s) => {
        if (seen.has(s.label)) return false;
        const ok = s.label.toLowerCase().startsWith(q) || s.detail.toLowerCase().includes(q);
        if (ok) seen.add(s.label);
        return ok;
      })
      .slice(0, 8)
      .map((s) => ({
        label: s.label,
        insertText: s.insert,
        detail: s.detail,
        kind: "ref" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 4b. grab-bcv shorthand completion for ref/from/to/links (handles omitted `in` like `ref romans`
  // or multi-word refs like `ref in rom 8`, `ref rom 8`, `from psalms 51`)
  const refBcvM =
    /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)(ref|from|to|links)\s+(?:(not\s+in|in|!=|=|~)\s+)?([1-3]?\s*[A-Za-z][^()"=<>!~]*)$/i.exec(
      before,
    );
  if (refBcvM && !/\b(?:and|or|group\s+by|order\s+by|limit)\b/i.test(refBcvM[3])) {
    const rawOp = refBcvM[2]?.replace(/\s+/g, " ").toLowerCase() ?? null;
    const rawVal = refBcvM[3];
    const trimmedVal = rawVal.trim();
    const trimmedLow = trimmedVal.toLowerCase();
    const hasTrailingSpace = /\s$/.test(rawVal);

    if (!rawOp && !hasTrailingSpace && trimmedLow && ("in".startsWith(trimmedLow) || "not in".startsWith(trimmedLow))) {
      const repStart = cursor - rawVal.length;
      const ops = [
        { label: "in", insertText: "in ", detail: "inside book, chapter, testament, or pericope" },
        { label: "not in", insertText: "not in ", detail: "outside book, chapter, or testament" },
      ].filter((o) => o.label.startsWith(trimmedLow));
      if (ops.length > 0) {
        return ops.map((o) => ({
          label: o.label,
          insertText: o.insertText,
          detail: o.detail,
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
      }
    }

    if (trimmedVal && trimmedLow !== "in" && trimmedLow !== "not" && trimmedLow !== "not in") {
      const scopeNames: Record<string, { canonical: string; detail: string }> = {
        ot: { canonical: "OT", detail: "Old Testament" },
        nt: { canonical: "NT", detail: "New Testament" },
        dc: { canonical: "DC", detail: "Deuterocanon (USFM 3.0)" },
        deuterocanon: { canonical: "Deuterocanon", detail: "Tobit–2 Maccabees & LXX additions" },
        torah: { canonical: "Torah", detail: "Genesis–Deuteronomy" },
        wisdom: { canonical: "Wisdom", detail: "Job–Song of Solomon" },
        prophets: { canonical: "Prophets", detail: "Isaiah–Malachi" },
        gospels: { canonical: "Gospels", detail: "Matthew–John" },
        epistles: { canonical: "Epistles", detail: "Romans–Jude" },
      };
      const named = scopeNames[trimmedLow];
      const parsed = named ? null : parseRef(trimmedVal);
      const canonical = named?.canonical ?? parsed?.canonical ?? null;

      if (canonical) {
        const alreadyCanonical = rawOp !== null && rawOp !== "~" && trimmedVal === canonical;
        // If already canonical with a trailing space (e.g. `verses where ref in ROM `),
        // let combinator completion (`and`, `or`, `group by`) run instead.
        if (!(alreadyCanonical && hasTrailingSpace)) {
          const repStart = cursor - rawVal.length;
          const isExactVerse = Boolean(parsed && parsed.verseStart !== null && parsed.verseEnd === parsed.verseStart);
          const needOp = !rawOp || rawOp === "~" || (rawOp === "=" && !isExactVerse);
          const prefixOp = !rawOp ? "in " : "";
          const insertText = `${prefixOp}${canonical} `;
          const label = prefixOp ? `${prefixOp}${canonical}` : canonical;
          const bookInfo = parsed ? BOOK_BY_CODE.get(parsed.book) : undefined;
          const detail = named
            ? named.detail
            : parsed && parsed.chapter === null && bookInfo
              ? `${bookInfo.name} (${bookInfo.testament})`
              : `${humanRefLabel(canonical)} · grab-bcv`;

          // If user typed `ref ~ rom 8`, replace from the `~` onward so operator is fixed too
          const fullStart =
            rawOp === "~" || (rawOp === "=" && !isExactVerse)
              ? cursor - rawVal.length - (refBcvM[2]?.length ?? 0) - 1
              : repStart;
          const fullInsert =
            rawOp === "~" || (rawOp === "=" && !isExactVerse) ? `in ${canonical} ` : insertText;
          const fullLabel =
            rawOp === "~" || (rawOp === "=" && !isExactVerse) ? `in ${canonical}` : label;

          const items: CompletionItem[] = [
            {
              label: fullLabel,
              insertText: fullInsert,
              detail,
              kind: "ref",
              replaceStart: Math.max(0, fullStart),
              replaceEnd: cursor,
            },
          ];

          // When typing a book name (no chapter yet), also offer loaded chapters in that book
          if (parsed && parsed.chapter === null && !needOp) {
            for (const ch of provider.loadedChapters) {
              if (ch.startsWith(`${parsed.book}.`)) {
                items.push({
                  label: ch,
                  insertText: `${ch} `,
                  detail: `${bookInfo?.name ?? parsed.book} ch. ${ch.split(".")[1]}`,
                  kind: "ref",
                  replaceStart: repStart,
                  replaceEnd: cursor,
                });
              }
              if (items.length >= 6) break;
            }
          }
          return items;
        }
      }
    }
  }

  // 4. Value position: `<field> <op> <partial-value>`
  const valM = /([A-Za-z]+(?:\[(?:BSB|KJV)\])?)\s*(=|!=|~|\bin)\s*("?[^"\s()]*)$/i.exec(before);
  if (valM) {
    const field = valM[1].toLowerCase();
    const op = valM[2].toLowerCase();
    const rawVal = valM[3];
    const q = rawVal.replace(/^"/, "").toLowerCase();
    const repStart = cursor - rawVal.length;

    if (field === "strongs") {
      return searchStrongsLexicon(q, provider, 8).map((s) => ({
        label: `${primaryEnglishGloss(s.gloss)} · ${s.code}`,
        insertText: `${s.code} `,
        detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
        kind: "strongs" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
    }

    if (op === "in" || field === "ref" || field === "from" || field === "to") {
      // Progressive grab-bcv + pericope completion when typing a dotted/numbered chapter or verse scope!
      if (/[.:0-9]/.test(rawVal)) {
        const prog = suggestRefs(rawVal, repStart, cursor, "scope", {
          currentRef: null,
          chainPrevRef: null,
          activeTranslation: "BSB",
          provider,
          appendSpace: true,
        });
        if (prog.length > 0) return prog;
      }

      const scopes: Array<{ label: string; insert: string; detail: string }> = [
        { label: "OT", insert: "OT ", detail: "Old Testament" },
        { label: "NT", insert: "NT ", detail: "New Testament" },
        { label: "DC", insert: "DC ", detail: "Deuterocanon (USFM 3.0)" },
        { label: "Deuterocanon", insert: "Deuterocanon ", detail: "Tobit–2 Maccabees & LXX additions" },
        { label: "Torah", insert: "Torah ", detail: "Genesis–Deuteronomy" },
        { label: "Wisdom", insert: "Wisdom ", detail: "Job–Song of Solomon" },
        { label: "Prophets", insert: "Prophets ", detail: "Isaiah–Malachi" },
        { label: "Gospels", insert: "Gospels ", detail: "Matthew–John" },
        { label: "Epistles", insert: "Epistles ", detail: "Romans–Jude" },
        ...provider.loadedChapters.slice(0, 12).map((ch) => ({
          label: ch,
          insert: `${ch} `,
          detail: `${BOOK_BY_CODE.get(ch.split(".")[0])?.name ?? ch} ch. ${ch.split(".")[1]}`,
        })),
        ...BOOKS.map((b) => ({
          label: b.code,
          insert: `${b.code} `,
          detail: `${b.name} (${b.testament})`,
        })),
      ];
      const seen = new Set<string>();
      return scopes
        .filter((s) => {
          if (seen.has(s.label)) return false;
          const ok = s.label.toLowerCase().startsWith(q) || s.detail.toLowerCase().includes(q);
          if (ok) seen.add(s.label);
          return ok;
        })
        .slice(0, 8)
        .map((s) => ({
          label: s.label,
          insertText: s.insert,
          detail: s.detail,
          kind: "ref" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "has") {
      return HAS_COMPLETION_VALUES.filter((x) => x.label.startsWith(q)).map((x) => ({
        label: x.label,
        insertText: `${x.label} `,
        detail: x.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
    }

    if (field === "by") {
      const me = ctx.activeActor ?? "human:reader";
      const defaults = [me, "ai:*", "source:tsk", "human:pastor-mark", "rule:*"];
      const actors = Array.from(new Set([...(ctx.actors ?? []), ...defaults]));
      return actors
        .filter((a) => a.toLowerCase().includes(q))
        .slice(0, 8)
        .map((a) => ({
          label: a,
          insertText: `${a} `,
          detail: a.endsWith("*") ? "wildcard actor match" : "strict-blame actor",
          kind: "actor" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "verified") {
      const me = ctx.activeActor ?? "human:reader";
      return [
        { label: "none", detail: "unverified items" },
        { label: me, detail: `verified by ${me}` },
        { label: "human:*", detail: "verified by any human" },
      ]
        .filter((x) => x.label.toLowerCase().includes(q))
        .map((x) => ({
          label: x.label,
          insertText: `${x.label} `,
          detail: x.detail,
          kind: "actor" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "trusted") {
      return (["true", "false"] as const)
        .filter((v) => v.startsWith(q))
        .map((v) => ({
          label: v,
          insertText: `${v} `,
          detail: v === "true" ? "human, source, or verified AI" : "unverified AI proposals",
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "style") {
      return MARK_STYLES.filter((s) => s.startsWith(q)).map((s) => ({
        label: s,
        insertText: `${s} `,
        detail: "mark style",
        kind: "style" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
    }

    if (field === "rel") {
      return XREF_RELS.filter((r) => r.startsWith(q)).map((r) => ({
        label: r,
        insertText: `${r} `,
        detail: "xref relation",
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
    }

    if (field === "tag") {
      const userTags = (ctx.tags ?? []).map((tag) => ({ tag, count: 0 }));
      return suggestTags(rawVal, repStart, cursor, null, provider, userTags, true);
    }

    if (field === "plan") {
      return suggestPlans(rawVal, repStart, cursor, provider, ctx.plans ?? [], true);
    }

    if (field === "date") {
      const dates = Array.from(new Set(["2026-*", "2025-*", ...(ctx.dates ?? [])]));
      return dates
        .filter((d) => d.toLowerCase().startsWith(q))
        .slice(0, 7)
        .map((d) => ({
          label: d,
          insertText: `${d} `,
          detail: d.endsWith("*") ? "year wildcard" : "ISO date",
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "entity") {
      const fallback = Array.from(new Set([...(ctx.entities ?? []), "God", "Spirit", "Jesus", "Christ", "David"]));
      return suggestEntities(rawVal, repStart, cursor, provider, fallback, true);
    }

    if (field === "kind") {
      return (["mark", "xref", "note", "read"] as const)
        .filter((k) => k.startsWith(q))
        .map((k) => ({
          label: k,
          insertText: `${k} `,
          detail: "artifact kind",
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "testament") {
      return (["OT", "NT", "DC"] as const)
        .filter((t) => t.toLowerCase().startsWith(q))
        .map((t) => ({
          label: t,
          insertText: `${t} `,
          detail: t === "OT" ? "Old Testament" : t === "NT" ? "New Testament" : "Deuterocanon",
          kind: "ref" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "section") {
      return (
        [
          "Torah",
          "Pentateuch",
          "History",
          "Wisdom",
          "Poetry",
          "Prophets",
          "Major Prophets",
          "Minor Prophets",
          "Gospels",
          "Acts",
          "Epistles",
          "Pauline Epistles",
          "General Epistles",
          "Apocalyptic",
          "Deuterocanon",
        ] as const
      )
        .filter((s) => s.toLowerCase().startsWith(q))
        .map((s) => ({
          label: s,
          insertText: s.includes(" ") ? `"${s}" ` : `${s} `,
          detail: "canon section",
          kind: "ref" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    return [];
  }

  // 4c. Canonical `has` prefix predicate completion (checked BEFORE generic operator position!)
  // Negated: `has no <partial>` (with space after `no`)
  const hasNoValM = /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)has\s+no\s+([A-Za-z]*)$/i.exec(before);
  if (hasNoValM) {
    const q = hasNoValM[1].toLowerCase();
    const repStart = cursor - hasNoValM[1].length;
    return HAS_NEGATED_COMPLETION_VALUES.filter((x) => x.label.startsWith(q)).map((x) => ({
      label: x.label,
      insertText: `${x.label} `,
      detail: x.detail,
      kind: "keyword" as const,
      replaceStart: repStart,
      replaceEnd: cursor,
    }));
  }

  // Positive (or mid-word `has no` on the way to `has note`): `has <partial>`
  const hasValM = /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)has\s+([A-Za-z]*)$/i.exec(before);
  if (hasValM) {
    const q = hasValM[1].toLowerCase();
    const repStart = cursor - hasValM[1].length;
    const pool = [...HAS_COMPLETION_VALUES, { label: "no", detail: "negate — e.g. has no read" }];
    return pool
      .filter((x) => x.label.startsWith(q))
      .map((x) => ({
        label: x.label,
        insertText: `${x.label} `,
        detail: x.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 4d. Arrow operator position after a passage scope (e.g. `xrefs where NT `, `xrefs where ROM.8 `)
  const arrowLhsPosM = /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)([A-Za-z0-9.*:-]+)\s+$/.exec(before);
  if (
    arrowLhsPosM &&
    !ALL_FIELDS.some((f) => f.toLowerCase() === arrowLhsPosM[1].toLowerCase()) &&
    (arrowLhsPosM[1] === "*" ||
      /^(?:OT|NT|DC|Torah|Wisdom|Prophets|Gospels|Epistles|Deuterocanon|History|Acts|Apocalyptic)$/i.test(arrowLhsPosM[1]) ||
      parseRef(arrowLhsPosM[1]) !== null)
  ) {
    return [
      { label: "->", insertText: "-> ", detail: "directed link to target (includes <->)", kind: "keyword" as const, replaceStart: cursor, replaceEnd: cursor },
      { label: "<->", insertText: "<-> ", detail: "strictly bidirectional link", kind: "keyword" as const, replaceStart: cursor, replaceEnd: cursor },
      { label: "--", insertText: "-- ", detail: "any link in either direction", kind: "keyword" as const, replaceStart: cursor, replaceEnd: cursor },
    ];
  }

  // 5. Operator position: immediately after `<known-field> ` (before typing an operator)
  const opPosM = /\b([A-Za-z]+(?:\[(?:BSB|KJV)\])?)\s+$/.exec(before);
  if (opPosM && ALL_FIELDS.some((f) => f.toLowerCase() === opPosM[1].toLowerCase())) {
    const f = opPosM[1].toLowerCase();
    const ops =
      f === "ref" || f === "from" || f === "to"
        ? [
            { label: "in", insertText: "in ", detail: "inside book, chapter, testament, or pericope" },
            { label: "!=", insertText: "!= ", detail: "outside scope" },
          ]
        : f.startsWith("text")
          ? [
              { label: '~ ""', insertText: '~ ""', detail: "case-insensitive substring match" },
              { label: "~ //i", insertText: "~ //i", detail: "regex match" },
            ]
          : [
              { label: "=", insertText: "= ", detail: "equals (supports * wildcard)" },
              { label: "!=", insertText: "!= ", detail: "does not equal" },
            ];
    return ops.map((o) => ({
      label: o.label,
      insertText: o.insertText,
      detail: o.detail,
      kind: "keyword" as const,
      replaceStart: cursor,
      replaceEnd: cursor,
    }));
  }

  // 5b. Inline `#tag` shorthand in `where` clause position (`artifacts where #`, `verses where ref in ROM and #pn`)
  const whereTagM = /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)(#[A-Za-z0-9_-]*)$/i.exec(before);
  if (whereTagM) {
    const rawTag = whereTagM[1];
    const repStart = cursor - rawTag.length;
    const userTags = (ctx.tags ?? []).map((tag) => ({ tag, count: 0 }));
    return suggestTags(rawTag, repStart, cursor, null, provider, userTags, true).map((item) => ({
      ...item,
      label: `tag = ${item.label}`,
      insertText: `tag = ${item.insertText}`,
    }));
  }

  // 5c. Omitted-operator shorthand completion for non-ref fields (`strongs grace`, `style gold`, `by ai`, `tag pneuma`, `text grace`)
  const omitOpM =
    /(?:^|.*\b(?:where|and|or|not)\s+|.*\(\s*)(strongs|style|rel|by|tag|text(?:\[(?:BSB|KJV)\])?|verified|trusted|status|kind)\s+([^\s()"=<>!~]+)$/i.exec(
      before,
    );
  if (omitOpM) {
    const field = omitOpM[1].toLowerCase();
    const rawVal = omitOpM[2];
    const q = rawVal.toLowerCase();
    const repStart = cursor - rawVal.length;
    if (field === "strongs") {
      const hits = searchStrongsLexicon(q, provider, 6);
      if (hits.length > 0) {
        return hits.map((s) => ({
          label: `= ${s.code} · ${primaryEnglishGloss(s.gloss)}`,
          insertText: `= ${s.code} `,
          detail: `${s.translit} (${s.lemma})`,
          kind: "strongs" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
      }
    } else if (field === "style") {
      const hits = MARK_STYLES.filter((s) => s.startsWith(q));
      if (hits.length > 0) {
        return hits.map((s) => ({
          label: `= ${s}`,
          insertText: `= ${s} `,
          detail: "mark style",
          kind: "style" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
      }
    } else if (field === "rel") {
      const hits = XREF_RELS.filter((r) => r.startsWith(q));
      if (hits.length > 0) {
        return hits.map((r) => ({
          label: `= ${r}`,
          insertText: `= ${r} `,
          detail: "xref relation",
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
      }
    } else if (field === "by") {
      const me = ctx.activeActor ?? "human:reader";
      const defaults = [me, "ai:*", "source:tsk", "human:pastor-mark", "rule:*"];
      const actors = Array.from(new Set([...(ctx.actors ?? []), ...defaults]));
      const hits = actors.filter((a) => a.toLowerCase().includes(q)).slice(0, 6);
      if (hits.length > 0) {
        return hits.map((a) => ({
          label: `= ${a}`,
          insertText: `= ${a} `,
          detail: "strict-blame actor",
          kind: "actor" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
      }
    } else if (field === "tag") {
      const userTags = (ctx.tags ?? []).map((tag) => ({ tag, count: 0 }));
      return suggestTags(rawVal, repStart, cursor, null, provider, userTags, true).map((item) => ({
        ...item,
        label: `= ${item.label}`,
        insertText: `= ${item.insertText}`,
      }));
    } else if (field.startsWith("text")) {
      return [
        {
          label: `~ "${rawVal}"`,
          insertText: `~ "${rawVal}" `,
          detail: "case-insensitive text match",
          kind: "quote" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        },
      ];
    }
  }

  // 6. Field position: right after `where `, `and `, `or `, `not `, or `(`
  const fieldPosM = /(?:\b(?:where|and|or|not)\s+|\(\s*)([A-Za-z]*)$/i.exec(before);
  if (fieldPosM) {
    const q = fieldPosM[1].toLowerCase();
    const repStart = cursor - fieldPosM[1].length;
    const pool = TARGET_FIELDS[target] ?? TARGET_FIELDS.artifacts;
    return pool
      .filter((f) => f.label.toLowerCase().startsWith(q))
      .slice(0, 8)
      .map((f) => ({
        label: f.label,
        insertText: f.insert,
        detail: f.detail,
        kind: "field" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 7. Combinator position: after a completed clause + space (e.g. `verses where ref in ROM `)
  const combM = /\bwhere\s+.+\s+([a-z]*)$/i.exec(before);
  if (combM && !/\blimit\s+\d/i.test(before)) {
    const q = combM[1].toLowerCase();
    const repStart = cursor - combM[1].length;
    const hasGroup = /\bgroup\s+by\b/i.test(before);
    const hasOrder = /\border\s+by\b/i.test(before);
    return [
      ...(!hasGroup && !hasOrder
        ? [
            { label: "and", insertText: "and ", detail: "combine another condition" },
            { label: "or", insertText: "or ", detail: "match either condition" },
          ]
        : []),
      ...(!hasGroup ? [{ label: "group by", insertText: "group by ", detail: "group results by book, by, rel, plan, or date" }] : []),
      ...(!hasOrder ? [{ label: "order by", insertText: "order by ", detail: "sort results by ref, date, by, or book" }] : []),
      { label: "limit", insertText: "limit ", detail: "cap the number of returned results" },
    ]
      .filter((c) => c.label.startsWith(q))
      .map((c) => ({
        label: c.label,
        insertText: c.insertText,
        detail: c.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  return [];
}

export interface InlineCompleteContext {
  readonly tags?: readonly { readonly tag: string; readonly count: number }[];
  readonly chains?: readonly string[];
  readonly plans?: readonly string[];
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

export function completeInlineVerseInput(
  input: string,
  cursor: number,
  verseRef: string,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
  context: InlineCompleteContext = {},
): readonly CompletionItem[] {
  const before = input.slice(0, cursor);

  // 1. Slash command palette at start of input (`/`, `/m`, `/x`, `/t`, `/c`, `/n`)
  const slashM = /^\/([a-z]*)$/i.exec(before);
  if (slashM) {
    const q = slashM[1].toLowerCase();
    const firstVerse = expandRefToVerses(verseRef, provider.chapterVerseCount)[0];
    const samplePhrase = provider
      .getVerse(firstVerse)
      ?.text[activeTranslation].split(/[,;:.!?—]+/)
      .map((c) => c.trim())
      .find((c) => c.length >= 6 && c.length <= 36);
    const topXrefs = provider.suggestXrefs?.(verseRef) ?? [];
    const topTopics = provider.suggestTopicsForRef?.(verseRef) ?? [];
    const tagPreview =
      topTopics.length > 0
        ? topTopics.slice(0, 3).join(", ")
        : context.tags && context.tags.length > 0
          ? context.tags.slice(0, 3).map((t) => t.tag).join(", ")
          : null;

    return [
      {
        label: "/mark",
        insertText: 'mark blue "',
        detail: samplePhrase ? `Highlight phrase (e.g. "${samplePhrase}")` : "Highlight a phrase or verse",
        kind: "style" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/xref",
        insertText: "-> ",
        detail:
          topXrefs.length > 0
            ? `Link cross-ref (e.g. ${topXrefs.slice(0, 2).map((x) => x.ref).join(", ")})`
            : "Link a cross-reference with grab-bcv autocomplete",
        kind: "ref" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/tag",
        insertText: "#",
        detail: tagPreview ? `Add #tag (${tagPreview})` : "Add a #tag to this note",
        kind: "keyword" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/chain",
        insertText: "chain ",
        detail:
          context.chains && context.chains.length > 0
            ? `Append to chain (${context.chains[0]})`
            : "Add passage to a cross-reference chain",
        kind: "keyword" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/read",
        insertText: "read 2026-12-15",
        detail: "Log today as read (optionally add [plan \"...\"])",
        kind: "keyword" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/blame",
        insertText: "[by ",
        detail: "Attribute note/mark to another author or source",
        kind: "actor" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
    ].filter((c) => c.label.slice(1).startsWith(q));
  }

  // 2. `#tag` autocomplete anywhere in the input (reuses study tags + passage-specific route.bible topics!)
  const tagM = /(?:^|\s)(#[A-Za-z0-9_-]*)$/.exec(before);
  if (tagM) {
    const repStart = cursor - tagM[1].length;
    const matches = suggestTags(tagM[1], repStart, cursor, verseRef, provider, context.tags ?? [], true);
    if (matches.length > 0) return matches;
  }

  // 3. `chain ` autocomplete (existing chains in the file!)
  const chainM = /^chain\s+"?([^"]*)$/i.exec(before);
  if (chainM && context.chains && context.chains.length > 0) {
    const q = chainM[1].toLowerCase();
    const repStart = before.toLowerCase().indexOf("chain ") + 6;
    return context.chains
      .filter((name) => name.toLowerCase().includes(q))
      .slice(0, 6)
      .map((name) => ({
        label: `"${name}"`,
        insertText: `"${name}"`,
        detail: `append ${verseRef} to chain`,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 4. Only trigger structured syntax completions on explicit triggers (never hijack plain prose!)
  const hasExplicitTrigger =
    /^(mark|xref|note|read)\b/i.test(before) ||
    /(?:->|<->|\[\[|\[)/.test(before);
  if (!hasExplicitTrigger) return [];

  const synthetic = `@${verseRef}\n  ${input}`;
  const offset = verseRef.length + 4;
  const parsedChap = parseRef(verseRef);
  const currentChapter =
    parsedChap && parsedChap.chapter !== null ? `${parsedChap.book}.${parsedChap.chapter}` : undefined;
  return completeScript(synthetic, offset + cursor, activeTranslation, provider, {
    currentChapter,
    tags: context.tags,
    plans: context.plans,
  }).map((item) => ({
    ...item,
    replaceStart: Math.max(0, item.replaceStart - offset),
    replaceEnd: Math.max(0, item.replaceEnd - offset),
  }));
}
