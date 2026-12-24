import SwiftUI
import UIKit

/// Pure, testable USFM section grouping for chapter layout blocks so Prose-mode notes
/// aggregate by pericope heading rather than synthetic paragraph chunks.
struct ChapterSectionParagraph: Identifiable, Equatable {
    let id: String
    let poetry: Bool
    let verses: [String]
}

struct ChapterSectionGroup: Identifiable, Equatable {
    let id: String
    let heading: String?
    let paragraphs: [ChapterSectionParagraph]
    let verses: [String]
}

enum ReaderSectionGrouping {
    static func group(blocks: [ChapterBlock], chapterKey: String) -> [ChapterSectionGroup] {
        var raw: [(heading: String?, paragraphs: [ChapterSectionParagraph], verses: [String])] = []
        for block in blocks {
            switch block {
            case .heading(_, let text):
                raw.append((heading: text, paragraphs: [], verses: []))
            case .para(let id, let poetry, let verses):
                if raw.isEmpty {
                    raw.append((heading: nil, paragraphs: [], verses: []))
                }
                let idx = raw.count - 1
                raw[idx].paragraphs.append(ChapterSectionParagraph(id: id, poetry: poetry, verses: verses))
                raw[idx].verses.append(contentsOf: verses)
            }
        }
        return raw.enumerated().map { idx, sec in
            ChapterSectionGroup(
                id: "sec:\(chapterKey):\(idx)",
                heading: sec.heading,
                paragraphs: sec.paragraphs,
                verses: sec.verses
            )
        }
    }
}

/// Pure, testable geometry & gesture rules for iOS bidirectional infinite scroll and horizontal chapter swipes.
enum ReaderChapterNavigationMath {
    /// Resolves which visible chapter is currently at the top of the viewport for both upward and downward scroll.
    static func activeChapter(
        at currentY: CGFloat,
        chapterOrder: [String],
        chapterTopY: [String: CGFloat],
        topPadding: CGFloat = 14
    ) -> String? {
        var resolved: String? = chapterOrder.first
        for chapKey in chapterOrder {
            guard let rawTop = chapterTopY[chapKey] else { continue }
            let anchorY = max(0, rawTop - topPadding)
            if anchorY <= currentY + 110 {
                resolved = chapKey
            }
        }
        return resolved
    }

    /// Returns `true` when the reader should silently prepend the previous chapter above the viewport.
    /// Requires active upward user scroll near the top edge so initial mounts and downward scrolling never cascade.
    static func shouldPrependPreviousChapter(
        offsetY: CGFloat,
        isUserScrolling: Bool,
        scrollingDown: Bool,
        hasPreviousChapter: Bool,
        threshold: CGFloat = 480
    ) -> Bool {
        isUserScrolling && !scrollingDown && hasPreviousChapter && offsetY < threshold
    }

    /// Returns `true` when the reader should silently append the next chapter below the viewport.
    static func shouldAppendNextChapter(
        offsetY: CGFloat,
        maxOffsetY: CGFloat,
        isUserScrolling: Bool,
        scrollingDown: Bool,
        hasNextChapter: Bool,
        threshold: CGFloat = 700
    ) -> Bool {
        guard hasNextChapter && isUserScrolling else { return false }
        let remaining = maxOffsetY - offsetY
        return remaining < threshold && (scrollingDown || remaining < 350)
    }

    /// Computes the compensated vertical scroll offset that preserves 0pt visual drift when a chapter
    /// prepends or hydrates above `anchorChapter`.
    static func prependCompensatedOffsetY(
        currentOffsetY: CGFloat,
        oldAnchorTopY: CGFloat,
        newAnchorTopY: CGFloat
    ) -> CGFloat? {
        let delta = newAnchorTopY - oldAnchorTopY
        guard abs(delta) > 1 else { return nil }
        return max(0, currentOffsetY + delta)
    }

    /// Evaluates whether a finished drag gesture qualifies as a horizontal chapter swipe.
    /// Returns `+1` for next chapter (swipe left), `-1` for previous chapter (swipe right), or `0` for none.
    static func horizontalSwipeDirection(
        translation: CGSize,
        predictedEndTranslation: CGSize
    ) -> Int {
        let dx = translation.width
        let dy = translation.height
        guard abs(dx) > abs(dy) * 1.4 else { return 0 }
        let committedDistance = abs(dx) >= 64
        let committedFlick = abs(dx) >= 32 && abs(predictedEndTranslation.width) >= 130
        guard committedDistance || committedFlick else { return 0 }
        return dx < 0 ? 1 : -1
    }
}

/// Pure, shared scroll-direction state machine for hiding/revealing the floating action pill
/// consistently across both Reader (`ReaderStreamView`) and Raw `.leaf` (`RawWorkspaceView`).
struct ScrollDockTracker {
    var lastY: CGFloat = 0
    var anchorY: CGFloat = 0
    var scrollingDown: Bool = false

    mutating func beginDrag(at y: CGFloat) {
        lastY = y
        anchorY = y
    }

    mutating func reset(at y: CGFloat = 0) {
        lastY = y
        anchorY = y
        scrollingDown = false
    }

    /// Evaluates a scroll offset update and returns the desired `dockHidden` state (`nil` = unchanged).
    mutating func update(
        newY: CGFloat,
        maxY: CGFloat,
        isUserDriven: Bool,
        currentlyHidden: Bool
    ) -> Bool? {
        let oldY = lastY
        lastY = newY

        // Top of content or short non-scrollable content -> always show dock
        if newY <= 24 || maxY <= 24 {
            anchorY = newY
            scrollingDown = false
            return currentlyHidden ? false : nil
        }

        // Ignore programmatic scroll jumps and layout hydration shifts
        guard isUserDriven else {
            anchorY = newY
            return nil
        }

        // Ignore bottom rubber-band overscroll bounce ONLY while past `maxY`.
        // Clamp `lastY` and `anchorY` to `maxY` so snapping back from overscroll (e.g. 1240 -> 1200)
        // never registers as a synthetic upward drag.
        if newY > maxY {
            lastY = maxY
            anchorY = min(anchorY, maxY)
            return nil
        }

        let delta = newY - oldY
        guard abs(delta) >= 1 else { return nil }

        if delta > 0 {
            if !scrollingDown {
                scrollingDown = true
                anchorY = oldY
            } else if oldY < anchorY {
                anchorY = oldY
            }
            if !currentlyHidden && newY > 48 && (newY - anchorY) > 28 {
                anchorY = newY
                return true
            }
        } else {
            if scrollingDown {
                scrollingDown = false
                anchorY = oldY
            } else if oldY > anchorY {
                // Monotonic high-water guard: anchorY can never stay trapped below newY while scrolling up
                anchorY = oldY
            }
            if currentlyHidden && (anchorY - newY) > 12 {
                anchorY = newY
                return false
            }
        }
        return nil
    }
}

/// Non-observable reference box holding live scroll/header coordinates so scrolling NEVER triggers
/// SwiftUI `body` re-renders at 120fps.
@MainActor
private final class ChapterScrollMetricsBox {
    var chapterTopY: [String: CGFloat] = [:]
    var visibleChapters: [String] = []
    var currentY: CGFloat = 0
    var lastOffsetY: CGFloat = 0
    var dockTracker = ScrollDockTracker()
    var scrollingDown: Bool { dockTracker.scrollingDown }
    var isUserScrolling: Bool = false
    var isDecelerating: Bool = false
    var suppressEdgeLoadsUntil: CFTimeInterval = 0
    var lastEdgeLoadAt: CFTimeInterval = 0
    var prependAnchor: (chapter: String, lastTopY: CGFloat, expiresAt: CFTimeInterval)?
}

/// Native UIKit horizontal swipe recognizer (`UISwipeGestureRecognizer`) that runs entirely inside
/// UIKit's gesture arena with zero per-frame SwiftUI callbacks during vertical scrolling.
private struct HorizontalChapterSwipeGesture: UIGestureRecognizerRepresentable {
    let direction: UISwipeGestureRecognizer.Direction
    let shouldAllow: () -> Bool
    let onSwipe: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var shouldAllow: () -> Bool
        init(shouldAllow: @escaping () -> Bool) {
            self.shouldAllow = shouldAllow
        }

        private static func isHorizontalScrollView(_ view: UIView?) -> Bool {
            var cur = view
            while let v = cur {
                if let sv = v as? UIScrollView, sv.isScrollEnabled, sv.contentSize.width > sv.bounds.width + 2 {
                    return true
                }
                cur = v.superview
            }
            return false
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            !Self.isHorizontalScrollView(touch.view)
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            shouldAllow()
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            if otherGestureRecognizer is UILongPressGestureRecognizer {
                return false
            }
            return !Self.isHorizontalScrollView(otherGestureRecognizer.view)
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator(shouldAllow: shouldAllow)
    }

    func makeUIGestureRecognizer(context: Context) -> UISwipeGestureRecognizer {
        let gr = UISwipeGestureRecognizer()
        gr.direction = direction
        gr.delegate = context.coordinator
        return gr
    }

    func updateUIGestureRecognizer(_ recognizer: UISwipeGestureRecognizer, context: Context) {
        recognizer.direction = direction
        context.coordinator.shouldAllow = shouldAllow
    }

    func handleUIGestureRecognizerAction(_ recognizer: UISwipeGestureRecognizer, context: Context) {
        if recognizer.state == .ended {
            onSwipe()
        }
    }
}

/// Layer 0 — Calm book-style flowing Scripture stream with bidirectional infinite scroll,
/// quiet top/bottom chapter turn controls, chapter-level read logging, and inline margin previews.
private struct HorizontalChapterSlideModifier: ViewModifier {
    let offsetX: CGFloat
    let opacity: Double

    func body(content: Content) -> some View {
        content
            .offset(x: offsetX)
            .opacity(opacity)
    }
}

struct ReaderStreamView: View {
    private struct ScrollMetrics: Equatable {
        let offsetY: Int
        let visibleMinY: Int
        let maxOffsetY: Int
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: ReaderStore
    @Binding var dockHidden: Bool

    @State private var scrollMetrics = ChapterScrollMetricsBox()
    @State private var scrollPosition = ScrollPosition()
    @State private var verseHitRegistry = VerseDragHitRegistry()
    @State private var dragAnchorRef: String?
    @State private var dragFocusRef: String?
    @State private var dragSelectedVerses: Set<String> = []
    @State private var dragRangeLabel: String?
    @State private var lastTappedVerseRef: String?

    private var chapterTurnTransition: AnyTransition {
        guard !reduceMotion, store.chapterTurnDirection != 0 else { return .identity }
        let fromX: CGFloat = store.chapterTurnDirection > 0 ? 36 : -36
        return .asymmetric(
            insertion: .modifier(
                active: HorizontalChapterSlideModifier(offsetX: fromX, opacity: 0.35),
                identity: HorizontalChapterSlideModifier(offsetX: 0, opacity: 1)
            ),
            removal: .opacity
        )
    }

    var body: some View {
        let p = store.palette
        let todayIso = LeafMutations.todayISO()
        let firstVisible = store.visibleChapters.first
        let lastVisible = store.visibleChapters.last
        let prevChap = firstVisible.flatMap { BibleCanon.prevChapter(before: $0) }
        let nextChap = lastVisible.flatMap { BibleCanon.nextChapter(after: $0) }
        let selectedSet = dragSelectedVerses.isEmpty
            ? Set(store.selection?.verses ?? [])
            : dragSelectedVerses

        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    // Quiet top chapter bar (normal tap-to-turn + smooth upward infinite scroll)
                    if let prevChap {
                        HStack {
                            Spacer()
                            Button {
                                InterleafHaptics.soft()
                                dockHidden = false
                                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                    store.stepChapter(to: prevChap, direction: -1)
                                }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "chevron.left")
                                        .font(.system(size: 11, weight: .semibold))
                                    Text(BibleCanon.humanRefLabel(prevChap))
                                        .font(InterleafFonts.ui(13, weight: .semibold))
                                }
                                .foregroundStyle(p.inkSoft)
                                .padding(.horizontal, 14)
                                .frame(height: 34)
                                .background(p.subtle.opacity(0.65), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(p.border, lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                            .hoverEffect(.highlight)
                            .accessibilityLabel("Previous chapter, \(BibleCanon.humanRefLabel(prevChap))")
                            Spacer()
                        }
                        .padding(.bottom, 22)
                        .overlay(alignment: .bottom) {
                            Rectangle()
                                .fill(p.border)
                                .frame(height: 0.5)
                        }
                        .padding(.bottom, 24)
                    }

                    // Flowing visible chapters (flattened directly into LazyVStack for true paragraph-level laziness)
                    ForEach(Array(store.visibleChapters.enumerated()), id: \.element) { chapIdx, chapKey in
                        chapterSection(
                            chapKey: chapKey,
                            chapIdx: chapIdx,
                            todayIso: todayIso,
                            selectedSet: selectedSet,
                            palette: p
                        )
                    }

                    // Quiet end-of-canon caption once Revelation 22 is reached
                    if nextChap == nil {
                        Text("End of Scripture · Tap search to jump anywhere")
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.inkFaint)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 16)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 120)
                .frame(maxWidth: 660)
                .frame(maxWidth: .infinity)
                .coordinateSpace(name: "readerStreamContent")
                .contentShape(Rectangle())
                .onTapGesture {
                    if !store.arrivalSpotlightVerses.isEmpty {
                        InterleafHaptics.soft()
                        store.clearArrivalSpotlight()
                    }
                }
            }
            .id(store.streamEpoch)
            .scrollPosition($scrollPosition)
            .transition(chapterTurnTransition)
            .background(p.bg)
            .scrollIndicators(.hidden)
            .onAppear {
                scrollMetrics.visibleChapters = store.visibleChapters
                scrollMetrics.suppressEdgeLoadsUntil = CACurrentMediaTime() + 0.55
                alignInitialScrollPosition(proxy: proxy)
            }
            .onChange(of: store.visibleChapters) { _, next in
                scrollMetrics.visibleChapters = next
            }
            .onChange(of: store.corpus.isFullCorpusLoaded) { _, loaded in
                guard loaded,
                      !scrollMetrics.isUserScrolling,
                      store.visibleChapters.first != store.currentChapter,
                      scrollMetrics.lastOffsetY < 160
                else { return }
                alignInitialScrollPosition(proxy: proxy)
            }
            .onChange(of: store.streamEpoch) { _, _ in
                scrollPosition = ScrollPosition()
                scrollMetrics.chapterTopY = [:]
                scrollMetrics.currentY = 0
                scrollMetrics.lastOffsetY = 0
                scrollMetrics.dockTracker.reset(at: 0)
                scrollMetrics.isUserScrolling = false
                scrollMetrics.isDecelerating = false
                scrollMetrics.prependAnchor = nil
                scrollMetrics.suppressEdgeLoadsUntil = CACurrentMediaTime() + 0.55
                scrollMetrics.visibleChapters = store.visibleChapters
                alignInitialScrollPosition(proxy: proxy)
            }
            .onScrollPhaseChange { _, newPhase in
                if newPhase == .interacting {
                    scrollMetrics.dockTracker.beginDrag(at: scrollMetrics.lastOffsetY)
                }
                scrollMetrics.isUserScrolling = (newPhase == .interacting || newPhase == .decelerating)
                scrollMetrics.isDecelerating = (newPhase == .decelerating)
            }
            .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                let offsetY = geo.contentOffset.y + geo.contentInsets.top
                let maxOffsetY = max(0, geo.contentSize.height + geo.contentInsets.top + geo.contentInsets.bottom - geo.containerSize.height)
                return ScrollMetrics(
                    offsetY: Int((offsetY / 4).rounded()) * 4,
                    visibleMinY: Int((geo.visibleRect.minY / 8).rounded()) * 8,
                    maxOffsetY: Int((maxOffsetY / 4).rounded()) * 4
                )
            } action: { oldM, newM in
                handleScrollMetricsChange(old: oldM, new: newM)
            }
            .onChange(of: store.scrollToRef) { _, target in
                guard target != nil else { return }
                scrollToPendingRef(proxy: proxy, animated: true)
            }
        }
        .clipped()
        .overlay(alignment: .top) {
            if let label = dragRangeLabel {
                HStack(spacing: 7) {
                    Circle()
                        .fill(p.accent)
                        .frame(width: 6, height: 6)
                    Text(label)
                        .font(InterleafFonts.ui(13, weight: .semibold))
                        .foregroundStyle(p.ink)
                    Text("· Release to study")
                        .font(InterleafFonts.ui(12, weight: .medium))
                        .foregroundStyle(p.inkSoft)
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 7)
                .background(p.cardBg, in: Capsule())
                .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                .shadow(color: p.cardShadow, radius: 6, y: 2)
                .padding(.top, 10)
                .transition(.move(edge: .top).combined(with: .opacity))
                .allowsHitTesting(false)
            }
        }
        .overlay {
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                BottomReadingVeil(color: p.bg, dockHidden: dockHidden)
            }
            .ignoresSafeArea(.container, edges: .bottom)
            .allowsHitTesting(false)
        }
        .animation(InterleafMotion.snap, value: dragRangeLabel)
        .gesture(
            HorizontalChapterSwipeGesture(
                direction: .left,
                shouldAllow: { !scrollMetrics.isDecelerating && dragAnchorRef == nil },
                onSwipe: { handleHorizontalSwipe(forward: true) }
            )
        )
        .gesture(
            HorizontalChapterSwipeGesture(
                direction: .right,
                shouldAllow: { !scrollMetrics.isDecelerating && dragAnchorRef == nil },
                onSwipe: { handleHorizontalSwipe(forward: false) }
            )
        )
    }

    private func beginDragSelection(at ref: String) {
        store.clearArrivalSpotlight()
        dragAnchorRef = ref
        dragFocusRef = ref
        dragSelectedVerses = [ref]
        dragRangeLabel = BibleCanon.humanRefLabel(ref)
    }

    private func moveDragSelection(toWindowPoint point: CGPoint) {
        guard let anchor = dragAnchorRef,
              let hit = verseHitRegistry.verseRef(atWindowPoint: point),
              hit != dragFocusRef else {
            return
        }
        let range = BibleCanon.buildVerseRange(anchor: anchor, focus: hit)
        guard !range.verses.isEmpty else { return }
        dragFocusRef = hit
        dragSelectedVerses = Set(range.verses)
        dragRangeLabel = BibleCanon.humanRefLabel(range.canonical)
        InterleafHaptics.select()
    }

    private func endDragSelection() {
        let anchor = dragAnchorRef
        let focus = dragFocusRef ?? dragAnchorRef
        cancelDragSelection()
        if let anchor {
            InterleafHaptics.tap()
            store.openVerseSelection(anchor: anchor, focus: focus)
        }
    }

    private func cancelDragSelection() {
        dragAnchorRef = nil
        dragFocusRef = nil
        dragSelectedVerses = []
        dragRangeLabel = nil
    }

    private func handleHorizontalSwipe(forward: Bool) {
        let moved: Bool = withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            forward ? store.goToNextChapter() : store.goToPreviousChapter()
        }
        if moved {
            dockHidden = false
            InterleafHaptics.medium()
        } else {
            InterleafHaptics.soft()
        }
    }

    private func handleScrollMetricsChange(old: ScrollMetrics, new: ScrollMetrics) {
        let newY = CGFloat(new.offsetY)
        let visibleMinY = CGFloat(new.visibleMinY)
        let maxOffsetY = CGFloat(new.maxOffsetY)
        scrollMetrics.currentY = visibleMinY
        scrollMetrics.lastOffsetY = newY

        let now = CACurrentMediaTime()
        if let anchor = scrollMetrics.prependAnchor, now > anchor.expiresAt {
            scrollMetrics.prependAnchor = nil
        }

        if scrollMetrics.isUserScrolling,
           let active = ReaderChapterNavigationMath.activeChapter(
               at: visibleMinY,
               chapterOrder: scrollMetrics.visibleChapters,
               chapterTopY: scrollMetrics.chapterTopY
           ),
           active != store.currentChapter {
            DispatchQueue.main.async {
                store.updateVisibleCurrentChapter(active)
            }
        }

        if let nextHidden = scrollMetrics.dockTracker.update(
            newY: newY,
            maxY: maxOffsetY,
            isUserDriven: scrollMetrics.isUserScrolling,
            currentlyHidden: dockHidden
        ) {
            dockHidden = nextHidden
        }

        // Bidirectional infinite scroll triggers (suppressed briefly after jumps/anchors)
        guard now >= scrollMetrics.suppressEdgeLoadsUntil,
              now - scrollMetrics.lastEdgeLoadAt >= 0.35
        else { return }

        let firstVis = scrollMetrics.visibleChapters.first
        let lastVis = scrollMetrics.visibleChapters.last
        let hasPrev = firstVis.flatMap { BibleCanon.prevChapter(before: $0) } != nil
        let hasNext = lastVis.flatMap { BibleCanon.nextChapter(after: $0) } != nil

        if let anchorChap = firstVis,
           ReaderChapterNavigationMath.shouldPrependPreviousChapter(
               offsetY: newY,
               isUserScrolling: scrollMetrics.isUserScrolling,
               scrollingDown: scrollMetrics.scrollingDown,
               hasPreviousChapter: hasPrev
           ) {
            let oldTop = scrollMetrics.chapterTopY[anchorChap] ?? 14
            scrollMetrics.prependAnchor = (chapter: anchorChap, lastTopY: oldTop, expiresAt: now + 0.75)
            scrollMetrics.lastEdgeLoadAt = now
            DispatchQueue.main.async {
                _ = store.prependPrevChapter()
            }
        } else if ReaderChapterNavigationMath.shouldAppendNextChapter(
            offsetY: newY,
            maxOffsetY: maxOffsetY,
            isUserScrolling: scrollMetrics.isUserScrolling,
            scrollingDown: scrollMetrics.scrollingDown,
            hasNextChapter: hasNext
        ) {
            scrollMetrics.lastEdgeLoadAt = now
            DispatchQueue.main.async {
                _ = store.appendNextChapter()
            }
        }
    }

    @ViewBuilder
    private func chapterSection(
        chapKey: String,
        chapIdx: Int,
        todayIso: String,
        selectedSet: Set<String>,
        palette p: ThemePalette
    ) -> some View {
        let blocks = store.corpus.layoutForChapter(chapKey)
        let bookCode = String(chapKey.split(separator: ".").first ?? "")
        let prevBookCode = chapIdx > 0 ? String(store.visibleChapters[chapIdx - 1].split(separator: ".").first ?? "") : nil
        let isFirstOfBook = bookCode != prevBookCode
        let isNewBookBreak = chapIdx > 0 && isFirstOfBook

        let chapNotes = store.chapterNotesByChapter[chapKey] ?? []
        let visibleChapNotes = chapNotes.filter { !$0.blame.isUnverifiedAi }
        let chapReads = store.readsByChapter[chapKey] ?? []
        let chapReadToday = chapReads.contains { $0.date == todayIso }
        let spotlightActive = !store.arrivalSpotlightVerses.isEmpty
        let spotlightDim = Double(FlowingParagraphView.spotlightDimFactor)
        let spotlightAnim: Animation? = reduceMotion ? nil : .easeOut(duration: spotlightActive ? 0.14 : 0.45)

        if isNewBookBreak {
            Color.clear.frame(height: 24)
            Rectangle()
                .fill(p.border)
                .frame(height: 1)
                .padding(.bottom, 52)
        } else if chapIdx > 0 {
            Rectangle()
                .fill(p.border.opacity(0.65))
                .frame(height: 0.5)
                .padding(.bottom, 44)
        }

        // Chapter header row (clean book title + quiet read status)
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Button {
                InterleafHaptics.tap()
                if store.consumeSpotlightDismissTapIfNeeded() {
                    return
                }
                store.openScopeSelection(ref: chapKey)
            } label: {
                Text(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n))
                    .font(InterleafFonts.serif(31, weight: .medium))
                    .tracking(-0.6)
                    .foregroundStyle(store.selection?.canonical == chapKey ? p.accent : p.ink)
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .help("Open chapter notes & summary")

            Spacer(minLength: 6)

            HStack(alignment: .center, spacing: 10) {
                if visibleChapNotes.isEmpty && !blocks.isEmpty && store.dismissedChapterStarters.contains(chapKey) {
                    Button {
                        InterleafHaptics.tap()
                        withAnimation(InterleafMotion.snap) {
                            store.restoreChapterStarter(chapKey)
                        }
                    } label: {
                        Image(systemName: "arrow.left.arrow.right")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(p.inkFaint)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Show key verse and echo")
                    .accessibilityLabel("Show key verse and echo for \(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n))")
                }

                Button {
                    InterleafHaptics.tap()
                    store.openChapterInRaw(chapKey)
                } label: {
                    Image(systemName: "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(p.inkFaint)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .help("Open chapter in raw .leaf")
                .accessibilityLabel("Open \(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n)) in raw .leaf")

                if let rbURL = BibleCanon.routeBibleURL(for: chapKey) {
                    Link(destination: rbURL) {
                        RouteBibleIcon(size: 18)
                            .foregroundStyle(p.inkFaint)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Open in route.bible")
                    .accessibilityLabel("Open \(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n)) in route.bible")
                }

                Button {
                    InterleafHaptics.tap()
                    store.openEngraver(chapter: chapKey)
                } label: {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 14.5, weight: .medium))
                        .foregroundStyle(p.inkFaint)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .help("Engrave chapter card")
                .accessibilityLabel("Engrave \(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n))")

                Button {
                    store.markReadToday(ref: chapKey)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: chapReadToday ? "checkmark.circle.fill" : "checkmark.circle")
                            .font(.system(size: 16, weight: .medium))
                        if chapReads.count > 0 {
                            Text("\(chapReads.count)×")
                                .font(InterleafFonts.mono(11.5, weight: chapReadToday ? .semibold : .medium))
                                .monospacedDigit()
                        }
                    }
                    .foregroundStyle(chapReadToday ? p.ok : p.inkFaint)
                    .frame(height: 30)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .help(chapReadToday ? "Read today" : "Mark chapter read (⇧⌘M)")
                .accessibilityLabel(chapReadToday ? "Read today" : "Mark chapter read")
            }
        }
        .id(chapKey)
        .padding(.bottom, 14)
        .opacity(spotlightActive ? spotlightDim : 1.0)
        .animation(spotlightAnim, value: spotlightActive)
        .onGeometryChange(for: Int.self) { geo in
            Int(geo.frame(in: .named("readerStreamContent")).minY.rounded())
        } action: { contentMinY in
            let newTop = CGFloat(contentMinY)
            scrollMetrics.chapterTopY[chapKey] = newTop
            if let anchor = scrollMetrics.prependAnchor,
               anchor.chapter == chapKey,
               CACurrentMediaTime() <= anchor.expiresAt,
               let compensatedY = ReaderChapterNavigationMath.prependCompensatedOffsetY(
                   currentOffsetY: scrollMetrics.lastOffsetY,
                   oldAnchorTopY: anchor.lastTopY,
                   newAnchorTopY: newTop
               ) {
                scrollMetrics.prependAnchor = (chapter: chapKey, lastTopY: newTop, expiresAt: anchor.expiresAt)
                scrollMetrics.suppressEdgeLoadsUntil = CACurrentMediaTime() + 0.25
                scrollMetrics.lastOffsetY = compensatedY
                scrollMetrics.dockTracker.reset(at: compensatedY)
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    scrollPosition.scrollTo(y: compensatedY)
                }
            }
        }

        // Chapter notes recessed Washi Paper card (distinct from Scripture prose)
        if !visibleChapNotes.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(visibleChapNotes) { cn in
                    InterleavedNoteCardView(
                        eyebrow: "CHAPTER NOTE",
                        eyebrowTint: p.inkFaint,
                        note: cn,
                        palette: p,
                        onTapCard: {
                            store.openScopeSelection(ref: chapKey)
                        },
                        onTapTag: { tag in
                            store.omniInput = "artifacts where tag = \(tag)"
                            store.openPanel = .omnibox
                        }
                    )
                }
            }
            .padding(.bottom, 18)
            .opacity(spotlightActive ? spotlightDim : 1.0)
            .animation(spotlightAnim, value: spotlightActive)
        } else if (store.isPrimaryEffectivelyEnabled || store.enabledLayers.contains(where: \.isEditable)) && !blocks.isEmpty && !store.dismissedChapterStarters.contains(chapKey) {
            ChapterNoteStarterCardView(
                chapterKey: chapKey,
                starters: store.corpus.chapterNoteStarters(for: chapKey),
                activeStarterId: store.activeStarterByChapter[chapKey],
                translation: store.translation,
                corpus: store.corpus,
                palette: p,
                onToggleStarter: { starterId in
                    withAnimation(InterleafMotion.snap) {
                        store.toggleChapterStarter(chapKey, starterId: starterId)
                    }
                },
                onStartNote: { starter in
                    InterleafHaptics.tap()
                    store.openScopeSelection(
                        ref: starter.noteTargetRef(defaultChapter: chapKey),
                        prefillNote: starter.prefill
                    )
                },
                onCompare: { noteRef, anchorRef, targetRef, targetRole, prefill in
                    InterleafHaptics.tap()
                    store.openStarterCompare(
                        chapterRef: noteRef,
                        anchorRef: anchorRef,
                        targetRef: targetRef,
                        targetRole: targetRole,
                        prefillNote: prefill
                    )
                },
                onJumpToRef: { targetRef in
                    InterleafHaptics.tap()
                    store.jumpToRef(targetRef)
                },
                onOpenLibrary: store.layers.isEmpty ? {
                    InterleafHaptics.tap()
                    store.spacesTab = .library
                    store.openPanel = .spaces
                } : nil,
                onDismiss: {
                    InterleafHaptics.soft()
                    withAnimation(InterleafMotion.snap) {
                        store.dismissChapterStarter(chapKey)
                    }
                }
            )
            .padding(.bottom, 18)
            .opacity(spotlightActive ? spotlightDim : 1.0)
            .animation(spotlightAnim, value: spotlightActive)
        }

        if blocks.isEmpty && !store.corpus.isChapterHydrated(chapKey) {
            if let err = store.corpus.fullLoadError {
                VStack(alignment: .leading, spacing: 10) {
                    Text(err)
                        .font(InterleafFonts.ui(13.5))
                        .foregroundStyle(p.inkSoft)
                    Button {
                        InterleafHaptics.tap()
                        store.corpus.loadFullCorpusIfNeeded(forceRetry: true)
                    } label: {
                        Text("Retry download")
                            .font(InterleafFonts.ui(13, weight: .semibold))
                            .foregroundStyle(p.accentInk)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(p.accentSoft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                .padding(.vertical, 14)
            } else {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                        .tint(p.inkFaint)
                    Text(store.corpus.isDownloadingFullCorpus
                         ? "Downloading offline Bible…"
                         : "Loading \(BibleCanon.humanRefLabel(chapKey))…")
                        .font(InterleafFonts.ui(13.5))
                        .foregroundStyle(p.inkFaint)
                }
                .padding(.vertical, 14)
            }
        }

        // Paragraphs & USFM section headings — flattened directly into LazyVStack so each paragraph materializes lazily
        let sections = ReaderSectionGrouping.group(blocks: blocks, chapterKey: chapKey)
        ForEach(sections) { section in
            let sectionNotes = store.layout == .paragraph ? collectMarginNotes(verseRefs: section.verses) : []

            if section.heading != nil || (store.layout == .paragraph && !sectionNotes.isEmpty) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let heading = section.heading {
                        Text(heading)
                            .font(InterleafFonts.serif(17.5, weight: .medium, italic: true))
                            .foregroundStyle(p.inkSoft)
                    }

                    Spacer(minLength: 8)

                    if store.layout == .paragraph && !sectionNotes.isEmpty,
                       let firstVerse = section.verses.first,
                       let lastVerse = section.verses.last {
                        let countLabel = sectionNotes.count > 1 ? "\(sectionNotes.count) notes" : "note"
                        let sectionTitle = section.heading ?? BibleCanon.humanRefLabel(BibleCanon.buildVerseRange(anchor: firstVerse, focus: lastVerse).canonical)
                        Button {
                            InterleafHaptics.tap()
                            store.clearArrivalSpotlight()
                            store.openVerseSelection(anchor: firstVerse, focus: lastVerse)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "text.quote")
                                    .font(.system(size: 11, weight: .semibold))
                                if sectionNotes.count > 1 {
                                    Text("\(sectionNotes.count)")
                                        .font(InterleafFonts.mono(11, weight: .semibold))
                                        .monospacedDigit()
                                }
                            }
                            .foregroundStyle(p.inkSoft)
                            .padding(.horizontal, 7)
                            .frame(minWidth: 28, minHeight: 28)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .help("Open \(countLabel) in \(sectionTitle)")
                        .accessibilityLabel("Open \(countLabel) in \(sectionTitle)")
                    }
                }
                .padding(.top, section.heading != nil ? 16 : 4)
                .padding(.bottom, section.heading != nil ? 10 : 6)
                .opacity(spotlightActive ? spotlightDim : 1.0)
                .animation(spotlightAnim, value: spotlightActive)
            }

            ForEach(section.paragraphs) { para in
                let loadedVerses = para.verses.compactMap { store.corpus.verse($0) }
                if !loadedVerses.isEmpty {
                    let paraSpotlight: Set<String> = spotlightActive
                        ? Set(para.verses.filter { store.arrivalSpotlightVerses.contains($0) })
                        : []
                    let isParaDimmed = spotlightActive && paraSpotlight.isEmpty

                    VStack(alignment: .leading, spacing: 8) {
                        FlowingParagraphView(
                            verses: loadedVerses,
                            translation: store.translation,
                            v11n: store.v11n,
                            layout: store.layout,
                            fontFamily: store.fontFamily,
                            palette: p,
                            marksByVerse: store.marksByVerse,
                            notesByVerse: store.notesByVerse,
                            xrefsByVerse: store.xrefsByVerse,
                            incomingXrefsByVerse: store.incomingXrefsByVerse,
                            chainsByVerse: store.chainsByVerse,
                            readsByVerse: store.readsByVerse,
                            selectedVerses: selectedSet,
                            spotlightVerses: paraSpotlight,
                            workspaceRevision: store.workspaceRevision,
                            corpus: store.corpus,
                            hitRegistry: verseHitRegistry,
                            onTapVerse: { tappedRef in
                                if store.consumeSpotlightDismissTapIfNeeded() {
                                    return
                                }
                                lastTappedVerseRef = tappedRef
                                store.openVerseSelection(anchor: tappedRef)
                            },
                            onShiftTapVerse: { tappedRef in
                                store.clearArrivalSpotlight()
                                let anchor = store.selection?.anchor ?? lastTappedVerseRef ?? tappedRef
                                lastTappedVerseRef = anchor
                                store.openVerseSelection(anchor: anchor, focus: tappedRef)
                            },
                            onDragSelectBegan: { anchorRef in
                                beginDragSelection(at: anchorRef)
                            },
                            onDragSelectMoved: { windowPoint in
                                moveDragSelection(toWindowPoint: windowPoint)
                            },
                            onDragSelectEnded: {
                                endDragSelection()
                            },
                            onDragSelectCancelled: {
                                cancelDragSelection()
                            }
                        )
                        .padding(.leading, para.poetry ? 14 : 0)
                        .opacity(isParaDimmed ? spotlightDim : 1.0)
                        .animation(spotlightAnim, value: isParaDimmed)

                        if store.layout == .vbv && store.marginNotes == .preview {
                            let previewNotes = collectMarginNotes(verseRefs: para.verses)
                            if !previewNotes.isEmpty {
                                VStack(alignment: .leading, spacing: 8) {
                                    ForEach(previewNotes, id: \.note.id) { item in
                                        InterleavedNoteCardView(
                                            eyebrow: "NOTE · \(item.verseLabel)",
                                            eyebrowTint: p.accentInk,
                                            note: item.note,
                                            palette: p,
                                            onTapCard: {
                                                store.clearArrivalSpotlight()
                                                store.openVerseSelection(anchor: item.verseRef)
                                            },
                                            onTapTag: { tag in
                                                store.clearArrivalSpotlight()
                                                store.omniInput = "artifacts where tag = \(tag)"
                                                store.openPanel = .omnibox
                                            }
                                        )
                                    }
                                }
                                .padding(.top, 4)
                                .padding(.bottom, 4)
                                .opacity(spotlightActive ? spotlightDim : 1.0)
                                .animation(spotlightAnim, value: spotlightActive)
                            }
                        }
                    }
                    .padding(.bottom, store.layout == .vbv ? 10 : 18)
                    .id(para.id)
                }
            }

            if store.layout == .paragraph && store.marginNotes == .preview && !sectionNotes.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(sectionNotes, id: \.note.id) { item in
                        InterleavedNoteCardView(
                            eyebrow: "NOTE · \(item.verseLabel)",
                            eyebrowTint: p.accentInk,
                            note: item.note,
                            palette: p,
                            onTapCard: {
                                store.clearArrivalSpotlight()
                                store.openVerseSelection(anchor: item.verseRef)
                            },
                            onTapTag: { tag in
                                store.clearArrivalSpotlight()
                                store.omniInput = "artifacts where tag = \(tag)"
                                store.openPanel = .omnibox
                            }
                        )
                    }
                }
                .padding(.top, 2)
                .padding(.bottom, 14)
                .opacity(spotlightActive ? spotlightDim : 1.0)
                .animation(spotlightAnim, value: spotlightActive)
            }
        }

        // Quiet per-chapter Prev / Next chapter turn bar (always visible at the end of every chapter)
        let chapPrev = BibleCanon.prevChapter(before: chapKey)
        let chapNext = BibleCanon.nextChapter(after: chapKey)
        HStack(spacing: 12) {
            if let chapPrev {
                Button {
                    InterleafHaptics.soft()
                    dockHidden = false
                    withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                        store.stepChapter(to: chapPrev, direction: -1)
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 11, weight: .semibold))
                        Text(BibleCanon.humanRefLabel(chapPrev))
                            .font(InterleafFonts.ui(13, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                    .padding(.horizontal, 13)
                    .frame(height: 34)
                    .background(p.subtle.opacity(0.65), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(p.border, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityLabel("Previous chapter, \(BibleCanon.humanRefLabel(chapPrev))")
            }

            Spacer(minLength: 8)

            if let chapNext {
                Button {
                    InterleafHaptics.soft()
                    dockHidden = false
                    withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                        store.stepChapter(to: chapNext, direction: 1)
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(BibleCanon.humanRefLabel(chapNext))
                            .font(InterleafFonts.ui(13, weight: .semibold))
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                    .padding(.horizontal, 13)
                    .frame(height: 34)
                    .background(p.subtle.opacity(0.65), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(p.border, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityLabel("Next chapter, \(BibleCanon.humanRefLabel(chapNext))")
            }
        }
        .padding(.top, 26)
        .padding(.bottom, 52)
        .opacity(spotlightActive ? spotlightDim : 1.0)
        .animation(spotlightAnim, value: spotlightActive)
    }

    private func alignInitialScrollPosition(proxy: ScrollViewProxy) {
        if store.scrollToRef != nil {
            scrollToPendingRef(proxy: proxy, animated: false)
        } else if store.visibleChapters.first != store.currentChapter {
            let targetChap = store.currentChapter
            let epoch = store.streamEpoch
            let performScroll = {
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    proxy.scrollTo(targetChap, anchor: .top)
                }
            }
            performScroll()
            // LazyVStack may still be measuring the pre-buffered previous chapter on frame 0;
            // re-confirm alignment after the first layout pass if the user hasn't started scrolling.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) {
                guard store.streamEpoch == epoch,
                      store.currentChapter == targetChap,
                      !scrollMetrics.isUserScrolling
                else { return }
                scrollMetrics.suppressEdgeLoadsUntil = CACurrentMediaTime() + 0.45
                performScroll()
            }
            if let prev = store.visibleChapters.first, !store.corpus.isChapterHydrated(prev) {
                let initialTop = scrollMetrics.chapterTopY[targetChap] ?? 14
                scrollMetrics.prependAnchor = (chapter: targetChap, lastTopY: initialTop, expiresAt: CACurrentMediaTime() + 1.5)
            }
        }
    }

    private func scrollToPendingRef(proxy: ScrollViewProxy, animated: Bool) {
        guard let target = store.scrollToRef else { return }
        store.scrollToRef = nil
        scrollMetrics.suppressEdgeLoadsUntil = CACurrentMediaTime() + 0.45
        let parts = target.split(separator: ".")
        let chapTarget = parts.count >= 2 ? "\(parts[0]).\(parts[1])" : target
        let targetBlockId: String? = {
            guard parts.count >= 3 else { return nil }
            for block in store.corpus.layoutForChapter(chapTarget) {
                if case .para(let id, _, let verses) = block, verses.contains(target) {
                    return id
                }
            }
            return nil
        }()
        if let blockId = targetBlockId {
            let anchor = UnitPoint(x: 0.5, y: 0.14)
            if animated {
                withAnimation(InterleafMotion.snap) {
                    proxy.scrollTo(blockId, anchor: anchor)
                }
            } else {
                proxy.scrollTo(blockId, anchor: anchor)
            }
        } else if store.visibleChapters.first != chapTarget {
            if animated {
                withAnimation(InterleafMotion.snap) {
                    proxy.scrollTo(chapTarget, anchor: .top)
                }
            } else {
                proxy.scrollTo(chapTarget, anchor: .top)
            }
        }
    }

    private func collectMarginNotes(verseRefs: [String]) -> [(verseRef: String, verseLabel: String, note: NoteArtifact)] {
        var out: [(String, String, NoteArtifact)] = []
        var seen: Set<String> = []
        for vr in verseRefs {
            guard let v = store.corpus.verse(vr) else { continue }
            for n in store.notesByVerse[vr] ?? [] {
                guard !n.blame.isUnverifiedAi, seen.insert(n.id).inserted else { continue }
                let expanded = BibleCanon.expandRefToVerses(n.ref)
                if expanded.first == vr {
                    let startLbl = BibleCanon.displayVerseNumber(book: v.book, chapter: v.chapter, verse: v.verse, v11n: store.v11n).label
                    let rangeLbl: String
                    if expanded.count > 1, let lastRef = expanded.last, let lastV = store.corpus.verse(lastRef) {
                        let endLbl = BibleCanon.displayVerseNumber(book: lastV.book, chapter: lastV.chapter, verse: lastV.verse, v11n: store.v11n).label
                        rangeLbl = "v.\(startLbl)–\(endLbl)"
                    } else {
                        rangeLbl = "v.\(startLbl)"
                    }
                    out.append((vr, rangeLbl, n))
                }
            }
        }
        return out
    }
}

/// Elevated Fold-White vellum note card that rests softly on the warm Bible leaf
/// so interleaved study notes feel tactile, editorial, and unmistakably distinct from Scripture.
struct InterleavedNoteCardView: View {
    let eyebrow: String
    let eyebrowTint: Color
    let note: NoteArtifact
    let palette: ThemePalette
    let onTapCard: () -> Void
    let onTapTag: (String) -> Void

    @State private var tagsExpanded = false

    var body: some View {
        let lines = note.text
            .components(separatedBy: .newlines)
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }

        VStack(alignment: .leading, spacing: 7) {
            // Compact editorial header strip (quote glyph + label left, expandable tag icon + chevron right)
            HStack(alignment: .center, spacing: 6) {
                Image(systemName: "text.quote")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(palette.accent.opacity(0.85))

                Text(eyebrow)
                    .font(InterleafFonts.mono(10, weight: .semibold))
                    .tracking(0.6)
                    .monospacedDigit()
                    .foregroundStyle(eyebrowTint)

                Spacer(minLength: 4)

                if !note.tags.isEmpty {
                    Button {
                        InterleafHaptics.select()
                        withAnimation(InterleafMotion.snap) {
                            tagsExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: tagsExpanded ? "tag.fill" : "tag")
                                .font(.system(size: 11, weight: .medium))
                            if note.tags.count > 1 {
                                Text("\(note.tags.count)")
                                    .font(InterleafFonts.mono(10, weight: .semibold))
                                    .monospacedDigit()
                            }
                        }
                        .foregroundStyle(tagsExpanded ? palette.accentInk : palette.inkFaint)
                        .padding(.horizontal, 5)
                        .frame(height: 22)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(tagsExpanded ? "Hide tags" : "Show \(note.tags.count) tags")
                }

                Image(systemName: "chevron.right")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(palette.inkFaint.opacity(0.7))
            }

            // Crisp editorial prose / bullets in full ink contrast on luminous Fold White
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, rawLine in
                    if let bullet = LeafHighlighter.parseNoteBulletLine(rawLine) {
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text(bullet.marker)
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .foregroundStyle(palette.inkFaint)
                            Text(LeafHighlighter.attributedNoteLine(bullet.body, palette: palette, fontStyle: .ui, fontSize: 13.5))
                                .font(InterleafFonts.ui(13.5))
                                .foregroundStyle(palette.ink.opacity(0.88))
                                .tint(palette.accentInk)
                                .lineSpacing(3.5)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.leading, CGFloat(bullet.level - 1) * 14)
                    } else {
                        Text(LeafHighlighter.attributedNoteLine(rawLine.trimmingCharacters(in: .whitespaces), palette: palette, fontStyle: .ui, fontSize: 13.5))
                            .font(InterleafFonts.ui(13.5))
                            .foregroundStyle(palette.ink.opacity(0.88))
                            .tint(palette.accentInk)
                            .lineSpacing(3.5)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            // Expandable tag drawer revealed on tapping the tag icon
            if tagsExpanded && !note.tags.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(note.tags, id: \.self) { tag in
                        Button {
                            InterleafHaptics.soft()
                            onTapTag(tag)
                        } label: {
                            Text(tag)
                                .font(InterleafFonts.mono(11, weight: .medium))
                                .foregroundStyle(palette.accentInk)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3.5)
                                .background(palette.accentSoft, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.top, 2)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(palette.cardBg)
                .shadow(color: palette.cardShadow, radius: 6, x: 0, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .stroke(palette.cardBorder, lineWidth: 1)
        )
        .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .onTapGesture {
            InterleafHaptics.tap()
            onTapCard()
        }
    }
}

/// Floating empty-chapter starter card surfacing route.bible OT↔NT echoes, cross-testament verses,
/// and key verses with inline Scripture preview, 1-tap Compare, Jump, and prefilled note creation.
private struct ChapterNoteStarterCardView: View {
    let chapterKey: String
    let starters: [ChapterNoteStarter]
    let activeStarterId: String?
    let translation: BibleTranslation
    let corpus: BibleCorpus
    let palette: ThemePalette
    let onToggleStarter: (String) -> Void
    let onStartNote: (ChapterNoteStarter) -> Void
    let onCompare: (_ noteRef: String, _ anchorRef: String, _ targetRef: String, _ targetRole: String, _ prefill: String) -> Void
    let onJumpToRef: (String) -> Void
    let onOpenLibrary: (() -> Void)?
    let onDismiss: () -> Void

    private var activeStarter: ChapterNoteStarter? {
        guard let activeStarterId else { return nil }
        return starters.first { $0.id == activeStarterId }
    }

    private func comparePair(for starter: ChapterNoteStarter) -> (anchorRef: String, targetRef: String, targetRole: String)? {
        guard let ref = starter.ref else { return nil }
        let keyStarter = starters.first { $0.kind == .key && $0.ref != nil }
        let crossStarter = starters.first { ($0.kind == .echo || $0.kind == .cross) && $0.ref != nil }
        if starter.kind == .key {
            guard let other = crossStarter, let otherRef = other.ref else { return nil }
            return (ref, otherRef, other.badge)
        }
        return (keyStarter?.ref ?? chapterKey, ref, starter.badge)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Unboxed empty-note status row, visually separate from the Key verse & Echo strip
            HStack(spacing: 6) {
                Text("NO CHAPTER NOTES YET")
                    .font(InterleafFonts.ui(10, weight: .semibold))
                    .tracking(0.8)
                    .foregroundStyle(palette.inkFaint)

                Spacer(minLength: 4)

                if let onOpenLibrary {
                    Button(action: onOpenLibrary) {
                        HStack(spacing: 4) {
                            Image(systemName: "books.vertical")
                                .font(.system(size: 10, weight: .semibold))
                            Text("Library")
                                .font(InterleafFonts.ui(10.5, weight: .semibold))
                        }
                        .foregroundStyle(palette.inkSoft)
                        .padding(.horizontal, 6)
                        .frame(height: 22)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Browse Open .leaf Library")
                }

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(palette.inkFaint)
                        .frame(width: 24, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss chapter note suggestions")
            }

            // Separate Key verse & OT/NT echo strip (soft recessed band with optional inline preview)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(Array(starters.enumerated()), id: \.element.id) { idx, starter in
                        let isEcho = starter.kind == .echo
                        let isActive = activeStarterId == starter.id

                        if idx > 0 {
                            Rectangle()
                                .fill(palette.border)
                                .frame(width: 0.75, height: 28)
                        }

                        Button {
                            if starter.ref != nil {
                                InterleafHaptics.select()
                                onToggleStarter(starter.id)
                            } else {
                                onStartNote(starter)
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(starter.badge.uppercased())
                                    .font(InterleafFonts.ui(9.5, weight: .semibold))
                                    .tracking(0.65)
                                    .foregroundStyle(
                                        isActive || isEcho ? palette.accentInk : palette.inkFaint
                                    )
                                    .lineLimit(1)
                                Text(starter.label)
                                    .font(InterleafFonts.serif(15.5, weight: isActive || isEcho ? .semibold : .medium))
                                    .foregroundStyle(
                                        isActive || isEcho ? palette.accentInk : palette.ink
                                    )
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .background(
                                isActive
                                    ? (isEcho ? palette.accentSoft : palette.hover)
                                    : Color.clear
                            )
                            .overlay(alignment: .bottom) {
                                if isActive {
                                    Rectangle()
                                        .fill(palette.accent)
                                        .frame(height: 2)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .frame(maxWidth: .infinity)
                        .accessibilityLabel("Preview \(starter.label), \(starter.badge)")
                    }
                }

                if let starter = activeStarter, let ref = starter.ref {
                    starterPreviewPanel(starter: starter, ref: ref)
                        .transition(.opacity)
                }
            }
            .background(palette.subtle, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func starterPreviewPanel(starter: ChapterNoteStarter, ref: String) -> some View {
        let _ = corpus.revision
        let allVerses = BibleCanon.expandRefToVerses(ref)
        let loaded = allVerses.prefix(4).compactMap { corpus.verse($0) }
        let pair = comparePair(for: starter)

        VStack(alignment: .leading, spacing: 10) {
            if !loaded.isEmpty {
                let text = loaded.map { "\($0.verse) \($0.text(for: translation))" }.joined(separator: " ")
                Text(text + (allVerses.count > 4 ? " …" : ""))
                    .font(InterleafFonts.serif(15.5))
                    .foregroundStyle(palette.ink)
                    .lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 12)
            } else {
                Text("Loading \(starter.label)…")
                    .font(InterleafFonts.ui(13))
                    .foregroundStyle(palette.inkFaint)
                    .padding(.top, 12)
            }

            HStack(spacing: 8) {
                Button {
                    onStartNote(starter)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "square.and.pencil")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("Start note")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                    }
                    .foregroundStyle(palette.bg)
                    .padding(.horizontal, 11)
                    .frame(height: 30)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
                .buttonStyle(.plain)

                if let pair {
                    Button {
                        onCompare(
                            starter.noteTargetRef(defaultChapter: chapterKey),
                            pair.anchorRef,
                            pair.targetRef,
                            pair.targetRole,
                            starter.prefill
                        )
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "rectangle.split.2x1")
                                .font(.system(size: 11.5, weight: .medium))
                            Text("Compare")
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                        }
                        .foregroundStyle(palette.ink)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(palette.bg, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .stroke(palette.borderStrong, lineWidth: 0.75)
                        )
                    }
                    .buttonStyle(.plain)
                }

                Spacer(minLength: 4)

                Text(translation.rawValue)
                    .font(InterleafFonts.ui(10.5, weight: .medium))
                    .foregroundStyle(palette.inkFaint)

                Button {
                    onJumpToRef(ref)
                } label: {
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(starter.label)")
            }
            .padding(.bottom, 12)
        }
        .padding(.horizontal, 14)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(palette.border.opacity(0.75))
                .frame(height: 0.75)
        }
    }
}
