import Foundation
import InterleafCoreFFI

// MARK: - Single-Source Data Models (matching interleaf-core JSON ABI)

enum RawActorKind: String, Codable, Sendable, Hashable {
    case human, source, ai, group, rule, tool
}

enum RawBlameStatus: String, Codable, Sendable, Hashable {
    case verified, proposed
}

enum RawMarkStyle: String, CaseIterable, Codable, Sendable, Hashable {
    case gold, blue, green, pink, purple, orange, underline, none
}

struct RawBlame: Codable, Sendable, Hashable {
    let by: String
    let actorKind: RawActorKind
    let actorId: String
    let via: String?
    let status: RawBlameStatus
    let verifiedBy: String?
    let verifiedDate: String?
    let date: String?

    var isUnverifiedAi: Bool {
        (actorKind == .ai || actorKind == .tool || status == .proposed) && verifiedBy == nil
    }

    var isVerifiedAi: Bool {
        (actorKind == .ai || actorKind == .tool || !(via ?? "").isEmpty) && verifiedBy != nil
    }

    var displayActor: String {
        if by.hasPrefix("human:") { return String(by.dropFirst(6)) }
        if by.hasPrefix("source:") { return String(by.dropFirst(7)) }
        return by
    }

    var displayVerifier: String? {
        guard let verifiedBy else { return nil }
        if verifiedBy.hasPrefix("human:") { return String(verifiedBy.dropFirst(6)) }
        return verifiedBy
    }
}

struct RawMarkArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let style: RawMarkStyle
    let quote: String?
    let tr: String?
    let tags: [String]
    let blame: RawBlame
}

struct RawXrefArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let from: String
    let to: String
    let bidirectional: Bool
    let rel: String
    let blame: RawBlame
}

struct RawNoteArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let text: String
    let inlineRefs: [String]
    let tags: [String]
    let blame: RawBlame
}

struct RawReadArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let date: String
    let plan: String?
    let tr: String?
    let tags: [String]
    let blame: RawBlame
}

enum RawArtifact: Codable, Sendable, Hashable, Identifiable {
    case mark(RawMarkArtifact)
    case xref(RawXrefArtifact)
    case note(RawNoteArtifact)
    case read(RawReadArtifact)

    var id: String {
        switch self {
        case .mark(let m): return m.id
        case .xref(let x): return x.id
        case .note(let n): return n.id
        case .read(let r): return r.id
        }
    }

    var ref: String {
        switch self {
        case .mark(let m): return m.ref
        case .xref(let x): return x.from
        case .note(let n): return n.ref
        case .read(let r): return r.ref
        }
    }

    var line: Int {
        switch self {
        case .mark(let m): return m.line
        case .xref(let x): return x.line
        case .note(let n): return n.line
        case .read(let r): return r.line
        }
    }

    private enum CodingKeys: String, CodingKey { case kind }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "mark": self = .mark(try RawMarkArtifact(from: decoder))
        case "xref": self = .xref(try RawXrefArtifact(from: decoder))
        case "note": self = .note(try RawNoteArtifact(from: decoder))
        case "read": self = .read(try RawReadArtifact(from: decoder))
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown artifact kind: \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .mark(let m): try c.encode("mark", forKey: .kind); try m.encode(to: encoder)
        case .xref(let x): try c.encode("xref", forKey: .kind); try x.encode(to: encoder)
        case .note(let n): try c.encode("note", forKey: .kind); try n.encode(to: encoder)
        case .read(let r): try c.encode("read", forKey: .kind); try r.encode(to: encoder)
        }
    }
}

struct RawChainDef: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(name):\(line)" }
    let name: String
    let line: Int
    let endLine: Int
    let refs: [String]
    let rel: String
    let blame: RawBlame
}

struct RawRuleDef: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(name):\(line)" }
    let name: String
    let line: Int
    let endLine: Int
    let whereExpr: String
    let style: RawMarkStyle?
    let tags: [String]
    let applyTags: [String]
    let blame: RawBlame
}

struct RawDraftDef: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ownerRef: String?
    let hint: String?
    let text: String
    let inlineRefs: [String]
    let tags: [String]
    let blame: RawBlame
}

struct RawDiagnostic: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(line):\(code):\(message)" }
    let line: Int
    let severity: String
    let code: String
    let message: String
}

struct RawDocHeader: Codable, Sendable, Hashable {
    let title: String?
    let v11n: String
    let by: String?
    let date: String?
}

struct RawParsedDocument: Codable, Sendable, Hashable {
    let header: RawDocHeader
    let artifacts: [RawArtifact]
    let chains: [RawChainDef]
    let rules: [RawRuleDef]
    let drafts: [RawDraftDef]
    let diagnostics: [RawDiagnostic]

    static let empty = RawParsedDocument(
        header: RawDocHeader(title: nil, v11n: "eng", by: nil, date: nil),
        artifacts: [],
        chains: [],
        rules: [],
        drafts: [],
        diagnostics: []
    )

    init(
        header: RawDocHeader,
        artifacts: [RawArtifact],
        chains: [RawChainDef],
        rules: [RawRuleDef],
        drafts: [RawDraftDef] = [],
        diagnostics: [RawDiagnostic]
    ) {
        self.header = header
        self.artifacts = artifacts
        self.chains = chains
        self.rules = rules
        self.drafts = drafts
        self.diagnostics = diagnostics
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        header = try c.decode(RawDocHeader.self, forKey: .header)
        artifacts = try c.decode([RawArtifact].self, forKey: .artifacts)
        chains = try c.decode([RawChainDef].self, forKey: .chains)
        rules = try c.decode([RawRuleDef].self, forKey: .rules)
        drafts = try c.decodeIfPresent([RawDraftDef].self, forKey: .drafts) ?? []
        diagnostics = try c.decode([RawDiagnostic].self, forKey: .diagnostics)
    }
}

struct RawBookInfo: Codable, Sendable, Hashable, Identifiable {
    var id: String { code }
    let code: String
    let name: String
    let testament: String
    let chapters: Int
    let order: Int
}

struct RawParsedRef: Codable, Sendable, Hashable {
    let book: String
    let chapter: Int?
    let verseStart: Int?
    let endChapter: Int?
    let verseEnd: Int?
    let canonical: String

    var isVerseOrRange: Bool { verseStart != nil }
}

struct RawPhraseSpan: Codable, Sendable, Hashable {
    let start: Int
    let end: Int
}

struct RawSyncMergeResult: Codable, Sendable {
    let merged: String
    let changed: Bool
    let strategy: String
}

enum RawOrderMode: String, CaseIterable, Codable, Sendable {
    case recent
    case canonical
    case chronological

    var label: String {
        switch self {
        case .recent: return "Recent"
        case .canonical: return "Canonical"
        case .chronological: return "Oldest"
        }
    }
}

enum RawScriptScope: String, CaseIterable, Codable, Sendable {
    case chapter
    case all

    var label: String {
        switch self {
        case .chapter: return "Chapter"
        case .all: return "All"
        }
    }
}

struct RawScopedSlice: Codable, Sendable, Equatable {
    let text: String
    let lineMap: [Int?]
    let blockCount: Int
}

// MARK: - Thin Thread-Safe C-FFI Bridge (Single Source of Truth: interleaf-core)

enum RawFFI {
    private static let decoder = JSONDecoder()
    private static let cacheLock = NSLock()
    nonisolated(unsafe) private static var cachedBooks: [RawBookInfo]?
    nonisolated(unsafe) private static var cachedLabelByRef: [String: String] = [:]

    private static func take(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "" }
        defer { interleaf_free_string(ptr) }
        return String(cString: ptr)
    }

    private static func encodeJSON(_ obj: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func parseDocumentRawJSON(_ source: String) -> String {
        source.withCString { take(interleaf_parse_document($0)) }
    }

    static func parseDocument(_ source: String) -> RawParsedDocument {
        let json = parseDocumentRawJSON(source)
        guard let data = json.data(using: .utf8),
              let doc = try? decoder.decode(RawParsedDocument.self, from: data)
        else { return .empty }
        return doc
    }

    static func prettyDocumentJSON(_ source: String) -> String {
        let raw = parseDocumentRawJSON(source)
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data),
              let pretty = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]),
              let str = String(data: pretty, encoding: .utf8)
        else { return raw }
        return str
    }

    static func formatDocument(_ source: String) -> String {
        source.withCString { take(interleaf_format_document($0)) }
    }

    static func booksCatalog() -> [RawBookInfo] {
        cacheLock.lock()
        if let existing = cachedBooks {
            cacheLock.unlock()
            return existing
        }
        cacheLock.unlock()

        let raw = take(interleaf_books_catalog())
        let parsed = (raw.data(using: .utf8).flatMap { try? decoder.decode([RawBookInfo].self, from: $0) } ?? [])
            .filter { $0.order < 66 }
        cacheLock.lock()
        cachedBooks = parsed
        cacheLock.unlock()
        return parsed
    }

    static func parseRef(_ raw: String) -> RawParsedRef? {
        let json = raw.withCString { take(interleaf_parse_ref($0)) }
        guard json != "null", let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(RawParsedRef.self, from: data)
    }

    static func expandRef(_ raw: String) -> [String] {
        let json = raw.withCString { take(interleaf_expand_ref($0)) }
        guard let data = json.data(using: .utf8),
              let out = try? decoder.decode([String].self, from: data)
        else { return [] }
        return out
    }

    static func refInScope(_ ref: String, scope: String) -> Bool {
        guard let payload = encodeJSON(["ref": ref, "scope": scope]) else { return false }
        return payload.withCString { take(interleaf_ref_in_scope($0)) } == "1"
    }

    static func humanRefLabel(_ raw: String) -> String {
        cacheLock.lock()
        if let hit = cachedLabelByRef[raw] {
            cacheLock.unlock()
            return hit
        }
        cacheLock.unlock()

        var label = raw.withCString { take(interleaf_human_ref_label($0)) }
        if label.hasPrefix("Psalms ") {
            label = "Psalm " + label.dropFirst(7)
        }
        cacheLock.lock()
        if cachedLabelByRef.count > 2048 { cachedLabelByRef.removeAll(keepingCapacity: true) }
        cachedLabelByRef[raw] = label
        cacheLock.unlock()
        return label
    }

    static func findPhraseSpans(text: String, quote: String, all: Bool = false) -> [RawPhraseSpan] {
        guard !quote.isEmpty,
              let payload = encodeJSON(["text": text, "quote": quote, "all": all])
        else { return [] }
        let json = payload.withCString { take(interleaf_find_phrase_spans($0)) }
        guard let data = json.data(using: .utf8),
              let spans = try? decoder.decode([RawPhraseSpan].self, from: data)
        else { return [] }
        return spans
    }

    static func mergeLeafForSync(local: String, remote: String, base: String?) -> RawSyncMergeResult {
        var payload: [String: Any] = ["localSource": local, "remoteSource": remote]
        payload["baseSource"] = base ?? NSNull()
        guard let str = encodeJSON(payload) else {
            return RawSyncMergeResult(merged: remote, changed: remote != local, strategy: "fast-forward-remote")
        }
        let out = str.withCString { take(interleaf_merge_leaf_for_sync($0)) }
        guard let data = out.data(using: .utf8),
              let decoded = try? decoder.decode(RawSyncMergeResult.self, from: data)
        else {
            return RawSyncMergeResult(merged: remote, changed: remote != local, strategy: "fast-forward-remote")
        }
        return decoded
    }

    static func orderDocument(_ source: String, mode: RawOrderMode) -> String {
        guard let str = encodeJSON(["source": source, "mode": mode.rawValue]) else { return source }
        let out = str.withCString { take(interleaf_order_document($0)) }
        return out.isEmpty ? source : out
    }

    static func extractChapterScript(source: String, chapterRef: String) -> RawScopedSlice {
        let payload: [String: Any] = [
            "op": "extractScopedScript",
            "source": source,
            "scopeKind": "chapter",
            "scopeRef": chapterRef,
            "activeTranslation": "BSB",
        ]
        guard let str = encodeJSON(payload) else {
            return RawScopedSlice(text: "", lineMap: [], blockCount: 0)
        }
        let out = str.withCString { take(interleaf_apply_mutation($0)) }
        guard let data = out.data(using: .utf8),
              let slice = try? decoder.decode(RawScopedSlice.self, from: data)
        else {
            return RawScopedSlice(text: "", lineMap: [], blockCount: 0)
        }
        return slice
    }

    static func spliceChapterScript(source: String, chapterRef: String, editedText: String) -> String {
        let payload: [String: Any] = [
            "op": "spliceScopedScript",
            "source": source,
            "scopeKind": "chapter",
            "scopeRef": chapterRef,
            "editedText": editedText,
            "activeTranslation": "BSB",
        ]
        guard let str = encodeJSON(payload) else { return source }
        let out = str.withCString { take(interleaf_apply_mutation($0)) }
        return out.isEmpty && !source.isEmpty ? source : out
    }

    static func stampStatementLineDate(source: String, lineNum: Int, date: String) -> String {
        let payload: [String: Any] = [
            "op": "stampStatementLineDate",
            "source": source,
            "lineNum": max(1, lineNum),
            "date": date,
        ]
        guard let str = encodeJSON(payload) else { return source }
        let out = str.withCString { take(interleaf_apply_mutation($0)) }
        return out.isEmpty ? source : out
    }
}
