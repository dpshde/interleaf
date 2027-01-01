import Foundation
import InterleafCoreFFI

/// Thread-safe Swift bridge into the zero-dependency Rust `interleaf-core` and `interleaf-import` engine.
enum InterleafFFI {
    private struct PhraseSpanCacheKey: Hashable {
        let text: String
        let quote: String
        let all: Bool
    }

    private struct DocQueryPayload: Encodable {
        let query: String
        let doc: ParsedDocument
        let activeTranslation: String
        let includeComputedRules: Bool
    }

    private struct DocRulesPayload: Encodable {
        let doc: ParsedDocument
        let activeTranslation: String
    }

    private struct DocMutationPayload: Encodable {
        let op: String
        let doc: ParsedDocument
        let ref: String
    }

    private static let decoder = JSONDecoder()
    private static let encoder = JSONEncoder()
    private static let syncLock = NSLock()
    private static let phraseCacheLock = NSLock()
    nonisolated(unsafe) private static var lastCorpusSig = ""
    nonisolated(unsafe) private static var lastCorpusRevision: Int = -1
    nonisolated(unsafe) private static var lastCorpusCount: Int = -1
    nonisolated(unsafe) private static var searchPackLoaded = false
    nonisolated(unsafe) private static var phraseSpanCache: [PhraseSpanCacheKey: [CorePhraseSpan]] = [:]

    private static func takeString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "" }
        defer { interleaf_free_string(ptr) }
        return String(cString: ptr)
    }

    private static func encodeJSON(_ obj: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func encodeCodableJSON<T: Encodable>(_ value: T) -> String? {
        guard let data = try? encoder.encode(value) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - Parse, Merge, Format & Order

    static func parseDocument(_ source: String) -> ParsedDocument {
        let json = source.withCString { takeString(interleaf_parse_document($0)) }
        guard let data = json.data(using: .utf8),
              let doc = try? decoder.decode(ParsedDocument.self, from: data)
        else {
            return .empty
        }
        return doc
    }

    static func mergeDocuments(_ files: [(name: String, source: String)]) -> ParsedDocument {
        let payload = files.map { ["name": $0.name, "source": $0.source] }
        guard let jsonStr = encodeJSON(payload) else { return .empty }
        let out = jsonStr.withCString { takeString(interleaf_merge_documents($0)) }
        guard let data = out.data(using: .utf8),
              let doc = try? decoder.decode(ParsedDocument.self, from: data)
        else {
            return .empty
        }
        return doc
    }

    static func formatDocument(_ source: String) -> String {
        source.withCString { takeString(interleaf_format_document($0)) }
    }

    nonisolated static func serializeDocument(_ payload: [String: Any]) -> String {
        guard let jsonStr = encodeJSON(payload) else { return "" }
        return jsonStr.withCString { takeString(interleaf_serialize_document($0)) }
    }

    nonisolated static func serializeDocument(_ doc: ParsedDocument) -> String {
        guard let data = try? JSONEncoder().encode(doc),
              let jsonStr = String(data: data, encoding: .utf8)
        else {
            return ""
        }
        return jsonStr.withCString { takeString(interleaf_serialize_document($0)) }
    }

    struct LeafSyncMergeResult: Codable, Sendable {
        let merged: String
        let changed: Bool
        let strategy: String
    }

    static func mergeLeafForSync(local: String, remote: String, base: String?) -> LeafSyncMergeResult {
        var payload: [String: Any] = [
            "localSource": local,
            "remoteSource": remote,
        ]
        if let base {
            payload["baseSource"] = base
        } else {
            payload["baseSource"] = NSNull()
        }
        guard let str = encodeJSON(payload) else {
            return LeafSyncMergeResult(merged: remote, changed: remote != local, strategy: "fast-forward-remote")
        }
        let out = str.withCString { takeString(interleaf_merge_leaf_for_sync($0)) }
        guard let data = out.data(using: .utf8),
              let decoded = try? decoder.decode(LeafSyncMergeResult.self, from: data)
        else {
            return LeafSyncMergeResult(merged: remote, changed: remote != local, strategy: "fast-forward-remote")
        }
        return decoded
    }

    static func hasSemanticLeafChanges(before: String, after: String) -> Bool {
        if before == after { return false }
        guard let str = encodeJSON(["before": before, "after": after]) else { return true }
        return str.withCString { takeString(interleaf_has_semantic_leaf_changes($0)) } == "1"
    }

    struct SemanticDiffPair: Codable, Sendable {
        let before: String
        let after: String
    }

    static func prepareSemanticLeafDiffPair(before: String, after: String) -> (before: String, after: String) {
        guard let str = encodeJSON(["before": before, "after": after]) else {
            return (before, after)
        }
        let out = str.withCString { takeString(interleaf_prepare_semantic_leaf_diff_pair($0)) }
        guard let data = out.data(using: .utf8),
              let pair = try? decoder.decode(SemanticDiffPair.self, from: data)
        else {
            return (before, after)
        }
        return (pair.before, pair.after)
    }

    static func resolveCommitMessage(
        before: String?,
        after: String,
        explicitMessage: String? = nil,
        path: String = "study.leaf",
        includeBody: Bool = false
    ) -> String {
        var payload: [String: Any] = [
            "after": after,
            "path": path,
            "includeBody": includeBody,
        ]
        if let before { payload["before"] = before }
        if let explicitMessage { payload["message"] = explicitMessage }
        guard let str = encodeJSON(payload) else {
            let trimmed = explicitMessage?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return trimmed.isEmpty ? "Update \(path)" : trimmed
        }
        let out = str.withCString { takeString(interleaf_resolve_commit_message($0)) }
        return out.isEmpty ? "Update \(path)" : out
    }

    static func orderDocument(_ source: String, mode: OrderMode) -> String {
        let payload: [String: Any] = [
            "source": source,
            "mode": mode.rawValue,
        ]
        guard let str = encodeJSON(payload) else { return source }
        let out = str.withCString { takeString(interleaf_order_document($0)) }
        return out.isEmpty ? source : out
    }

    // MARK: - Corpus, Queries & Rules

    static func markCorpusRevisionSynced(_ corpusRevision: Int, verseCount: Int) {
        syncLock.lock()
        if !lastCorpusSig.isEmpty && lastCorpusCount == verseCount {
            lastCorpusRevision = corpusRevision
        }
        syncLock.unlock()
    }

    static func ensureCorpusSynced(_ verses: [VerseEntry], corpusRevision: Int? = nil) {
        if let rev = corpusRevision {
            syncLock.lock()
            let hit = (rev == lastCorpusRevision && verses.count == lastCorpusCount && !lastCorpusSig.isEmpty)
            syncLock.unlock()
            if hit { return }
        }

        var kjvCount = 0
        var strongsTotal = 0
        var entitiesTotal = 0
        for v in verses {
            if !v.kjv.isEmpty { kjvCount += 1 }
            strongsTotal += v.strongs.count
            entitiesTotal += v.entities.count
        }
        let sig = "\(verses.count):\(verses.first?.ref ?? ""):\(verses.last?.ref ?? ""):\(kjvCount):\(strongsTotal):\(entitiesTotal)"

        syncLock.lock()
        defer { syncLock.unlock() }
        if sig == lastCorpusSig {
            lastCorpusCount = verses.count
            if let rev = corpusRevision {
                lastCorpusRevision = rev
            }
            return
        }

        if verses.isEmpty {
            _ = "".withCString { takeString(interleaf_load_corpus($0)) }
            lastCorpusSig = sig
            lastCorpusCount = 0
            if let rev = corpusRevision {
                lastCorpusRevision = rev
            }
            return
        }

        var lines: [String] = []
        lines.reserveCapacity(verses.count)
        for v in verses {
            let bsb = v.bsb.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ")
            let kjv = v.kjv.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ")
            let strongs = v.strongs.joined(separator: ",")
            let entities = v.entities.joined(separator: "|")
            lines.append("\(v.ref)\t\(bsb)\t\(kjv)\t\(strongs)\t\(entities)")
        }
        let tsv = lines.joined(separator: "\n")
        _ = tsv.withCString { takeString(interleaf_load_corpus($0)) }
        lastCorpusSig = sig
        lastCorpusCount = verses.count
        if let rev = corpusRevision {
            lastCorpusRevision = rev
        } else {
            lastCorpusRevision = -1
        }
    }

    static func evaluateQuery(
        _ query: String,
        files: [(name: String, source: String)],
        activeTranslation: BibleTranslation = .bsb,
        includeComputedRules: Bool = true
    ) -> CoreQueryResult {
        let payload: [String: Any] = [
            "query": query,
            "files": files.map { ["name": $0.name, "source": $0.source] },
            "activeTranslation": activeTranslation.rawValue,
            "includeComputedRules": includeComputedRules,
        ]
        guard let str = encodeJSON(payload) else {
            return CoreQueryResult(ok: false, error: "Encoding error", hint: nil, hintQuery: nil, target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        let out = str.withCString { takeString(interleaf_evaluate_query($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreQueryResult.self, from: outData)
        else {
            return CoreQueryResult(ok: false, error: "Decode error", hint: nil, hintQuery: nil, target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        return res
    }

    static func evaluateQuery(
        _ query: String,
        doc: ParsedDocument,
        verses: [VerseEntry],
        activeTranslation: BibleTranslation = .bsb,
        includeComputedRules: Bool = false,
        corpusRevision: Int? = nil
    ) -> CoreQueryResult {
        ensureCorpusSynced(verses, corpusRevision: corpusRevision)
        guard let str = encodeCodableJSON(DocQueryPayload(
            query: query,
            doc: doc,
            activeTranslation: activeTranslation.rawValue,
            includeComputedRules: includeComputedRules
        )) else {
            return CoreQueryResult(ok: false, error: "Encoding error", hint: nil, hintQuery: nil, target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        let out = str.withCString { takeString(interleaf_evaluate_query($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreQueryResult.self, from: outData)
        else {
            return CoreQueryResult(ok: false, error: "Decode error", hint: nil, hintQuery: nil, target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        return res
    }

    static func evaluateRules(
        doc: ParsedDocument,
        verses: [VerseEntry],
        translation: BibleTranslation,
        corpusRevision: Int? = nil
    ) -> [MarkArtifact] {
        guard !doc.rules.isEmpty, !verses.isEmpty else { return [] }
        ensureCorpusSynced(verses, corpusRevision: corpusRevision)
        guard let str = encodeCodableJSON(DocRulesPayload(
            doc: doc,
            activeTranslation: translation.rawValue
        )) else {
            return []
        }
        let out = str.withCString { takeString(interleaf_evaluate_rules($0)) }
        guard let data = out.data(using: .utf8),
              let marks = try? decoder.decode([MarkArtifact].self, from: data)
        else {
            return []
        }
        return marks
    }

    static func applyTagRules(
        doc: ParsedDocument,
        verses: [VerseEntry],
        translation: BibleTranslation,
        corpusRevision: Int? = nil
    ) -> ParsedDocument {
        guard doc.rules.contains(where: { !$0.applyTags.isEmpty }) else { return doc }
        ensureCorpusSynced(verses, corpusRevision: corpusRevision)
        guard let str = encodeCodableJSON(DocRulesPayload(
            doc: doc,
            activeTranslation: translation.rawValue
        )) else {
            return doc
        }
        let out = str.withCString { takeString(interleaf_apply_tag_rules($0)) }
        guard let data = out.data(using: .utf8),
              let tagged = try? decoder.decode(ParsedDocument.self, from: data)
        else {
            return doc
        }
        return tagged
    }

    static func liftQuery(_ raw: String) -> String? {
        let lifted = raw.withCString { takeString(interleaf_lift_query($0)) }
        return lifted.isEmpty ? nil : lifted
    }

    static func parseQueryParts(_ raw: String) -> CoreQueryParts {
        let out = raw.withCString { takeString(interleaf_parse_query_parts($0)) }
        guard let data = out.data(using: .utf8),
              let parsed = try? decoder.decode(CoreQueryParts.self, from: data)
        else {
            return .empty
        }
        return parsed
    }

    static func guideQuery(
        _ query: String,
        error: String? = nil,
        activeActor: String = "human:reader",
        tags: [String] = [],
        strongs: [[String: String]] = []
    ) -> CoreQueryGuideResult {
        var payload: [String: Any] = [
            "query": query,
            "activeActor": activeActor,
            "tags": tags,
            "strongs": strongs,
        ]
        if let error, !error.isEmpty {
            payload["error"] = error
        }
        guard let str = encodeJSON(payload) else {
            return CoreQueryGuideResult(
                tone: "suggestion",
                message: "Try a filter below, or open Filter to build one step by step.",
                chips: [],
                showFilterTip: true,
                normalized: nil,
                lifted: nil
            )
        }
        let out = str.withCString { takeString(interleaf_guide_query($0)) }
        guard let data = out.data(using: .utf8),
              let parsed = try? decoder.decode(CoreQueryGuideResult.self, from: data)
        else {
            return CoreQueryGuideResult(
                tone: "suggestion",
                message: "Try a filter below, or open Filter to build one step by step.",
                chips: [],
                showFilterTip: true,
                normalized: nil,
                lifted: nil
            )
        }
        return parsed
    }

    // MARK: - Canonical Books, References & Mutations

    struct BooksCatalogRow: Codable, Sendable {
        let code: String
        let name: String
        let aliases: [String]
        let testament: Testament
        let section: String
        let sections: [String]
        let chapters: Int
        let order: Int
        let catholicDc: Bool
    }

    struct VerseRangeResponse: Codable, Sendable {
        let canonical: String
        let verses: [String]
    }

    struct ScopedSliceResponse: Codable, Sendable {
        let text: String
        let lineMap: [Int?]
        let blockCount: Int
    }

    static let booksCatalog: [BooksCatalogRow] = {
        let json = takeString(interleaf_books_catalog())
        guard let data = json.data(using: .utf8),
              let rows = try? JSONDecoder().decode([BooksCatalogRow].self, from: data)
        else {
            return []
        }
        return rows
    }()

    static let engVerseCounts: [String: [Int]] = {
        let json = takeString(interleaf_eng_verse_counts())
        guard let data = json.data(using: .utf8),
              let map = try? JSONDecoder().decode([String: [Int]].self, from: data)
        else {
            return [:]
        }
        return map
    }()

    static func parseRef(_ raw: String) -> ParsedRef? {
        let json = raw.withCString { takeString(interleaf_parse_ref($0)) }
        guard json != "null", !json.isEmpty, let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(ParsedRef.self, from: data)
    }

    static func expandRef(_ ref: String) -> [String] {
        let json = ref.withCString { takeString(interleaf_expand_ref($0)) }
        guard let data = json.data(using: .utf8),
              let verses = try? decoder.decode([String].self, from: data)
        else {
            return []
        }
        return verses
    }

    static func refInScope(_ ref: String, scope: String) -> Bool {
        guard let str = encodeJSON(["ref": ref, "scope": scope]) else { return false }
        return str.withCString { takeString(interleaf_ref_in_scope($0)) } == "1"
    }

    static func humanRefLabel(_ ref: String) -> String {
        let out = ref.withCString { takeString(interleaf_human_ref_label($0)) }
        return out.isEmpty ? ref : out
    }

    static func buildVerseRange(anchor: String, focus: String) -> (canonical: String, verses: [String]) {
        guard let str = encodeJSON(["anchor": anchor, "focus": focus]) else {
            return (anchor, [anchor])
        }
        let json = str.withCString { takeString(interleaf_build_verse_range($0)) }
        guard let data = json.data(using: .utf8),
              let res = try? decoder.decode(VerseRangeResponse.self, from: data)
        else {
            return (anchor, [anchor])
        }
        return (res.canonical, res.verses)
    }

    static func applyMutation(_ payload: [String: Any]) -> String {
        guard let str = encodeJSON(payload) else {
            return (payload["source"] as? String) ?? ""
        }
        return str.withCString { takeString(interleaf_apply_mutation($0)) }
    }

    static func sliceSelectedArtifacts(
        source: String,
        lines: [Int],
        extraTags: [String] = []
    ) -> String {
        guard !lines.isEmpty else { return "" }
        return applyMutation([
            "op": "sliceSelectedArtifacts",
            "source": source,
            "lines": lines,
            "extraTags": extraTags,
        ])
    }

    static func applyDocMutation(op: String, doc: ParsedDocument, ref: String) -> String {
        guard let str = encodeCodableJSON(DocMutationPayload(op: op, doc: doc, ref: ref)) else {
            return "[]"
        }
        return str.withCString { takeString(interleaf_apply_mutation($0)) }
    }

    @discardableResult
    static func registerLayer(key: String, source: String) -> Bool {
        let raw = "\(key)\n\(source)"
        return raw.withCString { takeString(interleaf_register_layer($0)) } == "1"
    }

    static func queryLayer(_ payload: [String: Any]) -> String {
        guard let str = encodeJSON(payload) else { return "" }
        return str.withCString { takeString(interleaf_query_layer($0)) }
    }

    // MARK: - Workspace Combine, Import & Export

    static func combineDocuments(
        _ files: [(name: String, source: String)],
        extraTags: [String] = [],
        dedupe: Bool = true,
        order: String = "canonical"
    ) -> CombineDocumentsResult {
        let payload: [String: Any] = [
            "files": files.map { ["name": $0.name, "source": $0.source] },
            "options": [
                "extraTags": extraTags,
                "dedupe": dedupe,
                "order": order,
            ],
        ]
        guard let str = encodeJSON(payload) else {
            return CombineDocumentsResult(source: "", added: 0, skippedDuplicates: 0, filesMerged: 0)
        }
        let out = str.withCString { takeString(interleaf_combine_documents($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CombineDocumentsResult.self, from: outData)
        else {
            return CombineDocumentsResult(source: "", added: 0, skippedDuplicates: 0, filesMerged: 0)
        }
        return res
    }

    static func importToLeaf(content: String, filename: String?, by: String) -> ImportLeafResult {
        var opts: [String: Any] = ["by": by]
        if let filename { opts["filename"] = filename }
        let payload: [String: Any] = ["content": content, "options": opts]
        guard let str = encodeJSON(payload) else {
            return ImportLeafResult(format: "unknown", source: "", importedMarks: 0, importedNotes: 0, importedXrefs: 0, importedReads: 0, skipped: 0, warnings: ["Failed to serialize import payload"])
        }
        let out = str.withCString { takeString(interleaf_import_to_leaf($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(ImportLeafResult.self, from: outData)
        else {
            return ImportLeafResult(format: "unknown", source: "", importedMarks: 0, importedNotes: 0, importedXrefs: 0, importedReads: 0, skipped: 0, warnings: ["Failed to decode import result"])
        }
        return res
    }

    static func exportMarkdown(_ source: String, wikilinks: Bool) -> String {
        let payload: [String: Any] = [
            "source": source,
            "options": [
                "wikilinks": wikilinks,
                "includeFrontmatter": wikilinks,
                "includeRules": true,
            ],
        ]
        guard let str = encodeJSON(payload) else { return "" }
        return str.withCString { takeString(interleaf_export_markdown($0)) }
    }

    static func exportHTML(_ source: String) -> String {
        let payload: [String: Any] = [
            "source": source,
            "options": ["includeRules": true],
        ]
        guard let str = encodeJSON(payload) else { return "" }
        return str.withCString { takeString(interleaf_export_html($0)) }
    }

    static func exportCSV(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_csv($0)) }
    }

    static func exportJSON(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_json($0)) }
    }

    // MARK: - Zero-ML v6-Det Scripture Search

    nonisolated static var isSearchPackLoaded: Bool {
        syncLock.lock()
        defer { syncLock.unlock() }
        return searchPackLoaded
    }

    @discardableResult
    nonisolated static func loadSearchPack(_ packJson: String) -> Bool {
        let out = packJson.withCString { takeString(interleaf_load_search_pack($0)) }
        let ok = out.contains("\"ok\":true")
        if ok {
            syncLock.lock()
            searchPackLoaded = !packJson.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            syncLock.unlock()
        }
        return ok
    }

    nonisolated static func searchScripture(
        query: String,
        verses: [VerseEntry],
        activeTranslation: BibleTranslation = .bsb,
        limit: Int = 24,
        ignoreBookHint: Bool = false,
        corpusRevision: Int? = nil
    ) -> CoreScriptureSearchResponse {
        ensureCorpusSynced(verses, corpusRevision: corpusRevision)
        let payload: [String: Any] = [
            "query": query,
            "activeTranslation": activeTranslation.rawValue,
            "limit": max(1, min(limit, 50)),
            "ignoreBookHint": ignoreBookHint,
        ]
        guard let str = encodeJSON(payload) else {
            return .empty
        }
        let out = str.withCString { takeString(interleaf_search_scripture($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreScriptureSearchResponse.self, from: outData)
        else {
            return .empty
        }
        return res
    }

    nonisolated static func completeLeaf(
        mode: String,
        text: String,
        cursor: Int,
        manual: Bool = false,
        scope: String? = nil,
        verseRef: String? = nil,
        currentChapter: String? = nil,
        todayIso: String? = nil,
        activeActor: String? = nil,
        source: String? = nil,
        provider: [String: Any]? = nil
    ) -> LeafIntelliSenseResult {
        var payload: [String: Any] = [
            "mode": mode,
            "text": text,
            "cursor": max(0, cursor),
            "manual": manual,
        ]
        if let scope, !scope.isEmpty { payload["scope"] = scope }
        if let verseRef, !verseRef.isEmpty { payload["verseRef"] = verseRef }
        if let currentChapter, !currentChapter.isEmpty { payload["currentChapter"] = currentChapter }
        if let todayIso, !todayIso.isEmpty { payload["todayIso"] = todayIso }
        if let activeActor, !activeActor.isEmpty { payload["activeActor"] = activeActor }
        if let source, !source.isEmpty { payload["source"] = source }
        if let provider, !provider.isEmpty { payload["provider"] = provider }
        guard let str = encodeJSON(payload) else {
            return LeafIntelliSenseResult(context: "none", label: "", items: [])
        }
        let out = str.withCString { takeString(interleaf_complete_leaf($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(LeafIntelliSenseResult.self, from: outData)
        else {
            return LeafIntelliSenseResult(context: "none", label: "", items: [])
        }
        return res
    }

    nonisolated static func findPhraseSpans(
        in text: String,
        quote: String,
        all: Bool = false
    ) -> [CorePhraseSpan] {
        guard !text.isEmpty, !quote.isEmpty else { return [] }
        let key = PhraseSpanCacheKey(text: text, quote: quote, all: all)
        phraseCacheLock.lock()
        if let hit = phraseSpanCache[key] {
            phraseCacheLock.unlock()
            return hit
        }
        phraseCacheLock.unlock()

        let payload: [String: Any] = [
            "text": text,
            "quote": quote,
            "all": all,
        ]
        guard let str = encodeJSON(payload) else { return [] }
        let out = str.withCString { takeString(interleaf_find_phrase_spans($0)) }
        let spans: [CorePhraseSpan]
        if !out.isEmpty, out != "[]",
           let outData = out.data(using: .utf8),
           let decoded = try? decoder.decode([CorePhraseSpan].self, from: outData) {
            spans = decoded
        } else {
            spans = []
        }
        phraseCacheLock.lock()
        if phraseSpanCache.count >= 4_096 {
            phraseSpanCache.removeAll(keepingCapacity: true)
        }
        phraseSpanCache[key] = spans
        phraseCacheLock.unlock()
        return spans
    }

    nonisolated static func findPhraseSpan(in text: String, quote: String) -> CorePhraseSpan? {
        findPhraseSpans(in: text, quote: quote, all: false).first
    }

    nonisolated static func validateProposal(_ source: String) -> CoreProposalValidation {
        let out = source.withCString { takeString(interleaf_validate_proposal($0)) }
        guard let data = out.data(using: .utf8),
              let res = try? decoder.decode(CoreProposalValidation.self, from: data)
        else {
            return CoreProposalValidation(ok: false, kind: "validation_error", error: "Failed to decode proposal validation", diagnostics: [])
        }
        return res
    }

    nonisolated static func stageDraft(
        source: String,
        text: String,
        tags: [String] = [],
        hint: String? = nil,
        actor: String = "human:reader",
        date: String? = nil
    ) -> String {
        var payload: [String: Any] = [
            "op": "stageDraft",
            "source": source,
            "text": text,
            "actor": actor,
        ]
        if !tags.isEmpty {
            payload["tags"] = tags
        }
        if let hint, !hint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["hint"] = hint
        }
        if let date, !date.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["date"] = date
        }
        guard let str = encodeJSON(payload) else { return source }
        let out = str.withCString { takeString(interleaf_apply_mutation($0)) }
        return out.isEmpty ? source : out
    }

    nonisolated static func convertDraftBlocks(
        source: String,
        activeTranslation: String = "BSB",
        today: String = "",
        hint: String = "",
        keepProse: Bool = false,
        headerSource: String? = nil,
        targetLine: Int? = nil,
        draftText: String? = nil,
        anchorRef: String? = nil,
        evidenceRefs: [CoreConvertEvidenceSelection] = [],
        humanAnchored: Bool = false,
        selectedArtifacts: [Int]? = nil,
        dateOverride: String? = nil
    ) -> CoreConvertDraftResult {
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
        if let draftText, !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["draftText"] = draftText
        }
        if let anchorRef, !anchorRef.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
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
        if let dateOverride, !dateOverride.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["dateOverride"] = dateOverride.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let str = encodeJSON(payload) else {
            return CoreConvertDraftResult(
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
        let out = str.withCString { takeString(interleaf_convert_draft_blocks($0)) }
        guard let data = out.data(using: .utf8),
              let res = try? decoder.decode(CoreConvertDraftResult.self, from: data)
        else {
            return CoreConvertDraftResult(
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
        return res
    }

    @discardableResult
    nonisolated static func loadExtractPack(_ packJSON: String) -> Bool {
        let out = packJSON.withCString { takeString(interleaf_load_extract_pack($0)) }
        return out.contains("\"ok\":true")
    }

    nonisolated static func extractSpansJSON(_ text: String) -> String {
        text.withCString { takeString(interleaf_extract_spans($0)) }
    }

    nonisolated static func planCaptureJSON(_ inputJSON: String) -> String {
        inputJSON.withCString { takeString(interleaf_plan_capture($0)) }
    }

    nonisolated static func extractLeafContainer(from data: Data) -> CoreContainerExtractResult {
        guard !data.isEmpty,
              let str = encodeJSON(["bytesBase64": data.base64EncodedString()])
        else {
            return CoreContainerExtractResult(ok: true, format: nil, leaf: nil, filename: nil, error: nil)
        }
        let out = str.withCString { takeString(interleaf_extract_leaf_container($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreContainerExtractResult.self, from: outData)
        else {
            return CoreContainerExtractResult(ok: false, format: nil, leaf: nil, filename: nil, error: "Failed to decode container extract result")
        }
        return res
    }

    nonisolated static func embedLeafContainer(
        _ leaf: String,
        in data: Data,
        filename: String? = nil
    ) -> CoreContainerEmbedResult {
        var payload: [String: Any] = [
            "bytesBase64": data.base64EncodedString(),
            "leaf": leaf,
        ]
        if let filename, !filename.isEmpty {
            payload["filename"] = filename
        }
        guard let str = encodeJSON(payload) else {
            return CoreContainerEmbedResult(ok: false, format: nil, data: nil, error: "Failed to encode container embed payload")
        }
        let out = str.withCString { takeString(interleaf_embed_leaf_container($0)) }
        struct Wire: Decodable {
            let ok: Bool
            let format: String?
            let bytesBase64: String?
            let error: String?
        }
        guard let outData = out.data(using: .utf8),
              let wire = try? decoder.decode(Wire.self, from: outData)
        else {
            return CoreContainerEmbedResult(ok: false, format: nil, data: nil, error: "Failed to decode container embed result")
        }
        let decoded = wire.ok ? wire.bytesBase64.flatMap { Data(base64Encoded: $0) } : nil
        return CoreContainerEmbedResult(ok: wire.ok, format: wire.format, data: decoded, error: wire.error)
    }

    struct CoreScriptureLabelSvgResult: Codable, Sendable, Hashable {
        let ok: Bool
        let svg: String?
        let width: Int?
        let height: Int?
        let svgBytes: Int?
        let error: String?
    }

    nonisolated static func engraveScriptureLabelSvg(
        source: String,
        titleOverride: String,
        scopeLabel: String,
        theme: String,
        embed: Bool
    ) -> CoreScriptureLabelSvgResult {
        let payload: [String: Any] = [
            "format": "svg",
            "source": source,
            "titleOverride": titleOverride,
            "scopeLabel": scopeLabel,
            "theme": theme,
            "embed": embed,
        ]
        guard let str = encodeJSON(payload) else {
            return CoreScriptureLabelSvgResult(ok: false, svg: nil, width: nil, height: nil, svgBytes: nil, error: "Failed to encode Scripture Label request")
        }
        let out = str.withCString { takeString(interleaf_engrave_scripture_label($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreScriptureLabelSvgResult.self, from: outData)
        else {
            return CoreScriptureLabelSvgResult(ok: false, svg: nil, width: nil, height: nil, svgBytes: nil, error: "Failed to decode Scripture Label SVG response")
        }
        return res
    }

    nonisolated static func engraveScriptureLabelJSON(
        source: String,
        titleOverride: String,
        scopeLabel: String
    ) -> String {
        let payload: [String: Any] = [
            "format": "json",
            "source": source,
            "titleOverride": titleOverride,
            "scopeLabel": scopeLabel,
        ]
        guard let str = encodeJSON(payload) else { return "" }
        return str.withCString { takeString(interleaf_engrave_scripture_label($0)) }
    }

    struct ScopedFormatResponse: Codable, Sendable, Hashable {
        let text: String
        let changed: Bool
        let preserveLines: Bool
        let hasConvertDrafts: Bool
    }
}

struct CoreConvertParaphraseLink: Codable, Sendable, Hashable, Identifiable {
    let fromRef: String
    let toRef: String
    let rel: String
    let paraphrase: String

    var id: String { "\(fromRef)->\(toRef):\(paraphrase)" }
}

struct CoreConvertEvidenceCandidate: Codable, Sendable, Hashable, Identifiable {
    let ref: String
    let text: String
    let reason: String
    let kind: String

    var id: String { "\(kind):\(ref)" }
}

struct CoreConvertFocusedDraft: Codable, Sendable, Hashable {
    let line: Int
    let endLine: Int
    let text: String
    let tags: [String]
    let ownerRef: String?
    let hint: String?
    let date: String?

    init(
        line: Int,
        endLine: Int,
        text: String,
        tags: [String],
        ownerRef: String?,
        hint: String?,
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

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        line = try c.decode(Int.self, forKey: .line)
        endLine = try c.decode(Int.self, forKey: .endLine)
        text = try c.decode(String.self, forKey: .text)
        tags = try c.decodeIfPresent([String].self, forKey: .tags) ?? []
        ownerRef = try c.decodeIfPresent(String.self, forKey: .ownerRef)
        hint = try c.decodeIfPresent(String.self, forKey: .hint)
        date = try c.decodeIfPresent(String.self, forKey: .date)
    }
}

struct CoreConvertEvidenceSelection: Codable, Sendable, Hashable, Identifiable {
    let ref: String
    var rel: String

    var id: String { ref }
}

struct CoreConvertArtifactPreview: Codable, Sendable, Hashable, Identifiable {
    let index: Int
    let kind: String
    let ref: String
    let preview: String

    var id: Int { index }
}

struct CoreConvertDraftResult: Codable, Sendable, Hashable {
    let source: String
    let preview: String
    let convertedBlocks: Int
    let convertedArtifacts: Int
    let remainingBlocks: Int
    let changed: Bool
    let hasElidedProse: Bool
    let paraphraseLinks: [CoreConvertParaphraseLink]
    let evidenceCandidates: [CoreConvertEvidenceCandidate]
    let focusedDraft: CoreConvertFocusedDraft?
    let effectiveDate: String?
    let artifacts: [CoreConvertArtifactPreview]

    init(
        source: String,
        preview: String,
        convertedBlocks: Int,
        convertedArtifacts: Int,
        remainingBlocks: Int,
        changed: Bool,
        hasElidedProse: Bool,
        paraphraseLinks: [CoreConvertParaphraseLink] = [],
        evidenceCandidates: [CoreConvertEvidenceCandidate] = [],
        focusedDraft: CoreConvertFocusedDraft? = nil,
        effectiveDate: String? = nil,
        artifacts: [CoreConvertArtifactPreview] = []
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

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try c.decode(String.self, forKey: .source)
        preview = try c.decode(String.self, forKey: .preview)
        convertedBlocks = try c.decode(Int.self, forKey: .convertedBlocks)
        convertedArtifacts = try c.decode(Int.self, forKey: .convertedArtifacts)
        remainingBlocks = try c.decode(Int.self, forKey: .remainingBlocks)
        changed = try c.decode(Bool.self, forKey: .changed)
        hasElidedProse = try c.decode(Bool.self, forKey: .hasElidedProse)
        paraphraseLinks = try c.decodeIfPresent([CoreConvertParaphraseLink].self, forKey: .paraphraseLinks) ?? []
        evidenceCandidates = try c.decodeIfPresent([CoreConvertEvidenceCandidate].self, forKey: .evidenceCandidates) ?? []
        focusedDraft = try c.decodeIfPresent(CoreConvertFocusedDraft.self, forKey: .focusedDraft)
        effectiveDate = try c.decodeIfPresent(String.self, forKey: .effectiveDate)
        artifacts = try c.decodeIfPresent([CoreConvertArtifactPreview].self, forKey: .artifacts) ?? []
    }
}

struct CoreContainerExtractResult: Codable, Sendable, Hashable {
    let ok: Bool
    let format: String?
    let leaf: String?
    let filename: String?
    let error: String?
}

struct CoreContainerEmbedResult: Sendable, Hashable {
    let ok: Bool
    let format: String?
    let data: Data?
    let error: String?
}

struct CoreProposalValidation: Codable, Sendable, Hashable {
    let ok: Bool
    let kind: String
    let error: String?
    let diagnostics: [Diagnostic]
}

struct CorePhraseSpan: Codable, Sendable, Hashable {
    let start: Int
    let end: Int
}

struct LeafIntelliSenseItem: Codable, Sendable, Hashable, Identifiable {
    var id: String { "\(label):\(replaceStart):\(replaceEnd)" }
    let label: String
    let insertText: String
    let detail: String
    let kind: String
    let styleName: String?
    let replaceStart: Int
    let replaceEnd: Int
    let caretOffset: Int
    let chain: Bool
}

struct LeafIntelliSenseResult: Codable, Sendable, Hashable {
    let context: String
    let label: String
    let items: [LeafIntelliSenseItem]
    let searchQuery: String?

    init(
        context: String,
        label: String,
        items: [LeafIntelliSenseItem],
        searchQuery: String? = nil
    ) {
        self.context = context
        self.label = label
        self.items = items
        self.searchQuery = searchQuery
    }
}

struct CoreScriptureSearchHit: Codable, Sendable, Hashable, Identifiable {
    var id: String { ref }
    let idx: Int
    let ref: String
    let book: String
    let chapter: Int
    let verse: Int
    let text: String
    let score: Double
    let pop: Int
}

struct CoreScriptureSearchResponse: Codable, Sendable, Hashable {
    let ok: Bool
    let packLoaded: Bool
    let bareBook: Bool
    let bookHint: [String]?
    let chapterHint: Int?
    let snapped: [String]
    let confidence: Double?
    let results: [CoreScriptureSearchHit]

    static let empty = CoreScriptureSearchResponse(
        ok: false,
        packLoaded: false,
        bareBook: false,
        bookHint: nil,
        chapterHint: nil,
        snapped: [],
        confidence: nil,
        results: []
    )
}
