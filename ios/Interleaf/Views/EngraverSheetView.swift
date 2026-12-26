import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Unified native iOS 26 Washi Engraver sheet (`Passage | Note | Chapter | Label`):
/// - `Passage` / `Note` / `Chapter`: CoreGraphics Uncut Washi cards with embedded PNG `iTXt` `.leaf`
/// - `Label`: lazy-loaded zero-import WASM Scripture Label (canonical diet, coverage & provenance)
///   with QL subset slicing, external `.leaf`/`.png` inspection without mutating `store.source`,
///   opt-in `Embed .leaf` (default OFF), and 2× Retina PNG / SVG / Copy export.
struct EngraverSheetView: View {
    @Bindable var store: ReaderStore
    let request: EngraveRequest

    @State private var mode: EngraveMode
    @State private var chapterKey: String
    @State private var selectedNoteId: String?
    @State private var passageStartVerse: Int?
    @State private var passageEndVerse: Int?
    @State private var options: EngraveOptions = EngraveOptions.loadSaved()

    // Washi card deck state (Passage / Note / Chapter)
    @State private var slides: [RenderedWashiSlide] = []
    @State private var activeSlideIndex: Int = 0
    @State private var copiedActiveSlide: Bool = false
    @State private var renderTask: Task<Void, Never>?

    // Scripture Label state (Label scope — lazy WKWebView WASM host)
    @State private var labelHost: ScriptureLabelWebHost?
    @State private var labelEmbedLeaf: Bool = false
    @State private var labelTitleOverride: String = ""
    @State private var labelQuery: String
    @State private var labelExternalName: String?
    @State private var labelExternalSource: String?
    @State private var labelFileImporterPresented: Bool = false
    @State private var labelRendered: ScriptureLabelRenderResult?
    @State private var labelRendering: Bool = false
    @State private var labelError: String?
    @State private var labelRenderSeq: Int = 0
    @State private var labelRenderTask: Task<Void, Never>?
    @State private var labelExportingPng: Bool = false
    @State private var labelZoomed: Bool = false
    @State private var copiedSvg: Bool = false
    @State private var noticeMessage: String?

    @State private var shareURLs: [URL]?
    @FocusState private var focusedField: LabelInputField?

    private enum LabelInputField: Hashable {
        case ql
        case title
    }

    init(store: ReaderStore, request: EngraveRequest) {
        self.store = store
        self.request = request
        self._mode = State(initialValue: request.initialMode)
        self._chapterKey = State(initialValue: request.chapterKey)
        self._selectedNoteId = State(initialValue: request.noteId)
        self._passageStartVerse = State(initialValue: request.passageStartVerse)
        self._passageEndVerse = State(initialValue: request.passageEndVerse)
        self._labelQuery = State(initialValue: request.labelQuery ?? "")
    }

    private var sourceData: EngraveSourceData {
        EngraveDataBuilder.build(
            doc: store.mergedDoc,
            marksByVerse: store.marksByVerse,
            corpus: store.corpus,
            translation: store.translation,
            v11n: store.v11n,
            mode: mode == .label ? .chapter : mode,
            chapterKey: chapterKey,
            selectedNoteId: selectedNoteId,
            passageStartVerse: passageStartVerse,
            passageEndVerse: passageEndVerse,
            options: options,
            activeHumanActor: store.activeHumanActor
        )
    }

    private var activeLabelSource: (name: String, source: String, isExternal: Bool) {
        if let extSource = labelExternalSource {
            return (labelExternalName ?? "external.leaf", extSource, true)
        }
        if !store.primaryEnabled, let solo = store.enabledLayers.first {
            return (solo.name, solo.source, false)
        }
        return ("Active study", store.source, false)
    }

    private var cardRenderFingerprint: String {
        guard mode != .label else { return "label" }
        let s = sourceData
        let pRef = s.selectedPassage?.ref ?? "-"
        let nId = s.selectedNote?.id ?? "-"
        return [
            mode.rawValue,
            chapterKey,
            pRef,
            nId,
            options.theme.rawValue,
            options.shape.rawValue,
            options.showScripture ? "1" : "0",
            options.showTags ? "1" : "0",
            options.showAuthor ? "1" : "0",
            options.includeAi ? "1" : "0",
            store.fontFamily.rawValue,
            store.translation.rawValue,
            String(store.workspaceRevision),
            String(store.corpus.revision),
        ].joined(separator: "|")
    }

    private var labelImmediateFingerprint: String {
        guard mode == .label else { return "cards" }
        let src = activeLabelSource
        return [
            options.theme.rawValue,
            labelEmbedLeaf ? "1" : "0",
            src.isExternal ? "ext:\(src.name):\(src.source.count)" : "ws:\(store.workspaceRevision):\(store.primaryEnabled ? 1 : 0)",
            store.translation.rawValue,
            String(store.corpus.revision),
        ].joined(separator: "|")
    }

    private var labelTextFingerprint: String {
        "\(labelQuery)|\(labelTitleOverride)"
    }

    private var canExportLabel: Bool {
        !labelRendering && !labelExportingPng && labelError == nil && labelRendered != nil
    }

    var body: some View {
        let p = store.palette
        let isLabel = mode == .label
        let data = sourceData
        let activeLabel = activeLabelSource

        NavigationStack {
            ZStack(alignment: .top) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        // 1. Live Preview Stage (Washi Card Deck or Scripture Label SVG)
                        if isLabel {
                            labelPreviewStage(palette: p)
                        } else {
                            previewStage(data: data, palette: p)
                        }

                        // 2. Unified Controls Card
                        VStack(alignment: .leading, spacing: 14) {
                            // Scope: Passage | Note | Chapter | Label
                            LiquidGlassSegmentedControl(
                                selection: $mode,
                                palette: p,
                                height: 36,
                                options: EngraveMode.allCases.map { m in
                                    (m, { Text(m.label) })
                                }
                            )

                            if isLabel {
                                if activeLabel.isExternal || activeLabel.name != "Active study" {
                                    labelSourceRow(active: activeLabel, palette: p)
                                    dividerHairline(palette: p)
                                }

                                qlFilterRow(palette: p)

                                dividerHairline(palette: p)

                                themeRow(palette: p)

                                titleRow(palette: p)

                                dividerHairline(palette: p)

                                embedRow(palette: p)
                            } else {
                                contextSelector(data: data, palette: p)

                                dividerHairline(palette: p)

                                themeRow(palette: p)

                                shapeRow(palette: p)

                                if mode != .passage {
                                    dividerHairline(palette: p)
                                    includeRow(data: data, palette: p)
                                }
                            }
                        }
                        .padding(14)
                        .background(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .fill(p.cardBg)
                                .shadow(color: p.cardShadow, radius: 6, y: 2)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .stroke(p.cardBorder, lineWidth: 1)
                        )
                        .padding(.horizontal, 16)
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                }
                .scrollDismissesKeyboard(.interactively)
                .background(p.sheetBg.ignoresSafeArea())

                if let notice = noticeMessage {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 11.5, weight: .bold))
                            .foregroundStyle(p.ok)
                        Text(notice)
                            .font(InterleafFonts.ui(13, weight: .semibold))
                            .foregroundStyle(p.ink)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .glassEffect(.regular, in: .capsule)
                    .padding(.top, 10)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
                }
            }
            .safeAreaInset(edge: .bottom) {
                if isLabel {
                    labelBottomActionBar(palette: p)
                } else {
                    bottomActionBar(data: data, palette: p)
                }
            }
            .navigationTitle("Engrave")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if isLabel {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            InterleafHaptics.tap()
                            focusedField = nil
                            labelFileImporterPresented = true
                        } label: {
                            Image(systemName: "doc.badge.plus")
                                .font(.system(size: 14.5, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                        }
                        .accessibilityLabel("Open external .leaf file")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        InterleafHaptics.soft()
                        focusedField = nil
                        store.engraveRequest = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Close Engraver")
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .onAppear {
            if mode == .label {
                if !labelQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.corpus.isFullCorpusLoaded {
                    store.corpus.loadFullCorpusIfNeeded()
                }
                scheduleLabelRender(debounceMs: 0)
            } else {
                scheduleCardRender()
            }
        }
        .onDisappear {
            renderTask?.cancel()
            renderTask = nil
            labelRenderTask?.cancel()
            labelRenderTask = nil
            cleanupShareFiles()
        }
        .onChange(of: mode) { _, next in
            focusedField = nil
            labelZoomed = false
            if next == .label {
                if !labelQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.corpus.isFullCorpusLoaded {
                    store.corpus.loadFullCorpusIfNeeded()
                }
                scheduleLabelRender(debounceMs: 0)
            } else {
                scheduleCardRender()
            }
        }
        .onChange(of: cardRenderFingerprint) { _, _ in
            if mode != .label {
                scheduleCardRender()
            }
        }
        .onChange(of: labelImmediateFingerprint) { _, _ in
            if mode == .label {
                scheduleLabelRender(debounceMs: 0)
            }
        }
        .onChange(of: labelTextFingerprint) { _, _ in
            guard mode == .label else { return }
            if !labelQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.corpus.isFullCorpusLoaded {
                store.corpus.loadFullCorpusIfNeeded()
            }
            scheduleLabelRender(debounceMs: 140)
        }
        .onChange(of: options) { _, next in
            next.save()
        }
        .onChange(of: chapterKey) { _, _ in
            selectedNoteId = nil
            passageStartVerse = nil
            passageEndVerse = nil
            activeSlideIndex = 0
        }
        .fileImporter(
            isPresented: $labelFileImporterPresented,
            allowedContentTypes: [.plainText, .png, .data],
            allowsMultipleSelection: false
        ) { result in
            handleExternalFileImport(result)
        }
        .sheet(isPresented: Binding(
            get: { shareURLs != nil },
            set: { if !$0 { cleanupShareFiles() } }
        )) {
            if let urls = shareURLs {
                ActivityShareSheet(items: urls) {
                    cleanupShareFiles()
                }
                .presentationDetents([.medium, .large])
            }
        }
    }

    @ViewBuilder
    private func dividerHairline(palette p: ThemePalette) -> some View {
        Rectangle()
            .fill(p.border.opacity(0.6))
            .frame(height: 0.5)
    }

    // MARK: - Live Preview Stage (Cards)

    @ViewBuilder
    private func previewStage(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        VStack(spacing: 10) {
            if slides.isEmpty {
                RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .fill(p.subtle)
                    .frame(height: 300)
                    .overlay {
                        ProgressView()
                            .tint(p.inkFaint)
                    }
                    .padding(.horizontal, 24)
            } else if slides.count == 1, let slide = slides.first {
                slidePreviewCard(slide: slide, palette: p)
                    .padding(.horizontal, 20)
            } else {
                TabView(selection: $activeSlideIndex) {
                    ForEach(slides) { slide in
                        slidePreviewCard(slide: slide, palette: p)
                            .padding(.horizontal, 20)
                            .tag(slide.index)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .automatic))
                .frame(height: previewHeight(for: slides[min(activeSlideIndex, slides.count - 1)]))
            }

            if let current = slides[safe: activeSlideIndex] ?? slides.first {
                HStack(spacing: 10) {
                    Text("\(current.widthPx) × \(current.heightPx)")
                        .monospacedDigit()
                    Text(slides.count == 1 ? "1 card" : "\(activeSlideIndex + 1) / \(slides.count) cards")
                        .monospacedDigit()
                    Spacer()
                    Text(".leaf embedded")
                }
                .font(InterleafFonts.mono(11, weight: .medium))
                .foregroundStyle(p.inkFaint)
                .padding(.horizontal, 22)
            }
        }
    }

    @ViewBuilder
    private func slidePreviewCard(slide: RenderedWashiSlide, palette p: ThemePalette) -> some View {
        let aspect = max(0.35, min(2.2, slide.logicalWidth / max(1, slide.logicalHeight)))
        Image(uiImage: slide.image)
            .resizable()
            .interpolation(.high)
            .aspectRatio(aspect, contentMode: .fit)
            .frame(maxHeight: previewHeight(for: slide) - 16)
            .shadow(color: Color.black.opacity(p.isDark ? 0.55 : 0.16), radius: 14, y: 6)
            .overlay(
                Rectangle()
                    .stroke(p.cardBorder, lineWidth: 0.5)
            )
            .frame(maxWidth: .infinity)
    }

    private func previewHeight(for slide: RenderedWashiSlide) -> CGFloat {
        let ratio = slide.logicalHeight / max(1, slide.logicalWidth)
        if ratio < 0.7 { return 230 }
        if ratio > 1.55 { return 375 }
        return 345
    }

    // MARK: - Live Preview Stage (Scripture Label SVG)

    @ViewBuilder
    private func labelPreviewStage(palette p: ThemePalette) -> some View {
        VStack(spacing: 10) {
            ZStack(alignment: .topTrailing) {
                ZStack {
                    if let host = labelHost {
                        ScriptureLabelPreviewView(webView: host.webView)
                            .aspectRatio(labelRendered?.aspectRatio ?? (500.0 / 700.0), contentMode: .fit)
                            .opacity(labelRendered == nil ? 0.001 : (labelRendering || labelError != nil ? 0.45 : 1.0))
                    }

                    if labelRendered == nil && labelError == nil {
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(p.subtle)
                            .frame(minHeight: 320)
                            .overlay {
                                ProgressView()
                                    .tint(p.inkFaint)
                            }
                    }
                }
                .frame(maxWidth: 420, maxHeight: labelZoomed ? nil : 380)
                .shadow(color: Color.black.opacity(p.isDark ? 0.55 : 0.16), radius: 14, y: 6)
                .overlay(
                    Rectangle()
                        .stroke(p.cardBorder, lineWidth: 0.5)
                )
                .contentShape(Rectangle())
                .onTapGesture {
                    guard labelRendered != nil else { return }
                    InterleafHaptics.tap()
                    withAnimation(InterleafMotion.snap) {
                        labelZoomed.toggle()
                    }
                }
                .frame(maxWidth: .infinity)

                if labelRendered != nil {
                    Button {
                        InterleafHaptics.tap()
                        withAnimation(InterleafMotion.snap) {
                            labelZoomed.toggle()
                        }
                    } label: {
                        Image(systemName: labelZoomed ? "minus.magnifyingglass" : "plus.magnifyingglass")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 32, height: 32)
                            .background(p.cardBg.opacity(0.92), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 8)
                    .padding(.trailing, 8)
                    .accessibilityLabel(labelZoomed ? "Zoom out to fit full label" : "Zoom in to full size")
                }
            }
            .padding(.horizontal, 20)

            if let err = labelError {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ThemePalette.vermilion)
                        .padding(.top, 1)
                    Text(err)
                        .font(InterleafFonts.ui(13, weight: .medium))
                        .foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(p.cardBg)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(ThemePalette.vermilion.opacity(0.45), lineWidth: 1)
                )
                .padding(.horizontal, 16)
            }

            HStack(spacing: 10) {
                if labelRendering {
                    ProgressView()
                        .scaleEffect(0.7)
                        .tint(p.inkFaint)
                    Text("Engraving…")
                } else if let current = labelRendered {
                    Text(current.dimensionsLabel)
                        .monospacedDigit()
                    Text(current.sizeLabel)
                        .monospacedDigit()
                }
                Spacer()
                if labelEmbedLeaf {
                    Text(".leaf embedded")
                        .foregroundStyle(p.ok)
                }
            }
            .font(InterleafFonts.mono(11, weight: .medium))
            .foregroundStyle(p.inkFaint)
            .padding(.horizontal, 22)
        }
    }

    // MARK: - Context Selector (Passage / Note / Chapter)

    @ViewBuilder
    private func contextSelector(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        switch mode {
        case .label:
            EmptyView()

        case .passage:
            VStack(alignment: .leading, spacing: 10) {
                if let passage = data.selectedPassage {
                    HStack {
                        Text("Passage")
                            .font(InterleafFonts.ui(13, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                        Spacer()
                        Text(passage.refLabel)
                            .font(InterleafFonts.mono(12, weight: .medium))
                            .foregroundStyle(p.inkFaint)
                    }

                    HStack(spacing: 10) {
                        Menu {
                            ForEach(1...passage.maxVerse, id: \.self) { v in
                                Button("Verse \(v)") {
                                    InterleafHaptics.select()
                                    passageStartVerse = v
                                    if let endV = passageEndVerse, endV < v {
                                        passageEndVerse = v
                                    } else if let endV = passageEndVerse, endV > v + 7 {
                                        passageEndVerse = v + 7
                                    }
                                }
                            }
                        } label: {
                            pickerChip(text: "v. \(passage.startVerse)", palette: p)
                        }

                        Text("–")
                            .font(InterleafFonts.ui(14, weight: .medium))
                            .foregroundStyle(p.inkFaint)

                        let maxEnd = min(passage.maxVerse, passage.startVerse + 7)
                        Menu {
                            ForEach(passage.startVerse...maxEnd, id: \.self) { v in
                                Button("Verse \(v)") {
                                    InterleafHaptics.select()
                                    passageEndVerse = v
                                }
                            }
                        } label: {
                            pickerChip(text: "v. \(passage.endVerse)", palette: p)
                        }
                    }
                } else {
                    Text("Loading \(data.chapterLabel) text…")
                        .font(InterleafFonts.ui(13))
                        .foregroundStyle(p.inkFaint)
                }

                if data.totalVisibleChapterNotes == 0 {
                    Button {
                        InterleafHaptics.tap()
                        let targetRef = data.selectedPassage?.ref ?? data.chapterKey
                        store.openScopeSelection(ref: targetRef)
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "square.and.pencil")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                            Text("Start notes on \(data.chapterLabel)")
                                .font(InterleafFonts.ui(13.5, weight: .medium))
                                .foregroundStyle(p.ink)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: 38)
                        .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(p.cardBorder, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }

        case .note:
            if data.allChapterNotes.isEmpty {
                emptyNotesPrompt(data: data, palette: p)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Note")
                        .font(InterleafFonts.ui(13, weight: .medium))
                        .foregroundStyle(p.inkSoft)

                    Menu {
                        ForEach(data.allChapterNotes) { entry in
                            let snippet = entry.text.replacingOccurrences(of: "\n", with: " ")
                            let preview = snippet.count > 44 ? String(snippet.prefix(44)) + "…" : snippet
                            Button {
                                InterleafHaptics.select()
                                selectedNoteId = entry.id
                            } label: {
                                Text("\(entry.refLabel) — \(preview)")
                            }
                        }
                    } label: {
                        let current = data.selectedNote ?? data.allChapterNotes.first
                        let snippet = (current?.text ?? "").replacingOccurrences(of: "\n", with: " ")
                        let label = current.map { "\($0.refLabel) — \(snippet)" } ?? "Choose note"
                        pickerChip(text: label, palette: p)
                    }
                }
            }

        case .chapter:
            VStack(alignment: .leading, spacing: 8) {
                Text("Chapter")
                    .font(InterleafFonts.ui(13, weight: .medium))
                    .foregroundStyle(p.inkSoft)

                Menu {
                    ForEach(data.chapterOptions) { opt in
                        Button {
                            InterleafHaptics.select()
                            chapterKey = opt.chapterKey
                        } label: {
                            let suffix = opt.noteCount == 1 ? "1 note" : "\(opt.noteCount) notes"
                            Text("\(opt.label) (\(suffix))")
                        }
                    }
                } label: {
                    let count = data.totalVisibleChapterNotes
                    let suffix = count == 1 ? "1 note" : "\(count) notes"
                    pickerChip(text: "\(data.chapterLabel) (\(suffix))", palette: p)
                }

                if data.totalVisibleChapterNotes == 0 {
                    emptyNotesPrompt(data: data, palette: p)
                }
            }
        }
    }

    @ViewBuilder
    private func emptyNotesPrompt(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        HStack(spacing: 8) {
            Text("No notes on \(data.chapterLabel) yet.")
                .font(InterleafFonts.ui(13))
                .foregroundStyle(p.inkSoft)
            Spacer()
            Button {
                InterleafHaptics.tap()
                let targetRef = data.chapterKey
                store.openScopeSelection(ref: targetRef)
            } label: {
                Text("Start notes")
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(p.accentSoft, in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(.top, 2)
    }

    @ViewBuilder
    private func pickerChip(text: String, palette p: ThemePalette) -> some View {
        HStack(spacing: 8) {
            Text(text)
                .font(InterleafFonts.ui(13.5, weight: .medium))
                .foregroundStyle(p.ink)
                .lineLimit(1)
            Spacer(minLength: 4)
            Image(systemName: "chevron.up.chevron.down")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(p.inkFaint)
        }
        .padding(.horizontal, 12)
        .frame(height: 38)
        .frame(maxWidth: .infinity)
        .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    // MARK: - Label Scope Controls

    @ViewBuilder
    private func labelSourceRow(
        active: (name: String, source: String, isExternal: Bool),
        palette p: ThemePalette
    ) -> some View {
        HStack(spacing: 8) {
            Image(systemName: active.isExternal ? "doc.text" : "square.stack")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(p.inkSoft)
            Text(active.name)
                .font(active.isExternal ? InterleafFonts.mono(12.5, weight: .medium) : InterleafFonts.ui(13, weight: .medium))
                .foregroundStyle(p.ink)
                .lineLimit(1)
            Spacer(minLength: 6)
            if active.isExternal {
                Button {
                    InterleafHaptics.select()
                    labelExternalName = nil
                    labelExternalSource = nil
                } label: {
                    Text("Active study")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(p.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private func qlFilterRow(palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text("Filter")
                    .font(InterleafFonts.ui(13, weight: .medium))
                    .foregroundStyle(p.inkSoft)
                    .frame(width: 48, alignment: .leading)

                HStack(spacing: 6) {
                    TextField("#grace, ref in OT, date >= 2025", text: $labelQuery)
                        .font(InterleafFonts.mono(13))
                        .foregroundStyle(p.ink)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.done)
                        .focused($focusedField, equals: .ql)
                        .onSubmit { focusedField = nil }

                    if !labelQuery.isEmpty {
                        Button {
                            InterleafHaptics.soft()
                            labelQuery = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 14))
                                .foregroundStyle(p.inkFaint)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear filter")
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: 36)
                .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(
                            labelError != nil && !labelQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                ? ThemePalette.vermilion
                                : (focusedField == .ql ? p.accent : p.cardBorder),
                            lineWidth: 1
                        )
                )
            }

            let eligibleViews = store.savedViews.filter { !$0.query.lowercased().hasPrefix("drafts") }
            if !eligibleViews.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(eligibleViews) { view in
                            let active = labelQuery.trimmingCharacters(in: .whitespacesAndNewlines) == view.query
                            Button {
                                InterleafHaptics.select()
                                focusedField = nil
                                labelQuery = active ? "" : view.query
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "bookmark.fill")
                                        .font(.system(size: 9.5, weight: .semibold))
                                    Text(view.name)
                                        .font(InterleafFonts.ui(12, weight: .medium))
                                        .lineLimit(1)
                                }
                                .foregroundStyle(active ? p.accentInk : p.inkSoft)
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .background(active ? p.accentSoft : p.sheetBg, in: Capsule())
                                .overlay(
                                    Capsule().stroke(active ? p.accent.opacity(0.4) : p.cardBorder, lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.leading, 60)
                }
            }
        }
    }

    @ViewBuilder
    private func titleRow(palette p: ThemePalette) -> some View {
        HStack(spacing: 12) {
            Text("Title")
                .font(InterleafFonts.ui(13, weight: .medium))
                .foregroundStyle(p.inkSoft)
                .frame(width: 48, alignment: .leading)

            HStack(spacing: 6) {
                TextField("Study title", text: $labelTitleOverride)
                    .font(InterleafFonts.ui(14))
                    .foregroundStyle(p.ink)
                    .submitLabel(.done)
                    .focused($focusedField, equals: .title)
                    .onSubmit { focusedField = nil }

                if !labelTitleOverride.isEmpty {
                    Button {
                        InterleafHaptics.soft()
                        labelTitleOverride = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 14))
                            .foregroundStyle(p.inkFaint)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear title override")
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(focusedField == .title ? p.accent : p.cardBorder, lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private func embedRow(palette p: ThemePalette) -> some View {
        Toggle(isOn: Binding(
            get: { labelEmbedLeaf },
            set: { next in
                InterleafHaptics.select()
                labelEmbedLeaf = next
            }
        )) {
            HStack(spacing: 7) {
                Image(systemName: labelEmbedLeaf ? "lock.open" : "lock")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(labelEmbedLeaf ? p.ok : p.inkSoft)
                Text("Embed .leaf")
                    .font(InterleafFonts.ui(14, weight: .medium))
                    .foregroundStyle(p.ink)
            }
        }
        .tint(p.accent)
    }

    // MARK: - Shared Theme, Shape & Include Rows

    @ViewBuilder
    private func themeRow(palette p: ThemePalette) -> some View {
        HStack(spacing: 12) {
            Text("Theme")
                .font(InterleafFonts.ui(13, weight: .medium))
                .foregroundStyle(p.inkSoft)
                .frame(width: 48, alignment: .leading)

            HStack(spacing: 4) {
                ForEach(EngraveTheme.allCases) { t in
                    let active = options.theme == t
                    Button {
                        InterleafHaptics.select()
                        withAnimation(InterleafMotion.snap) {
                            options.theme = t
                        }
                    } label: {
                        HStack(spacing: 6) {
                            RoundedRectangle(cornerRadius: 3, style: .continuous)
                                .fill(Color(hex: t.swatchHex))
                                .frame(width: 11, height: 11)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                                        .stroke(Color.primary.opacity(0.22), lineWidth: 0.75)
                                )
                            Text(t.label)
                                .font(InterleafFonts.ui(13, weight: .medium))
                                .foregroundStyle(active ? p.ink : p.inkSoft)
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.horizontal, 11)
                        .frame(height: 32)
                        .frame(maxWidth: .infinity)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(active ? p.cardBg : Color.clear)
                                .shadow(color: active ? p.cardShadow : .clear, radius: 2, y: 1)
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private func shapeRow(palette p: ThemePalette) -> some View {
        HStack(spacing: 12) {
            Text("Shape")
                .font(InterleafFonts.ui(13, weight: .medium))
                .foregroundStyle(p.inkSoft)
                .frame(width: 48, alignment: .leading)

            HStack(spacing: 2) {
                ForEach(EngraveShape.allCases) { s in
                    let active = options.shape == s
                    Button {
                        InterleafHaptics.select()
                        withAnimation(InterleafMotion.snap) {
                            options.shape = s
                            activeSlideIndex = 0
                        }
                    } label: {
                        Text(s.label)
                            .font(InterleafFonts.ui(12.5, weight: .medium))
                            .foregroundStyle(active ? p.ink : p.inkSoft)
                            .lineLimit(1)
                            .frame(height: 30)
                            .frame(maxWidth: .infinity)
                            .background(
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .fill(active ? p.cardBg : Color.clear)
                                    .shadow(color: active ? p.cardShadow : .clear, radius: 2, y: 1)
                            )
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private func includeRow(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Include")
                .font(InterleafFonts.ui(12.5, weight: .medium))
                .foregroundStyle(p.inkSoft)

            VStack(spacing: 8) {
                Toggle(isOn: Binding(
                    get: { options.showScripture },
                    set: { next in
                        InterleafHaptics.select()
                        options.showScripture = next
                    }
                )) {
                    Text("Scripture")
                        .font(InterleafFonts.ui(14, weight: .medium))
                        .foregroundStyle(p.ink)
                }
                .tint(p.accent)

                Toggle(isOn: Binding(
                    get: { options.showTags },
                    set: { next in
                        InterleafHaptics.select()
                        options.showTags = next
                    }
                )) {
                    Text("Tags")
                        .font(InterleafFonts.ui(14, weight: .medium))
                        .foregroundStyle(p.ink)
                }
                .tint(p.accent)

                Toggle(isOn: Binding(
                    get: { options.showAuthor },
                    set: { next in
                        InterleafHaptics.select()
                        options.showAuthor = next
                    }
                )) {
                    Text("Author")
                        .font(InterleafFonts.ui(14, weight: .medium))
                        .foregroundStyle(p.ink)
                }
                .tint(p.accent)

                if data.hiddenAiNoteCount > 0 || options.includeAi {
                    let label = options.includeAi ? "AI notes" : "AI notes (+\(data.hiddenAiNoteCount))"
                    Toggle(isOn: Binding(
                        get: { options.includeAi },
                        set: { next in
                            InterleafHaptics.select()
                            options.includeAi = next
                        }
                    )) {
                        Text(label)
                            .font(InterleafFonts.ui(14, weight: .medium))
                            .foregroundStyle(p.ink)
                    }
                    .tint(p.ai)
                }
            }
        }
    }

    // MARK: - Sticky Bottom Action Bars

    @ViewBuilder
    private func bottomActionBar(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        let canExport = !slides.isEmpty && (mode == .passage ? data.selectedPassage != nil : data.totalVisibleChapterNotes > 0)
        let shareTitle = slides.count > 1 ? "Share \(slides.count) PNGs" : "Share PNG"

        HStack(spacing: 10) {
            Button {
                guard canExport else { return }
                InterleafHaptics.medium()
                prepareAndShareSlides()
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 14.5, weight: .semibold))
                    Text(shareTitle)
                        .font(InterleafFonts.ui(15, weight: .semibold))
                }
                .foregroundStyle(canExport ? p.onAccent : p.inkFaint)
                .frame(maxWidth: .infinity)
                .frame(height: 46)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(canExport ? p.accent : p.subtle)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(canExport ? Color.clear : p.cardBorder, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .disabled(!canExport)

            Button {
                guard canExport, let slide = slides[safe: activeSlideIndex] ?? slides.first else { return }
                UIPasteboard.general.setData(slide.pngData, forPasteboardType: UTType.png.identifier)
                InterleafHaptics.success()
                withAnimation(InterleafMotion.snap) { copiedActiveSlide = true }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    withAnimation(InterleafMotion.snap) { copiedActiveSlide = false }
                }
            } label: {
                Image(systemName: copiedActiveSlide ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(copiedActiveSlide ? p.ok : p.ink)
                    .frame(width: 48, height: 46)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(p.cardBg)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(p.cardBorder, lineWidth: 1)
                    )
            }
            .buttonStyle(.plain)
            .disabled(!canExport)
            .accessibilityLabel("Copy PNG image")
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 10)
        .background(
            Rectangle()
                .fill(p.sheetBg.opacity(0.96))
                .overlay(alignment: .top) {
                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5)
                }
                .ignoresSafeArea(edges: .bottom)
        )
    }

    @ViewBuilder
    private func labelBottomActionBar(palette p: ThemePalette) -> some View {
        HStack(spacing: 10) {
            Button {
                guard canExportLabel, let current = labelRendered else { return }
                InterleafHaptics.medium()
                focusedField = nil
                exportLabelPng(current)
            } label: {
                HStack(spacing: 7) {
                    if labelExportingPng {
                        ProgressView()
                            .tint(p.onAccent)
                            .scaleEffect(0.85)
                    } else {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 14.5, weight: .semibold))
                    }
                    Text("Share PNG")
                        .font(InterleafFonts.ui(15, weight: .semibold))
                }
                .foregroundStyle(canExportLabel ? p.onAccent : p.inkFaint)
                .frame(maxWidth: .infinity)
                .frame(height: 46)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(canExportLabel ? p.accent : p.subtle)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(canExportLabel ? Color.clear : p.cardBorder, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .disabled(!canExportLabel)

            Button {
                guard canExportLabel, let current = labelRendered else { return }
                InterleafHaptics.tap()
                focusedField = nil
                shareLabelSvg(current)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text")
                        .font(.system(size: 14, weight: .semibold))
                    Text("SVG")
                        .font(InterleafFonts.ui(14.5, weight: .semibold))
                }
                .foregroundStyle(canExportLabel ? p.ink : p.inkFaint)
                .frame(width: 92, height: 46)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(p.cardBg)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(p.cardBorder, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .disabled(!canExportLabel)

            Button {
                guard canExportLabel, let current = labelRendered else { return }
                UIPasteboard.general.string = current.svg
                InterleafHaptics.success()
                withAnimation(InterleafMotion.snap) { copiedSvg = true }
                flashNotice("SVG copied")
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    withAnimation(InterleafMotion.snap) { copiedSvg = false }
                }
            } label: {
                Image(systemName: copiedSvg ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(copiedSvg ? p.ok : (canExportLabel ? p.ink : p.inkFaint))
                    .frame(width: 48, height: 46)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(p.cardBg)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(p.cardBorder, lineWidth: 1)
                    )
            }
            .buttonStyle(.plain)
            .disabled(!canExportLabel)
            .accessibilityLabel("Copy SVG")
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 10)
        .background(
            Rectangle()
                .fill(p.sheetBg.opacity(0.96))
                .overlay(alignment: .top) {
                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5)
                }
                .ignoresSafeArea(edges: .bottom)
        )
    }

    // MARK: - Rendering, External Import & Share Helpers

    private func scheduleCardRender() {
        renderTask?.cancel()
        renderTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, mode != .label else { return }
            let rendered = WashiCardRenderer.renderDeck(
                data: sourceData,
                options: options,
                readingFont: store.fontFamily
            )
            guard !Task.isCancelled else { return }
            slides = rendered
            if activeSlideIndex >= rendered.count {
                activeSlideIndex = max(0, rendered.count - 1)
            }
        }
    }

    private func ensureLabelHost() -> ScriptureLabelWebHost {
        if let existing = labelHost { return existing }
        let created = ScriptureLabelWebHost()
        labelHost = created
        return created
    }

    private func scheduleLabelRender(debounceMs: UInt64) {
        labelRenderTask?.cancel()
        labelRenderSeq += 1
        let seq = labelRenderSeq
        labelRendering = true

        let host = ensureLabelHost()
        let src = activeLabelSource.source
        let query = labelQuery
        let title = labelTitleOverride
        let selectedTheme = options.theme.scriptureLabelTheme
        let shouldEmbed = labelEmbedLeaf
        let verses = store.corpus.verses
        let translation = store.translation
        let corpusRev = store.corpus.revision

        labelRenderTask = Task { @MainActor in
            if debounceMs > 0 {
                try? await Task.sleep(nanoseconds: debounceMs * 1_000_000)
                guard !Task.isCancelled, seq == labelRenderSeq else { return }
            }

            let sliced = ScriptureLabelEngine.sliceLeaf(
                source: src,
                query: query,
                verses: verses,
                translation: translation,
                corpusRevision: corpusRev
            )
            guard !Task.isCancelled, seq == labelRenderSeq else { return }

            guard sliced.ok else {
                labelRendering = false
                labelError = sliced.error ?? "Invalid QL query."
                return
            }

            do {
                let result = try await host.renderLabel(
                    slicedLeaf: sliced.slicedLeaf,
                    titleOverride: title,
                    scopeLabel: sliced.scopeLabel,
                    theme: selectedTheme,
                    embed: shouldEmbed
                )
                guard !Task.isCancelled, seq == labelRenderSeq else { return }
                labelRendered = result
                labelError = nil
                labelRendering = false
            } catch {
                guard !Task.isCancelled, seq == labelRenderSeq else { return }
                labelRendering = false
                labelError = error.localizedDescription
            }
        }
    }

    private func handleExternalFileImport(_ result: Result<[URL], Error>) {
        switch result {
        case .failure(let err):
            labelError = err.localizedDescription
            InterleafHaptics.warning()
        case .success(let urls):
            guard let url = urls.first else { return }
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }

            let filename = url.lastPathComponent
            guard let data = try? Data(contentsOf: url), !data.isEmpty else {
                labelError = "Could not read \(filename)."
                InterleafHaptics.warning()
                return
            }
            if PngLeafMeta.isPng(data) {
                if let extracted = PngLeafMeta.extractLeaf(from: data),
                   !extracted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    let leafName = filename.replacingOccurrences(of: #"\.png$"#, with: ".leaf", options: [.regularExpression, .caseInsensitive])
                    labelExternalName = leafName
                    labelExternalSource = extracted
                    labelError = nil
                    InterleafHaptics.success()
                    flashNotice("Loaded \(leafName)")
                    return
                }
                labelError = "No embedded .leaf found in \(filename)."
                InterleafHaptics.warning()
                return
            }
            guard let text = String(data: data, encoding: .utf8),
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else {
                labelError = "Could not read UTF-8 .leaf text from \(filename)."
                InterleafHaptics.warning()
                return
            }
            labelExternalName = filename
            labelExternalSource = text
            labelError = nil
            InterleafHaptics.success()
            flashNotice("Loaded \(filename)")
        }
    }

    private func prepareAndShareSlides() {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("interleaf-engrave-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        var urls: [URL] = []
        for slide in slides {
            let fileURL = dir.appendingPathComponent(slide.filename)
            if (try? slide.pngData.write(to: fileURL, options: .atomic)) != nil {
                urls.append(fileURL)
            }
        }
        if !urls.isEmpty {
            shareURLs = urls
        }
    }

    private func shareLabelSvg(_ current: ScriptureLabelRenderResult) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("interleaf-label-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fileURL = dir.appendingPathComponent("\(current.fileBase).svg")
        guard let data = current.svg.data(using: .utf8),
              (try? data.write(to: fileURL, options: .atomic)) != nil
        else {
            labelError = "Could not write SVG file for sharing."
            InterleafHaptics.warning()
            return
        }
        shareURLs = [fileURL]
    }

    private func exportLabelPng(_ current: ScriptureLabelRenderResult) {
        let host = ensureLabelHost()
        labelExportingPng = true
        Task { @MainActor in
            defer { labelExportingPng = false }
            do {
                let pngData = try await host.exportPng2x(for: current)
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("interleaf-label-\(UUID().uuidString)", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let fileURL = dir.appendingPathComponent("\(current.fileBase).png")
                try pngData.write(to: fileURL, options: .atomic)
                shareURLs = [fileURL]
            } catch {
                labelError = error.localizedDescription
                InterleafHaptics.warning()
            }
        }
    }

    private func cleanupShareFiles() {
        if let first = shareURLs?.first {
            try? FileManager.default.removeItem(at: first.deletingLastPathComponent())
        }
        shareURLs = nil
    }

    private func flashNotice(_ message: String) {
        withAnimation(InterleafMotion.snap) { noticeMessage = message }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
            if noticeMessage == message {
                withAnimation(InterleafMotion.snap) { noticeMessage = nil }
            }
        }
    }
}

struct ActivityShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    let onComplete: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        vc.completionWithItemsHandler = { _, _, _, _ in
            onComplete()
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}
