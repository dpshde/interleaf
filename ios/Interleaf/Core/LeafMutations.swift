import Foundation

/// True 2-way GUI <-> `.leaf` plain-text mutations matching `src/core/parser.ts`.
enum LeafMutations {
    static func todayISO() -> String {
        let fmt = DateFormatter()
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = .current
        fmt.dateFormat = "yyyy-MM-dd"
        return fmt.string(from: Date())
    }

    static func sanitizeAuthorSlug(_ raw: String) -> String {
        let lowered = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let stripped = lowered.hasPrefix("human:") ? String(lowered.dropFirst(6)) : lowered
        let cleaned = stripped.unicodeScalars.map { scalar -> Character in
            let c = Character(scalar)
            if c.isASCII && (c.isLetter || c.isNumber || c == "." || c == "_" || c == "-") {
                return c
            }
            return "-"
        }
        let joined = String(cleaned)
            .replacingOccurrences(of: "-+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-_."))
        return String(joined.prefix(32))
    }

    static func updateHumanHeaderActor(in source: String, actor: String) -> String {
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        for i in 0..<lines.count {
            let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("@") || trimmed.hasPrefix("chain ") || trimmed.hasPrefix("rule ") {
                break
            }
            if trimmed.hasPrefix("by ") {
                lines[i] = "by \(actor)"
                return lines.joined(separator: "\n")
            }
        }
        lines.insert("by \(actor)", at: 0)
        return lines.joined(separator: "\n")
    }

    static func insertIntoRefBlock(source: String, ref: String, stmt: String) -> String {
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let blockHeader = "@\(ref)"
        for i in 0..<lines.count {
            if lines[i].trimmingCharacters(in: .whitespaces) == blockHeader {
                var j = i + 1
                while j < lines.count {
                    let cur = lines[j]
                    if cur.trimmingCharacters(in: .whitespaces).isEmpty { break }
                    if cur.first == " " || cur.first == "\t" {
                        j += 1
                    } else {
                        break
                    }
                }
                lines.insert(stmt, at: j)
                return lines.joined(separator: "\n")
            }
        }
        let base = source.trimmingCharacters(in: .newlines)
        return "\(base)\n\n\(blockHeader)\n\(stmt)\n"
    }

    /// True 2-way highlight toggle/replace:
    /// Same style -> remove; different style -> replace in place; none -> insert new `mark <style>`.
    static func applyGuiMark(source: String, ref: String, style: MarkStyle, actor: String = "human:reader") -> String {
        let doc = InterleafFFI.parseDocument(source)
        for a in doc.artifacts {
            if case .mark(let m) = a,
               m.ref == ref,
               m.quote == nil,
               m.ruleName == nil,
               m.blame.actorKind == .human {
                if m.style == style {
                    return deleteLines(from: source, startLine: m.line, endLine: m.endLine)
                }
                var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
                let idx = m.line - 1
                if idx >= 0 && idx < lines.count {
                    lines[idx] = lines[idx].replacingOccurrences(
                        of: #"^(\s*mark\s+)\S+"#,
                        with: "$1\(style.rawValue)",
                        options: .regularExpression
                    )
                    return lines.joined(separator: "\n")
                }
            }
        }
        let needBy = doc.header.by != actor
        let meta = needBy ? " [by \(actor)]" : ""
        return insertIntoRefBlock(source: source, ref: ref, stmt: "  mark \(style.rawValue)\(meta)")
    }

    static func applyGuiPhraseMark(
        source: String,
        ref: String,
        style: MarkStyle,
        phrase: String,
        actor: String = "human:reader",
        translation: BibleTranslation? = nil
    ) -> String {
        let cleanPhrase = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\"", with: "\\\"")
        guard !cleanPhrase.isEmpty else {
            return applyGuiMark(source: source, ref: ref, style: style, actor: actor)
        }
        let doc = InterleafFFI.parseDocument(source)
        var metaParts: [String] = []
        if doc.header.by != actor { metaParts.append("by \(actor)") }
        if let tr = translation { metaParts.append("tr \(tr.rawValue)") }
        let meta = metaParts.isEmpty ? "" : " [\(metaParts.joined(separator: ", "))]"
        return insertIntoRefBlock(source: source, ref: ref, stmt: "  mark \(style.rawValue) \"\(cleanPhrase)\"\(meta)")
    }

    static func applyGuiXref(
        source: String,
        anchorRef: String,
        targetRef: String,
        actor: String = "human:reader",
        bidirectional: Bool = false,
        rel: String? = nil
    ) -> String {
        let doc = InterleafFFI.parseDocument(source)
        let exists = doc.artifacts.contains { a in
            guard case .xref(let x) = a else { return false }
            return (x.from == anchorRef && x.to == targetRef) ||
                (x.bidirectional && x.from == targetRef && x.to == anchorRef)
        }
        if exists { return source }
        var metaParts: [String] = []
        if let rel, !rel.isEmpty, rel != "see" { metaParts.append("rel \(rel)") }
        if doc.header.by != actor { metaParts.append("by \(actor)") }
        let meta = metaParts.isEmpty ? "" : " [\(metaParts.joined(separator: ", "))]"
        let arrow = bidirectional ? "<->" : "->"
        return insertIntoRefBlock(source: source, ref: anchorRef, stmt: "  xref \(arrow) \(targetRef)\(meta)")
    }

    static func applyGuiRead(
        source: String,
        ref: String,
        date: String = todayISO(),
        plan: String? = nil,
        actor: String = "human:reader"
    ) -> String {
        let doc = InterleafFFI.parseDocument(source)
        let existing: [ReadArtifact] = doc.artifacts.compactMap { a in
            guard case .read(let r) = a,
                  r.ref == ref,
                  r.plan == plan,
                  r.blame.by == actor
            else { return nil }
            return r
        }
        if existing.contains(where: { $0.date == date }) { return source }
        if let last = existing.last {
            var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
            let idx = last.line - 1
            if idx >= 0 && idx < lines.count {
                let (body, bracket) = splitTrailingBracket(lines[idx])
                lines[idx] = "  \(body), \(date)\(bracket.isEmpty ? "" : " \(bracket)")"
                return lines.joined(separator: "\n")
            }
        }
        var metaParts: [String] = []
        if let plan, !plan.isEmpty { metaParts.append("plan \"\(plan)\"") }
        if doc.header.by != actor { metaParts.append("by \(actor)") }
        let suffix = metaParts.isEmpty ? "" : " [\(metaParts.joined(separator: ", "))]"
        return insertIntoRefBlock(source: source, ref: ref, stmt: "  read \(date)\(suffix)")
    }

    static func updateNoteLines(source: String, startLine: Int, endLine: Int, nextText: String) -> String {
        let cleaned = nextText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else {
            return deleteLines(from: source, startLine: startLine, endLine: endLine)
        }
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let sIdx = max(0, startLine - 1)
        let count = max(1, min(lines.count - sIdx, endLine - startLine + 1))
        let origHeader = sIdx < lines.count ? lines[sIdx] : ""
        let (body, bracket) = splitTrailingBracket(origHeader)
        let metaStr = bracket.isEmpty ? "" : " \(bracket)"

        var existingTags: [String] = []
        let afterContent: String
        if body.hasPrefix("note:") {
            afterContent = String(body.dropFirst(5))
        } else {
            afterContent = body.replacingOccurrences(
                of: #"^note\s+"(?:[^"\\]|\\.)*""#,
                with: "",
                options: .regularExpression
            )
        }
        for tok in afterContent.split(whereSeparator: \.isWhitespace) where tok.hasPrefix("#") {
            let s = String(tok)
            if !existingTags.contains(s) { existingTags.append(s) }
        }
        existingTags.sort()
        let tagStr = existingTags.isEmpty ? "" : " \(existingTags.joined(separator: " "))"

        let replacement: [String]
        if cleaned.contains("\"") || cleaned.contains("\n") {
            let bodyLines = cleaned.components(separatedBy: "\n").map { l in
                let t = l.trimmingCharacters(in: .whitespaces)
                return t.isEmpty ? "" : "    \(t)"
            }
            replacement = ["  note:\(tagStr)\(metaStr)"] + bodyLines
        } else {
            replacement = ["  note \"\(cleaned)\"\(tagStr)\(metaStr)"]
        }
        lines.replaceSubrange(sIdx..<(sIdx + count), with: replacement)
        return lines.joined(separator: "\n")
    }

    static func deleteLines(from source: String, startLine: Int, endLine: Int) -> String {
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let sIdx = max(0, startLine - 1)
        guard sIdx < lines.count else { return source }
        let count = max(1, min(lines.count - sIdx, endLine - startLine + 1))
        lines.removeSubrange(sIdx..<(sIdx + count))

        if sIdx > 0 && lines[sIdx - 1].trimmingCharacters(in: .whitespaces).hasPrefix("@") {
            let next = sIdx < lines.count ? lines[sIdx] : nil
            let nextIsIndented = next.map { ($0.first == " " || $0.first == "\t") && !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? false
            if !nextIsIndented {
                lines.remove(at: sIdx - 1)
            }
        }
        let joined = lines.joined(separator: "\n")
            .replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return joined + "\n"
    }

    static func verifyLine(in source: String, lineNum: Int, verifier: String = "human:reader") -> String {
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let idx = lineNum - 1
        guard idx >= 0 && idx < lines.count else { return source }
        let line = lines[idx]
        let today = todayISO()
        let (body, bracket) = splitTrailingBracket(line)
        let indent = String(line.prefix(while: { $0 == " " || $0 == "\t" }))
        if !bracket.isEmpty {
            let inner = String(bracket.dropFirst().dropLast())
            var parts = inner.split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty && !$0.hasPrefix("status ") && !$0.hasPrefix("verified ") }
            parts.append("verified \(verifier) \(today)")
            lines[idx] = "\(indent)\(body) [\(parts.joined(separator: ", "))]"
        } else {
            lines[idx] = "\(line.trimmingCharacters(in: CharacterSet(charactersIn: " \t"))) [verified \(verifier) \(today)]"
        }
        return lines.joined(separator: "\n")
    }

    static func applyRule(
        source: String,
        ruleName: String,
        whereExpr: String,
        style: MarkStyle,
        actor: String = "human:reader",
        tags: [String] = []
    ) -> String {
        let cleanName = ruleName.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\"", with: "'")
        let finalName = cleanName.isEmpty ? "Custom Study Layer" : cleanName
        let cleanWhere = whereExpr.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanWhere.isEmpty else { return source }

        let doc = InterleafFFI.parseDocument(source)
        let normWhere = cleanWhere.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).lowercased()
        let cleanTags = Array(Set(tags.compactMap { raw -> String? in
            let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return nil }
            let prefixed = t.hasPrefix("#") ? t : "#\(t.lowercased())"
            return prefixed.count > 1 ? prefixed : nil
        })).sorted()
        let tagSuffix = cleanTags.isEmpty ? "" : " \(cleanTags.joined(separator: " "))"

        if let existing = doc.rules.first(where: { r in
            r.blame.actorKind == .human &&
            r.style != nil &&
            r.whereExpr.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces).lowercased() == normWhere
        }) {
            var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
            let lo = max(0, existing.line - 1)
            let hi = min(lines.count, existing.endLine)
            for i in lo..<hi {
                let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
                if trimmed.hasPrefix("mark ") {
                    let indent = String(lines[i].prefix(while: { $0 == " " || $0 == "\t" }))
                    lines[i] = "\(indent)mark \(style.rawValue)\(tagSuffix)"
                    return lines.joined(separator: "\n")
                }
            }
        }

        let meta = doc.header.by != actor ? " [by \(actor)]" : ""
        let base = source.trimmingCharacters(in: .newlines)
        return "\(base)\n\nrule \"\(finalName)\"\(meta)\n  where \(cleanWhere)\n  mark \(style.rawValue)\(tagSuffix)\n"
    }

    static func appendRefToChain(source: String, chainName: String, ref: String, actor: String = "human:reader") -> String {
        let cleanName = chainName.trimmingCharacters(in: CharacterSet(charactersIn: " \""))
        guard !cleanName.isEmpty else { return source }
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        for i in 0..<lines.count {
            let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
            if trimmed.lowercased().hasPrefix("chain \"\(cleanName.lowercased())\"") {
                var j = i + 1
                while j < lines.count && (lines[j].first == " " || lines[j].first == "\t") && !lines[j].trimmingCharacters(in: .whitespaces).isEmpty {
                    j += 1
                }
                let targetIdx = j - 1
                if targetIdx > i {
                    lines[targetIdx] = "\(lines[targetIdx].trimmingCharacters(in: CharacterSet(charactersIn: " \t"))) -> \(ref)"
                } else {
                    lines.insert("  \(ref)", at: i + 1)
                }
                return lines.joined(separator: "\n")
            }
        }
        let doc = InterleafFFI.parseDocument(source)
        let meta = doc.header.by != actor ? " [by \(actor)]" : ""
        return "\(source.trimmingCharacters(in: .newlines))\n\nchain \"\(cleanName)\"\(meta)\n  \(ref)\n"
    }

    /// Handles Passage Sheet inline composer commands (`/mark`, `/xref`, `/read`, `/chain`, `-> REF`, `<-> REF`, or plain note prose with `#tags`).
    static func applyInlineInput(source: String, ref: String, rawInput: String, actor: String = "human:reader") -> String {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return source }

        let input = trimmed.hasPrefix("/") ? String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces) : trimmed
        let lower = input.lowercased()

        // Mark command: `mark gold ["phrase"] [#tag]`
        if lower.hasPrefix("mark ") {
            let rest = String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let parts = rest.split(maxSplits: 1, whereSeparator: \.isWhitespace)
            if let styleRaw = parts.first.map({ String($0).lowercased() }),
               let style = MarkStyle(rawValue: styleRaw) {
                if parts.count > 1 {
                    let remainder = String(parts[1]).trimmingCharacters(in: .whitespaces)
                    if remainder.hasPrefix("\"") {
                        let doc = InterleafFFI.parseDocument(source)
                        let meta = doc.header.by != actor && !remainder.contains("[") ? " [by \(actor)]" : ""
                        return insertIntoRefBlock(source: source, ref: ref, stmt: "  mark \(style.rawValue) \(remainder)\(meta)")
                    }
                    return applyGuiPhraseMark(source: source, ref: ref, style: style, phrase: remainder, actor: actor)
                }
                return applyGuiMark(source: source, ref: ref, style: style, actor: actor)
            }
        }

        // Xref command: `-> ROM.5.1`, `<-> GAL.4.6`, `xref -> ROM.5.1 [rel parallel]`
        if lower.hasPrefix("xref ") || input.hasPrefix("->") || input.hasPrefix("<->") {
            let body = lower.hasPrefix("xref ") ? String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces) : input
            let bidir = body.hasPrefix("<->")
            let afterArrow = body.hasPrefix("<->") ? String(body.dropFirst(3)) : (body.hasPrefix("->") ? String(body.dropFirst(2)) : body)
            let targetRaw = afterArrow.trimmingCharacters(in: .whitespaces).components(separatedBy: "[").first?.trimmingCharacters(in: .whitespaces) ?? ""
            if let parsed = BibleCanon.parseRef(targetRaw) {
                return applyGuiXref(source: source, anchorRef: ref, targetRef: parsed.canonical, actor: actor, bidirectional: bidir)
            }
        }

        // Read command: `read` or `read 2026-12-15`
        if lower == "read" || lower.hasPrefix("read ") {
            let rest = lower == "read" ? "" : String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let date = (rest.isEmpty || rest.lowercased() == "today") ? todayISO() : rest
            return applyGuiRead(source: source, ref: ref, date: date, actor: actor)
        }

        // Chain command: `chain "Name"`
        if lower.hasPrefix("chain ") {
            let name = String(input.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            return appendRefToChain(source: source, chainName: name, ref: ref, actor: actor)
        }

        // Default: plain prose note (extracting trailing #tags cleanly)
        let doc = InterleafFFI.parseDocument(source)
        let meta = doc.header.by != actor ? " [by \(actor)]" : ""
        var textBody = trimmed
        if lower.hasPrefix("note ") {
            textBody = String(input.dropFirst(5)).trimmingCharacters(in: CharacterSet(charactersIn: " \""))
        }

        // Pull trailing #tags out into `.leaf` tag positions
        var trailingTags: [String] = []
        var tokens = textBody.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        while let last = tokens.last, last.hasPrefix("#"), last.count > 1,
              last.dropFirst().allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) {
            trailingTags.insert(last, at: 0)
            tokens.removeLast()
        }
        let cleanedNote = tokens.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        let tagStr = trailingTags.isEmpty ? "" : " \(trailingTags.joined(separator: " "))"

        if cleanedNote.contains("\"") || cleanedNote.contains("\n") {
            let indented = cleanedNote.components(separatedBy: "\n").map { "    \($0)" }.joined(separator: "\n")
            return insertIntoRefBlock(source: source, ref: ref, stmt: "  note:\(tagStr)\(meta)\n\(indented)")
        } else {
            let finalNote = cleanedNote.isEmpty ? textBody.replacingOccurrences(of: "\"", with: "'") : cleanedNote
            return insertIntoRefBlock(source: source, ref: ref, stmt: "  note \"\(finalNote)\"\(tagStr)\(meta)")
        }
    }

    static func applyDiagnosticFix(source: String, diagnostic: Diagnostic, defaultActor: String) -> String {
        var lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let idx = max(0, diagnostic.line - 1)
        switch diagnostic.code {
        case "E001":
            return "by \(defaultActor)\n" + source
        case "E003", "W005":
            guard idx < lines.count else { return source }
            let trimmed = lines[idx].trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("status ") {
                lines.remove(at: idx)
                return lines.joined(separator: "\n")
            }
            lines[idx] = lines[idx]
                .replacingOccurrences(of: #",?\s*status\s+\S+"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"\[\s*,\s*"#, with: "[", options: .regularExpression)
                .replacingOccurrences(of: #"\s*\[\s*\]"#, with: "", options: .regularExpression)
            return lines.joined(separator: "\n")
        case "W002":
            guard idx < lines.count else { return source }
            lines.remove(at: idx)
            return lines.joined(separator: "\n")
        case "W003":
            return InterleafFFI.formatDocument(source)
        default:
            return InterleafFFI.formatDocument(source)
        }
    }

    // MARK: - Chapter-Scoped Raw Editor Extract & Splice

    private struct TopLevelSegment {
        enum Kind { case header, anchor, other }
        let kind: Kind
        let startLine: Int
        let endLine: Int
        let matchesChapter: Bool
    }

    private static func anchorMatchesChapter(_ rawAnchor: String, chapterRef: String) -> Bool {
        let parts = chapterRef.split(separator: ".")
        guard parts.count >= 2, let chapNum = Int(parts[1]) else { return false }
        let chapBook = String(parts[0])
        guard let parsed = BibleCanon.parseRef(rawAnchor),
              parsed.book == chapBook,
              let startCh = parsed.chapter
        else { return false }
        let endCh = parsed.endChapter ?? startCh
        return chapNum >= startCh && chapNum <= endCh
    }

    private static func partitionSegments(lines: [String], chapterRef: String) -> [TopLevelSegment] {
        var segments: [TopLevelSegment] = []
        func isBlockStart(_ line: String) -> Bool {
            line.hasPrefix("@") || line.lowercased().hasPrefix("chain ") || line.lowercased().hasPrefix("rule ")
        }

        var i = 0
        let headerStart = 0
        while i < lines.count && !isBlockStart(lines[i]) { i += 1 }
        if i < lines.count && isBlockStart(lines[i]) {
            while i > headerStart && lines[i - 1].hasPrefix("#") { i -= 1 }
        }
        var headerEnd = i
        while headerEnd > headerStart && lines[headerEnd - 1].trimmingCharacters(in: .whitespaces).isEmpty {
            headerEnd -= 1
        }
        if headerEnd > headerStart {
            segments.append(TopLevelSegment(kind: .header, startLine: headerStart, endLine: headerEnd, matchesChapter: false))
        }

        while i < lines.count {
            if lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                i += 1
                continue
            }
            let start = i
            var anchorIdx: Int?
            if lines[i].hasPrefix("@") {
                anchorIdx = i
            } else if lines[i].hasPrefix("#") {
                var c = i
                while c < lines.count && lines[c].hasPrefix("#") { c += 1 }
                if c < lines.count && lines[c].hasPrefix("@") { anchorIdx = c }
            }

            i = (anchorIdx ?? start) + 1
            while i < lines.count {
                let cur = lines[i]
                if !cur.trimmingCharacters(in: .whitespaces).isEmpty && cur.first != " " && cur.first != "\t" {
                    break
                }
                i += 1
            }
            var end = i
            while end > start && lines[end - 1].trimmingCharacters(in: .whitespaces).isEmpty {
                end -= 1
            }

            if let aIdx = anchorIdx {
                let rawAnchor = String(lines[aIdx].dropFirst()).components(separatedBy: " #").first?.trimmingCharacters(in: .whitespaces) ?? ""
                segments.append(TopLevelSegment(kind: .anchor, startLine: start, endLine: end, matchesChapter: anchorMatchesChapter(rawAnchor, chapterRef: chapterRef)))
            } else {
                segments.append(TopLevelSegment(kind: .other, startLine: start, endLine: end, matchesChapter: false))
            }
        }
        return segments
    }

    static func extractChapterScript(source: String, chapterRef: String) -> String {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let matched = partitionSegments(lines: lines, chapterRef: chapterRef).filter(\.matchesChapter)
        guard !matched.isEmpty else { return "" }
        return matched.map { seg in
            lines[seg.startLine..<seg.endLine].joined(separator: "\n")
        }.joined(separator: "\n\n")
    }

    static func spliceChapterScript(fullSource: String, chapterRef: String, editedChapterText: String) -> String {
        let lines = fullSource.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let segments = partitionSegments(lines: lines, chapterRef: chapterRef)
        let segText: (TopLevelSegment) -> String = { lines[$0.startLine..<$0.endLine].joined(separator: "\n") }

        let before: [TopLevelSegment]
        let after: [TopLevelSegment]
        if let firstMatch = segments.firstIndex(where: \.matchesChapter) {
            before = segments[..<firstMatch].filter { !$0.matchesChapter }
            after = segments[firstMatch...].filter { !$0.matchesChapter }
        } else {
            let lastAnchor = segments.lastIndex(where: { $0.kind == .anchor })
            let insertIdx = lastAnchor.map { $0 + 1 } ?? (segments.first?.kind == .header ? 1 : 0)
            before = Array(segments[..<insertIdx])
            after = Array(segments[insertIdx...])
        }

        let edited = editedChapterText.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        var parts = before.map(segText)
        if !edited.isEmpty { parts.append(edited) }
        parts.append(contentsOf: after.map(segText))
        return parts.isEmpty ? "" : parts.joined(separator: "\n\n") + "\n"
    }

    // MARK: - Touch History & Chains

    static func passageTouchHistory(doc: ParsedDocument, ref: String) -> [TouchDateSummary] {
        let targetVerses = Set(BibleCanon.expandRefToVerses(ref))
        var touches: [TouchEvent] = []
        var seen: Set<String> = []

        func matches(_ aRef: String) -> Bool {
            if aRef == ref { return true }
            return BibleCanon.expandRefToVerses(aRef).contains { targetVerses.contains($0) }
        }

        for a in doc.artifacts {
            guard matches(a.ref) else { continue }
            if case .read(let r) = a {
                let key = "read:\(r.date):\(r.plan ?? "")"
                if seen.insert(key).inserted {
                    touches.append(TouchEvent(date: r.date, kind: "read", plan: r.plan))
                }
                continue
            }
            if let vd = a.blame.verifiedDate {
                let key = "verified:\(vd)"
                if seen.insert(key).inserted {
                    touches.append(TouchEvent(date: vd, kind: "verified", plan: nil))
                }
            }
            if let d = a.blame.date, a.blame.actorKind == .human {
                let key = "\(a.kind):\(d)"
                if seen.insert(key).inserted {
                    touches.append(TouchEvent(date: d, kind: a.kind, plan: nil))
                }
            }
        }

        var byDate: [String: [String]] = [:]
        for t in touches {
            let tag = t.plan.map { "read (\($0))" } ?? t.kind
            if !(byDate[t.date]?.contains(tag) ?? false) {
                byDate[t.date, default: []].append(tag)
            }
        }
        return byDate.sorted { $0.key > $1.key }.map { date, kinds in
            TouchDateSummary(date: date, label: shortTouchDate(date), summary: kinds.joined(separator: ", "))
        }
    }

    static func chainsContainingVerse(doc: ParsedDocument, verseRef: String) -> [ChainHop] {
        var out: [ChainHop] = []
        for c in doc.chains {
            if let idx = c.refs.firstIndex(where: { BibleCanon.expandRefToVerses($0).contains(verseRef) }) {
                out.append(ChainHop(
                    name: c.name,
                    prev: idx > 0 ? c.refs[idx - 1] : nil,
                    next: idx + 1 < c.refs.count ? c.refs[idx + 1] : nil
                ))
            }
        }
        return out
    }

    private static func shortTouchDate(_ iso: String) -> String {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        guard parts.count == 3, parts[1] >= 1, parts[1] <= 12 else { return iso }
        return "\(months[parts[1] - 1]) \(parts[2]), \(parts[0])"
    }

    private static func splitTrailingBracket(_ line: String) -> (body: String, bracket: String) {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasSuffix("]") else { return (trimmed, "") }
        let chars = Array(trimmed)
        var inQuote = false
        var openIdx = -1
        var i = 0
        while i < chars.count - 1 {
            let ch = chars[i]
            if ch == "\\" {
                i += 2
                continue
            }
            if ch == "\"" {
                inQuote.toggle()
            } else if !inQuote && ch == "[" {
                openIdx = i
            }
            i += 1
        }
        guard !inQuote && openIdx != -1 else { return (trimmed, "") }
        let body = String(chars[0..<openIdx]).trimmingCharacters(in: .whitespaces)
        let bracket = String(chars[openIdx..<chars.count])
        return (body, bracket)
    }
}
