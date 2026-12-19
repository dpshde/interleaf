import SwiftUI

/// Native iOS sheet for browsing and mounting Interleaf's Open `.leaf` Library
/// hosted pre-compressed (Brotli-11 / Gzip-9) in Cloudflare R2.
struct LeafLibrarySheetView: View {
    @Bindable var store: ReaderStore
    @Environment(\.dismiss) private var dismiss

    @State private var catalog: LeafLibraryCatalog?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var selectedCategory: LeafLibraryCategory = .all
    @State private var searchQuery = ""
    @State private var selectedBookByPack: [String: String] = [:]
    @State private var downloadingPackId: String?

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
    }

    @ViewBuilder
    private func packRow(_ pack: LeafLibraryPack, palette p: ThemePalette) -> some View {
        let chosenBook = pack.isSharded
            ? (selectedBookByPack[pack.id] ?? pack.defaultBookCode(preferring: currentBookCode))
            : nil
        if let sel = pack.resolveSelection(bookCode: chosenBook) {
            let isBusy = downloadingPackId == pack.id
            let isMounted = store.layers.contains(where: { $0.name == sel.filename })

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
                        Menu {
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
                                Text(chosenBook.flatMap { BibleCanon.bookByCode[$0]?.name } ?? (chosenBook ?? "Book"))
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
                        Task { await downloadAndImport(pack: pack, selection: sel, mergeReview: true) }
                    } label: {
                        Text("Review")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)

                    Button {
                        InterleafHaptics.tap()
                        Task { await downloadAndImport(pack: pack, selection: sel, mergeReview: false) }
                    } label: {
                        HStack(spacing: 5) {
                            if isBusy {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(isMounted ? p.ink : p.bg)
                            } else {
                                Image(systemName: isMounted ? "arrow.clockwise" : "arrow.down.circle")
                                    .font(.system(size: 12.5, weight: .semibold))
                            }
                            Text(isBusy ? "Loading…" : isMounted ? "Update" : "Mount")
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                        }
                        .foregroundStyle(isMounted ? p.ink : p.bg)
                        .padding(.horizontal, 12)
                        .frame(minWidth: 88, minHeight: 34, maxHeight: 34)
                        .background(
                            isMounted ? p.subtle : p.accent,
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

    private func downloadAndImport(pack: LeafLibraryPack, selection: LeafLibrarySelection, mergeReview: Bool) async {
        downloadingPackId = pack.id
        errorMessage = nil
        do {
            let source = try await LeafLibraryClient.shared.downloadLeaf(relPath: selection.path)
            if mergeReview {
                store.prepareImport(content: source, filename: selection.filename)
                store.pendingSheetAction = .openControls(tab: .files)
                dismiss()
            } else {
                store.mountLibraryLayer(filename: selection.filename, label: selection.label, source: source)
                dismiss()
            }
        } catch {
            errorMessage = error.localizedDescription
            InterleafHaptics.warning()
        }
        downloadingPackId = nil
    }
}
