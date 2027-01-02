import SwiftUI
import UIKit

extension NSAttributedString.Key {
    static let interleafVerseRef = NSAttributedString.Key("interleaf.verseRef")
    /// Custom paper-highlighter wash attribute rendered by `HighlightLayoutManager` tightly
    /// around text baselines (never bleeding into paragraph `lineSpacing` or superscript height).
    static let interleafHighlightColor = NSAttributedString.Key("interleaf.highlightColor")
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
    static let spotlightDimFactor: CGFloat = 0.42

    private static let regexCacheLock = NSLock()
    nonisolated(unsafe) private static var regexCache: [String: NSRegularExpression] = [:]

    private static func cachedCaseInsensitiveRegex(_ pattern: String) -> NSRegularExpression? {
        regexCacheLock.lock()
        if let hit = regexCache[pattern] {
            regexCacheLock.unlock()
            return hit
        }
        regexCacheLock.unlock()
        guard let compiled = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else {
            return nil
        }
        regexCacheLock.lock()
        if regexCache.count >= 1_024 {
            regexCache.removeAll(keepingCapacity: true)
        }
        regexCache[pattern] = compiled
        regexCacheLock.unlock()
        return compiled
    }

    fileprivate struct QuickRenderKey: Equatable {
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
        let spotlightSubset: [String]
    }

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
        let spotlightSubset: [String]

        func matchesIgnoringSpotlight(_ other: RenderKey) -> Bool {
            firstRef == other.firstRef
                && count == other.count
                && translation == other.translation
                && v11n == other.v11n
                && layout == other.layout
                && fontFamily == other.fontFamily
                && isDark == other.isDark
                && paragraphArtifactDigest == other.paragraphArtifactDigest
                && corpusRevision == other.corpusRevision
                && selectedSubset == other.selectedSubset
        }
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
    var spotlightVerses: Set<String> = []
    let workspaceRevision: Int
    let corpus: BibleCorpus
    let hitRegistry: VerseDragHitRegistry
    let onTapVerse: (String) -> Void
    var onShiftTapVerse: ((String) -> Void)? = nil
    let onDragSelectBegan: (String) -> Void
    let onDragSelectMoved: (CGPoint) -> Void
    let onDragSelectEnded: () -> Void
    let onDragSelectCancelled: () -> Void

    private func currentRenderKey(selectedSubset selSub: [String], spotlightSubset spotSub: [String]) -> RenderKey {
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
            selectedSubset: selSub,
            spotlightSubset: spotSub
        )
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(
            hitRegistry: hitRegistry,
            onTapVerse: onTapVerse,
            onShiftTapVerse: onShiftTapVerse,
            onDragSelectBegan: onDragSelectBegan,
            onDragSelectMoved: onDragSelectMoved,
            onDragSelectEnded: onDragSelectEnded,
            onDragSelectCancelled: onDragSelectCancelled
        )
    }

    func makeUIView(context: Context) -> VerseTextView {
        // Explicit TextKit 1 stack (`NSTextStorage` + `HighlightLayoutManager` + `NSTextContainer`):
        // avoids TextKit 2 startup overhead and renders tight paper-highlighter ribbons around text
        // baselines without bleeding into paragraph `lineSpacing` or superscript line inflation.
        let tv = VerseTextView()
        tv.isEditable = false
        tv.isSelectable = false
        tv.isScrollEnabled = false
        tv.clipsToBounds = false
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

        // Mac / iPad mouse & trackpad click-drag range selection (zero 280ms hold; indirectPointer only,
        // so direct finger touches on iPhone/iPad keep native scroll fluidity untouched).
        let pointerDrag = UIPanGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handlePointerDrag(_:))
        )
        pointerDrag.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        pointerDrag.maximumNumberOfTouches = 1
        pointerDrag.cancelsTouchesInView = true
        pointerDrag.delegate = context.coordinator
        tv.addGestureRecognizer(pointerDrag)

        tv.addInteraction(UIPointerInteraction(delegate: context.coordinator))

        hitRegistry.register(tv)
        return tv
    }

    func updateUIView(_ tv: VerseTextView, context: Context) {
        context.coordinator.hitRegistry = hitRegistry
        context.coordinator.onTapVerse = onTapVerse
        context.coordinator.onShiftTapVerse = onShiftTapVerse
        context.coordinator.onDragSelectBegan = onDragSelectBegan
        context.coordinator.onDragSelectMoved = onDragSelectMoved
        context.coordinator.onDragSelectEnded = onDragSelectEnded
        context.coordinator.onDragSelectCancelled = onDragSelectCancelled
        hitRegistry.register(tv)

        let selSub = selectedVerses.isEmpty
            ? []
            : verses.compactMap { selectedVerses.contains($0.ref) ? $0.ref : nil }
        let spotSub = spotlightVerses.isEmpty
            ? []
            : verses.compactMap { spotlightVerses.contains($0.ref) ? $0.ref : nil }
        let quickKey = QuickRenderKey(
            firstRef: verses.first?.ref ?? "",
            count: verses.count,
            translation: translation,
            v11n: v11n,
            layout: layout,
            fontFamily: fontFamily,
            isDark: palette.isDark,
            workspaceRevision: workspaceRevision,
            corpusRevision: corpus.revision,
            selectedSubset: selSub,
            spotlightSubset: spotSub
        )
        if context.coordinator.lastQuickKey == quickKey {
            return
        }
        context.coordinator.lastQuickKey = quickKey

        let key = currentRenderKey(selectedSubset: selSub, spotlightSubset: spotSub)
        let prevKey = context.coordinator.lastRenderKey
        if prevKey == key {
            return
        }
        context.coordinator.lastRenderKey = key
        tv.highlightLayoutManager.highlightBodyFont = InterleafFonts.uiReadingFont(
            family: fontFamily,
            size: layout == .vbv ? 18.5 : 19.0
        )
        let nextAttr = buildAttributedText()
        let isOnlySpotlightChange = prevKey.map { $0.matchesIgnoringSpotlight(key) } ?? false
        if isOnlySpotlightChange {
            // Color-only cross-dissolve preserves exact glyph metrics & intrinsic size (zero layout shift).
            if !UIAccessibility.isReduceMotionEnabled {
                let duration: TimeInterval = key.spotlightSubset.isEmpty ? 0.45 : 0.14
                UIView.transition(
                    with: tv,
                    duration: duration,
                    options: [.transitionCrossDissolve, .allowUserInteraction]
                ) {
                    tv.attributedText = nextAttr
                }
            } else {
                tv.attributedText = nextAttr
            }
            return
        }
        context.coordinator.lastMeasuredWidth = 0
        context.coordinator.lastMeasuredHeight = 0
        tv.attributedText = nextAttr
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

    private static func dimmed(_ color: UIColor, factor: CGFloat) -> UIColor {
        var alpha: CGFloat = 1
        if color.getRed(nil, green: nil, blue: nil, alpha: &alpha)
            || color.getWhite(nil, alpha: &alpha) {
            return color.withAlphaComponent(alpha * factor)
        }
        return color.withAlphaComponent(factor)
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
            let isSpotlightTarget: Bool
            let isDimmedBySpotlight: Bool
        }

        let hasSpotlight = !spotlightVerses.isEmpty

        // Pre-resolve each verse's marks & continuous background wash so verse numbers,
        // thin spaces, and inter-verse spaces between matching highlights flow seamlessly.
        let prepared: [PreparedVerse] = verses.map { verse in
            let vMarks = marksByVerse[verse.ref] ?? []
            let staticMarks = vMarks.filter { $0.ruleName == nil }
            let ruleMarks = vMarks.filter { $0.ruleName != nil }
            let isSelected = selectedVerses.contains(verse.ref)

            let fullText = verse.text(for: translation)
            let visualMarks = staticMarks.filter { $0.style != .none }
            let wholeVerseMark = visualMarks.first { $0.quote == nil }
            let nsText = fullText as NSString

            var spans: [TextSpan] = []
            var fallbackMark: MarkArtifact?

            func pushSpan(_ start: Int, _ end: Int, _ style: MarkStyle) {
                guard start >= 0, end > start, end <= nsText.length else { return }
                if !spans.contains(where: { start < $0.end && end > $0.start }) {
                    spans.append(TextSpan(start: start, end: end, style: style))
                }
            }

            for m in visualMarks {
                guard let quote = m.quote, !quote.isEmpty else { continue }
                if let sp = InterleafFFI.findPhraseSpan(in: fullText, quote: quote) {
                    pushSpan(sp.start, sp.end, m.style)
                } else {
                    // Check if quote matches another verse in range; otherwise genuine translation mismatch fallback
                    let matchesOther = BibleCanon.expandRefToVerses(m.ref).contains { vr in
                        let otherText = corpus.verse(vr)?.text(for: translation) ?? ""
                        return InterleafFFI.findPhraseSpan(in: otherText, quote: quote) != nil
                    }
                    if !matchesOther {
                        fallbackMark = m
                    }
                }
            }

            let alignedWords = corpus.strongsWords(for: verse.ref)
            for rm in ruleMarks {
                if let q = rm.quote, !q.isEmpty {
                    for sp in InterleafFFI.findPhraseSpans(in: fullText, quote: q, all: true) {
                        pushSpan(sp.start, sp.end, rm.style)
                    }
                    continue
                }
                for code in rm.matchedStrongs ?? [] {
                    var hitAny = false
                    for pair in alignedWords where pair.code == code {
                        let escaped = NSRegularExpression.escapedPattern(for: pair.word)
                        if let re = Self.cachedCaseInsensitiveRegex("\\b\(escaped)\\b") {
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
                        if let pat = pattern, let re = Self.cachedCaseInsensitiveRegex(pat) {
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

            let isSpotlightTarget = hasSpotlight && spotlightVerses.contains(verse.ref)
            let isDimmedBySpotlight = hasSpotlight && !isSpotlightTarget

            return PreparedVerse(
                verse: verse,
                fullText: fullText,
                wholeWrap: wholeWrap,
                spans: spans,
                isSelected: isSelected,
                bgWash: bgWash,
                isSpotlightTarget: isSpotlightTarget,
                isDimmedBySpotlight: isDimmedBySpotlight
            )
        }

        for (vIdx, item) in prepared.enumerated() {
            let verse = item.verse
            let vNotes = notesByVerse[verse.ref] ?? []
            let vXrefs = xrefsByVerse[verse.ref] ?? []
            let vInXrefs = incomingXrefsByVerse[verse.ref] ?? []
            let vChains = chainsByVerse[verse.ref] ?? []
            let vReads = readsByVerse[verse.ref] ?? []
            let vStaticMarks = (marksByVerse[verse.ref] ?? []).filter { $0.ruleName == nil }
            let hasHumanArtifact =
                vStaticMarks.contains { $0.style == .none && !$0.blame.isUnverifiedAi } ||
                vNotes.contains { !$0.blame.isUnverifiedAi } ||
                vXrefs.contains { !$0.blame.isUnverifiedAi } ||
                vInXrefs.contains { !$0.blame.isUnverifiedAi } ||
                vChains.contains { !$0.blame.isUnverifiedAi } ||
                vReads.contains { !$0.blame.isUnverifiedAi }
            let hasPendingAi =
                vStaticMarks.contains { $0.style == .none && $0.blame.isUnverifiedAi } ||
                vNotes.contains { $0.blame.isUnverifiedAi } ||
                vXrefs.contains { $0.blame.isUnverifiedAi } ||
                vInXrefs.contains { $0.blame.isUnverifiedAi } ||
                vChains.contains { $0.blame.isUnverifiedAi } ||
                vReads.contains { $0.blame.isUnverifiedAi }
            let numDisp = BibleCanon.displayVerseNumber(book: verse.book, chapter: verse.chapter, verse: verse.verse, v11n: v11n)
            let rawInlineBgColor: UIColor? = isVbv ? nil : item.bgWash?.uiColor(in: palette)
            let inlineBgColor: UIColor? = rawInlineBgColor.map {
                item.isDimmedBySpotlight ? Self.dimmed($0, factor: Self.spotlightDimFactor) : $0
            }

            // Verse number superscript (or aligned mono lead in VBV) — clean color semantics, zero stray dots.
            // In flowing paragraph mode, whole-verse highlight / selection wash includes the verse number and thin space
            // so consecutive highlighted verses never punch white notches through the highlight ribbon.
            let baseNumColor: UIColor = item.isSpotlightTarget
                ? palette.uiAccent
                : (hasHumanArtifact
                    ? palette.uiAccent
                    : (hasPendingAi ? palette.uiAi : (rawInlineBgColor != nil ? palette.uiInkSoft : palette.uiInkFaint)))
            let numColor: UIColor = item.isDimmedBySpotlight
                ? Self.dimmed(baseNumColor, factor: Self.spotlightDimFactor)
                : baseNumColor
            var numAttrs: [NSAttributedString.Key: Any] = [
                .font: numFont,
                .foregroundColor: numColor,
                .paragraphStyle: paraStyle,
                .interleafVerseRef: verse.ref,
            ]
            if let inlineBgColor {
                numAttrs[.interleafHighlightColor] = inlineBgColor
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
                leadSepAttrs[.interleafHighlightColor] = inlineBgColor
            }
            result.append(NSAttributedString(
                string: isVbv ? "\t" : "\u{2009}",
                attributes: leadSepAttrs
            ))

            let bodyInk: UIColor = item.isDimmedBySpotlight
                ? Self.dimmed(palette.uiInk, factor: Self.spotlightDimFactor)
                : palette.uiInk
            let underlineInk: UIColor = item.isDimmedBySpotlight
                ? Self.dimmed(palette.uiAccent, factor: Self.spotlightDimFactor)
                : palette.uiAccent

            let nsText = item.fullText as NSString
            let verseAttr = NSMutableAttributedString(
                string: item.fullText,
                attributes: [
                    .font: bodyFont,
                    .foregroundColor: bodyInk,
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
                        .underlineColor: underlineInk,
                    ], range: fullRange)
                } else {
                    let hlColor = palette.uiHighlightColor(for: wrap.style)
                    verseAttr.addAttribute(
                        .interleafHighlightColor,
                        value: item.isDimmedBySpotlight ? Self.dimmed(hlColor, factor: Self.spotlightDimFactor) : hlColor,
                        range: fullRange
                    )
                }
            }

            // Apply inline phrase / Strong's rule highlight spans
            for sp in item.spans {
                let r = NSRange(location: sp.start, length: sp.end - sp.start)
                if sp.style == .underline {
                    verseAttr.addAttributes([
                        .underlineStyle: NSUnderlineStyle.single.rawValue,
                        .underlineColor: underlineInk,
                    ], range: r)
                } else {
                    let hlColor = palette.uiHighlightColor(for: sp.style)
                    verseAttr.addAttribute(
                        .interleafHighlightColor,
                        value: item.isDimmedBySpotlight ? Self.dimmed(hlColor, factor: Self.spotlightDimFactor) : hlColor,
                        range: r
                    )
                }
            }

            // Selection wash overrides background gently when verse is focused
            if item.isSelected {
                let selColor = item.isDimmedBySpotlight
                    ? Self.dimmed(palette.uiSelTint, factor: Self.spotlightDimFactor)
                    : palette.uiSelTint
                verseAttr.addAttribute(.interleafHighlightColor, value: selColor, range: NSRange(location: 0, length: nsText.length))
            }

            result.append(verseAttr)

            if vIdx + 1 < prepared.count {
                var joinAttrs: [NSAttributedString.Key: Any] = [
                    .font: bodyFont,
                    .paragraphStyle: paraStyle,
                ]
                if !isVbv,
                   let wash = item.bgWash,
                   prepared[vIdx + 1].bgWash == wash,
                   prepared[vIdx + 1].isDimmedBySpotlight == item.isDimmedBySpotlight {
                    let washColor = wash.uiColor(in: palette)
                    joinAttrs[.interleafHighlightColor] = item.isDimmedBySpotlight
                        ? Self.dimmed(washColor, factor: Self.spotlightDimFactor)
                        : washColor
                }
                result.append(NSAttributedString(
                    string: isVbv ? "\n" : " ",
                    attributes: joinAttrs
                ))
            }
        }

        return result
    }

    final class HighlightLayoutManager: NSLayoutManager {
        var highlightBodyFont: UIFont = InterleafFonts.uiReadingFont(family: .serif, size: 19.0)

        /// Computes tight paper-highlighter vertical bounds around the text baseline,
        /// excluding paragraph `lineSpacing` below descenders and superscript inflation above.
        static func highlightVerticalBounds(baselineY: CGFloat, font: UIFont) -> (top: CGFloat, bottom: CGFloat) {
            let above = min(font.ascender + 0.5, max(font.capHeight + 4.0, font.ascender - 2.0))
            let below = max(abs(font.descender) + 0.5, 4.0)
            return (baselineY - above, baselineY + below)
        }

        override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
            super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
            guard let storage = textStorage, storage.length > 0, glyphsToShow.length > 0 else { return }
            let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
            guard charRange.location != NSNotFound, charRange.length > 0 else { return }

            let nsString = storage.string as NSString
            let ctx = UIGraphicsGetCurrentContext()
            ctx?.saveGState()
            defer { ctx?.restoreGState() }

            storage.enumerateAttribute(.interleafHighlightColor, in: charRange, options: []) { value, attrRange, _ in
                guard let color = value as? UIColor else { return }
                let runGlyphRange = self.glyphRange(forCharacterRange: attrRange, actualCharacterRange: nil)
                guard runGlyphRange.length > 0 else { return }
                color.setFill()

                self.enumerateLineFragments(forGlyphRange: runGlyphRange) { lineRect, _, textContainer, lineGlyphRange, _ in
                    var segGlyphRange = NSIntersectionRange(lineGlyphRange, runGlyphRange)
                    guard segGlyphRange.length > 0 else { return }

                    // Trim trailing soft-wrap whitespace at the right edge of a line so phrases
                    // wrapping across lines (e.g. "on | the first day") never leave a dangling yellow tail.
                    let lineCharRange = self.characterRange(forGlyphRange: lineGlyphRange, actualGlyphRange: nil)
                    while segGlyphRange.length > 0 {
                        let lastGlyph = NSMaxRange(segGlyphRange) - 1
                        let lastChar = self.characterIndexForGlyph(at: lastGlyph)
                        guard lastChar < nsString.length else { break }
                        let ch = nsString.character(at: lastChar)
                        if ch == 0x20 || ch == 0x0A || ch == 0x0D || ch == 0x09 {
                            segGlyphRange.length -= 1
                        } else {
                            break
                        }
                    }
                    guard segGlyphRange.length > 0 else { return }

                    let segRect = self.boundingRect(forGlyphRange: segGlyphRange, in: textContainer)
                    guard segRect.width > 0 else { return }

                    // Resolve exact nominal baseline of this line from a non-superscript body glyph.
                    var sampleGlyph = segGlyphRange.location
                    if lineCharRange.location != NSNotFound && lineCharRange.length > 0 {
                        for c in lineCharRange.location..<(lineCharRange.location + lineCharRange.length) {
                            if storage.attribute(.baselineOffset, at: c, effectiveRange: nil) == nil {
                                let g = self.glyphIndexForCharacter(at: c)
                                if NSLocationInRange(g, lineGlyphRange) {
                                    sampleGlyph = g
                                    break
                                }
                            }
                        }
                    }
                    let baselineY = origin.y + lineRect.minY + self.location(forGlyphAt: sampleGlyph).y
                    let (topY, bottomY) = Self.highlightVerticalBounds(baselineY: baselineY, font: self.highlightBodyFont)

                    let segCharRange = self.characterRange(forGlyphRange: segGlyphRange, actualGlyphRange: nil)
                    let hasLeftNeighbor = lineCharRange.location != NSNotFound
                        && segCharRange.location > lineCharRange.location
                        && storage.attribute(.interleafHighlightColor, at: segCharRange.location - 1, effectiveRange: nil) != nil
                    let hasRightNeighbor = lineCharRange.location != NSNotFound
                        && NSMaxRange(segCharRange) < NSMaxRange(lineCharRange)
                        && storage.attribute(.interleafHighlightColor, at: NSMaxRange(segCharRange), effectiveRange: nil) != nil
                    let padLeft: CGFloat = hasLeftNeighbor ? 0 : 1.5
                    let padRight: CGFloat = hasRightNeighbor ? 0 : 1.5

                    let drawRect = CGRect(
                        x: origin.x + segRect.minX - padLeft,
                        y: topY,
                        width: segRect.width + padLeft + padRight,
                        height: max(1, bottomY - topY)
                    )
                    UIBezierPath(roundedRect: drawRect, cornerRadius: 3.0).fill()
                }
            }
        }
    }

    final class VerseTextView: UITextView {
        let highlightLayoutManager: HighlightLayoutManager

        init() {
            let storage = NSTextStorage()
            let lm = HighlightLayoutManager()
            let tc = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
            tc.widthTracksTextView = true
            tc.lineFragmentPadding = 0
            lm.addTextContainer(tc)
            storage.addLayoutManager(lm)
            self.highlightLayoutManager = lm
            super.init(frame: .zero, textContainer: tc)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("init(coder:) not supported")
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate, UIPointerInteractionDelegate {
        var hitRegistry: VerseDragHitRegistry
        var onTapVerse: (String) -> Void
        var onShiftTapVerse: ((String) -> Void)?
        var onDragSelectBegan: (String) -> Void
        var onDragSelectMoved: (CGPoint) -> Void
        var onDragSelectEnded: () -> Void
        var onDragSelectCancelled: () -> Void
        fileprivate var lastQuickKey: QuickRenderKey?
        fileprivate var lastRenderKey: RenderKey?
        var lastMeasuredWidth: CGFloat = 0
        var lastMeasuredHeight: CGFloat = 0
        private weak var lockedScrollView: UIScrollView?
        private var dragActive: Bool = false

        init(
            hitRegistry: VerseDragHitRegistry,
            onTapVerse: @escaping (String) -> Void,
            onShiftTapVerse: ((String) -> Void)? = nil,
            onDragSelectBegan: @escaping (String) -> Void,
            onDragSelectMoved: @escaping (CGPoint) -> Void,
            onDragSelectEnded: @escaping () -> Void,
            onDragSelectCancelled: @escaping () -> Void
        ) {
            self.hitRegistry = hitRegistry
            self.onTapVerse = onTapVerse
            self.onShiftTapVerse = onShiftTapVerse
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
                if gesture.modifierFlags.contains(.shift), let onShiftTapVerse {
                    onShiftTapVerse(ref)
                } else {
                    onTapVerse(ref)
                }
            }
        }

        @objc func handlePointerDrag(_ gesture: UIPanGestureRecognizer) {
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

        func pointerInteraction(
            _ interaction: UIPointerInteraction,
            regionFor request: UIPointerRegionRequest,
            defaultRegion: UIPointerRegion
        ) -> UIPointerRegion? {
            guard let tv = interaction.view as? UITextView,
                  VerseDragHitRegistry.verseRef(in: tv, at: request.location) != nil
            else { return nil }
            return defaultRegion
        }

        func pointerInteraction(
            _ interaction: UIPointerInteraction,
            styleFor region: UIPointerRegion
        ) -> UIPointerStyle? {
            UIPointerStyle(shape: .verticalBeam(length: 20), constrainedAxes: [])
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
