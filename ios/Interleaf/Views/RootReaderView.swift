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
    @State private var fileImporterPresented = false
    @State private var pendingFileImporter = false
    @State private var keyboardVisible = false
    @State private var dockHiddenByScroll = false
    @State private var rawEditorFocused = false
    @State private var containerSize: CGSize = .zero
    @State private var passageDetent: PresentationDetent = .medium
    @State private var displayDetent: PresentationDetent = .height(475)
    @State private var spacesDetent: PresentationDetent = .medium
    @State private var chapterBooksDetent: PresentationDetent = .medium
    @State private var chapterLargeBookDetent: PresentationDetent = .large

    var body: some View {
        let p = store.palette
        let isDockHidden = dockHiddenByScroll
            || keyboardVisible
            || store.selection != nil
            || store.openPanel != .none
            || store.engraveRequest != nil
            || store.pendingConvert != nil
            || store.pendingSheetAction != nil
            || pendingFileImporter

        GeometryReader { geo in
            let canSplit = SplitLayoutSpec.supportsSplit(containerWidth: geo.size.width)
            let effectiveCompactFallback: ViewMode = rawEditorFocused ? .raw : store.splitCompactPane
            let layout = SplitLayoutSpec.resolve(
                viewMode: store.viewMode,
                rawSide: store.splitRawSide,
                readerRatio: store.splitRatio,
                compactFallbackPane: effectiveCompactFallback,
                containerSize: geo.size
            )

            let readerDockHidden = Binding<Bool>(
                get: { dockHiddenByScroll },
                set: { if layout.showsReader { dockHiddenByScroll = $0 } }
            )
            let rawDockHidden = Binding<Bool>(
                get: { dockHiddenByScroll },
                set: { if layout.showsRaw { dockHiddenByScroll = $0 } }
            )

            ZStack(alignment: .bottom) {
                // Layer 0 / 0B — Book Reader (stable identity across single <-> side-by-side Split & fold/unfold)
                // + Raw `.leaf` across a crisp 1px architectural crease on unfolded Apple iPhone Duo, iPad, and Mac.
                SplitPaneLayout(geometry: layout, dividerHitThickness: 16) {
                    ReaderStreamView(
                        store: store,
                        dockHidden: readerDockHidden,
                        effectiveDockHidden: isDockHidden
                    )
                    .clipped()
                    .opacity(layout.showsReader ? 1 : 0)
                    .allowsHitTesting(layout.showsReader)
                    .accessibilityHidden(!layout.showsReader)
                    .layoutValue(key: SplitPaneSlotKey.self, value: .reader)
                    .zIndex(0)

                    if layout.showsRaw {
                        RawWorkspaceView(
                            store: store,
                            dockHidden: rawDockHidden,
                            effectiveDockHidden: isDockHidden,
                            keyboardVisible: keyboardVisible,
                            isSplitMode: layout.isSplitActive,
                            onRequestImportFile: { fileImporterPresented = true },
                            onEditorFocusChanged: { focused in
                                if rawEditorFocused != focused {
                                    rawEditorFocused = focused
                                }
                                if focused && store.viewMode == .split {
                                    store.splitCompactPane = .raw
                                }
                            }
                        )
                        .clipped()
                        .transition(.identity)
                        .layoutValue(key: SplitPaneSlotKey.self, value: .raw)
                        .zIndex(1)
                    }

                    if layout.isSplitActive, let dividerX = layout.dividerX {
                        SplitDividerHandleView(
                            dividerX: dividerX,
                            readerRatio: layout.clampedReaderRatio,
                            restingColor: UIColor(p.border),
                            activeColor: p.uiAccent.withAlphaComponent(0.70),
                            onDragX: { nextX in
                                let prevRatio = store.splitRatio
                                let nextRatio = SplitLayoutSpec.readerRatio(
                                    forDividerX: nextX,
                                    rawSide: store.splitRawSide,
                                    containerWidth: geo.size.width,
                                    snapToCenter: true
                                )
                                if prevRatio != SplitLayoutSpec.defaultSplitRatio && nextRatio == SplitLayoutSpec.defaultSplitRatio {
                                    InterleafHaptics.detent()
                                }
                                store.splitRatio = nextRatio
                            },
                            onDoubleTapReset: {
                                InterleafHaptics.soft()
                                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                    store.resetSplitRatio()
                                }
                            },
                            onStepRatio: { delta in
                                store.splitRatio = SplitLayoutSpec.clampReaderRatio(
                                    store.splitRatio + delta,
                                    containerWidth: geo.size.width
                                )
                            }
                        )
                        .ignoresSafeArea(.container, edges: .bottom)
                        .layoutValue(key: SplitPaneSlotKey.self, value: .divider)
                        .zIndex(5)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(p.bg.ignoresSafeArea())
                .zIndex(0)

                // Liquid Glass Confirmation Toast
                if let toast = store.toastMessage {
                    VStack {
                        Text(toast)
                            .font(InterleafFonts.ui(13, weight: .semibold))
                            .foregroundStyle(p.ink)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, layout.showsRaw ? 56 : 10)
                        Spacer()
                    }
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
                    .zIndex(10)
                }

                // Layer 0 — Floating Liquid Glass Pill + Sibling Reader/Raw FAB
                // Pure GPU translation keeps opacity == 1.0 and scale == 1.0 so iOS 26 Liquid Glass
                // never enters offscreen group-opacity compositing or flashes its live backdrop.
                FloatingDockView(
                    store: store,
                    canSplit: canSplit,
                    isSplitActive: layout.isSplitActive
                )
                .offset(y: isDockHidden ? 130 : 0)
                .allowsHitTesting(!isDockHidden)
                .accessibilityHidden(isDockHidden)
                .animation(reduceMotion ? nil : InterleafMotion.dockSpring, value: isDockHidden)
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
        .onChange(of: store.streamEpoch) { _, _ in
            dockHiddenByScroll = false
        }
        .onChange(of: store.viewMode) { _, _ in
            dockHiddenByScroll = false
        }
        .onChange(of: store.openPanel) { _, newPanel in
            if newPanel == .none
                && store.selection == nil
                && store.engraveRequest == nil
                && store.pendingSheetAction == nil
                && !pendingFileImporter {
                dockHiddenByScroll = false
            }
        }
        .onChange(of: store.selection) { oldSel, newSel in
            if oldSel == nil, newSel != nil {
                if store.pendingNotePrefill != nil {
                    passageDetent = .large
                } else if let compare = store.xrefCompare {
                    passageDetent = PassageSheetView.preferredDetent(
                        for: compare,
                        artifacts: store.mergedDoc.artifacts
                    )
                } else {
                    passageDetent = .medium
                }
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
            if InterleafCommandHub.shared.store === store {
                InterleafCommandHub.shared.store = nil
                InterleafCommandHub.shared.onToggleOmnibox = nil
                InterleafCommandHub.shared.onOpenPanel = nil
                InterleafCommandHub.shared.onToggleRaw = nil
                InterleafCommandHub.shared.onToggleSplit = nil
                InterleafCommandHub.shared.onFlipSplitSide = nil
                InterleafCommandHub.shared.onToggleSplitSync = nil
                InterleafCommandHub.shared.onTriggerFind = nil
                InterleafCommandHub.shared.onStepChapter = nil
                InterleafCommandHub.shared.onNavigateHistory = nil
                InterleafCommandHub.shared.onHandleEscape = nil
                InterleafCommandHub.shared.onFormatDocument = nil
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            switch newPhase {
            case .background:
                store.flushPendingPersistence()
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
        // Layer 1 — Unified <=85ms Native UISheetPresentationController Host (all root sheets)
        .background(
            FastSheetHost(
                activeSheet: activeSheet,
                detentSpec: activeSheetDetentSpec,
                chapterBookChapters: store.chapterPickerBook.flatMap { BibleCanon.bookByCode[$0]?.chapters },
                compareOpen: store.xrefCompare != nil,
                isDark: store.theme == .ink,
                hasImmediatePendingAction: pendingFileImporter || store.pendingSheetAction != nil,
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
        // Native iOS Files Importer (supports .leaf, stamped .png/.pdf, photos for offline Vision OCR, .txt, .md, .html, .csv, .json)
        .fileImporter(
            isPresented: $fileImporterPresented,
            allowedContentTypes: [.plainText, .html, .commaSeparatedText, .json, .image, .pdf, .data],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls):
                store.importPickedURLs(urls, preferConvertPreview: store.viewMode == .raw)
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
        if store.pendingConvert != nil { return .convert }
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
            let baseH: CGFloat = canSplitNow ? (store.viewMode == .split ? 571 : 523) : 475
            let detents: [FastDetent] = [.height(baseH), .large]
            let candidate = FastDetent.fromSwiftUI(displayDetent, fallback: .height(baseH))
            let selected = detents.contains(candidate) ? candidate : .height(baseH)
            return FastSheetDetentSpec(detents: detents, selected: selected)
        case .passage:
            let resolvedPassageDetent: PresentationDetent = {
                if passageDetent != .medium { return passageDetent }
                if store.pendingNotePrefill != nil { return .large }
                if let compare = store.xrefCompare {
                    return PassageSheetView.preferredDetent(for: compare, artifacts: store.mergedDoc.artifacts)
                }
                return .medium
            }()
            return FastSheetDetentSpec(
                detents: [.medium, .fraction(0.76), .large],
                selected: FastDetent.fromSwiftUI(resolvedPassageDetent, fallback: .medium)
            )
        case .spaces:
            return FastSheetDetentSpec(
                detents: [.medium, .large],
                selected: FastDetent.fromSwiftUI(spacesDetent, fallback: .medium)
            )
        case .convert, .controls, .omnibox, .docs, .triage, .engraver:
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
                canSplit: canSplitNow
            )
        case .passage(let sel):
            PassageSheetView(store: store, selection: sel, detent: $passageDetent)
        case .controls:
            StudyControlsSheet(store: store, canSplit: canSplitNow) {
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
        case .convert:
            if let pending = store.pendingConvert {
                ConvertPreviewSheet(
                    store: store,
                    pending: pending,
                    onApplied: {}
                )
            } else {
                Color.clear
            }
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
        case .convert, .controls, .omnibox, .docs, .triage, .engraver:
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
            let baseH: CGFloat = canSplitNow ? (store.viewMode == .split ? 571 : 523) : 475
            displayDetent = .height(baseH)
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
        case .convert:
            if store.pendingConvert != nil { store.pendingConvert = nil }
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

    private var canSplitNow: Bool {
        SplitLayoutSpec.supportsSplit(containerWidth: containerSize.width)
    }

    private var isReaderVisibleNow: Bool {
        if store.viewMode == .split && !canSplitNow {
            return store.splitCompactPane != .raw
        }
        return store.viewMode.showsReader
    }

    private var isRawVisibleNow: Bool {
        if store.viewMode == .split && !canSplitNow {
            return store.splitCompactPane == .raw
        }
        return store.viewMode.showsRaw
    }

    private func bindCommandHub() {
        let hub = InterleafCommandHub.shared
        hub.store = store
        hub.onToggleOmnibox = { handleToggleOmniboxCommand() }
        hub.onOpenPanel = { panel in handleOpenPanelCommand(panel) }
        hub.onToggleRaw = { openAll in handleToggleRawCommand(openAll: openAll) }
        hub.onToggleSplit = { handleToggleSplitCommand() }
        hub.onFlipSplitSide = { handleFlipSplitSideCommand() }
        hub.onToggleSplitSync = { handleToggleSplitSyncCommand() }
        hub.onTriggerFind = { handleTriggerFindCommand() }
        hub.onStepChapter = { delta in handleStepChapterCommand(delta: delta) }
        hub.onNavigateHistory = { delta in handleNavigateHistoryCommand(delta: delta) }
        hub.onHandleEscape = { handleEscapeCommand() }
        hub.onFormatDocument = { handleFormatCommand() }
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
            if store.viewMode == .split {
                if !canSplitNow {
                    store.splitCompactPane = .raw
                }
            } else {
                store.viewMode = .raw
            }
        } else if store.viewMode == .split && !canSplitNow {
            store.splitCompactPane = store.splitCompactPane == .raw ? .reader : .raw
        } else {
            store.viewMode = store.viewMode == .reader ? .raw : .reader
        }
    }

    private func handleToggleSplitCommand() {
        InterleafHaptics.medium()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            store.toggleSplit()
        }
    }

    private func handleFlipSplitSideCommand() {
        InterleafHaptics.select()
        store.clearSelection()
        store.engraveRequest = nil
        store.openPanel = .none
        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            store.flipSplitSide()
        }
    }

    private func handleToggleSplitSyncCommand() {
        InterleafHaptics.select()
        withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
            if store.viewMode != .split {
                store.viewMode = .split
            }
            store.toggleSplitSync()
        }
    }

    private func handleTriggerFindCommand() {
        if isRawVisibleNow && activeSheet == nil {
            InterleafCommandHub.shared.onRawOpenFind?(false)
        } else {
            handleToggleOmniboxCommand()
        }
    }

    private func handleStepChapterCommand(delta: Int) {
        guard activeSheet == nil else { return }
        let moved = delta < 0 ? store.goToPreviousChapter() : store.goToNextChapter()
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
        if isRawVisibleNow, let rawFormat = InterleafCommandHub.shared.onRawFormat {
            rawFormat()
        } else {
            _ = store.formatSource()
        }
    }

    @discardableResult
    private func handleEscapeCommand() -> Bool {
        if store.pendingConvert != nil {
            store.pendingConvert = nil
            return true
        }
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
        if store.viewMode == .raw {
            if InterleafCommandHub.shared.onRawCloseFind?() == true {
                return true
            }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            return true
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
        case .quickNote:
            store.openBrainstorm()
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
    case convert

    /// True when both sheets occupy the same logical slot (e.g. extending a verse range
    /// inside `.passage` updates `PassageSheetView` in place without tearing down `@State` or keyboard).
    func isSameSlot(as other: RootSheetKind) -> Bool {
        if self == other { return true }
        if case .passage = self, case .passage = other {
            return true
        }
        return false
    }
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
    case quickNote
    case openDocs
}

enum FastSheetPresentationMode: Equatable {
    case compactBottomSheet
    case desktopFormSheet(CGSize)
}

enum FastSheetLayoutSpec {
    /// Resolves compact iPhone bottom-sheet vs centered Mac/iPad/unfolded Apple iPhone Duo form-sheet geometry.
    /// Clamps centered sheet size within `containerSize` (when known) so sheets on compact regular×regular
    /// canvases (e.g., 7.6" unfolded Apple iPhone Duo) always maintain symmetrical Apple HIG breathing margins.
    @MainActor
    static func resolve(
        kind: RootSheetKind,
        isDesktop: Bool,
        chapterBookChapters: Int?,
        compareOpen: Bool,
        containerSize: CGSize? = nil
    ) -> FastSheetPresentationMode {
        guard isDesktop else { return .compactBottomSheet }
        let ideal: CGSize
        switch kind {
        case .omnibox:
            ideal = CGSize(width: 640, height: 580)
        case .chapter:
            if let ch = chapterBookChapters,
               let fitted = ChapterPickerSheetView.fittedDetentHeight(forChapters: ch) {
                ideal = CGSize(width: 540, height: min(560, max(320, fitted + 24)))
            } else {
                ideal = CGSize(width: 560, height: 580)
            }
        case .display:
            ideal = CGSize(width: 460, height: 540)
        case .passage:
            ideal = CGSize(width: 560, height: compareOpen ? 640 : 600)
        case .spaces:
            ideal = CGSize(width: 600, height: 640)
        case .controls:
            ideal = CGSize(width: 620, height: 660)
        case .docs:
            ideal = CGSize(width: 640, height: 680)
        case .triage:
            ideal = CGSize(width: 600, height: 640)
        case .engraver:
            ideal = CGSize(width: 660, height: 700)
        case .convert:
            ideal = CGSize(width: 600, height: 640)
        }
        guard let bounds = containerSize, bounds.width > 0, bounds.height > 0 else {
            return .desktopFormSheet(ideal)
        }
        let maxW = max(340, bounds.width - 48)
        let maxH = max(360, bounds.height - 64)
        return .desktopFormSheet(CGSize(width: min(ideal.width, maxW), height: min(ideal.height, maxH)))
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
        if d == .height(475) { return .height(475) }
        if d == .height(523) { return .height(523) }
        if d == .height(571) { return .height(571) }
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
                ("n", [], #selector(cmdBareQuickNote)),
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
    @objc private func cmdBareQuickNote() { onBareKeyAction?(.quickNote) }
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
        context.coordinator.parent = self
        uiViewController.canHandleBareReadingKeys = canHandleBareReadingKeys
        uiViewController.onEscapeKey = onEscapeKey
        uiViewController.onBareKeyAction = onBareKeyAction
        context.coordinator.sync(host: uiViewController)
    }

    @MainActor
    final class Coordinator: NSObject, UISheetPresentationControllerDelegate {
        var parent: FastSheetHost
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

        private func sheetBackgroundUIColor(for sheetKind: RootSheetKind) -> UIColor {
            let palette = parent.isDark ? ThemePalette.ink : ThemePalette.paper
            switch sheetKind {
            case .triage:
                return UIColor(palette.bg)
            default:
                return UIColor(palette.sheetBg)
            }
        }

        private func resolvePresentationMode(for sheetKind: RootSheetKind, host: FastSheetAnchorController) -> FastSheetPresentationMode {
            let activePresenter = presenter(for: host)
            let isDesktop = InterleafPlatform.isDesktopSheet(
                uiHorizontalSizeClass: activePresenter.traitCollection.horizontalSizeClass,
                uiVerticalSizeClass: activePresenter.traitCollection.verticalSizeClass
            )
            return FastSheetLayoutSpec.resolve(
                kind: sheetKind,
                isDesktop: isDesktop,
                chapterBookChapters: parent.chapterBookChapters,
                compareOpen: parent.compareOpen,
                containerSize: activePresenter.view.bounds.size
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

            // 1. Same sheet slot still active -> update theme, dynamic fold/unfold environment & detents/size
            // in place without resetting SwiftUI `@State` or dismissing the keyboard.
            if let target, let current = presentedSheet, target.isSameSlot(as: current), let hc = presentedHC {
                presentedSheet = target
                let style: UIUserInterfaceStyle = parent.isDark ? .dark : .light
                if hc.overrideUserInterfaceStyle != style {
                    hc.overrideUserInterfaceStyle = style
                }
                let bgColor = sheetBackgroundUIColor(for: target)
                if hc.view.backgroundColor != bgColor {
                    hc.view.backgroundColor = bgColor
                }
                hc.onEscapeKey = parent.onEscapeKey
                hc.onToggleOmniboxKey = parent.onToggleOmniboxKey

                let mode = resolvePresentationMode(for: target, host: host)
                let wasDesktop: Bool = if case .desktopFormSheet = appliedPresentationMode { true } else { false }
                let isDesktop: Bool = if case .desktopFormSheet = mode { true } else { false }
                if wasDesktop != isDesktop {
                    UIView.performWithoutAnimation {
                        hc.rootView = AnyView(
                            parent.makeContent(target)
                                .environment(\.interleafDesktopSheet, isDesktop)
                        )
                    }
                }

                switch mode {
                case .desktopFormSheet(let size):
                    if appliedPresentationMode != mode {
                        appliedPresentationMode = mode
                        if let sheet = hc.sheetPresentationController {
                            sheet.prefersGrabberVisible = false
                        }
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
                    if (appliedDetentSpec != parent.detentSpec || wasDesktop != isDesktop), let sheet = hc.sheetPresentationController {
                        let prev = appliedDetentSpec
                        appliedDetentSpec = parent.detentSpec
                        let detentsChanged = prev?.detents != parent.detentSpec.detents || wasDesktop != isDesktop
                        sheet.prefersGrabberVisible = parent.detentSpec.detents.count > 1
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
                hc.view.backgroundColor = sheetBackgroundUIColor(for: target)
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
                    if let sheet = hc.sheetPresentationController {
                        sheet.prefersGrabberVisible = false
                    }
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
                        sheet.prefersGrabberVisible = self.parent.detentSpec.detents.count > 1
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
            hc.view.backgroundColor = sheetBackgroundUIColor(for: sheetKind)
            hc.isModalInPresentation = false
            hc.onEscapeKey = parent.onEscapeKey
            hc.onToggleOmniboxKey = parent.onToggleOmniboxKey

            switch mode {
            case .desktopFormSheet(let size):
                hc.modalPresentationStyle = .formSheet
                hc.preferredContentSize = size
                if let sheet = hc.sheetPresentationController {
                    sheet.prefersGrabberVisible = false
                    sheet.preferredCornerRadius = nil
                    sheet.prefersEdgeAttachedInCompactHeight = true
                    sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
                    sheet.delegate = self
                }
            case .compactBottomSheet:
                hc.modalPresentationStyle = .pageSheet
                if let sheet = hc.sheetPresentationController {
                    sheet.prefersGrabberVisible = parent.detentSpec.detents.count > 1
                    sheet.preferredCornerRadius = nil
                    sheet.prefersEdgeAttachedInCompactHeight = true
                    sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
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

            // Present with animated:false so UIKit's stock ~400ms transition never blocks interaction,
            // then run a crisp <=80ms GPU transform slide while keeping `sheetView.alpha == 1.0`
            // (zero dimming-scrim bleed-through flash) and fading the dimming backdrop in sync.
            activePresenter.present(hc, animated: false) { [weak self] in
                guard let self, let h = self.hostVC else { return }
                self.sync(host: h)
            }
            if let pc = hc.presentationController, let sheetView = pc.presentedView {
                let backdropViews = (pc.containerView?.subviews ?? []).filter { $0 !== sheetView }
                for bv in backdropViews {
                    bv.alpha = 0
                }
                switch mode {
                case .desktopFormSheet:
                    sheetView.transform = CGAffineTransform(scaleX: 0.97, y: 0.97)
                case .compactBottomSheet:
                    sheetView.transform = CGAffineTransform(translationX: 0, y: 24)
                }
                UIView.animate(
                    withDuration: InterleafMotion.snapDuration,
                    delay: 0,
                    options: [.curveEaseOut, .allowUserInteraction]
                ) {
                    sheetView.transform = .identity
                    for bv in backdropViews {
                        bv.alpha = 1
                    }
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

// MARK: - Structural-Identity Side-by-Side Split Layout & Architectural Crease

private enum SplitPaneSlot: Equatable {
    case reader
    case raw
    case divider
}

private struct SplitPaneSlotKey: LayoutValueKey {
    static let defaultValue: SplitPaneSlot = .reader
}

private struct SplitPaneLayout: Layout {
    let geometry: SplitLayoutSpec.Geometry
    let dividerHitThickness: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(
            width: proposal.width ?? max(geometry.readerFrame.maxX, geometry.rawFrame.maxX),
            height: proposal.height ?? max(geometry.readerFrame.maxY, geometry.rawFrame.maxY)
        )
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for subview in subviews {
            switch subview[SplitPaneSlotKey.self] {
            case .reader:
                let f = geometry.readerFrame
                subview.place(
                    at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: f.width, height: f.height)
                )
            case .raw:
                let f = geometry.rawFrame
                subview.place(
                    at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: f.width, height: f.height)
                )
            case .divider:
                guard let pos = geometry.dividerX else { continue }
                let half = (dividerHitThickness - SplitLayoutSpec.dividerWidth) / 2
                subview.place(
                    at: CGPoint(x: bounds.minX + pos - half, y: bounds.minY),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: dividerHitThickness, height: bounds.height)
                )
            }
        }
    }
}

private struct SplitDividerHandleView: UIViewRepresentable {
    let dividerX: CGFloat
    let readerRatio: Double
    let restingColor: UIColor
    let activeColor: UIColor
    let onDragX: (CGFloat) -> Void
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
        v.currentDividerX = dividerX
        v.readerRatio = readerRatio
        v.restingColor = restingColor
        v.activeColor = activeColor
        v.onDragX = onDragX
        v.onDoubleTapReset = onDoubleTapReset
        v.onStepRatio = onStepRatio
    }

    final class DividerControlView: UIView, UIPointerInteractionDelegate {
        var currentDividerX: CGFloat = 0
        var readerRatio: Double = SplitLayoutSpec.defaultSplitRatio {
            didSet { updateAccessibilityValue() }
        }
        var restingColor: UIColor = .separator {
            didSet { updateLineStyle() }
        }
        var activeColor: UIColor = .tintColor {
            didSet { updateLineStyle() }
        }
        var onDragX: ((CGFloat) -> Void)?
        var onDoubleTapReset: (() -> Void)?
        var onStepRatio: ((Double) -> Void)?

        private let lineLayer = CALayer()
        private var isHovered = false {
            didSet { if isHovered != oldValue { updateLineStyle() } }
        }
        private var isDragging = false {
            didSet { if isDragging != oldValue { updateLineStyle() } }
        }
        private var dragStartX: CGFloat = 0

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isUserInteractionEnabled = true
            isAccessibilityElement = true
            accessibilityTraits = [.adjustable]
            accessibilityLabel = "Resize Reader and Raw panes"
            accessibilityHint = "Drag to resize or double tap to reset 50/50 split"
            layer.addSublayer(lineLayer)

            addInteraction(UIPointerInteraction(delegate: self))
            addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:))))

            let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            pan.maximumNumberOfTouches = 1
            addGestureRecognizer(pan)

            let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap))
            doubleTap.numberOfTapsRequired = 2
            addGestureRecognizer(doubleTap)

            updateLineStyle()
            updateAccessibilityValue()
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            let thickness: CGFloat = (isDragging || isHovered) ? 2 : SplitLayoutSpec.dividerWidth
            let x = ((bounds.width - thickness) / 2).rounded(.toNearestOrAwayFromZero)
            lineLayer.frame = CGRect(x: x, y: 0, width: thickness, height: bounds.height)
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
            accessibilityValue = "Reader \(readerPct) percent, Raw \(max(0, 100 - readerPct)) percent"
        }

        override func accessibilityIncrement() { onStepRatio?(0.05) }
        override func accessibilityDecrement() { onStepRatio?(-0.05) }

        @objc private func handleHover(_ gr: UIHoverGestureRecognizer) {
            isHovered = (gr.state == .began || gr.state == .changed)
        }

        @objc private func handlePan(_ gr: UIPanGestureRecognizer) {
            switch gr.state {
            case .began:
                isDragging = true
                dragStartX = currentDividerX
            case .changed:
                let tr = gr.translation(in: window ?? self)
                onDragX?(dragStartX + tr.x)
            default:
                isDragging = false
            }
        }

        @objc private func handleDoubleTap() { onDoubleTapReset?() }

        func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
            let style = UIPointerStyle(shape: .verticalBeam(length: 26), constrainedAxes: [])
            style.accessories = [.arrow(.left), .arrow(.right)]
            return style
        }
    }
}
