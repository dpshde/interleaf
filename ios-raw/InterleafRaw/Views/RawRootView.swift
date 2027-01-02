import SwiftUI

/// Root container for Interleaf RAW on iOS — built to Apple's iOS 27.1 iPhone Duo HIG:
/// - Adaptive full-bleed Folded Crease Spread: Fold White (`#FDFCF9`) Reader beside warm paper
///   stone (`#F4F2EC`) RAW in Paper mode, or Matte Sumi Ink (`#1B1A18`) in Ink mode — extending
///   seamlessly under top/bottom/side safe areas with zero awkward margins or status-bar clash.
/// - Compact / iPhone Duo cover screen uses a native `TabView` (`Reader` / `Raw`) with
///   `.toolbarVerticalCompressionBehavior(.prefersTabBar)` so iOS 27.1 places the tab buttons
///   natively on the vertical side rail (and as a bottom Liquid Glass tab bar on standard iPhone).
/// - Regular / unfolded iPhone Duo inner screen uses `NavigationStack` + full-bleed Split View
///   aligned to physical `ReservedRegion(kind: .division)` fold boundaries.
struct RawRootView: View {
    @Bindable var store: RawStore
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var dragStartRatio: Double?

    private var palette: RawPalette { store.theme.palette }
    private var isRegularHorizontal: Bool { horizontalSizeClass == .regular }
    private var rawBackdrop: Color { palette.isDark ? RawPalette.sumiBg : palette.subtle }
    private var wideShowsRaw: Bool { store.viewMode != .reader }

    var body: some View {
        Group {
            if isRegularHorizontal {
                wideSplitShell
            } else {
                compactTabShell
            }
        }
        .overlay(alignment: .top) {
            if let toast = store.statusToast {
                Text(toast)
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(palette.ok)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.top, 6)
                    .transition(.opacity)
                    .allowsHitTesting(false)
            }
        }
        .preferredColorScheme(store.theme.colorScheme)
        .sheet(isPresented: $store.pickerPresented) {
            BookChapterPickerSheet(store: store, palette: palette)
        }
        .sheet(isPresented: $store.apiSheetPresented) {
            APIKeySheet(store: store, palette: palette)
        }
        .sheet(isPresented: $store.leavesSheetPresented) {
            LeavesSheet(store: store, palette: palette)
        }
        .sheet(isPresented: $store.githubSheetPresented) {
            GitHubHistorySheet(store: store, palette: palette)
        }
    }

    private var wideSplitShell: some View {
        NavigationStack {
            splitStage
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(.hidden, for: .navigationBar)
                .toolbar {
                    leadingChapterToolbar
                    if wideShowsRaw {
                        rawScopePrincipalToolbar
                    }
                    wideTrailingToolbar
                }
                .searchable(
                    text: $store.findQuery,
                    isPresented: $store.findOpen,
                    placement: .toolbar,
                    prompt: "Find in .leaf"
                )
                .onSubmit(of: .search) { store.stepFindMatch(1) }
                .duoVerticalToolbarSupport()
        }
    }

    private var compactTabShell: some View {
        TabView(selection: $store.compactPane) {
            Tab("Reader", systemImage: "book.closed", value: CompactPane.reader) {
                NavigationStack {
                    SimpleReaderView(store: store, palette: palette, isSplitActive: false)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(palette.bg.ignoresSafeArea())
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbarBackground(.hidden, for: .navigationBar)
                        .toolbar {
                            leadingChapterToolbar
                            compactReaderTrailingToolbar
                        }
                        .duoCompactTabVerticalToolbarSupport()
                }
            }

            Tab("Raw", systemImage: "chevron.left.forwardslash.chevron.right", value: CompactPane.raw) {
                NavigationStack {
                    RawEditorPaneView(store: store, palette: palette)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(rawBackdrop.ignoresSafeArea())
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbarBackground(.hidden, for: .navigationBar)
                        .toolbar {
                            leadingChapterToolbar
                            rawScopePrincipalToolbar
                            compactRawTrailingToolbar
                        }
                        .rawCompactSearchable(
                            text: $store.findQuery,
                            isPresented: $store.findOpen,
                            onSubmit: { store.stepFindMatch(1) }
                        )
                        .duoCompactTabVerticalToolbarSupport()
                }
            }
        }
        .tint(palette.accent)
    }

    // MARK: - Full-Bleed Edge-to-Edge Folded Crease Spread

    private var splitStage: some View {
        GeometryReader { proxy in
            let safeInsets = proxy.safeAreaInsets
            let division = resolvePhysicalDivision(from: proxy)
            let layout = DuoSplitLayout.resolve(
                mode: store.viewMode,
                compactPane: store.compactPane,
                rawLeading: store.rawLeading,
                readerRatio: store.splitRatio,
                size: proxy.size,
                isRegularHorizontal: isRegularHorizontal,
                division: division
            )

            ZStack(alignment: .topLeading) {
                // Full-bleed edge-to-edge background layer: extends Paper & Matte Sumi Ink seamlessly
                // under the top nav bar, bottom home indicator, and Duo right-edge vertical toolbar
                // so Light/Paper mode has zero awkward white border framing the dark RAW pane.
                fullBleedBackdrop(layout: layout, size: proxy.size, safeInsets: safeInsets)

                if layout.showsReader {
                    SimpleReaderView(
                        store: store,
                        palette: palette,
                        isSplitActive: layout.isSplitActive
                    )
                    .frame(width: layout.readerFrame.width, height: layout.readerFrame.height)
                    .offset(x: layout.readerFrame.minX, y: layout.readerFrame.minY)
                }

                if layout.showsRaw {
                    RawEditorPaneView(store: store, palette: palette)
                        .frame(width: layout.rawFrame.width, height: layout.rawFrame.height)
                        .offset(x: layout.rawFrame.minX, y: layout.rawFrame.minY)
                }

                if layout.isSplitActive, let seam = layout.dividerFrame {
                    splitDivider(
                        seam: seam,
                        height: proxy.size.height,
                        safeInsets: safeInsets,
                        containerWidth: proxy.size.width
                    )
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
        }
    }

    @ViewBuilder
    private func fullBleedBackdrop(
        layout: DuoSplitLayout.Resolved,
        size: CGSize,
        safeInsets: EdgeInsets
    ) -> some View {
        let totalH = size.height + safeInsets.top + safeInsets.bottom
        let rawBg: Color = palette.isDark ? RawPalette.sumiBg : palette.subtle
        if layout.isSplitActive, let seam = layout.dividerFrame {
            let leadingBg: Color = store.rawLeading ? rawBg : palette.bg
            let trailingBg: Color = store.rawLeading ? palette.bg : rawBg
            let leftTotalW = seam.minX + safeInsets.leading
            let rightTotalW = max(0, size.width - seam.maxX) + safeInsets.trailing

            ZStack(alignment: .topLeading) {
                leadingBg
                    .frame(width: leftTotalW, height: totalH)
                    .offset(x: -safeInsets.leading, y: -safeInsets.top)
                trailingBg
                    .frame(width: rightTotalW + seam.width, height: totalH)
                    .offset(x: seam.minX, y: -safeInsets.top)
            }
            .allowsHitTesting(false)
        } else {
            let fullBg: Color = layout.showsRaw ? rawBg : palette.bg
            fullBg
                .frame(
                    width: size.width + safeInsets.leading + safeInsets.trailing,
                    height: totalH
                )
                .offset(x: -safeInsets.leading, y: -safeInsets.top)
                .allowsHitTesting(false)
        }
    }

    private func resolvePhysicalDivision(from proxy: GeometryProxy) -> DuoSplitLayout.DivisionZone? {
        #if IOS27_DUO_SDK
        if #available(iOS 27.1, *) {
            let regions = proxy.reservedRegions(kind: .division, options: .includeInactive)
            if let primary = regions.first(where: { $0.isActive }) ?? regions.first {
                return DuoSplitLayout.DivisionZone(frame: primary.frame, isActive: primary.isActive)
            }
        }
        #endif
        _ = proxy
        return nil
    }

    // MARK: - Native SwiftUI Toolbar (Chapter Pill + Duo Vertical Side Rail)

    @ToolbarContentBuilder
    private var leadingChapterToolbar: some ToolbarContent {
        // Individual buttons inside `ToolbarItemGroup` let iOS 27.1 on iPhone Duo pivot `<` and `>`
        // into their own vertical capsule on the right-hand side rail while keeping the chapter
        // title pill clean at top-leading.
        ToolbarItemGroup(placement: .topBarLeading) {
            Button {
                store.stepChapter(-1)
            } label: {
                Image(systemName: "chevron.left")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("Previous chapter")

            Button {
                store.pickerPresented = true
                RawHaptics.selection()
            } label: {
                Text(RawFFI.humanRefLabel(store.currentChapter))
                    .font(RawFonts.ui(15, weight: .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
            }
            .accessibilityLabel("Choose book and chapter")

            Button {
                store.stepChapter(1)
            } label: {
                Image(systemName: "chevron.right")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("Next chapter")
        }
    }

    @ToolbarContentBuilder
    private var rawScopePrincipalToolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Picker("Scope", selection: $store.scriptScope) {
                ForEach(RawScriptScope.allCases, id: \.self) { scope in
                    Text(scope.label).tag(scope)
                }
            }
            .pickerStyle(.segmented)
            .fixedSize()
            .accessibilityLabel("RAW script scope")
        }
    }

    @ViewBuilder
    private var rawToolsMenuItems: some View {
        Picker("Scope", selection: $store.scriptScope) {
            ForEach(RawScriptScope.allCases, id: \.self) { scope in
                Text(scope.label).tag(scope)
            }
        }

        Button {
            store.findOpen = true
        } label: {
            Label("Find in .leaf", systemImage: "magnifyingglass")
        }

        if store.isActiveReadOnly {
            Button {
                store.duplicateActiveLeaf()
            } label: {
                Label("Duplicate Leaf to Edit", systemImage: "doc.on.doc")
            }
        } else {
            Button {
                store.formatDocument()
            } label: {
                Label("Format .leaf", systemImage: "text.alignleft")
            }

            Menu {
                ForEach(RawOrderMode.allCases, id: \.self) { mode in
                    Button {
                        store.applyOrder(mode)
                    } label: {
                        if store.orderMode == mode {
                            Label(mode.label, systemImage: "checkmark")
                        } else {
                            Text(mode.label)
                        }
                    }
                }
            } label: {
                Label("Order Blocks", systemImage: "arrow.up.arrow.down")
            }

            Button {
                store.stampTodayAtCaret()
            } label: {
                Label("Stamp Today", systemImage: "calendar.badge.plus")
            }
        }
    }

    @ViewBuilder
    private var leavesSubmenu: some View {
        Menu {
            ForEach(store.leaves) { entry in
                Button {
                    store.selectLeaf(entry.id)
                } label: {
                    let prefix = entry.isReadOnly ? " (Read-only)" : ""
                    if entry.id == store.activeLeafID {
                        Label("\(entry.name)\(prefix)", systemImage: "checkmark")
                    } else {
                        Text("\(entry.name)\(prefix)")
                    }
                }
            }
            Divider()
            Button {
                store.duplicateActiveLeaf()
            } label: {
                Label("Duplicate Current Leaf", systemImage: "plus.square.on.square")
            }
            Button {
                store.createLocalLeaf()
            } label: {
                Label("New Local Leaf", systemImage: "plus")
            }
            Button {
                store.leavesSheetPresented = true
            } label: {
                Label("Manage Leaves…", systemImage: "slider.horizontal.3")
            }
        } label: {
            Label("Leaves", systemImage: store.isActiveReadOnly ? "lock.fill" : "leaf")
        }
    }

    @ViewBuilder
    private var githubMenuSection: some View {
        if store.isGitHubEnabled {
            Section("GitHub") {
                Button {
                    store.githubSheetPresented = true
                } label: {
                    Label("Commits & Restore…", systemImage: "clock.arrow.circlepath")
                }
                if !store.remoteLeafIsReadOnly {
                    Button {
                        Task { await store.pushGitHubCommit() }
                    } label: {
                        Label("Push Commit", systemImage: "arrow.up.circle")
                    }
                }
            }
        }
    }

    @ToolbarContentBuilder
    private var wideTrailingToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Picker("View", selection: $store.viewMode) {
                    Label("Reader", systemImage: "book.closed").tag(RawViewMode.reader)
                    Label("Split", systemImage: "rectangle.split.2x1").tag(RawViewMode.split)
                    Label("Raw", systemImage: "chevron.left.forwardslash.chevron.right").tag(RawViewMode.raw)
                }
                if store.viewMode == .split {
                    Divider()
                    Button {
                        store.rawLeading.toggle()
                        RawHaptics.selection()
                    } label: {
                        Label("Swap Sides", systemImage: "arrow.left.arrow.right")
                    }
                }
            } label: {
                Image(systemName: wideModeIcon)
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("Layout mode")

            if store.isGitHubEnabled {
                Button {
                    store.githubSheetPresented = true
                    RawHaptics.selection()
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .foregroundStyle(palette.ink)
                }
                .accessibilityLabel("GitHub commits and push")
            }

            Button {
                store.apiSheetPresented = true
                RawHaptics.selection()
            } label: {
                Image(systemName: syncIconName)
                    .foregroundStyle(syncIconColor)
            }
            .accessibilityLabel("Interleaf API")

            Button {
                store.theme = (store.theme == .paper) ? .ink : .paper
                RawHaptics.selection()
            } label: {
                Image(systemName: store.theme == .paper ? "moon" : "sun.max")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel(store.theme == .paper ? "Ink theme" : "Paper theme")

            Menu {
                if wideShowsRaw {
                    Section("RAW") {
                        rawToolsMenuItems
                    }
                }
                githubMenuSection
                Section {
                    leavesSubmenu
                    Button {
                        store.showAST.toggle()
                        if store.showAST && store.viewMode == .raw { store.viewMode = .split }
                        RawHaptics.selection()
                    } label: {
                        Label(store.showAST ? "Show Reader" : "Inspect AST", systemImage: "curlybraces")
                    }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("More options")
        }
    }

    @ToolbarContentBuilder
    private var compactReaderTrailingToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                githubMenuSection
                Section {
                    leavesSubmenu
                    compactCommonMenuItems
                }
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("More options")
        }
    }

    @ToolbarContentBuilder
    private var compactRawTrailingToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
                store.findOpen.toggle()
            } label: {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(store.findOpen ? palette.accent : palette.ink)
            }
            .accessibilityLabel("Find in .leaf")

            Menu {
                Section("RAW") {
                    rawToolsMenuItems
                }
                githubMenuSection
                Section {
                    leavesSubmenu
                    compactCommonMenuItems
                }
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(palette.ink)
            }
            .accessibilityLabel("More options")
        }
    }

    @ViewBuilder
    private var compactCommonMenuItems: some View {
        Button {
            store.apiSheetPresented = true
        } label: {
            Label("Interleaf API", systemImage: syncIconName)
        }
        Button {
            store.showAST.toggle()
            if store.showAST { store.compactPane = .reader }
        } label: {
            Label(store.showAST ? "Show Reader" : "Inspect AST", systemImage: "curlybraces")
        }
        Button {
            store.theme = (store.theme == .paper) ? .ink : .paper
        } label: {
            Label(store.theme == .paper ? "Ink theme" : "Paper theme", systemImage: store.theme == .paper ? "moon" : "sun.max")
        }
    }

    private var wideModeIcon: String {
        switch store.viewMode {
        case .reader: return "book.closed"
        case .split: return "rectangle.split.2x1"
        case .raw: return "chevron.left.forwardslash.chevron.right"
        }
    }

    private var syncIconName: String {
        switch store.syncStatus {
        case .local: return "key"
        case .syncing: return "arrow.triangle.2.circlepath"
        case .synced: return "checkmark.icloud"
        case .readOnly: return "lock.icloud"
        case .dirty: return "icloud.and.arrow.up"
        case .confirmShrink, .error: return "exclamationmark.icloud"
        }
    }

    private var syncIconColor: Color {
        switch store.syncStatus {
        case .local, .dirty: return palette.inkSoft
        case .syncing, .readOnly: return palette.guide
        case .synced: return palette.ok
        case .confirmShrink, .error: return palette.accentInk
        }
    }

    // MARK: - Full-Bleed Draggable Folded Crease Divider

    private func splitDivider(
        seam: CGRect,
        height: CGFloat,
        safeInsets: EdgeInsets,
        containerWidth: CGFloat
    ) -> some View {
        let hitW: CGFloat = max(24, seam.width)
        let fullH = height + safeInsets.top + safeInsets.bottom
        return ZStack {
            Rectangle()
                .fill(dragStartRatio != nil ? palette.accent : palette.border)
                .frame(width: dragStartRatio != nil ? 2 : DuoSplitLayout.dividerWidth, height: fullH)
        }
        .frame(width: hitW, height: fullH)
        .contentShape(Rectangle())
        .offset(x: seam.midX - hitW / 2, y: -safeInsets.top)
        .gesture(
            DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .onChanged { value in
                    if dragStartRatio == nil {
                        dragStartRatio = store.splitRatio
                    }
                    let base = dragStartRatio ?? store.splitRatio
                    let usable = max(1, containerWidth - DuoSplitLayout.dividerWidth)
                    let baseLeftX = CGFloat(store.rawLeading ? (1.0 - base) : base) * usable
                    let nextRatio = DuoSplitLayout.ratio(
                        forDividerX: baseLeftX + value.translation.width,
                        rawLeading: store.rawLeading,
                        containerWidth: containerWidth,
                        snapToCenter: true
                    )
                    if store.splitRatio != DuoSplitLayout.defaultRatio && nextRatio == DuoSplitLayout.defaultRatio {
                        RawHaptics.light()
                    }
                    store.splitRatio = nextRatio
                }
                .onEnded { _ in
                    dragStartRatio = nil
                }
        )
        .onTapGesture(count: 2) {
            store.splitRatio = DuoSplitLayout.defaultRatio
            RawHaptics.light()
        }
    }
}

private extension View {
    @ViewBuilder
    func duoVerticalToolbarSupport() -> some View {
        #if IOS27_DUO_SDK
        if #available(iOS 27.1, *) {
            self.toolbarVerticalCompressionBehavior(.prefersToolbarItems)
        } else {
            self
        }
        #else
        self
        #endif
    }

    @ViewBuilder
    func duoCompactTabVerticalToolbarSupport() -> some View {
        #if IOS27_DUO_SDK
        if #available(iOS 27.1, *) {
            self.toolbarVerticalCompressionBehavior(.prefersTabBar)
        } else {
            self
        }
        #else
        self
        #endif
    }

    @ViewBuilder
    func rawCompactSearchable(
        text: Binding<String>,
        isPresented: Binding<Bool>,
        onSubmit: @escaping () -> Void
    ) -> some View {
        if isPresented.wrappedValue {
            self
                .searchable(
                    text: text,
                    isPresented: isPresented,
                    placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Find in .leaf"
                )
                .onSubmit(of: .search, onSubmit)
        } else {
            self
        }
    }
}
