import XCTest
@testable import InterleafRaw

@MainActor
final class InterleafRawTests: XCTestCase {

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
            size: CGSize(width: 780, height: 844)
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

    @MainActor
    func testFirstChapterPrefersExplicitChapterOverBookNote() {
        let doc = RawFFI.parseDocument(RawStore.starterLeaf)
        XCTAssertEqual(RawStore.firstChapter(in: doc), "ROM.8")
    }

    func testETagRevisionParsing() {
        XCTAssertEqual(RawStore.parseETagRev("\"42\""), 42)
        XCTAssertEqual(RawStore.parseETagRev("W/\"7\""), 7)
        XCTAssertNil(RawStore.parseETagRev(nil))
    }
}
