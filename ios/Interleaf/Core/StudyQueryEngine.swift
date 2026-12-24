import Foundation

/// Thin Swift wrapper delegating all declarative `.leaf` `rule` and `verses where ...` query
/// evaluation to the single-source-of-truth Rust `interleaf-core` engine via `InterleafFFI`.
enum StudyQueryEngine {
    /// Visual fallback regex hints used by `FlowingParagraphView` when underlining Strong's hits
    /// on verses without explicit word-level alignment data.
    static let strongsWordPatterns: [String: String] = [
        "G5485": #"\bgrace\b"#,
        "G4102": #"\b(?:faith|faithful|believe|believes|believed|believeth)\b"#,
        "G4151": #"\bspirit\b"#,
        "G4561": #"\b(?:flesh|fleshly|carnal)\b"#,
        "G26": #"\b(?:love|loved|loveth)\b"#,
        "G1343": #"\b(?:righteous|righteousness|justified|justifies)\b"#,
        "G2631": #"\bcondemnation\b"#,
        "G3056": #"\bword\b"#,
        "G5206": #"\b(?:adoption|sonship)\b"#,
        "G5": #"\babba\b"#,
        "G5457": #"\blight\b"#,
        "G2222": #"\b(?:life|living)\b"#,
        "G3306": #"\b(?:abide|abides|abideth|abiding|remain|remains|remained|remaining|dwell|dwells|dwelleth)\b"#,
        "G2909": #"\b(?:better|superior|greater)\b"#,
        "G1242": #"\b(?:covenant|covenants|testament)\b"#,
        "H2617": #"\b(?:loving devotion|lovingkindness|mercy|steadfast love|unfailing love)\b"#,
        "H2620": #"\b(?:take refuge|takes refuge|took refuge|refuge|trust|trusteth)\b"#,
        "H4268": #"\b(?:refuge|shelter)\b"#,
        "H530": #"\b(?:faithfulness|faithful|truth)\b"#,
        "H1285": #"\b(?:covenant|covenants)\b"#,
        "H2233": #"\b(?:offspring|seed|descendants)\b"#,
        "H1288": #"\b(?:bless|blessed|blesses|blessing|blessings)\b"#,
        "H5650": #"\b(?:servant|servants)\b"#,
        "H5162": #"\b(?:comfort|comforted|comforts|comforting|console)\b"#,
        "H3444": #"\b(?:salvation|deliverance)\b"#,
        "H8668": #"\b(?:salvation|deliverance|victory)\b"#,
        "H7307": #"\bspirit\b"#,
        "H5771": #"\b(?:iniquity|iniquities)\b"#,
        "H7965": #"\bpeace\b"#,
    ]

    struct StrongsRootLink: Sendable, Hashable, Identifiable {
        var id: String { code }
        let code: String
        let lemma: String
        let translit: String
        let gloss: String
    }

    struct QuickRuleInfo: Sendable {
        let name: String
        let whereExpr: String
        let labelText: String
        let glossText: String?
        let definitionText: String?
        let derivationText: String?
        let rootLinks: [StrongsRootLink]
        let matchCount: Int
        let tags: [String]
        let bookLabel: String?
        let chapterLabel: String?
    }

    static func cleanStrongsGloss(_ raw: String, fallback: String = "") -> String {
        let parts = raw
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0.range(of: #"^v{2,}$"#, options: [.regularExpression, .caseInsensitive]) == nil }
        return parts.isEmpty ? fallback : parts.joined(separator: ", ")
    }

    @MainActor
    static func extractStrongsRootLinks(
        code: String,
        derivation: String?,
        corpus: BibleCorpus,
        limit: Int = 3
    ) -> [StrongsRootLink] {
        guard let derivation, !derivation.isEmpty else { return [] }
        guard let regex = try? NSRegularExpression(pattern: #"\b([GH])0*(\d+)\b"#, options: [.caseInsensitive]) else {
            return []
        }
        let ns = derivation as NSString
        let matches = regex.matches(in: derivation, range: NSRange(location: 0, length: ns.length))
        var seen: Set<String> = [code.uppercased()]
        var out: [StrongsRootLink] = []
        for m in matches where m.numberOfRanges >= 3 {
            let prefix = ns.substring(with: m.range(at: 1)).uppercased()
            let numStr = ns.substring(with: m.range(at: 2))
            guard let num = Int(numStr) else { continue }
            let refCode = "\(prefix)\(num)"
            guard seen.insert(refCode).inserted else { continue }
            guard let hit = corpus.strongs(refCode) else { continue }
            let cleaned = cleanStrongsGloss(hit.gloss, fallback: hit.translit)
            let primary = cleaned.split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? hit.translit
            out.append(StrongsRootLink(code: hit.code, lemma: hit.lemma, translit: hit.translit, gloss: primary))
            if out.count >= limit { break }
        }
        return out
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
            let cleanedGloss = entry.map { cleanStrongsGloss($0.gloss, fallback: $0.translit) }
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
                glossText: cleanedGloss,
                definitionText: entry?.definition,
                derivationText: entry?.derivation,
                rootLinks: extractStrongsRootLinks(code: code, derivation: entry?.derivation, corpus: corpus),
                matchCount: matches.count,
                tags: tags,
                bookLabel: bookLabel,
                chapterLabel: chapLabel
            )
        }

        if let phrase = draft.phrase?.trimmingCharacters(in: .whitespacesAndNewlines), !phrase.isEmpty {
            let escaped = phrase.replacingOccurrences(of: "\"", with: "\\\"")
            let predicate = "text contains \"\(escaped)\""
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
                definitionText: nil,
                derivationText: nil,
                rootLinks: [],
                matchCount: matches.count,
                tags: [],
                bookLabel: bookLabel,
                chapterLabel: chapLabel
            )
        }
        return nil
    }

    static func evaluateRules(
        doc: ParsedDocument,
        verses: [VerseEntry],
        translation: BibleTranslation,
        corpusRevision: Int? = nil
    ) -> [MarkArtifact] {
        InterleafFFI.evaluateRules(doc: doc, verses: verses, translation: translation, corpusRevision: corpusRevision)
    }

    static func evaluateVerseWhere(
        _ expr: String,
        verses: [VerseEntry],
        translation: BibleTranslation,
        doc: ParsedDocument,
        corpusRevision: Int? = nil
    ) -> [VerseEntry] {
        let trimmed = expr.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return verses }
        let res = InterleafFFI.evaluateQuery(
            "verses where \(trimmed)",
            doc: doc,
            verses: verses,
            activeTranslation: translation,
            includeComputedRules: false,
            corpusRevision: corpusRevision
        )
        guard res.ok else { return [] }
        let byRef = Dictionary(uniqueKeysWithValues: verses.map { ($0.ref, $0) })
        return res.items.compactMap { byRef[$0.ref] }
    }
}
