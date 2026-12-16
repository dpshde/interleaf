import {
  BOOK_BY_CODE,
  BOOKS,
  expandRefToVerses,
  parseRef,
  type Translation,
} from "./bible";
import { MARK_STYLES, XREF_RELS } from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";

export interface CompletionItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly kind: "keyword" | "ref" | "style" | "strongs" | "actor" | "field" | "quote";
  readonly replaceStart: number;
  readonly replaceEnd: number;
}

function primaryEnglishGloss(gloss: string): string {
  return gloss.split(",")[0]?.trim() || gloss;
}

export function completeScript(
  source: string,
  cursor: number,
  activeTranslation: Translation,
  provider: StudyProvider = emptyStudyProvider,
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
      { label: "tr ", detail: "optional translation code (BSB, ESV, KJV...)" },
      { label: 'plan ""', detail: 'optional plan context (e.g. plan "Church 2026")' },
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
        label: `${primaryEnglishGloss(s.gloss)} · ${s.code}`,
        insertText: s.code,
        detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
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
    return [
      { label: "@ROM.8.1", detail: "anchor a verse or cross-chapter range" },
      { label: 'chain ""', detail: "ordered cross-reference chain" },
      { label: 'rule ""', detail: "declarative Strong's / pattern highlight rule" },
      { label: "by human:dylan", detail: "strict-blame document actor" },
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

export interface QueryCompleteContext {
  readonly tags?: readonly string[];
  readonly actors?: readonly string[];
  readonly plans?: readonly string[];
  readonly dates?: readonly string[];
  readonly entities?: readonly string[];
}

const TARGET_FIELDS: Readonly<Record<string, ReadonlyArray<{ readonly label: string; readonly insert: string; readonly detail: string }>>> = {
  verses: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | book | chapter | pericope" },
    { label: "strongs =", insert: "strongs = ", detail: "Greek/Hebrew Strong's number (G5485, H2617)" },
    { label: "has =", insert: "has = ", detail: "read | note | mark | xref | ai" },
    { label: 'text ~ ""', insert: 'text ~ ""', detail: "case-insensitive substring match" },
    { label: "text ~ //i", insert: "text ~ //i", detail: "regex on active translation" },
    { label: "text[KJV] ~", insert: 'text[KJV] ~ ""', detail: "search specifically in KJV" },
    { label: "entity =", insert: 'entity = "', detail: 'biblical entity ("Spirit", "David", "God")' },
    { label: "testament =", insert: "testament = ", detail: "OT | NT" },
    { label: "section =", insert: "section = ", detail: "Torah | Wisdom | Prophets | Gospels | Epistles" },
    { label: "not ", insert: "not ", detail: "negate next condition" },
  ],
  xrefs: [
    { label: "from in", insert: "from in ", detail: "source passage scope (NT, ROM, ROM.8)" },
    { label: "to in", insert: "to in ", detail: "target passage scope (OT, ISA, PSA)" },
    { label: "rel =", insert: "rel = ", detail: "quotes | alludes | fulfills | parallel | contrasts | see" },
    { label: "by =", insert: "by = ", detail: "human:dylan | ai:* | source:tsk" },
    { label: "verified =", insert: "verified = ", detail: "none | human:dylan" },
    { label: "trusted =", insert: "trusted = ", detail: "true | false" },
  ],
  marks: [
    { label: "style =", insert: "style = ", detail: "gold | blue | green | pink | purple | orange | underline" },
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | PSA.51" },
    { label: "tag =", insert: "tag = ", detail: "#justification | #chesed | #spirit" },
    { label: "tr =", insert: "tr = ", detail: "BSB | KJV | ESV (source translation of quote)" },
    { label: "by =", insert: "by = ", detail: "human:dylan | ai:* | rule:*" },
    { label: "verified =", insert: "verified = ", detail: "none | human:dylan" },
    { label: "text ~", insert: 'text ~ ""', detail: "match highlighted verse or quote text" },
  ],
  notes: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | ROM.8" },
    { label: "tag =", insert: "tag = ", detail: "#justification | #overview | #intro" },
    { label: 'text ~ ""', insert: 'text ~ ""', detail: "search note prose" },
    { label: "by =", insert: "by = ", detail: "human:dylan | ai:* | human:pastor-mark" },
    { label: "verified =", insert: "verified = ", detail: "none | human:dylan" },
    { label: "date =", insert: "date = ", detail: "2026-* | 2026-12-15" },
  ],
  reads: [
    { label: "ref in", insert: "ref in ", detail: "OT | NT | ROM | PSA" },
    { label: "date =", insert: "date = ", detail: "2026-* | 2025-* | YYYY-MM-DD" },
    { label: "plan =", insert: 'plan = "', detail: 'reading plan name (e.g. "Church 2026")' },
    { label: "tr =", insert: "tr = ", detail: "BSB | KJV | ESV (translation read)" },
    { label: "by =", insert: "by = ", detail: "human:dylan" },
  ],
  artifacts: [
    { label: "by =", insert: "by = ", detail: "human:dylan | ai:* | source:tsk" },
    { label: "verified =", insert: "verified = ", detail: "none | human:dylan" },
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

  // 1. Target position (beginning of query, e.g. "v", "xr", "re", "ma")
  const startM = /^([a-z]+)$/i.exec(before);
  if (startM) {
    const q = startM[1].toLowerCase();
    const targets = [
      { label: "verses where", insertText: "verses where ", detail: "search Scripture text, Strong's & has" },
      { label: "marks where", insertText: "marks where ", detail: "filter static + computed rule highlights" },
      { label: "xrefs where", insertText: "xrefs where ", detail: "filter cross-references (from/to/rel)" },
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
  const targetM = /^(artifacts|marks|xrefs|notes|reads|verses|chains)\b/i.exec(before);
  if (!targetM) return [];
  const target = targetM[1].toLowerCase();
  const afterTarget = before.slice(targetM[0].length);

  // 2. Immediately after `<target> ` -> suggest `where ` or `group by `
  const postTargetM = /^\s+([a-z]*)$/i.exec(afterTarget);
  if (postTargetM) {
    const q = postTargetM[1].toLowerCase();
    const repStart = cursor - postTargetM[1].length;
    return [
      { label: "where", insertText: "where ", detail: "filter results with declarative conditions" },
      { label: "group by", insertText: "group by ", detail: "group results by book, by, rel, plan, or date" },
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

  // 3. After `group by <prefix>`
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
        insertText: g.label,
        detail: g.detail,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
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
      return provider.strongsLexicon
        .filter(
          (s) =>
            s.code.toLowerCase().includes(q) ||
            s.translit.toLowerCase().includes(q) ||
            s.gloss.toLowerCase().includes(q),
        )
        .slice(0, 8)
        .map((s) => ({
          label: `${primaryEnglishGloss(s.gloss)} · ${s.code}`,
          insertText: `${s.code} `,
          detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
          kind: "strongs" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (op === "in" || field === "ref" || field === "from" || field === "to") {
      const scopes: Array<{ label: string; insert: string; detail: string }> = [
        { label: "OT", insert: "OT ", detail: "Old Testament" },
        { label: "NT", insert: "NT ", detail: "New Testament" },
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
      return [
        { label: "note", detail: "verses with a margin note" },
        { label: "mark", detail: "verses with a highlight" },
        { label: "xref", detail: "verses with a cross-reference" },
        { label: "read", detail: "verses you actually read" },
        { label: "ai", detail: "verses with an AI suggestion" },
        { label: "unverified", detail: "verses with unverified AI items" },
      ]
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

    if (field === "by") {
      const defaults = ["human:dylan", "ai:*", "source:tsk", "human:pastor-mark", "rule:*"];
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
      return [
        { label: "none", detail: "unverified items" },
        { label: "human:dylan", detail: "verified by human:dylan" },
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
      return (ctx.tags ?? [])
        .filter((t) => t.toLowerCase().includes(q))
        .slice(0, 8)
        .map((t) => ({
          label: t,
          insertText: `${t} `,
          detail: "study tag",
          kind: "keyword" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "plan") {
      const plans = Array.from(new Set([...(ctx.plans ?? []), "Church 2026"]));
      return plans
        .filter((p) => p.toLowerCase().includes(q))
        .slice(0, 6)
        .map((p) => ({
          label: `"${p}"`,
          insertText: `"${p}" `,
          detail: "reading plan",
          kind: "quote" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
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
      const ents = Array.from(new Set([...(ctx.entities ?? []), "God", "Spirit", "Jesus", "Christ", "David"]));
      return ents
        .filter((e) => e.toLowerCase().includes(q))
        .slice(0, 8)
        .map((e) => ({
          label: `"${e}"`,
          insertText: `"${e}" `,
          detail: "biblical entity",
          kind: "quote" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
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
      return (["OT", "NT"] as const)
        .filter((t) => t.toLowerCase().startsWith(q))
        .map((t) => ({
          label: t,
          insertText: `${t} `,
          detail: t === "OT" ? "Old Testament" : "New Testament",
          kind: "ref" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    if (field === "section") {
      return (["Torah", "History", "Wisdom", "Prophets", "Gospels", "Acts", "Epistles", "Apocalyptic"] as const)
        .filter((s) => s.toLowerCase().startsWith(q))
        .map((s) => ({
          label: s,
          insertText: `${s} `,
          detail: "canon section",
          kind: "ref" as const,
          replaceStart: repStart,
          replaceEnd: cursor,
        }));
    }

    return [];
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

  // 6. Field position: right after `where `, `and `, `or `, `not `, or `(`
  const fieldPosM = /(?:where|and|or|not|\()\s*([A-Za-z]*)$/i.exec(before);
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
  if (combM && !/\bgroup\s+by\b/i.test(before)) {
    const q = combM[1].toLowerCase();
    const repStart = cursor - combM[1].length;
    return [
      { label: "and", insertText: "and ", detail: "combine another condition" },
      { label: "or", insertText: "or ", detail: "match either condition" },
      { label: "group by", insertText: "group by ", detail: "group results by book, by, rel, plan, or date" },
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
}

export type InlineIntent = "note" | "mark" | "xref" | "chain" | "read" | null;

export function detectInlineIntent(input: string): InlineIntent {
  const t = input.trim();
  if (!t || t.startsWith("/")) return null;
  if (/^mark\b/i.test(t)) return "mark";
  if (/^(xref\b|->|<->)/i.test(t)) return "xref";
  if (/^chain\b/i.test(t)) return "chain";
  if (/^read\b/i.test(t)) return "read";
  return "note";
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
        detail: "Link a cross-reference with grab-bcv autocomplete",
        kind: "ref" as const,
        replaceStart: 0,
        replaceEnd: cursor,
      },
      {
        label: "/tag",
        insertText: "#",
        detail:
          context.tags && context.tags.length > 0
            ? `Reuse #tag (${context.tags.slice(0, 3).map((t) => t.tag).join(", ")})`
            : "Add a #tag to this note",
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

  // 2. `#tag` autocomplete anywhere in the input (reuses existing study tags!)
  const tagM = /(?:^|\s)(#[A-Za-z0-9_-]*)$/.exec(before);
  if (tagM && context.tags && context.tags.length > 0) {
    const prefix = tagM[1].toLowerCase();
    const repStart = cursor - tagM[1].length;
    const matches = context.tags
      .filter((t) => t.tag.toLowerCase().startsWith(prefix))
      .slice(0, 6)
      .map((t) => ({
        label: t.tag,
        insertText: `${t.tag} `,
        detail: `used ${t.count}× in study`,
        kind: "keyword" as const,
        replaceStart: repStart,
        replaceEnd: cursor,
      }));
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
  return completeScript(synthetic, offset + cursor, activeTranslation, provider).map((item) => ({
    ...item,
    replaceStart: Math.max(0, item.replaceStart - offset),
    replaceEnd: Math.max(0, item.replaceEnd - offset),
  }));
}
