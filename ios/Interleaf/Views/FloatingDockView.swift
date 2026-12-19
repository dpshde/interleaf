import SwiftUI

/// Layer 0 — Whisper-quiet iOS 26 Liquid Glass floating bottom pill + sibling Reader/Raw FAB.
/// Book/Chapter picker and Display (`Aa`) settings open as native iOS bottom sheets from `RootReaderView`.
struct FloatingDockView: View {
    @Bindable var store: ReaderStore
    @Namespace private var glassNamespace

    var body: some View {
        let p = store.palette

        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                // Sibling Circular Native Liquid Glass Back FAB when a jump nav stack is active
                // Single tap steps back; long-press shows the full trail back to origin.
                if store.viewMode == .reader && store.canNavigateBack {
                    Button {
                        InterleafHaptics.soft()
                        withAnimation(.spring(duration: 0.28, bounce: 0.12)) {
                            store.navigateBack()
                        }
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(p.accentInk)
                            .frame(width: 50, height: 50)
                            .contentShape(Circle())
                    }
                    .buttonStyle(LiquidGlassCircleButtonStyle())
                    .glassEffectID("navBackFab", in: glassNamespace)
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
                HStack(spacing: 2) {
                    // Vermilion Interleaf brand mark -> Spaces switcher, library & account menu
                    Menu {
                        Section("Spaces") {
                            Button {
                                InterleafHaptics.select()
                                store.viewLeafSolo(id: ReaderStore.primaryLeafID)
                            } label: {
                                if store.isPrimarySolo {
                                    Label("My notes", systemImage: "checkmark")
                                } else {
                                    Text("My notes")
                                }
                            }

                            ForEach(store.layers) { layer in
                                Button {
                                    InterleafHaptics.select()
                                    store.viewLeafSolo(id: layer.id)
                                } label: {
                                    if layer.enabled {
                                        Label(layer.name, systemImage: "checkmark")
                                    } else {
                                        Text(layer.name)
                                    }
                                }
                            }

                            if !store.layers.isEmpty {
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
                                    ForEach(store.layers) { layer in
                                        Button {
                                            store.toggleLayer(layer.id)
                                        } label: {
                                            if layer.enabled {
                                                Label(layer.name, systemImage: "checkmark")
                                            } else {
                                                Text(layer.name)
                                            }
                                        }
                                    }
                                } label: {
                                    Label("Overlay spaces…", systemImage: "square.stack")
                                }

                                Menu {
                                    ForEach(store.layers) { layer in
                                        Button(role: .destructive) {
                                            store.removeLayer(layer.id)
                                        } label: {
                                            Label("Remove \(layer.name)", systemImage: "trash")
                                        }
                                    }
                                } label: {
                                    Label("Remove space…", systemImage: "minus.circle")
                                }
                            }

                            Button {
                                InterleafHaptics.tap()
                                store.openPanel = .library
                            } label: {
                                Label("Open .leaf library…", systemImage: "books.vertical")
                            }
                        }

                        if let grant = store.accountGrant {
                            Section("route.bible · \(grant.userName)") {
                                Button {
                                    store.syncNowWithRouteBible()
                                } label: {
                                    Label("Sync now (\(store.accountSyncStatus.label))", systemImage: "arrow.triangle.2.circlepath")
                                }
                                Button(role: .destructive) {
                                    store.signOutOfRouteBible()
                                } label: {
                                    Label("Sign out of route.bible", systemImage: "rectangle.portrait.and.arrow.right")
                                }
                            }
                        } else {
                            Section {
                                Button {
                                    store.signInWithRouteBible()
                                } label: {
                                    Label("Sign in with route.bible", systemImage: "person.crop.circle.badge.plus")
                                }
                                Button {
                                    store.startBlankStudy()
                                } label: {
                                    Label("New blank .leaf study", systemImage: "doc.badge.plus")
                                }
                            }
                        }

                        Section {
                            Button {
                                InterleafHaptics.tap()
                                store.openPanel = .docs
                            } label: {
                                Label("Docs & Syntax Guide", systemImage: "book.closed")
                            }
                        }
                    } label: {
                        ZStack {
                            if !store.isPrimarySolo {
                                Circle()
                                    .fill(p.accentSoft)
                                    .frame(width: 34, height: 34)
                            }
                            InterleafBrandMark(size: 22)
                        }
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel(store.isPrimarySolo ? "Interleaf spaces and study menu" : "Interleaf spaces menu, external space active")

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
                            .minimumScaleFactor(0.84)
                            .padding(.horizontal, 10)
                            .frame(height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Choose book and chapter, currently \(BibleCanon.humanRefLabel(store.currentChapter))")

                    // Subtle hairline separator
                    Rectangle()
                        .fill(p.border)
                        .frame(width: 1, height: 18)
                        .padding(.horizontal, 2)
                        .allowsHitTesting(false)

                    // `Aa` Display Settings button -> Native Display Sheet
                    Button {
                        InterleafHaptics.tap()
                        store.openPanel = .display
                    } label: {
                        Text("Aa")
                            .font(InterleafFonts.serif(15.5, weight: .medium))
                            .foregroundStyle(store.openPanel == .display ? p.accent : p.inkSoft)
                            .frame(width: 40, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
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
                                .frame(width: 40, height: 44)
                            if store.diagnosticErrorCount > 0 {
                                Circle()
                                    .fill(p.guide)
                                    .frame(width: 6, height: 6)
                                    .offset(x: -7, y: 11)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Study controls, files, history, and JSON")

                    // Omnibox Search button
                    Button {
                        InterleafHaptics.medium()
                        store.openPanel = .omnibox
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 40, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Search passages, notes, and Strong's")
                }
                .padding(.horizontal, 6)
                .frame(height: 50)
                .glassEffect(.regular, in: .capsule)
                .glassEffectID("readerPill", in: glassNamespace)

                // Sibling Circular Native Liquid Glass FAB: Toggles Reader <-> Raw `.leaf`
                Button {
                    InterleafHaptics.medium()
                    withAnimation(.spring(duration: 0.32, bounce: 0.14)) {
                        store.openPanel = .none
                        store.viewMode = store.viewMode == .raw ? .reader : .raw
                    }
                } label: {
                    Image(systemName: store.viewMode == .raw ? "book" : "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(store.viewMode == .raw ? p.accent : p.inkSoft)
                        .frame(width: 50, height: 50)
                        .contentShape(Circle())
                }
                .buttonStyle(LiquidGlassCircleButtonStyle())
                .glassEffectID("modeFab", in: glassNamespace)
                .accessibilityLabel(store.viewMode == .raw ? "Switch to Reader view" : "Switch to Raw .leaf view")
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
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

// MARK: - Native Book & Chapter Navigation Sheet

struct ChapterPickerSheetView: View {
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
                            withAnimation(.easeOut(duration: 0.16)) {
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
                    let hasRead = (1...bk.chapters).contains { !(store.readsByChapter["\(bk.code).\($0)"]?.isEmpty ?? true) }
                    Button {
                        InterleafHaptics.select()
                        if bk.chapters == 1 {
                            store.selectChapter("\(bk.code).1", recordHistory: true)
                        } else {
                            withAnimation(.easeOut(duration: 0.16)) {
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
                }
            }
        }
    }
}

// MARK: - Native Display Settings (`Aa`) Sheet

struct DisplaySettingsSheetView: View {
    @Bindable var store: ReaderStore
    @Binding var detent: PresentationDetent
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
                            .font(InterleafFonts.mono(13.5))
                            .foregroundStyle(p.ink)
                            .multilineTextAlignment(.trailing)
                            .tint(p.accent)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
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
                withAnimation(.easeOut(duration: 0.2)) {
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
