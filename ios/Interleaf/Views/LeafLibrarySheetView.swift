import SwiftUI

/// Native iOS sheet for browsing and mounting Interleaf's Open `.leaf` Library
/// hosted pre-compressed (Brotli-11 / Gzip-9) in Cloudflare R2.
struct LeafLibrarySheetView: View {
    @Bindable var store: ReaderStore
    @Environment(\.dismiss) private var dismiss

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
    @State private var exportPayload: LeafExportPayload?

    private var currentBookCode: String {
        store.currentChapter.split(separator: ".").first.map { String($0).uppercased() } ?? "ROM"
    }

    private var filteredPacks: [LeafLibraryPack] {
        guard let catalog else { return [] }
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return catalog.packs.filter { pack in
            if selectedCategory != .all && pack.category != selectedCategory.rawValue {
                return false
            }
            if q.isEmpty { return true }
            return pack.shortTitle.lowercased().contains(q)
                || pack.title.lowercased().contains(q)
                || pack.author.lowercased().contains(q)
                || pack.description.lowercased().contains(q)
                || pack.by.lowercased().contains(q)
        }
    }

    var body: some View {
        let p = store.palette

        NavigationStack {
            VStack(spacing: 0) {
                // Category filter rail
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
                    .padding(.vertical, 10)
                }

                Divider().overlay(p.border)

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
                    .padding(.vertical, 10)
                    .background(p.subtle)
                    Divider().overlay(p.border)
                }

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
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                    }
                }
            }
            .background(p.bg.ignoresSafeArea())
            .navigationTitle("Open .leaf Library")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchQuery, placement: .navigationBarDrawer(displayMode: .always), prompt: "Commentaries, creeds, Church Fathers")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        InterleafHaptics.tap()
                        dismiss()
                    }
                    .font(InterleafFonts.ui(14, weight: .semibold))
                    .foregroundStyle(p.accentInk)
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
            let isInOverlay = existing != nil && existing!.enabled && !isViewingSolo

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
                            let turningOn = !existing.enabled
                            store.toggleLayer(existing.id)
                            if turningOn { dismiss() }
                        } else {
                            Task { await downloadAndOpen(pack: pack, selection: sel, overlay: true) }
                        }
                    } label: {
                        Text(isInOverlay ? "Overlaid" : "Overlay")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(isInOverlay ? p.accentInk : p.inkSoft)
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(
                                isInOverlay ? p.accentSoft : p.subtle,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .stroke(isInOverlay ? p.accent : Color.clear, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)

                    Button {
                        InterleafHaptics.tap()
                        if let existing {
                            store.viewLeafSolo(id: existing.id)
                            dismiss()
                        } else {
                            Task { await downloadAndOpen(pack: pack, selection: sel, overlay: false) }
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
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func downloadAndOpen(pack: LeafLibraryPack, selection: LeafLibrarySelection, overlay: Bool) async {
        downloadingPackId = pack.id
        errorMessage = nil
        do {
            let source = try await LeafLibraryClient.shared.downloadLeaf(relPath: selection.path)
            store.openLibraryLeaf(filename: selection.filename, label: selection.label, source: source, overlay: overlay)
            dismiss()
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
}
