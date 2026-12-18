import Foundation

enum Testament: String, Sendable, Hashable {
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

struct ParsedRef: Sendable, Hashable {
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

enum BibleCanon {
    static let books: [BookMeta] = {
        let raw: [(String, String, [String], Testament, String, Int)] = [
            ("GEN", "Genesis", ["gen", "ge", "gn", "genesis"], .ot, "Torah", 50),
            ("EXO", "Exodus", ["exo", "ex", "exod", "exodus"], .ot, "Torah", 40),
            ("LEV", "Leviticus", ["lev", "le", "lv", "leviticus"], .ot, "Torah", 27),
            ("NUM", "Numbers", ["num", "nu", "nm", "numbers"], .ot, "Torah", 36),
            ("DEU", "Deuteronomy", ["deu", "dt", "deut", "deuteronomy"], .ot, "Torah", 34),
            ("JOS", "Joshua", ["jos", "josh", "joshua"], .ot, "History", 24),
            ("JDG", "Judges", ["jdg", "judg", "judges"], .ot, "History", 21),
            ("RUT", "Ruth", ["rut", "ru", "ruth"], .ot, "History", 4),
            ("1SA", "1 Samuel", ["1sa", "1sam", "1 sam", "1 samuel"], .ot, "History", 31),
            ("2SA", "2 Samuel", ["2sa", "2sam", "2 sam", "2 samuel"], .ot, "History", 24),
            ("1KI", "1 Kings", ["1ki", "1kgs", "1 kings"], .ot, "History", 22),
            ("2KI", "2 Kings", ["2ki", "2kgs", "2 kings"], .ot, "History", 25),
            ("1CH", "1 Chronicles", ["1ch", "1chr", "1 chronicles"], .ot, "History", 29),
            ("2CH", "2 Chronicles", ["2ch", "2chr", "2 chronicles"], .ot, "History", 36),
            ("EZR", "Ezra", ["ezr", "ezra"], .ot, "History", 10),
            ("NEH", "Nehemiah", ["neh", "nehemiah"], .ot, "History", 13),
            ("EST", "Esther", ["est", "esther"], .ot, "History", 10),
            ("JOB", "Job", ["job"], .ot, "Wisdom", 42),
            ("PSA", "Psalms", ["psa", "ps", "pss", "psalm", "psalms"], .ot, "Wisdom", 150),
            ("PRO", "Proverbs", ["pro", "pr", "prov", "proverbs"], .ot, "Wisdom", 31),
            ("ECC", "Ecclesiastes", ["ecc", "eccl", "ecclesiastes"], .ot, "Wisdom", 12),
            ("SNG", "Song of Solomon", ["sng", "song", "sos", "song of solomon"], .ot, "Wisdom", 8),
            ("ISA", "Isaiah", ["isa", "is", "isaiah"], .ot, "Prophets", 66),
            ("JER", "Jeremiah", ["jer", "je", "jeremiah"], .ot, "Prophets", 52),
            ("LAM", "Lamentations", ["lam", "lamentations"], .ot, "Prophets", 5),
            ("EZK", "Ezekiel", ["ezk", "ezek", "ezekiel"], .ot, "Prophets", 48),
            ("DAN", "Daniel", ["dan", "da", "daniel"], .ot, "Prophets", 12),
            ("HOS", "Hosea", ["hos", "hosea"], .ot, "Prophets", 14),
            ("JOL", "Joel", ["jol", "joel"], .ot, "Prophets", 3),
            ("AMO", "Amos", ["amo", "amos"], .ot, "Prophets", 9),
            ("OBA", "Obadiah", ["oba", "obad", "obadiah"], .ot, "Prophets", 1),
            ("JON", "Jonah", ["jon", "jonah"], .ot, "Prophets", 4),
            ("MIC", "Micah", ["mic", "micah"], .ot, "Prophets", 7),
            ("NAM", "Nahum", ["nam", "nah", "nahum"], .ot, "Prophets", 3),
            ("HAB", "Habakkuk", ["hab", "habakkuk"], .ot, "Prophets", 3),
            ("ZEP", "Zephaniah", ["zep", "zeph", "zephaniah"], .ot, "Prophets", 3),
            ("HAG", "Haggai", ["hag", "haggai"], .ot, "Prophets", 2),
            ("ZEC", "Zechariah", ["zec", "zech", "zechariah"], .ot, "Prophets", 14),
            ("MAL", "Malachi", ["mal", "malachi"], .ot, "Prophets", 4),
            ("MAT", "Matthew", ["mat", "mt", "matt", "matthew"], .nt, "Gospels", 28),
            ("MRK", "Mark", ["mrk", "mk", "mark"], .nt, "Gospels", 16),
            ("LUK", "Luke", ["luk", "lk", "luke"], .nt, "Gospels", 24),
            ("JHN", "John", ["jhn", "jn", "john"], .nt, "Gospels", 21),
            ("ACT", "Acts", ["act", "acts"], .nt, "Acts", 28),
            ("ROM", "Romans", ["rom", "ro", "rm", "romans"], .nt, "Epistles", 16),
            ("1CO", "1 Corinthians", ["1co", "1cor", "1 cor", "1 corinthians"], .nt, "Epistles", 16),
            ("2CO", "2 Corinthians", ["2co", "2cor", "2 cor", "2 corinthians"], .nt, "Epistles", 13),
            ("GAL", "Galatians", ["gal", "ga", "galatians"], .nt, "Epistles", 6),
            ("EPH", "Ephesians", ["eph", "ephesians"], .nt, "Epistles", 6),
            ("PHP", "Philippians", ["php", "phil", "philippians"], .nt, "Epistles", 4),
            ("COL", "Colossians", ["col", "colossians"], .nt, "Epistles", 4),
            ("1TH", "1 Thessalonians", ["1th", "1thess", "1 thessalonians"], .nt, "Epistles", 5),
            ("2TH", "2 Thessalonians", ["2th", "2thess", "2 thessalonians"], .nt, "Epistles", 3),
            ("1TI", "1 Timothy", ["1ti", "1tim", "1 timothy"], .nt, "Epistles", 6),
            ("2TI", "2 Timothy", ["2ti", "2tim", "2 timothy"], .nt, "Epistles", 4),
            ("TIT", "Titus", ["tit", "titus"], .nt, "Epistles", 3),
            ("PHM", "Philemon", ["phm", "phlm", "philemon"], .nt, "Epistles", 1),
            ("HEB", "Hebrews", ["heb", "hebrews"], .nt, "Epistles", 13),
            ("JAS", "James", ["jas", "jam", "james"], .nt, "Epistles", 5),
            ("1PE", "1 Peter", ["1pe", "1pet", "1 pet", "1 peter"], .nt, "Epistles", 5),
            ("2PE", "2 Peter", ["2pe", "2pet", "2 pet", "2 peter"], .nt, "Epistles", 3),
            ("1JN", "1 John", ["1jn", "1john", "1 john"], .nt, "Epistles", 5),
            ("2JN", "2 John", ["2jn", "2john", "2 john"], .nt, "Epistles", 1),
            ("3JN", "3 John", ["3jn", "3john", "3 john"], .nt, "Epistles", 1),
            ("JUD", "Jude", ["jud", "jude"], .nt, "Epistles", 1),
            ("REV", "Revelation", ["rev", "re", "revelation"], .nt, "Apocalyptic", 22),
            ("TOB", "Tobit", ["tob", "tobit"], .dc, "Deuterocanon", 14),
            ("JDT", "Judith", ["jdt", "jdth", "judith"], .dc, "Deuterocanon", 16),
            ("ESG", "Esther (Greek)", ["esg", "gkest", "greek esther"], .dc, "Deuterocanon", 10),
            ("WIS", "Wisdom of Solomon", ["wis", "wisd", "wisdom", "wisdom of solomon"], .dc, "Deuterocanon", 19),
            ("SIR", "Sirach", ["sir", "sirach", "ecclus", "ben sira"], .dc, "Deuterocanon", 51),
            ("BAR", "Baruch", ["bar", "baruch"], .dc, "Deuterocanon", 6),
            ("LJE", "Letter of Jeremiah", ["lje", "epjer", "letter of jeremiah"], .dc, "Deuterocanon", 1),
            ("S3Y", "Song of the Three Young Men", ["s3y", "song of the three"], .dc, "Deuterocanon", 1),
            ("SUS", "Susanna", ["sus", "susanna"], .dc, "Deuterocanon", 1),
            ("BEL", "Bel and the Dragon", ["bel", "bel and the dragon"], .dc, "Deuterocanon", 1),
            ("1MA", "1 Maccabees", ["1ma", "1macc", "1 macc", "1 maccabees"], .dc, "Deuterocanon", 16),
            ("2MA", "2 Maccabees", ["2ma", "2macc", "2 macc", "2 maccabees"], .dc, "Deuterocanon", 15),
            ("1ES", "1 Esdras", ["1es", "1esd", "1 esd", "1 esdras"], .dc, "Deuterocanon", 9),
            ("MAN", "Prayer of Manasseh", ["man", "prman", "prayer of manasseh"], .dc, "Deuterocanon", 1),
            ("PS2", "Psalm 151", ["ps2", "addps", "psalm 151"], .dc, "Deuterocanon", 1),
            ("3MA", "3 Maccabees", ["3ma", "3macc", "3 macc", "3 maccabees"], .dc, "Deuterocanon", 7),
            ("2ES", "2 Esdras", ["2es", "2esd", "2 esd", "2 esdras", "4 ezra"], .dc, "Deuterocanon", 16),
            ("4MA", "4 Maccabees", ["4ma", "4macc", "4 macc", "4 maccabees"], .dc, "Deuterocanon", 18),
            ("DAG", "Daniel (Greek)", ["dag", "gkdan", "greek daniel"], .dc, "Deuterocanon", 14),
        ]
        return raw.enumerated().map { idx, t in
            BookMeta(code: t.0, name: t.1, aliases: t.2, testament: t.3, section: t.4, chapters: t.5, order: idx)
        }
    }()

    static let protestantBooks: [BookMeta] = books.filter { $0.testament != .dc }
    static let otBooks: [BookMeta] = protestantBooks.filter { $0.testament == .ot }
    static let ntBooks: [BookMeta] = protestantBooks.filter { $0.testament == .nt }

    static let bookByCode: [String: BookMeta] = Dictionary(uniqueKeysWithValues: books.map { ($0.code, $0) })

    static let allChapters: [String] = protestantBooks.flatMap { b in
        (1...b.chapters).map { "\(b.code).\($0)" }
    }

    static let chapterIndex: [String: Int] = Dictionary(uniqueKeysWithValues: allChapters.enumerated().map { ($1, $0) })

    private static let aliasToCode: [String: String] = {
        var map: [String: String] = [:]
        for b in books {
            map[b.code.lowercased()] = b.code
            map[b.name.lowercased()] = b.code
            for a in b.aliases {
                map[a.lowercased()] = b.code
                map[a.replacingOccurrences(of: " ", with: "").lowercased()] = b.code
            }
        }
        return map
    }()

    static func resolveBookCode(_ raw: String) -> String? {
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        if let hit = aliasToCode[cleaned] { return hit }
        let compact = cleaned.replacingOccurrences(of: " ", with: "")
        return aliasToCode[compact]
    }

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

    static func parseRef(_ raw: String) -> ParsedRef? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }

        func build(_ code: String, _ chapter: Int?, _ vStart: Int?, _ endChapter: Int?, _ vEnd: Int?) -> ParsedRef? {
            guard let book = bookByCode[code] else { return nil }
            if let ch = chapter, ch < 1 || ch > book.chapters { return nil }
            let ec = endChapter ?? chapter
            if let ec, ec < 1 || ec > book.chapters { return nil }
            if let ch = chapter, let ec, ec < ch { return nil }
            if let vs = vStart, vs < 1 { return nil }
            if let ve = vEnd, ve < 1 { return nil }
            if let ch = chapter, ec == ch, let vs = vStart, let ve = vEnd, ve < vs { return nil }
            if let ch = chapter, let vs = vStart {
                if let maxV = engMaxVerse(book: code, chapter: ch), vs > maxV { return nil }
            }
            if let ec, let ve = vEnd {
                if let maxV = engMaxVerse(book: code, chapter: ec), ve > maxV { return nil }
            }

            let canonical: String
            if let ch = chapter {
                if let vs = vStart {
                    if let ec, ec != ch, let ve = vEnd {
                        canonical = "\(code).\(ch).\(vs)-\(ec).\(ve)"
                    } else if let ve = vEnd, ve != vs {
                        canonical = "\(code).\(ch).\(vs)-\(ve)"
                    } else {
                        canonical = "\(code).\(ch).\(vs)"
                    }
                } else if let ec, ec != ch {
                    canonical = "\(code).\(ch)-\(ec)"
                } else {
                    canonical = "\(code).\(ch)"
                }
            } else {
                canonical = code
            }
            return ParsedRef(book: code, chapter: chapter, verseStart: vStart, endChapter: ec, verseEnd: vEnd ?? vStart, canonical: canonical)
        }

        if let bare = resolveBookCode(s) {
            return build(bare, nil, nil, nil, nil)
        }

        let ns = s as NSString
        let full = NSRange(location: 0, length: ns.length)

        // 1. Cross-chapter range: ISA.52.13-53.12, Isa 52:13-53:12
        if let m = crossRegex.firstMatch(in: s, range: full),
           let code = resolveBookCode(ns.substring(with: m.range(at: 1))),
           let c1 = Int(ns.substring(with: m.range(at: 2))),
           let v1 = Int(ns.substring(with: m.range(at: 3))),
           let c2 = Int(ns.substring(with: m.range(at: 4))),
           let v2 = Int(ns.substring(with: m.range(at: 5)))
        {
            return build(code, c1, v1, c2, v2)
        }

        // 2. Chapter range: ROM.5-8, Rom 5-8
        if let m = chapRangeRegex.firstMatch(in: s, range: full),
           let code = resolveBookCode(ns.substring(with: m.range(at: 1))),
           let c1 = Int(ns.substring(with: m.range(at: 2))),
           let c2 = Int(ns.substring(with: m.range(at: 3)))
        {
            return build(code, c1, nil, c2, nil)
        }

        // 3. Canonical dot form: ROM.8.1-4
        if let m = dotRegex.firstMatch(in: s, range: full),
           let code = resolveBookCode(ns.substring(with: m.range(at: 1)))
        {
            let ch = m.range(at: 2).location != NSNotFound ? Int(ns.substring(with: m.range(at: 2))) : nil
            let vs = m.range(at: 3).location != NSNotFound ? Int(ns.substring(with: m.range(at: 3))) : nil
            let ve = m.range(at: 4).location != NSNotFound ? Int(ns.substring(with: m.range(at: 4))) : vs
            return build(code, ch, vs, ch, ve)
        }

        // 4. Compact or spaced grab-bcv form: rom8:15, ps 51 1, 1 cor 13:4-7
        if let m = flexRegex.firstMatch(in: s, range: full),
           let code = resolveBookCode(ns.substring(with: m.range(at: 1))),
           let ch = Int(ns.substring(with: m.range(at: 2)))
        {
            let vs = m.range(at: 3).location != NSNotFound ? Int(ns.substring(with: m.range(at: 3))) : nil
            let ve = m.range(at: 4).location != NSNotFound ? Int(ns.substring(with: m.range(at: 4))) : vs
            return build(code, ch, vs, ch, ve)
        }

        return nil
    }

    private static let crossRegex = try! NSRegularExpression(
        pattern: #"^([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+)[:.](\d+)\s*[-–—]\s*(\d+)[:.](\d+)$"#
    )
    private static let chapRangeRegex = try! NSRegularExpression(
        pattern: #"^([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+)\s*[-–—]\s*(\d+)$"#
    )
    private static let dotRegex = try! NSRegularExpression(
        pattern: #"^([1-4]?[A-Za-z][A-Za-z0-9]*)(?:\.(\d+)(?:\.(\d+)(?:-(\d+))?)?)?$"#
    )
    private static let flexRegex = try! NSRegularExpression(
        pattern: #"^([1-4]?\s*[A-Za-z]+(?:\s+[A-Za-z]+){0,5}|S3Y|PS2)\s*(\d+)(?:(?:\s*[:.\s]\s*)(\d+)(?:\s*[-–—]\s*(\d+))?)?$"#,
        options: .caseInsensitive
    )

    static func expandRefToVerses(_ ref: String) -> [String] {
        guard let p = parseRef(ref) else { return [] }
        if let ch = p.chapter, let vs = p.verseStart {
            let endCh = p.endChapter ?? ch
            let endV = p.verseEnd ?? vs
            if endCh == ch {
                return (vs...endV).map { "\(p.book).\(ch).\($0)" }
            }
            var out: [String] = []
            for c in ch...endCh {
                let lo = c == ch ? vs : 1
                let hi = c == endCh ? endV : (engMaxVerse(book: p.book, chapter: c) ?? 176)
                if lo <= hi {
                    for v in lo...hi { out.append("\(p.book).\(c).\(v)") }
                }
            }
            return out
        }
        if let ch = p.chapter {
            let endCh = p.endChapter ?? ch
            var out: [String] = []
            for c in ch...endCh {
                let hi = engMaxVerse(book: p.book, chapter: c) ?? 176
                for v in 1...hi { out.append("\(p.book).\(c).\(v)") }
            }
            return out
        }
        guard let book = bookByCode[p.book] else { return [] }
        var out: [String] = []
        for c in 1...book.chapters {
            let hi = engMaxVerse(book: p.book, chapter: c) ?? 176
            for v in 1...hi { out.append("\(p.book).\(c).\(v)") }
        }
        return out
    }

    static func refInScope(_ ref: String, scope: String) -> Bool {
        guard let parsed = parseRef(ref), let book = bookByCode[parsed.book] else { return false }
        let s = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        let upper = s.uppercased()
        if upper == "OT" || upper == "NT" || upper == "DC" { return book.testament.rawValue == upper }
        if book.section.lowercased() == s.lowercased() { return true }

        guard let target = parseRef(s) else { return false }
        if parsed.book != target.book { return false }
        guard let tStartCh = target.chapter else { return true }
        guard let pStartCh = parsed.chapter else { return false }

        let pEndCh = parsed.endChapter ?? pStartCh
        let tEndCh = target.endChapter ?? tStartCh
        if pEndCh < tStartCh || pStartCh > tEndCh { return false }
        guard let tVs = target.verseStart else { return true }
        guard let pVs = parsed.verseStart else { return true }

        let pStartPos = pStartCh * 1000 + pVs
        let pEndPos = pEndCh * 1000 + (parsed.verseEnd ?? pVs)
        let tStartPos = tStartCh * 1000 + tVs
        let tEndPos = tEndCh * 1000 + (target.verseEnd ?? tVs)
        return pStartPos <= tEndPos && pEndPos >= tStartPos
    }

    static func humanRefLabel(_ ref: String) -> String {
        guard let p = parseRef(ref) else { return ref }
        let name = bookByCode[p.book]?.name ?? p.book
        guard let ch = p.chapter else { return name }
        let ec = p.endChapter ?? ch
        guard let vs = p.verseStart else {
            return ec != ch ? "\(name) \(ch)–\(ec)" : "\(name) \(ch)"
        }
        if ec != ch, let ve = p.verseEnd {
            return "\(name) \(ch):\(vs)–\(ec):\(ve)"
        }
        if let ve = p.verseEnd, ve != vs {
            return "\(name) \(ch):\(vs)–\(ve)"
        }
        return "\(name) \(ch):\(vs)"
    }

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

    static func buildVerseRange(anchor: String, focus: String) -> (canonical: String, verses: [String]) {
        guard let a = parseRef(anchor), let b = parseRef(focus),
              a.book == b.book, let ac = a.chapter, let bc = b.chapter,
              let av = a.verseStart, let bv = b.verseStart
        else {
            return (anchor, [anchor])
        }
        let aPos = ac * 1000 + av
        let bPos = bc * 1000 + bv
        let start = aPos <= bPos ? a : b
        let end = aPos <= bPos ? b : a
        let sCh = start.chapter ?? 1
        let eCh = end.chapter ?? 1
        let sV = start.verseStart ?? 1
        let eV = end.verseStart ?? 1
        let canonical: String
        if sCh == eCh {
            canonical = sV == eV ? "\(start.book).\(sCh).\(sV)" : "\(start.book).\(sCh).\(sV)-\(eV)"
        } else {
            canonical = "\(start.book).\(sCh).\(sV)-\(eCh).\(eV)"
        }
        return (canonical, expandRefToVerses(canonical))
    }

    /// Strict human–AI display contract (DESIGN.md §1):
    /// Human names render cleanly (`dylan`, `pastor-mark`); AI keeps explicit `ai:<model>`.
    static func formatActorDisplay(_ raw: String?, compactAi: Bool = false) -> String {
        let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        let lower = s.lowercased()
        if lower == "human:*" { return "any person" }
        if lower.hasPrefix("human:") { return String(s.dropFirst(6)) }
        if lower.hasPrefix("source:") { return String(s.dropFirst(7)) }
        if lower.hasPrefix("group:") { return String(s.dropFirst(6)) }
        if lower.hasPrefix("rule:") { return "rule" }
        if lower.hasPrefix("ai:") {
            let model = String(s.dropFirst(3))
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
