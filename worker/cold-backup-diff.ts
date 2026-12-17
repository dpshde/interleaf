/**
 * Semantic `.leaf` diff & human-readable Git commit message generator for
 * automatic `UserLeafDO` cold-storage backups.
 *
 * Compares parsed `.leaf` ASTs (ignoring pure formatting noise such as tag
 * ordering, whitespace, or block/statement ordering) so:
 * 1. Formatting-only diffs never trigger spurious commits.
 * 2. Every backup commit displays a concise `<= 72`-char subject line plus an
 *    itemized body describing the actual study changes (reads, marks, notes,
 *    xrefs, chains, rules, and library metadata).
 */

import { parseDocumentWasm, type WorkerArtifact, type WorkerParsedDoc } from "./wasm";

const BOOK_SHORT: Record<string, string> = {
  GEN: "Gen", EXO: "Exod", LEV: "Lev", NUM: "Num", DEU: "Deut",
  JOS: "Josh", JDG: "Judg", RUT: "Ruth", "1SA": "1 Sam", "2SA": "2 Sam",
  "1KI": "1 Kgs", "2KI": "2 Kgs", "1CH": "1 Chr", "2CH": "2 Chr",
  EZR: "Ezra", NEH: "Neh", EST: "Esth", JOB: "Job", PSA: "Ps",
  PRO: "Prov", ECC: "Eccl", SNG: "Song", ISA: "Isa", JER: "Jer",
  LAM: "Lam", EZK: "Ezek", DAN: "Dan", HOS: "Hos", JOL: "Joel",
  AMO: "Amos", OBA: "Obad", JON: "Jonah", MIC: "Mic", NAM: "Nah",
  HAB: "Hab", ZEP: "Zeph", HAG: "Hag", ZEC: "Zech", MAL: "Mal",
  MAT: "Matt", MRK: "Mark", LUK: "Luke", JHN: "John", ACT: "Acts",
  ROM: "Rom", "1CO": "1 Cor", "2CO": "2 Cor", GAL: "Gal", EPH: "Eph",
  PHP: "Phil", COL: "Col", "1TH": "1 Thess", "2TH": "2 Thess",
  "1TI": "1 Tim", "2TI": "2 Tim", TIT: "Titus", PHM: "Phlm",
  HEB: "Heb", JAS: "Jas", "1PE": "1 Pet", "2PE": "2 Pet",
  "1JN": "1 John", "2JN": "2 John", "3JN": "3 John", JUD: "Jude", REV: "Rev",
};

const MAX_SUBJECT_LEN = 72;
const MAX_BODY_LINES = 25;

type MarkArtifact = Extract<WorkerArtifact, { kind: "mark" }>;
type NoteArtifact = Extract<WorkerArtifact, { kind: "note" }>;
type ReadArtifact = Extract<WorkerArtifact, { kind: "read" }>;
type XrefArtifact = Extract<WorkerArtifact, { kind: "xref" }>;
type ChainDef = WorkerParsedDoc["chains"][number];
type RuleDef = WorkerParsedDoc["rules"][number];

export interface HeaderChange {
  field: "title" | "by" | "v11n";
  before: string;
  after: string;
}

export interface LeafCommitDiff {
  isInitial: boolean;
  headerChanges: HeaderChange[];
  readsAdded: ReadArtifact[];
  readsRemoved: ReadArtifact[];
  marksAdded: MarkArtifact[];
  marksUpdated: Array<{ before: MarkArtifact; after: MarkArtifact }>;
  marksRemoved: MarkArtifact[];
  notesAdded: NoteArtifact[];
  notesUpdated: Array<{ before: NoteArtifact; after: NoteArtifact }>;
  notesRemoved: NoteArtifact[];
  xrefsAdded: XrefArtifact[];
  xrefsRemoved: XrefArtifact[];
  chainsAdded: ChainDef[];
  chainsUpdated: Array<{ before: ChainDef; after: ChainDef }>;
  chainsRemoved: ChainDef[];
  rulesAdded: RuleDef[];
  rulesUpdated: Array<{ before: RuleDef; after: RuleDef }>;
  rulesRemoved: RuleDef[];
  totalChanges: number;
}

function normTags(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().toLowerCase();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  out.sort();
  return out;
}

function normNoteText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function normQuote(quote: string | null | undefined): string {
  return quote ? quote.replace(/\s+/g, " ").trim() : "";
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return "…";
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function noteExcerpt(text: string, maxLen = 48): string {
  const firstLine =
    text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim().replace(/^[-*•]+\s+/, ""))
      .find((l) => l.length > 0) ?? "";
  return truncateText(firstLine.replace(/\s+/g, " "), maxLen);
}

/** Formats canonical USFM references like `ROM.8.28` or `1CO.5.3-5` into `Rom 8:28`, `1 Cor 5:3-5`. */
export function formatReadableRef(rawRef: string): string {
  const ref = rawRef.trim().toUpperCase();
  // Cross-chapter verse range within one book: JOS.3.1-5.12
  const crossCh = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)-(\d+)\.(\d+)$/.exec(ref);
  if (crossCh) {
    const book = BOOK_SHORT[crossCh[1]!] ?? crossCh[1]!;
    return `${book} ${crossCh[2]}:${crossCh[3]}-${crossCh[4]}:${crossCh[5]}`;
  }
  // Same-chapter verse range: ROM.5.3-5
  const verseRange = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)-(\d+)$/.exec(ref);
  if (verseRange) {
    const book = BOOK_SHORT[verseRange[1]!] ?? verseRange[1]!;
    return `${book} ${verseRange[2]}:${verseRange[3]}-${verseRange[4]}`;
  }
  // Single verse: ROM.8.28
  const singleVerse = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)$/.exec(ref);
  if (singleVerse) {
    const book = BOOK_SHORT[singleVerse[1]!] ?? singleVerse[1]!;
    return `${book} ${singleVerse[2]}:${singleVerse[3]}`;
  }
  // Chapter range: GAL.1-2
  const chRange = /^([1-3]?[A-Z]{2,3})\.(\d+)-(\d+)$/.exec(ref);
  if (chRange) {
    const book = BOOK_SHORT[chRange[1]!] ?? chRange[1]!;
    return `${book} ${chRange[2]}-${chRange[3]}`;
  }
  // Whole chapter: ROM.8
  const singleCh = /^([1-3]?[A-Z]{2,3})\.(\d+)$/.exec(ref);
  if (singleCh) {
    const book = BOOK_SHORT[singleCh[1]!] ?? singleCh[1]!;
    return `${book} ${singleCh[2]}`;
  }
  // Whole book: PHM
  if (BOOK_SHORT[ref]) return BOOK_SHORT[ref]!;
  return ref.replace(/\./g, " ");
}

/**
 * Collapses consecutive chapter refs (`GEN.1`, `GEN.2`, `GEN.3` -> `Gen 1-3`)
 * and consecutive same-chapter verse refs (`ROM.8.1`, `ROM.8.2` -> `Rom 8:1-2`).
 */
export function collapseReadableRefs(rawRefs: readonly string[]): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const r of rawRefs) {
    const u = r.trim().toUpperCase();
    if (u && !seen.has(u)) {
      seen.add(u);
      unique.push(u);
    }
  }
  if (unique.length <= 1) return unique.map(formatReadableRef);

  const out: string[] = [];
  let i = 0;
  while (i < unique.length) {
    const cur = unique[i]!;
    const chMatch = /^([1-3]?[A-Z]{2,3})\.(\d+)$/.exec(cur);
    if (chMatch) {
      const book = chMatch[1]!;
      const startCh = Number(chMatch[2]);
      let endCh = startCh;
      while (i + 1 < unique.length) {
        const nextMatch = /^([1-3]?[A-Z]{2,3})\.(\d+)$/.exec(unique[i + 1]!);
        if (nextMatch && nextMatch[1] === book && Number(nextMatch[2]) === endCh + 1) {
          endCh++;
          i++;
        } else {
          break;
        }
      }
      const label = BOOK_SHORT[book] ?? book;
      out.push(endCh > startCh ? `${label} ${startCh}-${endCh}` : `${label} ${startCh}`);
      i++;
      continue;
    }

    const vMatch = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)$/.exec(cur);
    if (vMatch) {
      const book = vMatch[1]!;
      const ch = Number(vMatch[2]);
      const startV = Number(vMatch[3]);
      let endV = startV;
      while (i + 1 < unique.length) {
        const nextMatch = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)$/.exec(unique[i + 1]!);
        if (
          nextMatch &&
          nextMatch[1] === book &&
          Number(nextMatch[2]) === ch &&
          Number(nextMatch[3]) === endV + 1
        ) {
          endV++;
          i++;
        } else {
          break;
        }
      }
      const label = BOOK_SHORT[book] ?? book;
      out.push(endV > startV ? `${label} ${ch}:${startV}-${endV}` : `${label} ${ch}:${startV}`);
      i++;
      continue;
    }

    out.push(formatReadableRef(cur));
    i++;
  }
  return out;
}

function summarizeRefList(rawRefs: readonly string[], maxShow = 3): string {
  const collapsed = collapseReadableRefs(rawRefs);
  if (collapsed.length === 0) return "";
  if (collapsed.length <= maxShow) return collapsed.join(", ");
  const shown = collapsed.slice(0, maxShow).join(", ");
  return `${shown}, +${collapsed.length - maxShow}`;
}

function markSig(m: MarkArtifact): string {
  return [
    m.ref,
    m.style,
    normQuote(m.quote),
    m.tr ?? "",
    normTags(m.tags).join(","),
    m.blame.by,
    m.blame.verifiedBy ?? "",
    m.blame.verifiedDate ?? "",
    m.blame.date ?? "",
  ].join("|");
}

function markIdentity(m: MarkArtifact): string {
  return [m.ref, normQuote(m.quote), m.tr ?? "", m.blame.by].join("|");
}

function noteSig(n: NoteArtifact): string {
  return [
    n.ref,
    normNoteText(n.text),
    normTags(n.tags).join(","),
    n.blame.by,
    n.blame.verifiedBy ?? "",
    n.blame.verifiedDate ?? "",
    n.blame.date ?? "",
  ].join("|");
}

function noteIdentity(n: NoteArtifact): string {
  return `${n.ref}|${n.blame.by}`;
}

function readSig(r: ReadArtifact): string {
  return [r.ref, r.date, r.plan ?? "", r.tr ?? "", r.blame.by, r.blame.verifiedBy ?? ""].join("|");
}

function xrefSig(x: XrefArtifact): string {
  return [
    x.from,
    x.bidirectional ? "<->" : "->",
    x.to,
    x.rel || "see",
    x.blame.by,
    x.blame.verifiedBy ?? "",
    x.blame.verifiedDate ?? "",
    x.blame.date ?? "",
  ].join("|");
}

function chainKey(c: ChainDef): string {
  return `${c.name}|${c.blame.by}`;
}

function chainSig(c: ChainDef): string {
  return [
    c.name,
    c.rel || "see",
    c.refs.join("->"),
    c.blame.by,
    c.blame.verifiedBy ?? "",
    c.blame.verifiedDate ?? "",
    c.blame.date ?? "",
  ].join("|");
}

function ruleKey(r: RuleDef): string {
  return `${r.name}|${r.blame.by}`;
}

function ruleSig(r: RuleDef): string {
  return [
    r.name,
    r.whereExpr.trim(),
    r.style ?? "",
    normTags(r.tags).join(","),
    normTags(r.applyTags).join(","),
    r.blame.by,
    r.blame.verifiedBy ?? "",
    r.blame.verifiedDate ?? "",
    r.blame.date ?? "",
  ].join("|");
}

function pairUpdates<T>(
  removed: T[],
  added: T[],
  identityFn: (item: T) => string,
): {
  remainingRemoved: T[];
  remainingAdded: T[];
  updated: Array<{ before: T; after: T }>;
} {
  const remById = new Map<string, T[]>();
  const addById = new Map<string, T[]>();
  for (const r of removed) {
    const k = identityFn(r);
    const list = remById.get(k);
    if (list) list.push(r);
    else remById.set(k, [r]);
  }
  for (const a of added) {
    const k = identityFn(a);
    const list = addById.get(k);
    if (list) list.push(a);
    else addById.set(k, [a]);
  }

  const matchedRemoved = new Set<T>();
  const matchedAdded = new Set<T>();
  const updated: Array<{ before: T; after: T }> = [];

  for (const [k, remList] of remById) {
    const addList = addById.get(k);
    if (remList.length === 1 && addList?.length === 1) {
      matchedRemoved.add(remList[0]!);
      matchedAdded.add(addList[0]!);
      updated.push({ before: remList[0]!, after: addList[0]! });
    }
  }

  return {
    remainingRemoved: removed.filter((r) => !matchedRemoved.has(r)),
    remainingAdded: added.filter((a) => !matchedAdded.has(a)),
    updated,
  };
}

/**
 * Computes a semantic diff between two `.leaf` source strings.
 * Tag-order, whitespace, and statement-ordering differences produce `totalChanges === 0`.
 */
export function diffLeafForCommit(
  prevSource: string | null,
  nextSource: string,
  preParsed?: { readonly prevDoc?: WorkerParsedDoc | null; readonly nextDoc?: WorkerParsedDoc },
): LeafCommitDiff {
  const nextDoc = preParsed?.nextDoc ?? parseDocumentWasm(nextSource);
  const prevDoc =
    prevSource !== null
      ? (preParsed?.prevDoc ?? parseDocumentWasm(prevSource))
      : null;

  const headerChanges: HeaderChange[] = [];
  if (prevDoc) {
    const prevTitle = prevDoc.header.title?.trim() ?? "";
    const nextTitle = nextDoc.header.title?.trim() ?? "";
    if (prevTitle !== nextTitle) {
      headerChanges.push({ field: "title", before: prevTitle, after: nextTitle });
    }
    const prevBy = prevDoc.header.by?.trim() ?? "";
    const nextBy = nextDoc.header.by?.trim() ?? "";
    if (prevBy !== nextBy) {
      headerChanges.push({ field: "by", before: prevBy, after: nextBy });
    }
    const prevV11n = prevDoc.header.v11n?.trim() || "eng";
    const nextV11n = nextDoc.header.v11n?.trim() || "eng";
    if (prevV11n !== nextV11n) {
      headerChanges.push({ field: "v11n", before: prevV11n, after: nextV11n });
    }
  }

  const prevMarks = new Map<string, MarkArtifact>();
  const prevNotes = new Map<string, NoteArtifact>();
  const prevReads = new Map<string, ReadArtifact>();
  const prevXrefs = new Map<string, XrefArtifact>();
  const prevChains = new Map<string, ChainDef>();
  const prevRules = new Map<string, RuleDef>();

  if (prevDoc) {
    for (const a of prevDoc.artifacts) {
      if (a.kind === "mark") prevMarks.set(markSig(a), a);
      else if (a.kind === "note") prevNotes.set(noteSig(a), a);
      else if (a.kind === "read") prevReads.set(readSig(a), a);
      else if (a.kind === "xref" && !a.id.startsWith("chain:")) prevXrefs.set(xrefSig(a), a);
    }
    for (const c of prevDoc.chains) prevChains.set(chainKey(c), c);
    for (const r of prevDoc.rules) prevRules.set(ruleKey(r), r);
  }

  const nextMarks = new Map<string, MarkArtifact>();
  const nextNotes = new Map<string, NoteArtifact>();
  const nextReads = new Map<string, ReadArtifact>();
  const nextXrefs = new Map<string, XrefArtifact>();
  const nextChains = new Map<string, ChainDef>();
  const nextRules = new Map<string, RuleDef>();

  for (const a of nextDoc.artifacts) {
    if (a.kind === "mark") nextMarks.set(markSig(a), a);
    else if (a.kind === "note") nextNotes.set(noteSig(a), a);
    else if (a.kind === "read") nextReads.set(readSig(a), a);
    else if (a.kind === "xref" && !a.id.startsWith("chain:")) nextXrefs.set(xrefSig(a), a);
  }
  for (const c of nextDoc.chains) nextChains.set(chainKey(c), c);
  for (const r of nextDoc.rules) nextRules.set(ruleKey(r), r);

  const rawMarksAdded: MarkArtifact[] = [];
  const rawMarksRemoved: MarkArtifact[] = [];
  for (const [sig, m] of nextMarks) {
    if (!prevMarks.has(sig)) rawMarksAdded.push(m);
  }
  for (const [sig, m] of prevMarks) {
    if (!nextMarks.has(sig)) rawMarksRemoved.push(m);
  }
  const pairedMarks = pairUpdates(rawMarksRemoved, rawMarksAdded, markIdentity);

  const rawNotesAdded: NoteArtifact[] = [];
  const rawNotesRemoved: NoteArtifact[] = [];
  for (const [sig, n] of nextNotes) {
    if (!prevNotes.has(sig)) rawNotesAdded.push(n);
  }
  for (const [sig, n] of prevNotes) {
    if (!nextNotes.has(sig)) rawNotesRemoved.push(n);
  }
  const pairedNotes = pairUpdates(rawNotesRemoved, rawNotesAdded, noteIdentity);

  const readsAdded: ReadArtifact[] = [];
  const readsRemoved: ReadArtifact[] = [];
  for (const [sig, r] of nextReads) {
    if (!prevReads.has(sig)) readsAdded.push(r);
  }
  for (const [sig, r] of prevReads) {
    if (!nextReads.has(sig)) readsRemoved.push(r);
  }

  const xrefsAdded: XrefArtifact[] = [];
  const xrefsRemoved: XrefArtifact[] = [];
  for (const [sig, x] of nextXrefs) {
    if (!prevXrefs.has(sig)) xrefsAdded.push(x);
  }
  for (const [sig, x] of prevXrefs) {
    if (!nextXrefs.has(sig)) xrefsRemoved.push(x);
  }

  const chainsAdded: ChainDef[] = [];
  const chainsUpdated: Array<{ before: ChainDef; after: ChainDef }> = [];
  const chainsRemoved: ChainDef[] = [];
  for (const [k, c] of nextChains) {
    const prev = prevChains.get(k);
    if (!prev) chainsAdded.push(c);
    else if (chainSig(prev) !== chainSig(c)) chainsUpdated.push({ before: prev, after: c });
  }
  for (const [k, c] of prevChains) {
    if (!nextChains.has(k)) chainsRemoved.push(c);
  }

  const rulesAdded: RuleDef[] = [];
  const rulesUpdated: Array<{ before: RuleDef; after: RuleDef }> = [];
  const rulesRemoved: RuleDef[] = [];
  for (const [k, r] of nextRules) {
    const prev = prevRules.get(k);
    if (!prev) rulesAdded.push(r);
    else if (ruleSig(prev) !== ruleSig(r)) rulesUpdated.push({ before: prev, after: r });
  }
  for (const [k, r] of prevRules) {
    if (!nextRules.has(k)) rulesRemoved.push(r);
  }

  const totalChanges =
    headerChanges.length +
    readsAdded.length +
    readsRemoved.length +
    pairedMarks.remainingAdded.length +
    pairedMarks.updated.length +
    pairedMarks.remainingRemoved.length +
    pairedNotes.remainingAdded.length +
    pairedNotes.updated.length +
    pairedNotes.remainingRemoved.length +
    xrefsAdded.length +
    xrefsRemoved.length +
    chainsAdded.length +
    chainsUpdated.length +
    chainsRemoved.length +
    rulesAdded.length +
    rulesUpdated.length +
    rulesRemoved.length;

  return {
    isInitial: prevDoc === null,
    headerChanges,
    readsAdded,
    readsRemoved,
    marksAdded: pairedMarks.remainingAdded,
    marksUpdated: pairedMarks.updated,
    marksRemoved: pairedMarks.remainingRemoved,
    notesAdded: pairedNotes.remainingAdded,
    notesUpdated: pairedNotes.updated,
    notesRemoved: pairedNotes.remainingRemoved,
    xrefsAdded,
    xrefsRemoved,
    chainsAdded,
    chainsUpdated,
    chainsRemoved,
    rulesAdded,
    rulesUpdated,
    rulesRemoved,
    totalChanges,
  };
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

function formatMarkChangeDetail(before: MarkArtifact, after: MarkArtifact): string {
  const diffs: string[] = [];
  if (before.style !== after.style) {
    diffs.push(`${before.style} -> ${after.style}`);
  }
  const bTags = new Set(normTags(before.tags));
  const aTags = new Set(normTags(after.tags));
  for (const t of aTags) if (!bTags.has(t)) diffs.push(`+${t}`);
  for (const t of bTags) if (!aTags.has(t)) diffs.push(`-${t}`);
  if ((before.blame.date ?? "") !== (after.blame.date ?? "") && after.blame.date) {
    diffs.push(`date ${after.blame.date}`);
  }
  return diffs.length > 0 ? diffs.join(", ") : `${after.style}`;
}

function buildBodyLines(diff: LeafCommitDiff): string[] {
  const lines: string[] = [];

  for (const h of diff.headerChanges) {
    if (h.field === "title") {
      lines.push(
        h.before
          ? `~ title: "${h.before}" -> "${h.after}"`
          : `+ title: "${h.after}"`,
      );
    } else {
      lines.push(`~ ${h.field}: ${h.before || "(none)"} -> ${h.after || "(none)"}`);
    }
  }

  for (const r of diff.readsAdded) {
    const planPart = r.plan ? `, plan "${r.plan}"` : "";
    lines.push(`+ read @${r.ref} (${r.date}${planPart})`);
  }
  for (const r of diff.readsRemoved) {
    const planPart = r.plan ? `, plan "${r.plan}"` : "";
    lines.push(`- read @${r.ref} (${r.date}${planPart})`);
  }

  for (const m of diff.marksAdded) {
    const quotePart = m.quote ? ` "${truncateText(normQuote(m.quote), 40)}"` : "";
    const tagPart = m.tags.length > 0 ? ` ${normTags(m.tags).join(" ")}` : "";
    lines.push(`+ mark ${m.style} @${m.ref}${quotePart}${tagPart}`);
  }
  for (const { before, after } of diff.marksUpdated) {
    lines.push(`~ mark @${after.ref} (${formatMarkChangeDetail(before, after)})`);
  }
  for (const m of diff.marksRemoved) {
    lines.push(`- mark ${m.style} @${m.ref}`);
  }

  for (const n of diff.notesAdded) {
    const snippet = noteExcerpt(n.text, 56);
    lines.push(snippet ? `+ note @${n.ref}: "${snippet}"` : `+ note @${n.ref}`);
  }
  for (const { after } of diff.notesUpdated) {
    const snippet = noteExcerpt(after.text, 56);
    lines.push(snippet ? `~ note @${after.ref}: "${snippet}"` : `~ note @${after.ref}`);
  }
  for (const n of diff.notesRemoved) {
    const snippet = noteExcerpt(n.text, 48);
    lines.push(snippet ? `- note @${n.ref}: "${snippet}"` : `- note @${n.ref}`);
  }

  for (const x of diff.xrefsAdded) {
    const arrow = x.bidirectional ? "<->" : "->";
    const relPart = x.rel && x.rel !== "see" ? ` (${x.rel})` : "";
    lines.push(`+ xref @${x.from} ${arrow} @${x.to}${relPart}`);
  }
  for (const x of diff.xrefsRemoved) {
    const arrow = x.bidirectional ? "<->" : "->";
    lines.push(`- xref @${x.from} ${arrow} @${x.to}`);
  }

  for (const c of diff.chainsAdded) {
    lines.push(`+ chain "${c.name}" (${c.refs.map(formatReadableRef).join(" -> ")})`);
  }
  for (const { after } of diff.chainsUpdated) {
    lines.push(`~ chain "${after.name}" (${after.refs.map(formatReadableRef).join(" -> ")})`);
  }
  for (const c of diff.chainsRemoved) {
    lines.push(`- chain "${c.name}"`);
  }

  for (const r of diff.rulesAdded) {
    lines.push(`+ rule "${r.name}" (where ${truncateText(r.whereExpr, 44)})`);
  }
  for (const { after } of diff.rulesUpdated) {
    lines.push(`~ rule "${after.name}"`);
  }
  for (const r of diff.rulesRemoved) {
    lines.push(`- rule "${r.name}"`);
  }

  if (lines.length <= MAX_BODY_LINES) return lines;
  const hidden = lines.length - MAX_BODY_LINES;
  return [...lines.slice(0, MAX_BODY_LINES), `... and ${plural(hidden, "more change")}`];
}

function buildFocusedSubject(diff: LeafCommitDiff): string | null {
  const activeBuckets = [
    diff.readsAdded.length > 0 ? "readsAdded" : null,
    diff.readsRemoved.length > 0 ? "readsRemoved" : null,
    diff.marksAdded.length > 0 ? "marksAdded" : null,
    diff.marksUpdated.length > 0 ? "marksUpdated" : null,
    diff.marksRemoved.length > 0 ? "marksRemoved" : null,
    diff.notesAdded.length > 0 ? "notesAdded" : null,
    diff.notesUpdated.length > 0 ? "notesUpdated" : null,
    diff.notesRemoved.length > 0 ? "notesRemoved" : null,
    diff.xrefsAdded.length > 0 ? "xrefsAdded" : null,
    diff.xrefsRemoved.length > 0 ? "xrefsRemoved" : null,
    diff.chainsAdded.length > 0 ? "chainsAdded" : null,
    diff.chainsUpdated.length > 0 ? "chainsUpdated" : null,
    diff.chainsRemoved.length > 0 ? "chainsRemoved" : null,
    diff.rulesAdded.length > 0 ? "rulesAdded" : null,
    diff.rulesUpdated.length > 0 ? "rulesUpdated" : null,
    diff.rulesRemoved.length > 0 ? "rulesRemoved" : null,
    diff.headerChanges.length > 0 ? "header" : null,
  ].filter((x): x is string => x !== null);

  if (activeBuckets.length !== 1) return null;
  const bucket = activeBuckets[0]!;

  switch (bucket) {
    case "readsAdded": {
      const refSummary = summarizeRefList(diff.readsAdded.map((r) => r.ref), 3);
      const uniquePlans = new Set(diff.readsAdded.map((r) => r.plan).filter((p): p is string => Boolean(p)));
      const base = `Read ${refSummary}`;
      if (uniquePlans.size === 1) {
        const plan = [...uniquePlans][0]!;
        const withPlan = `${base} (${plan})`;
        if (withPlan.length <= MAX_SUBJECT_LEN) return withPlan;
      }
      return truncateText(base, MAX_SUBJECT_LEN);
    }
    case "readsRemoved": {
      const refSummary = summarizeRefList(diff.readsRemoved.map((r) => r.ref), 3);
      return truncateText(`Unmark read ${refSummary}`, MAX_SUBJECT_LEN);
    }
    case "marksAdded": {
      if (diff.marksAdded.length === 1) {
        const m = diff.marksAdded[0]!;
        return truncateText(`Mark ${formatReadableRef(m.ref)} (${m.style})`, MAX_SUBJECT_LEN);
      }
      const refSummary = summarizeRefList(diff.marksAdded.map((m) => m.ref), 3);
      return truncateText(`Mark ${refSummary}`, MAX_SUBJECT_LEN);
    }
    case "marksUpdated": {
      if (diff.marksUpdated.length === 1) {
        const { before, after } = diff.marksUpdated[0]!;
        return truncateText(
          `Update mark ${formatReadableRef(after.ref)} (${formatMarkChangeDetail(before, after)})`,
          MAX_SUBJECT_LEN,
        );
      }
      const refSummary = summarizeRefList(diff.marksUpdated.map((m) => m.after.ref), 3);
      return truncateText(`Update ${plural(diff.marksUpdated.length, "mark")} (${refSummary})`, MAX_SUBJECT_LEN);
    }
    case "marksRemoved": {
      const refSummary = summarizeRefList(diff.marksRemoved.map((m) => m.ref), 3);
      const noun = diff.marksRemoved.length === 1 ? "mark" : "marks";
      return truncateText(`Remove ${noun} ${refSummary}`, MAX_SUBJECT_LEN);
    }
    case "notesAdded": {
      if (diff.notesAdded.length === 1) {
        const n = diff.notesAdded[0]!;
        const snippet = noteExcerpt(n.text, 44);
        const prefix = `Note ${formatReadableRef(n.ref)}`;
        return snippet ? truncateText(`${prefix}: ${snippet}`, MAX_SUBJECT_LEN) : prefix;
      }
      const refSummary = summarizeRefList(diff.notesAdded.map((n) => n.ref), 3);
      return truncateText(`Add ${plural(diff.notesAdded.length, "note")} (${refSummary})`, MAX_SUBJECT_LEN);
    }
    case "notesUpdated": {
      if (diff.notesUpdated.length === 1) {
        const n = diff.notesUpdated[0]!.after;
        const snippet = noteExcerpt(n.text, 40);
        const prefix = `Edit note ${formatReadableRef(n.ref)}`;
        return snippet ? truncateText(`${prefix}: ${snippet}`, MAX_SUBJECT_LEN) : prefix;
      }
      const refSummary = summarizeRefList(diff.notesUpdated.map((n) => n.after.ref), 3);
      return truncateText(`Edit ${plural(diff.notesUpdated.length, "note")} (${refSummary})`, MAX_SUBJECT_LEN);
    }
    case "notesRemoved": {
      const refSummary = summarizeRefList(diff.notesRemoved.map((n) => n.ref), 3);
      const noun = diff.notesRemoved.length === 1 ? "note" : "notes";
      return truncateText(`Remove ${noun} ${refSummary}`, MAX_SUBJECT_LEN);
    }
    case "xrefsAdded": {
      if (diff.xrefsAdded.length === 1) {
        const x = diff.xrefsAdded[0]!;
        const arrow = x.bidirectional ? "<->" : "->";
        return truncateText(`Link ${formatReadableRef(x.from)} ${arrow} ${formatReadableRef(x.to)}`, MAX_SUBJECT_LEN);
      }
      return truncateText(`Add ${plural(diff.xrefsAdded.length, "xref")}`, MAX_SUBJECT_LEN);
    }
    case "xrefsRemoved": {
      if (diff.xrefsRemoved.length === 1) {
        const x = diff.xrefsRemoved[0]!;
        const arrow = x.bidirectional ? "<->" : "->";
        return truncateText(`Unlink ${formatReadableRef(x.from)} ${arrow} ${formatReadableRef(x.to)}`, MAX_SUBJECT_LEN);
      }
      return truncateText(`Remove ${plural(diff.xrefsRemoved.length, "xref")}`, MAX_SUBJECT_LEN);
    }
    case "chainsAdded":
      return diff.chainsAdded.length === 1
        ? truncateText(`Add chain "${diff.chainsAdded[0]!.name}"`, MAX_SUBJECT_LEN)
        : `Add ${plural(diff.chainsAdded.length, "chain")}`;
    case "chainsUpdated":
      return diff.chainsUpdated.length === 1
        ? truncateText(`Update chain "${diff.chainsUpdated[0]!.after.name}"`, MAX_SUBJECT_LEN)
        : `Update ${plural(diff.chainsUpdated.length, "chain")}`;
    case "chainsRemoved":
      return diff.chainsRemoved.length === 1
        ? truncateText(`Remove chain "${diff.chainsRemoved[0]!.name}"`, MAX_SUBJECT_LEN)
        : `Remove ${plural(diff.chainsRemoved.length, "chain")}`;
    case "rulesAdded":
      return diff.rulesAdded.length === 1
        ? truncateText(`Add rule "${diff.rulesAdded[0]!.name}"`, MAX_SUBJECT_LEN)
        : `Add ${plural(diff.rulesAdded.length, "rule")}`;
    case "rulesUpdated":
      return diff.rulesUpdated.length === 1
        ? truncateText(`Update rule "${diff.rulesUpdated[0]!.after.name}"`, MAX_SUBJECT_LEN)
        : `Update ${plural(diff.rulesUpdated.length, "rule")}`;
    case "rulesRemoved":
      return diff.rulesRemoved.length === 1
        ? truncateText(`Remove rule "${diff.rulesRemoved[0]!.name}"`, MAX_SUBJECT_LEN)
        : `Remove ${plural(diff.rulesRemoved.length, "rule")}`;
    case "header": {
      const titleCh = diff.headerChanges.find((h) => h.field === "title");
      if (titleCh && diff.headerChanges.length === 1) {
        return truncateText(
          titleCh.after ? `Rename library to "${titleCh.after}"` : "Clear library title",
          MAX_SUBJECT_LEN,
        );
      }
      return `Update ${diff.headerChanges.map((h) => h.field).join(", ")}`;
    }
    default:
      return null;
  }
}

function buildMixedSubject(diff: LeafCommitDiff): string {
  const clauses: string[] = [];
  if (diff.marksAdded.length > 0) clauses.push(`+${plural(diff.marksAdded.length, "mark")}`);
  if (diff.marksUpdated.length > 0) clauses.push(`~${plural(diff.marksUpdated.length, "mark")}`);
  if (diff.marksRemoved.length > 0) clauses.push(`-${plural(diff.marksRemoved.length, "mark")}`);
  if (diff.notesAdded.length > 0) clauses.push(`+${plural(diff.notesAdded.length, "note")}`);
  if (diff.notesUpdated.length > 0) clauses.push(`~${plural(diff.notesUpdated.length, "note")}`);
  if (diff.notesRemoved.length > 0) clauses.push(`-${plural(diff.notesRemoved.length, "note")}`);
  if (diff.readsAdded.length > 0) clauses.push(`+${plural(diff.readsAdded.length, "read")}`);
  if (diff.readsRemoved.length > 0) clauses.push(`-${plural(diff.readsRemoved.length, "read")}`);
  if (diff.xrefsAdded.length > 0) clauses.push(`+${plural(diff.xrefsAdded.length, "xref")}`);
  if (diff.xrefsRemoved.length > 0) clauses.push(`-${plural(diff.xrefsRemoved.length, "xref")}`);
  if (diff.chainsAdded.length > 0) clauses.push(`+${plural(diff.chainsAdded.length, "chain")}`);
  if (diff.chainsUpdated.length > 0) clauses.push(`~${plural(diff.chainsUpdated.length, "chain")}`);
  if (diff.chainsRemoved.length > 0) clauses.push(`-${plural(diff.chainsRemoved.length, "chain")}`);
  if (diff.rulesAdded.length > 0) clauses.push(`+${plural(diff.rulesAdded.length, "rule")}`);
  if (diff.rulesUpdated.length > 0) clauses.push(`~${plural(diff.rulesUpdated.length, "rule")}`);
  if (diff.rulesRemoved.length > 0) clauses.push(`-${plural(diff.rulesRemoved.length, "rule")}`);
  if (diff.headerChanges.length > 0) clauses.push("metadata");

  const touchedRefs = [
    ...diff.marksAdded.map((m) => m.ref),
    ...diff.marksUpdated.map((m) => m.after.ref),
    ...diff.notesAdded.map((n) => n.ref),
    ...diff.notesUpdated.map((n) => n.after.ref),
    ...diff.readsAdded.map((r) => r.ref),
    ...diff.xrefsAdded.map((x) => x.from),
    ...diff.marksRemoved.map((m) => m.ref),
    ...diff.notesRemoved.map((n) => n.ref),
    ...diff.readsRemoved.map((r) => r.ref),
  ];
  const base = `Study: ${clauses.join(", ")}`;
  const collapsed = collapseReadableRefs(touchedRefs);
  if (collapsed.length > 0 && collapsed.length <= 2) {
    const withRefs = `${base} (${collapsed.join(", ")})`;
    if (withRefs.length <= MAX_SUBJECT_LEN) return withRefs;
  }
  return truncateText(base, MAX_SUBJECT_LEN);
}

/**
 * Returns `true` ONLY when `prevSource` and `nextSource` have at least one genuine
 * semantic study difference (header title/by/v11n, mark, note, read, xref, chain, rule).
 * Tag-order swaps (`#saved #route-bible` vs `#route-bible #saved`), block/statement
 * reorderings, comments, and whitespace differences return `false`.
 */
export function hasSemanticLeafChanges(
  prevSource: string,
  nextSource: string,
  preParsed?: { readonly prevDoc?: WorkerParsedDoc; readonly nextDoc?: WorkerParsedDoc },
): boolean {
  const norm = (s: string) => s.replace(/\r\n/g, "\n").trim();
  if (norm(prevSource) === norm(nextSource)) return false;
  return diffLeafForCommit(prevSource, nextSource, preParsed).totalChanges > 0;
}

/**
 * Generates a valuable Git commit message (`subject` + optional structured body)
 * describing the semantic changes between `prevSource` and `nextSource`.
 */
export function buildColdBackupCommitMessage(
  prevSource: string | null,
  nextSource: string,
  path: string,
): { message: string; hasChanges: boolean; diff: LeafCommitDiff } {
  const diff = diffLeafForCommit(prevSource, nextSource);

  if (diff.isInitial) {
    const parts: string[] = [];
    if (diff.marksAdded.length > 0) parts.push(plural(diff.marksAdded.length, "mark"));
    if (diff.notesAdded.length > 0) parts.push(plural(diff.notesAdded.length, "note"));
    if (diff.readsAdded.length > 0) parts.push(plural(diff.readsAdded.length, "read"));
    if (diff.xrefsAdded.length > 0) parts.push(plural(diff.xrefsAdded.length, "xref"));
    if (diff.chainsAdded.length > 0) parts.push(plural(diff.chainsAdded.length, "chain"));
    if (diff.rulesAdded.length > 0) parts.push(plural(diff.rulesAdded.length, "rule"));
    const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
    const subject = truncateText(`Initial ${path} backup${detail}`, MAX_SUBJECT_LEN);
    const body = diff.totalChanges > 0 && diff.totalChanges <= 12 ? buildBodyLines(diff) : [];
    return {
      message: body.length > 0 ? `${subject}\n\n${body.join("\n")}` : subject,
      hasChanges: true,
      diff,
    };
  }

  if (diff.totalChanges === 0) {
    return {
      message: `Update ${path}`,
      hasChanges: false,
      diff,
    };
  }

  const subject = buildFocusedSubject(diff) ?? buildMixedSubject(diff);
  const bodyLines = buildBodyLines(diff);
  return {
    message: bodyLines.length > 0 ? `${subject}\n\n${bodyLines.join("\n")}` : subject,
    hasChanges: true,
    diff,
  };
}
