import SwiftUI

/// Layer 1 — Native iOS 26 Passage Sheet (Study + Compare) with genuine `NavigationStack` chrome,
/// Liquid Glass toolbar icon buttons, clear visual hierarchy, and luminous Fold-White vellum cards.
struct PassageSheetView: View {
    @Environment(\.interleafDesktopSheet) private var isDesktopSheet
    @Bindable var store: ReaderStore
    private let initialSelection: PassageSelection
    @Binding var detent: PresentationDetent

    @State private var showRawLeaf: Bool = false
    @State private var rawDraft: String = ""
    @State private var rawBaseline: String = ""
    @State private var copiedRawLeaf: Bool = false
    @State private var savedRawLeaf: Bool = false
    @State private var editingNote: NoteArtifact?
    @State private var editingNoteDraft: String = ""
    @State private var expandedTagNoteIds: Set<String> = []
    @State private var sentArtifactKeys: Set<String> = []
    @State private var expandedStrongsRef: String?
    @State private var selectedCompareDir: XrefDirection? = nil
    @State private var composerIsFocused: Bool = false
    @State private var composerBlurToken: Int = 0
    @State private var cachedTouches: [TouchDateSummary] = []
    @FocusState private var noteEditorFocused: Bool

    init(store: ReaderStore, selection: PassageSelection, detent: Binding<PresentationDetent>) {
        self.store = store
        self.initialSelection = selection
        self._detent = detent
    }

    private var selection: PassageSelection {
        store.selection ?? initialSelection
    }

    static func preferredDetent(for compare: XrefCompareTarget, artifacts: [Artifact]) -> PresentationDetent {
        let anchorCount = BibleCanon.expandRefToVerses(compare.anchorRef).count
        let targetCount = BibleCanon.expandRefToVerses(compare.targetRef).count
        let hasLinkedNotes = !collectLinkedNotesForPair(
            artifacts: artifacts,
            anchorRef: compare.anchorRef,
            targetRef: compare.targetRef
        ).isEmpty
        return (hasLinkedNotes || (anchorCount + targetCount) >= 4) ? .large : .fraction(0.76)
    }

    var body: some View {
        let p = store.palette

        NavigationStack {
            Group {
                if let compare = store.xrefCompare {
                    compareBody(compare: compare, palette: p)
                } else {
                    studyBody(palette: p)
                }
            }
            .background(p.sheetBg.ignoresSafeArea())
        }
        .tint(p.accent)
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
            syncDetentForCompare(store.xrefCompare, animated: false)
        }
        .onChange(of: store.xrefCompare) { _, next in
            selectedCompareDir = nil
            if next != nil {
                showRawLeaf = false
                rawDraft = ""
                rawBaseline = ""
                copiedRawLeaf = false
                savedRawLeaf = false
            }
            syncDetentForCompare(next, animated: true)
        }
        .onChange(of: selection.canonical) { _, _ in
            showRawLeaf = false
            rawDraft = ""
            rawBaseline = ""
            copiedRawLeaf = false
            savedRawLeaf = false
        }
        .onChange(of: composerIsFocused) { _, focused in
            if focused && detent != .large {
                withAnimation(InterleafMotion.snap) { detent = .large }
            }
        }
        .onChange(of: noteEditorFocused) { _, focused in
            if focused && detent != .large {
                withAnimation(InterleafMotion.snap) { detent = .large }
            }
        }
    }

    private func syncDetentForCompare(_ compare: XrefCompareTarget?, animated: Bool) {
        let target: PresentationDetent?
        if let compare {
            target = Self.preferredDetent(for: compare, artifacts: store.mergedDoc.artifacts)
        } else if !composerIsFocused && !noteEditorFocused && store.pendingNotePrefill == nil {
            target = .medium
        } else {
            target = nil
        }
        guard let target, target != detent else { return }
        if animated {
            withAnimation(InterleafMotion.snap) {
                detent = target
            }
        } else {
            detent = target
        }
    }

    // MARK: - Native Study Body

    @ViewBuilder
    private func studyBody(palette p: ThemePalette) -> some View {
        let details = collectDetails()
        let chapKey: String = {
            let parts = selection.canonical.split(separator: ".")
            return parts.count >= 2 ? "\(parts[0]).\(parts[1])" : selection.canonical
        }()
        let mayHaveTouches =
            selection.isChapterOrBook ||
            !details.marks.isEmpty ||
            !details.notes.isEmpty ||
            !details.xrefs.isEmpty ||
            !details.incomingXrefs.isEmpty ||
            !details.chains.isEmpty ||
            !(store.readsByChapter[chapKey] ?? []).isEmpty ||
            selection.verses.contains(where: { !(store.readsByVerse[$0] ?? []).isEmpty })
        let touches = mayHaveTouches ? cachedTouches : []
        let touchesTaskKey = "\(selection.canonical):\(store.workspaceRevision):\(mayHaveTouches)"

        let previewVerses: [VerseEntry] = selection.verses.prefix(4).compactMap { store.corpus.verse($0) }
        let isRawEditable = store.rawEditTarget != nil
        let rawSlice = store.passageRawSlice(for: selection.canonical)
        let hasRawLeaf = !rawSlice.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let canToggleRaw = hasRawLeaf || isRawEditable
        let showRaw = showRawLeaf && canToggleRaw
        let activeRawText = isRawEditable ? rawDraft : rawSlice.text
        let _ = activeRawText

        Group {
            if showRaw {
                studyRawBody(
                    previewVerses: previewVerses,
                    isRawEditable: isRawEditable,
                    rawSlice: rawSlice,
                    palette: p
                )
            } else {
                studyScrollContent(
                    details: details,
                    previewVerses: previewVerses,
                    touches: touches,
                    palette: p
                )
            }
        }
        .task(id: touchesTaskKey) {
            guard mayHaveTouches else {
                cachedTouches = []
                return
            }
            let docSnap = store.mergedDoc
            let refSnap = selection.canonical
            let computed = await Task.detached(priority: .userInitiated) {
                LeafMutations.passageTouchHistory(doc: docSnap, ref: refSnap)
            }.value
            guard !Task.isCancelled else { return }
            cachedTouches = computed
        }
        .navigationTitle(BibleCanon.humanRefLabel(selection.canonical))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarLeading) {
                if store.canNavigateBack {
                    Button {
                        InterleafHaptics.soft()
                        store.navigateBack()
                    } label: {
                        Image(systemName: "chevron.left")
                    }
                    .accessibilityLabel("Back to \(store.navBackLabel ?? "previous passage")")
                    .contextMenu {
                        ForEach(Array(store.navBackStack.enumerated().reversed()), id: \.element.id) { idx, entry in
                            Button {
                                InterleafHaptics.soft()
                                store.navigateBack(toIndex: idx)
                            } label: {
                                Label(
                                    idx == 0 ? "\(entry.label) (Origin)" : entry.label,
                                    systemImage: idx == 0 ? "arrow.uturn.backward" : "book"
                                )
                            }
                        }
                    }
                }
                if !selection.isChapterOrBook {
                    if !showRaw {
                        if selection.verses.count > 1 {
                            Button {
                                InterleafHaptics.select()
                                store.extendSelection(by: -1)
                            } label: {
                                Image(systemName: "minus")
                            }
                            .accessibilityLabel("Shrink selection by one verse")
                        }
                        Button {
                            InterleafHaptics.select()
                            store.extendSelection(by: 1)
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("Extend selection by one verse")
                    }
                } else {
                    scopeToolbarButton(palette: p)
                }
            }

            ToolbarItem(placement: .principal) {
                Text(BibleCanon.humanRefLabel(selection.canonical))
                    .font(InterleafFonts.ui(16.5, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .allowsTightening(true)
                    .accessibilityAddTraits(.isHeader)
            }

            ToolbarItemGroup(placement: .topBarTrailing) {
                if canToggleRaw {
                    Button {
                        InterleafHaptics.soft()
                        composerBlurToken += 1
                        composerIsFocused = false
                        noteEditorFocused = false
                        copiedRawLeaf = false
                        savedRawLeaf = false
                        if !showRawLeaf && isRawEditable {
                            let keepDirty = rawDraft != rawBaseline && !rawBaseline.isEmpty
                            if !keepDirty {
                                let initial = hasRawLeaf ? rawSlice.text : "@\(selection.canonical)\n  "
                                rawBaseline = initial
                                rawDraft = initial
                            }
                        }
                        withAnimation(InterleafMotion.snap) {
                            showRawLeaf.toggle()
                            if showRawLeaf && isRawEditable {
                                detent = .large
                            }
                        }
                    } label: {
                        Image(systemName: "chevron.left.forwardslash.chevron.right")
                            .foregroundStyle(showRaw ? p.accent : p.inkSoft)
                    }
                    .accessibilityLabel(showRaw ? "Back to study view" : isRawEditable ? "Edit raw .leaf" : "View raw .leaf")
                }

                Menu {
                    if !touches.isEmpty && store.selectedPhrase == nil && !showRaw {
                        Button {
                            InterleafHaptics.soft()
                            withAnimation(InterleafMotion.snap) {
                                store.touchHistoryOpen.toggle()
                            }
                        } label: {
                            Label(
                                store.touchHistoryOpen ? "Hide history" : "History (\(touches.count))",
                                systemImage: "clock.arrow.circlepath"
                            )
                        }
                    }

                    Button {
                        InterleafHaptics.tap()
                        let ref = selection.canonical
                        let isScope = selection.isChapterOrBook
                        if isScope {
                            store.openEngraver(chapter: ref)
                        } else {
                            store.openEngraver(passageRef: ref)
                        }
                    } label: {
                        Label("Engrave card", systemImage: "square.and.arrow.up")
                    }

                    if let rbURL = BibleCanon.routeBibleURL(for: selection.canonical) {
                        Link(destination: rbURL) {
                            Label("Open in route.bible", systemImage: "arrow.up.right")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(store.touchHistoryOpen && !showRaw ? p.accent : p.inkSoft)
                }
                .accessibilityLabel("More actions for \(BibleCanon.humanRefLabel(selection.canonical))")

                if isDesktopSheet {
                    Button {
                        InterleafHaptics.soft()
                        store.clearSelection()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Close passage sheet")
                }
            }

            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") {
                    InterleafHaptics.soft()
                    composerBlurToken += 1
                    composerIsFocused = false
                    noteEditorFocused = false
                }
                .font(InterleafFonts.ui(14, weight: .semibold))
                .foregroundStyle(p.accent)
            }
        }
    }

    @ViewBuilder
    private func studyScrollContent(
        details: PassageDetails,
        previewVerses: [VerseEntry],
        touches: [TouchDateSummary],
        palette p: ThemePalette
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // 0. Flat, borderless verse preview quote (1:1 parity with Web `.study-verse-quote`)
                if let quoteAttr = Self.buildVersePreviewQuote(
                    verses: previewVerses,
                    totalCount: selection.verses.count,
                    translation: store.translation,
                    v11n: store.v11n,
                    fontFamily: store.fontFamily,
                    selectedPhrase: store.selectedPhrase,
                    palette: p
                ) {
                    Text(quoteAttr)
                        .lineSpacing(5)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 2)
                        .accessibilityLabel(
                            previewVerses.map { "\($0.verse) \($0.text(for: store.translation))" }.joined(separator: " ")
                        )
                }

                // 1. Primary Highlight + Compose Surface (clean elevated Fold-White card)
                VStack(spacing: 0) {
                    let writeCandidates = store.enabledEditableSpaces
                    let writeTarget = store.guiWriteTarget.target
                    if writeCandidates.count >= 2 || !writeTarget.isPrimary {
                        HStack(spacing: 6) {
                            Text("SPACE")
                                .font(InterleafFonts.ui(10.5, weight: .semibold))
                                .tracking(0.5)
                                .foregroundStyle(p.inkFaint)
                            if writeCandidates.count >= 2 {
                                Menu {
                                    ForEach(writeCandidates) { candidate in
                                        Button {
                                            InterleafHaptics.select()
                                            store.activeWriteSpaceId = candidate.id
                                        } label: {
                                            if candidate.id == writeTarget.id {
                                                Label(candidate.label, systemImage: "checkmark")
                                            } else {
                                                Text(candidate.label)
                                            }
                                        }
                                    }
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(writeTarget.label)
                                            .font(InterleafFonts.ui(12, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                            .lineLimit(1)
                                        Image(systemName: "chevron.up.chevron.down")
                                            .font(.system(size: 9.5, weight: .semibold))
                                            .foregroundStyle(p.accentInk.opacity(0.8))
                                    }
                                    .padding(.horizontal, 8)
                                    .frame(height: 24)
                                    .background(p.accentSoft, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                }
                            } else {
                                Text(writeTarget.label)
                                    .font(InterleafFonts.ui(12, weight: .semibold))
                                    .foregroundStyle(p.accentInk)
                                    .lineLimit(1)
                                    .padding(.horizontal, 8)
                                    .frame(height: 24)
                                    .background(p.accentSoft, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)

                        Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 14)
                    }

                    // Highlight Swatches Strip
                    quickHighlightRow(details: details, palette: p)

                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 14)

                    // Isolated Inline Note Composer (typing never re-renders studyBody or calls FFI in body)
                    PassageComposerView(
                        store: store,
                        selection: selection,
                        existingLinkedRefs: details.existingLinkedRefs,
                        palette: p,
                        blurToken: composerBlurToken,
                        onFocusChange: { focused in
                            if composerIsFocused != focused {
                                composerIsFocused = focused
                            }
                        },
                        onRequestExpandDetent: {
                            if detent != .large {
                                withAnimation(InterleafMotion.snap) {
                                    detent = .large
                                }
                            }
                        }
                    )
                }
                .background(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(p.cardBg)
                        .shadow(color: p.cardShadow, radius: 6, y: 2)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(p.cardBorder, lineWidth: 1)
                )

                // Compact phrase picker ribbon (single verse only)
                if selection.verses.count == 1, let v = store.corpus.verse(selection.verses[0]) {
                    phraseRibbon(for: v, palette: p)
                }

                // Passage-level tags (from highlights, phrase marks, and matching rules)
                if !details.passageTags.isEmpty {
                    HStack(alignment: .center, spacing: 8) {
                        Image(systemName: "tag")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(p.inkFaint)
                        FlowLayout(spacing: 6) {
                            ForEach(details.passageTags) { item in
                                Button {
                                    InterleafHaptics.soft()
                                    store.omniInput = "artifacts where tag = \(item.tag)"
                                    store.clearSelection()
                                    store.openPanel = .omnibox
                                } label: {
                                    Text(item.tag)
                                        .font(InterleafFonts.mono(11.5, weight: .medium))
                                        .foregroundStyle(p.accentInk)
                                        .padding(.horizontal, 9)
                                        .padding(.vertical, 4)
                                        .background(p.accentSoft, in: Capsule())
                                        .overlay(
                                            Capsule()
                                                .strokeBorder(
                                                    item.isAuto ? p.accent.opacity(0.45) : Color.clear,
                                                    style: StrokeStyle(lineWidth: 1, dash: [3, 2])
                                                )
                                        )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(item.isAuto ? "Auto tag \(item.tag)" : "Tag \(item.tag)")
                            }
                        }
                    }
                    .padding(.horizontal, 4)
                }

                // Expandable Touch History (toggled via top-right clock icon)
                if store.touchHistoryOpen && !touches.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(touches) { t in
                            HStack {
                                Text(t.label)
                                    .font(InterleafFonts.mono(12, weight: .medium))
                                    .foregroundStyle(p.ink)
                                Spacer()
                                Text(t.summary)
                                    .font(InterleafFonts.ui(12.5))
                                    .foregroundStyle(p.inkSoft)
                            }
                        }
                    }
                    .padding(14)
                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                }

                // Chains
                if !details.chains.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(details.chains.enumerated()), id: \.element.id) { idx, ch in
                            HStack(spacing: 8) {
                                Image(systemName: "point.topleft.down.to.point.bottomright.curvepath")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(p.accent)
                                Text(ch.name)
                                    .font(InterleafFonts.ui(13.5, weight: .semibold))
                                    .foregroundStyle(p.ink)
                                Spacer()
                                if let prev = ch.prev {
                                    Button {
                                        InterleafHaptics.tap()
                                        store.jumpToRef(prev)
                                    } label: {
                                        Image(systemName: "arrow.left")
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                            .frame(width: 30, height: 30)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Previous: \(BibleCanon.humanRefLabel(prev))")
                                }
                                if let next = ch.next {
                                    Button {
                                        InterleafHaptics.tap()
                                        store.jumpToRef(next)
                                    } label: {
                                        Image(systemName: "arrow.right")
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                            .frame(width: 30, height: 30)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Next: \(BibleCanon.humanRefLabel(next))")
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            if idx + 1 < details.chains.count {
                                Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 14)
                            }
                        }
                    }
                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                }

                // 2. Notes Section (elevated Fold-White vellum cards)
                if !details.notes.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        sectionEyebrow(details.notes.count == 1 ? "Note" : "Notes", count: details.notes.count, palette: p)
                        ForEach(details.notes) { note in
                            noteCard(note, existingLinked: details.existingLinkedRefs, palette: p)
                        }
                    }
                }

                // 3. Cross-References (grouped inset list)
                if !details.xrefs.isEmpty || !details.incomingXrefs.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        sectionEyebrow("Cross-references", count: details.xrefs.count + details.incomingXrefs.count, palette: p)
                        VStack(spacing: 0) {
                            ForEach(Array(details.xrefs.enumerated()), id: \.element.id) { idx, x in
                                let target = selection.verses.contains(where: { BibleCanon.expandRefToVerses(x.from).contains($0) }) || x.from == selection.canonical ? x.to : x.from
                                let hasCustomRel = x.rel != "see"
                                let targetRole = hasCustomRel ? x.rel : "Cross-ref"
                                let linkedNotes = Self.collectLinkedNotesForPair(
                                    artifacts: store.mergedDoc.artifacts,
                                    anchorRef: selection.canonical,
                                    targetRef: target
                                )
                                let firstSnippet = linkedNotes.first.map { Self.summarizeNoteSnippet($0.note.text) } ?? ""
                                HStack(alignment: firstSnippet.isEmpty ? .center : .top, spacing: 8) {
                                    Button {
                                        InterleafHaptics.tap()
                                        store.xrefCompare = XrefCompareTarget(
                                            anchorRef: selection.canonical,
                                            targetRef: target,
                                            targetRole: targetRole
                                        )
                                    } label: {
                                        HStack(alignment: .top, spacing: 8) {
                                            Image(systemName: x.bidirectional ? "arrow.left.arrow.right" : "arrow.right")
                                                .font(.system(size: 12, weight: .semibold))
                                                .foregroundStyle(x.blame.isUnverifiedAi ? p.ai : p.accent)
                                                .frame(width: 18)
                                                .padding(.top, 3)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(BibleCanon.humanRefLabel(target))
                                                    .font(InterleafFonts.ui(14.5, weight: .semibold))
                                                    .foregroundStyle(p.ink)
                                                if hasCustomRel {
                                                    Text(x.rel)
                                                        .font(InterleafFonts.mono(11))
                                                        .foregroundStyle(p.inkFaint)
                                                }
                                                if !firstSnippet.isEmpty, let first = linkedNotes.first {
                                                    HStack(spacing: 4) {
                                                        Text(
                                                            first.direction == .target
                                                                ? "\(BibleCanon.humanRefLabel(first.note.ref)): \(firstSnippet)"
                                                                : firstSnippet
                                                        )
                                                        .font(InterleafFonts.serif(13))
                                                        .foregroundStyle(p.inkSoft)
                                                        .lineLimit(1)
                                                        if linkedNotes.count > 1 {
                                                            Text("+\(linkedNotes.count - 1)")
                                                                .font(InterleafFonts.mono(10.5))
                                                                .foregroundStyle(p.inkFaint)
                                                        }
                                                    }
                                                }
                                            }
                                            Spacer(minLength: 4)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    Button {
                                        InterleafHaptics.tap()
                                        store.pendingNotePrefill = Self.xrefLinkNotePrefill(targetRef: target)
                                    } label: {
                                        Image(systemName: "square.and.pencil")
                                            .font(.system(size: 13, weight: .medium))
                                            .foregroundStyle(p.inkFaint)
                                            .frame(width: 30, height: 30)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Note on link to \(BibleCanon.humanRefLabel(target))")

                                    sendToLeafControl(
                                        artifactKey: "xref:\(x.id)",
                                        targets: store.sendTargets(excludingSourceFile: x.sourceFile),
                                        compact: true,
                                        palette: p,
                                        onSend: { targetId in
                                            store.sendXref(x, toTargetId: targetId)
                                            sentArtifactKeys.insert("xref:\(x.id):\(targetId)")
                                        }
                                    )

                                    BlamePillView(
                                        blame: x.blame,
                                        line: x.line,
                                        endLine: x.endLine,
                                        sourceFile: x.sourceFile,
                                        canMutate: store.isEditableSourceFile(x.sourceFile),
                                        palette: p,
                                        onVerify: { store.verifyLine(x.line, sourceFile: x.sourceFile) },
                                        onDelete: { store.deleteLines(startLine: x.line, endLine: x.endLine, sourceFile: x.sourceFile) }
                                    )
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 11)

                                if idx + 1 < details.xrefs.count || !details.incomingXrefs.isEmpty {
                                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 40)
                                }
                            }

                            ForEach(Array(details.incomingXrefs.enumerated()), id: \.element.id) { idx, x in
                                let isInlineBacklink = x.id.hasPrefix("inline:")
                                let targetRole = isInlineBacklink
                                    ? "Incoming (note)"
                                    : (x.rel != "see" ? "Incoming (\(x.rel))" : "Incoming")
                                let rowTitle = isInlineBacklink
                                    ? "\(BibleCanon.humanRefLabel(x.from)) (note)"
                                    : (x.rel != "see" ? "\(BibleCanon.humanRefLabel(x.from)) (\(x.rel))" : BibleCanon.humanRefLabel(x.from))
                                let linkedNotes = Self.collectLinkedNotesForPair(
                                    artifacts: store.mergedDoc.artifacts,
                                    anchorRef: selection.canonical,
                                    targetRef: x.from
                                )
                                let firstSnippet = linkedNotes.first.map { Self.summarizeNoteSnippet($0.note.text) } ?? ""
                                HStack(alignment: firstSnippet.isEmpty ? .center : .top, spacing: 8) {
                                    Button {
                                        InterleafHaptics.tap()
                                        store.xrefCompare = XrefCompareTarget(
                                            anchorRef: selection.canonical,
                                            targetRef: x.from,
                                            targetRole: targetRole
                                        )
                                    } label: {
                                        HStack(alignment: .top, spacing: 8) {
                                            Image(systemName: "arrow.uturn.backward")
                                                .font(.system(size: 11.5, weight: .medium))
                                                .foregroundStyle(p.inkFaint)
                                                .frame(width: 18)
                                                .padding(.top, 3)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(rowTitle)
                                                    .font(InterleafFonts.ui(14.5, weight: .medium))
                                                    .foregroundStyle(p.inkSoft)
                                                if !firstSnippet.isEmpty, let first = linkedNotes.first {
                                                    HStack(spacing: 4) {
                                                        Text(
                                                            first.direction == .target
                                                                ? "\(BibleCanon.humanRefLabel(first.note.ref)): \(firstSnippet)"
                                                                : firstSnippet
                                                        )
                                                        .font(InterleafFonts.serif(13))
                                                        .foregroundStyle(p.inkSoft)
                                                        .lineLimit(1)
                                                        if linkedNotes.count > 1 {
                                                            Text("+\(linkedNotes.count - 1)")
                                                                .font(InterleafFonts.mono(10.5))
                                                                .foregroundStyle(p.inkFaint)
                                                        }
                                                    }
                                                }
                                            }
                                            Spacer(minLength: 4)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    Button {
                                        InterleafHaptics.tap()
                                        store.pendingNotePrefill = Self.xrefLinkNotePrefill(targetRef: x.from)
                                    } label: {
                                        Image(systemName: "square.and.pencil")
                                            .font(.system(size: 13, weight: .medium))
                                            .foregroundStyle(p.inkFaint)
                                            .frame(width: 30, height: 30)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Note on link to \(BibleCanon.humanRefLabel(x.from))")

                                    if !isInlineBacklink {
                                        sendToLeafControl(
                                            artifactKey: "inxref:\(x.id)",
                                            targets: store.sendTargets(excludingSourceFile: x.sourceFile),
                                            compact: true,
                                            palette: p,
                                            onSend: { targetId in
                                                store.sendXref(x, toTargetId: targetId)
                                                sentArtifactKeys.insert("inxref:\(x.id):\(targetId)")
                                            }
                                        )
                                    }

                                    BlamePillView(
                                        blame: x.blame,
                                        line: x.line,
                                        endLine: x.endLine,
                                        sourceFile: x.sourceFile,
                                        canMutate: store.isEditableSourceFile(x.sourceFile),
                                        palette: p,
                                        onVerify: { store.verifyLine(x.line, sourceFile: x.sourceFile) },
                                        onDelete: nil
                                    )
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 11)

                                if idx + 1 < details.incomingXrefs.count {
                                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 40)
                                }
                            }
                        }
                        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                    }
                }

                // 4. Active Rules
                if !details.rules.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        sectionEyebrow("Rules", count: details.rules.count, palette: p)
                        VStack(spacing: 0) {
                            ForEach(Array(details.rules.enumerated()), id: \.element.id) { idx, rm in
                                ruleRow(rm, palette: p)
                                if idx + 1 < details.rules.count {
                                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5).padding(.leading, 34)
                                }
                            }
                        }
                        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                    }
                }

                // 5. Strong's Lexicon Chips (collapsed by default to keep the sheet calm; auto-expands on lookup)
                if !details.strongs.isEmpty {
                    let isStrongsRuleOpen = store.quickRule?.mode == .strongs
                    let isExpanded = expandedStrongsRef == selection.canonical || isStrongsRuleOpen
                    VStack(alignment: .leading, spacing: 8) {
                        Button {
                            InterleafHaptics.select()
                            withAnimation(InterleafMotion.snap) {
                                if isExpanded {
                                    expandedStrongsRef = nil
                                    if store.quickRule?.mode == .strongs {
                                        store.quickRule = nil
                                    }
                                } else {
                                    expandedStrongsRef = selection.canonical
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Text("Original language")
                                    .font(InterleafFonts.ui(12, weight: .semibold))
                                    .foregroundStyle(isExpanded ? p.inkSoft : p.inkFaint)
                                Spacer()
                                Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                            }
                            .padding(.vertical, 4)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(
                            isExpanded
                                ? "Hide \(details.strongs.count) original language words"
                                : "Show \(details.strongs.count) original language words"
                        )

                        if isExpanded {
                            FlowLayout(spacing: 7) {
                                ForEach(details.strongs, id: \.self) { code in
                                    let entry = store.corpus.strongs(code)
                                    let anchorWord = strongsAnchorWord(for: code)
                                    let isOpen = store.quickRule?.mode == .strongs && store.quickRule?.strongsCode == code
                                    Button {
                                        InterleafHaptics.select()
                                        withAnimation(InterleafMotion.snap) {
                                            store.quickRule = isOpen ? nil : QuickRuleDraft(mode: .strongs, strongsCode: code, phrase: nil, scope: .all)
                                        }
                                    } label: {
                                        HStack(spacing: 5) {
                                            if let anchorWord {
                                                Text(anchorWord)
                                                    .font(InterleafFonts.ui(12.5, weight: .medium))
                                                    .foregroundStyle(isOpen ? p.accent : p.ink)
                                            }
                                            if let entry {
                                                Text(entry.lemma)
                                                    .font(.system(size: 13.5, weight: .regular))
                                                    .foregroundStyle(isOpen ? p.accent : p.inkSoft)
                                            }
                                            Text(code)
                                                .font(InterleafFonts.mono(11, weight: .medium))
                                                .monospacedDigit()
                                                .foregroundStyle(isOpen ? p.accent.opacity(0.85) : p.inkFaint)
                                        }
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 7)
                                        .background(isOpen ? p.accentSoft : Color.clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                                .stroke(isOpen ? p.accent : p.cardBorder, lineWidth: 1)
                                        )
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(
                                        [anchorWord, entry?.lemma, entry?.translit, code]
                                            .compactMap { $0 }
                                            .joined(separator: ", ")
                                    )
                                }
                            }
                        }
                    }
                    .padding(.top, 2)
                }

                // Active Strong's Lexicon Definition & Quick Rule Builder (directly underneath Strong's list)
                if let qr = store.quickRule,
                   let info = StudyQueryEngine.describeQuickRule(
                       qr,
                       anchorRef: selection.canonical,
                       translation: store.translation,
                       corpus: store.corpus,
                       doc: store.mergedDoc
                   ) {
                    quickRuleCard(draft: qr, info: info, palette: p)
                }

                // 6. Suggested Cross-References (single-source Rust reranked: TSK + your notes/backlinks/tags + lexical overlap)
                let tsk: [String] = {
                    let xrefPack = store.corpus.xrefIntelliSensePayload(
                        anchorRef: selection.canonical,
                        translation: store.translation,
                        docSource: store.source
                    )
                    var payload: [String: Any] = [
                        "activeTranslation": store.translation.rawValue,
                    ]
                    if let fv = xrefPack.firstVerseText { payload["verseText"] = fv }
                    if !xrefPack.verseTexts.isEmpty { payload["verseTexts"] = xrefPack.verseTexts }
                    if !xrefPack.xrefs.isEmpty { payload["xrefs"] = xrefPack.xrefs }
                    let res = InterleafFFI.completeLeaf(
                        mode: "inline",
                        text: "-> ",
                        cursor: 3,
                        manual: false,
                        verseRef: selection.canonical,
                        currentChapter: store.currentChapter,
                        todayIso: Self.isoDayFormatter.string(from: Date()),
                        activeActor: store.activeHumanActor,
                        source: store.source,
                        provider: payload
                    )
                    return res.items
                        .map(\.label)
                        .filter { !details.existingLinkedRefs.contains($0) }
                }()
                if !tsk.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        sectionEyebrow("Suggested links", count: nil, palette: p)
                        FlowLayout(spacing: 7) {
                            ForEach(tsk.prefix(6), id: \.self) { sugRef in
                                Button {
                                    InterleafHaptics.tap()
                                    store.xrefCompare = XrefCompareTarget(anchorRef: selection.canonical, targetRef: sugRef)
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "plus")
                                            .font(.system(size: 10, weight: .semibold))
                                            .foregroundStyle(p.inkFaint)
                                        Text(BibleCanon.humanRefLabel(sugRef))
                                            .font(InterleafFonts.mono(12, weight: .medium))
                                            .foregroundStyle(p.inkSoft)
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                                            .stroke(p.cardBorder, lineWidth: 1)
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, previewVerses.isEmpty ? 16 : 8)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder
    private func quickHighlightRow(details: PassageDetails, palette p: ThemePalette) -> some View {
        HStack(spacing: 12) {
            if let phrase = store.selectedPhrase {
                HStack(spacing: 6) {
                    Text("“\(phrase.count > 18 ? String(phrase.prefix(18)) + "…" : phrase)”")
                        .font(InterleafFonts.serif(13.5, italic: true))
                        .foregroundStyle(p.ink)
                        .lineLimit(1)
                    Button {
                        InterleafHaptics.soft()
                        store.selectedPhrase = nil
                        store.quickRule = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 13))
                            .foregroundStyle(p.inkFaint)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear selected phrase")
                }
                .padding(.horizontal, 9)
                .frame(height: 28)
                .background(p.highlightColor(for: .gold), in: Capsule())

                Button {
                    InterleafHaptics.tap()
                    store.quickRule = QuickRuleDraft(mode: .phrase, strongsCode: nil, phrase: phrase, scope: .all)
                } label: {
                    Image(systemName: "highlighter")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(store.quickRule != nil ? p.accent : p.inkSoft)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Create rule for phrase")
            } else {
                Image(systemName: "highlighter")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(p.inkFaint)
            }

            Spacer()

            HStack(spacing: 10) {
                ForEach(MarkStyle.quickSwatches, id: \.self) { st in
                    let isCurrent = store.selectedPhrase == nil && details.existingHumanMark?.style == st
                    Button {
                        store.toggleMark(style: st)
                    } label: {
                        ZStack {
                            Circle()
                                .fill(p.swatchFill(for: st))
                                .frame(width: 28, height: 28)
                                .overlay(
                                    Circle()
                                        .stroke(isCurrent ? p.accent : p.cardBorder, lineWidth: isCurrent ? 2 : 1)
                                )
                            if st == .underline {
                                Image(systemName: "underline")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                            } else if isCurrent {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 10.5, weight: .bold))
                                    .foregroundStyle(p.ink)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.lift)
                    .accessibilityLabel("Highlight \(st.rawValue)")
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    // MARK: - Inline Frozen Raw `.leaf` Body

    @ViewBuilder
    private func studyRawBody(
        previewVerses: [VerseEntry],
        isRawEditable: Bool,
        rawSlice: InterleafFFI.ScopedSliceResponse,
        palette p: ThemePalette
    ) -> some View {
        let activeRawText = isRawEditable ? rawDraft : rawSlice.text
        let isRawDirty = isRawEditable && rawDraft != rawBaseline
        let rawCheck = isRawDirty
            ? Self.inspectRawDraft(
                rawDraft,
                baseline: rawBaseline,
                canonicalRef: selection.canonical,
                isChapterOrBook: selection.isChapterOrBook
            )
            : (diagnostic: nil as (line: Int, isError: Bool, message: String)?, refNotice: nil as String?)

        VStack(alignment: .leading, spacing: 0) {
            if let quoteAttr = Self.buildVersePreviewQuote(
                verses: previewVerses,
                totalCount: selection.verses.count,
                translation: store.translation,
                v11n: store.v11n,
                fontFamily: store.fontFamily,
                selectedPhrase: store.selectedPhrase,
                palette: p
            ) {
                Text(quoteAttr)
                    .lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18)
                    .padding(.top, 8)
                    .padding(.bottom, 14)
                    .background(p.sheetBg)
                    .accessibilityLabel(
                        previewVerses.map { "\($0.verse) \($0.text(for: store.translation))" }.joined(separator: " ")
                    )
            }

            Rectangle()
                .fill(p.border)
                .frame(height: 1)

            VStack(alignment: .leading, spacing: 0) {
                ZStack(alignment: .topTrailing) {
                    if isRawEditable {
                        InlineLeafCodeEditor(
                            text: Binding(
                                get: { rawDraft },
                                set: { next in
                                    rawDraft = next
                                    copiedRawLeaf = false
                                    savedRawLeaf = false
                                }
                            )
                        )
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        ScrollView([.vertical, .horizontal], showsIndicators: true) {
                            Text(
                                LeafHighlighter.attributedScript(
                                    rawSlice.text,
                                    palette: .ink,
                                    fontSize: 13,
                                    lineSpacing: 5
                                )
                            )
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 18)
                            .padding(.top, 16)
                            .padding(.bottom, 28)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }

                    studyRawTopActions(activeRawText: activeRawText)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if isRawEditable && (isRawDirty || savedRawLeaf) {
                    studyRawFooterBar(isRawDirty: isRawDirty, rawCheck: rawCheck)
                }
            }
            .background(ThemePalette.sumiSurface.ignoresSafeArea(edges: .bottom))
        }
        .background(p.sheetBg)
    }

    @ViewBuilder
    private func studyRawTopActions(activeRawText: String) -> some View {
        HStack(spacing: 4) {
            Button {
                UIPasteboard.general.string = activeRawText
                InterleafHaptics.soft()
                copiedRawLeaf = true
            } label: {
                Image(systemName: copiedRawLeaf ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(copiedRawLeaf ? Color(hex: 0x6CD09A) : ThemePalette.sumiMuted)
                    .frame(width: 28, height: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copiedRawLeaf ? "Copied raw .leaf" : "Copy raw .leaf")

            Button {
                InterleafHaptics.tap()
                store.openPassageInRaw(ref: selection.canonical)
            } label: {
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(ThemePalette.sumiMuted)
                    .frame(width: 28, height: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open in Script")
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 2)
        .background(
            ThemePalette.sumiSurface.opacity(0.92),
            in: RoundedRectangle(cornerRadius: 6, style: .continuous)
        )
        .padding(.top, 9)
        .padding(.trailing, 12)
    }

    @ViewBuilder
    private func studyRawFooterBar(
        isRawDirty: Bool,
        rawCheck: (diagnostic: (line: Int, isError: Bool, message: String)?, refNotice: String?)
    ) -> some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(ThemePalette.sumiBorder)
                .frame(height: 0.75)

            HStack(spacing: 10) {
                studyRawStatusLabel(isRawDirty: isRawDirty, rawCheck: rawCheck)
                    .font(InterleafFonts.mono(11.5))
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 8)

                if isRawDirty {
                    Button {
                        InterleafHaptics.soft()
                        rawDraft = rawBaseline
                        copiedRawLeaf = false
                        savedRawLeaf = false
                    } label: {
                        Text("Reset")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(ThemePalette.sumiMuted)
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                    }
                    .buttonStyle(.plain)

                    Button {
                        let didSave = store.savePassageRawEdit(
                            ref: selection.canonical,
                            editedText: rawDraft
                        )
                        if didSave {
                            InterleafHaptics.success()
                            let fresh = store.passageRawSlice(for: selection.canonical).text
                            if !fresh.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                rawBaseline = fresh
                                rawDraft = fresh
                                savedRawLeaf = true
                            } else {
                                rawBaseline = ""
                                rawDraft = ""
                                savedRawLeaf = false
                                withAnimation(InterleafMotion.snap) {
                                    showRawLeaf = false
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11.5, weight: .bold))
                            Text("Save")
                                .font(InterleafFonts.ui(12.5, weight: .semibold))
                        }
                        .foregroundStyle(ThemePalette.foldWhite)
                        .padding(.horizontal, 12)
                        .frame(height: 30)
                        .background(ThemePalette.vermilion, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
        }
        .background(ThemePalette.sumiSurface)
    }

    @ViewBuilder
    private func studyRawStatusLabel(
        isRawDirty: Bool,
        rawCheck: (diagnostic: (line: Int, isError: Bool, message: String)?, refNotice: String?)
    ) -> some View {
        if let diag = rawCheck.diagnostic {
            Text("L\(diag.line): \(diag.message)")
                .foregroundStyle(diag.isError ? Color(hex: 0xF07867) : Color(hex: 0xE2B868))
        } else if let refNotice = rawCheck.refNotice {
            Text(refNotice)
                .foregroundStyle(Color(hex: 0xE2B868))
        } else if isRawDirty {
            Text("Unsaved")
                .foregroundStyle(ThemePalette.sumiMuted)
        } else {
            HStack(spacing: 4) {
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .semibold))
                Text("Saved")
            }
            .foregroundStyle(Color(hex: 0x6CD09A))
        }
    }

    nonisolated static func inspectRawDraft(
        _ draft: String,
        baseline: String,
        canonicalRef: String,
        isChapterOrBook: Bool
    ) -> (diagnostic: (line: Int, isError: Bool, message: String)?, refNotice: String?) {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            let notice = baseline.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? nil
                : "Removes block on save"
            return (nil, notice)
        }
        let parsed = InterleafFFI.parseDocument("by human:preview\n\n\(draft)")
        let firstDiag = parsed.diagnostics.first(where: { $0.severity == "error" })
            ?? parsed.diagnostics.first(where: { $0.severity == "warning" })
        let diagTuple = firstDiag.map { (line: max(1, $0.line - 2), isError: $0.severity == "error", message: $0.message) }
        if diagTuple?.isError == true {
            return (diagTuple, nil)
        }
        var refs: [String] = []
        var seen: Set<String> = []
        for art in parsed.artifacts {
            let r = art.ref
            if !r.isEmpty && seen.insert(r).inserted {
                refs.append(r)
            }
        }
        if !refs.isEmpty {
            let coversTarget = refs.contains { r in
                if isChapterOrBook { return r == canonicalRef }
                return BibleCanon.refInScope(r, scope: canonicalRef)
                    || BibleCanon.refInScope(canonicalRef, scope: r)
            }
            if !coversTarget {
                let notice = refs.count == 1
                    ? "Moves block to \(BibleCanon.humanRefLabel(refs[0]))"
                    : "Moves outside \(BibleCanon.humanRefLabel(canonicalRef))"
                return (diagTuple, notice)
            }
        }
        return (diagTuple, nil)
    }

    // MARK: - Native Compare Body (Both Passages Immediately Above the Fold)

    @ViewBuilder
    private func compareBody(compare: XrefCompareTarget, palette p: ThemePalette) -> some View {
        let compareNotes = Self.collectLinkedNotesForPair(
            artifacts: store.mergedDoc.artifacts,
            anchorRef: compare.anchorRef,
            targetRef: compare.targetRef
        )
        let linkState = Self.compareLinkState(
            artifacts: store.mergedDoc.artifacts,
            anchorRef: compare.anchorRef,
            targetRef: compare.targetRef
        )
        let notePrefill = compare.notePrefill ?? Self.xrefLinkNotePrefill(targetRef: compare.targetRef)
        let currentDir = linkState.currentDir
        let selectedDir = selectedCompareDir ?? currentDir ?? .out
        let isSaved = currentDir != nil && selectedDir == currentDir
        let saveAnchor = linkState.existingAnchor ?? compare.anchorRef
        let saveTarget = linkState.existingTarget ?? compare.targetRef
        let commitLabel = currentDir == nil ? "Link" : (isSaved ? "Linked" : "Update")
        let connectorIcon = linkState.hasBidir
            ? "arrow.up.arrow.down"
            : (linkState.hasIn && !linkState.hasOut ? "arrow.up" : "arrow.down")

        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 10) {
                    comparePassageCard(ref: compare.anchorRef, role: "Current", accentRole: false, palette: p)

                    // Live link direction connector
                    HStack(spacing: 5) {
                        Image(systemName: connectorIcon)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(p.accent.opacity(0.85))
                        if linkState.hasOut || linkState.hasIn {
                            Text(linkState.rel.map { "Linked (\($0))" } ?? "Linked")
                                .font(InterleafFonts.mono(11, weight: .medium))
                                .foregroundStyle(p.inkFaint)
                        }
                    }
                    .padding(.vertical, 2)

                    comparePassageCard(
                        ref: compare.targetRef,
                        role: compare.targetRole ?? "Linked",
                        accentRole: true,
                        palette: p
                    )

                    if !compareNotes.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            sectionEyebrow(
                                compareNotes.count == 1 ? "Note on this link" : "Notes on this link",
                                count: compareNotes.count,
                                palette: p
                            )
                            ForEach(compareNotes) { ln in
                                compareLinkedNoteCard(ln, palette: p)
                            }
                        }
                        .padding(.top, 6)
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)

            // 3-way direction toggle + single Link/Update/Linked button + primary Note action
            HStack(spacing: 8) {
                HStack(spacing: 0) {
                    ForEach(XrefDirection.allCases, id: \.self) { dir in
                        let isSelected = selectedDir == dir
                        Button {
                            InterleafHaptics.select()
                            selectedCompareDir = dir
                        } label: {
                            Image(systemName: dir.symbolName)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(isSelected ? p.bg : p.inkSoft)
                                .frame(width: 36, height: 42)
                                .background(isSelected ? p.ink : Color.clear)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(dir.accessibilityLabel)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
                .background(p.cardBg)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(p.borderStrong, lineWidth: 1))

                Button {
                    store.setXrefDirection(
                        anchorRef: saveAnchor,
                        targetRef: saveTarget,
                        direction: selectedDir.rawValue
                    )
                    selectedCompareDir = nil
                } label: {
                    HStack(spacing: 5) {
                        if isSaved {
                            Image(systemName: "checkmark")
                                .font(.system(size: 12, weight: .bold))
                        }
                        Text(commitLabel)
                            .font(InterleafFonts.ui(14, weight: .semibold))
                    }
                    .foregroundStyle(isSaved ? p.ok : p.ink)
                    .padding(.horizontal, 14)
                    .frame(height: 42)
                    .background(isSaved ? Color.clear : p.cardBg, in: Capsule())
                    .overlay(
                        Capsule().stroke(isSaved ? p.border : p.borderStrong, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .disabled(isSaved)

                Button {
                    InterleafHaptics.tap()
                    store.pendingNotePrefill = notePrefill
                    store.xrefCompare = nil
                } label: {
                    Label(compare.notePrefill != nil ? "Start note" : (!compareNotes.isEmpty ? "Add note" : "Note"), systemImage: "square.and.pencil")
                        .font(InterleafFonts.ui(14, weight: .semibold))
                        .foregroundStyle(p.bg)
                        .frame(maxWidth: .infinity)
                        .frame(height: 42)
                        .background(p.accent, in: Capsule())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(p.sheetBg)
        }
        .navigationTitle("Compare")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    InterleafHaptics.soft()
                    store.xrefCompare = nil
                } label: {
                    Image(systemName: "chevron.left")
                }
                .accessibilityLabel("Back to passage")
            }

            ToolbarItem(placement: .principal) {
                Text(BibleCanon.humanRefLabel(selection.canonical))
                    .font(InterleafFonts.ui(16.5, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .allowsTightening(true)
                    .accessibilityAddTraits(.isHeader)
            }

            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    InterleafHaptics.tap()
                    store.jumpToRef(compare.targetRef)
                } label: {
                    Image(systemName: "arrow.up.right")
                }
                .accessibilityLabel("Open \(BibleCanon.humanRefLabel(compare.targetRef))")

                if isDesktopSheet {
                    Button {
                        InterleafHaptics.soft()
                        store.clearSelection()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Close compare sheet")
                }
            }
        }
    }

    @ViewBuilder
    private func compareLinkedNoteCard(_ ln: LinkedPairNote, palette p: ThemePalette) -> some View {
        let note = ln.note
        let canEdit = ln.direction == .anchor && store.isEditableSourceFile(note.sourceFile)
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(note.text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, rawLine in
                    let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
                    if !trimmed.isEmpty {
                        if let bullet = LeafHighlighter.parseNoteBulletLine(rawLine) {
                            HStack(alignment: .firstTextBaseline, spacing: 7) {
                                Text(bullet.marker)
                                    .font(InterleafFonts.ui(12, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                                Text(LeafHighlighter.attributedNoteLine(bullet.body, palette: p, fontStyle: .serif, fontSize: 15))
                                    .font(InterleafFonts.serif(15))
                                    .foregroundStyle(p.ink)
                                    .tint(p.accentInk)
                                    .lineSpacing(3.5)
                            }
                            .padding(.leading, CGFloat(bullet.level - 1) * 14)
                        } else {
                            Text(LeafHighlighter.attributedNoteLine(trimmed, palette: p, fontStyle: .serif, fontSize: 15))
                                .font(InterleafFonts.serif(15))
                                .foregroundStyle(p.ink)
                                .tint(p.accentInk)
                                .lineSpacing(3.5)
                        }
                    }
                }
            }

            HStack(spacing: 8) {
                if ln.direction == .target {
                    Text("From \(BibleCanon.humanRefLabel(note.ref))")
                        .font(InterleafFonts.mono(11))
                        .foregroundStyle(p.inkFaint)
                }
                Spacer(minLength: 4)
                if canEdit {
                    Button {
                        InterleafHaptics.tap()
                        editingNote = note
                        editingNoteDraft = note.text
                        store.xrefCompare = nil
                        DispatchQueue.main.async {
                            noteEditorFocused = true
                        }
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 28, height: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Edit note")
                }
                sendToLeafControl(
                    artifactKey: "lnote:\(note.id)",
                    targets: store.sendTargets(excludingSourceFile: note.sourceFile),
                    compact: false,
                    palette: p,
                    onSend: { targetId in
                        store.sendNote(note, toTargetId: targetId)
                        sentArtifactKeys.insert("lnote:\(note.id):\(targetId)")
                    }
                )
                BlamePillView(
                    blame: note.blame,
                    line: note.line,
                    endLine: note.endLine,
                    sourceFile: note.sourceFile,
                    canMutate: store.isEditableSourceFile(note.sourceFile),
                    palette: p,
                    onVerify: { store.verifyLine(note.line, sourceFile: note.sourceFile) },
                    onDelete: ln.direction == .anchor
                        ? { store.deleteLines(startLine: note.line, endLine: note.endLine, sourceFile: note.sourceFile) }
                        : nil
                )
            }
        }
        .padding(14)
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(note.blame.isUnverifiedAi ? p.ai.opacity(0.35) : p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func comparePassageCard(ref: String, role: String, accentRole: Bool, palette p: ThemePalette) -> some View {
        let allVerses = BibleCanon.expandRefToVerses(ref)
        let loaded = allVerses.prefix(4).compactMap { store.corpus.verse($0) }

        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(BibleCanon.humanRefLabel(ref))
                    .font(InterleafFonts.serif(17, weight: .semibold))
                    .foregroundStyle(p.ink)
                Spacer()
                Text(role)
                    .font(InterleafFonts.mono(10, weight: .semibold))
                    .tracking(0.6)
                    .foregroundStyle(accentRole ? p.accentInk : p.inkFaint)
                if let rbURL = BibleCanon.routeBibleURL(for: ref) {
                    Link(destination: rbURL) {
                        RouteBibleIcon(size: 13)
                            .foregroundStyle(p.inkFaint)
                            .frame(width: 24, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open \(BibleCanon.humanRefLabel(ref)) in route.bible")
                }
            }

            if !loaded.isEmpty {
                let firstV = loaded.first
                let lastV = loaded.last
                let showSurrounding = allVerses.count <= 2
                let prevCtx = showSurrounding && (firstV?.verse ?? 0) > 1
                    ? store.corpus.verse("\(firstV!.book).\(firstV!.chapter).\(firstV!.verse - 1)")
                    : nil
                let nextCtx = showSurrounding && lastV != nil
                    ? store.corpus.verse("\(lastV!.book).\(lastV!.chapter).\(lastV!.verse + 1)")
                    : nil

                VStack(alignment: .leading, spacing: 6) {
                    if let prevCtx {
                        Text("\(prevCtx.verse) \(prevCtx.text(for: store.translation))")
                            .font(InterleafFonts.serif(14))
                            .foregroundStyle(p.inkSoft.opacity(0.78))
                            .lineSpacing(3.5)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    let focusText = loaded.map { "\($0.verse) \($0.text(for: store.translation))" }.joined(separator: " ")
                    Text(focusText + (allVerses.count > 4 ? " …" : ""))
                        .font(InterleafFonts.serif(16.5))
                        .foregroundStyle(p.ink)
                        .lineSpacing(5)
                        .fixedSize(horizontal: false, vertical: true)

                    if let nextCtx {
                        Text("\(nextCtx.verse) \(nextCtx.text(for: store.translation))")
                            .font(InterleafFonts.serif(14))
                            .foregroundStyle(p.inkSoft.opacity(0.78))
                            .lineSpacing(3.5)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } else {
                Text("Loading passage…")
                    .font(InterleafFonts.ui(13.5))
                    .foregroundStyle(p.inkFaint)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(p.cardBg)
                .shadow(color: p.cardShadow, radius: 6, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(accentRole ? p.accent.opacity(0.28) : p.cardBorder, lineWidth: 1)
        )
    }

    // MARK: - Subcomponents

    @ViewBuilder
    private func sectionEyebrow(_ title: String, count _: Int?, palette p: ThemePalette) -> some View {
        Text(title)
            .font(InterleafFonts.ui(12, weight: .semibold))
            .foregroundStyle(p.inkFaint)
            .padding(.leading, 4)
    }

    @ViewBuilder
    private func scopeToolbarButton(palette p: ThemePalette) -> some View {
        if let parsed = BibleCanon.parseRef(selection.canonical) {
            if parsed.chapter != nil {
                Button {
                    InterleafHaptics.select()
                    store.openScopeSelection(ref: parsed.book)
                } label: {
                    Image(systemName: "book.closed")
                }
                .accessibilityLabel("Switch to book notes")
            } else if store.currentChapter.hasPrefix("\(parsed.book).") {
                Button {
                    InterleafHaptics.select()
                    store.openScopeSelection(ref: store.currentChapter)
                } label: {
                    Image(systemName: "chevron.left")
                }
                .accessibilityLabel("Back to \(BibleCanon.humanRefLabel(store.currentChapter))")
            }
        }
    }

    static func buildVersePreviewQuote(
        verses: [VerseEntry],
        totalCount: Int,
        translation: BibleTranslation,
        v11n: VersificationMode,
        fontFamily: ReaderFontFamily,
        selectedPhrase: String?,
        palette p: ThemePalette
    ) -> AttributedString? {
        guard !verses.isEmpty else { return nil }
        let bodyFont = Font(InterleafFonts.uiReadingFont(family: fontFamily, size: 16.5))
        let numFont = InterleafFonts.ui(10.5, weight: .semibold)
        let needle = selectedPhrase?.trimmingCharacters(in: .whitespacesAndNewlines)
        var out = AttributedString()

        for (idx, verse) in verses.enumerated() {
            if idx > 0 {
                var space = AttributedString(" ")
                space.font = bodyFont
                space.foregroundColor = p.ink
                out.append(space)
            }

            let numLabel = BibleCanon.displayVerseNumber(
                book: verse.book,
                chapter: verse.chapter,
                verse: verse.verse,
                v11n: v11n
            ).label
            var numAttr = AttributedString("\(numLabel)\u{2009}")
            numAttr.font = numFont
            numAttr.baselineOffset = 4.5
            numAttr.foregroundColor = p.accentInk
            out.append(numAttr)

            let rawText = verse.text(for: translation)
            var verseAttr = AttributedString(rawText)
            verseAttr.font = bodyFont
            verseAttr.foregroundColor = p.ink

            if let needle, !needle.isEmpty {
                var searchStart = rawText.startIndex
                while let range = rawText.range(
                    of: needle,
                    options: [.caseInsensitive, .diacriticInsensitive],
                    range: searchStart..<rawText.endIndex
                ) {
                    if let attrStart = AttributedString.Index(range.lowerBound, within: verseAttr),
                       let attrEnd = AttributedString.Index(range.upperBound, within: verseAttr) {
                        verseAttr[attrStart..<attrEnd].backgroundColor = p.highlightColor(for: .gold)
                    }
                    searchStart = range.upperBound
                }
            }
            out.append(verseAttr)
        }

        if totalCount > verses.count {
            var ellipsis = AttributedString(" …")
            ellipsis.font = bodyFont
            ellipsis.foregroundColor = p.inkFaint
            out.append(ellipsis)
        }
        return out
    }

    @ViewBuilder
    private func phraseRibbon(for verse: VerseEntry, palette p: ThemePalette) -> some View {
        let aligned = store.corpus.strongsWords(for: verse.ref)
        let uniquePhrases = Array(
            NSOrderedSet(
                array: aligned
                    .map(\.word)
                    .filter { $0.count >= 4 && !Self.isStrongsPlaceholder($0) }
            )
        ) as? [String] ?? []
        if !uniquePhrases.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 7) {
                    Image(systemName: "text.quote")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(p.inkFaint)
                    ForEach(uniquePhrases, id: \.self) { word in
                        let active = store.selectedPhrase == word
                        Button {
                            InterleafHaptics.select()
                            store.selectedPhrase = active ? nil : word
                        } label: {
                            Text(word)
                                .font(InterleafFonts.serif(13.5, italic: true))
                                .foregroundStyle(active ? p.ink : p.inkSoft)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(active ? p.highlightColor(for: .gold) : p.cardBg, in: Capsule())
                                .overlay(
                                    Capsule().stroke(active ? p.accent : p.cardBorder, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 2)
            }
        }
    }

    private static let isoDayFormatter: DateFormatter = {
        let df = DateFormatter()
        df.calendar = Calendar(identifier: .gregorian)
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "yyyy-MM-dd"
        return df
    }()

    /// Isolated inline note composer child view so per-keystroke edits NEVER invalidate
    /// `PassageSheetView.studyBody` and run `completeLeaf` off `@MainActor` only when syntax triggers appear.
    private struct PassageComposerView: View {
        @Bindable var store: ReaderStore
        let selection: PassageSelection
        let existingLinkedRefs: Set<String>
        let palette: ThemePalette
        let blurToken: Int
        let onFocusChange: (Bool) -> Void
        let onRequestExpandDetent: () -> Void

        @State private var inlineDraft: String = ""
        @State private var showSlashPalette: Bool = false
        @State private var cachedIntelliSense = LeafIntelliSenseResult(context: "none", label: "", items: [])
        @State private var cachedDraftRefs: [String] = []
        @FocusState private var composerFocused: Bool

        private var refreshKey: String {
            "\(inlineDraft)|\(showSlashPalette)|\(selection.canonical)|\(store.translation.rawValue)|\(store.workspaceRevision)"
        }

        private static func needsInlineCompletion(_ text: String, manual: Bool) -> Bool {
            if manual { return true }
            let trimmed = text.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { return false }
            if trimmed.hasPrefix("/") { return true }
            return trimmed.contains("[[")
                || trimmed.contains("@")
                || trimmed.contains("#")
                || trimmed.contains("->")
                || trimmed.contains("<->")
                || trimmed.contains("[")
        }

        var body: some View {
            let p = palette
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Add a note, or type / for commands…", text: $inlineDraft, axis: .vertical)
                        .font(InterleafFonts.ui(15))
                        .foregroundStyle(p.ink)
                        .tint(p.accent)
                        .lineLimit(1...6)
                        .focused($composerFocused)
                        .submitLabel(.send)
                        .onSubmit {
                            submitComposer()
                        }

                    if inlineDraft.trimmingCharacters(in: .whitespaces).isEmpty {
                        Button {
                            InterleafHaptics.tap()
                            showSlashPalette.toggle()
                            if showSlashPalette && inlineDraft.isEmpty {
                                inlineDraft = "/"
                            }
                        } label: {
                            Image(systemName: showSlashPalette ? "plus.circle.fill" : "plus.circle")
                                .font(.system(size: 18, weight: .regular))
                                .foregroundStyle(showSlashPalette ? p.accent : p.inkFaint)
                                .frame(width: 30, height: 30)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Quick actions")
                    } else {
                        Button {
                            submitComposer()
                        } label: {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 24))
                                .foregroundStyle(p.accent)
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.lift)
                        .keyboardShortcut(.return, modifiers: .command)
                        .help("Save note (⌘↩)")
                        .accessibilityLabel("Save note")
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)

                if !cachedIntelliSense.items.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(cachedIntelliSense.items.prefix(8)) { item in
                                intelliSenseChip(item, isSearch: cachedIntelliSense.searchQuery != nil, palette: p)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.bottom, 10)
                    }
                }

                if cachedIntelliSense.items.isEmpty && !cachedDraftRefs.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "link.badge.plus")
                            .font(.system(size: 11.5))
                            .foregroundStyle(p.inkFaint)
                        ForEach(cachedDraftRefs.prefix(4), id: \.self) { ref in
                            Button {
                                InterleafHaptics.tap()
                                store.xrefCompare = XrefCompareTarget(anchorRef: selection.canonical, targetRef: ref)
                            } label: {
                                Text(BibleCanon.humanRefLabel(ref))
                                    .font(InterleafFonts.mono(11.5, weight: .semibold))
                                    .foregroundStyle(p.accentInk)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(p.accentSoft, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)
                }
            }
            .onAppear {
                consumePendingNotePrefill()
            }
            .onChange(of: store.pendingNotePrefill) { _, _ in
                consumePendingNotePrefill()
            }
            .onChange(of: store.xrefCompare) { _, next in
                if next == nil {
                    consumePendingNotePrefill()
                }
            }
            .onChange(of: cachedIntelliSense.searchQuery) { _, sq in
                if sq != nil {
                    store.corpus.loadSearchPackIfNeeded()
                }
            }
            .onChange(of: composerFocused) { _, focused in
                onFocusChange(focused)
            }
            .onChange(of: blurToken) { _, _ in
                composerFocused = false
            }
            .task(id: refreshKey) {
                let draft = inlineDraft
                let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                let manual = showSlashPalette
                if trimmed.isEmpty && !manual {
                    cachedIntelliSense = LeafIntelliSenseResult(context: "none", label: "", items: [])
                    cachedDraftRefs = []
                    return
                }
                if !manual {
                    try? await Task.sleep(for: .milliseconds(55))
                    guard !Task.isCancelled else { return }
                }

                let existing = existingLinkedRefs
                let canonical = selection.canonical
                let wantsCompletion = Self.needsInlineCompletion(draft, manual: manual)

                var verseTexts: [String: String] = [:]
                let extractedRefs = BibleCanon.extractProseRefs(draft)
                let filteredDraftRefs = extractedRefs.filter { !existing.contains($0) && $0 != canonical }

                guard wantsCompletion else {
                    cachedIntelliSense = LeafIntelliSenseResult(context: "none", label: "", items: [])
                    cachedDraftRefs = filteredDraftRefs
                    return
                }

                let firstVerseText = selection.verses.first
                    .flatMap { store.corpus.verse($0) }
                    .map { $0.text(for: store.translation) }
                for ref in extractedRefs.prefix(4) {
                    for v in BibleCanon.expandRefToVerses(ref).prefix(6) {
                        if let text = store.corpus.verse(v)?.text(for: store.translation) {
                            verseTexts[v] = text
                        }
                    }
                }
                if let wlRange = draft.range(of: "[[", options: .backwards) {
                    let afterWl = String(draft[wlRange.upperBound...])
                    if !afterWl.contains("]]"),
                       let parsed = BibleCanon.parseRef(afterWl.trimmingCharacters(in: .whitespaces)) {
                        for v in BibleCanon.expandRefToVerses(parsed.canonical).prefix(6) {
                            if let text = store.corpus.verse(v)?.text(for: store.translation) {
                                verseTexts[v] = text
                            }
                        }
                    }
                }
                if let firstV = selection.verses.first, let firstVerseText {
                    verseTexts[firstV] = firstVerseText
                }
                let xrefPack = store.corpus.xrefIntelliSensePayload(
                    anchorRef: canonical,
                    translation: store.translation,
                    docSource: store.source,
                    existingVerseTexts: verseTexts
                )
                let xrefRowsSnap: [(ref: String, source: String, votes: Int?, verseHits: Int)] = xrefPack.xrefs.compactMap { row in
                    guard let ref = row["ref"] as? String, let src = row["source"] as? String else { return nil }
                    return (ref: ref, source: src, votes: row["votes"] as? Int, verseHits: (row["verseHits"] as? Int) ?? 1)
                }
                let resolvedFirstVerse = firstVerseText ?? xrefPack.firstVerseText
                let verseTextsSnap = xrefPack.verseTexts
                let isSearchPackLoaded = store.corpus.isSearchPackLoaded
                let versesSnap = isSearchPackLoaded ? store.corpus.verses : []
                let corpusRevSnap = store.corpus.revision
                let trRaw = store.translation.rawValue
                let chains = store.mergedDoc.chains.map(\.name)
                let curChapter = store.currentChapter
                let todayIso = PassageSheetView.isoDayFormatter.string(from: Date())
                let actor = store.activeHumanActor
                let sourceSnap = store.source
                let cursorUtf16 = draft.utf16.count

                let result = await Task.detached(priority: .userInitiated) {
                    var providerPayload: [String: Any] = [
                        "activeTranslation": trRaw,
                        "chains": chains,
                    ]
                    if let resolvedFirstVerse {
                        providerPayload["verseText"] = resolvedFirstVerse
                    }
                    if !verseTextsSnap.isEmpty {
                        providerPayload["verseTexts"] = verseTextsSnap
                    }
                    if !xrefRowsSnap.isEmpty {
                        providerPayload["xrefs"] = xrefRowsSnap.map { row -> [String: Any] in
                            var dict: [String: Any] = ["ref": row.ref, "source": row.source]
                            if let v = row.votes { dict["votes"] = v }
                            if row.verseHits > 1 { dict["verseHits"] = row.verseHits }
                            return dict
                        }
                    }
                    if isSearchPackLoaded {
                        InterleafFFI.ensureCorpusSynced(versesSnap, corpusRevision: corpusRevSnap)
                    }
                    return InterleafFFI.completeLeaf(
                        mode: "inline",
                        text: draft,
                        cursor: cursorUtf16,
                        manual: manual,
                        verseRef: canonical,
                        currentChapter: curChapter,
                        todayIso: todayIso,
                        activeActor: actor,
                        source: sourceSnap,
                        provider: providerPayload
                    )
                }.value
                guard !Task.isCancelled else { return }
                cachedIntelliSense = result
                cachedDraftRefs = filteredDraftRefs
            }
        }

        private func consumePendingNotePrefill() {
            guard store.xrefCompare == nil,
                  let prefill = store.pendingNotePrefill
            else { return }
            inlineDraft = prefill
            store.pendingNotePrefill = nil
            onRequestExpandDetent()
            DispatchQueue.main.async {
                composerFocused = true
            }
        }

        @ViewBuilder
        private func intelliSenseChip(_ item: LeafIntelliSenseItem, isSearch: Bool = false, palette p: ThemePalette) -> some View {
            let styleSwatch: Color? = item.styleName.flatMap { MarkStyle(rawValue: $0) }.map { p.highlightColor(for: $0) }
            Button {
                InterleafHaptics.detent()
                applyInlineIntelliSense(item)
            } label: {
                if isSearch && !item.detail.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 10, weight: .semibold))
                            Text(BibleCanon.humanRefLabel(item.label))
                                .font(InterleafFonts.ui(12, weight: .semibold))
                        }
                        .foregroundStyle(p.accentInk)
                        Text(item.detail)
                            .font(InterleafFonts.serif(13.5))
                            .foregroundStyle(p.ink)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    .frame(maxWidth: 240, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(p.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(p.border, lineWidth: 1)
                    )
                } else {
                    HStack(spacing: 5) {
                        if let styleSwatch {
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(styleSwatch)
                                .frame(width: 10, height: 10)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                        .stroke(p.border, lineWidth: 0.75)
                                )
                        } else if item.kind == "quote" {
                            Image(systemName: "text.quote")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(p.accentInk)
                        }
                        Text(item.label)
                            .font(InterleafFonts.mono(12, weight: .semibold))
                            .foregroundStyle(item.kind == "meta" || item.kind == "field" ? p.guide : p.accentInk)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        item.kind == "meta" || item.kind == "field" ? p.guideSoft : p.accentSoft,
                        in: Capsule()
                    )
                }
            }
            .buttonStyle(.plain)
        }

        private func applyInlineIntelliSense(_ item: LeafIntelliSenseItem) {
            let ns = inlineDraft as NSString
            let start = max(0, min(item.replaceStart, ns.length))
            let end = max(start, min(item.replaceEnd, ns.length))
            let updated = ns.replacingCharacters(in: NSRange(location: start, length: end - start), with: item.insertText)
            inlineDraft = updated
            showSlashPalette = false
            composerFocused = true
        }

        private func submitComposer() {
            let trimmed = inlineDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            store.submitInlineComposer(trimmed)
            inlineDraft = ""
            showSlashPalette = false
            cachedIntelliSense = LeafIntelliSenseResult(context: "none", label: "", items: [])
            cachedDraftRefs = []
        }
    }

    @ViewBuilder
    private func quickRuleCard(draft: QuickRuleDraft, info: StudyQueryEngine.QuickRuleInfo, palette p: ThemePalette) -> some View {
        let existingRule = store.mergedDoc.rules.first {
            $0.blame.actorKind == .human &&
            $0.whereExpr.trimmingCharacters(in: .whitespaces).lowercased() == info.whereExpr.lowercased()
        }

        let showSeparateGloss: Bool = {
            guard let gloss = info.glossText, !gloss.isEmpty else { return false }
            guard let def = info.definitionText, !def.isEmpty else { return false }
            return gloss.lowercased() != def.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
        }()
        let hasLexiconBody = (info.definitionText?.isEmpty == false)
            || (info.glossText?.isEmpty == false)
            || (info.derivationText?.isEmpty == false)

        VStack(alignment: .leading, spacing: 11) {
            // Headline: Strong's code + original lemma + transliteration + occurrence count + quiet xmark
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Image(systemName: "highlighter")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(p.accent)
                        Text(info.labelText)
                            .font(InterleafFonts.ui(15.5, weight: .semibold))
                            .foregroundStyle(p.ink)
                            .lineLimit(2)
                    }
                    HStack(spacing: 10) {
                        if !hasLexiconBody, let gloss = info.glossText, !gloss.isEmpty {
                            Text(gloss)
                                .font(InterleafFonts.ui(13))
                                .foregroundStyle(p.inkSoft)
                                .lineLimit(1)
                        }
                        Text("\(info.matchCount.formatted()) \(info.matchCount == 1 ? "verse" : "verses")")
                            .font(InterleafFonts.mono(11.5, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(p.inkFaint)
                    }
                }
                Spacer()
                Button {
                    InterleafHaptics.soft()
                    store.quickRule = nil
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(p.inkFaint)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss lexicon card")
            }

            // Strong's Lexicon Definition, Renderings, Origin & Tappable Root Links
            if hasLexiconBody {
                VStack(alignment: .leading, spacing: 6) {
                    if let def = info.definitionText, !def.isEmpty {
                        Text(def)
                            .font(InterleafFonts.ui(14))
                            .foregroundStyle(p.ink)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let gloss = info.glossText, !gloss.isEmpty {
                        Text(gloss)
                            .font(InterleafFonts.ui(14))
                            .foregroundStyle(p.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if showSeparateGloss, let gloss = info.glossText {
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Text("RENDERED")
                                .font(InterleafFonts.ui(10, weight: .semibold))
                                .tracking(0.5)
                                .foregroundStyle(p.inkFaint)
                            Text(gloss)
                                .font(InterleafFonts.ui(12.5))
                                .foregroundStyle(p.inkSoft)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    if let deriv = info.derivationText, !deriv.isEmpty {
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Text("ORIGIN")
                                .font(InterleafFonts.ui(10, weight: .semibold))
                                .tracking(0.5)
                                .foregroundStyle(p.inkFaint)
                            Text(deriv)
                                .font(InterleafFonts.ui(12.5))
                                .foregroundStyle(p.inkSoft)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    if !info.rootLinks.isEmpty {
                        FlowLayout(spacing: 6) {
                            ForEach(info.rootLinks) { root in
                                Button {
                                    InterleafHaptics.select()
                                    withAnimation(InterleafMotion.snap) {
                                        store.quickRule = QuickRuleDraft(
                                            mode: .strongs,
                                            strongsCode: root.code,
                                            phrase: nil,
                                            scope: draft.scope
                                        )
                                    }
                                } label: {
                                    HStack(spacing: 5) {
                                        Text(root.code)
                                            .font(InterleafFonts.mono(11, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                        Text(root.lemma)
                                            .font(.system(size: 12))
                                            .foregroundStyle(p.ink)
                                        Text(root.gloss)
                                            .font(InterleafFonts.ui(11.5))
                                            .foregroundStyle(p.inkSoft)
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Inspect root \(root.code) \(root.translit)")
                            }
                        }
                        .padding(.top, 2)
                    }
                }

                Rectangle()
                    .fill(p.border.opacity(0.6))
                    .frame(height: 0.5)
            }

            // Liquid Glass segmented scope control
            let scopeOptions: [(QuickRuleScope, () -> Text)] = {
                var list: [(QuickRuleScope, () -> Text)] = [(.all, { Text("All") })]
                if let bk = info.bookLabel {
                    list.append((.book, { Text(bk) }))
                }
                if let ch = info.chapterLabel {
                    list.append((.chapter, { Text(ch) }))
                }
                return list
            }()
            LiquidGlassSegmentedControl(
                selection: Binding(
                    get: { draft.scope },
                    set: { store.quickRule?.scope = $0 }
                ),
                palette: p,
                height: 34,
                options: scopeOptions
            )

            // Swatches + icon-only search/delete
            HStack(spacing: 10) {
                ForEach(MarkStyle.quickSwatches, id: \.self) { st in
                    let isCur = existingRule?.style == st
                    Button {
                        store.applyQuickRule(style: st)
                    } label: {
                        ZStack {
                            Circle()
                                .fill(p.swatchFill(for: st))
                                .frame(width: 26, height: 26)
                                .overlay(
                                    Circle()
                                        .stroke(isCur ? p.accent : p.cardBorder, lineWidth: isCur ? 2 : 1)
                                )
                            if st == .underline {
                                Image(systemName: "underline")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                            } else if isCur {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(p.ink)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Highlight matches \(st.rawValue)")
                }

                Spacer()

                if let existingRule {
                    Button {
                        store.deleteLines(startLine: existingRule.line, endLine: existingRule.endLine, sourceFile: existingRule.sourceFile)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 14))
                            .foregroundStyle(p.accent)
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Delete rule")
                }

                Button {
                    InterleafHaptics.medium()
                    store.omniInput = "verses where \(info.whereExpr)"
                    store.clearSelection()
                    store.openPanel = .omnibox
                } label: {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(p.inkSoft)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Inspect matching verses")
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(p.cardBg)
                .shadow(color: p.cardShadow, radius: 6, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    private func matchingRuleDef(for rm: MarkArtifact) -> RuleDef? {
        if let exact = store.mergedDoc.rules.first(where: { r in
            r.line == rm.line && r.sourceFile == rm.sourceFile && r.name == rm.ruleName
        }) {
            return exact
        }
        return store.mergedDoc.rules.first(where: { r in r.name == rm.ruleName })
    }

    @ViewBuilder
    private func ruleRow(_ rm: MarkArtifact, palette p: ThemePalette) -> some View {
        let canMutate = store.isEditableSourceFile(rm.sourceFile)
        let ruleDef = matchingRuleDef(for: rm)
        let sendTargets: [ReaderStore.SendTargetSpace] = (!canMutate && ruleDef != nil)
            ? store.sendTargets(excludingSourceFile: rm.sourceFile)
            : []
        HStack(spacing: 10) {
            Circle()
                .fill(p.swatchFill(for: rm.style))
                .frame(width: 10, height: 10)
            Text(rm.ruleName ?? "")
                .font(InterleafFonts.ui(14, weight: .medium))
                .foregroundStyle(p.ink)
            Spacer()
            if !sendTargets.isEmpty, let ruleDef {
                let rKey = "rule:\(rm.sourceFile ?? ""):\(ruleDef.line):\(ruleDef.name)"
                sendToLeafControl(
                    artifactKey: rKey,
                    targets: sendTargets,
                    compact: true,
                    palette: p,
                    onSend: { targetId in
                        store.sendRule(ruleDef, originFile: rm.sourceFile, toTargetId: targetId)
                        sentArtifactKeys.insert("\(rKey):\(targetId)")
                    }
                )
            }
            BlamePillView(
                blame: rm.blame,
                line: rm.line,
                endLine: rm.endLine,
                sourceFile: rm.sourceFile,
                canMutate: canMutate,
                palette: p,
                onVerify: { store.verifyLine(rm.line, sourceFile: rm.sourceFile) },
                onDelete: { store.deleteLines(startLine: rm.line, endLine: rm.endLine, sourceFile: rm.sourceFile) }
            )
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    @ViewBuilder
    private func sendToLeafControl(
        artifactKey: String,
        targets: [ReaderStore.SendTargetSpace],
        compact: Bool,
        palette p: ThemePalette,
        onSend: @escaping (String) -> Void
    ) -> some View {
        if targets.count == 1, let only = targets.first {
            let isSent = sentArtifactKeys.contains("\(artifactKey):\(only.id)")
            Button {
                onSend(only.id)
            } label: {
                Image(systemName: isSent ? "checkmark" : "paperplane")
                    .font(.system(size: 12, weight: isSent ? .bold : .medium))
                    .foregroundStyle(isSent ? p.ok : p.accentInk)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(isSent ? "Sent to \(only.name)" : "Send to \(only.name)")
            .accessibilityLabel(isSent ? "Sent to \(only.name)" : "Send to \(only.name)")
        } else if targets.count > 1 {
            let anySent = targets.contains { sentArtifactKeys.contains("\(artifactKey):\($0.id)") }
            Menu {
                ForEach(targets) { target in
                    let isSent = sentArtifactKeys.contains("\(artifactKey):\(target.id)")
                    Button {
                        onSend(target.id)
                    } label: {
                        Label(
                            isSent ? "Sent to \(target.name)" : "Send to \(target.name)",
                            systemImage: isSent ? "checkmark" : "paperplane"
                        )
                    }
                }
            } label: {
                Image(systemName: anySent ? "checkmark" : "paperplane")
                    .font(.system(size: 12, weight: anySent ? .bold : .medium))
                    .foregroundStyle(anySent ? p.ok : p.accentInk)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .help("Send to another .leaf file")
            .accessibilityLabel("Send to another .leaf file")
        }
    }

    @ViewBuilder
    private func noteCard(_ note: NoteArtifact, existingLinked: Set<String>, palette p: ThemePalette) -> some View {
        let canEdit = store.isEditableSourceFile(note.sourceFile)
        let isEditing = editingNote?.id == note.id
        let showVerseBadge = !selection.isChapterOrBook && (selection.verses.count > 1 || note.ref != selection.canonical)
        let verseBadge = showVerseBadge ? BibleCanon.noteVerseBadgeLabel(note.ref, v11n: store.v11n) : nil
        let suggested = BibleCanon.extractProseRefs(note.text)
            .filter { !existingLinked.contains($0) && $0 != note.ref && $0 != selection.canonical }

        VStack(alignment: .leading, spacing: 10) {
            if let verseBadge {
                if isEditing {
                    Text(verseBadge)
                        .font(InterleafFonts.mono(11, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(p.accentInk)
                } else {
                    Button {
                        InterleafHaptics.tap()
                        let expanded = BibleCanon.expandRefToVerses(note.ref)
                        if let first = expanded.first, let last = expanded.last {
                            store.openVerseSelection(anchor: first, focus: last)
                        } else {
                            store.openVerseSelection(anchor: note.ref)
                        }
                    } label: {
                        Text(verseBadge)
                            .font(InterleafFonts.mono(11, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(p.accentInk)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(p.accentSoft.opacity(0.7), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Focus \(BibleCanon.humanRefLabel(note.ref))")
                }
            }

            if isEditing {
                TextEditor(text: $editingNoteDraft)
                    .font(InterleafFonts.serif(15.5))
                    .foregroundStyle(p.ink)
                    .tint(p.accent)
                    .focused($noteEditorFocused)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 82)
                    .padding(8)
                    .background(p.sheetBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                HStack(spacing: 10) {
                    Spacer()
                    Button {
                        InterleafHaptics.soft()
                        editingNote = nil
                        noteEditorFocused = false
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cancel")

                    Button {
                        store.updateNote(startLine: note.line, endLine: note.endLine, text: editingNoteDraft, sourceFile: note.sourceFile)
                        editingNote = nil
                        noteEditorFocused = false
                    } label: {
                        Image(systemName: "checkmark")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(p.bg)
                            .frame(width: 34, height: 34)
                            .background(p.accent, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.lift)
                    .keyboardShortcut(.return, modifiers: .command)
                    .help("Save changes (⌘↩)")
                    .accessibilityLabel("Save note")
                }
            } else {
                // Rich editorial serif lines
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(note.text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, rawLine in
                        let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
                        if !trimmed.isEmpty {
                            if let bullet = LeafHighlighter.parseNoteBulletLine(rawLine) {
                                HStack(alignment: .firstTextBaseline, spacing: 7) {
                                    Text(bullet.marker)
                                        .font(InterleafFonts.ui(12, weight: .semibold))
                                        .foregroundStyle(p.inkFaint)
                                    Text(LeafHighlighter.attributedNoteLine(bullet.body, palette: p, fontStyle: .serif, fontSize: 15.5))
                                        .font(InterleafFonts.serif(15.5))
                                        .foregroundStyle(p.ink)
                                        .tint(p.accentInk)
                                        .lineSpacing(4)
                                }
                                .padding(.leading, CGFloat(bullet.level - 1) * 14)
                            } else {
                                Text(LeafHighlighter.attributedNoteLine(trimmed, palette: p, fontStyle: .serif, fontSize: 15.5))
                                    .font(InterleafFonts.serif(15.5))
                                    .foregroundStyle(p.ink)
                                    .tint(p.accentInk)
                                    .lineSpacing(4)
                            }
                        }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    if canEdit {
                        InterleafHaptics.tap()
                        editingNote = note
                        editingNoteDraft = note.text
                        detent = .large
                        DispatchQueue.main.async {
                            noteEditorFocused = true
                        }
                    }
                }

                if !note.inlineRefs.isEmpty || !suggested.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 4) {
                            Image(systemName: "book.pages")
                                .font(.system(size: 10, weight: .semibold))
                            Text("MENTIONED")
                                .font(InterleafFonts.mono(9.5, weight: .semibold))
                                .tracking(0.5)
                        }
                        .foregroundStyle(p.inkFaint)

                        FlowLayout(spacing: 6) {
                            ForEach(note.inlineRefs, id: \.self) { ref in
                                Button {
                                    InterleafHaptics.tap()
                                    store.xrefCompare = XrefCompareTarget(anchorRef: note.ref, targetRef: ref)
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(BibleCanon.humanRefLabel(ref))
                                            .font(InterleafFonts.mono(11.5, weight: .semibold))
                                        Image(systemName: "arrow.up.right")
                                            .font(.system(size: 9.5, weight: .bold))
                                    }
                                    .foregroundStyle(p.accentInk)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(p.accentSoft, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Compare \(BibleCanon.humanRefLabel(ref))")
                            }
                            ForEach(suggested.prefix(3), id: \.self) { ref in
                                Button {
                                    InterleafHaptics.tap()
                                    store.xrefCompare = XrefCompareTarget(anchorRef: note.ref, targetRef: ref)
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "link.badge.plus")
                                            .font(.system(size: 10))
                                        Text(BibleCanon.humanRefLabel(ref))
                                            .font(InterleafFonts.mono(11, weight: .medium))
                                    }
                                    .foregroundStyle(p.inkSoft)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(p.sheetBg, in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                // Quiet metadata footer with expandable tag icon
                let tagsOpen = expandedTagNoteIds.contains(note.id)
                HStack(spacing: 8) {
                    if !note.tags.isEmpty {
                        Button {
                            InterleafHaptics.select()
                            withAnimation(InterleafMotion.snap) {
                                if tagsOpen {
                                    expandedTagNoteIds.remove(note.id)
                                } else {
                                    expandedTagNoteIds.insert(note.id)
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: tagsOpen ? "tag.fill" : "tag")
                                    .font(.system(size: 12, weight: .medium))
                                if note.tags.count > 1 {
                                    Text("\(note.tags.count)")
                                        .font(InterleafFonts.mono(10.5, weight: .semibold))
                                        .monospacedDigit()
                                }
                            }
                            .foregroundStyle(tagsOpen ? p.accentInk : p.inkFaint)
                            .frame(height: 24)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(tagsOpen ? "Hide tags" : "Show \(note.tags.count) tags")
                    }
                    Spacer()
                    Button {
                        InterleafHaptics.tap()
                        let noteId = note.id
                        let noteChap: String = {
                            if let p = BibleCanon.parseRef(note.ref), let ch = p.chapter {
                                return "\(p.book).\(ch)"
                            }
                            return store.currentChapter
                        }()
                        store.openEngraver(chapter: noteChap, noteId: noteId)
                    } label: {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 12))
                            .foregroundStyle(p.inkFaint)
                            .frame(width: 24, height: 24)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Engrave note")
                    if canEdit {
                        Button {
                            InterleafHaptics.tap()
                            editingNote = note
                            editingNoteDraft = note.text
                            detent = .large
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                                noteEditorFocused = true
                            }
                        } label: {
                            Image(systemName: "pencil")
                                .font(.system(size: 12))
                                .foregroundStyle(p.inkFaint)
                                .frame(width: 24, height: 24)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Edit note")
                    }
                    sendToLeafControl(
                        artifactKey: "note:\(note.id)",
                        targets: store.sendTargets(excludingSourceFile: note.sourceFile),
                        compact: false,
                        palette: p,
                        onSend: { targetId in
                            store.sendNote(note, toTargetId: targetId)
                            sentArtifactKeys.insert("note:\(note.id):\(targetId)")
                        }
                    )
                    BlamePillView(
                        blame: note.blame,
                        line: note.line,
                        endLine: note.endLine,
                        sourceFile: note.sourceFile,
                        canMutate: canEdit,
                        hideOwnHumanActors: [store.activeHumanActor, store.mergedDoc.header.by].compactMap { $0 },
                        palette: p,
                        onVerify: { store.verifyLine(note.line, sourceFile: note.sourceFile) },
                        onDelete: canEdit ? { store.deleteLines(startLine: note.line, endLine: note.endLine, sourceFile: note.sourceFile) } : nil
                    )
                }

                if tagsOpen && !note.tags.isEmpty {
                    FlowLayout(spacing: 6) {
                        ForEach(note.tags, id: \.self) { tag in
                            Button {
                                InterleafHaptics.soft()
                                store.omniInput = "artifacts where tag = \(tag)"
                                store.clearSelection()
                                store.openPanel = .omnibox
                            } label: {
                                Text(tag)
                                    .font(InterleafFonts.mono(11, weight: .medium))
                                    .foregroundStyle(p.accentInk)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3.5)
                                    .background(p.accentSoft, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(note.blame.isUnverifiedAi ? p.aiSoft.opacity(0.4) : p.cardBg)
                .shadow(color: p.cardShadow, radius: 6, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(note.blame.isUnverifiedAi ? p.ai.opacity(0.35) : p.cardBorder, lineWidth: 1)
        )
    }

    // MARK: - Helpers

    struct PassageTagItem: Hashable, Identifiable {
        let tag: String
        let isAuto: Bool
        var id: String { tag.lowercased() }
    }

    static func collectPassageTags(marks: [MarkArtifact], rules: [MarkArtifact], reads: [ReadArtifact] = []) -> [PassageTagItem] {
        var order: [String] = []
        var byKey: [String: (tag: String, hasExplicit: Bool)] = [:]

        func upsert(_ rawTag: String, explicit: Bool) {
            let key = rawTag.lowercased()
            if var existing = byKey[key] {
                if explicit { existing.hasExplicit = true }
                byKey[key] = existing
            } else {
                order.append(key)
                byKey[key] = (rawTag, explicit)
            }
        }

        for m in marks {
            let computed = Set((m.computedTags ?? []).map { $0.lowercased() })
            for t in m.tags {
                upsert(t, explicit: !computed.contains(t.lowercased()))
            }
        }
        for r in reads {
            let computed = Set((r.computedTags ?? []).map { $0.lowercased() })
            for t in r.tags {
                upsert(t, explicit: !computed.contains(t.lowercased()))
            }
        }
        for rm in rules {
            for t in rm.tags {
                upsert(t, explicit: false)
            }
        }

        var explicitItems: [PassageTagItem] = []
        var autoItems: [PassageTagItem] = []
        for key in order {
            guard let item = byKey[key] else { continue }
            let entry = PassageTagItem(tag: item.tag, isAuto: !item.hasExplicit)
            if entry.isAuto {
                autoItems.append(entry)
            } else {
                explicitItems.append(entry)
            }
        }
        return explicitItems + autoItems
    }

    private static let strongsLeadingConjunctions = [
        "when ", "then ", "and ", "but ", "for ", "so ", "now ", "yet ", "that ", "also ", "even "
    ]
    private static let strongsBarePronouns: Set<String> = [
        "he", "him", "his", "she", "her", "hers", "it", "its",
        "they", "them", "their", "theirs", "who", "whom", "whose",
        "which", "that", "this", "these", "those", "one", "ones",
        "i", "me", "my", "we", "us", "our", "you", "your"
    ]

    static func isStrongsPlaceholder(_ raw: String) -> Bool {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count >= 2 else { return t.isEmpty }
        return t.allSatisfy { $0 == "v" || $0 == "V" }
    }

    static func cleanStrongsAnchorPhrase(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isStrongsPlaceholder(trimmed) else { return "" }
        let low = trimmed.lowercased()
        for prefix in strongsLeadingConjunctions where low.hasPrefix(prefix) {
            let rest = String(trimmed.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
            if rest.count >= 2 { return rest }
        }
        return trimmed
    }

    static func formatDistinctStrongsPhrases(_ phrases: [String]) -> String {
        var deduped: [String] = []
        var seen: Set<String> = []
        for p in phrases {
            let low = p.lowercased()
            if seen.insert(low).inserted { deduped.append(p) }
        }
        let nonPronouns = deduped.filter { !strongsBarePronouns.contains($0.lowercased()) }
        let chosen = nonPronouns.isEmpty ? deduped : nonPronouns
        guard let first = chosen.first else { return "" }
        if chosen.count >= 2 {
            let joined = "\(first) / \(chosen[1])"
            if joined.count <= 26 { return joined }
        }
        return first.count > 26 ? "\(first.prefix(25))…" : first
    }

    private func strongsAnchorWord(for code: String) -> String? {
        Self.resolveStrongsAnchorWord(
            code: code,
            verseRefs: selection.verses,
            translation: store.translation,
            corpus: store.corpus
        )
    }

    static func resolveStrongsAnchorWord(
        code: String,
        verseRefs: [String],
        translation: BibleTranslation,
        corpus: BibleCorpus
    ) -> String? {
        var matchedInText: [String] = []
        var anyAligned: [String] = []
        for vr in verseRefs {
            let lowerVerse = (corpus.verse(vr)?.text(for: translation) ?? "").lowercased()
            for pair in corpus.strongsWords(for: vr) where pair.code == code {
                let cleaned = cleanStrongsAnchorPhrase(pair.word)
                guard !cleaned.isEmpty else { continue }
                anyAligned.append(cleaned)
                if lowerVerse.contains(cleaned.lowercased()) {
                    matchedInText.append(cleaned)
                }
            }
        }
        if !matchedInText.isEmpty {
            return formatDistinctStrongsPhrases(matchedInText)
        }

        let entry = corpus.strongs(code)
        if let gloss = entry?.gloss, !gloss.isEmpty {
            let combinedLower = verseRefs
                .compactMap { corpus.verse($0)?.text(for: translation) }
                .joined(separator: " ")
                .lowercased()
            for part in gloss.split(whereSeparator: { $0 == "," || $0 == ";" }) {
                let g = part.trimmingCharacters(in: .whitespaces)
                guard g.count >= 2 else { continue }
                let escaped = NSRegularExpression.escapedPattern(for: g)
                if combinedLower.range(of: "\\b\(escaped)\\b", options: [.regularExpression, .caseInsensitive]) != nil {
                    return g.count > 26 ? "\(g.prefix(25))…" : g
                }
            }
        }

        if !anyAligned.isEmpty {
            return formatDistinctStrongsPhrases(anyAligned)
        }

        if let gloss = entry?.gloss {
            let first = gloss.split(whereSeparator: { $0 == "," || $0 == ";" })
                .first?
                .trimmingCharacters(in: .whitespaces) ?? ""
            if !first.isEmpty {
                return first.count > 26 ? "\(first.prefix(25))…" : first
            }
        }
        return nil
    }

    private struct PassageDetails {
        var existingHumanMark: MarkArtifact?
        var marks: [MarkArtifact] = []
        var notes: [NoteArtifact] = []
        var reads: [ReadArtifact] = []
        var xrefs: [XrefArtifact] = []
        var incomingXrefs: [XrefArtifact] = []
        var rules: [MarkArtifact] = []
        var passageTags: [PassageTagItem] = []
        var chains: [ChainHop] = []
        var strongs: [String] = []
        var existingLinkedRefs: Set<String> = []
    }

    private func collectDetails() -> PassageDetails {
        var d = PassageDetails()
        for a in store.mergedDoc.artifacts {
            if case .mark(let m) = a,
               m.style != .none,
               m.ref == selection.canonical,
               m.quote == nil,
               m.ruleName == nil,
               m.blame.actorKind == .human {
                d.existingHumanMark = m
                break
            }
        }

        var seenMarks: Set<String> = []
        var seenNotes: Set<String> = []
        var seenReads: Set<String> = []
        var seenXrefs: Set<String> = []
        var seenInXrefs: Set<String> = []
        var seenRules: Set<String> = []
        var seenChains: Set<String> = []
        var seenStrongs: Set<String> = []

        if selection.isChapterOrBook {
            for a in store.mergedDoc.artifacts {
                switch a {
                case .mark(let m) where m.ruleName == nil && m.ref == selection.canonical:
                    if seenMarks.insert(m.id).inserted { d.marks.append(m) }
                case .note(let n) where n.ref == selection.canonical:
                    if seenNotes.insert(n.id).inserted { d.notes.append(n) }
                case .read(let r) where r.ref == selection.canonical:
                    if seenReads.insert(r.id).inserted { d.reads.append(r) }
                case .xref(let x):
                    if x.from == selection.canonical || (x.bidirectional && x.to == selection.canonical) {
                        if seenXrefs.insert(x.id).inserted { d.xrefs.append(x) }
                    } else if !x.bidirectional && x.to == selection.canonical {
                        if seenInXrefs.insert(x.id).inserted { d.incomingXrefs.append(x) }
                    }
                default: break
                }
            }
            for x in store.inlineBacklinks where x.to == selection.canonical {
                if seenInXrefs.insert(x.id).inserted { d.incomingXrefs.append(x) }
            }
        }

        for vr in selection.verses {
            for n in store.notesByVerse[vr] ?? [] where seenNotes.insert(n.id).inserted {
                d.notes.append(n)
            }
            for r in store.readsByVerse[vr] ?? [] where seenReads.insert(r.id).inserted {
                d.reads.append(r)
            }
            for x in store.xrefsByVerse[vr] ?? [] where seenXrefs.insert(x.id).inserted {
                d.xrefs.append(x)
            }
            for x in store.incomingXrefsByVerse[vr] ?? [] where !seenXrefs.contains(x.id) && seenInXrefs.insert(x.id).inserted {
                d.incomingXrefs.append(x)
            }
            for m in store.marksByVerse[vr] ?? [] {
                if m.ruleName != nil {
                    let rk = "\(m.line):\(m.ruleName ?? "")"
                    if seenRules.insert(rk).inserted { d.rules.append(m) }
                } else if seenMarks.insert(m.id).inserted {
                    d.marks.append(m)
                }
            }
            if !(store.chainsByVerse[vr] ?? []).isEmpty {
                for ch in LeafMutations.chainsContainingVerse(doc: store.mergedDoc, verseRef: vr) where seenChains.insert(ch.name).inserted {
                    d.chains.append(ch)
                }
            }
            for code in store.corpus.verse(vr)?.strongs ?? [] where seenStrongs.insert(code).inserted {
                d.strongs.append(code)
            }
        }

        d.passageTags = Self.collectPassageTags(marks: d.marks, rules: d.rules, reads: d.reads)
        for x in d.xrefs { d.existingLinkedRefs.insert(x.from); d.existingLinkedRefs.insert(x.to) }
        for x in d.incomingXrefs { d.existingLinkedRefs.insert(x.from); d.existingLinkedRefs.insert(x.to) }
        for n in d.notes { for r in n.inlineRefs { d.existingLinkedRefs.insert(r) } }
        return d
    }

    struct LinkedPairNote: Identifiable {
        enum Direction: Equatable {
            case anchor
            case target
        }

        let note: NoteArtifact
        let direction: Direction
        var id: String { note.id }
    }

    static func refsOverlap(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        if BibleCanon.refInScope(a, scope: b) || BibleCanon.refInScope(b, scope: a) { return true }
        let va = BibleCanon.expandRefToVerses(a)
        if va.isEmpty { return false }
        let vb = BibleCanon.expandRefToVerses(b)
        if vb.isEmpty { return false }
        let setA = Set(va)
        return vb.contains(where: { setA.contains($0) })
    }

    static func xrefLinkNotePrefill(targetRef: String) -> String {
        "[[\(targetRef)]] "
    }

    static func summarizeNoteSnippet(_ text: String) -> String {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var first = ""
        for raw in lines {
            var line = raw.trimmingCharacters(in: .whitespaces)
            while line.hasPrefix("-") {
                let after = line.drop(while: { $0 == "-" })
                if after.first == " " {
                    line = String(after).trimmingCharacters(in: .whitespaces)
                }
                break
            }
            if !line.isEmpty {
                first = line
                break
            }
        }
        guard !first.isEmpty else { return "" }
        guard let regex = try? NSRegularExpression(
            pattern: #"\[\[([A-Z0-9]{3}(?:\.\d+(?:\.\d+(?:-\d+)?)?)?)\]\]"#
        ) else {
            return first
        }
        let ns = first as NSString
        let matches = regex.matches(in: first, range: NSRange(location: 0, length: ns.length))
        var result = first
        for m in matches.reversed() {
            let refStr = ns.substring(with: m.range(at: 1))
            let label = BibleCanon.humanRefLabel(refStr)
            if let range = Range(m.range, in: result) {
                result.replaceSubrange(range, with: label)
            }
        }
        return result.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    static func collectLinkedNotesForPair(
        artifacts: [Artifact],
        anchorRef: String,
        targetRef: String
    ) -> [LinkedPairNote] {
        var out: [LinkedPairNote] = []
        var seen: Set<String> = []
        for a in artifacts {
            guard case .note(let n) = a, !n.inlineRefs.isEmpty else { continue }
            if refsOverlap(n.ref, anchorRef), n.inlineRefs.contains(where: { refsOverlap($0, targetRef) }) {
                if seen.insert(n.id).inserted {
                    out.append(LinkedPairNote(note: n, direction: .anchor))
                }
                continue
            }
            if refsOverlap(n.ref, targetRef), n.inlineRefs.contains(where: { refsOverlap($0, anchorRef) }) {
                if seen.insert(n.id).inserted {
                    out.append(LinkedPairNote(note: n, direction: .target))
                }
            }
        }
        return out
    }

    enum XrefDirection: String, CaseIterable, Equatable {
        case `in` = "in"
        case out = "out"
        case bidir = "bidir"

        var symbolName: String {
            switch self {
            case .in: "arrow.left"
            case .out: "arrow.right"
            case .bidir: "arrow.left.arrow.right"
            }
        }

        var accessibilityLabel: String {
            switch self {
            case .in: "Incoming link"
            case .out: "Outgoing link"
            case .bidir: "Bidirectional link"
            }
        }
    }

    static func compareLinkState(
        artifacts: [Artifact],
        anchorRef: String,
        targetRef: String
    ) -> (hasOut: Bool, hasIn: Bool, hasBidir: Bool, currentDir: XrefDirection?, rel: String?, existingAnchor: String?, existingTarget: String?) {
        var hasOut = false
        var hasIn = false
        var rel: String? = nil
        var existingAnchor: String? = nil
        var existingTarget: String? = nil
        for a in artifacts {
            guard case .xref(let x) = a else { continue }
            let fwd = refsOverlap(x.from, anchorRef) && refsOverlap(x.to, targetRef)
            let rev = refsOverlap(x.from, targetRef) && refsOverlap(x.to, anchorRef)
            if fwd {
                hasOut = true
                if x.bidirectional { hasIn = true }
                if existingAnchor == nil {
                    existingAnchor = x.from
                    existingTarget = x.to
                }
                if rel == nil && x.rel != "see" { rel = x.rel }
            }
            if rev {
                hasIn = true
                if x.bidirectional { hasOut = true }
                if existingAnchor == nil {
                    existingAnchor = x.to
                    existingTarget = x.from
                }
                if rel == nil && x.rel != "see" { rel = x.rel }
            }
        }
        let currentDir: XrefDirection? =
            (hasOut && hasIn) ? .bidir : (hasOut ? .out : (hasIn ? .in : nil))
        return (hasOut, hasIn, hasOut && hasIn, currentDir, rel, existingAnchor, existingTarget)
    }
}

/// Strict Human–AI Blame Pill (DESIGN.md §1):
/// - Humans render simply by name (`dylan`, `pastor-mark`)
/// - Unverified AI renders prominent violet `ai:<model>` + `proposed` + 1-tap checkmark Verify icon
/// - Verified AI renders green `ai:<model>` + checkmark + `<human>` preserving original AI attribution forever
struct BlamePillView: View {
    let blame: Blame
    let line: Int
    let endLine: Int
    let sourceFile: String?
    var canMutate: Bool? = nil
    var hideOwnHumanActors: [String] = []
    let palette: ThemePalette
    let onVerify: () -> Void
    let onDelete: (() -> Void)?

    var body: some View {
        let isFromExternalSpace = sourceFile != nil && sourceFile != "study.leaf" && sourceFile != "primary.leaf"
        let effectiveCanMutate = canMutate ?? !isFromExternalSpace
        let blameByWire = LeafMutations.formatActor(blame.by)
        let isOwnHuman = !isFromExternalSpace
            && !blame.isUnverifiedAi
            && !blame.isVerifiedAi
            && blame.actorKind == .human
            && hideOwnHumanActors.contains(where: { LeafMutations.formatActor($0).caseInsensitiveCompare(blameByWire) == .orderedSame })
        HStack(spacing: 6) {
            if isFromExternalSpace, let sourceFile {
                Text(sourceFile)
                    .font(InterleafFonts.mono(10))
                    .foregroundStyle(palette.inkFaint)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(palette.subtle, in: Capsule())
            }
            if blame.isUnverifiedAi {
                HStack(spacing: 5) {
                    Text(BibleCanon.formatActorDisplay(blame.by, compactAi: true))
                        .font(InterleafFonts.mono(10.5, weight: .semibold))
                    Text("proposed")
                        .font(InterleafFonts.mono(10.5, weight: .medium))
                        .opacity(0.85)
                }
                .foregroundStyle(palette.ai)
                .padding(.horizontal, 6)
                .padding(.vertical, 2.5)
                .background(palette.aiSoft, in: Capsule())

                if effectiveCanMutate {
                    Button {
                        onVerify()
                    } label: {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 16))
                            .foregroundStyle(palette.ok)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Verify AI suggestion")
                }
            } else if blame.isVerifiedAi {
                HStack(spacing: 4) {
                    Text(BibleCanon.formatActorDisplay(blame.by, compactAi: true))
                    Image(systemName: "checkmark")
                        .font(.system(size: 8.5, weight: .bold))
                    Text(BibleCanon.formatActorDisplay(blame.verifiedBy))
                }
                .font(InterleafFonts.mono(10.5, weight: .medium))
                .foregroundStyle(palette.ok)
                .padding(.horizontal, 6)
                .padding(.vertical, 2.5)
                .background(palette.okSoft, in: Capsule())
            } else if !isOwnHuman {
                Text(BibleCanon.formatActorDisplay(blame.by))
                    .font(blame.actorKind == .human ? InterleafFonts.ui(11, weight: .medium) : InterleafFonts.mono(10.5, weight: .medium))
                    .foregroundStyle(palette.inkFaint)
            }

            if effectiveCanMutate, let onDelete {
                Button {
                    onDelete()
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 12))
                        .foregroundStyle(palette.inkFaint)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Delete")
            }
        }
    }
}

/// Lightweight live syntax-highlighted Matte Sumi Ink `UITextView` for frozen inline `.leaf` edits.
private struct InlineLeafCodeEditor: UIViewRepresentable {
    @Binding var text: String

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = UITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = UIColor(hex: 0x0D0C12)
        tv.tintColor = UIColor(hex: 0xF07867)
        tv.keyboardAppearance = .dark
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.smartInsertDeleteType = .no
        tv.spellCheckingType = .no
        tv.alwaysBounceVertical = true
        tv.keyboardDismissMode = .interactive
        tv.textContainerInset = UIEdgeInsets(top: 16, left: 14, bottom: 28, right: 14)
        tv.text = text
        LeafHighlighter.applyHighlightingInPlace(
            to: tv.textStorage,
            range: nil,
            palette: .ink,
            fontSize: 13.5,
            lineSpacing: 5
        )
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self
        guard tv.markedTextRange == nil, tv.text != text else { return }
        let prevRange = tv.selectedRange
        context.coordinator.isProgrammatic = true
        tv.text = text
        LeafHighlighter.applyHighlightingInPlace(
            to: tv.textStorage,
            range: nil,
            palette: .ink,
            fontSize: 13.5,
            lineSpacing: 5
        )
        let maxLen = (tv.text as NSString).length
        tv.selectedRange = NSRange(location: min(prevRange.location, maxLen), length: 0)
        context.coordinator.isProgrammatic = false
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: InlineLeafCodeEditor
        var isProgrammatic = false

        init(_ parent: InlineLeafCodeEditor) {
            self.parent = parent
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isProgrammatic else { return }
            let next = textView.text ?? ""
            if textView.markedTextRange == nil {
                let sel = textView.selectedRange
                LeafHighlighter.applyHighlightingInPlace(
                    to: textView.textStorage,
                    range: nil,
                    palette: .ink,
                    fontSize: 13.5,
                    lineSpacing: 5
                )
                textView.selectedRange = sel
            }
            if parent.text != next {
                parent.text = next
            }
        }
    }
}

/// Simple wrapping FlowLayout for Strong's & topic chips.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowH: CGFloat = 0
        for sub in subviews {
            let sz = sub.sizeThatFits(.unspecified)
            if x + sz.width > maxW && x > 0 {
                x = 0
                y += rowH + spacing
                rowH = 0
            }
            x += sz.width + spacing
            rowH = max(rowH, sz.height)
        }
        return CGSize(width: maxW.isFinite ? maxW : x, height: y + rowH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowH: CGFloat = 0
        for sub in subviews {
            let sz = sub.sizeThatFits(.unspecified)
            if x + sz.width > bounds.maxX && x > bounds.minX {
                x = bounds.minX
                y += rowH + spacing
                rowH = 0
            }
            sub.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(sz))
            x += sz.width + spacing
            rowH = max(rowH, sz.height)
        }
    }
}
