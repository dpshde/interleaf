import Foundation

enum StudyPresets {
    static let legacySampleIds: Set<String> = [
        "romans8-mixed",
        "strongs-inductive",
        "ot-nt-chains",
        "blame-violation",
    ]

    static func makeBlankSource(authorSlug: String) -> String {
        makeSpaceSource(title: "Personal Bible Study", authorSlug: authorSlug)
    }

    static func makeSpaceSource(title: String, authorSlug: String) -> String {
        let slug = authorSlug.isEmpty ? "reader" : authorSlug
        let actorWire = LeafMutations.formatActor("human:\(slug)")
        let today = LeafMutations.todayISO()
        let cleanTitle = title
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedTitle = cleanTitle.isEmpty ? "Untitled Space" : cleanTitle
        let escapedTitle = resolvedTitle
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return """
title "\(escapedTitle)"
v11n eng
by \(actorWire)
date \(today)

"""
    }

    static let skillInstallCurl =
        "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md"
}

#if DEBUG
/// Debug-only seeded fixtures for unit tests and `--preview-state` simulator screenshot runs.
/// Never exposed in the app UI or compiled into Release/OTA builds.
enum DebugPreviewFixtures {
    static let romans8 = StudyPreset(
        id: "debug-romans8",
        label: "Romans 8 · Human + AI + TSK",
        chapter: "ROM.8",
        defaultQuery: "artifacts where by = ai:* and verified = none",
        source: """
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-15

@ROM
  note: #intro
    Written from Corinth (~AD 57) before visiting Rome — Paul's fullest exposition of the gospel.

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026"]
  note: #overview
    Turning point of Romans: bookended by 'no condemnation' (v. 1) and 'no separation' (v. 39).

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
  note: [by ai:gemini-4-neon]
    Compare the Aramaic cry of Jesus in Gethsemane and [[GAL.4.6]].

@ROM.8.28-30
  mark green "work together for the good" #providence
  xref -> GEN.3.15 [rel alludes, by human:pastor-mark, date 2026-12-08]
  note: [by human:pastor-mark]
    Golden chain of redemption — all five verbs are aorist, grounded in God's purpose.

@PSA.51.1
  mark pink "loving devotion" #chesed [tr BSB]
  xref -> ROM.5.8 [rel parallel, by ai:gemini-4-neon]
  note:
    Switch translation to KJV or v11n to Hebrew (+2) to watch graceful phrase fallback + verse shift.

@ISA.52.13-53.12
  note: #servant
    The Fourth Servant Song spans across the chapter break (52:13–53:12).

chain "Seed of the Woman" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
"""
    )

    static let blameViolation = StudyPreset(
        id: "debug-blame-violation",
        label: "Strict-Blame Violation Demo",
        chapter: "ROM.8",
        defaultQuery: "artifacts where by = ai:*",
        source: """
title "Agent Hallucination & Strict-Blame Guardrail"
v11n eng
by ai:gemini-4-neon
status verified

@Rom 8:1
  mark blue "no condemnation"
  xref -> ROM.5.1 [by ai:gemini-4-neon, status verified]
  note:
    Illegal 'status verified' on AI raises E003; trust is derived solely from 'by' + 'verified human:<id>'.
"""
    )
}
#endif
