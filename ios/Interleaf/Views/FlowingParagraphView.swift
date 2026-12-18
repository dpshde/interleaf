import SwiftUI
import UIKit

extension NSAttributedString.Key {
    static let interleafVerseRef = NSAttributedString.Key("interleaf.verseRef")
}

/// Renders flowing printed-Bible paragraphs (or clean hanging-indent VBV lines) using CoreText/TextKit,
/// with tight inline translucent highlighter washes, Strong's word alignment, superscript verse numbers,
/// and exact per-verse tap detection — zero verse boxes.
struct FlowingParagraphView: UIViewRepresentable {
    fileprivate struct RenderKey: Equatable {
        let firstRef: String
        let count: Int
        let translation: BibleTranslation
        let v11n: VersificationMode
        let layout: ReaderLayout
        let fontFamily: ReaderFontFamily
        let isDark: Bool
        let workspaceRevision: Int
        let corpusRevision: Int
        let selectedSubset: [String]
    }

    let verses: [VerseEntry]
    let translation: BibleTranslation
    let v11n: VersificationMode
    let layout: ReaderLayout
    let fontFamily: ReaderFontFamily
    let palette: ThemePalette
    let marksByVerse: [String: [MarkArtifact]]
    let notesByVerse: [String: [NoteArtifact]]
    let xrefsByVerse: [String: [XrefArtifact]]
    let incomingXrefsByVerse: [String: [XrefArtifact]]
    let chainsByVerse: [String: [ChainDef]]
    let readsByVerse: [String: [ReadArtifact]]
    let selectedVerses: Set<String>
    let workspaceRevision: Int
    let corpus: BibleCorpus
    let onTapVerse: (String) -> Void

    private func currentRenderKey() -> RenderKey {
        let selSub = selectedVerses.isEmpty
            ? []
            : verses.compactMap { selectedVerses.contains($0.ref) ? $0.ref : nil }
        return RenderKey(
            firstRef: verses.first?.ref ?? "",
            count: verses.count,
            translation: translation,
            v11n: v11n,
            layout: layout,
            fontFamily: fontFamily,
            isDark: palette.isDark,
            workspaceRevision: workspaceRevision,
            corpusRevision: corpus.revision,
            selectedSubset: selSub
        )
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onTapVerse: onTapVerse)
    }

    func makeUIView(context: Context) -> VerseTextView {
        let tv = VerseTextView()
        tv.isEditable = false
        tv.isSelectable = false
        tv.isScrollEnabled = false
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.setContentHuggingPriority(.required, for: .vertical)

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTap(_:)))
        tv.addGestureRecognizer(tap)
        return tv
    }

    func updateUIView(_ tv: VerseTextView, context: Context) {
        context.coordinator.onTapVerse = onTapVerse
        let key = currentRenderKey()
        if context.coordinator.lastRenderKey == key {
            return
        }
        context.coordinator.lastRenderKey = key
        context.coordinator.lastMeasuredWidth = 0
        context.coordinator.lastMeasuredHeight = 0
        tv.attributedText = buildAttributedText()
        tv.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: VerseTextView, context: Context) -> CGSize? {
        let width = proposal.width ?? max(280, uiView.bounds.width > 0 ? uiView.bounds.width : 350)
        let roundedW = width.rounded()
        if context.coordinator.lastMeasuredWidth == roundedW, context.coordinator.lastMeasuredHeight > 0 {
            return CGSize(width: width, height: context.coordinator.lastMeasuredHeight)
        }
        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let height = ceil(fitting.height)
        context.coordinator.lastMeasuredWidth = roundedW
        context.coordinator.lastMeasuredHeight = height
        return CGSize(width: width, height: height)
    }

    private func buildAttributedText() -> NSAttributedString {
        let result = NSMutableAttributedString()
        let isVbv = layout == .vbv
        let bodyFont = InterleafFonts.uiReadingFont(family: fontFamily, size: isVbv ? 18.5 : 19.0)
        let numFont = InterleafFonts.uiVerseNumberFont(vbv: isVbv)

        let paraStyle = NSMutableParagraphStyle()
        paraStyle.lineSpacing = isVbv ? 7.5 : 8.5
        if isVbv {
            paraStyle.headIndent = 26
            paraStyle.firstLineHeadIndent = 0
            paraStyle.paragraphSpacing = 11
            paraStyle.tabStops = [NSTextTab(textAlignment: .left, location: 26)]
        }

        for (vIdx, verse) in verses.enumerated() {
            let vMarks = marksByVerse[verse.ref] ?? []
            let staticMarks = vMarks.filter { $0.ruleName == nil }
            let ruleMarks = vMarks.filter { $0.ruleName != nil }
            let vNotes = notesByVerse[verse.ref] ?? []
            let vXrefs = xrefsByVerse[verse.ref] ?? []
            let vInXrefs = incomingXrefsByVerse[verse.ref] ?? []
            let vChains = chainsByVerse[verse.ref] ?? []
            let vReads = readsByVerse[verse.ref] ?? []
            let hasHumanArtifact =
                vNotes.contains { !$0.blame.isUnverifiedAi } ||
                vXrefs.contains { !$0.blame.isUnverifiedAi } ||
                vInXrefs.contains { !$0.blame.isUnverifiedAi } ||
                vChains.contains { !$0.blame.isUnverifiedAi } ||
                vReads.contains { !$0.blame.isUnverifiedAi }
            let hasPendingAi =
                vNotes.contains { $0.blame.isUnverifiedAi } ||
                vXrefs.contains { $0.blame.isUnverifiedAi } ||
                vInXrefs.contains { $0.blame.isUnverifiedAi } ||
                vChains.contains { $0.blame.isUnverifiedAi } ||
                vReads.contains { $0.blame.isUnverifiedAi }
            let isSelected = selectedVerses.contains(verse.ref)
            let numDisp = BibleCanon.displayVerseNumber(book: verse.book, chapter: verse.chapter, verse: verse.verse, v11n: v11n)

            // Verse number superscript (or aligned mono lead in VBV) — clean color semantics, zero stray dots.
            // Numbering shifts (v11n) use a subtle dotted underline so they never collide with user study color.
            let numColor: UIColor = hasHumanArtifact
                ? palette.uiAccent
                : (hasPendingAi ? palette.uiAi : palette.uiInkFaint)
            var numAttrs: [NSAttributedString.Key: Any] = [
                .font: numFont,
                .foregroundColor: numColor,
                .paragraphStyle: paraStyle,
                .interleafVerseRef: verse.ref,
            ]
            if numDisp.shifted {
                numAttrs[.underlineStyle] = NSUnderlineStyle.single.rawValue | NSUnderlineStyle.patternDot.rawValue
            }
            if !isVbv {
                numAttrs[.baselineOffset] = 5.5
            }
            result.append(NSAttributedString(string: numDisp.label, attributes: numAttrs))

            result.append(NSAttributedString(
                string: isVbv ? "\t" : "\u{2009}",
                attributes: [.font: bodyFont, .paragraphStyle: paraStyle, .interleafVerseRef: verse.ref]
            ))

            // Build verse text with inline highlights (whole-verse, phrase, or Strong's word-aligned rules)
            let fullText = verse.text(for: translation)
            let wholeVerseMark = staticMarks.first { $0.quote == nil }
            let nsText = fullText as NSString
            let lowerText = fullText.lowercased()

            struct TextSpan {
                let start: Int
                let end: Int
                let style: MarkStyle
            }

            var spans: [TextSpan] = []
            var fallbackMark: MarkArtifact?

            func pushSpan(_ start: Int, _ end: Int, _ style: MarkStyle) {
                guard start >= 0, end > start, end <= nsText.length else { return }
                if !spans.contains(where: { start < $0.end && end > $0.start }) {
                    spans.append(TextSpan(start: start, end: end, style: style))
                }
            }

            for m in staticMarks {
                guard let quote = m.quote, !quote.isEmpty else { continue }
                let range = nsText.range(of: quote, options: .caseInsensitive)
                if range.location != NSNotFound {
                    pushSpan(range.location, range.location + range.length, m.style)
                } else {
                    // Check if quote matches another verse in range; otherwise genuine translation mismatch fallback
                    let matchesOther = BibleCanon.expandRefToVerses(m.ref).contains { vr in
                        (corpus.verse(vr)?.text(for: translation) ?? "").localizedCaseInsensitiveContains(quote)
                    }
                    if !matchesOther {
                        fallbackMark = m
                    }
                }
            }

            let alignedWords = corpus.strongsWords(for: verse.ref)
            for rm in ruleMarks {
                if let q = rm.quote, !q.isEmpty {
                    var searchStart = 0
                    while searchStart < nsText.length {
                        let r = nsText.range(of: q, options: .caseInsensitive, range: NSRange(location: searchStart, length: nsText.length - searchStart))
                        if r.location == NSNotFound { break }
                        pushSpan(r.location, r.location + r.length, rm.style)
                        searchStart = r.location + r.length
                    }
                    continue
                }
                for code in rm.matchedStrongs ?? [] {
                    var hitAny = false
                    for pair in alignedWords where pair.code == code {
                        let escaped = NSRegularExpression.escapedPattern(for: pair.word)
                        if let re = try? NSRegularExpression(pattern: "\\b\(escaped)\\b", options: .caseInsensitive) {
                            for match in re.matches(in: fullText, range: NSRange(location: 0, length: nsText.length)) {
                                pushSpan(match.range.location, match.range.location + match.range.length, rm.style)
                                hitAny = true
                            }
                        }
                        if !hitAny {
                            let r = nsText.range(of: pair.word, options: .caseInsensitive)
                            if r.location != NSNotFound {
                                pushSpan(r.location, r.location + r.length, rm.style)
                                hitAny = true
                            }
                        }
                    }
                    if !hitAny {
                        let pattern = StudyQueryEngine.strongsWordPatterns[code] ?? corpus.strongs(code).flatMap { entry in
                            let words = entry.gloss
                                .components(separatedBy: CharacterSet(charactersIn: ",;/"))
                                .map { $0.trimmingCharacters(in: .whitespaces) }
                                .filter { $0.count >= 3 }
                                .map { NSRegularExpression.escapedPattern(for: $0) }
                            return words.isEmpty ? nil : "\\b(?:\(words.joined(separator: "|")))\\b"
                        }
                        if let pat = pattern, let re = try? NSRegularExpression(pattern: pat, options: .caseInsensitive) {
                            for match in re.matches(in: fullText, range: NSRange(location: 0, length: nsText.length)) {
                                pushSpan(match.range.location, match.range.location + match.range.length, rm.style)
                            }
                        }
                    }
                }
            }
            _ = lowerText

            let verseAttr = NSMutableAttributedString(
                string: fullText,
                attributes: [
                    .font: bodyFont,
                    .foregroundColor: palette.uiInk,
                    .paragraphStyle: paraStyle,
                    .interleafVerseRef: verse.ref,
                ]
            )

            // Apply whole-verse or cross-translation fallback mark
            if let wrap = wholeVerseMark ?? fallbackMark {
                let fullRange = NSRange(location: 0, length: nsText.length)
                if wrap.style == .underline {
                    verseAttr.addAttributes([
                        .underlineStyle: NSUnderlineStyle.single.rawValue,
                        .underlineColor: palette.uiAccent,
                    ], range: fullRange)
                } else {
                    verseAttr.addAttribute(.backgroundColor, value: palette.uiHighlightColor(for: wrap.style), range: fullRange)
                }
            }

            // Apply inline phrase / Strong's rule highlight spans
            for sp in spans {
                let r = NSRange(location: sp.start, length: sp.end - sp.start)
                if sp.style == .underline {
                    verseAttr.addAttributes([
                        .underlineStyle: NSUnderlineStyle.single.rawValue,
                        .underlineColor: palette.uiAccent,
                    ], range: r)
                } else {
                    verseAttr.addAttribute(.backgroundColor, value: palette.uiHighlightColor(for: sp.style), range: r)
                }
            }

            // Selection wash overrides background gently when verse is focused
            if isSelected {
                verseAttr.addAttribute(.backgroundColor, value: palette.uiSelTint, range: NSRange(location: 0, length: nsText.length))
            }

            result.append(verseAttr)

            if vIdx + 1 < verses.count {
                result.append(NSAttributedString(
                    string: isVbv ? "\n" : " ",
                    attributes: [.font: bodyFont, .paragraphStyle: paraStyle]
                ))
            }
        }

        return result
    }

    final class VerseTextView: UITextView {}

    @MainActor
    final class Coordinator: NSObject {
        var onTapVerse: (String) -> Void
        fileprivate var lastRenderKey: RenderKey?
        var lastMeasuredWidth: CGFloat = 0
        var lastMeasuredHeight: CGFloat = 0

        init(onTapVerse: @escaping (String) -> Void) {
            self.onTapVerse = onTapVerse
        }

        @objc func handleTap(_ gesture: UITapGestureRecognizer) {
            guard let tv = gesture.view as? UITextView else { return }
            let location = gesture.location(in: tv)
            guard let position = tv.closestPosition(to: location) else { return }
            let offset = tv.offset(from: tv.beginningOfDocument, to: position)
            let length = tv.attributedText.length
            guard length > 0 else { return }

            let clamped = min(max(0, offset), length - 1)
            if let ref = tv.attributedText.attribute(.interleafVerseRef, at: clamped, effectiveRange: nil) as? String {
                InterleafHaptics.tap()
                onTapVerse(ref)
                return
            }
            // Check neighboring character in case user tapped trailing space
            if clamped > 0,
               let ref = tv.attributedText.attribute(.interleafVerseRef, at: clamped - 1, effectiveRange: nil) as? String {
                InterleafHaptics.tap()
                onTapVerse(ref)
            }
        }
    }
}
