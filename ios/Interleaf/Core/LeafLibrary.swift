import Foundation

/// Models and network client for Interleaf's Open `.leaf` Library hosted compressed
/// (Brotli-11 / Gzip-9) on Cloudflare R2 at `https://interleaf.bible/library/*`.
///
/// iOS `URLSession` natively sends `Accept-Encoding: br, gzip` and transparently
/// decodes `Content-Encoding: br`, so every downloaded pack arrives as clean UTF-8 `.leaf`.

enum LeafLibraryCategory: String, CaseIterable, Identifiable, Codable, Sendable {
    case all = "all"
    case studyNotes = "study-notes"
    case commentaries = "commentaries"
    case churchFathers = "church-fathers"
    case creeds = "creeds"
    case xrefs = "xrefs"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "All"
        case .studyNotes: return "Study Notes"
        case .commentaries: return "Commentaries"
        case .churchFathers: return "Church Fathers"
        case .creeds: return "Creeds"
        case .xrefs: return "Cross-Refs"
        }
    }
}

struct LeafLibraryBookShard: Codable, Equatable, Sendable {
    let path: String
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int
    let sha256: String
}

struct LeafLibraryPack: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let category: String
    let title: String
    let shortTitle: String
    let author: String
    let by: String
    let description: String
    let license: String
    let licenseUrl: String?
    let upstreamUrl: String
    let kind: String
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int
    let path: String?
    let sha256: String?
    let books: [String: LeafLibraryBookShard]?

    static let fullPackCode = "ALL"

    var isSharded: Bool { kind == "sharded" }
    var hasFullFile: Bool { path != nil }

    var fullWorkLabel: String {
        guard isSharded, let count = books?.count, count > 0 else { return "Full work" }
        return "Full work (\(count) books)"
    }

    var compactLicense: String {
        let low = license.lowercased()
        if low.contains("by-sa") { return "CC BY-SA 4.0" }
        if low.contains("cc by 4.0") { return "CC BY 4.0 / PD" }
        if low.contains("public domain") { return "Public Domain" }
        return license
    }

    /// Canonical book ordering delegated to Rust `interleaf-core` (`BibleCanon.books`).
    var orderedBookCodes: [String] {
        guard let books else { return [] }
        let available = Set(books.keys)
        var ordered: [String] = []
        for meta in BibleCanon.books where available.contains(meta.code) {
            ordered.append(meta.code)
        }
        let remainder = available.subtracting(ordered).sorted()
        ordered.append(contentsOf: remainder)
        return ordered
    }

    func defaultBookCode(preferring preferredBook: String?) -> String? {
        if isSharded && path != nil {
            return Self.fullPackCode
        }
        guard let books else { return nil }
        if let preferred = preferredBook, books[preferred] != nil {
            return preferred
        }
        for fallback in ["ROM", "MAT", "JHN", "GEN", "PSA", "PHM"] where books[fallback] != nil {
            return fallback
        }
        return orderedBookCodes.first
    }

    func resolveSelection(bookCode: String?) -> LeafLibrarySelection? {
        let wantsFull = !isSharded || (path != nil && (bookCode == nil || bookCode == Self.fullPackCode))
        if wantsFull, let path {
            let safeName = id.replacingOccurrences(of: "_", with: "-") + ".leaf"
            return LeafLibrarySelection(
                path: path,
                filename: safeName,
                label: shortTitle,
                notes: notes,
                xrefs: xrefs,
                chains: chains,
                rawBytes: rawBytes,
                brBytes: brBytes,
                isFull: true
            )
        }
        let chosen: String?
        if let bookCode, books?[bookCode] != nil {
            chosen = bookCode
        } else {
            chosen = ["ROM", "MAT", "JHN", "GEN", "PSA", "PHM"].first(where: { books?[$0] != nil }) ?? orderedBookCodes.first
        }
        guard let chosen,
              let shard = books?[chosen] else { return nil }
        let bookName = BibleCanon.bookByCode[chosen]?.name ?? chosen
        return LeafLibrarySelection(
            path: shard.path,
            filename: "\(id)-\(chosen.lowercased()).leaf",
            label: "\(shortTitle) — \(bookName)",
            notes: shard.notes,
            xrefs: shard.xrefs,
            chains: shard.chains,
            rawBytes: shard.rawBytes,
            brBytes: shard.brBytes,
            isFull: false
        )
    }
}

struct LeafLibrarySelection: Equatable, Sendable {
    let path: String
    let filename: String
    let label: String
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rawBytes: Int
    let brBytes: Int
    let isFull: Bool

    var summaryLine: String {
        var parts: [String] = []
        if notes > 0 {
            parts.append("\(notes.formatted()) \(notes == 1 ? "note" : "notes")")
        }
        if xrefs > 0 && chains == 0 {
            parts.append("\(xrefs.formatted()) \(xrefs == 1 ? "xref" : "xrefs")")
        }
        if chains > 0 {
            parts.append("\(chains.formatted()) \(chains == 1 ? "chain" : "chains")")
        }
        parts.append("\(LeafLibraryFormat.bytes(brBytes)) br")
        return parts.joined(separator: " · ")
    }
}

struct LeafLibraryTotals: Codable, Equatable, Sendable {
    let packs: Int
    let files: Int
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int
}

struct LeafLibraryCatalog: Codable, Equatable, Sendable {
    let version: Int
    let bucket: String
    let updatedAt: String
    let totals: LeafLibraryTotals
    let packs: [LeafLibraryPack]
}

enum LeafLibraryFormat {
    static func bytes(_ count: Int) -> String {
        if count < 1024 { return "\(count) B" }
        if count < 1024 * 1024 {
            let kb = Double(count) / 1024.0
            return kb >= 100 ? "\(Int(kb.rounded())) KB" : String(format: "%.1f KB", kb)
        }
        return String(format: "%.2f MB", Double(count) / (1024.0 * 1024.0))
    }
}

enum LeafLibraryClientError: LocalizedError {
    case invalidURL
    case httpStatus(Int)
    case emptyPayload

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid library URL."
        case .httpStatus(let code):
            return "Open .leaf library returned HTTP \(code)."
        case .emptyPayload:
            return "Downloaded .leaf file was empty."
        }
    }
}

@MainActor
final class LeafLibraryClient {
    static let shared = LeafLibraryClient()
    static let baseOrigin = "https://interleaf.bible"

    private var cachedCatalog: LeafLibraryCatalog?

    func loadCatalog(forceRefresh: Bool = false) async throws -> LeafLibraryCatalog {
        if !forceRefresh, let cachedCatalog {
            return cachedCatalog
        }
        guard let url = URL(string: "\(Self.baseOrigin)/library/catalog.json") else {
            throw LeafLibraryClientError.invalidURL
        }
        var req = URLRequest(url: url, cachePolicy: forceRefresh ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy, timeoutInterval: 20)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw LeafLibraryClientError.httpStatus(http.statusCode)
        }
        let decoded = try JSONDecoder().decode(LeafLibraryCatalog.self, from: data)
        cachedCatalog = decoded
        return decoded
    }

    func downloadLeaf(relPath: String) async throws -> String {
        let cleaned = relPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(Self.baseOrigin)/library/\(cleaned)") else {
            throw LeafLibraryClientError.invalidURL
        }
        var req = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 30)
        req.setValue("text/plain", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw LeafLibraryClientError.httpStatus(http.statusCode)
        }
        guard let text = String(data: data, encoding: .utf8),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw LeafLibraryClientError.emptyPayload
        }
        return text
    }
}
