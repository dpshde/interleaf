import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Native iOS 26 Washi Note Engraver sheet — trimmed Old Growth 6-option surface
/// with live swipeable Washi cards, embedded PNG `iTXt` `.leaf` metadata, native Share Sheet,
/// raw-PNG clipboard copy, and zero-notes Passage default + quiet "Start notes on XYZ" CTA.
struct EngraverSheetView: View {
    @Bindable var store: ReaderStore
    let request: EngraveRequest
    @Environment(\.dismiss) private var dismiss

    @State private var mode: EngraveMode
    @State private var chapterKey: String
    @State private var selectedNoteId: String?
    @State private var passageStartVerse: Int?
    @State private var passageEndVerse: Int?
    @State private var options: EngraveOptions = EngraveOptions.loadSaved()

    @State private var slides: [RenderedWashiSlide] = []
    @State private var activeSlideIndex: Int = 0
    @State private var copiedActiveSlide: Bool = false
    @State private var shareURLs: [URL]?
    @State private var renderTask: Task<Void, Never>?

    init(store: ReaderStore, request: EngraveRequest) {
        self.store = store
        self.request = request
        self._mode = State(initialValue: request.initialMode)
        self._chapterKey = State(initialValue: request.chapterKey)
        self._selectedNoteId = State(initialValue: request.noteId)
        self._passageStartVerse = State(initialValue: request.passageStartVerse)
        self._passageEndVerse = State(initialValue: request.passageEndVerse)
    }

    private var sourceData: EngraveSourceData {
        EngraveDataBuilder.build(
            doc: store.mergedDoc,
            marksByVerse: store.marksByVerse,
            corpus: store.corpus,
            translation: store.translation,
            v11n: store.v11n,
            mode: mode,
            chapterKey: chapterKey,
            selectedNoteId: selectedNoteId,
            passageStartVerse: passageStartVerse,
            passageEndVerse: passageEndVerse,
            options: options,
            activeHumanActor: store.activeHumanActor
        )
    }

    private var renderFingerprint: String {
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

    var body: some View {
        let p = store.palette
        let data = sourceData

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    // 1. Live Washi Card Preview Stage
                    previewStage(data: data, palette: p)

                    // 2. Controls Card
                    VStack(alignment: .leading, spacing: 14) {
                        // Mode: Passage | One note | Chapter
                        LiquidGlassSegmentedControl(
                            selection: $mode,
                            palette: p,
                            height: 36,
                            options: EngraveMode.allCases.map { m in
                                (m, { Text(m.label) })
                            }
                        )

                        // Context selector (Passage range / Note picker / Chapter picker)
                        contextSelector(data: data, palette: p)

                        Rectangle()
                            .fill(p.border.opacity(0.6))
                            .frame(height: 0.5)

                        // Theme: Vermilion | Paper | Ink
                        themeRow(palette: p)

                        // Shape: Fit | 4:5 | 1:1 | Story | Slide
                        shapeRow(palette: p)

                        // Include chips (only for One note / Chapter modes)
                        if mode != .passage {
                            Rectangle()
                                .fill(p.border.opacity(0.6))
                                .frame(height: 0.5)
                            includeRow(data: data, palette: p)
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
            .background(p.sheetBg.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                bottomActionBar(data: data, palette: p)
            }
            .navigationTitle("Engrave")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        InterleafHaptics.soft()
                        dismiss()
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
            scheduleRender()
        }
        .onDisappear {
            renderTask?.cancel()
            renderTask = nil
        }
        .onChange(of: renderFingerprint) { _, _ in
            scheduleRender()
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

    // MARK: - Live Preview Stage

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

            // Quiet metadata bar: dimensions + lossless `.leaf` embedded indicator
            if let current = slides[safe: activeSlideIndex] ?? slides.first {
                HStack(spacing: 6) {
                    Text("\(current.widthPx) × \(current.heightPx)")
                        .monospacedDigit()
                    Text("·")
                    Text(slides.count == 1 ? "1 card" : "\(activeSlideIndex + 1) / \(slides.count) cards")
                        .monospacedDigit()
                    Spacer()
                    Text("PNG · .leaf embedded")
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
        if ratio < 0.7 { return 230 } // 16:9 slide
        if ratio > 1.55 { return 375 } // 9:16 story or tall fit
        return 345
    }

    // MARK: - Context Selector (Passage / Note / Chapter)

    @ViewBuilder
    private func contextSelector(data: EngraveSourceData, palette p: ThemePalette) -> some View {
        switch mode {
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

                // Quiet CTA row when the chapter has 0 notes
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
                        let label = current.map { "\($0.refLabel) · \(snippet)" } ?? "Choose note"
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
                            Text("\(opt.label) · \(suffix)")
                        }
                    }
                } label: {
                    let count = data.totalVisibleChapterNotes
                    let suffix = count == 1 ? "1 note" : "\(count) notes"
                    pickerChip(text: "\(data.chapterLabel) · \(suffix)", palette: p)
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

    // MARK: - Theme & Shape & Include Rows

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
                        withAnimation(.easeOut(duration: 0.16)) {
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
                                .font(InterleafFonts.ui(13, weight: active ? .semibold : .medium))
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
                        withAnimation(.easeOut(duration: 0.16)) {
                            options.shape = s
                            activeSlideIndex = 0
                        }
                    } label: {
                        Text(s.label)
                            .font(InterleafFonts.ui(12.5, weight: active ? .semibold : .medium))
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

            FlowLayout(spacing: 7) {
                includeChip(title: "Scripture", active: options.showScripture, palette: p) {
                    options.showScripture.toggle()
                }
                includeChip(title: "Tags", active: options.showTags, palette: p) {
                    options.showTags.toggle()
                }
                includeChip(title: "Author", active: options.showAuthor, palette: p) {
                    options.showAuthor.toggle()
                }
                if data.hiddenAiNoteCount > 0 || options.includeAi {
                    let label = options.includeAi ? "AI notes" : "AI notes (+\(data.hiddenAiNoteCount))"
                    includeChip(title: label, active: options.includeAi, palette: p) {
                        options.includeAi.toggle()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func includeChip(title: String, active: Bool, palette p: ThemePalette, action: @escaping () -> Void) -> some View {
        Button {
            InterleafHaptics.select()
            action()
        } label: {
            HStack(spacing: 5) {
                if active {
                    Image(systemName: "checkmark")
                        .font(.system(size: 10.5, weight: .bold))
                }
                Text(title)
                    .font(InterleafFonts.ui(12.5, weight: active ? .semibold : .medium))
            }
            .foregroundStyle(active ? p.ink : p.inkSoft)
            .padding(.horizontal, 11)
            .frame(height: 30)
            .background(active ? p.cardBg : p.sheetBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .stroke(active ? p.ink : p.cardBorder, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Sticky Bottom Action Bar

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
                // Set raw PNG bytes directly so the embedded `iTXt` `.leaf` chunk is preserved on the clipboard.
                UIPasteboard.general.setData(slide.pngData, forPasteboardType: UTType.png.identifier)
                InterleafHaptics.success()
                withAnimation(.easeOut(duration: 0.16)) { copiedActiveSlide = true }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    withAnimation(.easeOut(duration: 0.16)) { copiedActiveSlide = false }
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

    // MARK: - Rendering & Native Share Helpers

    /// Renders Washi cards on `@MainActor` (where UIKit/CoreText `NSAttributedString` and
    /// `UIImage` drawing are strictly thread-safe) after yielding a single frame so the
    /// sheet presentation and control animations stay responsive.
    private func scheduleRender() {
        renderTask?.cancel()
        renderTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled else { return }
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

    private func cleanupShareFiles() {
        if let first = shareURLs?.first {
            try? FileManager.default.removeItem(at: first.deletingLastPathComponent())
        }
        shareURLs = nil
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
