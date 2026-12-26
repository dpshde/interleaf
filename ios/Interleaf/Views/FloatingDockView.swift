import SwiftUI

/// Layer 0 — Whisper-quiet iOS 26 Liquid Glass floating bottom pill + sibling Reader/Raw FAB.
/// Book/Chapter picker and Display (`Aa`) settings open as native iOS bottom sheets from `RootReaderView`.
struct FloatingDockView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: ReaderStore
    var canShowPillDuoButton: Bool = false
    var canShowDuo: Bool = false
    var duoAxis: DuoSplitAxis = .horizontal
    var isDuoActive: Bool = false
    @Namespace private var glassNamespace

    var body: some View {
        let p = store.palette

        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                // Sibling Circular Native Liquid Glass Back FAB when a jump nav stack is active.
                // Kept visible across both Reader and Raw so toggling modes never shifts or re-morphs the pill.
                if store.canNavigateBack {
                    Button {
                        InterleafHaptics.soft()
                        _ = store.navigateBack()
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(p.accentInk)
                            .frame(width: 50, height: 50)
                            .contentShape(Circle())
                    }
                    .buttonStyle(LiquidGlassCircleButtonStyle())
                    .glassEffectID("navBackFab", in: glassNamespace)
                    .hoverEffect(.lift)
                    .help("Back to \(store.navBackLabel ?? "previous passage") (⌘[)")
                    .accessibilityLabel("Back to \(store.navBackLabel ?? "previous passage")")
                    .contextMenu {
                        ForEach(Array(store.navBackStack.enumerated().reversed()), id: \.element.id) { idx, entry in
                            Button {
                                InterleafHaptics.soft()
                                store.navigateBack(toIndex: idx)
                            } label: {
                                Label(
                                    idx == 0 ? "\(entry.label) · Origin" : entry.label,
                                    systemImage: idx == 0 ? "arrow.uturn.backward" : "book"
                                )
                            }
                        }
                        if store.canNavigateForward, let fwd = store.navForwardStack.last {
                            Divider()
                            Button {
                                InterleafHaptics.soft()
                                store.navigateForward()
                            } label: {
                                Label("Forward to \(fwd.label)", systemImage: "chevron.right")
                            }
                        }
                        Divider()
                        Button(role: .destructive) {
                            InterleafHaptics.soft()
                            store.clearNavHistory()
                        } label: {
                            Label("Clear history", systemImage: "xmark.circle")
                        }
                    }
                    .transition(.scale(scale: 0.82).combined(with: .opacity))
                }

                // Main Reader Pill — Native iOS 26 interactive Liquid Glass capsule
                let compact = store.canNavigateBack
                let toolW: CGFloat = compact ? 30 : 34
                let stepW: CGFloat = compact ? 22 : 26
                let prevRef = store.previousChapterRef
                let nextRef = store.nextChapterRef
                let prevLabel = prevRef.map { BibleCanon.humanRefLabel($0) }
                let nextLabel = nextRef.map { BibleCanon.humanRefLabel($0) }

                HStack(spacing: compact ? 1 : 2) {
                    // Vermilion Interleaf brand mark -> minimal Liquid Glass quick picker
                    // (hard-capped to My notes + up to 3 recent spaces with live ON/OFF toggles + New Space & All Spaces)
                    Menu {
                        Button {
                            store.togglePrimaryOverlay()
                        } label: {
                            if store.isPrimaryEffectivelyEnabled {
                                Label("My notes", systemImage: "checkmark")
                            } else {
                                Text("My notes")
                            }
                        }
                        .disabled(store.isPrimarySolo)
                        .menuActionDismissBehavior(.disabled)

                        let quickSpaces = SpaceGrouping.quickPickerSpaces(from: store.layers)
                        let cachedCatalog = LeafLibraryClient.shared.cachedCatalogSnapshot
                        ForEach(quickSpaces) { layer in
                            let label = SpaceGrouping.quickSpaceLabel(
                                filename: layer.name,
                                catalog: cachedCatalog,
                                source: layer.source,
                                editable: layer.isEditable
                            )
                            Button {
                                store.toggleLayer(layer.id)
                            } label: {
                                if layer.enabled {
                                    Label(label, systemImage: "checkmark")
                                } else {
                                    Text(label)
                                }
                            }
                            .menuActionDismissBehavior(.disabled)
                        }

                        Divider()

                        Button {
                            InterleafHaptics.tap()
                            store.spacesTab = .spaces
                            store.pendingCreateSpace = true
                            store.openPanel = .spaces
                        } label: {
                            Label("New .leaf space…", systemImage: "plus")
                        }
                        .menuActionDismissBehavior(.enabled)

                        Button {
                            InterleafHaptics.tap()
                            store.spacesTab = store.layers.isEmpty ? .library : .spaces
                            store.openPanel = .spaces
                        } label: {
                            if store.layers.isEmpty {
                                Label("Spaces & Library…", systemImage: "books.vertical")
                            } else if store.layers.count > SpaceGrouping.quickPickerLimit {
                                Label("All Spaces (\(store.layers.count))…", systemImage: "square.stack")
                            } else {
                                Label("All Spaces…", systemImage: "square.stack")
                            }
                        }
                        .menuActionDismissBehavior(.enabled)
                    } label: {
                        ZStack {
                            Circle()
                                .fill(p.accentSoft)
                                .frame(width: 32, height: 32)
                                .opacity(store.isPrimarySolo ? 0 : 1)
                            InterleafBrandMark(size: 21)
                        }
                        .frame(width: compact ? 32 : 34, height: 44)
                        .contentShape(Rectangle())
                    }
                    .menuActionDismissBehavior(.disabled)
                    .hoverEffect(.highlight)
                    .help("Spaces & Library (⌘L)")
                    .accessibilityLabel(store.isPrimarySolo ? "Spaces" : "Spaces, external space active")

                    // Previous chapter button (`‹`)
                    Button {
                        let moved = withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                            store.goToPreviousChapter()
                        }
                        if moved {
                            InterleafHaptics.soft()
                        }
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(prevRef == nil ? p.inkFaint.opacity(0.32) : p.inkSoft)
                            .frame(width: stepW, height: stepW)
                            .contentShape(Circle())
                            .clipShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(prevRef == nil)
                    .hoverEffect(.highlight)
                    .help(prevLabel.map { "Previous chapter — \($0) ([)" } ?? "First chapter")
                    .accessibilityLabel(prevLabel.map { "Previous chapter, \($0)" } ?? "No previous chapter")

                    // Passage selector button (`Romans 8`) -> Native Chapter Sheet
                    Button {
                        InterleafHaptics.tap()
                        store.chapterPickerBook = nil
                        store.openPanel = .chapter
                    } label: {
                        Text(BibleCanon.humanRefLabel(store.currentChapter))
                            .font(InterleafFonts.ui(14, weight: .semibold))
                            .foregroundStyle(store.openPanel == .chapter ? p.accent : p.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.78)
                            .padding(.horizontal, compact ? 3 : 6)
                            .frame(height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Go to passage (⌘G)")
                    .accessibilityLabel("Choose book and chapter, currently \(BibleCanon.humanRefLabel(store.currentChapter))")

                    // Next chapter button (`›`)
                    Button {
                        let moved = withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                            store.goToNextChapter()
                        }
                        if moved {
                            InterleafHaptics.soft()
                        }
                    } label: {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(nextRef == nil ? p.inkFaint.opacity(0.32) : p.inkSoft)
                            .frame(width: stepW, height: stepW)
                            .contentShape(Circle())
                            .clipShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(nextRef == nil)
                    .hoverEffect(.highlight)
                    .help(nextLabel.map { "Next chapter — \($0) (])" } ?? "Last chapter")
                    .accessibilityLabel(nextLabel.map { "Next chapter, \($0)" } ?? "No next chapter")

                    // Subtle hairline separator
                    Rectangle()
                        .fill(p.border)
                        .frame(width: 1, height: 18)
                        .padding(.horizontal, compact ? 1 : 2)
                        .allowsHitTesting(false)

                    // `Aa` Display Settings button -> Native Display Sheet
                    Button {
                        InterleafHaptics.tap()
                        store.openPanel = .display
                    } label: {
                        Text("Aa")
                            .font(InterleafFonts.serif(15.5, weight: .medium))
                            .foregroundStyle(store.openPanel == .display ? p.accent : p.inkSoft)
                            .frame(width: toolW, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Display settings (⌘,)")
                    .accessibilityLabel("Display and translation settings")

                    // Study Controls (Files, History, JSON, Skill)
                    Button {
                        InterleafHaptics.tap()
                        store.openPanel = .controls
                    } label: {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: "slider.horizontal.3")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(store.openPanel == .controls ? p.accent : p.inkSoft)
                                .frame(width: toolW, height: 44)
                            if store.diagnosticErrorCount > 0 {
                                Circle()
                                    .fill(p.guide)
                                    .frame(width: 6, height: 6)
                                    .offset(x: -5, y: 11)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Study controls (⌘J)")
                    .accessibilityLabel("Study controls, files, history, and JSON")

                    // Omnibox Search button
                    Button {
                        InterleafHaptics.medium()
                        store.openPanel = .omnibox
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: toolW, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .help("Search & query (⌘K)")
                    .accessibilityLabel("Search passages, notes, and Strong's")

                    // Duo split-view toggle (shown directly in pill when usable width >= 640pt: iPad, Mac, iPhone landscape)
                    if canShowPillDuoButton {
                        Button {
                            InterleafHaptics.medium()
                            store.openPanel = .none
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                store.toggleDuo(supportsSplit: canShowDuo)
                            }
                        } label: {
                            Image(systemName: "rectangle.split.2x1")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(isDuoActive ? p.accent : p.inkSoft)
                                .frame(width: toolW, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .contextMenu {
                            Button {
                                InterleafHaptics.select()
                                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                    store.setDuo(side: .trailing, supportsSplit: true)
                                }
                            } label: {
                                if isDuoActive && store.duoRawSide == .trailing {
                                    Label("Duo · Raw on Right", systemImage: "checkmark")
                                } else {
                                    Label("Duo · Raw on Right", systemImage: "sidebar.right")
                                }
                            }

                            Button {
                                InterleafHaptics.select()
                                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                    store.setDuo(side: .leading, supportsSplit: true)
                                }
                            } label: {
                                if isDuoActive && store.duoRawSide == .leading {
                                    Label("Duo · Raw on Left", systemImage: "checkmark")
                                } else {
                                    Label("Duo · Raw on Left", systemImage: "sidebar.left")
                                }
                            }

                            if isDuoActive && abs(store.duoSplitRatio - DuoLayoutSpec.defaultSplitRatio) > DuoLayoutSpec.centerSnapTolerance {
                                Divider()
                                Button {
                                    InterleafHaptics.soft()
                                    withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                        store.resetDuoSplitRatio()
                                    }
                                } label: {
                                    Label("Reset 50/50 Split", systemImage: "rectangle.split.2x1")
                                }
                            }

                            if isDuoActive {
                                Divider()
                                Button {
                                    InterleafHaptics.medium()
                                    store.viewMode = .reader
                                } label: {
                                    Label("Exit Duo", systemImage: "book")
                                }
                            }
                        }
                        .help(isDuoActive ? "Close Duo view (⌘\\)" : "Duo view — Reader + Raw .leaf (⌘\\)")
                        .accessibilityLabel(isDuoActive ? "Close Duo split view" : "Open Duo split view")
                    }
                }
                .padding(.horizontal, compact ? 4 : 5)
                .frame(height: 50)
                .glassEffect(.regular, in: .capsule)
                .glassEffectID("readerPill", in: glassNamespace)

                // Sibling Circular Native Liquid Glass FAB: Toggles Reader <-> Raw `.leaf`
                // Instant non-animated mode flip keeps the Liquid Glass pill & FAB completely steady (zero flash).
                let effectiveIsRaw = isDuoActive
                    ? true
                    : (store.viewMode == .duo ? store.duoCompactPane == .raw : store.viewMode == .raw)
                Button {
                    InterleafHaptics.medium()
                    store.openPanel = .none
                    if store.viewMode == .duo && !canShowDuo {
                        store.duoCompactPane = store.duoCompactPane == .raw ? .reader : .raw
                    } else {
                        store.viewMode = store.viewMode == .reader ? .raw : .reader
                    }
                } label: {
                    Image(systemName: effectiveIsRaw ? "book" : "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(effectiveIsRaw ? p.accent : p.inkSoft)
                        .frame(width: 50, height: 50)
                        .contentShape(Circle())
                        .animation(nil, value: store.viewMode)
                }
                .buttonStyle(LiquidGlassCircleButtonStyle())
                .glassEffectID("modeFab", in: glassNamespace)
                .hoverEffect(.lift)
                .contextMenu {
                    Button {
                        InterleafHaptics.medium()
                        store.openPanel = .none
                        store.viewMode = .reader
                    } label: {
                        if !isDuoActive && !effectiveIsRaw {
                            Label("Reader", systemImage: "checkmark")
                        } else {
                            Label("Reader", systemImage: "book")
                        }
                    }

                    Button {
                        InterleafHaptics.medium()
                        store.openPanel = .none
                        store.viewMode = .raw
                    } label: {
                        if !isDuoActive && effectiveIsRaw {
                            Label("Raw .leaf", systemImage: "checkmark")
                        } else {
                            Label("Raw .leaf", systemImage: "chevron.left.forwardslash.chevron.right")
                        }
                    }

                    Divider()

                    let isVertical = duoAxis == .vertical
                    Button {
                        InterleafHaptics.select()
                        store.openPanel = .none
                        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                            store.setDuo(side: .trailing, supportsSplit: canShowDuo)
                        }
                    } label: {
                        let labelText = isVertical ? "Duo · Raw on Bottom" : "Duo · Raw on Right"
                        let iconName = isVertical ? "rectangle.bottomhalf.inset.filled" : "sidebar.right"
                        if store.viewMode == .duo && store.duoRawSide == .trailing {
                            Label(labelText, systemImage: "checkmark")
                        } else {
                            Label(labelText, systemImage: iconName)
                        }
                    }

                    Button {
                        InterleafHaptics.select()
                        store.openPanel = .none
                        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                            store.setDuo(side: .leading, supportsSplit: canShowDuo)
                        }
                    } label: {
                        let labelText = isVertical ? "Duo · Raw on Top" : "Duo · Raw on Left"
                        let iconName = isVertical ? "rectangle.tophalf.inset.filled" : "sidebar.left"
                        if store.viewMode == .duo && store.duoRawSide == .leading {
                            Label(labelText, systemImage: "checkmark")
                        } else {
                            Label(labelText, systemImage: iconName)
                        }
                    }

                    if isDuoActive && abs(store.duoSplitRatio - DuoLayoutSpec.defaultSplitRatio) > DuoLayoutSpec.centerSnapTolerance {
                        Divider()
                        Button {
                            InterleafHaptics.soft()
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                store.resetDuoSplitRatio()
                            }
                        } label: {
                            Label(
                                "Reset 50/50 Split",
                                systemImage: isVertical ? "rectangle.split.1x2" : "rectangle.split.2x1"
                            )
                        }
                    }
                }
                .help(effectiveIsRaw ? "Switch to Reader (⌘E)" : "Switch to Raw .leaf (⌘E)")
                .accessibilityLabel(effectiveIsRaw ? "Switch to Reader view" : "Switch to Raw .leaf view")
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}

/// Native iOS 26 circular Liquid Glass button style that avoids gesture competition between
/// `.buttonStyle(.plain)` and an outer `.glassEffect(.regular.interactive())` wrapper,
/// guaranteeing reliable 1-tap activation while retaining crisp glass press feedback.
struct LiquidGlassCircleButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.93 : 1.0)
            .glassEffect(.regular, in: .circle)
            .contentShape(Circle())
            .animation(InterleafMotion.press, value: configuration.isPressed)
    }
}

// MARK: - Native Book & Chapter Navigation Sheet

struct ChapterPickerSheetView: View {
    @Environment(\.interleafDesktopSheet) private var isDesktopSheet
    @Bindable var store: ReaderStore

    private static let chapterColumns = 6
    private static let chapterCellHeight: CGFloat = 46
    private static let chapterRowSpacing: CGFloat = 8
    private static let sheetHeaderChromeHeight: CGFloat = 72
    private static let chapterVerticalPadding: CGFloat = 28 // 12pt top + 16pt bottom
    private static let chapterBottomBreath: CGFloat = 14
    private static let maxFittedDetentHeight: CGFloat = 600

    /// Returns an exact content-fitted sheet detent height for a book's chapter grid,
    /// or `nil` when the book is tall enough to warrant the full `.large` scrollable sheet
    /// (e.g., Isaiah 66ch, Psalms 150ch).
    static func fittedDetentHeight(forChapters chapters: Int) -> CGFloat? {
        let rows = max(1, (chapters + chapterColumns - 1) / chapterColumns)
        let gridHeight = CGFloat(rows) * chapterCellHeight
            + CGFloat(max(0, rows - 1)) * chapterRowSpacing
        let total = sheetHeaderChromeHeight + chapterVerticalPadding + gridHeight + chapterBottomBreath
        return total <= maxFittedDetentHeight ? total : nil
    }

    var body: some View {
        let p = store.palette
        let currentBookCode = String(store.currentChapter.split(separator: ".").first ?? "")
        let pickedBook = store.chapterPickerBook.flatMap { BibleCanon.bookByCode[$0] }

        NavigationStack {
            Group {
                if let pickedBook {
                    ScrollView {
                        let cols = Array(repeating: GridItem(.flexible(), spacing: Self.chapterRowSpacing), count: Self.chapterColumns)
                        LazyVGrid(columns: cols, spacing: Self.chapterRowSpacing) {
                            ForEach(1...pickedBook.chapters, id: \.self) { num in
                                let ref = "\(pickedBook.code).\(num)"
                                let isActive = store.currentChapter == ref
                                let isRead = !(store.readsByChapter[ref]?.isEmpty ?? true)
                                Button {
                                    InterleafHaptics.select()
                                    store.selectChapter(ref, recordHistory: true)
                                } label: {
                                    ZStack(alignment: .bottom) {
                                        Text("\(num)")
                                            .font(InterleafFonts.ui(15.5, weight: isActive ? .bold : .medium))
                                            .monospacedDigit()
                                            .foregroundStyle(isActive ? p.accent : p.ink)
                                            .frame(maxWidth: .infinity)
                                            .frame(height: Self.chapterCellHeight)
                                            .background(
                                                isActive ? p.accentSoft : p.cardBg,
                                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            )
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                                    .stroke(isActive ? p.accent.opacity(0.45) : p.cardBorder, lineWidth: 1)
                                            )
                                        if isRead {
                                            Circle()
                                                .fill(p.ok)
                                                .frame(width: 4.5, height: 4.5)
                                                .padding(.bottom, 5)
                                        }
                                    }
                                }
                                .buttonStyle(.plain)
                                .hoverEffect(.highlight)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 12)
                        .padding(.bottom, 16)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 20) {
                            bookGridGroup(title: "OLD TESTAMENT", books: BibleCanon.otBooks, currentBookCode: currentBookCode, palette: p)
                            bookGridGroup(title: "NEW TESTAMENT", books: BibleCanon.ntBooks, currentBookCode: currentBookCode, palette: p)
                        }
                        .padding(16)
                    }
                }
            }
            .background(p.sheetBg.ignoresSafeArea())
            .navigationTitle(pickedBook?.name ?? "Books")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if pickedBook != nil {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            InterleafHaptics.soft()
                            withAnimation(InterleafMotion.snap) {
                                store.chapterPickerBook = nil
                            }
                        } label: {
                            Image(systemName: "chevron.left")
                        }
                        .accessibilityLabel("All books")
                    }
                } else {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            InterleafHaptics.medium()
                            store.chapterPickerBook = nil
                            store.openPanel = .omnibox
                        } label: {
                            Image(systemName: "magnifyingglass")
                        }
                        .accessibilityLabel("Search passages and queries")
                    }
                }
                if isDesktopSheet {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            InterleafHaptics.soft()
                            store.chapterPickerBook = nil
                            store.openPanel = .none
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                        }
                        .accessibilityLabel("Close")
                    }
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
    }

    @ViewBuilder
    private func bookGridGroup(title: String, books: [BookMeta], currentBookCode: String, palette p: ThemePalette) -> some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 7), count: 3)
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(InterleafFonts.ui(11, weight: .semibold))
                .tracking(0.6)
                .foregroundStyle(p.inkFaint)
                .padding(.leading, 4)

            LazyVGrid(columns: cols, spacing: 7) {
                ForEach(books) { bk in
                    let isCurrent = bk.code == currentBookCode
                    let hasRead = store.readBooks.contains(bk.code)
                    Button {
                        InterleafHaptics.select()
                        if bk.chapters == 1 {
                            store.selectChapter("\(bk.code).1", recordHistory: true)
                        } else {
                            withAnimation(InterleafMotion.snap) {
                                store.chapterPickerBook = bk.code
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(bk.name)
                                .font(InterleafFonts.ui(13.5, weight: isCurrent ? .semibold : .medium))
                                .foregroundStyle(isCurrent ? p.accentInk : p.ink)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Spacer(minLength: 2)
                            if hasRead {
                                Circle()
                                    .fill(p.ok)
                                    .frame(width: 4.5, height: 4.5)
                            }
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 38)
                        .background(
                            isCurrent ? p.accentSoft : p.cardBg,
                            in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .stroke(isCurrent ? p.accent.opacity(0.4) : p.cardBorder, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                }
            }
        }
    }
}

// MARK: - Native Display Settings (`Aa`) Sheet

struct DisplaySettingsSheetView: View {
    @Environment(\.interleafDesktopSheet) private var isDesktopSheet
    @Bindable var store: ReaderStore
    @Binding var detent: PresentationDetent
    var canShowDuo: Bool = true
    var duoAxis: DuoSplitAxis = .horizontal
    @State private var authorDraft: String = ""
    @FocusState private var authorFocused: Bool

    var body: some View {
        let p = store.palette

        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    // Grouped reading typography & appearance card with Liquid Glass segmented controls
                    VStack(spacing: 0) {
                        nativeSettingRow("Translation", palette: p) {
                            LiquidGlassSegmentedControl(
                                selection: $store.translation,
                                palette: p,
                                height: 34,
                                options: [
                                    (.bsb, { Text("BSB") }),
                                    (.kjv, { Text("KJV") }),
                                ]
                            )
                            .frame(width: 176)
                        }
                        rowDivider(palette: p)

                        nativeSettingRow("Layout", palette: p) {
                            LiquidGlassSegmentedControl(
                                selection: $store.layout,
                                palette: p,
                                height: 34,
                                options: [
                                    (.paragraph, { Image(systemName: "text.alignleft") }),
                                    (.vbv, { Image(systemName: "list.bullet") }),
                                ]
                            )
                            .frame(width: 176)
                        }
                        rowDivider(palette: p)

                        nativeSettingRow("Notes", palette: p) {
                            LiquidGlassSegmentedControl(
                                selection: $store.marginNotes,
                                palette: p,
                                height: 34,
                                options: [
                                    (.markers, { Text("Compact") }),
                                    (.preview, { Text("Inline") }),
                                ]
                            )
                            .frame(width: 176)
                        }
                        rowDivider(palette: p)

                        nativeSettingRow("Typeface", palette: p) {
                            LiquidGlassSegmentedControl(
                                selection: $store.fontFamily,
                                palette: p,
                                height: 34,
                                options: [
                                    (.serif, { Text("Serif") }),
                                    (.sans, { Text("Sans") }),
                                ]
                            )
                            .frame(width: 176)
                        }
                        rowDivider(palette: p)

                        nativeSettingRow("Theme", palette: p) {
                            LiquidGlassSegmentedControl(
                                selection: $store.theme,
                                palette: p,
                                height: 34,
                                options: [
                                    (.paper, { Image(systemName: "sun.max") }),
                                    (.ink, { Image(systemName: "moon") }),
                                ]
                            )
                            .frame(width: 176)
                        }
                        rowDivider(palette: p)

                        nativeSettingRow("Duo", palette: p) {
                            let duoBinding = Binding<DuoDisplayOption>(
                                get: { store.duoDisplayOption },
                                set: { next in
                                    switch next {
                                    case .off:
                                        store.duoDisplayOption = .off
                                    case .rawLeft:
                                        store.setDuo(side: .leading, supportsSplit: canShowDuo)
                                    case .rawRight:
                                        store.setDuo(side: .trailing, supportsSplit: canShowDuo)
                                    }
                                }
                            )
                            LiquidGlassSegmentedControl(
                                selection: duoBinding,
                                palette: p,
                                height: 34,
                                options: [
                                    (.off, { DuoOptionGlyph(option: .off, axis: duoAxis) }),
                                    (.rawLeft, { DuoOptionGlyph(option: .rawLeft, axis: duoAxis) }),
                                    (.rawRight, { DuoOptionGlyph(option: .rawRight, axis: duoAxis) }),
                                ]
                            )
                            .frame(width: 176)
                        }

                        if store.currentChapter == "PSA.51" {
                            rowDivider(palette: p)
                            nativeSettingRow("Numbering", palette: p) {
                                LiquidGlassSegmentedControl(
                                    selection: $store.v11n,
                                    palette: p,
                                    height: 34,
                                    options: [
                                        (.eng, { Text("English") }),
                                        (.org, { Text("Hebrew +2") }),
                                    ]
                                )
                                .frame(width: 176)
                            }
                        }
                    }
                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(p.cardBorder, lineWidth: 1)
                    )

                    // Grouped Author & History card
                    VStack(spacing: 0) {
                        nativeSettingRow("Author", palette: p) {
                            TextField(
                                BibleCanon.formatActorDisplay(store.activeHumanActor),
                                text: $authorDraft
                            )
                            .font(InterleafFonts.ui(14))
                            .foregroundStyle(p.ink)
                            .multilineTextAlignment(.trailing)
                            .tint(p.accent)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.words)
                            .submitLabel(.done)
                            .focused($authorFocused)
                            .onSubmit {
                                store.commitAuthor(authorDraft)
                                authorFocused = false
                            }
                            .frame(maxWidth: 176)
                        }
                        rowDivider(palette: p)

                        Button {
                            InterleafHaptics.tap()
                            authorFocused = false
                            store.openControls(tab: .history)
                        } label: {
                            let historyCount = (store.coldBackupStatus?.connected == true && !store.coldBackupCommits.isEmpty)
                                ? store.coldBackupCommits.count
                                : store.commits.count
                            nativeSettingRow("History", palette: p) {
                                HStack(spacing: 6) {
                                    Text("\(historyCount)")
                                        .font(InterleafFonts.mono(13, weight: .medium))
                                        .monospacedDigit()
                                        .foregroundStyle(p.inkSoft)
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(p.inkFaint)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(p.cardBorder, lineWidth: 1)
                    )
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(p.sheetBg.ignoresSafeArea())
            .navigationTitle("Display")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if isDesktopSheet {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            InterleafHaptics.soft()
                            store.commitAuthor(authorDraft)
                            store.openPanel = .none
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                        }
                        .accessibilityLabel("Close")
                    }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        InterleafHaptics.soft()
                        store.commitAuthor(authorDraft)
                        authorFocused = false
                    }
                    .font(InterleafFonts.ui(14, weight: .semibold))
                    .foregroundStyle(p.accent)
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .onAppear {
            authorDraft = store.authorId
        }
        .onChange(of: authorFocused) { _, focused in
            if focused {
                withAnimation(InterleafMotion.snap) {
                    detent = .large
                }
            }
        }
    }

    @ViewBuilder
    private func nativeSettingRow<Content: View>(_ label: String, palette p: ThemePalette, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 12) {
            Text(label)
                .font(InterleafFonts.ui(15, weight: .regular))
                .foregroundStyle(p.ink)
            Spacer(minLength: 8)
            content()
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 48)
    }

    @ViewBuilder
    private func rowDivider(palette p: ThemePalette) -> some View {
        Rectangle()
            .fill(p.border.opacity(0.65))
            .frame(height: 0.5)
            .padding(.leading, 14)
    }
}

private struct DuoOptionGlyph: View {
    let option: DuoDisplayOption
    let axis: DuoSplitAxis

    var body: some View {
        switch option {
        case .off:
            Text("Off")
                .accessibilityLabel("Duo off")
        case .rawLeft:
            if axis == .vertical {
                VStack(spacing: 1) {
                    Image(systemName: "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 8.5, weight: .semibold))
                    Image(systemName: "book")
                        .font(.system(size: 9.5, weight: .medium))
                        .opacity(0.55)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Duo, Raw .leaf on top")
            } else {
                HStack(spacing: 3) {
                    Image(systemName: "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                    Image(systemName: "book")
                        .font(.system(size: 10.5, weight: .medium))
                        .opacity(0.55)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Duo, Raw .leaf on left")
            }
        case .rawRight:
            if axis == .vertical {
                VStack(spacing: 1) {
                    Image(systemName: "book")
                        .font(.system(size: 9.5, weight: .medium))
                        .opacity(0.55)
                    Image(systemName: "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 8.5, weight: .semibold))
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Duo, Raw .leaf on bottom")
            } else {
                HStack(spacing: 3) {
                    Image(systemName: "book")
                        .font(.system(size: 10.5, weight: .medium))
                        .opacity(0.55)
                    Image(systemName: "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Duo, Raw .leaf on right")
            }
        }
    }
}
