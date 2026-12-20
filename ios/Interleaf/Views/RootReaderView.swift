import SwiftUI
import UIKit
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
                        dockHidden: $dockHiddenByScroll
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
                .animation(InterleafMotion.snap, value: isDockHidden)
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
                isDark: store.theme == .ink,
                hasImmediatePendingAction: pendingFileImporter || store.pendingSheetAction != nil,
                makeContent: { sheet in AnyView(sheetContent(for: sheet)) },
                onDetentChanged: { handleDetentChanged($0) },
                onSwappedAway: { old in
                    if old == .omnibox { store.filterPickerOpen = false }
                    if old == .chapter { store.chapterPickerBook = nil }
                },
                onDismissed: { dismissed in handleFastSheetDismissed(dismissed) }
            )
            .allowsHitTesting(false)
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
                detents: [.height(475), .large],
                selected: FastDetent.fromSwiftUI(displayDetent, fallback: .height(475))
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
        case .controls, .omnibox, .docs, .engraver:
            return FastSheetDetentSpec(detents: [.large], selected: .large)
        }
    }

    @ViewBuilder
    private func sheetContent(for sheet: RootSheetKind) -> some View {
        switch sheet {
        case .chapter:
            ChapterPickerSheetView(store: store)
        case .display:
            DisplaySettingsSheetView(store: store, detent: $displayDetent)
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
        case .controls, .omnibox, .docs, .engraver:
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
            displayDetent = .height(475)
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
}

// MARK: - <=85ms Native UISheetPresentationController Host

private enum RootSheetKind: Equatable {
    case chapter
    case display
    case passage(PassageSelection)
    case controls
    case omnibox
    case docs
    case spaces
    case engraver(EngraveRequest)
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

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Self.focusAutoFocusResponder(in: view)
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

    static func focusAutoFocusResponder(in root: UIView) {
        if let target = root as? AutoFocusableTextView {
            target.focusIfAutoFocusEnabled()
            return
        }
        for sub in root.subviews {
            focusAutoFocusResponder(in: sub)
        }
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
    }
}

private struct FastSheetHost: UIViewControllerRepresentable {
    let activeSheet: RootSheetKind?
    let detentSpec: FastSheetDetentSpec
    let isDark: Bool
    let hasImmediatePendingAction: Bool
    let makeContent: (RootSheetKind) -> AnyView
    let onDetentChanged: (FastDetent) -> Void
    let onSwappedAway: (RootSheetKind) -> Void
    let onDismissed: (RootSheetKind) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIViewController(context: Context) -> FastSheetAnchorController {
        let vc = FastSheetAnchorController()
        vc.onAppearInWindow = { [weak coord = context.coordinator, weak vc] in
            guard let coord, let vc else { return }
            coord.sync(host: vc)
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: FastSheetAnchorController, context: Context) {
        context.coordinator.parent = self
        context.coordinator.sync(host: uiViewController)
    }

    @MainActor
    final class Coordinator: NSObject, UISheetPresentationControllerDelegate {
        var parent: FastSheetHost
        weak var hostVC: FastSheetAnchorController?
        weak var presentedHC: FastSheetHostingController?
        var presentedSheet: RootSheetKind?
        var appliedDetentSpec: FastSheetDetentSpec?
        var isDismissing = false

        init(_ parent: FastSheetHost) {
            self.parent = parent
        }

        private func presenter(for host: FastSheetAnchorController) -> UIViewController {
            host.view.window?.rootViewController ?? host
        }

        func sync(host: FastSheetAnchorController) {
            hostVC = host
            guard host.view.window != nil, !isDismissing else { return }

            if let stale = presentedSheet, presentedHC == nil {
                presentedSheet = nil
                appliedDetentSpec = nil
                parent.onDismissed(stale)
                return
            }

            let target = parent.activeSheet

            // 1. Same sheet still active -> update theme & detents in place (<= 80ms)
            if let target, target == presentedSheet, let hc = presentedHC {
                let style: UIUserInterfaceStyle = parent.isDark ? .dark : .light
                if hc.overrideUserInterfaceStyle != style {
                    hc.overrideUserInterfaceStyle = style
                }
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
                return
            }

            // 2. Sheet A -> Sheet B in-place swap (0ms VC teardown, <= 80ms detent morph)
            if let target, let old = presentedSheet, let hc = presentedHC {
                guard !hc.isBeingPresented else { return }
                presentedSheet = target
                appliedDetentSpec = parent.detentSpec
                hc.overrideUserInterfaceStyle = parent.isDark ? .dark : .light
                UIView.performWithoutAnimation {
                    hc.view.endEditing(true)
                    hc.rootView = parent.makeContent(target)
                }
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
                if target == .omnibox {
                    DispatchQueue.main.async { [weak hc] in
                        guard let view = hc?.view else { return }
                        FastSheetHostingController.focusAutoFocusResponder(in: view)
                    }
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
            let hc = FastSheetHostingController(rootView: parent.makeContent(sheetKind))
            hc.modalPresentationStyle = .pageSheet
            hc.overrideUserInterfaceStyle = parent.isDark ? .dark : .light
            if let sheet = hc.sheetPresentationController {
                sheet.prefersGrabberVisible = true
                sheet.preferredCornerRadius = 22
                sheet.detents = parent.detentSpec.detents.map { $0.uiDetent() }
                sheet.selectedDetentIdentifier = parent.detentSpec.selected.identifier
                sheet.delegate = self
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
                self.parent.onDismissed(current)
            }

            presentedHC = hc
            presentedSheet = sheetKind
            appliedDetentSpec = parent.detentSpec

            // Note: keep initial alpha >= 0.2 (> 0.01 UIKit hidden threshold) so first-responder focus
            // and software keyboard presentation succeed immediately on frame 1.
            activePresenter.present(hc, animated: false) { [weak self] in
                guard let self, let h = self.hostVC else { return }
                self.sync(host: h)
            }
            if let sheetView = hc.sheetPresentationController?.presentedView {
                sheetView.alpha = 0.2
                sheetView.transform = CGAffineTransform(translationX: 0, y: 18)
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
            isDismissing = true
            hc.onFastDismissRequest = nil
            hc.onExternalDismiss = nil
            UIView.performWithoutAnimation {
                hc.view.endEditing(true)
                if immediate {
                    // Hide sheet + scrim immediately on the current display frame so the destination
                    // underneath is visible in <= 1 frame without waiting ~250ms for UIKit sheet teardown.
                    hc.sheetPresentationController?.containerView?.isHidden = true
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
                    self.isDismissing = false
                    self.parent.onDismissed(old)
                    if let h = self.hostVC {
                        self.sync(host: h)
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

            let sheetView = hc.sheetPresentationController?.presentedView ?? hc.view
            UIView.animate(
                withDuration: InterleafMotion.pressDuration,
                delay: 0,
                options: [.curveEaseIn, .beginFromCurrentState]
            ) {
                sheetView?.alpha = 0
                sheetView?.transform = CGAffineTransform(translationX: 0, y: 18)
            } completion: { _ in
                finish()
            }
        }

        // Native interactive swipe-down dismiss starting -> resign keyboard immediately so it never sticks over Reader
        func presentationControllerWillDismiss(_ presentationController: UIPresentationController) {
            presentationController.presentedViewController.view.endEditing(true)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }

        // Native interactive swipe-down dismiss finished
        func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
            presentationController.presentedViewController.view.endEditing(true)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            guard let old = presentedSheet else { return }
            presentedHC = nil
            presentedSheet = nil
            appliedDetentSpec = nil
            isDismissing = false
            parent.onDismissed(old)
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
