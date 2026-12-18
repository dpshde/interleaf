import SwiftUI
import UIKit

/// Layer 0B — Full-page Raw `.leaf` Workspace (alternates cleanly with Reader via the Liquid Glass FAB),
/// with live deterministic syntax highlighting, chapter vs full-file scope, block ordering, canonical format,
/// and live diagnostics tray with 1-tap repair actions.
struct RawWorkspaceView: View {
    @Bindable var store: ReaderStore
    @Binding var dockHidden: Bool
    var keyboardVisible: Bool = false
    @State private var chapterDraft: String = ""
    @State private var lastSyncedSource: String = ""
    @State private var lastSyncedChapter: String = ""

    var body: some View {
        let p = store.palette
        let diags = store.primaryDoc.diagnostics

        VStack(spacing: 0) {
            // Top Raw Toolbar — Liquid Glass capsules matching the floating dock
            HStack(spacing: 8) {
                // Scope Liquid Glass Segmented Capsule: Current Chapter vs All
                LiquidGlassSegmentedControl(
                    selection: Binding(
                        get: { store.rawScope },
                        set: { newScope in
                            store.rawScope = newScope
                            if newScope == .chapter {
                                syncChapterDraft(force: true)
                            }
                        }
                    ),
                    palette: p,
                    height: 36,
                    compact: true,
                    options: [
                        (.chapter, { Text(BibleCanon.humanRefLabel(store.currentChapter)) }),
                        (.all, { Text("All") }),
                    ]
                )

                // Order Liquid Glass Capsule Menu + Format Circle Button
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        Menu {
                            ForEach(OrderMode.allCases) { mode in
                                Button {
                                    store.applyOrder(mode)
                                    syncChapterDraft(force: true)
                                } label: {
                                    if store.orderMode == mode {
                                        Label(mode.label, systemImage: "checkmark")
                                    } else {
                                        Text(mode.label)
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.up.arrow.down")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                                Text(store.orderMode.label)
                                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                                    .foregroundStyle(p.ink)
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 12)
                            .frame(height: 36)
                            .contentShape(Capsule())
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }

                        Spacer()

                        // Format Liquid Glass Circle Icon Button
                        Button {
                            store.formatSource()
                            syncChapterDraft(force: true)
                        } label: {
                            Image(systemName: "sparkles")
                                .font(.system(size: 14.5, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 36, height: 36)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .accessibilityLabel("Format study script")
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(p.bg)

            Rectangle().fill(p.border).frame(height: 1)

            // Syntax-Highlighted Editable `.leaf` Editor (tapping any Bible ref while viewing opens it in the Reader)
            LeafSyntaxEditor(
                text: activeTextBinding,
                dockHidden: $dockHidden,
                palette: p,
                placeholder: store.rawScope == .chapter
                    ? "No annotations in \(BibleCanon.humanRefLabel(store.currentChapter)) yet — type @\(store.currentChapter).1 or switch to All"
                    : "by human:reader",
                keyboardVisible: keyboardVisible,
                onOpenRef: { canonicalRef in
                    store.openRefFromRaw(canonicalRef)
                }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // Live Diagnostics & Syntax Suggestions Tray
            if !diags.isEmpty {
                diagnosticsTray(diags: diags, palette: p)
            }
        }
        .background(p.bg)
        .onAppear {
            syncChapterDraft(force: true)
        }
        .onChange(of: store.currentChapter) { _, _ in
            syncChapterDraft(force: true)
        }
        .onChange(of: store.source) { _, newVal in
            if newVal != lastSyncedSource {
                syncChapterDraft(force: true)
            }
        }
    }

    private var activeTextBinding: Binding<String> {
        Binding(
            get: {
                store.rawScope == .all ? store.source : chapterDraft
            },
            set: { newValue in
                store.presetId = "saved"
                if store.rawScope == .all {
                    lastSyncedSource = newValue
                    store.source = newValue
                } else {
                    chapterDraft = newValue
                    let spliced = LeafMutations.spliceChapterScript(
                        fullSource: store.source,
                        chapterRef: store.currentChapter,
                        editedChapterText: newValue
                    )
                    lastSyncedSource = spliced
                    store.source = spliced
                }
            }
        )
    }

    private func syncChapterDraft(force: Bool) {
        if force || store.currentChapter != lastSyncedChapter || store.source != lastSyncedSource {
            chapterDraft = LeafMutations.extractChapterScript(source: store.source, chapterRef: store.currentChapter)
            lastSyncedSource = store.source
            lastSyncedChapter = store.currentChapter
        }
    }

    @ViewBuilder
    private func diagnosticsTray(diags: [Diagnostic], palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "info.circle")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(p.guide)
                Text("Syntax suggestions (\(diags.count))")
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.ink)
                Spacer()
                if store.rawScope == .chapter {
                    Button("Show full file") {
                        InterleafHaptics.select()
                        store.rawScope = .all
                    }
                    .font(InterleafFonts.ui(11.5, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                    .buttonStyle(.plain)
                }
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(diags) { d in
                        HStack(alignment: .top, spacing: 8) {
                            Text("L\(d.line)")
                                .font(InterleafFonts.mono(11, weight: .semibold))
                                .monospacedDigit()
                                .foregroundStyle(d.severity == "error" ? p.accent : p.guide)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 2)
                                .background(
                                    d.severity == "error" ? p.accentSoft : p.guideSoft,
                                    in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                                )

                            Text(d.message)
                                .font(InterleafFonts.ui(12.5))
                                .foregroundStyle(p.inkSoft)
                                .fixedSize(horizontal: false, vertical: true)

                            Spacer(minLength: 4)

                            if let fix = d.fixLabel {
                                Button {
                                    store.applyDiagnosticFix(d)
                                    syncChapterDraft(force: true)
                                } label: {
                                    Image(systemName: "wand.and.stars")
                                        .font(.system(size: 13.5, weight: .semibold))
                                        .foregroundStyle(p.accentInk)
                                        .frame(width: 32, height: 32)
                                        .background(p.accentSoft, in: Circle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(fix)
                            }
                        }
                        .padding(10)
                        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(p.cardBorder, lineWidth: 1)
                        )
                    }
                }
            }
            .frame(maxHeight: keyboardVisible ? 120 : 205)
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, keyboardVisible ? 10 : 86)
        .background(p.subtle)
        .overlay(alignment: .top) {
            Rectangle().fill(p.border).frame(height: 1)
        }
    }
}

/// Live syntax-highlighted `UITextView` for editing `.leaf` plain text in `JetBrains Mono`
/// with cursor preservation and native interactive keyboard dismissal.
struct LeafSyntaxEditor: UIViewRepresentable {
    @Binding var text: String
    @Binding var dockHidden: Bool
    let palette: ThemePalette
    let placeholder: String
    let keyboardVisible: Bool
    var onOpenRef: ((String) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = UITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = palette.uiBg
        tv.tintColor = palette.uiAccent
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.spellCheckingType = .no
        tv.keyboardDismissMode = .interactive
        tv.alwaysBounceVertical = true
        tv.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 112, right: 16)
        tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
        tv.text = text
        LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
        context.coordinator.textView = tv
        context.coordinator.lastSyncedText = text

        let refTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleRefTap(_:)))
        refTap.cancelsTouchesInView = true
        refTap.delegate = context.coordinator
        tv.addGestureRecognizer(refTap)

        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.textView = tv
        if tv.backgroundColor != palette.uiBg { tv.backgroundColor = palette.uiBg }
        if tv.tintColor != palette.uiAccent { tv.tintColor = palette.uiAccent }

        let desiredInset = UIEdgeInsets(top: 16, left: 16, bottom: keyboardVisible ? 28 : 112, right: 16)
        if tv.textContainerInset != desiredInset {
            tv.textContainerInset = desiredInset
        }

        // Ignore echo updates triggered by our own local keystrokes (prevents cursor & scroll jumps)
        if tv.markedTextRange != nil { return }
        let themeChanged = context.coordinator.lastIsDark != palette.isDark
        let externalTextChanged = text != context.coordinator.lastSyncedText && tv.text != text

        if externalTextChanged {
            context.coordinator.isUpdating = true
            let savedOffset = tv.contentOffset
            let prevSelection = tv.selectedRange
            tv.text = text
            LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
            let maxLoc = (tv.text as NSString).length
            tv.selectedRange = NSRange(location: min(prevSelection.location, maxLoc), length: 0)
            tv.contentOffset = savedOffset
            context.coordinator.lastSyncedText = text
            context.coordinator.lastIsDark = palette.isDark
            context.coordinator.isUpdating = false
        } else if themeChanged {
            context.coordinator.isUpdating = true
            LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
            context.coordinator.lastIsDark = palette.isDark
            context.coordinator.isUpdating = false
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: LeafSyntaxEditor
        weak var textView: UITextView?
        var isUpdating = false
        var lastIsDark: Bool
        var lastSyncedText: String = ""
        private var lastScrollY: CGFloat = 0
        private var anchorY: CGFloat = 0
        private var scrollingDown = false
        private var pendingTappedRef: String?

        init(_ parent: LeafSyntaxEditor) {
            self.parent = parent
            self.lastIsDark = parent.palette.isDark
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let tv = textView, !tv.isFirstResponder else { return false }
            let point = gestureRecognizer.location(in: tv)
            if let ref = refAtPoint(point, in: tv) {
                pendingTappedRef = ref
                return true
            }
            pendingTappedRef = nil
            return false
        }

        @objc func handleRefTap(_ gesture: UITapGestureRecognizer) {
            guard gesture.state == .ended else { return }
            let ref = pendingTappedRef ?? textView.flatMap { refAtPoint(gesture.location(in: $0), in: $0) }
            pendingTappedRef = nil
            guard let ref else { return }
            InterleafHaptics.tap()
            parent.onOpenRef?(ref)
        }

        private func refAtPoint(_ point: CGPoint, in tv: UITextView) -> String? {
            guard let attr = tv.attributedText, attr.length > 0,
                  let pos = tv.closestPosition(to: point) else {
                return nil
            }
            let idx = tv.offset(from: tv.beginningOfDocument, to: pos)
            for candidate in [idx, idx - 1] where candidate >= 0 && candidate < attr.length {
                var effRange = NSRange(location: 0, length: 0)
                if let ref = attr.attribute(LeafHighlighter.refLinkKey, at: candidate, effectiveRange: &effRange) as? String,
                   let startPos = tv.position(from: tv.beginningOfDocument, offset: effRange.location),
                   let endPos = tv.position(from: startPos, offset: effRange.length),
                   let textRange = tv.textRange(from: startPos, to: endPos) {
                    let rects = tv.selectionRects(for: textRange).map(\.rect)
                    if rects.contains(where: { $0.insetBy(dx: -6, dy: -6).contains(point) }) {
                        return ref
                    }
                }
            }
            return nil
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            // Never trigger dock state mutations while keyboard/editing is active
            if textView?.isFirstResponder == true || parent.keyboardVisible {
                return
            }
            let newY = scrollView.contentOffset.y + scrollView.adjustedContentInset.top
            let oldY = lastScrollY
            lastScrollY = newY
            if newY <= 20 {
                anchorY = newY
                if parent.dockHidden {
                    parent.dockHidden = false
                }
                return
            }
            guard scrollView.isDragging || scrollView.isDecelerating else {
                anchorY = newY
                return
            }
            let maxY = max(0, scrollView.contentSize.height + scrollView.adjustedContentInset.top + scrollView.adjustedContentInset.bottom - scrollView.bounds.height)
            if maxY > 40 && newY >= maxY - 8 {
                return
            }
            let delta = newY - oldY
            guard abs(delta) > 0.5 else { return }
            if delta > 0 {
                if !scrollingDown {
                    scrollingDown = true
                    anchorY = oldY
                }
                if !parent.dockHidden && newY > 48 && (newY - anchorY) > 28 {
                    parent.dockHidden = true
                    anchorY = newY
                }
            } else {
                if scrollingDown {
                    scrollingDown = false
                    anchorY = oldY
                }
                if parent.dockHidden && (anchorY - newY) > 18 {
                    parent.dockHidden = false
                    anchorY = newY
                }
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isUpdating else { return }
            let raw = textView.text ?? ""
            lastSyncedText = raw
            parent.text = raw

            // Skip attribute pass during active IME composition
            guard textView.markedTextRange == nil else { return }

            let ns = raw as NSString
            if ns.length > 0 {
                // Incrementally re-highlight only the edited line(s) in-place on NSTextStorage
                // (never replaces attributedText -> zero scroll jump, zero cursor jump, preserves Undo!)
                let caret = min(textView.selectedRange.location, ns.length)
                let start = max(0, caret - 1)
                let len = min(ns.length - start, max(1, textView.selectedRange.length + 2))
                let target = NSRange(location: start, length: len)
                isUpdating = true
                LeafHighlighter.applyHighlightingInPlace(
                    to: textView.textStorage,
                    range: target,
                    palette: parent.palette,
                    fontSize: 14.5
                )
                textView.typingAttributes = LeafHighlighter.baseSourceAttributes(
                    palette: parent.palette,
                    fontSize: 14.5
                )
                isUpdating = false
            }
        }
    }
}
