export interface StudyPreset {
  readonly id: string;
  readonly label: string;
  readonly chapter: string;
  readonly defaultQuery: string;
  readonly source: string;
}

export const PRESETS: readonly StudyPreset[] = [
  {
    id: "romans8-mixed",
    label: "Romans 8 · Human + AI + TSK",
    chapter: "ROM.8",
    defaultQuery: "artifacts where by = ai:* and verified = none",
    source: `title "Romans 8 — Life in the Spirit"
v11n eng
translation BSB
by human:dylan
date 2026-12-15

@ROM
  note "Written from Corinth (~AD 57) before visiting Rome — Paul's fullest exposition of the gospel." #intro

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026"]
  note "Turning point of Romans: bookended by 'no condemnation' (v. 1) and 'no separation' (v. 39)." #overview

@ROM.8.1-2
  mark blue "no condemnation" #justification
  mark gold "law of the Spirit of life" #spirit
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631 katakrima) answers the verdict of [[ROM.5.16]].

@ROM.8.15-17
  mark underline "Abba, Father!" #adoption
  xref <-> GAL.4.6 [rel quotes, by ai:claude-sonnet-4, verified human:dylan 2026-12-15]
  note "Compare the Aramaic cry of Jesus in Gethsemane and [[GAL.4.6]]." [by ai:gemini-4-neon]

@ROM.8.28-30
  mark green "work together for the good" #providence
  xref -> GEN.3.15 [rel alludes, by human:pastor-mark, date 2026-12-08]
  note "Golden chain of redemption — all five verbs are aorist, grounded in God's purpose." [by human:pastor-mark]

@PSA.51.1
  mark pink "loving devotion" #chesed
  xref -> ROM.5.8 [rel parallel, by ai:gemini-4-neon]
  note "Switch translation to KJV or v11n to Hebrew (+2) to watch graceful phrase fallback + verse shift."

@ISA.52.13-53.12
  note "The Fourth Servant Song spans across the chapter break (52:13–53:12)." #servant

chain "Seed of the Woman" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
`,
  },
  {
    id: "strongs-inductive",
    label: "Strong's Inductive Layers",
    chapter: "PSA.51",
    defaultQuery: "verses where strongs = H2617",
    source: `title "Original-Language Inductive Study (Charis & Chesed)"
v11n eng
translation BSB
by human:dylan
date 2026-12-15

@PSA.51.1
  note "H2617 (chesed): BSB renders 'loving devotion', KJV renders 'lovingkindness' / 'mercy'. Strong's rules match across both." #chesed

@PSA.23.6
  mark gold "loving devotion" #chesed
  xref -> PSA.51.1 [rel parallel, by source:tsk]

@ROM.5.1-2
  mark blue "justified by faith" #justification
  xref -> ISA.53.11 [rel fulfills, by ai:claude-sonnet-4]

rule "Hebrew Chesed (H2617)" [by human:dylan]
  where ref in OT and strongs = H2617
  mark pink #chesed

rule "Greek Grace (G5485)" [by human:dylan]
  where ref in NT and strongs = G5485
  mark blue #charis

rule "Greek Faith (G4102)" [by ai:gemini-4-neon]
  where ref in ROM and strongs = G4102
  mark green #pistis
`,
  },
  {
    id: "ot-nt-chains",
    label: "OT → NT Cross-Reference Graph",
    chapter: "ISA.53",
    defaultQuery: "xrefs where from in NT and to in OT",
    source: `title "OT to NT Fulfillment Web"
v11n eng
translation BSB
by human:dylan
date 2026-12-15

@GEN.3.15
  mark gold "crush your head" #protoevangelium
  xref -> ROM.8.3, REV.12.9 [rel fulfills, by source:tsk]
  note "First gospel promise inside the curse on the serpent."

@ISA.52.13-53.12
  note "Fourth Servant Song (cross-chapter pericope)." #atonement

@ISA.53.4-6
  mark pink "pierced for our transgressions" #atonement
  xref <-> ROM.5.8 [rel fulfills, by human:dylan]
  xref -> JHN.1.29 [rel alludes, by ai:claude-sonnet-4]

@ROM.5.8
  xref -> ISA.53.5 [rel fulfills, by human:dylan]

@JHN.1.14
  xref -> PSA.23.6 [rel alludes, by ai:gemini-4-neon]
  note "Grace and truth echoes Exodus 34:6 (chesed ve-emet)."

@REV.12.9
  xref -> GEN.3.15 [rel fulfills, by source:tsk]

chain "Suffering Servant" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> JHN.1.29 -> ROM.5.8 -> REV.12.11
`,
  },
  {
    id: "blame-violation",
    label: "Strict-Blame Violation Demo",
    chapter: "ROM.8",
    defaultQuery: "artifacts where by = ai:*",
    source: `title "Agent Hallucination & Strict-Blame Guardrail"
v11n eng
translation BSB
by ai:gemini-4-neon
status verified

@Rom 8:1
  mark blue "no condemnation"
  xref -> ROM.5.1 [by ai:gemini-4-neon, status verified]
  note "Illegal 'status verified' on AI raises E003; trust is derived solely from 'by' + 'verified human:<id>'."
`,
  },
];

export const AGENT_SPEC_SUMMARY = `# Agent-First Bible Study Language (v0.1 — Trimmed & Strict)
# Zero redundant keywords · Impossible illegal blame states · Cross-chapter refs

## Header (required: \`by\`)
title "<string>"
v11n eng | org | lxx              # default: eng (66-book Protestant)
translation BSB | KJV             # translation context for phrase quotes
by human:<id> | source:<id> | ai:<model> | group:<id>
date YYYY-MM-DD

## Strict Blame (derived structurally — no \`status\` keyword!)
1. Every file MUST declare \`by <actor>\` (E001).
2. \`human:*\`, \`source:*\`, \`group:*\` are trusted by default.
3. \`ai:*\` is ALWAYS proposed until \`verified human:<id> [YYYY-MM-DD]\` is stamped.
4. Attempting \`status verified\` on an \`ai:*\` actor fails validation (E003).

## Passage Blocks (single, same-chapter, or cross-chapter: @ISA.52.13-53.12)
@ROM.8.1-4
  mark <gold|blue|green|pink|purple|orange|underline> ["phrase"] [#tag...] [meta]
  xref ->|<-> <REF>[, <REF>...] [rel quotes|alludes|fulfills|parallel|contrasts|see, meta]
  note "<one-line note with optional [[REF]]>" [#tag...] [meta]
  note: [#tag...] [meta]
    - Multi-line outline bullet with "unescaped quotes" and [[REF]] links.

## Chains & Declarative Rules
chain "<name>" [rel see|fulfills|parallel, meta]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "<name>" [meta]
  where <expr>    # ref in OT|NT|ROM, strongs = G5485, has = note, text ~ "grace", text ~ /grace/i
  mark <style> [#tag...]

## Query Grammar
<verses|marks|xrefs|notes|artifacts|chains> [where <expr>] [group by book|chapter|by|style|rel]`;
