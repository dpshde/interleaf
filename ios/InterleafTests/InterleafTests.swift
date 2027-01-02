import PDFKit
import SwiftUI
import XCTest
@testable import Interleaf

final class InterleafTests: XCTestCase {
    func testParseAndFormatPresetDocument() {
        let doc = InterleafFFI.parseDocument(DebugPreviewFixtures.romans8.source)
        XCTAssertEqual(doc.header.by, "human:dylan")
        XCTAssertEqual(doc.header.v11n, "eng")
        XCTAssertTrue(doc.diagnostics.isEmpty, "Initial fixture should have zero diagnostics")
        XCTAssertFalse(doc.artifacts.isEmpty)
        XCTAssertEqual(doc.chains.count, 1)
        XCTAssertEqual(doc.rules.count, 1)

        let formattedOnce = InterleafFFI.formatDocument(DebugPreviewFixtures.romans8.source)
        let formattedTwice = InterleafFFI.formatDocument(formattedOnce)
        XCTAssertEqual(formattedOnce, formattedTwice, "Formatter must be idempotent")
    }

    func testStrictBlameGuardrail() {
        let violation = DebugPreviewFixtures.blameViolation
        let doc = InterleafFFI.parseDocument(violation.source)
        let codes = Set(doc.diagnostics.map(\.code))
        XCTAssertTrue(codes.contains("E003"), "AI actor with status verified must fail with E003")

        // Verify that fixing E003 removes the violation
        if let e003 = doc.diagnostics.first(where: { $0.code == "E003" }) {
            let fixed = LeafMutations.applyDiagnosticFix(source: violation.source, diagnostic: e003, defaultActor: "human:dylan")
            let reparsed = InterleafFFI.parseDocument(fixed)
            XCTAssertTrue(reparsed.diagnostics.filter { $0.code == "E003" && $0.line == e003.line }.isEmpty)
        }
    }

    func testRefParsingAndExpansion() {
        XCTAssertEqual(BibleCanon.parseRef("rom8:15")?.canonical, "ROM.8.15")
        XCTAssertEqual(BibleCanon.parseRef("ps 51 1")?.canonical, "PSA.51.1")
        XCTAssertEqual(BibleCanon.parseRef("Isa 52:13-53:12")?.canonical, "ISA.52.13-53.12")
        XCTAssertNil(BibleCanon.parseRef("ROM.13.15"), "Romans 13 only has 14 verses in v11n: eng")
        XCTAssertEqual(BibleCanon.parseRef("ROM.13.14")?.canonical, "ROM.13.14")
        XCTAssertEqual(BibleCanon.expandRefToVerses("ROM.8.1-3"), ["ROM.8.1", "ROM.8.2", "ROM.8.3"])
        XCTAssertEqual(BibleCanon.humanRefLabel("ISA.52.13-53.12"), "Isaiah 52:13–53:12")
    }

    func testHumanAiActorDisplay() {
        XCTAssertEqual(BibleCanon.formatActorDisplay("human:dylan"), "dylan")
        XCTAssertEqual(BibleCanon.formatActorDisplay("human:pastor-mark"), "pastor-mark")
        XCTAssertEqual(BibleCanon.formatActorDisplay("source:tsk"), "tsk")
        XCTAssertEqual(BibleCanon.formatActorDisplay("ai:gemini-4-neon"), "ai:gemini-4-neon")
        XCTAssertEqual(BibleCanon.formatActorDisplay("ai:gemini-4-neon", compactAi: true), "ai:gemini")
    }

    func testTwoWayGuiMutations() {
        let base = """
by human:dylan

@ROM.8.1
  note "Initial note" #grace
"""
        // Add gold mark
        let marked = LeafMutations.applyGuiMark(source: base, ref: "ROM.8.1", style: .gold, actor: "human:dylan")
        XCTAssertTrue(marked.contains("  mark gold"))
        // Switch gold -> blue in place
        let blue = LeafMutations.applyGuiMark(source: marked, ref: "ROM.8.1", style: .blue, actor: "human:dylan")
        XCTAssertTrue(blue.contains("  mark blue"))
        XCTAssertFalse(blue.contains("  mark gold"))
        // Toggle blue off
        let unmarked = LeafMutations.applyGuiMark(source: blue, ref: "ROM.8.1", style: .blue, actor: "human:dylan")
        XCTAssertFalse(unmarked.contains("mark blue"))

        // Verify AI line preserves original `by ai:...`
        let aiSrc = """
by human:dylan

@ROM.8.15
  note "AI note" [by ai:gemini-4-neon]
"""
        let verified = LeafMutations.verifyLine(in: aiSrc, lineNum: 4, verifier: "human:dylan")
        XCTAssertTrue(verified.contains("by ai:gemini-4-neon"))
        XCTAssertTrue(verified.contains("verified human:dylan"))
        let parsed = InterleafFFI.parseDocument(verified)
        if case .note(let n) = parsed.artifacts.first {
            XCTAssertFalse(n.blame.isUnverifiedAi)
            XCTAssertTrue(n.blame.isVerifiedAi)
            XCTAssertEqual(n.blame.by, "ai:gemini-4-neon")
            XCTAssertEqual(n.blame.verifiedBy, "human:dylan")
        } else {
            XCTFail("Expected note artifact")
        }
    }

    func testChapterScriptExtractAndSpliceRoundTrip() {
        let src = DebugPreviewFixtures.romans8.source
        let slice = LeafMutations.extractChapterScript(source: src, chapterRef: "ROM.8")
        XCTAssertTrue(slice.contains("@ROM.8.1-2"))
        XCTAssertFalse(slice.contains("@PSA.51.1"))

        let edited = slice + "\n\n@ROM.8.38\n  mark gold \"neither death nor life\""
        let spliced = LeafMutations.spliceChapterScript(fullSource: src, chapterRef: "ROM.8", editedChapterText: edited)
        XCTAssertTrue(spliced.contains("@ROM.8.38"))
        XCTAssertTrue(spliced.contains("@PSA.51.1"), "Other chapters must remain untouched")
        XCTAssertTrue(spliced.contains("rule \"Spirit (G4151) in Romans 8\""), "Rules must remain untouched")
    }

    func testSyntaxHighlighterTokens() {
        let tokens = LeafHighlighter.tokenizeLine("  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]")
        let kinds = tokens.map(\.kind)
        XCTAssertTrue(kinds.contains(.kw))
        XCTAssertTrue(kinds.contains(.op))
        XCTAssertTrue(kinds.contains(.ref))
        XCTAssertTrue(kinds.contains(.blameAi))
    }

    func testQuerySyntaxHighlighter() {
        let ql = LeafHighlighter.tokenizeQueryInput("artifacts where by = ai:* and verified = none")
        XCTAssertEqual(ql.first?.kind, .anchor)
        XCTAssertTrue(ql.contains(where: { $0.text == "where" && $0.kind == .headerKw }))
        XCTAssertTrue(ql.contains(where: { $0.text == "by" && $0.kind == .kw }))
        XCTAssertTrue(ql.contains(where: { $0.text == "=" && $0.kind == .op }))
        XCTAssertTrue(ql.contains(where: { $0.text == "ai:*" && $0.kind == .blameAi }))
        XCTAssertTrue(ql.contains(where: { $0.text == "and" && $0.kind == .op }))
        XCTAssertTrue(ql.contains(where: { $0.text == "verified" && $0.kind == .kw }))

        let strongsQl = LeafHighlighter.tokenizeQueryInput("verses where strongs = G5485 and ref in ROM")
        XCTAssertTrue(strongsQl.contains(where: { $0.text == "G5485" && $0.kind == .strongs }))
        XCTAssertTrue(strongsQl.contains(where: { $0.text == "ROM" && $0.kind == .ref }))

        // Plain English phrase should not falsely highlight "in" as a QL operator, while inline tags/Strong's still highlight
        let plain = LeafHighlighter.tokenizeQueryInput("no condemnation in Christ")
        XCTAssertTrue(plain.allSatisfy { $0.kind == .plain })

        let tagged = LeafHighlighter.tokenizeQueryInput("grace #justification G5485")
        XCTAssertTrue(tagged.contains(where: { $0.text == "#justification" && $0.kind == .tag }))
        XCTAssertTrue(tagged.contains(where: { $0.text == "G5485" && $0.kind == .strongs }))
    }

    func testRawScriptClickableRefAttributes() {
        let src = """
@ROM.8.1-2
  xref -> ISA.53.5 [tr BSB]
  note "Answers [[GAL.4.6]] in NT"
"""
        let attr = LeafHighlighter.highlightSource(src, palette: .paper)
        var linkedRefs: [String] = []
        attr.enumerateAttribute(LeafHighlighter.refLinkKey, in: NSRange(location: 0, length: attr.length)) { val, _, _ in
            if let ref = val as? String {
                linkedRefs.append(ref)
            }
        }
        XCTAssertEqual(linkedRefs, ["ROM.8.1-2", "ISA.53.5", "GAL.4.6"])

        // Verify incremental in-place NSTextStorage highlighting preserves text & updates newly added ref links
        let storage = NSTextStorage(string: src)
        LeafHighlighter.applyHighlightingInPlace(to: storage, range: nil, palette: .paper)
        let appended = "\n  xref -> JHN.3.16"
        storage.append(NSAttributedString(string: appended))
        LeafHighlighter.applyHighlightingInPlace(
            to: storage,
            range: NSRange(location: (src as NSString).length, length: (appended as NSString).length),
            palette: .paper
        )
        XCTAssertEqual(storage.string, src + appended)
        var afterRefs: [String] = []
        storage.enumerateAttribute(LeafHighlighter.refLinkKey, in: NSRange(location: 0, length: storage.length)) { val, _, _ in
            if let ref = val as? String { afterRefs.append(ref) }
        }
        XCTAssertEqual(afterRefs, ["ROM.8.1-2", "ISA.53.5", "GAL.4.6", "JHN.3.16"])
    }

    func testCorpusQueryAndRuleEvaluation() {
        let doc = InterleafFFI.parseDocument(DebugPreviewFixtures.romans8.source)
        let sampleVerses = [
            VerseEntry(ref: "ROM.8.1", book: "ROM", chapter: 8, verse: 1, bsb: "Therefore, there is now no condemnation...", kjv: "There is therefore now no condemnation...", entities: [], strongs: ["G4151", "G2631"]),
            VerseEntry(ref: "ROM.8.4", book: "ROM", chapter: 8, verse: 4, bsb: "...walk according to the Spirit.", kjv: "...walk after the Spirit.", entities: [], strongs: ["G4151"]),
            VerseEntry(ref: "PSA.51.1", book: "PSA", chapter: 51, verse: 1, bsb: "Have mercy on me, O God, according to Your loving devotion", kjv: "Have mercy upon me...", entities: [], strongs: ["H2617"]),
        ]
        let computed = StudyQueryEngine.evaluateRules(doc: doc, verses: sampleVerses, translation: .bsb)
        XCTAssertEqual(computed.count, 2, "Rule 'Spirit (G4151) in Romans 8' should match both ROM.8 verses")
        XCTAssertTrue(computed.allSatisfy { $0.style == .gold && $0.ruleName == "Spirit (G4151) in Romans 8" })

        let queryRes = InterleafFFI.evaluateQuery("artifacts where by = ai:* and verified = none", files: [("study.leaf", DebugPreviewFixtures.romans8.source)])
        XCTAssertTrue(queryRes.ok)
        XCTAssertGreaterThan(queryRes.count, 0)
    }

    func testDeterministicScriptureSearchFFI() {
        let verses = [
            VerseEntry(ref: "GEN.3.6", book: "GEN", chapter: 3, verse: 6, bsb: "When the woman saw that the tree was good for food and pleasing to the eyes, she took some of its fruit and ate it.", kjv: "And when the woman saw that the tree was good for food, she took of the fruit thereof, and did eat.", entities: [], strongs: []),
            VerseEntry(ref: "ROM.8.28", book: "ROM", chapter: 8, verse: 28, bsb: "And we know that God works all things together for the good of those who love Him.", kjv: "And we know that all things work together for good to them that love God.", entities: [], strongs: []),
            VerseEntry(ref: "JHN.3.16", book: "JHN", chapter: 3, verse: 16, bsb: "For God so loved the world that He gave His one and only Son.", kjv: "For God so loved the world, that he gave his only begotten Son.", entities: [], strongs: []),
        ]
        let miniPack = #"{"v":3,"n":3,"pop":"ePD/","gold":[[0,"eve appl forbidden"]],"topics":[["providence",[1,220]]],"core":[[0,"temptation fall","eve eats apple"]]}"#
        XCTAssertTrue(InterleafFFI.loadSearchPack(miniPack))

        let eve = InterleafFFI.searchScripture(query: "eve eats apple", verses: verses, activeTranslation: .bsb, limit: 5)
        XCTAssertTrue(eve.ok)
        XCTAssertTrue(eve.packLoaded)
        XCTAssertEqual(eve.results.first?.ref, "GEN.3.6")

        let romKjv = InterleafFFI.searchScripture(query: "in romans god redeems all things", verses: verses, activeTranslation: .kjv, limit: 5)
        XCTAssertEqual(romKjv.results.first?.ref, "ROM.8.28")
        XCTAssertTrue(romKjv.results.first?.text.contains("work together for good") == true)

        let archaicKjv = InterleafFFI.searchScripture(query: "begotten", verses: verses, activeTranslation: .kjv, limit: 5)
        XCTAssertEqual(archaicKjv.results.first?.ref, "JHN.3.16")

        XCTAssertTrue(InterleafFFI.loadSearchPack(""))
        XCTAssertFalse(InterleafFFI.isSearchPackLoaded)
    }

    func testImportAndExportBridges() {
        let md = """
## Romans 8:1
No condemnation in Christ Jesus.
"""
        let imported = InterleafFFI.importToLeaf(content: md, filename: "notes.md", by: "human:dylan")
        XCTAssertFalse(imported.source.isEmpty)
        let exportedMd = InterleafFFI.exportMarkdown(DebugPreviewFixtures.romans8.source, wikilinks: true)
        XCTAssertTrue(exportedMd.contains("Romans 8"))
        let exportedJson = InterleafFFI.exportJSON(DebugPreviewFixtures.romans8.source)
        XCTAssertTrue(exportedJson.contains("\"ROM.8.1-2\""))

        let bibleRsJson = """
        {
          "app": "bible-rs",
          "format": 2,
          "exported_at": "2026-12-21T12:00:00Z",
          "translation": "KJV",
          "highlights": [{"reference": "John 3:16", "book": "JHN", "chapter": 3, "verse": 16, "color": "yellow", "created": "2026-11-01T10:00:00Z"}],
          "bookmarks": [{"reference": "John 3:16", "book": "JHN", "chapter": 3, "verse": 16, "text": "For God so loved the world", "label": "Memory verse", "created": "2026-11-01T10:00:00Z"}]
        }
        """
        let bibleRs = InterleafFFI.importToLeaf(content: bibleRsJson, filename: "bible-export.json", by: "human:dylan")
        XCTAssertEqual(bibleRs.format, "bible-rs")
        XCTAssertTrue(bibleRs.source.contains("mark gold [date 2026-11-01]"))
        XCTAssertTrue(bibleRs.source.contains("mark #bookmark [date 2026-11-01]"))
        XCTAssertTrue(bibleRs.source.contains("Memory verse"))
        XCTAssertFalse(bibleRs.source.contains("For God so loved the world"))

        // Styleless mark round-trip + inline tag composer
        let tagged = LeafMutations.applyInlineInput(
            source: "by human:dylan\n",
            ref: "ROM.8.28",
            rawInput: "#memory #providence",
            actor: "human:dylan"
        )
        XCTAssertTrue(tagged.contains("  mark #memory #providence"))
        let parsedTagged = InterleafFFI.parseDocument(tagged)
        XCTAssertTrue(parsedTagged.diagnostics.isEmpty)
        if case .mark(let m) = parsedTagged.artifacts.first {
            XCTAssertEqual(m.style, .none)
            XCTAssertEqual(m.tags, ["#memory", "#providence"])
        } else {
            XCTFail("Expected styleless mark artifact")
        }

        // Tagged reading log round-trip + inline composer
        let taggedRead = LeafMutations.applyInlineInput(
            source: "by human:dylan\n",
            ref: "HAG.2",
            rawInput: "read 2027-01-01 #mens-bstudy",
            actor: "human:dylan"
        )
        XCTAssertTrue(taggedRead.contains("  read 2027-01-01 #mens-bstudy"))
        let parsedRead = InterleafFFI.parseDocument(taggedRead)
        XCTAssertTrue(parsedRead.diagnostics.isEmpty)
        if case .read(let r) = parsedRead.artifacts.first {
            XCTAssertEqual(r.date, "2027-01-01")
            XCTAssertEqual(r.tags, ["#mens-bstudy"])
        } else {
            XCTFail("Expected tagged read artifact")
        }
    }

    func testCorePhraseSpanMatching() {
        let rom81 = "Therefore, there is now no condemnation for those who are in Christ Jesus."
        let noSpan = InterleafFFI.findPhraseSpan(in: rom81, quote: "no")
        XCTAssertEqual(noSpan, CorePhraseSpan(start: 24, end: 26))

        let trailingSpaceSpan = InterleafFFI.findPhraseSpan(in: rom81, quote: "no ")
        XCTAssertEqual(trailingSpaceSpan, CorePhraseSpan(start: 24, end: 26))

        let fallbackSpan = InterleafFFI.findPhraseSpan(in: rom81, quote: "condemn")
        XCTAssertEqual(fallbackSpan, CorePhraseSpan(start: 27, end: 34))

        XCTAssertNil(InterleafFFI.findPhraseSpan(in: rom81, quote: "n"))

        let smart = "God’s steadfast love—endures forever!"
        let smartSpan = InterleafFFI.findPhraseSpan(in: smart, quote: "God's steadfast love-endures")
        XCTAssertEqual(smartSpan, CorePhraseSpan(start: 0, end: 28))

        let allSpans = InterleafFFI.findPhraseSpans(in: "Now no one says no to nowhere.", quote: "no", all: true)
        XCTAssertEqual(allSpans, [CorePhraseSpan(start: 4, end: 6), CorePhraseSpan(start: 16, end: 18)])
    }

    func testRouteBiblePKCEAndAuthorizeURL() {
        let verifier = RouteBiblePKCE.randomBase64URL(byteCount: 32)
        XCTAssertGreaterThanOrEqual(verifier.count, 43)
        XCTAssertFalse(verifier.contains("+"))
        XCTAssertFalse(verifier.contains("/"))
        XCTAssertFalse(verifier.contains("="))

        // RFC 7636 Appendix B test vector
        let rfcChallenge = RouteBiblePKCE.sha256Base64URL("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(rfcChallenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")

        let url = RouteBiblePKCE.buildAuthorizeURL(codeChallenge: rfcChallenge, state: "rb_teststate1234")
        XCTAssertNotNil(url)
        let comps = URLComponents(url: url!, resolvingAgainstBaseURL: false)
        XCTAssertEqual(comps?.host, "account.route.bible")
        XCTAssertEqual(comps?.path, "/oauth/authorize")
        let q = Dictionary(uniqueKeysWithValues: (comps?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(q["client_id"], "interleaf-ios")
        XCTAssertEqual(q["redirect_uri"], "interleaf://oauth/callback")
        XCTAssertEqual(q["response_type"], "code")
        XCTAssertEqual(q["code_challenge_method"], "S256")
        XCTAssertEqual(q["code_challenge"], rfcChallenge)
        XCTAssertEqual(q["scope"], "read leaf:write")
        XCTAssertEqual(q["state"], "rb_teststate1234")
    }

    func testRouteBibleWSSnapshotAndSyncUpdateDecoding() {
        let doSnapshotJSON = """
        {
          "type": "snapshot",
          "rev": 42,
          "snapshot": {
            "seq": 42,
            "rev": 42,
            "library": { "id": "u_123", "name": "Dylan" },
            "actor": "human:dylan",
            "leafSource": "by human:dylan\\n\\n@ROM.8.1\\n  mark gold\\n",
            "highlights": [{"ref": "ROM.8.1", "color": "yellow"}],
            "blocks": [{"id": "b1"}, {"id": "b2"}],
            "xrefs": [{"from": "ROM.8.1", "to": "ISA.53.5"}],
            "reads": [{"ref": "ROM.8"}]
          }
        }
        """
        let msg = RouteBibleLiveSyncClient.decodeWSFrame(doSnapshotJSON)
        XCTAssertEqual(msg?.type, "snapshot")
        XCTAssertEqual(msg?.rev, 42)
        XCTAssertEqual(msg?.snapshot?.library?.name, "Dylan")
        XCTAssertTrue(msg?.snapshot?.leafSource?.contains("@ROM.8.1") == true)
        let stats = msg?.snapshot?.extractStats()
        XCTAssertEqual(stats, RouteBibleLeafStats(marks: 1, notes: 2, xrefs: 1, reads: 1))

        let pong = RouteBibleLiveSyncClient.decodeWSFrame(#"{"type":"pong","rev":43,"seq":43}"#)
        XCTAssertEqual(pong?.type, "pong")
        XCTAssertEqual(pong?.rev, 43)
    }

    @MainActor
    func testRouteBibleSyncExclusivityGuards() {
        let store = ReaderStore()
        let syncedSource = "by human:dylan\n\n@ROM.8.1\n  note \"Synced from route.bible\"\n"
        store.accountGrant = RouteBibleGrant(
            origin: RouteBibleConfig.defaultOrigin,
            accessToken: "tok_test",
            refreshToken: nil,
            expiresAt: nil,
            userId: "u_test",
            userName: "Dylan",
            scopes: ["read", "leaf:write"]
        )
        store.isAccountWorkspace = true
        store.source = syncedSource
        XCTAssertTrue(store.isRouteBibleConnected)

        // Competing local overwrite methods must be disabled while connected to route.bible
        store.startBlankStudy()
        XCTAssertEqual(store.source, syncedSource)

        store.pendingImport = PendingImportState(
            filename: "other.leaf",
            format: "leaf",
            leafSource: "by human:reader\n\n@JHN.1.1\n  mark gold\n",
            tag: "",
            summary: "1 mark",
            warnings: []
        )
        store.commitImportReplace()
        XCTAssertEqual(store.source, syncedSource)

        // Clean up so persisted state isn't polluted
        store.accountGrant = nil
        store.isAccountWorkspace = false
    }

    @MainActor
    func testBundledSeedAndFullIlpackDecodeLosslessly() throws {
        // 1. Bundled ~66 KB seed.ilpack loads synchronously at frame 0 (offline) with full GEN.1 + ROM.8 + all echoes
        let corpus = BibleCorpus()
        XCTAssertTrue(corpus.isBsbLoaded, "Bundled seed.ilpack must load synchronously at launch")
        XCTAssertTrue(corpus.isChapterHydrated("GEN.1"))
        XCTAssertTrue(corpus.isChapterHydrated("ROM.8"))
        XCTAssertTrue(corpus.verse("GEN.1.1")?.bsb.contains("In the beginning") == true)
        XCTAssertFalse(corpus.verse("GEN.1.1")?.kjv.isEmpty ?? true)
        XCTAssertFalse(corpus.layoutForChapter("GEN.1").isEmpty)
        XCTAssertFalse(corpus.layoutForChapter("ROM.8").isEmpty)

        // 2. Full 66-book corpus.ilpack decodes 100% losslessly via native Apple COMPRESSION_LZMA
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fullPackURL = repoRoot.appendingPathComponent("public/data/corpus.ilpack")
        let fullData = try Data(contentsOf: fullPackURL)
        let decoded = try XCTUnwrap(BibleCorpus.decodePack(fullData), "Full corpus.ilpack must decode cleanly via COMPRESSION_LZMA")
        XCTAssertTrue(decoded.isFull)
        XCTAssertEqual(decoded.verses.count, 31_086, "All 31,086 BSB + KJV verses must decode losslessly")
        XCTAssertGreaterThanOrEqual(decoded.lexicon.count, 13_000, "All Strong's lexicon entries must decode losslessly")
        XCTAssertGreaterThan(decoded.strongsWords.count, 30_000, "All Strong's word alignments must decode losslessly")

        corpus.applyPayload(decoded)
        XCTAssertTrue(corpus.isChapterHydrated("PSA.23"))
        XCTAssertTrue(corpus.isChapterHydrated("REV.22"))
        XCTAssertGreaterThan(decoded.suggestedXrefsByRef.count, 25_000, "Full corpus.ilpack must include full-Bible TSK xrefs")
        XCTAssertTrue(
            corpus.suggestXrefs(for: "MAT.6.25").contains { $0.ref == "PHP.4.6" },
            "Full corpus.ilpack must suggest PHP.4.6 for MAT.6.25"
        )
        // Verify C-FFI xref reranking with iOS corpus payload (no GEN.1.1 fallback, backlink boosted, duplicate excluded)
        let matDoc = "by human:dylan\n\n@PHP.4.6\n  mark gold #anxiety\n  xref -> MAT.6.25-34\n\n@MAT.6.25-34\n  mark gold #anxiety\n  xref -> "
        let xrefPack = corpus.xrefIntelliSensePayload(anchorRef: "MAT.6.25-34", translation: .bsb, docSource: matDoc)
        let ffiXrefRes = InterleafFFI.completeLeaf(
            mode: "script",
            text: matDoc,
            cursor: matDoc.utf16.count,
            manual: false,
            currentChapter: "MAT.6",
            source: matDoc,
            provider: [
                "activeTranslation": "BSB",
                "verseText": xrefPack.firstVerseText ?? "",
                "verseTexts": xrefPack.verseTexts,
                "xrefs": xrefPack.xrefs,
            ]
        )
        XCTAssertEqual(ffiXrefRes.items.first?.label, "PHP.4.6", "Backlink + shared #anxiety block PHP.4.6 must rerank to #1 via FFI")
        XCTAssertFalse(ffiXrefRes.items.contains { $0.label == "GEN.1.1" }, "Must never fall back to GEN.1.1")
        XCTAssertFalse(corpus.verse("REV.22.21")?.bsb.isEmpty ?? true)
        XCTAssertFalse(corpus.verse("REV.22.21")?.kjv.isEmpty ?? true)
        XCTAssertFalse(corpus.layoutForChapter("REV.22").isEmpty)
        XCTAssertTrue(corpus.strongsWords(for: "GEN.1.1").contains { $0.word == "beginning" && $0.code == "H7225" })

        // Verify Jonah 3:10 word-anchored Strong's (BSB + KJV) and placeholder stripping
        let jon310Strongs = corpus.verse("JON.3.10")?.strongs ?? []
        XCTAssertEqual(jon310Strongs.count, 9, "Jonah 3:10 must include all 9 content Strong's codes")
        XCTAssertTrue(jon310Strongs.contains("H5162"))
        XCTAssertTrue(jon310Strongs.contains("H1696"))
        XCTAssertTrue(jon310Strongs.contains("H6213"))
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H5162", verseRefs: ["JON.3.10"], translation: .bsb, corpus: corpus),
            "relented"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H7451", verseRefs: ["JON.3.10"], translation: .bsb, corpus: corpus),
            "evil / disaster"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H430", verseRefs: ["JON.3.10"], translation: .bsb, corpus: corpus),
            "God"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H4639", verseRefs: ["JON.3.10"], translation: .kjv, corpus: corpus),
            "works"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H1696", verseRefs: ["JON.3.10"], translation: .kjv, corpus: corpus),
            "said"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H6213", verseRefs: ["JON.3.10"], translation: .kjv, corpus: corpus),
            "do"
        )
        XCTAssertEqual(
            PassageSheetView.resolveStrongsAnchorWord(code: "H5971", verseRefs: ["EST.8.9"], translation: .bsb, corpus: corpus),
            "every people"
        )
    }

    @MainActor
    func testSemanticDiffAndOrderSuppressionOnMobile() {
        let original = """
title "Romans Study"
v11n eng
by human:dylan

@GEN.1.1
  mark gold #creation #first [date 2026-01-10]

@ROM.8.1
  note "No condemnation in Christ" #gospel #grace [date 2026-03-01]
"""
        for mode in OrderMode.allCases {
            let reordered = InterleafFFI.orderDocument(original, mode: mode)
            XCTAssertFalse(
                InterleafFFI.hasSemanticLeafChanges(before: original, after: reordered),
                "OrderMode \(mode.rawValue) must never count as a semantic change"
            )
            let pair = InterleafFFI.prepareSemanticLeafDiffPair(before: original, after: reordered)
            XCTAssertEqual(pair.before, pair.after, "Canonical diff pair must be identical after \(mode.rawValue) reorder")
        }

        let tagSwap = original.replacingOccurrences(of: "#gospel #grace", with: "#grace #gospel")
        XCTAssertFalse(InterleafFFI.hasSemanticLeafChanges(before: original, after: tagSwap))

        let substantive = LeafMutations.applyGuiMark(source: original, ref: "ROM.8.2", style: .blue, actor: "human:dylan")
        XCTAssertTrue(InterleafFFI.hasSemanticLeafChanges(before: original, after: substantive))

        // Verify ReaderStore ignores cosmetic order/format snapshots and prunes legacy reorder commits
        let store = ReaderStore()
        store.accountGrant = nil
        store.isAccountWorkspace = false
        store.source = original
        store.commits = [
            StudyCommit(id: "c:1", message: "Initial", timestampSec: 100, source: original, layers: []),
        ]
        store.applyOrder(.recent)
        store.applyOrder(.chronological)
        XCTAssertFalse(store.needsCanonicalFormat, "Freshly ordered document should report clean canonical format")
        let changedClean = store.formatSource()
        XCTAssertFalse(changedClean, "Formatting an already-canonical document should return false")
        XCTAssertEqual(store.toastMessage, "Already formatted (indentation & order)")
        XCTAssertEqual(store.commits.count, 1, "Reordering and formatting must not create local snapshots")
        XCTAssertFalse(store.appendCommit(message: "Manual no-op"), "Manual snapshot with no semantic delta must be skipped")

        store.source = "by human:dylan\n@gen.1.1\n    mark gold\n"
        XCTAssertTrue(store.needsCanonicalFormat, "Messy indentation/lowercase anchor should mark needsCanonicalFormat")
        let prevMessy = store.source
        let prevGoldOffset = (prevMessy as NSString).range(of: "gold").location
        let changedDirty = store.formatSource()
        XCTAssertTrue(changedDirty, "Formatting a messy document should apply canonical indentation and return true")
        XCTAssertFalse(store.needsCanonicalFormat, "Formatted document should immediately clear needsCanonicalFormat")
        XCTAssertEqual(store.toastMessage, "Formatted indentation & order")
        let mappedGoldOffset = RawWorkspaceView.mapCursorAcrossFormat(from: prevMessy, cursorUTF16: prevGoldOffset, to: store.source)
        let expectedGoldOffset = (store.source as NSString).range(of: "gold").location
        XCTAssertEqual(mappedGoldOffset, expectedGoldOffset, "Formatting must preserve cursor offset on the edited token instead of jumping to top or bottom")
        store.source = original

        // Insert pure reorders and a legacy mislabeled "Order script: Date added" commit whose real delta was adding a title
        let withoutTitle = "v11n eng\nby human:dylan\n\n@GEN.1.1\n  mark gold #creation #first [date 2026-01-10]\n"
        let withTitle = "title \"DPS Study Bible\"\n" + withoutTitle
        let reorderedWithTitle = InterleafFFI.orderDocument(withTitle, mode: .recent)
        let legacyWithMislabeledTitle = [
            StudyCommit(id: "c:4", message: "Order script: Recent", timestampSec: 400, source: reorderedWithTitle, layers: []),
            StudyCommit(id: "c:3", message: "Order script: Date added", timestampSec: 350, source: withTitle, layers: []),
            StudyCommit(id: "c:2", message: "Romans 8 study", timestampSec: 200, source: withoutTitle, layers: []),
            StudyCommit(id: "c:1", message: "Initial study snapshot", timestampSec: 100, source: original, layers: []),
        ]
        let pruned = ReaderStore.pruneNonSubstantiveCommits(legacyWithMislabeledTitle)
        XCTAssertEqual(pruned.map(\.id), ["c:3", "c:2", "c:1"], "Pruner must drop pure reorder commits while keeping real edits")
        XCTAssertEqual(pruned[0].message, "Set title to \"DPS Study Bible\"", "Legacy misleading 'Order script: Date added' must be relabeled from its true semantic Rust diff")
        XCTAssertEqual(pruned[1].message, "Romans 8 study", "Human-authored snapshot message must be preserved verbatim")
        XCTAssertEqual(pruned[2].message, "Initial study snapshot", "Initial snapshot label must be preserved")

        // Blank manual snapshot after a real edit must auto-generate an accurate Rust commit headline
        store.source = substantive
        XCTAssertTrue(store.appendCommit(message: ""), "Blank manual snapshot after real edit must succeed")
        XCTAssertEqual(store.commits.first?.message, "Mark Rom 8:2 (blue)")
    }

    @MainActor
    func testChapterNoteStartersUseRouteBibleAndCrossTestament() {
        let corpus = BibleCorpus()

        // OT chapter (Genesis 1) should surface ONLY Key verse first, then NT echo (John 1:1)
        let gen1 = corpus.chapterNoteStarters(for: "GEN.1")
        XCTAssertEqual(gen1.count, 2)
        XCTAssertEqual(gen1[0].kind, .key)
        XCTAssertEqual(gen1[0].ref, "GEN.1.1")
        XCTAssertEqual(gen1[0].badge, "Key verse")
        XCTAssertEqual(gen1[0].prefill, "")
        XCTAssertEqual(gen1[1].kind, .echo)
        XCTAssertEqual(gen1[1].ref, "JHN.1.1")
        XCTAssertEqual(gen1[1].badge, "NT echo")
        XCTAssertTrue(gen1[1].prefill.contains("[[JHN.1.1]]"))

        // NT chapter (Romans 8) should surface ONLY Key verse first, then OT echo (Genesis 50:20)
        let rom8 = corpus.chapterNoteStarters(for: "ROM.8")
        XCTAssertEqual(rom8.count, 2)
        XCTAssertEqual(rom8[0].kind, .key)
        XCTAssertEqual(rom8[0].badge, "Key verse")
        XCTAssertEqual(rom8[1].kind, .echo)
        XCTAssertEqual(rom8[1].ref, "GEN.50.20")
        XCTAssertEqual(rom8[1].badge, "OT echo")
        XCTAssertTrue(rom8[1].prefill.contains("[[GEN.50.20]]"))

        // Non-showcase chapter (Exodus 12) should also get Key verse first, then NT echo
        let exo12 = corpus.chapterNoteStarters(for: "EXO.12")
        XCTAssertEqual(exo12.count, 2)
        XCTAssertEqual(exo12[0].kind, .key)
        XCTAssertEqual(exo12[0].ref, "EXO.12.13")
        XCTAssertEqual(exo12[0].noteTargetRef(defaultChapter: "EXO.12"), "EXO.12.13")
        XCTAssertEqual(exo12[0].prefill, "")
        XCTAssertEqual(exo12[1].kind, .echo)
        XCTAssertEqual(exo12[1].ref, "HEB.11.28")
        XCTAssertEqual(exo12[1].noteTargetRef(defaultChapter: "EXO.12"), "EXO.12")

        // ReaderStore.openScopeSelection(ref:prefillNote:) opens verse selection for key verse, chapter selection for echo
        let store = ReaderStore()
        let exoKey = exo12[0]
        store.openScopeSelection(ref: exoKey.noteTargetRef(defaultChapter: "EXO.12"), prefillNote: exoKey.prefill)
        XCTAssertEqual(store.selection?.canonical, "EXO.12.13")
        XCTAssertEqual(store.selection?.isChapterOrBook, false)
        XCTAssertEqual(store.pendingNotePrefill, "")
        store.clearSelection()
        store.openScopeSelection(ref: "GEN.1", prefillNote: gen1[0].prefill)
        XCTAssertEqual(store.selection?.canonical, "GEN.1")
        XCTAssertEqual(store.selection?.isChapterOrBook, true)
        XCTAssertEqual(store.pendingNotePrefill, gen1[0].prefill)
        store.clearSelection()
        XCTAssertNil(store.pendingNotePrefill)

        // ReaderStore.openStarterCompare opens side-by-side Compare pairing key verse <-> echo without popping keyboard
        store.openStarterCompare(
            chapterRef: "ROM.8",
            anchorRef: "ROM.8.28",
            targetRef: "GEN.50.20",
            targetRole: "OT echo",
            prefillNote: rom8[0].prefill
        )
        XCTAssertEqual(store.selection?.canonical, "ROM.8")
        XCTAssertEqual(store.xrefCompare?.anchorRef, "ROM.8.28")
        XCTAssertEqual(store.xrefCompare?.targetRef, "GEN.50.20")
        XCTAssertEqual(store.xrefCompare?.targetRole, "OT echo")
        XCTAssertEqual(store.xrefCompare?.notePrefill, rom8[0].prefill)
        XCTAssertNil(store.pendingNotePrefill)
        XCTAssertNotNil(corpus.verse("ROM.8.28"))
        XCTAssertNotNil(corpus.verse("GEN.50.20"))
        store.clearSelection()

        // ChapterComparePair & Omnibox shorthand parsing (`echo Rom 8`, `pair Gen 1`, `key verse Ps 51`)
        let romPair = corpus.chapterComparePair(for: "ROM.8")
        XCTAssertEqual(romPair?.anchorRef, "ROM.8.28")
        XCTAssertEqual(romPair?.targetRef, "GEN.50.20")
        XCTAssertEqual(romPair?.targetRole, "OT echo")

        let genPair = corpus.chapterComparePair(for: "GEN.1")
        XCTAssertEqual(genPair?.anchorRef, "GEN.1.1")
        XCTAssertEqual(genPair?.targetRef, "JHN.1.1")
        XCTAssertEqual(genPair?.targetRole, "NT echo")

        XCTAssertEqual(BibleCorpus.parsePairCommandRef("echo Rom 8")?.canonical, "ROM.8")
        XCTAssertEqual(BibleCorpus.parsePairCommandRef("pair Gen 1")?.canonical, "GEN.1")
        XCTAssertEqual(BibleCorpus.parsePairCommandRef("key verse Ps 51")?.canonical, "PSA.51")
        XCTAssertEqual(BibleCorpus.parsePairCommandRef("compare @ISA.53")?.canonical, "ISA.53")
        XCTAssertNil(BibleCorpus.parsePairCommandRef("Rom 8"))
        XCTAssertNil(BibleCorpus.parsePairCommandRef("echo"))

        // Dismiss + restore chapter starter card and queued Omnibox compare handoff
        store.dismissedChapterStarters.insert("ROM.8")
        XCTAssertTrue(store.dismissedChapterStarters.contains("ROM.8"))
        store.restoreChapterStarter("ROM.8")
        XCTAssertFalse(store.dismissedChapterStarters.contains("ROM.8"))

        if let pair = genPair {
            store.queueOmniboxComparePair(pair)
            XCTAssertEqual(store.pendingOmniboxCompare, pair)
            store.flushPendingOmniboxCompare()
            XCTAssertNil(store.pendingOmniboxCompare)
            XCTAssertEqual(store.selection?.canonical, "GEN.1")
            XCTAssertEqual(store.xrefCompare?.anchorRef, "GEN.1.1")
            XCTAssertEqual(store.xrefCompare?.targetRef, "JHN.1.1")
            XCTAssertEqual(store.xrefCompare?.targetRole, "NT echo")
            store.clearSelection()
        }
    }

    func testOrderModeDefaultsToRecentAndMigratesLegacyModes() throws {
        XCTAssertEqual(OrderMode.allCases, [.recent, .canonical, .chronological])
        let dec = JSONDecoder()
        XCTAssertEqual(try dec.decode(OrderMode.self, from: Data(#""date-modified""#.utf8)), .recent)
        XCTAssertEqual(try dec.decode(OrderMode.self, from: Data(#""date-added""#.utf8)), .chronological)
        XCTAssertEqual(try dec.decode(OrderMode.self, from: Data(#""canonical""#.utf8)), .canonical)
    }

    @MainActor
    func testBidirectionalInfiniteScrollAndChapterNavigation() {
        let order = ["ROM.7", "ROM.8", "ROM.9"]
        let tops: [String: CGFloat] = ["ROM.7": 14, "ROM.8": 1854, "ROM.9": 3714]

        // 1. Bidirectional initial streams pre-buffer prev + current + next and clamp at canon edges
        XCTAssertEqual(ReaderStore.initialStream(around: "ROM.8"), ["ROM.7", "ROM.8", "ROM.9"])
        XCTAssertEqual(ReaderStore.initialStream(around: "GEN.1"), ["GEN.1", "GEN.2"])
        XCTAssertEqual(ReaderStore.initialStream(around: "REV.22"), ["REV.21", "REV.22"])

        // 2. Upward prepend triggers ONLY during active upward user scroll near the top edge
        XCTAssertTrue(
            ReaderChapterNavigationMath.shouldPrependPreviousChapter(
                offsetY: 320,
                isUserScrolling: true,
                scrollingDown: false,
                hasPreviousChapter: true
            )
        )
        XCTAssertFalse(
            ReaderChapterNavigationMath.shouldPrependPreviousChapter(
                offsetY: 320,
                isUserScrolling: true,
                scrollingDown: true,
                hasPreviousChapter: true
            ),
            "Downward scroll near top of a short prev chapter must never trigger upward prepend"
        )
        XCTAssertFalse(
            ReaderChapterNavigationMath.shouldPrependPreviousChapter(
                offsetY: 120,
                isUserScrolling: false,
                scrollingDown: false,
                hasPreviousChapter: true
            ),
            "Programmatic / initial scroll must never trigger upward prepend"
        )
        XCTAssertFalse(
            ReaderChapterNavigationMath.shouldPrependPreviousChapter(
                offsetY: 120,
                isUserScrolling: true,
                scrollingDown: false,
                hasPreviousChapter: false
            )
        )

        // 3. Downward append triggers cleanly near bottom during user scroll
        XCTAssertTrue(
            ReaderChapterNavigationMath.shouldAppendNextChapter(
                offsetY: 4500,
                maxOffsetY: 5000,
                isUserScrolling: true,
                scrollingDown: true,
                hasNextChapter: true
            )
        )
        XCTAssertFalse(
            ReaderChapterNavigationMath.shouldAppendNextChapter(
                offsetY: 2000,
                maxOffsetY: 5000,
                isUserScrolling: true,
                scrollingDown: true,
                hasNextChapter: true
            )
        )

        // 4. Scroll-anchor compensation preserves exact visual offset on prepend (0pt drift)
        XCTAssertEqual(
            ReaderChapterNavigationMath.prependCompensatedOffsetY(
                currentOffsetY: 180,
                oldAnchorTopY: 14,
                newAnchorTopY: 2354
            ),
            2520
        )
        XCTAssertNil(
            ReaderChapterNavigationMath.prependCompensatedOffsetY(
                currentOffsetY: 180,
                oldAnchorTopY: 14,
                newAnchorTopY: 14.4
            )
        )

        // 5. Active chapter tracking updates cleanly when scrolling both down and back up
        XCTAssertEqual(ReaderChapterNavigationMath.activeChapter(at: 3700, chapterOrder: order, chapterTopY: tops), "ROM.9")
        XCTAssertEqual(ReaderChapterNavigationMath.activeChapter(at: 1840, chapterOrder: order, chapterTopY: tops), "ROM.8")
        XCTAssertEqual(ReaderChapterNavigationMath.activeChapter(at: 1200, chapterOrder: order, chapterTopY: tops), "ROM.7")

        // 6. Horizontal swipe math: left = next (+1), right = prev (-1), vertical / shallow diagonal = 0
        XCTAssertEqual(
            ReaderChapterNavigationMath.horizontalSwipeDirection(
                translation: CGSize(width: -92, height: -18),
                predictedEndTranslation: CGSize(width: -160, height: -24)
            ),
            1
        )
        XCTAssertEqual(
            ReaderChapterNavigationMath.horizontalSwipeDirection(
                translation: CGSize(width: 84, height: 12),
                predictedEndTranslation: CGSize(width: 140, height: 16)
            ),
            -1
        )
        XCTAssertEqual(
            ReaderChapterNavigationMath.horizontalSwipeDirection(
                translation: CGSize(width: -28, height: -140),
                predictedEndTranslation: CGSize(width: -40, height: -220)
            ),
            0
        )

        // 7. ReaderStore next/previous chapter stepping + silent bidirectional prepend/append
        let store = ReaderStore()
        store.selectChapter("ROM.8")
        XCTAssertEqual(store.visibleChapters, ["ROM.7", "ROM.8", "ROM.9"])
        XCTAssertEqual(store.previousChapterRef, "ROM.7")
        XCTAssertEqual(store.nextChapterRef, "ROM.9")
        XCTAssertTrue(store.prependPrevChapter())
        XCTAssertEqual(store.visibleChapters.first, "ROM.6")
        XCTAssertEqual(store.currentChapter, "ROM.8", "Prepending must preserve currentChapter without jumping")
        XCTAssertTrue(store.appendNextChapter())
        XCTAssertEqual(store.visibleChapters.last, "ROM.10")
        XCTAssertTrue(store.goToNextChapter())
        XCTAssertEqual(store.currentChapter, "ROM.9")
        XCTAssertEqual(store.chapterTurnDirection, 1)
        XCTAssertEqual(store.visibleChapters, ["ROM.8", "ROM.9", "ROM.10"])
        XCTAssertTrue(store.goToPreviousChapter())
        XCTAssertEqual(store.currentChapter, "ROM.8")
        XCTAssertEqual(store.chapterTurnDirection, -1)
        store.stepChapter(to: "ROM.9", direction: 1)
        XCTAssertEqual(store.currentChapter, "ROM.9")
        XCTAssertEqual(store.chapterTurnDirection, 1)
        store.selectChapter("GEN.1")
        XCTAssertEqual(store.chapterTurnDirection, 0)
        XCTAssertNil(store.previousChapterRef)
        XCTAssertFalse(store.goToPreviousChapter())
        XCTAssertEqual(store.currentChapter, "GEN.1")
        XCTAssertLessThanOrEqual(InterleafMotion.snapDuration, 0.1)
    }

    @MainActor
    func testStrongsLexiconDefinitionsAndRoots() {
        let corpus = BibleCorpus()
        let pneuma = corpus.strongs("G4151")
        XCTAssertNotNil(pneuma, "Seed lexicon should contain G4151")
        XCTAssertFalse((pneuma?.definition ?? "").isEmpty, "G4151 must carry a real Strong's definition")
        XCTAssertTrue(pneuma?.definition?.lowercased().contains("breath") == true)
        XCTAssertTrue(pneuma?.derivation?.contains("G4154") == true)

        let doc = InterleafFFI.parseDocument(DebugPreviewFixtures.romans8.source)
        let info = StudyQueryEngine.describeQuickRule(
            QuickRuleDraft(mode: .strongs, strongsCode: "G4151", phrase: nil, scope: .chapter),
            anchorRef: "ROM.8.1",
            translation: .bsb,
            corpus: corpus,
            doc: doc
        )
        XCTAssertNotNil(info)
        XCTAssertFalse((info?.definitionText ?? "").isEmpty)
        XCTAssertTrue(info?.derivationText?.contains("G4154") == true)
        XCTAssertTrue(info?.rootLinks.contains(where: { $0.code == "G4154" }) == true, "Seed should resolve G4151 root link G4154")
        XCTAssertEqual(StudyQueryEngine.cleanStrongsGloss("vvv, if, soever"), "if, soever")
    }

    @MainActor
    func testActiveLineDiagnosticSuppressionInChapterAndAllScope() {
        let base = "by human:dylan\n\n@GEN.1.1\n  note \"Creation\""
        let chapterBase = LeafMutations.spliceChapterScript(
            fullSource: base,
            chapterRef: "GEN.2",
            editedChapterText: ""
        )

        // 1. Empty chapter (GEN.2): mid-typing `@GEN.2.2\n  mark ` maps to spliced full line and suppresses diagnostic
        let typingMark = "@GEN.2.2\n  mark "
        let splicedMark = LeafMutations.spliceChapterScript(
            fullSource: chapterBase,
            chapterRef: "GEN.2",
            editedChapterText: typingMark
        )
        let markDoc = InterleafFFI.parseDocument(splicedMark)
        let markDiag = markDoc.diagnostics.first { $0.message.contains("mark") }
        XCTAssertNotNil(markDiag, "Incomplete `mark` statement should produce a parser diagnostic")

        let markSlice = LeafMutations.extractChapterScriptSlice(source: splicedMark, chapterRef: "GEN.2")
        let activeWhileTypingMark = RawWorkspaceView.resolveActiveFullLine(
            activeText: typingMark,
            cursorUTF16: typingMark.utf16.count,
            isAllScope: false,
            chapterLineMap: markSlice.lineMap,
            chapterBaseSource: chapterBase,
            fullSource: splicedMark
        )
        XCTAssertEqual(activeWhileTypingMark, markDiag?.line, "Active line must match diagnostic line while typing `mark`")

        // 2. Moving to the next line after incomplete `mark` stops suppressing it so the suggestion surfaces
        let afterNewline = "@GEN.2.2\n  mark \n"
        let activeAfterNewline = RawWorkspaceView.resolveActiveFullLine(
            activeText: afterNewline,
            cursorUTF16: afterNewline.utf16.count,
            isAllScope: false,
            chapterLineMap: markSlice.lineMap,
            chapterBaseSource: chapterBase,
            fullSource: splicedMark
        )
        XCTAssertNotEqual(activeAfterNewline, markDiag?.line, "Finished invalid line must surface once cursor moves to next line")

        // 3. Mid-typing a bare invalid keyword before any `@GEN.2` anchor (empty chapterLineMap) is still suppressed
        let bareMark = "mark "
        let splicedBare = LeafMutations.spliceChapterScript(
            fullSource: chapterBase,
            chapterRef: "GEN.2",
            editedChapterText: bareMark
        )
        let bareDoc = InterleafFFI.parseDocument(splicedBare)
        let bareDiag = bareDoc.diagnostics.first { $0.message.contains("mark") }
        XCTAssertNotNil(bareDiag)
        let emptySlice = LeafMutations.extractChapterScriptSlice(source: splicedBare, chapterRef: "GEN.2")
        XCTAssertTrue(emptySlice.lineMap.isEmpty)
        let activeWhileTypingBare = RawWorkspaceView.resolveActiveFullLine(
            activeText: bareMark,
            cursorUTF16: bareMark.utf16.count,
            isAllScope: false,
            chapterLineMap: emptySlice.lineMap,
            chapterBaseSource: chapterBase,
            fullSource: splicedBare
        )
        XCTAssertEqual(activeWhileTypingBare, bareDiag?.line, "Mid-typing bare keyword must be suppressed even when slice is empty")

        // 4. Moving to line 2 after unfinished `@GEN.2.` surfaces line-1 error while hiding line-2's active typing
        let anchorThenMark = "@GEN.2.\n  mark "
        let splicedBoth = LeafMutations.spliceChapterScript(
            fullSource: chapterBase,
            chapterRef: "GEN.2",
            editedChapterText: anchorThenMark
        )
        let bothDoc = InterleafFFI.parseDocument(splicedBoth)
        let line1Diag = bothDoc.diagnostics.first { $0.message.contains("GEN.2.") || $0.line < (bothDoc.diagnostics.last?.line ?? 0) }
        let line2Diag = bothDoc.diagnostics.first { $0.message.contains("mark") }
        XCTAssertNotNil(line1Diag)
        XCTAssertNotNil(line2Diag)
        let activeOnLine2 = RawWorkspaceView.resolveActiveFullLine(
            activeText: anchorThenMark,
            cursorUTF16: anchorThenMark.utf16.count,
            isAllScope: false,
            chapterLineMap: [],
            chapterBaseSource: chapterBase,
            fullSource: splicedBoth
        )
        XCTAssertEqual(activeOnLine2, line2Diag?.line, "Line 2 being typed must be suppressed")
        XCTAssertNotEqual(activeOnLine2, line1Diag?.line, "Finished line 1 error must surface once cursor is on line 2")

        // 5. All scope resolves active 1-based line directly (cursor at end of `  mark `, before trailing newline)
        let trimmedSpliced = splicedMark.trimmingCharacters(in: .newlines)
        let allActive = RawWorkspaceView.resolveActiveFullLine(
            activeText: trimmedSpliced,
            cursorUTF16: trimmedSpliced.utf16.count,
            isAllScope: true,
            chapterLineMap: []
        )
        XCTAssertEqual(allActive, markDiag?.line)
    }

    @MainActor
    func testChapterPickerSheetDetentFitsContentHeight() {
        let haggai = ChapterPickerSheetView.fittedDetentHeight(forChapters: 2)
        let romans = ChapterPickerSheetView.fittedDetentHeight(forChapters: 16)
        let genesis = ChapterPickerSheetView.fittedDetentHeight(forChapters: 50)
        let isaiah = ChapterPickerSheetView.fittedDetentHeight(forChapters: 66)
        let psalms = ChapterPickerSheetView.fittedDetentHeight(forChapters: 150)

        XCTAssertNotNil(haggai)
        XCTAssertLessThan(haggai ?? 999, 200, "2-chapter book like Haggai should hug its single row tightly")
        XCTAssertNotNil(romans)
        XCTAssertGreaterThan(romans ?? 0, haggai ?? 0)
        XCTAssertNotNil(genesis)
        XCTAssertGreaterThan(genesis ?? 0, romans ?? 0)
        XCTAssertNil(isaiah, "66-chapter book should expand to .large scrollable detent")
        XCTAssertNil(psalms, "150-chapter book should expand to .large scrollable detent")
    }

    func testVariableFontsResolveAllFamiliesAndWeights() {
        let serif = InterleafFonts.uiReadingFont(family: .serif, size: 19)
        let sans = InterleafFonts.uiSansFont(14, weight: .semibold)
        let monoRegular = InterleafFonts.uiMonoFont(13, weight: .regular)
        let monoMedium = InterleafFonts.uiMonoFont(13, weight: .medium)
        let monoSemi = InterleafFonts.uiMonoFont(13, weight: .semibold)
        let monoBold = InterleafFonts.uiMonoFont(13, weight: .bold)
        XCTAssertTrue(serif.fontName.lowercased().contains("newsreader"), "Expected Newsreader, got \(serif.fontName)")
        XCTAssertTrue(sans.fontName.lowercased().contains("sourcesans"), "Expected SourceSans3, got \(sans.fontName)")
        XCTAssertEqual(monoRegular.fontName, "HelixMono-Regular")
        XCTAssertEqual(monoMedium.fontName, "HelixMono-Medium")
        XCTAssertEqual(monoSemi.fontName, "HelixMono-SemiBold")
        XCTAssertEqual(monoBold.fontName, "HelixMono-Bold")
    }

    @MainActor
    func testPassageNavigationStackAndNoteWikiLinks() {
        let store = ReaderStore()
        store.clearNavHistory()
        store.selectChapter("ROM.8")
        store.openVerseSelection(anchor: "ROM.8.1", focus: "ROM.8.1")

        // Jump 1: ROM.8.1 -> ISA.53.5 via wiki link / xref
        store.jumpToRef("ISA.53.5")
        XCTAssertEqual(store.currentChapter, "ISA.53")
        XCTAssertEqual(store.selection?.canonical, "ISA.53.5")
        XCTAssertEqual(store.navBackStack.count, 1)
        XCTAssertEqual(store.navBackStack.last?.chapter, "ROM.8")
        XCTAssertEqual(store.navBackStack.last?.ref, "ROM.8.1")

        // Jump 2: ISA.53.5 -> PSA.51.1
        store.jumpToRef("PSA.51.1")
        XCTAssertEqual(store.currentChapter, "PSA.51")
        XCTAssertEqual(store.navBackStack.count, 2)
        XCTAssertEqual(store.navBackStack[0].targetRef, "ROM.8.1")
        XCTAssertEqual(store.navBackStack[1].targetRef, "ISA.53.5")

        // Step back once -> returns to ISA.53.5
        XCTAssertTrue(store.navigateBack())
        XCTAssertEqual(store.currentChapter, "ISA.53")
        XCTAssertEqual(store.scrollToRef, "ISA.53.5")
        XCTAssertEqual(store.navBackStack.count, 1)
        XCTAssertEqual(store.navForwardStack.count, 1)

        // Step forward -> returns to PSA.51
        XCTAssertTrue(store.navigateForward())
        XCTAssertEqual(store.currentChapter, "PSA.51")
        XCTAssertEqual(store.navBackStack.count, 2)

        // Jump straight back to origin (index 0) -> returns to ROM.8.1 and clears stack
        store.navigateBack(toIndex: 0)
        XCTAssertEqual(store.currentChapter, "ROM.8")
        XCTAssertEqual(store.scrollToRef, "ROM.8.1")
        XCTAssertTrue(store.navBackStack.isEmpty)

        // Linear chapter swipe must NOT clutter back stack
        XCTAssertTrue(store.goToNextChapter())
        XCTAssertTrue(store.navBackStack.isEmpty)

        // Note wiki links render as tappable `interleaf-ref://` URLs with human labels
        let attr = LeafHighlighter.attributedNoteLine(
            "Echoes [[ISA.53.5]] and @GEN.1.1 in creation",
            palette: .paper
        )
        let plain = String(attr.characters)
        XCTAssertTrue(plain.contains("Isaiah 53:5"))
        XCTAssertTrue(plain.contains("@GEN.1.1"))
        let links = attr.runs.compactMap(\.link).map(\.absoluteString)
        XCTAssertEqual(links, ["interleaf-ref://ISA.53.5", "interleaf-ref://GEN.1.1"])
    }

    func testPngLeafMetaRoundTripAndSafety() {
        // Minimal valid 1x1 PNG generated via UIKit
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2))
        let img = renderer.image { ctx in
            UIColor(hex: 0xC33D29).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        }
        guard let basePng = img.pngData() else {
            XCTFail("Expected valid base PNG data")
            return
        }

        XCTAssertTrue(PngLeafMeta.isPng(basePng))
        XCTAssertNil(PngLeafMeta.extractLeaf(from: basePng), "Plain PNG has no embedded .leaf")
        XCTAssertNil(PngLeafMeta.extractLeaf(from: Data("not a png".utf8)))

        let sampleLeaf = """
        title "Romans 8 — πνεῦμα & מֶלֶךְ"
        v11n eng
        by human:dylan

        @ROM.8.1
          note "No condemnation — πνεῦμα (G4151) & מֶלֶךְ (H4428)" #grace #spirit
        """

        let embedded = PngLeafMeta.embedLeaf(sampleLeaf, in: basePng)
        XCTAssertTrue(PngLeafMeta.isPng(embedded))
        XCTAssertGreaterThan(embedded.count, basePng.count)
        XCTAssertEqual(PngLeafMeta.extractLeaf(from: embedded), sampleLeaf, "UTF-8 Greek/Hebrew .leaf must round-trip losslessly")

        // Idempotent re-embed replaces prior interleaf chunk cleanly without growing twice
        let updatedLeaf = "title \"Updated\"\nv11n eng\nby human:dylan\n\n@GEN.1.1\n  note \"Creation\"\n"
        let reembedded = PngLeafMeta.embedLeaf(updatedLeaf, in: embedded)
        XCTAssertEqual(PngLeafMeta.extractLeaf(from: reembedded), updatedLeaf)
        XCTAssertLessThan(reembedded.count, embedded.count + 8, "Re-embedding must replace prior interleaf chunk")
    }

    func testPdfLeafContainerRoundTripAndPDFKitValidity() throws {
        // Generate a real Apple CoreGraphics/UIKit PDF document (uses real Quartz xref structure)
        let bounds = CGRect(x: 0, y: 0, width: 612, height: 792)
        let pdfRenderer = UIGraphicsPDFRenderer(bounds: bounds)
        let basePdf = pdfRenderer.pdfData { ctx in
            ctx.beginPage()
            let title: NSString = "Romans 8 Study Handout"
            title.draw(at: CGPoint(x: 48, y: 48), withAttributes: [.font: UIFont.systemFont(ofSize: 20)])
        }

        XCTAssertTrue(PngLeafMeta.isPdf(basePdf))
        XCTAssertNil(PngLeafMeta.extractLeaf(from: basePdf), "Plain CoreGraphics PDF has no embedded .leaf")
        let plainPdfExtract = PngLeafMeta.extractContainer(from: basePdf)
        XCTAssertTrue(plainPdfExtract.ok)
        XCTAssertEqual(plainPdfExtract.format, "pdf")
        XCTAssertNil(plainPdfExtract.leaf)

        let sampleLeaf = """
        title "Romans 8 — πνεῦμα & מֶלֶךְ"
        v11n eng
        by human:dylan

        @ROM.8.1
          note: #grace #spirit
            No condemnation — πνεῦμα (G4151) & מֶלֶךְ (H4428)
        """
        let stamped = PngLeafMeta.embedLeaf(sampleLeaf, in: basePdf, filename: "romans-8.leaf")
        XCTAssertTrue(PngLeafMeta.isPdf(stamped))
        XCTAssertGreaterThan(stamped.count, basePdf.count)

        // Apple's real PDFKit parser must open the stamped PDF with all pages and text intact!
        let parsedPdf = try XCTUnwrap(PDFDocument(data: stamped), "Apple PDFKit must open stamped PDF cleanly")
        XCTAssertEqual(parsedPdf.pageCount, 1)
        XCTAssertTrue(parsedPdf.page(at: 0)?.string?.contains("Romans 8 Study Handout") == true)

        // Single-source Rust FFI recovers exact UTF-8 Greek/Hebrew .leaf and filename
        let extracted = PngLeafMeta.extractContainer(from: stamped)
        XCTAssertTrue(extracted.ok)
        XCTAssertEqual(extracted.format, "pdf")
        XCTAssertEqual(extracted.leaf, sampleLeaf)
        XCTAssertEqual(extracted.filename, "romans-8.leaf")

        // Re-stamping appends a newer incremental update; PDFKit still opens it and extract returns latest revision
        let updatedLeaf = "title \"Updated\"\nv11n eng\nby human:dylan\n\n@GEN.1.1\n  note:\n    Creation\n"
        let restamped = PngLeafMeta.embedLeaf(updatedLeaf, in: stamped, filename: "romans-8-v2.leaf")
        let reparsedPdf = try XCTUnwrap(PDFDocument(data: restamped), "Apple PDFKit must open re-stamped PDF cleanly")
        XCTAssertEqual(reparsedPdf.pageCount, 1)
        let extracted2 = PngLeafMeta.extractContainer(from: restamped)
        XCTAssertTrue(extracted2.ok)
        XCTAssertEqual(extracted2.leaf, updatedLeaf)
        XCTAssertEqual(extracted2.filename, "romans-8-v2.leaf")
    }

    @MainActor
    func testEngraverWashiRenderingAndEmbeddedLeafParsing() {
        let store = ReaderStore(corpus: .shared)
        store.source = DebugPreviewFixtures.romans8.source
        store.currentChapter = "ROM.8"

        // 1. Default options match Old Growth floor (Vermilion, 4:5 portrait)
        XCTAssertEqual(EngraveOptions.default.theme, .vermilion)
        XCTAssertEqual(EngraveOptions.default.shape, .portrait)

        // 2. Chapter with notes auto-opens in .chapter mode
        store.openEngraver(chapter: "ROM.8")
        XCTAssertEqual(store.engraveRequest?.initialMode, .chapter)

        // 3. Render chapter deck at 2x Retina and verify embedded .leaf parses with 0 diagnostics
        let chapterData = EngraveDataBuilder.build(
            doc: store.mergedDoc,
            marksByVerse: store.marksByVerse,
            corpus: store.corpus,
            translation: .bsb,
            v11n: .eng,
            mode: .chapter,
            chapterKey: "ROM.8",
            selectedNoteId: nil,
            passageStartVerse: nil,
            passageEndVerse: nil,
            options: .default,
            activeHumanActor: "human:dylan"
        )
        XCTAssertGreaterThanOrEqual(chapterData.totalVisibleChapterNotes, 2)
        XCTAssertGreaterThanOrEqual(chapterData.hiddenAiNoteCount, 1, "Unverified AI notes hidden by default")

        let chapterSlides = WashiCardRenderer.renderDeck(data: chapterData, options: .default, readingFont: .serif)
        XCTAssertFalse(chapterSlides.isEmpty)
        for slide in chapterSlides {
            XCTAssertEqual(slide.widthPx, 1200)
            XCTAssertEqual(slide.heightPx, 1500)
            guard let extracted = PngLeafMeta.extractLeaf(from: slide.pngData) else {
                XCTFail("Rendered chapter slide must embed lossless .leaf metadata")
                return
            }
            let parsed = InterleafFFI.parseDocument(extracted)
            XCTAssertTrue(parsed.diagnostics.isEmpty, "Embedded chapter .leaf must parse cleanly: \(parsed.diagnostics)")
            XCTAssertFalse(parsed.artifacts.isEmpty)
        }

        // 4. Fit shape produces a single continuous Washi sheet
        var fitOpts = EngraveOptions.default
        fitOpts.shape = .fit
        let fitSlides = WashiCardRenderer.renderDeck(data: chapterData, options: fitOpts, readingFont: .serif)
        XCTAssertEqual(fitSlides.count, 1)
        XCTAssertEqual(fitSlides[0].widthPx, 1200)

        // 5. Chapter with 0 notes auto-opens in .passage mode & embeds valid standalone passage .leaf
        store.source = StudyPresets.makeBlankSource(authorSlug: "dylan")
        store.currentChapter = "GEN.1"
        store.openEngraver(chapter: "GEN.1")
        XCTAssertEqual(store.engraveRequest?.initialMode, .passage)

        let passageData = EngraveDataBuilder.build(
            doc: store.mergedDoc,
            marksByVerse: store.marksByVerse,
            corpus: store.corpus,
            translation: .bsb,
            v11n: .eng,
            mode: .passage,
            chapterKey: "GEN.1",
            selectedNoteId: nil,
            passageStartVerse: 1,
            passageEndVerse: 2,
            options: .default,
            activeHumanActor: "human:dylan"
        )
        XCTAssertEqual(passageData.selectedPassage?.ref, "GEN.1.1-2")
        let passageSlides = WashiCardRenderer.renderDeck(data: passageData, options: .default, readingFont: .serif)
        XCTAssertEqual(passageSlides.count, 1)
        guard let passageLeaf = PngLeafMeta.extractLeaf(from: passageSlides[0].pngData) else {
            XCTFail("Rendered passage slide must embed .leaf metadata")
            return
        }
        XCTAssertTrue(passageLeaf.contains("@GEN.1.1-2"))
        XCTAssertTrue(InterleafFFI.parseDocument(passageLeaf).diagnostics.isEmpty)
    }

    func testNewlineDateStampingAndSameDayRecentOrdering() {
        let raw = """
by human:dylan

@ROM.8.28
  mark gold
  note "Hand dated" [date 2023-05-01]
  note "Fresh thought" #grace

rule "Auto"
  where text ~ /grace/i
  mark gold #grace
"""
        let s1 = LeafMutations.stampStatementLineDate(source: raw, lineNum: 4, date: "2026-12-18")
        XCTAssertTrue(s1.contains("  mark gold [date 2026-12-18]"))
        // Hand-stamped date must never be overwritten
        XCTAssertEqual(LeafMutations.stampStatementLineDate(source: s1, lineNum: 5, date: "2026-12-18"), s1)
        // Fresh undated note gets stamped
        let s2 = LeafMutations.stampStatementLineDate(source: s1, lineNum: 6, date: "2026-12-18")
        XCTAssertTrue(s2.contains("  note \"Fresh thought\" #grace [date 2026-12-18]"))
        // Statement inside `rule` block must NOT be stamped
        XCTAssertEqual(LeafMutations.stampStatementLineDate(source: s2, lineNum: 10, date: "2026-12-18"), s2)

        // One-tap batchApplyLines("stampDate") stamps undated mark, note body -> header, and @REF block while preserving dated lines
        let oneTapSrc = """
by human:dylan

@1PE.4.7-9
  mark gold #passage-memory
  xref -> COL.3.12 [date 2026-12-23]
  note: #compassion
    Compassion follows prayer.
"""
        let stampedMark = LeafMutations.batchApplyLines(
            source: oneTapSrc,
            lines: [4],
            action: "stampDate",
            value: "2026-12-26",
            actor: "human:dylan",
            date: "2026-12-26"
        )
        XCTAssertTrue(stampedMark.contains("  mark gold #passage-memory [date 2026-12-26]"))
        XCTAssertEqual(
            LeafMutations.batchApplyLines(
                source: stampedMark,
                lines: [4],
                action: "stampDate",
                value: "2026-12-26",
                actor: "human:dylan",
                date: "2026-12-26"
            ),
            stampedMark,
            "Already-dated mark line must be a no-op"
        )
        let stampedNoteFromProse = LeafMutations.batchApplyLines(
            source: oneTapSrc,
            lines: [7],
            action: "stampDate",
            value: "2026-12-26",
            actor: "human:dylan",
            date: "2026-12-26"
        )
        XCTAssertTrue(stampedNoteFromProse.contains("  note: #compassion [date 2026-12-26]"))
        let stampedBlock = LeafMutations.batchApplyLines(
            source: oneTapSrc,
            lines: [3],
            action: "stampDate",
            value: "2026-12-26",
            actor: "human:dylan",
            date: "2026-12-26"
        )
        XCTAssertTrue(stampedBlock.contains("  mark gold #passage-memory [date 2026-12-26]"))
        XCTAssertTrue(stampedBlock.contains("  xref -> COL.3.12 [date 2026-12-23]"))
        XCTAssertTrue(stampedBlock.contains("  note: #compassion [date 2026-12-26]"))

        // GUI mark stamps date and appends new @REF block at bottom, preserving same-day Recent order (most recent at bottom)
        let base = "v11n eng\nby human:dylan\n\n@REV.22.20\n  note \"Earlier today\" [date 2026-12-18]\n"
        let withGen = LeafMutations.applyGuiMark(source: base, ref: "GEN.1.1", style: .gold, actor: "human:dylan", date: "2026-12-18")
        XCTAssertTrue(withGen.contains("  mark gold [date 2026-12-18]"))
        let ordered = InterleafFFI.orderDocument(withGen, mode: .recent)
        let revPos = ordered.range(of: "@REV.22.20")!.lowerBound
        let genPos = ordered.range(of: "@GEN.1.1")!.lowerBound
        XCTAssertTrue(revPos < genPos, "Recent ordering appends new notes at bottom and keeps most recent at bottom")
        XCTAssertTrue(ordered.hasSuffix("\n"), "Ordered document ends with newline so jumping to end lands on the next line")
    }

    func testRawScriptFindReplaceWithRegexAndAuthorRename() {
        let doc = """
title "Study"
v11n eng
by human:reader

@ROM.8.1
  mark gold [by human:reader, date 2026-12-18]
  note "Checked" [by ai:gemini, verified human:reader 2026-12-18]
  note "Price is $10 for human:reader_backup"
"""
        // 1. Whole-word author rename replaces exact `human:reader` without touching `human:reader_backup`
        let rename = ScriptFindReplaceEngine.replaceAll(
            in: doc,
            query: "human:reader",
            replacement: "human:dylan",
            caseSensitive: true,
            wholeWord: true,
            useRegex: false
        )
        XCTAssertNil(rename.error)
        XCTAssertEqual(rename.count, 3)
        XCTAssertTrue(rename.text.contains("by human:dylan"))
        XCTAssertTrue(rename.text.contains("verified human:dylan 2026-12-18"))
        XCTAssertTrue(rename.text.contains("human:reader_backup"))

        // 2. Regex capture groups ($1) work across lines
        let regexRes = ScriptFindReplaceEngine.replaceAll(
            in: rename.text,
            query: #"by (human|ai):([a-z]+)"#,
            replacement: "by $1:$2_v2",
            caseSensitive: true,
            wholeWord: false,
            useRegex: true
        )
        XCTAssertNil(regexRes.error)
        XCTAssertEqual(regexRes.count, 3)
        XCTAssertTrue(regexRes.text.contains("by human:dylan_v2"))
        XCTAssertTrue(regexRes.text.contains("by ai:gemini_v2"))

        // 3. Literal $ in plain replacement does not corrupt output
        let dollarRes = ScriptFindReplaceEngine.replaceAll(
            in: "note \"cost\"",
            query: "cost",
            replacement: "$100",
            caseSensitive: false,
            wholeWord: false,
            useRegex: false
        )
        XCTAssertEqual(dollarRes.text, "note \"$100\"")

        // 4. Invalid regex reports error safely without crashing
        let bad = ScriptFindReplaceEngine.findAll(
            in: doc,
            query: "(unclosed",
            caseSensitive: false,
            wholeWord: false,
            useRegex: true
        )
        XCTAssertNotNil(bad.error)
        XCTAssertTrue(bad.matches.isEmpty)

        // 5. Single-match regex replace preserves lookaround context & capture groups on full document
        let lookMatches = ScriptFindReplaceEngine.findAll(
            in: doc,
            query: #"(?<=@)(ROM)\.(\d+)"#,
            caseSensitive: true,
            wholeWord: false,
            useRegex: true
        )
        XCTAssertNil(lookMatches.error)
        XCTAssertEqual(lookMatches.matches.count, 1)
        let singleLook = ScriptFindReplaceEngine.replaceMatch(
            in: doc,
            at: lookMatches.matches[0],
            replacement: "GAL.$2",
            query: #"(?<=@)(ROM)\.(\d+)"#,
            caseSensitive: true,
            wholeWord: false,
            useRegex: true
        )
        XCTAssertEqual(singleLook?.contains("@GAL.8.1"), true)
    }

    @MainActor
    func testRawFindScrollToRangeCentersMatchesInLongFile() {
        var lines = [
            "title \"Long Study\"",
            "v11n eng",
            "by human:dylan",
            "date 2026-12-18",
            "",
        ]
        for i in 1...200 {
            let ch = ((i - 1) % 50) + 1
            let v = ((i - 1) % 15) + 1
            lines.append("@GEN.\(ch).\(v)")
            lines.append("  mark gold #study [date 2026-12-01]")
            if i == 5 || i == 100 || i == 195 {
                lines.append("  note: [by human:reader, date 2026-12-10]")
                lines.append("    UNIQUE_TARGET_\(i) covenant mercy and grace in passage \(i).")
            } else {
                lines.append("  note: [by human:dylan, date 2026-12-10]")
                lines.append("    Regular reflection number \(i) on Genesis \(ch):\(v).")
            }
            lines.append("")
        }
        let doc = lines.joined(separator: "\n")
        let palette = ReaderTheme.paper.palette

        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow()
        }
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let tv = LeafTextView(frame: CGRect(x: 0, y: 0, width: 402, height: 340))
        tv.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 20, right: 16)
        tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
        tv.text = doc
        LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
        window.addSubview(tv)
        window.makeKeyAndVisible()
        tv.layoutIfNeeded()

        let editor = LeafSyntaxEditor(
            text: .constant(doc),
            cursorUTF16: .constant(0),
            dockHidden: .constant(false),
            palette: palette,
            placeholder: "",
            keyboardVisible: true
        )
        let coord = editor.makeCoordinator()
        coord.textView = tv
        let bridge = LeafEditorBridge()
        bridge.coordinator = coord

        let matches = ScriptFindReplaceEngine.findAll(
            in: doc,
            query: "covenant",
            caseSensitive: false,
            wholeWord: false,
            useRegex: false
        ).matches
        XCTAssertEqual(matches.count, 3)

        for (idx, match) in matches.enumerated() {
            bridge.scrollToRange(match, select: false, animated: true)
            // Simulate SwiftUI calling updateUIView -> applyFindHighlights on the very next tick!
            coord.applyFindHighlights(in: tv, matches: matches, activeIndex: idx, palette: palette)
            RunLoop.main.run(until: Date().addingTimeInterval(0.45))
            tv.layoutIfNeeded()

            guard let startPos = tv.position(from: tv.beginningOfDocument, offset: match.location),
                  let endPos = tv.position(from: startPos, offset: match.length),
                  let textRange = tv.textRange(from: startPos, to: endPos) else {
                XCTFail("Could not resolve UITextRange for match \(idx)")
                continue
            }
            let rectInTV = tv.firstRect(for: textRange)
            let visibleY = rectInTV.midY - tv.contentOffset.y
            XCTAssertTrue(
                visibleY >= 24 && visibleY <= tv.bounds.height - 24,
                "Match \(idx) should be centered inside viewport [24..\(tv.bounds.height - 24)], got visibleY=\(visibleY) (rectInTV=\(rectInTV), contentOffset=\(tv.contentOffset), contentSize=\(tv.contentSize))"
            )
        }
    }

    @MainActor
    func testRawFindReplaceFocusAndHitTesting() {
        let store = ReaderStore()
        store.viewMode = .raw
        store.rawScope = .chapter
        store.source = "title \"Study\"\nv11n eng\nby human:dylan\n\n@GEN.1.1\n  note: [date 2026-12-18]\n    Grace and peace.\n"

        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow()
        }
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let host = UIHostingController(
            rootView: RawWorkspaceView(
                store: store,
                dockHidden: .constant(false),
                keyboardVisible: false
            )
        )
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))

        func allViews(_ root: UIView) -> [UIView] {
            [root] + root.subviews.flatMap(allViews)
        }

        // Trigger openFind(withReplace: true) via LeafTextView's command hook
        let initialViews = allViews(host.view)
        guard let leafTV = initialViews.compactMap({ $0 as? LeafTextView }).first else {
            XCTFail("Expected LeafTextView in RawWorkspaceView")
            return
        }
        _ = leafTV.becomeFirstResponder()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))

        // Stage 1: Open Find (Replace collapsed, matching tapping the magnifying glass button)
        leafTV.onCommand?(.openFind(withReplace: false))
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        host.view.layoutIfNeeded()

        let stage1Fields = allViews(host.view).compactMap { $0 as? UITextField }
        XCTAssertEqual(stage1Fields.count, 1, "Expected Find UITextField when Find opens")
        guard let findTF = stage1Fields.first(where: { $0.accessibilityLabel == "Find in script" }) else {
            XCTFail("Missing Find UITextField")
            return
        }

        // 1. Opening Find while LeafTextView was editing must resign LeafTextView and focus Find input
        XCTAssertFalse(leafTV.isFirstResponder, "LeafTextView must resign first responder when Find opens")
        XCTAssertTrue(findTF.isFirstResponder, "Find input must auto-focus reliably on open")

        // 2. Typing into Find keeps focus across SwiftUI re-renders (never calls resignFirstResponder)
        findTF.insertText("Grace")
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
        XCTAssertEqual(findTF.text, "Grace")
        XCTAssertTrue(findTF.isFirstResponder, "Find input must retain focus while typing")

        // Stage 2: Dynamically expand Replace while Find is already open (matching tapping `>`)
        leafTV.onCommand?(.openFind(withReplace: true))
        host.view.setNeedsLayout()
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))

        let textFields = allViews(host.view).compactMap { $0 as? UITextField }
        XCTAssertEqual(textFields.count, 2, "Expected both Find and Replace UITextFields once expanded")
        guard let replaceTF = textFields.first(where: { $0.accessibilityLabel == "Replacement text" }) else {
            XCTFail("Missing Replace UITextField")
            return
        }

        // 3. Every point across both Find and Replace inputs must hit-test to that UITextField (never LeafTextView!)
        for tf in [findTF, replaceTF] {
            let winFrame = tf.convert(tf.bounds, to: window)
            XCTAssertGreaterThan(winFrame.width, 120)
            XCTAssertGreaterThanOrEqual(winFrame.height, 28)
            for x in [winFrame.minX + 8, winFrame.midX, winFrame.maxX - 8] {
                let hit = window.hitTest(CGPoint(x: x, y: winFrame.midY), with: nil)
                XCTAssertEqual(
                    hit?.isDescendant(of: tf),
                    true,
                    "Touch at x=\(x) in '\(tf.accessibilityLabel ?? "")' hit \(String(describing: hit)) instead of UITextField"
                )
            }
        }

        // 4. Switching focus to Replace and typing keeps focus and replaces on Return
        XCTAssertTrue(replaceTF.becomeFirstResponder())
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
        XCTAssertTrue(replaceTF.isFirstResponder, "Replace input must retain focus when tapped")
        replaceTF.insertText("Mercy")
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
        XCTAssertEqual(replaceTF.text, "Mercy")
        XCTAssertTrue(replaceTF.isFirstResponder, "Replace input must retain focus while typing")

        _ = replaceTF.delegate?.textFieldShouldReturn?(replaceTF)
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
        XCTAssertTrue(store.source.contains("Mercy and peace."), "Submitting Replace should replace matched text in source")
        XCTAssertTrue(replaceTF.isFirstResponder, "Replace input should stay focused after Return")
    }

    func testPassageSheetCollectsMarkAndRuleTags() {
        let blame = Blame(
            by: "human:dylan",
            actorKind: .human,
            actorId: "dylan",
            status: .verified,
            verifiedBy: nil,
            verifiedDate: nil,
            date: "2026-12-18"
        )
        let mark1 = MarkArtifact(
            id: "m1",
            line: 5,
            endLine: 5,
            ref: "ROM.8.15",
            style: .underline,
            quote: "Abba, Father!",
            tr: nil,
            tags: ["#adoption", "#auto-tag"],
            computedTags: ["#auto-tag"],
            blame: blame,
            sourceFile: nil,
            ruleName: nil,
            matchedStrongs: nil
        )
        let ruleMark = MarkArtifact(
            id: "r1",
            line: 10,
            endLine: 12,
            ref: "ROM.8.15",
            style: .gold,
            quote: nil,
            tr: nil,
            tags: ["#pneuma", "#Adoption"],
            computedTags: nil,
            blame: blame,
            sourceFile: nil,
            ruleName: "Spirit (G4151)",
            matchedStrongs: ["G4151"]
        )
        let tags = PassageSheetView.collectPassageTags(marks: [mark1], rules: [ruleMark])
        XCTAssertEqual(tags.map(\.tag), ["#adoption", "#auto-tag", "#pneuma"])
        XCTAssertEqual(tags.first(where: { $0.tag == "#adoption" })?.isAuto, false)
        XCTAssertEqual(tags.first(where: { $0.tag == "#auto-tag" })?.isAuto, true)
        XCTAssertEqual(tags.first(where: { $0.tag == "#pneuma" })?.isAuto, true)
    }

    @MainActor
    func testPassageSheetVersePreviewQuoteFormatting() {
        let p = ThemePalette.paper
        let v1 = VerseEntry(
            ref: "MAT.6.33",
            book: "MAT",
            chapter: 6,
            verse: 33,
            bsb: "But seek first the kingdom of God and His righteousness, and all these things will be added unto you.",
            kjv: "But seek ye first the kingdom of God, and his righteousness; and all these things shall be added unto you.",
            entities: [],
            strongs: []
        )

        // Empty selection (chapter/book scope) yields nil
        XCTAssertNil(
            PassageSheetView.buildVersePreviewQuote(
                verses: [],
                totalCount: 0,
                translation: .bsb,
                v11n: .eng,
                fontFamily: .serif,
                selectedPhrase: nil,
                palette: p
            )
        )

        // Single verse renders superscript number + text + gold wash on selectedPhrase
        let single = PassageSheetView.buildVersePreviewQuote(
            verses: [v1],
            totalCount: 1,
            translation: .bsb,
            v11n: .eng,
            fontFamily: .serif,
            selectedPhrase: "kingdom",
            palette: p
        )
        XCTAssertNotNil(single)
        let singlePlain = String(single!.characters)
        XCTAssertTrue(singlePlain.hasPrefix("33\u{2009}But seek first the kingdom"))
        XCTAssertFalse(singlePlain.hasSuffix("…"))
        let hasPhraseWash = single!.runs.contains { run in
            String(single![run.range].characters).lowercased() == "kingdom" && run.backgroundColor != nil
        }
        XCTAssertTrue(hasPhraseWash, "Selected phrase should highlight inside Passage Sheet verse preview")

        // Multi-verse range > 4 appends ellipsis
        let truncated = PassageSheetView.buildVersePreviewQuote(
            verses: [v1],
            totalCount: 6,
            translation: .kjv,
            v11n: .eng,
            fontFamily: .sans,
            selectedPhrase: nil,
            palette: p
        )
        XCTAssertNotNil(truncated)
        let truncPlain = String(truncated!.characters)
        XCTAssertTrue(truncPlain.contains("seek ye first"))
        XCTAssertTrue(truncPlain.hasSuffix(" …"))
    }

    @MainActor
    func testFlowingParagraphHighlightsIncludeVerseNumbersAndJoins() {
        let blame = Blame(by: "human:dylan", actorKind: .human, actorId: "dylan", status: .verified, verifiedBy: nil, verifiedDate: nil, date: nil)
        let goldMark = MarkArtifact(
            id: "m:php4",
            line: 1,
            endLine: 1,
            ref: "PHP.4.11-13",
            style: .gold,
            quote: nil,
            tr: nil,
            tags: [],
            computedTags: nil,
            blame: blame,
            sourceFile: nil,
            ruleName: nil,
            matchedStrongs: nil
        )
        let v10 = VerseEntry(ref: "PHP.4.10", book: "PHP", chapter: 4, verse: 10, bsb: "Rejoice.", kjv: "Rejoice.", entities: [], strongs: [])
        let v11 = VerseEntry(ref: "PHP.4.11", book: "PHP", chapter: 4, verse: 11, bsb: "Not in need.", kjv: "Not in need.", entities: [], strongs: [])
        let v12 = VerseEntry(ref: "PHP.4.12", book: "PHP", chapter: 4, verse: 12, bsb: "I know how.", kjv: "I know how.", entities: [], strongs: [])
        let v13 = VerseEntry(ref: "PHP.4.13", book: "PHP", chapter: 4, verse: 13, bsb: "Strength.", kjv: "Strength.", entities: [], strongs: [])
        let v14 = VerseEntry(ref: "PHP.4.14", book: "PHP", chapter: 4, verse: 14, bsb: "Done well.", kjv: "Done well.", entities: [], strongs: [])

        let marksByVerse: [String: [MarkArtifact]] = [
            "PHP.4.11": [goldMark],
            "PHP.4.12": [goldMark],
            "PHP.4.13": [goldMark],
        ]

        func makeView(layout: ReaderLayout) -> FlowingParagraphView {
            FlowingParagraphView(
                verses: [v10, v11, v12, v13, v14],
                translation: .bsb,
                v11n: .eng,
                layout: layout,
                fontFamily: .serif,
                palette: .paper,
                marksByVerse: marksByVerse,
                notesByVerse: [:],
                xrefsByVerse: [:],
                incomingXrefsByVerse: [:],
                chainsByVerse: [:],
                readsByVerse: [:],
                selectedVerses: [],
                workspaceRevision: 1,
                corpus: BibleCorpus.shared,
                hitRegistry: VerseDragHitRegistry(),
                onTapVerse: { _ in },
                onDragSelectBegan: { _ in },
                onDragSelectMoved: { _ in },
                onDragSelectEnded: {},
                onDragSelectCancelled: {}
            )
        }

        // Paragraph mode: v11..v13 form one continuous highlight including verse numbers 11/12/13, thin spaces, and spaces between 11-12 and 12-13
        let paraAttr = makeView(layout: .paragraph).buildAttributedText()
        let paraNS = paraAttr.string as NSString
        let range10 = paraNS.range(of: "10\u{2009}Rejoice.")
        let range11To13 = paraNS.range(of: "11\u{2009}Not in need. 12\u{2009}I know how. 13\u{2009}Strength.")
        let range14 = paraNS.range(of: "14\u{2009}Done well.")
        XCTAssertNotEqual(range10.location, NSNotFound)
        XCTAssertNotEqual(range11To13.location, NSNotFound)
        XCTAssertNotEqual(range14.location, NSNotFound)

        // Verse 10 and the space before verse 11 must remain unhighlighted
        XCTAssertNil(paraAttr.attribute(.interleafHighlightColor, at: range10.location, effectiveRange: nil))
        XCTAssertNil(paraAttr.attribute(.interleafHighlightColor, at: range11To13.location - 1, effectiveRange: nil))

        // Every single character from `11` through `Strength.` must have the continuous gold wash (zero white notches),
        // and standard `.backgroundColor` must stay nil so TextKit never paints bloated lineSpacing blocks.
        for pos in range11To13.location..<(range11To13.location + range11To13.length) {
            XCTAssertNotNil(
                paraAttr.attribute(.interleafHighlightColor, at: pos, effectiveRange: nil),
                "Missing highlight wash at offset \(pos) ('\(paraNS.substring(with: NSRange(location: pos, length: 1)))')"
            )
            XCTAssertNil(paraAttr.attribute(.backgroundColor, at: pos, effectiveRange: nil))
        }

        // Space after verse 13 and verse 14 must remain unhighlighted
        XCTAssertNil(paraAttr.attribute(.interleafHighlightColor, at: range14.location - 1, effectiveRange: nil))
        XCTAssertNil(paraAttr.attribute(.interleafHighlightColor, at: range14.location, effectiveRange: nil))

        // VBV mode keeps left-gutter verse numbers unhighlighted while highlighting verse text
        let vbvAttr = makeView(layout: .vbv).buildAttributedText()
        let vbvNS = vbvAttr.string as NSString
        let vbvNum11 = vbvNS.range(of: "11\t")
        let vbvText11 = vbvNS.range(of: "Not in need.")
        XCTAssertNotEqual(vbvNum11.location, NSNotFound)
        XCTAssertNil(vbvAttr.attribute(.interleafHighlightColor, at: vbvNum11.location, effectiveRange: nil))
        XCTAssertNotNil(vbvAttr.attribute(.interleafHighlightColor, at: vbvText11.location, effectiveRange: nil))

        // HighlightLayoutManager vertical bounds hug the baseline tightly without bleeding into 8.5pt lineSpacing
        let bodyFont = InterleafFonts.uiReadingFont(family: .serif, size: 19.0)
        let bounds = FlowingParagraphView.HighlightLayoutManager.highlightVerticalBounds(baselineY: 20.0, font: bodyFont)
        let ribbonHeight = bounds.bottom - bounds.top
        XCTAssertLessThan(ribbonHeight, bodyFont.lineHeight + 3.0, "Paper highlight ribbon must not include 8.5pt lineSpacing")
        XCTAssertLessThan(bounds.bottom - 20.0, abs(bodyFont.descender) + 2.0, "Highlight must hug descenders tightly")
    }

    @MainActor
    func testRawWikilinkTapResolutionAndScrollUpDockReveal() {
        // 1. LeafHighlighter attaches refLinkKey across the full `[[1CO.7.8]]` span (brackets + ref)
        let sample = """
        @PHP.4.3
          note:
            "To the unmarried," says he ([[1CO.7.8]].) According to Luke ([[ACT.21.13]].)
        """
        let storage = NSTextStorage(string: sample)
        LeafHighlighter.applyHighlightingInPlace(to: storage, range: nil, palette: .paper, fontSize: 14.5)
        let ns = sample as NSString
        let wikiRange = ns.range(of: "[[1CO.7.8]]")
        XCTAssertNotEqual(wikiRange.location, NSNotFound)
        for pos in wikiRange.location..<(wikiRange.location + wikiRange.length) {
            XCTAssertEqual(
                storage.attribute(LeafHighlighter.refLinkKey, at: pos, effectiveRange: nil) as? String,
                "1CO.7.8",
                "Expected refLinkKey across entire [[1CO.7.8]] span at offset \(pos)"
            )
        }

        // 2. Fallback wikilink parser works across entire bracket span even on unhighlighted large files
        let actRange = ns.range(of: "[[ACT.21.13]]")
        XCTAssertNotEqual(actRange.location, NSNotFound)
        XCTAssertEqual(LeafSyntaxEditor.Coordinator.wikilinkRef(atUTF16Offset: actRange.location, in: sample), "ACT.21.13")
        XCTAssertEqual(LeafSyntaxEditor.Coordinator.wikilinkRef(atUTF16Offset: actRange.location + 5, in: sample), "ACT.21.13")
        XCTAssertEqual(LeafSyntaxEditor.Coordinator.wikilinkRef(atUTF16Offset: actRange.location + actRange.length - 1, in: sample), "ACT.21.13")
        XCTAssertNil(LeafSyntaxEditor.Coordinator.wikilinkRef(atUTF16Offset: actRange.location - 2, in: sample))
        XCTAssertNil(LeafSyntaxEditor.Coordinator.wikilinkRef(atUTF16Offset: actRange.location + actRange.length + 1, in: sample))

        // 3. ScrollDockTracker reliably hides on scroll down and ALWAYS reveals on scroll up
        // including right after hitting bottom, rubber-band bounce, or stale anchor from prior scroll.
        var tracker = ScrollDockTracker()
        var dockHidden = false

        // Scroll down past threshold -> hides dock
        tracker.beginDrag(at: 0)
        for y in stride(from: CGFloat(20), through: 200, by: 20) {
            if let next = tracker.update(newY: y, maxY: 1200, isUserDriven: true, currentlyHidden: dockHidden) {
                dockHidden = next
            }
        }
        XCTAssertTrue(dockHidden, "Scrolling down >28pt past y=48 must hide dock")

        // Scroll to bottom + rubber-band overscroll past maxY=1200 and snap-back -> stays hidden
        for y in [CGFloat(800), 1198, 1200, 1240, 1210, 1200] {
            if let next = tracker.update(newY: y, maxY: 1200, isUserDriven: true, currentlyHidden: dockHidden) {
                dockHidden = next
            }
        }
        XCTAssertTrue(dockHidden, "Bottom rubber-band bounce and snap-back must not flash dock")

        // Now user drags UP from bottom (1200 -> 1182, just 18pt upward) -> MUST bring dock back!
        tracker.beginDrag(at: 1200)
        if let next = tracker.update(newY: 1182, maxY: 1200, isUserDriven: true, currentlyHidden: dockHidden) {
            dockHidden = next
        }
        XCTAssertFalse(dockHidden, "Dragging up >12pt from the bottom must immediately reveal the action pill")

        // Regression test: stale anchorY below newY while scrollingDown == false must STILL reveal on upward scroll
        dockHidden = true
        tracker.scrollingDown = false
        tracker.anchorY = 300
        tracker.lastY = 900
        if let next = tracker.update(newY: 880, maxY: 1200, isUserDriven: true, currentlyHidden: dockHidden) {
            dockHidden = next
        }
        XCTAssertFalse(dockHidden, "Upward scroll must reveal pill even when prior anchorY was below current offset")
    }

    @MainActor
    func testArrivalSpotlightPreservesHighlightsDimsSiblingsAndCancelsCleanly() {
        // 1. Store navigation: range jump scrolls to start verse and spotlights full range; chapter jump clears spotlight
        let store = ReaderStore()
        store.openRefFromRaw("ROM.8.1-2")
        XCTAssertEqual(store.scrollToRef, "ROM.8.1", "Range jump should target start verse for paragraph scroll")
        XCTAssertEqual(store.arrivalSpotlightVerses, Set(["ROM.8.1", "ROM.8.2"]))

        store.openRefFromRaw("ROM.8")
        XCTAssertTrue(store.arrivalSpotlightVerses.isEmpty, "Chapter-only jump must not dim chapter text")

        store.openRefFromRaw("ROM.8.2")
        XCTAssertEqual(store.arrivalSpotlightVerses, Set(["ROM.8.2"]))
        // First tap on Reader page consumes Spotlight without popping open a verse sheet
        XCTAssertTrue(store.consumeSpotlightDismissTapIfNeeded())
        XCTAssertTrue(store.arrivalSpotlightVerses.isEmpty)
        XCTAssertNil(store.selection)

        // With no active Spotlight (and outside duplicate-gesture window), explicit clear stays idempotent
        store.clearArrivalSpotlight()
        XCTAssertTrue(store.arrivalSpotlightVerses.isEmpty)

        // 2. FlowingParagraphView: landed verse keeps 100% ink, untouched highlight wash, vermilion verse number,
        // and identical font metrics (zero bold / zero reflow), while sibling verses dim cleanly.
        let goldMark = MarkArtifact(
            id: "spot-gold",
            line: 1,
            endLine: 1,
            ref: "PHP.4.11-12",
            style: .gold,
            quote: nil,
            tr: nil,
            tags: [],
            computedTags: nil,
            blame: Blame(by: "human:dylan", actorKind: .human, actorId: "dylan", status: .verified, verifiedBy: nil, verifiedDate: nil, date: nil),
            sourceFile: nil,
            ruleName: nil,
            matchedStrongs: nil
        )
        let v11 = VerseEntry(ref: "PHP.4.11", book: "PHP", chapter: 4, verse: 11, bsb: "Not in need.", kjv: "Not in need.", entities: [], strongs: [])
        let v12 = VerseEntry(ref: "PHP.4.12", book: "PHP", chapter: 4, verse: 12, bsb: "I know how.", kjv: "I know how.", entities: [], strongs: [])
        let marksByVerse: [String: [MarkArtifact]] = [
            "PHP.4.11": [goldMark],
            "PHP.4.12": [goldMark],
        ]

        func alphaOf(_ color: UIColor?) -> CGFloat {
            var a: CGFloat = -1
            if let c = color, c.getRed(nil, green: nil, blue: nil, alpha: &a) || c.getWhite(nil, alpha: &a) {
                return a
            }
            return -1
        }

        let normalView = FlowingParagraphView(
            verses: [v11, v12],
            translation: .bsb,
            v11n: .eng,
            layout: .paragraph,
            fontFamily: .serif,
            palette: .paper,
            marksByVerse: marksByVerse,
            notesByVerse: [:],
            xrefsByVerse: [:],
            incomingXrefsByVerse: [:],
            chainsByVerse: [:],
            readsByVerse: [:],
            selectedVerses: [],
            spotlightVerses: [],
            workspaceRevision: 1,
            corpus: BibleCorpus.shared,
            hitRegistry: VerseDragHitRegistry(),
            onTapVerse: { _ in },
            onDragSelectBegan: { _ in },
            onDragSelectMoved: { _ in },
            onDragSelectEnded: {},
            onDragSelectCancelled: {}
        )
        let spotlightView = FlowingParagraphView(
            verses: [v11, v12],
            translation: .bsb,
            v11n: .eng,
            layout: .paragraph,
            fontFamily: .serif,
            palette: .paper,
            marksByVerse: marksByVerse,
            notesByVerse: [:],
            xrefsByVerse: [:],
            incomingXrefsByVerse: [:],
            chainsByVerse: [:],
            readsByVerse: [:],
            selectedVerses: [],
            spotlightVerses: Set(["PHP.4.12"]),
            workspaceRevision: 1,
            corpus: BibleCorpus.shared,
            hitRegistry: VerseDragHitRegistry(),
            onTapVerse: { _ in },
            onDragSelectBegan: { _ in },
            onDragSelectMoved: { _ in },
            onDragSelectEnded: {},
            onDragSelectCancelled: {}
        )

        let normalAttr = normalView.buildAttributedText()
        let spotAttr = spotlightView.buildAttributedText()
        let spotNS = spotAttr.string as NSString
        let v11TextLoc = spotNS.range(of: "Not in need.").location
        let v12NumLoc = spotNS.range(of: "12\u{2009}").location
        let v12TextLoc = spotNS.range(of: "I know how.").location
        XCTAssertNotEqual(v11TextLoc, NSNotFound)
        XCTAssertNotEqual(v12NumLoc, NSNotFound)
        XCTAssertNotEqual(v12TextLoc, NSNotFound)

        // Exact font parity (zero bolding / zero layout shift)
        XCTAssertEqual(
            normalAttr.attribute(.font, at: v12TextLoc, effectiveRange: nil) as? UIFont,
            spotAttr.attribute(.font, at: v12TextLoc, effectiveRange: nil) as? UIFont
        )
        // Target verse keeps 100% full ink & untouched gold highlight alpha
        let normalInkAlpha = alphaOf(normalAttr.attribute(.foregroundColor, at: v12TextLoc, effectiveRange: nil) as? UIColor)
        let targetInkAlpha = alphaOf(spotAttr.attribute(.foregroundColor, at: v12TextLoc, effectiveRange: nil) as? UIColor)
        let siblingInkAlpha = alphaOf(spotAttr.attribute(.foregroundColor, at: v11TextLoc, effectiveRange: nil) as? UIColor)
        XCTAssertEqual(targetInkAlpha, normalInkAlpha, accuracy: 0.01)
        XCTAssertEqual(siblingInkAlpha, normalInkAlpha * FlowingParagraphView.spotlightDimFactor, accuracy: 0.02)

        let normalGoldAlpha = alphaOf(normalAttr.attribute(.interleafHighlightColor, at: v12TextLoc, effectiveRange: nil) as? UIColor)
        let targetGoldAlpha = alphaOf(spotAttr.attribute(.interleafHighlightColor, at: v12TextLoc, effectiveRange: nil) as? UIColor)
        let siblingGoldAlpha = alphaOf(spotAttr.attribute(.interleafHighlightColor, at: v11TextLoc, effectiveRange: nil) as? UIColor)
        XCTAssertEqual(targetGoldAlpha, normalGoldAlpha, accuracy: 0.01, "Landed verse highlight must stay 100% untouched")
        XCTAssertEqual(siblingGoldAlpha, normalGoldAlpha * FlowingParagraphView.spotlightDimFactor, accuracy: 0.02)

        // Landed verse number adopts vermilion accent cue
        let targetNumColor = spotAttr.attribute(.foregroundColor, at: v12NumLoc, effectiveRange: nil) as? UIColor
        XCTAssertEqual(targetNumColor, ThemePalette.paper.uiAccent)
    }

    func testCanonicalNoteSyntaxTyposAndProseHighlighting() {
        // 1. iOS inline composer always emits canonical `note:` (never `note "..."`)
        let base = "by human:dylan\n"
        let added = LeafMutations.applyInlineInput(
            source: base,
            ref: "HAG.1.2",
            rawInput: "Where in our life are we pushing off a calling? #calling",
            actor: "human:dylan"
        )
        XCTAssertTrue(added.contains("  note: #calling [date "), "iOS inline composer emits canonical note: header: \(added)")
        XCTAssertTrue(added.contains("\n    Where in our life are we pushing off a calling?"), "iOS inline composer indents note prose: \(added)")
        XCTAssertFalse(added.contains("note \""), "iOS inline composer must not emit legacy note \"...\": \(added)")

        // 2. Rust C-FFI auto-converts common typos & rewrites legacy `note "..."` into canonical `note:`
        let messy = """
By Human:dylan
@HAG.1.2
  Note "Push off calling?" #calling
  hl yellow
  -> MAT.6.33
"""
        let parsed = InterleafFFI.parseDocument(messy)
        XCTAssertTrue(parsed.diagnostics.filter { $0.severity == "error" }.isEmpty)
        let formatted = InterleafFFI.formatDocument(messy)
        XCTAssertTrue(formatted.contains("by human:dylan"))
        XCTAssertTrue(formatted.contains("  note: #calling\n    Push off calling?"))
        XCTAssertTrue(formatted.contains("  mark gold"))
        XCTAssertTrue(formatted.contains("  xref -> MAT.6.33"))
        XCTAssertFalse(formatted.contains("note \""))

        // 3. `note:` prose highlighting does not color English "and" / "And" / quotes while preserving [[REF]] and @REF
        let proseSample = """
@HAG.1.11-13
  note: [date 2026-12-18]
    What happens between 11 and 13 saying "I am with you"? And echoes [[MAT.6.33]] and @EZR.5.1?
  mark pink #motivation
"""
        let palette = ThemePalette.paper
        let attr = LeafHighlighter.highlightSource(proseSample, palette: palette)
        let ns = attr.string as NSString
        let andRange = ns.range(of: "and 13")
        XCTAssertNotEqual(andRange.location, NSNotFound)
        let andColor = attr.attribute(.foregroundColor, at: andRange.location, effectiveRange: nil) as? UIColor
        XCTAssertEqual(andColor, palette.uiInk, "'and' inside note: prose must remain calm body ink")

        let quoteRange = ns.range(of: "\"I am with you\"")
        XCTAssertNotEqual(quoteRange.location, NSNotFound)
        let quoteColor = attr.attribute(.foregroundColor, at: quoteRange.location, effectiveRange: nil) as? UIColor
        XCTAssertEqual(quoteColor, palette.uiInk, "Quoted Scripture inside note: prose must remain calm body ink")

        let wikiRange = ns.range(of: "MAT.6.33")
        XCTAssertEqual(attr.attribute(LeafHighlighter.refLinkKey, at: wikiRange.location, effectiveRange: nil) as? String, "MAT.6.33")
        let atRange = ns.range(of: "@EZR.5.1")
        XCTAssertEqual(attr.attribute(LeafHighlighter.refLinkKey, at: atRange.location, effectiveRange: nil) as? String, "EZR.5.1")

        let markRange = ns.range(of: "mark pink")
        let markColor = attr.attribute(.foregroundColor, at: markRange.location, effectiveRange: nil) as? UIColor
        XCTAssertEqual(markColor, palette.uiSyntaxColor(for: .kw), "Statements after note: resume syntax highlighting")
    }

    func testSyntaxSuggestionsLineJumpPagerAndInnerQuotes() {
        // 1. Legacy quoted notes with unescaped inner double quotes parse cleanly via Rust C-FFI and rewrite to `note:`
        let quotedNoteSrc = """
by human:dylan
@MAT.6.33
  note ""God's kingdom is His sovereign rule" - Frank Stagg" #route-bible [date 2026-10-12]
"""
        let parsed = InterleafFFI.parseDocument(quotedNoteSrc)
        XCTAssertTrue(parsed.diagnostics.isEmpty, "Inner quotes in legacy note must not emit E018 spam: \(parsed.diagnostics)")
        let formatted = InterleafFFI.formatDocument(quotedNoteSrc)
        XCTAssertTrue(formatted.contains("  note: #route-bible [date 2026-10-12]\n    \"God's kingdom is His sovereign rule\" - Frank Stagg"))

        // 2. UTF-16 line range helper maps 1-based lines accurately for jumping
        let multi = "by human:dylan\n@ROM.8.1\n  mark gold #grace\n  read 2026-12-18"
        let r1 = RawWorkspaceView.lineRange(forOneBasedLine: 1, in: multi)
        XCTAssertEqual((multi as NSString).substring(with: r1), "by human:dylan")
        let r3 = RawWorkspaceView.lineRange(forOneBasedLine: 3, in: multi)
        XCTAssertEqual((multi as NSString).substring(with: r3), "  mark gold #grace")
        let r4 = RawWorkspaceView.lineRange(forOneBasedLine: 4, in: multi)
        XCTAssertEqual((multi as NSString).substring(with: r4), "  read 2026-12-18")

        // 3. Pager wraps cleanly in both directions and deduplicates per-line E018 while preserving jumped line
        XCTAssertEqual(RawWorkspaceView.steppedDiagnosticIndex(current: 0, delta: 1, count: 3), 1)
        XCTAssertEqual(RawWorkspaceView.steppedDiagnosticIndex(current: 0, delta: -1, count: 3), 2)
        XCTAssertEqual(RawWorkspaceView.steppedDiagnosticIndex(current: 2, delta: 1, count: 3), 0)

        let noisy = [
            Diagnostic(line: 5, severity: "error", code: "E018", message: "token 'one'", sourceFile: nil),
            Diagnostic(line: 5, severity: "error", code: "E018", message: "token 'two'", sourceFile: nil),
            Diagnostic(line: 8, severity: "error", code: "E019", message: "bad date", sourceFile: nil),
        ]
        let deduped = RawWorkspaceView.filteredVisibleDiagnostics(noisy, activeFullLine: nil, isEditing: false, jumpedLine: nil)
        XCTAssertEqual(deduped.count, 2, "Repeated E018 diagnostics on line 5 must collapse to one item")
        let keepJumped = RawWorkspaceView.filteredVisibleDiagnostics(noisy, activeFullLine: 5, isEditing: true, jumpedLine: 5)
        XCTAssertEqual(keepJumped.count, 2, "Jumping to a diagnostic line must not hide that suggestion")
        let hideTyped = RawWorkspaceView.filteredVisibleDiagnostics(noisy, activeFullLine: 5, isEditing: true, jumpedLine: nil)
        XCTAssertEqual(hideTyped.map(\.line), [8], "Actively edited line stays hidden until committed")
    }

    func testInheritedAuthorshipV11nTrimAndForwardMeta() {
        // 1. Inherited authorship preserved when header actor changes
        let dadFile = """
        v11n eng
        by human:dad

        @ROM.8.1
          mark gold [date 2020-05-01]
          note:
            Forensic acquittal in Christ.
        """
        let adopted = LeafMutations.updateHumanHeaderActor(in: dadFile, actor: "human:sarah")
        let parsedAdopted = InterleafFFI.parseDocument(adopted)
        XCTAssertEqual(parsedAdopted.header.by, "human:sarah")
        XCTAssertTrue(parsedAdopted.diagnostics.isEmpty)
        for artifact in parsedAdopted.artifacts {
            XCTAssertEqual(artifact.blame.by, "human:dad")
        }

        // 2. Unsupported v11n fails with E007 and repairs to v11n eng
        let badV11n = "v11n org\nby human:dylan\n@ROM.8.1\n  mark gold\n"
        let parsedBad = InterleafFFI.parseDocument(badV11n)
        let e007 = parsedBad.diagnostics.first(where: { $0.code == "E007" })
        XCTAssertNotNil(e007)
        let fixedV11n = LeafMutations.applyDiagnosticFix(source: badV11n, diagnostic: e007!, defaultActor: "human:dylan")
        XCTAssertTrue(fixedV11n.hasPrefix("v11n eng\n"))

        // 3. Forward-compatible unknown [meta] warns W004 and survives formatDocument
        let futureMeta = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-12-18, lemma G2631]\n"
        let parsedFuture = InterleafFFI.parseDocument(futureMeta)
        XCTAssertFalse(parsedFuture.diagnostics.contains(where: { $0.severity == "error" }))
        XCTAssertTrue(parsedFuture.diagnostics.contains(where: { $0.code == "W004" }))
        XCTAssertTrue(InterleafFFI.formatDocument(futureMeta).contains("lemma G2631"))

        // 4. Column-0 fenced draft blocks (::: ... :::) emit W007, survive formatDocument, fail strict proposals, and convert via FFI
        let draftSrc = "by human:dylan\n\n::: Prov 16:9 #sermon\nPlans are good, God establishes our steps.\ncf. Rom 8:28\n:::\n"
        let parsedDraft = InterleafFFI.parseDocument(draftSrc)
        XCTAssertFalse(parsedDraft.diagnostics.contains(where: { $0.severity == "error" }))
        XCTAssertTrue(parsedDraft.diagnostics.contains(where: { $0.code == "W007" }))
        XCTAssertTrue(InterleafFFI.formatDocument(draftSrc).contains("::: Prov 16:9 #sermon"))
        let propCheck = InterleafFFI.validateProposal("by ai:claude\n\n:::\nUnconverted\n:::\n")
        XCTAssertFalse(propCheck.ok)
        let conv = InterleafFFI.convertDraftBlocks(source: draftSrc, activeTranslation: "BSB", today: "2026-12-20")
        XCTAssertTrue(conv.changed)
        XCTAssertEqual(conv.convertedBlocks, 1)
        XCTAssertGreaterThanOrEqual(conv.convertedArtifacts, 2)
        XCTAssertTrue(conv.source.contains("@PRO.16.9"))
        XCTAssertTrue(conv.preview.contains("@PRO.16.9"))
        XCTAssertTrue(conv.source.contains("via tool:convert"))
        XCTAssertTrue(conv.source.contains("xref -> ROM.8.28"))
        let readConv = InterleafFFI.convertDraftBlocks(
            source: "by human:dylan\n\n:::\nToday I read 1sam 18-21\n:::\n",
            activeTranslation: "BSB",
            today: "2026-12-20"
        )
        XCTAssertTrue(readConv.changed)
        XCTAssertEqual(readConv.convertedArtifacts, 4)
        for ch in ["1SA.18", "1SA.19", "1SA.20", "1SA.21"] {
            XCTAssertTrue(readConv.source.contains("@\(ch)\n  read 2026-12-20"))
        }
        XCTAssertFalse(readConv.source.contains("via tool:convert"))
        let hintedConv = InterleafFFI.convertDraftBlocks(
            source: "by human:dylan\n\n@GEN.1.1\n  mark gold\n\n:::\nSermon takeaway on grace.\n:::\n",
            activeTranslation: "BSB",
            today: "2026-12-20",
            hint: "Rom 8:1 #sermon"
        )
        XCTAssertTrue(hintedConv.changed)
        XCTAssertTrue(hintedConv.preview.contains("@ROM.8.1"))
        XCTAssertTrue(hintedConv.preview.contains("#sermon"))
        XCTAssertFalse(hintedConv.preview.contains("@GEN.1.1"))
        let unclosedDraft = "by human:dylan\n\n:::\nStill typing\n"
        let unclosedDiags = InterleafFFI.parseDocument(unclosedDraft).diagnostics
        XCTAssertTrue(unclosedDiags.contains(where: { $0.code == "E017" && $0.severity == "error" }))
        XCTAssertTrue(
            RawWorkspaceView.filteredVisibleDiagnostics(parsedDraft.diagnostics, activeFullLine: 1, isEditing: false, jumpedLine: nil).isEmpty
        )
        XCTAssertTrue(
            RawWorkspaceView.filteredVisibleDiagnostics(unclosedDiags, activeFullLine: 4, isEditing: true, jumpedLine: nil).isEmpty
        )
        // Indented `  :::` inside `@HAG.1.14` is owned by `@HAG.1.14` (parses as W007, converts without hint)
        let indentedDraft = "by human:dylan\n\n@HAG.1.14\n  mark gold\n  note:\n    - Does He do so for us?\n\n  :::\n  testin\n  :::\n"
        let indentedParsed = InterleafFFI.parseDocument(indentedDraft)
        XCTAssertFalse(indentedParsed.diagnostics.contains(where: { $0.severity == "error" }))
        XCTAssertTrue(indentedParsed.diagnostics.contains(where: { $0.code == "W007" }))
        let indentedOwned = InterleafFFI.convertDraftBlocks(source: indentedDraft, activeTranslation: "BSB", today: "2026-12-20")
        XCTAssertTrue(indentedOwned.changed)
        XCTAssertTrue(indentedOwned.preview.contains("@HAG.1.14"))
        XCTAssertTrue(indentedOwned.preview.contains("testin"))
        let indentedConv = InterleafFFI.convertDraftBlocks(source: indentedDraft, activeTranslation: "BSB", today: "2026-12-20", hint: "Hag 1")
        XCTAssertTrue(indentedConv.changed)
        XCTAssertTrue(indentedConv.preview.contains("@HAG.1"))
        XCTAssertTrue(indentedConv.preview.contains("testin"))
        // Keyboard recommendation bar surfaces `::: convert` on blank lines inside `@HAG.1.14` inserting indented `  :::\n  \n  :::`
        let kbdProbe = "@HAG.1.14\n  note: [date 2026-12-18]\n    - Does He do so for us?\n    "
        let kbdRes = InterleafFFI.completeLeaf(
            mode: "script",
            text: kbdProbe,
            cursor: (kbdProbe as NSString).length,
            manual: true,
            currentChapter: "HAG.1"
        )
        XCTAssertTrue(kbdRes.items.contains(where: { $0.label == "::: convert" && $0.insertText.contains("  :::\n  \n  :::") }))

        // 5. Spaced & named human/source/group actors round-trip across FFI, display, highlighter & heirloom handoff
        XCTAssertEqual(LeafMutations.sanitizeAuthorSlug("  Dylan   Shade  "), "Dylan Shade")
        XCTAssertEqual(LeafMutations.sanitizeAuthorSlug("Flannery O'Connor"), "Flannery O'Connor")
        XCTAssertEqual(LeafMutations.formatActor("human:Dylan Shade"), "human:\"Dylan Shade\"")
        XCTAssertEqual(LeafMutations.formatActor("human:dylan"), "human:dylan")
        XCTAssertEqual(BibleCanon.formatActorDisplay("human:Dylan Shade"), "Dylan Shade")
        XCTAssertEqual(BibleCanon.formatActorDisplay("human:\"Dylan Shade\""), "Dylan Shade")

        let grandpaFile = """
        v11n eng
        by human:"Grandpa Joe"

        @ROM.8.1
          mark gold [date 2020-05-01]
        """
        let inheritedSpaced = LeafMutations.updateHumanHeaderActor(in: grandpaFile, actor: "human:Dylan Shade")
        XCTAssertTrue(inheritedSpaced.contains("by human:\"Dylan Shade\""))
        XCTAssertTrue(inheritedSpaced.contains("[date 2020-05-01, by human:\"Grandpa Joe\"]"))
        let parsedSpaced = InterleafFFI.parseDocument(inheritedSpaced)
        XCTAssertTrue(parsedSpaced.diagnostics.isEmpty)
        XCTAssertEqual(parsedSpaced.header.by, "human:Dylan Shade")
        XCTAssertEqual(parsedSpaced.artifacts.first?.blame.by, "human:Grandpa Joe")

        let hlTokens = LeafHighlighter.tokenizeLine("by human:\"Dylan Shade\"")
        XCTAssertTrue(hlTokens.contains(where: { $0.kind == .blameHuman && $0.text == "human:\"Dylan Shade\"" }))
        let qlTokens = LeafHighlighter.tokenizeQueryInput("artifacts where by = human:\"Dylan Shade\"")
        XCTAssertTrue(qlTokens.contains(where: { $0.kind == .blameHuman && $0.text == "human:\"Dylan Shade\"" }))
    }

    func testRawEditorCaretRefResolution() {
        let src = """
by human:dylan

@ROM.8.1-2
  xref -> ISA.53.5 [rel fulfills]
  note: #justification
    Answers [[ROM.5.16]] and echoes @GAL.4.6 directly.
"""
        let ns = src as NSString

        // 1. Anchor ref on `@ROM.8.1-2` resolves cleanly
        let anchorRange = ns.range(of: "@ROM.8.1-2")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(anchorRange.location, in: src), "ROM.8.1-2")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(anchorRange.location + 4, in: src), "ROM.8.1-2")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(anchorRange.location + anchorRange.length, in: src), "ROM.8.1-2")

        // 2. Xref target resolves while surrounding keyword does not
        let xrefRange = ns.range(of: "ISA.53.5")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(xrefRange.location + 2, in: src), "ISA.53.5")
        let xrefKw = ns.range(of: "xref")
        XCTAssertNil(LeafHighlighter.refAtUTF16Offset(xrefKw.location + 1, in: src))

        // 3. Note body `[[REF]]` and `@REF` resolve while regular prose does not
        let wikiRange = ns.range(of: "ROM.5.16")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(wikiRange.location + 2, in: src), "ROM.5.16")
        let atRange = ns.range(of: "@GAL.4.6")
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(atRange.location + 3, in: src), "GAL.4.6")
        let proseRange = ns.range(of: "directly")
        XCTAssertNil(LeafHighlighter.refAtUTF16Offset(proseRange.location + 2, in: src))

        // 4. Trailing newline after an anchor does not falsely match the previous line
        let trailing = "@GEN.1.1\n"
        XCTAssertEqual(LeafHighlighter.refAtUTF16Offset(3, in: trailing), "GEN.1.1")
        XCTAssertNil(LeafHighlighter.refAtUTF16Offset((trailing as NSString).length, in: trailing))
        XCTAssertNil(LeafHighlighter.refAtUTF16Offset(0, in: ""))
    }

    @MainActor
    func testChapterStarterPreviewToggleAndDismissState() {
        let store = ReaderStore()
        XCTAssertNil(store.activeStarterByChapter["GEN.1"])

        // Selecting key verse expands it, selecting echo switches cleanly, re-tapping collapses
        store.toggleChapterStarter("GEN.1", starterId: "key:GEN.1.1")
        XCTAssertEqual(store.activeStarterByChapter["GEN.1"], "key:GEN.1.1")

        store.toggleChapterStarter("GEN.1", starterId: "echo:JHN.1.1")
        XCTAssertEqual(store.activeStarterByChapter["GEN.1"], "echo:JHN.1.1")

        store.toggleChapterStarter("GEN.1", starterId: "echo:JHN.1.1")
        XCTAssertNil(store.activeStarterByChapter["GEN.1"])

        // Per-chapter isolation & dismiss resets active starter
        store.toggleChapterStarter("GEN.1", starterId: "key:GEN.1.1")
        store.toggleChapterStarter("GEN.2", starterId: "echo:EPH.5.31")
        XCTAssertEqual(store.activeStarterByChapter["GEN.1"], "key:GEN.1.1")
        XCTAssertEqual(store.activeStarterByChapter["GEN.2"], "echo:EPH.5.31")

        store.dismissChapterStarter("GEN.1")
        XCTAssertTrue(store.dismissedChapterStarters.contains("GEN.1"))
        XCTAssertNil(store.activeStarterByChapter["GEN.1"])
        XCTAssertEqual(store.activeStarterByChapter["GEN.2"], "echo:EPH.5.31")

        store.restoreChapterStarter("GEN.1")
        XCTAssertFalse(store.dismissedChapterStarters.contains("GEN.1"))
        XCTAssertNil(store.activeStarterByChapter["GEN.1"])
    }

    @MainActor
    func testXrefLinkNotesProjectionAndCompareLinkState() {
        let src = """
        title "Xref Link Notes"
        v11n eng
        by human:dylan

        @ROM.8.1-2
          xref -> ISA.53.5 [rel fulfills]
          xref <-> GAL.4.6 [rel parallel]
          note:
            - Forensic acquittal answers [[ISA.53.5]] where the Servant bears the penalty.
          note "Unrelated reflection."

        @ISA.53.5
          note "Paul echoes this directly in [[ROM.8.1]]."
        """
        let doc = InterleafFFI.parseDocument(src)
        let linked = PassageSheetView.collectLinkedNotesForPair(
            artifacts: doc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "ISA.53.5"
        )
        XCTAssertEqual(linked.count, 2)
        XCTAssertEqual(linked[0].direction, .anchor)
        XCTAssertEqual(linked[1].direction, .target)

        XCTAssertTrue(
            PassageSheetView.collectLinkedNotesForPair(
                artifacts: doc.artifacts,
                anchorRef: "ROM.8.1",
                targetRef: "JHN.3.16"
            ).isEmpty
        )
        XCTAssertEqual(PassageSheetView.xrefLinkNotePrefill(targetRef: "ISA.53.5"), "[[ISA.53.5]] ")
        XCTAssertEqual(
            PassageSheetView.summarizeNoteSnippet("  - Answers [[ISA.53.5]] directly.\n  - Second line."),
            "Answers Isaiah 53:5 directly."
        )

        let oneWay = PassageSheetView.compareLinkState(
            artifacts: doc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "ISA.53.5"
        )
        XCTAssertTrue(oneWay.hasOut)
        XCTAssertFalse(oneWay.hasIn)
        XCTAssertFalse(oneWay.hasBidir)
        XCTAssertEqual(oneWay.currentDir, .out)
        XCTAssertEqual(oneWay.rel, "fulfills")
        XCTAssertEqual(oneWay.existingAnchor, "ROM.8.1-2")
        XCTAssertEqual(oneWay.existingTarget, "ISA.53.5")

        // 3-way direction transitions via Rust FFI (`out` -> `bidir` -> `in`)
        let upgradedSrc = LeafMutations.setGuiXrefDirection(
            source: src,
            anchorRef: oneWay.existingAnchor ?? "ROM.8.1",
            targetRef: oneWay.existingTarget ?? "ISA.53.5",
            direction: "bidir",
            actor: "human:dylan"
        )
        XCTAssertTrue(upgradedSrc.contains("xref <-> ISA.53.5 [rel fulfills]"))
        let upgradedDoc = InterleafFFI.parseDocument(upgradedSrc)
        let afterUpgrade = PassageSheetView.compareLinkState(
            artifacts: upgradedDoc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "ISA.53.5"
        )
        XCTAssertEqual(afterUpgrade.currentDir, .bidir)

        let flippedSrc = LeafMutations.setGuiXrefDirection(
            source: upgradedSrc,
            anchorRef: afterUpgrade.existingAnchor ?? "ROM.8.1",
            targetRef: afterUpgrade.existingTarget ?? "ISA.53.5",
            direction: "in",
            actor: "human:dylan"
        )
        let flippedDoc = InterleafFFI.parseDocument(flippedSrc)
        let afterFlip = PassageSheetView.compareLinkState(
            artifacts: flippedDoc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "ISA.53.5"
        )
        XCTAssertEqual(afterFlip.currentDir, .in)

        let bidir = PassageSheetView.compareLinkState(
            artifacts: doc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "GAL.4.6"
        )
        XCTAssertTrue(bidir.hasOut)
        XCTAssertTrue(bidir.hasIn)
        XCTAssertTrue(bidir.hasBidir)
        XCTAssertEqual(bidir.currentDir, .bidir)
        XCTAssertEqual(bidir.rel, "parallel")

        let unlinked = PassageSheetView.compareLinkState(
            artifacts: doc.artifacts,
            anchorRef: "ROM.8.1",
            targetRef: "JHN.3.16"
        )
        XCTAssertFalse(unlinked.hasOut)
        XCTAssertFalse(unlinked.hasIn)
        XCTAssertFalse(unlinked.hasBidir)
        XCTAssertNil(unlinked.currentDir)
        XCTAssertNil(unlinked.rel)
        XCTAssertNil(unlinked.existingAnchor)
    }

    @MainActor
    func testDeferredSheetHandoffsAndSkillMcpAndDiffDecode() throws {
        let store = ReaderStore(corpus: BibleCorpus.shared)
        store.openPanel = .none
        store.selection = nil
        store.engraveRequest = nil

        // 1. Passage sheet -> Engraver handoff defers until Passage sheet finishes dismissing
        store.openVerseSelection(anchor: "GEN.1.9")
        XCTAssertNotNil(store.selection)
        store.openEngraver(passageRef: "GEN.1.9")
        XCTAssertNil(store.selection)
        XCTAssertNil(store.engraveRequest, "Must wait for Passage sheet onDismiss before presenting Engraver")
        store.flushPendingSheetAction()
        XCTAssertEqual(store.engraveRequest?.initialMode, .passage)
        XCTAssertEqual(store.engraveRequest?.passageStartVerse, 9)
        XCTAssertEqual(store.engraveRequest?.passageEndVerse, 9)

        // 2. Engraver -> Start notes defers cleanly until Engraver finishes dismissing
        store.openScopeSelection(ref: "GEN.1.9")
        XCTAssertNil(store.engraveRequest)
        XCTAssertNil(store.selection)
        store.flushPendingSheetAction()
        XCTAssertEqual(store.selection?.canonical, "GEN.1.9")

        // 3. Study sheet stat card -> Omnibox prefilled query
        store.clearSelection()
        store.openPanel = .controls
        store.openOmnibox(prefill: "marks")
        XCTAssertEqual(store.openPanel, .none)
        store.flushPendingSheetAction()
        XCTAssertEqual(store.openPanel, .omnibox)
        XCTAssertEqual(store.omniInput, "marks")

        // 4. Display sheet -> History tab defers cleanly
        store.openPanel = .display
        store.controlsTab = .files
        store.openControls(tab: .history)
        XCTAssertEqual(store.openPanel, .none)
        store.flushPendingSheetAction()
        XCTAssertEqual(store.openPanel, .controls)
        XCTAssertEqual(store.controlsTab, .history)

        // 5. Bundled SKILL.md informs agents about hosted & local Interleaf MCP
        XCTAssertTrue(store.skillMarkdown.contains("https://account.route.bible/mcp"))
        XCTAssertTrue(store.skillMarkdown.contains("leaf_propose"))
        XCTAssertTrue(store.skillMarkdown.contains("interleaf -f /path/to/study.leaf mcp"))

        // 6. Compact GitHub backup diff decodes even if hunk header is omitted
        let json = """
        {"hunks":[{"lines":[{"kind":"add","text":"  mark gold","oldLine":null,"newLine":5}]}],"added":1,"removed":0}
        """
        let decoded = try JSONDecoder().decode(RouteBibleCompactDiff.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.added, 1)
        XCTAssertEqual(decoded.hunks.first?.header, nil)
        XCTAssertEqual(decoded.hunks.first?.lines.first?.text, "  mark gold")
    }

    @MainActor
    func testRouteBibleURLsAndShorthandBulletAutoConvert() {
        XCTAssertEqual(BibleCanon.routeBibleURL(for: "ROM.8")?.absoluteString, "https://route.bible/rom.8")
        XCTAssertEqual(BibleCanon.routeBibleURL(for: "ROM.8.1")?.absoluteString, "https://route.bible/rom.8.1")
        XCTAssertEqual(BibleCanon.routeBibleURL(for: "ROM.8.1-2")?.absoluteString, "https://route.bible/rom.8.1-2")
        XCTAssertEqual(BibleCanon.routeBibleURL(for: "ISA.52.13-53.12")?.absoluteString, "https://route.bible/isa.52.13-isa.53.12")
        XCTAssertEqual(BibleCanon.routeBibleURL(for: "HAB")?.absoluteString, "https://route.bible/hab.1")

        let bare = """
by human:dylan

@HAB.1
- https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!
"""
        let doc = InterleafFFI.parseDocument(bare)
        XCTAssertTrue(doc.diagnostics.isEmpty, "Bare bullet line under @REF must parse with 0 diagnostics")
        XCTAssertEqual(doc.artifacts.count, 1)

        let formatted = InterleafFFI.formatDocument(bare)
        XCTAssertTrue(
            formatted.contains("@HAB.1\n  note:\n    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n"),
            "formatDocument must auto-convert bare bullet lines into canonical note: syntax"
        )

        let stamped = LeafMutations.stampStatementLineDate(source: bare, lineNum: 4, date: "2026-12-18")
        XCTAssertTrue(
            stamped.contains("@HAB.1\n  note: [date 2026-12-18]\n    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!"),
            "Return-key stamping must convert bare bullet line into dated note: block"
        )

        let hagSpace = "by human:dylan\n\n@HAG 1 5\n"
        let hagConverted = LeafMutations.stampStatementLineDate(source: hagSpace, lineNum: 3, date: "2026-12-18")
        XCTAssertTrue(hagConverted.contains("@HAG.1.5\n"), "Return-key stamping must convert `@HAG 1 5` to `@HAG.1.5`")
        let hagTokens = LeafHighlighter.tokenizeLine("@HAG 1 5")
        XCTAssertEqual(hagTokens.count, 1)
        XCTAssertEqual(hagTokens[0].kind, .anchor)
        XCTAssertEqual(hagTokens[0].text, "@HAG 1 5")

        // Swapping Raw -> Reader -> Raw must never wipe invalid syntax or unfinished @REF blocks
        let broken = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  broken unclosed \"quote\n\n@HAG.1.5\n"
        XCTAssertTrue(ReaderStore.hasEmptyRefBlock(broken))
        let store = ReaderStore(corpus: BibleCorpus.shared)
        store.isAccountWorkspace = false
        store.source = broken
        store.viewMode = .raw
        XCTAssertEqual(store.source, broken)
        store.viewMode = .reader
        XCTAssertEqual(store.source, broken)
        store.viewMode = .raw
        XCTAssertEqual(store.source, broken, "Swapping Raw <-> Reader must leave invalid syntax and empty @REF blocks intact")

        // Option+Up / Option+Down move current line(s) up and down
        let lines = "line0\nline1\nline2\nline3"
        let up1 = LeafSyntaxEditor.moveLines(in: lines, selectedRange: NSRange(location: 14, length: 0), direction: -1)
        XCTAssertEqual(up1?.text, "line0\nline2\nline1\nline3")
        XCTAssertEqual(up1?.selectedRange, NSRange(location: 8, length: 0))
        let up2 = LeafSyntaxEditor.moveLines(in: up1!.text, selectedRange: up1!.selectedRange, direction: -1)
        XCTAssertEqual(up2?.text, "line2\nline0\nline1\nline3")
        XCTAssertEqual(up2?.selectedRange, NSRange(location: 2, length: 0))
        XCTAssertNil(LeafSyntaxEditor.moveLines(in: up2!.text, selectedRange: up2!.selectedRange, direction: -1), "Option+Up at line 0 is a no-op")

        let dn1 = LeafSyntaxEditor.moveLines(in: up2!.text, selectedRange: up2!.selectedRange, direction: 1)
        XCTAssertEqual(dn1?.text, "line0\nline2\nline1\nline3")
        XCTAssertEqual(dn1?.selectedRange, NSRange(location: 8, length: 0))
        let blockUp = LeafSyntaxEditor.moveLines(in: lines, selectedRange: NSRange(location: 7, length: 9), direction: -1)
        XCTAssertEqual(blockUp?.text, "line1\nline2\nline0\nline3")
        XCTAssertEqual(blockUp?.selectedRange, NSRange(location: 1, length: 9))
        let trailingNlDown = LeafSyntaxEditor.moveLines(in: lines, selectedRange: NSRange(location: 6, length: 6), direction: 1)
        XCTAssertEqual(trailingNlDown?.text, "line0\nline2\nline1\nline3")
        XCTAssertEqual(trailingNlDown?.selectedRange, NSRange(location: 12, length: 6))
        XCTAssertNil(LeafSyntaxEditor.moveLines(in: lines, selectedRange: NSRange(location: 20, length: 0), direction: 1), "Option+Down at last line is a no-op")

        // Diagnostic syntax fix auto-stamps [date YYYY-MM-DD]
        let statusSrc = "by human:dylan\n\n@HAG.1.5\n  mark gold [status proposed]\n"
        let statusDoc = InterleafFFI.parseDocument(statusSrc)
        if let statusDiag = statusDoc.diagnostics.first(where: { $0.code == "E003" || $0.code == "W005" }) {
            let fixedDated = LeafMutations.applyDiagnosticFix(source: statusSrc, diagnostic: statusDiag, defaultActor: "human:dylan", date: "2026-12-18")
            XCTAssertTrue(
                fixedDated.contains("  mark gold [date 2026-12-18]\n"),
                "iOS diagnostic fix must auto-stamp [date YYYY-MM-DD] on repaired statement (got: \(fixedDated))"
            )
        } else {
            XCTFail("Expected E003/W005 diagnostic on [status proposed]")
        }

        // Notes preserve and parse multi-level bullet points (`- `, `  - `, `* `, `-- `)
        let b1 = LeafHighlighter.parseNoteBulletLine("- First thought")
        XCTAssertEqual(b1, LeafHighlighter.NoteBulletLine(level: 1, marker: "•", body: "First thought"))
        let b2 = LeafHighlighter.parseNoteBulletLine("  - Nested sub-thought")
        XCTAssertEqual(b2, LeafHighlighter.NoteBulletLine(level: 2, marker: "◦", body: "Nested sub-thought"))
        let b3 = LeafHighlighter.parseNoteBulletLine("* Star thought")
        XCTAssertEqual(b3, LeafHighlighter.NoteBulletLine(level: 1, marker: "•", body: "Star thought"))
        let b4 = LeafHighlighter.parseNoteBulletLine("--- Level three")
        XCTAssertEqual(b4, LeafHighlighter.NoteBulletLine(level: 3, marker: "▪", body: "Level three"))
        XCTAssertNil(LeafHighlighter.parseNoteBulletLine("Plain paragraph"))

        // Natural-language date auto-conversion via Rust C-FFI
        let natDateSrc = "by human:dylan\n\n@HAG.1.5\n  read yesterday\n  mark gold [date Dec 14]\n"
        let nat1 = LeafMutations.stampStatementLineDate(source: natDateSrc, lineNum: 4, date: "2026-12-18")
        XCTAssertTrue(nat1.contains("  read 2026-12-17\n"), "iOS converts `read yesterday` to ISO date")
        let nat2 = LeafMutations.stampStatementLineDate(source: nat1, lineNum: 5, date: "2026-12-18")
        XCTAssertTrue(nat2.contains("  mark gold [date 2026-12-14]\n"), "iOS converts `[date Dec 14]` to ISO date")
    }

    func testRawLineEditorHardwareShortcuts() {
        let doc = "@ROM.8.1\n  mark gold #grace\n  note \"No condemnation\"\n@ROM.8.28"

        // Opt+Down / Opt+Up move line and preserve column
        let line2Loc = (doc as NSString).range(of: "  mark gold #grace").location
        let movedDown = LeafLineEditor.moveLines(in: doc, selection: NSRange(location: line2Loc + 4, length: 0), direction: 1)
        XCTAssertEqual(movedDown.text.components(separatedBy: "\n")[1], "  note \"No condemnation\"")
        XCTAssertEqual(movedDown.text.components(separatedBy: "\n")[2], "  mark gold #grace")
        let movedBack = LeafLineEditor.moveLines(in: movedDown.text, selection: movedDown.selection, direction: -1)
        XCTAssertEqual(movedBack.text, doc)

        // Shift+Opt+Down duplicates line below and shifts selection to lower copy
        let dup = LeafLineEditor.duplicateLines(in: doc, selection: NSRange(location: line2Loc + 2, length: 4), direction: 1)
        XCTAssertEqual(dup.text.components(separatedBy: "\n").count, 5)
        XCTAssertEqual(dup.text.components(separatedBy: "\n")[2], "  mark gold #grace")

        // Cmd+/ toggles `# ` comment while never stripping `#tag`
        let commented = LeafLineEditor.toggleComment(in: doc, selection: NSRange(location: line2Loc + 2, length: 0))
        XCTAssertEqual(commented.text.components(separatedBy: "\n")[1], "  # mark gold #grace")
        let uncommented = LeafLineEditor.toggleComment(in: commented.text, selection: commented.selection)
        XCTAssertEqual(uncommented.text, doc)
        let tagOnly = LeafLineEditor.toggleComment(in: "  #grace", selection: NSRange(location: 2, length: 0))
        XCTAssertEqual(tagOnly.text, "  # #grace")

        // Cmd+Shift+K deletes line cleanly
        let deleted = LeafLineEditor.deleteLines(in: doc, selection: NSRange(location: line2Loc + 3, length: 0))
        XCTAssertFalse(deleted.text.contains("mark gold"))
        XCTAssertEqual(deleted.text.components(separatedBy: "\n").count, 3)

        // Cmd+Enter inserts indented line below without splitting current line
        let inserted = LeafLineEditor.insertLine(in: doc, selection: NSRange(location: line2Loc + 6, length: 0), above: false)
        XCTAssertEqual(inserted.text.components(separatedBy: "\n")[1], "  mark gold #grace")
        XCTAssertEqual(inserted.text.components(separatedBy: "\n")[2], "  ")

        // Cmd+] / Cmd+[ force line indent & outdent
        let indented = LeafLineEditor.indentLines(in: "  mark gold", selection: NSRange(location: 5, length: 0), outdent: false, forceLine: true)
        XCTAssertEqual(indented.text, "    mark gold")
        XCTAssertEqual(indented.selection, NSRange(location: 7, length: 0))
        let outdented = LeafLineEditor.indentLines(in: indented.text, selection: indented.selection, outdent: true, forceLine: true)
        XCTAssertEqual(outdented.text, "  mark gold")
        XCTAssertEqual(outdented.selection, NSRange(location: 5, length: 0))

        // Clickable http(s):// URLs in rendered notes & Raw caret resolution
        let noteAttr = LeafHighlighter.attributedNoteLine(
            "See (https://en.wikipedia.org/wiki/Grace_(Christianity)) and [[ROM.8.1]].",
            palette: .paper
        )
        let noteLinks = noteAttr.runs.compactMap(\.link).map(\.absoluteString)
        XCTAssertEqual(noteLinks, [
            "https://en.wikipedia.org/wiki/Grace_(Christianity)",
            "interleaf-ref://ROM.8.1",
        ])
        let rawWithURL = "@HAG.1.4\n  note:\n    https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways.\n"
        let urlLoc = (rawWithURL as NSString).range(of: "https://").location
        XCTAssertEqual(
            LeafHighlighter.urlAtUTF16Offset(urlLoc + 12, in: rawWithURL)?.absoluteString,
            "https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways"
        )
        XCTAssertNil(LeafHighlighter.urlAtUTF16Offset(2, in: rawWithURL))
    }

    @MainActor
    func testSavedQueryViewsPersistAndSliceTwoWayInRaw() {
        let store = ReaderStore()
        store.accountGrant = nil
        store.isAccountWorkspace = false
        let original = """
        title "Study"
        v11n eng
        by human:dylan

        @GEN.1.1
          note: #grace
            Grace at creation.

        @PSA.23.1
          mark blue #shepherd

        @ROM.8.1
          mark gold #justification
          note: #grace
            No condemnation.
        """
        store.source = original
        store.savedViews = []
        store.activeViewId = nil

        let saved = store.saveQueryView(name: "", query: "notes where tag = #grace")
        XCTAssertNotNil(saved)
        XCTAssertEqual(store.source, original, "Saving a query view must never mutate the .leaf document")
        XCTAssertEqual(store.savedViews.count, 1)
        XCTAssertEqual(saved?.name, "#grace")

        if let id = saved?.id {
            store.openSavedViewInRaw(id: id)
            XCTAssertEqual(store.viewMode, .raw)
            XCTAssertEqual(store.rawScope, .view)
            XCTAssertEqual(store.activeSavedView?.id, id)

            let slice = LeafMutations.extractScopedScriptSlice(
                source: store.source,
                scopeKind: "query",
                scopeRef: saved!.query,
                translation: store.translation
            )
            XCTAssertEqual(slice.blockCount, 2)
            XCTAssertTrue(slice.text.contains("@GEN.1.1"))
            XCTAssertTrue(slice.text.contains("@ROM.8.1"))
            XCTAssertFalse(slice.text.contains("@PSA.23.1"))

            let base = LeafMutations.spliceScopedScript(
                fullSource: store.source,
                scopeKind: "query",
                scopeRef: saved!.query,
                editedText: "",
                translation: store.translation
            )
            let edited = slice.text.replacingOccurrences(of: "No condemnation.", with: "Zero condemnation.")
            let spliced = LeafMutations.spliceScopedScript(
                fullSource: base,
                scopeKind: "query",
                scopeRef: saved!.query,
                editedText: edited,
                translation: store.translation
            )
            XCTAssertTrue(spliced.contains("@PSA.23.1"), "Untouched blocks must survive 2-way query-view splice")
            XCTAssertTrue(spliced.contains("Zero condemnation."))

            store.deleteSavedQueryView(id: id)
            XCTAssertTrue(store.savedViews.isEmpty)
            XCTAssertEqual(store.rawScope, .all)
            XCTAssertNil(store.activeViewId)
        }
    }

    @MainActor
    func testLibraryPackStarringSortsStarredFirstAndPersists() throws {
        let store = ReaderStore()
        store.starredLibraryPacks = []
        XCTAssertFalse(store.isLibraryPackStarred("john-calvin"))

        store.toggleStarredLibraryPack("john-calvin")
        XCTAssertTrue(store.isLibraryPackStarred("john-calvin"))
        XCTAssertEqual(store.starredLibraryPacks, ["john-calvin"])

        let merged = LeafLibraryClient.mergeBuiltInLenses(nil)
        let targetId = try XCTUnwrap(merged.packs.last?.id)
        store.toggleStarredLibraryPack(targetId)
        let sorted = LeafLibraryClient.sortPacks(merged.packs, starredIds: store.starredLibraryPacks)
        XCTAssertEqual(sorted.first?.id, targetId, "Starred library pack must float to the top")

        store.toggleStarredLibraryPack(targetId)
        XCTAssertFalse(store.isLibraryPackStarred(targetId))
        store.toggleStarredLibraryPack("john-calvin")
        XCTAssertTrue(store.starredLibraryPacks.isEmpty)
    }

    @MainActor
    func testOpenLeafLibraryCatalogDecodeAndLayerMount() throws {
        let catalogJSON = """
        {
          "version": 1,
          "bucket": "interleaf-library",
          "updatedAt": "2026-12-19T00:00:00Z",
          "totals": {
            "packs": 2,
            "files": 3,
            "notes": 542,
            "xrefs": 3247,
            "chains": 0,
            "rawBytes": 200000,
            "brBytes": 42000,
            "gzBytes": 50000
          },
          "packs": [
            {
              "id": "quotingpassages",
              "category": "xrefs",
              "title": "Scripture Passages Quoting Scripture",
              "shortTitle": "Quoting Scripture",
              "author": "CrossWire Public Domain",
              "by": "source:quotingpassages",
              "description": "Typed OT/NT quotations and allusions.",
              "license": "Public Domain",
              "licenseUrl": null,
              "upstreamUrl": "https://bible.helloao.org/api/c/quotingpassages/complete.simple.json",
              "kind": "single",
              "notes": 2,
              "xrefs": 3247,
              "chains": 0,
              "rawBytes": 80736,
              "brBytes": 10690,
              "gzBytes": 12720,
              "path": "helloao/quotingpassages.leaf",
              "sha256": "abc",
              "books": null
            },
            {
              "id": "geneva",
              "category": "study-notes",
              "title": "Geneva Bible Notes (1599)",
              "shortTitle": "Geneva 1599",
              "author": "Geneva Reformers",
              "by": "source:geneva",
              "description": "Concise Reformation margin notes.",
              "license": "Public Domain",
              "licenseUrl": null,
              "quality": "minor-artifacts",
              "qualityNote": "Legacy SWORD digitization of 1599 notes.",
              "upstreamUrl": "https://bible.helloao.org/api/c/geneva/complete.simple.json",
              "kind": "sharded",
              "notes": 540,
              "xrefs": 0,
              "chains": 0,
              "rawBytes": 119264,
              "brBytes": 31310,
              "gzBytes": 37280,
              "path": "helloao/geneva.leaf",
              "sha256": "full1",
              "books": {
                "ROM": { "path": "helloao/geneva/ROM.leaf", "notes": 500, "xrefs": 0, "chains": 0, "rawBytes": 114000, "brBytes": 30000, "gzBytes": 35000, "sha256": "r1" },
                "GEN": { "path": "helloao/geneva/GEN.leaf", "notes": 40, "xrefs": 0, "chains": 0, "rawBytes": 5264, "brBytes": 1310, "gzBytes": 2280, "sha256": "g1" }
              }
            }
          ]
        }
        """
        let catalog = try JSONDecoder().decode(LeafLibraryCatalog.self, from: Data(catalogJSON.utf8))
        XCTAssertEqual(catalog.packs.count, 2)

        let qp = catalog.packs[0]
        let qpSel = try XCTUnwrap(qp.resolveSelection(bookCode: nil))
        XCTAssertEqual(qpSel.filename, "quotingpassages.leaf")
        XCTAssertEqual(qpSel.path, "helloao/quotingpassages.leaf")
        XCTAssertTrue(qpSel.isFull)

        // Shareable Open .leaf Library deep-link parsing (Universal Links + interleaf:// custom scheme)
        let webLink = try XCTUnwrap(URL(string: "https://interleaf.bible/?library=geneva&ref=ROM.8.1"))
        let parsedWeb = try XCTUnwrap(LeafLibraryClient.extractIncomingLibraryRequest(from: webLink))
        XCTAssertEqual(parsedWeb.packId, "geneva")
        XCTAssertEqual(parsedWeb.bookCode, "ROM")
        XCTAssertEqual(parsedWeb.ref, "ROM.8.1")
        XCTAssertFalse(parsedWeb.overlay)
        XCTAssertEqual(LeafLibraryClient.findPack(id: "geneva", in: catalog)?.id, "geneva")

        let customLink = try XCTUnwrap(URL(string: "interleaf://library?id=quotingpassages&mode=overlay"))
        let parsedCustom = try XCTUnwrap(LeafLibraryClient.extractIncomingLibraryRequest(from: customLink))
        XCTAssertEqual(parsedCustom.packId, "quotingpassages")
        XCTAssertTrue(parsedCustom.overlay)
        XCTAssertNil(LeafLibraryClient.extractIncomingLibraryRequest(from: URL(string: "https://interleaf.bible/?library=../bad")!))

        let geneva = catalog.packs[1]
        XCTAssertNil(qp.quality, "Older catalog payloads without quality decode cleanly as nil")
        XCTAssertEqual(geneva.quality, .minorArtifacts)
        XCTAssertEqual(geneva.quality?.label, "Minor artifacts")
        XCTAssertEqual(geneva.qualityNote, "Legacy SWORD digitization of 1599 notes.")
        XCTAssertTrue(CuratedLenses.packs.allSatisfy { $0.quality == .clean })
        XCTAssertEqual(geneva.orderedBookCodes, ["GEN", "ROM"], "Books must follow canonical Rust BibleCanon order")
        XCTAssertEqual(geneva.defaultBookCode(preferring: "ROM"), LeafLibraryPack.fullPackCode, "Sharded packs with a full .leaf must default to the complete full work")
        XCTAssertEqual(geneva.fullWorkLabel, "Full work (2 books)")
        let fullSel = try XCTUnwrap(geneva.resolveSelection(bookCode: LeafLibraryPack.fullPackCode))
        XCTAssertEqual(fullSel.filename, "geneva.leaf")
        XCTAssertEqual(fullSel.path, "helloao/geneva.leaf")
        XCTAssertTrue(fullSel.isFull)
        let genSel = try XCTUnwrap(geneva.resolveSelection(bookCode: "GEN"))
        XCTAssertEqual(genSel.filename, "geneva-gen.leaf")
        XCTAssertFalse(genSel.isFull)

        // Opening a library .leaf opens as a clean solo page view (personal notes off, never mutating study.leaf)
        let store = ReaderStore(corpus: BibleCorpus.shared)
        store.layers = []
        let personalSource = "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Personal reflection.\n"
        store.source = personalSource
        store.selectChapter("ROM.8")
        let leafText = "title \"Geneva — Romans\"\nv11n eng\nby source:geneva\n\n@ROM.8.1\n  note:\n    No condemnation.\n"
        store.openLibraryLeaf(filename: "geneva-rom.leaf", label: "Geneva 1599 — Romans", source: leafText)
        XCTAssertEqual(store.layers.count, 1)
        XCTAssertEqual(store.layers[0].name, "geneva-rom.leaf")
        XCTAssertTrue(store.layers[0].enabled)
        XCTAssertFalse(store.primaryEnabled, "Opening a library .leaf solo must turn off personal notes")
        XCTAssertFalse(store.isPrimaryEffectivelyEnabled)
        XCTAssertEqual(store.source, personalSource, "Opening a separate .leaf must never mutate study.leaf")
        let soloNotes = store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
            if case .note(let n) = a { return n } else { return nil }
        }
        XCTAssertEqual(soloNotes.count, 1)
        XCTAssertEqual(soloNotes[0].sourceFile, "geneva-rom.leaf", "Solo commentary notes must remain read-only via sourceFile")
        XCTAssertFalse(soloNotes.contains(where: { $0.text.contains("Personal reflection") }))
        XCTAssertFalse(store.isPrimarySolo)

        // Raw view for solo commentary shows ONLY that commentary's .leaf (never study.leaf)
        let soloRawChapter = store.composeActiveRawSlice(scopeKind: "chapter", scopeRef: "ROM.8")
        XCTAssertTrue(soloRawChapter.text.contains("No condemnation."))
        XCTAssertFalse(soloRawChapter.text.contains("Personal reflection."))
        let soloRawAll = store.composeActiveRawSlice(scopeKind: nil, scopeRef: nil)
        XCTAssertTrue(soloRawAll.text.contains("Geneva — Romans"))
        XCTAssertFalse(soloRawAll.text.contains("Personal reflection."))

        // Ephemeral joined overlay: toggle personal notes ON alongside Geneva
        store.togglePrimaryOverlay()
        XCTAssertTrue(store.primaryEnabled)
        XCTAssertTrue(store.isPrimaryEffectivelyEnabled)
        XCTAssertFalse(store.isPrimarySolo)
        let joinedNotes = store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
            if case .note(let n) = a { return n } else { return nil }
        }
        XCTAssertTrue(joinedNotes.contains(where: { $0.text.contains("Personal reflection") }))
        XCTAssertTrue(joinedNotes.contains(where: { $0.text.contains("No condemnation") }))

        // Raw view with multiple .leaf files toggled ON renders ONE merged .leaf file preserving blame
        let mergedRawChapter = store.composeActiveRawSlice(scopeKind: "chapter", scopeRef: "ROM.8")
        XCTAssertTrue(mergedRawChapter.text.contains("Personal reflection."))
        XCTAssertTrue(mergedRawChapter.text.contains("No condemnation."))
        XCTAssertTrue(mergedRawChapter.text.contains("source:geneva"))
        XCTAssertEqual(store.source, personalSource, "Composing merged Raw view must never mutate study.leaf")

        // Opening a book-specific commentary solo while reading Romans jumps to its first chapter
        let catenaText = "title \"Catena Aurea — Matthew\"\nv11n eng\nby source:catena\n\n@MAT.5.3\n  note:\n    Poor in spirit.\n"
        store.openLibraryLeaf(filename: "catena-mat.leaf", label: "Catena Aurea — Matthew", source: catenaText)
        XCTAssertFalse(store.primaryEnabled)
        XCTAssertEqual(store.currentChapter, "MAT.5")
        XCTAssertEqual(store.enabledLayers.map(\.name), ["catena-mat.leaf"])

        // Disabling the last active layer while personal notes are off restores solo study.leaf
        store.toggleLayer("layer:catena-mat.leaf")
        XCTAssertTrue(store.primaryEnabled)
        XCTAssertTrue(store.enabledLayers.isEmpty)

        // Re-opening same filename updates in place without duplicating
        store.openLibraryLeaf(filename: "geneva-rom.leaf", label: "Geneva 1599 — Romans", source: leafText)
        XCTAssertEqual(store.layers.count, 2)
        store.viewLeafSolo(id: ReaderStore.primaryLeafID)
        XCTAssertTrue(store.primaryEnabled)
        XCTAssertTrue(store.isPrimarySolo)

        // Deferred sheet handoff opens unified .spaces sheet on the .library tab cleanly
        store.openPanel = .controls
        store.pendingSheetAction = .openSpaces(tab: .library)
        store.openPanel = .none
        store.flushPendingSheetAction()
        XCTAssertEqual(store.openPanel, .spaces)
        XCTAssertEqual(store.spacesTab, .library)

        // Auto-grouping collapses sharded library works, bounds categories > 4 works, and preserves active space
        let sampleCatalog = LeafLibraryCatalog(
            version: 1,
            bucket: "interleaf-library",
            updatedAt: "2026-12-19T00:00:00Z",
            totals: LeafLibraryTotals(packs: 1, files: 3, notes: 100, xrefs: 0, chains: 0, rawBytes: 30000, brBytes: 10000, gzBytes: 12000),
            packs: [geneva]
        )
        let localStubSource = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n"
        let groupedInput: [OverlayLayer] = [
            OverlayLayer(id: "layer:geneva-rom.leaf", name: "geneva-rom.leaf", source: leafText, enabled: false),
            OverlayLayer(id: "layer:geneva-gen.leaf", name: "geneva-gen.leaf", source: leafText, enabled: false),
            OverlayLayer(id: "layer:geneva.leaf", name: "geneva.leaf", source: leafText, enabled: false),
            OverlayLayer(id: "layer:alpha.leaf", name: "alpha.leaf", source: localStubSource, enabled: false),
            OverlayLayer(id: "layer:beta.leaf", name: "beta.leaf", source: localStubSource, enabled: false),
            OverlayLayer(id: "layer:gamma.leaf", name: "gamma.leaf", source: localStubSource, enabled: false),
            OverlayLayer(id: "layer:delta.leaf", name: "delta.leaf", source: localStubSource, enabled: false),
            OverlayLayer(id: "layer:epsilon.leaf", name: "epsilon.leaf", source: localStubSource, enabled: true),
        ]
        let grouped = SpaceGrouping.group(layers: groupedInput, catalog: sampleCatalog)
        let studyGroup = try XCTUnwrap(grouped.first(where: { $0.id == .studyNotes }))
        XCTAssertEqual(studyGroup.works.count, 1)
        XCTAssertEqual(studyGroup.works[0].title, "Geneva 1599")
        XCTAssertEqual(studyGroup.works[0].entries.map(\.scopeLabel), ["Full work", "Genesis", "Romans"])

        let localGroup = try XCTUnwrap(grouped.first(where: { $0.id == .local }))
        XCTAssertEqual(localGroup.totalWorks, 5)
        XCTAssertEqual(localGroup.works.count, 4)
        XCTAssertEqual(localGroup.hiddenCount, 1)
        XCTAssertTrue(localGroup.works.contains(where: { $0.title == "Epsilon" && $0.hasActive }))

        let expandedLocal = try XCTUnwrap(SpaceGrouping.group(layers: groupedInput, catalog: sampleCatalog, expandedGroups: [.local]).first(where: { $0.id == .local }))
        XCTAssertEqual(expandedLocal.works.count, 5)
        XCTAssertEqual(expandedLocal.hiddenCount, 0)

        let searched = SpaceGrouping.group(layers: groupedInput, catalog: sampleCatalog, query: "romans")
        XCTAssertEqual(searched.count, 1)
        XCTAssertEqual(searched[0].works[0].entries.map(\.name), ["geneva-rom.leaf"])

        // Minimal Liquid Glass quick picker caps to 3 spaces, guarantees active space, and formats clean labels
        let quickCapped = SpaceGrouping.quickPickerSpaces(from: groupedInput)
        XCTAssertEqual(quickCapped.count, 3)
        XCTAssertEqual(quickCapped.first?.id, "layer:epsilon.leaf")
        XCTAssertEqual(SpaceGrouping.quickSpaceLabel(filename: "geneva-rom.leaf", catalog: sampleCatalog), "Geneva 1599 · Romans")
        XCTAssertEqual(SpaceGrouping.quickSpaceLabel(filename: "geneva.leaf", catalog: sampleCatalog), "Geneva 1599")
        XCTAssertEqual(SpaceGrouping.quickSpaceLabel(filename: "spurious.leaf", catalog: nil), "Spurious")

        // MRU ordering promotes switched space to index 0
        store.layers = groupedInput
        store.viewLeafSolo(id: "layer:gamma.leaf")
        XCTAssertEqual(store.layers.first?.id, "layer:gamma.leaf")
        XCTAssertTrue(store.layers.first?.enabled == true)
        store.layers = [
            OverlayLayer(id: "layer:geneva-rom.leaf", name: "geneva-rom.leaf", source: leafText, enabled: false),
            OverlayLayer(id: "layer:catena-mat.leaf", name: "catena-mat.leaf", source: catenaText, enabled: false),
        ]
        store.viewLeafSolo(id: ReaderStore.primaryLeafID)

        // Large-layer optimization: zero-copy firstChapterInSource & visibleChapters-scoped workspace
        XCTAssertEqual(LeafMutations.firstChapterInSource(source: catenaText, currentBook: "ROM"), "MAT.5")
        XCTAssertNil(LeafMutations.firstChapterInSource(source: catenaText, currentBook: "MAT"))

        let prose = String(repeating: "Calvin expounds the mercy of God in Christ with clarity and pastoral care. ", count: 14)
        var bigLines: [String] = [
            "title \"Calvin Stress Test\"",
            "v11n eng",
            "by source:calvin",
            "",
            "@GEN.1.1",
            "  note:",
            "    Genesis creation entry. \(prose)",
            "",
        ]
        for i in 1...420 {
            let v = ((i - 1) % 38) + 1
            bigLines.append("@ROM.8.\(v)")
            bigLines.append("  note:")
            bigLines.append("    Romans entry \(i): \(prose)")
            bigLines.append("")
        }
        bigLines.append("@REV.22.21")
        bigLines.append("  note:")
        bigLines.append("    Revelation benediction.")
        let bigSource = bigLines.joined(separator: "\n") + "\n"
        XCTAssertGreaterThan(bigSource.utf8.count, 400_000)

        let extracted = LeafMutations.extractChaptersForWorkspace(source: bigSource, chapters: ["GEN.1", "REV.22"])
        XCTAssertTrue(extracted.contains("@GEN.1.1"))
        XCTAssertTrue(extracted.contains("@REV.22.21"))
        XCTAssertFalse(extracted.contains("@ROM.8.1"))

        store.currentChapter = "ROM.8"
        store.visibleChapters = ["ROM.8"]
        store.openLibraryLeaf(filename: "calvin-stress.leaf", label: "Calvin Stress Test", source: bigSource)
        let romNotes = store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
            if case .note(let n) = a { return n } else { return nil }
        }
        XCTAssertEqual(romNotes.count, 420, "Large active layer must scope workspace indexing to visibleChapters")
        XCTAssertTrue(romNotes.allSatisfy { $0.ref.hasPrefix("ROM.8.") })

        // Navigating to Genesis dynamically re-slices the large layer to GEN.1
        store.visibleChapters = ["GEN.1"]
        let genNotes = store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
            if case .note(let n) = a { return n } else { return nil }
        }
        XCTAssertEqual(genNotes.count, 1)
        XCTAssertEqual(genNotes[0].ref, "GEN.1.1")

        // Clean human space display name & personal notes never get Send to targets
        XCTAssertEqual(ReaderStore.spaceDisplayName("john-calvin.leaf"), "John Calvin")
        XCTAssertEqual(ReaderStore.spaceDisplayName("spurious.leaf"), "Spurious")
        XCTAssertTrue(store.sendTargets(excludingSourceFile: nil).isEmpty, "Personal study.leaf notes must not sprout Send to buttons")
        XCTAssertTrue(store.sendTargets(excludingSourceFile: "study.leaf").isEmpty)

        // Send to study.leaf copies an external note with exact original author, source tag, and zero diagnostics
        let targets = store.sendTargets(excludingSourceFile: genNotes[0].sourceFile)
        XCTAssertTrue(targets.contains(where: { $0.id == ReaderStore.primaryLeafID && $0.name == "study.leaf" }))
        XCTAssertTrue(store.sendNote(genNotes[0], toTargetId: ReaderStore.primaryLeafID))
        XCTAssertTrue(store.source.contains("Genesis creation entry."))
        XCTAssertTrue(store.source.contains("by source:calvin"))
        XCTAssertTrue(store.source.contains("#calvin-stress"))
        XCTAssertTrue(InterleafFFI.parseDocument(store.source).diagnostics.isEmpty)
        // Duplicate send is idempotent
        XCTAssertFalse(store.sendNote(genNotes[0], toTargetId: ReaderStore.primaryLeafID))

        // Restore clean personal-solo state so persisted test layers never bleed into later tests
        for layer in store.layers {
            store.removeLayer(layer.id)
        }
        store.viewLeafSolo(id: ReaderStore.primaryLeafID)
        XCTAssertTrue(store.isPrimarySolo)
    }

    @MainActor
    func testCustomLeafSpacesCreationTogglingAndEditing() throws {
        let store = ReaderStore(corpus: BibleCorpus.shared)
        for layer in store.layers {
            store.removeLayer(layer.id)
        }
        let personalSource = "title \"Personal Study\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Personal reflection.\n"
        store.source = personalSource
        store.selectChapter("ROM.8")
        store.viewLeafSolo(id: ReaderStore.primaryLeafID)

        // Create unlimited user .leaf spaces (including duplicates, reserved names, punctuation, blank fallback)
        let sermon = store.createSpace(name: "Sermon Prep")
        XCTAssertEqual(sermon.name, "sermon-prep.leaf")
        XCTAssertTrue(sermon.isEditable)
        XCTAssertTrue(sermon.enabled)
        XCTAssertFalse(store.primaryEnabled)
        XCTAssertEqual(store.source, personalSource, "Creating a custom space must never mutate study.leaf")
        XCTAssertTrue(InterleafFFI.parseDocument(sermon.source).diagnostics.isEmpty)

        let sermon2 = store.createSpace(name: "Sermon Prep")
        let reserved = store.createSpace(name: "study")
        let pauls = store.createSpace(name: "Paul's Letters")
        let blank = store.createSpace(name: "")
        let genevaCustom = store.createSpace(name: "Geneva")
        XCTAssertEqual(sermon2.name, "sermon-prep-2.leaf")
        XCTAssertNotEqual(reserved.name, "study.leaf")
        XCTAssertEqual(Set(store.layers.map(\.name)).count, 6)
        XCTAssertTrue(store.layers.allSatisfy { $0.isEditable && InterleafFFI.parseDocument($0.source).diagnostics.isEmpty })
        XCTAssertEqual(SpaceGrouping.extractSpaceTitle(from: pauls.source), "Paul's Letters")

        // Custom space named "Geneva" groups under My Spaces (.custom) and is never misclassified as Open Library pack
        let genevaPack = LeafLibraryPack(
            id: "geneva",
            category: "study-notes",
            title: "Geneva Bible Notes (1599)",
            shortTitle: "Geneva 1599",
            author: "Geneva Reformers",
            by: "source:geneva",
            description: "Historic notes.",
            license: "Public Domain",
            licenseUrl: nil,
            upstreamUrl: "https://example.com",
            kind: "single",
            notes: 10,
            xrefs: 0,
            chains: 0,
            rawBytes: 1000,
            brBytes: 400,
            gzBytes: 500,
            path: "helloao/geneva.leaf",
            sha256: "abc",
            books: nil
        )
        let sampleCatalog = LeafLibraryCatalog(
            version: 1,
            bucket: "interleaf-library",
            updatedAt: "2026-12-20T00:00:00Z",
            totals: LeafLibraryTotals(packs: 1, files: 1, notes: 10, xrefs: 0, chains: 0, rawBytes: 1000, brBytes: 400, gzBytes: 500),
            packs: [genevaPack]
        )
        let grouped = SpaceGrouping.group(layers: store.layers, catalog: sampleCatalog)
        let mySpaces = try XCTUnwrap(grouped.first(where: { $0.id == .custom }))
        XCTAssertEqual(mySpaces.label, "My Spaces")
        XCTAssertEqual(mySpaces.totalWorks, 6)
        XCTAssertNil(grouped.first(where: { $0.id == .studyNotes }))
        XCTAssertEqual(
            SpaceGrouping.quickSpaceLabel(filename: genevaCustom.name, catalog: sampleCatalog, source: genevaCustom.source, editable: true),
            "Geneva"
        )

        // Focus Sermon Prep solo -> GUI highlights, notes, in-place note edits, and Raw edits write to sermon-prep.leaf!
        store.viewLeafSolo(id: sermon.id)
        XCTAssertFalse(store.primaryEnabled)
        XCTAssertTrue(store.isRawEditable, "Solo custom space must be editable in Raw mode")
        XCTAssertEqual(store.rawEditTargetId, sermon.id)

        store.openVerseSelection(anchor: "ROM.8.1")
        store.toggleMark(style: .gold)
        store.submitInlineComposer("Sermon outline point #sunday")
        store.clearSelection()

        let updatedSermon = try XCTUnwrap(store.layers.first(where: { $0.id == sermon.id }))
        XCTAssertEqual(store.source, personalSource, "Annotating inside a solo custom space must never mutate study.leaf")
        XCTAssertFalse(store.primaryEnabled)
        XCTAssertTrue(updatedSermon.source.contains("mark gold"))
        XCTAssertTrue(updatedSermon.source.contains("Sermon outline point"))
        XCTAssertTrue(updatedSermon.source.contains("#sunday"))

        // In-place note edit in custom space
        let sermonNote = try XCTUnwrap(store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
            if case .note(let n) = a, n.text.contains("Sermon outline point") { return n }
            return nil
        }.first)
        XCTAssertEqual(sermonNote.sourceFile, "sermon-prep.leaf")
        XCTAssertTrue(store.isEditableSourceFile(sermonNote.sourceFile))
        store.updateNote(startLine: sermonNote.line, endLine: sermonNote.endLine, text: "Updated sermon intro", sourceFile: sermonNote.sourceFile)
        XCTAssertTrue(try XCTUnwrap(store.layers.first(where: { $0.id == sermon.id })).source.contains("Updated sermon intro"))
        XCTAssertEqual(store.source, personalSource)

        // Raw editing on solo custom space updates custom space without touching study.leaf
        store.setActiveRawSource(store.activeRawSource + "\n@ROM.8.2\n  note:\n    Typed in Raw.\n")
        XCTAssertTrue(try XCTUnwrap(store.layers.first(where: { $0.id == sermon.id })).source.contains("Typed in Raw."))
        XCTAssertEqual(store.source, personalSource)

        // Toggle multiple spaces ON simultaneously (My notes + Sermon Prep + Paul's Letters)
        store.toggleLayer(pauls.id)
        store.togglePrimaryOverlay()
        XCTAssertTrue(store.primaryEnabled)
        XCTAssertEqual(store.enabledLayers.count, 2)
        XCTAssertFalse(store.isRawEditable, "Multi-space overlay must stay read-only in Raw")
        XCTAssertEqual(store.enabledEditableSpaces.count, 3)

        // Selecting activeWriteSpaceId directs new notes to Paul's Letters while multiple editable spaces are ON
        store.activeWriteSpaceId = pauls.id
        store.openVerseSelection(anchor: "ROM.8.1")
        store.submitInlineComposer("Paul's Letters note")
        store.clearSelection()
        XCTAssertTrue(try XCTUnwrap(store.layers.first(where: { $0.id == pauls.id })).source.contains("Paul's Letters note"))
        XCTAssertEqual(store.source, personalSource)

        // Toggle My notes OFF, then Paul's Letters OFF, then Sermon Prep OFF while Spaces sheet is open -> sheet stays open
        store.openPanel = .spaces
        store.togglePrimaryOverlay()
        XCTAssertFalse(store.primaryEnabled)
        XCTAssertEqual(store.openPanel, .spaces, "Toggling My notes keeps Spaces sheet open")
        store.toggleLayer(pauls.id)
        XCTAssertEqual(store.enabledLayers.map(\.id), [sermon.id])
        XCTAssertEqual(store.openPanel, .spaces, "Toggling a custom space keeps Spaces sheet open")
        store.toggleLayer(sermon.id)
        XCTAssertTrue(store.primaryEnabled)
        XCTAssertTrue(store.enabledLayers.isEmpty)
        XCTAssertEqual(store.openPanel, .spaces, "Toggling the last custom space keeps Spaces sheet open")
        store.openPanel = .none

        // Deletion summary reports exact artifact/annotation counts for manually created spaces (populated + empty)
        let sermonDeleteSummary = try XCTUnwrap(store.spaceDeletionSummary(for: sermon.id))
        XCTAssertEqual(sermonDeleteSummary.title, "Sermon Prep")
        XCTAssertEqual(sermonDeleteSummary.total, 3)
        XCTAssertEqual(sermonDeleteSummary.marks, 1)
        XCTAssertEqual(sermonDeleteSummary.notes, 2)
        XCTAssertEqual(sermonDeleteSummary.message, "3 annotations (1 mark, 2 notes) will be permanently deleted.")

        let emptyDeleteSummary = try XCTUnwrap(store.spaceDeletionSummary(for: sermon2.id))
        XCTAssertEqual(emptyDeleteSummary.total, 0)
        XCTAssertEqual(emptyDeleteSummary.breakdown, "0 annotations")
        XCTAssertEqual(emptyDeleteSummary.message, "This space has 0 annotations and cannot be undone.")

        // Space Rename CRUD: update title + .leaf filename via Rust core, preserve annotations & activeWriteSpaceId
        store.viewLeafSolo(id: sermon.id)
        XCTAssertEqual(store.activeWriteSpaceId, sermon.id)
        let renamed = try XCTUnwrap(store.renameSpace(id: sermon.id, title: "Fall Romans Series"))
        XCTAssertEqual(renamed.name, "fall-romans-series.leaf")
        XCTAssertEqual(renamed.id, "layer:fall-romans-series.leaf")
        XCTAssertEqual(store.activeWriteSpaceId, renamed.id)
        let renamedDoc = InterleafFFI.parseDocument(renamed.source)
        XCTAssertEqual(renamedDoc.header.title, "Fall Romans Series")
        XCTAssertTrue(renamedDoc.diagnostics.isEmpty)
        XCTAssertEqual(renamedDoc.artifacts.count, 3, "Renaming must preserve all annotations")

        let customNamed = try XCTUnwrap(store.renameSpace(id: renamed.id, title: "Fall Romans Series", filename: "romans_ch8"))
        XCTAssertEqual(customNamed.name, "romans_ch8.leaf")
        XCTAssertEqual(InterleafFFI.parseDocument(customNamed.source).header.title, "Fall Romans Series")
        XCTAssertEqual(store.activeWriteSpaceId, customNamed.id)

        // Deferred Omnibox handoff to New Space opens Spaces sheet with pendingCreateSpace = true
        store.pendingSheetAction = .openNewSpace
        store.flushPendingSheetAction()
        XCTAssertEqual(store.openPanel, .spaces)
        XCTAssertEqual(store.spacesTab, .spaces)
        XCTAssertTrue(store.pendingCreateSpace)
        store.pendingCreateSpace = false
        store.openPanel = .none

        // Clean up persisted test spaces
        for layer in store.layers {
            store.removeLayer(layer.id)
        }
        store.viewLeafSolo(id: ReaderStore.primaryLeafID)
        XCTAssertTrue(store.isPrimarySolo)
    }

    @MainActor
    func testHasQuestionPredicateViaFFI() {
        let source = """
        title "Study Prep"
        v11n eng
        by human:dylan

        @ROM.8.1
          note: #romans-study
            - Forensic verdict right after ch. 7.
            - Why does Paul shift from "I" to the Spirit here?
          note: #background
            Written from Corinth (~57 AD (?)) — see https://interleaf.bible/?ref=ROM.8.1.

        @ROM.8.15
          note: #romans-study
            What keeps us praying like slaves instead of heirs?
        """
        let files = [(name: "study.leaf", source: source)]
        XCTAssertEqual(InterleafFFI.liftQuery("has question"), "notes where has question")
        XCTAssertEqual(InterleafFFI.liftQuery("ref in ROM.8 and has question"), "notes where ref in ROM.8 and has question")
        XCTAssertEqual(ReaderStore.resolveSaveableQuery("has question"), "notes where has question")

        let qNotes = InterleafFFI.evaluateQuery("notes where has question", files: files)
        XCTAssertTrue(qNotes.ok)
        XCTAssertEqual(qNotes.items.map(\.ref), ["ROM.8.1", "ROM.8.15"])

        let nonQ = InterleafFFI.evaluateQuery("notes where ref in ROM.8 and has no question", files: files)
        XCTAssertTrue(nonQ.ok)
        XCTAssertEqual(nonQ.items.count, 1)
        XCTAssertTrue(nonQ.items[0].snippet.contains("57 AD"))

        let chaps = InterleafFFI.evaluateQuery("chapters where ref in ROM and has question", files: files)
        XCTAssertTrue(chaps.ok)
        XCTAssertEqual(chaps.items.map(\.ref), ["ROM.8"])
    }

    func testNoteEmphasisInRawAndRenderedViews() {
        let cases = [
            "Plain prose with no asterisks.",
            "Check *katakrima* and **no condemnation** and ***Abba, Father!*** here.",
            "**Bold with *nested italic* inside** and **bold *tail***.",
            "See **[[ROM.8.1]]** and *@GAL.4.6* today.",
            "Math 2 * 3 * 4 and 5*x*2 and * bullet and *unclosed stay plain.",
            "URL https://example.com/a*b*c stays plain.",
        ]
        for s in cases {
            XCTAssertEqual(LeafHighlighter.splitNoteEmphasis(s).map(\.text).joined(), s)
            XCTAssertEqual(LeafHighlighter.tokenizeNoteBodyLine(s).map(\.text).joined(), s)
        }

        // Raw mode keeps `*` delimiters visible as .mdMarker while styling bold/italic/refs
        let rawLine = "    - **Key:** *katakrima* (***verdict***) in **[[ROM.8.1]]**"
        let toks = LeafHighlighter.tokenizeNoteBodyLine(rawLine)
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdMarker, text: "**")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdBold, text: "Key:")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdMarker, text: "*")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdItalic, text: "katakrima")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdMarker, text: "***")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .mdBoldItalic, text: "verdict")))
        XCTAssertTrue(toks.contains(HighlightToken(kind: .ref, text: "ROM.8.1")))

        // Math, asterisk bullets, and URLs with `*` stay plain
        let safeToks = LeafHighlighter.tokenizeNoteBodyLine("  2 * 3 * 4 and 5*x*2 and * bullet and https://example.com/a*b*c")
        XCTAssertTrue(safeToks.allSatisfy { $0.kind == .plain })

        // Raw NSAttributedString applies bold font + obliqueness to italic while preserving raw text 1:1
        let rawSource = "title \"Study\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    **Bold** and *italic*\n"
        let highlighted = LeafHighlighter.highlightSource(rawSource, palette: .paper)
        XCTAssertEqual(highlighted.string, rawSource)
        let nsRaw = rawSource as NSString
        let italicIdx = nsRaw.range(of: "italic").location
        let obliq = highlighted.attribute(.obliqueness, at: italicIdx, effectiveRange: nil) as? NSNumber
        XCTAssertGreaterThan(obliq?.doubleValue ?? 0, 0.1)

        // Rendered attributedNoteLine omits `*` markers and keeps [[REF]] links inside emphasis
        let renderedSerif = LeafHighlighter.attributedNoteLine("**Key:** *katakrima* in **[[ROM.8.1]]**", palette: .paper, fontStyle: .serif, fontSize: 15)
        let renderedStr = String(renderedSerif.characters)
        XCTAssertEqual(renderedStr, "Key: katakrima in Romans 8:1")
        XCTAssertFalse(renderedStr.contains("*"))
        let renderedUI = LeafHighlighter.attributedNoteLine("**Key:** *katakrima*", palette: .paper, fontStyle: .ui, fontSize: 13.5)
        XCTAssertEqual(String(renderedUI.characters), "Key: katakrima")
    }

    @MainActor
    func testSub100msInteractionMotionAndMainThreadBudgets() {
        // 1. All animated interaction budgets stay <= 80ms (+ <= 16.7ms 60Hz frame headroom <= 100ms)
        XCTAssertLessThanOrEqual(InterleafMotion.snapDuration, 0.085)
        XCTAssertLessThanOrEqual(InterleafMotion.pressDuration, 0.065)

        // 2. O(1) corpus sync fast-path when corpusRevision is unchanged
        let corpus = BibleCorpus.shared
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        let syncStart = CFAbsoluteTimeGetCurrent()
        for _ in 0..<50 {
            InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        }
        let syncAvgMs = ((CFAbsoluteTimeGetCurrent() - syncStart) / 50.0) * 1000.0
        XCTAssertLessThan(syncAvgMs, 1.0, "Repeat ensureCorpusSynced with revision should be O(1) (<1ms), got \(syncAvgMs)ms")

        // 2b. Pre-indexed Strong's search ranks whole-word gloss (`G5485` grace) ahead of substring (`disgrace`) in < 5ms
        let strongsWarm = corpus.searchStrongsLexicon("grace", limit: 4)
        if !strongsWarm.isEmpty {
            let sStart = CFAbsoluteTimeGetCurrent()
            let hits = corpus.searchStrongsLexicon("grace", limit: 4)
            let strongsMs = (CFAbsoluteTimeGetCurrent() - sStart) * 1000.0
            XCTAssertLessThan(strongsMs, 10.0, "Pre-indexed Strong's lookup must stay <10ms, got \(strongsMs)ms")
            if corpus.strongs("G5485") != nil {
                XCTAssertEqual(hits.first?.code, "G5485", "Whole-word 'grace' must rank G5485 (charis) #1 ahead of 'disgrace'")
            }
        }

        // 3. Deferred Reader derivation while typing in Raw keeps per-keystroke cost well under 100ms
        let store = ReaderStore()
        store.accountGrant = nil
        store.isAccountWorkspace = false
        var baseLines = ["title \"Perf\"", "v11n eng", "by human:dylan", ""]
        for v in 1...25 {
            baseLines.append("@ROM.8.\(v)")
            baseLines.append("  mark gold #grace [date 2026-12-01]")
            baseLines.append("  note \"Verse \(v) reflection\" #study [date 2026-12-01]")
        }
        baseLines.append("@GEN.1")
        baseLines.append("  read 2026-12-19")
        let initial = baseLines.joined(separator: "\n") + "\n"
        store.viewMode = .reader
        store.source = initial
        XCTAssertTrue(store.readBooks.contains("GEN"), "readBooks should be precomputed in O(1)")

        store.viewMode = .raw
        let editStart = CFAbsoluteTimeGetCurrent()
        for i in 0..<20 {
            store.source = initial + "@JHN.3.16\n  note \"Typing char \(i)\"\n"
        }
        let avgKeystrokeMs = ((CFAbsoluteTimeGetCurrent() - editStart) / 20.0) * 1000.0
        XCTAssertLessThan(avgKeystrokeMs, 40.0, "Raw typing keystroke must stay well below 100ms, got \(avgKeystrokeMs)ms")

        // Switching back to Reader flushes deferred Reader workspace indices cleanly
        store.viewMode = .reader
        XCTAssertFalse(store.notesByVerse["JHN.3.16"]?.isEmpty ?? true, "Returning to Reader must hydrate deferred notes")
        store.flushPendingPersistence()

        // 4. Trial FastSheetHost native UISheetPresentationController present -> direct swap -> dismiss on real UIWindow
        let rootView = RootReaderView(store: store)
        let host = UIHostingController(rootView: rootView)
        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        }
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        defer {
            store.openPanel = .none
            RunLoop.main.run(until: Date().addingTimeInterval(0.12))
            window.isHidden = true
            window.rootViewController = nil
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))

        store.openPanel = .chapter
        RunLoop.main.run(until: Date().addingTimeInterval(0.08))
        let firstSheet = host.presentedViewController
        XCTAssertNotNil(firstSheet, "FastSheetHost must present native sheet VC immediately")

        // Direct sheet-to-sheet in-place swap (Chapter -> Omnibox) with zero VC teardown & <=80ms detent morph
        store.openPanel = .omnibox
        let swapDeadline = Date().addingTimeInterval(1.50)
        while host.presentedViewController?.sheetPresentationController?.selectedDetentIdentifier != .large && Date() < swapDeadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        let secondSheet = host.presentedViewController
        XCTAssertNotNil(secondSheet, "Direct sheet swap Chapter -> Omnibox must keep sheet presented")
        XCTAssertTrue(secondSheet === firstSheet, "In-place sheet swap must reuse existing sheet VC without teardown delay")
        XCTAssertEqual(
            secondSheet?.sheetPresentationController?.selectedDetentIdentifier,
            .large,
            "In-place swap Chapter -> Omnibox must morph detent to .large"
        )

        // 5. Fast Omnibox jumpToRef (chapter + single-verse selection) stays well under 20ms on main thread
        let jumpStart = CFAbsoluteTimeGetCurrent()
        store.jumpToRef("GEN.1")
        let chapJumpMs = (CFAbsoluteTimeGetCurrent() - jumpStart) * 1000.0
        XCTAssertLessThan(chapJumpMs, 25.0, "Chapter jumpToRef must stay <25ms, got \(chapJumpMs)ms")
        XCTAssertEqual(store.currentChapter, "GEN.1")

        let verseJumpStart = CFAbsoluteTimeGetCurrent()
        store.jumpToRef("ROM.8.28")
        let verseJumpMs = (CFAbsoluteTimeGetCurrent() - verseJumpStart) * 1000.0
        XCTAssertLessThan(verseJumpMs, 25.0, "Verse jumpToRef must stay <25ms, got \(verseJumpMs)ms")
        XCTAssertEqual(store.selection?.canonical, "ROM.8.28")
        XCTAssertEqual(store.selection?.verses, ["ROM.8.28"])

        // Programmatic fast dismiss (0ms hide + animated:false dismiss)
        store.selection = nil
        store.openPanel = .none
        let dismissDeadline = Date().addingTimeInterval(1.50)
        while host.presentedViewController != nil && Date() < dismissDeadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        XCTAssertNil(host.presentedViewController, "FastSheetHost must dismiss cleanly")
    }

    @MainActor
    func testMacAndIPadSheetLayoutAndKeyboardNavigation() {
        // 1. Standard iPhones (portrait & landscape) and folded iPhone Duo stay compact; unfolded iPhone Duo (regular x regular) uses desktop sheets
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .compact, verticalSizeClass: .regular, idiom: .phone, isMac: false))
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .regular, verticalSizeClass: .compact, idiom: .phone, isMac: false))
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .regular, idiom: .phone, isMac: false))
        XCTAssertTrue(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .regular, verticalSizeClass: .regular, idiom: .phone, isMac: false))
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(uiHorizontalSizeClass: .compact, uiVerticalSizeClass: .regular, idiom: .phone, isMac: false))
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(uiHorizontalSizeClass: .regular, uiVerticalSizeClass: .compact, idiom: .phone, isMac: false))
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(uiHorizontalSizeClass: .regular, idiom: .phone, isMac: false))
        XCTAssertTrue(InterleafPlatform.isDesktopSheet(uiHorizontalSizeClass: .regular, uiVerticalSizeClass: .regular, idiom: .phone, isMac: false))

        // iPad Slide Over (compact) stays compact bottom sheet; regular iPad & Mac use desktop form sheets
        XCTAssertFalse(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .compact, idiom: .pad, isMac: false))
        XCTAssertTrue(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .regular, idiom: .pad, isMac: false))
        XCTAssertTrue(InterleafPlatform.isDesktopSheet(uiHorizontalSizeClass: .regular, idiom: .pad, isMac: false))
        XCTAssertTrue(InterleafPlatform.isDesktopSheet(horizontalSizeClass: .compact, idiom: .pad, isMac: true))

        // 2. FastSheetLayoutSpec keeps every sheet compact on iPhone and sized cleanly on Mac / regular iPad
        let sampleSel = PassageSelection(anchor: "ROM.8.1", focus: "ROM.8.1", canonical: "ROM.8.1", verses: ["ROM.8.1"], isChapterOrBook: false)
        let sampleEngrave = EngraveRequest(initialMode: .chapter, chapterKey: "ROM.8", noteId: nil, passageStartVerse: nil, passageEndVerse: nil)
        let allKinds: [RootSheetKind] = [
            .chapter, .display, .passage(sampleSel), .controls, .omnibox, .docs, .spaces, .engraver(sampleEngrave),
        ]
        for kind in allKinds {
            XCTAssertEqual(
                FastSheetLayoutSpec.resolve(kind: kind, isDesktop: false, chapterBookChapters: nil, compareOpen: false),
                .compactBottomSheet,
                "iPhone / compact width must always keep native bottom sheet detents"
            )
            if case .desktopFormSheet(let size) = FastSheetLayoutSpec.resolve(
                kind: kind,
                isDesktop: true,
                chapterBookChapters: nil,
                compareOpen: false
            ) {
                XCTAssertGreaterThanOrEqual(size.width, 440)
                XCTAssertGreaterThanOrEqual(size.height, 460)
            } else {
                XCTFail("Desktop mode must resolve to .desktopFormSheet for \(kind)")
            }
        }
        // Short book chapter picker (Haggai = 2 chapters) sizes tighter than full book list on Mac/iPad
        if case .desktopFormSheet(let hagSize) = FastSheetLayoutSpec.resolve(
            kind: .chapter, isDesktop: true, chapterBookChapters: 2, compareOpen: false
        ), case .desktopFormSheet(let booksSize) = FastSheetLayoutSpec.resolve(
            kind: .chapter, isDesktop: true, chapterBookChapters: nil, compareOpen: false
        ) {
            XCTAssertLessThan(hagSize.height, booksSize.height)
            XCTAssertGreaterThanOrEqual(hagSize.height, 320)
        } else {
            XCTFail("Expected desktopFormSheet sizes for chapter picker")
        }
        // Passage Compare mode gets extra vertical height over single-passage study
        if case .desktopFormSheet(let studySize) = FastSheetLayoutSpec.resolve(
            kind: .passage(sampleSel), isDesktop: true, chapterBookChapters: nil, compareOpen: false
        ), case .desktopFormSheet(let compareSize) = FastSheetLayoutSpec.resolve(
            kind: .passage(sampleSel), isDesktop: true, chapterBookChapters: nil, compareOpen: true
        ) {
            XCTAssertGreaterThan(compareSize.height, studySize.height)
        } else {
            XCTFail("Expected desktopFormSheet sizes for passage sheet")
        }

        // 3. Omnibox ↑/↓ keyboard navigation wraps cleanly and never crashes on empty lists
        XCTAssertEqual(OmniboxKeyboardNavigator.nextIndex(current: 0, delta: 1, count: 0), 0)
        XCTAssertEqual(OmniboxKeyboardNavigator.nextIndex(current: 0, delta: 1, count: 4), 1)
        XCTAssertEqual(OmniboxKeyboardNavigator.nextIndex(current: 3, delta: 1, count: 4), 0)
        XCTAssertEqual(OmniboxKeyboardNavigator.nextIndex(current: 0, delta: -1, count: 4), 3)
        XCTAssertEqual(OmniboxKeyboardNavigator.nextIndex(current: 99, delta: -1, count: 4), 2)

        // 4. InterleafCommandHub + Escape hierarchy + Reader <-> Raw back-history stability
        let store = ReaderStore(corpus: BibleCorpus.shared)
        store.selectChapter("ROM.8")
        let rootView = RootReaderView(store: store)
        let host = UIHostingController(rootView: rootView)
        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        }
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        defer {
            store.clearSelection()
            store.openPanel = .none
            RunLoop.main.run(until: Date().addingTimeInterval(0.12))
            window.isHidden = true
            window.rootViewController = nil
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.12))

        let hub = InterleafCommandHub.shared
        XCTAssertTrue(hub.store === store)

        // ⌘K toggles Omnibox open and Esc pops Filter before closing Omnibox
        hub.onToggleOmnibox?()
        XCTAssertEqual(store.openPanel, .omnibox)
        store.filterPickerOpen = true
        XCTAssertEqual(hub.onHandleEscape?(), true)
        XCTAssertFalse(store.filterPickerOpen)
        XCTAssertEqual(store.openPanel, .omnibox)
        XCTAssertEqual(hub.onHandleEscape?(), true)
        XCTAssertEqual(store.openPanel, .none)

        // Passage Compare -> Esc returns to Passage Study -> Esc dismisses Passage Sheet
        store.openVerseSelection(anchor: "ROM.8.1")
        store.xrefCompare = XrefCompareTarget(anchorRef: "ROM.8.1", targetRef: "ISA.53.5")
        XCTAssertEqual(hub.onHandleEscape?(), true)
        XCTAssertNil(store.xrefCompare)
        XCTAssertNotNil(store.selection)
        XCTAssertEqual(hub.onHandleEscape?(), true)
        XCTAssertNil(store.selection)

        // Jump records history and toggling Reader <-> Raw preserves canNavigateBack (no dock jump)
        store.jumpToRef("GEN.1.1", recordHistory: true)
        XCTAssertTrue(store.canNavigateBack)
        hub.onToggleRaw?(false)
        XCTAssertEqual(store.viewMode, .raw)
        XCTAssertTrue(store.canNavigateBack)
        hub.onToggleRaw?(false)
        XCTAssertEqual(store.viewMode, .reader)
        XCTAssertTrue(store.canNavigateBack)

        // Esc clears Arrival Spotlight cleanly
        store.activateArrivalSpotlight(for: "GEN.1.1")
        XCTAssertFalse(store.arrivalSpotlightVerses.isEmpty)
        XCTAssertEqual(hub.onHandleEscape?(), true)
        XCTAssertTrue(store.arrivalSpotlightVerses.isEmpty)
    }

    @MainActor
    func testProposalTriageFlow() {
        let seed = """
by human:dylan

@ROM.8.1
  mark blue "no condemnation" [by ai:claude-sonnet-4]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification [by ai:claude-sonnet-4]
    Forensic acquittal in Christ.

chain "Gospel Spine" [rel fulfills, by ai:gemini-4-neon]
  GEN.3.15 -> ISA.53.5 -> ROM.8.3
"""
        let store = ReaderStore()
        store.authorId = "dylan"
        store.source = seed

        let collected = store.primaryProposals
        XCTAssertEqual(collected.count, 4, "Collects mark, xref, note, and chain once without synthetic chain xrefs")

        store.openProposalTriage()
        XCTAssertEqual(store.openPanel, .triage)
        XCTAssertEqual(store.triageVerifiedCount, 0)
        XCTAssertEqual(store.triageDismissedCount, 0)

        // Skip -> Prev restores original front item
        let firstKey = store.activeTriageProposal?.key
        store.triageSkipCurrent()
        XCTAssertNotEqual(store.activeTriageProposal?.key, firstKey)
        XCTAssertTrue(store.canTriageGoBack)
        store.triagePrevSkipped()
        XCTAssertEqual(store.activeTriageProposal?.key, firstKey)

        // Verify preserves original by ai:* and stamps verified human:dylan
        store.triageVerifyCurrent()
        XCTAssertEqual(store.triageVerifiedCount, 1)
        XCTAssertEqual(store.primaryProposals.count, 3)
        XCTAssertTrue(store.source.contains("by ai:claude-sonnet-4, verified human:dylan"))

        // Dismiss removes lines and records undo snapshot
        store.triageDismissCurrent()
        XCTAssertEqual(store.triageDismissedCount, 1)
        XCTAssertEqual(store.primaryProposals.count, 2)
        XCTAssertFalse(store.source.contains("ISA.53.5 [rel fulfills"))

        // Undo restores dismissed proposal
        store.triageUndo()
        XCTAssertEqual(store.triageDismissedCount, 0)
        XCTAssertEqual(store.primaryProposals.count, 3)
        XCTAssertTrue(store.source.contains("ISA.53.5 [rel fulfills"))

        // Open passage closes triage and queues jump
        store.triageOpenCurrentPassage()
        XCTAssertEqual(store.openPanel, .none)
        XCTAssertEqual(store.pendingJumpAfterTriage, "ROM.8.1")
        store.flushPendingTriageJump()
        XCTAssertNil(store.pendingJumpAfterTriage)
        XCTAssertEqual(store.currentChapter, "ROM.8")
    }

    @MainActor
    func testScopedFormatAndConvertOnlyApplyToActiveView() {
        let store = ReaderStore()
        store.accountGrant = nil
        store.isAccountWorkspace = false
        store.layers = []
        store.viewMode = .raw
        store.orderMode = .canonical

        let seed = """
title "Scoped Study"
v11n eng
by human:dylan
date 2026-12-18

@GEN.1.1
  mark   gold   #z #a
  :::
  Untouched Genesis draft
  :::

@HAG.1.14
  mark gold [by human:dylan, date 2026-12-18]
@HAG.1.1
  mark   blue   #b #a

@ROM.8.1
  mark gold
"""
        store.source = seed

        // 1. Clean chapter (ROM.8) reports neither dirty format nor convertible drafts
        store.rawScope = .chapter
        store.currentChapter = "ROM.8"
        let romSlice = LeafMutations.extractScopedScriptSlice(
            source: store.source,
            scopeKind: "chapter",
            scopeRef: "ROM.8",
            translation: .bsb
        ).text
        XCTAssertFalse(ReaderStore.hasConvertDrafts(in: romSlice))
        XCTAssertFalse(LeafMutations.formatScopedScript(fullSource: store.source, sliceText: romSlice, mode: .canonical).changed)
        XCTAssertFalse(store.formatSource(), "Formatting clean chapter must be a no-op and leave GEN.1.1 untouched")
        XCTAssertEqual(store.source, seed)

        // 2. Messy chapter (HAG.1) formats & orders ONLY HAG.1 while leaving GEN.1.1 untouched byte-for-byte
        store.currentChapter = "HAG.1"
        let hagSlice = LeafMutations.extractScopedScriptSlice(
            source: store.source,
            scopeKind: "chapter",
            scopeRef: "HAG.1",
            translation: .bsb
        ).text
        XCTAssertTrue(LeafMutations.formatScopedScript(fullSource: store.source, sliceText: hagSlice, mode: .canonical).changed)
        XCTAssertTrue(store.formatSource())
        XCTAssertTrue(
            store.source.contains("@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::"),
            "Scoped Format in HAG.1 must leave GEN.1.1 untouched: \(store.source)"
        )
        XCTAssertTrue(
            store.source.contains("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold"),
            "Scoped Format in HAG.1 must format & canonically sort HAG.1: \(store.source)"
        )
        XCTAssertFalse(store.formatSource(), "Second scoped Format in HAG.1 must be idempotent")

        // 3. Scoped Convert in HAG.1 converts ONLY HAG.1's draft (preserving GEN.1.1's draft byte-for-byte)
        store.source = """
by human:dylan

@GEN.1.1
  :::
  Untouched Genesis draft
  :::

@HAG.1.14
  mark gold
  :::
  Sermon takeaway on stirred spirits
  :::
"""
        store.rawScope = .chapter
        store.currentChapter = "HAG.1"
        let hagDraftSlice = LeafMutations.extractScopedScriptSlice(
            source: store.source,
            scopeKind: "chapter",
            scopeRef: "HAG.1",
            translation: .bsb
        ).text
        XCTAssertTrue(ReaderStore.hasConvertDrafts(in: hagDraftSlice))

        store.prepareConvertDraftBlocks()
        XCTAssertNotNil(store.pendingConvert)
        XCTAssertNotNil(store.pendingConvert?.scopedTarget)
        XCTAssertTrue(store.pendingConvert?.preview.contains("Sermon takeaway on stirred spirits") == true)
        XCTAssertFalse(store.pendingConvert?.preview.contains("Untouched Genesis draft") == true)

        store.updatePendingConvertHint("#sermon")
        XCTAssertTrue(store.pendingConvert?.preview.contains("#sermon") == true)
        XCTAssertFalse(store.pendingConvert?.preview.contains("Untouched Genesis draft") == true)

        XCTAssertTrue(store.applyPendingConvert())
        XCTAssertTrue(
            store.source.contains("@GEN.1.1\n  :::\n  Untouched Genesis draft\n  :::"),
            "Scoped Convert in HAG.1 must leave GEN.1.1 draft untouched: \(store.source)"
        )
        XCTAssertTrue(
            store.source.contains("@HAG.1.14\n  mark gold\n  note: #sermon [via tool:convert"),
            "Scoped Convert in HAG.1 must convert HAG.1.14 draft in place: \(store.source)"
        )

        // 4. Switching to All scope converts remaining GEN.1.1 draft across full file
        store.rawScope = .all
        store.prepareConvertDraftBlocks()
        XCTAssertNil(store.pendingConvert?.scopedTarget)
        XCTAssertTrue(store.pendingConvert?.preview.contains("Untouched Genesis draft") == true)
        XCTAssertTrue(store.applyPendingConvert())
        XCTAssertFalse(store.source.contains(":::"), "All-scope Convert should convert remaining Genesis draft")
    }

    @MainActor
    func testOfflineVisionOCRLayoutDateAndRecognition() async throws {
        // 1. Layout reconstruction: Vision bottom-left coords -> reading order, corner date lifted, wrapped bullets joined
        let cal = Calendar(identifier: .gregorian)
        let refDate = cal.date(from: DateComponents(year: 2026, month: 12, day: 21))!
        let boxes: [VisionOcrBox] = [
            VisionOcrBox(text: "Highview - Luke 24", boundingBox: CGRect(x: 0.048, y: 0.897, width: 0.40, height: 0.04), confidence: 1.0),
            VisionOcrBox(text: "12/20/2026", boundingBox: CGRect(x: 0.746, y: 0.909, width: 0.22, height: 0.035), confidence: 1.0),
            VisionOcrBox(text: "-Peter's shame → Faith at the tomb", boundingBox: CGRect(x: 0.006, y: 0.820, width: 0.72, height: 0.035), confidence: 1.0),
            VisionOcrBox(text: "Remember", boundingBox: CGRect(x: 0.043, y: 0.734, width: 0.18, height: 0.035), confidence: 1.0),
            VisionOcrBox(text: "Understand Experience", boundingBox: CGRect(x: 0.331, y: 0.743, width: 0.46, height: 0.035), confidence: 1.0),
            VisionOcrBox(text: "-The Lord is the initiator and stirrer of hearts.", boundingBox: CGRect(x: 0.006, y: 0.541, width: 0.88, height: 0.035), confidence: 1.0),
            VisionOcrBox(text: "All understanding is a gift from God", boundingBox: CGRect(x: 0.051, y: 0.485, width: 0.70, height: 0.035), confidence: 1.0),
        ]

        let layout = OfflineVisionOCR.reconstructLayout(boxes: boxes, referenceDate: refDate)
        XCTAssertEqual(layout.detectedDateISO, "2026-12-20")
        XCTAssertEqual(layout.lines.first, "Highview - Luke 24")
        XCTAssertTrue(layout.lines.contains("12/20/2026"))
        XCTAssertFalse(layout.text.contains("12/20/2026"), "Bare corner date line should be lifted out of convert draft body")
        XCTAssertTrue(layout.text.contains("- Peter's shame → Faith at the tomb"))
        XCTAssertTrue(layout.text.contains("Remember Understand Experience"))
        XCTAssertTrue(layout.text.contains("- The Lord is the initiator and stirrer of hearts. All understanding is a gift from God"))

        // 2. Date extraction guards (formats, invalid leap year, prose rejection)
        XCTAssertEqual(OfflineVisionOCR.extractNoteDateISO(from: ["Oct 19, 2026 - Morning study"], referenceDate: refDate), "2026-10-19")
        XCTAssertEqual(OfflineVisionOCR.extractNoteDateISO(from: ["2026-12-20"], referenceDate: refDate), "2026-12-20")
        XCTAssertEqual(OfflineVisionOCR.extractNoteDateISO(from: ["20 Dec 2026"], referenceDate: refDate), "2026-12-20")
        XCTAssertNil(OfflineVisionOCR.extractNoteDateISO(from: ["2026-02-29"], referenceDate: refDate))
        XCTAssertNil(
            OfflineVisionOCR.extractNoteDateISO(
                from: ["Romans 1:17", "In Oct 31, 1999 we remembered justification by faith alone in Christ Jesus."],
                referenceDate: refDate
            )
        )

        // 3. End-to-end Apple Vision recognition on a rendered CoreGraphics image (100% offline on Simulator)
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 900, height: 320))
        let img = renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 900, height: 320))
            let titleAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.boldSystemFont(ofSize: 34),
                .foregroundColor: UIColor.black,
            ]
            let bodyAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 30),
                .foregroundColor: UIColor.black,
            ]
            ("Romans 8:1" as NSString).draw(at: CGPoint(x: 40, y: 36), withAttributes: titleAttrs)
            ("12/20/2026" as NSString).draw(at: CGPoint(x: 660, y: 38), withAttributes: titleAttrs)
            ("No condemnation in Christ Jesus." as NSString).draw(at: CGPoint(x: 40, y: 140), withAttributes: bodyAttrs)
        }
        let pngData = try XCTUnwrap(img.pngData())
        XCTAssertTrue(OfflineVisionOCR.isSupportedImageData(pngData))
        let ocr = try await OfflineVisionOCR.recognize(imageData: pngData, referenceDate: refDate)
        XCTAssertEqual(ocr.detectedDateISO, "2026-12-20")
        XCTAssertTrue(ocr.text.contains("Romans 8:1"), "Expected Vision OCR to read 'Romans 8:1', got:\n\(ocr.text)")
        XCTAssertTrue(ocr.text.contains("condemnation"), "Expected Vision OCR to read body text, got:\n\(ocr.text)")

        // 4. Wiring into ReaderStore.prepareImport stamps detected note date on converted artifacts
        let store = ReaderStore(corpus: BibleCorpus.shared)
        store.prepareImport(
            content: ocr.text,
            filename: "HV 12-20.png",
            preferConvertPreview: true,
            noteDateISO: ocr.detectedDateISO,
            fromOfflineOCR: true
        )
        let pending = try XCTUnwrap(store.pendingConvert)
        XCTAssertEqual(pending.noteDateISO, "2026-12-20")
        XCTAssertTrue(pending.preview.contains("date 2026-12-20"), "Expected note date stamped in preview:\n\(pending.preview)")
        XCTAssertTrue(pending.preview.contains("@ROM.8.1"), "Expected @ROM.8.1 in preview:\n\(pending.preview)")
    }

    @MainActor
    func testSingleSourceQueryPartsGuideAndZeroMatchHints() {
        // 1. Single-source `parseQueryParts` parses targetless, group by, order by, and limit
        let parts = InterleafFFI.parseQueryParts("NT -> OT group by rel order by ref desc limit 5")
        XCTAssertTrue(parts.isStructured)
        XCTAssertEqual(parts.target, "xrefs")
        XCTAssertEqual(parts.groupBy, "rel")
        XCTAssertEqual(parts.orderBy?.field, "ref")
        XCTAssertEqual(parts.orderBy?.direction, "desc")
        XCTAssertEqual(parts.limit, 5)

        // 2. Single-source `guideQuery` handles mid-typing values, casual shorthands, and natural-language lift
        let styleGuide = InterleafFFI.guideQuery("marks where style = ", activeActor: "human:dylan")
        XCTAssertEqual(styleGuide.tone, "typing")
        XCTAssertTrue(styleGuide.chips.contains(where: { $0.query == "marks where style = gold" }))

        let liftGuide = InterleafFFI.guideQuery("unread chapters in romans", activeActor: "human:dylan")
        XCTAssertEqual(liftGuide.lifted?.query, "chapters where ref in ROM and has no read")

        let normGuide = InterleafFFI.guideQuery("notes where by me", activeActor: "human:sarah")
        XCTAssertEqual(normGuide.normalized?.query, "notes where by = human:sarah")

        // 3. Partial dates, leading-zero Strong's, and silent 0-match hints
        let corpus = BibleCorpus()
        let doc = InterleafFFI.parseDocument("by human:dylan\n@ROM.8.1\n  read 2026-06-15\n  note:\n    No condemnation.\n")
        let yearRes = InterleafFFI.evaluateQuery("reads where date = 2026", doc: doc, verses: corpus.verses, activeTranslation: .bsb)
        XCTAssertTrue(yearRes.ok)
        XCTAssertEqual(yearRes.items.count, 1)

        let eqScopeRes = InterleafFFI.evaluateQuery("verses where ref = ROM.8", doc: doc, verses: corpus.verses, activeTranslation: .bsb)
        XCTAssertTrue(eqScopeRes.ok)
        XCTAssertTrue(eqScopeRes.items.isEmpty)
        XCTAssertEqual(eqScopeRes.hintQuery, "verses where ref in ROM.8")

        // 4. Targetless IntelliSense completion works via FFI
        let tlComp = InterleafFFI.completeLeaf(mode: "query", text: "ref in ", cursor: 7)
        XCTAssertTrue(tlComp.items.contains(where: { $0.label == "OT" && $0.replaceStart == 7 }))

        // 5. Empty @REF block auto-recommends auto-indented statements even at column 0 with manual=false
        let emptyRefComp = InterleafFFI.completeLeaf(
            mode: "script",
            text: "@HAG.1.1\n",
            cursor: 9,
            manual: false,
            currentChapter: "HAG.1",
            todayIso: "2026-12-21"
        )
        XCTAssertEqual(emptyRefComp.context, "statement")
        XCTAssertEqual(emptyRefComp.label, "Inside @HAG.1.1")
        XCTAssertTrue(emptyRefComp.items.contains(where: { $0.label == "mark" && $0.insertText == "  mark " }))
        XCTAssertTrue(emptyRefComp.items.contains(where: { $0.label == "note:" && $0.insertText.hasPrefix("  note: [date 2026-12-21]") }))

        // 6. Accepting `@ROM.8.1` anchor completion inserts newline + 2-space indent and chains into statements
        let anchorComp = InterleafFFI.completeLeaf(
            mode: "script",
            text: "@ROM.8.1",
            cursor: 8,
            manual: false,
            currentChapter: "ROM.8",
            todayIso: "2026-12-21"
        )
        XCTAssertEqual(anchorComp.context, "anchor")
        XCTAssertEqual(anchorComp.items.first?.label, "ROM.8.1")
        XCTAssertEqual(anchorComp.items.first?.insertText, "ROM.8.1\n  ")
        XCTAssertEqual(anchorComp.items.first?.chain, true)
    }

    func testLiveSpaceFeedURLNormalizationAndFollowingGrouping() {
        // 1. Interleaf `/live/lf1...` normalizes to `.leaf` feed URL
        let tok = "lf1.u_0123456789abcdefghij01.0123456789abcdef0123456789abcdef"
        let hosted = LiveSpaceFeedClient.normalizeFeedURL("https://interleaf.bible/live/\(tok)")
        XCTAssertEqual(hosted?.feedUrl, "https://interleaf.bible/live/\(tok).leaf")
        XCTAssertEqual(hosted?.host, "interleaf.bible")

        // 2. GitHub blob links rewrite to raw.githubusercontent.com
        let gh = LiveSpaceFeedClient.normalizeFeedURL("https://github.com/dpshde/interleaf-library/blob/main/romans.leaf")
        XCTAssertEqual(gh?.feedUrl, "https://raw.githubusercontent.com/dpshde/interleaf-library/main/romans.leaf")

        // 3. Non-HTTPS non-localhost rejected
        XCTAssertNil(LiveSpaceFeedClient.normalizeFeedURL("http://example.com/study.leaf"))
        XCTAssertNil(LiveSpaceFeedClient.normalizeFeedURL("javascript:alert(1)"))

        // 4. Incoming URL extraction supports interleaf://follow, ?follow=, and /live/
        XCTAssertEqual(
            LiveSpaceFeedClient.extractIncomingFollowURL(from: URL(string: "interleaf://follow?url=https://raw.githubusercontent.com/a/b/main/s.leaf")!),
            "https://raw.githubusercontent.com/a/b/main/s.leaf"
        )
        XCTAssertEqual(
            LiveSpaceFeedClient.extractIncomingFollowURL(from: URL(string: "https://interleaf.bible/live/\(tok)")!),
            "https://interleaf.bible/live/\(tok).leaf"
        )

        // 5. SpaceGrouping classifies feed layers under `.following` and preserves feed metadata on clone
        let liveLayer = OverlayLayer(
            id: "live:abc1234",
            name: "romans-abc1234.leaf",
            source: "title \"Romans — Spring 2027\"\nv11n eng\nby human:\"Pastor Mark\"\n\n@ROM.8.1\n  mark gold\n",
            enabled: true,
            editable: nil,
            feedUrl: "https://interleaf.bible/live/\(tok).leaf",
            feedEtag: "\"lf-1234\"",
            feedSyncedAt: 1700000000
        )
        let cloned = liveLayer.withEnabled(false)
        XCTAssertEqual(cloned.feedUrl, liveLayer.feedUrl)
        XCTAssertEqual(cloned.feedEtag, liveLayer.feedEtag)
        XCTAssertEqual(cloned.enabled, false)

        let groups = SpaceGrouping.group(layers: [liveLayer], catalog: nil)
        XCTAssertEqual(groups.first?.id, .following)
        XCTAssertEqual(groups.first?.works.first?.title, "Romans — Spring 2027")
        XCTAssertEqual(groups.first?.works.first?.entries.first?.feedUrl, liveLayer.feedUrl)
    }

    @MainActor
    func testSelectiveAnnotationSliceAndImport() throws {
        let foreignLeaf = """
        title "Harvous notes"
        v11n eng
        by human:"Derek Castelli"
        date 2026-12-21

        @GEN.1.1-2
          mark gold
          note: #creation [date 2026-06-20]
            In the beginning God created the heavens and the earth.
          read 2026-06-20

        @ROM.8.1
          note "Unselected foreign note."
        """

        let store = ReaderStore()
        store.source = """
        title "My Study"
        v11n eng
        by human:"Dylan Shade"

        @PSA.23.1
          note "My existing personal note."
        """
        store.pendingImport = PendingImportState(
            filename: "harvous-notes-2026-12-21.leaf",
            format: "leaf",
            leafSource: foreignLeaf,
            tag: "",
            summary: "1 mark · 2 notes · 1 read",
            warnings: []
        )

        let selectable = store.selectableAnnotations(in: foreignLeaf)
        XCTAssertEqual(selectable.items.count, 4)
        let genNote = try XCTUnwrap(selectable.items.first(where: { $0.kind == "note" && $0.refLabel.contains("Genesis") }))

        // Slice strictly the chosen note via Rust C-FFI
        let sliced = InterleafFFI.sliceSelectedArtifacts(source: foreignLeaf, lines: [genNote.line], extraTags: ["#picked"])
        XCTAssertTrue(sliced.contains("In the beginning God created"))
        XCTAssertTrue(sliced.contains("#picked"))
        XCTAssertFalse(sliced.contains("Unselected foreign note."))
        XCTAssertFalse(sliced.contains("mark gold"))

        // Commit selected imports strictly that annotation into study.leaf while preserving author attribution
        store.commitImportSelected(lines: [genNote.line], targetId: ReaderStore.primaryLeafID, extraTags: [])
        XCTAssertNil(store.pendingImport)
        XCTAssertTrue(store.source.contains("My existing personal note."))
        XCTAssertTrue(store.source.contains("In the beginning God created"))
        XCTAssertTrue(store.source.contains("Derek Castelli"))
        XCTAssertFalse(store.source.contains("Unselected foreign note."))
        XCTAssertFalse(store.source.contains("mark gold"))
        XCTAssertFalse(store.source.contains("read 2026-06-20"))
    }

    func testUSFMSectionGroupingAndVerseBadgeLabels() {
        let blocks: [ChapterBlock] = [
            .heading(id: "h1", text: "A Call to Rebuild the Temple"),
            .para(id: "p1", poetry: false, verses: ["HAG.1.1", "HAG.1.2", "HAG.1.3", "HAG.1.4", "HAG.1.5"]),
            .para(id: "p2", poetry: false, verses: ["HAG.1.6", "HAG.1.7", "HAG.1.8", "HAG.1.9", "HAG.1.10"]),
            .para(id: "p3", poetry: false, verses: ["HAG.1.11"]),
            .heading(id: "h2", text: "Zerubbabel and the People Obey"),
            .para(id: "p4", poetry: false, verses: ["HAG.1.12", "HAG.1.13", "HAG.1.14", "HAG.1.15"]),
        ]
        let sections = ReaderSectionGrouping.group(blocks: blocks, chapterKey: "HAG.1")
        XCTAssertEqual(sections.count, 2)
        XCTAssertEqual(sections[0].heading, "A Call to Rebuild the Temple")
        XCTAssertEqual(sections[0].paragraphs.count, 3)
        XCTAssertEqual(sections[0].verses.count, 11)
        XCTAssertEqual(sections[0].verses.first, "HAG.1.1")
        XCTAssertEqual(sections[0].verses.last, "HAG.1.11")
        XCTAssertEqual(sections[1].heading, "Zerubbabel and the People Obey")
        XCTAssertEqual(sections[1].verses, ["HAG.1.12", "HAG.1.13", "HAG.1.14", "HAG.1.15"])

        // Leading paragraphs before any heading stay grouped in an implicit section
        let leading = ReaderSectionGrouping.group(
            blocks: [
                .para(id: "p0", poetry: false, verses: ["GEN.4.1", "GEN.4.2", "GEN.4.3"]),
                .heading(id: "h1", text: "The Descendants of Adam"),
                .para(id: "p1", poetry: false, verses: ["GEN.4.4", "GEN.4.5"]),
            ],
            chapterKey: "GEN.4"
        )
        XCTAssertEqual(leading.count, 2)
        XCTAssertNil(leading[0].heading)
        XCTAssertEqual(leading[0].verses, ["GEN.4.1", "GEN.4.2", "GEN.4.3"])
        XCTAssertEqual(leading[1].heading, "The Descendants of Adam")

        // Compact verse badges for multi-verse passage sheet notes
        XCTAssertEqual(BibleCanon.noteVerseBadgeLabel("HAG.1.8", v11n: .eng), "v. 8")
        XCTAssertEqual(BibleCanon.noteVerseBadgeLabel("ROM.8.1-4", v11n: .eng), "vv. 1–4")
        XCTAssertEqual(BibleCanon.noteVerseBadgeLabel("PSA.51.1", v11n: .org), "v. 3")
        XCTAssertEqual(BibleCanon.noteVerseBadgeLabel("ISA.52.13-53.12", v11n: .eng), "Isaiah 52:13–53:12")
    }

    @MainActor
    func testRawScriptureSearchFallbackAndInlineNoteBacklinks() {
        // 1. Raw IntelliSense emits `searchQuery` for remembered words in `[[...` and `xref -> ...`
        //    and formats `provider.searchHits` into clean single-source replacements.
        let wlSrc = "@ROM.8.28\n  note:\n    Walks with us [[valley of the shadow"
        let wlAsk = InterleafFFI.completeLeaf(
            mode: "script",
            text: wlSrc,
            cursor: wlSrc.utf16.count,
            manual: false
        )
        XCTAssertEqual(wlAsk.context, "wikilink")
        XCTAssertEqual(wlAsk.searchQuery, "valley of the shadow")

        let hits: [[String: Any]] = [[
            "ref": "PSA.23.4",
            "text": "Even though I walk through the valley of the shadow of death."
        ]]
        let wlFilled = InterleafFFI.completeLeaf(
            mode: "script",
            text: wlSrc,
            cursor: wlSrc.utf16.count,
            manual: false,
            provider: ["searchHits": hits]
        )
        XCTAssertEqual(wlFilled.items.first?.label, "PSA.23.4")
        XCTAssertEqual(wlFilled.items.first?.insertText, "PSA.23.4]] ")
        XCTAssertTrue(wlFilled.items.first?.detail.contains("Even though I walk") == true)

        // 1b. Unquoted `[[...` at column 0 right after a closed `:::` draft block and inside
        //     an open `:::` draft block both trigger Scripture search (never `[...]` metadata).
        let col0WlSrc = ":::\nSaul envied David.\n:::\n\n[[valley of the shadow "
        let col0Wl = InterleafFFI.completeLeaf(
            mode: "script",
            text: col0WlSrc,
            cursor: col0WlSrc.utf16.count,
            manual: false,
            provider: ["searchHits": hits]
        )
        XCTAssertEqual(col0Wl.context, "wikilink")
        XCTAssertEqual(col0Wl.searchQuery, "valley of the shadow")
        XCTAssertEqual(col0Wl.items.first?.label, "PSA.23.4")

        let draftWlSrc = ":::\nRemember [[valley of the shadow"
        let draftWl = InterleafFFI.completeLeaf(
            mode: "script",
            text: draftWlSrc,
            cursor: draftWlSrc.utf16.count,
            manual: false,
            provider: ["searchHits": hits]
        )
        XCTAssertEqual(draftWl.context, "wikilink")
        XCTAssertEqual(draftWl.searchQuery, "valley of the shadow")
        XCTAssertEqual(draftWl.items.first?.label, "PSA.23.4")

        let xrefSrc = "@ROM.8.28\n  xref -> even though I walk through the valley"
        let xrefFilled = InterleafFFI.completeLeaf(
            mode: "script",
            text: xrefSrc,
            cursor: xrefSrc.utf16.count,
            manual: false,
            provider: ["searchHits": hits]
        )
        XCTAssertEqual(xrefFilled.context, "xref_target")
        XCTAssertEqual(xrefFilled.searchQuery, "even though I walk through the valley")
        XCTAssertEqual(xrefFilled.items.first?.label, "PSA.23.4")
        XCTAssertEqual(xrefFilled.items.first?.insertText, "PSA.23.4")

        // 2. ReaderStore derives incoming backlinks from note `[[REF]]` links (deduped against explicit xrefs & self-links)
        let store = ReaderStore()
        store.source = """
        title "Backlink Test"
        v11n eng
        by human:dylan

        @ROM.8.28
          note:
            Anchored in [[ROM.8.1]] and [[ROM.8.28]] and [[ROM.8]].

        @ROM.8.2
          xref -> ROM.8.1
          note:
            Explicit xref already covers [[ROM.8.1]].
        """
        let rom81In = store.incomingXrefsByVerse["ROM.8.1"] ?? []
        XCTAssertTrue(
            rom81In.contains(where: { $0.id.hasPrefix("inline:") && $0.from == "ROM.8.28" && $0.to == "ROM.8.1" }),
            "Note [[ROM.8.1]] must appear as an incoming backlink on ROM.8.1"
        )
        XCTAssertFalse(
            rom81In.contains(where: { $0.id.hasPrefix("inline:") && $0.from == "ROM.8.2" }),
            "Inline backlink must deduplicate when an explicit xref already connects the same pair"
        )
        XCTAssertFalse(
            (store.incomingXrefsByVerse["ROM.8.28"] ?? []).contains(where: { $0.id.hasPrefix("inline:") && $0.from == "ROM.8.28" }),
            "Self-referential [[ROM.8.28]] must not emit a self-backlink"
        )
        XCTAssertTrue(
            store.inlineBacklinks.contains(where: { $0.from == "ROM.8.28" && $0.to == "ROM.8" }),
            "Chapter-level [[ROM.8]] stays available for chapter sheet without flooding every verse"
        )
        XCTAssertFalse(
            (store.incomingXrefsByVerse["ROM.8.3"] ?? []).contains(where: { $0.to == "ROM.8" }),
            "Chapter-level [[ROM.8]] must not flood unrelated verses in the chapter"
        )
    }

    @MainActor
    func testPassageInlineRawSliceAndJump() {
        let store = ReaderStore()
        store.source = """
        title "Inline Raw Test"
        v11n eng
        by human:dylan

        @ROM.8
          note:
            Chapter overview.

        @ROM.8.1
          mark gold "no condemnation" #grace

        @ROM.8.1-2
          note:
            Union in Christ.

        @ROM.8.28
          note:
            Providence.
        """
        let v1 = store.passageRawSlice(for: "ROM.8.1")
        XCTAssertEqual(v1.blockCount, 2)
        XCTAssertTrue(v1.text.contains("@ROM.8.1\n") && v1.text.contains("@ROM.8.1-2\n"))
        XCTAssertFalse(v1.text.contains("Chapter overview.") || v1.text.contains("Providence."))

        let ch8 = LeafMutations.extractRefScriptSlice(source: store.source, ref: "ROM.8")
        XCTAssertEqual(ch8.blockCount, 1)
        XCTAssertTrue(ch8.text.contains("Chapter overview."))
        XCTAssertFalse(ch8.text.contains("@ROM.8.1"))

        let empty = store.passageRawSlice(for: "ROM.8.10")
        XCTAssertTrue(empty.text.isEmpty)

        // Frozen draft inspection flags ref-move before Save without mutating store.source
        let movedCheck = PassageSheetView.inspectRawDraft(
            "@ROM.9.1\n  note:\n    Providence.",
            baseline: "@ROM.8.28\n  note:\n    Providence.",
            canonicalRef: "ROM.8.28",
            isChapterOrBook: false
        )
        XCTAssertEqual(movedCheck.refNotice, "Moves block to Romans 9:1")
        XCTAssertTrue(store.source.contains("@ROM.8.28"))

        // Explicit Save splices edited raw block into source while preserving sibling blocks
        let saved = store.savePassageRawEdit(
            ref: "ROM.8.28",
            editedText: "@ROM.8.28\n  mark gold #providence\n  note:\n    Providence."
        )
        XCTAssertTrue(saved)
        XCTAssertTrue(store.source.contains("mark gold #providence"))
        XCTAssertTrue(store.source.contains("Union in Christ."))
        XCTAssertTrue(store.source.contains("Chapter overview."))

        store.openPassageInRaw(ref: "ROM.8.28")
        XCTAssertEqual(store.viewMode, .raw)
        XCTAssertNil(store.selection)
        XCTAssertEqual(store.currentChapter, "ROM.8")

        store.viewMode = .reader
        store.rawScope = .all
        store.openChapterInRaw("ROM.9")
        XCTAssertEqual(store.viewMode, .raw)
        XCTAssertEqual(store.rawScope, .chapter)
        XCTAssertEqual(store.currentChapter, "ROM.9")
    }

    @MainActor
    func testDraftIndexingAndEvidenceWorkbenchFlow() {
        let store = ReaderStore()
        store.source = "by human:dylan\n\n@ROM.8.1\n  mark gold #grace\n"
        XCTAssertTrue(store.stageDraftFromOmnibox("Compassion exclusively follows prayer for them #compassion #prayer"))
        XCTAssertTrue(store.source.contains("::: #compassion #prayer [date \(LeafMutations.todayISO())]\nCompassion exclusively follows prayer for them\n:::"))
        XCTAssertEqual(store.mergedDoc.drafts.count, 1)
        XCTAssertEqual(store.mergedDoc.drafts[0].blame.date, LeafMutations.todayISO())

        // Dated draft inherits its creation date in Convert and supports modal date override
        let datedStore = ReaderStore()
        datedStore.source = "by human:dylan\n\n::: John15 Pastor Jared Stamey #abide [date 2026-12-20]\n- Dwell in Him, as He is the vine.\n:::\n"
        datedStore.prepareConvertDraftBlocks()
        XCTAssertEqual(datedStore.pendingConvert?.effectiveDate, "2026-12-20")
        XCTAssertTrue(datedStore.pendingConvert?.preview.contains("date 2026-12-20") == true)
        datedStore.updatePendingConvertDate("2026-12-18")
        XCTAssertEqual(datedStore.pendingConvert?.dateOverride, "2026-12-18")
        XCTAssertTrue(datedStore.pendingConvert?.preview.contains("date 2026-12-18") == true)
        XCTAssertTrue(datedStore.applyPendingConvert())
        XCTAssertTrue(datedStore.source.contains("date 2026-12-18"))
        XCTAssertFalse(datedStore.source.contains("date 2026-12-20"))
        XCTAssertTrue(store.allTags.contains(where: { $0.tag == "#compassion" }))
        XCTAssertTrue(store.allTags.contains(where: { $0.tag == "#prayer" }))

        let qRes = InterleafFFI.evaluateQuery(
            "artifacts where tag = #compassion",
            files: [("study.leaf", store.source)],
            activeTranslation: .bsb,
            includeComputedRules: false
        )
        XCTAssertTrue(qRes.ok)
        XCTAssertEqual(qRes.items.count, 1)
        XCTAssertEqual(qRes.items[0].kind, "draft")

        let draftLine = store.mergedDoc.drafts[0].line
        store.prepareConvertDraftBlocks(targetLine: draftLine)
        XCTAssertNotNil(store.pendingConvert)
        XCTAssertEqual(store.pendingConvert?.focusedDraft?.line, draftLine)

        store.selectPendingConvertAnchor("MAT.5.44")
        store.togglePendingConvertEvidence("JON.4.2")
        store.togglePendingConvertEvidence("MAT.9.36-38")
        store.cyclePendingConvertEvidenceRel("MAT.9.36-38")
        XCTAssertTrue(store.applyPendingConvert())
        XCTAssertNil(store.pendingConvert)
        XCTAssertTrue(store.mergedDoc.drafts.isEmpty)
        XCTAssertTrue(store.source.contains("@MAT.5.44"))
        XCTAssertTrue(store.source.contains("note: #compassion #prayer"))
        XCTAssertTrue(store.source.contains("xref -> JON.4.2"))
        XCTAssertTrue(store.source.contains("xref -> MAT.9.36-38 [rel contrasts"))

        // Multi-draft 1-at-a-time stepping & single-draft Apply leaving sibling drafts untouched
        let multiStore = ReaderStore()
        multiStore.source = """
        by human:dylan

        ::: #first
        First open thought
        :::

        ::: #second
        Second open thought
        :::
        """
        multiStore.prepareConvertDraftBlocks()
        XCTAssertEqual(multiStore.pendingConvert?.draftLines.count, 2)
        XCTAssertEqual(multiStore.pendingConvert?.draftIndex, 0)
        multiStore.stepPendingConvertDraft(delta: 1)
        XCTAssertEqual(multiStore.pendingConvert?.draftIndex, 1)
        multiStore.selectPendingConvertAnchor("ROM.8.1")
        XCTAssertTrue(multiStore.applyPendingConvert())
        XCTAssertTrue(multiStore.source.contains("First open thought"), "Untouched first draft must remain staged")
        XCTAssertTrue(multiStore.source.contains("@ROM.8.1") && multiStore.source.contains("Second open thought"))
        XCTAssertEqual(multiStore.pendingConvert?.draftLines.count, 1, "Stepper advances cleanly to remaining draft")

        // Atomic multi-artifact checklist selection INSIDE a single ::: block (toggle #2 off, Apply #1 & #3)
        let artStore = ReaderStore()
        artStore.source = """
        by human:dylan

        ::: #sermon
        Rom 8:1 - No condemnation in Christ
        cf. Gal 2:16
        Proverbs 16:9 - God establishes our steps
        :::
        """
        artStore.prepareConvertDraftBlocks()
        XCTAssertEqual(artStore.pendingConvert?.artifacts.count, 3)
        XCTAssertEqual(artStore.pendingConvert?.excludedArtifactIndices, [])

        // Exclude #2 (cf. Gal 2:16) -> updates live preview without mutating source yet
        artStore.togglePendingConvertArtifact(1)
        XCTAssertEqual(artStore.pendingConvert?.excludedArtifactIndices, [1])
        XCTAssertFalse(artStore.source.contains("@ROM.8.1"))

        // Toggle #2 back on and off to verify idempotency
        artStore.togglePendingConvertArtifact(1)
        XCTAssertEqual(artStore.pendingConvert?.excludedArtifactIndices, [])
        artStore.togglePendingConvertArtifact(1)
        XCTAssertEqual(artStore.pendingConvert?.excludedArtifactIndices, [1])

        // Atomic Apply emits #1 & #3 while keeping excluded #2 with ROM.8.1 context
        XCTAssertTrue(artStore.applyPendingConvert())
        XCTAssertNil(artStore.pendingConvert)
        XCTAssertTrue(artStore.source.contains("@ROM.8.1"))
        XCTAssertTrue(artStore.source.contains("@PRO.16.9"))
        XCTAssertTrue(artStore.source.contains("::: #sermon\nROM.8.1\ncf. Gal 2:16\n:::"), "Excluded #2 must keep ROM.8.1 context:\n\(artStore.source)")
        XCTAssertEqual(ReaderStore.resolveSaveableQuery("drafts"), "drafts")
        XCTAssertEqual(ReaderStore.suggestSavedViewName(for: "drafts where tag = #prayer"), "#prayer")
    }

    @MainActor
    func testBrainstormAndContrastingWitnessDiscovery() {
        // 1. Single-source Rust FFI deterministic contrasting witness discovery (reverse order, exclusive counter-witness, biblical tension)
        let verses = [
            VerseEntry(ref: "JON.4.2", book: "JON", chapter: 4, verse: 2, bsb: "So he prayed to the LORD, saying, You are a gracious and compassionate God, slow to anger.", kjv: "And he prayed unto the LORD...", entities: [], strongs: []),
            VerseEntry(ref: "MAT.9.36", book: "MAT", chapter: 9, verse: 36, bsb: "When He saw the crowds, He was moved with compassion for them, because they were harassed and helpless.", kjv: "But when he saw the multitudes, he was moved with compassion on them.", entities: [], strongs: []),
            VerseEntry(ref: "MAT.9.38", book: "MAT", chapter: 9, verse: 38, bsb: "Ask the Lord of the harvest, therefore, to send out workers into His harvest.", kjv: "Pray ye therefore the Lord of the harvest.", entities: [], strongs: []),
            VerseEntry(ref: "COL.3.12", book: "COL", chapter: 3, verse: 12, bsb: "Therefore, as the elect of God, holy and beloved, clothe yourselves with hearts of compassion, kindness, humility, gentleness, and patience.", kjv: "Put on therefore hearts of mercies, kindness, humbleness of mind.", entities: [], strongs: []),
            VerseEntry(ref: "ROM.3.28", book: "ROM", chapter: 3, verse: 28, bsb: "For we maintain that a man is justified by faith apart from works of the law.", kjv: "Therefore we conclude that a man is justified by faith.", entities: [], strongs: []),
            VerseEntry(ref: "JAS.2.26", book: "JAS", chapter: 2, verse: 26, bsb: "As the body without the spirit is dead, so faith without deeds is dead.", kjv: "For as the body without the spirit is dead, so faith without works is dead also.", entities: [], strongs: []),
        ]
        let miniPack = #"{"v":3,"n":6,"pop":"ePD/ePD/","gold":[[0,"pray compass"],[1,"compass crowd"],[2,"pray ask harvest"],[3,"compass kind"],[4,"faith justif"],[5,"faith work deed obey"]],"topics":[],"core":[[0,"pray compassion","prayed compassionate"],[1,"compassion","moved with compassion"],[2,"pray","ask pray harvest"],[3,"compassion","hearts of compassion"],[4,"faith","justified by faith"],[5,"works obedience","faith without deeds works"]]}"#
        XCTAssertTrue(InterleafFFI.loadSearchPack(miniPack))
        defer { _ = InterleafFFI.loadSearchPack("") }
        InterleafFFI.ensureCorpusSynced(verses, corpusRevision: 999_001)

        let claimDoc = """
        by human:dylan

        ::: #compassion #prayer
        Compassion exclusively follows prayer for them.
        :::
        """
        let claimRes = InterleafFFI.convertDraftBlocks(
            source: claimDoc,
            activeTranslation: "BSB",
            today: "2026-12-26"
        )
        XCTAssertTrue(
            claimRes.evidenceCandidates.contains(where: { $0.ref == "MAT.9.36-38" && $0.kind == "contrast" && $0.reason.contains("Reverse order") }),
            "Directional claim must surface MAT.9.36-38 as reverse-order contrast: \(claimRes.evidenceCandidates)"
        )
        XCTAssertTrue(
            claimRes.evidenceCandidates.contains(where: { $0.ref == "JON.4.2" && $0.kind != "contrast" }),
            "Directional claim must keep JON.4.2 as supporting witness: \(claimRes.evidenceCandidates)"
        )

        let faithDoc = """
        by human:dylan

        :::
        We are saved by faith alone.
        :::
        """
        let faithRes = InterleafFFI.convertDraftBlocks(
            source: faithDoc,
            activeTranslation: "BSB",
            today: "2026-12-26"
        )
        XCTAssertTrue(
            faithRes.evidenceCandidates.contains(where: { $0.ref == "JAS.2.26" && $0.kind == "contrast" && $0.reason.contains("Tension") }),
            "Faith-alone claim must surface JAS.2.26 tension contrast: \(faithRes.evidenceCandidates)"
        )

        // 2. ReaderStore Brainstorm flow: deferred Omnibox handoff, contrast defaultRel, overlay-safe Apply & Stage
        let store = ReaderStore()
        defer {
            store.layers = []
            store.primaryEnabled = true
            store.flushPendingPersistence()
        }
        store.source = "by human:dylan\n\n@ROM.8.1\n  mark gold #grace\n"
        store.layers = [
            OverlayLayer(id: "layer:geneva", name: "geneva.leaf", source: "by source:geneva\n\n@ROM.8.1\n  note \"Geneva note\"\n", enabled: true, editable: false)
        ]
        store.openPanel = .omnibox
        store.openBrainstorm(initialText: "Compassion exclusively follows prayer")
        XCTAssertEqual(store.openPanel, .none, "openBrainstorm from Omnibox must dismiss Omnibox first")
        XCTAssertEqual(store.pendingSheetAction, .openBrainstorm(initialText: "Compassion exclusively follows prayer"))

        store.flushPendingSheetAction()
        XCTAssertEqual(store.pendingConvert?.mode, .brainstorm)
        XCTAssertEqual(store.pendingConvert?.draftText, "Compassion exclusively follows prayer")

        store.selectPendingConvertAnchor("JON.4.2")
        store.togglePendingConvertEvidence("MAT.9.36-38", defaultRel: "contrasts")
        XCTAssertTrue(
            store.pendingConvert?.evidenceRefs.contains(where: { $0.ref == "MAT.9.36-38" && $0.rel == "contrasts" }) == true,
            "togglePendingConvertEvidence(defaultRel: \"contrasts\") must attach contrasts on first tap"
        )
        XCTAssertTrue(store.applyPendingConvert(), "Brainstorm Apply must succeed even when a commentary overlay is enabled")
        XCTAssertNil(store.pendingConvert)
        XCTAssertTrue(store.source.contains("@JON.4.2"))
        XCTAssertTrue(store.source.contains("xref -> MAT.9.36-38 [rel contrasts"))
        XCTAssertTrue(store.source.contains("Compassion exclusively follows prayer"))

        // 3. Blank Brainstorm -> type thought -> Stage in :::
        store.openBrainstorm()
        XCTAssertEqual(store.pendingConvert?.mode, .brainstorm)
        XCTAssertEqual(store.pendingConvert?.draftText, "")
        store.updatePendingConvertDraftText("Unanchored intuition to revisit later")
        XCTAssertTrue(store.stagePendingConvertAsDraft())
        XCTAssertNil(store.pendingConvert)
        XCTAssertTrue(store.source.contains("::: [date \(LeafMutations.todayISO())]\nUnanchored intuition to revisit later\n:::"))
    }

    @MainActor
    func testRawAllLandingTargetsRecentBottomAndCanonicalCursor() {
        let store = ReaderStore()
        store.primaryEnabled = true
        store.layers = []
        store.rawScope = .all
        store.orderMode = .recent
        store.rawCanonicalCursor = nil

        let plainText = """
        by human:dylan

        @GEN.1.1
          note "In the beginning." [date 2026-01-01]

        @ROM.8.1
          note "No condemnation." [date 2026-03-01]
        """
        let plainLen = (plainText as NSString).length

        // Recent in ALL with no trailing drafts jumps to bottom
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .recent, activeText: plainText),
            .bottom(plainLen)
        )

        // Recent in ALL with trailing drafts lands just beneath the last valid artifact, above drafts
        let withDrafts = """
        by human:dylan

        @GEN.1.1
          note "In the beginning." [date 2026-01-01]

        @ROM.8.1
          note "No condemnation." [date 2026-03-01]

        :::
        Rough sermon thoughts
        :::

        :::
        Second trailing draft
        :::
        """
        let expectedRecentPrefix = "by human:dylan\n\n@GEN.1.1\n  note \"In the beginning.\" [date 2026-01-01]\n\n@ROM.8.1\n  note \"No condemnation.\" [date 2026-03-01]\n"
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .recent, activeText: withDrafts),
            .recent((expectedRecentPrefix as NSString).length)
        )

        // Canonical in ALL defaults to top before any canonical cursor is recorded
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .canonical, activeText: plainText),
            .top
        )

        // Recording cursor in Recent does not overwrite canonical cursor
        store.recordCanonicalCursorIfActive(48)
        XCTAssertNil(store.rawCanonicalCursor)

        // Recording cursor in ALL + Canonical saves placement
        store.orderMode = .canonical
        store.recordCanonicalCursorIfActive(72)
        XCTAssertEqual(store.rawCanonicalCursor, 72)
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .canonical, activeText: plainText),
            .cursor(72)
        )

        // Recording cursor in Chapter scope does not clobber ALL canonical cursor
        store.rawScope = .chapter
        store.recordCanonicalCursorIfActive(12)
        XCTAssertEqual(store.rawCanonicalCursor, 72)
        XCTAssertEqual(
            store.resolveRawLanding(scope: .chapter, mode: .canonical, activeText: "@ROM.8.1\n  mark gold\n"),
            .top
        )

        // Switching back to Recent jumps to bottom; returning to Canonical restores saved cursor
        store.rawScope = .all
        store.orderMode = .recent
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .recent, activeText: plainText),
            .bottom(plainLen)
        )
        store.orderMode = .canonical
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .canonical, activeText: plainText),
            .cursor(72)
        )

        // Clamps safely if document shrinks shorter than saved canonical cursor
        let shortText = "by human:dylan\n\n@GEN.1.1\n  mark gold\n"
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .canonical, activeText: shortText),
            .cursor((shortText as NSString).length)
        )

        // Chronological ("Oldest") lands at top
        XCTAssertEqual(
            store.resolveRawLanding(scope: .all, mode: .chronological, activeText: plainText),
            .top
        )
    }

    @MainActor
    func testCuratedStudyLensesOfflineAndSendRuleToMyNotes() {
        XCTAssertEqual(CuratedLenses.packs.count, 6)
        let offline = LeafLibraryClient.mergeBuiltInLenses(nil)
        XCTAssertEqual(offline.packs.count, 6)
        XCTAssertEqual(offline.totals.rules, 18)

        for pack in CuratedLenses.packs {
            XCTAssertEqual(pack.category, LeafLibraryCategory.lenses.rawValue)
            guard let relPath = pack.path, let source = CuratedLenses.sourcesByPath[relPath] else {
                XCTFail("Missing bundled source for lens \(pack.id)")
                continue
            }
            let doc = InterleafFFI.parseDocument(source)
            XCTAssertTrue(doc.diagnostics.isEmpty, "Lens \(pack.id) must parse with zero diagnostics")
            XCTAssertEqual(doc.rules.count, pack.rules ?? 0)
            let sel = pack.resolveSelection(bookCode: nil)
            XCTAssertTrue(sel?.summaryLine.contains("3 rules") == true)
        }

        // Rule-only lenses resolve firstChapterInSource cleanly via Rust core
        let isaSrc = CuratedLenses.sourcesByPath["lenses/isaiah-servant-comfort.leaf"]!
        XCTAssertEqual(LeafMutations.firstChapterInSource(source: isaSrc, currentBook: "GEN"), "ISA.40")
        XCTAssertNil(LeafMutations.firstChapterInSource(source: isaSrc, currentBook: "ISA"))

        // Spaces auto-grouping places opened Study Lenses into .lenses offline
        let romSrc = CuratedLenses.sourcesByPath["lenses/romans-spirit-flesh.leaf"]!
        let layer = OverlayLayer(id: "layer:romans-spirit-flesh.leaf", name: "romans-spirit-flesh.leaf", source: romSrc, enabled: true)
        let groups = SpaceGrouping.group(layers: [layer], catalog: nil)
        XCTAssertEqual(groups.first?.id, .lenses)
        XCTAssertEqual(groups.first?.works.first?.title, "Romans: Spirit, Flesh & Grace")

        // Sending a curated rule from a Study Lens copies it cleanly into My notes and deduplicates idempotently
        let store = ReaderStore()
        store.source = "title \"My Study\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n"
        store.recomputeWorkspace()
        let parsedRom = InterleafFFI.parseDocument(romSrc)
        let spiritRule = parsedRom.rules[0]
        XCTAssertTrue(store.sendRule(spiritRule, originFile: "romans-spirit-flesh.leaf", toTargetId: ReaderStore.primaryLeafID))
        let afterFirst = InterleafFFI.parseDocument(store.source)
        XCTAssertTrue(afterFirst.diagnostics.isEmpty)
        XCTAssertEqual(afterFirst.rules.count, 1)
        XCTAssertEqual(afterFirst.rules[0].name, "Spirit (G4151)")
        XCTAssertEqual(afterFirst.rules[0].blame.by, "source:interleaf")
        let snapshot = store.source
        XCTAssertFalse(store.sendRule(spiritRule, originFile: "romans-spirit-flesh.leaf", toTargetId: ReaderStore.primaryLeafID))
        XCTAssertEqual(store.source, snapshot)
    }

    @MainActor
    func testUnifiedEngraveLabelParsingSlicingAndStoreHandoff() {
        // 1. Bare phrases never masquerade as scoped QL prefixes
        for bare in ["scripture label", "Scripture Label", "leaf label", "nutrition label", "nutrition facts", "nutrition", "label"] {
            XCTAssertTrue(ScriptureLabelOmniboxParser.isBarePhrase(bare), "Expected bare phrase: \(bare)")
            XCTAssertNil(ScriptureLabelOmniboxParser.parseScopedQuery(from: bare), "Bare phrase must not yield scoped query: \(bare)")
            XCTAssertTrue(ScriptureLabelOmniboxParser.matchesBareCommand(bare), "Bare phrase must match command: \(bare)")
        }
        for kw in ["diet", "coverage", "stats", "canon", "blind spots", "facts"] {
            XCTAssertNil(ScriptureLabelOmniboxParser.parseScopedQuery(from: kw))
            XCTAssertTrue(ScriptureLabelOmniboxParser.matchesBareCommand(kw))
        }

        // 2. Scoped prefix commands extract exact trimmed QL subset
        XCTAssertEqual(ScriptureLabelOmniboxParser.parseScopedQuery(from: "label #grace"), "#grace")
        XCTAssertEqual(ScriptureLabelOmniboxParser.parseScopedQuery(from: "nutrition label ref in NT"), "ref in NT")
        XCTAssertEqual(ScriptureLabelOmniboxParser.parseScopedQuery(from: "scripture label date >= 2025"), "date >= 2025")
        XCTAssertEqual(ScriptureLabelOmniboxParser.parseScopedQuery(from: "leaf label notes where by = human:*"), "notes where by = human:*")
        XCTAssertEqual(ScriptureLabelOmniboxParser.parseScopedQuery(from: "nutrition facts ROM.8"), "ROM.8")

        // 3. Single-source Rust FFI QL subset slicing parity & private-note isolation
        let sampleLeaf = """
        title "Lifelong Study"
        v11n eng
        by human:dylan

        @PSA.23.1
          note: #private-ot [date 2024-02-10]
            SECRET_OT_NOTE_SHOULD_NOT_LEAK
          read 2024-02-10

        @ROM.8.1
          mark gold "no condemnation" #grace [date 2025-05-01]
          note: #grace [date 2025-05-01]
            Union with Christ removes condemnation.
          read 2025-05-01

        @ROM.8.4
          note: #spirit [date 2025-05-02]
            Walk according to the Spirit.

        @JHN.3.16
          note: #gospel [date 2023-08-15]
            God so loved the world.
        """

        let fullSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "")
        XCTAssertTrue(fullSlice.ok)
        XCTAssertEqual(fullSlice.slicedLeaf, sampleLeaf)
        XCTAssertEqual(fullSlice.scopeLabel, "")

        let romSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "ROM.8")
        XCTAssertTrue(romSlice.ok)
        XCTAssertTrue(romSlice.slicedLeaf.contains("Union with Christ"))
        XCTAssertFalse(romSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))
        XCTAssertFalse(romSlice.slicedLeaf.contains("God so loved"))

        let graceSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "#grace")
        XCTAssertTrue(graceSlice.ok)
        XCTAssertEqual(graceSlice.scopeLabel, "#grace")
        XCTAssertEqual(graceSlice.matchedArtifacts, 2)
        XCTAssertTrue(graceSlice.slicedLeaf.contains("Union with Christ"))
        XCTAssertFalse(graceSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))
        XCTAssertFalse(graceSlice.slicedLeaf.contains("Walk according to the Spirit"))

        let ntSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "ref in NT")
        XCTAssertTrue(ntSlice.ok)
        XCTAssertTrue(ntSlice.slicedLeaf.contains("@ROM.8.1"))
        XCTAssertTrue(ntSlice.slicedLeaf.contains("@JHN.3.16"))
        XCTAssertFalse(ntSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))

        let recentSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "date >= 2025")
        XCTAssertTrue(recentSlice.ok)
        XCTAssertTrue(recentSlice.slicedLeaf.contains("2025-05-01"))
        XCTAssertFalse(recentSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))
        XCTAssertFalse(recentSlice.slicedLeaf.contains("God so loved"))

        let sampleVerses = [
            VerseEntry(ref: "PSA.23.1", book: "PSA", chapter: 23, verse: 1, bsb: "The LORD is my shepherd...", kjv: "The LORD is my shepherd...", entities: [], strongs: ["H3068"]),
            VerseEntry(ref: "ROM.8.1", book: "ROM", chapter: 8, verse: 1, bsb: "Therefore, there is now no condemnation...", kjv: "There is therefore now no condemnation...", entities: [], strongs: ["G2631"]),
            VerseEntry(ref: "ROM.8.4", book: "ROM", chapter: 8, verse: 4, bsb: "...walk according to the Spirit.", kjv: "...walk after the Spirit.", entities: [], strongs: ["G4151"]),
        ]
        let strongsSlice = ScriptureLabelEngine.sliceLeaf(
            source: sampleLeaf,
            query: "verses where strongs = G4151",
            verses: sampleVerses,
            translation: .bsb
        )
        XCTAssertTrue(strongsSlice.ok)
        XCTAssertTrue(strongsSlice.slicedLeaf.contains("Walk according to the Spirit"))
        XCTAssertFalse(strongsSlice.slicedLeaf.contains("Union with Christ"))
        XCTAssertFalse(strongsSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))

        let zeroSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "#nonexistent_tag_xyz")
        XCTAssertTrue(zeroSlice.ok)
        XCTAssertEqual(zeroSlice.matchedArtifacts, 0)
        XCTAssertTrue(zeroSlice.slicedLeaf.contains("title \"Lifelong Study\""))
        XCTAssertFalse(zeroSlice.slicedLeaf.contains("SECRET_OT_NOTE_SHOULD_NOT_LEAK"))

        let invalidSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "artifacts where ???")
        XCTAssertFalse(invalidSlice.ok)
        XCTAssertNotNil(invalidSlice.error)

        let draftsSlice = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "drafts where tag = #grace")
        XCTAssertFalse(draftsSlice.ok)
        XCTAssertEqual(draftsSlice.error, ScriptureLabelEngine.draftsUnsupportedError)

        // 4. Unified Engraver sheet handoff (idle, Omnibox deferred handoff, Raw Saved View default)
        let store = ReaderStore()
        store.openPanel = .none
        store.engraveRequest = nil
        store.openEngraver(mode: .label, labelQuery: "#grace")
        XCTAssertEqual(store.engraveRequest?.initialMode, .label)
        XCTAssertEqual(store.engraveRequest?.labelQuery, "#grace")

        store.engraveRequest = nil
        store.openPanel = .omnibox
        store.openEngraver(mode: .label, labelQuery: "ref in NT")
        XCTAssertEqual(store.openPanel, .none)
        XCTAssertNil(store.engraveRequest)
        store.flushPendingSheetAction()
        XCTAssertEqual(store.engraveRequest?.initialMode, .label)
        XCTAssertEqual(store.engraveRequest?.labelQuery, "ref in NT")

        store.engraveRequest = nil
        store.openPanel = .none
        store.savedViews = [SavedQueryView(id: "sv1", name: "Grace", query: "artifacts where tag = #grace")]
        store.viewMode = .raw
        store.rawScope = .view
        store.activeViewId = "sv1"
        store.openEngraver(mode: .label)
        XCTAssertEqual(store.engraveRequest?.initialMode, .label)
        XCTAssertEqual(store.engraveRequest?.labelQuery, "artifacts where tag = #grace")

        // 5. `>` command strings never pollute Omnibox recent search history
        store.omniHistory = []
        store.pushOmniHistory("> theme")
        XCTAssertTrue(store.omniHistory.isEmpty)
        store.pushOmniHistory("grace")
        XCTAssertEqual(store.omniHistory, ["grace"])

        // 6. Omnibox Export command defers cleanly into Study Controls Files tab
        store.engraveRequest = nil
        store.openPanel = .omnibox
        store.controlsTab = .history
        store.openControls(tab: .files)
        XCTAssertEqual(store.openPanel, .none)
        store.flushPendingSheetAction()
        XCTAssertEqual(store.openPanel, .controls)
        XCTAssertEqual(store.controlsTab, .files)
    }

    @MainActor
    func testScriptureLabelWasmHostAndSlicedPngEmbed() async throws {
        let wasmURL = try XCTUnwrap(ScriptureLabelEngine.bundledWasmURL(), "scripture-label.wasm must be bundled in Interleaf.app")
        let wasmBytes = try Data(contentsOf: wasmURL)
        XCTAssertGreaterThan(wasmBytes.count, 100_000)

        let sampleLeaf = """
        title "Romans & Psalms"
        v11n eng
        by human:dylan

        @PSA.23.1
          note: #private-ot [date 2024-02-10]
            SECRET_PRIVATE_NOTE_DO_NOT_EMBED

        @ROM.8.1
          mark gold "no condemnation" #grace [date 2025-05-01]
          note: #grace [date 2025-05-01]
            PUBLIC_GRACE_NOTE_ALLOWED
          read 2025-05-01
        """

        let host = ScriptureLabelWebHost()

        for theme in EngraveTheme.allCases {
            let res = try await host.renderLabel(
                slicedLeaf: sampleLeaf,
                titleOverride: "",
                scopeLabel: "",
                theme: theme.scriptureLabelTheme,
                embed: false
            )
            XCTAssertTrue(res.svg.contains("<svg"), "Theme \(theme.rawValue) must emit valid SVG")
            XCTAssertTrue(res.svg.contains(ScriptureLabelConstants.title))
            XCTAssertTrue(res.svg.contains("INTERLEAF · .LEAF"))
            XCTAssertTrue(res.svg.contains("ENG V11N"))
            XCTAssertEqual(res.width, 500)
            XCTAssertGreaterThan(res.height, 400)
            XCTAssertEqual(res.dimensionsLabel, "500 × \(res.height)")
            XCTAssertTrue(res.sizeLabel.hasSuffix(" KB"))
            XCTAssertFalse(res.svg.lowercased().contains("blood"), "Rendered SVG must contain zero 'blood' strings")
            XCTAssertFalse(res.svg.contains("interleaf-leaf"), "Embed OFF must not emit <metadata id='interleaf-leaf'>")
            XCTAssertFalse(res.svg.contains("SECRET_PRIVATE_NOTE_DO_NOT_EMBED"), "Embed OFF must not leak raw note text")
            XCTAssertTrue(res.embedLeaf.isEmpty)
        }

        let jsonStr = try await host.renderJSON(slicedLeaf: sampleLeaf, titleOverride: "", scopeLabel: "")
        XCTAssertTrue(jsonStr.contains("\"interleaf.scripture-label.v1\""))
        XCTAssertFalse(jsonStr.lowercased().contains("blood"), "Rendered JSON must contain zero 'blood' strings")

        let sliced = ScriptureLabelEngine.sliceLeaf(source: sampleLeaf, query: "#grace")
        XCTAssertTrue(sliced.ok)
        let scoped = try await host.renderLabel(
            slicedLeaf: sliced.slicedLeaf,
            titleOverride: "",
            scopeLabel: sliced.scopeLabel,
            theme: .paper,
            embed: true
        )
        XCTAssertTrue(scoped.svg.contains(">· #grace</tspan>"))
        XCTAssertTrue(scoped.svg.contains("INTERLEAF · .LEAF · EMBEDDED"))
        XCTAssertTrue(scoped.svg.contains("interleaf-leaf"))
        XCTAssertTrue(scoped.svg.contains("PUBLIC_GRACE_NOTE_ALLOWED"))
        XCTAssertFalse(scoped.svg.contains("SECRET_PRIVATE_NOTE_DO_NOT_EMBED"), "Scoped embed must never leak excluded notes")
        XCTAssertFalse(scoped.embedLeaf.contains("SECRET_PRIVATE_NOTE_DO_NOT_EMBED"))
        XCTAssertTrue(scoped.embedLeaf.contains("PUBLIC_GRACE_NOTE_ALLOWED"))

        let stampedPng = try await host.exportPng2x(for: scoped)
        XCTAssertTrue(PngLeafMeta.isPng(stampedPng), "PNG export must produce valid PNG bytes")
        if let uiImg = UIImage(data: stampedPng) {
            XCTAssertEqual(Int(uiImg.size.width * uiImg.scale), scoped.width * 2, "PNG export must be exact 2x Retina width")
        } else {
            XCTFail("PNG export must decode cleanly as UIImage")
        }
        let extracted = try XCTUnwrap(PngLeafMeta.extractLeaf(from: stampedPng), "Stamped PNG must round-trip embedded .leaf via iTXt")
        XCTAssertTrue(extracted.contains("PUBLIC_GRACE_NOTE_ALLOWED"))
        XCTAssertFalse(extracted.contains("SECRET_PRIVATE_NOTE_DO_NOT_EMBED"), "PNG iTXt embed must contain ONLY QL-sliced .leaf")
    }

    @MainActor
    func testConvertPreviewSheetVerseAttachmentHelpersAndCorpusResolution() {
        XCTAssertEqual(
            ConvertPreviewSheet.extractXrefTargetRef(from: "@ROM.8.1\n  xref -> GAL.2.16 [via tool:convert]"),
            "GAL.2.16"
        )
        XCTAssertEqual(
            ConvertPreviewSheet.extractXrefTargetRef(from: "@ROM.8.1\n  xref <-> EPH.2.8-9"),
            "EPH.2.8-9"
        )
        let markPhrase = ConvertPreviewSheet.extractMarkPhrase(from: "@ROM.8.1\n  mark gold \"no condemnation\" [via tool:convert]")
        XCTAssertEqual(markPhrase?.quote, "no condemnation")
        XCTAssertEqual(markPhrase?.style, .gold)

        let store = ReaderStore()
        store.source = """
        by human:reader

        ::: rom 8:1-2
        No condemnation in Christ Jesus
        :::
        """
        store.rawScope = .all
        store.prepareConvertDraftBlocks()

        guard let pending = store.pendingConvert else {
            XCTFail("Expected pendingConvert for Romans 8:1-2 draft")
            return
        }
        XCTAssertEqual(pending.artifacts.count, 1)
        let art = pending.artifacts[0]
        let verseRef = ConvertPreviewSheet.attachmentVerseRef(for: art)
        XCTAssertEqual(verseRef, "ROM.8.1-2")
        let expanded = BibleCanon.expandRefToVerses(verseRef)
        XCTAssertEqual(expanded, ["ROM.8.1", "ROM.8.2"])
        let v1 = store.corpus.verse("ROM.8.1")
        let v2 = store.corpus.verse("ROM.8.2")
        XCTAssertNotNil(v1, "Seed corpus must resolve ROM.8.1 for immediate Convert verse preview")
        XCTAssertNotNil(v2, "Seed corpus must resolve ROM.8.2 for immediate Convert verse preview")
        XCTAssertTrue((v1?.text(for: .bsb) ?? "").localizedCaseInsensitiveContains("no condemnation"))
        XCTAssertFalse((v2?.text(for: .bsb) ?? "").isEmpty)

        // Multi-artifact draft with xref resolves xref target ref (not source) for attachment verse preview
        store.source = """
        by human:reader

        ::: #sermon
        Rom 8:1 - No condemnation in Christ
        cf. Gal 2:16
        :::
        """
        store.prepareConvertDraftBlocks()
        guard let multi = store.pendingConvert, multi.artifacts.count == 2 else {
            XCTFail("Expected 2 parsed artifacts for multi-artifact draft")
            return
        }
        XCTAssertEqual(ConvertPreviewSheet.attachmentVerseRef(for: multi.artifacts[0]), "ROM.8.1")
        XCTAssertEqual(ConvertPreviewSheet.attachmentVerseRef(for: multi.artifacts[1]), "GAL.2.16")
    }

    @MainActor
    func testActiveHumanActorPreservesDocumentByHeaderAndQuotesSpacedNames() {
        let store = ReaderStore()
        store.authorId = ""
        store.accountGrant = RouteBibleGrant(
            origin: "https://account.route.bible",
            accessToken: "tok_test",
            refreshToken: nil,
            expiresAt: Date().addingTimeInterval(3600).timeIntervalSince1970,
            userId: "u_dylan",
            userName: "Dylan Shade",
            scopes: ["read", "leaf:write"]
        )

        // Blank placeholder header (`by human:reader`) falls back to quoted OAuth userName
        store.source = "v11n eng\nby human:reader\n"
        XCTAssertEqual(store.activeHumanActor, "human:\"Dylan Shade\"")

        // Established personal study header (`by human:"dylan shade"`) wins over OAuth display-name casing
        store.source = "title \"Personal\"\nv11n eng\nby human:\"dylan shade\"\ndate 2026-12-20\n\n@HAG.1.6\n  mark gold\n"
        XCTAssertEqual(store.activeHumanActor, "human:\"dylan shade\"")

        // Explicit custom author override in Study Controls wins and quotes spaced names
        store.authorId = "Grandpa Joe"
        XCTAssertEqual(store.activeHumanActor, "human:\"Grandpa Joe\"")
    }

    @MainActor
    func testSideBySideSplitLayoutFoldUnfoldAndLiveSync() async throws {
        // 1. Wide/unfolded Apple iPhone Duo inner screen & iPad split side-by-side; folded outer screen stays single-pane
        XCTAssertFalse(SplitLayoutSpec.supportsSplit(containerWidth: 375))
        XCTAssertFalse(SplitLayoutSpec.supportsSplit(containerWidth: 440))
        XCTAssertTrue(SplitLayoutSpec.supportsSplit(containerWidth: 600))
        XCTAssertTrue(SplitLayoutSpec.supportsSplit(containerWidth: 780))
        XCTAssertTrue(SplitLayoutSpec.supportsSplit(containerWidth: 1024))

        let folded = SplitLayoutSpec.resolve(
            viewMode: .split,
            rawSide: .trailing,
            readerRatio: 0.5,
            compactFallbackPane: .reader,
            containerSize: CGSize(width: 375, height: 812)
        )
        XCTAssertFalse(folded.isSplitActive)
        XCTAssertTrue(folded.showsReader)
        XCTAssertFalse(folded.showsRaw)
        XCTAssertNil(folded.dividerX)

        // Unfolded iPhone Duo inner screen (~780x720) renders exact 50/50 side-by-side panes across the center spine
        let unfoldedRight = SplitLayoutSpec.resolve(
            viewMode: .split,
            rawSide: .trailing,
            readerRatio: 0.5,
            compactFallbackPane: .reader,
            containerSize: CGSize(width: 780, height: 720)
        )
        XCTAssertTrue(unfoldedRight.isSplitActive)
        XCTAssertTrue(unfoldedRight.showsReader)
        XCTAssertTrue(unfoldedRight.showsRaw)
        XCTAssertEqual(unfoldedRight.readerFrame.minX, 0)
        XCTAssertEqual(unfoldedRight.dividerX, unfoldedRight.readerFrame.maxX)
        XCTAssertEqual(unfoldedRight.rawFrame.minX, unfoldedRight.readerFrame.maxX + SplitLayoutSpec.dividerWidth)
        XCTAssertEqual(unfoldedRight.readerFrame.width + SplitLayoutSpec.dividerWidth + unfoldedRight.rawFrame.width, 780)

        // Symmetric side flip preserves Reader proportion cleanly
        let unfoldedLeft = SplitLayoutSpec.resolve(
            viewMode: .split,
            rawSide: .leading,
            readerRatio: 0.62,
            compactFallbackPane: .reader,
            containerSize: CGSize(width: 1024, height: 768)
        )
        XCTAssertTrue(unfoldedLeft.isSplitActive)
        XCTAssertEqual(unfoldedLeft.rawFrame.minX, 0)
        XCTAssertGreaterThan(unfoldedLeft.readerFrame.width, unfoldedLeft.rawFrame.width)

        // Center magnetic snap and minPaneWidth clamping
        XCTAssertEqual(
            SplitLayoutSpec.readerRatio(forDividerX: 393, rawSide: .trailing, containerWidth: 780, snapToCenter: true),
            0.5,
            accuracy: 0.0001
        )
        let minRatio = SplitLayoutSpec.readerRatio(forDividerX: 10, rawSide: .trailing, containerWidth: 780, snapToCenter: true)
        let minGeo = SplitLayoutSpec.resolve(
            viewMode: .split,
            rawSide: .trailing,
            readerRatio: minRatio,
            compactFallbackPane: .reader,
            containerSize: CGSize(width: 780, height: 720)
        )
        XCTAssertGreaterThanOrEqual(minGeo.readerFrame.width, SplitLayoutSpec.minPaneWidth - 1)
        XCTAssertGreaterThanOrEqual(minGeo.rawFrame.width, SplitLayoutSpec.minPaneWidth - 1)

        // 2. Store toggle, side flip, synced & unsynced navigation, and live Raw -> Reader sync
        let store = ReaderStore(corpus: BibleCorpus.shared)
        let origMode = store.viewMode
        let origSide = store.splitRawSide
        let origRatio = store.splitRatio
        let origSynced = store.splitSyncedToReader
        let origRawChapter = store.splitRawChapter
        let origSource = store.source
        defer {
            store.viewMode = origMode
            store.splitRawSide = origSide
            store.splitRatio = origRatio
            store.splitSyncedToReader = origSynced
            store.splitRawChapter = origRawChapter
            store.source = origSource
            store.flushPendingPersistence()
        }

        store.viewMode = .reader
        store.splitRawSide = .trailing
        store.setSplitSynced(true)
        store.resetSplitRatio()
        store.source = "title \"Split Test\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n\n@ISA.53.5\n  note \"Suffering servant.\"\n"
        store.selectChapter("ROM.8")

        store.splitDisplayOption = .rawRight
        XCTAssertEqual(store.viewMode, .split)
        XCTAssertTrue(store.splitSyncedToReader)
        XCTAssertEqual(store.effectiveRawChapter, "ROM.8")
        store.flipSplitSide()
        XCTAssertEqual(store.splitRawSide, .leading)

        // Synced mode: opening a ref in Raw moves Reader AND Raw follows it
        store.openRefFromRaw("JHN.3.16")
        XCTAssertEqual(store.viewMode, .split)
        XCTAssertEqual(store.currentChapter, "JHN.3")
        XCTAssertEqual(store.effectiveRawChapter, "JHN.3")

        // Unsynced mode: unlinking pins Raw to ROM.8 while Reader browses other chapters freely
        store.selectChapter("ROM.8")
        store.toggleSplitSync()
        XCTAssertFalse(store.splitSyncedToReader)
        XCTAssertEqual(store.effectiveRawChapter, "ROM.8")

        store.selectChapter("ISA.53")
        XCTAssertEqual(store.currentChapter, "ISA.53")
        XCTAssertEqual(store.effectiveRawChapter, "ROM.8", "Unsynced Raw pane must stay pinned when Reader navigates")

        store.openRefFromRaw("GEN.1.1")
        XCTAssertEqual(store.currentChapter, "GEN.1")
        XCTAssertEqual(store.effectiveRawChapter, "ROM.8", "Tapping a ref in unsynced Raw opens in Reader without moving Raw")

        // Independent Raw chapter navigation does not touch Reader
        XCTAssertTrue(store.stepRawChapter(delta: 1))
        XCTAssertEqual(store.effectiveRawChapter, "ROM.9")
        XCTAssertEqual(store.currentChapter, "GEN.1")
        store.selectRawChapter("ISA.53")
        XCTAssertEqual(store.effectiveRawChapter, "ISA.53")
        XCTAssertEqual(store.currentChapter, "GEN.1")
        XCTAssertEqual(store.annotatedChaptersInActiveRaw, ["ISA.53", "ROM.8"])

        // Explicit openChapterInRaw updates Raw pin without altering Reader while unsynced
        store.openChapterInRaw("ROM.8")
        XCTAssertEqual(store.effectiveRawChapter, "ROM.8")
        XCTAssertEqual(store.currentChapter, "GEN.1")

        // Re-syncing immediately snaps Raw back to Reader's current chapter
        store.toggleSplitSync()
        XCTAssertTrue(store.splitSyncedToReader)
        XCTAssertEqual(store.effectiveRawChapter, "GEN.1")

        // All-scope synced anchor lookup finds exact chapter headers without matching ROM.80
        let sampleScript = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@ISA.53.5\n  note \"Servant\"\n"
        XCTAssertEqual(RawWorkspaceView.firstChapterAnchorLine(forChapter: "ROM.8", in: sampleScript), 3)
        XCTAssertEqual(RawWorkspaceView.firstChapterAnchorLine(forChapter: "ISA.53", in: sampleScript), 6)
        XCTAssertNil(RawWorkspaceView.firstChapterAnchorLine(forChapter: "JHN.3", in: sampleScript))

        // Live Raw -> Reader recompute
        store.selectChapter("ROM.8")
        store.clearSelection()
        store.openPanel = .none
        store.source = "title \"Split Test\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n@ROM.8.2\n  mark blue \"law of the Spirit\"\n  note \"Live edited side by side.\"\n"
        try await Task.sleep(for: .milliseconds(220))
        XCTAssertEqual(store.marksByVerse["ROM.8.2"]?.first?.style, .blue)
        XCTAssertEqual(store.notesByVerse["ROM.8.2"]?.first?.text, "Live edited side by side.")
    }

    @MainActor
    func testLiveSyncNeverInterruptsActiveRawEditingAndThreeWayMergesOnBlur() {
        let store = ReaderStore(corpus: BibleCorpus.shared)
        let origSource = store.source
        let origIsAccount = store.isAccountWorkspace
        let origOrder = store.orderMode
        let origPreset = store.presetId
        defer {
            store.setRawEditorFocused(false)
            store.isAccountWorkspace = origIsAccount
            store.orderMode = origOrder
            store.presetId = origPreset
            store.source = origSource
            store.flushPendingPersistence()
        }

        let base = "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n"
        store.isAccountWorkspace = true
        store.orderMode = .canonical
        store.presetId = "account"
        store.source = base

        // 1. Metadata-only cold-backup broadcast (`leafChanged: false`) must NEVER overwrite active typing
        let typingDraft = base + "\n@ROM.8.2\n  note \"Typing right now\"\n"
        store.source = typingDraft
        let backupStatus = RouteBibleColdBackupStatus(
            configured: true,
            connected: true,
            owner: "dpshde",
            repo: "bible-notes",
            branch: "main",
            path: "study.leaf",
            login: "dpshde",
            dirty: false,
            lastBackedUpAt: 1798428000,
            lastCommitSha: "abc1234",
            nextBackupAt: nil,
            lastError: nil
        )
        store.handleAccountEvent(.syncUpdate(
            rev: 12,
            source: base,
            userId: "u_1",
            userName: "Dylan",
            isSelf: false,
            leafChanged: false,
            stats: nil,
            coldBackup: backupStatus
        ))
        XCTAssertEqual(store.source, typingDraft, "Cold-backup leafChanged=false broadcast must never overwrite local text")
        XCTAssertEqual(store.accountRev, 12)
        XCTAssertEqual(store.coldBackupStatus?.lastCommitSha, "abc1234")

        // 2. While Raw editor is focused, incoming remote edits are deferred (zero mid-typing text/cursor/scroll hijack)
        let remoteEdit = "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  mark blue\n"
        store.source = base
        store.setRawEditorFocused(true)
        store.source = typingDraft
        store.handleAccountEvent(.syncUpdate(
            rev: 13,
            source: remoteEdit,
            userId: "u_1",
            userName: "Dylan",
            isSelf: false,
            leafChanged: true,
            stats: nil,
            coldBackup: nil
        ))
        XCTAssertEqual(store.source, typingDraft, "Incoming syncUpdate while Raw editor is focused must be deferred")

        // Also verify WS reconnect `.snapshot` does not clobber active typing
        store.handleAccountEvent(.snapshot(
            rev: 14,
            source: remoteEdit,
            userId: "u_1",
            userName: "Dylan",
            stats: nil,
            coldBackup: nil
        ))
        XCTAssertEqual(store.source, typingDraft, "Reconnect snapshot while Raw editor is focused must be deferred")

        // 3. When editing ends (`setRawEditorFocused(false)`), deferred remote update 3-way merges BOTH local & remote edits!
        store.setRawEditorFocused(false)
        XCTAssertTrue(store.source.contains("@ROM.8.2"), "Local typing must survive deferred sync merge")
        XCTAssertTrue(store.source.contains("Typing right now"), "Local note prose must survive deferred sync merge")
        XCTAssertTrue(store.source.contains("@JHN.3.16"), "Remote edit must be merged on blur")

        // 4. Rust 3-way merge (`InterleafFFI.mergeLeafForSync`) preserves both local and remote changes
        let merged = InterleafFFI.mergeLeafForSync(local: typingDraft, remote: remoteEdit, base: base)
        XCTAssertTrue(merged.merged.contains("@ROM.8.2"))
        XCTAssertTrue(merged.merged.contains("Typing right now"))
        XCTAssertTrue(merged.merged.contains("@JHN.3.16"))

        // 5. Cursor mapping preserves exact UTF-16 offset across remote inserts above and >50-line shifts
        let before = "by human:dylan\n\n@ROM.8.1\n  note \"Working here\"\n"
        let needle = (before as NSString).range(of: "Working")
        let shiftedPrefix = (1...55).map { "@GEN.1.\($0)\n  mark gold" }.joined(separator: "\n") + "\n\n"
        let after = "by human:dylan\n\n" + shiftedPrefix + "@ROM.8.1\n  note \"Working here\"\n"
        let mapped = RawWorkspaceView.mapCursorAcrossFormat(from: before, cursorUTF16: needle.location, to: after)
        let afterNeedle = (after as NSString).range(of: "Working")
        XCTAssertEqual(mapped, afterNeedle.location, "Cursor must stay pinned to exact character even across >50-line shifts")

        // 6. FastSheetLayoutSpec clamps desktop form sheets safely inside unfolded Apple iPhone Duo (780x720)
        // and routes ConvertPreviewSheet through unified FastSheetHost on all form factors.
        let duoBounds = CGSize(width: 780, height: 720)
        if case .desktopFormSheet(let engraveSize) = FastSheetLayoutSpec.resolve(
            kind: .engraver(EngraveRequest(initialMode: .passage, chapterKey: "ROM.8")),
            isDesktop: true,
            chapterBookChapters: nil,
            compareOpen: false,
            containerSize: duoBounds
        ) {
            XCTAssertLessThanOrEqual(engraveSize.width, duoBounds.width - 48)
            XCTAssertLessThanOrEqual(engraveSize.height, duoBounds.height - 64)
        } else {
            XCTFail("Expected desktopFormSheet on unfolded Apple iPhone Duo")
        }
        if case .desktopFormSheet(let convertSize) = FastSheetLayoutSpec.resolve(
            kind: .convert,
            isDesktop: true,
            chapterBookChapters: nil,
            compareOpen: false,
            containerSize: duoBounds
        ) {
            XCTAssertEqual(convertSize.width, 600)
            XCTAssertEqual(convertSize.height, 640)
        } else {
            XCTFail("ConvertPreviewSheet must resolve to desktopFormSheet on unfolded iPhone Duo / iPad / Mac")
        }
        XCTAssertEqual(
            FastSheetLayoutSpec.resolve(
                kind: .convert,
                isDesktop: false,
                chapterBookChapters: nil,
                compareOpen: false,
                containerSize: CGSize(width: 375, height: 812)
            ),
            .compactBottomSheet
        )
    }

    @MainActor
    func testDockStabilityFontCacheAndSameSlotSheetUpdates() {
        // 1. ScrollDockTracker resists deceleration micro-jitter, single-frame prepend teleports,
        // top overscroll bounce, and rapid oscillation within the cooldown window.
        var tracker = ScrollDockTracker()
        var hidden = false
        tracker.beginDrag(at: 100)
        if let next = tracker.update(newY: 160, maxY: 2000, isUserDriven: true, currentlyHidden: hidden, isActivelyDragging: true, timestamp: 1.0) {
            hidden = next
        }
        XCTAssertTrue(hidden, "Deliberate downward drag >32pt past y=52 must hide dock")

        // Tiny upward height-correction jitter (-18pt) during downward deceleration must NOT flash dock back
        XCTAssertNil(
            tracker.update(newY: 142, maxY: 2000, isUserDriven: true, currentlyHidden: hidden, isActivelyDragging: false, timestamp: 1.5),
            "Deceleration micro-jitter must not reverse dock direction"
        )

        // Immediate upward drag within minToggleInterval cooldown (1.05s - 1.0s < 0.28s) must not flicker
        XCTAssertNil(
            tracker.update(newY: 120, maxY: 2000, isUserDriven: true, currentlyHidden: hidden, isActivelyDragging: true, timestamp: 1.05),
            "Cooldown window must suppress rapid hide/show oscillation"
        )

        // Single-frame layout/prepend teleport (+1800pt) must re-anchor silently without toggling
        tracker.reset(at: 200)
        XCTAssertNil(
            tracker.update(newY: 2000, maxY: 4000, isUserDriven: true, currentlyHidden: false, isActivelyDragging: true, timestamp: 2.0),
            "Single-frame prepend jump >240pt must not trigger dock hide"
        )

        // Top negative rubber-band bounce clamps cleanly to 0 and reveals dock
        XCTAssertEqual(
            tracker.update(newY: -32, maxY: 2000, isUserDriven: true, currentlyHidden: true, isActivelyDragging: true, timestamp: 3.0),
            false
        )
        XCTAssertEqual(tracker.lastY, 0)

        // 2. InterleafFonts returns cached UIFont instances in O(1) without repeated CoreText allocations
        let serifA = InterleafFonts.uiReadingFont(family: .serif, size: 19)
        let serifB = InterleafFonts.uiReadingFont(family: .serif, size: 19)
        XCTAssertTrue(serifA === serifB, "Cached variable UIFont must reuse exact instance")
        let monoA = InterleafFonts.uiMonoFont(14.5, weight: .regular)
        let monoB = InterleafFonts.uiMonoFont(14.5, weight: .regular)
        XCTAssertTrue(monoA === monoB, "Cached HelixMono UIFont must reuse exact instance")

        // 3. RootSheetKind.isSameSlot keeps PassageSheetView in place when extending selection
        let s1 = PassageSelection(anchor: "ROM.8.1", focus: "ROM.8.1", canonical: "ROM.8.1", verses: ["ROM.8.1"], isChapterOrBook: false)
        let s2 = PassageSelection(anchor: "ROM.8.1", focus: "ROM.8.2", canonical: "ROM.8.1-2", verses: ["ROM.8.1", "ROM.8.2"], isChapterOrBook: false)
        XCTAssertNotEqual(RootSheetKind.passage(s1), RootSheetKind.passage(s2))
        XCTAssertTrue(RootSheetKind.passage(s1).isSameSlot(as: .passage(s2)))
        XCTAssertFalse(RootSheetKind.passage(s1).isSameSlot(as: .omnibox))

        // 4. Cached ReaderStore.primaryProposals stays in sync across Raw solo typing & Reader modes
        let store = ReaderStore()
        store.accountGrant = nil
        store.isAccountWorkspace = false
        store.viewMode = .raw
        store.source = "by human:dylan\n\n@ROM.8.1\n  note \"AI draft\" [by ai:gemini-4-neon]\n"
        XCTAssertEqual(store.primaryProposals.count, 1)
        store.source = "by human:dylan\n\n@ROM.8.1\n  note \"Human note\"\n"
        XCTAssertEqual(store.primaryProposals.count, 0)
        store.flushPendingPersistence()
    }

    @MainActor
    func testRawLastTypedRefTrackingAndBlockLookupAcrossOrderModes() {
        let src = """
        title "Personal"
        by human:dylan

        @PSA.58.1
          note: [date 2026-08-27]
            What is a Miktam?

        @ROM.8.28
          mark gold [date 2026-09-01]
          note: [date 2026-09-01]
            All things work together for good.
        """
        let ns = src as NSString
        let miktamRange = ns.range(of: "Miktam")
        XCTAssertEqual(
            RawWorkspaceView.enclosingRefAtCursor(in: src, cursorUTF16: miktamRange.location),
            "PSA.58.1"
        )
        let headerRange = ns.range(of: "Personal")
        XCTAssertNil(RawWorkspaceView.enclosingRefAtCursor(in: src, cursorUTF16: headerRange.location))

        let loc = RawWorkspaceView.refBlockLocation(in: src, canonicalRef: "PSA.58.1")
        XCTAssertEqual(loc?.line, 4)
        XCTAssertTrue((loc?.blockEndUTF16 ?? 0) > miktamRange.location)
        XCTAssertNil(RawWorkspaceView.refBlockLocation(in: src, canonicalRef: "GEN.1.1"))
    }

    func testRawChainsResolveToRouteBibleChainURLAndHighlightLink() {
        let seedURL = BibleCanon.routeBibleChainURL(
            refs: ["GEN.3.15", "ISA.53.5", "GAL.4.4", "ROM.8.3", "REV.12.9"],
            name: "Seed of the Woman",
            rel: "fulfills"
        )
        XCTAssertNotNil(seedURL)
        XCTAssertEqual(seedURL?.host, "route.bible")
        XCTAssertEqual(seedURL?.path, "/gen.3.15,isa.53.5,gal.4.4,rom.8.3,rev.12.9")
        let comps = seedURL.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        XCTAssertTrue(comps?.queryItems?.contains(where: { $0.name == "read" }) == true)
        XCTAssertEqual(comps?.queryItems?.first(where: { $0.name == "chain" })?.value, "Seed of the Woman")
        XCTAssertEqual(comps?.queryItems?.first(where: { $0.name == "rel" })?.value, "fulfills")

        // Default rel "see" omits rel param
        let seeURL = BibleCanon.routeBibleChainURL(
            refs: ["GEN.12.1-3", "GAL.3.8"],
            name: "Covenant Promise",
            rel: "see"
        )
        let seeComps = seeURL.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        XCTAssertNil(seeComps?.queryItems?.first(where: { $0.name == "rel" }))

        let leaf = """
        title "Chain Test"
        v11n eng
        by human:dylan

        chain "Seed of the Woman" [rel fulfills]
          GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
        """
        let ns = leaf as NSString
        let titleRange = ns.range(of: "Seed of the Woman")
        XCTAssertNotEqual(titleRange.location, NSNotFound)
        XCTAssertEqual(LeafHighlighter.urlAtUTF16Offset(titleRange.location + 3, in: leaf), seedURL)

        let storage = NSTextStorage(string: leaf)
        LeafHighlighter.applyHighlightingInPlace(to: storage, palette: .paper)
        let linkedURL = storage.attribute(LeafHighlighter.urlLinkKey, at: titleRange.location + 3, effectiveRange: nil) as? URL
        XCTAssertEqual(linkedURL, seedURL)
    }
}
