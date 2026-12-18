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

@MainActor
@Observable
final class BibleCorpus {
    static let shared = BibleCorpus()

    private(set) var isBsbLoaded = false
    private(set) var isFullCorpusLoaded = false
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
    private var fullLoadStarted = false

    private static let poetryBooks: Set<String> = ["PSA", "PRO", "SNG", "LAM"]

    init() {
        loadSeedSynchronously()
        loadBundledBsbSynchronously()
        loadRouteBibleSuggestionsSynchronously()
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

    func searchStrongsLexicon(_ query: String, limit: Int = 12) -> [StrongsEntry] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return Array(strongsLexicon.prefix(limit)) }
        let normalizedQ = q.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)

        var scored: [(entry: StrongsEntry, score: Int)] = []
        for s in strongsLexicon {
            let codeLow = s.code.lowercased()
            let transLow = s.translit.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
            let glossLow = s.gloss.lowercased()
            var score = 0
            if codeLow == q { score = 100 }
            else if codeLow.hasPrefix(q) { score = 80 }
            else if transLow == normalizedQ { score = 90 }
            else if transLow.hasPrefix(normalizedQ) { score = 70 }
            else if glossLow == q { score = 85 }
            else if glossLow.contains(q) { score = 50 }
            else if transLow.contains(normalizedQ) { score = 40 }
            else if s.lemma.contains(q) { score = 60 }
            else if let def = s.definition?.lowercased(), def.contains(q) { score = 35 }
            if score > 0 {
                scored.append((s, score))
            }
        }
        scored.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            return lhs.entry.code < rhs.entry.code
        }
        return scored.prefix(limit).map(\.entry)
    }

    func loadFullCorpusIfNeeded() {
        guard !fullLoadStarted else { return }
        fullLoadStarted = true

        Task.detached(priority: .userInitiated) {
            let loaded = Self.parseFullCorpusBundle()
            await MainActor.run {
                if !loaded.verses.isEmpty {
                    self.verses = loaded.verses
                    self.verseByRef = loaded.verseByRef
                    self.versesByChapter = loaded.versesByChapter
                    for (k, v) in loaded.curatedLayouts {
                        self.curatedLayouts[k] = v
                    }
                    self.chapterHeadings = loaded.chapterHeadings
                    self.generatedLayoutCache.removeAll()
                }
                if !loaded.lexicon.isEmpty {
                    self.strongsLexicon = loaded.lexicon
                    self.strongsByCode = loaded.strongsByCode
                }
                if !loaded.strongsWords.isEmpty {
                    for (k, v) in loaded.strongsWords {
                        self.strongsWordsByRef[k] = v
                    }
                }
                self.isBsbLoaded = true
                self.isFullCorpusLoaded = true
                self.revision += 1
            }
        }
    }

    func chapterNoteStarters(for chapKey: String) -> [ChapterNoteStarter] {
        let bookCode = chapKey.split(separator: ".").first.map(String.init) ?? ""
        let isOT = BibleCanon.bookByCode[bookCode]?.testament == .ot
        let otherTestament = isOT ? "NT" : "OT"

        var out: [ChapterNoteStarter] = []
        var seenRefs: Set<String> = []

        if let echoRef = chapterComplements[chapKey], !echoRef.isEmpty {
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

        if let keyVerse = chapterKeyVerses[chapKey], !keyVerse.isEmpty,
           !seenRefs.contains(keyVerse) {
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

        for ref in chapterCrossTestament[chapKey] ?? [] {
            guard !seenRefs.contains(ref) else { continue }
            seenRefs.insert(ref)
            out.append(ChapterNoteStarter(
                id: "cross:\(ref)",
                kind: .cross,
                ref: ref,
                label: BibleCanon.humanRefLabel(ref),
                badge: otherTestament,
                prefill: "Compare with [[\(ref)]] — "
            ))
            if out.count >= 4 { break }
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

    private func loadRouteBibleSuggestionsSynchronously() {
        guard let url = Self.resourceURL(name: "route-bible-suggestions", ext: "json"),
              let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }

        if let xrefs = root["xrefs"] as? [String: [[Any]]] {
            var parsed: [String: [(String, Int)]] = [:]
            parsed.reserveCapacity(xrefs.count)
            for (ref, rows) in xrefs {
                parsed[ref] = rows.compactMap { r in
                    guard r.count >= 2, let to = r[0] as? String, let votes = r[1] as? Int else { return nil }
                    return (to, votes)
                }
            }
            self.suggestedXrefsByRef = parsed
        }
        if let comp = root["complements"] as? [String: String] {
            self.chapterComplements = comp
        }
        if let ct = root["crossTestament"] as? [String: [String]] {
            self.chapterCrossTestament = ct
        }
        if let kv = root["keyVerses"] as? [String: String] {
            self.chapterKeyVerses = kv
        }
    }

    /// Synchronously decompresses and parses the bundled `bsb.dat.gz` archive (~1.3 MB -> 31,086 BSB verses
    /// + curated chapter layouts) so every chapter in Scripture renders immediately on frame 0.
    private func loadBundledBsbSynchronously() {
        guard let url = Self.resourceURL(name: "bsb.dat", ext: "gz"),
              let compressed = try? Data(contentsOf: url),
              let raw = Self.gunzip(compressed)
        else { return }

        let seedByRef = verseByRef
        var list: [VerseEntry] = []
        list.reserveCapacity(31_200)
        var byRef: [String: VerseEntry] = [:]
        byRef.reserveCapacity(31_200)
        var byChapter: [String: [VerseEntry]] = [:]
        byChapter.reserveCapacity(1_200)
        var layouts: [String: [ChapterBlock]] = curatedLayouts

        var activeChapter = ""
        var activeBlocks: [ChapterBlock] = []
        var activeBlockIdx = 0

        func flushChapterLayout() {
            if !activeChapter.isEmpty && !activeBlocks.isEmpty {
                layouts[activeChapter] = activeBlocks
            }
            activeBlocks = []
            activeBlockIdx = 0
        }

        raw.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return }
            let count = rawBuf.count
            var pos = 0

            while pos < count {
                var lineEnd = pos
                while lineEnd < count && base[lineEnd] != 0x0A { // '\n'
                    lineEnd += 1
                }
                var trimmedEnd = lineEnd
                if trimmedEnd > pos && base[trimmedEnd - 1] == 0x0D { // '\r'
                    trimmedEnd -= 1
                }

                if trimmedEnd - pos >= 2 && base[pos + 1] == 0x09 { // '<TAG>\t'
                    let tag = base[pos]
                    let payloadStart = pos + 2

                    switch tag {
                    case 0x56: // 'V' -> V\t<REF>\t<TEXT>
                        var tab = payloadStart
                        while tab < trimmedEnd && base[tab] != 0x09 {
                            tab += 1
                        }
                        if tab > payloadStart && tab + 1 <= trimmedEnd {
                            let ref = String(decoding: UnsafeBufferPointer(start: base + payloadStart, count: tab - payloadStart), as: UTF8.self)
                            let textStart = tab + 1
                            let text = String(decoding: UnsafeBufferPointer(start: base + textStart, count: trimmedEnd - textStart), as: UTF8.self)
                            if byRef[ref] == nil {
                                let parts = ref.split(separator: ".")
                                if parts.count == 3, let ch = Int(parts[1]), let vn = Int(parts[2]) {
                                    let book = String(parts[0])
                                    let seed = seedByRef[ref]
                                    let entry = VerseEntry(
                                        ref: ref,
                                        book: book,
                                        chapter: ch,
                                        verse: vn,
                                        bsb: text,
                                        kjv: seed?.kjv ?? text,
                                        entities: seed?.entities ?? [],
                                        strongs: seed?.strongs ?? []
                                    )
                                    list.append(entry)
                                    byRef[ref] = entry
                                    byChapter["\(book).\(ch)", default: []].append(entry)
                                }
                            }
                        }

                    case 0x43: // 'C' -> C\t<CHAPTER>
                        flushChapterLayout()
                        activeChapter = String(decoding: UnsafeBufferPointer(start: base + payloadStart, count: trimmedEnd - payloadStart), as: UTF8.self)

                    case 0x48: // 'H' -> H\t<HEADING>
                        if !activeChapter.isEmpty {
                            let heading = String(decoding: UnsafeBufferPointer(start: base + payloadStart, count: trimmedEnd - payloadStart), as: UTF8.self)
                            activeBlocks.append(.heading(id: "h:\(activeChapter):\(activeBlockIdx)", text: heading))
                            activeBlockIdx += 1
                        }

                    case 0x50, 0x51: // 'P' (prose) or 'Q' (poetry) -> P\tREF1,REF2,...
                        if !activeChapter.isEmpty {
                            let refsStr = String(decoding: UnsafeBufferPointer(start: base + payloadStart, count: trimmedEnd - payloadStart), as: UTF8.self)
                            let refs = refsStr.split(separator: ",").map(String.init)
                            if !refs.isEmpty {
                                activeBlocks.append(.para(id: "p:\(activeChapter):\(activeBlockIdx)", poetry: tag == 0x51, verses: refs))
                                activeBlockIdx += 1
                            }
                        }

                    default:
                        break
                    }
                }

                pos = lineEnd + 1
            }
        }
        flushChapterLayout()

        guard !list.isEmpty else { return }

        // Keep each chapter ordered by verse number so layoutForChapter is deterministic.
        for (chap, chapVerses) in byChapter {
            if chapVerses.count > 1 {
                byChapter[chap] = chapVerses.sorted { $0.verse < $1.verse }
            }
        }

        verses = list
        verseByRef = byRef
        versesByChapter = byChapter
        curatedLayouts = layouts
        generatedLayoutCache.removeAll()
        isBsbLoaded = true
    }

    nonisolated private static func gunzip(_ data: Data) -> Data? {
        guard data.count >= 18, data[0] == 0x1F, data[1] == 0x8B, data[2] == 0x08 else { return nil }
        let flags = data[3]
        var idx = 10
        if (flags & 0x04) != 0 { // FEXTRA
            guard idx + 2 <= data.count else { return nil }
            let xlen = Int(data[idx]) | (Int(data[idx + 1]) << 8)
            idx += 2 + xlen
        }
        if (flags & 0x08) != 0 { // FNAME
            while idx < data.count && data[idx] != 0 { idx += 1 }
            idx += 1
        }
        if (flags & 0x10) != 0 { // FCOMMENT
            while idx < data.count && data[idx] != 0 { idx += 1 }
            idx += 1
        }
        if (flags & 0x02) != 0 { // FHCRC
            idx += 2
        }
        guard idx < data.count - 8 else { return nil }

        let isize = UInt32(data[data.count - 4])
            | (UInt32(data[data.count - 3]) << 8)
            | (UInt32(data[data.count - 2]) << 16)
            | (UInt32(data[data.count - 1]) << 24)
        var dstCap = max(Int(isize) + 64, data.count * 4)
        let deflateCount = (data.count - 8) - idx

        for _ in 0..<2 {
            var dst = Data(count: dstCap)
            let written = data.withUnsafeBytes { srcRaw -> Int in
                guard let srcBase = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return 0 }
                return dst.withUnsafeMutableBytes { dstRaw -> Int in
                    guard let dstBase = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return 0 }
                    return compression_decode_buffer(dstBase, dstCap, srcBase + idx, deflateCount, nil, COMPRESSION_ZLIB)
                }
            }
            if written > 0 && written < dstCap {
                dst.count = written
                return dst
            }
            dstCap *= 2
        }
        return nil
    }

    private func loadSeedSynchronously() {
        guard let url = Self.resourceURL(name: "corpus-seed", ext: "json"),
              let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }

        if let lexArr = root["strongsLexicon"] as? [[String: Any]] {
            for item in lexArr {
                if let code = item["code"] as? String,
                   let lemma = item["lemma"] as? String,
                   let translit = item["translit"] as? String,
                   let gloss = item["gloss"] as? String {
                    let up = code.uppercased()
                    let rawDef = (item["definition"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let rawDeriv = (item["derivation"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let entry = StrongsEntry(
                        code: up,
                        lemma: lemma,
                        translit: translit,
                        gloss: gloss,
                        definition: rawDef?.isEmpty == false ? rawDef : nil,
                        derivation: rawDeriv?.isEmpty == false ? rawDeriv : nil
                    )
                    strongsLexicon.append(entry)
                    strongsByCode[up] = entry
                }
            }
        }

        if let wordsMap = root["strongsWords"] as? [String: [[String]]] {
            for (ref, pairs) in wordsMap {
                strongsWordsByRef[ref] = pairs.compactMap { pair in
                    pair.count >= 2 ? (pair[0], pair[1].uppercased()) : nil
                }
            }
        }

        if let layouts = root["chapterLayout"] as? [String: [[String: Any]]] {
            for (chap, rawBlocks) in layouts {
                curatedLayouts[chap] = Self.parseChapterBlocks(chap: chap, rawBlocks: rawBlocks)
            }
        }

        if let rawVerses = root["verses"] as? [[Any]] {
            var list: [VerseEntry] = []
            list.reserveCapacity(rawVerses.count)
            for row in rawVerses {
                guard row.count >= 2,
                      let ref = row[0] as? String,
                      let bsb = row[1] as? String
                else { continue }
                let entities = (row.count > 2 ? row[2] as? [String] : nil) ?? []
                let strongs = (row.count > 3 ? row[3] as? [String] : nil) ?? []
                let parts = ref.split(separator: ".")
                guard parts.count == 3,
                      let ch = Int(parts[1]),
                      let vn = Int(parts[2])
                else { continue }
                let entry = VerseEntry(
                    ref: ref,
                    book: String(parts[0]),
                    chapter: ch,
                    verse: vn,
                    bsb: bsb,
                    kjv: bsb,
                    entities: entities,
                    strongs: strongs
                )
                list.append(entry)
                verseByRef[ref] = entry
                versesByChapter["\(entry.book).\(ch)", default: []].append(entry)
            }
            verses = list
        }
    }

    private struct FullBundlePayload: Sendable {
        var verses: [VerseEntry] = []
        var verseByRef: [String: VerseEntry] = [:]
        var versesByChapter: [String: [VerseEntry]] = [:]
        var curatedLayouts: [String: [ChapterBlock]] = [:]
        var chapterHeadings: [String: [(Int, String)]] = [:]
        var lexicon: [StrongsEntry] = []
        var strongsByCode: [String: StrongsEntry] = [:]
        var strongsWords: [String: [(word: String, code: String)]] = [:]
    }

    nonisolated private static func resourceURL(name: String, ext: String) -> URL? {
        if let u = Bundle.main.url(forResource: name, withExtension: ext) { return u }
        if let u = Bundle.main.url(forResource: name, withExtension: ext, subdirectory: "Data") { return u }
        return nil
    }

    nonisolated private static func parseChapterBlocks(chap: String, rawBlocks: [[String: Any]]) -> [ChapterBlock] {
        var out: [ChapterBlock] = []
        for (idx, b) in rawBlocks.enumerated() {
            let kind = b["kind"] as? String ?? ""
            if kind == "heading", let text = b["text"] as? String {
                out.append(.heading(id: "h:\(chap):\(idx)", text: text))
            } else if kind == "para", let verses = b["verses"] as? [String] {
                let poetry = b["poetry"] as? Bool ?? false
                out.append(.para(id: "p:\(chap):\(idx)", poetry: poetry, verses: verses))
            }
        }
        return out
    }

    nonisolated private static func parseFullCorpusBundle() -> FullBundlePayload {
        var payload = FullBundlePayload()

        if let url = resourceURL(name: "corpus", ext: "json"),
           let data = try? Data(contentsOf: url),
           let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {

            if let layouts = root["chapterLayout"] as? [String: [[String: Any]]] {
                for (chap, rawBlocks) in layouts {
                    payload.curatedLayouts[chap] = parseChapterBlocks(chap: chap, rawBlocks: rawBlocks)
                }
            }

            if let headings = root["chapterHeadings"] as? [String: [[Any]]] {
                for (chap, list) in headings {
                    payload.chapterHeadings[chap] = list.compactMap { pair in
                        guard pair.count >= 2,
                              let v = pair[0] as? Int,
                              let title = pair[1] as? String
                        else { return nil }
                        return (v, title)
                    }
                }
            }

            if let rawVerses = root["verses"] as? [[Any]] {
                payload.verses.reserveCapacity(rawVerses.count)
                payload.verseByRef.reserveCapacity(rawVerses.count)
                for row in rawVerses {
                    guard row.count >= 3,
                          let ref = row[0] as? String,
                          let bsb = row[1] as? String,
                          let kjv = row[2] as? String
                    else { continue }
                    let entities = (row.count > 3 ? row[3] as? [String] : nil) ?? []
                    let strongs = (row.count > 4 ? row[4] as? [String] : nil) ?? []
                    let parts = ref.split(separator: ".")
                    guard parts.count == 3,
                          let ch = Int(parts[1]),
                          let vn = Int(parts[2])
                    else { continue }
                    let book = String(parts[0])
                    let entry = VerseEntry(
                        ref: ref,
                        book: book,
                        chapter: ch,
                        verse: vn,
                        bsb: bsb,
                        kjv: kjv,
                        entities: entities,
                        strongs: strongs
                    )
                    payload.verses.append(entry)
                    payload.verseByRef[ref] = entry
                    payload.versesByChapter["\(book).\(ch)", default: []].append(entry)
                }
            }
        }

        if let url = resourceURL(name: "strongs-align", ext: "json"),
           let data = try? Data(contentsOf: url),
           let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let lexRows = root["lexicon"] as? [[String]] {
                payload.lexicon.reserveCapacity(lexRows.count)
                for row in lexRows where row.count >= 4 {
                    let up = row[0].uppercased()
                    let rawDef = row.count > 4 ? row[4].trimmingCharacters(in: .whitespacesAndNewlines) : ""
                    let rawDeriv = row.count > 5 ? row[5].trimmingCharacters(in: .whitespacesAndNewlines) : ""
                    let entry = StrongsEntry(
                        code: up,
                        lemma: row[1],
                        translit: row[2],
                        gloss: row[3],
                        definition: rawDef.isEmpty ? nil : rawDef,
                        derivation: rawDeriv.isEmpty ? nil : rawDeriv
                    )
                    payload.lexicon.append(entry)
                    payload.strongsByCode[up] = entry
                }
            }
            if let alignMap = root["verses"] as? [String: [[String]]] {
                payload.strongsWords.reserveCapacity(alignMap.count)
                for (ref, pairs) in alignMap {
                    payload.strongsWords[ref] = pairs.compactMap { pair in
                        pair.count >= 2 ? (pair[0], pair[1].uppercased()) : nil
                    }
                }
            }
        }

        return payload
    }
}
