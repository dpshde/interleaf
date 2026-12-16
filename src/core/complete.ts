import {
  BOOK_BY_CODE,
  BOOKS,
  expandRefToVerses,
  parseRef,
  type Translation,
} from "./bible";
import { MARK_STYLES, XREF_RELS } from "./parser";
import { defaultStudyProvider, type StudyProvider } from "./provider";

export interface CompletionItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly kind: "keyword" | "ref" | "style" | "strongs" | "actor" | "field" | "quote";
  readonly replaceStart: number;
  readonly replaceEnd: number;
}

export function completeScript(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider = defaultStudyProvider,
): readonly CompletionItem[] {
  const before = source.slice(0, cursor);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineText = before.slice(lineStart);

  let currentRef: string | null = null;
  const prevLines = before.slice(0, lineStart).split("\n");
  for (let i = prevLines.length - 1; i >= 0; i--) {
    const t = prevLines[i].trim();
    if (t.startsWith("@")) {
      currentRef = parseRef(t.slice(1))?.canonical ?? null;
      break;
    }
    if (/^(chain|rule)\s+"/.test(t)) break;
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
      const actors =
        byM[1] === "verified"
          ? ["human:dylan 2026-12-15", "human:pastor-mark 2026-12-15"]
          : ["human:dylan", "human:pastor-mark", "source:tsk", "ai:gemini-4-neon", "ai:claude-sonnet-4"];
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

    const keys = [
      { label: "by ", detail: "actor (human:/source:/ai:)" },
      { label: "verified ", detail: "human:<id> YYYY-MM-DD" },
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

  // 2. Strong's completion
  const strongsM = /strongs\s*=\s*([A-Za-z0-9]*)$/i.exec(lineText);
  if (strongsM) {
    const q = strongsM[1].toLowerCase();
    const repStart = cursor - strongsM[1].length;
    return provider.strongsLexicon
      .filter(
        (s) =>
          s.code.toLowerCase().includes(q) ||
          s.translit.toLowerCase().includes(q) ||
          s.gloss.toLowerCase().includes(q),
      )
      .slice(0, 8)
      .map((s) => ({
        label: `${s.code} · ${s.translit}`,
        insertText: s.code,
        detail: `${s.lemma} — ${s.gloss}`,
        kind: "strongs" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  // 3. `where ` query field completion
  const whereM = /^\s+where\s+.*?(?:^|\s|and\s+|or\s+)([A-Za-z]*)$/i.exec(lineText);
  if (whereM && !/(?:=|!=|~|\bin\s+)\S*$/i.test(lineText)) {
    const prefix = whereM[1].toLowerCase();
    const repStart = cursor - whereM[1].length;
    const fields = [
      { label: "ref in ", detail: "OT | NT | ROM | ISA.52.13-53.12" },
      { label: "strongs = ", detail: "Strong's code (G5485, H2617...)" },
      { label: "entity = ", detail: 'Entity ("God", "Spirit", "David")' },
      { label: 'text ~ ""', detail: "Substring match on active translation" },
      { label: "text ~ //i", detail: "Regex on active translation" },
      { label: "has = ", detail: "note | mark | xref | ai" },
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

  // 4. Bible ref completion
  const refTrigger = /(?:@|(?:->|<->|,)\s+|\[\[|\bin\s+)([1-3]?[A-Za-z0-9.]*)$/.exec(lineText);
  if (refTrigger) {
    const q = refTrigger[1].toLowerCase();
    const repStart = cursor - refTrigger[1].length;
    const items: CompletionItem[] = [];
    for (const chap of provider.loadedChapters) {
      const book = BOOK_BY_CODE.get(chap.split(".")[0]);
      if (
        chap.toLowerCase().startsWith(q) ||
        book?.name.toLowerCase().startsWith(q) ||
        book?.code.toLowerCase().startsWith(q)
      ) {
        items.push({
          label: `${chap}.1`,
          insertText: `${chap}.1`,
          detail: `${book?.name ?? chap} ch. ${chap.split(".")[1]}`,
          kind: "ref",
          replaceStart: repStart,
          replaceEnd: cursor,
        });
      }
      if (items.length >= 8) break;
    }
    if (q.length >= 1) {
      for (const b of BOOKS) {
        if (items.length >= 8) break;
        if (
          (b.code.toLowerCase().startsWith(q) || b.name.toLowerCase().startsWith(q)) &&
          !items.some((x) => x.label.startsWith(`${b.code}.`))
        ) {
          items.push({
            label: `${b.code}.1.1`,
            insertText: `${b.code}.1.1`,
            detail: `${b.name} (${b.testament} · ${b.section})`,
            kind: "ref",
            replaceStart: repStart,
            replaceEnd: cursor,
          });
        }
      }
    }
    return items.slice(0, 8);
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
        .filter((c) => c.length >= 6 && c.length <= 48 && c.toLowerCase().includes(q))
        .slice(0, 6)
        .map((c) => ({
          label: `"${c}"`,
          insertText: `${c}"`,
          detail: `${activeTranslation} phrase from ${firstVerse}`,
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
    return ["human:dylan", "human:pastor-mark", "source:tsk", "ai:gemini-4-neon", "ai:claude-sonnet-4"]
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

  // 7. Indented statement keywords inside @REF
  const indentKw = /^\s+([a-z]*)$/.exec(lineText);
  if (indentKw && currentRef) {
    const q = indentKw[1].toLowerCase();
    const repStart = cursor - indentKw[1].length;
    return [
      { label: "mark ", detail: 'mark <style> ["phrase"] [#tag]' },
      { label: "xref -> ", detail: "directed cross-reference" },
      { label: "xref <-> ", detail: "bidirectional cross-reference" },
      { label: 'note ""', detail: "single-line note" },
      { label: "note:\n    - ", detail: "multi-line outline note" },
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
    return [
      { label: "@ROM.8.1", detail: "anchor a verse or cross-chapter range" },
      { label: 'chain ""', detail: "ordered cross-reference chain" },
      { label: 'rule ""', detail: "declarative Strong's / pattern highlight rule" },
      { label: "by human:dylan", detail: "strict-blame document actor" },
      { label: "translation BSB", detail: "translation context (BSB | KJV)" },
      { label: "v11n eng", detail: "versification (eng | org | lxx)" },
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

export function completeQuery(
  query: string,
  cursor: number,
  provider: StudyProvider = defaultStudyProvider,
): readonly CompletionItem[] {
  const before = query.slice(0, cursor);

  const startM = /^([a-z]*)$/i.exec(before);
  if (startM) {
    const q = startM[1].toLowerCase();
    return [
      { label: "verses where ", detail: "search Scripture + Strong's + has" },
      { label: "marks where ", detail: "filter static + computed marks" },
      { label: "xrefs where ", detail: "filter cross-references (from/to/rel)" },
      { label: "notes where ", detail: "filter margin notes & outlines" },
      { label: "artifacts where ", detail: "filter all marks, xrefs & notes" },
      { label: "chains", detail: "list named cross-reference chains" },
    ]
      .filter((t) => t.label.startsWith(q))
      .map((t) => ({
        label: t.label.trim(),
        insertText: t.label,
        detail: t.detail,
        kind: "keyword" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      }));
  }

  const strongsM = /strongs\s*=\s*([A-Za-z0-9]*)$/i.exec(before);
  if (strongsM) {
    const q = strongsM[1].toLowerCase();
    const repStart = cursor - strongsM[1].length;
    return provider.strongsLexicon
      .filter(
        (s) =>
          s.code.toLowerCase().includes(q) ||
          s.translit.toLowerCase().includes(q) ||
          s.gloss.toLowerCase().includes(q),
      )
      .slice(0, 7)
      .map((s) => ({
        label: `${s.code} · ${s.translit}`,
        insertText: s.code,
        detail: `${s.lemma} — ${s.gloss}`,
        kind: "strongs" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  const inM = /\bin\s+([A-Za-z0-9.]*)$/i.exec(before);
  if (inM) {
    const q = inM[1].toLowerCase();
    const repStart = cursor - inM[1].length;
    const scopes = ["OT", "NT", "Torah", "Wisdom", "Prophets", "Gospels", "Epistles", "ROM", "ROM.8", "PSA", "ISA", "GEN", "JHN", "GAL", "REV"];
    return scopes
      .filter((s) => s.toLowerCase().startsWith(q))
      .slice(0, 8)
      .map((s) => ({
        label: s,
        insertText: s,
        detail: "scope",
        kind: "ref" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  const fieldM = /(?:where|and|or)\s+([A-Za-z]*)$/i.exec(before);
  if (fieldM) {
    const q = fieldM[1].toLowerCase();
    const repStart = cursor - fieldM[1].length;
    return [
      { label: "by = ", detail: "human:dylan | ai:* | source:tsk" },
      { label: "verified = none", detail: "unverified items" },
      { label: "strongs = ", detail: "Greek/Hebrew Strong's number" },
      { label: "has = ", detail: "note | mark | xref | ai" },
      { label: "ref in ", detail: "OT | NT | ROM | ISA.52.13-53.12" },
      { label: "from in ", detail: "xref source scope" },
      { label: "to in ", detail: "xref target scope" },
      { label: "style = ", detail: "gold | blue | green | pink | underline" },
      { label: 'text ~ ""', detail: "substring match on active translation" },
      { label: "text ~ //i", detail: "regex on active translation" },
      { label: "text[KJV] ~ //i", detail: "regex on KJV text" },
      { label: 'entity = ""', detail: 'entity ("God", "Spirit", "David")' },
    ]
      .filter((f) => f.label.toLowerCase().startsWith(q))
      .slice(0, 8)
      .map((f) => ({
        label: f.label.trim(),
        insertText: f.label,
        detail: f.detail,
        kind: "field" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
  }

  return [];
}

export function completeInlineVerseInput(
  input: string,
  cursor: number,
  verseRef: string,
  activeTranslation: Translation,
  provider: StudyProvider = defaultStudyProvider,
): readonly CompletionItem[] {
  const synthetic = `@${verseRef}\n  ${input}`;
  const offset = verseRef.length + 4;
  return completeScript(synthetic, offset + cursor, activeTranslation, provider).map((item) => ({
    ...item,
    replaceStart: Math.max(0, item.replaceStart - offset),
    replaceEnd: Math.max(0, item.replaceEnd - offset),
  }));
}
