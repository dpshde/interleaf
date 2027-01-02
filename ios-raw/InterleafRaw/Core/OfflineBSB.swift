import Foundation
import zlib

struct BsbVerse: Sendable, Hashable, Identifiable {
    var id: String { ref }
    let ref: String
    let book: String
    let chapter: Int
    let num: Int
    let text: String
}

enum BsbBlock: Sendable, Hashable, Identifiable {
    case heading(id: String, text: String)
    case para(id: String, poetry: Bool, verseRefs: [String])

    var id: String {
        switch self {
        case .heading(let id, _): return id
        case .para(let id, _, _): return id
        }
    }
}

struct BsbChapter: Sendable, Hashable {
    let ref: String
    let book: String
    let num: Int
    let blocks: [BsbBlock]
    let verseRefs: [String]
}

/// 100% offline 66-book Berean Standard Bible (BSB, CC0) decompressed from bundled `bsb.dat.gz`.
final class OfflineBSB: @unchecked Sendable {
    static let shared = OfflineBSB()

    private(set) var versesByRef: [String: BsbVerse] = [:]
    private(set) var chaptersByRef: [String: BsbChapter] = [:]
    private(set) var isLoaded = false

    private init() {
        loadBundled()
    }

    init(rawData: Data) {
        parse(rawData)
    }

    private func loadBundled() {
        guard let url = Bundle.main.url(forResource: "bsb.dat", withExtension: "gz")
                ?? Bundle.main.url(forResource: "bsb", withExtension: "dat.gz"),
              let gz = try? Data(contentsOf: url),
              let raw = Self.gunzip(gz)
        else { return }
        parse(raw)
    }

    static func gunzip(_ data: Data) -> Data? {
        guard !data.isEmpty else { return nil }
        var stream = z_stream()
        var status = inflateInit2_(&stream, 16 + MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        defer { inflateEnd(&stream) }

        var output = Data(capacity: max(data.count * 4, 65_536))
        let chunkSize = 65_536
        var chunk = [UInt8](repeating: 0, count: chunkSize)

        let ok: Bool = data.withUnsafeBytes { srcBuf in
            guard let base = srcBuf.bindMemory(to: Bytef.self).baseAddress else { return false }
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(data.count)

            while true {
                let wrote: Int = chunk.withUnsafeMutableBytes { dstBuf in
                    guard let dst = dstBuf.bindMemory(to: Bytef.self).baseAddress else { return -1 }
                    stream.next_out = dst
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if wrote < 0 { return false }
                if wrote > 0 { output.append(contentsOf: chunk[0..<wrote]) }
                if status == Z_STREAM_END { return true }
                if status != Z_OK { return false }
            }
        }
        return ok ? output : nil
    }

    private func parse(_ raw: Data) {
        guard let text = String(data: raw, encoding: .utf8) else { return }

        var vMap: [String: BsbVerse] = [:]
        vMap.reserveCapacity(31_200)
        var vOrder: [BsbVerse] = []
        vOrder.reserveCapacity(31_200)

        var cMap: [String: BsbChapter] = [:]
        cMap.reserveCapacity(1_200)

        // Pass 1: V\t<REF>\t<TEXT>
        text.enumerateLines { line, _ in
            guard line.hasPrefix("V\t") else { return }
            let rest = line.dropFirst(2)
            guard let tab = rest.firstIndex(of: "\t") else { return }
            let vref = String(rest[..<tab])
            let vtxt = String(rest[rest.index(after: tab)...])
            let parts = vref.split(separator: ".")
            guard parts.count == 3, let ch = Int(parts[1]), let vn = Int(parts[2]) else { return }
            let entry = BsbVerse(ref: vref, book: String(parts[0]), chapter: ch, num: vn, text: vtxt)
            vMap[vref] = entry
            vOrder.append(entry)
        }

        // Pass 2: C / H / P / Q layout blocks
        var curRef: String?
        var curBook = ""
        var curNum = 0
        var curBlocks: [BsbBlock] = []
        var curVerses: [String] = []
        var curSeen: Set<String> = []
        var blockSeq = 0

        func flushChapter() {
            guard let ref = curRef else { return }
            cMap[ref] = BsbChapter(ref: ref, book: curBook, num: curNum, blocks: curBlocks, verseRefs: curVerses)
            curRef = nil
            curBlocks = []
            curVerses = []
            curSeen = []
            blockSeq = 0
        }

        text.enumerateLines { line, _ in
            guard line.count >= 3 else { return }
            let idx1 = line.index(after: line.startIndex)
            guard line[idx1] == "\t" else { return }
            let tag = line[line.startIndex]
            let rest = String(line[line.index(after: idx1)...])

            switch tag {
            case "C":
                flushChapter()
                let parts = rest.split(separator: ".")
                if parts.count == 2, let cn = Int(parts[1]) {
                    curRef = rest
                    curBook = String(parts[0])
                    curNum = cn
                }
            case "H":
                guard let cref = curRef else { return }
                curBlocks.append(.heading(id: "h:\(cref):\(blockSeq)", text: rest))
                blockSeq += 1
            case "P", "Q":
                guard let cref = curRef else { return }
                let refs = rest.split(separator: ",").map(String.init).filter { vMap[$0] != nil }
                guard !refs.isEmpty else { return }
                curBlocks.append(.para(id: "p:\(cref):\(blockSeq)", poetry: tag == "Q", verseRefs: refs))
                blockSeq += 1
                for r in refs where curSeen.insert(r).inserted {
                    curVerses.append(r)
                }
            default:
                break
            }
        }
        flushChapter()

        // Pass 3: synthesize default paragraph chapters for any remaining chapters
        var i = 0
        while i < vOrder.count {
            let book = vOrder[i].book
            let ch = vOrder[i].chapter
            let chKey = "\(book).\(ch)"
            var j = i + 1
            while j < vOrder.count && vOrder[j].book == book && vOrder[j].chapter == ch { j += 1 }
            if cMap[chKey] == nil {
                let refs = vOrder[i..<j].map(\.ref)
                cMap[chKey] = BsbChapter(
                    ref: chKey,
                    book: book,
                    num: ch,
                    blocks: [.para(id: "p:\(chKey):0", poetry: false, verseRefs: refs)],
                    verseRefs: refs
                )
            }
            i = j
        }

        self.versesByRef = vMap
        self.chaptersByRef = cMap
        self.isLoaded = !vMap.isEmpty
    }

    func chapter(_ ref: String) -> BsbChapter? {
        chaptersByRef[ref]
    }

    func verse(_ ref: String) -> BsbVerse? {
        versesByRef[ref]
    }

    func chapterKey(for rawRef: String) -> String? {
        guard let parsed = RawFFI.parseRef(rawRef) else { return nil }
        let ch = parsed.chapter ?? 1
        let key = "\(parsed.book).\(ch)"
        return chaptersByRef[key] != nil ? key : nil
    }

    func stepChapter(from current: String, delta: Int) -> String {
        let books = RawFFI.booksCatalog()
        guard !books.isEmpty else { return current }
        let parts = current.split(separator: ".")
        guard parts.count == 2,
              let curCh = Int(parts[1]),
              let curIdx = books.firstIndex(where: { $0.code == String(parts[0]) })
        else { return current }

        var bookIdx = curIdx
        var ch = curCh + delta
        while ch < 1 {
            if bookIdx == 0 { return "\(books[0].code).1" }
            bookIdx -= 1
            ch += books[bookIdx].chapters
        }
        while ch > books[bookIdx].chapters {
            if bookIdx >= books.count - 1 {
                let last = books[books.count - 1]
                return "\(last.code).\(last.chapters)"
            }
            ch -= books[bookIdx].chapters
            bookIdx += 1
        }
        return "\(books[bookIdx].code).\(ch)"
    }
}
