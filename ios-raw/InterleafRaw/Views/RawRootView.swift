import SwiftUI

/// Root container for Interleaf RAW on iOS — built to Apple's iOS 27.1 iPhone Duo HIG:
/// - Native `NavigationStack` + `.toolbar` so system chrome automatically pivots into the
///   iPhone Duo vertical edge toolbar without colliding with asymmetric safe areas.
/// - Drives compact vs. split transitions from `@Environment(\.horizontalSizeClass)` + live
///   container geometry (zero `UIScreen.main`, zero `userInterfaceIdiom`, zero orientation hacks).
/// - On iOS 27.1 SDK (`-DIOS27_DUO_SDK`), aligns the Reader/RAW crease directly to physical
///   `ReservedRegion(kind: .division)` fold boundaries so no text or controls cross the hinge.
struct RawRootView: View {
    @Bindable var store: RawStore
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var dragStartRatio: Double?
    @State private var stageCanSplit: Bool = false

    private var palette: RawPalette { store.theme.palette }
    private var isRegularHorizontal: Bool { horizontalSizeClass == .regular }
    private var showWideToolbar: Bool { isRegularHorizontal || stageCanSplit }

    var body: some View {
        NavigationStack {
            splitStage
                .background(palette.bg.ignoresSafeArea())
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(palette.bg, for: .navigationBar)
                .toolbarBackground(.visible, for: .navigationBar)
                .toolbar {
                    leadingChapterToolbar
                    trailingControlsToolbar
                }
                .duoVerticalToolbarSupport()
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
    }

    // MARK: - Native Adaptive Stage (Respects Asymmetric Safe Areas & Physical Fold Division)

    private var splitStage: some View {
        GeometryReader { proxy in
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
                if layout.showsReader {
                    SimpleReaderView(store: store, palette: palette)
                        .frame(width: layout.readerFrame.width, height: layout.readerFrame.height)
                        .offset(x: layout.readerFrame.minX, y: layout.readerFrame.minY)
                }

                if layout.showsRaw {
                    RawEditorPaneView(store: store)
                        .frame(width: layout.rawFrame.width, height: layout.rawFrame.height)
                        .offset(x: layout.rawFrame.minX, y: layout.rawFrame.minY)
                }

                if layout.isSplitActive, let seam = layout.dividerFrame {
                    splitDivider(seam: seam, height: proxy.size.height, containerWidth: proxy.size.width)
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
            .clipped()
            .onAppear {
                if stageCanSplit != layout.canSplit { stageCanSplit = layout.canSplit }
            }
            .onChange(of: layout.canSplit) { _, next in
                if stageCanSplit != next { stageCanSplit = next }
            }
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

    // MARK: - Native SwiftUI Toolbar (Auto-Pivots Vertically on iPhone Duo iOS 27.1+)

    @ToolbarContentBuilder
    private var leadingChapterToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarLeading) {
            Button {
                store.stepChapter(-1)
            } label: {
                Image(systemName: "chevron.left")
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
            }
            .accessibilityLabel("Next chapter")
        }
    }

    @ToolbarContentBuilder
    private var trailingControlsToolbar: some ToolbarContent {
        if showWideToolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    store.leavesSheetPresented = true
                    RawHaptics.selection()
                } label: {
                    Image(systemName: store.isActiveReadOnly ? "lock.doc" : "doc.on.doc")
                        .foregroundStyle(store.isActiveReadOnly ? palette.guide : palette.inkSoft)
                }
                .accessibilityLabel("Switch or duplicate leaves")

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
                }
                .accessibilityLabel("Layout mode")

                Button {
                    store.showAST.toggle()
                    if store.showAST && store.viewMode == .raw { store.viewMode = .split }
                    RawHaptics.selection()
                } label: {
                    Image(systemName: "curlybraces")
                        .foregroundStyle(store.showAST ? palette.accent : palette.inkSoft)
                }
                .accessibilityLabel(store.showAST ? "Show Reader" : "Inspect AST")

                Button {
                    store.apiSheetPresented = true
                    RawHaptics.selection()
                } label: {
                    Image(systemName: syncIconName)
                        .foregroundStyle(syncIconColor)
                }
                .accessibilityLabel("Interleaf API sync")

                Button {
                    store.theme = (store.theme == .paper) ? .ink : .paper
                    RawHaptics.selection()
                } label: {
                    Image(systemName: store.theme == .paper ? "moon" : "sun.max")
                }
                .accessibilityLabel(store.theme == .paper ? "Ink theme" : "Paper theme")
            }
        } else {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    store.toggleCompactPane()
                } label: {
                    Text(store.compactPane == .raw ? "Reader" : "Raw")
                        .font(RawFonts.ui(13, weight: .semibold))
                        .foregroundStyle(palette.accent)
                }
                .accessibilityLabel(store.compactPane == .raw ? "Switch to Reader" : "Switch to Raw editor")

                Button {
                    store.leavesSheetPresented = true
                    RawHaptics.selection()
                } label: {
                    Image(systemName: store.isActiveReadOnly ? "lock.doc" : "doc.on.doc")
                        .foregroundStyle(store.isActiveReadOnly ? palette.guide : palette.inkSoft)
                }
                .accessibilityLabel("Switch or duplicate leaves")

                Menu {
                    Button {
                        store.leavesSheetPresented = true
                    } label: {
                        Label("Leaves", systemImage: store.isActiveReadOnly ? "lock.doc" : "doc.on.doc")
                    }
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
                    if store.hasAPIKey {
                        Divider()
                        Button {
                            Task { await store.pullFromInterleaf(silent: false, activateRemote: true) }
                        } label: {
                            Label("Pull from Interleaf", systemImage: "arrow.down")
                        }
                        if !store.isActiveReadOnly {
                            Button {
                                Task { await store.pushToInterleaf(allowShrink: false) }
                            } label: {
                                Label("Push to Interleaf", systemImage: "arrow.up")
                            }
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("More options")
            }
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

    // MARK: - Draggable Folded Crease Divider (24pt Touch Strip Over 1px Hairline / Physical Fold)

    private func splitDivider(seam: CGRect, height: CGFloat, containerWidth: CGFloat) -> some View {
        let hitW: CGFloat = max(24, seam.width)
        return ZStack {
            if seam.width > DuoSplitLayout.dividerWidth {
                Rectangle()
                    .fill(palette.bg)
                    .frame(width: seam.width, height: height)
            }
            Rectangle()
                .fill(dragStartRatio != nil ? palette.accent : palette.borderStrong)
                .frame(width: dragStartRatio != nil ? 2 : DuoSplitLayout.dividerWidth, height: height)
        }
        .frame(width: hitW, height: height)
        .contentShape(Rectangle())
        .offset(x: seam.midX - hitW / 2, y: 0)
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
}
