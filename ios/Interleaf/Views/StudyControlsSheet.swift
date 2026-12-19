import SwiftUI

/// Study Controls Sheet (`Files` | `History` | `Skill`) with thumb-reachable bottom Liquid Glass tab bar.
struct StudyControlsSheet: View {
    @Environment(\.openURL) private var openURL
    @Bindable var store: ReaderStore
    let onOpenFileImporter: () -> Void

    private struct ExportSharePayload: Identifiable {
        let id = UUID()
        let url: URL
    }

    private enum StudyExportFormat: String, CaseIterable, Identifiable {
        case leaf
        case html
        case markdown
        case obsidian
        case csv
        case json

        var id: String { rawValue }

        var title: String {
            switch self {
            case .leaf: return "Interleaf (.leaf)"
            case .html: return "Printable HTML (.html)"
            case .markdown: return "Markdown (.md)"
            case .obsidian: return "Obsidian ([[md]])"
            case .csv: return "Spreadsheet (.csv)"
            case .json: return "Structured JSON (.json)"
            }
        }

        var symbol: String {
            switch self {
            case .leaf: return "doc.plaintext"
            case .html: return "doc.richtext"
            case .markdown: return "doc.text"
            case .obsidian: return "link"
            case .csv: return "tablecells"
            case .json: return "curlybraces"
            }
        }

        var filename: String {
            switch self {
            case .leaf: return "interleaf-study.leaf"
            case .html: return "interleaf-study.html"
            case .markdown: return "interleaf-study.md"
            case .obsidian: return "interleaf-obsidian.md"
            case .csv: return "interleaf-study.csv"
            case .json: return "interleaf-study.json"
            }
        }

        func generateContent(from source: String) -> String {
            switch self {
            case .leaf: return source
            case .html: return InterleafFFI.exportHTML(source)
            case .markdown: return InterleafFFI.exportMarkdown(source, wikilinks: false)
            case .obsidian: return InterleafFFI.exportMarkdown(source, wikilinks: true)
            case .csv: return InterleafFFI.exportCSV(source)
            case .json: return InterleafFFI.exportJSON(source)
            }
        }
    }

    @State private var pasteOpen = false
    @State private var pasteDraft = ""
    @State private var copiedKind: String?
    @State private var expandedCommitIds: Set<String> = []
    @State private var cachedLocalDiffs: [String: LeafDiff] = [:]
    @State private var youVersionOAuthEnabled = false
    @State private var mergeSheetConfig: ReaderStore.LeafMergeConfig?
    @State private var exportSharePayload: ExportSharePayload?
    @FocusState private var pasteFocused: Bool

    var body: some View {
        let p = store.palette

        NavigationStack {
            VStack(spacing: 0) {
                // Active Import Error / Paste Bar / Pending Import Review
                if let err = store.importError {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Label("Import could not be parsed", systemImage: "info.circle")
                                .font(InterleafFonts.ui(13, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                            Spacer()
                            Button {
                                InterleafHaptics.soft()
                                store.importError = nil
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                            }
                            .buttonStyle(.plain)
                        }
                        Text(err)
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.inkSoft)
                    }
                    .padding(14)
                    .background(p.accentSoft)
                }

                if pasteOpen {
                    pasteImportBar(palette: p)
                }

                if let pending = store.pendingImport {
                    pendingImportBar(pending: pending, palette: p)
                }

                if !store.layers.isEmpty {
                    layersBar(palette: p)
                }

                // Tab Body
                switch store.controlsTab {
                case .files:
                    filesTab(palette: p)
                case .history:
                    historyTab(palette: p)
                case .skill:
                    skillTab(palette: p)
                }
            }
            .safeAreaInset(edge: .bottom) {
                LiquidGlassSegmentedControl(
                    selection: $store.controlsTab,
                    palette: p,
                    height: 40,
                    options: ControlsTab.allCases.map { tab in
                        (tab, { Text(tab.rawValue) })
                    }
                )
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 8)
                .background(
                    LinearGradient(
                        colors: [p.sheetBg.opacity(0), p.sheetBg.opacity(0.92), p.sheetBg],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(false)
                )
            }
            .background(p.sheetBg.ignoresSafeArea())
            .navigationTitle("Study")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        DocsSheetView(
                            store: store,
                            initialTopic: store.controlsTab == .skill ? .ai : .syntax,
                            embedded: true
                        )
                    } label: {
                        Image(systemName: "book.closed")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Docs and syntax guide")
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        InterleafHaptics.soft()
                        pasteFocused = false
                    }
                    .font(InterleafFonts.ui(14, weight: .semibold))
                    .foregroundStyle(p.accent)
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .task {
            await refreshYouVersionConfig()
        }
        .sheet(isPresented: Binding(
            get: { mergeSheetConfig != nil },
            set: { if !$0 { mergeSheetConfig = nil } }
        )) {
            if let cfg = mergeSheetConfig {
                mergeLeafSheet(initial: cfg, palette: p)
            }
        }
        .sheet(item: $exportSharePayload, onDismiss: {
            cleanupExportShare()
        }) { payload in
            ActivityShareSheet(items: [payload.url]) {
                cleanupExportShare()
            }
            .presentationDetents([.medium, .large])
        }
    }

    // MARK: - Files Tab

    @ViewBuilder
    private func routeBibleAccountSection(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("ROUTE.BIBLE", palette: p)

            VStack(alignment: .leading, spacing: 10) {
                if let grant = store.accountGrant {
                    let initial = grant.userName
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                        .first
                        .map { String($0).uppercased() } ?? "R"

                    HStack(spacing: 12) {
                        ZStack {
                            Circle()
                                .fill(p.accentSoft)
                                .frame(width: 38, height: 38)
                            Text(initial)
                                .font(InterleafFonts.serif(18, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                        }

                        VStack(alignment: .leading, spacing: 2) {
                            Text(grant.userName)
                                .font(InterleafFonts.ui(15.5, weight: .semibold))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)

                            HStack(spacing: 5) {
                                Circle()
                                    .fill(syncStatusColor(palette: p))
                                    .frame(width: 6.5, height: 6.5)
                                Text(store.accountSyncStatus.label)
                                    .font(InterleafFonts.ui(12.5, weight: .medium))
                                    .foregroundStyle(p.inkSoft)
                                    .lineLimit(1)
                                    .fixedSize(horizontal: true, vertical: false)
                            }
                        }

                        Spacer(minLength: 8)

                        HStack(spacing: 8) {
                            Button {
                                store.syncNowWithRouteBible()
                            } label: {
                                Image(systemName: "arrow.triangle.2.circlepath")
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                                    .frame(width: 32, height: 32)
                                    .background(p.subtle, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Sync with route.bible")

                            Button {
                                store.signOutOfRouteBible()
                            } label: {
                                Image(systemName: "rectangle.portrait.and.arrow.right")
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                                    .frame(width: 32, height: 32)
                                    .background(p.subtle, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Sign out of route.bible")
                        }
                    }

                    if store.accountStats != nil || store.accountRev > 0 {
                        Rectangle()
                            .fill(p.border.opacity(0.65))
                            .frame(height: 0.5)

                        HStack(spacing: 12) {
                            if let stats = store.accountStats {
                                HStack(spacing: 10) {
                                    accountStatItem(count: stats.notes, singular: "note", plural: "notes", query: "notes", palette: p)
                                    accountStatItem(count: stats.marks, singular: "mark", plural: "marks", query: "marks", palette: p)
                                    accountStatItem(count: stats.xrefs, singular: "link", plural: "links", query: "xrefs", palette: p)
                                }
                            }

                            Spacer(minLength: 4)

                            if store.accountRev > 0 {
                                Text("rev \(store.accountRev)")
                                    .font(InterleafFonts.ui(11.5, weight: .medium))
                                    .monospacedDigit()
                                    .foregroundStyle(p.inkFaint)
                            }
                        }
                    }

                    if let cb = store.coldBackupStatus, cb.connected, let slug = cb.repoSlug {
                        Rectangle()
                            .fill(p.border.opacity(0.65))
                            .frame(height: 0.5)

                        HStack(spacing: 8) {
                            Image(systemName: "arrow.triangle.branch")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                            Text(slug)
                                .font(InterleafFonts.mono(12, weight: .medium))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Text(cb.lastError != nil ? "Error" : "Auto backup")
                                .font(InterleafFonts.mono(11, weight: .medium))
                                .foregroundStyle(cb.lastError != nil ? p.accentInk : p.ok)
                            if let url = cb.repoFileURL {
                                Link(destination: url) {
                                    Image(systemName: "arrow.up.right")
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundStyle(p.inkFaint)
                                }
                                .accessibilityLabel("Open backup repository on GitHub")
                            }
                        }
                    }

                    if !store.isAccountWorkspace {
                        Button {
                            store.openAccountWorkspace()
                            store.openPanel = .none
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "arrow.uturn.backward.circle.fill")
                                    .font(.system(size: 14))
                                Text("Return to my route.bible study")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                            }
                            .foregroundStyle(p.accentInk)
                            .frame(maxWidth: .infinity)
                            .frame(height: 36)
                            .background(p.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    HStack(spacing: 12) {
                        InterleafBrandMark(size: 32)

                        VStack(alignment: .leading, spacing: 2) {
                            Text("Sync your personal .leaf")
                                .font(InterleafFonts.ui(14.5, weight: .semibold))
                                .foregroundStyle(p.ink)
                            Text("Live sync across route.bible, web & iOS")
                                .font(InterleafFonts.ui(12.5))
                                .foregroundStyle(p.inkFaint)
                                .lineLimit(2)
                        }

                        Spacer(minLength: 6)

                        Button {
                            store.signInWithRouteBible()
                        } label: {
                            Group {
                                if store.accountAuthInFlight {
                                    ProgressView()
                                        .tint(p.onAccent)
                                        .scaleEffect(0.8)
                                } else {
                                    Text("Sign in")
                                        .font(InterleafFonts.ui(13.5, weight: .semibold))
                                        .foregroundStyle(p.onAccent)
                                }
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 34)
                            .background(p.accent, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .disabled(store.accountAuthInFlight)
                    }
                }

                if let err = store.accountError, !err.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.circle")
                            .font(.system(size: 12.5))
                            .foregroundStyle(p.accent)
                        Text(err)
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.accentInk)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(p.accentSoft, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
            }
            .padding(14)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(p.cardBg)
                    .shadow(color: p.cardShadow, radius: 5, y: 2)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private func accountStatItem(count: Int, singular: String, plural: String, query: String, palette p: ThemePalette) -> some View {
        Button {
            InterleafHaptics.tap()
            store.openOmnibox(prefill: query)
        } label: {
            HStack(spacing: 3) {
                Text("\(count)")
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(p.ink)
                Text(count == 1 ? singular : plural)
                    .font(InterleafFonts.ui(12.5))
                    .foregroundStyle(p.inkFaint)
            }
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(count) \(count == 1 ? singular : plural)")
        .accessibilityHint("Search in Omnibox")
    }

    private func syncStatusColor(palette p: ThemePalette) -> Color {
        switch store.accountSyncStatus {
        case .connected: return p.ok
        case .connecting, .reconnecting: return p.guide
        case .disconnected: return p.inkFaint
        }
    }

    @ViewBuilder
    private func filesTab(palette p: ThemePalette) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                // route.bible Account & Live Sync
                routeBibleAccountSection(palette: p)

                // Import
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader("IMPORT", palette: p)
                    HStack(spacing: 8) {
                        Button {
                            InterleafHaptics.tap()
                            onOpenFileImporter()
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "square.and.arrow.down")
                                    .font(.system(size: 13))
                                Text("Import file…")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                            }
                            .foregroundStyle(p.ink)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)

                        Button {
                            InterleafHaptics.tap()
                            pasteOpen.toggle()
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "doc.on.clipboard")
                                    .font(.system(size: 13))
                                Text("Paste text")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                            }
                            .foregroundStyle(p.ink)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                    Button {
                        InterleafHaptics.tap()
                        store.pendingSheetAction = .openLibrary
                        store.openPanel = .none
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "books.vertical")
                                .font(.system(size: 13))
                            Text("Open .leaf Library")
                                .font(InterleafFonts.ui(13.5, weight: .semibold))
                            Spacer(minLength: 0)
                            Text("Commentaries & Creeds")
                                .font(InterleafFonts.ui(11.5))
                                .foregroundStyle(p.inkFaint)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                        }
                        .foregroundStyle(p.ink)
                        .padding(.horizontal, 14)
                        .frame(maxWidth: .infinity)
                        .frame(height: 42)
                        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                .stroke(p.cardBorder, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                    if youVersionOAuthEnabled {
                        Button {
                            InterleafHaptics.tap()
                            if let url = URL(string: "https://interleaf.bible/landing#portability") {
                                openURL(url)
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "book.closed")
                                    .font(.system(size: 13))
                                Text("Import from YouVersion")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                                Spacer(minLength: 0)
                                Image(systemName: "arrow.up.right")
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                            }
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 14)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                    Text("Supports .leaf, engraved .png cards, Logos, YouVersion, Olive Tree CSV, Obsidian/Markdown, HTML, TSK, route.bible, and JSON.")
                        .font(InterleafFonts.ui(12))
                        .foregroundStyle(p.inkFaint)
                }

                // Share & Export (thin select menu + Engrave PNG)
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader("SHARE & EXPORT", palette: p)
                    HStack(spacing: 8) {
                        Menu {
                            ForEach(StudyExportFormat.allCases) { format in
                                Button {
                                    InterleafHaptics.medium()
                                    shareExport(format)
                                } label: {
                                    Label(format.title, systemImage: format.symbol)
                                }
                            }
                        } label: {
                            HStack(spacing: 7) {
                                Image(systemName: "square.and.arrow.up")
                                    .font(.system(size: 13.5, weight: .semibold))
                                Text("Share…")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                                Spacer(minLength: 4)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                            }
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 13)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                            .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                        }
                        .accessibilityLabel("Share study export")

                        Button {
                            InterleafHaptics.tap()
                            store.openEngraver(chapter: store.currentChapter)
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "photo.artframe")
                                    .font(.system(size: 13))
                                Text("Engrave PNG")
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                            }
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 14)
                            .frame(height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                            .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Engrave Washi PNG card")
                    }
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func shareExport(_ format: StudyExportFormat) {
        cleanupExportShare()
        let content = format.generateContent(from: store.source)
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("interleaf-export-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(format.filename)
        do {
            try content.write(to: url, atomically: true, encoding: .utf8)
            exportSharePayload = ExportSharePayload(url: url)
        } catch {
            store.showToast("Could not prepare \(format.filename)")
        }
    }

    private func cleanupExportShare() {
        if let url = exportSharePayload?.url {
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
        exportSharePayload = nil
    }

    // MARK: - History Tab

    @ViewBuilder
    private func historyTab(palette p: ThemePalette) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Study Stats Strip
                let marks = store.mergedDoc.artifacts.filter { $0.kind == "mark" }.count
                let notes = store.mergedDoc.artifacts.filter { $0.kind == "note" }.count
                let xrefs = store.mergedDoc.artifacts.filter { $0.kind == "xref" }.count
                let reads = store.mergedDoc.artifacts.filter { $0.kind == "read" }.count

                HStack(spacing: 8) {
                    statBox("Marks", count: marks, query: "marks", palette: p)
                    statBox("Notes", count: notes, query: "notes", palette: p)
                    statBox("Xrefs", count: xrefs, query: "xrefs", palette: p)
                    statBox("Reads", count: reads, query: "reads", palette: p)
                }

                // Strictly read-only History Log
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader("HISTORY", palette: p)
                    if store.coldBackupStatus?.connected == true {
                        if store.coldBackupCommits.isEmpty {
                            Text(
                                store.coldBackupHistoryLoading
                                    ? "Loading backup history…"
                                    : "Changes are committed automatically in the background."
                            )
                            .font(InterleafFonts.ui(13))
                            .foregroundStyle(p.inkFaint)
                            .padding(.vertical, 6)
                        } else {
                            ForEach(store.coldBackupCommits.prefix(25)) { commit in
                                let expandKey = "bk:\(commit.sha)"
                                let isExpanded = expandedCommitIds.contains(expandKey)
                                let isLoadingDiff = store.coldBackupLoadingDiffShas.contains(commit.sha)
                                let loadedDiff = store.coldBackupDiffs[commit.sha]
                                let diff = loadedDiff.map { Self.fromCompactDiff($0) }

                                VStack(alignment: .leading, spacing: 0) {
                                    HStack(alignment: .center, spacing: 0) {
                                        Button {
                                            InterleafHaptics.select()
                                            let willExpand = !isExpanded
                                            withAnimation(.spring(duration: 0.24, bounce: 0.1)) {
                                                if willExpand {
                                                    expandedCommitIds.insert(expandKey)
                                                } else {
                                                    expandedCommitIds.remove(expandKey)
                                                }
                                            }
                                            if willExpand {
                                                store.loadColdBackupDiff(for: commit)
                                            }
                                        } label: {
                                            HStack(alignment: .center, spacing: 10) {
                                                Image(systemName: "chevron.right")
                                                    .font(.system(size: 11, weight: .semibold))
                                                    .foregroundStyle(p.inkFaint)
                                                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
                                                    .frame(width: 14)

                                                VStack(alignment: .leading, spacing: 3) {
                                                    Text(commit.message)
                                                        .font(InterleafFonts.ui(14, weight: .semibold))
                                                        .foregroundStyle(p.ink)
                                                        .multilineTextAlignment(.leading)

                                                    HStack(spacing: 8) {
                                                        Text(relativeTime(commit.timestampSec))
                                                            .font(InterleafFonts.mono(11))
                                                            .foregroundStyle(p.inkFaint)
                                                        Text(commit.shortSha)
                                                            .font(InterleafFonts.mono(11))
                                                            .foregroundStyle(p.inkFaint)
                                                        if let diff {
                                                            if diff.added > 0 {
                                                                Text("+\(diff.added)")
                                                                    .font(InterleafFonts.mono(11, weight: .semibold))
                                                                    .foregroundStyle(p.ok)
                                                                    .monospacedDigit()
                                                            }
                                                            if diff.removed > 0 {
                                                                Text("−\(diff.removed)")
                                                                    .font(InterleafFonts.mono(11, weight: .semibold))
                                                                    .foregroundStyle(p.accentInk)
                                                                    .monospacedDigit()
                                                            }
                                                        }
                                                    }
                                                }
                                                Spacer(minLength: 4)
                                            }
                                            .padding(.leading, 13)
                                            .padding(.trailing, 8)
                                            .padding(.vertical, 13)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)

                                        if let url = URL(string: commit.htmlUrl) {
                                            Button {
                                                InterleafHaptics.tap()
                                                openURL(url)
                                            } label: {
                                                Image(systemName: "arrow.up.right")
                                                    .font(.system(size: 12.5, weight: .semibold))
                                                    .foregroundStyle(p.inkSoft)
                                                    .frame(width: 30, height: 30)
                                                    .background(p.subtle, in: Circle())
                                                    .padding(.trailing, 13)
                                                    .padding(.vertical, 10)
                                                    .contentShape(Rectangle())
                                            }
                                            .buttonStyle(.plain)
                                            .accessibilityLabel("View \(commit.shortSha) on GitHub")
                                        }
                                    }

                                    if isExpanded {
                                        Rectangle().fill(p.border.opacity(0.65)).frame(height: 0.5)

                                        if isLoadingDiff {
                                            HStack(spacing: 8) {
                                                ProgressView()
                                                    .scaleEffect(0.8)
                                                Text("Loading diff…")
                                                    .font(InterleafFonts.ui(12.5))
                                                    .foregroundStyle(p.inkFaint)
                                            }
                                            .padding(12)
                                        } else if let diff {
                                            if diff.lines.isEmpty {
                                                Text("No textual changes in this commit.")
                                                    .font(InterleafFonts.ui(12.5))
                                                    .foregroundStyle(p.inkFaint)
                                                    .padding(12)
                                            } else {
                                                ScrollView(.horizontal, showsIndicators: false) {
                                                    VStack(alignment: .leading, spacing: 2) {
                                                        ForEach(Array(diff.lines.prefix(28).enumerated()), id: \.offset) { _, line in
                                                            HStack(spacing: 6) {
                                                                Text(line.prefix)
                                                                    .font(InterleafFonts.mono(11.5, weight: .bold))
                                                                    .foregroundStyle(line.kind == .added ? p.ok : (line.kind == .removed ? p.accentInk : p.inkFaint))
                                                                    .frame(width: 11, alignment: .center)
                                                                Text(line.text)
                                                                    .font(InterleafFonts.mono(11.5))
                                                                    .foregroundStyle(line.kind == .context ? p.inkSoft : p.ink)
                                                            }
                                                            .padding(.horizontal, 8)
                                                            .padding(.vertical, 2.5)
                                                            .frame(maxWidth: .infinity, alignment: .leading)
                                                            .background(
                                                                line.kind == .added
                                                                    ? p.okSoft
                                                                    : (line.kind == .removed ? p.accentSoft : Color.clear),
                                                                in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                            )
                                                        }
                                                        if diff.lines.count > 28 {
                                                            Text("… \(diff.lines.count - 28) more changed lines")
                                                                .font(InterleafFonts.mono(10.5))
                                                                .foregroundStyle(p.inkFaint)
                                                                .padding(.horizontal, 8)
                                                                .padding(.top, 4)
                                                        }
                                                    }
                                                    .padding(10)
                                                }
                                                .background(p.sheetBg.opacity(0.65))
                                            }
                                        } else {
                                            Text("Could not load diff.")
                                                .font(InterleafFonts.ui(12.5))
                                                .foregroundStyle(p.inkFaint)
                                                .padding(12)
                                        }
                                    }
                                }
                                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(p.cardBorder, lineWidth: 1)
                                )
                            }
                        }
                    } else {
                        ForEach(Array(store.commits.enumerated()), id: \.element.id) { idx, commit in
                            let prevSource = idx + 1 < store.commits.count ? store.commits[idx + 1].source : ""
                            let isExpanded = expandedCommitIds.contains(commit.id)
                            let diff = cachedLocalDiffs[commit.id]

                            VStack(alignment: .leading, spacing: 0) {
                                Button {
                                    InterleafHaptics.select()
                                    let willExpand = !isExpanded
                                    if willExpand && cachedLocalDiffs[commit.id] == nil {
                                        cachedLocalDiffs[commit.id] = Self.computeLeafDiff(before: prevSource, after: commit.source)
                                    }
                                    withAnimation(.spring(duration: 0.24, bounce: 0.1)) {
                                        if willExpand {
                                            expandedCommitIds.insert(commit.id)
                                        } else {
                                            expandedCommitIds.remove(commit.id)
                                        }
                                    }
                                } label: {
                                    HStack(alignment: .center, spacing: 10) {
                                        Image(systemName: "chevron.right")
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(p.inkFaint)
                                            .rotationEffect(.degrees(isExpanded ? 90 : 0))
                                            .frame(width: 14)

                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(commit.message)
                                                .font(InterleafFonts.ui(14, weight: .semibold))
                                                .foregroundStyle(p.ink)
                                                .multilineTextAlignment(.leading)

                                            HStack(spacing: 8) {
                                                Text(relativeTime(commit.timestampSec))
                                                    .font(InterleafFonts.mono(11))
                                                    .foregroundStyle(p.inkFaint)

                                                if let diff {
                                                    if diff.added > 0 {
                                                        Text("+\(diff.added)")
                                                            .font(InterleafFonts.mono(11, weight: .semibold))
                                                            .foregroundStyle(p.ok)
                                                            .monospacedDigit()
                                                    }
                                                    if diff.removed > 0 {
                                                        Text("−\(diff.removed)")
                                                            .font(InterleafFonts.mono(11, weight: .semibold))
                                                            .foregroundStyle(p.accentInk)
                                                            .monospacedDigit()
                                                    }
                                                    if diff.added == 0 && diff.removed == 0 {
                                                        Text("no diff")
                                                            .font(InterleafFonts.mono(10.5))
                                                            .foregroundStyle(p.inkFaint)
                                                    }
                                                }
                                            }
                                        }
                                        Spacer(minLength: 4)
                                    }
                                    .padding(13)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)

                                if isExpanded, let diff {
                                    Rectangle().fill(p.border.opacity(0.65)).frame(height: 0.5)

                                    if diff.lines.isEmpty {
                                        Text("No textual changes from previous entry.")
                                            .font(InterleafFonts.ui(12.5))
                                            .foregroundStyle(p.inkFaint)
                                            .padding(12)
                                    } else {
                                        ScrollView(.horizontal, showsIndicators: false) {
                                            VStack(alignment: .leading, spacing: 2) {
                                                ForEach(Array(diff.lines.prefix(28).enumerated()), id: \.offset) { _, line in
                                                    HStack(spacing: 6) {
                                                        Text(line.prefix)
                                                            .font(InterleafFonts.mono(11.5, weight: .bold))
                                                            .foregroundStyle(line.kind == .added ? p.ok : (line.kind == .removed ? p.accentInk : p.inkFaint))
                                                            .frame(width: 11, alignment: .center)
                                                        Text(line.text)
                                                            .font(InterleafFonts.mono(11.5))
                                                            .foregroundStyle(line.kind == .context ? p.inkSoft : p.ink)
                                                    }
                                                    .padding(.horizontal, 8)
                                                    .padding(.vertical, 2.5)
                                                    .frame(maxWidth: .infinity, alignment: .leading)
                                                    .background(
                                                        line.kind == .added
                                                            ? p.okSoft
                                                            : (line.kind == .removed ? p.accentSoft : Color.clear),
                                                        in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                    )
                                                }
                                                if diff.lines.count > 28 {
                                                    Text("… \(diff.lines.count - 28) more changed lines")
                                                        .font(InterleafFonts.mono(10.5))
                                                        .foregroundStyle(p.inkFaint)
                                                        .padding(.horizontal, 8)
                                                        .padding(.top, 4)
                                                }
                                            }
                                            .padding(10)
                                        }
                                        .background(p.sheetBg.opacity(0.65))
                                    }
                                }
                            }
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                        }
                    }
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            if store.coldBackupStatus?.connected == true {
                store.loadColdBackupHistory()
                if expandedCommitIds.isEmpty, let first = store.coldBackupCommits.first {
                    expandedCommitIds.insert("bk:\(first.sha)")
                    store.loadColdBackupDiff(for: first)
                }
            } else if expandedCommitIds.isEmpty, let first = store.commits.first {
                let prev = store.commits.count > 1 ? store.commits[1].source : ""
                if cachedLocalDiffs[first.id] == nil {
                    cachedLocalDiffs[first.id] = Self.computeLeafDiff(before: prev, after: first.source)
                }
                expandedCommitIds.insert(first.id)
            }
        }
        .onChange(of: store.coldBackupCommits) { _, commits in
            guard store.coldBackupStatus?.connected == true,
                  expandedCommitIds.isEmpty,
                  let first = commits.first else { return }
            expandedCommitIds.insert("bk:\(first.sha)")
            store.loadColdBackupDiff(for: first)
        }
    }

    private struct DiffLine {
        enum Kind { case added, removed, context }
        let kind: Kind
        let text: String
        var prefix: String {
            switch kind {
            case .added: return "+"
            case .removed: return "−"
            case .context: return " "
            }
        }
    }

    private struct LeafDiff {
        let lines: [DiffLine]
        let added: Int
        let removed: Int
    }

    private static func fromCompactDiff(_ compact: RouteBibleCompactDiff) -> LeafDiff {
        var out: [DiffLine] = []
        for hunk in compact.hunks {
            for line in hunk.lines {
                if line.text.trimmingCharacters(in: .whitespaces).isEmpty { continue }
                let kind: DiffLine.Kind =
                    line.kind == "add" ? .added : (line.kind == "del" ? .removed : .context)
                out.append(DiffLine(kind: kind, text: line.text))
            }
        }
        return LeafDiff(lines: out, added: compact.added, removed: compact.removed)
    }

    private static func computeLeafDiff(before: String, after: String) -> LeafDiff {
        let pair = InterleafFFI.prepareSemanticLeafDiffPair(before: before, after: after)
        let oldLines = pair.before.isEmpty ? [] : pair.before.components(separatedBy: "\n")
        let newLines = pair.after.isEmpty ? [] : pair.after.components(separatedBy: "\n")

        // Fast prefix/suffix trim before diffing middle slice so large studies stay < 2ms
        var prefix = 0
        let minLen = min(oldLines.count, newLines.count)
        while prefix < minLen && oldLines[prefix] == newLines[prefix] { prefix += 1 }
        var suffix = 0
        let maxSuffix = minLen - prefix
        while suffix < maxSuffix && oldLines[oldLines.count - 1 - suffix] == newLines[newLines.count - 1 - suffix] {
            suffix += 1
        }
        let oldMid = Array(oldLines[prefix..<(oldLines.count - suffix)])
        let newMid = Array(newLines[prefix..<(newLines.count - suffix)])
        if oldMid.isEmpty && newMid.isEmpty {
            return LeafDiff(lines: [], added: 0, removed: 0)
        }

        let diff = newMid.difference(from: oldMid)

        var removedIndices: Set<Int> = []
        var insertedIndices: Set<Int> = []
        for change in diff {
            switch change {
            case .remove(let offset, _, _): removedIndices.insert(offset)
            case .insert(let offset, _, _): insertedIndices.insert(offset)
            }
        }

        var out: [DiffLine] = []
        if prefix > 0 {
            let ctx = oldLines[prefix - 1]
            if !ctx.trimmingCharacters(in: .whitespaces).isEmpty {
                out.append(DiffLine(kind: .context, text: ctx))
            }
        }
        var o = 0
        var n = 0
        while o < oldMid.count || n < newMid.count {
            if o < oldMid.count && removedIndices.contains(o) {
                let t = oldMid[o]
                if !t.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(DiffLine(kind: .removed, text: t))
                }
                o += 1
            } else if n < newMid.count && insertedIndices.contains(n) {
                let t = newMid[n]
                if !t.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(DiffLine(kind: .added, text: t))
                }
                n += 1
            } else {
                let nearChange =
                    removedIndices.contains(o + 1) ||
                    insertedIndices.contains(n + 1) ||
                    (o > 0 && removedIndices.contains(o - 1)) ||
                    (n > 0 && insertedIndices.contains(n - 1))
                if nearChange, n < newMid.count {
                    let t = newMid[n]
                    if !t.trimmingCharacters(in: .whitespaces).isEmpty {
                        out.append(DiffLine(kind: .context, text: t))
                    }
                }
                o += 1
                n += 1
            }
        }
        if suffix > 0 {
            let ctx = oldLines[oldLines.count - suffix]
            if !ctx.trimmingCharacters(in: .whitespaces).isEmpty {
                out.append(DiffLine(kind: .context, text: ctx))
            }
        }
        return LeafDiff(lines: out, added: insertedIndices.count, removed: removedIndices.count)
    }

    @ViewBuilder
    private func statBox(_ label: String, count: Int, query: String, palette p: ThemePalette) -> some View {
        Button {
            InterleafHaptics.tap()
            store.openOmnibox(prefill: query)
        } label: {
            VStack(spacing: 2) {
                Text("\(count)")
                    .font(InterleafFonts.mono(16, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(p.ink)
                Text(label)
                    .font(InterleafFonts.ui(11, weight: .medium))
                    .foregroundStyle(p.inkFaint)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 11)
            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(count) \(label.lowercased())")
        .accessibilityHint("Search \(label.lowercased()) in Omnibox")
    }

    // MARK: - Skill Tab

    @ViewBuilder
    private func skillTab(palette p: ThemePalette) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Install globally into ~/.agents/skills/interleaf")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(p.ink)
                        Spacer()
                        Button {
                            UIPasteboard.general.string = StudyPresets.skillInstallCurl
                            copiedKind = "curl"
                            InterleafHaptics.success()
                            store.showToast("Copied install command")
                        } label: {
                            Image(systemName: copiedKind == "curl" ? "checkmark" : "doc.on.doc")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                                .frame(width: 32, height: 32)
                                .background(p.accentSoft, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Copy curl command")
                    }

                    Text(StudyPresets.skillInstallCurl)
                        .font(InterleafFonts.mono(11.5))
                        .foregroundStyle(ThemePalette.sumiInk)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(ThemePalette.sumiSurface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                }

                Text(store.skillMarkdown)
                    .font(InterleafFonts.mono(12))
                    .foregroundStyle(p.inkSoft)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            .padding(16)
        }
    }

    // MARK: - Import & Layer Bars

    @ViewBuilder
    private func pasteImportBar(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Paste study text (YouVersion, Logos, Markdown, CSV, JSON, .leaf)")
                .font(InterleafFonts.ui(12.5, weight: .semibold))
                .foregroundStyle(p.ink)

            TextEditor(text: $pasteDraft)
                .font(InterleafFonts.mono(12.5))
                .foregroundStyle(p.ink)
                .tint(p.accent)
                .focused($pasteFocused)
                .scrollContentBackground(.hidden)
                .frame(height: 96)
                .padding(8)
                .background(p.bg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .stroke(p.borderStrong, lineWidth: 1)
                )

            HStack(spacing: 8) {
                Button("Preview import") {
                    store.prepareImport(content: pasteDraft, filename: "pasted-study.txt")
                    pasteOpen = false
                }
                .font(InterleafFonts.ui(12.5, weight: .semibold))
                .foregroundStyle(p.bg)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(p.accent, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .buttonStyle(.plain)

                Button("Cancel") {
                    InterleafHaptics.soft()
                    pasteOpen = false
                    pasteDraft = ""
                }
                .font(InterleafFonts.ui(12.5, weight: .medium))
                .foregroundStyle(p.inkSoft)
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .background(p.subtle)
    }

    @ViewBuilder
    private func pendingImportBar(pending: PendingImportState, palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(pending.filename)
                    .font(InterleafFonts.ui(13, weight: .semibold))
                    .foregroundStyle(p.ink)
                Text(pending.format.uppercased())
                    .font(InterleafFonts.mono(10.5, weight: .semibold))
                    .foregroundStyle(p.accent)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(p.accentSoft, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                Spacer()
                Text(pending.summary)
                    .font(InterleafFonts.mono(11))
                    .foregroundStyle(p.inkSoft)
            }

            HStack(spacing: 8) {
                Button("Save as .leaf") { store.commitImportLayer() }
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.bg)
                    .padding(.horizontal, 11)
                    .frame(height: 32)
                    .background(p.accent, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .buttonStyle(.plain)

                Button("Merge primary") { store.commitImportMerge() }
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .background(p.bg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.borderStrong, lineWidth: 1))
                    .buttonStyle(.plain)

                if !store.isRouteBibleConnected {
                    Button("Replace") { store.commitImportReplace() }
                        .font(InterleafFonts.ui(12.5, weight: .medium))
                        .foregroundStyle(p.inkSoft)
                        .buttonStyle(.plain)
                }

                Spacer()

                Button("Cancel") {
                    InterleafHaptics.soft()
                    store.pendingImport = nil
                }
                    .font(InterleafFonts.ui(12.5, weight: .medium))
                    .foregroundStyle(p.inkFaint)
                    .buttonStyle(.plain)
            }
        }
        .padding(14)
        .background(p.subtle)
    }

    @ViewBuilder
    private func layersBar(palette p: ThemePalette) -> some View {
        let enabled = store.enabledLayers
        let effectivePrimary = store.isPrimaryEffectivelyEnabled
        let isPrimarySolo = effectivePrimary && enabled.isEmpty

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(".LEAF VIEWS (\(store.layers.count + 1))")
                    .font(InterleafFonts.ui(10.5, weight: .semibold))
                    .tracking(0.5)
                    .foregroundStyle(p.inkFaint)
                Spacer()
                Button {
                    InterleafHaptics.tap()
                    mergeSheetConfig = store.defaultMergeConfig()
                } label: {
                    Label("Merge…", systemImage: "arrow.triangle.merge")
                        .font(InterleafFonts.ui(11.5, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                }
                .buttonStyle(.plain)
            }

            VStack(spacing: 5) {
                // Personal study.leaf row
                HStack(spacing: 8) {
                    Button {
                        store.viewLeafSolo(id: ReaderStore.primaryLeafID)
                    } label: {
                        HStack(spacing: 6) {
                            Text(ReaderStore.primaryFileName)
                                .font(InterleafFonts.mono(12, weight: effectivePrimary ? .semibold : .medium))
                                .foregroundStyle(effectivePrimary ? p.ink : p.inkSoft)
                                .lineLimit(1)
                            Text("My notes")
                                .font(InterleafFonts.ui(11))
                                .foregroundStyle(p.inkFaint)
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if isPrimarySolo {
                        Text("VIEWING")
                            .font(InterleafFonts.mono(10, weight: .semibold))
                            .foregroundStyle(p.accentInk)
                            .padding(.horizontal, 6)
                    } else {
                        Button {
                            store.togglePrimaryOverlay()
                        } label: {
                            Text(effectivePrimary ? "Overlaid" : "Overlay")
                                .font(InterleafFonts.ui(11, weight: .semibold))
                                .foregroundStyle(effectivePrimary ? p.accentInk : p.inkSoft)
                                .padding(.horizontal, 8)
                                .frame(height: 24)
                                .background(
                                    effectivePrimary ? p.accentSoft : Color.clear,
                                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(effectivePrimary ? p.accent : p.borderStrong, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(p.bg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .stroke(effectivePrimary ? p.borderStrong : p.border, lineWidth: 1)
                )

                // Separate loaded .leaf files
                ForEach(store.layers) { layer in
                    let isLayerSolo = !effectivePrimary && layer.enabled && enabled.count == 1
                    HStack(spacing: 8) {
                        Button {
                            store.viewLeafSolo(id: layer.id)
                        } label: {
                            HStack {
                                Text(layer.name)
                                    .font(InterleafFonts.mono(12, weight: layer.enabled ? .semibold : .medium))
                                    .foregroundStyle(layer.enabled ? p.ink : p.inkSoft)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)

                        if isLayerSolo {
                            Text("VIEWING")
                                .font(InterleafFonts.mono(10, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                                .padding(.horizontal, 6)
                        } else {
                            Button {
                                store.toggleLayer(layer.id)
                            } label: {
                                Text(layer.enabled ? "Overlaid" : "Overlay")
                                    .font(InterleafFonts.ui(11, weight: .semibold))
                                    .foregroundStyle(layer.enabled ? p.accentInk : p.inkSoft)
                                    .padding(.horizontal, 8)
                                    .frame(height: 24)
                                    .background(
                                        layer.enabled ? p.accentSoft : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                                            .stroke(layer.enabled ? p.accent : p.borderStrong, lineWidth: 1)
                                    )
                            }
                            .buttonStyle(.plain)
                        }

                        Button {
                            store.removeLayer(layer.id)
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                                .frame(width: 24, height: 24)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove \(layer.name)")
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(p.bg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(layer.enabled ? p.borderStrong : p.border, lineWidth: 1)
                    )
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(p.subtle)
    }

    @ViewBuilder
    private func mergeLeafSheet(initial: ReaderStore.LeafMergeConfig, palette p: ThemePalette) -> some View {
        let cfg = Binding<ReaderStore.LeafMergeConfig>(
            get: { mergeSheetConfig ?? initial },
            set: { next in
                var adjusted = next
                if adjusted.sourceId == adjusted.targetId {
                    if let other = store.allLeafFiles.first(where: { $0.id != adjusted.sourceId }) {
                        adjusted.targetId = other.id
                    }
                }
                if adjusted.sourceId == ReaderStore.primaryLeafID {
                    adjusted.removeSource = false
                }
                mergeSheetConfig = adjusted
            }
        )
        let current = cfg.wrappedValue
        let preview = store.previewLeafMerge(current)
        let srcFile = store.allLeafFiles.first(where: { $0.id == current.sourceId })

        NavigationStack {
            Form {
                Section("Files") {
                    Picker("From (.leaf)", selection: cfg.sourceId) {
                        ForEach(store.allLeafFiles) { f in
                            Text(f.isPrimary ? "\(f.name) (primary)" : f.name).tag(f.id)
                        }
                    }
                    Picker("Into (.leaf)", selection: cfg.targetId) {
                        ForEach(store.allLeafFiles) { f in
                            Text(f.isPrimary ? "\(f.name) (primary)" : f.name).tag(f.id)
                        }
                    }
                }

                Section("Incoming Tags") {
                    Picker("Tag mode", selection: cfg.tagMode) {
                        Text("No tags").tag(ReaderStore.LeafMergeTagMode.none)
                        Text(store.sourceTagForFilename(srcFile?.name ?? "import.leaf")).tag(ReaderStore.LeafMergeTagMode.sourceTag)
                        Text("Custom").tag(ReaderStore.LeafMergeTagMode.custom)
                    }
                    .pickerStyle(.segmented)
                    if current.tagMode == .custom {
                        TextField("#youversion #sermon", text: cfg.customTag)
                            .font(InterleafFonts.mono(13))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                }

                Section("Merge Config") {
                    Toggle("Deduplicate identical artifacts", isOn: cfg.dedupe)
                    Picker("Order", selection: cfg.order) {
                        Text("Canonical").tag(OrderMode.canonical)
                        Text("Recent").tag(OrderMode.recent)
                        Text("Chronological").tag(OrderMode.chronological)
                    }
                    Toggle("Save as new separate .leaf", isOn: cfg.writeAsNewFile)
                    if current.writeAsNewFile {
                        TextField("merged-study.leaf", text: cfg.newFileName)
                            .font(InterleafFonts.mono(13))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    if current.sourceId != ReaderStore.primaryLeafID {
                        Toggle("Remove \(srcFile?.name ?? "source") after merge", isOn: cfg.removeSource)
                    }
                }

                if let preview {
                    Section("Preview") {
                        Text("\(preview.outputName) · \(preview.added) merged · \(preview.skippedDuplicates) duplicates skipped · \(preview.appliedTags.isEmpty ? "no added tags" : preview.appliedTags.joined(separator: " "))")
                            .font(InterleafFonts.mono(11.5))
                            .foregroundStyle(p.inkSoft)
                        Text(preview.combinedSource.split(separator: "\n", omittingEmptySubsequences: false).prefix(18).joined(separator: "\n"))
                            .font(InterleafFonts.mono(11.5))
                            .foregroundStyle(p.ink)
                    }
                }
            }
            .navigationTitle("Merge .leaf Files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { mergeSheetConfig = nil }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(current.writeAsNewFile ? "Create" : "Merge") {
                        store.executeLeafMerge(current)
                        mergeSheetConfig = nil
                    }
                    .disabled(preview == nil)
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
    }

    @ViewBuilder
    private func sectionHeader(_ text: String, palette p: ThemePalette) -> some View {
        Text(text)
            .font(InterleafFonts.ui(10.5, weight: .semibold))
            .tracking(0.6)
            .foregroundStyle(p.inkFaint)
    }

    private func relativeTime(_ timestampSec: Int) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(timestampSec))
        let rel = RelativeDateTimeFormatter()
        rel.unitsStyle = .abbreviated
        return rel.localizedString(for: date, relativeTo: Date())
    }

    private struct YouVersionServerConfigPayload: Decodable {
        let enabled: Bool
    }

    @MainActor
    private func refreshYouVersionConfig() async {
        guard let url = URL(string: "https://interleaf.bible/api/youversion/config") else { return }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 5
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return }
            let decoded = try JSONDecoder().decode(YouVersionServerConfigPayload.self, from: data)
            youVersionOAuthEnabled = decoded.enabled
        } catch {
            // Keep hidden quietly when offline or unavailable.
        }
    }
}
