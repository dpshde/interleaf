import Foundation
import InterleafCoreFFI

/// Thread-safe Swift bridge into the zero-dependency Rust `interleaf-core` and `interleaf-import` engine.
enum InterleafFFI {
    private static let decoder = JSONDecoder()

    private static func takeString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "" }
        defer { interleaf_free_string(ptr) }
        return String(cString: ptr)
    }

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
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: jsonData, encoding: .utf8)
        else {
            return .empty
        }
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

    static func canonicalizeDocument(_ source: String) -> String {
        source.withCString { takeString(interleaf_canonicalize_document($0)) }
    }

    static func orderDocument(_ source: String, mode: OrderMode, commits: [StudyCommit] = []) -> String {
        let history = commits.map { ["timestampSec": $0.timestampSec, "source": $0.source] as [String: Any] }
        let payload: [String: Any] = [
            "source": source,
            "mode": mode.rawValue,
            "commitHistory": history,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else {
            return source
        }
        let out = str.withCString { takeString(interleaf_order_document($0)) }
        return out.isEmpty ? source : out
    }

    static func evaluateQuery(_ query: String, files: [(name: String, source: String)]) -> CoreQueryResult {
        let payload: [String: Any] = [
            "query": query,
            "files": files.map { ["name": $0.name, "source": $0.source] },
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else {
            return CoreQueryResult(ok: false, error: "Encoding error", target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        let out = str.withCString { takeString(interleaf_evaluate_query($0)) }
        guard let outData = out.data(using: .utf8),
              let res = try? decoder.decode(CoreQueryResult.self, from: outData)
        else {
            return CoreQueryResult(ok: false, error: "Decode error", target: "artifacts", groupBy: nil, total: 0, count: 0, items: [])
        }
        return res
    }

    static func validateWhere(_ expr: String) -> String? {
        let err = expr.withCString { takeString(interleaf_validate_where($0)) }
        return err.isEmpty ? nil : err
    }

    static func combineDocuments(
        _ files: [(name: String, source: String)],
        extraTags: [String] = [],
        dedupe: Bool = true
    ) -> CombineDocumentsResult {
        let payload: [String: Any] = [
            "files": files.map { ["name": $0.name, "source": $0.source] },
            "options": [
                "extraTags": extraTags,
                "dedupe": dedupe,
            ],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else {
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
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else {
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
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else { return "" }
        return str.withCString { takeString(interleaf_export_markdown($0)) }
    }

    static func exportHTML(_ source: String) -> String {
        let payload: [String: Any] = [
            "source": source,
            "options": ["includeRules": true],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8)
        else { return "" }
        return str.withCString { takeString(interleaf_export_html($0)) }
    }

    static func exportCSV(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_csv($0)) }
    }

    static func exportJSON(_ source: String) -> String {
        source.withCString { takeString(interleaf_export_json($0)) }
    }

    static let engVerseCounts: [String: [Int]] = {
        let json = takeString(interleaf_eng_verse_counts())
        guard let data = json.data(using: .utf8),
              let map = try? JSONDecoder().decode([String: [Int]].self, from: data)
        else {
            return [:]
        }
        return map
    }()
}
