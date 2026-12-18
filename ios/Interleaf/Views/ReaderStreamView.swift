import SwiftUI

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
        let movingForward = velocityY > 0.05 || (abs(velocityY) <= 0.05 && scrollingDown && proposedY >= currentY - 2)
        guard movingForward else { return nil }

        let maxScrollY = max(0, contentHeight - containerHeight)
        let captureLead = containerHeight * 0.42

        for chapKey in chapterOrder.dropFirst() {
            guard let rawTop = chapterTopY[chapKey] else { continue }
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

/// Non-observable reference box holding live scroll/header coordinates so `ScrollTargetBehavior`
/// always reads fresh geometry without triggering SwiftUI body re-renders at 120fps.
@MainActor
private final class ChapterSnapMetricsBox {
    var chapterTopY: [String: CGFloat] = [:]
    var visibleChapters: [String] = []
    var currentY: CGFloat = 0
    var scrollingDown: Bool = false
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
        let offsetY: CGFloat
        let visibleMinY: CGFloat
        let maxOffsetY: CGFloat
    }

    @Bindable var store: ReaderStore
    @Binding var dockHidden: Bool
    let onOpenImport: () -> Void

    @State private var scrollAnchorY: CGFloat = 0
    @State private var scrollingDown: Bool = false
    @State private var isUserScrolling: Bool = false
    @State private var isScrollDecelerating: Bool = false
    @State private var snapMetrics = ChapterSnapMetricsBox()
    @State private var horizontalDragX: CGFloat = 0
    @State private var swipeThresholdArmed: Bool = false
    @State private var swipeTransitionEdge: Edge = .trailing

    var body: some View {
        let p = store.palette
        let todayIso = LeafMutations.todayISO()
        let lastVisible = store.visibleChapters.last
        let nextChap = lastVisible.flatMap { BibleCanon.nextChapter(after: $0) }
        let selectedSet = Set(store.selection?.verses ?? [])
        let swipeTargetChap: String? = {
            if horizontalDragX < -16 {
                return BibleCanon.nextChapter(after: store.currentChapter)
            } else if horizontalDragX > 16 {
                return BibleCanon.prevChapter(before: store.currentChapter)
            }
            return nil
        }()
        let swipeReady = abs(horizontalDragX) >= 64 && swipeTargetChap != nil

        ZStack {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        // Flowing visible chapters
                        ForEach(Array(store.visibleChapters.enumerated()), id: \.element) { chapIdx, chapKey in
                            chapterSection(
                                chapKey: chapKey,
                                chapIdx: chapIdx,
                                todayIso: todayIso,
                                selectedSet: selectedSet,
                                palette: p
                            )
                            .id(chapKey)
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
                .offset(x: dampedSwipeOffset(horizontalDragX, hasTarget: swipeTargetChap != nil))
                .onAppear {
                    snapMetrics.visibleChapters = store.visibleChapters
                }
                .onChange(of: store.visibleChapters) { _, next in
                    snapMetrics.visibleChapters = next
                }
                .onChange(of: store.streamEpoch) { _, _ in
                    snapMetrics.chapterTopY = [:]
                    snapMetrics.currentY = 0
                    snapMetrics.scrollingDown = false
                    snapMetrics.visibleChapters = store.visibleChapters
                }
                .onScrollPhaseChange { _, newPhase in
                    isUserScrolling = (newPhase == .interacting || newPhase == .decelerating)
                    isScrollDecelerating = (newPhase == .decelerating)
                    if isScrollDecelerating && horizontalDragX != 0 {
                        horizontalDragX = 0
                        swipeThresholdArmed = false
                    }
                }
                .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
                    let offsetY = geo.contentOffset.y + geo.contentInsets.top
                    let maxOffsetY = max(0, geo.contentSize.height + geo.contentInsets.top + geo.contentInsets.bottom - geo.containerSize.height)
                    return ScrollMetrics(
                        offsetY: offsetY,
                        visibleMinY: geo.visibleRect.minY,
                        maxOffsetY: maxOffsetY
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
            .simultaneousGesture(
                DragGesture(minimumDistance: 28, coordinateSpace: .local)
                    .onChanged { value in
                        guard !isScrollDecelerating else {
                            if horizontalDragX != 0 {
                                horizontalDragX = 0
                                swipeThresholdArmed = false
                            }
                            return
                        }
                        let dx = value.translation.width
                        let dy = value.translation.height
                        guard abs(dx) > 22 && abs(dx) > abs(dy) * 1.6 else {
                            if horizontalDragX != 0 && abs(dy) > abs(dx) {
                                horizontalDragX = 0
                                swipeThresholdArmed = false
                            }
                            return
                        }
                        horizontalDragX = dx
                        let candidate = dx < 0
                            ? BibleCanon.nextChapter(after: store.currentChapter)
                            : BibleCanon.prevChapter(before: store.currentChapter)
                        let crossed = abs(dx) >= 64 && candidate != nil
                        if crossed && !swipeThresholdArmed {
                            swipeThresholdArmed = true
                            InterleafHaptics.select()
                        } else if !crossed && swipeThresholdArmed {
                            swipeThresholdArmed = false
                        }
                    }
                    .onEnded { value in
                        defer {
                            withAnimation(.spring(duration: 0.24, bounce: 0.1)) {
                                horizontalDragX = 0
                            }
                            swipeThresholdArmed = false
                        }
                        guard !isScrollDecelerating else { return }
                        let dir = ReaderChapterNavigationMath.horizontalSwipeDirection(
                            translation: value.translation,
                            predictedEndTranslation: value.predictedEndTranslation
                        )
                        guard dir != 0 else { return }
                        swipeTransitionEdge = dir > 0 ? .trailing : .leading
                        let moved: Bool = withAnimation(.spring(duration: 0.28, bounce: 0.06)) {
                            dir > 0 ? store.goToNextChapter() : store.goToPreviousChapter()
                        }
                        if moved {
                            dockHidden = false
                            InterleafHaptics.medium()
                        } else {
                            InterleafHaptics.soft()
                        }
                    }
            )

            // Quiet floating edge pill previewing the target chapter during a horizontal swipe
            if let swipeTargetChap, abs(horizontalDragX) >= 26 {
                let isNext = horizontalDragX < 0
                HStack {
                    if isNext { Spacer() }
                    HStack(spacing: 6) {
                        if !isNext {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        Text(BibleCanon.chapterDisplayTitle(swipeTargetChap, v11n: store.v11n))
                            .font(InterleafFonts.ui(13, weight: .semibold))
                        if isNext {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                        }
                    }
                    .foregroundStyle(swipeReady ? p.accentInk : p.inkSoft)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 8)
                    .glassEffect(.regular, in: .capsule)
                    .scaleEffect(swipeReady ? 1.0 : 0.94)
                    .padding(.horizontal, 14)
                    if !isNext { Spacer() }
                }
                .allowsHitTesting(false)
                .transition(.opacity)
                .animation(.easeOut(duration: 0.14), value: swipeReady)
            }
        }
    }

    private func dampedSwipeOffset(_ dx: CGFloat, hasTarget: Bool) -> CGFloat {
        guard dx != 0 else { return 0 }
        let limit: CGFloat = hasTarget ? 44 : 18
        let scaled = dx * (hasTarget ? 0.22 : 0.1)
        return max(-limit, min(limit, scaled))
    }

    private func handleScrollMetricsChange(old: ScrollMetrics, new: ScrollMetrics) {
        let oldY = old.offsetY
        let newY = new.offsetY
        snapMetrics.currentY = new.visibleMinY

        if let active = ReaderChapterNavigationMath.activeChapter(
            at: new.visibleMinY,
            chapterOrder: store.visibleChapters,
            chapterTopY: snapMetrics.chapterTopY
        ) {
            store.updateVisibleCurrentChapter(active)
        }

        if newY <= 20 {
            scrollAnchorY = newY
            snapMetrics.scrollingDown = false
            if dockHidden {
                dockHidden = false
            }
            return
        }

        // Ignore programmatic scroll jumps, layout hydration shifts, and bottom rubber-band bounce.
        guard isUserScrolling else {
            scrollAnchorY = newY
            return
        }
        if new.maxOffsetY > 40 && newY >= new.maxOffsetY - 8 {
            return
        }

        let delta = newY - oldY
        guard abs(delta) > 0.5 else { return }

        if delta > 0 {
            snapMetrics.scrollingDown = true
            if !scrollingDown {
                scrollingDown = true
                scrollAnchorY = oldY
            }
            if !dockHidden && newY > 48 && (newY - scrollAnchorY) > 28 {
                dockHidden = true
                scrollAnchorY = newY
            }
        } else {
            snapMetrics.scrollingDown = false
            if scrollingDown {
                scrollingDown = false
                scrollAnchorY = oldY
            }
            if dockHidden && (scrollAnchorY - newY) > 18 {
                dockHidden = false
                scrollAnchorY = newY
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

        VStack(alignment: .leading, spacing: 0) {
            if isNewBookBreak {
                Rectangle()
                    .fill(p.border)
                    .frame(height: 1)
                    .padding(.bottom, 28)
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
            .padding(.bottom, 14)
            .onGeometryChange(for: CGFloat.self) { geo in
                geo.frame(in: .named("readerStreamContent")).minY
            } action: { contentMinY in
                snapMetrics.chapterTopY[chapKey] = contentMinY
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
                    translation: store.translation,
                    corpus: store.corpus,
                    palette: p,
                    onStartNote: { starter in
                        InterleafHaptics.tap()
                        store.openScopeSelection(ref: chapKey, prefillNote: starter.prefill)
                    },
                    onCompare: { anchorRef, targetRef, targetRole, prefill in
                        InterleafHaptics.tap()
                        store.openStarterCompare(
                            chapterRef: chapKey,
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
                            store.dismissedChapterStarters.insert(chapKey)
                        }
                    }
                )
                .padding(.bottom, 18)
            }

            if blocks.isEmpty && !store.corpus.isChapterHydrated(chapKey) {
                Text("Loading \(BibleCanon.humanRefLabel(chapKey))…")
                    .font(InterleafFonts.ui(13.5))
                    .foregroundStyle(p.inkFaint)
                    .padding(.vertical, 14)
            }

            // Paragraphs & section headings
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
                                selectedVerses: selectedSet,
                                corpus: store.corpus
                            ) { tappedRef in
                                store.openVerseSelection(anchor: tappedRef)
                            }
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
        }
        .padding(.bottom, 42)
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
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }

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
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    if line.hasPrefix("- ") || line.hasPrefix("• ") {
                        let body = String(line.dropFirst(2))
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text("–")
                                .font(InterleafFonts.mono(11.5, weight: .semibold))
                                .foregroundStyle(palette.accent)
                            Text(formattedNoteText(body))
                                .font(InterleafFonts.ui(13.5))
                                .foregroundStyle(palette.ink.opacity(0.88))
                                .lineSpacing(3.5)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } else {
                        Text(formattedNoteText(line))
                            .font(InterleafFonts.ui(13.5))
                            .foregroundStyle(palette.ink.opacity(0.88))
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

    private func formattedNoteText(_ raw: String) -> String {
        let ns = raw as NSString
        guard let re = try? NSRegularExpression(pattern: #"\[\[([^\]]+)\]\]"#) else { return raw }
        var out = raw
        for m in re.matches(in: raw, range: NSRange(location: 0, length: ns.length)).reversed() {
            let inner = ns.substring(with: m.range(at: 1))
            let label = BibleCanon.humanRefLabel(inner)
            if let r = Range(m.range, in: out) {
                out.replaceSubrange(r, with: label)
            }
        }
        return out
    }
}

/// Floating empty-chapter starter card surfacing route.bible OT↔NT echoes, cross-testament verses,
/// and key verses with inline Scripture preview, 1-tap Compare, Jump, and prefilled note creation.
private struct ChapterNoteStarterCardView: View {
    let chapterKey: String
    let starters: [ChapterNoteStarter]
    let translation: BibleTranslation
    let corpus: BibleCorpus
    let palette: ThemePalette
    let onStartNote: (ChapterNoteStarter) -> Void
    let onCompare: (_ anchorRef: String, _ targetRef: String, _ targetRole: String, _ prefill: String) -> Void
    let onJumpToRef: (String) -> Void
    let onDismiss: () -> Void

    @State private var activeStarterId: String?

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
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(palette.inkFaint)

                Text("No chapter notes yet — consider:")
                    .font(InterleafFonts.ui(12.5, weight: .medium))
                    .foregroundStyle(palette.inkSoft)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(palette.inkFaint)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss chapter note suggestions")
            }

            FlowLayout(spacing: 7) {
                ForEach(starters) { starter in
                    let isEcho = starter.kind == .echo
                    let isActive = activeStarterId == starter.id
                    Button {
                        if starter.ref != nil {
                            InterleafHaptics.select()
                            withAnimation(.spring(duration: 0.24, bounce: 0.08)) {
                                activeStarterId = isActive ? nil : starter.id
                            }
                        } else {
                            onStartNote(starter)
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(starter.label)
                                .font(InterleafFonts.ui(12.5, weight: .medium))
                                .foregroundStyle(isActive ? palette.bg : (isEcho ? palette.accentInk : palette.ink))
                            Text(starter.badge)
                                .font(InterleafFonts.mono(10, weight: .medium))
                                .foregroundStyle(
                                    isActive
                                        ? palette.bg.opacity(0.84)
                                        : (isEcho ? palette.accentInk.opacity(0.82) : palette.inkFaint)
                                )
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(isActive ? palette.accent : (isEcho ? palette.accentSoft : palette.subtle))
                        )
                        .overlay(
                            Capsule()
                                .stroke(
                                    isActive
                                        ? palette.accent
                                        : (isEcho ? palette.accent.opacity(0.28) : palette.border),
                                    lineWidth: 0.75
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Preview \(starter.label), \(starter.badge)")
                }
            }

            if let starter = activeStarter, let ref = starter.ref {
                starterPreviewPanel(starter: starter, ref: ref)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(palette.cardBg)
                .shadow(color: palette.cardShadow, radius: 8, x: 0, y: 3)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .stroke(palette.cardBorder, lineWidth: 1)
        )
        .onChange(of: chapterKey) { _, _ in
            activeStarterId = nil
        }
    }

    @ViewBuilder
    private func starterPreviewPanel(starter: ChapterNoteStarter, ref: String) -> some View {
        let allVerses = BibleCanon.expandRefToVerses(ref)
        let loaded = allVerses.prefix(4).compactMap { corpus.verse($0) }
        let pair = comparePair(for: starter)

        VStack(alignment: .leading, spacing: 9) {
            Rectangle()
                .fill(palette.border)
                .frame(height: 0.75)

            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(starter.label)
                    .font(InterleafFonts.serif(15, weight: .semibold))
                    .foregroundStyle(palette.ink)
                Text(starter.badge)
                    .font(InterleafFonts.mono(10, weight: .semibold))
                    .foregroundStyle(palette.accentInk)
                Spacer(minLength: 4)
                Text(translation.rawValue)
                    .font(InterleafFonts.mono(10, weight: .medium))
                    .foregroundStyle(palette.inkFaint)
            }

            if !loaded.isEmpty {
                let text = loaded.map { "\($0.verse) \($0.text(for: translation))" }.joined(separator: " ")
                Text(text + (allVerses.count > 4 ? " …" : ""))
                    .font(InterleafFonts.serif(15.5))
                    .foregroundStyle(palette.ink)
                    .lineSpacing(4.5)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Loading \(starter.label)…")
                    .font(InterleafFonts.ui(13))
                    .foregroundStyle(palette.inkFaint)
            }

            HStack(spacing: 8) {
                Button {
                    onStartNote(starter)
                } label: {
                    Label("Note", systemImage: "square.and.pencil")
                        .font(InterleafFonts.ui(12.5, weight: .semibold))
                        .foregroundStyle(palette.bg)
                        .padding(.horizontal, 12)
                        .frame(height: 32)
                        .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)

                if let pair {
                    Button {
                        onCompare(pair.anchorRef, pair.targetRef, pair.targetRole, starter.prefill)
                    } label: {
                        Label("Compare", systemImage: "rectangle.split.2x1")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(palette.ink)
                            .padding(.horizontal, 11)
                            .frame(height: 32)
                            .background(palette.subtle, in: Capsule())
                            .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                }

                Spacer(minLength: 4)

                Button {
                    onJumpToRef(ref)
                } label: {
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 32, height: 32)
                        .background(palette.subtle, in: Circle())
                        .overlay(Circle().stroke(palette.border, lineWidth: 0.75))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(starter.label)")
            }
            .padding(.top, 1)
        }
    }
}
