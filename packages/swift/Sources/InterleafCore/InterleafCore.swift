import Foundation
import InterleafCoreFFI

/// Thread-safe, zero-dependency Swift interface to the single-source Rust
/// `interleaf-core` and `interleaf-import` engine.
public enum InterleafCore {
    private static let decoder = JSONDecoder()

    private static func takeString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "" }
        defer { interleaf_free_string(ptr) }
        return String(cString: ptr)
    }

    private static func encodeJSON(_ obj: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj)
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func decode<T: Decodable>(_ type: T.Type, from json: String) -> T? {
        guard let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(T.self, from: data)
    }

    // MARK: - Documents, Formatting, Canonicalization, Merge & Semantic Diffs

    /// Parse a `.leaf` document into raw canonical JSON IR.
    public static func parseDocumentJSON(_ source: String) -> String {
        source.withCString { takeString(interleaf_parse_document($0)) }
    }

    /// Parse a `.leaf` document into a typed `LeafDocument`.
    public static func parseDocument(_ source: String) -> LeafDocument {
        decode(LeafDocument.self, from: parseDocumentJSON(source)) ?? .empty
    }

    /// Parse and merge multiple `.leaf` files into raw canonical JSON IR.
    public static func mergeDocumentsJSON(_ files: [(name: String, source: String)]) -> String {
        let payload = files.map { ["name": $0.name, "source": $0.source] }
        guard let json = encodeJSON(payload) else { return "" }
        return json.withCString { takeString(interleaf_merge_documents($0)) }
    }

    /// Parse and merge multiple `.leaf` files into a typed `LeafDocument`.
    public static func mergeDocuments(_ files: [(name: String, source: String)]) -> LeafDocument {
        decode(LeafDocument.self, from: mergeDocumentsJSON(files)) ?? .empty
    }

    public static func formatDocument(_ source: String) -> String {
        source.withCString { takeString(interleaf_format_document($0)) }
    }

    /// Format only the active scoped slice (chapter/book/view) while inheriting header defaults
    /// from `fullSource` and leaving out-of-scope blocks untouched.
    public static func formatScoped(
        fullSource: String,
        sliceText: String,
        mode: String = "recent"
    ) -> ScopedFormatResult {
        let out = applyMutation([
            "op": "formatScopedScript",
            "source": fullSource,
            "sliceText": sliceText,
            "mode": mode,
        ])
        return decode(ScopedFormatResult.self, from: out)
            ?? ScopedFormatResult(text: sliceText, changed: false, preserveLines: false, hasConvertDrafts: false)
    }

    public static func canonicalizeDocument(_ source: String) -> String {
        source.withCString { takeString(interleaf_canonicalize_document($0)) }
    }

    public static func safeCanonicalizeDocument(_ source: String) -> String {
        source.withCString { takeString(interleaf_safe_canonicalize_document($0)) }
    }

    public static func hasSemanticChanges(before: String, after: String) -> Bool {
        guard let json = encodeJSON(["before": before, "after": after]) else { return before != after }
        return json.withCString { takeString(interleaf_has_semantic_leaf_changes($0)) } == "1"
    }

    public static func prepareSemanticDiffPair(before: String, after: String) -> SemanticDiffPair {
        guard let json = encodeJSON(["before": before, "after": after]) else {
            return SemanticDiffPair(before: before, after: after)
        }
        let out = json.withCString { takeString(interleaf_prepare_semantic_leaf_diff_pair($0)) }
        return decode(SemanticDiffPair.self, from: out) ?? SemanticDiffPair(before: before, after: after)
    }

    public static func describeCommitJSON(before: String?, after: String, path: String = "study.leaf") -> String {
        var payload: [String: Any] = ["after": after, "path": path]
        if let before { payload["before"] = before }
        guard let json = encodeJSON(payload) else { return "{}" }
        return json.withCString { takeString(interleaf_describe_leaf_commit($0)) }
    }

    public static func describeCommit(before: String?, after: String, path: String = "study.leaf") -> CommitSummary {
        decode(CommitSummary.self, from: describeCommitJSON(before: before, after: after, path: path))
            ?? CommitSummary(hasChanges: false, isInitial: false, totalChanges: 0, subject: "", body: [], message: "")
    }

    public static func resolveCommitMessage(
        before: String?,
        after: String,
        message: String? = nil,
        path: String = "study.leaf",
        includeBody: Bool = false
    ) -> String {
        var payload: [String: Any] = [
            "after": after,
            "path": path,
            "includeBody": includeBody,
        ]
        if let before { payload["before"] = before }
        if let message { payload["message"] = message }
        guard let json = encodeJSON(payload) else { return "Update \(path)" }
        let out = json.withCString { takeString(interleaf_resolve_commit_message($0)) }
        return out.isEmpty ? "Update \(path)" : out
    }

    public static func serializeDocument(_ payload: [String: Any]) -> String {
        guard let json = encodeJSON(payload) else { return "" }
        return json.withCString { takeString(interleaf_serialize_document($0)) }
    }

    public static func orderDocument(_ source: String, mode: String = "recent") -> String {
        guard let json = encodeJSON(["source": source, "mode": mode]) else { return source }
        let out = json.withCString { takeString(interleaf_order_document($0)) }
        return out.isEmpty ? source : out
    }

    public static func combineDocuments(
        _ files: [(name: String, source: String)],
        extraTags: [String] = [],
        dedupe: Bool = true,
        order: String = "canonical"
    ) -> CombineResult {
        let payload: [String: Any] = [
            "files": files.map { ["name": $0.name, "source": $0.source] },
            "options": [
                "extraTags": extraTags,
                "dedupe": dedupe,
                "order": order,
            ],
        ]
        guard let json = encodeJSON(payload) else {
            return CombineResult(source: "", added: 0, skippedDuplicates: 0, filesMerged: 0)
        }
        let out = json.withCString { takeString(interleaf_combine_documents($0)) }
        return decode(CombineResult.self, from: out)
            ?? CombineResult(source: "", added: 0, skippedDuplicates: 0, filesMerged: 0)
    }

    public static func mergeForSync(
        local: String,
        remote: String,
        base: String? = nil
    ) -> SyncMergeResult {
        var payload: [String: Any] = [
            "localSource": local,
            "remoteSource": remote,
        ]
        if let base {
            payload["baseSource"] = base
        } else {
            payload["baseSource"] = NSNull()
        }
        guard let json = encodeJSON(payload) else {
            return SyncMergeResult(merged: local, changed: false, strategy: "fallback")
        }
        let out = json.withCString { takeString(interleaf_merge_leaf_for_sync($0)) }
        return decode(SyncMergeResult.self, from: out)
            ?? SyncMergeResult(merged: local, changed: false, strategy: "fallback")
    }

    // MARK: - Canon & References (v11n: eng, 85 books)

    public static let booksCatalog: [BookInfo] = {
        let out = takeString(interleaf_books_catalog())
        return decode([BookInfo].self, from: out) ?? []
    }()

    public static let engVerseCounts: [String: [Int]] = {
        let out = takeString(interleaf_eng_verse_counts())
        return decode([String: [Int]].self, from: out) ?? [:]
    }()

    public static func engMaxVerse(book: String, chapter: Int) -> Int? {
        guard let counts = engVerseCounts[book.uppercased()],
              chapter >= 1, chapter <= counts.count
        else { return nil }
        return counts[chapter - 1]
    }

    public static func parseRef(_ raw: String) -> ParsedRef? {
        let out = raw.withCString { takeString(interleaf_parse_ref($0)) }
        guard !out.isEmpty, out != "null" else { return nil }
        return decode(ParsedRef.self, from: out)
    }

    public static func expandRef(_ ref: String) -> [String] {
        let out = ref.withCString { takeString(interleaf_expand_ref($0)) }
        return decode([String].self, from: out) ?? []
    }

    public static func refInScope(_ ref: String, scope: String) -> Bool {
        guard let json = encodeJSON(["ref": ref, "scope": scope]) else { return false }
        return json.withCString { takeString(interleaf_ref_in_scope($0)) } == "1"
    }

    public static func humanRefLabel(_ ref: String) -> String {
        ref.withCString { takeString(interleaf_human_ref_label($0)) }
    }

    public static func normalizeTag(_ raw: String) -> String? {
        let out = raw.withCString { takeString(interleaf_normalize_tag($0)) }
        return out.isEmpty ? nil : out
    }

    public static func compareRefs(_ a: String, _ b: String) -> Int {
        guard let json = encodeJSON(["a": a, "b": b]) else { return 0 }
        let out = json.withCString { takeString(interleaf_compare_canonical_ref($0)) }
        let n = Int(out) ?? 0
        return n < 0 ? -1 : (n > 0 ? 1 : 0)
    }

    public static func buildVerseRange(anchor: String, focus: String) -> VerseRange {
        guard let json = encodeJSON(["anchor": anchor, "focus": focus]) else {
            return VerseRange(canonical: anchor, verses: [anchor])
        }
        let out = json.withCString { takeString(interleaf_build_verse_range($0)) }
        return decode(VerseRange.self, from: out) ?? VerseRange(canonical: anchor, verses: [anchor])
    }

    // MARK: - Corpus, Queries, Rules & Search

    @discardableResult
    public static func loadCorpusTSV(_ tsv: String) -> Int {
        let out = tsv.withCString { takeString(interleaf_load_corpus($0)) }
        return Int(out) ?? 0
    }

    @discardableResult
    public static func loadCorpus(_ verses: [CorpusVerse]) -> Int {
        let clean: (String) -> String = {
            $0.replacingOccurrences(of: "\t", with: " ")
                .replacingOccurrences(of: "\r", with: " ")
                .replacingOccurrences(of: "\n", with: " ")
        }
        let lines = verses.map { v in
            "\(clean(v.ref))\t\(clean(v.text))\t\(clean(v.kjv))\t\(v.strongs.joined(separator: ","))\t\(v.entities.joined(separator: "|"))"
        }
        return loadCorpusTSV(lines.joined(separator: "\n"))
    }

    public static func evaluateQueryJSON(
        _ query: String,
        source: String,
        activeTranslation: String = "BSB",
        includeComputedRules: Bool = false
    ) -> String {
        let payload: [String: Any] = [
            "query": query,
            "source": source,
            "activeTranslation": activeTranslation,
            "includeComputedRules": includeComputedRules,
        ]
        guard let json = encodeJSON(payload) else { return #"{"ok":false,"error":"Encoding error"}"# }
        return json.withCString { takeString(interleaf_evaluate_query($0)) }
    }

    public static func evaluateQueryJSON(
        _ query: String,
        files: [(name: String, source: String)],
        activeTranslation: String = "BSB",
        includeComputedRules: Bool = false
    ) -> String {
        let payload: [String: Any] = [
            "query": query,
            "files": files.map { ["name": $0.name, "source": $0.source] },
            "activeTranslation": activeTranslation,
            "includeComputedRules": includeComputedRules,
        ]
        guard let json = encodeJSON(payload) else { return #"{"ok":false,"error":"Encoding error"}"# }
        return json.withCString { takeString(interleaf_evaluate_query($0)) }
    }

    public static func evaluateRulesJSON(source: String, activeTranslation: String = "BSB") -> String {
        guard let json = encodeJSON(["source": source, "activeTranslation": activeTranslation]) else { return "[]" }
        return json.withCString { takeString(interleaf_evaluate_rules($0)) }
    }

    public static func applyTagRulesJSON(source: String, activeTranslation: String = "BSB") -> String {
        guard let json = encodeJSON(["source": source, "activeTranslation": activeTranslation]) else { return "{}" }
        return json.withCString { takeString(interleaf_apply_tag_rules($0)) }
    }

    public static func validateWhere(_ expr: String) -> String? {
        let out = expr.withCString { takeString(interleaf_validate_where($0)) }
        return out.isEmpty ? nil : out
    }

    public static func liftQuery(_ raw: String) -> String? {
        let out = raw.withCString { takeString(interleaf_lift_query($0)) }
        return out.isEmpty ? nil : out
    }

    public static func parseQueryPartsJSON(_ raw: String) -> String {
        raw.withCString { takeString(interleaf_parse_query_parts($0)) }
    }

    public static func guideQueryJSON(_ request: [String: Any]) -> String {
        guard let json = encodeJSON(request) else { return "{}" }
        return json.withCString { takeString(interleaf_guide_query($0)) }
    }

    @discardableResult
    public static func loadSearchPack(_ packJSON: String) -> SearchPackLoadResult {
        let out = packJSON.withCString { takeString(interleaf_load_search_pack($0)) }
        return decode(SearchPackLoadResult.self, from: out)
            ?? SearchPackLoadResult(ok: false, error: "Failed to decode search pack response")
    }

    @discardableResult
    public static func loadExtractPack(_ packJSON: String) -> SearchPackLoadResult {
        let out = packJSON.withCString { takeString(interleaf_load_extract_pack($0)) }
        return decode(SearchPackLoadResult.self, from: out)
            ?? SearchPackLoadResult(ok: false, error: "Failed to decode extract pack response")
    }

    public static func extractSpansJSON(_ text: String) -> String {
        text.withCString { takeString(interleaf_extract_spans($0)) }
    }

    public static func planCaptureJSON(_ inputJSON: String) -> String {
        inputJSON.withCString { takeString(interleaf_plan_capture($0)) }
    }

    public static func searchScripture(
        query: String,
        activeTranslation: String = "BSB",
        limit: Int = 10,
        ignoreBookHint: Bool = false
    ) -> ScriptureSearchResponse {
        let payload: [String: Any] = [
            "query": query,
            "activeTranslation": activeTranslation,
            "limit": max(1, min(limit, 50)),
            "ignoreBookHint": ignoreBookHint,
        ]
        guard let json = encodeJSON(payload) else { return .empty }
        let out = json.withCString { takeString(interleaf_search_scripture($0)) }
        return decode(ScriptureSearchResponse.self, from: out) ?? .empty
    }

    // MARK: - Mutations, IntelliSense, Phrase Matching, Proposals & Draft Conversion

    public static func applyMutation(_ payload: [String: Any]) -> String {
        guard let json = encodeJSON(payload) else {
            return (payload["source"] as? String) ?? ""
        }
        return json.withCString { takeString(interleaf_apply_mutation($0)) }
    }

    public static func completeLeaf(_ request: [String: Any]) -> IntelliSenseResult {
        guard let json = encodeJSON(request) else {
            return IntelliSenseResult(context: "none", label: "", items: [])
        }
        let out = json.withCString { takeString(interleaf_complete_leaf($0)) }
        return decode(IntelliSenseResult.self, from: out)
            ?? IntelliSenseResult(context: "none", label: "", items: [])
    }

    public static func findPhraseSpans(in text: String, quote: String, all: Bool = false) -> [PhraseSpan] {
        guard !text.isEmpty, !quote.isEmpty else { return [] }
        guard let json = encodeJSON(["text": text, "quote": quote, "all": all]) else { return [] }
        let out = json.withCString { takeString(interleaf_find_phrase_spans($0)) }
        guard !out.isEmpty, out != "[]" else { return [] }
        return decode([PhraseSpan].self, from: out) ?? []
    }

    public static func findPhraseSpan(in text: String, quote: String) -> PhraseSpan? {
        findPhraseSpans(in: text, quote: quote, all: false).first
    }

    public static func validateProposal(_ source: String) -> ProposalValidation {
        let out = source.withCString { takeString(interleaf_validate_proposal($0)) }
        return decode(ProposalValidation.self, from: out)
            ?? ProposalValidation(ok: false, kind: "validation_error", error: "Decode failed", diagnostics: [])
    }

    public static func convertDraftBlocks(
        source: String,
        activeTranslation: String = "BSB",
        today: String = "",
        hint: String = "",
        keepProse: Bool = false,
        headerSource: String? = nil,
        targetLine: Int? = nil,
        draftText: String? = nil,
        anchorRef: String? = nil,
        evidenceRefs: [ConvertEvidenceSelection] = [],
        humanAnchored: Bool = false,
        selectedArtifacts: [Int]? = nil,
        dateOverride: String? = nil
    ) -> ConvertDraftResult {
        var payload: [String: Any] = [
            "source": source,
            "activeTranslation": activeTranslation,
            "today": today,
            "hint": hint,
            "keepProse": keepProse,
        ]
        if let headerSource, !headerSource.isEmpty {
            payload["headerSource"] = headerSource
        }
        if let targetLine, targetLine > 0 {
            payload["targetLine"] = targetLine
        }
        if let draftText, !draftText.isEmpty {
            payload["draftText"] = draftText
        }
        if let anchorRef, !anchorRef.isEmpty {
            payload["anchorRef"] = anchorRef
        }
        if !evidenceRefs.isEmpty {
            payload["evidenceRefs"] = evidenceRefs.map { ["ref": $0.ref, "rel": $0.rel] }
        }
        if humanAnchored {
            payload["humanAnchored"] = true
        }
        if let selectedArtifacts {
            payload["selectedArtifacts"] = selectedArtifacts
        }
        if let dateOverride, !dateOverride.isEmpty {
            payload["dateOverride"] = dateOverride
        }
        guard let json = encodeJSON(payload) else {
            return ConvertDraftResult(
                source: source,
                preview: "",
                convertedBlocks: 0,
                convertedArtifacts: 0,
                remainingBlocks: 0,
                changed: false,
                hasElidedProse: false,
                paraphraseLinks: []
            )
        }
        let out = json.withCString { takeString(interleaf_convert_draft_blocks($0)) }
        return decode(ConvertDraftResult.self, from: out)
            ?? ConvertDraftResult(
                source: source,
                preview: "",
                convertedBlocks: 0,
                convertedArtifacts: 0,
                remainingBlocks: 0,
                changed: false,
                hasElidedProse: false,
                paraphraseLinks: []
            )
    }

    // MARK: - Layers, Atlas, Importers & Exporters

    @discardableResult
    public static func registerLayer(key: String, source: String) -> Bool {
        let raw = "\(key)\n\(source)"
        return raw.withCString { takeString(interleaf_register_layer($0)) } == "1"
    }

    public static func queryLayer(_ payload: [String: Any]) -> String {
        guard let json = encodeJSON(payload) else { return "" }
        return json.withCString { takeString(interleaf_query_layer($0)) }
    }

    public static func buildLeafAtlasJSON(_ input: String) -> String {
        input.withCString { takeString(interleaf_build_leaf_atlas($0)) }
    }

    public static func buildLeafAtlasJSON(_ payload: [String: Any]) -> String {
        guard let json = encodeJSON(payload) else { return "{}" }
        return buildLeafAtlasJSON(json)
    }

    public static func importToLeaf(content: String, options: [String: Any] = [:]) -> ImportResult {
        guard let json = encodeJSON(["content": content, "options": options]) else {
            return ImportResult(format: "unknown", source: "", importedMarks: 0, importedNotes: 0, importedXrefs: 0, importedReads: 0, skipped: 0, warnings: [])
        }
        let out = json.withCString { takeString(interleaf_import_to_leaf($0)) }
        return decode(ImportResult.self, from: out)
            ?? ImportResult(format: "unknown", source: "", importedMarks: 0, importedNotes: 0, importedXrefs: 0, importedReads: 0, skipped: 0, warnings: [])
    }

    public static func exportMarkdown(_ source: String, options: [String: Any] = [:]) -> String {
        guard let json = encodeJSON(["source": source, "options": options]) else { return "" }
        return json.withCString { takeString(interleaf_export_markdown($0)) }
    }

    public static func exportHTML(_ source: String, options: [String: Any] = [:]) -> String {
        guard let json = encodeJSON(["source": source, "options": options]) else { return "" }
        return json.withCString { takeString(interleaf_export_html($0)) }
    }

    public static func exportCSV(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_csv($0)) }
    }

    public static func exportJSON(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_json($0)) }
    }

    public static func extractLeafContainer(from data: Data) -> ContainerExtractResult {
        guard let json = encodeJSON(["bytesBase64": data.base64EncodedString()]) else {
            return ContainerExtractResult(ok: false, format: nil, leaf: nil, filename: nil, error: "Encoding error")
        }
        let out = json.withCString { takeString(interleaf_extract_leaf_container($0)) }
        return decode(ContainerExtractResult.self, from: out)
            ?? ContainerExtractResult(ok: false, format: nil, leaf: nil, filename: nil, error: "Decoding error")
    }

    public static func embedLeafContainer(
        _ leaf: String,
        in data: Data,
        filename: String? = nil
    ) -> ContainerEmbedResult {
        var payload: [String: Any] = [
            "bytesBase64": data.base64EncodedString(),
            "leaf": leaf,
        ]
        if let filename, !filename.isEmpty {
            payload["filename"] = filename
        }
        guard let json = encodeJSON(payload) else {
            return ContainerEmbedResult(ok: false, format: nil, data: nil, error: "Encoding error")
        }
        let out = json.withCString { takeString(interleaf_embed_leaf_container($0)) }
        struct Wire: Decodable {
            let ok: Bool
            let format: String?
            let bytesBase64: String?
            let error: String?
        }
        guard let wire = decode(Wire.self, from: out) else {
            return ContainerEmbedResult(ok: false, format: nil, data: nil, error: "Decoding error")
        }
        let decodedData = (wire.ok ? wire.bytesBase64.flatMap { Data(base64Encoded: $0) } : nil)
        return ContainerEmbedResult(ok: wire.ok, format: wire.format, data: decodedData, error: wire.error)
    }

    public static func engraveScriptureLabelJSON(_ payload: [String: Any]) -> String {
        guard let json = encodeJSON(payload) else { return #"{"ok":false,"error":"Encoding error"}"# }
        return json.withCString { takeString(interleaf_engrave_scripture_label($0)) }
    }
}

// MARK: - Public Value Models

public struct LeafDiagnostic: Codable, Sendable, Hashable {
    public let code: String
    public let severity: String
    public let line: Int
    public let message: String
}

public struct LeafHeader: Codable, Sendable, Hashable {
    public let title: String?
    public let v11n: String?
    public let by: String?
    public let date: String?
}

public struct LeafArtifactSummary: Codable, Sendable, Hashable {
    public let kind: String
    public let ref: String?
    public let line: Int
    public let tags: [String]?
}

public struct LeafDocument: Codable, Sendable, Hashable {
    public let header: LeafHeader
    public let artifacts: [LeafArtifactSummary]
    public let diagnostics: [LeafDiagnostic]

    public static let empty = LeafDocument(
        header: LeafHeader(title: nil, v11n: nil, by: nil, date: nil),
        artifacts: [],
        diagnostics: []
    )
}

public struct BookInfo: Codable, Sendable, Hashable {
    public let code: String
    public let name: String
    public let short: String
    public let aliases: [String]
    public let testament: String
    public let section: String
    public let sections: [String]
    public let chapters: Int
    public let order: Int
    public let catholicDc: Bool
}

public struct ParsedRef: Codable, Sendable, Hashable {
    public let book: String
    public let chapter: Int?
    public let verseStart: Int?
    public let endChapter: Int?
    public let verseEnd: Int?
    public let canonical: String
}

public struct VerseRange: Codable, Sendable, Hashable {
    public let canonical: String
    public let verses: [String]
}

public struct CorpusVerse: Sendable, Hashable {
    public let ref: String
    public let text: String
    public let kjv: String
    public let strongs: [String]
    public let entities: [String]

    public init(
        ref: String,
        text: String,
        kjv: String = "",
        strongs: [String] = [],
        entities: [String] = []
    ) {
        self.ref = ref
        self.text = text
        self.kjv = kjv
        self.strongs = strongs
        self.entities = entities
    }
}

public struct ScopedFormatResult: Codable, Sendable, Hashable {
    public let text: String
    public let changed: Bool
    public let preserveLines: Bool
    public let hasConvertDrafts: Bool
}

public struct ConvertParaphraseLink: Codable, Sendable, Hashable {
    public let fromRef: String
    public let toRef: String
    public let rel: String
    public let paraphrase: String

    public init(fromRef: String, toRef: String, rel: String, paraphrase: String) {
        self.fromRef = fromRef
        self.toRef = toRef
        self.rel = rel
        self.paraphrase = paraphrase
    }
}

public struct ConvertEvidenceCandidate: Codable, Sendable, Hashable {
    public let ref: String
    public let text: String
    public let reason: String
    public let kind: String

    public init(ref: String, text: String, reason: String, kind: String) {
        self.ref = ref
        self.text = text
        self.reason = reason
        self.kind = kind
    }
}

public struct ConvertFocusedDraft: Codable, Sendable, Hashable {
    public let line: Int
    public let endLine: Int
    public let text: String
    public let tags: [String]
    public let ownerRef: String?
    public let hint: String?
    public let date: String?

    public init(
        line: Int,
        endLine: Int,
        text: String,
        tags: [String],
        ownerRef: String? = nil,
        hint: String? = nil,
        date: String? = nil
    ) {
        self.line = line
        self.endLine = endLine
        self.text = text
        self.tags = tags
        self.ownerRef = ownerRef
        self.hint = hint
        self.date = date
    }
}

public struct ConvertEvidenceSelection: Codable, Sendable, Hashable {
    public let ref: String
    public let rel: String

    public init(ref: String, rel: String = "see") {
        self.ref = ref
        self.rel = rel
    }
}

public struct ConvertArtifactPreview: Codable, Sendable, Hashable, Identifiable {
    public let index: Int
    public let kind: String
    public let ref: String
    public let preview: String

    public var id: Int { index }

    public init(index: Int, kind: String, ref: String, preview: String) {
        self.index = index
        self.kind = kind
        self.ref = ref
        self.preview = preview
    }
}

public struct ConvertDraftResult: Codable, Sendable, Hashable {
    public let source: String
    public let preview: String
    public let convertedBlocks: Int
    public let convertedArtifacts: Int
    public let remainingBlocks: Int
    public let changed: Bool
    public let hasElidedProse: Bool
    public let paraphraseLinks: [ConvertParaphraseLink]
    public let evidenceCandidates: [ConvertEvidenceCandidate]
    public let focusedDraft: ConvertFocusedDraft?
    public let effectiveDate: String?
    public let artifacts: [ConvertArtifactPreview]

    public init(
        source: String,
        preview: String,
        convertedBlocks: Int,
        convertedArtifacts: Int,
        remainingBlocks: Int,
        changed: Bool,
        hasElidedProse: Bool,
        paraphraseLinks: [ConvertParaphraseLink] = [],
        evidenceCandidates: [ConvertEvidenceCandidate] = [],
        focusedDraft: ConvertFocusedDraft? = nil,
        effectiveDate: String? = nil,
        artifacts: [ConvertArtifactPreview] = []
    ) {
        self.source = source
        self.preview = preview
        self.convertedBlocks = convertedBlocks
        self.convertedArtifacts = convertedArtifacts
        self.remainingBlocks = remainingBlocks
        self.changed = changed
        self.hasElidedProse = hasElidedProse
        self.paraphraseLinks = paraphraseLinks
        self.evidenceCandidates = evidenceCandidates
        self.focusedDraft = focusedDraft
        self.effectiveDate = effectiveDate
        self.artifacts = artifacts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try c.decode(String.self, forKey: .source)
        preview = try c.decode(String.self, forKey: .preview)
        convertedBlocks = try c.decode(Int.self, forKey: .convertedBlocks)
        convertedArtifacts = try c.decode(Int.self, forKey: .convertedArtifacts)
        remainingBlocks = try c.decode(Int.self, forKey: .remainingBlocks)
        changed = try c.decode(Bool.self, forKey: .changed)
        hasElidedProse = try c.decode(Bool.self, forKey: .hasElidedProse)
        paraphraseLinks = try c.decodeIfPresent([ConvertParaphraseLink].self, forKey: .paraphraseLinks) ?? []
        evidenceCandidates = try c.decodeIfPresent([ConvertEvidenceCandidate].self, forKey: .evidenceCandidates) ?? []
        focusedDraft = try c.decodeIfPresent(ConvertFocusedDraft.self, forKey: .focusedDraft)
        effectiveDate = try c.decodeIfPresent(String.self, forKey: .effectiveDate)
        artifacts = try c.decodeIfPresent([ConvertArtifactPreview].self, forKey: .artifacts) ?? []
    }
}

public struct PhraseSpan: Codable, Sendable, Hashable {
    public let start: Int
    public let end: Int
}

public struct ProposalValidation: Codable, Sendable, Hashable {
    public let ok: Bool
    public let kind: String
    public let error: String?
    public let diagnostics: [LeafDiagnostic]
}

public struct SemanticDiffPair: Codable, Sendable, Hashable {
    public let before: String
    public let after: String
}

public struct CommitSummary: Codable, Sendable, Hashable {
    public let hasChanges: Bool
    public let isInitial: Bool
    public let totalChanges: Int
    public let subject: String
    public let body: [String]
    public let message: String
}

public struct CombineResult: Codable, Sendable, Hashable {
    public let source: String
    public let added: Int
    public let skippedDuplicates: Int
    public let filesMerged: Int
}

public struct SyncMergeResult: Codable, Sendable, Hashable {
    public let merged: String
    public let changed: Bool
    public let strategy: String
}

public struct ImportResult: Codable, Sendable, Hashable {
    public let format: String
    public let source: String
    public let importedMarks: Int
    public let importedNotes: Int
    public let importedXrefs: Int
    public let importedReads: Int
    public let skipped: Int
    public let warnings: [String]
}

public struct SearchPackLoadResult: Codable, Sendable, Hashable {
    public let ok: Bool
    public let error: String?
}

public struct ScriptureSearchHit: Codable, Sendable, Hashable, Identifiable {
    public var id: String { ref }
    public let idx: Int
    public let ref: String
    public let book: String
    public let chapter: Int
    public let verse: Int
    public let text: String
    public let score: Double
    public let pop: Int
}

public struct ScriptureSearchResponse: Codable, Sendable, Hashable {
    public let ok: Bool
    public let packLoaded: Bool
    public let bareBook: Bool
    public let bookHint: [String]?
    public let chapterHint: Int?
    public let snapped: [String]
    public let results: [ScriptureSearchHit]

    public static let empty = ScriptureSearchResponse(
        ok: false,
        packLoaded: false,
        bareBook: false,
        bookHint: nil,
        chapterHint: nil,
        snapped: [],
        results: []
    )
}

public struct IntelliSenseItem: Codable, Sendable, Hashable {
    public let label: String
    public let insertText: String
    public let detail: String
    public let kind: String
    public let styleName: String?
    public let replaceStart: Int
    public let replaceEnd: Int
    public let caretOffset: Int
    public let chain: Bool
}

public struct IntelliSenseResult: Codable, Sendable, Hashable {
    public let context: String
    public let label: String
    public let items: [IntelliSenseItem]
    public let searchQuery: String?

    public init(
        context: String,
        label: String,
        items: [IntelliSenseItem],
        searchQuery: String? = nil
    ) {
        self.context = context
        self.label = label
        self.items = items
        self.searchQuery = searchQuery
    }
}

public struct ContainerExtractResult: Codable, Sendable, Hashable {
    public let ok: Bool
    public let format: String?
    public let leaf: String?
    public let filename: String?
    public let error: String?
}

public struct ContainerEmbedResult: Sendable, Hashable {
    public let ok: Bool
    public let format: String?
    public let data: Data?
    public let error: String?
}
