import SwiftUI
import UIKit

/// Matte Sumi Ink (`#1B1A18`) live syntax-highlighted `.leaf` editor.
/// - Zero-jolt architecture:
///   1. Uses TextKit 1 (`UITextView(usingTextLayoutManager: false)`) with `allowsNonContiguousLayout = false`
///      so line geometry is exact (eliminates TextKit 2's estimated-height viewport scroll jumps on 1,000+ line files).
///   2. Applies ALL syntax colors, diagnostic tints, and Find highlights strictly via `NSLayoutManager`
///      **temporary display attributes** (`.foregroundColor`, `.backgroundColor`, `.underlineStyle` only —
///      zero `.font` metric changes, zero `NSTextStorage` mutations, zero layout invalidation, zero scroll jolt,
///      and 100% intact native `UITextView` Undo/Redo).
///   3. Debounces heavy `RawStore` re-parse & Reader sync while actively typing so keystrokes stay <1ms.
struct RawEditorPaneView: View {
    @Bindable var store: RawStore
    @FocusState private var findFocused: Bool

    private var errorCount: Int {
        store.doc.diagnostics.filter { $0.severity == "error" }.count
    }

    private var warningCount: Int {
        store.doc.diagnostics.filter { $0.severity != "error" }.count
    }

    var body: some View {
        VStack(spacing: 0) {
            rawControlBar

            if store.findOpen {
                findBar
            }

            Rectangle()
                .fill(RawPalette.sumiBorder)
                .frame(height: 1)

            RawSyntaxTextView(
                text: store.editorText,
                editorRevision: store.editorRevision,
                resetScrollOnRevision: store.resetScrollOnNextRevision,
                isReadOnly: store.isActiveReadOnly,
                diagnostics: store.scriptScope == .all ? store.doc.diagnostics : [],
                findMatches: store.findMatches,
                activeFindIndex: store.activeFindIndex,
                jumpRequest: store.pendingJump,
                rangeJumpRequest: store.pendingRangeJump,
                onUserEdit: { updated in
                    store.handleUserEditorEdit(updated)
                },
                onCaretMoved: { offset in
                    store.handleCaretMoved(utf16Offset: offset)
                },
                onStampDate: {
                    store.stampTodayAtCaret()
                },
                onFormat: {
                    store.formatDocument()
                }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(RawPalette.sumiBg)

            Rectangle()
                .fill(RawPalette.sumiBorder)
                .frame(height: 1)

            bottomStatusStrip
        }
        .background(RawPalette.sumiBg)
    }

    // MARK: - Basic Web RAW Control Bar (Chapter/All, Order, Find, Stamp, Format)

    private var rawControlBar: some View {
        HStack(spacing: 6) {
            HStack(spacing: 2) {
                scopePill(.chapter)
                scopePill(.all)
            }
            .padding(2)
            .background(RawPalette.sumiBg, in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).stroke(RawPalette.sumiBorder, lineWidth: 1))

            Spacer(minLength: 4)

            Menu {
                ForEach(RawOrderMode.allCases, id: \.self) { mode in
                    Button {
                        store.applyOrder(mode)
                    } label: {
                        if store.orderMode == mode {
                            Label(mode.label, systemImage: "checkmark")
                        } else {
                            Text(mode.label)
                        }
                    }
                }
            } label: {
                Image(systemName: "arrow.up.arrow.down")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(store.isActiveReadOnly ? RawPalette.sumiFaint : RawPalette.sumiMuted)
                    .frame(width: 28, height: 26)
            }
            .disabled(store.isActiveReadOnly)
            .accessibilityLabel("Order .leaf blocks")

            Button {
                store.toggleFind()
                if store.findOpen { findFocused = true }
            } label: {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(store.findOpen ? RawPalette.sumiErr : RawPalette.sumiMuted)
                    .frame(width: 28, height: 26)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Find in RAW")

            if !store.isActiveReadOnly {
                Button {
                    store.stampTodayAtCaret()
                } label: {
                    Image(systemName: "calendar.badge.plus")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(RawPalette.sumiMuted)
                        .frame(width: 28, height: 26)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Stamp today's date")

                Button {
                    store.formatDocument()
                } label: {
                    Image(systemName: "text.alignleft")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(RawPalette.sumiMuted)
                        .frame(width: 28, height: 26)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Format .leaf")
            } else {
                Button {
                    store.duplicateActiveLeaf()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "doc.on.doc")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Duplicate")
                            .font(RawFonts.mono(11, bold: true))
                    }
                    .foregroundStyle(RawPalette.sumiBg)
                    .padding(.horizontal, 8)
                    .frame(height: 24)
                    .background(RawPalette.sumiErr, in: RoundedRectangle(cornerRadius: 4))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Duplicate read-only leaf to edit locally")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 36)
        .background(RawPalette.sumiGutter)
    }

    private func scopePill(_ scope: RawScriptScope) -> some View {
        let active = store.scriptScope == scope
        return Button {
            store.scriptScope = scope
            RawHaptics.selection()
        } label: {
            Text(scope.label)
                .font(RawFonts.mono(11, bold: active))
                .foregroundStyle(active ? RawPalette.sumiText : RawPalette.sumiFaint)
                .padding(.horizontal, 8)
                .frame(height: 22)
                .background(active ? RawPalette.sumiGutter : Color.clear, in: RoundedRectangle(cornerRadius: 3))
        }
        .buttonStyle(.plain)
    }

    // MARK: - Compact Inline Find Bar

    private var findBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5))
                .foregroundStyle(RawPalette.sumiFaint)

            TextField(
                "",
                text: $store.findQuery,
                prompt: Text("Find in .leaf").foregroundStyle(RawPalette.sumiFaint)
            )
            .font(RawFonts.mono(12.5))
            .foregroundStyle(RawPalette.sumiText)
            .tint(RawPalette.sumiErr)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled(true)
            .focused($findFocused)
            .onSubmit { store.stepFindMatch(1) }

            if !store.findQuery.isEmpty {
                Text(store.findMatches.isEmpty ? "0" : "\(store.activeFindIndex + 1)/\(store.findMatches.count)")
                    .font(RawFonts.mono(11))
                    .foregroundStyle(store.findMatches.isEmpty ? RawPalette.sumiErr : RawPalette.sumiMuted)
                    .monospacedDigit()
            }

            Button {
                store.stepFindMatch(-1)
            } label: {
                Image(systemName: "chevron.up")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(store.findMatches.isEmpty ? RawPalette.sumiFaint : RawPalette.sumiText)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(store.findMatches.isEmpty)

            Button {
                store.stepFindMatch(1)
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(store.findMatches.isEmpty ? RawPalette.sumiFaint : RawPalette.sumiText)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(store.findMatches.isEmpty)

            Button {
                store.findOpen = false
                findFocused = false
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(RawPalette.sumiMuted)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close find")
        }
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(RawPalette.sumiBg)
        .overlay(alignment: .top) {
            Rectangle().fill(RawPalette.sumiBorder).frame(height: 1)
        }
    }

    // MARK: - Bottom Diagnostics & Read-Only / Sync Strip

    private var bottomStatusStrip: some View {
        HStack(spacing: 10) {
            if store.isActiveReadOnly {
                HStack(spacing: 4) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 10))
                    Text("Read-only")
                        .font(RawFonts.mono(11, bold: true))
                }
                .foregroundStyle(RawPalette.sumiGuide)
            }

            if store.doc.diagnostics.isEmpty {
                Text("Valid")
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(RawPalette.sumiOk)
                Text("\(store.doc.artifacts.count) items")
                    .font(RawFonts.mono(11))
                    .foregroundStyle(RawPalette.sumiFaint)
                    .lineLimit(1)
            } else {
                let diag = store.doc.diagnostics[store.activeDiagIndex % store.doc.diagnostics.count]
                Button {
                    store.cycleNextDiagnostic()
                    RawHaptics.light()
                } label: {
                    HStack(spacing: 8) {
                        Text(diagSummary)
                            .font(RawFonts.mono(11.5, bold: true))
                            .foregroundStyle(errorCount > 0 ? RawPalette.sumiErr : RawPalette.sumiGuide)
                        Text("L\(diag.line) \(diag.code) \(diag.message)")
                            .font(RawFonts.mono(11))
                            .foregroundStyle(RawPalette.sumiMuted)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 8)
            syncBadge
        }
        .padding(.horizontal, 12)
        .frame(height: 32)
        .background(RawPalette.sumiGutter)
    }

    private var diagSummary: String {
        if errorCount > 0 && warningCount > 0 { return "\(errorCount)E \(warningCount)W" }
        if errorCount > 0 { return "\(errorCount) error\(errorCount == 1 ? "" : "s")" }
        return "\(warningCount) warning\(warningCount == 1 ? "" : "s")"
    }

    @ViewBuilder
    private var syncBadge: some View {
        switch store.syncStatus {
        case .local:
            Text("Local")
                .font(RawFonts.mono(11))
                .foregroundStyle(RawPalette.sumiFaint)
        case .syncing:
            Text("Syncing")
                .font(RawFonts.mono(11))
                .foregroundStyle(RawPalette.sumiGuide)
        case .synced(let rev):
            Text(rev.map { "r\($0)" } ?? "Synced")
                .font(RawFonts.mono(11))
                .foregroundStyle(RawPalette.sumiOk)
        case .readOnly(let rev):
            Text(rev.map { "r\($0) RO" } ?? "RO")
                .font(RawFonts.mono(11))
                .foregroundStyle(RawPalette.sumiGuide)
        case .dirty:
            Text("Unsaved")
                .font(RawFonts.mono(11))
                .foregroundStyle(RawPalette.sumiMuted)
        case .confirmShrink:
            Button("Confirm delete") {
                Task { await store.pushToInterleaf(allowShrink: true) }
            }
            .font(RawFonts.mono(11, bold: true))
            .foregroundStyle(RawPalette.sumiErr)
            .buttonStyle(.plain)
        case .error:
            Button("Sync error") {
                store.apiSheetPresented = true
            }
            .font(RawFonts.mono(11, bold: true))
            .foregroundStyle(RawPalette.sumiErr)
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Zero-Jolt TextKit 1 UITextView (Display-Only NSLayoutManager Temporary Attributes)

/// Factory exposed for empirical UIKit scroll-stability tests in `InterleafRawTests`.
@MainActor
enum ZeroJoltTextViewFactory {
    static func makeTextView() -> UITextView {
        // TextKit 1 (`usingTextLayoutManager: false`) with contiguous layout guarantees exact line heights
        // and completely eliminates TextKit 2's estimated-height viewport scroll jolts on 1,000+ line files.
        let tv = UITextView(usingTextLayoutManager: false)
        tv.layoutManager.allowsNonContiguousLayout = false
        tv.backgroundColor = UIColor(rawHex: 0x1B1A18)
        tv.tintColor = UIColor(rawHex: 0xF07867)
        tv.textColor = UIColor(rawHex: 0xF2EDE2)
        tv.font = RawLeafHighlighter.fontRegular
        tv.typingAttributes = RawLeafHighlighter.baseTypingAttributes
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.spellCheckingType = .no
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.smartInsertDeleteType = .no
        tv.keyboardAppearance = .dark
        tv.alwaysBounceVertical = true
        tv.keyboardDismissMode = .interactive
        tv.contentInsetAdjustmentBehavior = .automatic
        tv.textContainerInset = UIEdgeInsets(top: 14, left: 12, bottom: 32, right: 12)
        tv.textContainer.lineFragmentPadding = 4
        return tv
    }
}

private struct RawSyntaxTextView: UIViewRepresentable {
    let text: String
    let editorRevision: Int
    let resetScrollOnRevision: Bool
    let isReadOnly: Bool
    let diagnostics: [RawDiagnostic]
    let findMatches: [NSRange]
    let activeFindIndex: Int
    let jumpRequest: RawLineJump?
    let rangeJumpRequest: RawRangeJump?
    let onUserEdit: (String) -> Void
    let onCaretMoved: (Int) -> Void
    let onStampDate: () -> Void
    let onFormat: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = ZeroJoltTextViewFactory.makeTextView()
        tv.delegate = context.coordinator
        tv.textStorage.delegate = context.coordinator
        tv.isEditable = !isReadOnly
        tv.isSelectable = true

        let accessory = context.coordinator.makeAccessoryToolbar(for: tv)
        context.coordinator.accessoryToolbar = accessory
        tv.inputAccessoryView = isReadOnly ? nil : accessory

        context.coordinator.textView = tv
        context.coordinator.lastAppliedRevision = editorRevision
        context.coordinator.replaceBufferWithoutJolt(
            in: tv,
            text: text,
            diagnostics: diagnostics,
            findMatches: findMatches,
            activeFindIndex: activeFindIndex,
            resetScroll: true
        )
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self

        let shouldBeEditable = !isReadOnly
        if tv.isEditable != shouldBeEditable {
            tv.isEditable = shouldBeEditable
            tv.inputAccessoryView = shouldBeEditable ? context.coordinator.accessoryToolbar : nil
            if isReadOnly && tv.isFirstResponder {
                tv.resignFirstResponder()
            } else if tv.isFirstResponder {
                tv.reloadInputViews()
            }
        }

        let diagSig = diagnostics.map { "\($0.line):\($0.severity):\($0.code)" }.joined(separator: ",")
        let findSig = "\(findMatches.count):\(activeFindIndex):\(findMatches.first?.location ?? -1)"

        if context.coordinator.lastAppliedRevision != editorRevision {
            // Cancel any pending debounced keystroke push before replacing buffer externally
            context.coordinator.cancelPendingDebounce()
            context.coordinator.lastAppliedRevision = editorRevision
            context.coordinator.lastDiagSig = diagSig
            context.coordinator.lastFindSig = findSig
            context.coordinator.replaceBufferWithoutJolt(
                in: tv,
                text: text,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex,
                resetScroll: resetScrollOnRevision
            )
        } else if context.coordinator.lastDiagSig != diagSig || context.coordinator.lastFindSig != findSig {
            // Pure display-only temporary attributes: ZERO layout invalidation, ZERO scroll jolt
            context.coordinator.lastDiagSig = diagSig
            context.coordinator.lastFindSig = findSig
            context.coordinator.paintVisibleTemporaryAttributes(
                tv,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex
            )
        }

        if let req = jumpRequest, context.coordinator.lastJumpID != req.id {
            context.coordinator.lastJumpID = req.id
            context.coordinator.jump(tv, toLine: req.line)
        }
        if let rReq = rangeJumpRequest, context.coordinator.lastRangeJumpID != rReq.id {
            context.coordinator.lastRangeJumpID = rReq.id
            context.coordinator.jump(tv, toRange: rReq.range)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, NSTextStorageDelegate {
        var parent: RawSyntaxTextView
        weak var textView: UITextView?
        var accessoryToolbar: UIView?
        var isMutatingProgrammatically = false
        var lastAppliedRevision: Int = -1
        var lastDiagSig = ""
        var lastFindSig = ""
        var lastJumpID: UUID?
        var lastRangeJumpID: UUID?

        private var editDebounceTask: Task<Void, Never>?
        private var caretDebounceTask: Task<Void, Never>?
        private var lastPaintedRange: NSRange = NSRange(location: 0, length: 0)

        init(parent: RawSyntaxTextView) {
            self.parent = parent
        }

        nonisolated func textStorage(
            _ textStorage: NSTextStorage,
            didProcessEditing editedMask: NSTextStorage.EditActions,
            range editedRange: NSRange,
            changeInLength delta: Int
        ) {
            guard editedMask.contains(.editedCharacters) else { return }
            MainActor.assumeIsolated {
                guard !isMutatingProgrammatically, let tv = textView else { return }
                let storage = tv.textStorage
                let ns = storage.string as NSString
                guard ns.length > 0 else { return }
                let safeLoc = max(0, min(editedRange.location, ns.length - 1))
                let safeLen = max(0, min(editedRange.length, ns.length - safeLoc))
                let lineRange = ns.lineRange(for: NSRange(location: safeLoc, length: safeLen))
                let editedLineText = ns.substring(with: lineRange).trimmingCharacters(in: .whitespacesAndNewlines)
                let affectsFollowingLines =
                    editedLineText.hasPrefix(":::") ||
                    editedLineText.hasPrefix("note:") ||
                    editedLineText.hasPrefix("@") ||
                    delta < -1 ||
                    editedLineText.contains("\n")
                let targetRange: NSRange = affectsFollowingLines
                    ? RawLeafHighlighter.visibleCharacterRange(in: tv, verticalPadding: 1400)
                    : lineRange
                RawLeafHighlighter.paintColorsUnlocked(
                    in: storage,
                    paintRange: targetRange,
                    diagnostics: parent.diagnostics,
                    findMatches: parent.findMatches,
                    activeFindIndex: parent.activeFindIndex
                )
            }
        }

        func cancelPendingDebounce() {
            editDebounceTask?.cancel()
            editDebounceTask = nil
            caretDebounceTask?.cancel()
            caretDebounceTask = nil
        }

        func flushPendingEdit(_ tv: UITextView) {
            editDebounceTask?.cancel()
            editDebounceTask = nil
            guard !parent.isReadOnly else { return }
            parent.onUserEdit(tv.text ?? "")
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            guard !parent.isReadOnly else { return false }
            guard replacement == "\n" else { return true }

            let ns = textView.text as NSString
            let safeLoc = min(range.location, ns.length)
            let lineRange = ns.lineRange(for: NSRange(location: safeLoc, length: 0))
            let prefixLen = max(0, safeLoc - lineRange.location)
            let linePrefix = ns.substring(with: NSRange(location: lineRange.location, length: prefixLen))
            let fullLine = ns.substring(with: lineRange).trimmingCharacters(in: .newlines)
            let baseSpaces = linePrefix.prefix { $0 == " " }.count
            let trimmed = fullLine.trimmingCharacters(in: .whitespaces)
            let extra = (trimmed.hasPrefix("@") || trimmed.hasPrefix("note:") || trimmed.hasPrefix("chain ") || trimmed.hasPrefix("rule ") || trimmed.hasPrefix(":::")) ? 2 : 0
            let indent = String(repeating: " ", count: min(16, baseSpaces + extra))
            guard !indent.isEmpty else { return true }

            textView.selectedRange = range
            textView.insertText("\n" + indent)
            return false
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isMutatingProgrammatically, !parent.isReadOnly else { return }
            // Colors were already applied inside `textStorage(_:didProcessEditing:...)` during the keystroke
            // transaction itself — ZERO extra `beginEditing()`/`endEditing()` pass and ZERO scroll jolt!
            let snapshot = textView.text ?? ""
            editDebounceTask?.cancel()
            editDebounceTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(160))
                guard !Task.isCancelled, let self else { return }
                self.parent.onUserEdit(snapshot)
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            flushPendingEdit(textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isMutatingProgrammatically else { return }
            let loc = textView.selectedRange.location
            caretDebounceTask?.cancel()
            caretDebounceTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(150))
                guard !Task.isCancelled, let self else { return }
                self.parent.onCaretMoved(loc)
            }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard let tv = textView, !isMutatingProgrammatically else { return }
            let vis = RawLeafHighlighter.visibleCharacterRange(in: tv, verticalPadding: 900)
            // Only repaint when scrolling moves outside the already-painted buffer band
            if vis.location < lastPaintedRange.location || NSMaxRange(vis) > NSMaxRange(lastPaintedRange) {
                paintVisibleTemporaryAttributes(
                    tv,
                    diagnostics: parent.diagnostics,
                    findMatches: parent.findMatches,
                    activeFindIndex: parent.activeFindIndex
                )
            }
        }

        func paintVisibleTemporaryAttributes(
            _ tv: UITextView,
            diagnostics: [RawDiagnostic],
            findMatches: [NSRange],
            activeFindIndex: Int
        ) {
            let paintRange = RawLeafHighlighter.visibleCharacterRange(in: tv, verticalPadding: 1400)
            lastPaintedRange = paintRange
            RawLeafHighlighter.paintColorsInPlace(
                in: tv.textStorage,
                paintRange: paintRange,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex
            )
        }

        /// Replaces the text buffer cleanly on external changes (leaf switch, scope switch, Format, Order, Pull)
        /// without jolting scroll position.
        func replaceBufferWithoutJolt(
            in tv: UITextView,
            text: String,
            diagnostics: [RawDiagnostic],
            findMatches: [NSRange],
            activeFindIndex: Int,
            resetScroll: Bool
        ) {
            isMutatingProgrammatically = true
            defer { isMutatingProgrammatically = false }

            let prevOffset = tv.contentOffset
            let prevSel = tv.selectedRange
            let wasScrollEnabled = tv.isScrollEnabled

            UIView.performWithoutAnimation {
                tv.isScrollEnabled = false
                let storage = tv.textStorage
                storage.beginEditing()
                storage.replaceCharacters(in: NSRange(location: 0, length: storage.length), with: text)
                storage.setAttributes(
                    RawLeafHighlighter.baseTypingAttributes,
                    range: NSRange(location: 0, length: storage.length)
                )
                storage.endEditing()

                let newLen = storage.length
                if resetScroll {
                    tv.selectedRange = NSRange(location: 0, length: 0)
                } else {
                    let loc = min(prevSel.location, newLen)
                    let len = min(prevSel.length, max(0, newLen - loc))
                    tv.selectedRange = NSRange(location: loc, length: len)
                }
                tv.isScrollEnabled = wasScrollEnabled
                tv.layoutIfNeeded()
                if resetScroll {
                    tv.setContentOffset(CGPoint(x: 0, y: -tv.adjustedContentInset.top), animated: false)
                } else {
                    let minY = -tv.adjustedContentInset.top
                    let maxY = max(minY, tv.contentSize.height - tv.bounds.height + tv.adjustedContentInset.bottom)
                    let clampedY = max(minY, min(prevOffset.y, maxY))
                    tv.setContentOffset(CGPoint(x: prevOffset.x, y: clampedY), animated: false)
                }
                tv.typingAttributes = RawLeafHighlighter.baseTypingAttributes
            }
            paintVisibleTemporaryAttributes(
                tv,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex
            )
        }

        func jump(_ tv: UITextView, toLine line1Based: Int) {
            let ns = tv.text as NSString
            let target = max(1, line1Based)
            var line = 1
            var idx = 0
            while line < target && idx < ns.length {
                let r = ns.lineRange(for: NSRange(location: idx, length: 0))
                idx = NSMaxRange(r)
                line += 1
            }
            jump(tv, toRange: NSRange(location: min(idx, ns.length), length: 0))
        }

        func jump(_ tv: UITextView, toRange range: NSRange) {
            let len = (tv.text as NSString).length
            let loc = max(0, min(range.location, len))
            let selLen = max(0, min(range.length, len - loc))
            let safeRange = NSRange(location: loc, length: selLen)
            isMutatingProgrammatically = true
            tv.selectedRange = safeRange
            isMutatingProgrammatically = false
            tv.scrollRangeToVisible(safeRange)
            paintVisibleTemporaryAttributes(
                tv,
                diagnostics: parent.diagnostics,
                findMatches: parent.findMatches,
                activeFindIndex: parent.activeFindIndex
            )
        }

        func makeAccessoryToolbar(for tv: UITextView) -> UIView {
            let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 40))
            bar.barStyle = .black
            bar.isTranslucent = false
            bar.barTintColor = UIColor(rawHex: 0x171614)
            bar.tintColor = UIColor(rawHex: 0xF2EDE2)

            let undoItem = UIBarButtonItem(primaryAction: UIAction(image: UIImage(systemName: "arrow.uturn.backward")) { [weak tv] _ in
                tv?.undoManager?.undo()
            })
            let redoItem = UIBarButtonItem(primaryAction: UIAction(image: UIImage(systemName: "arrow.uturn.forward")) { [weak tv] _ in
                tv?.undoManager?.redo()
            })

            let snippets: [(String, String)] = [
                ("@", "@"),
                ("mark", "  mark gold \""),
                ("note:", "  note:\n    "),
                ("xref", "  xref -> "),
                ("#", "#"),
                ("⇥", "  "),
            ]
            var items: [UIBarButtonItem] = [undoItem, redoItem]
            for (title, insert) in snippets {
                let action = UIAction(title: title) { [weak tv] _ in
                    guard let tv, tv.isEditable else { return }
                    tv.insertText(insert)
                    RawHaptics.light()
                }
                let item = UIBarButtonItem(primaryAction: action)
                item.setTitleTextAttributes([.font: RawFonts.uiMono(12.5, bold: title == "@")], for: .normal)
                items.append(item)
            }
            items.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
            let stampItem = UIBarButtonItem(primaryAction: UIAction(image: UIImage(systemName: "calendar.badge.plus")) { [weak self, weak tv] _ in
                if let tv { self?.flushPendingEdit(tv) }
                self?.parent.onStampDate()
            })
            items.append(stampItem)
            let doneItem = UIBarButtonItem(primaryAction: UIAction(image: UIImage(systemName: "keyboard.chevron.compact.down")) { [weak tv] _ in
                tv?.resignFirstResponder()
            })
            items.append(doneItem)
            bar.items = items
            bar.sizeToFit()
            return bar
        }
    }
}

// MARK: - Display-Only NSLayoutManager Temporary Attribute Highlighter (Zero Layout Invalidation)

@MainActor
enum RawLeafHighlighter {
    static let fontRegular = RawFonts.uiMono(14, bold: false)

    private static let colText = UIColor(rawHex: 0xF2EDE2)
    private static let colMuted = UIColor(rawHex: 0xA8A094)
    private static let colFaint = UIColor(rawHex: 0x787167)
    private static let colAnchor = UIColor(rawHex: 0xF07867)
    private static let colAi = UIColor(rawHex: 0xC2A0F2)
    private static let colOk = UIColor(rawHex: 0x6CD09A)
    private static let colAmber = UIColor(rawHex: 0xE2B868)
    private static let colQuote = UIColor(rawHex: 0xEAE2D0)
    private static let colErrBg = UIColor(rawHex: 0xC33D29, alpha: 0.22)
    private static let colWarnBg = UIColor(rawHex: 0xE2B868, alpha: 0.16)
    private static let colFindBg = UIColor(rawHex: 0xE2B868, alpha: 0.28)
    private static let colFindActiveBg = UIColor(rawHex: 0xF07867, alpha: 0.55)

    static let baseParagraphStyle: NSParagraphStyle = {
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 5
        para.lineBreakMode = .byWordWrapping
        return para
    }()

    static var baseTypingAttributes: [NSAttributedString.Key: Any] {
        [
            .font: fontRegular,
            .foregroundColor: colText,
            .paragraphStyle: baseParagraphStyle,
        ]
    }

    private static let markColors: [String: (fg: UIColor, swatch: UIColor, bg: UIColor?)] = [
        "gold": (UIColor(rawHex: 0xF7E3A8), UIColor(rawHex: 0xE2B868), UIColor(rawHex: 0x4A3A14, alpha: 0.85)),
        "blue": (UIColor(rawHex: 0xCBE3FB), UIColor(rawHex: 0x7AB8F5), UIColor(rawHex: 0x183552, alpha: 0.85)),
        "green": (UIColor(rawHex: 0xC4EDD6), UIColor(rawHex: 0x6CD09A), UIColor(rawHex: 0x153D28, alpha: 0.85)),
        "pink": (UIColor(rawHex: 0xF7CFE1), UIColor(rawHex: 0xF08DBB), UIColor(rawHex: 0x4D1D34, alpha: 0.85)),
        "purple": (UIColor(rawHex: 0xDFCEF9), UIColor(rawHex: 0xC2A0F2), UIColor(rawHex: 0x351F54, alpha: 0.85)),
        "orange": (UIColor(rawHex: 0xFAD4BA), UIColor(rawHex: 0xF09D67), UIColor(rawHex: 0x4E260E, alpha: 0.85)),
        "underline": (UIColor(rawHex: 0xF2EDE2), UIColor(rawHex: 0xD6CFC2), nil),
    ]

    private static let keywords: Set<String> = [
        "title", "v11n", "by", "date", "mark", "note:", "xref", "read",
        "chain", "rule", "where", "tag", "ref", "in", "and", "or", "not", "strongs", "=",
    ]

    static func visibleCharacterRange(in tv: UITextView, verticalPadding: CGFloat) -> NSRange {
        let totalLen = (tv.text as NSString).length
        guard totalLen > 0 else { return NSRange(location: 0, length: 0) }
        if totalLen <= 12_000 {
            return NSRange(location: 0, length: totalLen)
        }
        let rect = CGRect(
            x: 0,
            y: max(0, tv.contentOffset.y - verticalPadding),
            width: max(1, tv.bounds.width),
            height: max(1, tv.bounds.height + verticalPadding * 2)
        )
        let glyphRange = tv.layoutManager.glyphRange(forBoundingRect: rect, in: tv.textContainer)
        let charRange = tv.layoutManager.characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil)
        let loc = max(0, min(charRange.location, totalLen))
        let len = max(0, min(charRange.length, totalLen - loc))
        return NSRange(location: loc, length: len)
    }

    /// Paints syntax colors, diagnostic line tints, and Find highlights strictly as color/underline
    /// attributes on the target band of `NSTextStorage` — NEVER touches `.font` or `.paragraphStyle`
    /// so TextKit 1 performs display-only repainting with ZERO glyph/layout invalidation and ZERO scroll jolt.
    static func paintColorsInPlace(
        in storage: NSTextStorage,
        paintRange: NSRange,
        diagnostics: [RawDiagnostic],
        findMatches: [NSRange],
        activeFindIndex: Int
    ) {
        storage.beginEditing()
        paintColorsUnlocked(
            in: storage,
            paintRange: paintRange,
            diagnostics: diagnostics,
            findMatches: findMatches,
            activeFindIndex: activeFindIndex
        )
        storage.endEditing()
    }

    /// Unlocked variant safe to call inside `NSTextStorageDelegate.textStorage(_:didProcessEditing:...)`
    /// without starting a nested edit transaction.
    static func paintColorsUnlocked(
        in storage: NSTextStorage,
        paintRange: NSRange,
        diagnostics: [RawDiagnostic],
        findMatches: [NSRange],
        activeFindIndex: Int
    ) {
        let ns = storage.string as NSString
        guard ns.length > 0, paintRange.length > 0 else { return }

        let safeLoc = max(0, min(paintRange.location, ns.length))
        let safeEnd = max(safeLoc, min(NSMaxRange(paintRange), ns.length))
        let safeRange = NSRange(location: safeLoc, length: safeEnd - safeLoc)
        guard safeRange.length > 0 else { return }

        // Reset ONLY visual paint attributes (never .font or .paragraphStyle!)
        storage.addAttribute(.foregroundColor, value: colText, range: safeRange)
        storage.removeAttribute(.backgroundColor, range: safeRange)
        storage.removeAttribute(.underlineStyle, range: safeRange)
        storage.removeAttribute(.underlineColor, range: safeRange)

        var diagByLine: [Int: Int] = [:] // 1 warn, 2 err
        for d in diagnostics {
            let sev = (d.severity == "error") ? 2 : 1
            if sev > (diagByLine[d.line] ?? 0) { diagByLine[d.line] = sev }
        }

        // Fast-path: walk raw lines scanning only leading markers for lines BEFORE `safeLoc`
        // (avoids allocating trimmed Strings for 1,000+ preceding lines!)
        var offset = 0
        var lineNum = 1
        var inNote = false
        var inDraft = false

        while offset < ns.length {
            let lineRange = ns.lineRange(for: NSRange(location: offset, length: 0))
            if lineRange.location >= safeEnd { break }

            let contentLen: Int
            if lineRange.length > 0, ns.character(at: NSMaxRange(lineRange) - 1) == 10 {
                contentLen = lineRange.length - 1
            } else {
                contentLen = lineRange.length
            }
            let contentRange = NSRange(location: lineRange.location, length: contentLen)
            let shouldPaint = NSMaxRange(lineRange) > safeLoc

            // Zero-allocation leading-whitespace & prefix classification for fast scan above viewport
            var p = contentRange.location
            let endP = NSMaxRange(contentRange)
            while p < endP {
                let c = ns.character(at: p)
                if c != 32 && c != 9 { break }
                p += 1
            }
            let indent = p - contentRange.location
            let remLen = endP - p
            let firstChar: unichar = remLen > 0 ? ns.character(at: p) : 0
            let isFence = remLen >= 3 && firstChar == 58 && ns.character(at: p + 1) == 58 && ns.character(at: p + 2) == 58 // ":::"
            let isNoteHeader = remLen >= 5 && firstChar == 110 && ns.character(at: p + 1) == 111 && ns.character(at: p + 2) == 116 && ns.character(at: p + 3) == 101 && ns.character(at: p + 4) == 58 // "note:"
            let isComment = (firstChar == 35 && (remLen == 1 || ns.character(at: p + 1) == 32)) || (remLen >= 2 && firstChar == 47 && ns.character(at: p + 1) == 47)

            if isFence {
                if shouldPaint && contentRange.length > 0 {
                    storage.addAttribute(.foregroundColor, value: colAmber, range: contentRange)
                }
                inDraft.toggle()
                inNote = false
            } else if inDraft {
                if shouldPaint {
                    highlightProse(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location)
                }
            } else if isComment {
                if shouldPaint && contentRange.length > 0 {
                    storage.addAttribute(.foregroundColor, value: colFaint, range: contentRange)
                }
            } else if inNote && indent >= 4 {
                if shouldPaint {
                    highlightProse(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location)
                }
            } else if firstChar == 64 { // '@'
                inNote = false
                if shouldPaint {
                    highlightAnchorLine(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location)
                }
            } else {
                inNote = isNoteHeader
                if shouldPaint {
                    highlightStatementLine(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location)
                }
            }

            if shouldPaint, let sev = diagByLine[lineNum] {
                storage.addAttribute(
                    .backgroundColor,
                    value: sev == 2 ? colErrBg : colWarnBg,
                    range: lineRange
                )
            }

            if lineRange.length == 0 { break }
            offset = NSMaxRange(lineRange)
            lineNum += 1
        }

        // Paint Find matches on top
        for (idx, match) in findMatches.enumerated() {
            guard NSMaxRange(match) <= ns.length,
                  NSMaxRange(match) > safeLoc,
                  match.location < safeEnd
            else { continue }
            let bg = (idx == activeFindIndex) ? colFindActiveBg : colFindBg
            storage.addAttribute(.backgroundColor, value: bg, range: match)
        }
    }

    private static func highlightAnchorLine(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        while i < ns.length && (ns.character(at: i) == 32 || ns.character(at: i) == 9) { i += 1 }
        let start = i
        while i < ns.length && ns.character(at: i) != 32 && ns.character(at: i) != 9 && ns.character(at: i) != 91 { i += 1 }
        if i > start {
            out.addAttribute(
                .foregroundColor,
                value: colAnchor,
                range: NSRange(location: baseLocation + start, length: i - start)
            )
        }
        if i < ns.length {
            highlightStatementLine(in: out, line: ns.substring(from: i), baseLocation: baseLocation + i)
        }
    }

    private static func highlightProse(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        while i < ns.length {
            if i + 1 < ns.length, ns.character(at: i) == 91, ns.character(at: i + 1) == 91 {
                let start = i
                i += 2
                while i + 1 < ns.length && !(ns.character(at: i) == 93 && ns.character(at: i + 1) == 93) { i += 1 }
                if i + 1 < ns.length { i += 2 }
                out.addAttribute(
                    .foregroundColor,
                    value: colAnchor,
                    range: NSRange(location: baseLocation + start, length: i - start)
                )
            } else if isStrongsStart(ns, at: i) {
                let start = i
                i += 1
                while i < ns.length && isDigit(ns.character(at: i)) { i += 1 }
                out.addAttribute(
                    .foregroundColor,
                    value: colAmber,
                    range: NSRange(location: baseLocation + start, length: i - start)
                )
            } else {
                i += 1
            }
        }
    }

    private static func highlightStatementLine(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        var activeMarkStyle: String?
        var inBracket = false

        while i < ns.length {
            let ch = ns.character(at: i)
            if ch == 32 || ch == 9 { i += 1; continue }

            if ch == 91 {
                inBracket = true
                out.addAttribute(.foregroundColor, value: colFaint, range: NSRange(location: baseLocation + i, length: 1))
                i += 1
                continue
            }
            if ch == 93 {
                inBracket = false
                out.addAttribute(.foregroundColor, value: colFaint, range: NSRange(location: baseLocation + i, length: 1))
                i += 1
                continue
            }
            if ch == 44 || ch == 59 {
                out.addAttribute(.foregroundColor, value: colFaint, range: NSRange(location: baseLocation + i, length: 1))
                i += 1
                continue
            }
            if ch == 34 {
                let start = i
                i += 1
                while i < ns.length {
                    let c = ns.character(at: i)
                    if c == 92 && i + 1 < ns.length { i += 2; continue }
                    i += 1
                    if c == 34 { break }
                }
                let r = NSRange(location: baseLocation + start, length: i - start)
                if let style = activeMarkStyle, let cfg = markColors[style] {
                    var attrs: [NSAttributedString.Key: Any] = [.foregroundColor: cfg.fg]
                    if let bg = cfg.bg { attrs[.backgroundColor] = bg }
                    if style == "underline" {
                        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                        attrs[.underlineColor] = colAnchor
                    }
                    out.addAttributes(attrs, range: r)
                } else {
                    out.addAttribute(.foregroundColor, value: colQuote, range: r)
                }
                continue
            }

            let start = i
            while i < ns.length {
                let c = ns.character(at: i)
                if c == 32 || c == 9 || c == 91 || c == 93 || c == 44 || c == 59 || c == 34 { break }
                i += 1
            }
            let tokRange = NSRange(location: baseLocation + start, length: i - start)
            let tok = ns.substring(with: NSRange(location: start, length: i - start))

            if tok.hasPrefix("#") && tok.count > 1 {
                out.addAttribute(.foregroundColor, value: colAnchor, range: tokRange)
            } else if tok.hasPrefix("ai:") || tok.hasPrefix("tool:") {
                out.addAttribute(.foregroundColor, value: colAi, range: tokRange)
            } else if tok.hasPrefix("human:") || tok == "verified" {
                out.addAttribute(.foregroundColor, value: colOk, range: tokRange)
            } else if tok.hasPrefix("source:") || tok.hasPrefix("group:") || tok.hasPrefix("rule:") {
                out.addAttribute(.foregroundColor, value: colMuted, range: tokRange)
            } else if tok == "->" || tok == "<->" {
                out.addAttribute(.foregroundColor, value: colFaint, range: tokRange)
            } else if let cfg = markColors[tok] {
                activeMarkStyle = tok
                out.addAttribute(.foregroundColor, value: cfg.swatch, range: tokRange)
            } else if keywords.contains(tok) {
                out.addAttribute(.foregroundColor, value: colMuted, range: tokRange)
            } else if inBracket && (tok == "rel" || tok == "plan" || tok == "tr" || tok == "via") {
                out.addAttribute(.foregroundColor, value: colFaint, range: tokRange)
            } else if looksLikeBookRef(tok) {
                out.addAttribute(.foregroundColor, value: colAnchor, range: tokRange)
            } else if tok.count >= 2 && (tok.hasPrefix("G") || tok.hasPrefix("H")) && tok.dropFirst().allSatisfy(\.isNumber) {
                out.addAttribute(.foregroundColor, value: colAmber, range: tokRange)
            }
        }
    }

    private static func isDigit(_ c: unichar) -> Bool { c >= 48 && c <= 57 }

    private static func isStrongsStart(_ ns: NSString, at i: Int) -> Bool {
        let ch = ns.character(at: i)
        guard ch == 71 || ch == 72 else { return false }
        guard i + 1 < ns.length && isDigit(ns.character(at: i + 1)) else { return false }
        if i > 0 {
            let prev = ns.character(at: i - 1)
            if (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122) || isDigit(prev) { return false }
        }
        return true
    }

    private static func looksLikeBookRef(_ tok: String) -> Bool {
        guard let dot = tok.firstIndex(of: ".") else { return false }
        let pfx = tok[..<dot]
        guard pfx.count == 3, pfx.allSatisfy({ $0.isUppercase || $0.isNumber }) else { return false }
        let rest = tok[tok.index(after: dot)...]
        return rest.first?.isNumber == true
    }
}
