import Compression
import Foundation
import Observation

struct VerseEntry: Sendable, Hashable, Identifiable {
    var id: String { ref }
    let ref: String
    let book: String
    let chapter: Int
    let verse: Int
    let bsb: String
    let kjv: String
    let entities: [String]
    let strongs: [String]

    func text(for translation: BibleTranslation) -> String {
        switch translation {
        case .bsb: return bsb
        case .kjv: return kjv.isEmpty ? bsb : kjv
        }
    }
}

struct StrongsEntry: Sendable, Hashable, Identifiable {
    var id: String { code }
    let code: String
    let lemma: String
    let translit: String
    let gloss: String
    let definition: String?
    let derivation: String?

    init(
        code: String,
        lemma: String,
        translit: String,
        gloss: String,
        definition: String? = nil,
        derivation: String? = nil
    ) {
        self.code = code
        self.lemma = lemma
        self.translit = translit
        self.gloss = gloss
        self.definition = definition
        self.derivation = derivation
    }
}

enum ChapterBlock: Sendable, Hashable, Identifiable {
    case heading(id: String, text: String)
    case para(id: String, poetry: Bool, verses: [String])

    var id: String {
        switch self {
        case .heading(let id, _): return id
        case .para(let id, _, _): return id
        }
    }
}

struct SuggestedXref: Sendable, Hashable, Identifiable {
    var id: String { ref }
    let ref: String
    let votes: Int?
    let source: String
}

struct ChapterNoteStarter: Sendable, Hashable, Identifiable {
    enum Kind: Sendable, Hashable {
        case echo
        case cross
        case key
        case prompt
    }

    let id: String
    let kind: Kind
    let ref: String?
    let label: String
    let badge: String
    let prefill: String

    /// Key verse starters anchor the note on that verse directly; echo/cross/prompt starters anchor on the chapter.
    func noteTargetRef(defaultChapter: String) -> String {
        kind == .key ? (ref ?? defaultChapter) : defaultChapter
    }
}

struct ChapterComparePair: Sendable, Hashable {
    let chapterKey: String
    let chapterRef: String
    let anchorRef: String
    let targetRef: String
    let anchorLabel: String
    let targetLabel: String
    let targetRole: String
    let prefill: String
}

/// Lossless decoded payload from an `ILPK` v1 LZMA-compressed corpus archive.
struct CorpusPackPayload: Sendable {
    var isFull: Bool = false
    var verses: [VerseEntry] = []
    var verseByRef: [String: VerseEntry] = [:]
    var versesByChapter: [String: [VerseEntry]] = [:]
    var curatedLayouts: [String: [ChapterBlock]] = [:]
    var chapterHeadings: [String: [(Int, String)]] = [:]
    var lexicon: [StrongsEntry] = []
    var strongsByCode: [String: StrongsEntry] = [:]
    var strongsWords: [String: [(word: String, code: String)]] = [:]
    var suggestedXrefsByRef: [String: [(String, Int)]] = [:]
    var chapterComplements: [String: String] = [:]
    var chapterCrossTestament: [String: [String]] = [:]
    var chapterKeyVerses: [String: String] = [:]
}

@MainActor
@Observable
final class BibleCorpus {
    static let shared = BibleCorpus()

    private(set) var isBsbLoaded = false
    private(set) var isFullCorpusLoaded = false
    private(set) var isDownloadingFullCorpus = false
    private(set) var isSearchPackLoaded = false
    private(set) var fullLoadError: String?
    private(set) var revision: Int = 0

    private(set) var verses: [VerseEntry] = []
    private(set) var verseByRef: [String: VerseEntry] = [:]
    private(set) var versesByChapter: [String: [VerseEntry]] = [:]
    private(set) var strongsLexicon: [StrongsEntry] = []
    private(set) var strongsByCode: [String: StrongsEntry] = [:]
    private(set) var strongsWordsByRef: [String: [(word: String, code: String)]] = [:]
    private(set) var suggestedXrefsByRef: [String: [(String, Int)]] = [:]
    private(set) var chapterComplements: [String: String] = [:]
    private(set) var chapterCrossTestament: [String: [String]] = [:]
    private(set) var chapterKeyVerses: [String: String] = [:]

    private var curatedLayouts: [String: [ChapterBlock]] = [:]
    private var chapterHeadings: [String: [(Int, String)]] = [:]
    private var generatedLayoutCache: [String: [ChapterBlock]] = [:]
    private var fullLoadInFlight = false
    private var searchPackLoadInFlight = false
    private var extractPackLoadInFlight = false
    private var isExtractPackLoaded = false

    private static let poetryBooks: Set<String> = ["PSA", "PRO", "SNG", "LAM"]
    nonisolated private static let remotePackURLs: [URL] = [
        URL(string: "https://interleaf.bible/data/corpus.ilpack")!,
        URL(string: "https://account.route.bible/data/corpus.ilpack")!,
        URL(string: "https://interleaf.dpshade.workers.dev/data/corpus.ilpack")!,
    ]
    nonisolated private static let remoteSearchPackURLs: [URL] = [
        URL(string: "https://interleaf.bible/pack/search-pack.json")!,
        URL(string: "https://account.route.bible/pack/search-pack.json")!,
        URL(string: "https://interleaf.dpshade.workers.dev/pack/search-pack.json")!,
    ]
    nonisolated private static let remoteExtractPackURLs: [URL] = remoteSearchPackURLs.compactMap {
        URL(string: $0.absoluteString.replacingOccurrences(of: "search-pack.json", with: "extract-pack.json"))
    }

    init() {
        loadBundledSeedSynchronously()
        let seedVerses = verses
        if !seedVerses.isEmpty {
            Task.detached(priority: .utility) {
                InterleafFFI.ensureCorpusSynced(seedVerses)
            }
        }
    }

    func verse(_ ref: String) -> VerseEntry? {
        verseByRef[ref]
    }

    func strongs(_ code: String) -> StrongsEntry? {
        strongsByCode[code.uppercased()]
    }

    func strongsWords(for verseRef: String) -> [(word: String, code: String)] {
        strongsWordsByRef[verseRef] ?? []
    }

    func isChapterHydrated(_ chapterRef: String) -> Bool {
        !(versesByChapter[chapterRef]?.isEmpty ?? true)
    }

    func layoutForChapter(_ chapterRef: String) -> [ChapterBlock] {
        if let curated = curatedLayouts[chapterRef], !curated.isEmpty {
            return curated
        }
        if let cached = generatedLayoutCache[chapterRef] {
            return cached
        }
        guard let chapVerses = versesByChapter[chapterRef], !chapVerses.isEmpty else {
            return []
        }

        let parts = chapterRef.split(separator: ".")
        let book = parts.first.map(String.init) ?? ""
        let chNum = parts.count > 1 ? (Int(parts[1]) ?? 1) : 1
        let poetry = Self.poetryBooks.contains(book) || (book == "JOB" && chNum >= 3 && chNum <= 41)

        var headingsByVerse: [Int: [String]] = [:]
        for (vNum, title) in chapterHeadings[chapterRef] ?? [] {
            headingsByVerse[vNum, default: []].append(title)
        }

        var blocks: [ChapterBlock] = []
        var para: [String] = []
        let maxParaLen = poetry ? 6 : 5
        var blockIdx = 0

        func flush() {
            guard !para.isEmpty else { return }
            blocks.append(.para(id: "p:\(chapterRef):\(blockIdx)", poetry: poetry, verses: para))
            blockIdx += 1
            para = []
        }

        for v in chapVerses {
            if let hs = headingsByVerse[v.verse] {
                flush()
                for title in hs {
                    blocks.append(.heading(id: "h:\(chapterRef):\(blockIdx)", text: title))
                    blockIdx += 1
                }
            }
            para.append(v.ref)
            if para.count >= maxParaLen {
                flush()
            }
        }
        flush()

        generatedLayoutCache[chapterRef] = blocks
        return blocks
    }

    func suggestXrefs(for ref: String) -> [SuggestedXref] {
        guard let parsed = BibleCanon.parseRef(ref) else { return [] }
        if let ch = parsed.chapter, parsed.verseStart == nil {
            let chapKey = "\(parsed.book).\(ch)"
            if let echo = chapterComplements[chapKey] {
                return [SuggestedXref(ref: echo, votes: nil, source: "OT/NT echo")]
            }
            return []
        }
        if let direct = suggestedXrefsByRef[parsed.canonical] {
            return direct.prefix(6).map { SuggestedXref(ref: $0.0, votes: $0.1, source: "TSK") }
        }
        let expanded = BibleCanon.expandRefToVerses(parsed.canonical)
        let covered = Set(expanded)
        var scores: [String: Int] = [:]
        for vr in expanded.prefix(8) {
            for (to, votes) in suggestedXrefsByRef[vr] ?? [] where !covered.contains(to) {
                scores[to] = max(scores[to] ?? 0, votes)
            }
        }
        return scores.sorted { $0.value > $1.value }.prefix(6).map {
            SuggestedXref(ref: $0.key, votes: $0.value, source: "TSK")
        }
    }

    private struct IndexedStrongs {
        let entry: StrongsEntry
        let order: Int
        let verseCount: Int
        let codeLow: String
        let transFolded: String
        let glossLow: String
        let primaryGloss: String
        let glossWords: [String]
        let defLow: String
    }

    private var strongsSearchIndex: [IndexedStrongs] = []
    private var strongsByPrefix2: [String: [Int]] = [:]

    private static func addStrongsPrefix2(_ map: inout [String: [Int]], key: String, index: Int) {
        guard key.count >= 2 else { return }
        let prefix = String(key.prefix(2))
        if var bucket = map[prefix] {
            if bucket.last != index {
                bucket.append(index)
                map[prefix] = bucket
            }
        } else {
            map[prefix] = [index]
        }
    }

    private func rebuildStrongsSearchIndex() {
        var counts: [String: Int] = [:]
        counts.reserveCapacity(strongsLexicon.count)
        for v in verses {
            for code in v.strongs {
                counts[code, default: 0] += 1
            }
        }

        var idx: [IndexedStrongs] = []
        idx.reserveCapacity(strongsLexicon.count)
        var byPrefix2: [String: [Int]] = [:]
        byPrefix2.reserveCapacity(1024)

        for (order, s) in strongsLexicon.enumerated() {
            let codeLow = s.code.lowercased()
            let transFolded = s.translit.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
            let glossLow = s.gloss.lowercased()
            let primaryRaw = glossLow.split(whereSeparator: { $0 == "," || $0 == ";" }).first.map(String.init) ?? glossLow
            let primaryGloss = primaryRaw.trimmingCharacters(in: .whitespacesAndNewlines)
            let glossWords = glossLow
                .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
                .map(String.init)
            let row = IndexedStrongs(
                entry: s,
                order: order,
                verseCount: counts[s.code] ?? 0,
                codeLow: codeLow,
                transFolded: transFolded,
                glossLow: glossLow,
                primaryGloss: primaryGloss,
                glossWords: glossWords,
                defLow: (s.definition ?? "").lowercased()
            )
            idx.append(row)
            Self.addStrongsPrefix2(&byPrefix2, key: codeLow, index: order)
            Self.addStrongsPrefix2(&byPrefix2, key: transFolded, index: order)
            for w in glossWords {
                Self.addStrongsPrefix2(&byPrefix2, key: w, index: order)
            }
        }
        strongsSearchIndex = idx
        strongsByPrefix2 = byPrefix2
    }

    private static func scoreStrongsRow(
        _ row: IndexedStrongs,
        q: String,
        normalizedQ: String,
        matchLemma: Bool,
        allowSubstring: Bool
    ) -> Int {
        if row.codeLow == q { return 100 }
        if row.transFolded == normalizedQ { return 98 }
        if row.primaryGloss == q || row.glossLow == q { return 96 }
        if row.glossWords.contains(q) { return 90 }
        if row.codeLow.hasPrefix(q) { return 84 }
        if row.transFolded.hasPrefix(normalizedQ) { return 80 }
        if row.glossWords.contains(where: { $0.hasPrefix(q) }) { return 74 }
        if matchLemma && row.entry.lemma.hasPrefix(q) { return 70 }
        guard allowSubstring else { return 0 }
        if matchLemma && row.entry.lemma.range(of: q, options: .literal) != nil { return 60 }
        if row.glossLow.range(of: q, options: .literal) != nil { return 30 }
        if row.transFolded.range(of: normalizedQ, options: .literal) != nil { return 25 }
        if !row.defLow.isEmpty && row.defLow.range(of: q, options: .literal) != nil { return 20 }
        return 0
    }

    func searchStrongsLexicon(_ query: String, limit: Int = 12) -> [StrongsEntry] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return Array(strongsLexicon.prefix(limit)) }
        if strongsSearchIndex.count != strongsLexicon.count {
            rebuildStrongsSearchIndex()
        }
        let normalizedQ = q.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let matchLemma = !q.utf8.allSatisfy { $0 < 128 }

        // O(bucket) 2-char prefix fast-path matching Web `src/core/query.ts` (~<1ms across 13k entries)
        if !matchLemma && normalizedQ.count >= 2,
           let bucket = strongsByPrefix2[String(normalizedQ.prefix(2))],
           !bucket.isEmpty {
            var fastHits: [(row: IndexedStrongs, score: Int)] = []
            fastHits.reserveCapacity(min(bucket.count, 32))
            for idx in bucket {
                let row = strongsSearchIndex[idx]
                let s = Self.scoreStrongsRow(row, q: q, normalizedQ: normalizedQ, matchLemma: false, allowSubstring: false)
                if s >= 70 {
                    fastHits.append((row, s))
                }
            }
            if fastHits.count >= limit {
                fastHits.sort { lhs, rhs in
                    if lhs.score != rhs.score { return lhs.score > rhs.score }
                    if lhs.row.verseCount != rhs.row.verseCount { return lhs.row.verseCount > rhs.row.verseCount }
                    return lhs.row.order < rhs.row.order
                }
                return fastHits.prefix(limit).map { $0.row.entry }
            }
        }

        var scored: [(row: IndexedStrongs, score: Int)] = []
        for row in strongsSearchIndex {
            let score = Self.scoreStrongsRow(row, q: q, normalizedQ: normalizedQ, matchLemma: matchLemma, allowSubstring: true)
            if score > 0 {
                scored.append((row, score))
            }
        }
        scored.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            if lhs.row.verseCount != rhs.row.verseCount { return lhs.row.verseCount > rhs.row.verseCount }
            return lhs.row.order < rhs.row.order
        }
        return scored.prefix(limit).map { $0.row.entry }
    }

    func chapterNoteStarters(for chapKey: String) -> [ChapterNoteStarter] {
        let bookCode = chapKey.split(separator: ".").first.map(String.init) ?? ""
        let isOT = BibleCanon.bookByCode[bookCode]?.testament == .ot
        let otherTestament = isOT ? "NT" : "OT"

        var out: [ChapterNoteStarter] = []
        var seenRefs: Set<String> = []

        if let keyVerse = chapterKeyVerses[chapKey], !keyVerse.isEmpty {
            seenRefs.insert(keyVerse)
            out.append(ChapterNoteStarter(
                id: "key:\(keyVerse)",
                kind: .key,
                ref: keyVerse,
                label: BibleCanon.humanRefLabel(keyVerse),
                badge: "Key verse",
                prefill: ""
            ))
        }

        let echoRef: String? = {
            if let comp = chapterComplements[chapKey], !comp.isEmpty, !seenRefs.contains(comp) {
                return comp
            }
            return (chapterCrossTestament[chapKey] ?? []).first { !$0.isEmpty && !seenRefs.contains($0) }
        }()
        if let echoRef {
            seenRefs.insert(echoRef)
            out.append(ChapterNoteStarter(
                id: "echo:\(echoRef)",
                kind: .echo,
                ref: echoRef,
                label: BibleCanon.humanRefLabel(echoRef),
                badge: "\(otherTestament) echo",
                prefill: isOT ? "Echoes [[\(echoRef)]] — " : "Rooted in [[\(echoRef)]] — "
            ))
        }

        if out.isEmpty {
            let chapLabel = BibleCanon.humanRefLabel(chapKey)
            out = [
                ChapterNoteStarter(
                    id: "prompt:theme:\(chapKey)",
                    kind: .prompt,
                    ref: nil,
                    label: "Key theme",
                    badge: "Overview",
                    prefill: "Key theme of \(chapLabel): "
                ),
                ChapterNoteStarter(
                    id: "prompt:cross:\(chapKey)",
                    kind: .prompt,
                    ref: nil,
                    label: "\(otherTestament) connection",
                    badge: otherTestament,
                    prefill: "\(otherTestament) connection in \(chapLabel): "
                ),
            ]
        }

        return out
    }

    func chapterComparePair(for chapKey: String) -> ChapterComparePair? {
        let starters = chapterNoteStarters(for: chapKey)
        let keyStarter = starters.first { $0.kind == .key && $0.ref != nil }
        guard let echoStarter = starters.first(where: { ($0.kind == .echo || $0.kind == .cross) && $0.ref != nil }),
              let targetRef = echoStarter.ref
        else { return nil }
        let anchorRef = keyStarter?.ref ?? chapKey
        return ChapterComparePair(
            chapterKey: chapKey,
            chapterRef: chapKey,
            anchorRef: anchorRef,
            targetRef: targetRef,
            anchorLabel: BibleCanon.humanRefLabel(anchorRef),
            targetLabel: BibleCanon.humanRefLabel(targetRef),
            targetRole: echoStarter.badge,
            prefill: echoStarter.prefill
        )
    }

    /// Parses Omnibox shorthand like `echo Rom 8`, `pair Gen 1`, `key verse Ps 51`, or `compare @ISA.53`.
    /// Delegates Scripture reference parsing strictly to `BibleCanon.parseRef` (Rust FFI).
    static func parsePairCommandRef(_ raw: String) -> ParsedRef? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let re = try? NSRegularExpression(
                pattern: #"^(?:echo|pair|compare|key(?:\s+verse)?)\s+@?(.+)$"#,
                options: [.caseInsensitive]
              )
        else { return nil }
        let ns = trimmed as NSString
        guard let match = re.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              match.numberOfRanges > 1
        else { return nil }
        let candidate = ns.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !candidate.isEmpty else { return nil }
        return BibleCanon.parseRef(candidate)
    }

    /// Loads the full 66-book BSB + KJV + Strong's archive from local device cache (offline forever
    /// once cached), or fetches the single ~3.2 MB lossless `corpus.ilpack` from Cloudflare edge on
    /// first launch and caches it permanently in Application Support.
    func loadFullCorpusIfNeeded(forceRetry: Bool = false) {
        if isFullCorpusLoaded { return }
        if fullLoadInFlight && !forceRetry { return }
        fullLoadInFlight = true
        fullLoadError = nil

        let cacheURL = Self.cachedFullPackURL()
        let bundledFullURL = Self.resourceURL(name: "corpus", ext: "ilpack")
        let hasLocalPack = (bundledFullURL != nil) || (cacheURL.map { FileManager.default.fileExists(atPath: $0.path) } ?? false)
        if !hasLocalPack {
            isDownloadingFullCorpus = true
        }

        Task.detached(priority: .userInitiated) {
            // 1. Try local cached (or bundled) full pack first — zero network, 100% offline.
            for localURL in [cacheURL, bundledFullURL].compactMap({ $0 }) {
                if let raw = try? Data(contentsOf: localURL),
                   let payload = Self.decodePack(raw),
                   payload.isFull,
                   !payload.verses.isEmpty {
                    // Pre-sync the 31k-verse corpus into Rust FFI off-main so the first Omnibox query
                    // or rule evaluation never stalls @MainActor.
                    InterleafFFI.ensureCorpusSynced(payload.verses)
                    await MainActor.run {
                        self.applyPayload(payload)
                        self.isBsbLoaded = true
                        self.isFullCorpusLoaded = true
                        self.isDownloadingFullCorpus = false
                        self.fullLoadInFlight = false
                        self.fullLoadError = nil
                        self.revision += 1
                        self.prewarmCachedSearchPackIfAvailable()
                    }
                    return
                }
            }

            // 2. First launch: fetch single ~3.2 MB lossless LZMA pack and cache permanently on device.
            let fetched = await Self.downloadAndDecodeFullPack(saveTo: cacheURL)
            if let payload = fetched, !payload.verses.isEmpty {
                InterleafFFI.ensureCorpusSynced(payload.verses)
            }
            await MainActor.run {
                self.isDownloadingFullCorpus = false
                self.fullLoadInFlight = false
                if let payload = fetched {
                    self.applyPayload(payload)
                    self.isBsbLoaded = true
                    self.isFullCorpusLoaded = true
                    self.fullLoadError = nil
                    self.revision += 1
                    self.prewarmCachedSearchPackIfAvailable()
                } else {
                    self.fullLoadError = "Connect to download the full offline Bible (3.2 MB)."
                }
            }
        }
    }

    func applyPayload(_ payload: CorpusPackPayload) {
        if !payload.verses.isEmpty {
            verses = payload.verses
            verseByRef = payload.verseByRef
            versesByChapter = payload.versesByChapter
            generatedLayoutCache.removeAll()
        }
        if !payload.curatedLayouts.isEmpty {
            for (k, v) in payload.curatedLayouts {
                curatedLayouts[k] = v
            }
            generatedLayoutCache.removeAll()
        }
        if !payload.chapterHeadings.isEmpty {
            chapterHeadings = payload.chapterHeadings
            generatedLayoutCache.removeAll()
        }
        if !payload.lexicon.isEmpty {
            strongsLexicon = payload.lexicon
            strongsByCode = payload.strongsByCode
            rebuildStrongsSearchIndex()
        }
        if !payload.strongsWords.isEmpty {
            for (k, v) in payload.strongsWords {
                strongsWordsByRef[k] = v
            }
        }
        if !payload.suggestedXrefsByRef.isEmpty {
            suggestedXrefsByRef = payload.suggestedXrefsByRef
        }
        if !payload.chapterComplements.isEmpty {
            chapterComplements = payload.chapterComplements
        }
        if !payload.chapterCrossTestament.isEmpty {
            chapterCrossTestament = payload.chapterCrossTestament
        }
        if !payload.chapterKeyVerses.isEmpty {
            chapterKeyVerses = payload.chapterKeyVerses
        }
    }

    private func loadBundledSeedSynchronously() {
        guard let url = Self.resourceURL(name: "seed", ext: "ilpack"),
              let raw = try? Data(contentsOf: url),
              let payload = Self.decodePack(raw)
        else { return }
        applyPayload(payload)
        isBsbLoaded = !payload.verses.isEmpty
        if payload.isFull {
            isFullCorpusLoaded = true
        }
    }

    nonisolated private static func cachedFullPackURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Interleaf", isDirectory: true)
            .appendingPathComponent("corpus-v1.ilpack")
    }

    nonisolated private static func downloadAndDecodeFullPack(saveTo cacheURL: URL?) async -> CorpusPackPayload? {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 60
        let session = URLSession(configuration: cfg)
        defer { session.finishTasksAndInvalidate() }

        for url in remotePackURLs {
            var req = URLRequest(url: url)
            req.cachePolicy = .reloadIgnoringLocalCacheData
            guard let (data, resp) = try? await session.data(for: req),
                  let http = resp as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let payload = decodePack(data),
                  payload.isFull,
                  payload.verses.count >= 30_000
            else {
                continue
            }

            if let cacheURL {
                let dir = cacheURL.deletingLastPathComponent()
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                try? data.write(to: cacheURL, options: .atomic)
                var mutableURL = cacheURL
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try? mutableURL.setResourceValues(values)
            }
            return payload
        }
        return nil
    }

    /// Quietly warms the `v6-Det` search engine at `.utility` priority after the full corpus
    /// hydrates ONLY when `search-pack.json` is already cached/bundled locally (zero network).
    private func prewarmCachedSearchPackIfAvailable() {
        if isSearchPackLoaded || InterleafFFI.isSearchPackLoaded || searchPackLoadInFlight { return }
        let cacheURL = Self.cachedSearchPackURL()
        let bundledURL = Self.resourceURL(name: "search-pack", ext: "json")
        let localURLs = [cacheURL, bundledURL].compactMap { $0 }.filter {
            FileManager.default.fileExists(atPath: $0.path)
        }
        guard !localURLs.isEmpty else { return }
        searchPackLoadInFlight = true
        let snapshotVerses = self.verses

        Task.detached(priority: .utility) {
            var loaded = false
            for localURL in localURLs {
                if let data = try? Data(contentsOf: localURL),
                   let str = String(data: data, encoding: .utf8),
                   InterleafFFI.loadSearchPack(str) {
                    if snapshotVerses.count >= 30_000 {
                        _ = InterleafFFI.searchScripture(query: "hope", verses: snapshotVerses, activeTranslation: .bsb, limit: 1)
                    }
                    loaded = true
                    break
                }
            }
            await MainActor.run {
                if loaded {
                    self.isSearchPackLoaded = true
                    self.revision += 1
                }
                self.searchPackLoadInFlight = false
            }
        }
    }

    /// Synchronously ensures any locally cached or bundled `search-pack.json` is loaded into FFI
    /// (used right before on-demand draft conversion). Triggers background fetch if not yet cached.
    func ensureLocalSearchPackLoaded() {
        if isSearchPackLoaded || InterleafFFI.isSearchPackLoaded {
            isSearchPackLoaded = true
            return
        }
        for localURL in [Self.cachedSearchPackURL(), Self.resourceURL(name: "search-pack", ext: "json")].compactMap({ $0 }) {
            if let data = try? Data(contentsOf: localURL),
               let str = String(data: data, encoding: .utf8),
               InterleafFFI.loadSearchPack(str) {
                isSearchPackLoaded = true
                return
            }
        }
        loadSearchPackIfNeeded()
    }

    /// Lazy-loads the 0-ML `v6-Det` `SearchPackV3` (`search-pack.json`, ~1.11 MB Brotli over wire,
    /// cached permanently offline in Application Support) into `interleaf-core` Rust FFI.
    /// When served from local cache, performs a quiet background `If-None-Match` check so updates
    /// synced via `mise run sync:search` propagate seamlessly without an app release.
    func loadSearchPackIfNeeded() {
        loadExtractPackIfNeeded()
        if isSearchPackLoaded || InterleafFFI.isSearchPackLoaded {
            isSearchPackLoaded = true
            return
        }
        if searchPackLoadInFlight { return }
        searchPackLoadInFlight = true

        let cacheURL = Self.cachedSearchPackURL()
        let etagURL = Self.cachedSearchPackETagURL()
        let bundledURL = Self.resourceURL(name: "search-pack", ext: "json")
        let snapshotVerses = self.verses

        Task.detached(priority: .userInitiated) {
            var loadedLocally = false
            // 1. Check local cached or bundled search-pack.json first (100% offline)
            for localURL in [cacheURL, bundledURL].compactMap({ $0 }) {
                if let data = try? Data(contentsOf: localURL),
                   let str = String(data: data, encoding: .utf8),
                   InterleafFFI.loadSearchPack(str) {
                    if snapshotVerses.count >= 30_000 {
                        _ = InterleafFFI.searchScripture(query: "hope", verses: snapshotVerses, activeTranslation: .bsb, limit: 1)
                    }
                    loadedLocally = true
                    await MainActor.run {
                        self.isSearchPackLoaded = true
                        self.revision += 1
                    }
                    break
                }
            }

            // 2. Fetch or conditionally revalidate (304 = ~200 B) from edge (URLSession decodes br transparently)
            let cfg = URLSessionConfiguration.default
            cfg.timeoutIntervalForRequest = 15
            cfg.timeoutIntervalForResource = 45
            let session = URLSession(configuration: cfg)
            defer { session.finishTasksAndInvalidate() }

            let savedETag = etagURL.flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
                .trimmingCharacters(in: .whitespacesAndNewlines)

            for url in Self.remoteSearchPackURLs {
                var req = URLRequest(url: url)
                req.cachePolicy = .reloadIgnoringLocalCacheData
                if loadedLocally, let savedETag, !savedETag.isEmpty {
                    req.setValue(savedETag, forHTTPHeaderField: "If-None-Match")
                }
                guard let (data, resp) = try? await session.data(for: req),
                      let http = resp as? HTTPURLResponse
                else {
                    continue
                }
                if http.statusCode == 304 {
                    break
                }
                guard (200..<300).contains(http.statusCode),
                      data.count > 100_000,
                      let str = String(data: data, encoding: .utf8),
                      InterleafFFI.loadSearchPack(str)
                else {
                    continue
                }
                if let cacheURL {
                    let dir = cacheURL.deletingLastPathComponent()
                    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                    try? data.write(to: cacheURL, options: .atomic)
                    var mutableURL = cacheURL
                    var values = URLResourceValues()
                    values.isExcludedFromBackup = true
                    try? mutableURL.setResourceValues(values)
                }
                if let etagURL, let newETag = http.value(forHTTPHeaderField: "ETag"), !newETag.isEmpty {
                    try? newETag.write(to: etagURL, atomically: true, encoding: .utf8)
                }
                if snapshotVerses.count >= 30_000 {
                    _ = InterleafFFI.searchScripture(query: "hope", verses: snapshotVerses, activeTranslation: .bsb, limit: 1)
                }
                await MainActor.run {
                    self.isSearchPackLoaded = true
                    self.searchPackLoadInFlight = false
                    self.revision += 1
                }
                return
            }

            await MainActor.run {
                self.searchPackLoadInFlight = false
            }
        }
    }

    nonisolated private static func cachedSearchPackURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Interleaf", isDirectory: true)
            .appendingPathComponent("search-pack-v3.json")
    }

    nonisolated private static func cachedSearchPackETagURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Interleaf", isDirectory: true)
            .appendingPathComponent("search-pack-v3.etag")
    }

    /// Lazy-loads the tiny pure-Rust `il-bert-q8-v1` extraction pack (`extract-pack.json`, ~1.3 MB Brotli,
    /// cached offline in Application Support) for enhanced offline draft conversion.
    func loadExtractPackIfNeeded() {
        if isExtractPackLoaded || extractPackLoadInFlight { return }
        extractPackLoadInFlight = true
        let cacheURL = Self.cachedExtractPackURL()
        let etagURL = Self.cachedExtractPackETagURL()
        let bundledURL = Self.resourceURL(name: "extract-pack", ext: "json")

        Task.detached(priority: .utility) {
            var loadedLocally = false
            for localURL in [cacheURL, bundledURL].compactMap({ $0 }) {
                if let data = try? Data(contentsOf: localURL),
                   let str = String(data: data, encoding: .utf8),
                   InterleafFFI.loadExtractPack(str) {
                    loadedLocally = true
                    await MainActor.run { self.isExtractPackLoaded = true }
                    break
                }
            }

            let cfg = URLSessionConfiguration.default
            cfg.timeoutIntervalForRequest = 15
            cfg.timeoutIntervalForResource = 45
            let session = URLSession(configuration: cfg)
            defer { session.finishTasksAndInvalidate() }

            let savedETag = etagURL.flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
                .trimmingCharacters(in: .whitespacesAndNewlines)

            for url in Self.remoteExtractPackURLs {
                var req = URLRequest(url: url)
                req.cachePolicy = .reloadIgnoringLocalCacheData
                if loadedLocally, let savedETag, !savedETag.isEmpty {
                    req.setValue(savedETag, forHTTPHeaderField: "If-None-Match")
                }
                guard let (data, resp) = try? await session.data(for: req),
                      let http = resp as? HTTPURLResponse
                else { continue }
                if http.statusCode == 304 { break }
                guard (200..<300).contains(http.statusCode),
                      data.count > 100_000,
                      let str = String(data: data, encoding: .utf8),
                      InterleafFFI.loadExtractPack(str)
                else { continue }
                if let cacheURL {
                    let dir = cacheURL.deletingLastPathComponent()
                    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                    try? data.write(to: cacheURL, options: .atomic)
                    var mutableURL = cacheURL
                    var values = URLResourceValues()
                    values.isExcludedFromBackup = true
                    try? mutableURL.setResourceValues(values)
                }
                if let etagURL, let newETag = http.value(forHTTPHeaderField: "ETag"), !newETag.isEmpty {
                    try? newETag.write(to: etagURL, atomically: true, encoding: .utf8)
                }
                await MainActor.run {
                    self.isExtractPackLoaded = true
                    self.extractPackLoadInFlight = false
                }
                return
            }

            await MainActor.run { self.extractPackLoadInFlight = false }
        }
    }

    nonisolated private static func cachedExtractPackURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Interleaf", isDirectory: true)
            .appendingPathComponent("extract-pack-v1.json")
    }

    nonisolated private static func cachedExtractPackETagURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Interleaf", isDirectory: true)
            .appendingPathComponent("extract-pack-v1.etag")
    }

    nonisolated private static func resourceURL(name: String, ext: String) -> URL? {
        if let u = Bundle.main.url(forResource: name, withExtension: ext) { return u }
        if let u = Bundle.main.url(forResource: name, withExtension: ext, subdirectory: "Data") { return u }
        return nil
    }

    // MARK: - ILPK v1 Lossless LZMA Binary Decoder

    nonisolated static func decodePack(_ raw: Data) -> CorpusPackPayload? {
        guard raw.count > 10,
              raw[0] == 0x49, raw[1] == 0x4C, raw[2] == 0x50, raw[3] == 0x4B, // "ILPK"
              raw[4] == 1
        else { return nil }

        let flags = raw[5]
        let uncompLen = Int(
            UInt32(raw[6])
                | (UInt32(raw[7]) << 8)
                | (UInt32(raw[8]) << 16)
                | (UInt32(raw[9]) << 24)
        )
        guard uncompLen > 0, uncompLen <= 64 * 1024 * 1024 else { return nil }

        guard let data = decompressXZ(raw, offset: 10, expectedLength: uncompLen) else {
            return nil
        }

        return data.withUnsafeBytes { rawBuf -> CorpusPackPayload? in
            guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return nil }
            let total = rawBuf.count
            var pos = 0

            @inline(__always)
            func readByte() -> UInt8? {
                guard pos < total else { return nil }
                let b = base[pos]
                pos += 1
                return b
            }

            @inline(__always)
            func readUVarint() -> Int? {
                var shift = 0
                var result: UInt64 = 0
                while pos < total {
                    let b = base[pos]
                    pos += 1
                    result |= UInt64(b & 0x7F) << shift
                    if (b & 0x80) == 0 {
                        return Int(result)
                    }
                    shift += 7
                    if shift >= 63 { return nil }
                }
                return nil
            }

            @inline(__always)
            func readString() -> String? {
                guard let len = readUVarint(), len >= 0, pos + len <= total else { return nil }
                let s = String(decoding: UnsafeBufferPointer(start: base + pos, count: len), as: UTF8.self)
                pos += len
                return s
            }

            @inline(__always)
            func decodeStrongs(_ val: Int) -> String {
                let prefix = (val & 1) == 1 ? "G" : "H"
                return "\(prefix)\(val >> 1)"
            }

            // 1. Book table
            guard let bookCount = readUVarint() else { return nil }
            var books: [String] = []
            books.reserveCapacity(bookCount)
            for _ in 0..<bookCount {
                guard let b = readString() else { return nil }
                books.append(b)
            }

            // 2. Entity table
            guard let entCount = readUVarint() else { return nil }
            var entityTable: [String] = []
            entityTable.reserveCapacity(entCount)
            for _ in 0..<entCount {
                guard let e = readString() else { return nil }
                entityTable.append(e)
            }

            // 3a. Verse coordinates
            guard let verseCount = readUVarint() else { return nil }
            var vBooks: [String] = []
            var vChaps: [Int] = []
            var vNums: [Int] = []
            var vRefs: [String] = []
            vBooks.reserveCapacity(verseCount)
            vChaps.reserveCapacity(verseCount)
            vNums.reserveCapacity(verseCount)
            vRefs.reserveCapacity(verseCount)
            for _ in 0..<verseCount {
                guard let bIdxByte = readByte(), Int(bIdxByte) < books.count,
                      let ch = readUVarint(), let vn = readUVarint()
                else { return nil }
                let bk = books[Int(bIdxByte)]
                vBooks.append(bk)
                vChaps.append(ch)
                vNums.append(vn)
                vRefs.append("\(bk).\(ch).\(vn)")
            }

            // 3b. Interleaved BSB + KJV UTF-8 text (recording BSB byte slices for zero-copy alignment lookup)
            var bsbStarts: [Int] = []
            var bsbLens: [Int] = []
            var bsbStrings: [String] = []
            var kjvStrings: [String] = []
            bsbStarts.reserveCapacity(verseCount)
            bsbLens.reserveCapacity(verseCount)
            bsbStrings.reserveCapacity(verseCount)
            kjvStrings.reserveCapacity(verseCount)
            for _ in 0..<verseCount {
                guard let blen = readUVarint(), blen >= 0, pos + blen <= total else { return nil }
                bsbStarts.append(pos)
                bsbLens.append(blen)
                let bsb = String(decoding: UnsafeBufferPointer(start: base + pos, count: blen), as: UTF8.self)
                pos += blen
                bsbStrings.append(bsb)

                guard let klen = readUVarint(), klen >= 0, pos + klen <= total else { return nil }
                if klen == 0 {
                    kjvStrings.append(bsb)
                } else {
                    let kjv = String(decoding: UnsafeBufferPointer(start: base + pos, count: klen), as: UTF8.self)
                    pos += klen
                    kjvStrings.append(kjv)
                }
            }

            // 3c. Entity IDs per verse
            var vEntities: [[String]] = []
            vEntities.reserveCapacity(verseCount)
            for _ in 0..<verseCount {
                guard let ec = readUVarint() else { return nil }
                if ec == 0 {
                    vEntities.append([])
                } else {
                    var arr: [String] = []
                    arr.reserveCapacity(ec)
                    for _ in 0..<ec {
                        guard let eid = readUVarint(), eid >= 0, eid < entityTable.count else { return nil }
                        arr.append(entityTable[eid])
                    }
                    vEntities.append(arr)
                }
            }

            // 3d. Strong's alignments (counts -> tags -> literals -> codes -> extra delta)
            var alignCounts: [Int] = []
            alignCounts.reserveCapacity(verseCount)
            var totalPairs = 0
            for _ in 0..<verseCount {
                guard let pc = readUVarint(), pc >= 0 else { return nil }
                alignCounts.append(pc)
                totalPairs += pc
            }

            var pairIsSlice: [Bool] = []
            var pairOff: [Int] = []
            var pairLen: [Int] = []
            pairIsSlice.reserveCapacity(totalPairs)
            pairOff.reserveCapacity(totalPairs)
            pairLen.reserveCapacity(totalPairs)
            for _ in 0..<totalPairs {
                guard let tag = readUVarint() else { return nil }
                if (tag & 1) == 1 {
                    guard let wlen = readUVarint() else { return nil }
                    pairIsSlice.append(true)
                    pairOff.append(tag >> 1)
                    pairLen.append(wlen)
                } else {
                    pairIsSlice.append(false)
                    pairOff.append(0)
                    pairLen.append(tag >> 1)
                }
            }

            var pairWords: [String] = []
            pairWords.reserveCapacity(totalPairs)
            var specIdx = 0
            for vi in 0..<verseCount {
                let bStart = bsbStarts[vi]
                let bLen = bsbLens[vi]
                for _ in 0..<alignCounts[vi] {
                    let isSlice = pairIsSlice[specIdx]
                    let off = pairOff[specIdx]
                    let wlen = pairLen[specIdx]
                    specIdx += 1
                    if isSlice {
                        guard off >= 0, wlen >= 0, off + wlen <= bLen else { return nil }
                        let word = String(decoding: UnsafeBufferPointer(start: base + bStart + off, count: wlen), as: UTF8.self)
                        pairWords.append(word)
                    } else {
                        guard wlen >= 0, pos + wlen <= total else { return nil }
                        let word = String(decoding: UnsafeBufferPointer(start: base + pos, count: wlen), as: UTF8.self)
                        pos += wlen
                        pairWords.append(word)
                    }
                }
            }

            var pairCodes: [String] = []
            pairCodes.reserveCapacity(totalPairs)
            for _ in 0..<totalPairs {
                guard let cid = readUVarint() else { return nil }
                pairCodes.append(decodeStrongs(cid))
            }

            var payload = CorpusPackPayload()
            payload.isFull = (flags & 1) != 0
            payload.verses.reserveCapacity(verseCount)
            payload.verseByRef.reserveCapacity(verseCount)
            payload.versesByChapter.reserveCapacity(min(1200, max(16, verseCount / 20)))
            payload.strongsWords.reserveCapacity(verseCount)

            var pCursor = 0
            for vi in 0..<verseCount {
                let ref = vRefs[vi]
                let pc = alignCounts[vi]
                var pairs: [(word: String, code: String)] = []
                var vStrongs: [String] = []
                var seenStrongs: Set<String> = []
                if pc > 0 {
                    pairs.reserveCapacity(pc)
                    vStrongs.reserveCapacity(pc)
                    for _ in 0..<pc {
                        let w = pairWords[pCursor]
                        let c = pairCodes[pCursor]
                        pCursor += 1
                        pairs.append((w, c))
                        if seenStrongs.insert(c).inserted {
                            vStrongs.append(c)
                        }
                    }
                    payload.strongsWords[ref] = pairs
                }

                guard let exc = readUVarint(), exc >= 0 else { return nil }
                for _ in 0..<exc {
                    guard let cid = readUVarint() else { return nil }
                    let c = decodeStrongs(cid)
                    if seenStrongs.insert(c).inserted {
                        vStrongs.append(c)
                    }
                }

                let bk = vBooks[vi]
                let ch = vChaps[vi]
                let entry = VerseEntry(
                    ref: ref,
                    book: bk,
                    chapter: ch,
                    verse: vNums[vi],
                    bsb: bsbStrings[vi],
                    kjv: kjvStrings[vi],
                    entities: vEntities[vi],
                    strongs: vStrongs
                )
                payload.verses.append(entry)
                payload.verseByRef[ref] = entry
                payload.versesByChapter["\(bk).\(ch)", default: []].append(entry)
            }

            // 4. Curated chapter layouts
            guard let layoutCount = readUVarint() else { return nil }
            payload.curatedLayouts.reserveCapacity(layoutCount)
            for _ in 0..<layoutCount {
                guard let bIdx = readByte(), Int(bIdx) < books.count,
                      let ch = readUVarint(),
                      let bc = readUVarint()
                else { return nil }
                let chap = "\(books[Int(bIdx)]).\(ch)"
                var blocks: [ChapterBlock] = []
                blocks.reserveCapacity(bc)
                for bi in 0..<bc {
                    guard let kind = readByte() else { return nil }
                    if kind == 0 {
                        guard let txt = readString() else { return nil }
                        blocks.append(.heading(id: "h:\(chap):\(bi)", text: txt))
                    } else {
                        guard let vc = readUVarint(), let mode = readByte() else { return nil }
                        var vrefs: [String] = []
                        vrefs.reserveCapacity(vc)
                        if mode == 0 {
                            guard let firstV = readUVarint() else { return nil }
                            for i in 0..<vc {
                                vrefs.append("\(chap).\(firstV + i)")
                            }
                        } else {
                            for _ in 0..<vc {
                                guard let r = readString() else { return nil }
                                vrefs.append(r)
                            }
                        }
                        blocks.append(.para(id: "p:\(chap):\(bi)", poetry: kind == 2, verses: vrefs))
                    }
                }
                payload.curatedLayouts[chap] = blocks
            }

            // 5. Chapter headings
            guard let hchapCount = readUVarint() else { return nil }
            payload.chapterHeadings.reserveCapacity(hchapCount)
            for _ in 0..<hchapCount {
                guard let bIdx = readByte(), Int(bIdx) < books.count,
                      let ch = readUVarint(),
                      let hc = readUVarint()
                else { return nil }
                let chap = "\(books[Int(bIdx)]).\(ch)"
                var rows: [(Int, String)] = []
                rows.reserveCapacity(hc)
                for _ in 0..<hc {
                    guard let vn = readUVarint(), let title = readString() else { return nil }
                    rows.append((vn, title))
                }
                payload.chapterHeadings[chap] = rows
            }

            // 6. Columnar Strong's lexicon
            guard let lexCount = readUVarint() else { return nil }
            var lexCodes: [String] = []
            var lexLemmas: [String] = []
            var lexTranslits: [String] = []
            var lexGlosses: [String] = []
            var lexDefs: [String] = []
            var lexDerivs: [String] = []
            lexCodes.reserveCapacity(lexCount)
            lexLemmas.reserveCapacity(lexCount)
            lexTranslits.reserveCapacity(lexCount)
            lexGlosses.reserveCapacity(lexCount)
            lexDefs.reserveCapacity(lexCount)
            lexDerivs.reserveCapacity(lexCount)
            for _ in 0..<lexCount {
                guard let cid = readUVarint() else { return nil }
                lexCodes.append(decodeStrongs(cid))
            }
            for _ in 0..<lexCount {
                guard let s = readString() else { return nil }
                lexLemmas.append(s)
            }
            for _ in 0..<lexCount {
                guard let s = readString() else { return nil }
                lexTranslits.append(s)
            }
            for _ in 0..<lexCount {
                guard let s = readString() else { return nil }
                lexGlosses.append(s)
            }
            for _ in 0..<lexCount {
                guard let s = readString() else { return nil }
                lexDefs.append(s)
            }
            for _ in 0..<lexCount {
                guard let s = readString() else { return nil }
                lexDerivs.append(s)
            }
            payload.lexicon.reserveCapacity(lexCount)
            payload.strongsByCode.reserveCapacity(lexCount)
            for i in 0..<lexCount {
                let code = lexCodes[i]
                let entry = StrongsEntry(
                    code: code,
                    lemma: lexLemmas[i],
                    translit: lexTranslits[i],
                    gloss: lexGlosses[i],
                    definition: lexDefs[i].isEmpty ? nil : lexDefs[i],
                    derivation: lexDerivs[i].isEmpty ? nil : lexDerivs[i]
                )
                payload.lexicon.append(entry)
                payload.strongsByCode[code] = entry
            }

            // 7. Route.bible suggestions
            guard let xrefCount = readUVarint() else { return nil }
            payload.suggestedXrefsByRef.reserveCapacity(xrefCount)
            for _ in 0..<xrefCount {
                guard let ref = readString(), let rc = readUVarint() else { return nil }
                var rows: [(String, Int)] = []
                rows.reserveCapacity(rc)
                for _ in 0..<rc {
                    guard let toRef = readString(), let votes = readUVarint() else { return nil }
                    rows.append((toRef, votes))
                }
                payload.suggestedXrefsByRef[ref] = rows
            }

            guard let compCount = readUVarint() else { return nil }
            payload.chapterComplements.reserveCapacity(compCount)
            for _ in 0..<compCount {
                guard let bIdx = readByte(), Int(bIdx) < books.count,
                      let ch = readUVarint(),
                      let target = readString()
                else { return nil }
                payload.chapterComplements["\(books[Int(bIdx)]).\(ch)"] = target
            }

            guard let ctCount = readUVarint() else { return nil }
            payload.chapterCrossTestament.reserveCapacity(ctCount)
            for _ in 0..<ctCount {
                guard let bIdx = readByte(), Int(bIdx) < books.count,
                      let ch = readUVarint(),
                      let rc = readUVarint()
                else { return nil }
                var refs: [String] = []
                refs.reserveCapacity(rc)
                for _ in 0..<rc {
                    guard let r = readString() else { return nil }
                    refs.append(r)
                }
                payload.chapterCrossTestament["\(books[Int(bIdx)]).\(ch)"] = refs
            }

            guard let kvCount = readUVarint() else { return nil }
            payload.chapterKeyVerses.reserveCapacity(kvCount)
            for _ in 0..<kvCount {
                guard let bIdx = readByte(), Int(bIdx) < books.count,
                      let ch = readUVarint(),
                      let kv = readString()
                else { return nil }
                payload.chapterKeyVerses["\(books[Int(bIdx)]).\(ch)"] = kv
            }

            guard pos == total else { return nil }
            return payload
        }
    }

    nonisolated private static func decompressXZ(_ raw: Data, offset: Int, expectedLength: Int) -> Data? {
        guard offset < raw.count else { return nil }
        let srcCount = raw.count - offset
        let dstCap = expectedLength + 16
        var dst = Data(count: dstCap)
        let written = raw.withUnsafeBytes { srcRaw -> Int in
            guard let srcBase = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return 0 }
            return dst.withUnsafeMutableBytes { dstRaw -> Int in
                guard let dstBase = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return 0 }
                return compression_decode_buffer(
                    dstBase,
                    dstCap,
                    srcBase + offset,
                    srcCount,
                    nil,
                    COMPRESSION_LZMA
                )
            }
        }
        guard written == expectedLength else { return nil }
        dst.count = written
        return dst
    }
}
