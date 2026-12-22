import Foundation
import InterleafCore
import XCTest

final class InterleafCoreTests: XCTestCase {
    private func repoRoot() -> URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // InterleafCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // swift
            .deletingLastPathComponent() // packages
            .deletingLastPathComponent() // repo root
    }

    func testConformanceVectorsV01() throws {
        let vectorsURL = repoRoot().appendingPathComponent("vectors/v0.1.json")
        let data = try Data(contentsOf: vectorsURL)
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])

        // 1. Refs
        let refs = try XCTUnwrap(root["refs"] as? [[String: Any]])
        XCTAssertGreaterThan(refs.count, 10)
        for r in refs {
            let input = try XCTUnwrap(r["input"] as? String)
            let invalid = (r["invalid"] as? Bool) ?? false
            let parsed = InterleafCore.parseRef(input)
            if invalid {
                XCTAssertNil(parsed, "expected invalid ref for \(input)")
            } else {
                let expectedCanonical = try XCTUnwrap(r["canonical"] as? String)
                let expectedLabel = try XCTUnwrap(r["label"] as? String)
                XCTAssertEqual(parsed?.canonical, expectedCanonical, "ref \(input)")
                XCTAssertEqual(InterleafCore.humanRefLabel(expectedCanonical), expectedLabel, "label \(input)")
            }
        }

        // 2. Documents + formatter idempotency
        let docs = try XCTUnwrap(root["documents"] as? [[String: Any]])
        XCTAssertGreaterThan(docs.count, 10)
        for d in docs {
            let id = (d["id"] as? String) ?? "?"
            let source = try XCTUnwrap(d["source"] as? String)
            let expectErrors = (d["expectErrors"] as? [String]) ?? []
            let expectWarnings = (d["expectWarnings"] as? [String]) ?? []
            let parsed = InterleafCore.parseDocument(source)
            let actualErrors = parsed.diagnostics.filter { $0.severity == "error" }.map(\.code)
            let actualWarnings = parsed.diagnostics.filter { $0.severity == "warning" }.map(\.code)
            for code in expectErrors {
                XCTAssertTrue(actualErrors.contains(code), "doc \(id) missing error \(code)")
            }
            for code in expectWarnings {
                XCTAssertTrue(actualWarnings.contains(code), "doc \(id) missing warning \(code)")
            }
            if expectErrors.isEmpty {
                XCTAssertTrue(actualErrors.isEmpty, "doc \(id) unexpected errors: \(actualErrors)")
                let fmt1 = InterleafCore.formatDocument(source)
                let fmt2 = InterleafCore.formatDocument(fmt1)
                XCTAssertEqual(fmt1, fmt2, "doc \(id) formatter not idempotent")
            }
            if let expectArtifacts = d["expectArtifacts"] as? Int {
                XCTAssertEqual(parsed.artifacts.count, expectArtifacts, "doc \(id) artifact count")
            }
        }

        // 3. Queries
        let queryFixture = try XCTUnwrap(root["queryFixture"] as? String)
        let queries = try XCTUnwrap(root["queries"] as? [[String: Any]])
        var ranQueries = 0
        for q in queries {
            if q["shorthand"] != nil { continue }
            let queryStr = (q["query"] as? String) ?? ""
            let expectError = (q["expectError"] as? Bool) ?? false
            if queryStr.hasPrefix("verses ") && !expectError { continue }
            ranQueries += 1
            let out = InterleafCore.evaluateQueryJSON(queryStr, source: queryFixture)
            let obj = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(out.utf8)) as? [String: Any])
            let ok = (obj["ok"] as? Bool) ?? false
            if expectError {
                XCTAssertFalse(ok, "query \(queryStr) should fail")
            } else {
                XCTAssertTrue(ok, "query \(queryStr) failed: \(obj["error"] ?? "")")
                if let expectCount = q["expectCount"] as? Int {
                    let items = (obj["items"] as? [Any]) ?? []
                    XCTAssertEqual(items.count, expectCount, "query \(queryStr) count")
                }
            }
        }
        XCTAssertGreaterThanOrEqual(ranQueries, 23)

        // 4. Phrase matches
        let phraseMatches = try XCTUnwrap(root["phraseMatches"] as? [[String: Any]])
        for pm in phraseMatches {
            let id = (pm["id"] as? String) ?? "?"
            let text = try XCTUnwrap(pm["text"] as? String)
            let quote = try XCTUnwrap(pm["quote"] as? String)
            let all = (pm["all"] as? Bool) ?? false
            let expectSpans = try XCTUnwrap(pm["expectSpans"] as? [[String: Int]])
            let got = InterleafCore.findPhraseSpans(in: text, quote: quote, all: all)
            XCTAssertEqual(got.count, expectSpans.count, "phrase \(id) count")
            for (g, e) in zip(got, expectSpans) {
                XCTAssertEqual(g.start, e["start"], "phrase \(id) start")
                XCTAssertEqual(g.end, e["end"], "phrase \(id) end")
            }
        }
    }

    func testCanonMutationsMergeAndScopedConvert() {
        XCTAssertEqual(InterleafCore.booksCatalog.count, 85)
        XCTAssertEqual(InterleafCore.engVerseCounts.count, 85)
        XCTAssertEqual(InterleafCore.engMaxVerse(book: "MAT", chapter: 12), 50)
        XCTAssertNil(InterleafCore.engMaxVerse(book: "MAT", chapter: 29))
        XCTAssertEqual(InterleafCore.expandRef("ROM.8.1-2"), ["ROM.8.1", "ROM.8.2"])
        XCTAssertTrue(InterleafCore.refInScope("ROM.8.1", scope: "NT"))
        XCTAssertEqual(InterleafCore.normalizeTag("  #Study/John:3! "), "#study-john-3")
        XCTAssertEqual(InterleafCore.compareRefs("GEN.1.1", "REV.22.21"), -1)
        XCTAssertEqual(InterleafCore.buildVerseRange(anchor: "ROM.8.2", focus: "ROM.8.1").canonical, "ROM.8.1-2")
        XCTAssertNil(InterleafCore.validateWhere("ref in ROM.8"))
        XCTAssertEqual(InterleafCore.liftQuery("all where ref in ROM.8"), "artifacts where ref in ROM.8")
        XCTAssertFalse(InterleafCore.parseQueryPartsJSON("artifacts where ref in ROM.8").isEmpty)

        let loaded = InterleafCore.loadCorpus([
            CorpusVerse(ref: "ROM.8.1", text: "Therefore, there is now no condemnation for those who are in Christ Jesus.", strongs: ["G2631", "G4151"]),
            CorpusVerse(ref: "ROM.8.2", text: "For in Christ Jesus the law of the Spirit of life set you free.", strongs: ["G4151"]),
        ])
        XCTAssertEqual(loaded, 2)

        let ruleDoc = """
        by human:dylan

        rule "Spirit"
          where ref in ROM.8 and strongs = G4151
          mark gold #pneuma
        """
        XCTAssertTrue(InterleafCore.evaluateRulesJSON(source: ruleDoc).contains("ROM.8.1"))
        XCTAssertTrue(InterleafCore.applyTagRulesJSON(source: ruleDoc).contains("rules"))
        let qOut = InterleafCore.evaluateQueryJSON("artifacts", source: ruleDoc)
        XCTAssertTrue(qOut.contains("\"ok\": true") || qOut.contains("\"ok\":true"))

        let mutated = InterleafCore.applyMutation([
            "op": "applyGuiMark",
            "source": "by human:dylan\n",
            "ref": "ROM.8.1",
            "style": "gold",
            "actor": "human:dylan",
            "date": "2026-12-20",
        ])
        XCTAssertTrue(mutated.contains("@ROM.8.1\n  mark gold"))
        XCTAssertTrue(InterleafCore.canonicalizeDocument(mutated).contains("@ROM.8.1"))
        XCTAssertTrue(InterleafCore.safeCanonicalizeDocument(mutated).contains("@ROM.8.1"))
        XCTAssertTrue(InterleafCore.orderDocument(mutated, mode: "canonical").contains("@ROM.8.1"))
        XCTAssertEqual(InterleafCore.mergeDocuments([(name: "a.leaf", source: mutated)]).artifacts.count, 1)
        XCTAssertEqual(InterleafCore.combineDocuments([(name: "a.leaf", source: mutated)]).filesMerged, 1)

        let baseDoc = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n"
        let localDel = "by human:dylan\n\n@ROM.8.1\n  mark gold\n"
        let remoteAdd = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n  note:\n    Remote note\n"
        let merged = InterleafCore.mergeForSync(local: localDel, remote: remoteAdd, base: baseDoc)
        XCTAssertTrue(merged.merged.contains("Remote note"))
        XCTAssertFalse(merged.merged.contains("mark blue"))
        XCTAssertTrue(InterleafCore.hasSemanticChanges(before: baseDoc, after: merged.merged))
        let pair = InterleafCore.prepareSemanticDiffPair(before: baseDoc, after: merged.merged)
        XCTAssertFalse(pair.after.isEmpty)
        XCTAssertTrue(InterleafCore.describeCommit(before: baseDoc, after: merged.merged).hasChanges)
        XCTAssertFalse(InterleafCore.resolveCommitMessage(before: baseDoc, after: merged.merged).isEmpty)

        let imported = InterleafCore.importToLeaf(
            content: "Reference,Note,Tags\nROM.8.1,No condemnation,#justification\n",
            options: ["format": "csv", "by": "human:dylan"]
        )
        XCTAssertEqual(imported.importedNotes, 1)
        XCTAssertTrue(InterleafCore.exportMarkdown(imported.source).contains("Romans 8:1"))
        XCTAssertTrue(InterleafCore.exportHTML(imported.source).lowercased().contains("<html"))
        XCTAssertTrue(InterleafCore.exportCSV(imported.source).contains("ROM.8.1"))
        XCTAssertTrue(InterleafCore.exportJSON(imported.source).contains("ROM.8.1"))

        let tinyPdf = Data(
            ("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
            + "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
            + "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n"
            + "xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n"
            + "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n").utf8
        )
        let stampedPdf = InterleafCore.embedLeafContainer(imported.source, in: tinyPdf, filename: "notes.leaf")
        XCTAssertTrue(stampedPdf.ok)
        XCTAssertEqual(stampedPdf.format, "pdf")
        if let outBytes = stampedPdf.data {
            let extracted = InterleafCore.extractLeafContainer(from: outBytes)
            XCTAssertTrue(extracted.ok)
            XCTAssertEqual(extracted.format, "pdf")
            XCTAssertEqual(extracted.leaf, imported.source)
            XCTAssertEqual(extracted.filename, "notes.leaf")
        } else {
            XCTFail("Expected stamped PDF bytes")
        }

        XCTAssertTrue(InterleafCore.validateProposal("by human:dylan\n@ROM.8.1\n  note: [via tool:capture]\n    Note.\n").ok)
        XCTAssertFalse(InterleafCore.completeLeaf(["mode": "script", "text": "@ROM.8.1\n  m", "cursor": 12, "manual": true]).context.isEmpty)
        XCTAssertTrue(InterleafCore.registerLayer(key: "swift-test", source: "by source:test\n@ROM.8.1\n  note:\n    Overlay.\n"))
        XCTAssertEqual(InterleafCore.queryLayer(["op": "hasLayer", "layerKey": "swift-test"]), "1")
        XCTAssertFalse(InterleafCore.buildLeafAtlasJSON(["source": mutated]).isEmpty)

        // Scoped format & scoped draft conversion
        let scopedFull = """
        by human:dylan
        date 2026-12-18

        @GEN.1.1
          mark   gold   #z #a

        @HAG.1.14
          mark gold [by human:dylan, date 2026-12-18]
          :::
          Sermon takeaway on stirred spirits
          :::
        @HAG.1.1
          mark   blue   #b #a
        """
        let hagSlice = """
        @HAG.1.14
          mark gold [by human:dylan, date 2026-12-18]
          :::
          Sermon takeaway on stirred spirits
          :::
        @HAG.1.1
          mark   blue   #b #a
        """
        let sfmt = InterleafCore.formatScoped(fullSource: scopedFull, sliceText: hagSlice, mode: "canonical")
        XCTAssertTrue(sfmt.changed)
        XCTAssertTrue(sfmt.hasConvertDrafts)
        XCTAssertFalse(sfmt.text.contains("by human:dylan"))
        XCTAssertTrue(sfmt.text.hasPrefix("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14"))

        let conv = InterleafCore.convertDraftBlocks(
            source: hagSlice,
            today: "2026-12-21",
            hint: "#sermon",
            headerSource: scopedFull
        )
        XCTAssertTrue(conv.changed)
        XCTAssertEqual(conv.convertedBlocks, 1)
        XCTAssertTrue(conv.preview.contains("#sermon"))
        XCTAssertFalse(conv.source.hasPrefix("by "))
    }
}
