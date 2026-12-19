import SwiftUI
import UniformTypeIdentifiers

/// Main Reader shell composing Layer 0 (Book), Layer 0B (Raw `.leaf`),
/// iOS 26 Liquid Glass Floating Pill + Sibling FAB, native iOS Sheets (Chapter, Display, Passage, Controls),
/// and the Sumi-Capped Omnibox.
struct RootReaderView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State var store = ReaderStore()
    @State private var fileImporterPresented = false
    @State private var pendingFileImporter = false
    @State private var keyboardVisible = false
    @State private var dockHiddenByScroll = false
    @State private var passageDetent: PresentationDetent = .medium
    @State private var displayDetent: PresentationDetent = .height(475)
    @State private var spacesDetent: PresentationDetent = .medium
    @State private var chapterBooksDetent: PresentationDetent = .medium
    @State private var chapterLargeBookDetent: PresentationDetent = .large

    var body: some View {
        let p = store.palette
        let isDockHidden = dockHiddenByScroll || keyboardVisible || store.selection != nil || store.openPanel != .none || store.engraveRequest != nil

        ZStack(alignment: .bottom) {
            // Layer 0 / 0B — Book Reader or Full-Page Raw `.leaf`
            Group {
                if store.viewMode == .reader {
                    ReaderStreamView(
                        store: store,
                        dockHidden: $dockHiddenByScroll,
                        onOpenImport: { fileImporterPresented = true }
                    )
                } else {
                    RawWorkspaceView(
                        store: store,
                        dockHidden: $dockHiddenByScroll,
                        keyboardVisible: keyboardVisible
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(p.bg.ignoresSafeArea())

            // Liquid Glass Confirmation Toast
            if let toast = store.toastMessage {
                VStack {
                    Text(toast)
                        .font(InterleafFonts.ui(13, weight: .semibold))
                        .foregroundStyle(p.ink)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.top, store.viewMode == .raw ? 56 : 10)
                    Spacer()
                }
                .transition(.move(edge: .top).combined(with: .opacity))
                .allowsHitTesting(false)
            }

            // Layer 0 — Floating Liquid Glass Pill + Sibling Reader/Raw FAB
            // Kept mounted so the Liquid Glass surface stays composited across smooth GPU transitions.
            FloatingDockView(store: store)
                .offset(y: isDockHidden ? 96 : 0)
                .scaleEffect(isDockHidden ? 0.94 : 1.0, anchor: .bottom)
                .opacity(isDockHidden ? 0 : 1)
                .allowsHitTesting(!isDockHidden)
                .accessibilityHidden(isDockHidden)
                .animation(
                    isDockHidden
                        ? .smooth(duration: 0.28)
                        : .spring(duration: 0.38, bounce: 0.14),
                    value: isDockHidden
                )
        }
        .onChange(of: store.streamEpoch) { _, _ in
            dockHiddenByScroll = false
        }
        .onChange(of: store.viewMode) { _, _ in
            dockHiddenByScroll = false
        }
        .onChange(of: store.openPanel) { _, newPanel in
            if newPanel == .none {
                dockHiddenByScroll = false
            }
        }
        .preferredColorScheme(store.theme.colorScheme)
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "interleaf-ref", let host = url.host, !host.isEmpty {
                let canon = host.removingPercentEncoding ?? host
                InterleafHaptics.tap()
                store.jumpToRef(canon)
                return .handled
            }
            return .systemAction
        })
        .onAppear {
            InterleafHaptics.warmUp()
            #if DEBUG
            applyDebugPreviewArgsIfPresent()
            #endif
        }
        .onChange(of: scenePhase) { _, newPhase in
            switch newPhase {
            case .background:
                store.flushAccountSync()
            case .active:
                store.refreshAccountConnectionIfNeeded()
                if !store.corpus.isFullCorpusLoaded {
                    store.corpus.loadFullCorpusIfNeeded()
                }
            default:
                break
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            withAnimation(.easeOut(duration: 0.2)) {
                keyboardVisible = true
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            withAnimation(.easeOut(duration: 0.2)) {
                keyboardVisible = false
            }
        }
        .onChange(of: store.corpus.revision) { _, _ in
            store.syncCorpusRevisionIfNeeded()
        }
        // Layer 1 — Book & Chapter Navigation Sheet
        .background(
            Color.clear
                .sheet(
                    isPresented: Binding(
                        get: { store.openPanel == .chapter },
                        set: {
                            if !$0 && store.openPanel == .chapter {
                                store.openPanel = .none
                                store.chapterPickerBook = nil
                                chapterBooksDetent = .medium
                                chapterLargeBookDetent = .large
                            }
                        }
                    ),
                    onDismiss: {
                        handleSheetDismissed()
                    }
                ) {
                    ChapterPickerSheetView(store: store)
                        .presentationDetents(chapterPickerDetents, selection: chapterPickerDetentSelection)
                        .presentationDragIndicator(.visible)
                        .presentationCornerRadius(22)
                }
        )
        // Layer 1 — Display Settings (`Aa`) Sheet
        .background(
            Color.clear
                .sheet(
                    isPresented: Binding(
                        get: { store.openPanel == .display },
                        set: {
                            if !$0 && store.openPanel == .display {
                                store.openPanel = .none
                                displayDetent = .height(475)
                            }
                        }
                    ),
                    onDismiss: {
                        handleSheetDismissed()
                    }
                ) {
                    DisplaySettingsSheetView(store: store, detent: $displayDetent)
                        .presentationDetents([.height(475), .large], selection: $displayDetent)
                        .presentationDragIndicator(.visible)
                        .presentationCornerRadius(22)
                }
        )
        // Layer 1 — Focused Passage Modal (Study + Auto-Expanded Compare)
        .background(
            Color.clear
                .sheet(
                    item: Binding(
                        get: { store.selection },
                        set: {
                            if $0 == nil {
                                store.clearSelection()
                                passageDetent = .medium
                            }
                        }
                    ),
                    onDismiss: {
                        passageDetent = .medium
                        handleSheetDismissed()
                    }
                ) { sel in
                    PassageSheetView(store: store, selection: sel, detent: $passageDetent)
                        .presentationDetents([.medium, .fraction(0.76), .large], selection: $passageDetent)
                        .presentationDragIndicator(.visible)
                        .presentationCornerRadius(22)
                }
        )
        // Layer 1 — Study Controls Sheet (Files, History, JSON, Skill)
        .background(
            Color.clear
                .sheet(
                    isPresented: Binding(
                        get: { store.openPanel == .controls },
                        set: { if !$0 && store.openPanel == .controls { store.openPanel = .none } }
                    ),
                    onDismiss: {
                        handleSheetDismissed()
                    }
                ) {
                    StudyControlsSheet(store: store) {
                        fileImporterPresented = true
                    }
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
                    .presentationCornerRadius(22)
                }
        )
        // Layer 1 — Native Search / Omnibox Sheet (matches Books, Display, Passage, Study sheets)
        .background(
            Color.clear
                .sheet(
                    isPresented: Binding(
                        get: { store.openPanel == .omnibox },
                        set: {
                            if !$0 && store.openPanel == .omnibox {
                                store.filterPickerOpen = false
                                store.openPanel = .none
                            }
                        }
                    ),
                    onDismiss: {
                        handleSheetDismissed()
                    }
                ) {
                    OmniboxView(store: store)
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                        .presentationCornerRadius(22)
                }
        )
        // Layer 1 — Dedicated Miniature Docs & Help Sheet
        .background(docsSheetHost)
        // Layer 1 — Unified Searchable Spaces & Open `.leaf` Library Sheet
        .background(spacesSheetHost)
        // Layer 1 — Native Washi Note Engraver Sheet
        .background(
            Color.clear
                .sheet(
                    item: Binding(
                        get: { store.engraveRequest },
                        set: { if $0 == nil { store.engraveRequest = nil } }
                    ),
                    onDismiss: {
                        handleSheetDismissed()
                    }
                ) { req in
                    EngraverSheetView(store: store, request: req)
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                        .presentationCornerRadius(22)
                }
        )
        // Native iOS Files Importer (supports .leaf, engraved .png, .txt, .md, .html, .csv, .json)
        .fileImporter(
            isPresented: $fileImporterPresented,
            allowedContentTypes: [.plainText, .html, .commaSeparatedText, .json, .png, .data],
            allowsMultipleSelection: false
        ) { result in
            switch result {
            case .success(let urls):
                guard let url = urls.first else { return }
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                let rawData = try? Data(contentsOf: url)
                if let rawData, PngLeafMeta.isPng(rawData) {
                    store.controlsTab = .files
                    store.openPanel = .controls
                    if let embeddedLeaf = PngLeafMeta.extractLeaf(from: rawData) {
                        let baseName = url.deletingPathExtension().lastPathComponent
                        store.prepareImport(content: embeddedLeaf, filename: "\(baseName).leaf")
                    } else {
                        store.importError = "\"\(url.lastPathComponent)\" is a PNG image without embedded Interleaf .leaf metadata."
                        InterleafHaptics.warning()
                    }
                } else if let rawData, let content = String(data: rawData, encoding: .utf8) {
                    store.controlsTab = .files
                    store.openPanel = .controls
                    store.prepareImport(content: content, filename: url.lastPathComponent)
                } else {
                    store.importError = "Could not read \"\(url.lastPathComponent)\" as UTF-8 text or an engraved Interleaf PNG."
                    InterleafHaptics.warning()
                    store.controlsTab = .files
                    store.openPanel = .controls
                }
            case .failure(let err):
                store.importError = err.localizedDescription
                InterleafHaptics.warning()
            }
        }
    }

    #if DEBUG
    private func applyDebugPreviewArgsIfPresent() {
        let args = ProcessInfo.processInfo.arguments
        guard let idx = args.firstIndex(of: "--preview-state"), idx + 1 < args.count else { return }
        let state = args[idx + 1]
        let basePreset = DebugPreviewFixtures.romans8

        store.welcomeDismissed = true
        store.theme = .paper
        store.layout = .paragraph
        store.marginNotes = .markers
        store.viewMode = .reader
        store.openPanel = .none
        store.selection = nil
        store.quickRule = nil
        store.xrefCompare = nil
        store.omniInput = ""
        store.filterPickerOpen = false
        store.chapterPickerBook = nil
        store.toastMessage = nil
        store.scrollToRef = nil

        store.presetId = basePreset.id
        store.source = basePreset.source
        store.currentChapter = basePreset.chapter
        store.visibleChapters = ReaderStore.initialStream(around: basePreset.chapter)

        switch state {
        case "reader-paper":
            break
        case "reader-ink":
            store.theme = .ink
        case "empty-chapter-paper":
            store.source = StudyPresets.makeBlankSource(authorSlug: "dylan")
            store.currentChapter = "GEN.1"
            store.visibleChapters = ReaderStore.initialStream(around: "GEN.1")
        case "empty-chapter-ink":
            store.theme = .ink
            store.source = StudyPresets.makeBlankSource(authorSlug: "dylan")
            store.currentChapter = "GEN.1"
            store.visibleChapters = ReaderStore.initialStream(around: "GEN.1")
        case "reader-vbv-margins":
            store.layout = .vbv
            store.marginNotes = .preview
        case "chapter-books":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.chapterPickerBook = nil
                store.openPanel = .chapter
            }
        case "chapter-grid":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.chapterPickerBook = "ROM"
                store.openPanel = .chapter
            }
        case "display-popover":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .display
            }
        case "passage-sheet":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openVerseSelection(anchor: "ROM.8.1", focus: "ROM.8.2")
            }
        case "passage-quick-rule":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openVerseSelection(anchor: "ROM.8.1")
                store.quickRule = QuickRuleDraft(mode: .strongs, strongsCode: "G4151", phrase: nil, scope: .chapter)
            }
        case "passage-compare":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openVerseSelection(anchor: "ROM.8.1", focus: "ROM.8.2")
                store.xrefCompare = XrefCompareTarget(anchorRef: "ROM.8.1-2", targetRef: "ISA.53.5")
            }
        case "omnibox-launch":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .omnibox
            }
        case "omnibox-query":
            store.omniInput = "artifacts where by = ai:* and verified = none"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .omnibox
            }
        case "omnibox-filter":
            store.filterPickerOpen = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .omnibox
            }
        case "raw-leaf-paper":
            store.viewMode = .raw
            store.rawScope = .all
        case "raw-leaf-diagnostics":
            let demo = DebugPreviewFixtures.blameViolation
            store.presetId = demo.id
            store.source = demo.source
            store.currentChapter = demo.chapter
            store.visibleChapters = ReaderStore.initialStream(around: demo.chapter)
            store.viewMode = .raw
            store.rawScope = .all
        case "controls-files":
            store.controlsTab = .files
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .controls
            }
        case "controls-history":
            let now = Int(Date().timeIntervalSince1970)
            let v1 = """
            title "Romans 8 — Life in the Spirit"
            v11n eng
            by human:dylan
            date 2026-12-13

            @ROM.8
              read 2024-03-14, 2025-09-02
              note: #overview
                Turning point of Romans.
            """
            let v2 = """
            title "Romans 8 — Life in the Spirit"
            v11n eng
            by human:dylan
            date 2026-12-14

            @ROM.8
              read 2024-03-14, 2025-09-02
              note: #overview
                Turning point of Romans: bookended by 'no condemnation' (v. 1) and 'no separation' (v. 39).

            @ROM.8.1-2
              mark blue "no condemnation" #justification
              xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
              xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
            """
            store.commits = [
                StudyCommit(id: "c3", message: "Added Romans 8:1-2 justification outline", timestampSec: now - 120, source: basePreset.source, layers: []),
                StudyCommit(id: "c2", message: "Added TSK & Isaiah 53 cross-references", timestampSec: now - 3600 * 5, source: v2, layers: []),
                StudyCommit(id: "c1", message: "Initial Romans 8 study snapshot", timestampSec: now - 86400 * 2, source: v1, layers: []),
            ]
            store.controlsTab = .history
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .controls
            }
        case "controls-skill":
            store.controlsTab = .skill
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .controls
            }
        case "docs-sheet":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .docs
            }
        case "chapter-haggai":
            store.selectChapter("HAG.1")
            store.chapterPickerBook = "HAG"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openPanel = .chapter
            }
        case "engraver-chapter":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openEngraver(chapter: "ROM.8")
            }
        case "engraver-passage":
            store.source = StudyPresets.makeBlankSource(authorSlug: "dylan")
            store.currentChapter = "GEN.1"
            store.visibleChapters = ReaderStore.initialStream(around: "GEN.1")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openEngraver(chapter: "GEN.1")
            }
        default:
            break
        }
    }
    #endif

    private func handleSheetDismissed() {
        if pendingFileImporter {
            pendingFileImporter = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                fileImporterPresented = true
            }
            return
        }
        guard store.pendingSheetAction != nil else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            store.flushPendingSheetAction()
        }
    }

    private var docsSheetHost: some View {
        Color.clear
            .sheet(
                isPresented: Binding(
                    get: { store.openPanel == .docs },
                    set: { if !$0 && store.openPanel == .docs { store.openPanel = .none } }
                ),
                onDismiss: {
                    handleSheetDismissed()
                }
            ) {
                DocsSheetView(store: store)
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
                    .presentationCornerRadius(22)
            }
    }

    private var spacesSheetHost: some View {
        Color.clear
            .sheet(
                isPresented: Binding(
                    get: { store.openPanel == .spaces },
                    set: {
                        if !$0 && store.openPanel == .spaces {
                            store.openPanel = .none
                            spacesDetent = .medium
                        }
                    }
                ),
                onDismiss: {
                    spacesDetent = .medium
                    handleSheetDismissed()
                }
            ) {
                SpacesSheetView(
                    store: store,
                    detent: $spacesDetent,
                    onRequestImportFile: {
                        pendingFileImporter = true
                        store.openPanel = .none
                    }
                )
                .presentationDetents([.medium, .large], selection: $spacesDetent)
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(22)
            }
    }

    private var chapterPickerDetents: Set<PresentationDetent> {
        guard let code = store.chapterPickerBook,
              let book = BibleCanon.bookByCode[code] else {
            return [.medium, .large]
        }
        if let fitted = ChapterPickerSheetView.fittedDetentHeight(forChapters: book.chapters) {
            return [.height(fitted)]
        }
        return [.medium, .large]
    }

    private var chapterPickerDetentSelection: Binding<PresentationDetent> {
        Binding(
            get: {
                guard let code = store.chapterPickerBook,
                      let book = BibleCanon.bookByCode[code] else {
                    return chapterBooksDetent
                }
                if let fitted = ChapterPickerSheetView.fittedDetentHeight(forChapters: book.chapters) {
                    return .height(fitted)
                }
                return chapterLargeBookDetent
            },
            set: { newValue in
                if store.chapterPickerBook == nil {
                    chapterBooksDetent = newValue
                } else {
                    chapterLargeBookDetent = newValue
                }
            }
        )
    }
}
