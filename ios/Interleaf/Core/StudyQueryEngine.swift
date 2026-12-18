import Foundation

/// Evaluates declarative `.leaf` `rule` blocks and `verses where ...` queries against the bundled Bible & Strong's corpus,
/// complementing Rust `InterleafFFI.evaluateQuery` for corpus-free targets.
enum StudyQueryEngine {
    static let strongsWordPatterns: [String: String] = [
        "G5485": #"\bgrace\b"#,
        "G4102": #"\b(?:faith|faithful|believe|believes|believed|believeth)\b"#,
        "G4151": #"\bspirit\b"#,
        "G26": #"\b(?:love|loved|loveth)\b"#,
        "G1343": #"\b(?:righteous|righteousness|justified|justifies)\b"#,
        "G2631": #"\bcondemnation\b"#,
        "G3056": #"\bword\b"#,
        "G5206": #"\b(?:adoption|sonship)\b"#,
        "G5": #"\babba\b"#,
        "H2617": #"\b(?:loving devotion|lovingkindness|mercy|steadfast love|unfailing love)\b"#,
        "H2233": #"\b(?:offspring|seed)\b"#,
        "H7307": #"\bspirit\b"#,
        "H5771": #"\b(?:iniquity|iniquities)\b"#,
        "H7965": #"\bpeace\b"#,
    ]

    struct QuickRuleInfo: Sendable {
        let name: String
        let whereExpr: String
        let labelText: String
        let glossText: String?
        let matchCount: Int
        let tags: [String]
        let bookLabel: String?
        let chapterLabel: String?
    }

    @MainActor
    static func describeQuickRule(
        _ draft: QuickRuleDraft,
        anchorRef: String,
        translation: BibleTranslation,
        corpus: BibleCorpus,
        doc: ParsedDocument
    ) -> QuickRuleInfo? {
        let parsed = BibleCanon.parseRef(anchorRef)
        let bookCode = parsed?.book
        let bookLabel = bookCode.flatMap { BibleCanon.bookByCode[$0]?.name }
        let chapRef = parsed.flatMap { p in p.chapter.map { "\(p.book).\($0)" } }
        let chapLabel = chapRef.map { BibleCanon.humanRefLabel($0) }

        let scopeClause: String?
        switch draft.scope {
        case .all: scopeClause = nil
        case .book: scopeClause = bookCode.map { "ref in \($0)" }
        case .chapter: scopeClause = chapRef.map { "ref in \($0)" }
        }

        if draft.mode == .strongs, let code = draft.strongsCode?.uppercased() {
            let entry = corpus.strongs(code)
            let predicate = "strongs = \(code)"
            let whereExpr = scopeClause.map { "\($0) and \(predicate)" } ?? predicate
            let matches = evaluateVerseWhere(whereExpr, verses: corpus.verses, translation: translation, doc: doc)
            let label = entry.map { "\(code) \($0.lemma) (\($0.translit))" } ?? code
            let ruleName: String
            switch draft.scope {
            case .all: ruleName = entry.map { "\($0.translit) (\(code))" } ?? code
            case .book: ruleName = "\(entry?.translit ?? code) (\(code)) in \(bookLabel ?? "")"
            case .chapter: ruleName = "\(entry?.translit ?? code) (\(code)) in \(chapLabel ?? "")"
            }
            let slugTag = entry?.translit
                .lowercased()
                .replacingOccurrences(of: #"[^a-z0-9]+"#, with: "", options: .regularExpression)
            let tags = slugTag.flatMap { $0.isEmpty ? nil : ["#\($0)"] } ?? []
            return QuickRuleInfo(
                name: ruleName,
                whereExpr: whereExpr,
                labelText: label,
                glossText: entry?.gloss,
                matchCount: matches.count,
                tags: tags,
                bookLabel: bookLabel,
                chapterLabel: chapLabel
            )
        }

        if let phrase = draft.phrase?.trimmingCharacters(in: .whitespacesAndNewlines), !phrase.isEmpty {
            let escaped = phrase.replacingOccurrences(of: "\"", with: "\\\"")
            let predicate = "text ~ \"\(escaped)\""
            let whereExpr = scopeClause.map { "\($0) and \(predicate)" } ?? predicate
            let matches = evaluateVerseWhere(whereExpr, verses: corpus.verses, translation: translation, doc: doc)
            let ruleName: String
            switch draft.scope {
            case .all: ruleName = "\"\(phrase)\""
            case .book: ruleName = "\"\(phrase)\" in \(bookLabel ?? "")"
            case .chapter: ruleName = "\"\(phrase)\" in \(chapLabel ?? "")"
            }
            return QuickRuleInfo(
                name: ruleName,
                whereExpr: whereExpr,
                labelText: "\"\(phrase)\"",
                glossText: nil,
                matchCount: matches.count,
                tags: [],
                bookLabel: bookLabel,
                chapterLabel: chapLabel
            )
        }
        return nil
    }

    /// Evaluates all `rule` blocks with `mark <style>` into computed `MarkArtifact`s for the loaded corpus.
    static func evaluateRules(
        doc: ParsedDocument,
        verses: [VerseEntry],
        translation: BibleTranslation
    ) -> [MarkArtifact] {
        var out: [MarkArtifact] = []
        for rule in doc.rules {
            guard let style = rule.style else { continue }
            let matchedVerses = evaluateVerseWhere(rule.whereExpr, verses: verses, translation: translation, doc: doc)
            let strongsCodes = extractStrongsCodes(from: rule.whereExpr)
            let quote = extractTextQuote(from: rule.whereExpr)
            for v in matchedVerses {
                out.append(MarkArtifact(
                    id: "rule:\(rule.line):\(v.ref)",
                    line: rule.line,
                    endLine: rule.endLine,
                    ref: v.ref,
                    style: style,
                    quote: quote,
                    tr: nil,
                    tags: rule.tags,
                    computedTags: nil,
                    blame: rule.blame,
                    sourceFile: rule.sourceFile,
                    ruleName: rule.name,
                    matchedStrongs: strongsCodes.isEmpty ? nil : strongsCodes
                ))
            }
        }
        return out
    }

    static func evaluateVerseWhere(
        _ expr: String,
        verses: [VerseEntry],
        translation: BibleTranslation,
        doc: ParsedDocument
    ) -> [VerseEntry] {
        let trimmed = expr.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return verses }

        // Precompute per-verse artifact flags if `has` is mentioned
        let needsHas = trimmed.lowercased().contains("has ")
        var verseKinds: [String: Set<String>] = [:]
        if needsHas {
            for a in doc.artifacts {
                let expanded = BibleCanon.expandRefToVerses(a.ref)
                for vr in expanded {
                    verseKinds[vr, default: []].insert("any")
                    verseKinds[vr, default: []].insert(a.kind)
                    if a.kind == "mark" { verseKinds[vr, default: []].insert("highlight") }
                    if a.blame.actorKind == .ai { verseKinds[vr, default: []].insert("ai") }
                    if a.blame.isUnverifiedAi { verseKinds[vr, default: []].insert("unverified") }
                }
                if case .xref(let x) = a {
                    for vr in BibleCanon.expandRefToVerses(x.to) {
                        verseKinds[vr, default: []].insert("backlink")
                    }
                }
            }
            for c in doc.chains {
                for r in c.refs {
                    for vr in BibleCanon.expandRefToVerses(r) {
                        verseKinds[vr, default: []].insert("chain")
                    }
                }
            }
        }

        // Split OR clauses -> AND clauses
        let orGroups = splitLogical(trimmed, keyword: "or")
        let compiledGroups = orGroups.map { group in
            splitLogical(group, keyword: "and").map { parseClause($0) }
        }

        return verses.filter { v in
            let kinds = verseKinds[v.ref] ?? []
            return compiledGroups.contains { andClauses in
                andClauses.allSatisfy { clause in
                    matchClause(clause, verse: v, translation: translation, hasKinds: kinds)
                }
            }
        }
    }

    private enum VerseClause {
        case refIn(String, negated: Bool)
        case refEq(String, negated: Bool)
        case strongsEq(String, negated: Bool)
        case textContains(String, translation: BibleTranslation?, negated: Bool)
        case textRegex(NSRegularExpression, translation: BibleTranslation?, negated: Bool)
        case hasKind(String, negated: Bool)
        case entityContains(String, negated: Bool)
        case bookEq(String, negated: Bool)
        case testamentEq(String, negated: Bool)
        case alwaysTrue
    }

    private static func splitLogical(_ s: String, keyword: String) -> [String] {
        var result: [String] = []
        var cur = ""
        var inQuote = false
        var inRegex = false
        var depth = 0
        let chars = Array(s)
        var i = 0
        let kw = Array(keyword)

        while i < chars.count {
            let c = chars[i]
            if c == "\"" && !inRegex && (i == 0 || chars[i - 1] != "\\") {
                inQuote.toggle()
            } else if c == "/" && !inQuote && (i == 0 || chars[i - 1] != "\\") {
                inRegex.toggle()
            } else if !inQuote && !inRegex {
                if c == "(" { depth += 1 }
                else if c == ")" { depth = max(0, depth - 1) }
                else if depth == 0 && i + kw.count <= chars.count {
                    let prevSpace = i == 0 || chars[i - 1].isWhitespace
                    let nextSpace = i + kw.count == chars.count || chars[i + kw.count].isWhitespace
                    if prevSpace && nextSpace {
                        let slice = String(chars[i..<(i + kw.count)]).lowercased()
                        if slice == keyword {
                            result.append(cur.trimmingCharacters(in: .whitespaces))
                            cur = ""
                            i += kw.count
                            continue
                        }
                    }
                }
            }
            cur.append(c)
            i += 1
        }
        let tail = cur.trimmingCharacters(in: .whitespaces)
        if !tail.isEmpty { result.append(tail) }
        return result
    }

    private static func parseClause(_ raw: String) -> VerseClause {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasPrefix("(") && s.hasSuffix(")") {
            s = String(s.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
        }
        var negated = false
        if s.lowercased().hasPrefix("not ") {
            negated = true
            s = String(s.dropFirst(4)).trimmingCharacters(in: .whitespaces)
        }
        let low = s.lowercased()

        if low.hasPrefix("has no ") {
            let kind = String(s.dropFirst(7)).trimmingCharacters(in: CharacterSet(charactersIn: " ()")).lowercased()
            return .hasKind(kind, negated: !negated)
        }
        if low.hasPrefix("has ") {
            let kind = String(s.dropFirst(4)).trimmingCharacters(in: CharacterSet(charactersIn: " ()")).lowercased()
            return .hasKind(kind, negated: negated)
        }
        if let range = low.range(of: " not in ") {
            let field = String(s[..<range.lowerBound]).trimmingCharacters(in: .whitespaces).lowercased()
            let val = String(s[range.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: " \"()"))
            if field == "ref" { return .refIn(val, negated: !negated) }
        }
        if let range = low.range(of: " in ") {
            let field = String(s[..<range.lowerBound]).trimmingCharacters(in: .whitespaces).lowercased()
            let val = String(s[range.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: " \"()"))
            if field == "ref" { return .refIn(val, negated: negated) }
        }
        if let range = s.range(of: "~") {
            let field = String(s[..<range.lowerBound]).trimmingCharacters(in: .whitespaces).lowercased()
            let rhs = String(s[range.upperBound...]).trimmingCharacters(in: .whitespaces)
            let tr: BibleTranslation? = field == "text[kjv]" ? .kjv : (field == "text[bsb]" ? .bsb : nil)
            if rhs.hasPrefix("/"), let lastSlash = rhs.lastIndex(of: "/"), lastSlash > rhs.startIndex {
                let pattern = String(rhs[rhs.index(after: rhs.startIndex)..<lastSlash])
                let flags = String(rhs[rhs.index(after: lastSlash)...])
                let opts: NSRegularExpression.Options = flags.contains("i") ? [.caseInsensitive] : []
                if let re = try? NSRegularExpression(pattern: pattern, options: opts) {
                    return .textRegex(re, translation: tr, negated: negated)
                }
            }
            let unquoted = rhs.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            return .textContains(unquoted, translation: tr, negated: negated)
        }
        if let range = s.range(of: "!=") ?? s.range(of: "=") {
            let isNeq = s[range] == "!="
            let field = String(s[..<range.lowerBound]).trimmingCharacters(in: .whitespaces).lowercased()
            let val = String(s[range.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            let neg = isNeq ? !negated : negated
            switch field {
            case "strongs": return .strongsEq(val.uppercased(), negated: neg)
            case "ref": return .refEq(BibleCanon.parseRef(val)?.canonical ?? val.uppercased(), negated: neg)
            case "book": return .bookEq(val.uppercased(), negated: neg)
            case "testament": return .testamentEq(val.uppercased(), negated: neg)
            case "entity": return .entityContains(val.lowercased(), negated: neg)
            default: break
            }
        }
        return .alwaysTrue
    }

    private static func matchClause(
        _ clause: VerseClause,
        verse: VerseEntry,
        translation: BibleTranslation,
        hasKinds: Set<String>
    ) -> Bool {
        switch clause {
        case .refIn(let scope, let neg):
            let hit = BibleCanon.refInScope(verse.ref, scope: scope)
            return neg ? !hit : hit
        case .refEq(let target, let neg):
            let hit = verse.ref == target
            return neg ? !hit : hit
        case .strongsEq(let code, let neg):
            let hit = verse.strongs.contains { $0.uppercased() == code }
            return neg ? !hit : hit
        case .textContains(let needle, let tr, let neg):
            let txt = verse.text(for: tr ?? translation)
            let hit = txt.localizedCaseInsensitiveContains(needle)
            return neg ? !hit : hit
        case .textRegex(let re, let tr, let neg):
            let txt = verse.text(for: tr ?? translation)
            let hit = re.firstMatch(in: txt, range: NSRange(location: 0, length: (txt as NSString).length)) != nil
            return neg ? !hit : hit
        case .hasKind(let kind, let neg):
            let hit = hasKinds.contains(kind)
            return neg ? !hit : hit
        case .entityContains(let needle, let neg):
            let hit = verse.entities.contains { $0.lowercased().contains(needle) }
            return neg ? !hit : hit
        case .bookEq(let code, let neg):
            let hit = verse.book.uppercased() == code
            return neg ? !hit : hit
        case .testamentEq(let t, let neg):
            let hit = BibleCanon.bookByCode[verse.book]?.testament.rawValue == t
            return neg ? !hit : hit
        case .alwaysTrue:
            return true
        }
    }

    static func extractStrongsCodes(from expr: String) -> [String] {
        let re = try! NSRegularExpression(pattern: #"\b[GH]\d{1,5}\b"#, options: .caseInsensitive)
        let ns = expr as NSString
        var codes: [String] = []
        for m in re.matches(in: expr, range: NSRange(location: 0, length: ns.length)) {
            let c = ns.substring(with: m.range).uppercased()
            if !codes.contains(c) { codes.append(c) }
        }
        return codes
    }

    static func extractTextQuote(from expr: String) -> String? {
        let re = try! NSRegularExpression(pattern: #"text(?:\[[A-Za-z0-9_-]+\])?\s*~\s*"([^"]+)""#, options: .caseInsensitive)
        let ns = expr as NSString
        guard let m = re.firstMatch(in: expr, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return ns.substring(with: m.range(at: 1))
    }
}
