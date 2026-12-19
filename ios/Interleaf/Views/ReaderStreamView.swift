import SwiftUI
import UIKit

/// Pure, testable geometry & gesture rules for iOS chapter-boundary snapping and horizontal chapter swipes.
enum ReaderChapterNavigationMath {
    /// Computes the next chapter's top anchor `y` when the user scrolls downward across a chapter boundary.
    /// Returns `nil` when pulling down / scrolling upward (so returning to the previous chapter or triggering
    /// pull-to-refresh is never inhibited) or while reading comfortably inside a chapter.
    static func nextChapterSnapY(
        proposedY: CGFloat,
        currentY: CGFloat,
        velocityY: CGFloat,
        containerHeight: CGFloat,
        contentHeight: CGFloat,
        scrollingDown: Bool,
        chapterOrder: [String],
        chapterTopY: [String: CGFloat],
        topPadding: CGFloat = 14
    ) -> CGFloat? {
        guard chapterOrder.count > 1, containerHeight > 0 else { return nil }

        // Only snap when advancing downward into a subsequent chapter — never fight pulling down.
        let movingForward = velocityY > 0.08 || (abs(velocityY) <= 0.08 && scrollingDown && proposedY >= currentY + 12)
        guard movingForward else { return nil }

        let maxScrollY = max(0, contentHeight - containerHeight)
        let captureLead = containerHeight * 0.42

        for chapKey in chapterOrder.dropFirst() {
            guard let rawTop = chapterTopY[chapKey], rawTop > 100 else { continue }
            let anchorY = min(max(0, rawTop - topPadding), maxScrollY)
            // Only snap onto a chapter whose top starts below where the user began scrolling.
            if anchorY > currentY + 4 && proposedY >= anchorY - captureLead {
                return anchorY
            }
        }
        return nil
    }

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

/// Non-observable reference box holding live scroll/header coordinates so scrolling NEVER triggers
/// SwiftUI `body` re-renders at 120fps.
@MainActor
private final class ChapterSnapMetricsBox {
    var chapterTopY: [String: CGFloat] = [:]
    var visibleChapters: [String] = []
    var currentY: CGFloat = 0
    var scrollAnchorY: CGFloat = 0
    var scrollingDown: Bool = false
    var isUserScrolling: Bool = false
    var isDecelerating: Bool = false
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

/// Native iOS `ScrollTargetBehavior` that magnetically anchors the next chapter at the top of the screen
/// when advancing in continuous scroll, while leaving upward scrolling & pull-to-refresh completely free.
private struct ChapterBoundarySnapBehavior: ScrollTargetBehavior {
    let metrics: ChapterSnapMetricsBox

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        let proposedY = target.rect.origin.y
        let velocityY = context.velocity.dy
        let containerH = context.containerSize.height
        let contentH = context.contentSize.height

        guard let snapY = MainActor.assumeIsolated({
            ReaderChapterNavigationMath.nextChapterSnapY(
                proposedY: proposedY,
                currentY: metrics.currentY,
                velocityY: velocityY,
                containerHeight: containerH,
                contentHeight: contentH,
                scrollingDown: metrics.scrollingDown,
                chapterOrder: metrics.visibleChapters,
                chapterTopY: metrics.chapterTopY
            )
        }) else {
            return
        }
        target.rect.origin.y = snapY
    }
}

/// Layer 0 — Calm book-style flowing Scripture stream with infinite-scroll chapters,
/// chapter-level read logging, book/chapter notes, and optional inline margin previews.
struct ReaderStreamView: View {
    private struct ScrollMetrics: Equatable {
        let offsetY: Int
        let visibleMinY: Int
        let maxOffsetY: Int
    }

    @Bindable var store: ReaderStore
    @Binding var dockHidden: Bool
    let onOpenImport: () -> Void

    @State private var snapMetrics = ChapterSnapMetricsBox()
    @State private var swipeTransitionEdge: Edge = .trailing
    @State private var verseHitRegistry = VerseDragHitRegistry()
    @State private var dragAnchorRef: String?
    @State private var dragFocusRef: String?
    @State private var dragSelectedVerses: Set<String> = []
    @State private var dragRangeLabel: String?

    var body: some View {
        let p = store.palette
        let todayIso = LeafMutations.todayISO()
        let lastVisible = store.visibleChapters.last
        let nextChap = lastVisible.flatMap { BibleCanon.nextChapter(after: $0) }
        let selectedSet = dragSelectedVerses.isEmpty
            ? Set(store.selection?.verses ?? [])
            : dragSelectedVerses

        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    // Calm Reader-top bar shown only when viewing a separate .leaf solo or an ephemeral overlay
                    if store.isViewingSeparateOrOverlay {
                        leafViewRibbon(palette: p)
                            .padding(.bottom, 16)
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

                    // Infinite-scroll bottom sentinel
                    if let nextChap {
                        HStack {
                            Spacer()
                            Button {
                                InterleafHaptics.tap()
                                store.appendNextChapter()
                            } label: {
                                HStack(spacing: 6) {
                                    Text(BibleCanon.humanRefLabel(nextChap))
                                        .font(InterleafFonts.ui(13, weight: .medium))
                                    Image(systemName: "arrow.down")
                                        .font(.system(size: 11, weight: .semibold))
                                }
                                .foregroundStyle(p.inkFaint)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                            }
                            .buttonStyle(.plain)
                            Spacer()
                        }
                        .padding(.top, 12)
                        .onAppear {
                            store.appendNextChapter()
                        }
                    } else {
                        Text("End of Scripture · Tap search to jump anywhere")
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.inkFaint)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 20)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 120)
                .frame(maxWidth: 660)
                .frame(maxWidth: .infinity)
                .coordinateSpace(name: "readerStreamContent")
            }
            .id(store.streamEpoch)
            .transition(.asymmetric(
                insertion: .move(edge: swipeTransitionEdge).combined(with: .opacity),
                removal: .opacity
            ))
            .background(p.bg)
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(ChapterBoundarySnapBehavior(metrics: snapMetrics))
            .onAppear {
                snapMetrics.visibleChapters = store.visibleChapters
            }
            .onChange(of: store.visibleChapters) { _, next in
                snapMetrics.visibleChapters = next
            }
            .onChange(of: store.streamEpoch) { _, _ in
                snapMetrics.chapterTopY = [:]
                snapMetrics.currentY = 0
                snapMetrics.scrollAnchorY = 0
                snapMetrics.scrollingDown = false
                snapMetrics.isUserScrolling = false
                snapMetrics.isDecelerating = false
                snapMetrics.visibleChapters = store.visibleChapters
            }
            .onScrollPhaseChange { _, newPhase in
                snapMetrics.isUserScrolling = (newPhase == .interacting || newPhase == .decelerating)
                snapMetrics.isDecelerating = (newPhase == .decelerating)
            }
            .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                let offsetY = geo.contentOffset.y + geo.contentInsets.top
                let maxOffsetY = max(0, geo.contentSize.height + geo.contentInsets.top + geo.contentInsets.bottom - geo.containerSize.height)
                return ScrollMetrics(
                    offsetY: Int((offsetY / 8).rounded()) * 8,
                    visibleMinY: Int((geo.visibleRect.minY / 8).rounded()) * 8,
                    maxOffsetY: Int((maxOffsetY / 8).rounded()) * 8
                )
            } action: { oldM, newM in
                handleScrollMetricsChange(old: oldM, new: newM)
            }
            .refreshable {
                InterleafHaptics.medium()
                withAnimation(.spring(duration: 0.28)) {
                    store.prependPrevChapter()
                }
            }
            .onChange(of: store.scrollToRef) { _, target in
                guard let target else { return }
                let chapTarget: String
                if let parsed = BibleCanon.parseRef(target), let ch = parsed.chapter {
                    chapTarget = "\(parsed.book).\(ch)"
                } else {
                    chapTarget = target
                }
                if store.visibleChapters.first != chapTarget {
                    withAnimation(.easeOut(duration: 0.25)) {
                        proxy.scrollTo(chapTarget, anchor: .top)
                    }
                }
                store.scrollToRef = nil
            }
        }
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
        .animation(.easeOut(duration: 0.14), value: dragRangeLabel)
        .gesture(
            HorizontalChapterSwipeGesture(
                direction: .left,
                shouldAllow: { !snapMetrics.isDecelerating && dragAnchorRef == nil },
                onSwipe: { handleHorizontalSwipe(forward: true) }
            )
        )
        .gesture(
            HorizontalChapterSwipeGesture(
                direction: .right,
                shouldAllow: { !snapMetrics.isDecelerating && dragAnchorRef == nil },
                onSwipe: { handleHorizontalSwipe(forward: false) }
            )
        )
    }

    @ViewBuilder
    private func leafViewRibbon(palette p: ThemePalette) -> some View {
        let enabled = store.enabledLayers
        let effectivePrimary = store.isPrimaryEffectivelyEnabled
        let isSolo = store.isViewingSoloSeparateLeaf
        let joinedNames = (effectivePrimary ? ["My notes"] : []) + enabled.map(\.name)

        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(isSolo ? "VIEWING" : "OVERLAY")
                    .font(InterleafFonts.ui(10.5, weight: .bold))
                    .tracking(0.5)
                    .foregroundStyle(p.accentInk)
                Text(isSolo ? (enabled.first?.name ?? "") : joinedNames.joined(separator: " + "))
                    .font(InterleafFonts.mono(12, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if isSolo {
                    Text("· Personal notes off")
                        .font(InterleafFonts.ui(11.5))
                        .foregroundStyle(p.inkFaint)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }

            HStack(spacing: 8) {
                Button {
                    store.togglePrimaryOverlay()
                } label: {
                    Text(effectivePrimary ? "Hide my notes" : "+ Overlay my notes")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(effectivePrimary ? p.ink : p.bg)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(
                            effectivePrimary ? p.bg : p.accent,
                            in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .stroke(effectivePrimary ? p.borderStrong : p.accent, lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)

                Button {
                    store.viewLeafSolo(id: ReaderStore.primaryLeafID)
                } label: {
                    Text("My notes")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(p.ink)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(p.bg, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .stroke(p.borderStrong, lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)

                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(p.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(p.border, lineWidth: 1)
        )
    }

    private func beginDragSelection(at ref: String) {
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
        swipeTransitionEdge = forward ? .trailing : .leading
        let moved: Bool = withAnimation(.spring(duration: 0.26, bounce: 0.05)) {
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
        let oldY = CGFloat(old.offsetY)
        let newY = CGFloat(new.offsetY)
        let visibleMinY = CGFloat(new.visibleMinY)
        snapMetrics.currentY = visibleMinY

        if snapMetrics.isUserScrolling,
           let active = ReaderChapterNavigationMath.activeChapter(
               at: visibleMinY,
               chapterOrder: snapMetrics.visibleChapters,
               chapterTopY: snapMetrics.chapterTopY
           ),
           active != store.currentChapter {
            DispatchQueue.main.async {
                store.updateVisibleCurrentChapter(active)
            }
        }

        if newY <= 20 {
            snapMetrics.scrollAnchorY = newY
            snapMetrics.scrollingDown = false
            if dockHidden {
                dockHidden = false
            }
            return
        }

        // Ignore programmatic scroll jumps, layout hydration shifts, and bottom rubber-band bounce.
        guard snapMetrics.isUserScrolling else {
            snapMetrics.scrollAnchorY = newY
            return
        }
        if new.maxOffsetY > 40 && newY >= CGFloat(new.maxOffsetY) - 8 {
            return
        }

        let delta = newY - oldY
        guard abs(delta) >= 2 else { return }

        if delta > 0 {
            if !snapMetrics.scrollingDown {
                snapMetrics.scrollingDown = true
                snapMetrics.scrollAnchorY = oldY
            }
            if !dockHidden && newY > 48 && (newY - snapMetrics.scrollAnchorY) > 28 {
                dockHidden = true
                snapMetrics.scrollAnchorY = newY
            }
        } else {
            if snapMetrics.scrollingDown {
                snapMetrics.scrollingDown = false
                snapMetrics.scrollAnchorY = oldY
            }
            if dockHidden && (snapMetrics.scrollAnchorY - newY) > 18 {
                dockHidden = false
                snapMetrics.scrollAnchorY = newY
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
                store.openScopeSelection(ref: chapKey)
            } label: {
                Text(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n))
                    .font(InterleafFonts.serif(31, weight: .medium))
                    .tracking(-0.6)
                    .foregroundStyle(store.selection?.canonical == chapKey ? p.accent : p.ink)
            }
            .buttonStyle(.plain)

            Spacer(minLength: 6)

            HStack(alignment: .center, spacing: 10) {
                if visibleChapNotes.isEmpty && !blocks.isEmpty && store.dismissedChapterStarters.contains(chapKey) {
                    Button {
                        InterleafHaptics.tap()
                        withAnimation(.easeOut(duration: 0.18)) {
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
                    .accessibilityLabel("Show key verse and echo for \(BibleCanon.chapterDisplayTitle(chapKey, v11n: store.v11n))")
                }

                if let rbURL = BibleCanon.routeBibleURL(for: chapKey) {
                    Link(destination: rbURL) {
                        RouteBibleIcon(size: 16.5)
                            .foregroundStyle(p.inkFaint)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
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
                .accessibilityLabel(chapReadToday ? "Read today" : "Mark chapter read")
            }
        }
        .id(chapKey)
        .padding(.bottom, 14)
        .onGeometryChange(for: Int.self) { geo in
            Int(geo.frame(in: .named("readerStreamContent")).minY.rounded())
        } action: { contentMinY in
            snapMetrics.chapterTopY[chapKey] = CGFloat(contentMinY)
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
        } else if !blocks.isEmpty && !store.dismissedChapterStarters.contains(chapKey) {
            ChapterNoteStarterCardView(
                chapterKey: chapKey,
                starters: store.corpus.chapterNoteStarters(for: chapKey),
                activeStarterId: store.activeStarterByChapter[chapKey],
                translation: store.translation,
                corpus: store.corpus,
                palette: p,
                onToggleStarter: { starterId in
                    withAnimation(.easeOut(duration: 0.16)) {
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
                onDismiss: {
                    InterleafHaptics.soft()
                    withAnimation(.easeOut(duration: 0.18)) {
                        store.dismissChapterStarter(chapKey)
                    }
                }
            )
            .padding(.bottom, 18)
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

        // Paragraphs & section headings — direct children of LazyVStack so each paragraph materializes lazily
        ForEach(blocks) { block in
            switch block {
            case .heading(_, let text):
                Text(text)
                    .font(InterleafFonts.serif(17.5, weight: .medium, italic: true))
                    .foregroundStyle(p.inkSoft)
                    .padding(.top, 16)
                    .padding(.bottom, 10)

            case .para(_, let poetry, let verseRefs):
                let loadedVerses = verseRefs.compactMap { store.corpus.verse($0) }
                if !loadedVerses.isEmpty {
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
                            workspaceRevision: store.workspaceRevision,
                            corpus: store.corpus,
                            hitRegistry: verseHitRegistry,
                            onTapVerse: { tappedRef in
                                store.openVerseSelection(anchor: tappedRef)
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
                        .padding(.leading, poetry ? 14 : 0)

                        if store.marginNotes == .preview {
                            let previewNotes = collectParagraphMarginNotes(verseRefs: verseRefs)
                            if !previewNotes.isEmpty {
                                VStack(alignment: .leading, spacing: 8) {
                                    ForEach(previewNotes, id: \.note.id) { item in
                                        InterleavedNoteCardView(
                                            eyebrow: "NOTE · \(item.verseLabel)",
                                            eyebrowTint: p.accentInk,
                                            note: item.note,
                                            palette: p,
                                            onTapCard: {
                                                store.openVerseSelection(anchor: item.verseRef)
                                            },
                                            onTapTag: { tag in
                                                store.omniInput = "artifacts where tag = \(tag)"
                                                store.openPanel = .omnibox
                                            }
                                        )
                                    }
                                }
                                .padding(.top, 4)
                                .padding(.bottom, 4)
                            }
                        }
                    }
                    .padding(.bottom, store.layout == .vbv ? 10 : 18)
                }
            }
        }

        Color.clear.frame(height: 112)
    }

    private func readLabel(today: Bool, count: Int) -> String {
        if today {
            return count > 1 ? "Read · \(count)×" : "Read"
        }
        return count > 0 ? "Mark read · \(count)×" : "Mark read"
    }

    private func collectParagraphMarginNotes(verseRefs: [String]) -> [(verseRef: String, verseLabel: String, note: NoteArtifact)] {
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
                        withAnimation(.spring(duration: 0.22, bounce: 0.1)) {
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
                            Text(LeafHighlighter.attributedNoteLine(bullet.body, palette: palette))
                                .font(InterleafFonts.ui(13.5))
                                .foregroundStyle(palette.ink.opacity(0.88))
                                .tint(palette.accentInk)
                                .lineSpacing(3.5)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.leading, CGFloat(bullet.level - 1) * 14)
                    } else {
                        Text(LeafHighlighter.attributedNoteLine(rawLine.trimmingCharacters(in: .whitespaces), palette: palette))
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
