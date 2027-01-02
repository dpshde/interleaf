import Foundation

enum ActorKind: String, Codable, Sendable, Hashable {
    case human
    case source
    case ai
    case group
    case rule
    case tool
}

enum BlameStatus: String, Codable, Sendable, Hashable {
    case verified
    case proposed
}

enum MarkStyle: String, CaseIterable, Codable, Sendable, Hashable {
    case gold
    case blue
    case green
    case pink
    case purple
    case orange
    case underline
    case none

    static let quickSwatches: [MarkStyle] = [.gold, .blue, .green, .pink, .underline]
}

enum OrderMode: String, CaseIterable, Codable, Sendable, Identifiable {
    case recent
    case canonical
    case chronological

    var id: String { rawValue }

    var label: String {
        switch self {
        case .recent: return "Recent"
        case .canonical: return "Canonical"
        case .chronological: return "Oldest"
        }
    }

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self)) ?? ""
        switch raw {
        case "canonical": self = .canonical
        case "chronological", "date-added": self = .chronological
        case "recent", "date-modified": self = .recent
        default: self = .recent
        }
    }
}

struct Blame: Codable, Sendable, Hashable {
    let by: String
    let actorKind: ActorKind
    let actorId: String
    let via: String?
    let status: BlameStatus
    let verifiedBy: String?
    let verifiedDate: String?
    let date: String?
    let extraMeta: [String]?

    init(
        by: String,
        actorKind: ActorKind,
        actorId: String,
        status: BlameStatus,
        verifiedBy: String?,
        verifiedDate: String?,
        date: String?,
        via: String? = nil,
        extraMeta: [String]? = nil
    ) {
        self.by = by
        self.actorKind = actorKind
        self.actorId = actorId
        self.via = via
        self.status = status
        self.verifiedBy = verifiedBy
        self.verifiedDate = verifiedDate
        self.date = date
        self.extraMeta = extraMeta
    }

    var isUnverifiedAi: Bool {
        (actorKind == .ai || actorKind == .tool || status == .proposed) && verifiedBy == nil
    }

    var isVerifiedAi: Bool {
        (actorKind == .ai || actorKind == .tool || (via != nil && !(via?.isEmpty ?? true))) && verifiedBy != nil
    }
}

struct MarkArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let style: MarkStyle
    let quote: String?
    let tr: String?
    var tags: [String]
    var computedTags: [String]?
    let blame: Blame
    let sourceFile: String?
    let ruleName: String?
    let matchedStrongs: [String]?
}

struct XrefArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let from: String
    let to: String
    let bidirectional: Bool
    let rel: String
    let blame: Blame
    let sourceFile: String?
}

struct NoteArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let text: String
    let outlineLines: [String]?
    let inlineRefs: [String]
    var tags: [String]
    var computedTags: [String]?
    let blame: Blame
    let sourceFile: String?
}

struct ReadArtifact: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ref: String
    let date: String
    let plan: String?
    let tr: String?
    let tags: [String]
    var computedTags: [String]?
    let blame: Blame
    let sourceFile: String?
}

enum Artifact: Codable, Sendable, Hashable, Identifiable {
    case mark(MarkArtifact)
    case xref(XrefArtifact)
    case note(NoteArtifact)
    case read(ReadArtifact)

    var id: String {
        switch self {
        case .mark(let m): return m.id
        case .xref(let x): return x.id
        case .note(let n): return n.id
        case .read(let r): return r.id
        }
    }

    var kind: String {
        switch self {
        case .mark: return "mark"
        case .xref: return "xref"
        case .note: return "note"
        case .read: return "read"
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

    var endLine: Int {
        switch self {
        case .mark(let m): return m.endLine
        case .xref(let x): return x.endLine
        case .note(let n): return n.endLine
        case .read(let r): return r.endLine
        }
    }

    var blame: Blame {
        switch self {
        case .mark(let m): return m.blame
        case .xref(let x): return x.blame
        case .note(let n): return n.blame
        case .read(let r): return r.blame
        }
    }

    var sourceFile: String? {
        switch self {
        case .mark(let m): return m.sourceFile
        case .xref(let x): return x.sourceFile
        case .note(let n): return n.sourceFile
        case .read(let r): return r.sourceFile
        }
    }

    private enum CodingKeys: String, CodingKey {
        case kind
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "mark":
            self = .mark(try MarkArtifact(from: decoder))
        case "xref":
            self = .xref(try XrefArtifact(from: decoder))
        case "note":
            self = .note(try NoteArtifact(from: decoder))
        case "read":
            self = .read(try ReadArtifact(from: decoder))
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "Unknown artifact kind: \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var kindContainer = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .mark(let m):
            try kindContainer.encode("mark", forKey: .kind)
            try m.encode(to: encoder)
        case .xref(let x):
            try kindContainer.encode("xref", forKey: .kind)
            try x.encode(to: encoder)
        case .note(let n):
            try kindContainer.encode("note", forKey: .kind)
            try n.encode(to: encoder)
        case .read(let r):
            try kindContainer.encode("read", forKey: .kind)
            try r.encode(to: encoder)
        }
    }
}

struct ChainDef: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(name):\(line)" }
    let name: String
    let line: Int
    let endLine: Int
    let refs: [String]
    let rel: String
    let blame: Blame
    let sourceFile: String?
}

struct RuleDef: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(name):\(line)" }
    let name: String
    let line: Int
    let endLine: Int
    let whereExpr: String
    let style: MarkStyle?
    let tags: [String]
    let applyTags: [String]
    let blame: Blame
    let sourceFile: String?
}

struct Diagnostic: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(line):\(code):\(message)" }
    let line: Int
    let severity: String
    let code: String
    let message: String
    let sourceFile: String?

    var fixLabel: String? {
        switch code {
        case "E001": return "Add 'by human:reader'"
        case "E003": return "Remove illegal status"
        case "E007": return "Use v11n eng"
        case "E017": return message.localizedCaseInsensitiveContains("fenced draft block") ? "Close draft fence" : nil
        case "E019": return message.contains("#") ? "Move #tag to [plan \"...\"]" : nil
        case "W005": return "Remove redundant status"
        case "W002": return "Remove file-level translation"
        case "W003": return "Normalize reference"
        case "W007": return "Convert draft"
        default: return nil
        }
    }
}

struct DocHeader: Codable, Sendable, Hashable {
    let title: String?
    let v11n: String
    let by: String?
    let date: String?
}

struct DraftDef: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let line: Int
    let endLine: Int
    let ownerRef: String?
    let hint: String?
    let text: String
    let inlineRefs: [String]
    var tags: [String]
    var computedTags: [String]?
    let blame: Blame
    let sourceFile: String?
}

struct ParsedDocument: Codable, Sendable, Hashable {
    let header: DocHeader
    let artifacts: [Artifact]
    let chains: [ChainDef]
    let rules: [RuleDef]
    let drafts: [DraftDef]
    let diagnostics: [Diagnostic]

    static let empty = ParsedDocument(
        header: DocHeader(title: nil, v11n: "eng", by: nil, date: nil),
        artifacts: [],
        chains: [],
        rules: [],
        drafts: [],
        diagnostics: []
    )

    init(
        header: DocHeader,
        artifacts: [Artifact],
        chains: [ChainDef],
        rules: [RuleDef],
        drafts: [DraftDef] = [],
        diagnostics: [Diagnostic]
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
        header = try c.decode(DocHeader.self, forKey: .header)
        artifacts = try c.decode([Artifact].self, forKey: .artifacts)
        chains = try c.decode([ChainDef].self, forKey: .chains)
        rules = try c.decode([RuleDef].self, forKey: .rules)
        drafts = try c.decodeIfPresent([DraftDef].self, forKey: .drafts) ?? []
        diagnostics = try c.decode([Diagnostic].self, forKey: .diagnostics)
    }
}

struct CoreQueryBlame: Codable, Sendable, Hashable {
    let by: String
    let via: String?
    let status: String
    let verifiedBy: String?
}

struct CoreQueryItem: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(kind):\(ref):\(toRef ?? ""):\(line ?? -1):\(title)" }
    let kind: String
    let ref: String
    let toRef: String?
    let title: String
    let snippet: String
    let style: String?
    let rel: String?
    let date: String?
    let blame: CoreQueryBlame?
    let groupKey: String
    let file: String?
    let line: Int?
}

struct CoreQueryResult: Codable, Sendable {
    let ok: Bool
    let error: String?
    let hint: String?
    let hintQuery: String?
    let target: String
    let groupBy: String?
    let total: Int
    let count: Int
    let items: [CoreQueryItem]
}

struct CoreQueryOrderBy: Codable, Sendable, Hashable {
    let field: String
    let direction: String
}

struct CoreQueryParts: Codable, Sendable, Hashable {
    let ok: Bool
    let isStructured: Bool
    let target: String
    let whereExpr: String
    let clauses: [String]
    let groupBy: String?
    let orderBy: CoreQueryOrderBy?
    let limit: Int?

    static let empty = CoreQueryParts(
        ok: false,
        isStructured: false,
        target: "verses",
        whereExpr: "",
        clauses: [],
        groupBy: nil,
        orderBy: nil,
        limit: nil
    )
}

struct CoreQueryGuideChip: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(label):\(query)" }
    let label: String
    let query: String
}

struct CoreQueryClauseCorrection: Codable, Sendable, Hashable {
    let field: String
    let rawVal: String
    let correctedClause: String
    let label: String
}

struct CoreNormalizedQuery: Codable, Sendable, Hashable {
    let query: String
    let summary: String
    let corrections: [CoreQueryClauseCorrection]
}

struct CoreLiftedShorthand: Codable, Sendable, Hashable {
    let label: String
    let query: String
}

struct CoreQueryGuideResult: Codable, Sendable, Hashable {
    let tone: String
    let message: String
    let chips: [CoreQueryGuideChip]
    let showFilterTip: Bool
    let normalized: CoreNormalizedQuery?
    let lifted: CoreLiftedShorthand?
}

struct ImportLeafResult: Codable, Sendable {
    let format: String
    let source: String
    let importedMarks: Int
    let importedNotes: Int
    let importedXrefs: Int
    let importedReads: Int
    let skipped: Int
    let warnings: [String]

    var summary: String {
        var parts: [String] = []
        if importedMarks > 0 { parts.append("\(importedMarks) mark\(importedMarks == 1 ? "" : "s")") }
        if importedNotes > 0 { parts.append("\(importedNotes) note\(importedNotes == 1 ? "" : "s")") }
        if importedXrefs > 0 { parts.append("\(importedXrefs) xref\(importedXrefs == 1 ? "" : "s")") }
        if importedReads > 0 { parts.append("\(importedReads) read\(importedReads == 1 ? "" : "s")") }
        return parts.isEmpty ? "No annotations detected" : parts.joined(separator: " · ")
    }
}

struct CombineDocumentsResult: Codable, Sendable {
    let source: String
    let added: Int
    let skippedDuplicates: Int
    let filesMerged: Int
}

struct OverlayLayer: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let name: String
    var source: String
    var enabled: Bool
    var editable: Bool?
    var feedUrl: String?
    var feedEtag: String?
    var feedSyncedAt: Int?

    init(
        id: String,
        name: String,
        source: String,
        enabled: Bool,
        editable: Bool? = nil,
        feedUrl: String? = nil,
        feedEtag: String? = nil,
        feedSyncedAt: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.source = source
        self.enabled = enabled
        self.editable = editable
        self.feedUrl = feedUrl
        self.feedEtag = feedEtag
        self.feedSyncedAt = feedSyncedAt
    }

    var isEditable: Bool { editable == true }
    var isFollowing: Bool { !(feedUrl?.isEmpty ?? true) }

    func withEnabled(_ nextEnabled: Bool) -> OverlayLayer {
        OverlayLayer(
            id: id,
            name: name,
            source: source,
            enabled: nextEnabled,
            editable: editable,
            feedUrl: feedUrl,
            feedEtag: feedEtag,
            feedSyncedAt: feedSyncedAt
        )
    }

    func withSource(_ nextSource: String, etag: String? = nil, syncedAt: Int? = nil) -> OverlayLayer {
        OverlayLayer(
            id: id,
            name: name,
            source: nextSource,
            enabled: enabled,
            editable: editable,
            feedUrl: feedUrl,
            feedEtag: etag ?? feedEtag,
            feedSyncedAt: syncedAt ?? feedSyncedAt
        )
    }
}

struct StudyCommit: Codable, Sendable, Hashable, Identifiable {
    let id: String
    let message: String
    let timestampSec: Int
    let source: String
    let layers: [OverlayLayer]
}

struct StudyPreset: Sendable, Identifiable {
    let id: String
    let label: String
    let chapter: String
    let defaultQuery: String
    let source: String
}

enum LeafTokenKind: Sendable, Hashable {
    case plain
    case comment
    case headerKw
    case anchor
    case kw
    case op
    case ref
    case strongs
    case string
    case regex
    case tag
    case styleGold
    case styleBlue
    case styleGreen
    case stylePink
    case stylePurple
    case styleOrange
    case styleUnderline
    case bracket
    case blameAi
    case blameHuman
    case blameSource
    case date
    case mdMarker
    case mdBold
    case mdItalic
    case mdBoldItalic
}

struct HighlightToken: Sendable, Hashable {
    let kind: LeafTokenKind
    let text: String
}

struct TouchEvent: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(date):\(kind):\(plan ?? "")" }
    let date: String
    let kind: String
    let plan: String?
}

struct TouchDateSummary: Sendable, Hashable, Identifiable {
    var id: String { date }
    let date: String
    let label: String
    let summary: String
}

struct ChainHop: Codable, Sendable, Hashable, Identifiable {
    var id: String { name }
    let name: String
    let prev: String?
    let next: String?
}

struct XrefCompareTarget: Sendable, Hashable, Identifiable {
    var id: String { "\(anchorRef)->\(targetRef)" }
    let anchorRef: String
    let targetRef: String
    var targetRole: String? = nil
    var notePrefill: String? = nil
}

enum QuickRuleMode: String, CaseIterable, Sendable {
    case strongs
    case phrase
}

enum QuickRuleScope: String, CaseIterable, Sendable {
    case all
    case book
    case chapter
}

struct QuickRuleDraft: Sendable, Hashable {
    var mode: QuickRuleMode
    var strongsCode: String?
    var phrase: String?
    var scope: QuickRuleScope
}

struct PendingImportState: Sendable, Identifiable {
    let id = UUID()
    let filename: String
    let format: String
    let leafSource: String
    var tag: String
    let summary: String
    let warnings: [String]
}

struct PendingConvertScope: Sendable, Equatable {
    let scopeKind: String
    let scopeRef: String
    let translation: BibleTranslation
    let headerSource: String
    let spliceBase: String
}

struct PendingConvertState: Sendable, Identifiable, Equatable {
    enum Mode: Sendable, Equatable {
        case inline
        case file
        case brainstorm
    }

    let id: UUID
    let mode: Mode
    let filename: String?
    var rawSource: String
    var hint: String
    var keepProse: Bool
    var preview: String
    var nextSource: String
    var convertedBlocks: Int
    var convertedArtifacts: Int
    var remainingBlocks: Int
    var changed: Bool
    var hasElidedProse: Bool
    var paraphraseLinks: [CoreConvertParaphraseLink]
    var evidenceCandidates: [CoreConvertEvidenceCandidate]
    var focusedDraft: CoreConvertFocusedDraft?
    var artifacts: [CoreConvertArtifactPreview]
    var excludedArtifactIndices: [Int]
    var targetLine: Int?
    var draftLines: [Int]
    var draftIndex: Int
    var stepAfterApply: Bool
    var draftText: String
    var anchorRef: String?
    var evidenceRefs: [CoreConvertEvidenceSelection]
    var scopedTarget: PendingConvertScope?
    var noteDateISO: String?
    var effectiveDate: String?
    var dateOverride: String?

    init(
        id: UUID = UUID(),
        mode: Mode,
        filename: String?,
        rawSource: String,
        hint: String,
        keepProse: Bool,
        preview: String,
        nextSource: String,
        convertedBlocks: Int,
        convertedArtifacts: Int,
        remainingBlocks: Int,
        changed: Bool,
        hasElidedProse: Bool,
        paraphraseLinks: [CoreConvertParaphraseLink] = [],
        evidenceCandidates: [CoreConvertEvidenceCandidate] = [],
        focusedDraft: CoreConvertFocusedDraft? = nil,
        artifacts: [CoreConvertArtifactPreview] = [],
        excludedArtifactIndices: [Int] = [],
        targetLine: Int? = nil,
        draftLines: [Int] = [],
        draftIndex: Int = 0,
        stepAfterApply: Bool = false,
        draftText: String = "",
        anchorRef: String? = nil,
        evidenceRefs: [CoreConvertEvidenceSelection] = [],
        scopedTarget: PendingConvertScope? = nil,
        noteDateISO: String? = nil,
        effectiveDate: String? = nil,
        dateOverride: String? = nil
    ) {
        self.id = id
        self.mode = mode
        self.filename = filename
        self.rawSource = rawSource
        self.hint = hint
        self.keepProse = keepProse
        self.preview = preview
        self.nextSource = nextSource
        self.convertedBlocks = convertedBlocks
        self.convertedArtifacts = convertedArtifacts
        self.remainingBlocks = remainingBlocks
        self.changed = changed
        self.hasElidedProse = hasElidedProse
        self.paraphraseLinks = paraphraseLinks
        self.evidenceCandidates = evidenceCandidates
        self.focusedDraft = focusedDraft
        self.artifacts = artifacts
        self.excludedArtifactIndices = excludedArtifactIndices
        self.targetLine = targetLine
        self.draftLines = draftLines
        self.draftIndex = draftIndex
        self.stepAfterApply = stepAfterApply
        self.draftText = draftText
        self.anchorRef = anchorRef
        self.evidenceRefs = evidenceRefs
        self.scopedTarget = scopedTarget
        self.noteDateISO = noteDateISO
        self.effectiveDate = effectiveDate
        self.dateOverride = dateOverride
    }
}
