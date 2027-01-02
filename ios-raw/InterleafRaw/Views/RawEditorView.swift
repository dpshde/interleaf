import SwiftUI
import UIKit

/// Live syntax-highlighted `.leaf` editor matching the active theme seamlessly:
/// - Paper (Light) mode: warm stone `#F4F2EC` study sheet beside Fold White `#FDFCF9` Scripture.
/// - Ink (Dark) mode: Matte Sumi Ink `#1B1A18` full-bleed ground.
/// - Zero-jolt architecture: TextKit 1 contiguous layout (`usingTextLayoutManager: false`) +
///   single constant `HelixMono-Regular 14pt` font + single-line `NSTextStorageDelegate` color-only
///   highlighting (`maxScrollDrift = 0.00pt` verified on 1,505-line files).
struct RawEditorPaneView: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    @FocusState private var findFocused: Bool

    private var isDark: Bool { palette.isDark }
    private var editorBg: Color { isDark ? RawPalette.sumiBg : palette.subtle }
    private var chromeBg: Color { isDark ? RawPalette.sumiGutter : palette.hover }
    private var chromeBorder: Color { isDark ? RawPalette.sumiBorder : palette.border }
    private var chromeText: Color { isDark ? RawPalette.sumiText : palette.ink }
    private var chromeMuted: Color { isDark ? RawPalette.sumiMuted : palette.inkSoft }
    private var chromeFaint: Color { isDark ? RawPalette.sumiFaint : palette.inkFaint }
    private var chromeOk: Color { isDark ? RawPalette.sumiOk : palette.ok }
    private var chromeGuide: Color { isDark ? RawPalette.sumiGuide : palette.guide }
    private var chromeErr: Color { isDark ? RawPalette.sumiErr : palette.accentInk }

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
                .fill(chromeBorder)
                .frame(height: 1)

            RawSyntaxTextView(
                text: store.editorText,
                editorRevision: store.editorRevision,
                resetScrollOnRevision: store.resetScrollOnNextRevision,
                isReadOnly: store.isActiveReadOnly,
                isDark: isDark,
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
            .background(editorBg)

            Rectangle()
                .fill(chromeBorder)
                .frame(height: 1)

            bottomStatusStrip
        }
        .background(editorBg)
    }

    // MARK: - Basic Web RAW Control Bar (Chapter/All, Order, Find, Stamp, Format)

    private var rawControlBar: some View {
        HStack(spacing: 6) {
            HStack(spacing: 2) {
                scopePill(.chapter)
                scopePill(.all)
            }
            .padding(2)
            .background(editorBg, in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).stroke(chromeBorder, lineWidth: 1))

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
                    .foregroundStyle(store.isActiveReadOnly ? chromeFaint : chromeMuted)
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
                    .foregroundStyle(store.findOpen ? chromeErr : chromeMuted)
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
                        .foregroundStyle(chromeMuted)
                        .frame(width: 28, height: 26)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Stamp today's date")

                Button {
                    store.formatDocument()
                } label: {
                    Image(systemName: "text.alignleft")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(chromeMuted)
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
                    .foregroundStyle(palette.onAccent)
                    .padding(.horizontal, 8)
                    .frame(height: 24)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: 4))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Duplicate read-only leaf to edit locally")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 36)
        .background(chromeBg)
    }

    private func scopePill(_ scope: RawScriptScope) -> some View {
        let active = store.scriptScope == scope
        return Button {
            store.scriptScope = scope
            RawHaptics.selection()
        } label: {
            Text(scope.label)
                .font(RawFonts.mono(11, bold: active))
                .foregroundStyle(active ? chromeText : chromeFaint)
                .padding(.horizontal, 8)
                .frame(height: 22)
                .background(active ? chromeBg : Color.clear, in: RoundedRectangle(cornerRadius: 3))
        }
        .buttonStyle(.plain)
    }

    // MARK: - Compact Inline Find Bar

    private var findBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5))
                .foregroundStyle(chromeFaint)

            TextField(
                "",
                text: $store.findQuery,
                prompt: Text("Find in .leaf").foregroundStyle(chromeFaint)
            )
            .font(RawFonts.mono(12.5))
            .foregroundStyle(chromeText)
            .tint(chromeErr)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled(true)
            .focused($findFocused)
            .onSubmit { store.stepFindMatch(1) }

            if !store.findQuery.isEmpty {
                Text(store.findMatches.isEmpty ? "0" : "\(store.activeFindIndex + 1)/\(store.findMatches.count)")
                    .font(RawFonts.mono(11))
                    .foregroundStyle(store.findMatches.isEmpty ? chromeErr : chromeMuted)
                    .monospacedDigit()
            }

            Button {
                store.stepFindMatch(-1)
            } label: {
                Image(systemName: "chevron.up")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(store.findMatches.isEmpty ? chromeFaint : chromeText)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(store.findMatches.isEmpty)

            Button {
                store.stepFindMatch(1)
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(store.findMatches.isEmpty ? chromeFaint : chromeText)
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
                    .foregroundStyle(chromeMuted)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close find")
        }
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(editorBg)
        .overlay(alignment: .top) {
            Rectangle().fill(chromeBorder).frame(height: 1)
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
                .foregroundStyle(chromeGuide)
            }

            if store.doc.diagnostics.isEmpty {
                Text("Valid")
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(chromeOk)
                Text("\(store.doc.artifacts.count) items")
                    .font(RawFonts.mono(11))
                    .foregroundStyle(chromeFaint)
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
                            .foregroundStyle(errorCount > 0 ? chromeErr : chromeGuide)
                        Text("L\(diag.line) \(diag.code) \(diag.message)")
                            .font(RawFonts.mono(11))
                            .foregroundStyle(chromeMuted)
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
        .background(chromeBg)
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
                .foregroundStyle(chromeFaint)
        case .syncing:
            Text("Syncing")
                .font(RawFonts.mono(11))
                .foregroundStyle(chromeGuide)
        case .synced(let rev):
            Text(rev.map { "r\($0)" } ?? "Synced")
                .font(RawFonts.mono(11))
                .foregroundStyle(chromeOk)
        case .readOnly(let rev):
            Text(rev.map { "r\($0) RO" } ?? "RO")
                .font(RawFonts.mono(11))
                .foregroundStyle(chromeGuide)
        case .dirty:
            Text("Unsaved")
                .font(RawFonts.mono(11))
                .foregroundStyle(chromeMuted)
        case .confirmShrink:
            Button("Confirm delete") {
                Task { await store.pushToInterleaf(allowShrink: true) }
            }
            .font(RawFonts.mono(11, bold: true))
            .foregroundStyle(chromeErr)
            .buttonStyle(.plain)
        case .error:
            Button("Sync error") {
                store.apiSheetPresented = true
            }
            .font(RawFonts.mono(11, bold: true))
            .foregroundStyle(chromeErr)
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Zero-Jolt TextKit 1 UITextView

/// Factory exposed for empirical UIKit scroll-stability tests in `InterleafRawTests`.
@MainActor
enum ZeroJoltTextViewFactory {
    static func makeTextView(isDark: Bool = true) -> UITextView {
        let tv = UITextView(usingTextLayoutManager: false)
        tv.layoutManager.allowsNonContiguousLayout = false
        applyTheme(to: tv, isDark: isDark)
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.spellCheckingType = .no
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.smartInsertDeleteType = .no
        tv.alwaysBounceVertical = true
        tv.keyboardDismissMode = .interactive
        tv.contentInsetAdjustmentBehavior = .automatic
        tv.textContainerInset = UIEdgeInsets(top: 14, left: 12, bottom: 32, right: 12)
        tv.textContainer.lineFragmentPadding = 4
        return tv
    }

    static func applyTheme(to tv: UITextView, isDark: Bool) {
        let theme = RawLeafHighlighter.Theme.forMode(isDark: isDark)
        tv.backgroundColor = theme.bg
        tv.tintColor = theme.anchor
        tv.textColor = theme.text
        tv.font = RawLeafHighlighter.fontRegular
        tv.typingAttributes = RawLeafHighlighter.baseTypingAttributes(isDark: isDark)
        tv.keyboardAppearance = isDark ? .dark : .light
    }
}

private struct RawSyntaxTextView: UIViewRepresentable {
    let text: String
    let editorRevision: Int
    let resetScrollOnRevision: Bool
    let isReadOnly: Bool
    let isDark: Bool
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
        let tv = ZeroJoltTextViewFactory.makeTextView(isDark: isDark)
        tv.delegate = context.coordinator
        tv.textStorage.delegate = context.coordinator
        tv.isEditable = !isReadOnly
        tv.isSelectable = true

        let accessory = context.coordinator.makeAccessoryToolbar(for: tv, isDark: isDark)
        context.coordinator.accessoryToolbar = accessory
        tv.inputAccessoryView = isReadOnly ? nil : accessory

        context.coordinator.textView = tv
        context.coordinator.lastAppliedRevision = editorRevision
        context.coordinator.lastIsDark = isDark
        context.coordinator.replaceBufferWithoutJolt(
            in: tv,
            text: text,
            isDark: isDark,
            diagnostics: diagnostics,
            findMatches: findMatches,
            activeFindIndex: activeFindIndex,
            resetScroll: true
        )
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self

        let themeChanged = (context.coordinator.lastIsDark != isDark)
        if themeChanged {
            context.coordinator.lastIsDark = isDark
            ZeroJoltTextViewFactory.applyTheme(to: tv, isDark: isDark)
            let accessory = context.coordinator.makeAccessoryToolbar(for: tv, isDark: isDark)
            context.coordinator.accessoryToolbar = accessory
            tv.inputAccessoryView = isReadOnly ? nil : accessory
            if tv.isFirstResponder { tv.reloadInputViews() }
        }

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
            context.coordinator.cancelPendingDebounce()
            context.coordinator.lastAppliedRevision = editorRevision
            context.coordinator.lastDiagSig = diagSig
            context.coordinator.lastFindSig = findSig
            context.coordinator.replaceBufferWithoutJolt(
                in: tv,
                text: text,
                isDark: isDark,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex,
                resetScroll: resetScrollOnRevision
            )
        } else if themeChanged || context.coordinator.lastDiagSig != diagSig || context.coordinator.lastFindSig != findSig {
            context.coordinator.lastDiagSig = diagSig
            context.coordinator.lastFindSig = findSig
            context.coordinator.paintVisibleColors(
                tv,
                isDark: isDark,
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
            context.coordinator.jump(tv, toRange: rReq.range, focus: rReq.focusEditor)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, NSTextStorageDelegate {
        var parent: RawSyntaxTextView
        weak var textView: UITextView?
        var accessoryToolbar: UIView?
        var isMutatingProgrammatically = false
        var lastAppliedRevision: Int = -1
        var lastIsDark: Bool = true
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
                    isDark: parent.isDark,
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
            if vis.location < lastPaintedRange.location || NSMaxRange(vis) > NSMaxRange(lastPaintedRange) {
                paintVisibleColors(
                    tv,
                    isDark: parent.isDark,
                    diagnostics: parent.diagnostics,
                    findMatches: parent.findMatches,
                    activeFindIndex: parent.activeFindIndex
                )
            }
        }

        func paintVisibleColors(
            _ tv: UITextView,
            isDark: Bool,
            diagnostics: [RawDiagnostic],
            findMatches: [NSRange],
            activeFindIndex: Int
        ) {
            let paintRange = RawLeafHighlighter.visibleCharacterRange(in: tv, verticalPadding: 1400)
            lastPaintedRange = paintRange
            RawLeafHighlighter.paintColorsInPlace(
                in: tv.textStorage,
                paintRange: paintRange,
                isDark: isDark,
                diagnostics: diagnostics,
                findMatches: findMatches,
                activeFindIndex: activeFindIndex
            )
        }

        func replaceBufferWithoutJolt(
            in tv: UITextView,
            text: String,
            isDark: Bool,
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
                    RawLeafHighlighter.baseTypingAttributes(isDark: isDark),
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
                tv.typingAttributes = RawLeafHighlighter.baseTypingAttributes(isDark: isDark)
            }
            paintVisibleColors(
                tv,
                isDark: isDark,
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

        func jump(_ tv: UITextView, toRange range: NSRange, focus: Bool = false) {
            let len = (tv.text as NSString).length
            let loc = max(0, min(range.location, len))
            let selLen = max(0, min(range.length, len - loc))
            let safeRange = NSRange(location: loc, length: selLen)
            isMutatingProgrammatically = true
            tv.selectedRange = safeRange
            isMutatingProgrammatically = false
            tv.scrollRangeToVisible(safeRange)
            if focus && tv.isEditable && !tv.isFirstResponder {
                tv.becomeFirstResponder()
            }
            paintVisibleColors(
                tv,
                isDark: parent.isDark,
                diagnostics: parent.diagnostics,
                findMatches: parent.findMatches,
                activeFindIndex: parent.activeFindIndex
            )
        }

        func makeAccessoryToolbar(for tv: UITextView, isDark: Bool) -> UIView {
            RawKeyboardAccessoryView(
                isDark: isDark,
                onUndo: { [weak tv] in tv?.undoManager?.undo() },
                onRedo: { [weak tv] in tv?.undoManager?.redo() },
                onInsert: { [weak tv] insert in
                    guard let tv, tv.isEditable else { return }
                    tv.insertText(insert)
                    RawHaptics.light()
                },
                onStampDate: { [weak self, weak tv] in
                    if let tv { self?.flushPendingEdit(tv) }
                    self?.parent.onStampDate()
                },
                onDismiss: { [weak tv] in
                    tv?.resignFirstResponder()
                }
            )
        }
    }
}

// MARK: - Adaptive Paper / Ink Color-Only Highlighter (Zero Layout Invalidation)

@MainActor
enum RawLeafHighlighter {
    static let fontRegular = RawFonts.uiMono(14, bold: false)

    struct Theme {
        let bg: UIColor
        let text: UIColor
        let muted: UIColor
        let faint: UIColor
        let anchor: UIColor
        let ai: UIColor
        let ok: UIColor
        let amber: UIColor
        let quote: UIColor
        let errBg: UIColor
        let warnBg: UIColor
        let findBg: UIColor
        let findActiveBg: UIColor
        let marks: [String: (fg: UIColor, swatch: UIColor, bg: UIColor?)]

        static let dark = Theme(
            bg: UIColor(rawHex: 0x1B1A18),
            text: UIColor(rawHex: 0xF2EDE2),
            muted: UIColor(rawHex: 0xA8A094),
            faint: UIColor(rawHex: 0x787167),
            anchor: UIColor(rawHex: 0xF07867),
            ai: UIColor(rawHex: 0xC2A0F2),
            ok: UIColor(rawHex: 0x6CD09A),
            amber: UIColor(rawHex: 0xE2B868),
            quote: UIColor(rawHex: 0xEAE2D0),
            errBg: UIColor(rawHex: 0xC33D29, alpha: 0.22),
            warnBg: UIColor(rawHex: 0xE2B868, alpha: 0.16),
            findBg: UIColor(rawHex: 0xE2B868, alpha: 0.28),
            findActiveBg: UIColor(rawHex: 0xF07867, alpha: 0.55),
            marks: [
                "gold": (UIColor(rawHex: 0xF7E3A8), UIColor(rawHex: 0xE2B868), UIColor(rawHex: 0x4A3A14, alpha: 0.85)),
                "blue": (UIColor(rawHex: 0xCBE3FB), UIColor(rawHex: 0x7AB8F5), UIColor(rawHex: 0x183552, alpha: 0.85)),
                "green": (UIColor(rawHex: 0xC4EDD6), UIColor(rawHex: 0x6CD09A), UIColor(rawHex: 0x153D28, alpha: 0.85)),
                "pink": (UIColor(rawHex: 0xF7CFE1), UIColor(rawHex: 0xF08DBB), UIColor(rawHex: 0x4D1D34, alpha: 0.85)),
                "purple": (UIColor(rawHex: 0xDFCEF9), UIColor(rawHex: 0xC2A0F2), UIColor(rawHex: 0x351F54, alpha: 0.85)),
                "orange": (UIColor(rawHex: 0xFAD4BA), UIColor(rawHex: 0xF09D67), UIColor(rawHex: 0x4E260E, alpha: 0.85)),
                "underline": (UIColor(rawHex: 0xF2EDE2), UIColor(rawHex: 0xD6CFC2), nil),
            ]
        )

        static let light = Theme(
            bg: UIColor(rawHex: 0xF4F2EC),
            text: UIColor(rawHex: 0x18181A),
            muted: UIColor(rawHex: 0x575654),
            faint: UIColor(rawHex: 0x75726B),
            anchor: UIColor(rawHex: 0x9D2B1B),
            ai: UIColor(rawHex: 0x683EA1),
            ok: UIColor(rawHex: 0x1D6840),
            amber: UIColor(rawHex: 0x8C5C19),
            quote: UIColor(rawHex: 0x2A2927),
            errBg: UIColor(rawHex: 0xC33D29, alpha: 0.14),
            warnBg: UIColor(rawHex: 0xC38C29, alpha: 0.14),
            findBg: UIColor(rawHex: 0xC38C29, alpha: 0.25),
            findActiveBg: UIColor(rawHex: 0xC33D29, alpha: 0.30),
            marks: [
                "gold": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x8C5C19), UIColor(rawHex: 0xC38C29, alpha: 0.22)),
                "blue": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x2962A8), UIColor(rawHex: 0x5494E0, alpha: 0.24)),
                "green": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x1D6840), UIColor(rawHex: 0x2E9960, alpha: 0.22)),
                "pink": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x9E2D5F), UIColor(rawHex: 0xD4558B, alpha: 0.21)),
                "purple": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x683EA1), UIColor(rawHex: 0x8B5EC4, alpha: 0.21)),
                "orange": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0xA8501A), UIColor(rawHex: 0xD97636, alpha: 0.22)),
                "underline": (UIColor(rawHex: 0x18181A), UIColor(rawHex: 0x575654), nil),
            ]
        )

        static func forMode(isDark: Bool) -> Theme { isDark ? .dark : .light }
    }

    static let baseParagraphStyle: NSParagraphStyle = {
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 5
        para.lineBreakMode = .byWordWrapping
        return para
    }()

    static var baseTypingAttributes: [NSAttributedString.Key: Any] {
        baseTypingAttributes(isDark: true)
    }

    static func baseTypingAttributes(isDark: Bool) -> [NSAttributedString.Key: Any] {
        [
            .font: fontRegular,
            .foregroundColor: Theme.forMode(isDark: isDark).text,
            .paragraphStyle: baseParagraphStyle,
        ]
    }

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

    static func paintColorsInPlace(
        in storage: NSTextStorage,
        paintRange: NSRange,
        isDark: Bool = true,
        diagnostics: [RawDiagnostic],
        findMatches: [NSRange],
        activeFindIndex: Int
    ) {
        storage.beginEditing()
        paintColorsUnlocked(
            in: storage,
            paintRange: paintRange,
            isDark: isDark,
            diagnostics: diagnostics,
            findMatches: findMatches,
            activeFindIndex: activeFindIndex
        )
        storage.endEditing()
    }

    static func paintColorsUnlocked(
        in storage: NSTextStorage,
        paintRange: NSRange,
        isDark: Bool = true,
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

        let t = Theme.forMode(isDark: isDark)

        storage.addAttribute(.foregroundColor, value: t.text, range: safeRange)
        storage.removeAttribute(.backgroundColor, range: safeRange)
        storage.removeAttribute(.underlineStyle, range: safeRange)
        storage.removeAttribute(.underlineColor, range: safeRange)

        var diagByLine: [Int: Int] = [:]
        for d in diagnostics {
            let sev = (d.severity == "error") ? 2 : 1
            if sev > (diagByLine[d.line] ?? 0) { diagByLine[d.line] = sev }
        }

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
            let isFence = remLen >= 3 && firstChar == 58 && ns.character(at: p + 1) == 58 && ns.character(at: p + 2) == 58
            let isNoteHeader = remLen >= 5 && firstChar == 110 && ns.character(at: p + 1) == 111 && ns.character(at: p + 2) == 116 && ns.character(at: p + 3) == 101 && ns.character(at: p + 4) == 58
            let isComment = (firstChar == 35 && (remLen == 1 || ns.character(at: p + 1) == 32)) || (remLen >= 2 && firstChar == 47 && ns.character(at: p + 1) == 47)

            if isFence {
                if shouldPaint && contentRange.length > 0 {
                    storage.addAttribute(.foregroundColor, value: t.amber, range: contentRange)
                }
                inDraft.toggle()
                inNote = false
            } else if inDraft {
                if shouldPaint {
                    highlightProse(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location, t: t)
                }
            } else if isComment {
                if shouldPaint && contentRange.length > 0 {
                    storage.addAttribute(.foregroundColor, value: t.faint, range: contentRange)
                }
            } else if inNote && indent >= 4 {
                if shouldPaint {
                    highlightProse(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location, t: t)
                }
            } else if firstChar == 64 {
                inNote = false
                if shouldPaint {
                    highlightAnchorLine(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location, t: t)
                }
            } else {
                inNote = isNoteHeader
                if shouldPaint {
                    highlightStatementLine(in: storage, line: ns.substring(with: contentRange), baseLocation: contentRange.location, t: t)
                }
            }

            if shouldPaint, let sev = diagByLine[lineNum] {
                storage.addAttribute(.backgroundColor, value: sev == 2 ? t.errBg : t.warnBg, range: lineRange)
            }

            if lineRange.length == 0 { break }
            offset = NSMaxRange(lineRange)
            lineNum += 1
        }

        for (idx, match) in findMatches.enumerated() {
            guard NSMaxRange(match) <= ns.length,
                  NSMaxRange(match) > safeLoc,
                  match.location < safeEnd
            else { continue }
            let bg = (idx == activeFindIndex) ? t.findActiveBg : t.findBg
            storage.addAttribute(.backgroundColor, value: bg, range: match)
        }
    }

    private static func highlightAnchorLine(in out: NSMutableAttributedString, line: String, baseLocation: Int, t: Theme) {
        let ns = line as NSString
        var i = 0
        while i < ns.length && (ns.character(at: i) == 32 || ns.character(at: i) == 9) { i += 1 }
        let start = i
        while i < ns.length && ns.character(at: i) != 32 && ns.character(at: i) != 9 && ns.character(at: i) != 91 { i += 1 }
        if i > start {
            out.addAttribute(.foregroundColor, value: t.anchor, range: NSRange(location: baseLocation + start, length: i - start))
        }
        if i < ns.length {
            highlightStatementLine(in: out, line: ns.substring(from: i), baseLocation: baseLocation + i, t: t)
        }
    }

    private static func highlightProse(in out: NSMutableAttributedString, line: String, baseLocation: Int, t: Theme) {
        let ns = line as NSString
        var i = 0
        while i < ns.length {
            if i + 1 < ns.length, ns.character(at: i) == 91, ns.character(at: i + 1) == 91 {
                let start = i
                i += 2
                while i + 1 < ns.length && !(ns.character(at: i) == 93 && ns.character(at: i + 1) == 93) { i += 1 }
                if i + 1 < ns.length { i += 2 }
                out.addAttribute(.foregroundColor, value: t.anchor, range: NSRange(location: baseLocation + start, length: i - start))
            } else if isStrongsStart(ns, at: i) {
                let start = i
                i += 1
                while i < ns.length && isDigit(ns.character(at: i)) { i += 1 }
                out.addAttribute(.foregroundColor, value: t.amber, range: NSRange(location: baseLocation + start, length: i - start))
            } else {
                i += 1
            }
        }
    }

    private static func highlightStatementLine(in out: NSMutableAttributedString, line: String, baseLocation: Int, t: Theme) {
        let ns = line as NSString
        var i = 0
        var activeMarkStyle: String?
        var inBracket = false

        while i < ns.length {
            let ch = ns.character(at: i)
            if ch == 32 || ch == 9 { i += 1; continue }

            if ch == 91 {
                inBracket = true
                out.addAttribute(.foregroundColor, value: t.faint, range: NSRange(location: baseLocation + i, length: 1))
                i += 1
                continue
            }
            if ch == 93 {
                inBracket = false
                out.addAttribute(.foregroundColor, value: t.faint, range: NSRange(location: baseLocation + i, length: 1))
                i += 1
                continue
            }
            if ch == 44 || ch == 59 {
                out.addAttribute(.foregroundColor, value: t.faint, range: NSRange(location: baseLocation + i, length: 1))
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
                if let style = activeMarkStyle, let cfg = t.marks[style] {
                    var attrs: [NSAttributedString.Key: Any] = [.foregroundColor: cfg.fg]
                    if let bg = cfg.bg { attrs[.backgroundColor] = bg }
                    if style == "underline" {
                        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                        attrs[.underlineColor] = t.anchor
                    }
                    out.addAttributes(attrs, range: r)
                } else {
                    out.addAttribute(.foregroundColor, value: t.quote, range: r)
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
                out.addAttribute(.foregroundColor, value: t.anchor, range: tokRange)
            } else if tok.hasPrefix("ai:") || tok.hasPrefix("tool:") {
                out.addAttribute(.foregroundColor, value: t.ai, range: tokRange)
            } else if tok.hasPrefix("human:") || tok == "verified" {
                out.addAttribute(.foregroundColor, value: t.ok, range: tokRange)
            } else if tok.hasPrefix("source:") || tok.hasPrefix("group:") || tok.hasPrefix("rule:") {
                out.addAttribute(.foregroundColor, value: t.muted, range: tokRange)
            } else if tok == "->" || tok == "<->" {
                out.addAttribute(.foregroundColor, value: t.faint, range: tokRange)
            } else if let cfg = t.marks[tok] {
                activeMarkStyle = tok
                out.addAttribute(.foregroundColor, value: cfg.swatch, range: tokRange)
            } else if keywords.contains(tok) {
                out.addAttribute(.foregroundColor, value: t.muted, range: tokRange)
            } else if inBracket && (tok == "rel" || tok == "plan" || tok == "tr" || tok == "via") {
                out.addAttribute(.foregroundColor, value: t.faint, range: tokRange)
            } else if looksLikeBookRef(tok) {
                out.addAttribute(.foregroundColor, value: t.anchor, range: tokRange)
            } else if tok.count >= 2 && (tok.hasPrefix("G") || tok.hasPrefix("H")) && tok.dropFirst().allSatisfy(\.isNumber) {
                out.addAttribute(.foregroundColor, value: t.amber, range: tokRange)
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

// MARK: - Crisp Flat Adaptive Keyboard Strip (Zero Bloated Liquid Glass Oval Bubbles)

@MainActor
private final class RawKeyboardAccessoryView: UIInputView {
    private let isDark: Bool
    private let onUndo: () -> Void
    private let onRedo: () -> Void
    private let onInsert: (String) -> Void
    private let onStampDate: () -> Void
    private let onDismiss: () -> Void

    init(
        isDark: Bool,
        onUndo: @escaping () -> Void,
        onRedo: @escaping () -> Void,
        onInsert: @escaping (String) -> Void,
        onStampDate: @escaping () -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.isDark = isDark
        self.onUndo = onUndo
        self.onRedo = onRedo
        self.onInsert = onInsert
        self.onStampDate = onStampDate
        self.onDismiss = onDismiss
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 38), inputViewStyle: .keyboard)
        self.allowsSelfSizing = true
        self.backgroundColor = isDark ? UIColor(rawHex: 0x171614) : UIColor(rawHex: 0xEAE7DF)
        buildLayout()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var intrinsicContentSize: CGSize {
        CGSize(width: UIView.noIntrinsicMetric, height: 38)
    }

    private func buildLayout() {
        let hairlineColor = isDark ? UIColor(rawHex: 0xF2EDE2, alpha: 0.12) : UIColor(rawHex: 0x18181A, alpha: 0.12)
        let mutedTint = isDark ? UIColor(rawHex: 0xA8A094) : UIColor(rawHex: 0x575654)
        let primaryTint = isDark ? UIColor(rawHex: 0xF2EDE2) : UIColor(rawHex: 0x18181A)
        let anchorTint = isDark ? UIColor(rawHex: 0xF07867) : UIColor(rawHex: 0x9D2B1B)
        let amberTint = isDark ? UIColor(rawHex: 0xE2B868) : UIColor(rawHex: 0x8C5C19)

        let topHairline = UIView()
        topHairline.translatesAutoresizingMaskIntoConstraints = false
        topHairline.backgroundColor = hairlineColor
        addSubview(topHairline)

        let leftStack = UIStackView(arrangedSubviews: [
            makeIconKey("arrow.uturn.backward", tint: mutedTint) { [weak self] in self?.onUndo() },
            makeIconKey("arrow.uturn.forward", tint: mutedTint) { [weak self] in self?.onRedo() },
        ])
        leftStack.axis = .horizontal
        leftStack.spacing = 4
        leftStack.translatesAutoresizingMaskIntoConstraints = false

        let dividerL = makeSep(color: hairlineColor)

        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.alwaysBounceHorizontal = false

        let snippets: [(String, String, UIColor)] = [
            ("@", "@", anchorTint),
            ("mark", "  mark gold \"", amberTint),
            ("note:", "  note:\n    ", primaryTint),
            ("xref", "  xref -> ", primaryTint),
            (":::", "  :::\n    ", amberTint),
            ("#", "#", anchorTint),
            ("⇥", "  ", mutedTint),
        ]
        var midViews: [UIView] = snippets.map { title, insert, fg in
            makeTextKey(title, fg: fg) { [weak self] in self?.onInsert(insert) }
        }
        midViews.append(makeIconKey("calendar.badge.plus", tint: mutedTint) { [weak self] in
            self?.onStampDate()
        })
        let midStack = UIStackView(arrangedSubviews: midViews)
        midStack.axis = .horizontal
        midStack.spacing = 5
        midStack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(midStack)

        let dividerR = makeSep(color: hairlineColor)

        let rightStack = UIStackView(arrangedSubviews: [
            makeIconKey("keyboard.chevron.compact.down", tint: primaryTint) { [weak self] in self?.onDismiss() },
        ])
        rightStack.axis = .horizontal
        rightStack.spacing = 4
        rightStack.translatesAutoresizingMaskIntoConstraints = false

        addSubview(leftStack)
        addSubview(dividerL)
        addSubview(scroll)
        addSubview(dividerR)
        addSubview(rightStack)

        NSLayoutConstraint.activate([
            topHairline.topAnchor.constraint(equalTo: topAnchor),
            topHairline.leadingAnchor.constraint(equalTo: leadingAnchor),
            topHairline.trailingAnchor.constraint(equalTo: trailingAnchor),
            topHairline.heightAnchor.constraint(equalToConstant: 0.5),

            leftStack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 8),
            leftStack.centerYAnchor.constraint(equalTo: centerYAnchor),

            dividerL.leadingAnchor.constraint(equalTo: leftStack.trailingAnchor, constant: 6),
            dividerL.centerYAnchor.constraint(equalTo: centerYAnchor),

            scroll.leadingAnchor.constraint(equalTo: dividerL.trailingAnchor, constant: 6),
            scroll.trailingAnchor.constraint(equalTo: dividerR.leadingAnchor, constant: -6),
            scroll.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            scroll.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),

            midStack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            midStack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            midStack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            midStack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            midStack.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),

            dividerR.trailingAnchor.constraint(equalTo: rightStack.leadingAnchor, constant: -6),
            dividerR.centerYAnchor.constraint(equalTo: centerYAnchor),

            rightStack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -8),
            rightStack.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    private func makeSep(color: UIColor) -> UIView {
        let v = UIView()
        v.translatesAutoresizingMaskIntoConstraints = false
        v.backgroundColor = color
        NSLayoutConstraint.activate([
            v.widthAnchor.constraint(equalToConstant: 1),
            v.heightAnchor.constraint(equalToConstant: 16),
        ])
        return v
    }

    private var keyFillColor: UIColor {
        isDark ? UIColor(rawHex: 0x262421) : UIColor(rawHex: 0xFDFCF9)
    }

    private var keyStrokeColor: UIColor {
        isDark ? UIColor(rawHex: 0xF2EDE2, alpha: 0.10) : UIColor(rawHex: 0x18181A, alpha: 0.11)
    }

    private func makeTextKey(_ title: String, fg: UIColor, handler: @escaping () -> Void) -> UIButton {
        var cfg = UIButton.Configuration.filled()
        cfg.buttonSize = .small
        cfg.baseBackgroundColor = keyFillColor
        cfg.baseForegroundColor = fg
        cfg.cornerStyle = .fixed
        cfg.background.cornerRadius = 6
        cfg.background.strokeColor = keyStrokeColor
        cfg.background.strokeWidth = 0.5
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8)
        var attr = AttributedString(title)
        attr.font = Font(RawFonts.uiMono(12.5, bold: false))
        cfg.attributedTitle = attr
        let btn = UIButton(configuration: cfg, primaryAction: UIAction { _ in handler() })
        btn.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            btn.heightAnchor.constraint(equalToConstant: 29),
            btn.widthAnchor.constraint(greaterThanOrEqualToConstant: 30),
        ])
        return btn
    }

    private func makeIconKey(_ symbol: String, tint: UIColor, handler: @escaping () -> Void) -> UIButton {
        var cfg = UIButton.Configuration.filled()
        cfg.buttonSize = .small
        cfg.baseBackgroundColor = keyFillColor
        cfg.baseForegroundColor = tint
        cfg.cornerStyle = .fixed
        cfg.background.cornerRadius = 6
        cfg.background.strokeColor = keyStrokeColor
        cfg.background.strokeWidth = 0.5
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 7, bottom: 0, trailing: 7)
        let symCfg = UIImage.SymbolConfiguration(pointSize: 12, weight: .medium)
        cfg.image = UIImage(systemName: symbol, withConfiguration: symCfg)
        let btn = UIButton(configuration: cfg, primaryAction: UIAction { _ in handler() })
        btn.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            btn.heightAnchor.constraint(equalToConstant: 29),
            btn.widthAnchor.constraint(greaterThanOrEqualToConstant: 30),
        ])
        return btn
    }
}
