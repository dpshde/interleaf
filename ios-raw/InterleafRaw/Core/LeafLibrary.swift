import Foundation

/// Plain-file multi-leaf store on disk (`Application Support/InterleafRaw/leaves/<id>.leaf` + `leaves.json`).
/// Separates remote API-key leaves from local writable leaves so a read-only remote leaf can never be written
/// directly, while duplicating it forks a clean independent `.leaf` file on disk.
struct LeafEntry: Codable, Identifiable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        case local
        case remote
    }

    let id: String
    var name: String
    var kind: Kind
    var origin: String?
    var etag: String?
    var scopes: [String]
    var readOnly: Bool
    var updatedAt: Date

    var isRemote: Bool { kind == .remote }
    var isReadOnly: Bool { kind == .remote && readOnly }
}

struct LeafManifest: Codable, Sendable {
    var activeId: String
    var entries: [LeafEntry]
}

enum LeafLibrary {
    static let remoteLeafID = "remote-primary"

    static func baseDirectory(customRoot: URL? = nil) -> URL {
        if let customRoot {
            try? FileManager.default.createDirectory(at: customRoot, withIntermediateDirectories: true)
            return customRoot
        }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = appSupport.appendingPathComponent("InterleafRaw/leaves", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func legacyDraftURL() -> URL? {
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return dir.appendingPathComponent("InterleafRaw/study.leaf")
    }

    static func manifestURL(in root: URL) -> URL {
        root.appendingPathComponent("leaves.json")
    }

    static func fileURL(for id: String, in root: URL) -> URL {
        let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        return root.appendingPathComponent("\(safe.isEmpty ? "leaf" : safe).leaf")
    }

    static func loadManifest(in root: URL, defaultSource: String) -> LeafManifest {
        let url = manifestURL(in: root)
        if let data = try? Data(contentsOf: url),
           let decoded = try? JSONDecoder().decode(LeafManifest.self, from: data),
           !decoded.entries.isEmpty {
            return decoded
        }

        // Seamless migration from single-file `study.leaf`
        let initialText: String
        if let legacy = legacyDraftURL(),
           let legacyText = try? String(contentsOf: legacy, encoding: .utf8),
           !legacyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            initialText = legacyText
        } else {
            initialText = defaultSource
        }

        let firstId = "local-1"
        let title = deriveName(from: initialText, fallback: "study.leaf")
        let entry = LeafEntry(
            id: firstId,
            name: title,
            kind: .local,
            origin: nil,
            etag: nil,
            scopes: [],
            readOnly: false,
            updatedAt: Date()
        )
        saveText(initialText, for: firstId, in: root)
        let manifest = LeafManifest(activeId: firstId, entries: [entry])
        saveManifest(manifest, in: root)
        return manifest
    }

    static func saveManifest(_ manifest: LeafManifest, in root: URL) {
        let url = manifestURL(in: root)
        guard let data = try? JSONEncoder().encode(manifest) else { return }
        try? data.write(to: url, options: .atomic)
    }

    static func loadText(for id: String, in root: URL) -> String? {
        try? String(contentsOf: fileURL(for: id, in: root), encoding: .utf8)
    }

    static func saveText(_ text: String, for id: String, in root: URL) {
        try? Data(text.utf8).write(to: fileURL(for: id, in: root), options: .atomic)
    }

    static func deleteFile(for id: String, in root: URL) {
        try? FileManager.default.removeItem(at: fileURL(for: id, in: root))
    }

    static func deriveName(from source: String, fallback: String) -> String {
        for rawLine in source.split(separator: "\n", maxSplits: 12, omittingEmptySubsequences: true) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("title ") {
                let rest = trimmed.dropFirst(6).trimmingCharacters(in: .whitespaces)
                if rest.hasPrefix("\""), rest.hasSuffix("\""), rest.count >= 2 {
                    let inner = String(rest.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
                    if !inner.isEmpty { return inner }
                }
            }
        }
        return fallback
    }

    static func uniqueCopyName(base: String, existing: [LeafEntry]) -> String {
        let taken = Set(existing.map { $0.name.lowercased() })
        let cleanBase = base.hasSuffix(".leaf") ? String(base.dropLast(5)) : base
        let candidate = "\(cleanBase) (Copy)"
        if !taken.contains(candidate.lowercased()) { return candidate }
        var n = 2
        while taken.contains("\(cleanBase) (Copy \(n))".lowercased()) {
            n += 1
        }
        return "\(cleanBase) (Copy \(n))"
    }
}
