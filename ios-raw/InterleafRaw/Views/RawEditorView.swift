import SwiftUI
import UIKit

/// Matte Sumi Ink (`#1B1A18`) live syntax-highlighted `.leaf` editor with soft wrapping,
/// smart 2-space `.leaf` indentation, compact syntax accessory bar, diagnostic row tints,
/// and whisper-quiet bottom diagnostics strip.
struct RawEditorPaneView: View {
    @Bindable var store: RawStore

    private var errorCount: Int {
        store.doc.diagnostics.filter { $0.severity == "error" }.count
    }

    private var warningCount: Int {
        store.doc.diagnostics.filter { $0.severity != "error" }.count
    }

    var body: some View {
        VStack(spacing: 0) {
            RawSyntaxTextView(
                text: $store.source,
                diagnostics: store.doc.diagnostics,
                jumpRequest: store.pendingJump,
                onCaretMoved: { offset in
                    store.syncReaderToAnchorAtOffset(offset)
                },
                onFormat: {
                    store.formatDocument()
                }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(RawPalette.sumiBg)

            // Crisp hairline divider + whisper-quiet diagnostics strip (no `·` or `|` glue)
            Rectangle()
                .fill(RawPalette.sumiBorder)
                .frame(height: 1)

            HStack(spacing: 10) {
                if store.doc.diagnostics.isEmpty {
                    Text("Valid")
                        .font(RawFonts.mono(11.5, bold: true))
                        .foregroundStyle(RawPalette.sumiOk)
                    Text("\(store.doc.artifacts.count) items  \(store.doc.chains.count) chains  \(store.doc.rules.count) rules")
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
        .background(RawPalette.sumiBg)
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

// MARK: - Native UIKit UITextView with Live Matte Sumi Ink `.leaf` Syntax Highlighting

private struct RawSyntaxTextView: UIViewRepresentable {
    @Binding var text: String
    let diagnostics: [RawDiagnostic]
    let jumpRequest: RawLineJump?
    let onCaretMoved: (Int) -> Void
    let onFormat: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = UITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = UIColor(rawHex: 0x1B1A18)
        tv.tintColor = UIColor(rawHex: 0xF07867)
        tv.textColor = UIColor(rawHex: 0xF2EDE2)
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.spellCheckingType = .no
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.smartInsertDeleteType = .no
        tv.keyboardAppearance = .dark
        tv.alwaysBounceVertical = true
        tv.keyboardDismissMode = .interactive
        tv.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 32, right: 12)
        tv.textContainer.lineFragmentPadding = 4
        tv.inputAccessoryView = context.coordinator.makeAccessoryToolbar(for: tv)
        context.coordinator.textView = tv
        context.coordinator.applyHighlighting(to: tv, text: text, diagnostics: diagnostics, preserveSelection: false)
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self
        let diagSig = diagnostics.map { "\($0.line):\($0.severity):\($0.code)" }.joined(separator: ",")
        if tv.text != text || context.coordinator.lastDiagSig != diagSig {
            context.coordinator.lastDiagSig = diagSig
            if !context.coordinator.isEditingSelf || tv.text != text {
                context.coordinator.applyHighlighting(to: tv, text: text, diagnostics: diagnostics, preserveSelection: true)
            }
        }
        if let req = jumpRequest, context.coordinator.lastJumpID != req.id {
            context.coordinator.lastJumpID = req.id
            context.coordinator.jump(tv, toLine: req.line)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: RawSyntaxTextView
        weak var textView: UITextView?
        var isEditingSelf = false
        var lastDiagSig = ""
        var lastJumpID: UUID?

        init(parent: RawSyntaxTextView) {
            self.parent = parent
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            // Smart 2-space `.leaf` indentation on Enter
            guard replacement == "\n" else { return true }
            let ns = textView.text as NSString
            let lineRange = ns.lineRange(for: NSRange(location: range.location, length: 0))
            let linePrefix = ns.substring(with: NSRange(location: lineRange.location, length: max(0, range.location - lineRange.location)))
            let fullLine = ns.substring(with: lineRange).trimmingCharacters(in: .newlines)
            let baseSpaces = linePrefix.prefix { $0 == " " }.count
            let trimmed = fullLine.trimmingCharacters(in: .whitespaces)
            let extra = (trimmed.hasPrefix("@") || trimmed.hasPrefix("note:") || trimmed.hasPrefix("chain ") || trimmed.hasPrefix("rule ") || trimmed.hasPrefix(":::")) ? 2 : 0
            let indent = String(repeating: " ", count: min(16, baseSpaces + extra))
            let inserted = "\n" + indent

            isEditingSelf = true
            let updated = ns.replacingCharacters(in: range, with: inserted)
            parent.text = updated
            applyHighlighting(to: textView, text: updated, diagnostics: parent.diagnostics, preserveSelection: false)
            textView.selectedRange = NSRange(location: range.location + (inserted as NSString).length, length: 0)
            isEditingSelf = false
            return false
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isEditingSelf else { return }
            isEditingSelf = true
            let updated = textView.text ?? ""
            parent.text = updated
            applyHighlighting(to: textView, text: updated, diagnostics: parent.diagnostics, preserveSelection: true)
            isEditingSelf = false
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isEditingSelf else { return }
            parent.onCaretMoved(textView.selectedRange.location)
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
            let pos = min(idx, ns.length)
            let sel = NSRange(location: pos, length: 0)
            tv.selectedRange = sel
            tv.scrollRangeToVisible(sel)
        }

        func applyHighlighting(to tv: UITextView, text: String, diagnostics: [RawDiagnostic], preserveSelection: Bool) {
            let prevSel = tv.selectedRange
            let prevOffset = tv.contentOffset
            let attributed = RawLeafHighlighter.attributedString(for: text, diagnostics: diagnostics)
            tv.attributedText = attributed
            if preserveSelection {
                let len = (attributed.string as NSString).length
                let loc = min(prevSel.location, len)
                let selLen = min(prevSel.length, max(0, len - loc))
                tv.selectedRange = NSRange(location: loc, length: selLen)
                tv.contentOffset = prevOffset
            }
        }

        func makeAccessoryToolbar(for tv: UITextView) -> UIView {
            let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 40))
            bar.barStyle = .black
            bar.isTranslucent = false
            bar.barTintColor = UIColor(rawHex: 0x171614)
            bar.tintColor = UIColor(rawHex: 0xF2EDE2)

            let snippets: [(String, String)] = [
                ("@", "@"),
                ("mark", "  mark gold \""),
                ("note:", "  note:\n    "),
                ("xref", "  xref -> "),
                (":::", "  :::\n    "),
                ("#", "#"),
                ("⇥", "  "),
            ]
            var items: [UIBarButtonItem] = snippets.map { title, insert in
                let action = UIAction(title: title) { [weak tv, weak self] _ in
                    guard let tv else { return }
                    tv.insertText(insert)
                    self?.textViewDidChange(tv)
                    RawHaptics.light()
                }
                let item = UIBarButtonItem(primaryAction: action)
                item.setTitleTextAttributes([.font: RawFonts.uiMono(12.5, bold: title == "@")], for: .normal)
                return item
            }
            items.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
            let fmtAction = UIAction(title: "Fmt") { [weak self] _ in
                self?.parent.onFormat()
            }
            let fmtItem = UIBarButtonItem(primaryAction: fmtAction)
            fmtItem.tintColor = UIColor(rawHex: 0xF07867)
            items.append(fmtItem)
            let doneAction = UIAction(image: UIImage(systemName: "keyboard.chevron.compact.down")) { [weak tv] _ in
                tv?.resignFirstResponder()
            }
            items.append(UIBarButtonItem(primaryAction: doneAction))
            bar.items = items
            bar.sizeToFit()
            return bar
        }
    }
}

// MARK: - Matte Sumi Ink `.leaf` Syntax Highlighter

enum RawLeafHighlighter {
    private static let fontRegular = RawFonts.uiMono(14, bold: false)
    private static let fontBold = RawFonts.uiMono(14, bold: true)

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

    static func attributedString(for source: String, diagnostics: [RawDiagnostic]) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 5
        para.lineBreakMode = .byWordWrapping

        let out = NSMutableAttributedString(string: source, attributes: [
            .font: fontRegular,
            .foregroundColor: colText,
            .paragraphStyle: para,
        ])

        var diagByLine: [Int: Int] = [:] // 1 warn, 2 err
        for d in diagnostics {
            let sev = (d.severity == "error") ? 2 : 1
            if sev > (diagByLine[d.line] ?? 0) { diagByLine[d.line] = sev }
        }

        let ns = source as NSString
        var offset = 0
        var lineNum = 1
        var inNote = false
        var inDraft = false

        while offset <= ns.length {
            let lineRange = ns.lineRange(for: NSRange(location: offset, length: 0))
            let contentRange: NSRange
            if lineRange.length > 0 {
                let last = ns.character(at: NSMaxRange(lineRange) - 1)
                contentRange = NSRange(location: lineRange.location, length: last == 10 ? lineRange.length - 1 : lineRange.length)
            } else {
                contentRange = lineRange
            }
            let line = ns.substring(with: contentRange)
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let indent = line.prefix { $0 == " " || $0 == "\t" }.count
            let isFence = trimmed.hasPrefix(":::")

            if let sev = diagByLine[lineNum] {
                out.addAttribute(.backgroundColor, value: sev == 2 ? colErrBg : colWarnBg, range: lineRange)
            }

            if isFence {
                out.addAttributes([.foregroundColor: colAmber, .font: fontBold], range: contentRange)
                inDraft.toggle()
                inNote = false
            } else if inDraft {
                highlightProse(in: out, line: line, baseLocation: contentRange.location)
            } else if trimmed.hasPrefix("# ") || trimmed == "#" || trimmed.hasPrefix("//") {
                out.addAttribute(.foregroundColor, value: colFaint, range: contentRange)
            } else if inNote && indent >= 4 {
                highlightProse(in: out, line: line, baseLocation: contentRange.location)
            } else if trimmed.hasPrefix("@") {
                inNote = false
                highlightAnchorLine(in: out, line: line, baseLocation: contentRange.location)
            } else {
                if trimmed.hasPrefix("note:") {
                    inNote = true
                } else if !trimmed.isEmpty && indent < 4 {
                    inNote = false
                }
                highlightStatementLine(in: out, line: line, baseLocation: contentRange.location)
            }

            if NSMaxRange(lineRange) >= ns.length { break }
            offset = NSMaxRange(lineRange)
            lineNum += 1
        }
        return out
    }

    private static func highlightAnchorLine(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        while i < ns.length && (ns.character(at: i) == 32 || ns.character(at: i) == 9) { i += 1 }
        let start = i
        while i < ns.length && ns.character(at: i) != 32 && ns.character(at: i) != 9 { i += 1 }
        out.addAttributes([.foregroundColor: colAnchor, .font: fontBold], range: NSRange(location: baseLocation + start, length: i - start))
        if i < ns.length {
            highlightProse(in: out, line: ns.substring(from: i), baseLocation: baseLocation + i)
        }
    }

    private static func highlightStatementLine(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        var activeMarkStyle: String?
        var expectStyle = false

        while i < ns.length {
            let ch = ns.character(at: i)
            if ch == 32 || ch == 9 || ch == 44 || ch == 59 {
                if ch == 44 || ch == 59 {
                    out.addAttribute(.foregroundColor, value: colFaint, range: NSRange(location: baseLocation + i, length: 1))
                }
                i += 1
                continue
            }
            // Quoted string
            if ch == 34 {
                let s = i
                i += 1
                var esc = false
                while i < ns.length {
                    let c = ns.character(at: i)
                    if esc { esc = false }
                    else if c == 92 { esc = true }
                    else if c == 34 { i += 1; break }
                    i += 1
                }
                let r = NSRange(location: baseLocation + s, length: i - s)
                if let style = activeMarkStyle, let spec = markColors[style] {
                    out.addAttribute(.foregroundColor, value: spec.fg, range: r)
                    if let bg = spec.bg { out.addAttribute(.backgroundColor, value: bg, range: r) }
                    if style == "underline" {
                        out.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: r)
                    }
                } else {
                    out.addAttribute(.foregroundColor, value: colQuote, range: r)
                }
                continue
            }
            // Wikilink [[REF]]
            if ch == 91 && i + 1 < ns.length && ns.character(at: i + 1) == 91 {
                let close = ns.range(of: "]]", options: [], range: NSRange(location: i + 2, length: ns.length - (i + 2)))
                if close.location != NSNotFound {
                    let len = (NSMaxRange(close) - i)
                    out.addAttributes([.foregroundColor: colAnchor, .font: fontBold], range: NSRange(location: baseLocation + i, length: len))
                    i = NSMaxRange(close)
                    continue
                }
            }
            // Metadata bracket [...]
            if ch == 91 {
                let close = ns.range(of: "]", options: [], range: NSRange(location: i + 1, length: ns.length - (i + 1)))
                if close.location != NSNotFound {
                    let r = NSRange(location: baseLocation + i, length: NSMaxRange(close) - i)
                    highlightMetaBracket(in: out, text: ns.substring(with: NSRange(location: i, length: NSMaxRange(close) - i)), baseLocation: r.location)
                    i = NSMaxRange(close)
                    continue
                }
            }
            // Word token
            let s = i
            while i < ns.length {
                let c = ns.character(at: i)
                if c == 32 || c == 9 || c == 34 || c == 91 || c == 44 || c == 59 { break }
                i += 1
            }
            let tok = ns.substring(with: NSRange(location: s, length: i - s))
            let r = NSRange(location: baseLocation + s, length: i - s)
            if expectStyle {
                expectStyle = false
                let lower = tok.lowercased()
                if let spec = markColors[lower] {
                    activeMarkStyle = lower
                    out.addAttributes([.foregroundColor: spec.swatch, .font: fontBold], range: r)
                    if lower == "underline" {
                        out.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: r)
                    }
                    continue
                }
            }
            if tok == "mark" {
                expectStyle = true
                out.addAttribute(.foregroundColor, value: colMuted, range: r)
            } else if keywords.contains(tok) {
                out.addAttribute(.foregroundColor, value: colMuted, range: r)
            } else if tok == "->" || tok == "<->" {
                out.addAttribute(.foregroundColor, value: colMuted, range: r)
            } else if tok.hasPrefix("#") && tok.count > 1 {
                out.addAttribute(.foregroundColor, value: colAnchor, range: r)
            } else if tok.hasPrefix("@") && tok.count > 1 {
                out.addAttributes([.foregroundColor: colAnchor, .font: fontBold], range: r)
            } else if tok.hasPrefix("ai:") {
                out.addAttributes([.foregroundColor: colAi, .font: fontBold], range: r)
            } else if tok.hasPrefix("human:") || tok == "verified" {
                out.addAttributes([.foregroundColor: colOk, .font: fontBold], range: r)
            } else if isStrongs(tok) {
                out.addAttribute(.foregroundColor, value: colAmber, range: r)
            } else if let pr = RawFFI.parseRef(tok), pr.chapter != nil {
                out.addAttributes([.foregroundColor: colAnchor, .font: fontBold], range: r)
            }
        }
    }

    private static func highlightMetaBracket(in out: NSMutableAttributedString, text: String, baseLocation: Int) {
        let ns = text as NSString
        out.addAttribute(.foregroundColor, value: colFaint, range: NSRange(location: baseLocation, length: ns.length))
        var i = 1
        let end = max(1, ns.length - 1)
        while i < end {
            let c = ns.character(at: i)
            if c == 32 || c == 9 || c == 44 { i += 1; continue }
            if c == 34 {
                let s = i; i += 1
                while i < end {
                    if ns.character(at: i) == 34 { i += 1; break }
                    i += 1
                }
                out.addAttribute(.foregroundColor, value: colQuote, range: NSRange(location: baseLocation + s, length: i - s))
                continue
            }
            let s = i
            while i < end {
                let ch = ns.character(at: i)
                if ch == 32 || ch == 9 || ch == 44 || ch == 34 { break }
                i += 1
            }
            let tok = ns.substring(with: NSRange(location: s, length: i - s))
            let r = NSRange(location: baseLocation + s, length: i - s)
            if tok.hasPrefix("ai:") {
                out.addAttributes([.foregroundColor: colAi, .font: fontBold], range: r)
            } else if tok == "verified" || tok.hasPrefix("human:") {
                out.addAttributes([.foregroundColor: colOk, .font: fontBold], range: r)
            } else if ["by", "via", "rel", "date", "tr", "plan", "id"].contains(tok) {
                out.addAttribute(.foregroundColor, value: colMuted, range: r)
            } else {
                out.addAttribute(.foregroundColor, value: colText, range: r)
            }
        }
    }

    private static func highlightProse(in out: NSMutableAttributedString, line: String, baseLocation: Int) {
        let ns = line as NSString
        var i = 0
        while i < ns.length {
            let c = ns.character(at: i)
            if c == 91 && i + 1 < ns.length && ns.character(at: i + 1) == 91 {
                let close = ns.range(of: "]]", options: [], range: NSRange(location: i + 2, length: ns.length - (i + 2)))
                if close.location != NSNotFound {
                    out.addAttributes([.foregroundColor: colAnchor, .font: fontBold], range: NSRange(location: baseLocation + i, length: NSMaxRange(close) - i))
                    i = NSMaxRange(close)
                    continue
                }
            }
            if c == 35 && (i == 0 || ns.character(at: i - 1) == 32) {
                let s = i; i += 1
                while i < ns.length {
                    let ch = ns.character(at: i)
                    if ch == 32 || ch == 9 || ch == 44 || ch == 46 || ch == 41 { break }
                    i += 1
                }
                if i > s + 1 {
                    out.addAttribute(.foregroundColor, value: colAnchor, range: NSRange(location: baseLocation + s, length: i - s))
                    continue
                }
            }
            if (c == 71 || c == 72) && (i == 0 || !CharacterSet.alphanumerics.contains(UnicodeScalar(ns.character(at: i - 1)) ?? " ")) {
                let s = i; i += 1
                while i < ns.length && CharacterSet.alphanumerics.contains(UnicodeScalar(ns.character(at: i)) ?? " ") { i += 1 }
                let tok = ns.substring(with: NSRange(location: s, length: i - s))
                if isStrongs(tok) {
                    out.addAttribute(.foregroundColor, value: colAmber, range: NSRange(location: baseLocation + s, length: i - s))
                    continue
                }
            }
            i += 1
        }
    }

    private static func isStrongs(_ tok: String) -> Bool {
        guard tok.count >= 2 && tok.count <= 7, let first = tok.first, first == "G" || first == "H" else { return false }
        let rest = tok.dropFirst()
        let digits = rest.prefix { $0.isNumber }
        guard digits.count >= 1 && digits.count <= 5 else { return false }
        let tail = rest.dropFirst(digits.count)
        return tail.isEmpty || (tail.count == 1 && (tail.first?.isLowercase ?? false))
    }
}
