import CoreGraphics
import Foundation
import UIKit

// MARK: - Trimmed 6-Option Old Growth Engraver Model

enum EngraveMode: String, CaseIterable, Identifiable, Sendable {
    case passage
    case note
    case chapter
    case label

    var id: String { rawValue }

    var label: String {
        switch self {
        case .passage: return "Passage"
        case .note: return "Note"
        case .chapter: return "Chapter"
        case .label: return "Label"
        }
    }
}

enum EngraveTheme: String, CaseIterable, Identifiable, Codable, Sendable {
    case vermilion
    case paper
    case ink

    var id: String { rawValue }

    var label: String {
        switch self {
        case .vermilion: return "Vermilion"
        case .paper: return "Paper"
        case .ink: return "Ink"
        }
    }

    var swatchHex: UInt32 {
        switch self {
        case .vermilion: return 0xC33D29
        case .paper: return 0xFAF8F1
        case .ink: return 0x1B1A18
        }
    }

    var scriptureLabelTheme: ScriptureLabelTheme {
        switch self {
        case .vermilion: return .vermilion
        case .paper: return .paper
        case .ink: return .ink
        }
    }
}

enum EngraveShape: String, CaseIterable, Identifiable, Codable, Sendable {
    case fit
    case portrait
    case square
    case story
    case slide

    var id: String { rawValue }

    var label: String {
        switch self {
        case .fit: return "Fit"
        case .portrait: return "4:5"
        case .square: return "1:1"
        case .story: return "Story"
        case .slide: return "Slide"
        }
    }

    var logicalWidth: CGFloat {
        self == .slide ? 960 : 600
    }

    /// Fixed logical height in card points, or `nil` for auto-height `Fit` sheet.
    var logicalHeight: CGFloat? {
        switch self {
        case .fit: return nil
        case .portrait: return 750
        case .square: return 600
        case .story: return 1066
        case .slide: return 540
        }
    }
}

struct EngraveOptions: Codable, Equatable, Sendable {
    var theme: EngraveTheme = .vermilion
    var shape: EngraveShape = .portrait
    var showScripture: Bool = true
    var showTags: Bool = true
    var showAuthor: Bool = true
    var includeAi: Bool = false

    static let `default` = EngraveOptions()
    private static let prefsKey = "interleaf.ios.engraver.v1"

    static func loadSaved() -> EngraveOptions {
        guard let data = UserDefaults.standard.data(forKey: prefsKey),
              let decoded = try? JSONDecoder().decode(EngraveOptions.self, from: data)
        else {
            return .default
        }
        return decoded
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(data, forKey: Self.prefsKey)
        }
    }
}

struct EngraveRequest: Equatable, Identifiable, Sendable {
    let id = UUID()
    let initialMode: EngraveMode
    let chapterKey: String
    let noteId: String?
    let passageStartVerse: Int?
    let passageEndVerse: Int?
    let labelQuery: String?

    init(
        initialMode: EngraveMode,
        chapterKey: String,
        noteId: String? = nil,
        passageStartVerse: Int? = nil,
        passageEndVerse: Int? = nil,
        labelQuery: String? = nil
    ) {
        self.initialMode = initialMode
        self.chapterKey = chapterKey
        self.noteId = noteId
        self.passageStartVerse = passageStartVerse
        self.passageEndVerse = passageEndVerse
        self.labelQuery = labelQuery
    }
}

// MARK: - Washi Card Palette (DESIGN.md exact tokens)

struct WashiCardPalette: Sendable {
    let bg: UIColor
    let insetBg: UIColor
    let ink: UIColor
    let inkSoft: UIColor
    let inkFaint: UIColor
    let accent: UIColor
    let accentInk: UIColor
    let rule: UIColor
    let foldCrease: UIColor
    let ai: UIColor
    let aiSoft: UIColor
    let ok: UIColor
    let okSoft: UIColor
    let isDark: Bool
    let kozoPlateName: String?
    let plateAlpha: CGFloat
    let plateBlend: CGBlendMode

    func highlightWash(for style: MarkStyle) -> UIColor {
        if kozoPlateName == "vermilion-kozo" {
            switch style {
            case .underline: return UIColor(hex: 0xF8F6E7, alpha: 0.88)
            case .gold, .orange: return UIColor(hex: 0xF8F6E7, alpha: 0.22)
            default: return UIColor(hex: 0xF8F6E7, alpha: 0.20)
            }
        }
        if isDark {
            switch style {
            case .gold: return UIColor(hex: 0xF6CE4E, alpha: 0.26)
            case .blue: return UIColor(hex: 0x74B2FA, alpha: 0.26)
            case .green: return UIColor(hex: 0x6CD690, alpha: 0.24)
            case .pink: return UIColor(hex: 0xF088B4, alpha: 0.26)
            case .purple: return UIColor(hex: 0xB092F5, alpha: 0.28)
            case .orange: return UIColor(hex: 0xF8A662, alpha: 0.26)
            case .underline: return UIColor(hex: 0xF2EDE2, alpha: 0.82)
            case .none: return .clear
            }
        } else {
            switch style {
            case .gold: return UIColor(hex: 0xF0C648, alpha: 0.34)
            case .blue: return UIColor(hex: 0x5494E0, alpha: 0.26)
            case .green: return UIColor(hex: 0x58C480, alpha: 0.27)
            case .pink: return UIColor(hex: 0xEB80AA, alpha: 0.25)
            case .purple: return UIColor(hex: 0xA484EE, alpha: 0.25)
            case .orange: return UIColor(hex: 0xF29C56, alpha: 0.27)
            case .underline: return UIColor(hex: 0x1A1A1A, alpha: 0.82)
            case .none: return .clear
            }
        }
    }

    static func resolve(_ theme: EngraveTheme) -> WashiCardPalette {
        switch theme {
        case .vermilion:
            return WashiCardPalette(
                bg: UIColor(hex: 0xC33D29),
                insetBg: UIColor(hex: 0xF8F6E7, alpha: 0.10),
                ink: UIColor(hex: 0xF8F6E7),
                inkSoft: UIColor(hex: 0xF6DFD4),
                inkFaint: UIColor(hex: 0xF8F6E7, alpha: 0.72),
                accent: UIColor(hex: 0xF8F6E7),
                accentInk: UIColor(hex: 0xF8F6E7),
                rule: UIColor(hex: 0xF8F6E7, alpha: 0.24),
                foldCrease: UIColor(hex: 0xF8F6E7, alpha: 0.12),
                ai: UIColor(hex: 0xF8F6E7),
                aiSoft: UIColor(hex: 0xF8F6E7, alpha: 0.16),
                ok: UIColor(hex: 0xF8F6E7),
                okSoft: UIColor(hex: 0xF8F6E7, alpha: 0.16),
                isDark: true,
                kozoPlateName: "vermilion-kozo",
                plateAlpha: 0.78,
                plateBlend: .normal
            )
        case .paper:
            return WashiCardPalette(
                bg: UIColor(hex: 0xFAF8F1),
                insetBg: UIColor(hex: 0xF0EADE),
                ink: UIColor(hex: 0x1A1A1A),
                inkSoft: UIColor(hex: 0x5C5851),
                inkFaint: UIColor(hex: 0x847E74),
                accent: UIColor(hex: 0xC33D29),
                accentInk: UIColor(hex: 0x9D2B1B),
                rule: UIColor(hex: 0x1A1A1A, alpha: 0.14),
                foldCrease: UIColor(hex: 0x1A1A1A, alpha: 0.065),
                ai: UIColor(hex: 0x683EA1),
                aiSoft: UIColor(hex: 0x683EA1, alpha: 0.10),
                ok: UIColor(hex: 0x1D6840),
                okSoft: UIColor(hex: 0x1D6840, alpha: 0.10),
                isDark: false,
                kozoPlateName: "washi-cream",
                plateAlpha: 0.72,
                plateBlend: .multiply
            )
        case .ink:
            return WashiCardPalette(
                bg: UIColor(hex: 0x1B1A18),
                insetBg: UIColor(hex: 0x23211E),
                ink: UIColor(hex: 0xF2EDE2),
                inkSoft: UIColor(hex: 0xA8A094),
                inkFaint: UIColor(hex: 0x787167),
                accent: UIColor(hex: 0xF07867),
                accentInk: UIColor(hex: 0xF07867),
                rule: UIColor(hex: 0xF2EDE2, alpha: 0.14),
                foldCrease: UIColor(hex: 0xF2EDE2, alpha: 0.06),
                ai: UIColor(hex: 0xC2A0F2),
                aiSoft: UIColor(hex: 0xC2A0F2, alpha: 0.14),
                ok: UIColor(hex: 0x6CD09A),
                okSoft: UIColor(hex: 0x6CD09A, alpha: 0.14),
                isDark: true,
                kozoPlateName: nil,
                plateAlpha: 0.045,
                plateBlend: .screen
            )
        }
    }
}

// MARK: - Extracted Source Data & Canonical `.leaf` Slice

struct EngraveHighlightSpan: Sendable, Equatable {
    let start: Int
    let end: Int
    let style: MarkStyle
}

struct EngraveScriptureVerse: Sendable, Equatable {
    let verse: Int
    let text: String
    let wholeStyle: MarkStyle?
    let spans: [EngraveHighlightSpan]
}

struct EngravePassageSelection: Sendable, Equatable {
    let ref: String
    let refLabel: String
    let startVerse: Int
    let endVerse: Int
    let maxVerse: Int
    let translation: BibleTranslation
    let translationFullName: String
    let verses: [EngraveScriptureVerse]
}

struct EngraveNoteEntry: Identifiable, Sendable, Equatable {
    enum ScopeKind: Sendable, Equatable {
        case book
        case chapter
        case verse
    }

    let id: String
    let ref: String
    let refLabel: String
    let scopeKind: ScopeKind
    let text: String
    let tags: [String]
    let blame: Blame
    let line: Int
    let scripture: [EngraveScriptureVerse]
}

struct EngraveChapterOption: Identifiable, Sendable, Equatable {
    var id: String { chapterKey }
    let chapterKey: String
    let label: String
    let noteCount: Int
}

struct EngraveSourceData: Sendable {
    let mode: EngraveMode
    let chapterKey: String
    let chapterLabel: String
    let studyTitle: String
    let headerBy: String
    let headerDate: String?
    let translation: BibleTranslation
    let selectedPassage: EngravePassageSelection?
    let selectedNote: EngraveNoteEntry?
    let chapterOverviewNotes: [EngraveNoteEntry]
    let chapterVerseNotes: [EngraveNoteEntry]
    let allChapterNotes: [EngraveNoteEntry]
    let hiddenAiNoteCount: Int
    let chapterOptions: [EngraveChapterOption]

    var totalVisibleChapterNotes: Int {
        chapterOverviewNotes.count + chapterVerseNotes.count
    }

    /// Builds a clean standalone `.leaf` document embedded inside every engraved PNG's `iTXt` chunk.
    func buildEngravedLeafSlice() -> String {
        func escapeQ(_ s: String) -> String {
            s.replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
        }

        var lines: [String] = []

        if mode == .passage, let p = selectedPassage {
            lines.append("title \"\(escapeQ("\(p.refLabel) (\(p.translation.rawValue))"))\"")
            lines.append("v11n eng")
            lines.append("by \(headerBy)")
            lines.append("")
            for v in p.verses {
                let prefix = p.verses.count > 1 ? "\(v.verse) " : ""
                lines.append("# \(prefix)\(v.text)")
            }
            lines.append("@\(p.ref)")
            return lines.joined(separator: "\n") + "\n"
        }

        let title: String
        if mode == .note, let n = selectedNote {
            title = "\(n.refLabel) — \(studyTitle)"
        } else {
            title = "\(chapterLabel) Notes — \(studyTitle)"
        }

        let entries: [EngraveNoteEntry]
        if mode == .note {
            entries = selectedNote.map { [$0] } ?? []
        } else {
            entries = chapterOverviewNotes + chapterVerseNotes
        }

        var headerObj: [String: Any] = [
            "title": title,
            "v11n": "eng",
            "by": headerBy,
        ]
        if let headerDate, !headerDate.isEmpty {
            headerObj["date"] = headerDate
        }
        let artifactObjs: [[String: Any]] = entries.map { n in
            var blameObj: [String: Any] = [
                "by": n.blame.by,
                "status": n.blame.status.rawValue,
            ]
            if let via = n.blame.via, !via.isEmpty { blameObj["via"] = via }
            if let vb = n.blame.verifiedBy, !vb.isEmpty { blameObj["verifiedBy"] = vb }
            if let vd = n.blame.verifiedDate, !vd.isEmpty { blameObj["verifiedDate"] = vd }
            if let d = n.blame.date, !d.isEmpty { blameObj["date"] = d }
            if let extra = n.blame.extraMeta, !extra.isEmpty { blameObj["extraMeta"] = extra }
            return [
                "kind": "note",
                "ref": n.ref,
                "text": n.text,
                "tags": n.tags,
                "blame": blameObj,
            ]
        }
        let payload: [String: Any] = [
            "header": headerObj,
            "artifacts": artifactObjs,
            "chains": [] as [[String: Any]],
            "rules": [] as [[String: Any]],
        ]
        return InterleafFFI.serializeDocument(payload)
    }

    func fileBase(options: EngraveOptions) -> String {
        let rawSlug: String
        if mode == .passage, let p = selectedPassage {
            rawSlug = p.ref.lowercased()
        } else if mode == .note, let n = selectedNote {
            rawSlug = n.ref.lowercased()
        } else {
            rawSlug = "\(chapterKey.lowercased())-notes"
        }
        let cleaned = rawSlug.unicodeScalars.map { ch -> Character in
            if CharacterSet.alphanumerics.contains(ch) { return Character(ch) }
            return "-"
        }
        let slug = String(cleaned)
            .replacingOccurrences(of: "--+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return "interleaf-\(slug)-\(options.theme.rawValue)-\(options.shape.rawValue)"
    }
}

// MARK: - Source Data Builder (Zero Canon Duplication — Delegates to BibleCanon / InterleafFFI)

enum EngraveDataBuilder {
    @MainActor
    static func build(
        doc: ParsedDocument,
        marksByVerse: [String: [MarkArtifact]],
        corpus: BibleCorpus,
        translation: BibleTranslation,
        v11n: VersificationMode,
        mode: EngraveMode,
        chapterKey: String,
        selectedNoteId: String?,
        passageStartVerse: Int?,
        passageEndVerse: Int?,
        options: EngraveOptions,
        activeHumanActor: String
    ) -> EngraveSourceData {
        let parsedChap = BibleCanon.parseRef(chapterKey)
        let bookCode = parsedChap?.book ?? String(chapterKey.split(separator: ".").first ?? "GEN")
        let chapNum = parsedChap?.chapter ?? Int(chapterKey.split(separator: ".").dropFirst().first ?? "1") ?? 1
        let canonChap = "\(bookCode).\(chapNum)"
        let chapLabel = BibleCanon.chapterDisplayTitle(canonChap, v11n: v11n)

        let studyTitle: String = {
            let t = (doc.header.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? "Interleaf Study" : t
        }()
        let headerBy = doc.header.by ?? activeHumanActor
        let headerDate = doc.header.date

        // Gather all notes in the document and group by chapter for the chapter picker
        var countByChapter: [String: Int] = [:]
        var rawChapterNotes: [(NoteArtifact, EngraveNoteEntry.ScopeKind)] = []
        var hiddenAiCount = 0

        for art in doc.artifacts {
            guard case .note(let note) = art else { continue }
            guard let p = BibleCanon.parseRef(note.ref) else { continue }
            let noteChapKey = p.chapter.map { "\(p.book).\($0)" } ?? "\(p.book).1"
            let isHiddenAi = note.blame.isUnverifiedAi && !options.includeAi
            if !isHiddenAi {
                countByChapter[noteChapKey, default: 0] += 1
            }

            let inChapter: Bool
            let scopeKind: EngraveNoteEntry.ScopeKind
            if p.book == bookCode && p.chapter == nil {
                inChapter = (chapNum == 1)
                scopeKind = .book
            } else if p.book == bookCode && p.chapter == chapNum && p.verseStart == nil {
                inChapter = true
                scopeKind = .chapter
            } else if p.book == bookCode && p.chapter == chapNum {
                inChapter = true
                scopeKind = .verse
            } else {
                inChapter = false
                scopeKind = .verse
            }

            if inChapter {
                if note.blame.isUnverifiedAi {
                    hiddenAiCount += 1
                    if !options.includeAi { continue }
                }
                rawChapterNotes.append((note, scopeKind))
            }
        }

        // Ensure current chapter is always in chapter options
        if countByChapter[canonChap] == nil {
            countByChapter[canonChap] = 0
        }
        let chapterOptions: [EngraveChapterOption] = countByChapter.keys
            .sorted { a, b in
                (BibleCanon.chapterIndex[a] ?? Int.max) < (BibleCanon.chapterIndex[b] ?? Int.max)
            }
            .map { key in
                EngraveChapterOption(
                    chapterKey: key,
                    label: BibleCanon.chapterDisplayTitle(key, v11n: v11n),
                    noteCount: countByChapter[key] ?? 0
                )
            }

        func buildScriptureVerses(for ref: String, limit: Int = 6) -> [EngraveScriptureVerse] {
            let expanded = Array(BibleCanon.expandRefToVerses(ref).prefix(limit))
            return expanded.compactMap { vRef in
                guard let entry = corpus.verse(vRef) else { return nil }
                let text = entry.text(for: translation)
                let marks = marksByVerse[vRef] ?? []
                var whole: MarkStyle? = nil
                var spans: [EngraveHighlightSpan] = []
                for m in marks {
                    if m.style == .none { continue }
                    if m.blame.isUnverifiedAi && !options.includeAi { continue }
                    if let quote = m.quote, !quote.isEmpty {
                        if let sp = InterleafFFI.findPhraseSpan(in: text, quote: quote) {
                            spans.append(EngraveHighlightSpan(start: sp.start, end: sp.end, style: m.style))
                        }
                    } else if whole == nil {
                        whole = m.style
                    }
                }
                return EngraveScriptureVerse(verse: entry.verse, text: text, wholeStyle: whole, spans: spans)
            }
        }

        let entries: [EngraveNoteEntry] = rawChapterNotes.map { note, scopeKind in
            let verses = scopeKind == .verse ? buildScriptureVerses(for: note.ref, limit: 4) : []
            var allTags = note.tags
            if let computed = note.computedTags {
                for t in computed where !allTags.contains(t) { allTags.append(t) }
            }
            return EngraveNoteEntry(
                id: note.id,
                ref: note.ref,
                refLabel: BibleCanon.humanRefLabel(note.ref),
                scopeKind: scopeKind,
                text: note.text,
                tags: allTags,
                blame: note.blame,
                line: note.line,
                scripture: verses
            )
        }

        let overviewNotes = entries.filter { $0.scopeKind != .verse }
        let verseNotes = entries.filter { $0.scopeKind == .verse }.sorted { a, b in
            let pa = BibleCanon.parseRef(a.ref)
            let pb = BibleCanon.parseRef(b.ref)
            let va = pa?.verseStart ?? 0
            let vb = pb?.verseStart ?? 0
            if va != vb { return va < vb }
            return a.line < b.line
        }
        let allNotes = overviewNotes + verseNotes

        let chosenNote: EngraveNoteEntry? = {
            if let id = selectedNoteId, let hit = allNotes.first(where: { $0.id == id }) {
                return hit
            }
            return allNotes.first
        }()

        // Passage selection (standalone verse/range picker — defaults to chapter's key verse or v. 1)
        let maxV = BibleCanon.engMaxVerse(book: bookCode, chapter: chapNum)
            ?? corpus.versesByChapter[canonChap]?.last?.verse
            ?? 1
        let defaultStart: Int = {
            if let keyRef = corpus.chapterKeyVerses[canonChap],
               let kp = BibleCanon.parseRef(keyRef),
               let v = kp.verseStart, v >= 1, v <= maxV {
                return v
            }
            return 1
        }()
        let startV = max(1, min(maxV, passageStartVerse ?? defaultStart))
        let rawEnd = passageEndVerse ?? startV
        let endV = max(startV, min(maxV, min(startV + 7, rawEnd)))

        let passageRef = startV == endV ? "\(canonChap).\(startV)" : "\(canonChap).\(startV)-\(endV)"
        let passageVerses = buildScriptureVerses(for: passageRef, limit: 8)
        let translationFullName = translation == .bsb ? "Berean Standard Bible" : "King James Version"
        let selectedPassage: EngravePassageSelection? = passageVerses.isEmpty ? nil : EngravePassageSelection(
            ref: passageRef,
            refLabel: BibleCanon.humanRefLabel(passageRef),
            startVerse: startV,
            endVerse: endV,
            maxVerse: maxV,
            translation: translation,
            translationFullName: translationFullName,
            verses: passageVerses
        )

        return EngraveSourceData(
            mode: mode,
            chapterKey: canonChap,
            chapterLabel: chapLabel,
            studyTitle: studyTitle,
            headerBy: headerBy,
            headerDate: headerDate,
            translation: translation,
            selectedPassage: selectedPassage,
            selectedNote: chosenNote,
            chapterOverviewNotes: overviewNotes,
            chapterVerseNotes: verseNotes,
            allChapterNotes: allNotes,
            hiddenAiNoteCount: hiddenAiCount,
            chapterOptions: chapterOptions
        )
    }
}

// MARK: - Rendered Washi Slide

struct RenderedWashiSlide: Identifiable, Sendable {
    var id: String { "\(index)-\(filename)" }
    let index: Int
    let total: Int
    let label: String
    let widthPx: Int
    let heightPx: Int
    let logicalWidth: CGFloat
    let logicalHeight: CGFloat
    let filename: String
    let image: UIImage
    let pngData: Data
}

// MARK: - Pure CoreGraphics Uncut Washi Sheet Renderer (2× Retina + Embedded PNG iTXt .leaf)

@MainActor
enum WashiCardRenderer {
    static let scale: CGFloat = 2.0
    private static let marginX: CGFloat = 56
    private static let marginTop: CGFloat = 52
    private static let footerHeight: CGFloat = 54
    private static let marginBottom: CGFloat = 34

    private static var plateCache: [String: UIImage] = [:]
    private static var grainTile: UIImage?

    static func renderDeck(
        data: EngraveSourceData,
        options: EngraveOptions,
        readingFont: ReaderFontFamily
    ) -> [RenderedWashiSlide] {
        let palette = WashiCardPalette.resolve(options.theme)
        let leafSlice = data.buildEngravedLeafSlice()
        let fileBase = data.fileBase(options: options)

        let plans = buildSlidePlans(data: data, options: options, readingFont: readingFont)
        let total = plans.count

        return plans.enumerated().map { idx, plan in
            let w = plan.width
            let h = plan.height
            let format = UIGraphicsImageRendererFormat()
            format.scale = scale
            format.opaque = true
            let renderer = UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format)

            let image = renderer.image { ctx in
                let cg = ctx.cgContext
                drawWashiGround(cg: cg, width: w, height: h, palette: palette)
                drawFoldRules(cg: cg, width: w, height: h, palette: palette)
                drawSlideContent(
                    cg: cg,
                    plan: plan,
                    slideIndex: idx,
                    totalSlides: total,
                    data: data,
                    options: options,
                    readingFont: readingFont,
                    palette: palette
                )
            }

            let rawPng = image.pngData() ?? Data()
            let embeddedPng = PngLeafMeta.embedLeaf(leafSlice, in: rawPng)
            let suffix = total > 1 ? String(format: "-%02d", idx + 1) : ""
            let filename = "\(fileBase)\(suffix).png"

            return RenderedWashiSlide(
                index: idx,
                total: total,
                label: plan.label,
                widthPx: Int((w * scale).rounded()),
                heightPx: Int((h * scale).rounded()),
                logicalWidth: w,
                logicalHeight: h,
                filename: filename,
                image: image,
                pngData: embeddedPng
            )
        }
    }

    // MARK: - Slide Planning & Auto-Pagination

    private enum SlideKind {
        case passage(EngravePassageSelection)
        case singleNote(EngraveNoteEntry)
        case chapterOverview(notes: [EngraveNoteEntry], totalNotes: Int)
        case chapterNotes(notes: [EngraveNoteEntry], continued: Bool)
        case empty
    }

    private struct SlidePlan {
        let label: String
        let width: CGFloat
        let height: CGFloat
        let kind: SlideKind
    }

    private static func buildSlidePlans(
        data: EngraveSourceData,
        options: EngraveOptions,
        readingFont: ReaderFontFamily
    ) -> [SlidePlan] {
        let w = options.shape.logicalWidth
        let fixedH = options.shape.logicalHeight
        let contentW = w - marginX * 2

        switch data.mode {
        case .label:
            return []

        case .passage:
            guard let passage = data.selectedPassage else {
                return [SlidePlan(label: data.chapterLabel, width: w, height: fixedH ?? 520, kind: .empty)]
            }
            let h: CGFloat
            if let fixedH {
                h = fixedH
            } else {
                let quoteFont = bodyFont(readingFont, size: 25)
                let attr = buildPassageAttributedText(passage: passage, font: quoteFont, palette: .resolve(options.theme))
                let textH = measureHeight(attr, width: contentW)
                h = max(460, marginTop + 54 + textH + 28 + 36 + footerHeight + marginBottom + 44)
            }
            return [SlidePlan(label: passage.refLabel, width: w, height: h, kind: .passage(passage))]

        case .note:
            guard let note = data.selectedNote else {
                return [SlidePlan(label: data.chapterLabel, width: w, height: fixedH ?? 520, kind: .empty)]
            }
            let h: CGFloat
            if let fixedH {
                h = fixedH
            } else {
                let est = measureSingleNoteHeight(note: note, width: contentW, options: options, readingFont: readingFont, fontSize: 22)
                h = max(480, marginTop + est + footerHeight + marginBottom + 40)
            }
            return [SlidePlan(label: note.refLabel, width: w, height: h, kind: .singleNote(note))]

        case .chapter:
            let allNotes = data.allChapterNotes
            if allNotes.isEmpty {
                return [SlidePlan(label: data.chapterLabel, width: w, height: fixedH ?? 520, kind: .empty)]
            }

            if fixedH == nil {
                // `.fit` continuous sheet: place all notes on one tall Washi sheet
                var totalH: CGFloat = marginTop + 92
                for n in allNotes {
                    totalH += measureChapterEntryHeight(note: n, width: contentW, options: options, readingFont: readingFont) + 22
                }
                totalH += footerHeight + marginBottom + 24
                return [SlidePlan(label: "\(data.chapterLabel) · All notes", width: w, height: max(540, totalH), kind: .chapterOverview(notes: allNotes, totalNotes: allNotes.count))]
            }

            let cardH = fixedH!
            let availOverview = cardH - marginTop - footerHeight - marginBottom - 108
            let availPage = cardH - marginTop - footerHeight - marginBottom - 76

            var slides: [SlidePlan] = []
            var remainingOverview = data.chapterOverviewNotes
            var remainingVerse = data.chapterVerseNotes

            // Slide 1: Chapter title + overview notes (or first batch of verse notes if no overview)
            if !remainingOverview.isEmpty {
                var pageNotes: [EngraveNoteEntry] = []
                var used: CGFloat = 0
                while let next = remainingOverview.first {
                    let h = measureChapterEntryHeight(note: next, width: contentW, options: options, readingFont: readingFont)
                    if !pageNotes.isEmpty && used + h + 20 > availOverview { break }
                    pageNotes.append(remainingOverview.removeFirst())
                    used += h + 20
                }
                // Pack verse notes into Slide 1 if plenty of vertical space remains
                while let next = remainingVerse.first {
                    let h = measureChapterEntryHeight(note: next, width: contentW, options: options, readingFont: readingFont)
                    if used + h + 22 > availOverview { break }
                    pageNotes.append(remainingVerse.removeFirst())
                    used += h + 22
                }
                slides.append(SlidePlan(label: "\(data.chapterLabel) · Overview", width: w, height: cardH, kind: .chapterOverview(notes: pageNotes, totalNotes: allNotes.count)))
            }

            let leftover = remainingOverview + remainingVerse
            if !leftover.isEmpty {
                var queue = leftover
                let isFirstSlide = slides.isEmpty
                var idx = 0
                while !queue.isEmpty {
                    let budget = (isFirstSlide && idx == 0) ? availOverview : availPage
                    var batch: [EngraveNoteEntry] = []
                    var used: CGFloat = 0
                    while let next = queue.first {
                        let h = measureChapterEntryHeight(note: next, width: contentW, options: options, readingFont: readingFont)
                        if !batch.isEmpty && used + h + 20 > budget { break }
                        batch.append(queue.removeFirst())
                        used += h + 20
                    }
                    let firstRef = batch.first?.refLabel ?? data.chapterLabel
                    let lastRef = batch.last?.refLabel ?? firstRef
                    let rangeLabel = firstRef == lastRef ? firstRef : "\(firstRef) – \(lastRef)"
                    if isFirstSlide && idx == 0 {
                        slides.append(SlidePlan(label: "\(data.chapterLabel) · \(rangeLabel)", width: w, height: cardH, kind: .chapterOverview(notes: batch, totalNotes: allNotes.count)))
                    } else {
                        slides.append(SlidePlan(label: rangeLabel, width: w, height: cardH, kind: .chapterNotes(notes: batch, continued: true)))
                    }
                    idx += 1
                }
            }

            return slides
        }
    }

    // MARK: - Ground, Kozo Plate & Architectural Fold Rules

    private static func loadPlate(named name: String) -> UIImage? {
        if let cached = plateCache[name] {
            return cached
        }
        guard let url = Bundle.main.url(forResource: name, withExtension: "webp")
                ?? Bundle.main.url(forResource: name, withExtension: "png"),
              let img = UIImage(contentsOfFile: url.path)
        else { return nil }
        plateCache[name] = img
        return img
    }

    private static func getProceduralGrainTile() -> UIImage? {
        if let cached = grainTile {
            return cached
        }

        let size = 128
        var pixels = [UInt8](repeating: 255, count: size * size * 4)
        var state: UInt32 = 0x453A3EFF
        for i in stride(from: 0, to: pixels.count, by: 4) {
            state = state &+ 0x6D2B79F5
            var t = (state ^ (state >> 15)) &* (1 | state)
            t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
            let r1 = Double(t ^ (t >> 14)) / 4294967296.0
            state = state &+ 0x6D2B79F5
            var t2 = (state ^ (state >> 15)) &* (1 | state)
            t2 = (t2 &+ ((t2 ^ (t2 >> 7)) &* (61 | t2))) ^ t2
            let r2 = Double(t2 ^ (t2 >> 14)) / 4294967296.0
            let v = UInt8(max(0, min(255, Int(((r1 + r2) * 0.5) * 255.0))))
            pixels[i] = v
            pixels[i + 1] = v
            pixels[i + 2] = v
            pixels[i + 3] = 255
        }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let img: UIImage? = pixels.withUnsafeMutableBytes { buf in
            guard let base = buf.baseAddress,
                  let ctx = CGContext(
                    data: base,
                    width: size,
                    height: size,
                    bitsPerComponent: 8,
                    bytesPerRow: size * 4,
                    space: colorSpace,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ),
                  let cgImg = ctx.makeImage()
            else { return nil }
            return UIImage(cgImage: cgImg)
        }
        if let img {
            grainTile = img
        }
        return img
    }

    private static func drawWashiGround(cg: CGContext, width: CGFloat, height: CGFloat, palette: WashiCardPalette) {
        cg.setFillColor(palette.bg.cgColor)
        cg.fill(CGRect(x: 0, y: 0, width: width, height: height))

        if let plateName = palette.kozoPlateName, let plate = loadPlate(named: plateName) {
            cg.saveGState()
            cg.setAlpha(palette.plateAlpha)
            cg.setBlendMode(palette.plateBlend)
            // Aspect-fill plate smoothly across the card
            let scaleX = width / max(1, plate.size.width)
            let scaleY = height / max(1, plate.size.height)
            let s = max(scaleX, scaleY)
            let drawW = plate.size.width * s
            let drawH = plate.size.height * s
            let rect = CGRect(x: (width - drawW) * 0.5, y: (height - drawH) * 0.5, width: drawW, height: drawH)
            plate.draw(in: rect)
            cg.restoreGState()
        } else if let tile = getProceduralGrainTile() {
            cg.saveGState()
            cg.setAlpha(palette.plateAlpha)
            cg.setBlendMode(palette.plateBlend)
            tile.drawAsPattern(in: CGRect(x: 0, y: 0, width: width, height: height))
            cg.restoreGState()
        }
    }

    private static func drawFoldRules(cg: CGContext, width: CGFloat, height: CGFloat, palette: WashiCardPalette) {
        cg.saveGState()
        cg.setStrokeColor(palette.foldCrease.cgColor)
        cg.setLineWidth(1.0)

        // Subtle left binding spine crease
        let spineX: CGFloat = 22.5
        cg.move(to: CGPoint(x: spineX, y: 0))
        cg.addLine(to: CGPoint(x: spineX, y: height))

        // Top-right origami corner fold hint
        let foldSize: CGFloat = 68
        let fx = width - foldSize
        cg.move(to: CGPoint(x: fx, y: 0))
        cg.addLine(to: CGPoint(x: fx, y: foldSize))
        cg.addLine(to: CGPoint(x: width, y: foldSize))

        cg.move(to: CGPoint(x: width - foldSize * 2.1, y: 0))
        cg.addLine(to: CGPoint(x: width, y: foldSize * 1.4))

        cg.strokePath()
        cg.restoreGState()
    }

    // MARK: - Slide Content Drawing

    private static func drawSlideContent(
        cg: CGContext,
        plan: SlidePlan,
        slideIndex: Int,
        totalSlides: Int,
        data: EngraveSourceData,
        options: EngraveOptions,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) {
        let w = plan.width
        let h = plan.height
        let contentW = w - marginX * 2
        let footerTopY = h - marginBottom - footerHeight

        switch plan.kind {
        case .passage(let passage):
            drawPassageSlide(
                cg: cg,
                passage: passage,
                width: w,
                footerTopY: footerTopY,
                contentW: contentW,
                readingFont: readingFont,
                palette: palette
            )
            drawFooter(
                cg: cg,
                width: w,
                footerTopY: footerTopY,
                leftText: passage.translation.rawValue,
                folio: nil,
                palette: palette
            )

        case .singleNote(let note):
            drawSingleNoteSlide(
                cg: cg,
                note: note,
                data: data,
                options: options,
                width: w,
                footerTopY: footerTopY,
                contentW: contentW,
                readingFont: readingFont,
                palette: palette
            )
            let leftText = footerProvenanceText(for: note, data: data, showAuthor: options.showAuthor)
            drawFooter(cg: cg, width: w, footerTopY: footerTopY, leftText: leftText, folio: nil, palette: palette)

        case .chapterOverview(let notes, let totalNotes):
            drawChapterOverviewSlide(
                cg: cg,
                notes: notes,
                totalNotes: totalNotes,
                data: data,
                options: options,
                width: w,
                footerTopY: footerTopY,
                contentW: contentW,
                readingFont: readingFont,
                palette: palette
            )
            let leftText = options.showAuthor ? chapterAuthorLine(data: data) : data.translation.rawValue
            let folio = totalSlides > 1 ? String(format: "%02d / %02d", slideIndex + 1, totalSlides) : nil
            drawFooter(cg: cg, width: w, footerTopY: footerTopY, leftText: leftText, folio: folio, palette: palette)

        case .chapterNotes(let notes, _):
            drawChapterContinuationSlide(
                cg: cg,
                notes: notes,
                data: data,
                options: options,
                width: w,
                footerTopY: footerTopY,
                contentW: contentW,
                readingFont: readingFont,
                palette: palette
            )
            let leftText = options.showAuthor ? chapterAuthorLine(data: data) : data.translation.rawValue
            let folio = totalSlides > 1 ? String(format: "%02d / %02d", slideIndex + 1, totalSlides) : nil
            drawFooter(cg: cg, width: w, footerTopY: footerTopY, leftText: leftText, folio: folio, palette: palette)

        case .empty:
            let msg = "No notes in \(data.chapterLabel) yet."
            let attrs: [NSAttributedString.Key: Any] = [
                .font: bodyFont(readingFont, size: 22),
                .foregroundColor: palette.inkSoft,
            ]
            (msg as NSString).draw(in: CGRect(x: marginX, y: (footerTopY - marginTop) * 0.45, width: contentW, height: 60), withAttributes: attrs)
            drawFooter(cg: cg, width: w, footerTopY: footerTopY, leftText: data.translation.rawValue, folio: nil, palette: palette)
        }
    }

    private static func drawPassageSlide(
        cg: CGContext,
        passage: EngravePassageSelection,
        width: CGFloat,
        footerTopY: CGFloat,
        contentW: CGFloat,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) {
        let usableH = footerTopY - marginTop - 20

        // Binary-search optimal Scripture font size so short verses breathe generously and longer ranges fit cleanly
        var lo: CGFloat = 15
        var hi: CGFloat = width >= 800 ? 34 : 30
        var bestSize: CGFloat = 22
        var bestAttr = buildPassageAttributedText(passage: passage, font: bodyFont(readingFont, size: bestSize), palette: palette)
        var bestH: CGFloat = measureHeight(bestAttr, width: contentW)

        for _ in 0..<10 {
            let mid = (lo + hi) * 0.5
            let attr = buildPassageAttributedText(passage: passage, font: bodyFont(readingFont, size: mid), palette: palette)
            let h = measureHeight(attr, width: contentW)
            let totalBlock = 36 + h + 28 + 30
            if totalBlock <= usableH * 0.86 {
                bestSize = mid
                bestAttr = attr
                bestH = h
                lo = mid
            } else {
                hi = mid
            }
        }

        let blockTotal = 34 + bestH + 28 + 30
        var y = marginTop + max(12, (usableH - blockTotal) * 0.42)

        // Register tick + translation eyebrow + @REF right-aligned
        drawRegisterTick(cg: cg, x: marginX - 18, y: y - 2, height: 22, palette: palette)
        drawMonoLabel(
            passage.translationFullName.uppercased(),
            x: marginX,
            y: y,
            size: 10.5,
            tracking: 1.5,
            color: palette.inkFaint
        )
        drawMonoLabel(
            "@\(passage.ref)",
            x: width - marginX,
            y: y,
            size: 10.5,
            tracking: 1.0,
            color: palette.inkFaint,
            alignRight: true
        )
        y += 30

        // Scripture body
        bestAttr.draw(with: CGRect(x: marginX, y: y, width: contentW, height: bestH + 8), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        y += bestH + 22

        // Hairline + Vermilion/Fold-White short accent rule
        drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
        drawHairline(cg: cg, x: marginX, y: y, width: 44, color: palette.accent, thickness: 2.0)
        y += 18

        // Human passage reference
        let refAttrs: [NSAttributedString.Key: Any] = [
            .font: InterleafFonts.uiSerifFont(21, weight: .semibold),
            .foregroundColor: palette.ink,
        ]
        (passage.refLabel as NSString).draw(at: CGPoint(x: marginX, y: y), withAttributes: refAttrs)
    }

    private static func drawSingleNoteSlide(
        cg: CGContext,
        note: EngraveNoteEntry,
        data: EngraveSourceData,
        options: EngraveOptions,
        width: CGFloat,
        footerTopY: CGFloat,
        contentW: CGFloat,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) {
        let usableH = footerTopY - marginTop - 16
        var lo: CGFloat = 14.5
        var hi: CGFloat = width >= 800 ? 28 : 25
        var bestSize: CGFloat = 19

        for _ in 0..<9 {
            let mid = (lo + hi) * 0.5
            let h = measureSingleNoteHeight(note: note, width: contentW, options: options, readingFont: readingFont, fontSize: mid)
            if h <= usableH * 0.90 {
                bestSize = mid
                lo = mid
            } else {
                hi = mid
            }
        }

        let blockH = measureSingleNoteHeight(note: note, width: contentW, options: options, readingFont: readingFont, fontSize: bestSize)
        var y = marginTop + max(4, (usableH - blockH) * 0.34)

        // Eyebrow + register tick
        drawRegisterTick(cg: cg, x: marginX - 18, y: y - 2, height: 50, palette: palette)
        drawMonoLabel(
            data.studyTitle.uppercased(),
            x: marginX,
            y: y,
            size: 10.5,
            tracking: 1.4,
            color: palette.inkFaint,
            maxWidth: contentW - 110
        )
        drawMonoLabel(
            "@\(note.ref)",
            x: width - marginX,
            y: y,
            size: 10.5,
            tracking: 0.9,
            color: palette.inkFaint,
            alignRight: true
        )
        y += 22

        // Reference heading
        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: InterleafFonts.uiSerifFont(30, weight: .semibold),
            .foregroundColor: palette.ink,
        ]
        (note.refLabel as NSString).draw(at: CGPoint(x: marginX, y: y), withAttributes: titleAttrs)
        y += 42

        drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
        y += 20

        // Optional Scripture inset quote
        if options.showScripture && !note.scripture.isEmpty {
            let quoteFont = bodyFont(readingFont, size: max(13.5, bestSize * 0.72), italic: true)
            let qAttr = buildInlineVersesAttributedText(verses: note.scripture, font: quoteFont, color: palette.inkSoft, palette: palette)
            let qH = min(measureHeight(qAttr, width: contentW - 28), 170)
            let boxRect = CGRect(x: marginX, y: y, width: contentW, height: qH + 20)
            cg.setFillColor(palette.insetBg.cgColor)
            cg.fill(boxRect)
            cg.setFillColor(palette.accent.cgColor)
            cg.fill(CGRect(x: marginX, y: y, width: 2.5, height: boxRect.height))
            qAttr.draw(with: CGRect(x: marginX + 14, y: y + 10, width: contentW - 28, height: qH + 4), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
            y += boxRect.height + 18
        }

        // Note prose
        let noteAttr = buildNoteAttributedText(text: note.text, font: bodyFont(readingFont, size: bestSize), palette: palette)
        let maxNoteH = max(60, footerTopY - y - (options.showTags && !note.tags.isEmpty ? 36 : 12))
        let nH = min(measureHeight(noteAttr, width: contentW), maxNoteH)
        noteAttr.draw(with: CGRect(x: marginX, y: y, width: contentW, height: nH + 4), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        y += nH + 14

        // Tags & AI provenance badge
        drawTagsAndBadge(cg: cg, note: note, x: marginX, y: y, maxWidth: contentW, showTags: options.showTags, palette: palette)
    }

    private static func drawChapterOverviewSlide(
        cg: CGContext,
        notes: [EngraveNoteEntry],
        totalNotes: Int,
        data: EngraveSourceData,
        options: EngraveOptions,
        width: CGFloat,
        footerTopY: CGFloat,
        contentW: CGFloat,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) {
        var y = marginTop + 44
        if footerTopY - y > 460 && notes.count <= 2 {
            y = marginTop + 104
        }

        drawRegisterTick(cg: cg, x: marginX - 18, y: y - 4, height: 64, palette: palette)
        drawMonoLabel(
            data.studyTitle.uppercased(),
            x: marginX,
            y: y,
            size: 10.5,
            tracking: 1.4,
            color: palette.inkFaint,
            maxWidth: contentW - 100
        )
        drawMonoLabel(
            "\(totalNotes) \(totalNotes == 1 ? "NOTE" : "NOTES")",
            x: width - marginX,
            y: y,
            size: 10.5,
            tracking: 1.2,
            color: palette.inkFaint,
            alignRight: true
        )
        y += 22

        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: InterleafFonts.uiSerifFont(38, weight: .semibold),
            .foregroundColor: palette.ink,
        ]
        (data.chapterLabel as NSString).draw(at: CGPoint(x: marginX, y: y), withAttributes: titleAttrs)
        y += 52

        drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
        y += 22

        for (idx, note) in notes.enumerated() {
            if y >= footerTopY - 36 { break }
            y = drawChapterNoteBlock(
                cg: cg,
                note: note,
                x: marginX,
                y: y,
                width: contentW,
                maxY: footerTopY - 12,
                options: options,
                readingFont: readingFont,
                palette: palette
            )
            if idx + 1 < notes.count && y < footerTopY - 30 {
                y += 10
                drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
                y += 14
            }
        }
    }

    private static func drawChapterContinuationSlide(
        cg: CGContext,
        notes: [EngraveNoteEntry],
        data: EngraveSourceData,
        options: EngraveOptions,
        width: CGFloat,
        footerTopY: CGFloat,
        contentW: CGFloat,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) {
        var y = marginTop
        drawRegisterTick(cg: cg, x: marginX - 18, y: y - 2, height: 18, palette: palette)
        drawMonoLabel(
            "\(data.chapterLabel.uppercased()) · NOTES",
            x: marginX,
            y: y,
            size: 10.5,
            tracking: 1.4,
            color: palette.inkFaint
        )
        drawMonoLabel(
            data.studyTitle,
            x: width - marginX,
            y: y,
            size: 10.5,
            tracking: 0.4,
            color: palette.inkFaint,
            alignRight: true,
            maxWidth: contentW * 0.5
        )
        y += 24
        drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
        y += 22

        for (idx, note) in notes.enumerated() {
            if y >= footerTopY - 36 { break }
            y = drawChapterNoteBlock(
                cg: cg,
                note: note,
                x: marginX,
                y: y,
                width: contentW,
                maxY: footerTopY - 12,
                options: options,
                readingFont: readingFont,
                palette: palette
            )
            if idx + 1 < notes.count && y < footerTopY - 30 {
                y += 10
                drawHairline(cg: cg, x: marginX, y: y, width: contentW, color: palette.rule)
                y += 14
            }
        }
    }

    private static func drawChapterNoteBlock(
        cg: CGContext,
        note: EngraveNoteEntry,
        x: CGFloat,
        y startY: CGFloat,
        width: CGFloat,
        maxY: CGFloat,
        options: EngraveOptions,
        readingFont: ReaderFontFamily,
        palette: WashiCardPalette
    ) -> CGFloat {
        var y = startY

        if note.scopeKind == .verse {
            drawMonoLabel(note.refLabel.uppercased(), x: x, y: y, size: 10.5, tracking: 1.0, color: palette.accentInk)
            y += 18
        }

        if options.showScripture && note.scopeKind == .verse && !note.scripture.isEmpty {
            let qFont = bodyFont(readingFont, size: 13.5, italic: true)
            let qAttr = buildInlineVersesAttributedText(verses: Array(note.scripture.prefix(2)), font: qFont, color: palette.inkSoft, palette: palette)
            let qH = min(measureHeight(qAttr, width: width - 22), 78)
            if y + qH + 14 < maxY {
                let rect = CGRect(x: x, y: y, width: width, height: qH + 12)
                cg.setFillColor(palette.insetBg.cgColor)
                cg.fill(rect)
                cg.setFillColor(palette.accent.cgColor)
                cg.fill(CGRect(x: x, y: y, width: 2.0, height: rect.height))
                qAttr.draw(with: CGRect(x: x + 11, y: y + 6, width: width - 22, height: qH + 2), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
                y += rect.height + 10
            }
        }

        let fontSize: CGFloat = note.scopeKind == .verse ? 16.5 : 18.5
        let noteAttr = buildNoteAttributedText(text: note.text, font: bodyFont(readingFont, size: fontSize), palette: palette)
        let avail = max(24, maxY - y - 24)
        let nH = min(measureHeight(noteAttr, width: width), avail)
        noteAttr.draw(with: CGRect(x: x, y: y, width: width, height: nH + 4), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        y += nH + 8

        if y + 18 <= maxY {
            let drewMeta = drawTagsAndBadge(cg: cg, note: note, x: x, y: y, maxWidth: width, showTags: options.showTags, palette: palette)
            if drewMeta { y += 18 }
        }
        return y
    }

    @discardableResult
    private static func drawTagsAndBadge(
        cg: CGContext,
        note: EngraveNoteEntry,
        x: CGFloat,
        y: CGFloat,
        maxWidth: CGFloat,
        showTags: Bool,
        palette: WashiCardPalette
    ) -> Bool {
        var curX = x
        var drew = false

        if showTags && !note.tags.isEmpty {
            let tagStr = note.tags.joined(separator: "  ")
            let attrs: [NSAttributedString.Key: Any] = [
                .font: InterleafFonts.uiMonoFont(11, weight: .medium),
                .foregroundColor: palette.inkFaint,
            ]
            let size = (tagStr as NSString).size(withAttributes: attrs)
            (tagStr as NSString).draw(at: CGPoint(x: curX, y: y), withAttributes: attrs)
            curX += min(size.width, maxWidth * 0.65) + 12
            drew = true
        }

        if note.blame.actorKind == .ai {
            let badgeText: String
            let fg: UIColor
            let bg: UIColor
            if let verifier = note.blame.verifiedBy {
                badgeText = "\(BibleCanon.formatActorDisplay(note.blame.by, compactAi: true)) ✓ \(BibleCanon.formatActorDisplay(verifier))"
                fg = palette.ok
                bg = palette.okSoft
            } else {
                badgeText = "\(BibleCanon.formatActorDisplay(note.blame.by, compactAi: true)) · draft"
                fg = palette.ai
                bg = palette.aiSoft
            }
            let attrs: [NSAttributedString.Key: Any] = [
                .font: InterleafFonts.uiMonoFont(10, weight: .semibold),
                .foregroundColor: fg,
            ]
            let sz = (badgeText as NSString).size(withAttributes: attrs)
            let pillRect = CGRect(x: curX, y: y - 2, width: sz.width + 12, height: sz.height + 4)
            cg.setFillColor(bg.cgColor)
            cg.fill(pillRect)
            (badgeText as NSString).draw(at: CGPoint(x: curX + 6, y: y), withAttributes: attrs)
            drew = true
        }

        return drew
    }

    // MARK: - Colophon Footer + Geometric Interleaf Crease Mark

    private static func drawFooter(
        cg: CGContext,
        width: CGFloat,
        footerTopY: CGFloat,
        leftText: String,
        folio: String?,
        palette: WashiCardPalette
    ) {
        drawHairline(cg: cg, x: marginX, y: footerTopY, width: width - marginX * 2, color: palette.rule)
        let textY = footerTopY + 18

        if !leftText.isEmpty {
            drawMonoLabel(leftText, x: marginX, y: textY, size: 11, tracking: 0.4, color: palette.inkFaint, maxWidth: width * 0.48)
        }

        // Right: optional `01 / 03` + geometric Interleaf crease mark + `INTERLEAF`
        let rightEdge = width - marginX
        let brandW = drawMonoLabel("INTERLEAF", x: rightEdge, y: textY, size: 10.5, tracking: 1.5, color: palette.inkFaint, alignRight: true)
        let markSize: CGFloat = 13
        let markX = rightEdge - brandW - 8 - markSize
        drawInterleafCreaseMark(cg: cg, x: markX, y: textY - 0.5, size: markSize, palette: palette)

        if let folio {
            drawMonoLabel(folio, x: markX - 12, y: textY, size: 11, tracking: 0.8, color: palette.inkFaint, alignRight: true)
        }
    }

    private static func drawInterleafCreaseMark(cg: CGContext, x: CGFloat, y: CGFloat, size: CGFloat, palette: WashiCardPalette) {
        cg.saveGState()
        cg.setStrokeColor(palette.accent.cgColor)
        cg.setLineWidth(1.25)
        cg.stroke(CGRect(x: x + 0.5, y: y + 0.5, width: size - 1, height: size - 1))

        cg.setAlpha(0.72)
        cg.setLineWidth(0.9)
        cg.move(to: CGPoint(x: x + size * 0.5, y: y + 0.5))
        cg.addLine(to: CGPoint(x: x + size * 0.5, y: y + size - 0.5))
        cg.move(to: CGPoint(x: x + 0.5, y: y + size * 0.5))
        cg.addLine(to: CGPoint(x: x + size - 0.5, y: y + size * 0.5))
        cg.strokePath()

        cg.setAlpha(0.45)
        cg.setLineWidth(0.75)
        cg.move(to: CGPoint(x: x + 1, y: y + 1))
        cg.addLine(to: CGPoint(x: x + size - 1, y: y + size - 1))
        cg.move(to: CGPoint(x: x + size - 1, y: y + 1))
        cg.addLine(to: CGPoint(x: x + 1, y: y + size - 1))
        cg.strokePath()
        cg.restoreGState()
    }

    // MARK: - Typography & Measurement Helpers

    private static func bodyFont(_ family: ReaderFontFamily, size: CGFloat, weight: UIFont.Weight = .regular, italic: Bool = false) -> UIFont {
        switch family {
        case .serif:
            return InterleafFonts.uiSerifFont(size, weight: weight, italic: italic)
        case .sans:
            return InterleafFonts.uiSansFont(size - 0.5, weight: weight)
        }
    }

    private static func buildPassageAttributedText(
        passage: EngravePassageSelection,
        font: UIFont,
        palette: WashiCardPalette
    ) -> NSAttributedString {
        let multi = passage.verses.count > 1
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineHeightMultiple = 1.38
        paragraph.lineBreakMode = .byWordWrapping

        let out = NSMutableAttributedString()
        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: palette.ink,
            .paragraphStyle: paragraph,
        ]
        let numAttrs: [NSAttributedString.Key: Any] = [
            .font: InterleafFonts.uiMonoFont(max(10, font.pointSize * 0.52), weight: .semibold),
            .foregroundColor: palette.inkFaint,
            .baselineOffset: font.pointSize * 0.28,
            .paragraphStyle: paragraph,
        ]

        for (idx, v) in passage.verses.enumerated() {
            if idx > 0 { out.append(NSAttributedString(string: " ", attributes: baseAttrs)) }
            if multi {
                out.append(NSAttributedString(string: "\(v.verse) ", attributes: numAttrs))
            }
            let verseText = multi ? v.text : "“\(v.text)”"
            let piece = NSMutableAttributedString(string: verseText, attributes: baseAttrs)
            applyHighlights(to: piece, verse: v, offset: multi ? 0 : 1, palette: palette)
            out.append(piece)
        }
        return out
    }

    private static func buildInlineVersesAttributedText(
        verses: [EngraveScriptureVerse],
        font: UIFont,
        color: UIColor,
        palette: WashiCardPalette
    ) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineHeightMultiple = 1.32
        paragraph.lineBreakMode = .byTruncatingTail

        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
        ]
        let out = NSMutableAttributedString()
        let multi = verses.count > 1
        for (idx, v) in verses.enumerated() {
            if idx > 0 { out.append(NSAttributedString(string: " ", attributes: baseAttrs)) }
            let prefix = multi ? "\(v.verse) " : ""
            let raw = "\(prefix)\(v.text)"
            let piece = NSMutableAttributedString(string: raw, attributes: baseAttrs)
            applyHighlights(to: piece, verse: v, offset: prefix.count, palette: palette)
            out.append(piece)
        }
        return out
    }

    private static func applyHighlights(to attr: NSMutableAttributedString, verse: EngraveScriptureVerse, offset: Int, palette: WashiCardPalette) {
        let fullLen = attr.length
        if let whole = verse.wholeStyle, fullLen > 0 {
            let range = NSRange(location: 0, length: fullLen)
            if whole == .underline {
                attr.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
                attr.addAttribute(.underlineColor, value: palette.highlightWash(for: .underline), range: range)
            } else {
                attr.addAttribute(.backgroundColor, value: palette.highlightWash(for: whole), range: range)
            }
        }
        for span in verse.spans {
            let start = offset + span.start
            let len = span.end - span.start
            if start >= 0 && len > 0 && start + len <= fullLen {
                let range = NSRange(location: start, length: len)
                if span.style == .underline {
                    attr.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
                    attr.addAttribute(.underlineColor, value: palette.highlightWash(for: .underline), range: range)
                } else {
                    attr.addAttribute(.backgroundColor, value: palette.highlightWash(for: span.style), range: range)
                }
            }
        }
    }

    private static func buildNoteAttributedText(
        text: String,
        font: UIFont,
        palette: WashiCardPalette
    ) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineHeightMultiple = 1.42
        paragraph.paragraphSpacing = 6

        let lines = text.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let out = NSMutableAttributedString()

        for (idx, line) in lines.enumerated() {
            if idx > 0 { out.append(NSAttributedString(string: "\n")) }
            let isBullet = line.hasPrefix("- ")
            let body = isBullet ? String(line.dropFirst(2)) : line
            if isBullet {
                out.append(NSAttributedString(string: "–  ", attributes: [
                    .font: InterleafFonts.uiMonoFont(max(11, font.pointSize * 0.78), weight: .semibold),
                    .foregroundColor: palette.accent,
                    .paragraphStyle: paragraph,
                ]))
            }
            // Render inline [[REF]] and lightweight *italic* / **bold** emphasis
            let isSans = font.fontName.lowercased().contains("sourcesans")
            for seg in LeafHighlighter.splitNoteEmphasis(body) {
                if seg.kind == .marker { continue }
                let rendered = replaceWikiRefs(seg.text)
                let segFont: UIFont
                switch seg.kind {
                case .bold:
                    segFont = isSans
                        ? InterleafFonts.uiSansFont(font.pointSize, weight: .semibold)
                        : InterleafFonts.uiSerifFont(font.pointSize, weight: .bold)
                case .italic:
                    segFont = isSans
                        ? InterleafFonts.uiSansFont(font.pointSize, weight: .regular, italic: true)
                        : InterleafFonts.uiSerifFont(font.pointSize, weight: .regular, italic: true)
                case .boldItalic:
                    segFont = isSans
                        ? InterleafFonts.uiSansFont(font.pointSize, weight: .semibold, italic: true)
                        : InterleafFonts.uiSerifFont(font.pointSize, weight: .bold, italic: true)
                case .plain, .marker:
                    segFont = font
                }
                out.append(NSAttributedString(string: rendered, attributes: [
                    .font: segFont,
                    .foregroundColor: palette.ink,
                    .paragraphStyle: paragraph,
                ]))
            }
        }
        return out
    }

    private static func replaceWikiRefs(_ text: String) -> String {
        guard text.contains("[[") else { return text }
        guard let regex = try? NSRegularExpression(pattern: #"\[\[([^\]]+)\]\]"#) else { return text }
        let ns = text as NSString
        let matches = regex.matches(in: text, range: NSRange(location: 0, length: ns.length))
        if matches.isEmpty { return text }
        var result = text
        for match in matches.reversed() {
            let inner = ns.substring(with: match.range(at: 1))
            let label = BibleCanon.parseRef(inner).map { BibleCanon.humanRefLabel($0.canonical) } ?? inner
            if let r = Range(match.range, in: result) {
                result.replaceSubrange(r, with: label)
            }
        }
        return result
    }

    private static func measureHeight(_ attr: NSAttributedString, width: CGFloat) -> CGFloat {
        let rect = attr.boundingRect(
            with: CGSize(width: max(40, width), height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            context: nil
        )
        return ceil(rect.height)
    }

    private static func measureSingleNoteHeight(
        note: EngraveNoteEntry,
        width: CGFloat,
        options: EngraveOptions,
        readingFont: ReaderFontFamily,
        fontSize: CGFloat
    ) -> CGFloat {
        let pal = WashiCardPalette.resolve(options.theme)
        var h: CGFloat = 22 + 42 + 20 // eyebrow + ref heading + divider
        if options.showScripture && !note.scripture.isEmpty {
            let qFont = bodyFont(readingFont, size: max(13.5, fontSize * 0.72), italic: true)
            let qAttr = buildInlineVersesAttributedText(verses: note.scripture, font: qFont, color: pal.inkSoft, palette: pal)
            h += min(measureHeight(qAttr, width: width - 28), 170) + 38
        }
        let noteAttr = buildNoteAttributedText(text: note.text, font: bodyFont(readingFont, size: fontSize), palette: pal)
        h += measureHeight(noteAttr, width: width) + 14
        if (options.showTags && !note.tags.isEmpty) || note.blame.actorKind == .ai {
            h += 24
        }
        return h
    }

    private static func measureChapterEntryHeight(
        note: EngraveNoteEntry,
        width: CGFloat,
        options: EngraveOptions,
        readingFont: ReaderFontFamily
    ) -> CGFloat {
        let pal = WashiCardPalette.resolve(options.theme)
        var h: CGFloat = note.scopeKind == .verse ? 18 : 0
        if options.showScripture && note.scopeKind == .verse && !note.scripture.isEmpty {
            let qFont = bodyFont(readingFont, size: 13.5, italic: true)
            let qAttr = buildInlineVersesAttributedText(verses: Array(note.scripture.prefix(2)), font: qFont, color: pal.inkSoft, palette: pal)
            h += min(measureHeight(qAttr, width: width - 22), 78) + 22
        }
        let fontSize: CGFloat = note.scopeKind == .verse ? 16.5 : 18.5
        let noteAttr = buildNoteAttributedText(text: note.text, font: bodyFont(readingFont, size: fontSize), palette: pal)
        h += measureHeight(noteAttr, width: width) + 10
        if (options.showTags && !note.tags.isEmpty) || note.blame.actorKind == .ai {
            h += 20
        }
        return h
    }

    private static func drawRegisterTick(cg: CGContext, x: CGFloat, y: CGFloat, height: CGFloat, palette: WashiCardPalette) {
        cg.setFillColor(palette.accent.cgColor)
        cg.fill(CGRect(x: x, y: y, width: 2.5, height: height))
    }

    private static func drawHairline(cg: CGContext, x: CGFloat, y: CGFloat, width: CGFloat, color: UIColor, thickness: CGFloat = 1.0) {
        cg.setFillColor(color.cgColor)
        cg.fill(CGRect(x: x, y: y, width: width, height: thickness))
    }

    @discardableResult
    private static func drawMonoLabel(
        _ text: String,
        x: CGFloat,
        y: CGFloat,
        size: CGFloat,
        tracking: CGFloat,
        color: UIColor,
        alignRight: Bool = false,
        maxWidth: CGFloat? = nil
    ) -> CGFloat {
        let attrs: [NSAttributedString.Key: Any] = [
            .font: InterleafFonts.uiMonoFont(size, weight: .medium),
            .foregroundColor: color,
            .kern: tracking,
        ]
        var display = text
        var sz = (display as NSString).size(withAttributes: attrs)
        if let maxWidth, sz.width > maxWidth {
            while display.count > 2 && sz.width > maxWidth {
                display.removeLast()
                sz = ((display + "…") as NSString).size(withAttributes: attrs)
            }
            display += "…"
        }
        let drawX = alignRight ? (x - sz.width) : x
        (display as NSString).draw(at: CGPoint(x: drawX, y: y), withAttributes: attrs)
        return sz.width
    }

    private static func footerProvenanceText(for note: EngraveNoteEntry, data: EngraveSourceData, showAuthor: Bool) -> String {
        guard showAuthor else { return data.translation.rawValue }
        let actor = BibleCanon.formatActorDisplay(note.blame.by.isEmpty ? data.headerBy : note.blame.by, compactAi: true)
        if let date = note.blame.date ?? data.headerDate, !date.isEmpty {
            return "\(actor)  ·  \(date)"
        }
        return actor
    }

    private static func chapterAuthorLine(data: EngraveSourceData) -> String {
        let actor = BibleCanon.formatActorDisplay(data.headerBy)
        if let date = data.headerDate, !date.isEmpty {
            return "\(actor)  ·  \(date)"
        }
        return actor
    }
}
