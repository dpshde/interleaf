import SwiftUI
import UIKit

/// Minimal, heirloom Scripture Reader live-rendered from `store.doc` (plus live AST view).
/// - Pure flowing Scripture (`Newsreader`) + translucent inline phrase highlights + whisper-quiet
///   unboxed interleaved notes & wrapped single-line cross-references.
/// - Tap any verse to scroll-link RAW directly to that verse's `@REF` block in split view.
/// - Hold (long-press) any verse for instant web-style quick capture: New Note, Highlight, Cross-Ref, or `:::` Draft.
struct SimpleReaderView: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    var isSplitActive: Bool = false

    private var chapter: BsbChapter? {
        OfflineBSB.shared.chapter(store.currentChapter)
    }

    private var chapterTitle: String {
        RawFFI.humanRefLabel(store.currentChapter)
    }

    var body: some View {
        Group {
            if store.showAST {
                astInspector
            } else {
                scriptureScroll
            }
        }
        .background(palette.bg)
    }

    // MARK: - Minimal Scripture Reader

    private var scriptureScroll: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(chapterTitle)
                    .font(RawFonts.serif(28))
                    .foregroundStyle(palette.ink)

                if let ch = chapter {
                    chapterNotes(for: ch)

                    ForEach(ch.blocks) { block in
                        switch block {
                        case .heading(_, let text):
                            Text(text)
                                .font(RawFonts.serif(15.5, italic: true))
                                .foregroundStyle(palette.inkSoft)
                                .padding(.top, 8)
                        case .para(_, let poetry, let verseRefs):
                            flowingParagraph(verseRefs: verseRefs)
                                .padding(.leading, poetry ? 16 : 0)
                            paragraphMargin(for: verseRefs, chapterRef: ch.ref)
                        }
                    }

                    chapterFooter
                } else {
                    Text("Offline BSB text unavailable.")
                        .font(RawFonts.serif(16))
                        .foregroundStyle(palette.inkSoft)
                        .padding(.top, 24)
                }
            }
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, 22)
            .padding(.top, 16)
            .padding(.bottom, 52)
            .frame(maxWidth: .infinity)
        }
        .refreshable {
            if store.hasAPIKey {
                await store.pullFromInterleaf(silent: false)
            }
        }
    }

    @ViewBuilder
    private func chapterNotes(for ch: BsbChapter) -> some View {
        let notes: [RawNoteArtifact] = store.doc.artifacts.compactMap { art in
            guard case .note(let n) = art, n.ref == ch.ref else { return nil }
            return n
        }
        ForEach(notes) { n in
            VStack(alignment: .leading, spacing: 2) {
                Text(n.text)
                    .font(RawFonts.serif(14.5, italic: true))
                    .foregroundStyle(palette.inkSoft)
                    .lineSpacing(4)
                if n.blame.isUnverifiedAi {
                    Text("proposed")
                        .font(RawFonts.mono(10.5))
                        .foregroundStyle(palette.ai)
                }
            }
            .contentShape(Rectangle())
            .onTapGesture {
                store.jumpToLine(n.line, openRawIfCompact: !isSplitActive)
                RawHaptics.light()
            }
        }
    }

    private func flowingParagraph(verseRefs: [String]) -> some View {
        let nsAttr = buildParagraphNSAttributedString(verseRefs: verseRefs)
        return FlowingVerseParagraphView(
            attributedText: nsAttr,
            isReadOnly: store.isActiveReadOnly,
            onTapVerse: { vref in
                store.scrollRawToVerse(vref, isSplitActive: isSplitActive)
            },
            onQuickCapture: { kind, vref in
                store.startQuickCapture(kind, verseRef: vref)
            },
            onDuplicateReadOnly: {
                store.duplicateActiveLeaf()
            }
        )
    }

    private func buildParagraphNSAttributedString(verseRefs: [String]) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 7
        para.lineBreakMode = .byWordWrapping

        let serifFont = RawFonts.uiSerif(18.5)
        let numFont = RawFonts.uiMono(10.5, bold: true)
        let inkColor = UIColor(palette.ink)
        let accentInk = UIColor(palette.accentInk)
        let aiColor = UIColor(palette.ai)
        let faintColor = UIColor(palette.inkFaint)
        let accentColor = UIColor(palette.accent)

        let result = NSMutableAttributedString()

        for (idx, vref) in verseRefs.enumerated() {
            guard let v = OfflineBSB.shared.verse(vref) else { continue }
            if idx > 0 {
                result.append(NSAttributedString(string: " ", attributes: [
                    .font: serifFont,
                    .foregroundColor: inkColor,
                    .paragraphStyle: para,
                    .interleafVerseRef: v.ref,
                ]))
            }
            let (marks, vState) = verseAnnotations(for: v)
            let vNumColor = (vState == 1) ? accentInk : (vState == 2 ? aiColor : faintColor)

            result.append(NSAttributedString(string: "\(v.num) ", attributes: [
                .font: numFont,
                .baselineOffset: 4,
                .foregroundColor: vNumColor,
                .paragraphStyle: para,
                .interleafVerseRef: v.ref,
            ]))

            let verseAttr = NSMutableAttributedString(string: v.text, attributes: [
                .font: serifFont,
                .foregroundColor: inkColor,
                .paragraphStyle: para,
                .interleafVerseRef: v.ref,
            ])

            let nsLen = (v.text as NSString).length
            for m in marks {
                let start = max(0, min(m.start, nsLen))
                let end = max(start, min(m.end, nsLen))
                guard end > start else { continue }
                let r = NSRange(location: start, length: end - start)
                if m.style == .underline {
                    verseAttr.addAttributes([
                        .underlineStyle: NSUnderlineStyle.single.rawValue,
                        .underlineColor: accentColor,
                    ], range: r)
                } else if let wash = palette.uiWash(for: m.style) {
                    verseAttr.addAttribute(.backgroundColor, value: wash, range: r)
                }
            }
            result.append(verseAttr)
        }
        return result
    }

    private struct AppliedSpan {
        let start: Int
        let end: Int
        let style: RawMarkStyle
    }

    private func verseAnnotations(for verse: BsbVerse) -> ([AppliedSpan], Int) {
        var spans: [AppliedSpan] = []
        var hasHuman = false
        var hasAi = false

        for art in store.doc.artifacts {
            guard isVerseScoped(art.ref), touchesVerse(art.ref, verseRef: verse.ref) else { continue }
            switch art {
            case .mark(let m):
                if m.blame.isUnverifiedAi { hasAi = true } else { hasHuman = true }
                guard m.style != .none else { continue }
                if let quote = m.quote, !quote.isEmpty {
                    let hits = RawFFI.findPhraseSpans(text: verse.text, quote: quote, all: false)
                    if !hits.isEmpty {
                        for h in hits {
                            spans.append(AppliedSpan(start: h.start, end: h.end, style: m.style))
                        }
                    } else if m.ref == verse.ref {
                        spans.append(AppliedSpan(start: 0, end: (verse.text as NSString).length, style: m.style))
                    }
                } else {
                    spans.append(AppliedSpan(start: 0, end: (verse.text as NSString).length, style: m.style))
                }
            case .note(let n):
                if n.blame.isUnverifiedAi { hasAi = true } else { hasHuman = true }
            case .xref(let x):
                if x.blame.isUnverifiedAi { hasAi = true } else { hasHuman = true }
            case .read:
                break
            }
        }
        let state = hasHuman ? 1 : (hasAi ? 2 : 0)
        return (spans, state)
    }

    @ViewBuilder
    private func paragraphMargin(for verseRefs: [String], chapterRef: String) -> some View {
        let set = Set(verseRefs)
        let notes: [RawNoteArtifact] = store.doc.artifacts.compactMap { art in
            guard case .note(let n) = art, isVerseScoped(n.ref) else { return nil }
            let first = RawFFI.expandRef(n.ref).first ?? n.ref
            return set.contains(first) ? n : nil
        }
        let xrefs: [RawXrefArtifact] = store.doc.artifacts.compactMap { art in
            guard case .xref(let x) = art, isVerseScoped(x.from) else { return nil }
            let first = RawFFI.expandRef(x.from).first ?? x.from
            return set.contains(first) ? x : nil
        }

        if !notes.isEmpty || !xrefs.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(notes) { n in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(shortVerseLabel(n.ref, chapterRef: chapterRef))
                            .font(RawFonts.mono(11))
                            .foregroundStyle(palette.inkFaint)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(n.text)
                                .font(RawFonts.serif(14.5))
                                .foregroundStyle(palette.inkSoft)
                                .lineSpacing(4)
                            if n.blame.isUnverifiedAi {
                                Text("proposed")
                                    .font(RawFonts.mono(10.5))
                                    .foregroundStyle(palette.ai)
                            }
                        }
                    }
                    .contentShape(Rectangle())
                    .onTapGesture {
                        store.jumpToLine(n.line, openRawIfCompact: !isSplitActive)
                        RawHaptics.light()
                    }
                }

                if !xrefs.isEmpty {
                    RawWrapLayout(hSpacing: 8, vSpacing: 4) {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(palette.inkFaint)
                            .padding(.top, 2)
                        ForEach(xrefs.prefix(8)) { x in
                            Button {
                                store.jumpToRef(x.to)
                            } label: {
                                Text(RawFFI.humanRefLabel(x.to))
                                    .font(RawFonts.mono(11.5))
                                    .foregroundStyle(x.blame.isUnverifiedAi ? palette.ai : palette.accentInk)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(.leading, 14)
            .padding(.bottom, 4)
        }
    }

    private var chapterFooter: some View {
        let prev = OfflineBSB.shared.stepChapter(from: store.currentChapter, delta: -1)
        let next = OfflineBSB.shared.stepChapter(from: store.currentChapter, delta: 1)
        return HStack {
            if prev != store.currentChapter {
                Button {
                    store.stepChapter(-1)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                        Text(RawFFI.humanRefLabel(prev))
                    }
                    .font(RawFonts.ui(13, weight: .semibold))
                    .foregroundStyle(palette.inkFaint)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)
            }
            Spacer()
            if next != store.currentChapter {
                Button {
                    store.stepChapter(1)
                } label: {
                    HStack(spacing: 4) {
                        Text(RawFFI.humanRefLabel(next))
                        Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                    }
                    .font(RawFonts.ui(13, weight: .semibold))
                    .foregroundStyle(palette.inkFaint)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.top, 16)
    }

    // MARK: - Live Canonical JSON AST & Diagnostics View

    private var astInspector: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Parser diagnostics & AST")
                        .font(RawFonts.ui(14, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    Spacer()
                    Text("\(store.doc.artifacts.count) items  \(store.doc.chains.count) chains  \(store.doc.rules.count) rules")
                        .font(RawFonts.mono(11))
                        .foregroundStyle(palette.inkFaint)
                }

                if store.doc.diagnostics.isEmpty {
                    Text("0 errors  0 warnings")
                        .font(RawFonts.mono(12, bold: true))
                        .foregroundStyle(palette.ok)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(store.doc.diagnostics) { d in
                            Button {
                                store.jumpToLine(d.line, openRawIfCompact: !isSplitActive)
                            } label: {
                                HStack(spacing: 8) {
                                    Text("L\(d.line)")
                                        .font(RawFonts.mono(11))
                                        .foregroundStyle(palette.inkFaint)
                                    Text(d.code)
                                        .font(RawFonts.mono(11, bold: true))
                                        .foregroundStyle(d.severity == "error" ? palette.accentInk : palette.guide)
                                    Text(d.message)
                                        .font(RawFonts.ui(12.5))
                                        .foregroundStyle(palette.ink)
                                        .multilineTextAlignment(.leading)
                                    Spacer()
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                Rectangle().fill(palette.border).frame(height: 1)

                Text(store.prettyJSON)
                    .font(RawFonts.mono(11.5))
                    .foregroundStyle(palette.ink)
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
            }
            .padding(18)
        }
    }

    // MARK: - Helpers

    private func isVerseScoped(_ rawRef: String) -> Bool {
        RawFFI.parseRef(rawRef)?.isVerseOrRange ?? false
    }

    private func touchesVerse(_ ref: String, verseRef: String) -> Bool {
        ref == verseRef || RawFFI.refInScope(verseRef, scope: ref)
    }

    private func shortVerseLabel(_ rawRef: String, chapterRef: String) -> String {
        let pfx = chapterRef + "."
        if rawRef.hasPrefix(pfx) {
            return String(rawRef.dropFirst(pfx.count))
        }
        return RawFFI.humanRefLabel(rawRef)
    }
}

// MARK: - Flowing Verse Paragraph with Exact Character-Level Tap (Scroll Link) & Hold (Quick Capture)

private extension NSAttributedString.Key {
    static let interleafVerseRef = NSAttributedString.Key("bible.interleaf.verseRef")
}

private struct FlowingVerseParagraphView: UIViewRepresentable {
    let attributedText: NSAttributedString
    let isReadOnly: Bool
    let onTapVerse: (String) -> Void
    let onQuickCapture: (RawQuickCaptureKind, String) -> Void
    let onDuplicateReadOnly: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = UITextView(usingTextLayoutManager: false)
        tv.backgroundColor = .clear
        tv.isEditable = false
        tv.isSelectable = false
        tv.isScrollEnabled = false
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.setContentHuggingPriority(.required, for: .vertical)

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTap(_:)))
        tv.addGestureRecognizer(tap)

        let menu = UIContextMenuInteraction(delegate: context.coordinator)
        tv.addInteraction(menu)

        context.coordinator.textView = tv
        tv.attributedText = attributedText
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self
        if !tv.attributedText.isEqual(to: attributedText) {
            tv.attributedText = attributedText
            tv.invalidateIntrinsicContentSize()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView tv: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? tv.bounds.width
        guard width > 0 else { return nil }
        let fitted = tv.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(fitted.height))
    }

    @MainActor
    final class Coordinator: NSObject, UIContextMenuInteractionDelegate {
        var parent: FlowingVerseParagraphView
        weak var textView: UITextView?

        init(parent: FlowingVerseParagraphView) {
            self.parent = parent
        }

        private func verseRef(at point: CGPoint, in tv: UITextView) -> String? {
            guard tv.attributedText.length > 0 else { return nil }
            var pt = point
            pt.x -= tv.textContainerInset.left
            pt.y -= tv.textContainerInset.top
            let idx = tv.layoutManager.characterIndex(
                for: pt,
                in: tv.textContainer,
                fractionOfDistanceBetweenInsertionPoints: nil
            )
            let clamped = max(0, min(idx, tv.attributedText.length - 1))
            return tv.attributedText.attribute(.interleafVerseRef, at: clamped, effectiveRange: nil) as? String
        }

        @objc func handleTap(_ recognizer: UITapGestureRecognizer) {
            guard let tv = textView else { return }
            let pt = recognizer.location(in: tv)
            if let vref = verseRef(at: pt, in: tv) {
                parent.onTapVerse(vref)
            }
        }

        func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction,
            configurationForMenuAtLocation location: CGPoint
        ) -> UIContextMenuConfiguration? {
            guard let tv = textView, let vref = verseRef(at: location, in: tv) else { return nil }
            let title = RawFFI.humanRefLabel(vref)
            let isReadOnly = parent.isReadOnly

            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
                guard let self else { return UIMenu(title: title, children: []) }
                if isReadOnly {
                    return UIMenu(title: title, children: [
                        UIAction(title: "Scroll to RAW", image: UIImage(systemName: "arrow.right.to.line")) { _ in
                            self.parent.onTapVerse(vref)
                        },
                        UIAction(title: "Duplicate Leaf to Edit", image: UIImage(systemName: "doc.on.doc")) { _ in
                            self.parent.onDuplicateReadOnly()
                        },
                    ])
                }

                let markStyles: [(String, RawMarkStyle)] = [
                    ("Gold", .gold),
                    ("Blue", .blue),
                    ("Green", .green),
                    ("Pink", .pink),
                    ("Underline", .underline),
                ]
                let markMenu = UIMenu(
                    title: "Highlight",
                    image: UIImage(systemName: "highlighter"),
                    children: markStyles.map { label, style in
                        UIAction(title: label) { _ in
                            self.parent.onQuickCapture(.mark(style), vref)
                        }
                    }
                )

                return UIMenu(title: title, children: [
                    UIAction(title: "New Note", image: UIImage(systemName: "square.and.pencil")) { _ in
                        self.parent.onQuickCapture(.note, vref)
                    },
                    markMenu,
                    UIAction(title: "Cross-Ref", image: UIImage(systemName: "arrow.triangle.branch")) { _ in
                        self.parent.onQuickCapture(.xref, vref)
                    },
                    UIAction(title: "Quick Capture (:::)", image: UIImage(systemName: "text.badge.plus")) { _ in
                        self.parent.onQuickCapture(.draft, vref)
                    },
                    UIAction(title: "Scroll to RAW", image: UIImage(systemName: "arrow.right.to.line")) { _ in
                        self.parent.onTapVerse(vref)
                    },
                ])
            }
        }
    }
}

private struct RawWrapLayout: Layout {
    var hSpacing: CGFloat = 8
    var vSpacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowH: CGFloat = 0
        var usedW: CGFloat = 0
        for sv in subviews {
            let sz = sv.sizeThatFits(.unspecified)
            if x > 0 && x + sz.width > maxW {
                y += rowH + vSpacing
                x = 0
                rowH = 0
            }
            usedW = max(usedW, x + sz.width)
            rowH = max(rowH, sz.height)
            x += sz.width + hSpacing
        }
        return CGSize(width: min(maxW, usedW), height: y + rowH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowH: CGFloat = 0
        for sv in subviews {
            let sz = sv.sizeThatFits(.unspecified)
            if x > bounds.minX && x + sz.width > bounds.maxX {
                y += rowH + vSpacing
                x = bounds.minX
                rowH = 0
            }
            sv.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(sz))
            rowH = max(rowH, sz.height)
            x += sz.width + hSpacing
        }
    }
}
