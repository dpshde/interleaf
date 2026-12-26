import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Main Reader shell composing Layer 0 (Book), Layer 0B (Raw `.leaf`),
/// iOS 26 Liquid Glass Floating Pill + Sibling FAB, native iOS Sheets (Chapter, Display, Passage, Controls),
/// and the Sumi-Capped Omnibox.
struct RootReaderView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State var store = ReaderStore()
    @State private var sceneHub = InterleafCommandHub()
    @State private var fileImporterPresented = false
    @State private var pendingFileImporter = false
    @State private var keyboardVisible = false
    @State private var dockHiddenByScroll = false
    @State private var rawEditorFocused = false
    @State private var containerSize: CGSize = .zero
    @State private var keyFocusReclaimToken = 0
    @State private var passageDetent: PresentationDetent = .medium
    @State private var displayDetent: PresentationDetent = .height(523)
    @State private var spacesDetent: PresentationDetent = .medium
    @State private var chapterBooksDetent: PresentationDetent = .medium
    @State private var chapterLargeBookDetent: PresentationDetent = .large

    var body: some View {
        let p = store.palette
        let isDockHidden = dockHiddenByScroll || keyboardVisible || store.selection != nil || store.openPanel != .none || store.engraveRequest != nil

        GeometryReader { geo in
            let canSideBySide = DuoLayoutSpec.supportsSideBySide(containerWidth: geo.size.width)
            let canSplitDuo = DuoLayoutSpec.supportsSplit(containerSize: geo.size)
            let layout = DuoLayoutSpec.resolve(
                viewMode: store.viewMode,
                rawSide: store.duoRawSide,
                readerRatio: store.duoSplitRatio,
                compactFallbackPane: store.duoCompactPane,
                containerSize: geo.size
            )
            let isVerticalDuo = layout.isDuoActive && layout.axis == .vertical
            let readerOnTopInVerticalDuo = isVerticalDuo && store.duoRawSide == .trailing
            let rawOnTopInVerticalDuo = isVerticalDuo && store.duoRawSide == .leading

            let readerDockHidden = Binding<Bool>(
                get: { dockHiddenByScroll },
                set: { if layout.showsReader { dockHiddenByScroll = $0 } }
            )
            let rawDockHidden = Binding<Bool>(
                get: { dockHiddenByScroll },
                set: { if layout.showsRaw { dockHiddenByScroll = $0 } }
            )

            ZStack(alignment: .bottom) {
                // Layer 0 / 0B — Book Reader (always kept mounted at stable identity to preserve scroll position & 0ms swaps)
                // + Raw `.leaf` (full-screen, side-by-side horizontal Duo, or stacked vertical Duo across a 1px architectural crease).
                ZStack(alignment: .topLeading) {
                    Color.clear
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .allowsHitTesting(false)

                    ReaderStreamView(
                        store: store,
                        dockHidden: readerDockHidden,
                        suppressBottomVeil: readerOnTopInVerticalDuo
                    )
                    .frame(
                        width: layout.readerFrame.width,
                        height: isVerticalDuo ? layout.readerFrame.height : nil
                    )
                    .frame(maxHeight: isVerticalDuo ? nil : .infinity)
                    .clipped()
                    .offset(x: layout.readerFrame.minX, y: layout.readerFrame.minY)
                    .opacity(layout.showsReader ? 1 : 0)
                    .allowsHitTesting(layout.showsReader)
                    .accessibilityHidden(!layout.showsReader)
                    .zIndex(0)

                    if layout.showsRaw {
                        RawWorkspaceView(
                            store: store,
                            dockHidden: rawDockHidden,
                            keyboardVisible: keyboardVisible,
                            isDuoMode: layout.isDuoActive,
                            duoAxis: layout.axis,
                            canSplitDuo: canSplitDuo,
                            suppressBottomVeil: rawOnTopInVerticalDuo,
                            commandHub: sceneHub,
                            onRequestImportFile: { fileImporterPresented = true },
                            onEditorFocusChanged: { focused in
                                if rawEditorFocused != focused {
                                    rawEditorFocused = focused
                                }
                            }
                        )
                        .frame(
                            width: layout.rawFrame.width,
                            height: isVerticalDuo ? layout.rawFrame.height : nil
                        )
                        .frame(maxHeight: isVerticalDuo ? nil : .infinity)
                        .clipped()
                        .offset(x: layout.rawFrame.minX, y: layout.rawFrame.minY)
                        .transition(.identity)
                        .zIndex(1)
                    }

                    if layout.isDuoActive, let dividerPos = layout.dividerPosition {
                        DuoDividerHandleView(
                            axis: layout.axis,
                            dividerPosition: dividerPos,
                            readerRatio: layout.clampedReaderRatio,
                            restingColor: UIColor(p.border),
                            activeColor: p.uiAccent.withAlphaComponent(0.70),
                            onDragPosition: { nextPos in
                                let prevRatio = store.duoSplitRatio
                                let nextRatio = DuoLayoutSpec.readerRatio(
                                    forDividerPosition: nextPos,
                                    axis: layout.axis,
                                    rawSide: store.duoRawSide,
                                    containerSize: geo.size,
                                    snapToCenter: true
                                )
                                if prevRatio != DuoLayoutSpec.defaultSplitRatio && nextRatio == DuoLayoutSpec.defaultSplitRatio {
                                    InterleafHaptics.detent()
                                }
                                store.duoSplitRatio = nextRatio
                            },
                            onDoubleTapReset: {
                                InterleafHaptics.soft()
                                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                    store.resetDuoSplitRatio()
                                }
                            },
                            onStepRatio: { delta in
                                let clamped = DuoLayoutSpec.clampReaderRatio(
                                    store.duoSplitRatio + delta,
                                    axis: layout.axis,
                                    containerSize: geo.size
                                )
                                store.duoSplitRatio = clamped
                            }
                        )
                        .frame(
                            width: layout.axis == .horizontal ? 16 : geo.size.width,
                            height: layout.axis == .vertical ? 16 : nil
                        )
                        .frame(maxHeight: layout.axis == .horizontal ? .infinity : nil)
                        .ignoresSafeArea(.container, edges: layout.axis == .horizontal ? .bottom : [])
                        .offset(
                            x: layout.axis == .horizontal ? (dividerPos - 7.5) : 0,
                            y: layout.axis == .vertical ? (dividerPos - 7.5) : 0
                        )
                        .zIndex(5)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(p.bg.ignoresSafeArea())
                .zIndex(0)

                // Liquid Glass Confirmation Toast
                if let toast = store.toastMessage {
                    let topIsRaw = layout.showsRaw && !readerOnTopInVerticalDuo
                    VStack {
                        Text(toast)
                            .font(InterleafFonts.ui(13, weight: .semibold))
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, topIsRaw ? 56 : 10)
                        Spacer()
                    }
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
                    .zIndex(10)
                }

                // Layer 0 — Floating Liquid Glass Pill + Sibling Reader/Raw FAB
                // Kept mounted at zIndex(20) so the Liquid Glass surface stays rock-solid across Reader <-> Raw <-> Duo toggles.
                FloatingDockView(
                    store: store,
                    canShowPillDuoButton: canSideBySide,
                    canShowDuo: canSplitDuo,
                    duoAxis: layout.axis,
                    isDuoActive: layout.isDuoActive
                )
                .offset(y: isDockHidden ? 96 : 0)
                .scaleEffect(isDockHidden ? 0.94 : 1.0, anchor: .bottom)
                .opacity(isDockHidden ? 0 : 1)
                .allowsHitTesting(!isDockHidden)
                .accessibilityHidden(isDockHidden)
                .animation(InterleafMotion.snap, value: isDockHidden)
                .zIndex(20)
            }
            .onAppear {
                if containerSize != geo.size {
                    containerSize = geo.size
                }
            }
            .onChange(of: geo.size) { _, newSize in
                if containerSize != newSize {
                    containerSize = newSize
                }
            }
        }
        .background(p.bg.ignoresSafeArea())
        .focusedSceneValue(\.interleafCommandHub, sceneHub)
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
            bindCommandHub()
            #if DEBUG
            applyDebugPreviewArgsIfPresent()
            #endif
        }
        .onDisappear {
            sceneHub.store = nil
            sceneHub.onToggleOmnibox = nil
            sceneHub.onOpenPanel = nil
            sceneHub.onToggleRaw = nil
            sceneHub.onToggleDuo = nil
            sceneHub.onFlipDuoSide = nil
            sceneHub.onFocusReader = nil
            sceneHub.onFocusRaw = nil
            sceneHub.onTriggerFind = nil
            sceneHub.onStepChapter = nil
            sceneHub.onNavigateHistory = nil
            sceneHub.onHandleEscape = nil
            sceneHub.onFormatDocument = nil
            if InterleafCommandHub.shared === sceneHub {
                InterleafCommandHub.shared = InterleafCommandHub()
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            switch newPhase {
            case .background:
                store.flushPendingPersistence()
                store.flushAccountSync()
            case .active:
                bindCommandHub()
                store.refreshAccountConnectionIfNeeded()
                if !store.corpus.isFullCorpusLoaded {
                    store.corpus.loadFullCorpusIfNeeded()
                }
            default:
                break
            }
        }
        .onOpenURL { url in
            if let libReq = LeafLibraryClient.extractIncomingLibraryRequest(from: url) {
                Task {
                    if let err = await store.openLibraryPackById(
                        packId: libReq.packId,
                        bookCode: libReq.bookCode,
                        ref: libReq.ref,
                        overlay: libReq.overlay
                    ) {
                        store.showToast(err)
                    }
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            if !keyboardVisible { keyboardVisible = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if keyboardVisible { keyboardVisible = false }
        }
        .onChange(of: store.corpus.revision) { _, _ in
            store.syncCorpusRevisionIfNeeded()
        }
        // Layer 1 — Unified <=85ms Native UISheetPresentationController Host (replaces 8 stock ~400ms .sheet modals)
        .background(
            FastSheetHost(
                activeSheet: activeSheet,
                detentSpec: activeSheetDetentSpec,
                chapterBookChapters: store.chapterPickerBook.flatMap { BibleCanon.bookByCode[$0]?.chapters },
                compareOpen: store.xrefCompare != nil,
                isDark: store.theme == .ink,
                hasImmediatePendingAction: pendingFileImporter || store.pendingSheetAction != nil,
                keyFocusReclaimToken: keyFocusReclaimToken,
                canHandleBareReadingKeys: { isReaderVisibleNow && !rawEditorFocused && activeSheet == nil },
                makeContent: { sheet in AnyView(sheetContent(for: sheet)) },
                onDetentChanged: { handleDetentChanged($0) },
                onSwappedAway: { old in
                    if old == .omnibox { store.filterPickerOpen = false }
                    if old == .chapter { store.chapterPickerBook = nil }
                },
                onDismissed: { dismissed in handleFastSheetDismissed(dismissed) },
                onEscapeKey: { _ = handleEscapeCommand() },
                onToggleOmniboxKey: { handleToggleOmniboxCommand() },
                onBareKeyAction: { action in handleBareReadingKey(action) }
            )
            .allowsHitTesting(false)
        )
        .sheet(item: $store.pendingConvert) { pending in
            ConvertPreviewSheet(
                store: store,
                pending: pending,
                onApplied: {}
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        // Native iOS Files Importer (supports .leaf, stamped .png/.pdf, photos for offline Vision OCR, .txt, .md, .html, .csv, .json)
        .fileImporter(
            isPresented: $fileImporterPresented,
            allowedContentTypes: [.plainText, .html, .commaSeparatedText, .json, .image, .pdf, .data],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls):
                store.importPickedURLs(urls, preferConvertPreview: isRawVisibleNow)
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
        store.streamEpoch += 1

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
        case "duo-right-paper":
            store.viewMode = .duo
            store.duoRawSide = .trailing
            store.rawScope = .chapter
        case "duo-left-ink":
            store.theme = .ink
            store.viewMode = .duo
            store.duoRawSide = .leading
            store.rawScope = .chapter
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
        case "triage-paper":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openProposalTriage()
            }
        case "triage-ink":
            store.theme = .ink
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                store.openProposalTriage()
            }
        default:
            break
        }
    }
    #endif

    private var activeSheet: RootSheetKind? {
        if let sel = store.selection { return .passage(sel) }
        if let req = store.engraveRequest { return .engraver(req) }
        switch store.openPanel {
        case .none: return nil
        case .chapter: return .chapter
        case .display: return .display
        case .controls: return .controls
        case .omnibox: return .omnibox
        case .docs: return .docs
        case .spaces: return .spaces
        case .triage: return .triage
        }
    }

    private var activeSheetDetentSpec: FastSheetDetentSpec {
        guard let activeSheet else { return FastSheetDetentSpec(detents: [.medium], selected: .medium) }
        switch activeSheet {
        case .chapter:
            if let code = store.chapterPickerBook,
               let book = BibleCanon.bookByCode[code],
               let fitted = ChapterPickerSheetView.fittedDetentHeight(forChapters: book.chapters) {
                return FastSheetDetentSpec(detents: [.height(fitted)], selected: .height(fitted))
            }
            let current = store.chapterPickerBook == nil ? chapterBooksDetent : chapterLargeBookDetent
            return FastSheetDetentSpec(
                detents: [.medium, .large],
                selected: FastDetent.fromSwiftUI(current, fallback: store.chapterPickerBook == nil ? .medium : .large)
            )
        case .display:
            return FastSheetDetentSpec(
                detents: [.height(523), .large],
                selected: FastDetent.fromSwiftUI(displayDetent, fallback: .height(523))
            )
        case .passage:
            return FastSheetDetentSpec(
                detents: [.medium, .fraction(0.76), .large],
                selected: FastDetent.fromSwiftUI(passageDetent, fallback: .medium)
            )
        case .spaces:
            return FastSheetDetentSpec(
                detents: [.medium, .large],
                selected: FastDetent.fromSwiftUI(spacesDetent, fallback: .medium)
            )
        case .controls, .omnibox, .docs, .triage, .engraver:
            return FastSheetDetentSpec(detents: [.large], selected: .large)
        }
    }

    @ViewBuilder
    private func sheetContent(for sheet: RootSheetKind) -> some View {
        switch sheet {
        case .chapter:
            ChapterPickerSheetView(store: store)
        case .display:
            DisplaySettingsSheetView(
                store: store,
                detent: $displayDetent,
                canShowDuo: DuoLayoutSpec.supportsSplit(containerSize: containerSize),
                duoAxis: DuoLayoutSpec.preferredAxis(for: containerSize) ?? .horizontal
            )
        case .passage(let sel):
            PassageSheetView(store: store, selection: sel, detent: $passageDetent)
        case .controls:
            StudyControlsSheet(store: store) {
                pendingFileImporter = true
                store.openPanel = .none
            }
        case .omnibox:
            OmniboxView(store: store)
        case .docs:
            DocsSheetView(store: store)
        case .spaces:
            SpacesSheetView(
                store: store,
                detent: $spacesDetent,
                onRequestImportFile: {
                    pendingFileImporter = true
                    store.openPanel = .none
                }
            )
        case .engraver(let req):
            EngraverSheetView(store: store, request: req)
        case .triage:
            ProposalTriageSheetView(store: store)
        }
    }

    private func handleDetentChanged(_ detent: FastDetent) {
        guard let activeSheet else { return }
        let swiftDetent = detent.toSwiftUI()
        switch activeSheet {
        case .chapter:
            if store.chapterPickerBook == nil {
                chapterBooksDetent = swiftDetent
            } else {
                chapterLargeBookDetent = swiftDetent
            }
        case .display:
            displayDetent = swiftDetent
        case .passage:
            passageDetent = swiftDetent
        case .spaces:
            spacesDetent = swiftDetent
        case .controls, .omnibox, .docs, .triage, .engraver:
            break
        }
    }

    private func handleFastSheetDismissed(_ dismissed: RootSheetKind) {
        switch dismissed {
        case .chapter:
            if store.openPanel == .chapter { store.openPanel = .none }
            store.chapterPickerBook = nil
            chapterBooksDetent = .medium
            chapterLargeBookDetent = .large
        case .display:
            if store.openPanel == .display { store.openPanel = .none }
            displayDetent = .height(523)
        case .passage:
            if store.selection != nil { store.clearSelection() }
            passageDetent = .medium
        case .controls:
            if store.openPanel == .controls { store.openPanel = .none }
        case .omnibox:
            store.filterPickerOpen = false
            if store.openPanel == .omnibox { store.openPanel = .none }
        case .docs:
            if store.openPanel == .docs { store.openPanel = .none }
        case .spaces:
            if store.openPanel == .spaces { store.openPanel = .none }
            spacesDetent = .medium
        case .engraver:
            if store.engraveRequest != nil { store.engraveRequest = nil }
        case .triage:
            store.closeProposalTriage()
            store.flushPendingTriageJump()
        }
        handleSheetDismissed()
    }

    private func handleSheetDismissed() {
        if pendingFileImporter {
            pendingFileImporter = false
            DispatchQueue.main.async {
                fileImporterPresented = true
            }
            return
        }
        guard store.pendingSheetAction != nil else { return }
        store.flushPendingSheetAction()
    }

    // MARK: - Hardware Keyboard & macOS Menu Bar Commands

    private var canShowDuoNow: Bool {
        DuoLayoutSpec.supportsSplit(containerSize: containerSize)
    }

    private var isReaderVisibleNow: Bool {
        if store.viewMode == .duo && !canShowDuoNow {
            return store.duoCompactPane != .raw
        }
        return store.viewMode.showsReader
    }

    private var isRawVisibleNow: Bool {
        if store.viewMode == .duo && !canShowDuoNow {
            return store.duoCompactPane == .raw
        }
        return store.viewMode.showsRaw
    }

    private func bindCommandHub() {
        let hub = sceneHub
        hub.store = store
        hub.onToggleOmnibox = { handleToggleOmniboxCommand() }
        hub.onOpenPanel = { panel in handleOpenPanelCommand(panel) }
        hub.onToggleRaw = { openAll in handleToggleRawCommand(openAll: openAll) }
        hub.onToggleDuo = { handleToggleDuoCommand() }
        hub.onFlipDuoSide = { handleFlipDuoSideCommand() }
        hub.onFocusReader = { handleFocusReaderCommand() }
        hub.onFocusRaw = { handleFocusRawCommand() }
        hub.onTriggerFind = { handleTriggerFindCommand() }
        hub.onStepChapter = { delta in handleStepChapterCommand(delta: delta) }
        hub.onNavigateHistory = { delta in handleNavigateHistoryCommand(delta: delta) }
        hub.onHandleEscape = { handleEscapeCommand() }
        hub.onFormatDocument = { handleFormatCommand() }
        InterleafCommandHub.shared = hub
    }

    private func handleToggleOmniboxCommand() {
        InterleafHaptics.medium()
        if store.openPanel == .omnibox && store.selection == nil && store.engraveRequest == nil {
            store.filterPickerOpen = false
            store.openPanel = .none
        } else {
            store.clearSelection()
            store.engraveRequest = nil
            store.openPanel = .omnibox
        }
    }

    private func handleOpenPanelCommand(_ panel: ActivePanel) {
        InterleafHaptics.tap()
        if store.openPanel == panel && store.selection == nil && store.engraveRequest == nil {
            if panel == .chapter { store.chapterPickerBook = nil }
            store.openPanel = .none
        } else {
            store.clearSelection()
            store.engraveRequest = nil
            if panel == .chapter { store.chapterPickerBook = nil }
            if panel == .spaces && store.layers.isEmpty { store.spacesTab = .library }
            store.openPanel = panel
        }
    }

    private func handleToggleRawCommand(openAll: Bool) {
        InterleafHaptics.medium()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        if openAll {
            store.rawScope = .all
            store.activeViewId = nil
            if store.viewMode == .duo {
                if !canShowDuoNow {
                    store.duoCompactPane = .raw
                }
            } else {
                store.viewMode = .raw
            }
        } else if store.viewMode == .duo && !canShowDuoNow {
            store.duoCompactPane = store.duoCompactPane == .raw ? .reader : .raw
        } else {
            store.viewMode = store.viewMode == .reader ? .raw : .reader
        }
    }

    private func handleToggleDuoCommand() {
        InterleafHaptics.medium()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            store.toggleDuo(supportsSplit: canShowDuoNow)
        }
    }

    private func handleFlipDuoSideCommand() {
        InterleafHaptics.select()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            store.flipDuoSide(supportsSplit: canShowDuoNow)
        }
    }

    private func handleFocusReaderCommand() {
        InterleafHaptics.soft()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        _ = sceneHub.onRawCloseFind?()
        if store.viewMode == .raw {
            store.viewMode = .reader
        } else if store.viewMode == .duo && !canShowDuoNow {
            store.duoCompactPane = .reader
        }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        rawEditorFocused = false
        keyFocusReclaimToken &+= 1
    }

    private func handleFocusRawCommand() {
        InterleafHaptics.soft()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        if store.viewMode == .reader {
            if canShowDuoNow {
                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                    store.viewMode = .duo
                }
            } else {
                store.viewMode = .raw
            }
        } else if store.viewMode == .duo && !canShowDuoNow {
            store.duoCompactPane = .raw
        }
        if let focus = sceneHub.onRawFocus {
            focus()
        } else {
            DispatchQueue.main.async {
                sceneHub.onRawFocus?()
            }
        }
    }

    private func handleTriggerFindCommand() {
        if isRawVisibleNow && activeSheet == nil {
            sceneHub.onRawOpenFind?(false)
        } else {
            handleToggleOmniboxCommand()
        }
    }

    private func handleStepChapterCommand(delta: Int) {
        guard activeSheet == nil else { return }
        let moved = withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            delta < 0 ? store.goToPreviousChapter() : store.goToNextChapter()
        }
        if moved {
            dockHiddenByScroll = false
            InterleafHaptics.medium()
        } else {
            InterleafHaptics.soft()
        }
    }

    private func handleNavigateHistoryCommand(delta: Int) {
        let moved = delta < 0 ? store.navigateBack() : store.navigateForward()
        if moved {
            InterleafHaptics.soft()
        }
    }

    private func handleFormatCommand() {
        if isRawVisibleNow, let rawFormat = sceneHub.onRawFormat {
            rawFormat()
        } else {
            _ = store.formatSource()
        }
    }

    @discardableResult
    private func handleEscapeCommand() -> Bool {
        if store.selection != nil {
            if store.xrefCompare != nil {
                store.xrefCompare = nil
                return true
            }
            if store.quickRule != nil {
                store.quickRule = nil
                return true
            }
            store.clearSelection()
            return true
        }
        if store.engraveRequest != nil {
            store.engraveRequest = nil
            return true
        }
        switch store.openPanel {
        case .omnibox:
            if store.filterPickerOpen {
                store.filterPickerOpen = false
                return true
            }
            store.openPanel = .none
            return true
        case .chapter:
            if store.chapterPickerBook != nil {
                store.chapterPickerBook = nil
                return true
            }
            store.openPanel = .none
            return true
        case .display, .controls, .docs, .spaces:
            store.openPanel = .none
            return true
        case .triage:
            store.closeProposalTriage()
            return true
        case .none:
            break
        }
        if isRawVisibleNow {
            if sceneHub.onRawCloseFind?() == true {
                return true
            }
            if store.viewMode == .raw || rawEditorFocused || keyboardVisible {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                rawEditorFocused = false
                keyFocusReclaimToken &+= 1
                return true
            }
        }
        if !store.arrivalSpotlightVerses.isEmpty {
            store.clearArrivalSpotlight()
            return true
        }
        return false
    }

    private func handleBareReadingKey(_ action: ReaderBareKeyAction) {
        switch action {
        case .omnibox:
            handleToggleOmniboxCommand()
        case .chapterPicker:
            handleOpenPanelCommand(.chapter)
        case .prevChapter:
            handleStepChapterCommand(delta: -1)
        case .nextChapter:
            handleStepChapterCommand(delta: 1)
        case .toggleRaw:
            handleToggleRawCommand(openAll: false)
        case .openRawAll:
            handleToggleRawCommand(openAll: true)
        case .displaySettings:
            handleOpenPanelCommand(.display)
        case .studyControls:
            handleOpenPanelCommand(.controls)
        case .switchTranslation:
            InterleafHaptics.select()
            store.translation = store.translation == .bsb ? .kjv : .bsb
        case .toggleTheme:
            InterleafHaptics.select()
            store.theme = store.theme == .paper ? .ink : .paper
        case .toggleLayout:
            InterleafHaptics.select()
            store.layout = store.layout == .paragraph ? .vbv : .paragraph
        case .markRead:
            store.markReadToday(ref: store.currentChapter)
        case .openDocs:
            handleOpenPanelCommand(.docs)
        }
    }
}

// MARK: - <=85ms Native UISheetPresentationController Host

enum RootSheetKind: Equatable {
    case chapter
    case display
    case passage(PassageSelection)
    case controls
    case omnibox
    case docs
    case spaces
    case triage
    case engraver(EngraveRequest)
}

enum ReaderBareKeyAction: Equatable {
    case omnibox
    case chapterPicker
    case prevChapter
    case nextChapter
    case toggleRaw
    case openRawAll
    case displaySettings
    case studyControls
    case switchTranslation
    case toggleTheme
    case toggleLayout
    case markRead
    case openDocs
}

enum FastSheetPresentationMode: Equatable {
    case compactBottomSheet
    case desktopFormSheet(CGSize)
}

enum FastSheetLayoutSpec {
    /// Resolves compact iPhone bottom-sheet vs centered Mac/iPad form-sheet geometry.
    /// Standard iPhones ALWAYS resolve to `.compactBottomSheet` (zero visual change).
    @MainActor
    static func resolve(
        kind: RootSheetKind,
        isDesktop: Bool,
        chapterBookChapters: Int?,
        compareOpen: Bool
    ) -> FastSheetPresentationMode {
        guard isDesktop else { return .compactBottomSheet }
        switch kind {
        case .omnibox:
            return .desktopFormSheet(CGSize(width: 640, height: 580))
        case .chapter:
            if let ch = chapterBookChapters,
               let fitted = ChapterPickerSheetView.fittedDetentHeight(forChapters: ch) {
                return .desktopFormSheet(CGSize(width: 540, height: min(560, max(320, fitted + 24))))
            }
            return .desktopFormSheet(CGSize(width: 560, height: 580))
        case .display:
            return .desktopFormSheet(CGSize(width: 460, height: 538))
        case .passage:
            return .desktopFormSheet(CGSize(width: 560, height: compareOpen ? 640 : 600))
        case .spaces:
            return .desktopFormSheet(CGSize(width: 600, height: 640))
        case .controls:
            return .desktopFormSheet(CGSize(width: 620, height: 660))
        case .docs:
            return .desktopFormSheet(CGSize(width: 640, height: 680))
        case .triage:
            return .desktopFormSheet(CGSize(width: 600, height: 640))
        case .engraver:
            return .desktopFormSheet(CGSize(width: 660, height: 700))
        }
    }
}

private enum FastDetent: Equatable {
    case medium
    case large
    case fraction(CGFloat)
    case height(CGFloat)

    var identifier: UISheetPresentationController.Detent.Identifier {
        switch self {
        case .medium: return .medium
        case .large: return .large
        case .fraction(let f): return .init("interleaf.frac.\(Int((f * 1000).rounded()))")
        case .height(let h): return .init("interleaf.height.\(Int(h.rounded()))")
        }
    }

    @MainActor
    func uiDetent() -> UISheetPresentationController.Detent {
        switch self {
        case .medium:
            return .medium()
        case .large:
            return .large()
        case .fraction(let f):
            return .custom(identifier: identifier) { ctx in ctx.maximumDetentValue * f }
        case .height(let h):
            return .custom(identifier: identifier) { ctx in min(h, ctx.maximumDetentValue) }
        }
    }

    func toSwiftUI() -> PresentationDetent {
        switch self {
        case .medium: return .medium
        case .large: return .large
        case .fraction(let f): return .fraction(f)
        case .height(let h): return .height(h)
        }
    }

    static func fromSwiftUI(_ d: PresentationDetent, fallback: FastDetent) -> FastDetent {
        if d == .medium { return .medium }
        if d == .large { return .large }
        if d == .fraction(0.76) { return .fraction(0.76) }
        if d == .height(523) { return .height(523) }
        if d == .height(475) { return .height(475) }
        return fallback
    }
}

private struct FastSheetDetentSpec: Equatable {
    let detents: [FastDetent]
    let selected: FastDetent
}

private final class FastSheetHostingController: UIHostingController<AnyView> {
    var onFastDismissRequest: (() -> Void)?
    var onExternalDismiss: (() -> Void)?
    var onEscapeKey: (() -> Void)?
    var onToggleOmniboxKey: (() -> Void)?

    override var canBecomeFirstResponder: Bool {
        InterleafPlatform.shouldClaimHardwareKeyFocus()
    }

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = []
        let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(handleEscape))
        esc.wantsPriorityOverSystemBehavior = true
        cmds.append(esc)
        let cmdK = UIKeyCommand(input: "k", modifierFlags: .command, action: #selector(handleCmdK))
        cmdK.wantsPriorityOverSystemBehavior = true
        cmds.append(cmdK)
        if let base = super.keyCommands {
            cmds.append(contentsOf: base)
        }
        return cmds
    }

    @objc private func handleEscape() {
        onEscapeKey?()
    }

    @objc private func handleCmdK() {
        onToggleOmniboxKey?()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !Self.focusAutoFocusResponder(in: view), InterleafPlatform.shouldClaimHardwareKeyFocus() {
            becomeFirstResponder()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        view.endEditing(true)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        view.endEditing(true)
        if isBeingDismissed || (presentingViewController == nil && view.window == nil) {
            onExternalDismiss?()
        }
    }

    @discardableResult
    static func focusAutoFocusResponder(in root: UIView) -> Bool {
        if let target = root as? AutoFocusableTextView {
            target.focusIfAutoFocusEnabled()
            return true
        }
        for sub in root.subviews {
            if focusAutoFocusResponder(in: sub) {
                return true
            }
        }
        return false
    }

    override func dismiss(animated flag: Bool, completion: (() -> Void)? = nil) {
        if flag && presentedViewController == nil, let onFastDismissRequest {
            onFastDismissRequest()
            completion?()
        } else {
            super.dismiss(animated: flag, completion: completion)
        }
    }
}

@MainActor
protocol AutoFocusableTextView: AnyObject {
    func focusIfAutoFocusEnabled()
}

private final class FastSheetAnchorView: UIView {
    var onWindowAttach: (() -> Void)?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            onWindowAttach?()
        }
    }
}

private final class FastSheetAnchorController: UIViewController {
    var onAppearInWindow: (() -> Void)?
    var canHandleBareReadingKeys: (() -> Bool)?
    var onEscapeKey: (() -> Void)?
    var onBareKeyAction: ((ReaderBareKeyAction) -> Void)?

    /// Non-`UIKeyInput` responder: never triggers the software keyboard on iPhone/iPad,
    /// while catching hardware keyboard shortcuts (Escape + single-key reading shortcuts) on Mac & iPad.
    override var canBecomeFirstResponder: Bool {
        InterleafPlatform.shouldClaimHardwareKeyFocus()
    }

    override func loadView() {
        let v = FastSheetAnchorView()
        v.backgroundColor = .clear
        v.isUserInteractionEnabled = false
        v.onWindowAttach = { [weak self] in
            self?.onAppearInWindow?()
        }
        view = v
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        onAppearInWindow?()
        reclaimKeyFocusIfIdle()
    }

    func reclaimKeyFocusIfIdle() {
        guard InterleafPlatform.shouldClaimHardwareKeyFocus(),
              view.window != nil,
              presentedViewController == nil,
              view.window?.rootViewController?.presentedViewController == nil,
              !Self.isEditingText(in: view.window)
        else { return }
        if !isFirstResponder {
            becomeFirstResponder()
        }
    }

    private static func isEditingText(in root: UIView?) -> Bool {
        guard let root else { return false }
        if root.isFirstResponder && (root is UITextView || root is UITextField || root is UITextInput) {
            return true
        }
        for sub in root.subviews {
            if isEditingText(in: sub) { return true }
        }
        return false
    }

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = []
        let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(handleEscape))
        esc.wantsPriorityOverSystemBehavior = true
        cmds.append(esc)

        if canHandleBareReadingKeys?() == true && !Self.isEditingText(in: view.window) {
            let bareBindings: [(String, UIKeyModifierFlags, Selector)] = [
                ("/", [], #selector(cmdBareOmnibox)),
                ("c", [], #selector(cmdBareChapter)),
                ("[", [], #selector(cmdBarePrevChapter)),
                ("]", [], #selector(cmdBareNextChapter)),
                ("r", [], #selector(cmdBareToggleRaw)),
                ("r", .shift, #selector(cmdBareRawAll)),
                ("d", [], #selector(cmdBareDisplay)),
                ("s", [], #selector(cmdBareControls)),
                ("t", [], #selector(cmdBareTranslation)),
                ("t", .shift, #selector(cmdBareTheme)),
                ("v", [], #selector(cmdBareLayout)),
                ("m", [], #selector(cmdBareMarkRead)),
                ("/", .shift, #selector(cmdBareDocs)),
                (UIKeyCommand.inputDownArrow, [], #selector(cmdScrollLineDown)),
                (UIKeyCommand.inputUpArrow, [], #selector(cmdScrollLineUp)),
                (UIKeyCommand.inputPageDown, [], #selector(cmdScrollPageDown)),
                (UIKeyCommand.inputPageUp, [], #selector(cmdScrollPageUp)),
                (" ", [], #selector(cmdScrollPageDown)),
                (" ", .shift, #selector(cmdScrollPageUp)),
                (UIKeyCommand.inputUpArrow, .command, #selector(cmdScrollTop)),
                (UIKeyCommand.inputDownArrow, .command, #selector(cmdScrollBottom)),
            ]
            for (input, mods, sel) in bareBindings {
                let cmd = UIKeyCommand(input: input, modifierFlags: mods, action: sel)
                cmd.wantsPriorityOverSystemBehavior = true
                cmds.append(cmd)
            }
        }
        if let base = super.keyCommands {
            cmds.append(contentsOf: base)
        }
        return cmds
    }

    @objc private func handleEscape() { onEscapeKey?() }
    @objc private func cmdBareOmnibox() { onBareKeyAction?(.omnibox) }
    @objc private func cmdBareChapter() { onBareKeyAction?(.chapterPicker) }
    @objc private func cmdBarePrevChapter() { onBareKeyAction?(.prevChapter) }
    @objc private func cmdBareNextChapter() { onBareKeyAction?(.nextChapter) }
    @objc private func cmdBareToggleRaw() { onBareKeyAction?(.toggleRaw) }
    @objc private func cmdBareRawAll() { onBareKeyAction?(.openRawAll) }
    @objc private func cmdBareDisplay() { onBareKeyAction?(.displaySettings) }
    @objc private func cmdBareControls() { onBareKeyAction?(.studyControls) }
    @objc private func cmdBareTranslation() { onBareKeyAction?(.switchTranslation) }
    @objc private func cmdBareTheme() { onBareKeyAction?(.toggleTheme) }
    @objc private func cmdBareLayout() { onBareKeyAction?(.toggleLayout) }
    @objc private func cmdBareMarkRead() { onBareKeyAction?(.markRead) }
    @objc private func cmdBareDocs() { onBareKeyAction?(.openDocs) }
    @objc private func cmdScrollLineDown() { scrollActiveReader(deltaRatio: nil, fixedDelta: 88) }
    @objc private func cmdScrollLineUp() { scrollActiveReader(deltaRatio: nil, fixedDelta: -88) }
    @objc private func cmdScrollPageDown() { scrollActiveReader(deltaRatio: 0.84, fixedDelta: nil) }
    @objc private func cmdScrollPageUp() { scrollActiveReader(deltaRatio: -0.84, fixedDelta: nil) }
    @objc private func cmdScrollTop() { scrollActiveReaderToEdge(top: true) }
    @objc private func cmdScrollBottom() { scrollActiveReaderToEdge(top: false) }

    private func findActiveVerticalScrollView() -> UIScrollView? {
        guard let root = view.window else { return nil }
        func search(_ v: UIView) -> UIScrollView? {
            if !v.isHidden && v.alpha > 0.01 && v.isUserInteractionEnabled,
               let sv = v as? UIScrollView,
               !(sv is UITextView),
               sv.isScrollEnabled,
               sv.contentSize.height > sv.bounds.height + 16 {
                return sv
            }
            for sub in v.subviews {
                if let found = search(sub) { return found }
            }
            return nil
        }
        return search(root)
    }

    private func scrollActiveReader(deltaRatio: CGFloat?, fixedDelta: CGFloat?) {
        guard let sv = findActiveVerticalScrollView() else { return }
        let step: CGFloat
        if let fixedDelta {
            step = fixedDelta
        } else if let deltaRatio {
            step = max(120, sv.bounds.height * abs(deltaRatio)) * (deltaRatio < 0 ? -1 : 1)
        } else {
            return
        }
        let minY = -sv.adjustedContentInset.top
        let maxY = max(minY, sv.contentSize.height + sv.adjustedContentInset.bottom - sv.bounds.height)
        let targetY = min(max(minY, sv.contentOffset.y + step), maxY)
        sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: targetY), animated: true)
    }

    private func scrollActiveReaderToEdge(top: Bool) {
        guard let sv = findActiveVerticalScrollView() else { return }
        let minY = -sv.adjustedContentInset.top
        let maxY = max(minY, sv.contentSize.height + sv.adjustedContentInset.bottom - sv.bounds.height)
        sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: top ? minY : maxY), animated: true)
    }
}

private struct FastSheetHost: UIViewControllerRepresentable {
    let activeSheet: RootSheetKind?
    let detentSpec: FastSheetDetentSpec
    let chapterBookChapters: Int?
    let compareOpen: Bool
    let isDark: Bool
    let hasImmediatePendingAction: Bool
    let keyFocusReclaimToken: Int
    let canHandleBareReadingKeys: () -> Bool
    let makeContent: (RootSheetKind) -> AnyView
    let onDetentChanged: (FastDetent) -> Void
    let onSwappedAway: (RootSheetKind) -> Void
    let onDismissed: (RootSheetKind) -> Void
    let onEscapeKey: () -> Void
    let onToggleOmniboxKey: () -> Void
    let onBareKeyAction: (ReaderBareKeyAction) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIViewController(context: Context) -> FastSheetAnchorController {
        let vc = FastSheetAnchorController()
        vc.canHandleBareReadingKeys = canHandleBareReadingKeys
        vc.onEscapeKey = onEscapeKey
        vc.onBareKeyAction = onBareKeyAction
        vc.onAppearInWindow = { [weak coord = context.coordinator, weak vc] in
            guard let coord, let vc else { return }
            coord.sync(host: vc)
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: FastSheetAnchorController, context: Context) {
        let shouldReclaim = context.coordinator.lastReclaimToken != keyFocusReclaimToken
        context.coordinator.lastReclaimToken = keyFocusReclaimToken
        context.coordinator.parent = self
        uiViewController.canHandleBareReadingKeys = canHandleBareReadingKeys
        uiViewController.onEscapeKey = onEscapeKey
        uiViewController.onBareKeyAction = onBareKeyAction
        context.coordinator.sync(host: uiViewController)
        if shouldReclaim {
            DispatchQueue.main.async {
                uiViewController.reclaimKeyFocusIfIdle()
            }
        }
    }

    @MainActor
    final class Coordinator: NSObject, UISheetPresentationControllerDelegate {
        var parent: FastSheetHost
        var lastReclaimToken: Int = 0
        weak var hostVC: FastSheetAnchorController?
        weak var presentedHC: FastSheetHostingController?
        var presentedSheet: RootSheetKind?
        var appliedDetentSpec: FastSheetDetentSpec?
        var appliedPresentationMode: FastSheetPresentationMode?
        var isDismissing = false

        init(_ parent: FastSheetHost) {
            self.parent = parent
        }

        private func presenter(for host: FastSheetAnchorController) -> UIViewController {
            host.view.window?.rootViewController ?? host
        }

        private func resolvePresentationMode(for sheetKind: RootSheetKind, host: FastSheetAnchorController) -> FastSheetPresentationMode {
            let activePresenter = presenter(for: host)
            let isDesktop = InterleafPlatform.isDesktopSheet(
                uiHorizontalSizeClass: activePresenter.traitCollection.horizontalSizeClass
            )
            return FastSheetLayoutSpec.resolve(
                kind: sheetKind,
                isDesktop: isDesktop,
                chapterBookChapters: parent.chapterBookChapters,
                compareOpen: parent.compareOpen
            )
        }

        func sync(host: FastSheetAnchorController) {
            hostVC = host
            guard host.view.window != nil, !isDismissing else { return }

            if let stale = presentedSheet, presentedHC == nil {
                presentedSheet = nil
                appliedDetentSpec = nil
                appliedPresentationMode = nil
                parent.onDismissed(stale)
                host.reclaimKeyFocusIfIdle()
                return
            }

            let target = parent.activeSheet

            // 1. Same sheet still active -> update theme & detents (iPhone) or preferredContentSize (Mac/iPad) in place (<= 80ms)
            if let target, target == presentedSheet, let hc = presentedHC {
                let style: UIUserInterfaceStyle = parent.isDark ? .dark : .light
                if hc.overrideUserInterfaceStyle != style {
                    hc.overrideUserInterfaceStyle = style
                }
                hc.onEscapeKey = parent.onEscapeKey
                hc.onToggleOmniboxKey = parent.onToggleOmniboxKey

                let mode = resolvePresentationMode(for: target, host: host)
                switch mode {
                case .desktopFormSheet(let size):
                    if appliedPresentationMode != mode {
                        appliedPresentationMode = mode
                        UIView.animate(
                            withDuration: InterleafMotion.snapDuration,
                            delay: 0,
                            options: [.curveEaseOut, .allowUserInteraction]
                        ) {
                            hc.preferredContentSize = size
                            hc.presentationController?.containerView?.layoutIfNeeded()
                        }
                    }
                case .compactBottomSheet:
                    appliedPresentationMode = mode
                    if appliedDetentSpec != parent.detentSpec, let sheet = hc.sheetPresentationController {
                        let prev = appliedDetentSpec
                        appliedDetentSpec = parent.detentSpec
                        let detentsChanged = prev?.detents != parent.detentSpec.detents
                        UIView.animate(
                            withDuration: InterleafMotion.snapDuration,
                            delay: 0,
                            options: [.curveEaseOut, .allowUserInteraction]
                        ) {
                            if detentsChanged {
                                sheet.detents = self.parent.detentSpec.detents.map { $0.uiDetent() }
                            }
                            sheet.selectedDetentIdentifier = self.parent.detentSpec.selected.identifier
                            sheet.containerView?.layoutIfNeeded()
                        }
                    }
                }
                return
            }

            // 2. Sheet A -> Sheet B in-place swap (0ms VC teardown, <= 80ms detent/size morph)
            if let target, let old = presentedSheet, let hc = presentedHC {
                presentedSheet = target
                appliedDetentSpec = parent.detentSpec
                let mode = resolvePresentationMode(for: target, host: host)
                let isDesktop: Bool = if case .desktopFormSheet = mode { true } else { false }
                appliedPresentationMode = mode
                hc.overrideUserInterfaceStyle = parent.isDark ? .dark : .light
                hc.onEscapeKey = parent.onEscapeKey
                hc.onToggleOmniboxKey = parent.onToggleOmniboxKey
                UIView.performWithoutAnimation {
                    hc.view.endEditing(true)
                    hc.rootView = AnyView(
                        parent.makeContent(target)
                            .environment(\.interleafDesktopSheet, isDesktop)
                    )
                }
                switch mode {
                case .desktopFormSheet(let size):
                    UIView.animate(
                        withDuration: InterleafMotion.snapDuration,
                        delay: 0,
                        options: [.curveEaseOut, .allowUserInteraction]
                    ) {
                        hc.preferredContentSize = size
                        hc.presentationController?.containerView?.layoutIfNeeded()
                    }
                case .compactBottomSheet:
                    if let sheet = hc.sheetPresentationController {
                        UIView.animate(
                            withDuration: InterleafMotion.snapDuration,
                            delay: 0,
                            options: [.curveEaseOut, .allowUserInteraction]
                        ) {
                            sheet.detents = self.parent.detentSpec.detents.map { $0.uiDetent() }
                            sheet.selectedDetentIdentifier = self.parent.detentSpec.selected.identifier
                        }
                    }
                }
                if target == .omnibox {
                    DispatchQueue.main.async { [weak self, weak hc] in
                        guard let self, !self.isDismissing, self.presentedSheet == .omnibox, let view = hc?.view else { return }
                        FastSheetHostingController.focusAutoFocusResponder(in: view)
                    }
                } else if InterleafPlatform.shouldClaimHardwareKeyFocus() {
                    hc.becomeFirstResponder()
                }
                if old == .omnibox || old == .chapter {
                    parent.onSwappedAway(old)
                }
                return
            }

            // 3. nil -> Sheet (<= 80ms present)
            if let target {
                presentSheet(target, from: host)
                return
            }

            // 4. Sheet -> nil (programmatic dismiss: 0ms if chaining, else 70ms ease-in fade-down)
            if let old = presentedSheet, let currentHC = presentedHC {
                guard !currentHC.isBeingPresented else { return }
                dismissCurrent(old: old, hc: currentHC, from: host, instant: parent.hasImmediatePendingAction)
            }
        }

        private func presentSheet(_ sheetKind: RootSheetKind, from host: FastSheetAnchorController) {
            let activePresenter = presenter(for: host)
            guard activePresenter.presentedViewController == nil else { return }
            let mode = resolvePresentationMode(for: sheetKind, host: host)
            let isDesktop: Bool = if case .desktopFormSheet = mode { true } else { false }
            let hc = FastSheetHostingController(
                rootView: AnyView(
                    parent.makeContent(sheetKind)
                        .environment(\.interleafDesktopSheet, isDesktop)
                )
            )
            hc.overrideUserInterfaceStyle = parent.isDark ? .dark : .light
            hc.isModalInPresentation = false
            hc.onEscapeKey = parent.onEscapeKey
            hc.onToggleOmniboxKey = parent.onToggleOmniboxKey

            switch mode {
            case .desktopFormSheet(let size):
                hc.modalPresentationStyle = .formSheet
                hc.preferredContentSize = size
                if let sheet = hc.sheetPresentationController {
                    sheet.prefersGrabberVisible = false
                    sheet.preferredCornerRadius = 18
                    sheet.prefersEdgeAttachedInCompactHeight = true
                    sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
                    sheet.delegate = self
                }
            case .compactBottomSheet:
                hc.modalPresentationStyle = .pageSheet
                if let sheet = hc.sheetPresentationController {
                    sheet.prefersGrabberVisible = true
                    sheet.preferredCornerRadius = 22
                    sheet.detents = parent.detentSpec.detents.map { $0.uiDetent() }
                    sheet.selectedDetentIdentifier = parent.detentSpec.selected.identifier
                    sheet.delegate = self
                }
            }
            hc.presentationController?.delegate = self
            hc.onFastDismissRequest = { [weak self, weak hc, weak host] in
                guard let self, let hc, let host, let current = self.presentedSheet, self.presentedHC === hc else { return }
                self.dismissCurrent(old: current, hc: hc, from: host, instant: self.parent.hasImmediatePendingAction)
            }
            hc.onExternalDismiss = { [weak self, weak hc] in
                guard let self, let hc, !self.isDismissing,
                      let current = self.presentedSheet, self.presentedHC === hc else { return }
                self.presentedHC = nil
                self.presentedSheet = nil
                self.appliedDetentSpec = nil
                self.appliedPresentationMode = nil
                self.parent.onDismissed(current)
                self.hostVC?.reclaimKeyFocusIfIdle()
            }

            presentedHC = hc
            presentedSheet = sheetKind
            appliedDetentSpec = parent.detentSpec
            appliedPresentationMode = mode

            // Note: keep initial alpha >= 0.2 (> 0.01 UIKit hidden threshold) so first-responder focus
            // and software keyboard presentation succeed immediately on frame 1.
            activePresenter.present(hc, animated: false) { [weak self] in
                guard let self, let h = self.hostVC else { return }
                self.sync(host: h)
            }
            if let sheetView = hc.presentationController?.presentedView {
                sheetView.alpha = 0.2
                switch mode {
                case .desktopFormSheet:
                    sheetView.transform = CGAffineTransform(scaleX: 0.97, y: 0.97)
                case .compactBottomSheet:
                    sheetView.transform = CGAffineTransform(translationX: 0, y: 18)
                }
                UIView.animate(
                    withDuration: InterleafMotion.snapDuration,
                    delay: 0,
                    options: [.curveEaseOut, .allowUserInteraction]
                ) {
                    sheetView.alpha = 1
                    sheetView.transform = .identity
                }
            }
        }

        private func dismissCurrent(
            old: RootSheetKind,
            hc: FastSheetHostingController,
            from host: FastSheetAnchorController,
            instant: Bool
        ) {
            guard !isDismissing else { return }
            let immediate = instant || old == .omnibox || old == .chapter
            let wasDesktop = if case .desktopFormSheet = appliedPresentationMode { true } else { false }
            isDismissing = true
            hc.onFastDismissRequest = nil
            hc.onExternalDismiss = nil
            UIView.performWithoutAnimation {
                hc.view.endEditing(true)
                if immediate {
                    // Hide sheet + scrim immediately on the current display frame so the destination
                    // underneath is visible in <= 1 frame without waiting ~250ms for UIKit sheet teardown.
                    hc.presentationController?.containerView?.isHidden = true
                }
            }

            let finish: () -> Void = { [weak self, weak hc, weak host] in
                guard let self else { return }
                let activePresenter = hc?.presentingViewController ?? host.map { self.presenter(for: $0) }
                let complete: () -> Void = { [weak self] in
                    guard let self else { return }
                    self.presentedHC = nil
                    self.presentedSheet = nil
                    self.appliedDetentSpec = nil
                    self.appliedPresentationMode = nil
                    self.isDismissing = false
                    self.parent.onDismissed(old)
                    if let h = self.hostVC {
                        self.sync(host: h)
                        h.reclaimKeyFocusIfIdle()
                    }
                }
                if let activePresenter, activePresenter.presentedViewController != nil {
                    UIView.performWithoutAnimation {
                        activePresenter.dismiss(animated: false, completion: complete)
                    }
                } else {
                    complete()
                }
            }

            if immediate {
                finish()
                return
            }

            let sheetView = hc.presentationController?.presentedView ?? hc.view
            UIView.animate(
                withDuration: InterleafMotion.pressDuration,
                delay: 0,
                options: [.curveEaseIn, .beginFromCurrentState]
            ) {
                sheetView?.alpha = 0
                sheetView?.transform = wasDesktop
                    ? CGAffineTransform(scaleX: 0.97, y: 0.97)
                    : CGAffineTransform(translationX: 0, y: 18)
            } completion: { _ in
                finish()
            }
        }

        // Native interactive swipe-down or backdrop-click dismiss starting -> resign keyboard immediately
        func presentationControllerWillDismiss(_ presentationController: UIPresentationController) {
            presentationController.presentedViewController.view.endEditing(true)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }

        // Native interactive swipe-down or backdrop-click dismiss finished
        func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
            presentationController.presentedViewController.view.endEditing(true)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            guard let old = presentedSheet else { return }
            presentedHC = nil
            presentedSheet = nil
            appliedDetentSpec = nil
            appliedPresentationMode = nil
            isDismissing = false
            parent.onDismissed(old)
            hostVC?.reclaimKeyFocusIfIdle()
        }

        // Native interactive detent drag changed
        func sheetPresentationControllerDidChangeSelectedDetentIdentifier(
            _ sheetPresentationController: UISheetPresentationController
        ) {
            guard let id = sheetPresentationController.selectedDetentIdentifier,
                  let matched = parent.detentSpec.detents.first(where: { $0.identifier == id })
            else { return }
            appliedDetentSpec = FastSheetDetentSpec(detents: parent.detentSpec.detents, selected: matched)
            parent.onDetentChanged(matched)
        }
    }
}

// MARK: - Native UIKit Duo Split Divider (UIPointerInteraction + 120fps Pan + VoiceOver Adjustable)

private struct DuoDividerHandleView: UIViewRepresentable {
    let axis: DuoSplitAxis
    let dividerPosition: CGFloat
    let readerRatio: Double
    let restingColor: UIColor
    let activeColor: UIColor
    let onDragPosition: (CGFloat) -> Void
    let onDoubleTapReset: () -> Void
    let onStepRatio: (Double) -> Void

    func makeUIView(context: Context) -> DividerControlView {
        let v = DividerControlView()
        apply(to: v)
        return v
    }

    func updateUIView(_ uiView: DividerControlView, context: Context) {
        apply(to: uiView)
    }

    private func apply(to v: DividerControlView) {
        v.axis = axis
        v.currentDividerPosition = dividerPosition
        v.readerRatio = readerRatio
        v.restingColor = restingColor
        v.activeColor = activeColor
        v.onDragPosition = onDragPosition
        v.onDoubleTapReset = onDoubleTapReset
        v.onStepRatio = onStepRatio
    }

    final class DividerControlView: UIView, UIPointerInteractionDelegate {
        var axis: DuoSplitAxis = .horizontal {
            didSet {
                if axis != oldValue {
                    setNeedsLayout()
                }
            }
        }
        var currentDividerPosition: CGFloat = 0
        var readerRatio: Double = DuoLayoutSpec.defaultSplitRatio {
            didSet { updateAccessibilityValue() }
        }
        var restingColor: UIColor = .separator {
            didSet { updateLineStyle() }
        }
        var activeColor: UIColor = .tintColor {
            didSet { updateLineStyle() }
        }
        var onDragPosition: ((CGFloat) -> Void)?
        var onDoubleTapReset: (() -> Void)?
        var onStepRatio: ((Double) -> Void)?

        private let lineLayer = CALayer()
        private var isHovered = false {
            didSet {
                if isHovered != oldValue {
                    updateLineStyle()
                }
            }
        }
        private var isDragging = false {
            didSet {
                if isDragging != oldValue {
                    updateLineStyle()
                }
            }
        }
        private var dragStartPosition: CGFloat = 0

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isUserInteractionEnabled = true
            isAccessibilityElement = true
            accessibilityTraits = [.adjustable]
            accessibilityLabel = "Resize Reader and Raw panes"
            accessibilityHint = "Drag to resize, swipe up or down to adjust, or double tap to reset 50/50 split"
            layer.addSublayer(lineLayer)

            addInteraction(UIPointerInteraction(delegate: self))

            let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
            addGestureRecognizer(hover)

            let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            pan.maximumNumberOfTouches = 1
            addGestureRecognizer(pan)

            let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap))
            doubleTap.numberOfTapsRequired = 2
            addGestureRecognizer(doubleTap)

            updateLineStyle()
            updateAccessibilityValue()
        }

        required init?(coder: NSCoder) {
            nil
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            let thickness: CGFloat = (isDragging || isHovered) ? 2 : DuoLayoutSpec.dividerWidth
            switch axis {
            case .horizontal:
                let x = ((bounds.width - thickness) / 2).rounded(.toNearestOrAwayFromZero)
                lineLayer.frame = CGRect(x: x, y: 0, width: thickness, height: bounds.height)
            case .vertical:
                let y = ((bounds.height - thickness) / 2).rounded(.toNearestOrAwayFromZero)
                lineLayer.frame = CGRect(x: 0, y: y, width: bounds.width, height: thickness)
            }
            CATransaction.commit()
        }

        private func updateLineStyle() {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            lineLayer.backgroundColor = (isDragging || isHovered ? activeColor : restingColor).cgColor
            CATransaction.commit()
            setNeedsLayout()
        }

        private func updateAccessibilityValue() {
            let readerPct = Int((readerRatio * 100).rounded())
            let rawPct = max(0, 100 - readerPct)
            accessibilityValue = "Reader \(readerPct) percent, Raw \(rawPct) percent"
        }

        override func accessibilityIncrement() {
            onStepRatio?(0.05)
        }

        override func accessibilityDecrement() {
            onStepRatio?(-0.05)
        }

        @objc private func handleHover(_ gr: UIHoverGestureRecognizer) {
            switch gr.state {
            case .began, .changed:
                isHovered = true
            default:
                isHovered = false
            }
        }

        @objc private func handlePan(_ gr: UIPanGestureRecognizer) {
            switch gr.state {
            case .began:
                isDragging = true
                dragStartPosition = currentDividerPosition
            case .changed:
                let tr = gr.translation(in: window ?? self)
                let delta = axis == .horizontal ? tr.x : tr.y
                onDragPosition?(dragStartPosition + delta)
            default:
                isDragging = false
            }
        }

        @objc private func handleDoubleTap() {
            onDoubleTapReset?()
        }

        func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
            let style: UIPointerStyle
            switch axis {
            case .horizontal:
                style = UIPointerStyle(shape: .verticalBeam(length: 26), constrainedAxes: [])
                style.accessories = [.arrow(.left), .arrow(.right)]
            case .vertical:
                style = UIPointerStyle(shape: .horizontalBeam(length: 26), constrainedAxes: [])
                style.accessories = [.arrow(.top), .arrow(.bottom)]
            }
            return style
        }
    }
}
