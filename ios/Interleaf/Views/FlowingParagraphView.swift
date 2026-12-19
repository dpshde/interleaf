import SwiftUI
import UIKit

extension NSAttributedString.Key {
    static let interleafVerseRef = NSAttributedString.Key("interleaf.verseRef")
}

/// Weak registry of currently mounted `VerseTextView` instances in a `ReaderStreamView`
/// so a press-and-hold drag gesture can hit-test verses smoothly across paragraph boundaries.
@MainActor
final class VerseDragHitRegistry {
    private struct WeakBox {
        weak var view: FlowingParagraphView.VerseTextView?
    }

    private var entries: [ObjectIdentifier: WeakBox] = [:]

    func register(_ view: FlowingParagraphView.VerseTextView) {
        entries[ObjectIdentifier(view)] = WeakBox(view: view)
    }

    func unregister(_ view: FlowingParagraphView.VerseTextView) {
        entries.removeValue(forKey: ObjectIdentifier(view))
    }

    /// Resolves the verse ref under `windowPoint` across all mounted paragraphs,
    /// falling back to the vertically nearest paragraph when dragging across a paragraph gap or heading.
    func verseRef(atWindowPoint windowPoint: CGPoint) -> String? {
        var liveViews: [FlowingParagraphView.VerseTextView] = []
        var staleKeys: [ObjectIdentifier] = []

        for (key, box) in entries {
            if let tv = box.view {
                if tv.window != nil && !tv.isHidden && tv.alpha > 0.01 && tv.bounds.height > 1 {
                    liveViews.append(tv)
                }
            } else {
                staleKeys.append(key)
            }
        }
        for key in staleKeys {
            entries.removeValue(forKey: key)
        }

        // 1. Direct hit inside (or immediately beside) a paragraph
        for tv in liveViews {
            let local = tv.convert(windowPoint, from: nil)
            if tv.bounds.insetBy(dx: -24, dy: -4).contains(local),
               let ref = Self.verseRef(in: tv, at: local) {
                return ref
            }
        }

        // 2. Smooth gap / heading fallback: pick the vertically closest mounted paragraph
        var closest: (view: FlowingParagraphView.VerseTextView, dist: CGFloat)?
        for tv in liveViews {
            let frameInWindow = tv.convert(tv.bounds, to: nil)
            let dy: CGFloat
            if windowPoint.y < frameInWindow.minY {
                dy = frameInWindow.minY - windowPoint.y
            } else if windowPoint.y > frameInWindow.maxY {
                dy = windowPoint.y - frameInWindow.maxY
            } else {
                dy = 0
            }
            if dy <= 110, closest == nil || dy < closest!.dist {
                closest = (tv, dy)
            }
        }
        if let tv = closest?.view {
            let local = tv.convert(windowPoint, from: nil)
            return Self.verseRef(in: tv, at: local)
        }
        return nil
    }

    static func verseRef(in tv: UITextView, at rawPoint: CGPoint) -> String? {
        let length = tv.attributedText.length
        guard length > 0, tv.bounds.width > 0, tv.bounds.height > 0 else { return nil }
        let clampedPoint = CGPoint(
            x: min(max(0, rawPoint.x), max(0, tv.bounds.width - 1)),
            y: min(max(0, rawPoint.y), max(0, tv.bounds.height - 1))
        )
        guard let position = tv.closestPosition(to: clampedPoint) else { return nil }
        let offset = tv.offset(from: tv.beginningOfDocument, to: position)
        let clamped = min(max(0, offset), length - 1)
        if let ref = tv.attributedText.attribute(.interleafVerseRef, at: clamped, effectiveRange: nil) as? String {
            return ref
        }
        if clamped > 0,
           let ref = tv.attributedText.attribute(.interleafVerseRef, at: clamped - 1, effectiveRange: nil) as? String {
            return ref
        }
        if clamped + 1 < length,
           let ref = tv.attributedText.attribute(.interleafVerseRef, at: clamped + 1, effectiveRange: nil) as? String {
            return ref
        }
        return nil
    }
}

/// Renders flowing printed-Bible paragraphs (or clean hanging-indent VBV lines) using CoreText/TextKit,
/// with tight inline translucent highlighter washes, Strong's word alignment, superscript verse numbers,
/// exact per-verse tap detection, and press-hold + drag multi-verse range selection — zero verse boxes.
struct FlowingParagraphView: UIViewRepresentable {
    fileprivate struct RenderKey: Equatable {
        let firstRef: String
        let count: Int
        let translation: BibleTranslation
        let v11n: VersificationMode
        let layout: ReaderLayout
        let fontFamily: ReaderFontFamily
        let isDark: Bool
        let paragraphArtifactDigest: Int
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
    let hitRegistry: VerseDragHitRegistry
    let onTapVerse: (String) -> Void
    let onDragSelectBegan: (String) -> Void
    let onDragSelectMoved: (CGPoint) -> Void
    let onDragSelectEnded: () -> Void
    let onDragSelectCancelled: () -> Void

    private func currentRenderKey() -> RenderKey {
        let selSub = selectedVerses.isEmpty
            ? []
            : verses.compactMap { selectedVerses.contains($0.ref) ? $0.ref : nil }
        var hasher = Hasher()
        for verse in verses {
            let ref = verse.ref
            if let marks = marksByVerse[ref], !marks.isEmpty {
                hasher.combine(1)
                hasher.combine(marks.count)
                for m in marks {
                    hasher.combine(m.style)
                    hasher.combine(m.quote)
                    hasher.combine(m.ruleName)
                    hasher.combine(m.blame.isUnverifiedAi)
                }
            } else {
                hasher.combine(0)
            }
            if let notes = notesByVerse[ref], !notes.isEmpty {
                hasher.combine(notes.count)
                for n in notes { hasher.combine(n.blame.isUnverifiedAi) }
            }
            if let xrefs = xrefsByVerse[ref], !xrefs.isEmpty {
                hasher.combine(xrefs.count)
                for x in xrefs { hasher.combine(x.blame.isUnverifiedAi) }
            }
            if let inXrefs = incomingXrefsByVerse[ref], !inXrefs.isEmpty {
                hasher.combine(inXrefs.count)
                for x in inXrefs { hasher.combine(x.blame.isUnverifiedAi) }
            }
            if let chains = chainsByVerse[ref], !chains.isEmpty {
                hasher.combine(chains.count)
                for c in chains { hasher.combine(c.blame.isUnverifiedAi) }
            }
            if let reads = readsByVerse[ref], !reads.isEmpty {
                hasher.combine(reads.count)
            }
            hasher.combine(ref)
        }
        return RenderKey(
            firstRef: verses.first?.ref ?? "",
            count: verses.count,
            translation: translation,
            v11n: v11n,
            layout: layout,
            fontFamily: fontFamily,
            isDark: palette.isDark,
            paragraphArtifactDigest: hasher.finalize(),
            corpusRevision: corpus.revision,
            selectedSubset: selSub
        )
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(
            hitRegistry: hitRegistry,
            onTapVerse: onTapVerse,
            onDragSelectBegan: onDragSelectBegan,
            onDragSelectMoved: onDragSelectMoved,
            onDragSelectEnded: onDragSelectEnded,
            onDragSelectCancelled: onDragSelectCancelled
        )
    }

    func makeUIView(context: Context) -> VerseTextView {
        // TextKit 1 (`usingTextLayoutManager: false`) avoids TextKit 2 layout/WritingTools startup overhead
        // when jumping between chapters and rendering read-only attributed Scripture paragraphs.
        let tv = VerseTextView(usingTextLayoutManager: false)
        tv.isEditable = false
        tv.isSelectable = false
        tv.isScrollEnabled = false
        tv.autocorrectionType = .no
        tv.spellCheckingType = .no
        if #available(iOS 18.0, *) {
            tv.writingToolsBehavior = .none
        }
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.setContentHuggingPriority(.required, for: .vertical)

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTap(_:)))
        tv.addGestureRecognizer(tap)

        let longPress = UILongPressGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleLongPress(_:))
        )
        longPress.minimumPressDuration = 0.28
        longPress.allowableMovement = 14
        longPress.cancelsTouchesInView = true
        longPress.delegate = context.coordinator
        tv.addGestureRecognizer(longPress)

        hitRegistry.register(tv)
        return tv
    }

    func updateUIView(_ tv: VerseTextView, context: Context) {
        context.coordinator.hitRegistry = hitRegistry
        context.coordinator.onTapVerse = onTapVerse
        context.coordinator.onDragSelectBegan = onDragSelectBegan
        context.coordinator.onDragSelectMoved = onDragSelectMoved
        context.coordinator.onDragSelectEnded = onDragSelectEnded
        context.coordinator.onDragSelectCancelled = onDragSelectCancelled
        hitRegistry.register(tv)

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

    static func dismantleUIView(_ tv: VerseTextView, coordinator: Coordinator) {
        coordinator.unlockScrollViewIfNeeded()
        coordinator.hitRegistry.unregister(tv)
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

    private enum VerseBgWash: Equatable {
        case selected
        case mark(MarkStyle)

        func uiColor(in palette: ThemePalette) -> UIColor {
            switch self {
            case .selected: return palette.uiSelTint
            case .mark(let style): return palette.uiHighlightColor(for: style)
            }
        }
    }

    func buildAttributedText() -> NSAttributedString {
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

        struct TextSpan {
            let start: Int
            let end: Int
            let style: MarkStyle
        }

        struct PreparedVerse {
            let verse: VerseEntry
            let fullText: String
            let wholeWrap: MarkArtifact?
            let spans: [TextSpan]
            let isSelected: Bool
            let bgWash: VerseBgWash?
        }

        // Pre-resolve each verse's marks & continuous background wash so verse numbers,
        // thin spaces, and inter-verse spaces between matching highlights flow seamlessly.
        let prepared: [PreparedVerse] = verses.map { verse in
            let vMarks = marksByVerse[verse.ref] ?? []
            let staticMarks = vMarks.filter { $0.ruleName == nil }
            let ruleMarks = vMarks.filter { $0.ruleName != nil }
            let isSelected = selectedVerses.contains(verse.ref)

            let fullText = verse.text(for: translation)
            let wholeVerseMark = staticMarks.first { $0.quote == nil }
            let nsText = fullText as NSString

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

            let wholeWrap = wholeVerseMark ?? fallbackMark
            let bgWash: VerseBgWash?
            if isSelected {
                bgWash = .selected
            } else if let wrap = wholeWrap, wrap.style != .underline {
                bgWash = .mark(wrap.style)
            } else {
                bgWash = nil
            }

            return PreparedVerse(
                verse: verse,
                fullText: fullText,
                wholeWrap: wholeWrap,
                spans: spans,
                isSelected: isSelected,
                bgWash: bgWash
            )
        }

        for (vIdx, item) in prepared.enumerated() {
            let verse = item.verse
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
            let numDisp = BibleCanon.displayVerseNumber(book: verse.book, chapter: verse.chapter, verse: verse.verse, v11n: v11n)
            let inlineBgColor: UIColor? = isVbv ? nil : item.bgWash?.uiColor(in: palette)

            // Verse number superscript (or aligned mono lead in VBV) — clean color semantics, zero stray dots.
            // In flowing paragraph mode, whole-verse highlight / selection wash includes the verse number and thin space
            // so consecutive highlighted verses never punch white notches through the highlight ribbon.
            let numColor: UIColor = hasHumanArtifact
                ? palette.uiAccent
                : (hasPendingAi ? palette.uiAi : (inlineBgColor != nil ? palette.uiInkSoft : palette.uiInkFaint))
            var numAttrs: [NSAttributedString.Key: Any] = [
                .font: numFont,
                .foregroundColor: numColor,
                .paragraphStyle: paraStyle,
                .interleafVerseRef: verse.ref,
            ]
            if let inlineBgColor {
                numAttrs[.backgroundColor] = inlineBgColor
            }
            if numDisp.shifted {
                numAttrs[.underlineStyle] = NSUnderlineStyle.single.rawValue | NSUnderlineStyle.patternDot.rawValue
            }
            if !isVbv {
                numAttrs[.baselineOffset] = 5.5
            }
            result.append(NSAttributedString(string: numDisp.label, attributes: numAttrs))

            var leadSepAttrs: [NSAttributedString.Key: Any] = [
                .font: bodyFont,
                .paragraphStyle: paraStyle,
                .interleafVerseRef: verse.ref,
            ]
            if let inlineBgColor {
                leadSepAttrs[.backgroundColor] = inlineBgColor
            }
            result.append(NSAttributedString(
                string: isVbv ? "\t" : "\u{2009}",
                attributes: leadSepAttrs
            ))

            let nsText = item.fullText as NSString
            let verseAttr = NSMutableAttributedString(
                string: item.fullText,
                attributes: [
                    .font: bodyFont,
                    .foregroundColor: palette.uiInk,
                    .paragraphStyle: paraStyle,
                    .interleafVerseRef: verse.ref,
                ]
            )

            // Apply whole-verse or cross-translation fallback mark
            if let wrap = item.wholeWrap {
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
            for sp in item.spans {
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
            if item.isSelected {
                verseAttr.addAttribute(.backgroundColor, value: palette.uiSelTint, range: NSRange(location: 0, length: nsText.length))
            }

            result.append(verseAttr)

            if vIdx + 1 < prepared.count {
                var joinAttrs: [NSAttributedString.Key: Any] = [
                    .font: bodyFont,
                    .paragraphStyle: paraStyle,
                ]
                if !isVbv, let wash = item.bgWash, prepared[vIdx + 1].bgWash == wash {
                    joinAttrs[.backgroundColor] = wash.uiColor(in: palette)
                }
                result.append(NSAttributedString(
                    string: isVbv ? "\n" : " ",
                    attributes: joinAttrs
                ))
            }
        }

        return result
    }

    final class VerseTextView: UITextView {}

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var hitRegistry: VerseDragHitRegistry
        var onTapVerse: (String) -> Void
        var onDragSelectBegan: (String) -> Void
        var onDragSelectMoved: (CGPoint) -> Void
        var onDragSelectEnded: () -> Void
        var onDragSelectCancelled: () -> Void
        fileprivate var lastRenderKey: RenderKey?
        var lastMeasuredWidth: CGFloat = 0
        var lastMeasuredHeight: CGFloat = 0
        private weak var lockedScrollView: UIScrollView?
        private var dragActive: Bool = false

        init(
            hitRegistry: VerseDragHitRegistry,
            onTapVerse: @escaping (String) -> Void,
            onDragSelectBegan: @escaping (String) -> Void,
            onDragSelectMoved: @escaping (CGPoint) -> Void,
            onDragSelectEnded: @escaping () -> Void,
            onDragSelectCancelled: @escaping () -> Void
        ) {
            self.hitRegistry = hitRegistry
            self.onTapVerse = onTapVerse
            self.onDragSelectBegan = onDragSelectBegan
            self.onDragSelectMoved = onDragSelectMoved
            self.onDragSelectEnded = onDragSelectEnded
            self.onDragSelectCancelled = onDragSelectCancelled
        }

        private static func findEnclosingScrollView(from view: UIView?) -> UIScrollView? {
            var cur = view?.superview
            while let v = cur {
                if let sv = v as? UIScrollView, sv.isScrollEnabled {
                    return sv
                }
                cur = v.superview
            }
            return nil
        }

        func unlockScrollViewIfNeeded() {
            if let sv = lockedScrollView {
                sv.panGestureRecognizer.isEnabled = true
                lockedScrollView = nil
            }
            dragActive = false
        }

        // Do NOT recognize simultaneously with UIScrollView's pan recognizer:
        // - Immediate finger movement cancels the long press so vertical scrolling stays 100% fluid.
        // - Holding still for 280ms claims the touch for range selection and prevents scroll hijacking.
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            false
        }

        @objc func handleTap(_ gesture: UITapGestureRecognizer) {
            guard !dragActive, let tv = gesture.view as? UITextView else { return }
            let location = gesture.location(in: tv)
            if let ref = VerseDragHitRegistry.verseRef(in: tv, at: location) {
                InterleafHaptics.tap()
                onTapVerse(ref)
            }
        }

        @objc func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
            guard let tv = gesture.view as? VerseTextView else { return }
            switch gesture.state {
            case .began:
                let local = gesture.location(in: tv)
                guard let ref = VerseDragHitRegistry.verseRef(in: tv, at: local) else {
                    gesture.isEnabled = false
                    gesture.isEnabled = true
                    return
                }
                dragActive = true
                if let sv = Self.findEnclosingScrollView(from: tv) {
                    lockedScrollView = sv
                    sv.panGestureRecognizer.isEnabled = false
                }
                InterleafHaptics.medium()
                onDragSelectBegan(ref)

            case .changed:
                guard dragActive else { return }
                let windowPt = gesture.location(in: nil)
                onDragSelectMoved(windowPt)

            case .ended:
                let wasActive = dragActive
                unlockScrollViewIfNeeded()
                if wasActive {
                    onDragSelectEnded()
                }

            case .cancelled, .failed:
                let wasActive = dragActive
                unlockScrollViewIfNeeded()
                if wasActive {
                    onDragSelectCancelled()
                }

            default:
                break
            }
        }
    }
}
