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

    var cachedCatalogSnapshot: LeafLibraryCatalog? {
        cachedCatalog
    }
}

// MARK: - Auto-Grouped Spaces Model (Zero Manual Folders, Scales to 100+ Spaces)

enum SpaceCategoryId: String, CaseIterable, Identifiable, Hashable, Sendable {
    case local = "local"
    case studyNotes = "study-notes"
    case commentaries = "commentaries"
    case churchFathers = "church-fathers"
    case creeds = "creeds"
    case xrefs = "xrefs"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .local: return "Local & Imported"
        case .studyNotes: return "Study Notes"
        case .commentaries: return "Commentaries"
        case .churchFathers: return "Church Fathers"
        case .creeds: return "Creeds"
        case .xrefs: return "Cross-Refs"
        }
    }
}

struct LoadedSpaceEntry: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let scopeLabel: String?
    let bookCode: String?
    let isFull: Bool
    let enabled: Bool
    let sourceBytes: Int
}

struct LoadedSpaceWork: Identifiable, Equatable, Sendable {
    let key: String
    let title: String
    let category: SpaceCategoryId
    let packId: String?
    let hasActive: Bool
    let entries: [LoadedSpaceEntry]

    var id: String { key }
}

struct LoadedSpaceGroup: Identifiable, Equatable, Sendable {
    let id: SpaceCategoryId
    let label: String
    let totalWorks: Int
    let hiddenCount: Int
    let works: [LoadedSpaceWork]
}

enum SpaceGrouping {
    static let previewLimit = 4

    /// Organizes loaded `.leaf` spaces into auto-grouped categories with work-level shard
    /// collapsing and bounded disclosure so Spaces scale cleanly from 0 to 100+ files.
    static func group(
        layers: [OverlayLayer],
        catalog: LeafLibraryCatalog?,
        query: String = "",
        expandedGroups: Set<SpaceCategoryId> = []
    ) -> [LoadedSpaceGroup] {
        guard !layers.isEmpty else { return [] }
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        var bookIndexByCode: [String: Int] = [:]
        for (idx, meta) in BibleCanon.books.enumerated() {
            bookIndexByCode[meta.code.uppercased()] = idx
        }

        let packMatchers: [(pack: LeafLibraryPack, normId: String)] = (catalog?.packs ?? []).map { pack in
            (pack, pack.id.replacingOccurrences(of: "_", with: "-").lowercased())
        }

        func stripLeaf(_ name: String) -> String {
            name.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
        }

        func formatTitle(_ filename: String) -> String {
            let stem = stripLeaf(filename)
            let words = stem
                .split(whereSeparator: { $0 == "-" || $0 == "_" || $0.isWhitespace })
                .map { part -> String in
                    let s = String(part)
                    if s.count <= 4 && s == s.uppercased() && s.rangeOfCharacter(from: .letters) != nil {
                        return s
                    }
                    return s.prefix(1).uppercased() + s.dropFirst()
                }
            let joined = words.joined(separator: " ")
            return joined.isEmpty ? filename : joined
        }

        func matchPack(_ stem: String) -> (pack: LeafLibraryPack, bookCode: String?, isFull: Bool)? {
            for pm in packMatchers {
                if stem == pm.normId {
                    return (pm.pack, nil, true)
                }
                let prefix = pm.normId + "-"
                if stem.hasPrefix(prefix) {
                    let tail = String(stem.dropFirst(prefix.count)).uppercased()
                    if pm.pack.books?[tail] != nil || BibleCanon.bookByCode[tail] != nil {
                        return (pm.pack, tail, false)
                    }
                }
            }
            return nil
        }

        // Count offline `<stem>-<bookCode>` shards so 2+ shards of the same work group cleanly
        // without splitting single local filenames that happen to end with a book code.
        var unmatchedShardParts: [String: (base: String, bookCode: String)] = [:]
        var unmatchedBaseCounts: [String: Int] = [:]

        for layer in layers {
            let stem = stripLeaf(layer.name).lowercased()
            if matchPack(stem) != nil { continue }
            if let dash = stem.lastIndex(of: "-"), dash > stem.startIndex, dash < stem.index(before: stem.endIndex) {
                let base = String(stem[..<dash])
                let tail = String(stem[stem.index(after: dash)...]).uppercased()
                if BibleCanon.bookByCode[tail] != nil {
                    unmatchedShardParts[layer.id] = (base, tail)
                    unmatchedBaseCounts[base, default: 0] += 1
                }
            }
        }

        struct MutableWork {
            let key: String
            let title: String
            let category: SpaceCategoryId
            let packId: String?
            var hasActive: Bool
            var entries: [LoadedSpaceEntry]
        }

        var worksByKey: [String: MutableWork] = [:]
        var workOrder: [String] = []

        for layer in layers {
            let stem = stripLeaf(layer.name).lowercased()
            let category: SpaceCategoryId
            let workKey: String
            let workTitle: String
            let packId: String?
            let scopeLabel: String?
            let bookCode: String?
            let isFull: Bool
            let searchBlob: String

            if let hit = matchPack(stem) {
                category = SpaceCategoryId(rawValue: hit.pack.category) ?? .local
                workKey = "pack:\(hit.pack.id)"
                workTitle = hit.pack.shortTitle
                packId = hit.pack.id
                bookCode = hit.bookCode
                isFull = hit.isFull
                if hit.isFull {
                    scopeLabel = hit.pack.isSharded ? "Full work" : nil
                } else if let bc = hit.bookCode {
                    scopeLabel = BibleCanon.bookByCode[bc]?.name ?? bc
                } else {
                    scopeLabel = nil
                }
                searchBlob = "\(hit.pack.shortTitle) \(hit.pack.title) \(hit.pack.author) \(scopeLabel ?? "") \(layer.name) \(category.label)".lowercased()
            } else if let part = unmatchedShardParts[layer.id], (unmatchedBaseCounts[part.base] ?? 0) >= 2 {
                category = .local
                workKey = "stem:\(part.base)"
                workTitle = formatTitle(part.base)
                packId = nil
                bookCode = part.bookCode
                isFull = false
                scopeLabel = BibleCanon.bookByCode[part.bookCode]?.name ?? part.bookCode
                searchBlob = "\(workTitle) \(scopeLabel ?? "") \(layer.name) local imported".lowercased()
            } else {
                category = .local
                workKey = "layer:\(layer.id)"
                workTitle = formatTitle(layer.name)
                packId = nil
                bookCode = nil
                isFull = true
                scopeLabel = nil
                searchBlob = "\(workTitle) \(layer.name) local imported".lowercased()
            }

            if !q.isEmpty && !searchBlob.contains(q) { continue }

            let entry = LoadedSpaceEntry(
                id: layer.id,
                name: layer.name,
                scopeLabel: scopeLabel,
                bookCode: bookCode,
                isFull: isFull,
                enabled: layer.enabled,
                sourceBytes: layer.source.utf8.count
            )

            if var existing = worksByKey[workKey] {
                existing.entries.append(entry)
                if entry.enabled { existing.hasActive = true }
                worksByKey[workKey] = existing
            } else {
                worksByKey[workKey] = MutableWork(
                    key: workKey,
                    title: workTitle,
                    category: category,
                    packId: packId,
                    hasActive: entry.enabled,
                    entries: [entry]
                )
                workOrder.append(workKey)
            }
        }

        var groups: [LoadedSpaceGroup] = []
        for cat in SpaceCategoryId.allCases {
            var catWorks: [LoadedSpaceWork] = []
            for key in workOrder {
                guard let mw = worksByKey[key], mw.category == cat else { continue }
                var sortedEntries = mw.entries
                if sortedEntries.count > 1 {
                    sortedEntries.sort { a, b in
                        if a.isFull != b.isFull { return a.isFull }
                        let ai = a.bookCode.flatMap { bookIndexByCode[$0] } ?? 999
                        let bi = b.bookCode.flatMap { bookIndexByCode[$0] } ?? 999
                        if ai != bi { return ai < bi }
                        return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
                    }
                }
                catWorks.append(LoadedSpaceWork(
                    key: mw.key,
                    title: mw.title,
                    category: mw.category,
                    packId: mw.packId,
                    hasActive: mw.hasActive,
                    entries: sortedEntries
                ))
            }
            guard !catWorks.isEmpty else { continue }

            var visibleWorks = catWorks
            var hiddenCount = 0
            if q.isEmpty && !expandedGroups.contains(cat) && catWorks.count > previewLimit {
                var sliced = Array(catWorks.prefix(previewLimit))
                if !sliced.contains(where: \.hasActive),
                   let activeWork = catWorks.first(where: \.hasActive) {
                    sliced[previewLimit - 1] = activeWork
                }
                visibleWorks = sliced
                hiddenCount = catWorks.count - sliced.count
            }

            groups.append(LoadedSpaceGroup(
                id: cat,
                label: cat.label,
                totalWorks: catWorks.count,
                hiddenCount: hiddenCount,
                works: visibleWorks
            ))
        }

        return groups
    }

    static let quickPickerLimit = 3

    /// Returns at most `limit` most-recently-used external spaces for the minimal
    /// Liquid Glass quick picker, always guaranteeing an active external space is shown.
    static func quickPickerSpaces(from layers: [OverlayLayer], limit: Int = quickPickerLimit) -> [OverlayLayer] {
        guard layers.count > limit else { return layers }
        let sliced = Array(layers.prefix(limit))
        if !sliced.contains(where: \.enabled),
           let active = layers.first(where: \.enabled) {
            return [active] + Array(sliced.prefix(max(0, limit - 1)))
        }
        return sliced
    }

    /// Concise human-readable label for a space inside the minimal quick picker.
    static func quickSpaceLabel(filename: String, catalog: LeafLibraryCatalog?) -> String {
        let stem = filename
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .lowercased()
        if let catalog {
            for pack in catalog.packs {
                let normId = pack.id.replacingOccurrences(of: "_", with: "-").lowercased()
                if stem == normId { return pack.shortTitle }
                let prefix = normId + "-"
                if stem.hasPrefix(prefix) {
                    let tail = String(stem.dropFirst(prefix.count)).uppercased()
                    if pack.books?[tail] != nil || BibleCanon.bookByCode[tail] != nil {
                        let bookName = BibleCanon.bookByCode[tail]?.name ?? tail
                        return "\(pack.shortTitle) · \(bookName)"
                    }
                }
            }
        }
        let cleaned = filename
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
        let words = cleaned
            .split(whereSeparator: { $0 == "-" || $0 == "_" || $0.isWhitespace })
            .map { part -> String in
                let s = String(part)
                if s.count <= 4 && s == s.uppercased() && s.rangeOfCharacter(from: .letters) != nil {
                    return s
                }
                return s.prefix(1).uppercased() + s.dropFirst()
            }
        let joined = words.joined(separator: " ")
        return joined.isEmpty ? filename : joined
    }
}
