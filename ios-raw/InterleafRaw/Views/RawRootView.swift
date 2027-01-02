import SwiftUI

/// Root split-view container for Interleaf RAW on iOS — built for Simplicity and Apple iPhone Duo.
/// - Folded iPhone (`< 600pt`): single-pane Reader or Matte Sumi Ink RAW with instant 1-tap toggle.
/// - Unfolded iPhone Duo / iPad / Mac (`>= 600pt`): live 50/50 Folded Crease Spread with draggable 1px divider.
struct RawRootView: View {
    @Bindable var store: RawStore
    @State private var dragStartRatio: Double?

    private var palette: RawPalette { store.theme.palette }

    var body: some View {
        GeometryReader { geo in
            let stageSize = CGSize(width: geo.size.width, height: max(0, geo.size.height - 45))
            let layout = DuoSplitLayout.resolve(
                mode: store.viewMode,
                compactPane: store.compactPane,
                rawLeading: store.rawLeading,
                readerRatio: store.splitRatio,
                size: stageSize
            )

            VStack(spacing: 0) {
                topBar(layout: layout)
                Rectangle().fill(palette.border).frame(height: 1)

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

                    if layout.isSplitActive, let divX = layout.dividerX {
                        splitDivider(x: divX, height: stageSize.height, containerWidth: stageSize.width)
                    }
                }
                .frame(width: stageSize.width, height: stageSize.height, alignment: .topLeading)
                .clipped()
            }
            .background(palette.bg)
        }
        .preferredColorScheme(store.theme.colorScheme)
        .sheet(isPresented: $store.pickerPresented) {
            BookChapterPickerSheet(store: store, palette: palette)
        }
        .sheet(isPresented: $store.apiSheetPresented) {
            APIKeySheet(store: store, palette: palette)
        }
    }

    // MARK: - Whisper-Quiet Top Bar (Single 44pt Architectural Row)

    private func topBar(layout: DuoSplitLayout.Resolved) -> some View {
        HStack(spacing: 6) {
            // Left: Chapter navigation
            HStack(spacing: 2) {
                Button {
                    store.stepChapter(-1)
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 28, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Previous chapter")

                Button {
                    store.pickerPresented = true
                    RawHaptics.selection()
                } label: {
                    Text(RawFFI.humanRefLabel(store.currentChapter))
                        .font(RawFonts.ui(14, weight: .semibold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                        .padding(.horizontal, 6)
                        .frame(height: 30)
                }
                .buttonStyle(.plain)

                Button {
                    store.stepChapter(1)
                } label: {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 28, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Next chapter")
            }

            if let toast = store.statusToast {
                Text(toast)
                    .font(RawFonts.mono(11))
                    .foregroundStyle(palette.ok)
                    .lineLimit(1)
                    .transition(.opacity)
            }

            Spacer(minLength: 4)

            // Right: Adaptive controls for unfolded iPhone Duo (>= 600pt) vs folded iPhone (< 600pt)
            if layout.canSplit {
                wideControls(layout: layout)
            } else {
                compactControls(layout: layout)
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 44)
        .background(palette.bg)
    }

    private func wideControls(layout: DuoSplitLayout.Resolved) -> some View {
        HStack(spacing: 4) {
            modeButton("Reader", mode: .reader)
            modeButton("Split", mode: .split)
            modeButton("Raw", mode: .raw)

            if layout.isSplitActive {
                Button {
                    store.rawLeading.toggle()
                    RawHaptics.selection()
                } label: {
                    Image(systemName: "arrow.left.arrow.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Swap Reader and Raw sides")
            }

            Button {
                store.formatDocument()
            } label: {
                Text("Fmt")
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(palette.inkSoft)
                    .padding(.horizontal, 8)
                    .frame(height: 28)
            }
            .buttonStyle(.plain)

            Button {
                store.showAST.toggle()
                if store.showAST && store.viewMode == .raw { store.viewMode = .split }
                RawHaptics.selection()
            } label: {
                Text("AST")
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(store.showAST ? RawPalette.sumiText : palette.inkSoft)
                    .padding(.horizontal, 8)
                    .frame(height: 28)
                    .background(store.showAST ? RawPalette.sumiBg : Color.clear, in: RoundedRectangle(cornerRadius: 4))
            }
            .buttonStyle(.plain)

            apiKeyButton

            Button {
                store.theme = (store.theme == .paper) ? .ink : .paper
                RawHaptics.selection()
            } label: {
                Image(systemName: store.theme == .paper ? "moon" : "sun.max")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(palette.inkSoft)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(store.theme == .paper ? "Switch to Ink theme" : "Switch to Paper theme")
        }
    }

    private func compactControls(layout: DuoSplitLayout.Resolved) -> some View {
        HStack(spacing: 4) {
            Button {
                store.toggleCompactPane()
            } label: {
                Text(layout.showsRaw ? "Reader" : "Raw")
                    .font(RawFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(palette.onAccent)
                    .padding(.horizontal, 10)
                    .frame(height: 28)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: 4))
            }
            .buttonStyle(.plain)

            Button {
                store.formatDocument()
            } label: {
                Text("Fmt")
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(palette.inkSoft)
                    .padding(.horizontal, 7)
                    .frame(height: 28)
            }
            .buttonStyle(.plain)

            apiKeyButton

            Menu {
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
                        Task { await store.pullFromInterleaf(silent: false) }
                    } label: {
                        Label("Pull from Interleaf", systemImage: "arrow.down")
                    }
                    Button {
                        Task { await store.pushToInterleaf(allowShrink: false) }
                    } label: {
                        Label("Push to Interleaf", systemImage: "arrow.up")
                    }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(palette.inkSoft)
                    .frame(width: 28, height: 28)
            }
            .accessibilityLabel("More options")
        }
    }

    private func modeButton(_ title: String, mode: RawViewMode) -> some View {
        let active = store.viewMode == mode
        return Button {
            store.viewMode = mode
            RawHaptics.selection()
        } label: {
            Text(title)
                .font(RawFonts.ui(12, weight: .semibold))
                .foregroundStyle(active ? palette.onAccent : palette.inkSoft)
                .padding(.horizontal, 9)
                .frame(height: 28)
                .background(active ? palette.accent : Color.clear, in: RoundedRectangle(cornerRadius: 4))
        }
        .buttonStyle(.plain)
    }

    private var apiKeyButton: some View {
        Button {
            store.apiSheetPresented = true
            RawHaptics.selection()
        } label: {
            Image(systemName: syncIconName)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(syncIconColor)
                .frame(width: 28, height: 28)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Interleaf API sync")
    }

    private var syncIconName: String {
        switch store.syncStatus {
        case .local: return "key"
        case .syncing: return "arrow.triangle.2.circlepath"
        case .synced: return "checkmark.icloud"
        case .dirty: return "icloud.and.arrow.up"
        case .confirmShrink, .error: return "exclamationmark.icloud"
        }
    }

    private var syncIconColor: Color {
        switch store.syncStatus {
        case .local, .dirty: return palette.inkSoft
        case .syncing: return palette.guide
        case .synced: return palette.ok
        case .confirmShrink, .error: return palette.accentInk
        }
    }

    // MARK: - Draggable Folded Crease Divider (24pt Touch Strip Over 1px Hairline)

    private func splitDivider(x: CGFloat, height: CGFloat, containerWidth: CGFloat) -> some View {
        let hitW: CGFloat = 24
        return ZStack {
            Rectangle()
                .fill(dragStartRatio != nil ? palette.accent : palette.borderStrong)
                .frame(width: dragStartRatio != nil ? 2 : DuoSplitLayout.dividerWidth, height: height)
        }
        .frame(width: hitW, height: height)
        .contentShape(Rectangle())
        .offset(x: x - (hitW - DuoSplitLayout.dividerWidth) / 2, y: 0)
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
