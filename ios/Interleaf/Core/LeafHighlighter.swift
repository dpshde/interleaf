import Foundation
import UIKit

/// Single-pass deterministic `.leaf` syntax highlighter matching `src/core/highlight.ts`.
enum LeafHighlighter {
    private static let styleWords: Set<String> = ["gold", "blue", "green", "pink", "purple", "orange", "underline"]
    private static let headerKws: Set<String> = ["title", "v11n", "by", "status", "date"]
    private static let stmtKws: Set<String> = ["mark", "xref", "note", "read", "chain", "rule", "where", "tag", "rel", "plan", "tr", "verified"]
    private static let queryOps: Set<String> = ["in", "and", "or", "not", "group"]

    private static let masterRegex = try! NSRegularExpression(
        pattern: #"("(?:[^"\\]|\\.)*")|(\/(?:[^/\\]|\\.)+\/[gimsuy]*)|(@(?:[1-4]?\s*[A-Za-z]+(?:\s+(?:of|and|the)\s+[A-Za-z]+)*\s+\d+(?::\d+(?:-\d+(?::\d+)?)?|-\d+)?|(?:[1-4]?[A-Za-z]+|S3Y|PS2)(?:\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?|-\d+)?)?))|(\b(?:human|source|group):"(?:[^"\\]|\\.)*"|\b(?:ai|human|source|group|rule|tool):[A-Za-z0-9._-]+\b)|(\b\d{4}-\d{2}-\d{2}\b)|(\b[GH]\d{1,5}\b)|(\b[1-3]?[A-Z]{2,3}\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?\b)|(#\p{L}[\p{L}\p{N}\p{M}_-]*)|(<->|->|--|!=|[=~])|(\[|\])|(\bnote:|\b[A-Za-z][A-Za-z0-9_-]*\b)"#
    )

    private static func splitComment(_ line: String) -> (code: String, comment: String) {
        let chars = Array(line)
        var inQuote = false
        var inRegex = false
        for i in 0..<chars.count {
            let ch = chars[i]
            let prevEscaped = i > 0 && chars[i - 1] == "\\"
            if ch == "\"" && !inRegex && !prevEscaped {
                inQuote.toggle()
            } else if ch == "/" && !inQuote && !prevEscaped {
                inRegex.toggle()
            } else if ch == "#" && !inQuote && !inRegex {
                let prev = i == 0 ? Character(" ") : chars[i - 1]
                let next = i + 1 < chars.count ? chars[i + 1] : Character(" ")
                if (i == 0 || prev.isWhitespace) && (next == " " || next == "\t" || next == "#" || i + 1 == chars.count) {
                    return (String(chars[0..<i]), String(chars[i..<chars.count]))
                }
            }
        }
        return (line, "")
    }

    static func tokenizeLine(_ line: String) -> [HighlightToken] {
        let (code, comment) = splitComment(line)
        let ns = code as NSString
        var tokens: [HighlightToken] = []
        let isTopLevel = !(line.first == " " || line.first == "\t")
        // Parse full top-level `@...` line as a single Bible ref anchor (e.g. `@HAG 1 5`, `@1 Cor 13 4-7`)
        if isTopLevel && code.hasPrefix("@") {
            let trimmedAnchor = code.replacingOccurrences(of: #"[ \t]+$"#, with: "", options: .regularExpression)
            let rawRef = String(trimmedAnchor.dropFirst()).trimmingCharacters(in: .whitespaces)
            if !rawRef.isEmpty, BibleCanon.parseRef(rawRef) != nil {
                tokens.append(HighlightToken(kind: .anchor, text: trimmedAnchor))
                if trimmedAnchor.count < code.count {
                    tokens.append(HighlightToken(kind: .plain, text: String(code.dropFirst(trimmedAnchor.count))))
                }
                if !comment.isEmpty {
                    tokens.append(HighlightToken(kind: .comment, text: comment))
                }
                return tokens
            }
        }
        var last = 0
        var firstWordSeen = false
        var prevKeyword = ""
        var prevWordLower = ""

        for m in masterRegex.matches(in: code, range: NSRange(location: 0, length: ns.length)) {
            let r = m.range
            if r.location > last {
                tokens.append(HighlightToken(kind: .plain, text: ns.substring(with: NSRange(location: last, length: r.location - last))))
            }
            let text = ns.substring(with: r)
            var kind: LeafTokenKind = .plain

            if m.range(at: 1).location != NSNotFound {
                kind = .string
            } else if m.range(at: 2).location != NSNotFound {
                kind = .regex
            } else if m.range(at: 3).location != NSNotFound {
                kind = .anchor
            } else if m.range(at: 4).location != NSNotFound {
                if text.hasPrefix("ai:") { kind = .blameAi }
                else if text.hasPrefix("human:") { kind = .blameHuman }
                else { kind = .blameSource }
            } else if m.range(at: 5).location != NSNotFound {
                kind = .date
            } else if m.range(at: 6).location != NSNotFound {
                kind = .strongs
            } else if m.range(at: 7).location != NSNotFound {
                kind = .ref
            } else if m.range(at: 8).location != NSNotFound {
                kind = .tag
            } else if m.range(at: 9).location != NSNotFound {
                kind = .op
            } else if m.range(at: 10).location != NSNotFound {
                kind = .bracket
            } else if m.range(at: 11).location != NSNotFound {
                let lower = text.lowercased()
                if lower == "note:" {
                    kind = .kw
                    prevKeyword = "note"
                } else if !firstWordSeen && isTopLevel && headerKws.contains(lower) {
                    kind = .headerKw
                    prevKeyword = lower
                } else if stmtKws.contains(lower) && (prevKeyword != "status" || lower == "verified") {
                    kind = lower == "verified" ? .blameHuman : .kw
                    prevKeyword = lower
                } else if lower == "by" || lower == "via" || lower == "status" {
                    kind = .headerKw
                    prevKeyword = lower
                } else if prevKeyword == "status" && (lower == "proposed" || lower == "draft") {
                    kind = .blameAi
                } else if prevKeyword == "status" && lower == "verified" {
                    kind = .blameHuman
                } else if prevKeyword == "mark" && styleWords.contains(lower) {
                    switch lower {
                    case "gold": kind = .styleGold
                    case "blue": kind = .styleBlue
                    case "green": kind = .styleGreen
                    case "pink": kind = .stylePink
                    case "purple": kind = .stylePurple
                    case "orange": kind = .styleOrange
                    case "underline": kind = .styleUnderline
                    default: kind = .plain
                    }
                } else if prevKeyword == "where" && lower == "has" {
                    kind = .kw
                } else if prevKeyword == "where" && prevWordLower == "has" && lower == "no" {
                    kind = .op
                } else if queryOps.contains(lower) {
                    kind = .op
                } else if text == "BSB" || text == "KJV" || text == "OT" || text == "NT" || text == "DC" {
                    kind = .ref
                }
                prevWordLower = lower
                firstWordSeen = true
            } else {
                prevWordLower = ""
            }

            tokens.append(HighlightToken(kind: kind, text: text))
            last = r.location + r.length
        }

        if last < ns.length {
            tokens.append(HighlightToken(kind: .plain, text: ns.substring(from: last)))
        }
        if !comment.isEmpty {
            tokens.append(HighlightToken(kind: .comment, text: comment))
        }
        return tokens
    }

    /// Custom attribute storing canonical Bible references (`ROM.8.1-2`, `ISA.53.5`, `GAL.4.6`)
    /// so tapping any reference in the Raw `.leaf` viewer opens it straight in the Reader.
    static let refLinkKey = NSAttributedString.Key("interleafRefLink")

    private static let nonPassageRefTokens: Set<String> = ["BSB", "KJV", "OT", "NT", "DC"]
    private static let wikilinkRegex = try! NSRegularExpression(pattern: #"\[\[([^\]]+)\]\]"#)
    private static let noteBodyRefRegex = try! NSRegularExpression(
        pattern: #"(\[\[[^\]]+\]\])|(@(?:[1-4]?\s*[A-Za-z]+(?:\s+(?:of|and|the)\s+[A-Za-z]+)*\s+\d+(?::\d+(?:-\d+(?::\d+)?)?|-\d+)?|(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)(?:\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?|-\d+)?)?))"#
    )
    private static let inlineNoteRefRegex = try! NSRegularExpression(
        pattern: #"\[\[([^\]]+)\]\]|@([A-Z0-9]{2,4}\.\d+(?:\.\d+(?:-(?:[A-Z0-9]{2,4}\.)?\d+(?:\.\d+)?)?)?)"#
    )

    enum NoteEmphasisKind: Sendable, Hashable {
        case plain
        case marker
        case bold
        case italic
        case boldItalic
    }

    struct NoteEmphasisPart: Sendable, Hashable {
        let kind: NoteEmphasisKind
        let text: String
    }

    enum NoteRenderedFontStyle: Sendable {
        case serif
        case ui
    }

    private static func isIndexInUrlToken(_ chars: [Character], _ idx: Int) -> Bool {
        var start = idx
        while start > 0 && !chars[start - 1].isWhitespace { start -= 1 }
        var end = idx
        while end < chars.count && !chars[end].isWhitespace { end += 1 }
        return String(chars[start..<end]).contains("://")
    }

    private static func pushEmphasisPart(_ out: inout [NoteEmphasisPart], _ kind: NoteEmphasisKind, _ text: String) {
        guard !text.isEmpty else { return }
        if let last = out.last, last.kind == kind && kind != .marker {
            out[out.count - 1] = NoteEmphasisPart(kind: kind, text: last.text + text)
        } else {
            out.append(NoteEmphasisPart(kind: kind, text: text))
        }
    }

    private static func splitSingleItalic(
        _ chars: [Character],
        start: Int,
        end: Int,
        baseKind: NoteEmphasisKind,
        emphKind: NoteEmphasisKind,
        out: inout [NoteEmphasisPart]
    ) {
        guard start < end else { return }
        var hasStar = false
        for k in start..<end where chars[k] == "*" { hasStar = true; break }
        guard hasStar else {
            pushEmphasisPart(&out, baseKind, String(chars[start..<end]))
            return
        }
        var i = start
        var plainStart = start
        while i < end {
            if chars[i] == "*"
                && (i == start || chars[i - 1] != "\\")
                && (i + 1 >= end || chars[i + 1] != "*")
                && (i == start || chars[i - 1] != "*")
                && !isIndexInUrlToken(chars, i)
            {
                let prevCh: Character? = i > start ? chars[i - 1] : nil
                let nextCh: Character? = i + 1 < end ? chars[i + 1] : nil
                let prevIsWord = prevCh.map { $0.isLetter || $0.isNumber } ?? false
                if let nc = nextCh, !nc.isWhitespace, !prevIsWord {
                    var closeIdx = -1
                    var j = i + 1
                    while j < end {
                        if chars[j] == "\n" { break }
                        if chars[j] == "*"
                            && chars[j - 1] != "\\"
                            && !chars[j - 1].isWhitespace
                            && (j + 1 >= end || chars[j + 1] != "*")
                            && chars[j - 1] != "*"
                            && !isIndexInUrlToken(chars, j)
                        {
                            closeIdx = j
                            break
                        }
                        j += 1
                    }
                    if closeIdx > i + 1 {
                        pushEmphasisPart(&out, baseKind, String(chars[plainStart..<i]))
                        pushEmphasisPart(&out, .marker, "*")
                        pushEmphasisPart(&out, emphKind, String(chars[(i + 1)..<closeIdx]))
                        pushEmphasisPart(&out, .marker, "*")
                        i = closeIdx + 1
                        plainStart = i
                        continue
                    }
                }
            }
            i += 1
        }
        pushEmphasisPart(&out, baseKind, String(chars[plainStart..<end]))
    }

    /// Splits note prose into lightweight inline emphasis runs (`*italic*`, `**bold**`,
    /// `***bold italic***`) while emitting exact `.marker` runs for the `*` delimiters.
    ///
    /// Invariant: `splitNoteEmphasis(s).map(\.text).joined() == s` for every string `s`.
    /// Raw editors keep `.marker` tokens visible (dimmed); rendered book views omit them.
    static func splitNoteEmphasis(_ text: String) -> [NoteEmphasisPart] {
        guard !text.isEmpty else { return [] }
        guard text.contains("*") else { return [NoteEmphasisPart(kind: .plain, text: text)] }

        let chars = Array(text)
        let n = chars.count
        var out: [NoteEmphasisPart] = []
        var i = 0
        var plainStart = 0

        while i < n {
            if chars[i] == "*" && (i == 0 || chars[i - 1] != "\\") && !isIndexInUrlToken(chars, i) {
                var runEnd = i
                while runEnd < n && chars[runEnd] == "*" { runEnd += 1 }
                let runLen = runEnd - i

                if runLen > 3 {
                    i = runEnd
                    continue
                }

                var matched = false

                // 1. `***bold italic***`
                if runLen == 3, i + 3 < n, !chars[i + 3].isWhitespace {
                    var closeIdx = -1
                    var j = i + 3
                    while j + 2 < n {
                        if chars[j] == "\n" { break }
                        if chars[j] == "*" && chars[j + 1] == "*" && chars[j + 2] == "*"
                            && chars[j - 1] != "\\"
                            && chars[j - 1] != "*"
                            && (j + 3 >= n || chars[j + 3] != "*")
                            && !chars[j - 1].isWhitespace
                            && !isIndexInUrlToken(chars, j)
                        {
                            closeIdx = j
                            break
                        }
                        j += 1
                    }
                    if closeIdx > i + 3 {
                        splitSingleItalic(chars, start: plainStart, end: i, baseKind: .plain, emphKind: .italic, out: &out)
                        pushEmphasisPart(&out, .marker, "***")
                        pushEmphasisPart(&out, .boldItalic, String(chars[(i + 3)..<closeIdx]))
                        pushEmphasisPart(&out, .marker, "***")
                        i = closeIdx + 3
                        plainStart = i
                        matched = true
                    }
                }

                // 2. `**bold**` (also handles `**bold with *italic* inside**` and `**bold *tail***`)
                if !matched, runLen >= 2, i + 2 < n, !chars[i + 2].isWhitespace {
                    var closeIdx = -1
                    var j = i + 2
                    while j + 1 < n {
                        if chars[j] == "\n" { break }
                        if chars[j] == "*" && chars[j + 1] == "*" && chars[j - 1] != "\\" && !isIndexInUrlToken(chars, j) {
                            var cEnd = j
                            while cEnd < n && chars[cEnd] == "*" { cEnd += 1 }
                            let cLen = cEnd - j
                            if cLen == 2 && !chars[j - 1].isWhitespace {
                                closeIdx = j
                                break
                            }
                            if cLen == 3 && !chars[j - 1].isWhitespace {
                                closeIdx = j + 1
                                break
                            }
                            j = cEnd - 1
                        }
                        j += 1
                    }
                    if closeIdx > i + 2 {
                        splitSingleItalic(chars, start: plainStart, end: i, baseKind: .plain, emphKind: .italic, out: &out)
                        pushEmphasisPart(&out, .marker, "**")
                        splitSingleItalic(chars, start: i + 2, end: closeIdx, baseKind: .bold, emphKind: .boldItalic, out: &out)
                        pushEmphasisPart(&out, .marker, "**")
                        i = closeIdx + 2
                        plainStart = i
                        matched = true
                    }
                }

                if !matched {
                    i = runEnd
                }
                continue
            }
            i += 1
        }

        splitSingleItalic(chars, start: plainStart, end: n, baseKind: .plain, emphKind: .italic, out: &out)
        return out
    }

    private static func tokenizeNoteBodyChunk(_ chunk: String, baseKind: LeafTokenKind, into tokens: inout [HighlightToken]) {
        let ns = chunk as NSString
        guard ns.length > 0 else { return }
        var last = 0
        for m in noteBodyRefRegex.matches(in: chunk, range: NSRange(location: 0, length: ns.length)) {
            let r = m.range
            if m.range(at: 2).location != NSNotFound {
                if r.location > 0 {
                    let prev = ns.character(at: r.location - 1)
                    if let scalar = UnicodeScalar(prev),
                       CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._%+-")).contains(scalar) {
                        continue
                    }
                }
                let rawAt = ns.substring(with: r)
                let rawRef = String(rawAt.dropFirst())
                guard let parsed = BibleCanon.parseRef(rawRef),
                      parsed.chapter != nil || rawRef.allSatisfy({ $0.isUppercase || $0.isNumber }) else {
                    continue
                }
            }
            if r.location > last {
                tokens.append(HighlightToken(kind: baseKind, text: ns.substring(with: NSRange(location: last, length: r.location - last))))
            }
            if m.range(at: 1).location != NSNotFound {
                let full = ns.substring(with: r)
                let inner = String(full.dropFirst(2).dropLast(2))
                if BibleCanon.parseRef(inner) != nil {
                    tokens.append(HighlightToken(kind: .bracket, text: "[["))
                    tokens.append(HighlightToken(kind: .ref, text: inner))
                    tokens.append(HighlightToken(kind: .bracket, text: "]]"))
                } else {
                    tokens.append(HighlightToken(kind: baseKind, text: full))
                }
            } else {
                tokens.append(HighlightToken(kind: .anchor, text: ns.substring(with: r)))
            }
            last = r.location + r.length
        }
        if last < ns.length {
            tokens.append(HighlightToken(kind: baseKind, text: ns.substring(from: last)))
        }
    }

    static func tokenizeNoteBodyLine(_ line: String) -> [HighlightToken] {
        guard !line.isEmpty else { return [] }
        var tokens: [HighlightToken] = []
        for part in splitNoteEmphasis(line) {
            switch part.kind {
            case .marker:
                tokens.append(HighlightToken(kind: .mdMarker, text: part.text))
            case .bold:
                tokenizeNoteBodyChunk(part.text, baseKind: .mdBold, into: &tokens)
            case .italic:
                tokenizeNoteBodyChunk(part.text, baseKind: .mdItalic, into: &tokens)
            case .boldItalic:
                tokenizeNoteBodyChunk(part.text, baseKind: .mdBoldItalic, into: &tokens)
            case .plain:
                tokenizeNoteBodyChunk(part.text, baseKind: .plain, into: &tokens)
            }
        }
        return tokens
    }

    private static func isNoteHeaderLine(_ trimmed: String) -> Bool {
        let lower = trimmed.lowercased()
        guard lower.hasPrefix("note") else { return false }
        let afterNote = lower.dropFirst(4).drop(while: { $0 == " " || $0 == "\t" })
        guard afterNote.hasPrefix(":") else { return false }
        let tail = afterNote.dropFirst()
        return tail.isEmpty || tail.first == " " || tail.first == "\t"
    }

    private static func leadingIndentCount(_ line: String) -> Int {
        var count = 0
        for ch in line {
            if ch == " " || ch == "\t" { count += 1 } else { break }
        }
        return count
    }

    private static func nextNonEmptyIndent(after offset: Int, in ns: NSString) -> Int {
        var pos = offset
        while pos < ns.length {
            var lineEnd = 0
            var contentsEnd = 0
            ns.getLineStart(nil, end: &lineEnd, contentsEnd: &contentsEnd, for: NSRange(location: pos, length: 0))
            let lineStr = ns.substring(with: NSRange(location: pos, length: contentsEnd - pos))
            if !lineStr.trimmingCharacters(in: .whitespaces).isEmpty {
                return leadingIndentCount(lineStr)
            }
            if lineEnd <= pos { break }
            pos = lineEnd
        }
        return 0
    }

    private static func draftFenceOpenInfo(_ line: String) -> (indent: Int, colons: Int)? {
        let indent = leadingIndentCount(line)
        let afterIndent = line.dropFirst(indent)
        var colons = 0
        for ch in afterIndent {
            if ch == ":" { colons += 1 } else { break }
        }
        return colons >= 3 ? (indent, colons) : nil
    }

    private static func isDraftFenceCloseLine(_ line: String, maxIndent: Int, minColons: Int) -> Bool {
        guard let info = draftFenceOpenInfo(line),
              info.indent <= maxIndent,
              info.colons >= max(3, minColons)
        else { return false }
        return line.dropFirst(info.indent + info.colons).trimmingCharacters(in: .whitespaces).isEmpty
    }

    private static func tokenizeDraftFenceOpenLine(_ line: String, indent: Int, colons: Int) -> [HighlightToken] {
        var tokens: [HighlightToken] = []
        if indent > 0 {
            tokens.append(HighlightToken(kind: .plain, text: String(line.prefix(indent))))
        }
        let afterIndent = line.dropFirst(indent)
        tokens.append(HighlightToken(kind: .blameAi, text: String(afterIndent.prefix(colons))))
        let rest = String(afterIndent.dropFirst(colons))
        guard !rest.isEmpty else { return tokens }
        let ns = rest as NSString
        let rx = try! NSRegularExpression(pattern: #"(#[A-Za-z][A-Za-z0-9_-]*)|(\S+)"#)
        var last = 0
        for m in rx.matches(in: rest, range: NSRange(location: 0, length: ns.length)) {
            let r = m.range
            if r.location > last {
                tokens.append(HighlightToken(kind: .plain, text: ns.substring(with: NSRange(location: last, length: r.location - last))))
            }
            let txt = ns.substring(with: r)
            let kind: LeafTokenKind = m.range(at: 1).location != NSNotFound ? .tag : .anchor
            tokens.append(HighlightToken(kind: kind, text: txt))
            last = r.location + r.length
        }
        if last < ns.length {
            tokens.append(HighlightToken(kind: .plain, text: ns.substring(from: last)))
        }
        return tokens
    }

    static func draftFenceStateBefore(offset: Int, in ns: NSString) -> (maxIndent: Int, minColons: Int) {
        guard offset > 0 else { return (0, 0) }
        var openColons = 0
        var openMaxIndent = 0
        var inNote = false
        var noteIndent = 0
        var pos = 0
        while pos < offset {
            var le = 0
            var ce = 0
            ns.getLineStart(nil, end: &le, contentsEnd: &ce, for: NSRange(location: pos, length: 0))
            let lineStr = ns.substring(with: NSRange(location: pos, length: ce - pos))
            if openColons > 0 {
                if isDraftFenceCloseLine(lineStr, maxIndent: openMaxIndent, minColons: openColons) {
                    openColons = 0
                    openMaxIndent = 0
                }
            } else {
                let trimmed = lineStr.trimmingCharacters(in: .whitespaces)
                let indent = leadingIndentCount(lineStr)
                var treatAsNote = false
                if inNote {
                    if trimmed.isEmpty {
                        if nextNonEmptyIndent(after: le, in: ns) <= noteIndent {
                            inNote = false
                        }
                    } else if indent > noteIndent {
                        treatAsNote = true
                    } else {
                        inNote = false
                    }
                }
                if !treatAsNote {
                    if let info = draftFenceOpenInfo(lineStr) {
                        openColons = info.colons
                        openMaxIndent = info.indent
                    } else if trimmed.lowercased() == "note:" || trimmed.lowercased().hasPrefix("note: ") || trimmed.lowercased().hasPrefix("note :") {
                        inNote = true
                        noteIndent = indent
                    }
                }
            }
            if le <= pos { break }
            pos = le
        }
        return (openMaxIndent, openColons)
    }

    static func draftFenceLenBefore(offset: Int, in ns: NSString) -> Int {
        draftFenceStateBefore(offset: offset, in: ns).minColons
    }

    private static func noteBodyState(before offset: Int, in ns: NSString) -> (inNote: Bool, noteIndent: Int) {
        guard offset > 0 else { return (false, 0) }
        // Walk back to the nearest column-0 block boundary so incremental edits stay O(block lines)
        var blockStart = 0
        var scan = offset
        while scan > 0 {
            var ls = 0
            var le = 0
            var ce = 0
            ns.getLineStart(&ls, end: &le, contentsEnd: &ce, for: NSRange(location: scan - 1, length: 0))
            let lineStr = ns.substring(with: NSRange(location: ls, length: ce - ls))
            if !lineStr.trimmingCharacters(in: .whitespaces).isEmpty && leadingIndentCount(lineStr) == 0 {
                blockStart = ls
                break
            }
            if ls == 0 { break }
            scan = ls
        }
        var inNote = false
        var noteIndent = 0
        var pos = blockStart
        while pos < offset {
            var le = 0
            var ce = 0
            ns.getLineStart(nil, end: &le, contentsEnd: &ce, for: NSRange(location: pos, length: 0))
            let lineStr = ns.substring(with: NSRange(location: pos, length: ce - pos))
            let trimmed = lineStr.trimmingCharacters(in: .whitespaces)
            let indent = leadingIndentCount(lineStr)
            if inNote {
                if trimmed.isEmpty {
                    if nextNonEmptyIndent(after: le, in: ns) <= noteIndent {
                        inNote = false
                    }
                } else if indent <= noteIndent {
                    inNote = false
                }
            }
            if !inNote && isNoteHeaderLine(trimmed) {
                inNote = true
                noteIndent = indent
            }
            if le <= pos { break }
            pos = le
        }
        return (inNote, noteIndent)
    }

    static let urlLinkKey = NSAttributedString.Key("interleaf.urlLink")

    private static let httpUrlRegex = try! NSRegularExpression(
        pattern: #"https?://[^\s<>"'`]+"#
    )

    static func trimUrlTrailingPunct(_ raw: String) -> String {
        var chars = Array(raw)
        while let last = chars.last {
            if last == "." || last == "," || last == ";" || last == ":" || last == "!" || last == "?" || last == "'" || last == "\"" {
                chars.removeLast()
                continue
            }
            if last == ")" || last == "]" || last == "}" {
                let open: Character = last == ")" ? "(" : (last == "]" ? "[" : "{")
                let opens = chars.filter { $0 == open }.count
                let closes = chars.filter { $0 == last }.count
                if closes > opens {
                    chars.removeLast()
                    continue
                }
            }
            break
        }
        return String(chars)
    }

    private static func appendPlainWithUrls(_ str: String, to result: inout AttributedString, palette: ThemePalette) {
        guard str.contains("http://") || str.contains("https://") else {
            result.append(AttributedString(str))
            return
        }
        let ns = str as NSString
        let matches = httpUrlRegex.matches(in: str, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else {
            result.append(AttributedString(str))
            return
        }
        var cursor = 0
        for m in matches {
            let raw = ns.substring(with: m.range)
            let cleaned = trimUrlTrailingPunct(raw)
            let cleanedLen = (cleaned as NSString).length
            guard cleanedLen > 8, let url = URL(string: cleaned) else { continue }
            if m.range.location > cursor {
                result.append(AttributedString(ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))))
            }
            var linkAttr = AttributedString(cleaned)
            linkAttr.link = url
            linkAttr.foregroundColor = palette.accentInk
            linkAttr.underlineStyle = .single
            result.append(linkAttr)
            cursor = m.range.location + cleanedLen
        }
        if cursor < ns.length {
            result.append(AttributedString(ns.substring(from: cursor)))
        }
    }

    private static func appendStyledChunk(
        _ raw: String,
        emph: NoteEmphasisKind,
        fontStyle: NoteRenderedFontStyle,
        fontSize: CGFloat,
        to result: inout AttributedString,
        palette: ThemePalette
    ) {
        let ns = raw as NSString
        let matches = inlineNoteRefRegex.matches(in: raw, range: NSRange(location: 0, length: ns.length))
        var chunk = AttributedString()
        if matches.isEmpty {
            appendPlainWithUrls(raw, to: &chunk, palette: palette)
        } else {
            var cursor = 0
            for m in matches {
                if m.range.location > cursor {
                    appendPlainWithUrls(
                        ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor)),
                        to: &chunk,
                        palette: palette
                    )
                }
                let isWiki = m.range(at: 1).location != NSNotFound
                let rawTarget = isWiki ? ns.substring(with: m.range(at: 1)) : ns.substring(with: m.range(at: 2))
                if let parsed = BibleCanon.parseRef(rawTarget),
                   let encoded = parsed.canonical.addingPercentEncoding(withAllowedCharacters: .urlHostAllowed),
                   let url = URL(string: "interleaf-ref://\(encoded)") {
                    let label = isWiki ? BibleCanon.humanRefLabel(parsed.canonical) : "@\(parsed.canonical)"
                    var linkAttr = AttributedString(label)
                    linkAttr.link = url
                    linkAttr.foregroundColor = palette.accentInk
                    linkAttr.underlineStyle = .single
                    chunk.append(linkAttr)
                } else {
                    appendPlainWithUrls(ns.substring(with: m.range), to: &chunk, palette: palette)
                }
                cursor = m.range.location + m.range.length
            }
            if cursor < ns.length {
                appendPlainWithUrls(ns.substring(from: cursor), to: &chunk, palette: palette)
            }
        }

        switch emph {
        case .bold:
            chunk.font = fontStyle == .ui
                ? InterleafFonts.ui(fontSize, weight: .semibold)
                : InterleafFonts.serif(fontSize, weight: .bold)
        case .italic:
            chunk.font = fontStyle == .ui
                ? InterleafFonts.ui(fontSize, weight: .regular, italic: true)
                : InterleafFonts.serif(fontSize, weight: .regular, italic: true)
        case .boldItalic:
            chunk.font = fontStyle == .ui
                ? InterleafFonts.ui(fontSize, weight: .semibold, italic: true)
                : InterleafFonts.serif(fontSize, weight: .bold, italic: true)
        case .plain, .marker:
            break
        }
        result.append(chunk)
    }

    private struct NoteLineCacheKey: Hashable {
        let raw: String
        let isDark: Bool
        let fontStyle: NoteRenderedFontStyle
        let fontSizeTenths: Int
    }

    private static let noteLineCacheLock = NSLock()
    nonisolated(unsafe) private static var noteLineCache: [NoteLineCacheKey: AttributedString] = [:]

    /// Builds a SwiftUI `AttributedString` for rendered note prose turning every `[[ref]]` wiki link,
    /// `@BOOK.CH.V` mention, `http(s)://` URL, and lightweight `*italic*` / `**bold**` emphasis into styled runs.
    static func attributedNoteLine(
        _ raw: String,
        palette: ThemePalette,
        fontStyle: NoteRenderedFontStyle = .serif,
        fontSize: CGFloat = 15
    ) -> AttributedString {
        let key = NoteLineCacheKey(
            raw: raw,
            isDark: palette.isDark,
            fontStyle: fontStyle,
            fontSizeTenths: Int((fontSize * 10).rounded())
        )
        noteLineCacheLock.lock()
        if let hit = noteLineCache[key] {
            noteLineCacheLock.unlock()
            return hit
        }
        noteLineCacheLock.unlock()

        var result = AttributedString()
        for part in splitNoteEmphasis(raw) {
            if part.kind == .marker { continue }
            appendStyledChunk(part.text, emph: part.kind, fontStyle: fontStyle, fontSize: fontSize, to: &result, palette: palette)
        }
        noteLineCacheLock.lock()
        if noteLineCache.count >= 2_048 {
            noteLineCache.removeAll(keepingCapacity: true)
        }
        noteLineCache[key] = result
        noteLineCacheLock.unlock()
        return result
    }

    static func highlightSource(
        _ source: String,
        palette: ThemePalette,
        fontSize: CGFloat = 14.5,
        lineSpacing: CGFloat = 5.5
    ) -> NSAttributedString {
        let storage = NSTextStorage(string: source)
        applyHighlightingInPlace(to: storage, range: nil, palette: palette, fontSize: fontSize, lineSpacing: lineSpacing)
        return NSAttributedString(attributedString: storage)
    }

    static func attributedScript(
        _ source: String,
        palette: ThemePalette,
        fontSize: CGFloat = 13,
        lineSpacing: CGFloat = 4.5
    ) -> AttributedString {
        let nsAttr = highlightSource(source, palette: palette, fontSize: fontSize, lineSpacing: lineSpacing)
        return (try? AttributedString(nsAttr, including: \.uiKit)) ?? AttributedString(source)
    }

    static func baseSourceAttributes(palette: ThemePalette, fontSize: CGFloat = 14.5) -> [NSAttributedString.Key: Any] {
        let paraStyle = NSMutableParagraphStyle()
        paraStyle.lineSpacing = 5.5
        return [
            .font: InterleafFonts.uiMonoFont(fontSize, weight: .regular),
            .foregroundColor: palette.uiInk,
            .paragraphStyle: paraStyle,
        ]
    }

    /// Files above 16k UTF-16 units (~400 lines) highlight lazily around the visible viewport
    /// + 16 KB overscan on scroll so Raw open and Chapter <-> All switches stay < 10ms.
    static let lazyViewportThreshold = 16_000
    private static let viewportOverscan = 16_000

    /// Applies `.leaf` syntax highlighting **in-place** on `NSTextStorage` without replacing text.
    /// Preserves cursor position, scroll offset, TextKit 2 layout, and the native undo stack.
    /// Pass `range` to incrementally re-highlight only the edited line(s) while typing.
    static func applyHighlightingInPlace(
        to textStorage: NSTextStorage,
        range targetRange: NSRange? = nil,
        palette: ThemePalette,
        fontSize: CGFloat = 14.5,
        lineSpacing: CGFloat = 5.5
    ) {
        let text = textStorage.string
        let ns = text as NSString
        guard ns.length > 0 else { return }

        var clamped: NSRange
        if let targetRange {
            let loc = max(0, min(targetRange.location, ns.length))
            let len = max(0, min(targetRange.length, ns.length - loc))
            clamped = ns.lineRange(for: NSRange(location: loc, length: len))
            // Extend through indented lines directly beneath the edited line so toggling `note:` re-highlights its body
            var tailPos = clamped.location + clamped.length
            while tailPos < ns.length {
                var le = 0
                var ce = 0
                ns.getLineStart(nil, end: &le, contentsEnd: &ce, for: NSRange(location: tailPos, length: 0))
                let lineStr = ns.substring(with: NSRange(location: tailPos, length: ce - tailPos))
                let trimmed = lineStr.trimmingCharacters(in: .whitespaces)
                if !trimmed.isEmpty && leadingIndentCount(lineStr) <= 2 {
                    break
                }
                clamped.length = le - clamped.location
                if le <= tailPos { break }
                tailPos = le
            }
        } else {
            clamped = NSRange(location: 0, length: ns.length)
        }
        guard clamped.length > 0 else { return }

        // Separate by scale: on initial full-document load above 120k UTF-16 units,
        // apply clean base monospace styling once; `highlightVisibleRange(in:...)` then
        // highlights the visible viewport + overscan incrementally at 120 FPS.
        if targetRange == nil && clamped.length > lazyViewportThreshold {
            let baseAttrs = baseSourceAttributes(palette: palette, fontSize: fontSize)
            textStorage.beginEditing()
            textStorage.setAttributes(baseAttrs, range: clamped)
            textStorage.endEditing()
            return
        }

        let baseFont = InterleafFonts.uiMonoFont(fontSize, weight: .regular)
        let boldFont = InterleafFonts.uiMonoFont(fontSize, weight: .bold)
        let paraStyle = NSMutableParagraphStyle()
        paraStyle.lineSpacing = lineSpacing
        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: baseFont,
            .foregroundColor: palette.uiInk,
            .paragraphStyle: paraStyle,
        ]

        textStorage.beginEditing()
        textStorage.setAttributes(baseAttrs, range: clamped)

        let chainURLsByLine = chainURLsByLine(in: textStorage.string)
        var (inNote, noteIndent) = noteBodyState(before: clamped.location, in: ns)
        var (draftFenceMaxIndent, draftFenceLen) = draftFenceStateBefore(offset: clamped.location, in: ns)
        var lineNum = oneBasedLineNumber(atUTF16Offset: clamped.location, in: ns)
        var lineStart = clamped.location
        let rangeEnd = clamped.location + clamped.length
        while lineStart < rangeEnd {
            var lineEnd = 0
            var contentsEnd = 0
            ns.getLineStart(nil, end: &lineEnd, contentsEnd: &contentsEnd, for: NSRange(location: lineStart, length: 0))
            let lineLen = contentsEnd - lineStart
            if lineLen > 0 {
                let lineStr = ns.substring(with: NSRange(location: lineStart, length: lineLen))
                if draftFenceLen > 0 {
                    if isDraftFenceCloseLine(lineStr, maxIndent: draftFenceMaxIndent, minColons: draftFenceLen) {
                        textStorage.addAttributes(
                            [.foregroundColor: palette.uiSyntaxColor(for: .blameAi), .font: boldFont],
                            range: NSRange(location: lineStart, length: lineLen)
                        )
                        draftFenceLen = 0
                        draftFenceMaxIndent = 0
                    } else {
                        applyLineAttributesInPlace(
                            lineStr,
                            lineOffset: lineStart,
                            isNoteBody: true,
                            chainURL: nil,
                            to: textStorage,
                            palette: palette,
                            baseFont: baseFont,
                            boldFont: boldFont,
                            paraStyle: paraStyle
                        )
                    }
                    if lineEnd <= lineStart { break }
                    lineStart = lineEnd
                    lineNum += 1
                    continue
                }
                let trimmed = lineStr.trimmingCharacters(in: .whitespaces)
                let indent = leadingIndentCount(lineStr)
                var treatAsNoteBody = false
                if inNote {
                    if trimmed.isEmpty {
                        if nextNonEmptyIndent(after: lineEnd, in: ns) <= noteIndent {
                            inNote = false
                        }
                    } else if indent > noteIndent {
                        treatAsNoteBody = true
                    } else {
                        inNote = false
                    }
                }
                let openInfo = treatAsNoteBody ? nil : draftFenceOpenInfo(lineStr)
                if let openInfo {
                    var offset = lineStart
                    for tok in tokenizeDraftFenceOpenLine(lineStr, indent: openInfo.indent, colons: openInfo.colons) {
                        let tokLen = (tok.text as NSString).length
                        let tokRange = NSRange(location: offset, length: tokLen)
                        switch tok.kind {
                        case .blameAi, .anchor:
                            textStorage.addAttributes(
                                [.foregroundColor: palette.uiSyntaxColor(for: tok.kind), .font: boldFont],
                                range: tokRange
                            )
                        case .tag:
                            textStorage.addAttributes(
                                [.foregroundColor: palette.uiSyntaxColor(for: .tag)],
                                range: tokRange
                            )
                        default:
                            break
                        }
                        offset += tokLen
                    }
                    draftFenceLen = openInfo.colons
                    draftFenceMaxIndent = openInfo.indent
                    if lineEnd <= lineStart { break }
                    lineStart = lineEnd
                    lineNum += 1
                    continue
                }
                if !treatAsNoteBody && (trimmed.hasPrefix("- ") || trimmed.hasPrefix("-\t")) && trimmed.dropFirst(1).trimmingCharacters(in: .whitespaces).isEmpty == false {
                    treatAsNoteBody = true
                }
                applyLineAttributesInPlace(
                    lineStr,
                    lineOffset: lineStart,
                    isNoteBody: treatAsNoteBody,
                    chainURL: treatAsNoteBody ? nil : chainURLsByLine[lineNum],
                    to: textStorage,
                    palette: palette,
                    baseFont: baseFont,
                    boldFont: boldFont,
                    paraStyle: paraStyle
                )
                if !treatAsNoteBody && isNoteHeaderLine(trimmed) {
                    inNote = true
                    noteIndent = indent
                }
            } else if inNote {
                if nextNonEmptyIndent(after: lineEnd, in: ns) <= noteIndent {
                    inNote = false
                }
            }
            if lineEnd <= lineStart { break }
            lineStart = lineEnd
            lineNum += 1
        }
        textStorage.endEditing()
    }

    /// Incrementally highlights only the currently visible viewport (+ 16 KB overscan) of a large
    /// `.leaf` document in `UITextView`, skipping ranges already recorded in `highlightedUTF16`.
    @MainActor
    static func highlightVisibleRange(
        in textView: UITextView,
        palette: ThemePalette,
        fontSize: CGFloat = 14.5,
        highlightedUTF16: inout IndexSet
    ) {
        let totalLen = textView.textStorage.length
        guard totalLen > lazyViewportThreshold else { return }

        let visStart: Int
        let visEnd: Int
        if textView.bounds.height > 1,
           let topPos = textView.closestPosition(to: CGPoint(x: 0, y: max(0, textView.contentOffset.y))),
           let botPos = textView.closestPosition(to: CGPoint(x: max(1, textView.bounds.maxX), y: max(0, textView.contentOffset.y + textView.bounds.height))) {
            let s = textView.offset(from: textView.beginningOfDocument, to: topPos)
            let e = textView.offset(from: textView.beginningOfDocument, to: botPos)
            visStart = max(0, min(s, totalLen))
            visEnd = max(visStart, min(max(e, visStart + 8_000), totalLen))
        } else {
            visStart = 0
            visEnd = min(totalLen, 24_000)
        }

        let lo = max(0, visStart - viewportOverscan)
        let hi = min(totalLen, visEnd + viewportOverscan)
        guard hi > lo else { return }

        let ns = textView.textStorage.string as NSString
        let lineAligned = ns.lineRange(for: NSRange(location: lo, length: hi - lo))
        let alignedLo = lineAligned.location
        let alignedHi = min(totalLen, lineAligned.location + lineAligned.length)
        guard alignedHi > alignedLo else { return }

        let uncovered = IndexSet(integersIn: alignedLo..<alignedHi).subtracting(highlightedUTF16)
        guard !uncovered.isEmpty else { return }

        for span in uncovered.rangeView {
            let chunkLen = min(span.count, 64_000)
            let chunk = NSRange(location: span.lowerBound, length: chunkLen)
            applyHighlightingInPlace(
                to: textView.textStorage,
                range: chunk,
                palette: palette,
                fontSize: fontSize
            )
            let covered = ns.lineRange(for: chunk)
            let covHi = min(totalLen, covered.location + covered.length)
            if covHi > covered.location {
                highlightedUTF16.insert(integersIn: covered.location..<covHi)
            }
        }
    }

    private static func applyLineAttributesInPlace(
        _ line: String,
        lineOffset: Int,
        isNoteBody: Bool = false,
        chainURL: URL? = nil,
        to textStorage: NSTextStorage,
        palette: ThemePalette,
        baseFont: UIFont,
        boldFont: UIFont,
        paraStyle: NSParagraphStyle
    ) {
        let tokens = isNoteBody ? tokenizeNoteBodyLine(line) : tokenizeLine(line)
        var cursor = lineOffset
        var linkedChainTitle = false
        for (tokIdx, tok) in tokens.enumerated() {
            let tokLen = (tok.text as NSString).length
            guard tokLen > 0 else { continue }
            let tokRange = NSRange(location: cursor, length: tokLen)
            cursor += tokLen

            let color = palette.uiSyntaxColor(for: tok.kind)
            if (tok.kind == .string || tok.kind == .plain) && tok.text.contains("[[") {
                textStorage.addAttribute(.foregroundColor, value: color, range: tokRange)
                applyWikilinkAttributesInPlace(
                    tok.text,
                    tokenOffset: tokRange.location,
                    to: textStorage,
                    palette: palette,
                    boldFont: boldFont
                )
                if tok.text.contains("http://") || tok.text.contains("https://") {
                    applyUrlAttributesInPlace(tok.text, tokenOffset: tokRange.location, to: textStorage, palette: palette)
                }
                continue
            }

            let isStrong: Bool
            switch tok.kind {
            case .anchor, .headerKw, .kw, .op, .strongs, .blameAi, .blameHuman, .blameSource, .mdBold, .mdBoldItalic:
                isStrong = true
            default:
                isStrong = false
            }

            var attrs: [NSAttributedString.Key: Any] = [
                .font: isStrong ? boldFont : baseFont,
                .foregroundColor: color,
                .paragraphStyle: paraStyle,
            ]
            if tok.kind == .mdItalic || tok.kind == .mdBoldItalic {
                attrs[.obliqueness] = NSNumber(value: 0.18)
            }

            if let chainURL, !linkedChainTitle, tok.kind == .string {
                linkedChainTitle = true
                attrs[urlLinkKey] = chainURL
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                attrs[.underlineColor] = color.withAlphaComponent(0.38)
            } else if tok.kind == .anchor {
                let rawRef = tok.text.hasPrefix("@") ? String(tok.text.dropFirst()) : tok.text
                if let parsed = BibleCanon.parseRef(rawRef) {
                    attrs[refLinkKey] = parsed.canonical
                }
            } else if tok.kind == .ref && !nonPassageRefTokens.contains(tok.text.uppercased()) {
                if let parsed = BibleCanon.parseRef(tok.text) {
                    attrs[refLinkKey] = parsed.canonical
                }
            } else if tok.kind == .bracket && tok.text == "[[",
                      tokIdx + 1 < tokens.count,
                      tokens[tokIdx + 1].kind == .ref,
                      let parsed = BibleCanon.parseRef(tokens[tokIdx + 1].text) {
                attrs[refLinkKey] = parsed.canonical
            } else if tok.kind == .bracket && tok.text == "]]",
                      tokIdx > 0,
                      tokens[tokIdx - 1].kind == .ref,
                      let parsed = BibleCanon.parseRef(tokens[tokIdx - 1].text) {
                attrs[refLinkKey] = parsed.canonical
            }

            textStorage.setAttributes(attrs, range: tokRange)
            if (tok.kind == .plain || tok.kind == .string || tok.kind == .comment || tok.kind == .mdBold || tok.kind == .mdItalic || tok.kind == .mdBoldItalic) &&
                (tok.text.contains("http://") || tok.text.contains("https://")) {
                applyUrlAttributesInPlace(tok.text, tokenOffset: tokRange.location, to: textStorage, palette: palette)
            }
        }
    }

    private static func applyWikilinkAttributesInPlace(
        _ text: String,
        tokenOffset: Int,
        to textStorage: NSTextStorage,
        palette: ThemePalette,
        boldFont: UIFont
    ) {
        let ns = text as NSString
        let refColor = palette.uiSyntaxColor(for: .ref)
        for m in wikilinkRegex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let inner = ns.substring(with: m.range(at: 1))
            if let parsed = BibleCanon.parseRef(inner) {
                let absRange = NSRange(location: tokenOffset + m.range.location, length: m.range.length)
                textStorage.addAttributes([
                    .font: boldFont,
                    .foregroundColor: refColor,
                    refLinkKey: parsed.canonical,
                ], range: absRange)
            }
        }
    }

    private static func applyUrlAttributesInPlace(
        _ text: String,
        tokenOffset: Int,
        to textStorage: NSTextStorage,
        palette: ThemePalette
    ) {
        let ns = text as NSString
        let urlColor = palette.uiSyntaxColor(for: .ref)
        for m in httpUrlRegex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let raw = ns.substring(with: m.range)
            let cleaned = trimUrlTrailingPunct(raw)
            let cleanedLen = (cleaned as NSString).length
            guard cleanedLen > 8, let url = URL(string: cleaned) else { continue }
            let absRange = NSRange(location: tokenOffset + m.range.location, length: cleanedLen)
            textStorage.addAttributes([
                .foregroundColor: urlColor,
                .underlineStyle: NSUnderlineStyle.single.rawValue,
                .underlineColor: urlColor.withAlphaComponent(0.45),
                urlLinkKey: url,
            ], range: absRange)
        }
    }

    private static let chainCacheLock = NSLock()
    private static nonisolated(unsafe) var cachedChainSource: String = ""
    private static nonisolated(unsafe) var cachedChainURLs: [Int: URL] = [:]

    /// Maps 1-based `chain "..."` header line numbers to their canonical `route.bible` chain URLs
    /// by delegating `.leaf` chain parsing to the single-source Rust FFI core.
    static func chainURLsByLine(in source: String) -> [Int: URL] {
        guard source.contains("chain") else { return [:] }
        chainCacheLock.lock()
        if source == cachedChainSource {
            let hit = cachedChainURLs
            chainCacheLock.unlock()
            return hit
        }
        chainCacheLock.unlock()

        let doc = InterleafFFI.parseDocument(source)
        var map: [Int: URL] = [:]
        for chain in doc.chains {
            if let url = BibleCanon.routeBibleChainURL(refs: chain.refs, name: chain.name, rel: chain.rel) {
                map[chain.line] = url
            }
        }
        chainCacheLock.lock()
        cachedChainSource = source
        cachedChainURLs = map
        chainCacheLock.unlock()
        return map
    }

    private static func oneBasedLineNumber(atUTF16Offset offset: Int, in ns: NSString) -> Int {
        let clamped = max(0, min(offset, ns.length))
        guard clamped > 0 else { return 1 }
        var line = 1
        var idx = 0
        while idx < clamped {
            if ns.character(at: idx) == 10 { line += 1 }
            idx += 1
        }
        return line
    }

    /// Resolves a safe `http://` or `https://` URL touching `utf16Offset` on the active line,
    /// or the canonical `route.bible` chain URL when `utf16Offset` sits on a `chain "..."` header line.
    static func urlAtUTF16Offset(_ utf16Offset: Int, in source: String) -> URL? {
        let hasHttp = source.contains("http://") || source.contains("https://")
        let hasChain = source.contains("chain")
        guard hasHttp || hasChain else { return nil }
        let ns = source as NSString
        guard ns.length > 0 else { return nil }
        let clamped = max(0, min(utf16Offset, ns.length))
        var lineStart = 0
        var lineEnd = 0
        var contentsEnd = 0
        let probe = clamped == ns.length ? max(0, ns.length - 1) : clamped
        ns.getLineStart(&lineStart, end: &lineEnd, contentsEnd: &contentsEnd, for: NSRange(location: probe, length: 0))
        if clamped == ns.length && contentsEnd < lineEnd { return nil }
        let lineLen = contentsEnd - lineStart
        guard lineLen > 0 else { return nil }
        let lineStr = ns.substring(with: NSRange(location: lineStart, length: lineLen))
        let localOffset = clamped - lineStart
        if hasHttp {
            for m in httpUrlRegex.matches(in: lineStr, range: NSRange(location: 0, length: lineLen)) {
                let raw = (lineStr as NSString).substring(with: m.range)
                let cleaned = trimUrlTrailingPunct(raw)
                let cleanedLen = (cleaned as NSString).length
                guard cleanedLen > 8, let url = URL(string: cleaned) else { continue }
                if localOffset >= m.range.location && localOffset <= m.range.location + cleanedLen {
                    return url
                }
            }
        }
        if hasChain {
            let lineNum = oneBasedLineNumber(atUTF16Offset: lineStart, in: ns)
            if let chainURL = chainURLsByLine(in: source)[lineNum] {
                return chainURL
            }
        }
        return nil
    }

    /// Resolves the canonical Bible reference under or immediately adjacent to `utf16Offset`
    /// in a `.leaf` source string (`@REF` anchor, `xref` target, or `[[REF]]` wikilink).
    /// Runs strictly on the single line containing `utf16Offset` via the Rust-backed `BibleCanon.parseRef`.
    static func refAtUTF16Offset(_ utf16Offset: Int, in source: String) -> String? {
        let ns = source as NSString
        guard ns.length > 0 else { return nil }
        let clamped = max(0, min(utf16Offset, ns.length))
        var lineStart = 0
        var lineEnd = 0
        var contentsEnd = 0
        let probe = clamped == ns.length ? max(0, ns.length - 1) : clamped
        ns.getLineStart(&lineStart, end: &lineEnd, contentsEnd: &contentsEnd, for: NSRange(location: probe, length: 0))
        // If caret sits right after a trailing newline at EOF, it's on a new empty line (not the previous line's ref).
        if clamped == ns.length && contentsEnd < lineEnd {
            return nil
        }
        let lineLen = contentsEnd - lineStart
        guard lineLen > 0 else { return nil }
        let lineStr = ns.substring(with: NSRange(location: lineStart, length: lineLen))
        let localOffset = clamped - lineStart
        guard localOffset >= 0 && localOffset <= lineLen else { return nil }

        let (inNote, noteIndent) = noteBodyState(before: lineStart, in: ns)
        let trimmed = lineStr.trimmingCharacters(in: .whitespaces)
        let indent = leadingIndentCount(lineStr)
        let isNoteBody = inNote && !trimmed.isEmpty && indent > noteIndent

        let tokens = isNoteBody ? tokenizeNoteBodyLine(lineStr) : tokenizeLine(lineStr)
        var cursor = 0
        for tok in tokens {
            let tokLen = (tok.text as NSString).length
            guard tokLen > 0 else { continue }
            let start = cursor
            let end = cursor + tokLen
            cursor = end

            if (tok.kind == .string || tok.kind == .plain) && tok.text.contains("[[") {
                let tokNS = tok.text as NSString
                for m in wikilinkRegex.matches(in: tok.text, range: NSRange(location: 0, length: tokNS.length)) {
                    let absStart = start + m.range.location
                    let absEnd = absStart + m.range.length
                    if localOffset >= absStart && localOffset <= absEnd {
                        let inner = tokNS.substring(with: m.range(at: 1))
                        if let parsed = BibleCanon.parseRef(inner) {
                            return parsed.canonical
                        }
                    }
                }
                continue
            }

            guard localOffset >= start && localOffset <= end else { continue }
            if tok.kind == .anchor {
                let rawRef = tok.text.hasPrefix("@") ? String(tok.text.dropFirst()) : tok.text
                if let parsed = BibleCanon.parseRef(rawRef) {
                    return parsed.canonical
                }
            } else if tok.kind == .ref && !nonPassageRefTokens.contains(tok.text.uppercased()) {
                if let parsed = BibleCanon.parseRef(tok.text) {
                    return parsed.canonical
                }
            }
        }
        return nil
    }

    // MARK: - Live Omnibox Query Syntax Highlighting (matching src/core/highlight.ts `tokenizeQueryInput`)

    private static let qlTargets: Set<String> = [
        "verses", "marks", "xrefs", "notes", "reads", "artifacts", "chains", "chapters", "drafts",
    ]
    private static let qlKws: Set<String> = [
        "where", "group", "order", "limit", "asc", "desc",
    ]
    private static let qlOps: Set<String> = [
        "and", "or", "not", "in", "contains",
    ]
    private static let qlFields: Set<String> = [
        "ref", "from", "to", "links", "scope", "strongs", "has", "text", "word", "entity",
        "testament", "section", "book", "by", "via", "actor", "verified", "trusted", "style",
        "tag", "rel", "plan", "tr", "date", "kind", "file", "bidirectional",
    ]
    private static let qlBookCodes: Set<String> = Set(BibleCanon.books.map(\.code))
        .union(["OT", "NT", "DC", "BSB", "KJV"])

    private static let qlRegex = try! NSRegularExpression(
        pattern: #"("(?:[^"\\]|\\.)*")|(\/(?:[^/\\]|\\.)+\/[gimsuy]*)|(\b(?:human|source|group):"(?:[^"\\]|\\.)*"|\b(?:ai|human|source|group|rule|tool):[A-Za-z0-9._*-]+)|(\b\d{4}-\d{2}-(?:\d{2}|\*)|\b\d{4}-\*)|(\b[GH]\d{1,5}\b)|(\b(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d+(?:\.\d+(?:-\d+(?:\.\d+)?)?)?\b)|(#[A-Za-z][A-Za-z0-9_-]*)|(<->|->|--|!=|!~|>=|<=|[=~<>()])|(\b(?:text|word)\[[A-Za-z0-9_-]{2,12}\])|(\b[A-Za-z][A-Za-z0-9_-]*\b)"#,
        options: [.caseInsensitive]
    )

    private static let queryStartRegex = try! NSRegularExpression(
        pattern: #"^\s*(?:verses|marks|xrefs|notes|reads|artifacts|chains|chapters|drafts|where|all)\b|^\s*(?:not\s+)?(?:has|contains)\s+|^\s*(?:ref|from|to|links)\s+(?:not\s+)?in\b|(<->|->|--|!=|!~|>=|<=|[=~])"#,
        options: [.caseInsensitive]
    )

    /// Returns true when the input contains structured QL syntax (target/keyword/operator).
    static func isStructuredQueryLike(_ input: String) -> Bool {
        let ns = input as NSString
        guard ns.length > 0 else { return false }
        return queryStartRegex.firstMatch(in: input, range: NSRange(location: 0, length: ns.length)) != nil
    }

    /// Highlights live Omnibox QL queries (`artifacts where by = ai:* and verified = none`,
    /// `verses where strongs = G5485 and ref in ROM`) as well as inline `#tags`, Strong's codes,
    /// blame actors, and canonical refs — matching `tokenizeQueryInput` on the website.
    static func tokenizeQueryInput(_ input: String) -> [HighlightToken] {
        guard !input.isEmpty else { return [] }
        let ns = input as NSString
        let structuredMode = isStructuredQueryLike(input)
        var out: [HighlightToken] = []
        var last = 0
        var tokenIdx = 0
        var prevWordLower = ""

        for m in qlRegex.matches(in: input, range: NSRange(location: 0, length: ns.length)) {
            let r = m.range
            if r.location > last {
                out.append(HighlightToken(kind: .plain, text: ns.substring(with: NSRange(location: last, length: r.location - last))))
            }
            let text = ns.substring(with: r)
            var kind: LeafTokenKind = .plain

            if m.range(at: 1).location != NSNotFound {
                kind = .string
                prevWordLower = ""
            } else if m.range(at: 2).location != NSNotFound {
                kind = .regex
                prevWordLower = ""
            } else if m.range(at: 3).location != NSNotFound {
                let lower = text.lowercased()
                if lower.hasPrefix("ai:") { kind = .blameAi }
                else if lower.hasPrefix("human:") { kind = .blameHuman }
                else { kind = .blameSource }
                prevWordLower = ""
            } else if m.range(at: 4).location != NSNotFound {
                kind = .date
                prevWordLower = ""
            } else if m.range(at: 5).location != NSNotFound {
                kind = .strongs
                prevWordLower = ""
            } else if m.range(at: 6).location != NSNotFound {
                kind = .ref
                prevWordLower = ""
            } else if m.range(at: 7).location != NSNotFound {
                kind = .tag
                prevWordLower = ""
            } else if m.range(at: 8).location != NSNotFound {
                kind = .op
                prevWordLower = ""
            } else if m.range(at: 9).location != NSNotFound {
                kind = .kw
                prevWordLower = ""
            } else if m.range(at: 10).location != NSNotFound {
                let lower = text.lowercased()
                if structuredMode {
                    if tokenIdx == 0 && qlTargets.contains(lower) {
                        kind = .anchor
                    } else if qlKws.contains(lower) {
                        kind = .headerKw
                    } else if qlOps.contains(lower) || (prevWordLower == "has" && lower == "no") {
                        kind = .op
                    } else if qlFields.contains(lower) {
                        kind = .kw
                    } else if styleWords.contains(lower) {
                        switch lower {
                        case "gold": kind = .styleGold
                        case "blue": kind = .styleBlue
                        case "green": kind = .styleGreen
                        case "pink": kind = .stylePink
                        case "purple": kind = .stylePurple
                        case "orange": kind = .styleOrange
                        case "underline": kind = .styleUnderline
                        default: kind = .plain
                        }
                    } else if qlBookCodes.contains(text.uppercased()) {
                        kind = .ref
                    }
                }
                prevWordLower = lower
            }

            out.append(HighlightToken(kind: kind, text: text))
            last = r.location + r.length
            tokenIdx += 1
        }

        if last < ns.length {
            out.append(HighlightToken(kind: .plain, text: ns.substring(from: last)))
        }
        return out
    }

    static func applyQueryHighlightingInPlace(
        to textStorage: NSTextStorage,
        palette: ThemePalette,
        isStructured: Bool
    ) {
        let input = textStorage.string
        let ns = input as NSString
        guard ns.length > 0 else { return }

        let fontSize: CGFloat = isStructured ? 14.5 : 16
        let baseFont = isStructured
            ? InterleafFonts.uiMonoFont(fontSize, weight: .regular)
            : InterleafFonts.uiSansFont(fontSize, weight: .regular)
        let boldFont = isStructured
            ? InterleafFonts.uiMonoFont(fontSize, weight: .bold)
            : InterleafFonts.uiSansFont(fontSize, weight: .bold)

        let paraStyle = NSMutableParagraphStyle()
        paraStyle.lineSpacing = isStructured ? 3.5 : 2.5

        textStorage.beginEditing()
        textStorage.setAttributes([
            .font: baseFont,
            .foregroundColor: palette.uiInk,
            .paragraphStyle: paraStyle,
        ], range: NSRange(location: 0, length: ns.length))

        var cursor = 0
        for tok in tokenizeQueryInput(input) {
            let tokLen = (tok.text as NSString).length
            guard tokLen > 0 else { continue }
            let tokRange = NSRange(location: cursor, length: tokLen)
            cursor += tokLen

            let isBold: Bool
            switch tok.kind {
            case .anchor, .headerKw, .kw, .op, .ref, .strongs,
                 .blameAi, .blameHuman, .blameSource,
                 .styleGold, .styleBlue, .styleGreen, .stylePink, .stylePurple, .styleOrange, .styleUnderline:
                isBold = true
            default:
                isBold = false
            }

            var attrs: [NSAttributedString.Key: Any] = [
                .font: isBold ? boldFont : baseFont,
                .foregroundColor: palette.uiSyntaxColor(for: tok.kind),
                .paragraphStyle: paraStyle,
            ]

            switch tok.kind {
            case .styleGold: attrs[.backgroundColor] = palette.uiHighlightColor(for: .gold)
            case .styleBlue: attrs[.backgroundColor] = palette.uiHighlightColor(for: .blue)
            case .styleGreen: attrs[.backgroundColor] = palette.uiHighlightColor(for: .green)
            case .stylePink: attrs[.backgroundColor] = palette.uiHighlightColor(for: .pink)
            case .stylePurple: attrs[.backgroundColor] = palette.uiHighlightColor(for: .purple)
            case .styleOrange: attrs[.backgroundColor] = palette.uiHighlightColor(for: .orange)
            case .styleUnderline:
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                attrs[.underlineColor] = palette.uiAccent
            default:
                break
            }

            textStorage.setAttributes(attrs, range: tokRange)
        }
        textStorage.endEditing()
    }

    struct NoteBulletLine: Equatable {
        let level: Int
        let marker: String
        let body: String
    }

    /// Parses `- `, `-- `, `--- `, `* `, or `• ` bullet lines inside a note while preserving
    /// 2-space nesting levels (1..3) so Reader and Passage Sheet render structured thoughts identically to Web.
    static func parseNoteBulletLine(_ rawLine: String) -> NoteBulletLine? {
        var leadingSpaces = 0
        var idx = rawLine.startIndex
        while idx < rawLine.endIndex {
            let ch = rawLine[idx]
            if ch == " " {
                leadingSpaces += 1
            } else if ch == "\t" {
                leadingSpaces += 2
            } else {
                break
            }
            idx = rawLine.index(after: idx)
        }
        let rest = rawLine[idx...]
        guard !rest.isEmpty else { return nil }

        let markerLen: Int
        let dashCount: Int
        if rest.hasPrefix("--- ") {
            markerLen = 4
            dashCount = 3
        } else if rest.hasPrefix("-- ") {
            markerLen = 3
            dashCount = 2
        } else if rest.hasPrefix("- ") {
            markerLen = 2
            dashCount = 1
        } else if rest.hasPrefix("* ") || rest.hasPrefix("• ") {
            markerLen = 2
            dashCount = 1
        } else {
            return nil
        }

        let body = String(rest.dropFirst(markerLen)).trimmingCharacters(in: .whitespaces)
        let level = min(3, dashCount > 1 ? dashCount : (leadingSpaces / 2) + 1)
        let marker = level == 1 ? "•" : (level == 2 ? "◦" : "▪")
        return NoteBulletLine(level: level, marker: marker, body: body)
    }
}
