export interface DecadeFold {
  readonly index: string;
  readonly year: string;
  readonly label: string;
  readonly actor: string;
  readonly summary: string;
  readonly query: string;
  readonly ref: string;
  readonly highlightLineMatch: string;
}

export interface QueryPreset {
  readonly id: string;
  readonly label: string;
  readonly query: string;
  readonly description: string;
}

export interface VerseSnippet {
  readonly ref: string;
  readonly title: string;
  readonly translation: string;
  readonly text: string;
  readonly highlightPhrase?: string;
  readonly highlightStyle?: "blue" | "gold";
}

export interface SyntaxAnatomyItem {
  readonly id: string;
  readonly token: string;
  readonly sampleLine: string;
  readonly plainEnglish: string;
  readonly whyItLasts: string;
  readonly renderedNote: string;
}

export interface ImportSample {
  readonly id: string;
  readonly label: string;
  readonly filename: string;
  readonly format: "youversion" | "logos" | "obsidian" | "leaf";
  readonly content: string;
}

export const ILLUSTRATIVE_LEAF_SOURCE = `by human:dylan
v11n eng

@ROM.8.1-2
  read 1998-04-12, 2006-09-18, 2024-03-14, 2026-12-15
  mark blue "no condemnation" #justification [date 1998-04-12, tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk, date 2006-09-18]
  note: #justification [date 2006-09-18]
    - Forensic acquittal shifts Paul out of ch. 7 into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].

@ROM.8.15-17
  mark underline "Abba, Father!" #adoption [date 2019-06-08]
  xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]
  note "Spirit of adoption; echoes [[GAL.4.6]]." #adoption [by ai:gemini-4-neon, date 2026-02-18]

@ROM.5.1
  mark gold "peace with God" #justification [date 2011-11-03]
  note "Read the night Clara was born — justified by faith, peace with God." #family #justification [date 2011-11-03]

@ROM.8.38-39
  mark gold "nothing can separate us" #assurance [by human:clara, date 2058-05-04]
  note "Dad passed me his Bible file after graduation. Adding my first highlight here." #family #assurance [by human:clara, date 2058-05-04]

chain "Seed of the Woman" [rel fulfills, by human:dylan, date 2019-06-08]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma`;

export const LINE_MARGIN_CALLOUTS: Readonly<Record<string, string>> = {
  "by human:dylan": "file owner",
  "@ROM.8": "chapter anchor",
  "read 1998-04-12": "reading history",
  "@ROM.8.1-2": "canonical verse anchor",
  'mark blue "no condemnation"': "phrase highlight + tag",
  "xref -> ROM.5.1": "typed cross-reference",
  "note: #justification": "multi-line margin note",
  "by ai:gemini-4-neon": "AI draft (proposed)",
  "by human:clara": "next generation's mark",
  'chain "Seed of the Woman"': "ordered theme chain",
  'rule "Spirit (G4151)': "inductive Strong's rule",
};

export const DECADE_FOLDS: readonly DecadeFold[] = [
  {
    index: "01",
    year: "1998",
    label: "First Highlight",
    actor: "human:dylan",
    summary: "First highlight anchored to ROM.8.1-2.",
    query: "marks where ref in ROM.8",
    ref: "ROM.8.1-2",
    highlightLineMatch: 'mark blue "no condemnation"',
  },
  {
    index: "02",
    year: "2006",
    label: "Margin Notes",
    actor: "human:dylan",
    summary: "Margin outlines attach beneath the same verse.",
    query: "notes where ref in ROM.8 and tag = #justification",
    ref: "ROM.8.1-2",
    highlightLineMatch: "note: #justification",
  },
  {
    index: "03",
    year: "2019",
    label: "Chains & Links",
    actor: "human:dylan",
    summary: "Theme chains link Genesis 3:15 to Revelation 12:9.",
    query: "chains",
    ref: "GEN.3.15",
    highlightLineMatch: 'chain "Seed of the Woman"',
  },
  {
    index: "04",
    year: "2026",
    label: "Query Decades",
    actor: "human:dylan",
    summary: "Query decades in milliseconds; AI stays proposed.",
    query: "notes where ref in ROM",
    ref: "ROM.8.1-2",
    highlightLineMatch: "@ROM.8.1-2",
  },
  {
    index: "05",
    year: "2058",
    label: "Passed to Children",
    actor: "human:clara",
    summary: "Clara opens the same file and adds her own highlights.",
    query: "artifacts where by = human:clara",
    ref: "ROM.8.38-39",
    highlightLineMatch: "by human:clara",
  },
];

export const QUERY_PRESETS: readonly QueryPreset[] = [
  {
    id: "rom-notes",
    label: "Romans notes",
    query: "notes where ref in ROM",
    description: "All Romans margin notes across decades.",
  },
  {
    id: "rom-just",
    label: "#justification",
    query: "artifacts where ref in ROM and tag = #justification",
    description: "Highlights and notes tagged #justification.",
  },
  {
    id: "ai-unverified",
    label: "Unverified AI",
    query: "artifacts where by = ai:* and verified = none",
    description: "AI drafts awaiting human verification.",
  },
  {
    id: "clara-2058",
    label: "Clara (2058)",
    query: "artifacts where by = human:clara",
    description: "Notes added by Clara in 2058.",
  },
  {
    id: "reads",
    label: "Reading log",
    query: "reads where ref in ROM",
    description: "Dated reading passes across Romans.",
  },
];

export const VERSE_SNIPPETS: Readonly<Record<string, VerseSnippet>> = {
  "GEN.3.15": {
    ref: "GEN.3.15",
    title: "Genesis 3:15",
    translation: "BSB",
    text: "And I will put enmity between you and the woman, and between your seed and her seed. He will crush your head, and you will strike his heel.",
    highlightPhrase: "her seed",
    highlightStyle: "gold",
  },
  "ROM.8.1-2": {
    ref: "ROM.8.1-2",
    title: "Romans 8:1–2",
    translation: "BSB",
    text: "Therefore, there is now no condemnation for those who are in Christ Jesus. For in Christ Jesus the law of the Spirit of life set you free from the law of sin and death.",
    highlightPhrase: "no condemnation",
    highlightStyle: "blue",
  },
  "ROM.8": {
    ref: "ROM.8",
    title: "Romans 8:1–2",
    translation: "BSB",
    text: "Therefore, there is now no condemnation for those who are in Christ Jesus. For in Christ Jesus the law of the Spirit of life set you free from the law of sin and death.",
    highlightPhrase: "no condemnation",
    highlightStyle: "blue",
  },
  "ROM.5.1": {
    ref: "ROM.5.1",
    title: "Romans 5:1",
    translation: "BSB",
    text: "Therefore, since we have been justified through faith, we have peace with God through our Lord Jesus Christ.",
    highlightPhrase: "peace with God",
    highlightStyle: "gold",
  },
  "ROM.8.15-17": {
    ref: "ROM.8.15-17",
    title: "Romans 8:15",
    translation: "BSB",
    text: "For you did not receive a spirit of slavery that returns you to fear, but you received the Spirit of sonship, by whom we cry, “Abba, Father!”",
    highlightPhrase: "Abba, Father!",
    highlightStyle: "gold",
  },
  "ROM.8.38-39": {
    ref: "ROM.8.38-39",
    title: "Romans 8:38–39",
    translation: "BSB",
    text: "For I am convinced that neither death nor life, neither angels nor principalities, neither the present nor the future, nor any powers... will be able to separate us from the love of God that is in Christ Jesus our Lord.",
    highlightPhrase: "separate us from the love of God",
    highlightStyle: "gold",
  },
};

export const SYNTAX_ANATOMY: readonly SyntaxAnatomyItem[] = [
  {
    id: "anchor",
    token: "@ROM.8.1-2",
    sampleLine: "@ROM.8.1-2",
    plainEnglish: "Romans 8:1–2 in any translation.",
    whyItLasts: "Canonical v11n eng coordinates across 1,189 chapters.",
    renderedNote: "Never tied to a single translation.",
  },
  {
    id: "mark",
    token: "mark",
    sampleLine: 'mark blue "no condemnation" #justification [date 1998-04-12]',
    plainEnglish: "Colored highlight, tag, and date.",
    whyItLasts: "Try changing blue to gold, green, or pink.",
    renderedNote: "Translucent wash on paper.",
  },
  {
    id: "note",
    token: "note:",
    sampleLine: 'note: #justification [date 2006-09-18]\n  - Forensic acquittal shifts Paul into union with Christ.\n  - "No condemnation" (G2631) answers [[ROM.5.16]].',
    plainEnglish: "Single or multi-line margin note.",
    whyItLasts: "Supports [[REF]] links and Strong's codes.",
    renderedNote: "Reads cleanly in any editor.",
  },
  {
    id: "xref",
    token: "xref",
    sampleLine: "xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]",
    plainEnglish: "Typed cross-reference link.",
    whyItLasts: "Explicit direction (-> or <->) and relation.",
    renderedNote: "Zero database required.",
  },
  {
    id: "read",
    token: "read",
    sampleLine: 'read 1998-04-12, 2006-09-18, 2026-12-15 [plan "Church 2026"]',
    plainEnglish: "Dated chapter reading history.",
    whyItLasts: "Queryable by year, book, or plan.",
    renderedNote: "Compact ISO dates.",
  },
  {
    id: "chain",
    token: "chain",
    sampleLine: 'chain "Seed of the Woman" [rel fulfills]\n  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9',
    plainEnglish: "Ordered theme chain across Scripture.",
    whyItLasts: "Navigable hop-by-hop across 1,189 chapters.",
    renderedNote: "Readable on paper and in any reader.",
  },
];

export const IMPORT_SAMPLES: readonly ImportSample[] = [
  {
    id: "youversion",
    label: "YouVersion",
    filename: "youversion-highlights.json",
    format: "youversion",
    content: JSON.stringify(
      [
        {
          reference: "Romans 8:1",
          color: "blue",
          text: "no condemnation for those who are in Christ Jesus",
          note: "Anchor verse from Sunday morning sermon",
          created_at: "2024-03-14",
        },
        {
          reference: "Psalm 23:1-3",
          color: "yellow",
          text: "The LORD is my shepherd",
          note: "Memorized with the kids",
          created_at: "2025-07-02",
        },
      ],
      null,
      2,
    ),
  },
  {
    id: "logos",
    label: "Logos CSV",
    filename: "logos-notes.csv",
    format: "logos",
    content: `Reference,Highlight,Quote,Note,Tags,Date
"Romans 8:1-2",blue,"no condemnation","Forensic acquittal in Christ","justification,romans",2023-11-12
"Isaiah 53:5",gold,"pierced for our transgressions","Fourth Servant Song fulfillment","servant,gospel",2024-04-05`,
  },
  {
    id: "obsidian",
    label: "Obsidian",
    filename: "Romans-8.md",
    format: "obsidian",
    content: `---
tags: [romans, justification]
date: 2025-09-02
---
# Romans 8:1-2

> There is therefore now no condemnation for those who are in Christ Jesus.

Forensic acquittal moves Paul out of chapter 7 into life in the Spirit. See also [[Romans 5:1]].`,
  },
  {
    id: "route-bible",
    label: "route.bible",
    filename: "route-bible.leaf",
    format: "leaf",
    content: `title "My route.bible Study"
v11n eng
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [date 2026-01-14]
  note "Life in the Spirit replaces fear with adoption." #justification [date 2026-01-14]
  read 2026-01-14 [plan "Church 2026"]`,
  },
];
