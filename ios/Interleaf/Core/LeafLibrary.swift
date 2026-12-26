import Foundation

/// Models and network client for Interleaf's Open `.leaf` Library hosted compressed
/// (Brotli-11 / Gzip-9) on Cloudflare R2 at `https://interleaf.bible/library/*`.
///
/// iOS `URLSession` natively sends `Accept-Encoding: br, gzip` and transparently
/// decodes `Content-Encoding: br`, so every downloaded pack arrives as clean UTF-8 `.leaf`.

enum LeafLibraryCategory: String, CaseIterable, Identifiable, Codable, Sendable {
    case all = "all"
    case lenses = "lenses"
    case studyNotes = "study-notes"
    case commentaries = "commentaries"
    case churchFathers = "church-fathers"
    case creeds = "creeds"
    case xrefs = "xrefs"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "All"
        case .lenses: return "Study Lenses"
        case .studyNotes: return "Study Notes"
        case .commentaries: return "Commentaries"
        case .churchFathers: return "Church Fathers"
        case .creeds: return "Creeds"
        case .xrefs: return "Cross-Refs"
        }
    }
}

enum LeafLibraryQuality: String, Codable, Equatable, Sendable {
    case clean = "clean"
    case minorArtifacts = "minor-artifacts"
    case rawOcr = "raw-ocr"

    var label: String {
        switch self {
        case .clean: return "Clean"
        case .minorArtifacts: return "Minor artifacts"
        case .rawOcr: return "OCR / Raw"
        }
    }

    var defaultNote: String {
        switch self {
        case .clean: return "Clean structured digital source — no known OCR or scraping artifacts."
        case .minorArtifacts: return "Readable legacy or extracted text — occasional formatting or punctuation artifacts."
        case .rawOcr: return "Unproofed OCR or raw scrape — expect typos or rough verse boundaries."
        }
    }

    var symbolName: String {
        switch self {
        case .clean: return "checkmark.seal"
        case .minorArtifacts: return "exclamationmark.triangle"
        case .rawOcr: return "doc.text.viewfinder"
        }
    }
}

struct LeafLibraryBookShard: Codable, Equatable, Sendable {
    let path: String
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rules: Int?
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int
    let sha256: String

    init(
        path: String,
        notes: Int,
        xrefs: Int,
        chains: Int,
        rules: Int? = nil,
        rawBytes: Int,
        brBytes: Int,
        gzBytes: Int,
        sha256: String
    ) {
        self.path = path
        self.notes = notes
        self.xrefs = xrefs
        self.chains = chains
        self.rules = rules
        self.rawBytes = rawBytes
        self.brBytes = brBytes
        self.gzBytes = gzBytes
        self.sha256 = sha256
    }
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
    let quality: LeafLibraryQuality?
    let qualityNote: String?
    let upstreamUrl: String
    let kind: String
    let notes: Int
    let xrefs: Int
    let chains: Int
    let rules: Int?
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int
    let path: String?
    let sha256: String?
    let books: [String: LeafLibraryBookShard]?

    init(
        id: String,
        category: String,
        title: String,
        shortTitle: String,
        author: String,
        by: String,
        description: String,
        license: String,
        licenseUrl: String?,
        quality: LeafLibraryQuality? = nil,
        qualityNote: String? = nil,
        upstreamUrl: String,
        kind: String,
        notes: Int,
        xrefs: Int,
        chains: Int,
        rules: Int? = nil,
        rawBytes: Int,
        brBytes: Int,
        gzBytes: Int,
        path: String?,
        sha256: String?,
        books: [String: LeafLibraryBookShard]?
    ) {
        self.id = id
        self.category = category
        self.title = title
        self.shortTitle = shortTitle
        self.author = author
        self.by = by
        self.description = description
        self.license = license
        self.licenseUrl = licenseUrl
        self.quality = quality
        self.qualityNote = qualityNote
        self.upstreamUrl = upstreamUrl
        self.kind = kind
        self.notes = notes
        self.xrefs = xrefs
        self.chains = chains
        self.rules = rules
        self.rawBytes = rawBytes
        self.brBytes = brBytes
        self.gzBytes = gzBytes
        self.path = path
        self.sha256 = sha256
        self.books = books
    }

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
                rules: rules ?? 0,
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
            rules: shard.rules ?? 0,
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
    let rules: Int
    let rawBytes: Int
    let brBytes: Int
    let isFull: Bool

    var summaryLine: String {
        var parts: [String] = []
        if rules > 0 {
            parts.append("\(rules.formatted()) \(rules == 1 ? "rule" : "rules")")
        }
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
    let rules: Int?
    let rawBytes: Int
    let brBytes: Int
    let gzBytes: Int

    init(
        packs: Int,
        files: Int,
        notes: Int,
        xrefs: Int,
        chains: Int,
        rules: Int? = nil,
        rawBytes: Int,
        brBytes: Int,
        gzBytes: Int
    ) {
        self.packs = packs
        self.files = files
        self.notes = notes
        self.xrefs = xrefs
        self.chains = chains
        self.rules = rules
        self.rawBytes = rawBytes
        self.brBytes = brBytes
        self.gzBytes = gzBytes
    }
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
    static let githubRepoURL = URL(string: "https://github.com/dpshde/interleaf-library")!
    static let githubRequestsURL = URL(string: "https://github.com/dpshde/interleaf-library/issues?q=is%3Aissue+is%3Aopen+label%3Arequest+sort%3Areactions-%2B1-desc")!
    static let githubSubmitURL = URL(string: "https://github.com/dpshde/interleaf-library/issues/new/choose")!

    private var cachedCatalog: LeafLibraryCatalog?

    nonisolated static func normalizeStarredPackIds(_ ids: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in ids {
            let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if clean.isEmpty || seen.contains(clean) { continue }
            seen.insert(clean)
            out.append(clean)
        }
        return out
    }

    nonisolated static func sortPacks(_ packs: [LeafLibraryPack], starredIds: [String]) -> [LeafLibraryPack] {
        guard !starredIds.isEmpty, packs.count > 1 else { return packs }
        let starredSet = Set(normalizeStarredPackIds(starredIds))
        var pinned: [LeafLibraryPack] = []
        var rest: [LeafLibraryPack] = []
        pinned.reserveCapacity(starredSet.count)
        rest.reserveCapacity(packs.count)
        for pack in packs {
            if starredSet.contains(pack.id.lowercased()) {
                pinned.append(pack)
            } else {
                rest.append(pack)
            }
        }
        return pinned + rest
    }

    nonisolated static func mergeBuiltInLenses(_ catalog: LeafLibraryCatalog?) -> LeafLibraryCatalog {
        let existingIds = Set((catalog?.packs ?? []).map { $0.id.lowercased() })
        let extra = CuratedLenses.packs.filter { !existingIds.contains($0.id.lowercased()) }
        let extraRules = extra.reduce(0) { $0 + ($1.rules ?? 0) }
        let extraRaw = extra.reduce(0) { $0 + $1.rawBytes }
        let extraBr = extra.reduce(0) { $0 + $1.brBytes }
        let extraGz = extra.reduce(0) { $0 + $1.gzBytes }
        guard let catalog else {
            return LeafLibraryCatalog(
                version: 1,
                bucket: "interleaf-library",
                updatedAt: "",
                totals: LeafLibraryTotals(
                    packs: extra.count,
                    files: extra.count,
                    notes: 0,
                    xrefs: 0,
                    chains: 0,
                    rules: extraRules,
                    rawBytes: extraRaw,
                    brBytes: extraBr,
                    gzBytes: extraGz
                ),
                packs: extra
            )
        }
        guard !extra.isEmpty else { return catalog }
        return LeafLibraryCatalog(
            version: catalog.version,
            bucket: catalog.bucket,
            updatedAt: catalog.updatedAt,
            totals: LeafLibraryTotals(
                packs: catalog.totals.packs + extra.count,
                files: catalog.totals.files + extra.count,
                notes: catalog.totals.notes,
                xrefs: catalog.totals.xrefs,
                chains: catalog.totals.chains,
                rules: (catalog.totals.rules ?? 0) + extraRules,
                rawBytes: catalog.totals.rawBytes + extraRaw,
                brBytes: catalog.totals.brBytes + extraBr,
                gzBytes: catalog.totals.gzBytes + extraGz
            ),
            packs: extra + catalog.packs
        )
    }

    func loadCatalog(forceRefresh: Bool = false) async throws -> LeafLibraryCatalog {
        if !forceRefresh, let cachedCatalog {
            return cachedCatalog
        }
        guard let url = URL(string: "\(Self.baseOrigin)/library/catalog.json") else {
            return Self.mergeBuiltInLenses(nil)
        }
        do {
            var req = URLRequest(url: url, cachePolicy: forceRefresh ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy, timeoutInterval: 20)
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            let (data, response) = try await URLSession.shared.data(for: req)
            if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                throw LeafLibraryClientError.httpStatus(http.statusCode)
            }
            let decoded = try JSONDecoder().decode(LeafLibraryCatalog.self, from: data)
            let merged = Self.mergeBuiltInLenses(decoded)
            cachedCatalog = merged
            return merged
        } catch {
            let offline = Self.mergeBuiltInLenses(nil)
            cachedCatalog = offline
            return offline
        }
    }

    func downloadLeaf(relPath: String) async throws -> String {
        let cleaned = relPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let builtIn = CuratedLenses.sourcesByPath[cleaned] {
            return builtIn
        }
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

    struct IncomingLibraryRequest: Equatable, Sendable {
        let packId: String
        let bookCode: String?
        let ref: String?
        let overlay: Bool
    }

    /// Parses shareable Open `.leaf` Library deep-links:
    /// - `https://interleaf.bible/?library=john-calvin&ref=ROM.8`
    /// - `https://interleaf.bible/?library=tsk&book=ROM&mode=overlay`
    /// - `interleaf://library?id=catena&ref=MRK.1`
    nonisolated static func extractIncomingLibraryRequest(from url: URL) -> IncomingLibraryRequest? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let items = comps.queryItems ?? []
        let queryVal: (String) -> String? = { name in
            items.first(where: { $0.name.lowercased() == name })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let isCustomScheme = url.scheme?.lowercased() == "interleaf" && url.host?.lowercased() == "library"
        let rawPack = (queryVal("library") ?? (isCustomScheme ? queryVal("id") : nil) ?? "").lowercased()
        guard !rawPack.isEmpty,
              rawPack.range(of: #"^[a-z0-9][a-z0-9._-]{0,63}$"#, options: .regularExpression) != nil else {
            return nil
        }

        let ref = queryVal("ref").flatMap { $0.isEmpty ? nil : $0 }
        let rawBook = queryVal("book").flatMap { $0.isEmpty ? nil : $0 }
        let bookCode: String? = {
            if let rawBook {
                let upper = rawBook.uppercased()
                if upper == LeafLibraryPack.fullPackCode {
                    return LeafLibraryPack.fullPackCode
                }
                return InterleafFFI.parseRef(rawBook)?.book ?? upper
            }
            if let ref {
                return InterleafFFI.parseRef(ref)?.book
            }
            return nil
        }()

        let mode = (queryVal("mode") ?? "").lowercased()
        let overlayFlag = (queryVal("overlay") ?? "").lowercased()
        let overlay = mode == "overlay" || overlayFlag == "1" || overlayFlag == "true"

        return IncomingLibraryRequest(packId: rawPack, bookCode: bookCode, ref: ref, overlay: overlay)
    }

    nonisolated static func findPack(id rawId: String, in catalog: LeafLibraryCatalog) -> LeafLibraryPack? {
        let lower = rawId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let norm = lower.replacingOccurrences(of: "_", with: "-")
        guard !norm.isEmpty else { return nil }
        return catalog.packs.first(where: { $0.id.lowercased() == lower })
            ?? catalog.packs.first(where: { $0.id.lowercased().replacingOccurrences(of: "_", with: "-") == norm })
    }
}

// MARK: - Auto-Grouped Spaces Model (Zero Manual Folders, Scales to 100+ Spaces)

enum SpaceCategoryId: String, CaseIterable, Identifiable, Hashable, Sendable {
    case custom = "custom"
    case following = "following"
    case lenses = "lenses"
    case local = "local"
    case studyNotes = "study-notes"
    case commentaries = "commentaries"
    case churchFathers = "church-fathers"
    case creeds = "creeds"
    case xrefs = "xrefs"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .custom: return "My Spaces"
        case .following: return "Following"
        case .lenses: return "Study Lenses"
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
    let editable: Bool
    let feedUrl: String?
    let feedSyncedAt: Int?
    let sourceBytes: Int
}

struct LoadedSpaceWork: Identifiable, Equatable, Sendable {
    let key: String
    let title: String
    let category: SpaceCategoryId
    let packId: String?
    let hasActive: Bool
    let editable: Bool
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
    private static let reservedSpaceFilenames: Set<String> = ["study.leaf", "primary.leaf"]

    /// Fast O(1) scan of the first 8 header lines for `title "..."`.
    static func extractSpaceTitle(from source: String) -> String? {
        guard !source.isEmpty else { return nil }
        var lineCount = 0
        for rawLine in source.split(separator: "\n", omittingEmptySubsequences: false) {
            if lineCount >= 8 { break }
            lineCount += 1
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
            if trimmed.hasPrefix("@") { break }
            let lower = trimmed.lowercased()
            guard lower.hasPrefix("title ") else { continue }
            let rest = trimmed.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard rest.hasPrefix("\""), rest.hasSuffix("\""), rest.count >= 2 else { continue }
            let inner = String(rest.dropFirst().dropLast())
            let unescaped = inner
                .replacingOccurrences(of: "\\\"", with: "\"")
                .replacingOccurrences(of: "\\\\", with: "\\")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return unescaped.isEmpty ? nil : unescaped
        }
        return nil
    }

    /// Derives a clean, collision-free `.leaf` filename for a user-created space so users
    /// can create unlimited spaces without ever overwriting `study.leaf` or existing spaces.
    static func uniqueSpaceFilename(rawName: String, existingNames: [String]) -> String {
        var taken = reservedSpaceFilenames
        for name in existingNames {
            taken.insert(name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
        }
        let stripped = rawName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .lowercased()
            .replacingOccurrences(of: #"[^a-z0-9._-]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let baseStem = (!stripped.isEmpty && stripped != "." && stripped != "..") ? stripped : "space"
        let first = "\(baseStem).leaf"
        if !taken.contains(first) { return first }
        for n in 2..<10_000 {
            let candidate = "\(baseStem)-\(n).leaf"
            if !taken.contains(candidate) { return candidate }
        }
        return "\(baseStem)-\(Int(Date().timeIntervalSince1970)).leaf"
    }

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

        let catalogPacks = catalog?.packs ?? []
        let seenPackIds = Set(catalogPacks.map { $0.id.lowercased() })
        let allPacks = CuratedLenses.packs.filter { !seenPackIds.contains($0.id.lowercased()) } + catalogPacks
        let packMatchers: [(pack: LeafLibraryPack, normId: String)] = allPacks.map { pack in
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
            if layer.isEditable || layer.isFollowing { continue }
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
            var editable: Bool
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

            if layer.isEditable {
                category = .custom
                workKey = "layer:\(layer.id)"
                workTitle = extractSpaceTitle(from: layer.source) ?? formatTitle(layer.name)
                packId = nil
                bookCode = nil
                isFull = true
                scopeLabel = nil
                searchBlob = "\(workTitle) \(layer.name) my spaces custom".lowercased()
            } else if let feedUrl = layer.feedUrl, !feedUrl.isEmpty {
                category = .following
                workKey = "live:\(layer.id)"
                workTitle = extractSpaceTitle(from: layer.source) ?? formatTitle(layer.name)
                packId = nil
                bookCode = nil
                isFull = true
                let host = URL(string: feedUrl)?.host?.replacingOccurrences(of: "www.", with: "") ?? "Live"
                scopeLabel = host
                searchBlob = "\(workTitle) \(host) \(feedUrl) following live".lowercased()
            } else if let hit = matchPack(stem) {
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
                workTitle = extractSpaceTitle(from: layer.source) ?? formatTitle(layer.name)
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
                editable: layer.isEditable,
                feedUrl: layer.feedUrl,
                feedSyncedAt: layer.feedSyncedAt,
                sourceBytes: layer.source.utf8.count
            )

            if var existing = worksByKey[workKey] {
                existing.entries.append(entry)
                if entry.enabled { existing.hasActive = true }
                if entry.editable { existing.editable = true }
                worksByKey[workKey] = existing
            } else {
                worksByKey[workKey] = MutableWork(
                    key: workKey,
                    title: workTitle,
                    category: category,
                    packId: packId,
                    hasActive: entry.enabled,
                    editable: entry.editable,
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
                    editable: mw.editable,
                    entries: sortedEntries
                ))
            }
            guard !catWorks.isEmpty else { continue }

            var visibleWorks = catWorks
            var hiddenCount = 0
            if q.isEmpty && !expandedGroups.contains(cat) && catWorks.count > previewLimit {
                let sliced = Array(catWorks.prefix(previewLimit))
                let slicedKeys = Set(sliced.map(\.key))
                let hiddenActive = catWorks.filter { $0.hasActive && !slicedKeys.contains($0.key) }
                if !hiddenActive.isEmpty {
                    let activeInSlice = sliced.filter(\.hasActive)
                    let inactiveInSlice = sliced.filter { !$0.hasActive }
                    let allActive = activeInSlice + hiddenActive
                    let remaining = max(0, previewLimit - allActive.count)
                    visibleWorks = allActive + Array(inactiveInSlice.prefix(remaining))
                } else {
                    visibleWorks = sliced
                }
                hiddenCount = catWorks.count - visibleWorks.count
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
    /// Liquid Glass quick picker, prioritizing all active external spaces.
    static func quickPickerSpaces(from layers: [OverlayLayer], limit: Int = quickPickerLimit) -> [OverlayLayer] {
        guard layers.count > limit else { return layers }
        let sliced = Array(layers.prefix(limit))
        let slicedIds = Set(sliced.map(\.id))
        let hiddenEnabled = layers.filter { $0.enabled && !slicedIds.contains($0.id) }
        guard !hiddenEnabled.isEmpty else { return sliced }
        let activeFirst = hiddenEnabled + sliced.filter(\.enabled)
        let inactive = sliced.filter { !$0.enabled }
        return Array((activeFirst + inactive).prefix(limit))
    }

    /// Concise human-readable label for a space inside the minimal quick picker.
    static func quickSpaceLabel(
        filename: String,
        catalog: LeafLibraryCatalog?,
        source: String? = nil,
        editable: Bool = false
    ) -> String {
        if editable, let source, let title = extractSpaceTitle(from: source) {
            return title
        }
        let stem = filename
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .lowercased()
        if !editable, let catalog {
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

// MARK: - Live Spaces URL Follower (Open HTTPS `.leaf` Protocol)

enum LiveSpaceFeedResult: Sendable {
    case notModified(feedUrl: String, etag: String?)
    case updated(
        feedUrl: String,
        host: String,
        etag: String?,
        source: String,
        title: String,
        author: String,
        artifactCount: Int
    )
    case failure(String)
}

enum LiveSpaceFeedClient {
    static let maxBytes = 2 * 1024 * 1024

    static func normalizeFeedURL(_ raw: String) -> (feedUrl: String, host: String)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let withScheme: String
        if trimmed.lowercased().hasPrefix("http://") || trimmed.lowercased().hasPrefix("https://") {
            withScheme = trimmed
        } else if trimmed.lowercased().hasPrefix("localhost") || trimmed.hasPrefix("127.0.0.1") {
            withScheme = "http://\(trimmed)"
        } else {
            withScheme = "https://\(trimmed)"
        }
        guard var comps = URLComponents(string: withScheme),
              let scheme = comps.scheme?.lowercased(),
              let host = comps.host?.lowercased(),
              !host.isEmpty else {
            return nil
        }
        let isLocal = host == "localhost" || host == "127.0.0.1"
        guard scheme == "https" || (scheme == "http" && isLocal) else { return nil }
        comps.fragment = nil

        let path = comps.path
        if let range = path.range(of: #"^/live/(lf1\.u_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{32,48})(?:\.leaf)?/?$"#, options: .regularExpression) {
            let matched = String(path[range])
            let stripped = matched.replacingOccurrences(of: "/live/", with: "")
                .replacingOccurrences(of: "/", with: "")
                .replacingOccurrences(of: ".leaf", with: "")
            comps.path = "/live/\(stripped).leaf"
            comps.query = nil
            guard let finalUrl = comps.string else { return nil }
            return (finalUrl, host)
        }

        if host == "github.com" || host == "www.github.com" {
            let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
            if parts.count >= 5, parts[2] == "blob" {
                let rawPath = parts[4...].joined(separator: "/")
                return ("https://raw.githubusercontent.com/\(parts[0])/\(parts[1])/\(parts[3])/\(rawPath)", "raw.githubusercontent.com")
            }
        }

        guard let finalUrl = comps.string else { return nil }
        return (finalUrl, host)
    }

    static func extractIncomingFollowURL(from url: URL) -> String? {
        if url.scheme?.lowercased() == "interleaf",
           url.host?.lowercased() == "follow",
           let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let raw = comps.queryItems?.first(where: { $0.name == "url" })?.value {
            return normalizeFeedURL(raw)?.feedUrl
        }
        if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let raw = comps.queryItems?.first(where: { $0.name == "follow" })?.value {
            return normalizeFeedURL(raw)?.feedUrl
        }
        if url.path.hasPrefix("/live/") {
            return normalizeFeedURL(url.absoluteString)?.feedUrl
        }
        return nil
    }

    static func deriveLayerIdentity(title: String, feedUrl: String) -> (id: String, filename: String) {
        var h: UInt32 = 2166136261
        for byte in feedUrl.utf8 {
            h ^= UInt32(byte)
            h = h &* 16777619
        }
        let hash = String(h, radix: 36).padding(toLength: 7, withPad: "0", startingAt: 0)
        let stem = title
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"[^a-z0-9._-]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let safeStem = stem.isEmpty ? "live-space" : String(stem.prefix(42))
        return ("live:\(hash)", "\(safeStem)-\(hash).leaf")
    }

    static func fetchFeed(rawURL: String, prevEtag: String? = nil) async -> LiveSpaceFeedResult {
        guard let norm = normalizeFeedURL(rawURL) else {
            return .failure("Enter a valid HTTPS URL to a .leaf file or Live Space.")
        }
        guard let url = URL(string: norm.feedUrl) else {
            return .failure("Invalid Live Space URL.")
        }
        var req = URLRequest(url: url)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 20
        req.setValue("text/plain, text/interleaf, */*;q=0.5", forHTTPHeaderField: "Accept")
        if let prevEtag, !prevEtag.isEmpty {
            req.setValue(prevEtag, forHTTPHeaderField: "If-None-Match")
        }

        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                return .failure("Could not reach \(norm.host).")
            }
            if http.statusCode == 304 {
                let etag = http.value(forHTTPHeaderField: "ETag") ?? prevEtag
                return .notModified(feedUrl: norm.feedUrl, etag: etag)
            }
            guard (200..<300).contains(http.statusCode) else {
                if http.statusCode == 404 {
                    return .failure("Live Space not found or revoked.")
                }
                return .failure("Could not load Live Space (HTTP \(http.statusCode)).")
            }
            guard !data.isEmpty else {
                return .failure("Live Space URL returned an empty file.")
            }
            guard data.count <= maxBytes else {
                return .failure("Live Space exceeds the 2 MB size limit.")
            }
            guard let text = String(data: data, encoding: .utf8) else {
                return .failure("Live Space is not valid UTF-8 text.")
            }
            let head = text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64).lowercased()
            if head.hasPrefix("<!doctype") || head.hasPrefix("<html") {
                return .failure("That URL returned HTML instead of a .leaf file.")
            }
            let parsed = InterleafFFI.parseDocument(text)
            if let firstErr = parsed.diagnostics.first(where: { $0.severity == "error" }) {
                return .failure("Invalid .leaf file (\(firstErr.code): \(firstErr.message)).")
            }
            let headerTitle = parsed.header.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let respTitle = (http.value(forHTTPHeaderField: "X-Interleaf-Title")?.removingPercentEncoding ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let fallbackTitle = !headerTitle.isEmpty ? headerTitle : (!respTitle.isEmpty ? respTitle : "Live Space")
            let rawAuthor = parsed.header.by?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let author = rawAuthor.hasPrefix("human:")
                ? String(rawAuthor.dropFirst(6)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
                : (rawAuthor.isEmpty ? norm.host : rawAuthor)
            let normalized = text.hasSuffix("\n") ? text : "\(text)\n"
            let directCount = parsed.artifacts.filter { art in
                if case .xref(let x) = art, x.id.hasPrefix("chain:") { return false }
                return true
            }.count + parsed.chains.count
            return .updated(
                feedUrl: norm.feedUrl,
                host: norm.host,
                etag: http.value(forHTTPHeaderField: "ETag"),
                source: normalized,
                title: fallbackTitle,
                author: author,
                artifactCount: directCount
            )
        } catch {
            return .failure("Could not reach \(norm.host).")
        }
    }
}
