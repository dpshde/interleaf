---
title: "Interleaf — Plain-Text Bible Study Language & Reader"
description: "Agent-first, human-editable plain-text Bible study language (.leaf) with strict human/AI blame, zero-dependency Rust core, Strong's rules, and Effect UI reader."
spec: "/SPEC.md"
skill: "/skills/interleaf/SKILL.md"
llms: "/llms.txt"
---

# Interleaf *(tentative name)*

**An agent-first, human-editable plain-text Bible study language (`.leaf`), zero-dependency Rust core, and calm book-style Effect UI reader.**

An entire 50-year lifelong Bible study—highlights (`mark`), cross-references (`xref`), multi-line outlines (`note:`), completed reading logs (`read`), ordered chains (`chain`), and Strong's rules (`rule`)—fits cleanly in one readable UTF-8 text file (~2–3 MB).

## Install the Global Agent Skill

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

## Example (`.leaf`)

```interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
translation BSB
by human:dylan
date 2026-12-15

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026"]

@ROM.8.1-2
  mark blue "no condemnation" #justification
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631 katakrima) answers [[ROM.5.16]].

@ISA.52.13-53.12
  note "The Fourth Servant Song spans across the chapter break." #servant

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
```

## Strict Human–AI Blame

* Every file MUST declare `by <actor>` (`human:<id>`, `source:<id>`, `ai:<model>`, `group:<id>`).
* `ai:*` artifacts are **always** `proposed` until a human stamps `verified human:<id> YYYY-MM-DD`—preserving original AI attribution forever.
* Attempting `status verified` on an `ai:*` actor fails validation (`E003`).

## CLI Validation

```bash
interleaf check examples/romans-8-study.leaf
interleaf bench
```

## Canonical Resources

* [Formal Specification (SPEC.md)](/SPEC.md)
* [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md)
* [Agent Skills Discovery Index](/.well-known/agent-skills/index.json)
* [llms.txt](/llms.txt)
* [Conformance Test Vectors (v0.1)](/vectors/v0.1.json)
* [TextMate Grammar](/editors/interleaf.tmLanguage.json)
* [GitHub Repository](https://github.com/dpshde/interleaf)
