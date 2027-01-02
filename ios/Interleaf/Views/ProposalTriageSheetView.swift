import SwiftUI

/// Native iOS Proposal Triage Sheet — quiet, icon-first review desk for unverified
/// AI-proposed `.leaf` artifacts. Supports both one-tap thumb icons and horizontal
/// swipe gestures (right to Verify, left to Dismiss) with bounded session Undo.
struct ProposalTriageSheetView: View {
    @Bindable var store: ReaderStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var dragOffset: CGFloat = 0
    @State private var didTriggerSwipeThresholdHaptic: Bool = false

    private let swipeCommitThreshold: CGFloat = 92

    var body: some View {
        let p = store.palette
        let queue = store.orderedTriageQueue
        let current = queue.first
        let remaining = queue.count
        let doneCount = store.triageVerifiedCount + store.triageDismissedCount
        let sessionTotal = doneCount + remaining
        let progress = sessionTotal > 0 ? CGFloat(doneCount) / CGFloat(sessionTotal) : 1.0
        let verifierName = BibleCanon.formatActorDisplay(store.activeHumanActor)

        VStack(spacing: 0) {
            // Single quiet header row: provenance + index on left, icon controls on right
            headerBar(
                item: current,
                palette: p,
                remaining: remaining,
                doneCount: doneCount,
                sessionTotal: sessionTotal
            )

            // Flush 3pt architectural progress crease (zero gold dots)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(p.border)
                    Rectangle()
                        .fill(p.ok)
                        .frame(width: max(0, geo.size.width * progress))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: progress)
                }
            }
            .frame(height: 3)

            if let item = current {
                VStack(spacing: 0) {
                    // Full-bleed Matte Sumi Ink raw `.leaf` strip above calm paper reading (DESIGN.md §1–2)
                    rawLeafPane(startLine: item.line, endLine: item.endLine)

                    // Unboxed Scripture & Proposal directly on Fold White / Ink paper
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            if let ref = item.ref {
                                scriptureContextBlock(
                                    ref: ref,
                                    quote: markQuote(for: item),
                                    style: markStyle(for: item),
                                    palette: p
                                )

                                Rectangle()
                                    .fill(p.border)
                                    .frame(height: 0.75)
                            }

                            artifactBody(item: item, palette: p)
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 18)
                        .padding(.bottom, 24)
                    }
                    .scrollIndicators(.hidden)
                }
                .background(p.bg)
                .offset(x: dragOffset)
                .overlay(alignment: .top) {
                    swipeHintOverlay(palette: p)
                }
                .gesture(
                    DragGesture(minimumDistance: 20, coordinateSpace: .local)
                        .onChanged { value in
                            guard abs(value.translation.width) > abs(value.translation.height) * 1.15 else {
                                return
                            }
                            dragOffset = value.translation.width
                            let crossed = abs(dragOffset) >= swipeCommitThreshold
                            if crossed && !didTriggerSwipeThresholdHaptic {
                                didTriggerSwipeThresholdHaptic = true
                                InterleafHaptics.select()
                            } else if !crossed && didTriggerSwipeThresholdHaptic {
                                didTriggerSwipeThresholdHaptic = false
                            }
                        }
                        .onEnded { value in
                            let dx = value.translation.width
                            didTriggerSwipeThresholdHaptic = false
                            if dx >= swipeCommitThreshold {
                                commitSwipeVerify()
                            } else if dx <= -swipeCommitThreshold {
                                commitSwipeDismiss()
                            } else {
                                withAnimation(reduceMotion ? nil : .spring(duration: 0.28, bounce: 0.15)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            } else {
                completionView(palette: p, doneCount: doneCount)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if current != nil {
                footerBar(
                    palette: p,
                    canSkip: remaining > 1,
                    canGoBack: store.canTriageGoBack,
                    doneCount: doneCount,
                    verifierName: verifierName
                )
            }
        }
        .background(p.bg.ignoresSafeArea())
        .preferredColorScheme(store.theme.colorScheme)
    }

    // MARK: - Header

    @ViewBuilder
    private func headerBar(
        item: TriageProposalItem?,
        palette p: ThemePalette,
        remaining: Int,
        doneCount: Int,
        sessionTotal: Int
    ) -> some View {
        HStack(spacing: 8) {
            if let item {
                let base = BibleCanon.formatActorDisplay(item.blame.by, compactAi: true)
                let viaLabel = item.blame.via.flatMap { $0.isEmpty ? nil : BibleCanon.formatActorDisplay($0, compactAi: true) }
                HStack(spacing: 5) {
                    Image(systemName: "checklist")
                        .font(.system(size: 10, weight: .semibold))
                    Text(base)
                        .font(InterleafFonts.mono(11, weight: .semibold))
                    if let viaLabel {
                        Text("via \(viaLabel)")
                            .font(InterleafFonts.mono(11, weight: .medium))
                            .opacity(0.85)
                    }
                }
                .foregroundStyle(p.ai)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(p.aiSoft, in: Capsule())
            } else {
                Image(systemName: "checklist")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(p.ai)
            }

            Text(remaining > 0 ? "\(doneCount + 1) / \(sessionTotal)" : "\(doneCount) / \(sessionTotal)")
                .font(InterleafFonts.mono(12, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(p.inkSoft)

            if let date = item?.blame.date, !date.isEmpty {
                Text(date)
                    .font(InterleafFonts.mono(11))
                    .monospacedDigit()
                    .foregroundStyle(p.inkFaint)
            }

            Spacer(minLength: 6)

            if !store.triageUndoStack.isEmpty {
                Button {
                    store.triageUndo()
                } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(p.inkSoft)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Undo last triage action")
            }

            if item?.ref != nil {
                Button {
                    InterleafHaptics.tap()
                    store.triageOpenCurrentPassage()
                } label: {
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(p.inkSoft)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open passage in reader")
            }

            Button {
                InterleafHaptics.soft()
                store.closeProposalTriage()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(p.inkSoft)
                    .frame(width: 32, height: 32)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close triage")
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 10)
        .background(p.bg)
    }

    // MARK: - Swipe Feedback Overlay

    @ViewBuilder
    private func swipeHintOverlay(palette p: ThemePalette) -> some View {
        let ratio = min(1.0, abs(dragOffset) / swipeCommitThreshold)
        if abs(dragOffset) > 16 {
            let isVerify = dragOffset > 0
            HStack {
                if !isVerify { Spacer() }
                Image(systemName: isVerify ? "checkmark" : "trash")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(isVerify ? p.ok : ThemePalette.vermilion)
                    .frame(width: 36, height: 36)
                    .background(
                        (isVerify ? p.okSoft : Color(hex: 0xC33D29, alpha: 0.14)),
                        in: Circle()
                    )
                    .overlay(
                        Circle()
                            .stroke(isVerify ? p.ok : ThemePalette.vermilion, lineWidth: 1)
                    )
                    .opacity(Double(ratio))
                    .padding(14)
                if isVerify { Spacer() }
            }
            .allowsHitTesting(false)
        }
    }

    // MARK: - Unboxed Scripture Context on Paper

    private func markQuote(for item: TriageProposalItem) -> String? {
        if case .mark(let m) = item.payload { return m.quote }
        return nil
    }

    private func markStyle(for item: TriageProposalItem) -> MarkStyle? {
        if case .mark(let m) = item.payload { return m.style }
        return nil
    }

    @ViewBuilder
    private func scriptureContextBlock(
        ref: String,
        quote: String?,
        style: MarkStyle?,
        palette p: ThemePalette
    ) -> some View {
        let verseRefs = Array(BibleCanon.expandRefToVerses(ref).prefix(3))
        let entries = verseRefs.compactMap { store.corpus.verse($0) }

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(BibleCanon.humanRefLabel(ref))
                    .font(InterleafFonts.mono(11.5, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                Spacer()
                Text(store.translation.rawValue.uppercased())
                    .font(InterleafFonts.mono(10.5, weight: .semibold))
                    .foregroundStyle(p.inkFaint)
            }

            if !entries.isEmpty {
                Text(buildScriptureAttributedText(entries: entries, quote: quote, style: style, palette: p))
                    .font(InterleafFonts.serif(17))
                    .lineSpacing(5)
                    .foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func buildScriptureAttributedText(
        entries: [VerseEntry],
        quote: String?,
        style: MarkStyle?,
        palette p: ThemePalette
    ) -> AttributedString {
        var result = AttributedString()
        for (idx, entry) in entries.enumerated() {
            if idx > 0 {
                result.append(AttributedString(" "))
            }
            var numAttr = AttributedString("\(entry.verse) ")
            numAttr.font = InterleafFonts.mono(10.5, weight: .semibold)
            numAttr.foregroundColor = p.inkFaint
            result.append(numAttr)

            let body = entry.text(for: store.translation)
            var bodyAttr = AttributedString(body)
            if let q = quote, !q.isEmpty,
               let sp = InterleafFFI.findPhraseSpan(in: body, quote: q),
               let strRange = Range(NSRange(location: sp.start, length: sp.end - sp.start), in: body),
               let range = Range(strRange, in: bodyAttr) {
                let hlStyle = style ?? .gold
                if hlStyle == .underline {
                    bodyAttr[range].underlineStyle = .single
                } else {
                    bodyAttr[range].backgroundColor = p.highlightColor(for: hlStyle)
                }
            }
            result.append(bodyAttr)
        }
        return result
    }

    @ViewBuilder
    private func artifactBody(item: TriageProposalItem, palette p: ThemePalette) -> some View {
        switch item.payload {
        case .note(let note):
            let lines: [String] = {
                if let outline = note.outlineLines, !outline.isEmpty { return outline }
                return note.text
                    .split(separator: "\n", omittingEmptySubsequences: true)
                    .map(String.init)
            }()
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, ln in
                    Text(LeafHighlighter.attributedNoteLine(ln, palette: p))
                        .font(InterleafFonts.serif(16))
                        .lineSpacing(4.5)
                        .foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !note.tags.isEmpty {
                    tagStrip(note.tags, palette: p)
                }
            }

        case .mark(let mark):
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    if mark.style != .none {
                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                            .fill(p.swatchFill(for: mark.style))
                            .frame(width: 14, height: 14)
                            .overlay(
                                RoundedRectangle(cornerRadius: 3, style: .continuous)
                                    .stroke(p.borderStrong, lineWidth: 1)
                            )
                    }
                    Text(mark.quote.map { "“\($0)”" } ?? (mark.style == .none ? "Passage tag" : mark.style.rawValue))
                        .font(InterleafFonts.serif(16))
                        .foregroundStyle(p.ink)
                }
                if !mark.tags.isEmpty {
                    tagStrip(mark.tags, palette: p)
                }
            }

        case .xref(let xref):
            let targetVerses = Array(BibleCanon.expandRefToVerses(xref.to).prefix(2))
                .compactMap { store.corpus.verse($0) }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 7) {
                    Image(systemName: xref.bidirectional ? "arrow.left.arrow.right" : "arrow.right")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                    Text(BibleCanon.humanRefLabel(xref.to))
                        .font(InterleafFonts.mono(13, weight: .semibold))
                        .foregroundStyle(p.ink)
                    Text(xref.rel)
                        .font(InterleafFonts.mono(11))
                        .foregroundStyle(p.inkSoft)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(p.subtle, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
                if !targetVerses.isEmpty {
                    Text(buildScriptureAttributedText(entries: targetVerses, quote: nil, style: nil, palette: p))
                        .font(InterleafFonts.serif(14.5))
                        .lineSpacing(4)
                        .foregroundStyle(p.inkSoft)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

        case .read(let read):
            HStack(spacing: 8) {
                Image(systemName: "book")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(p.inkSoft)
                Text(read.date)
                    .font(InterleafFonts.mono(13.5, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(p.ink)
                if let plan = read.plan, !plan.isEmpty {
                    Text(plan)
                        .font(InterleafFonts.mono(11.5))
                        .foregroundStyle(p.inkSoft)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(p.subtle, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
                if let tr = read.tr, !tr.isEmpty {
                    Text(tr)
                        .font(InterleafFonts.mono(11.5))
                        .foregroundStyle(p.inkSoft)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(p.subtle, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
            }

        case .chain(let chain):
            VStack(alignment: .leading, spacing: 8) {
                Text(chain.name)
                    .font(InterleafFonts.ui(15, weight: .semibold))
                    .foregroundStyle(p.ink)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(chain.refs.enumerated()), id: \.offset) { idx, r in
                            if idx > 0 {
                                Image(systemName: "arrow.right")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(p.accentInk)
                            }
                            Text(BibleCanon.humanRefLabel(r))
                                .font(InterleafFonts.mono(11.5, weight: .medium))
                                .foregroundStyle(p.ink)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(p.subtle, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        }
                    }
                }
            }

        case .rule(let rule):
            VStack(alignment: .leading, spacing: 6) {
                Text(rule.name)
                    .font(InterleafFonts.ui(15, weight: .semibold))
                    .foregroundStyle(p.ink)
                Text("where \(rule.whereExpr)")
                    .font(InterleafFonts.mono(12.5))
                    .foregroundStyle(p.inkSoft)
                if !rule.applyTags.isEmpty {
                    tagStrip(rule.applyTags, palette: p)
                }
            }
        }
    }

    @ViewBuilder
    private func tagStrip(_ tags: [String], palette p: ThemePalette) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(tags, id: \.self) { tag in
                    Text(tag)
                        .font(InterleafFonts.mono(11.5, weight: .medium))
                        .foregroundStyle(p.accentInk)
                }
            }
        }
    }

    // MARK: - Silent Matte Sumi Ink Raw `.leaf` Strip

    @ViewBuilder
    private func rawLeafPane(startLine: Int, endLine: Int) -> some View {
        let lines = store.source.components(separatedBy: "\n")
        let sIdx = max(0, startLine - 1)
        let eIdx = min(max(0, lines.count - 1), max(sIdx, endLine - 1))

        let picked: [(lineNum: Int, text: String, isFocus: Bool)] = {
            var res: [(Int, String, Bool)] = []
            if sIdx < lines.count {
                let firstLine = lines[sIdx]
                if sIdx > 0 && (firstLine.hasPrefix(" ") || firstLine.hasPrefix("\t")) {
                    var i = sIdx - 1
                    while i >= 0 {
                        let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
                        if trimmed.hasPrefix("@") {
                            res.append((i + 1, lines[i], false))
                            break
                        }
                        if !trimmed.isEmpty && !lines[i].hasPrefix(" ") && !lines[i].hasPrefix("\t") {
                            break
                        }
                        i -= 1
                    }
                }
                for idx in sIdx...eIdx where res.count < 8 && idx < lines.count {
                    res.append((idx + 1, lines[idx], true))
                }
            }
            return res
        }()

        VStack(alignment: .leading, spacing: 2) {
            ForEach(picked, id: \.lineNum) { row in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(row.lineNum)")
                        .font(InterleafFonts.mono(10.5))
                        .monospacedDigit()
                        .foregroundStyle(ThemePalette.sumiMuted.opacity(0.65))
                        .frame(width: 24, alignment: .trailing)

                    Text(AttributedString(LeafHighlighter.highlightSource(row.text, palette: .ink, fontSize: 12.5, lineSpacing: 3)))
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 2)
                .background(row.isFocus ? Color(hex: 0xD4B5FF, alpha: 0.14) : Color.clear)
            }
        }
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThemePalette.sumiSurface)
        .overlay(alignment: .bottom) {
            Rectangle().fill(ThemePalette.sumiBorder).frame(height: 0.75)
        }
    }

    // MARK: - Flush Hairline-Divided Architectural Action Bar

    @ViewBuilder
    private func footerBar(
        palette p: ThemePalette,
        canSkip: Bool,
        canGoBack: Bool,
        doneCount: Int,
        verifierName: String
    ) -> some View {
        VStack(spacing: 0) {
            Rectangle().fill(p.border).frame(height: 0.75)
            HStack(spacing: 0) {
                if canGoBack {
                    Button {
                        store.triagePrevSkipped()
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 52, height: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Previous skipped proposal")

                    Rectangle().fill(p.border).frame(width: 0.75, height: 52)
                }

                // Dismiss
                Button {
                    store.triageDismissCurrent()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "trash")
                            .font(.system(size: 14, weight: .medium))
                        Text("Dismiss")
                            .font(InterleafFonts.ui(14, weight: .semibold))
                    }
                    .foregroundStyle(p.inkSoft)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss AI proposal")

                Rectangle().fill(p.border).frame(width: 0.75, height: 52)

                // Skip
                Button {
                    store.triageSkipCurrent()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "forward.end")
                            .font(.system(size: 13.5, weight: .medium))
                        Text("Skip")
                            .font(InterleafFonts.ui(14, weight: .semibold))
                    }
                    .foregroundStyle(canSkip ? p.inkSoft : p.inkFaint.opacity(0.3))
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSkip)
                .accessibilityLabel("Skip proposal")

                Rectangle().fill(p.border).frame(width: 0.75, height: 52)

                // Verify
                Button {
                    store.triageVerifyCurrent()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 14.5, weight: .bold))
                        Text("Verify")
                            .font(InterleafFonts.ui(14, weight: .semibold))
                    }
                    .foregroundStyle(p.ok)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(p.okSoft)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Verify AI proposal as \(verifierName)")
            }
            .background(p.bg.ignoresSafeArea(edges: .bottom))
        }
    }

    // MARK: - Calm Completion State

    @ViewBuilder
    private func completionView(palette p: ThemePalette, doneCount: Int) -> some View {
        VStack(spacing: 14) {
            Spacer()

            Image(systemName: "checkmark")
                .font(.system(size: 20, weight: .bold))
                .foregroundStyle(p.ok)
                .frame(width: 48, height: 48)
                .background(p.okSoft, in: Circle())

            Text(doneCount > 0 ? "All reviewed" : "No proposals")
                .font(InterleafFonts.serif(22, weight: .semibold))
                .foregroundStyle(p.ink)

            if doneCount > 0 {
                HStack(spacing: 14) {
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 11.5, weight: .bold))
                        Text("\(store.triageVerifiedCount)")
                            .font(InterleafFonts.mono(13, weight: .semibold))
                            .monospacedDigit()
                    }
                    .foregroundStyle(p.ok)

                    HStack(spacing: 4) {
                        Image(systemName: "trash")
                            .font(.system(size: 11.5, weight: .medium))
                        Text("\(store.triageDismissedCount)")
                            .font(InterleafFonts.mono(13, weight: .semibold))
                            .monospacedDigit()
                    }
                    .foregroundStyle(p.inkFaint)
                }
            }

            HStack(spacing: 10) {
                if !store.triageUndoStack.isEmpty {
                    Button {
                        store.triageUndo()
                    } label: {
                        Image(systemName: "arrow.uturn.backward")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(p.ink)
                            .frame(width: 48, height: 42)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .stroke(p.borderStrong, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Undo last triage action")
                }

                Button {
                    InterleafHaptics.soft()
                    store.closeProposalTriage()
                } label: {
                    Image(systemName: "checkmark")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(p.isDark ? Color(hex: 0x0B0B0F) : Color.white)
                        .frame(width: 68, height: 42)
                        .background(p.ok, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Done")
            }
            .padding(.top, 4)

            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Swipe Commit Helpers

    private func commitSwipeVerify() {
        if reduceMotion {
            dragOffset = 0
            store.triageVerifyCurrent()
            return
        }
        withAnimation(.easeOut(duration: 0.16)) {
            dragOffset = 340
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) {
            store.triageVerifyCurrent()
            dragOffset = 0
        }
    }

    private func commitSwipeDismiss() {
        if reduceMotion {
            dragOffset = 0
            store.triageDismissCurrent()
            return
        }
        withAnimation(.easeOut(duration: 0.16)) {
            dragOffset = -340
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) {
            store.triageDismissCurrent()
            dragOffset = 0
        }
    }
}
