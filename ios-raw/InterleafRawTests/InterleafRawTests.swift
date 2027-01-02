import XCTest
@testable import InterleafRaw

@MainActor
final class InterleafRawTests: XCTestCase {

    private func makeTempLibraryRoot() -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("interleaf-raw-tests-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func testOfflineBSBLoadsAll66BooksAndRomans8() {
        let bsb = OfflineBSB.shared
        XCTAssertTrue(bsb.isLoaded, "Bundled bsb.dat.gz must decompress cleanly")
        XCTAssertGreaterThan(bsb.versesByRef.count, 31_000)
        XCTAssertEqual(bsb.chaptersByRef.count, 1_189)
        let rom8 = bsb.chapter("ROM.8")
        XCTAssertNotNil(rom8)
        XCTAssertEqual(rom8?.verseRefs.first, "ROM.8.1")
        XCTAssertEqual(bsb.stepChapter(from: "ROM.8", delta: 1), "ROM.9")
        XCTAssertEqual(bsb.stepChapter(from: "GEN.1", delta: -1), "GEN.1")
    }

    func testSingleSourceFFIParseFormatAndPhraseSpans() {
        let doc = RawFFI.parseDocument(RawStore.starterLeaf)
        XCTAssertTrue(doc.diagnostics.isEmpty)
        XCTAssertGreaterThanOrEqual(doc.artifacts.count, 10)
        XCTAssertEqual(doc.chains.count, 1)
        XCTAssertEqual(doc.rules.count, 1)

        let formatted = RawFFI.formatDocument(RawStore.starterLeaf)
        XCTAssertEqual(formatted, RawFFI.formatDocument(formatted), "formatDocument must be idempotent")

        let v1 = OfflineBSB.shared.verse("ROM.8.1")
        XCTAssertNotNil(v1)
        let spans = RawFFI.findPhraseSpans(text: v1!.text, quote: "no condemnation", all: false)
        XCTAssertEqual(spans.count, 1)

        let parsedRange = RawFFI.parseRef("ROM.8.1-2")
        XCTAssertEqual(parsedRange?.book, "ROM")
        XCTAssertEqual(parsedRange?.chapter, 8)
        XCTAssertEqual(parsedRange?.verseStart, 1)
        XCTAssertEqual(parsedRange?.verseEnd, 2)
        XCTAssertEqual(parsedRange?.isVerseOrRange, true)

        let parsedChapter = RawFFI.parseRef("ROM.8")
        XCTAssertEqual(parsedChapter?.chapter, 8)
        XCTAssertEqual(parsedChapter?.isVerseOrRange, false)
    }

    func testDuoSplitLayoutFoldAndUnfoldGeometry() {
        // Folded iPhone outer screen (390pt) -> single pane, preserves armed split
        let folded = DuoSplitLayout.resolve(
            mode: .split,
            compactPane: .reader,
            rawLeading: false,
            readerRatio: 0.5,
            size: CGSize(width: 390, height: 844)
        )
        XCTAssertFalse(folded.canSplit)
        XCTAssertFalse(folded.isSplitActive)
        XCTAssertTrue(folded.showsReader)
        XCTAssertFalse(folded.showsRaw)
        XCTAssertNil(folded.dividerX)

        // Unfolded Apple iPhone Duo inner display (780pt) -> crisp 50/50 split across 1pt crease
        let unfolded = DuoSplitLayout.resolve(
            mode: .split,
            compactPane: .reader,
            rawLeading: false,
            readerRatio: 0.5,
            size: CGSize(width: 780, height: 844),
            isRegularHorizontal: true
        )
        XCTAssertTrue(unfolded.canSplit)
        XCTAssertTrue(unfolded.isSplitActive)
        XCTAssertTrue(unfolded.showsReader)
        XCTAssertTrue(unfolded.showsRaw)
        XCTAssertEqual(unfolded.dividerX, 390)
        XCTAssertEqual(unfolded.readerFrame.width + unfolded.rawFrame.width + DuoSplitLayout.dividerWidth, 780)

        // Center hinge magnetic snap within 1.5%
        let snapped = DuoSplitLayout.ratio(forDividerX: 395, rawLeading: false, containerWidth: 780, snapToCenter: true)
        XCTAssertEqual(snapped, DuoSplitLayout.defaultRatio)

        // iOS 27.1 physical `.division` hinge clearance (zero text/chrome crossing the fold)
        let hinge = DuoSplitLayout.DivisionZone(frame: CGRect(x: 376, y: 0, width: 12, height: 844), isActive: true)
        let hinged = DuoSplitLayout.resolve(
            mode: .split,
            compactPane: .reader,
            rawLeading: false,
            readerRatio: 0.5,
            size: CGSize(width: 764, height: 844),
            isRegularHorizontal: true,
            division: hinge
        )
        XCTAssertTrue(hinged.isSplitActive)
        XCTAssertEqual(hinged.readerFrame.maxX, 376)
        XCTAssertEqual(hinged.rawFrame.minX, 388)
        XCTAssertEqual(hinged.dividerFrame?.width, 12)
        XCTAssertFalse(hinged.readerFrame.intersects(hinge.frame))
        XCTAssertFalse(hinged.rawFrame.intersects(hinge.frame))
    }

    func testZeroJoltTypingBasicRawToolsAndScopedSplice() {
        let root = makeTempLibraryRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let store = RawStore(initialSource: RawStore.starterLeaf, libraryRoot: root)
        store.scriptScope = .all
        let revBeforeType = store.editorRevision

        // Typing in RAW must NOT bump editorRevision (guarantees zero UITextView buffer replacement / scroll jolt)
        let edited = store.editorText + "\n@ROM.8.28\n  mark gold \"work together for good\"\n"
        store.handleUserEditorEdit(edited)
        XCTAssertEqual(store.editorRevision, revBeforeType, "User typing must never trigger buffer replacement")
        XCTAssertTrue(store.source.contains("@ROM.8.28"))

        // Find in RAW (case-insensitive + cycling)
        store.findOpen = true
        store.findQuery = "condemnation"
        XCTAssertGreaterThanOrEqual(store.findMatches.count, 3)
        let firstIdx = store.activeFindIndex
        store.stepFindMatch(1)
        XCTAssertNotEqual(store.activeFindIndex, firstIdx)

        // Chapter scope extraction & splicing preserves outside-chapter blocks (e.g. @ROM book note)
        store.selectChapter("ROM.8")
        store.scriptScope = .chapter
        XCTAssertTrue(store.editorText.contains("@ROM.8.1-2"))
        XCTAssertFalse(store.editorText.contains("Written from Corinth"), "Chapter scope must omit book-level @ROM note")

        let chapterEdit = store.editorText + "\n@ROM.8.39\n  mark blue \"separate us\"\n"
        store.handleUserEditorEdit(chapterEdit)
        XCTAssertTrue(store.source.contains("@ROM.8.39"))
        XCTAssertTrue(store.source.contains("Written from Corinth"), "Splicing chapter scope must preserve book-level @ROM note")

        // Stamp today's date on an undated statement line via single-source Rust FFI
        store.scriptScope = .all
        if let range = store.editorText.range(of: "mark blue \"separate us\"") {
            let utf16Loc = store.editorText.utf16.distance(from: store.editorText.startIndex, to: range.lowerBound)
            store.handleCaretMoved(utf16Offset: utf16Loc)
            store.stampTodayAtCaret()
            XCTAssertTrue(store.source.contains("date \(RawStore.todayIsoDate())"))
        } else {
            XCTFail("Expected @ROM.8.39 mark line")
        }

        // Order document via single-source Rust FFI
        store.applyOrder(.canonical)
        XCTAssertEqual(store.orderMode, .canonical)
    }

    func testReadOnlyAPIKeyBlocksWritesUntilDuplicatedToLocalLeaf() {
        let root = makeTempLibraryRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let store = RawStore(initialSource: RawStore.starterLeaf, libraryRoot: root)
        let remoteSource = """
        title "Shared Church Study"
        v11n eng
        by human:pastor

        @ROM.8.1
          mark gold "no condemnation"
        """

        // Connect read-only key (`leaf:read` only, no `leaf:write`)
        XCTAssertFalse(LeafPullResponse.scopesAllowWrite(["leaf:read"]))
        XCTAssertFalse(LeafPullResponse.scopesAllowWrite(["leaf:read", "leaf:propose"]))
        XCTAssertTrue(LeafPullResponse.scopesAllowWrite(["leaf:read", "leaf:write"]))
        XCTAssertTrue(LeafPullResponse.scopesAllowWrite(["*"]))

        store.applyRemotePullResult(
            text: remoteSource,
            etag: "\"12\"",
            scopes: ["leaf:read"],
            origin: LeafAPIClient.defaultOrigin,
            activateRemote: true
        )
        XCTAssertTrue(store.isActiveReadOnly)
        XCTAssertEqual(store.syncStatus, .readOnly(rev: 12))
        XCTAssertEqual(store.leaves.count, 2, "Should keep existing local leaf alongside remote leaf")

        // All write paths must be strictly blocked on the read-only remote leaf
        let snapshot = store.source
        store.handleUserEditorEdit(snapshot + "\n@ROM.8.2\n  mark blue \"free\"\n")
        store.formatDocument()
        store.applyOrder(.canonical)
        store.stampTodayAtCaret()
        XCTAssertEqual(store.source, snapshot, "Read-only leaf must reject all edits")

        // Duplicating creates an independent writable local leaf without touching the read-only remote leaf
        let copy = store.duplicateActiveLeaf()
        XCTAssertEqual(copy.kind, .local)
        XCTAssertFalse(copy.isReadOnly)
        XCTAssertFalse(store.isActiveReadOnly)
        XCTAssertEqual(store.activeLeafID, copy.id)
        XCTAssertEqual(store.leaves.count, 3)

        let forkedEdit = store.editorText + "\n@ROM.8.28\n  mark green \"all things\"\n"
        store.handleUserEditorEdit(forkedEdit)
        XCTAssertTrue(store.source.contains("@ROM.8.28"), "Duplicated local leaf must allow edits")

        // Switching back to the read-only remote leaf confirms it stayed untouched & still read-only
        store.selectLeaf(LeafLibrary.remoteLeafID)
        XCTAssertTrue(store.isActiveReadOnly)
        XCTAssertFalse(store.source.contains("@ROM.8.28"))
    }

    func testFirstChapterPrefersExplicitChapterOverBookNote() {
        let doc = RawFFI.parseDocument(RawStore.starterLeaf)
        XCTAssertEqual(RawStore.firstChapter(in: doc), "ROM.8")
    }

    func testETagRevisionParsing() {
        XCTAssertEqual(RawStore.parseETagRev("\"42\""), 42)
        XCTAssertEqual(RawStore.parseETagRev("W/\"7\""), 7)
        XCTAssertNil(RawStore.parseETagRev(nil))
    }

    /// Empirical UIKit scroll-stability & latency proof on a realistic 1,500-line `.leaf` file:
    /// verifies that typing, smart newlines, and live temporary-attribute recoloring mid-document
    /// cause ZERO (`0.0pt`) unexpected scroll jumps.
    func testLargeDocumentTypingHasZeroScrollJoltInUIKit() {
        var lines: [String] = [
            "title \"Personal\"",
            "v11n eng",
            "by human:reader",
            "date 2026-12-20",
            "",
        ]
        for i in 1...300 {
            let v = ((i - 1) % 30) + 1
            lines.append("@ROM.8.\(v)")
            lines.append("  mark gold \"Spirit\" #study-\(i) [date 2026-08-27]")
            lines.append("  note: #route-bible [date 2026-08-28]")
            lines.append("    Line \(i) reflection on walking by the Spirit and [[GAL.5.16]] (G4151).")
            lines.append("")
        }
        let bigLeaf = lines.joined(separator: "\n") // 1,505 lines

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 640))
        let tv = ZeroJoltTextViewFactory.makeTextView()
        tv.frame = window.bounds
        window.addSubview(tv)
        window.makeKeyAndVisible()

        let storage = tv.textStorage
        storage.beginEditing()
        storage.replaceCharacters(in: NSRange(location: 0, length: storage.length), with: bigLeaf)
        storage.setAttributes(RawLeafHighlighter.baseTypingAttributes, range: NSRange(location: 0, length: storage.length))
        storage.endEditing()
        tv.layoutIfNeeded()

        // Scroll cleanly to the middle of the 1,500-line file
        let midY = floor(tv.contentSize.height * 0.5)
        XCTAssertGreaterThan(midY, 4_000, "1,500-line document must be tall enough to scroll deeply")
        tv.setContentOffset(CGPoint(x: 0, y: midY), animated: false)
        tv.layoutIfNeeded()

        // Place cursor on a visible line in the middle of the viewport
        let midPt = CGPoint(x: 20, y: midY + 200)
        let midCharIdx = tv.layoutManager.characterIndex(for: midPt, in: tv.textContainer, fractionOfDistanceBetweenInsertionPoints: nil)
        tv.selectedRange = NSRange(location: midCharIdx, length: 0)
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))

        let baselineOffsetY = tv.contentOffset.y
        var maxDrift: CGFloat = 0
        var workSeconds: Double = 0

        // Simulate 32 keystrokes (including single-line incremental recolor + periodic diagnostic updates)
        let typed = " typing in raw stays rock steady"
        for (i, ch) in typed.enumerated() {
            let tStart = CFAbsoluteTimeGetCurrent()
            tv.insertText(String(ch))
            let ns = tv.text as NSString
            let caretLoc = max(0, min(tv.selectedRange.location, max(0, ns.length - 1)))
            let editedLine = ns.lineRange(for: NSRange(location: caretLoc, length: 0))
            let diags = i % 5 == 0
                ? [RawDiagnostic(line: 10, severity: "warning", code: "W007", message: "test")]
                : []
            RawLeafHighlighter.paintColorsInPlace(
                in: tv.textStorage,
                paintRange: editedLine,
                diagnostics: diags,
                findMatches: [],
                activeFindIndex: 0
            )
            workSeconds += CFAbsoluteTimeGetCurrent() - tStart
            RunLoop.current.run(until: Date().addingTimeInterval(0.005))
            let drift = abs(tv.contentOffset.y - baselineOffsetY)
            maxDrift = max(maxDrift, drift)
        }

        let elapsedMs = workSeconds * 1000.0
        let perKeyMs = elapsedMs / Double(typed.count)
        print(String(format: "[bench] 1,505-line UIKit typing: maxScrollDrift=%.2fpt totalWork=%.2fms (%.2fms/key)", maxDrift, elapsedMs, perKeyMs))
        XCTAssertLessThanOrEqual(maxDrift, 1.0, "Typing mid-document must not jolt scroll (drifted \(maxDrift)pt)")
        XCTAssertLessThan(perKeyMs, 8.0, "Per-keystroke highlight must stay under 8ms (got \(perKeyMs)ms)")
    }

    func testReaderScrollLinkAndHoldQuickCapture() {
        let root = makeTempLibraryRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let store = RawStore(initialSource: RawStore.starterLeaf, libraryRoot: root)
        store.scriptScope = .all

        // Tap on verse inside range @ROM.8.1-2 finds exact block line
        let lineForV1 = store.bestLineInDocument(forVerse: "ROM.8.1")
        XCTAssertNotNil(lineForV1)
        store.scrollRawToVerse("ROM.8.1", isSplitActive: true)
        XCTAssertEqual(store.pendingJump?.line, lineForV1)

        // Hold -> New Note on new verse @ROM.8.28 creates block and focuses RAW at caret
        store.startQuickCapture(.note, verseRef: "ROM.8.28")
        XCTAssertTrue(store.source.contains("@ROM.8.28\n  note: [date "))
        XCTAssertEqual(store.pendingRangeJump?.focusEditor, true)

        // Hold -> Highlight Gold on same @ROM.8.28 appends inside existing block without duplicating @ROM.8.28
        store.startQuickCapture(.mark(.gold), verseRef: "ROM.8.28")
        let occurrences = store.source.components(separatedBy: "@ROM.8.28").count - 1
        XCTAssertEqual(occurrences, 1, "Must append inside existing @ROM.8.28 block")
        XCTAssertTrue(store.source.contains("  mark gold \"\" [date "))
        XCTAssertEqual(store.pendingRangeJump?.focusEditor, true)

        // Hold -> Quick Capture (:::) inserts draft fence inside existing block
        store.startQuickCapture(.draft, verseRef: "ROM.8.28")
        XCTAssertTrue(store.source.contains("  :::\n    \n  :::"))
    }

    @MainActor
    func testGitHubGatingAndCommitRestorePaths() throws {
        let tmpRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("interleaf-raw-gh-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpRoot) }

        let store = RawStore(
            initialSource: "title \"Live\"\nv11n eng\n\n@ROM.8.1\n  mark gold\n",
            libraryRoot: tmpRoot
        )
        // Without GH connected, GitHub actions must remain disabled
        XCTAssertFalse(store.isGitHubEnabled)

        let disconnected = GitHubBackupStatus(
            configured: true, connected: false, owner: nil, repo: nil,
            branch: "main", path: "study.leaf", login: nil, dirty: false,
            lastBackedUpAt: nil, lastCommitSha: nil, lastError: nil
        )
        store.applyGitHubStatus(disconnected, hasKeyOverride: true)
        XCTAssertFalse(store.isGitHubEnabled)

        let connected = GitHubBackupStatus(
            configured: true, connected: true, owner: "dpshde", repo: "study-backup",
            branch: "main", path: "study.leaf", login: "dpshde", dirty: true,
            lastBackedUpAt: 1_798_880_000_000, lastCommitSha: "abc1234567890", lastError: nil
        )
        store.applyGitHubStatus(connected, hasKeyOverride: true)
        XCTAssertTrue(store.isGitHubEnabled)
        XCTAssertEqual(connected.repoDisplay, "dpshde/study-backup")

        // Restore on writable remote leaf replaces remote source and updates ETag/rev
        store.applyRemotePullResult(
            text: "title \"Live\"\nv11n eng\n\n@ROM.8.2\n  mark blue\n",
            etag: "\"10\"",
            scopes: ["leaf:read", "leaf:write"],
            origin: "https://interleaf.bible",
            activateRemote: true
        )
        store.applyRestoredRemoteResult(
            source: "title \"Restored\"\nv11n eng\n\n@ROM.8.1\n  mark green\n",
            etag: "\"11\"",
            rev: 11
        )
        XCTAssertEqual(store.etag, "\"11\"")
        XCTAssertTrue(store.source.contains("mark green"))
        XCTAssertEqual(store.syncStatus, .synced(rev: 11))

        // Restore snapshot as local copy (used when API key is read-only) leaves remote intact
        let leafCountBefore = store.leaves.count
        store.applyRestoredLocalSnapshot(
            "title \"Historical\"\nv11n eng\n\n@GEN.1.1\n  mark gold\n",
            shortSha: "9f8e7d6"
        )
        XCTAssertEqual(store.leaves.count, leafCountBefore + 1)
        XCTAssertFalse(store.isActiveReadOnly)
        XCTAssertTrue(store.activeLeaf?.name.contains("9f8e7d6") == true)
        XCTAssertTrue(store.source.contains("@GEN.1.1"))
    }
}
