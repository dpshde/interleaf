import SwiftUI

/// Unified native iOS sheet for switching, searching, and managing `.leaf` Spaces
/// alongside Interleaf's Open `.leaf` Library hosted pre-compressed on Cloudflare R2.
///
/// Replaces both the flat nib dropdown and the separate Library sheet with one
/// bounded, searchable, auto-grouped surface that scales from 0 to 100+ spaces.
struct SpacesSheetView: View {
    @Bindable var store: ReaderStore
    @Binding var detent: PresentationDetent
    let onRequestImportFile: () -> Void

    private struct LeafExportPayload: Identifiable {
        let id = UUID()
        let url: URL
    }

    @State private var catalog: LeafLibraryCatalog?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var selectedCategory: LeafLibraryCategory = .all
    @State private var searchQuery = ""
    @State private var selectedBookByPack: [String: String] = [:]
    @State private var downloadingPackId: String?
    @State private var expandedGroups: Set<SpaceCategoryId> = []
    @State private var exportPayload: LeafExportPayload?
    @State private var isCreatingSpace = false
    @State private var newSpaceName = ""
    @State private var isFollowingURL = false
    @State private var followURLDraft = ""
    @State private var isSubmittingFollow = false
    @State private var followErrorMessage: String?
    @State private var pendingDeleteSpace: ReaderStore.SpaceDeletionSummary?
    @State private var renamingSpaceId: String?
    @State private var renameSpaceTitle = ""
    @State private var renameSpaceFilename = ""
    @State private var renameFilenameTouched = false
    @FocusState private var newSpaceFocused: Bool
    @FocusState private var followURLFocused: Bool

    private var currentBookCode: String {
        store.currentChapter.split(separator: ".").first.map { String($0).uppercased() } ?? "ROM"
    }

    private var trimmedQuery: String {
        searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private func matchingLibraryPacks(category: LeafLibraryCategory) -> [LeafLibraryPack] {
        guard let catalog else { return [] }
        let q = trimmedQuery
        let filtered = catalog.packs.filter { pack in
            if category != .all && pack.category != category.rawValue {
                return false
            }
            if q.isEmpty { return true }
            return pack.shortTitle.lowercased().contains(q)
                || pack.title.lowercased().contains(q)
                || pack.author.lowercased().contains(q)
                || pack.description.lowercased().contains(q)
                || pack.by.lowercased().contains(q)
        }
        return LeafLibraryClient.sortPacks(filtered, starredIds: store.starredLibraryPacks)
    }

    var body: some View {
        let p = store.palette

        NavigationStack {
            VStack(spacing: 0) {
                LiquidGlassSegmentedControl(
                    selection: $store.spacesTab,
                    palette: p,
                    height: 36,
                    onSheetSurface: true,
                    options: [
                        (.spaces, { Text("Spaces") }),
                        (.library, { Text("Library") }),
                    ]
                )
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 10)

                if let errorMessage {
                    HStack(spacing: 8) {
                        Image(systemName: "info.circle")
                            .font(.system(size: 13))
                            .foregroundStyle(p.accentInk)
                        Text(errorMessage)
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.inkSoft)
                        Spacer(minLength: 0)
                        Button("Retry") {
                            InterleafHaptics.tap()
                            Task { await loadCatalog(force: true) }
                        }
                        .font(InterleafFonts.ui(12.5, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 9)
                    .background(p.subtle)
                    Divider().overlay(p.border)
                }

                switch store.spacesTab {
                case .spaces:
                    spacesTabContent(palette: p)
                case .library:
                    libraryTabContent(palette: p)
                }
            }
            .background(p.sheetBg.ignoresSafeArea())
            .navigationTitle("Spaces")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(
                text: $searchQuery,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Search spaces & open library"
            )
            .toolbar {
                ToolbarItemGroup(placement: .topBarLeading) {
                    Button {
                        InterleafHaptics.tap()
                        beginCreateSpace()
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(isCreatingSpace ? p.accentInk : p.ink)
                    }
                    .accessibilityLabel("Create new .leaf space")

                    Button {
                        InterleafHaptics.tap()
                        beginFollowURL()
                    } label: {
                        Image(systemName: "link")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(isFollowingURL ? p.accentInk : p.inkSoft)
                    }
                    .accessibilityLabel("Follow live .leaf URL")

                    Button {
                        InterleafHaptics.tap()
                        onRequestImportFile()
                    } label: {
                        Image(systemName: "square.and.arrow.down")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Import .leaf file")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        InterleafHaptics.tap()
                        store.openPanel = .none
                    }
                    .font(InterleafFonts.ui(14, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                }
                ToolbarItemGroup(placement: .keyboard) {
                    if newSpaceFocused {
                        Button("Cancel") {
                            InterleafHaptics.soft()
                            cancelCreateSpace()
                        }
                        .font(InterleafFonts.ui(14))
                        .foregroundStyle(p.inkSoft)
                        Spacer()
                        Button("Create") {
                            commitCreateSpace()
                        }
                        .font(InterleafFonts.ui(14, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                    } else if followURLFocused {
                        Button("Cancel") {
                            InterleafHaptics.soft()
                            cancelFollowURL()
                        }
                        .font(InterleafFonts.ui(14))
                        .foregroundStyle(p.inkSoft)
                        Spacer()
                        Button("Follow") {
                            commitFollowURL()
                        }
                        .font(InterleafFonts.ui(14, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                    }
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .onAppear {
            catalog = LeafLibraryClient.shared.cachedCatalogSnapshot
            if store.pendingCreateSpace {
                store.pendingCreateSpace = false
                beginCreateSpace()
            } else if store.spacesTab == .library {
                detent = .large
            }
        }
        .onChange(of: store.pendingCreateSpace) { _, pending in
            if pending {
                store.pendingCreateSpace = false
                beginCreateSpace()
            }
        }
        .onChange(of: store.spacesTab) { _, tab in
            if tab == .library {
                isCreatingSpace = false
                newSpaceFocused = false
                withAnimation(InterleafMotion.snap) {
                    detent = .large
                }
            }
        }
        .onChange(of: searchQuery) { _, query in
            if !query.isEmpty && detent != .large {
                withAnimation(InterleafMotion.snap) {
                    detent = .large
                }
            }
        }
        .task {
            await loadCatalog(force: false)
        }
        .sheet(item: $exportPayload) { payload in
            ActivityShareSheet(items: [payload.url]) {
                try? FileManager.default.removeItem(at: payload.url)
                exportPayload = nil
            }
            .presentationDetents([.medium, .large])
        }
        .alert(
            pendingDeleteSpace.map { "Delete “\($0.title)”?" } ?? "Delete space?",
            isPresented: Binding(
                get: { pendingDeleteSpace != nil },
                set: { if !$0 { pendingDeleteSpace = nil } }
            ),
            presenting: pendingDeleteSpace
        ) { summary in
            Button("Delete Permanently", role: .destructive) {
                store.removeLayer(summary.layerId)
                pendingDeleteSpace = nil
            }
            Button("Cancel", role: .cancel) {
                pendingDeleteSpace = nil
            }
        } message: { summary in
            Text(summary.message)
        }
        .alert(
            "Rename Space",
            isPresented: Binding(
                get: { renamingSpaceId != nil },
                set: { if !$0 { cancelRenameSpace() } }
            )
        ) {
            TextField(
                "Space name",
                text: Binding(
                    get: { renameSpaceTitle },
                    set: { next in
                        renameSpaceTitle = next
                        if !renameFilenameTouched, let targetId = renamingSpaceId {
                            let clean = next.trimmingCharacters(in: .whitespacesAndNewlines)
                            let otherNames = store.layers.filter { $0.id != targetId }.map(\.name)
                            if !clean.isEmpty {
                                renameSpaceFilename = SpaceGrouping.uniqueSpaceFilename(
                                    rawName: clean,
                                    existingNames: otherNames
                                )
                            }
                        }
                    }
                )
            )
            TextField(
                "filename.leaf",
                text: Binding(
                    get: { renameSpaceFilename },
                    set: { next in
                        renameSpaceFilename = next
                        renameFilenameTouched = true
                    }
                )
            )
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            Button("Save") {
                commitRenameSpace()
            }
            Button("Cancel", role: .cancel) {
                cancelRenameSpace()
            }
        } message: {
            Text("Updates the space title and its .leaf filename.")
        }
    }

    // MARK: - Spaces Tab (Pinned My Notes + Auto-Grouped Works + Cross-Search)

    @ViewBuilder
    private func spacesTabContent(palette p: ThemePalette) -> some View {
        let q = trimmedQuery
        let showMyNotes = q.isEmpty || "my notes personal study.leaf".contains(q)
        let groups = SpaceGrouping.group(
            layers: store.layers,
            catalog: catalog,
            query: searchQuery,
            expandedGroups: expandedGroups
        )
        let crossSearchPacks = q.isEmpty ? [] : matchingLibraryPacks(category: .all)

        List {
            if isFollowingURL {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            TextField("https://…/study.leaf", text: $followURLDraft)
                                .font(InterleafFonts.mono(13.5))
                                .foregroundStyle(p.ink)
                                .tint(p.accent)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .submitLabel(.go)
                                .focused($followURLFocused)
                                .onSubmit {
                                    commitFollowURL()
                                }

                            Button {
                                commitFollowURL()
                            } label: {
                                Text(isSubmittingFollow ? "…" : "Follow")
                                    .font(InterleafFonts.ui(13, weight: .semibold))
                                    .foregroundStyle(p.bg)
                                    .padding(.horizontal, 12)
                                    .frame(height: 30)
                                    .background(p.accent, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                            .disabled(isSubmittingFollow)

                            Button {
                                InterleafHaptics.soft()
                                cancelFollowURL()
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                                    .frame(width: 28, height: 28)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Cancel follow URL")
                        }
                        if let followErrorMessage {
                            Text(followErrorMessage)
                                .font(InterleafFonts.ui(12))
                                .foregroundStyle(p.accentInk)
                        }
                    }
                    .padding(.vertical, 2)
                    .listRowBackground(p.cardBg)
                } header: {
                    Text("FOLLOW LIVE SPACE")
                        .font(InterleafFonts.ui(11, weight: .semibold))
                        .tracking(0.6)
                        .foregroundStyle(p.inkFaint)
                }
            }

            if isCreatingSpace {
                Section {
                    HStack(spacing: 8) {
                        TextField("Space name (e.g. Sermon Prep)", text: $newSpaceName)
                            .font(InterleafFonts.ui(15))
                            .foregroundStyle(p.ink)
                            .tint(p.accent)
                            .submitLabel(.done)
                            .focused($newSpaceFocused)
                            .onSubmit {
                                commitCreateSpace()
                            }

                        Button {
                            commitCreateSpace()
                        } label: {
                            Text("Create")
                                .font(InterleafFonts.ui(13, weight: .semibold))
                                .foregroundStyle(p.bg)
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                                .background(p.accent, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.plain)

                        Button {
                            InterleafHaptics.soft()
                            cancelCreateSpace()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 28, height: 28)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Cancel new space")
                    }
                    .padding(.vertical, 2)
                    .listRowBackground(p.cardBg)
                } header: {
                    Text("NEW .LEAF SPACE")
                        .font(InterleafFonts.ui(11, weight: .semibold))
                        .tracking(0.6)
                        .foregroundStyle(p.inkFaint)
                }
            }

            if showMyNotes {
                Section {
                    HStack(spacing: 10) {
                        Button {
                            store.togglePrimaryOverlay()
                        } label: {
                            HStack(spacing: 8) {
                                Text("My notes")
                                    .font(InterleafFonts.ui(15, weight: store.isPrimaryEffectivelyEnabled ? .semibold : .medium))
                                    .foregroundStyle(store.isPrimaryEffectivelyEnabled ? p.accentInk : p.ink)

                                Spacer(minLength: 6)

                                Text("study.leaf")
                                    .font(InterleafFonts.mono(11))
                                    .foregroundStyle(store.isPrimaryEffectivelyEnabled ? p.accentInk.opacity(0.8) : p.inkFaint)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isPrimarySolo)

                        Button {
                            InterleafHaptics.tap()
                            exportPrimaryLeaf()
                        } label: {
                            Image(systemName: "square.and.arrow.up")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 30, height: 30)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .help("Download or share study.leaf")
                        .accessibilityLabel("Download or share study.leaf")

                        Toggle(
                            "",
                            isOn: Binding(
                                get: { store.isPrimaryEffectivelyEnabled },
                                set: { _ in
                                    store.togglePrimaryOverlay()
                                }
                            )
                        )
                        .labelsHidden()
                        .tint(p.accent)
                        .disabled(store.isPrimarySolo)
                        .accessibilityLabel(store.isPrimaryEffectivelyEnabled ? "Hide My notes" : "Show My notes")
                    }
                    .listRowBackground(store.isPrimaryEffectivelyEnabled ? p.accentSoft : p.cardBg)
                    .contextMenu {
                        Button {
                            InterleafHaptics.select()
                            store.viewLeafSolo(id: ReaderStore.primaryLeafID)
                            store.openPanel = .none
                        } label: {
                            Label("Focus My notes solo", systemImage: "eye")
                        }
                        Button {
                            InterleafHaptics.tap()
                            exportPrimaryLeaf()
                        } label: {
                            Label("Download .leaf", systemImage: "square.and.arrow.up")
                        }
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button {
                            InterleafHaptics.tap()
                            exportPrimaryLeaf()
                        } label: {
                            Label("Download", systemImage: "square.and.arrow.up")
                        }
                        .tint(p.accent)
                    }
                }
            }

            ForEach(groups) { group in
                Section {
                    ForEach(group.works) { work in
                        if work.entries.count == 1, let entry = work.entries.first {
                            singleSpaceRow(work: work, entry: entry, palette: p)
                        } else {
                            multiShardWorkRow(work: work, palette: p)
                        }
                    }

                    if group.hiddenCount > 0 {
                        Button {
                            InterleafHaptics.tap()
                            withAnimation(InterleafMotion.snap) {
                                _ = expandedGroups.insert(group.id)
                            }
                        } label: {
                            Text("Show \(group.hiddenCount) more")
                                .font(InterleafFonts.ui(13.5, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(p.cardBg)
                    } else if q.isEmpty && group.totalWorks > SpaceGrouping.previewLimit && expandedGroups.contains(group.id) {
                        Button {
                            InterleafHaptics.tap()
                            withAnimation(InterleafMotion.snap) {
                                _ = expandedGroups.remove(group.id)
                            }
                        } label: {
                            Text("Show less")
                                .font(InterleafFonts.ui(13.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(p.cardBg)
                    }
                } header: {
                    HStack {
                        Text(group.label.uppercased())
                            .font(InterleafFonts.ui(11, weight: .semibold))
                            .tracking(0.6)
                            .foregroundStyle(p.inkFaint)
                        Spacer()
                        Text("\(group.totalWorks)")
                            .font(InterleafFonts.mono(11))
                            .monospacedDigit()
                            .foregroundStyle(p.inkFaint)
                    }
                }
            }

            if store.layers.isEmpty && q.isEmpty && !isCreatingSpace {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Create your own .leaf spaces, or open commentaries and creeds.")
                            .font(InterleafFonts.ui(13.5))
                            .foregroundStyle(p.inkSoft)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 8) {
                            Button {
                                InterleafHaptics.tap()
                                beginCreateSpace()
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: "plus")
                                        .font(.system(size: 12, weight: .semibold))
                                    Text("New space")
                                        .font(InterleafFonts.ui(13, weight: .semibold))
                                }
                                .foregroundStyle(p.bg)
                                .padding(.horizontal, 13)
                                .frame(height: 34)
                                .background(p.accent, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)

                            Button {
                                InterleafHaptics.tap()
                                store.spacesTab = .library
                                withAnimation(InterleafMotion.snap) {
                                    detent = .large
                                }
                            } label: {
                                Text("Library")
                                    .font(InterleafFonts.ui(13, weight: .semibold))
                                    .foregroundStyle(p.ink)
                                    .padding(.horizontal, 13)
                                    .frame(height: 34)
                                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)

                            Button {
                                InterleafHaptics.tap()
                                onRequestImportFile()
                            } label: {
                                Text("Import")
                                    .font(InterleafFonts.ui(13, weight: .semibold))
                                    .foregroundStyle(p.ink)
                                    .padding(.horizontal, 13)
                                    .frame(height: 34)
                                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(p.cardBg)
                }
            }

            if !q.isEmpty && !crossSearchPacks.isEmpty {
                Section {
                    ForEach(Array(crossSearchPacks.prefix(6))) { pack in
                        packRow(pack, palette: p)
                            .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                    if crossSearchPacks.count > 6 {
                        Button {
                            InterleafHaptics.tap()
                            store.spacesTab = .library
                        } label: {
                            Text("View all \(crossSearchPacks.count) in Library")
                                .font(InterleafFonts.ui(13.5, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(p.cardBg)
                    }
                } header: {
                    HStack {
                        Text("FROM OPEN LIBRARY")
                            .font(InterleafFonts.ui(11, weight: .semibold))
                            .tracking(0.6)
                            .foregroundStyle(p.inkFaint)
                        Spacer()
                        Text("\(crossSearchPacks.count)")
                            .font(InterleafFonts.mono(11))
                            .monospacedDigit()
                            .foregroundStyle(p.inkFaint)
                    }
                }
            }

            if !q.isEmpty && !showMyNotes && groups.isEmpty && crossSearchPacks.isEmpty {
                Section {
                    Text("No spaces or library packs match “\(searchQuery.trimmingCharacters(in: .whitespacesAndNewlines))”.")
                        .font(InterleafFonts.ui(13.5))
                        .foregroundStyle(p.inkSoft)
                        .listRowBackground(p.cardBg)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder
    private func singleSpaceRow(work: LoadedSpaceWork, entry: LoadedSpaceEntry, palette p: ThemePalette) -> some View {
        let canRename = entry.editable || (work.category == .local && entry.feedUrl == nil)
        HStack(spacing: 10) {
            Button {
                store.toggleLayer(entry.id)
            } label: {
                HStack(spacing: 8) {
                    Text(work.title)
                        .font(InterleafFonts.ui(15, weight: entry.enabled ? .semibold : .medium))
                        .foregroundStyle(entry.enabled ? p.accentInk : p.ink)
                        .lineLimit(1)

                    Spacer(minLength: 6)

                    if let scope = entry.scopeLabel {
                        Text(scope)
                            .font(InterleafFonts.mono(11))
                            .foregroundStyle(entry.enabled ? p.accentInk.opacity(0.85) : p.inkFaint)
                            .lineLimit(1)
                    } else if canRename {
                        Text(entry.name)
                            .font(InterleafFonts.mono(11))
                            .foregroundStyle(entry.enabled ? p.accentInk.opacity(0.8) : p.inkFaint)
                            .lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Button {
                InterleafHaptics.tap()
                exportLocalSpace(id: entry.id)
            } label: {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(p.inkSoft)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .help("Download or share \(entry.name)")
            .accessibilityLabel("Download or share \(entry.name)")

            Toggle(
                "",
                isOn: Binding(
                    get: { entry.enabled },
                    set: { _ in
                        store.toggleLayer(entry.id)
                    }
                )
            )
            .labelsHidden()
            .tint(p.accent)
            .accessibilityLabel(entry.enabled ? "Hide \(work.title)" : "Show \(work.title)")
        }
        .listRowBackground(entry.enabled ? p.accentSoft : p.cardBg)
        .contextMenu {
            Button {
                InterleafHaptics.select()
                store.viewLeafSolo(id: entry.id)
                store.openPanel = .none
            } label: {
                Label("Focus \(work.title) solo", systemImage: "eye")
            }
            if entry.feedUrl != nil {
                Button {
                    InterleafHaptics.tap()
                    Task { await store.refreshLiveSpace(id: entry.id) }
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                Button {
                    InterleafHaptics.tap()
                    store.duplicateLiveSpaceToCustom(id: entry.id)
                } label: {
                    Label("Duplicate to My Spaces", systemImage: "doc.on.doc")
                }
            }
            if canRename {
                Button {
                    InterleafHaptics.tap()
                    beginRenameSpace(id: entry.id, title: work.title, filename: entry.name)
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
            }
            Button {
                InterleafHaptics.tap()
                exportLocalSpace(id: entry.id)
            } label: {
                Label("Download .leaf", systemImage: "square.and.arrow.up")
            }
            Button(role: .destructive) {
                if entry.editable {
                    InterleafHaptics.warning()
                    pendingDeleteSpace = store.spaceDeletionSummary(for: entry.id, title: work.title)
                } else {
                    store.removeLayer(entry.id)
                }
            } label: {
                Label(
                    entry.editable ? "Delete \(work.title)" : (entry.feedUrl != nil ? "Unfollow \(work.title)" : "Remove \(work.title)"),
                    systemImage: "trash"
                )
            }
        }
        .swipeActions(edge: .leading, allowsFullSwipe: false) {
            if canRename {
                Button {
                    InterleafHaptics.tap()
                    beginRenameSpace(id: entry.id, title: work.title, filename: entry.name)
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
                .tint(p.accent)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: !entry.editable) {
            Button(role: .destructive) {
                if entry.editable {
                    InterleafHaptics.warning()
                    pendingDeleteSpace = store.spaceDeletionSummary(for: entry.id, title: work.title)
                } else {
                    store.removeLayer(entry.id)
                }
            } label: {
                Label(entry.editable ? "Delete" : (entry.feedUrl != nil ? "Unfollow" : "Remove"), systemImage: "trash")
            }
            if entry.feedUrl != nil {
                Button {
                    InterleafHaptics.tap()
                    Task { await store.refreshLiveSpace(id: entry.id) }
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                .tint(p.accent)
            }
            Button {
                InterleafHaptics.tap()
                exportLocalSpace(id: entry.id)
            } label: {
                Label("Download", systemImage: "square.and.arrow.up")
            }
            .tint(p.accent)
        }
    }

    @ViewBuilder
    private func multiShardWorkRow(work: LoadedSpaceWork, palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(work.title)
                    .font(InterleafFonts.ui(15, weight: .semibold))
                    .foregroundStyle(work.hasActive ? p.accentInk : p.ink)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(work.entries.count) scopes")
                    .font(InterleafFonts.mono(11))
                    .monospacedDigit()
                    .foregroundStyle(p.inkFaint)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(work.entries) { entry in
                        let chipLabel = entry.scopeLabel ?? ReaderStore.spaceDisplayName(entry.name)
                        Button {
                            store.toggleLayer(entry.id)
                        } label: {
                            HStack(spacing: 4) {
                                if entry.enabled {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10.5, weight: .bold))
                                }
                                Text(chipLabel)
                                    .font(InterleafFonts.ui(12.5, weight: entry.enabled ? .semibold : .medium))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(entry.enabled ? p.bg : p.ink)
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                            .background(
                                entry.enabled ? p.accent : p.subtle,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button {
                                InterleafHaptics.select()
                                store.viewLeafSolo(id: entry.id)
                                store.openPanel = .none
                            } label: {
                                Label("Focus \(chipLabel) solo", systemImage: "eye")
                            }
                            Button {
                                InterleafHaptics.tap()
                                exportLocalSpace(id: entry.id)
                            } label: {
                                Label("Download .leaf", systemImage: "square.and.arrow.up")
                            }
                            Button(role: .destructive) {
                                store.removeLayer(entry.id)
                            } label: {
                                Label("Remove \(chipLabel)", systemImage: "trash")
                            }
                        }
                    }
                }
            }
        }
        .padding(.vertical, 3)
        .listRowBackground(work.hasActive ? p.accentSoft : p.cardBg)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                for entry in work.entries {
                    store.removeLayer(entry.id)
                }
            } label: {
                Label("Remove all", systemImage: "trash")
            }
        }
    }

    private func beginCreateSpace() {
        store.spacesTab = .spaces
        newSpaceName = ""
        isCreatingSpace = true
        if detent != .large {
            withAnimation(InterleafMotion.snap) {
                detent = .large
            }
        }
        DispatchQueue.main.async {
            newSpaceFocused = true
        }
    }

    private func cancelCreateSpace() {
        isCreatingSpace = false
        newSpaceName = ""
        newSpaceFocused = false
    }

    private func commitCreateSpace() {
        _ = store.createSpace(name: newSpaceName)
        isCreatingSpace = false
        newSpaceName = ""
        newSpaceFocused = false
        store.openPanel = .none
    }

    private func beginRenameSpace(id: String, title: String, filename: String) {
        isCreatingSpace = false
        isFollowingURL = false
        renamingSpaceId = id
        renameSpaceTitle = title
        renameSpaceFilename = filename
        renameFilenameTouched = false
    }

    private func cancelRenameSpace() {
        renamingSpaceId = nil
        renameSpaceTitle = ""
        renameSpaceFilename = ""
        renameFilenameTouched = false
    }

    private func commitRenameSpace() {
        guard let id = renamingSpaceId else { return }
        _ = store.renameSpace(
            id: id,
            title: renameSpaceTitle,
            filename: renameFilenameTouched ? renameSpaceFilename : nil
        )
        cancelRenameSpace()
    }

    private func exportPrimaryLeaf() {
        let filename = ReaderStore.primaryFileName
        let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
        do {
            try store.source.write(to: tmpURL, atomically: true, encoding: .utf8)
            exportPayload = LeafExportPayload(url: tmpURL)
        } catch {
            store.showToast("Could not export \(filename)")
        }
    }

    private func exportLocalSpace(id: String) {
        guard let layer = store.layers.first(where: { $0.id == id }) else { return }
        let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(layer.name)
        do {
            try layer.source.write(to: tmpURL, atomically: true, encoding: .utf8)
            exportPayload = LeafExportPayload(url: tmpURL)
        } catch {
            store.showToast("Could not export \(layer.name)")
        }
    }

    // MARK: - Library Tab (Open .leaf Library hosted on R2)

    @ViewBuilder
    private func libraryTabContent(palette p: ThemePalette) -> some View {
        let filteredPacks = matchingLibraryPacks(category: selectedCategory)

        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 7) {
                    ForEach(LeafLibraryCategory.allCases) { category in
                        let isSelected = selectedCategory == category
                        Button {
                            InterleafHaptics.tap()
                            selectedCategory = category
                        } label: {
                            Text(category.label)
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                                .foregroundStyle(isSelected ? p.bg : p.inkSoft)
                                .padding(.horizontal, 11)
                                .padding(.vertical, 6)
                                .background(
                                    isSelected ? p.accent : p.subtle,
                                    in: Capsule()
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
            }

            Divider().overlay(p.border)

            if isLoading && catalog == nil {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("Loading open .leaf library…")
                        .font(InterleafFonts.ui(13))
                        .foregroundStyle(p.inkSoft)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if filteredPacks.isEmpty {
                VStack(spacing: 8) {
                    Image(systemName: "books.vertical")
                        .font(.system(size: 24))
                        .foregroundStyle(p.inkFaint)
                    Text(catalog == nil ? "Library unavailable offline." : "No matching packs.")
                        .font(InterleafFonts.ui(13.5))
                        .foregroundStyle(p.inkSoft)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        if let totals = catalog?.totals {
                            let savedPct = Int(((1.0 - Double(totals.brBytes) / Double(max(1, totals.rawBytes))) * 100.0).rounded())
                            HStack {
                                Text("\(totals.packs) packs · \(totals.files) .leaf files")
                                Spacer(minLength: 0)
                                Text("\(LeafLibraryFormat.bytes(totals.brBytes)) br (-\(savedPct)%)")
                            }
                            .font(InterleafFonts.mono(11))
                            .monospacedDigit()
                            .foregroundStyle(p.inkFaint)
                            .padding(.horizontal, 4)
                        }

                        ForEach(filteredPacks) { pack in
                            packRow(pack, palette: p)
                        }

                        libraryGitHubFooter(palette: p)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
    }

    @ViewBuilder
    private func libraryGitHubFooter(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().overlay(p.border)
            HStack(spacing: 12) {
                Link(destination: LeafLibraryClient.githubRepoURL) {
                    HStack(spacing: 3) {
                        Text("dpshde/interleaf-library")
                            .font(InterleafFonts.mono(11))
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 9.5, weight: .semibold))
                    }
                    .foregroundStyle(p.inkFaint)
                }

                Spacer(minLength: 0)

                Link(destination: LeafLibraryClient.githubRequestsURL) {
                    HStack(spacing: 3) {
                        Text("Requests")
                            .font(InterleafFonts.ui(12, weight: .medium))
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 9.5, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                }

                Link(destination: LeafLibraryClient.githubSubmitURL) {
                    HStack(spacing: 3) {
                        Text("Submit .leaf")
                            .font(InterleafFonts.ui(12, weight: .medium))
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 9.5, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                }
            }
            .padding(.top, 4)
        }
        .padding(.top, 6)
    }

    @ViewBuilder
    private func packRow(_ pack: LeafLibraryPack, palette p: ThemePalette) -> some View {
        let chosenBook = pack.isSharded
            ? (selectedBookByPack[pack.id] ?? pack.defaultBookCode(preferring: currentBookCode))
            : nil
        if let sel = pack.resolveSelection(bookCode: chosenBook) {
            let isBusy = downloadingPackId == pack.id
            let existing = store.layers.first(where: { $0.name == sel.filename })
            let isViewingSolo = existing != nil && !store.isPrimaryEffectivelyEnabled && existing!.enabled && store.enabledLayers.count == 1

            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(pack.shortTitle)
                        .font(InterleafFonts.ui(15, weight: .semibold))
                        .foregroundStyle(p.ink)
                    Spacer(minLength: 0)
                    Text(pack.compactLicense)
                        .font(InterleafFonts.mono(10.5))
                        .foregroundStyle(p.inkFaint)
                }

                Text(pack.description)
                    .font(InterleafFonts.ui(13))
                    .foregroundStyle(p.inkSoft)
                    .fixedSize(horizontal: false, vertical: true)

                Text(sel.summaryLine)
                    .font(InterleafFonts.mono(11))
                    .monospacedDigit()
                    .foregroundStyle(p.inkFaint)

                HStack(spacing: 8) {
                    if pack.isSharded {
                        let codes = pack.orderedBookCodes
                        let selectedLabel: String = {
                            if chosenBook == LeafLibraryPack.fullPackCode || chosenBook == nil {
                                return pack.fullWorkLabel
                            }
                            return chosenBook.flatMap { BibleCanon.bookByCode[$0]?.name } ?? (chosenBook ?? "Book")
                        }()
                        Menu {
                            if pack.hasFullFile {
                                Button {
                                    InterleafHaptics.tap()
                                    selectedBookByPack[pack.id] = LeafLibraryPack.fullPackCode
                                } label: {
                                    if chosenBook == LeafLibraryPack.fullPackCode {
                                        Label(pack.fullWorkLabel, systemImage: "checkmark")
                                    } else {
                                        Text(pack.fullWorkLabel)
                                    }
                                }
                                Divider()
                            }
                            ForEach(codes, id: \.self) { code in
                                Button {
                                    InterleafHaptics.tap()
                                    selectedBookByPack[pack.id] = code
                                } label: {
                                    let name = BibleCanon.bookByCode[code]?.name ?? code
                                    if code == chosenBook {
                                        Label(name, systemImage: "checkmark")
                                    } else {
                                        Text(name)
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Text(selectedLabel)
                                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                            }
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    } else {
                        Text("Full work")
                            .font(InterleafFonts.mono(11))
                            .foregroundStyle(p.inkFaint)
                    }

                    Spacer(minLength: 0)

                    let isStarred = store.isLibraryPackStarred(pack.id)
                    Button {
                        InterleafHaptics.select()
                        store.toggleStarredLibraryPack(pack.id)
                    } label: {
                        Image(systemName: isStarred ? "star.fill" : "star")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(isStarred ? p.accentInk : p.inkFaint)
                            .frame(width: 34, height: 34)
                            .background(
                                isStarred ? p.accentSoft : p.subtle,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isStarred ? "Unstar \(pack.shortTitle)" : "Star \(pack.shortTitle)")

                    Button {
                        InterleafHaptics.tap()
                        Task { await downloadAndExportFile(pack: pack, selection: sel) }
                    } label: {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 34, height: 34)
                            .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityLabel("Download or share \(sel.filename)")

                    Button {
                        InterleafHaptics.tap()
                        if let existing {
                            store.viewLeafSolo(id: existing.id)
                            store.openPanel = .none
                        } else {
                            Task { await downloadAndOpen(pack: pack, selection: sel) }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            if isBusy {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(isViewingSolo ? p.ink : p.bg)
                            }
                            Text(isBusy ? "Loading…" : isViewingSolo ? "Viewing" : "Open")
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                        }
                        .foregroundStyle(isViewingSolo ? p.ink : p.bg)
                        .padding(.horizontal, 12)
                        .frame(minWidth: 68, minHeight: 34, maxHeight: 34)
                        .background(
                            isViewingSolo ? p.subtle : p.accent,
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                }
            }
            .padding(14)
            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
        }
    }

    private func loadCatalog(force: Bool) async {
        isLoading = true
        errorMessage = nil
        do {
            catalog = try await LeafLibraryClient.shared.loadCatalog(forceRefresh: force)
        } catch {
            // Only show an inline error banner when actively browsing Library without cached packs
            if store.spacesTab == .library && catalog == nil {
                errorMessage = error.localizedDescription
            }
        }
        isLoading = false
    }

    private func downloadAndOpen(pack: LeafLibraryPack, selection: LeafLibrarySelection) async {
        downloadingPackId = pack.id
        errorMessage = nil
        do {
            let source = try await LeafLibraryClient.shared.downloadLeaf(relPath: selection.path)
            store.openLibraryLeaf(filename: selection.filename, label: selection.label, source: source, overlay: false)
            store.openPanel = .none
        } catch {
            errorMessage = error.localizedDescription
            InterleafHaptics.warning()
        }
        downloadingPackId = nil
    }

    private func downloadAndExportFile(pack: LeafLibraryPack, selection: LeafLibrarySelection) async {
        downloadingPackId = pack.id
        errorMessage = nil
        do {
            let source: String
            if let cached = store.layers.first(where: { $0.name == selection.filename }) {
                source = cached.source
            } else {
                source = try await LeafLibraryClient.shared.downloadLeaf(relPath: selection.path)
            }
            let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(selection.filename)
            try source.write(to: tmpURL, atomically: true, encoding: .utf8)
            exportPayload = LeafExportPayload(url: tmpURL)
        } catch {
            errorMessage = error.localizedDescription
            InterleafHaptics.warning()
        }
        downloadingPackId = nil
    }

    private func beginFollowURL() {
        isCreatingSpace = false
        newSpaceFocused = false
        followErrorMessage = nil
        store.spacesTab = .spaces
        withAnimation(InterleafMotion.snap) {
            isFollowingURL = true
            if detent != .large { detent = .large }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
            followURLFocused = true
        }
    }

    private func cancelFollowURL() {
        followURLFocused = false
        withAnimation(InterleafMotion.snap) {
            isFollowingURL = false
            followURLDraft = ""
            followErrorMessage = nil
        }
    }

    private func commitFollowURL() {
        let raw = followURLDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty, !isSubmittingFollow else { return }
        isSubmittingFollow = true
        followErrorMessage = nil
        Task {
            let err = await store.followLiveSpace(rawURL: raw)
            isSubmittingFollow = false
            if let err {
                followErrorMessage = err
            } else {
                cancelFollowURL()
                store.openPanel = .none
            }
        }
    }
}
