import Foundation

enum Testament: String, Codable, Sendable, Hashable {
    case ot = "OT"
    case nt = "NT"
    case dc = "DC"
}

struct BookMeta: Sendable, Hashable, Identifiable {
    var id: String { code }
    let code: String
    let name: String
    let aliases: [String]
    let testament: Testament
    let section: String
    let chapters: Int
    let order: Int
}

struct ParsedRef: Codable, Sendable, Hashable {
    let book: String
    let chapter: Int?
    let verseStart: Int?
    let endChapter: Int?
    let verseEnd: Int?
    let canonical: String
}

struct VerseNumberDisplay: Sendable, Hashable {
    let label: String
    let shifted: Bool
    let note: String?
}

/// Thin Swift facade over the single-source-of-truth Rust `interleaf-core` canon & reference engine.
enum BibleCanon {
    static let books: [BookMeta] = InterleafFFI.booksCatalog.map { row in
        BookMeta(
            code: row.code,
            name: row.name,
            aliases: row.aliases,
            testament: row.testament,
            section: row.section,
            chapters: row.chapters,
            order: row.order
        )
    }

    static let protestantBooks: [BookMeta] = books.filter { $0.testament != .dc }
    static let otBooks: [BookMeta] = protestantBooks.filter { $0.testament == .ot }
    static let ntBooks: [BookMeta] = protestantBooks.filter { $0.testament == .nt }

    static let bookByCode: [String: BookMeta] = Dictionary(uniqueKeysWithValues: books.map { ($0.code, $0) })

    static let allChapters: [String] = protestantBooks.flatMap { b in
        (1...b.chapters).map { "\(b.code).\($0)" }
    }

    static let chapterIndex: [String: Int] = Dictionary(uniqueKeysWithValues: allChapters.enumerated().map { ($1, $0) })

    static func engMaxVerse(book: String, chapter: Int) -> Int? {
        guard let counts = InterleafFFI.engVerseCounts[book], chapter >= 1, chapter <= counts.count else {
            return nil
        }
        return counts[chapter - 1]
    }

    static func nextChapter(after chapterRef: String) -> String? {
        guard let idx = chapterIndex[chapterRef], idx + 1 < allChapters.count else { return nil }
        return allChapters[idx + 1]
    }

    static func prevChapter(before chapterRef: String) -> String? {
        guard let idx = chapterIndex[chapterRef], idx > 0 else { return nil }
        return allChapters[idx - 1]
    }

    // Lightweight caches around Rust C-FFI reference calls for 120Hz scrolling.
    // Cap well above the 1,189 chapters of Scripture (and typical multi-thousand-artifact layers)
    // so large workspaces never thrash cache entries during recomputeWorkspace().
    private static let maxCacheEntries = 32_768
    private static let cacheLock = NSLock()
    nonisolated(unsafe) private static var parseCache: [String: ParsedRef?] = [:]
    nonisolated(unsafe) private static var expandCache: [String: [String]] = [:]
    nonisolated(unsafe) private static var labelCache: [String: String] = [:]
    nonisolated(unsafe) private static var scopeCache: [String: Bool] = [:]

    static func parseRef(_ raw: String) -> ParsedRef? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        cacheLock.lock()
        if let cached = parseCache[s] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        let parsed = InterleafFFI.parseRef(s)
        cacheLock.lock()
        if parseCache.count >= maxCacheEntries { parseCache.removeAll(keepingCapacity: true) }
        parseCache[s] = parsed
        cacheLock.unlock()
        return parsed
    }

    static func expandRefToVerses(_ ref: String) -> [String] {
        cacheLock.lock()
        if let cached = expandCache[ref] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        let verses = InterleafFFI.expandRef(ref)
        cacheLock.lock()
        if expandCache.count >= maxCacheEntries { expandCache.removeAll(keepingCapacity: true) }
        expandCache[ref] = verses
        cacheLock.unlock()
        return verses
    }

    static func refInScope(_ ref: String, scope: String) -> Bool {
        let key = "\(ref)|\(scope)"
        cacheLock.lock()
        if let cached = scopeCache[key] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        let result = InterleafFFI.refInScope(ref, scope: scope)
        cacheLock.lock()
        if scopeCache.count >= maxCacheEntries { scopeCache.removeAll(keepingCapacity: true) }
        scopeCache[key] = result
        cacheLock.unlock()
        return result
    }

    static func humanRefLabel(_ ref: String) -> String {
        cacheLock.lock()
        if let cached = labelCache[ref] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        let label = InterleafFFI.humanRefLabel(ref)
        cacheLock.lock()
        if labelCache.count >= maxCacheEntries { labelCache.removeAll(keepingCapacity: true) }
        labelCache[ref] = label
        cacheLock.unlock()
        return label
    }

    static let routeBibleBase = "https://route.bible"
    private static let routeBibleChainRels: Set<String> = [
        "quotes", "alludes", "fulfills", "parallel", "contrasts",
    ]
    private static let routeBibleMaxChainTitleLen = 140

    private static func routeBiblePathSegment(for canonRef: String) -> String? {
        guard let p = parseRef(canonRef) else { return nil }
        let book = p.book.lowercased()
        guard let ch = p.chapter else {
            return "\(book).1"
        }
        let ech = p.endChapter ?? ch
        if let vs = p.verseStart {
            let ve = p.verseEnd ?? vs
            if ech != ch {
                return "\(book).\(ch).\(vs)-\(book).\(ech).\(ve)"
            } else if ve != vs {
                return "\(book).\(ch).\(vs)-\(ve)"
            } else {
                return "\(book).\(ch).\(vs)"
            }
        }
        return ech != ch ? "\(book).\(ch)-\(ech)" : "\(book).\(ch)"
    }

    /// Builds the canonical `route.bible` URL for any book, chapter, verse, or range reference.
    /// Book-only references (e.g. `ROM`) open chapter 1 (`https://route.bible/rom.1`).
    static func routeBibleURL(for canonRef: String) -> URL? {
        guard let seg = routeBiblePathSegment(for: canonRef) else { return nil }
        return URL(string: "\(routeBibleBase)/\(seg)")
    }

    /// Builds the canonical `route.bible` multi-passage chain reader URL matching
    /// `route.bible`'s `formatMultiPassageReaderHref`:
    /// `https://route.bible/gen.3.15,isa.53.5,...?read&chain=Seed+of+the+Woman&rel=fulfills`
    static func routeBibleChainURL(refs: [String], name: String?, rel: String?) -> URL? {
        let segs = refs.compactMap { routeBiblePathSegment(for: $0) }
        guard !segs.isEmpty else { return nil }
        if segs.count == 1 {
            return URL(string: "\(routeBibleBase)/\(segs[0])")
        }
        var comps = URLComponents(string: "\(routeBibleBase)/\(segs.joined(separator: ","))")
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let title = String(trimmed.prefix(routeBibleMaxChainTitleLen))
        var items: [URLQueryItem] = [
            URLQueryItem(name: "read", value: nil),
            URLQueryItem(name: "chain", value: title.isEmpty ? "1" : title),
        ]
        let normRel = (rel ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if routeBibleChainRels.contains(normRel) {
            items.append(URLQueryItem(name: "rel", value: normRel))
        }
        comps?.queryItems = items
        return comps?.url
    }

    static func buildVerseRange(anchor: String, focus: String) -> (canonical: String, verses: [String]) {
        InterleafFFI.buildVerseRange(anchor: anchor, focus: focus)
    }

    // MARK: - Display & Prose Helpers

    static func chapterDisplayTitle(_ chapterRef: String, v11n: VersificationMode) -> String {
        let parts = chapterRef.split(separator: ".")
        guard parts.count >= 2 else { return chapterRef }
        let book = String(parts[0])
        let ch = String(parts[1])
        let name = bookByCode[book]?.name ?? book
        if v11n == .org && book == "PSA" && ch == "51" {
            return "Psalms 51 (Hebrew +2)"
        }
        return "\(name) \(ch)"
    }

    static func displayVerseNumber(book: String, chapter: Int, verse: Int, v11n: VersificationMode) -> VerseNumberDisplay {
        if v11n == .org && book == "PSA" && chapter == 51 {
            return VerseNumberDisplay(
                label: "\(verse + 2)",
                shifted: true,
                note: "Hebrew (org) v.\(verse + 2) = English (eng) v.\(verse)"
            )
        }
        return VerseNumberDisplay(label: "\(verse)", shifted: false, note: nil)
    }

    /// Formats a compact verse label for a note shown inside a multi-verse selection
    /// or USFM section view (e.g. `v. 8`, `vv. 1–4`, or full ref if cross-chapter).
    static func noteVerseBadgeLabel(_ noteRef: String, v11n: VersificationMode) -> String {
        if let parsed = parseRef(noteRef),
           let ch = parsed.chapter,
           let vs = parsed.verseStart,
           parsed.endChapter == nil || parsed.endChapter == ch {
            let startLbl = displayVerseNumber(book: parsed.book, chapter: ch, verse: vs, v11n: v11n).label
            if let ve = parsed.verseEnd, ve != vs {
                let endLbl = displayVerseNumber(book: parsed.book, chapter: ch, verse: ve, v11n: v11n).label
                return "vv. \(startLbl)–\(endLbl)"
            }
            return "v. \(startLbl)"
        }
        return humanRefLabel(noteRef)
    }

    /// Strict human–AI display contract (DESIGN.md §1):
    /// Human names render cleanly (`dylan`, `Dylan Shade`, `Pastor Mark`); AI keeps explicit `ai:<model>`.
    static func formatActorDisplay(_ raw: String?, compactAi: Bool = false) -> String {
        func unquote(_ v: String) -> String {
            let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.count >= 2 && t.hasPrefix("\"") && t.hasSuffix("\"") {
                return String(t.dropFirst().dropLast())
            }
            return t
        }
        let s = unquote(raw ?? "")
        guard !s.isEmpty else { return "" }
        let lower = s.lowercased()
        if lower == "human:*" { return "any person" }
        if lower.hasPrefix("human:") { return unquote(String(s.dropFirst(6))) }
        if lower.hasPrefix("source:") { return unquote(String(s.dropFirst(7))) }
        if lower.hasPrefix("group:") { return unquote(String(s.dropFirst(6))) }
        if lower.hasPrefix("rule:") { return "rule" }
        if lower.hasPrefix("tool:") { return unquote(String(s.dropFirst(5))) }
        if lower.hasPrefix("ai:") {
            let model = unquote(String(s.dropFirst(3)))
            if compactAi && !model.isEmpty && model != "*" {
                let head = model.split(separator: "-").first.map(String.init) ?? model
                return "ai:\(head)"
            }
            return "ai:\(model)"
        }
        return s
    }

    private static let ambiguousLowerBooks: Set<String> = [
        "is", "re", "ex", "so", "am", "in", "no", "ge", "le", "pr", "da"
    ]

    private static let proseRefRegex = try! NSRegularExpression(
        pattern: #"(?<![A-Za-z0-9_])(?:([1-4]?\s*[A-Za-z]{2,}(?:\s+(?:of|and|the)\s+[A-Za-z]+)*)\.?\s+(\d{1,3}:\d{1,3}(?:\s*[-–—]\s*\d{1,3}(?::\d{1,3})?)?)|((?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}(?:\.\d{1,3}(?:-\d{1,3}(?:\.\d{1,3})?)?|-\d{1,3})?))(?![A-Za-z0-9_])"#
    )
    private static let wikilinkStripRegex = try! NSRegularExpression(pattern: #"\[\[[^\]]+\]\]"#)

    /// Extracts unlinked bare Scripture mentions from prose notes (e.g. `Galatians 4:6` -> `["GAL.4.6"]`).
    static func extractProseRefs(_ text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        let cleaned = wikilinkStripRegex.stringByReplacingMatches(
            in: text,
            range: NSRange(location: 0, length: (text as NSString).length),
            withTemplate: " "
        )
        let ns = cleaned as NSString
        var out: [String] = []
        var seen: Set<String> = []
        for m in proseRefRegex.matches(in: cleaned, range: NSRange(location: 0, length: ns.length)) {
            var parsed: ParsedRef?
            if m.range(at: 1).location != NSNotFound && m.range(at: 2).location != NSNotFound {
                let rawBook = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
                let rawNums = ns.substring(with: m.range(at: 2)).replacingOccurrences(of: " ", with: "")
                if rawBook.count == 2 && rawBook == rawBook.lowercased() && ambiguousLowerBooks.contains(rawBook) {
                    continue
                }
                parsed = parseRef("\(rawBook) \(rawNums)")
            } else if m.range(at: 3).location != NSNotFound {
                parsed = parseRef(ns.substring(with: m.range(at: 3)))
            }
            if let p = parsed, !seen.contains(p.canonical) {
                seen.insert(p.canonical)
                out.append(p.canonical)
            }
        }
        return out
    }
}
