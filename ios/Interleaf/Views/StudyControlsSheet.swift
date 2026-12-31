import PhotosUI
import SwiftUI
import VisionKit

/// Study Controls Sheet (`Display` | `Files` | `History` | `Skill`) with thumb-reachable bottom Liquid Glass tab bar.
struct StudyControlsSheet: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.interleafDesktopSheet) private var isDesktopSheet
    @Bindable var store: ReaderStore
    var canSplit: Bool = false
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
    @State private var mergeConfirmPresented = false
    @State private var importPickerPresented = false
    @State private var importSelectedLines: Set<Int> = []
    @State private var importPickKind: String = "all"
    @State private var importPickQuery: String = ""
    @State private var importTargetId: String = ReaderStore.primaryLeafID
    @State private var importExtraTag: String = ""
    @State private var importConfirmPresented = false
    @State private var exportSharePayload: ExportSharePayload?
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var documentScannerPresented = false
    @State private var apiKeyNameDraft: String = ""
    @State private var apiKeyScopeDraft: RouteBibleApiKeyScope = .propose
    @State private var connectExpanded: Bool = false
    @State private var connectTab: String = "keys"
    @FocusState private var pasteFocused: Bool
    @FocusState private var apiKeyNameFocused: Bool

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

                if let busy = store.ocrBusyMessage {
                    HStack(spacing: 10) {
                        ProgressView()
                            .controlSize(.small)
                            .tint(p.accent)
                        Text(busy)
                            .font(InterleafFonts.ui(13, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(p.subtle)
                }

                if pasteOpen {
                    pasteImportBar(palette: p)
                }

                if let pending = store.pendingImport {
                    pendingImportBar(pending: pending, palette: p)
                }

                // Tab Body
                switch store.controlsTab {
                case .display:
                    DisplaySettingsContent(
                        store: store,
                        canSplit: canSplit,
                        showHistoryRow: false
                    )
                case .files:
                    filesTab(palette: p)
                case .history:
                    historyTab(palette: p)
                case .skill:
                    skillTab(palette: p)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                SheetBottomTabBar(
                    selection: $store.controlsTab,
                    palette: p,
                    options: ControlsTab.allCases.map { tab in
                        (tab, { Text(tab.rawValue) })
                    }
                )
            }
            .background(p.sheetBg.ignoresSafeArea())
            .navigationTitle(store.controlsTab == .display ? "Display" : "Study")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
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

                    if isDesktopSheet {
                        Button {
                            InterleafHaptics.soft()
                            store.openPanel = .none
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                        }
                        .accessibilityLabel("Close study controls")
                    }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        InterleafHaptics.soft()
                        pasteFocused = false
                        apiKeyNameFocused = false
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
            set: { if !$0 { mergeSheetConfig = nil; mergeConfirmPresented = false } }
        )) {
            if let cfg = mergeSheetConfig {
                mergeLeafSheet(initial: cfg, palette: p)
                    .presentationBackground(p.sheetBg)
                    .preferredColorScheme(store.theme.colorScheme)
                    .tint(p.accent)
            }
        }
        .sheet(isPresented: $importPickerPresented) {
            if let pending = store.pendingImport {
                importPickSheet(pending: pending, palette: p)
                    .presentationBackground(p.sheetBg)
                    .preferredColorScheme(store.theme.colorScheme)
                    .tint(p.accent)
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
        .fullScreenCover(isPresented: $documentScannerPresented) {
            DocumentScannerSheet(
                onScanned: { pages in
                    documentScannerPresented = false
                    let name = pages.count == 1 ? "scanned-page.jpg" : "\(pages.count) scanned pages"
                    store.importScannedImages(pages, filename: name, preferConvertPreview: store.viewMode.showsRaw)
                },
                onCancel: {
                    documentScannerPresented = false
                }
            )
            .ignoresSafeArea()
        }
        .onChange(of: selectedPhotoItems) { _, items in
            guard !items.isEmpty else { return }
            let picked = items
            selectedPhotoItems = []
            Task { @MainActor in
                var datas: [Data] = []
                for item in picked {
                    if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                        datas.append(data)
                    }
                }
                guard !datas.isEmpty else {
                    store.importError = "Could not load selected photo."
                    InterleafHaptics.warning()
                    return
                }
                let name = datas.count == 1 ? "photo-note.png" : "\(datas.count) photos"
                store.importScannedImages(datas, filename: name, preferConvertPreview: store.viewMode.showsRaw)
            }
        }
    }

    // MARK: - Files Tab

    @ViewBuilder
    private func routeBibleAccountSection(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("route.bible", palette: p)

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

                    connectDisclosureRow(palette: p)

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
    private func connectDisclosureRow(palette p: ThemePalette) -> some View {
        Rectangle()
            .fill(p.border.opacity(0.65))
            .frame(height: 0.5)

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    InterleafHaptics.soft()
                    connectExpanded.toggle()
                    if connectExpanded {
                        if connectTab == "email" {
                            store.loadEmailIngest()
                        } else {
                            store.loadApiKeys()
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "link")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                        Text("Connect")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(p.ink)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(p.inkFaint)
                            .rotationEffect(.degrees(connectExpanded ? 90 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if connectExpanded {
                    Button {
                        if connectTab == "email" {
                            store.loadEmailIngest(force: true)
                        } else {
                            store.loadApiKeys(force: true)
                        }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(p.inkFaint)
                    }
                    .buttonStyle(.plain)
                    .disabled(connectTab == "email" ? store.emailIngestLoading : store.apiKeysLoading)
                    .accessibilityLabel(connectTab == "email" ? "Refresh email activity" : "Refresh integrations")
                }
            }

            if connectExpanded {
                HStack(spacing: 4) {
                    connectTabButton(id: "keys", label: "Apps & Keys", palette: p)
                    connectTabButton(id: "email", label: "Email", palette: p)
                    Spacer(minLength: 0)
                }

                if connectTab == "email" {
                    emailIngestBody(palette: p)
                } else {
                    apiKeysBody(palette: p)
                }
            }
        }
    }

    @ViewBuilder
    private func connectTabButton(id: String, label: String, palette p: ThemePalette) -> some View {
        let active = connectTab == id
        Button {
            InterleafHaptics.soft()
            connectTab = id
            if id == "email" {
                store.loadEmailIngest()
            } else {
                store.loadApiKeys()
            }
        } label: {
            Text(label)
                .font(InterleafFonts.ui(11.5, weight: active ? .semibold : .medium))
                .foregroundStyle(active ? p.ink : p.inkFaint)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(active ? p.subtle : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func emailIngestBody(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let email = store.emailIngestStatus, email.enabled {
                if let addr = email.address, !addr.isEmpty {
                    HStack(spacing: 4) {
                        Button {
                            store.copyEmailIngestAddress()
                        } label: {
                            Text(addr)
                                .font(InterleafFonts.mono(11.5, weight: .regular))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Copy Email-to-.leaf address")

                        Button {
                            store.copyEmailIngestAddress()
                        } label: {
                            Image(systemName: "doc.on.doc")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Copy address")

                        Button {
                            openEmailCompose(address: addr)
                        } label: {
                            Image(systemName: "paperplane")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Open in Mail")

                        Button {
                            shareEmailContactCard(address: addr)
                        } label: {
                            Image(systemName: "person.crop.circle.badge.plus")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Save Contact")

                        Button {
                            store.enableOrRotateEmailIngest()
                        } label: {
                            Image(systemName: "arrow.triangle.2.circlepath")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                        .disabled(store.emailIngestBusy)
                        .accessibilityLabel("Rotate address")

                        Button {
                            store.disableEmailIngest()
                        } label: {
                            Image(systemName: "trash")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                        .disabled(store.emailIngestBusy)
                        .accessibilityLabel("Disable Email-to-.leaf")
                    }
                    .padding(.leading, 8)
                    .padding(.trailing, 4)
                    .padding(.vertical, 3)
                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                } else {
                    HStack(spacing: 8) {
                        Text("Inbound Email Routing not configured")
                            .font(InterleafFonts.ui(12))
                            .foregroundStyle(p.inkFaint)
                        Spacer(minLength: 4)
                        Button("Disable") {
                            store.disableEmailIngest()
                        }
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                        .buttonStyle(.plain)
                    }
                }

                if let latest = email.recent.first {
                    let badgeText: String = {
                        if latest.status == "ingested" {
                            return latest.added > 0 ? "+\(latest.added)" : "saved"
                        }
                        if latest.status == "duplicate" {
                            return "dup"
                        }
                        return latest.detail ?? latest.status
                    }()
                    HStack(spacing: 6) {
                        Text(formatShortEmailAge(latest.at))
                            .font(InterleafFonts.mono(11))
                            .monospacedDigit()
                            .foregroundStyle(p.inkFaint)
                        Text(latest.subject.isEmpty ? "Email" : latest.subject)
                            .font(InterleafFonts.ui(11.5))
                            .foregroundStyle(p.inkSoft)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text(badgeText)
                            .font(InterleafFonts.mono(11, weight: latest.status == "ingested" ? .semibold : .regular))
                            .foregroundStyle(
                                latest.status == "ingested" ? p.ok : (latest.status == "duplicate" ? p.inkFaint : p.accentInk)
                            )
                            .lineLimit(1)
                    }
                }
            } else {
                HStack(spacing: 8) {
                    Text("Email-to-.leaf")
                        .font(InterleafFonts.ui(12, weight: .medium))
                        .foregroundStyle(p.inkSoft)
                    Spacer(minLength: 4)
                    if store.emailIngestLoading {
                        Text("Loading…")
                            .font(InterleafFonts.ui(12))
                            .foregroundStyle(p.inkFaint)
                    } else if store.emailIngestStatus == nil || store.emailIngestStatus?.configured == true {
                        Button {
                            store.enableOrRotateEmailIngest()
                        } label: {
                            Text(store.emailIngestBusy ? "Enabling…" : "Enable")
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(p.accentSoft, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .disabled(store.emailIngestBusy)
                    } else {
                        Text("Unavailable")
                            .font(InterleafFonts.ui(12))
                            .foregroundStyle(p.inkFaint)
                    }
                }
            }

            if let err = store.emailIngestError {
                Text(err)
                    .font(InterleafFonts.ui(11.5))
                    .foregroundStyle(p.accentInk)
            }
        }
    }

    @ViewBuilder
    private func apiKeysBody(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                TextField("App name", text: $apiKeyNameDraft)
                    .textFieldStyle(.plain)
                    .font(InterleafFonts.ui(12.5))
                    .foregroundStyle(p.ink)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($apiKeyNameFocused)
                    .submitLabel(.done)
                    .onSubmit {
                        let name = apiKeyNameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !name.isEmpty else { return }
                        store.createApiKey(name: name, scope: apiKeyScopeDraft)
                        apiKeyNameDraft = ""
                        apiKeyNameFocused = false
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 30)
                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 7, style: .continuous))

                Menu {
                    ForEach(RouteBibleApiKeyScope.allCases) { scope in
                        Button {
                            apiKeyScopeDraft = scope
                        } label: {
                            if apiKeyScopeDraft == scope {
                                Label(scope.label, systemImage: "checkmark")
                            } else {
                                Text(scope.label)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(apiKeyScopeDraft.label)
                            .font(InterleafFonts.ui(12, weight: .semibold))
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 9.5, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                    .padding(.horizontal, 8)
                    .frame(height: 30)
                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                }

                let canCreate = !apiKeyNameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.apiKeysBusy
                Button {
                    let name = apiKeyNameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                    store.createApiKey(name: name, scope: apiKeyScopeDraft)
                    apiKeyNameDraft = ""
                    apiKeyNameFocused = false
                } label: {
                    Text(store.apiKeysBusy ? "…" : "Create")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(canCreate ? p.onAccent : p.inkFaint)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(canCreate ? p.accent : p.subtle, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(!canCreate)
            }

            if let token = store.apiKeyCreatedToken {
                HStack(spacing: 4) {
                    Button {
                        store.copyCreatedApiKey()
                    } label: {
                        Text(token)
                            .font(InterleafFonts.mono(11.5))
                            .foregroundStyle(p.ink)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Copy created API key")

                    Button {
                        store.copyCreatedApiKey()
                    } label: {
                        Image(systemName: "doc.on.doc")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(p.ok)
                            .frame(width: 26, height: 26)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Copy API key")

                    Button {
                        store.dismissCreatedApiKey()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 26, height: 26)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Dismiss API key")
                }
                .padding(.leading, 8)
                .padding(.trailing, 4)
                .padding(.vertical, 3)
                .background(p.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(p.ok.opacity(0.6), lineWidth: 1)
                )
            }

            if !store.apiKeys.isEmpty {
                VStack(spacing: 0) {
                    ForEach(store.apiKeys) { key in
                        HStack(spacing: 6) {
                            Text(key.name)
                                .font(InterleafFonts.mono(11.5))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Text(key.isApiKey ? "Key" : "OAuth")
                                .font(InterleafFonts.mono(10, weight: .semibold))
                                .foregroundStyle(key.isApiKey ? p.inkFaint : p.ai)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(key.isApiKey ? p.subtle : p.aiSoft, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            Spacer(minLength: 4)
                            Text(key.scopeLabel)
                                .font(InterleafFonts.mono(10.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(p.subtle, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            if key.isApiKey {
                                Button {
                                    store.updateApiKey(id: key.id, rotate: true)
                                } label: {
                                    Image(systemName: "arrow.triangle.2.circlepath")
                                        .font(.system(size: 11.5, weight: .medium))
                                        .foregroundStyle(p.inkSoft)
                                        .frame(width: 24, height: 24)
                                }
                                .buttonStyle(.plain)
                                .disabled(store.apiKeysBusy)
                                .accessibilityLabel("Rotate \(key.name)")
                            }
                            Button {
                                store.revokeApiKey(id: key.id)
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(p.inkSoft)
                                    .frame(width: 24, height: 24)
                            }
                            .buttonStyle(.plain)
                            .disabled(store.apiKeysBusy)
                            .accessibilityLabel("Revoke \(key.name)")
                        }
                        .padding(.vertical, 5)
                    }
                }
            }

            if let err = store.apiKeysError {
                Text(err)
                    .font(InterleafFonts.ui(11.5))
                    .foregroundStyle(p.accentInk)
            }
        }
    }

    private func openEmailCompose(address: String) {
        var comps = URLComponents()
        comps.scheme = "mailto"
        comps.path = address
        comps.queryItems = [URLQueryItem(name: "subject", value: "Study Notes")]
        guard let url = comps.url else { return }
        InterleafHaptics.tap()
        UIApplication.shared.open(url)
    }

    private func shareEmailContactCard(address: String) {
        let vcard = [
            "BEGIN:VCARD",
            "VERSION:3.0",
            "FN:Interleaf",
            "EMAIL;TYPE=INTERNET:\(address)",
            "NOTE:Email Bible notes, scans, voice memos, text PDFs, or .leaf files. Add +tag before @ or #tag in Subject.",
            "END:VCARD",
            "",
        ].joined(separator: "\r\n")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("Interleaf.vcf")
        do {
            try vcard.write(to: url, atomically: true, encoding: .utf8)
            InterleafHaptics.soft()
            exportSharePayload = ExportSharePayload(url: url)
        } catch {
            InterleafHaptics.warning()
            store.showToast("Could not prepare Contact card")
        }
    }

    private func formatShortEmailAge(_ unixSec: Int) -> String {
        let diff = max(0, Int(Date().timeIntervalSince1970) - unixSec)
        if diff < 60 { return "now" }
        if diff < 3600 { return "\(diff / 60)m" }
        if diff < 86_400 { return "\(diff / 3600)h" }
        return "\(diff / 86_400)d"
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
                    sectionHeader("Import", palette: p)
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
                    HStack(spacing: 8) {
                        PhotosPicker(
                            selection: $selectedPhotoItems,
                            maxSelectionCount: 8,
                            matching: .images
                        ) {
                            HStack(spacing: 6) {
                                Image(systemName: "photo")
                                    .font(.system(size: 13))
                                Text("Scan photo")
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

                        if VNDocumentCameraViewController.isSupported {
                            Button {
                                InterleafHaptics.tap()
                                documentScannerPresented = true
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "doc.viewfinder")
                                        .font(.system(size: 13))
                                    Text("Scan page")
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
                    }
                    Button {
                        InterleafHaptics.tap()
                        store.pendingSheetAction = .openSpaces(tab: .library)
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
                    Text("Supports .leaf, stamped .png & .pdf files, Logos, YouVersion, bible-rs, Olive Tree CSV, Obsidian/Markdown, HTML, TSK, route.bible, and JSON.")
                        .font(InterleafFonts.ui(12))
                        .foregroundStyle(p.inkFaint)
                }

                // Share & Export (export menu + unified Engrave studio)
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader("Share & Export", palette: p)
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
                                Text("Export…")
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
                        .accessibilityLabel("Export study file")

                        Button {
                            InterleafHaptics.tap()
                            store.openEngraver(chapter: store.currentChapter)
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "photo.artframe")
                                    .font(.system(size: 13))
                                Text("Engrave")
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
                        .accessibilityLabel("Engrave passage, notes, or Scripture Label")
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
                    sectionHeader("History", palette: p)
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
                                            withAnimation(InterleafMotion.snap) {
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
                                    withAnimation(InterleafMotion.snap) {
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
            Text("Paste study text or rough notes (YouVersion, Logos, Markdown, CSV, .leaf)")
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
                Text(pending.format)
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
                Button("Open as space") { store.commitImportLayer() }
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.bg)
                    .padding(.horizontal, 11)
                    .frame(height: 32)
                    .background(p.accent, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .buttonStyle(.plain)

                Button("Pick annotations…") {
                    importSelectedLines = []
                    importPickKind = "all"
                    importPickQuery = ""
                    importTargetId = ReaderStore.primaryLeafID
                    importExtraTag = pending.tag
                    importConfirmPresented = false
                    importPickerPresented = true
                }
                .font(InterleafFonts.ui(12.5, weight: .semibold))
                .foregroundStyle(p.ink)
                .padding(.horizontal, 10)
                .frame(height: 32)
                .background(p.bg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.borderStrong, lineWidth: 1))
                .buttonStyle(.plain)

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
    private func importPickSheet(pending: PendingImportState, palette p: ThemePalette) -> some View {
        let parsed = store.selectableAnnotations(in: pending.leafSource)
        let q = importPickQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let visible = parsed.items.filter { item in
            if importPickKind != "all" && item.kind != importPickKind { return false }
            if !q.isEmpty && !item.searchText.contains(q) { return false }
            return true
        }
        let editableTargets: [(id: String, label: String, source: String)] =
            [(ReaderStore.primaryLeafID, "\(ReaderStore.primaryFileName) (My notes)", store.source)]
            + store.layers.filter(\.isEditable).map { ($0.id, $0.name, $0.source) }
        let activeTarget = editableTargets.first(where: { $0.id == importTargetId }) ?? editableTargets[0]
        let targetBy = InterleafFFI.parseDocument(activeTarget.source).header.by
        let diffAuthor: Bool = {
            let s = (parsed.by ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let t = (targetBy ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !s.isEmpty && s != "human:reader" && s != t
        }()
        let selectedCount = importSelectedLines.count
        let countWord = selectedCount == 1 ? "annotation" : "annotations"
        let kinds: [(String, String)] = [
            ("all", "All"),
            ("note", "Notes"),
            ("mark", "Marks"),
            ("xref", "Cross-refs"),
            ("read", "Reads"),
            ("chain", "Chains"),
            ("rule", "Rules"),
        ].filter { id, _ in id == "all" || parsed.items.contains(where: { $0.kind == id }) }

        NavigationStack {
            List {
                Section {
                    Picker("Into", selection: $importTargetId) {
                        ForEach(editableTargets, id: \.id) { t in
                            Text(t.label).tag(t.id)
                        }
                    }
                    TextField("Optional #tag (leave blank for none)", text: $importExtraTag)
                        .font(InterleafFonts.mono(13))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if diffAuthor, let srcBy = parsed.by {
                        Text("Original attribution (\(srcBy)) is preserved on imported annotations.")
                            .font(InterleafFonts.ui(12))
                            .foregroundStyle(p.inkSoft)
                    }
                }

                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 12) {
                            ForEach(kinds, id: \.0) { id, label in
                                let cnt = id == "all" ? parsed.items.count : parsed.items.filter { $0.kind == id }.count
                                Button {
                                    importPickKind = id
                                } label: {
                                    Text("\(label) \(cnt)")
                                        .font(InterleafFonts.ui(13, weight: importPickKind == id ? .semibold : .regular))
                                        .foregroundStyle(importPickKind == id ? p.accent : p.inkSoft)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    HStack {
                        Button("Select visible (\(visible.count))") {
                            for item in visible { importSelectedLines.insert(item.line) }
                        }
                        .font(InterleafFonts.ui(12.5, weight: .semibold))
                        .foregroundStyle(p.accent)
                        .buttonStyle(.plain)
                        .disabled(visible.isEmpty)
                        Spacer()
                        if !importSelectedLines.isEmpty {
                            Button("Clear") { importSelectedLines.removeAll() }
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .buttonStyle(.plain)
                        }
                    }
                }

                Section("Annotations (\(selectedCount) selected)") {
                    ForEach(visible.prefix(150)) { item in
                        let checked = importSelectedLines.contains(item.line)
                        Button {
                            if checked {
                                importSelectedLines.remove(item.line)
                            } else {
                                importSelectedLines.insert(item.line)
                            }
                            InterleafHaptics.select()
                        } label: {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: checked ? "checkmark.square.fill" : "square")
                                    .font(.system(size: 16))
                                    .foregroundStyle(checked ? p.accent : p.inkFaint)
                                    .padding(.top, 2)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(item.refLabel)
                                            .font(InterleafFonts.mono(12, weight: .semibold))
                                            .foregroundStyle(p.ink)
                                        Text(item.kind)
                                            .font(InterleafFonts.mono(10, weight: .semibold))
                                            .foregroundStyle(p.inkFaint)
                                        if let date = item.date, item.kind != "read" {
                                            Spacer()
                                            Text(date)
                                                .font(InterleafFonts.mono(10.5))
                                                .foregroundStyle(p.inkFaint)
                                        }
                                    }
                                    if !item.summary.isEmpty {
                                        Text(item.summary)
                                            .font(InterleafFonts.ui(13.5))
                                            .foregroundStyle(p.ink)
                                            .lineLimit(3)
                                    }
                                    if !item.tags.isEmpty {
                                        Text(item.tags.joined(separator: " "))
                                            .font(InterleafFonts.mono(11))
                                            .foregroundStyle(p.accentInk)
                                    }
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .searchable(text: $importPickQuery, prompt: "Filter by passage, text, or #tag")
            .navigationTitle("Pick Annotations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { importPickerPresented = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Import (\(selectedCount))") {
                        importConfirmPresented = true
                    }
                    .disabled(selectedCount == 0)
                }
            }
            .confirmationDialog(
                "Add \(selectedCount) \(countWord) into \(activeTarget.label)?",
                isPresented: $importConfirmPresented,
                titleVisibility: .visible
            ) {
                Button("Confirm import") {
                    let extra = importExtraTag
                        .split(whereSeparator: { $0.isWhitespace || $0 == "," })
                        .map(String.init)
                    store.commitImportSelected(
                        lines: Array(importSelectedLines).sorted(),
                        targetId: activeTarget.id,
                        extraTags: extra
                    )
                    importPickerPresented = false
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(diffAuthor && parsed.by != nil
                    ? "Original author (\(parsed.by!)) will stay attached on imported items."
                    : "Selected annotations will be merged cleanly with deduplication.")
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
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
        let dstFile = store.allLeafFiles.first(where: { $0.id == current.targetId })
        let srcBy = srcFile.flatMap { InterleafFFI.parseDocument($0.source).header.by }
        let dstBy = dstFile.flatMap { InterleafFFI.parseDocument($0.source).header.by }
        let diffAuthor: Bool = {
            let s = (srcBy ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let t = (dstBy ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !s.isEmpty && s != "human:reader" && s != t
        }()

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
                    if diffAuthor, let srcBy {
                        Text("Different author (\(srcBy)) — keeping files as separate spaces avoids blending authors. Original attribution stays on merged items.")
                            .font(InterleafFonts.ui(12))
                            .foregroundStyle(p.inkSoft)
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
                        Text("\(preview.outputName): \(preview.added) merged, \(preview.skippedDuplicates) duplicates skipped, \(preview.appliedTags.isEmpty ? "no added tags" : preview.appliedTags.joined(separator: " "))")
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
                    Button(current.writeAsNewFile ? "Create" : "Merge…") {
                        if current.writeAsNewFile {
                            store.executeLeafMerge(current)
                            mergeSheetConfig = nil
                        } else {
                            mergeConfirmPresented = true
                        }
                    }
                    .disabled(preview == nil)
                }
            }
            .confirmationDialog(
                "Modify \(preview?.outputName ?? "target") in place?",
                isPresented: $mergeConfirmPresented,
                titleVisibility: .visible
            ) {
                Button("Confirm merge") {
                    store.executeLeafMerge(current)
                    mergeSheetConfig = nil
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                if let preview {
                    Text("\(preview.added) annotations merged, \(preview.skippedDuplicates) duplicates skipped.")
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

/// Native iOS VisionKit multi-page document camera for offline on-device handwriting/Bible page capture.
private struct DocumentScannerSheet: UIViewControllerRepresentable {
    let onScanned: ([Data]) -> Void
    let onCancel: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onScanned: onScanned, onCancel: onCancel)
    }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let vc = VNDocumentCameraViewController()
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ uiViewController: VNDocumentCameraViewController, context: Context) {}

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let onScanned: ([Data]) -> Void
        let onCancel: () -> Void

        init(onScanned: @escaping ([Data]) -> Void, onCancel: @escaping () -> Void) {
            self.onScanned = onScanned
            self.onCancel = onCancel
        }

        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            onCancel()
        }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
            onCancel()
        }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            var pages: [Data] = []
            for idx in 0..<scan.pageCount {
                let img = scan.imageOfPage(at: idx)
                if let jpeg = img.jpegData(compressionQuality: 0.9) {
                    pages.append(jpeg)
                }
            }
            if pages.isEmpty {
                onCancel()
            } else {
                onScanned(pages)
            }
        }
    }
}
