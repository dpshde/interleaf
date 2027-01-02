import Foundation

/// Thin Swift wrapper delegating all `.leaf` 2-way mutations, scoped script slicing,
/// touch history, and chain lookups to the single-source-of-truth Rust `interleaf-core::mutations`.
enum LeafMutations {
    private static let decoder = JSONDecoder()

    static func todayISO() -> String {
        let fmt = DateFormatter()
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = .current
        fmt.dateFormat = "yyyy-MM-dd"
        return fmt.string(from: Date())
    }

    static func sanitizeAuthorSlug(_ raw: String) -> String {
        InterleafFFI.applyMutation(["op": "sanitizeAuthorSlug", "raw": raw])
    }

    static func formatActor(_ actor: String) -> String {
        InterleafFFI.applyMutation(["op": "formatActor", "actor": actor])
    }

    static func updateHumanHeaderActor(in source: String, actor: String) -> String {
        InterleafFFI.applyMutation(["op": "updateHumanHeaderActor", "source": source, "actor": actor])
    }

    static func updateDocumentTitle(in source: String, title: String) -> String {
        InterleafFFI.applyMutation(["op": "updateDocumentTitle", "source": source, "title": title])
    }

    static func insertIntoRefBlock(source: String, ref: String, stmt: String) -> String {
        InterleafFFI.applyMutation(["op": "insertIntoRefBlock", "source": source, "ref": ref, "stmt": stmt])
    }

    static func stampStatementLineDate(source: String, lineNum: Int, date: String = todayISO()) -> String {
        InterleafFFI.applyMutation([
            "op": "stampStatementLineDate",
            "source": source,
            "lineNum": lineNum,
            "date": date,
        ])
    }

    static func batchApplyLines(
        source: String,
        lines: [Int],
        action: String,
        value: String = "",
        actor: String = "human:reader",
        date: String? = todayISO()
    ) -> String {
        var payload: [String: Any] = [
            "op": "batchApplyLines",
            "source": source,
            "lines": lines,
            "action": action,
            "value": value,
            "actor": actor,
        ]
        if let date { payload["date"] = date }
        return InterleafFFI.applyMutation(payload)
    }

    static func applyGuiMark(
        source: String,
        ref: String,
        style: MarkStyle,
        actor: String = "human:reader",
        date: String? = todayISO()
    ) -> String {
        var payload: [String: Any] = [
            "op": "applyGuiMark",
            "source": source,
            "ref": ref,
            "style": style.rawValue,
            "actor": actor,
        ]
        if let date { payload["date"] = date }
        return InterleafFFI.applyMutation(payload)
    }

    static func applyGuiPhraseMark(
        source: String,
        ref: String,
        style: MarkStyle,
        phrase: String,
        actor: String = "human:reader",
        translation: BibleTranslation? = nil,
        date: String? = todayISO()
    ) -> String {
        var payload: [String: Any] = [
            "op": "applyGuiPhraseMark",
            "source": source,
            "ref": ref,
            "style": style.rawValue,
            "phrase": phrase,
            "actor": actor,
        ]
        if let tr = translation { payload["tr"] = tr.rawValue }
        if let date { payload["date"] = date }
        return InterleafFFI.applyMutation(payload)
    }

    static func applyGuiXref(
        source: String,
        anchorRef: String,
        targetRef: String,
        actor: String = "human:reader",
        bidirectional: Bool = false,
        rel: String? = nil,
        date: String? = todayISO()
    ) -> String {
        var payload: [String: Any] = [
            "op": "applyGuiXref",
            "source": source,
            "anchorRef": anchorRef,
            "targetRef": targetRef,
            "actor": actor,
            "bidirectional": bidirectional,
        ]
        if let rel { payload["rel"] = rel }
        if let date { payload["date"] = date }
        return InterleafFFI.applyMutation(payload)
    }

    static func setGuiXrefDirection(
        source: String,
        anchorRef: String,
        targetRef: String,
        direction: String,
        actor: String = "human:reader",
        rel: String? = nil,
        date: String? = todayISO()
    ) -> String {
        var payload: [String: Any] = [
            "op": "setGuiXrefDirection",
            "source": source,
            "anchorRef": anchorRef,
            "targetRef": targetRef,
            "direction": direction,
            "actor": actor,
        ]
        if let rel { payload["rel"] = rel }
        if let date { payload["date"] = date }
        return InterleafFFI.applyMutation(payload)
    }

    static func applyGuiRead(
        source: String,
        ref: String,
        date: String = todayISO(),
        plan: String? = nil,
        actor: String = "human:reader"
    ) -> String {
        var payload: [String: Any] = [
            "op": "applyGuiRead",
            "source": source,
            "ref": ref,
            "date": date,
            "actor": actor,
        ]
        if let plan { payload["plan"] = plan }
        return InterleafFFI.applyMutation(payload)
    }

    static func updateNoteLines(source: String, startLine: Int, endLine: Int, nextText: String) -> String {
        InterleafFFI.applyMutation([
            "op": "updateNoteLines",
            "source": source,
            "startLine": startLine,
            "endLine": endLine,
            "nextText": nextText,
        ])
    }

    struct SendArtifactResponse: Decodable {
        let source: String
        let added: Bool
    }

    static func sendArtifactToLeaf(
        targetSource: String,
        kind: String,
        ref: String,
        text: String? = nil,
        ruleName: String? = nil,
        whereExpr: String? = nil,
        applyTags: [String] = [],
        to: String? = nil,
        bidirectional: Bool = false,
        rel: String? = nil,
        style: String? = nil,
        quote: String? = nil,
        tr: String? = nil,
        tags: [String] = [],
        by: String? = nil,
        date: String? = nil,
        verifiedBy: String? = nil,
        verifiedDate: String? = nil,
        originFile: String? = nil
    ) -> SendArtifactResponse {
        var payload: [String: Any] = [
            "op": "sendArtifactToLeaf",
            "source": targetSource,
            "kind": kind,
            "ref": ref,
            "bidirectional": bidirectional,
            "tags": tags,
            "applyTags": applyTags,
        ]
        if let text { payload["text"] = text }
        if let ruleName { payload["ruleName"] = ruleName }
        if let whereExpr { payload["whereExpr"] = whereExpr }
        if let to { payload["to"] = to }
        if let rel { payload["rel"] = rel }
        if let style { payload["style"] = style }
        if let quote { payload["quote"] = quote }
        if let tr { payload["tr"] = tr }
        if let by { payload["by"] = by }
        if let date { payload["date"] = date }
        if let verifiedBy { payload["verifiedBy"] = verifiedBy }
        if let verifiedDate { payload["verifiedDate"] = verifiedDate }
        if let originFile { payload["originFile"] = originFile }
        let json = InterleafFFI.applyMutation(payload)
        guard let data = json.data(using: .utf8),
              let res = try? decoder.decode(SendArtifactResponse.self, from: data)
        else {
            return SendArtifactResponse(source: targetSource, added: false)
        }
        return res
    }

    static func deleteLines(from source: String, startLine: Int, endLine: Int) -> String {
        InterleafFFI.applyMutation([
            "op": "deleteLines",
            "source": source,
            "startLine": startLine,
            "endLine": endLine,
        ])
    }

    static func verifyLine(in source: String, lineNum: Int, verifier: String = "human:reader") -> String {
        InterleafFFI.applyMutation([
            "op": "verifyLine",
            "source": source,
            "lineNum": lineNum,
            "verifier": verifier,
            "date": todayISO(),
        ])
    }

    static func applyRule(
        source: String,
        ruleName: String,
        whereExpr: String,
        style: MarkStyle,
        actor: String = "human:reader",
        tags: [String] = []
    ) -> String {
        InterleafFFI.applyMutation([
            "op": "applyRule",
            "source": source,
            "ruleName": ruleName,
            "whereExpr": whereExpr,
            "style": style.rawValue,
            "actor": actor,
            "tags": tags,
        ])
    }

    static func appendRefToChain(source: String, chainName: String, ref: String, actor: String = "human:reader") -> String {
        InterleafFFI.applyMutation([
            "op": "appendRefToChain",
            "source": source,
            "chainName": chainName,
            "ref": ref,
            "actor": actor,
        ])
    }

    static func applyDiagnosticFix(
        source: String,
        diagnostic: Diagnostic,
        defaultActor: String,
        date: String = todayISO()
    ) -> String {
        InterleafFFI.applyMutation([
            "op": "applyDiagnosticFix",
            "source": source,
            "code": diagnostic.code,
            "line": diagnostic.line,
            "defaultActor": defaultActor,
            "date": date,
        ])
    }

    /// Handles Passage Sheet inline composer commands (`/mark`, `/xref`, `/read`, `/chain`, `-> REF`, `<-> REF`, or plain note prose with `#tags`).
    static func applyInlineInput(source: String, ref: String, rawInput: String, actor: String = "human:reader") -> String {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return source }

        let input = trimmed.hasPrefix("/") ? String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces) : trimmed
        let lower = input.lowercased()

        if lower.hasPrefix("mark ") {
            let rest = String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            let parts = rest.split(maxSplits: 1, whereSeparator: \.isWhitespace)
            if let styleRaw = parts.first.map({ String($0).lowercased() }),
               let style = MarkStyle(rawValue: styleRaw) {
                if parts.count > 1 {
                    let remainder = String(parts[1]).trimmingCharacters(in: .whitespaces)
                    if remainder.hasPrefix("\"") {
                        let doc = InterleafFFI.parseDocument(source)
                        let actorWire = formatActor(actor)
                        let headerWire = doc.header.by.map { formatActor($0) }
                        let meta = headerWire != actorWire && !remainder.contains("[") ? " [by \(actorWire)]" : ""
                        let rawStmt = "  mark \(style.rawValue) \(remainder)\(meta)"
                        let probe = "by \(actorWire)\n\n@\(ref)\n\(rawStmt)\n"
                        let probeLines = stampStatementLineDate(source: probe, lineNum: 4).components(separatedBy: "\n")
                        let stampedLine = probeLines.count > 3 ? probeLines[3] : rawStmt
                        return insertIntoRefBlock(source: source, ref: ref, stmt: stampedLine)
                    }
                    return applyGuiPhraseMark(source: source, ref: ref, style: style, phrase: remainder, actor: actor)
                }
                return applyGuiMark(source: source, ref: ref, style: style, actor: actor)
            }
        }

        if lower.hasPrefix("xref ") || input.hasPrefix("->") || input.hasPrefix("<->") {
            let body = lower.hasPrefix("xref ") ? String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces) : input
            let bidir = body.hasPrefix("<->")
            let afterArrow = body.hasPrefix("<->") ? String(body.dropFirst(3)) : (body.hasPrefix("->") ? String(body.dropFirst(2)) : body)
            let targetRaw = afterArrow.trimmingCharacters(in: .whitespaces).components(separatedBy: "[").first?.trimmingCharacters(in: .whitespaces) ?? ""
            if let parsed = BibleCanon.parseRef(targetRaw) {
                return applyGuiXref(source: source, anchorRef: ref, targetRef: parsed.canonical, actor: actor, bidirectional: bidir)
            }
        }

        if lower == "read" || lower.hasPrefix("read ") {
            let rest = lower == "read" ? "" : String(input.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            var date = rest.isEmpty ? todayISO() : rest
            if !rest.isEmpty {
                let probe = "by \(actor)\n\n@\(ref)\n  read \(rest)\n"
                let probeLines = stampStatementLineDate(source: probe, lineNum: 4).components(separatedBy: "\n")
                if probeLines.count > 3 {
                    let line = probeLines[3].trimmingCharacters(in: .whitespaces)
                    if line.lowercased().hasPrefix("read ") {
                        date = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                    }
                }
            }
            return applyGuiRead(source: source, ref: ref, date: date, actor: actor)
        }

        if lower.hasPrefix("chain ") {
            let name = String(input.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            return appendRefToChain(source: source, chainName: name, ref: ref, actor: actor)
        }

        let doc = InterleafFFI.parseDocument(source)
        let today = todayISO()
        let actorWire = formatActor(actor)
        let headerWire = doc.header.by.map { formatActor($0) }
        let meta = headerWire != actorWire ? " [by \(actorWire), date \(today)]" : " [date \(today)]"
        var textBody = trimmed
        if lower.hasPrefix("note ") {
            textBody = String(input.dropFirst(5)).trimmingCharacters(in: CharacterSet(charactersIn: " \""))
        }

        var trailingTags: [String] = []
        var tokens = textBody.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        while let last = tokens.last, last.hasPrefix("#"), last.count > 1,
              last.dropFirst().allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) {
            trailingTags.insert(last, at: 0)
            tokens.removeLast()
        }
        let cleanedNote = tokens.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        let tagStr = trailingTags.isEmpty ? "" : " \(trailingTags.joined(separator: " "))"

        let finalNote = cleanedNote.isEmpty ? textBody : cleanedNote
        let indented = finalNote
            .replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces).isEmpty ? "" : "    \($0)" }
            .joined(separator: "\n")
        return insertIntoRefBlock(source: source, ref: ref, stmt: "  note:\(tagStr)\(meta)\n\(indented)")
    }

    // MARK: - Scoped Raw Editor Extract & Splice (Chapter / Book / Query View)

    static func extractChapterScript(source: String, chapterRef: String) -> String {
        extractChapterScriptSlice(source: source, chapterRef: chapterRef).text
    }

    static func extractChapterScriptSlice(source: String, chapterRef: String) -> InterleafFFI.ScopedSliceResponse {
        extractScopedScriptSlice(source: source, scopeKind: "chapter", scopeRef: chapterRef)
    }

    static func extractRefScriptSlice(source: String, ref canonicalRef: String) -> InterleafFFI.ScopedSliceResponse {
        let trimmed = canonicalRef.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return InterleafFFI.ScopedSliceResponse(text: "", lineMap: [], blockCount: 0)
        }
        return extractScopedScriptSlice(source: source, scopeKind: "ref", scopeRef: trimmed)
    }

    private static let largeIndexThreshold = 200_000

    private static func layerFingerprintKey(_ source: String) -> String {
        let utf8 = source.utf8
        let len = utf8.count
        var h: UInt32 = 2_166_136_261
        func sample(startOffset: Int, count: Int) {
            guard startOffset < len else { return }
            let startIdx = utf8.index(utf8.startIndex, offsetBy: startOffset)
            let endIdx = utf8.index(startIdx, offsetBy: min(count, len - startOffset))
            for b in utf8[startIdx..<endIdx] {
                h ^= UInt32(b)
                h = h &* 16_777_619
            }
        }
        sample(startOffset: 0, count: 128)
        sample(startOffset: len >> 1, count: 128)
        sample(startOffset: max(0, len - 128), count: 128)
        return "L:\(len):\(String(h, radix: 36))"
    }

    private static func ensureLayerIndexed(_ source: String) -> String? {
        guard source.utf8.count > largeIndexThreshold else { return nil }
        let key = layerFingerprintKey(source)
        if InterleafFFI.queryLayer(["op": "hasLayer", "layerKey": key]) != "1" {
            InterleafFFI.registerLayer(key: key, source: source)
        }
        return key
    }

    static func extractScopedScriptSlice(
        source: String,
        scopeKind: String,
        scopeRef: String,
        translation: BibleTranslation = .bsb
    ) -> InterleafFFI.ScopedSliceResponse {
        let json: String
        if scopeKind != "query", let lk = ensureLayerIndexed(source) {
            json = InterleafFFI.queryLayer([
                "op": "extractScoped",
                "layerKey": lk,
                "scopeKind": scopeKind,
                "scopeRef": scopeRef,
            ])
        } else {
            json = InterleafFFI.applyMutation([
                "op": "extractScopedScript",
                "source": source,
                "scopeKind": scopeKind,
                "scopeRef": scopeRef,
                "activeTranslation": translation.rawValue,
            ])
        }
        guard let data = json.data(using: .utf8),
              let slice = try? decoder.decode(InterleafFFI.ScopedSliceResponse.self, from: data)
        else {
            return InterleafFFI.ScopedSliceResponse(text: "", lineMap: [], blockCount: 0)
        }
        return slice
    }

    /// Zero-copy fast Rust extraction of a large read-only `.leaf` layer down to ONLY the
    /// currently visible chapters (preserving header `by`/`v11n` plus book intros, chains, and rules).
    static func extractChaptersForWorkspace(source: String, chapters: [String]) -> String {
        guard !chapters.isEmpty else { return "" }
        let json: String
        if let lk = ensureLayerIndexed(source) {
            json = InterleafFFI.queryLayer([
                "op": "extractScoped",
                "layerKey": lk,
                "scopeKind": "chapters",
                "scopeRef": chapters.joined(separator: ","),
                "includeHeader": true,
                "includeChainsAndRules": true,
            ])
        } else {
            json = InterleafFFI.applyMutation([
                "op": "extractScopedScript",
                "source": source,
                "scopeKind": "chapters",
                "scopeRef": chapters.joined(separator: ","),
                "includeHeader": true,
                "includeChainsAndRules": true,
            ])
        }
        guard let data = json.data(using: .utf8),
              let slice = try? decoder.decode(InterleafFFI.ScopedSliceResponse.self, from: data)
        else {
            return ""
        }
        return slice.text
    }

    /// Zero-copy fast Rust scan returning the first valid chapter (`BOOK.CH`) in `source` when
    /// `currentBook` has no entries in `source`, or `nil` when `currentBook` already has content.
    static func firstChapterInSource(source: String, currentBook: String) -> String? {
        let raw: String
        if let lk = ensureLayerIndexed(source) {
            raw = InterleafFFI.queryLayer([
                "op": "firstChapter",
                "layerKey": lk,
                "currentBook": currentBook,
            ])
        } else {
            raw = InterleafFFI.applyMutation([
                "op": "firstChapterInSource",
                "source": source,
                "currentBook": currentBook,
            ])
        }
        let res = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return res.isEmpty ? nil : res
    }

    static func composeActiveRawScript(
        files: [(name: String, source: String)],
        scopeKind: String,
        scopeRef: String,
        translation: BibleTranslation = .bsb,
        orderMode: OrderMode = .recent
    ) -> InterleafFFI.ScopedSliceResponse {
        if files.count == 1 && (scopeKind.isEmpty || scopeKind == "all") && files[0].source.utf8.count > largeIndexThreshold {
            let lk = ensureLayerIndexed(files[0].source)
            let bc = lk.flatMap { Int(InterleafFFI.queryLayer(["op": "blockCount", "layerKey": $0])) } ?? 0
            return InterleafFFI.ScopedSliceResponse(text: files[0].source, lineMap: [], blockCount: bc)
        }
        let hasLarge = files.contains { $0.source.utf8.count > largeIndexThreshold }
        let json: String
        if hasLarge {
            let mapped: [[String: Any]] = files.map { f in
                if let lk = ensureLayerIndexed(f.source) {
                    return ["name": f.name, "layerKey": lk]
                }
                return ["name": f.name, "source": f.source]
            }
            json = InterleafFFI.queryLayer([
                "op": "composeActiveRaw",
                "files": mapped,
                "scopeKind": scopeKind,
                "scopeRef": scopeRef,
                "activeTranslation": translation.rawValue,
                "order": orderMode.rawValue,
            ])
        } else {
            json = InterleafFFI.applyMutation([
                "op": "composeActiveRawScript",
                "source": "",
                "files": files.map { ["name": $0.name, "source": $0.source] },
                "scopeKind": scopeKind,
                "scopeRef": scopeRef,
                "activeTranslation": translation.rawValue,
                "order": orderMode.rawValue,
            ])
        }
        guard let data = json.data(using: .utf8),
              let slice = try? decoder.decode(InterleafFFI.ScopedSliceResponse.self, from: data)
        else {
            return InterleafFFI.ScopedSliceResponse(text: "", lineMap: [], blockCount: 0)
        }
        return slice
    }

    static func spliceChapterScript(fullSource: String, chapterRef: String, editedChapterText: String) -> String {
        spliceScopedScript(fullSource: fullSource, scopeKind: "chapter", scopeRef: chapterRef, editedText: editedChapterText)
    }

    static func spliceRefScript(fullSource: String, ref canonicalRef: String, editedText: String) -> String {
        let trimmed = canonicalRef.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return fullSource }
        return spliceScopedScript(fullSource: fullSource, scopeKind: "ref", scopeRef: trimmed, editedText: editedText)
    }

    static func spliceScopedScript(
        fullSource: String,
        scopeKind: String,
        scopeRef: String,
        editedText: String,
        translation: BibleTranslation = .bsb
    ) -> String {
        InterleafFFI.applyMutation([
            "op": "spliceScopedScript",
            "source": fullSource,
            "scopeKind": scopeKind,
            "scopeRef": scopeRef,
            "editedText": editedText,
            "activeTranslation": translation.rawValue,
        ])
    }

    nonisolated static func formatScopedScript(
        fullSource: String,
        sliceText: String,
        mode: OrderMode
    ) -> InterleafFFI.ScopedFormatResponse {
        let json = InterleafFFI.applyMutation([
            "op": "formatScopedScript",
            "source": fullSource,
            "sliceText": sliceText,
            "mode": mode.rawValue,
        ])
        guard let data = json.data(using: .utf8),
              let res = try? JSONDecoder().decode(InterleafFFI.ScopedFormatResponse.self, from: data)
        else {
            return InterleafFFI.ScopedFormatResponse(
                text: sliceText,
                changed: false,
                preserveLines: false,
                hasConvertDrafts: false
            )
        }
        return res
    }

    struct RecentAnchor: Codable, Sendable, Equatable {
        let utf16Offset: Int
        let line: Int
        let hasTrailingDrafts: Bool
    }

    nonisolated static func recentAnchor(in source: String) -> RecentAnchor {
        let json = InterleafFFI.applyMutation([
            "op": "recentAnchor",
            "source": source,
        ])
        let maxLen = (source as NSString).length
        if let data = json.data(using: .utf8),
           let decoded = try? JSONDecoder().decode(RecentAnchor.self, from: data) {
            return RecentAnchor(
                utf16Offset: max(0, min(decoded.utf16Offset, maxLen)),
                line: max(1, decoded.line),
                hasTrailingDrafts: decoded.hasTrailingDrafts
            )
        }
        return RecentAnchor(utf16Offset: maxLen, line: 1, hasTrailingDrafts: false)
    }

    // MARK: - Touch History & Chains

    static func passageTouchHistory(doc: ParsedDocument, ref: String) -> [TouchDateSummary] {
        let json = InterleafFFI.applyDocMutation(op: "passageTouchHistory", doc: doc, ref: ref)
        guard let data = json.data(using: .utf8),
              let touches = try? decoder.decode([TouchEvent].self, from: data)
        else {
            return []
        }

        var byDate: [String: [String]] = [:]
        for t in touches {
            let tag = t.plan.map { "read (\($0))" } ?? t.kind
            if !(byDate[t.date]?.contains(tag) ?? false) {
                byDate[t.date, default: []].append(tag)
            }
        }
        return byDate.sorted { $0.key > $1.key }.map { date, kinds in
            TouchDateSummary(date: date, label: shortTouchDate(date), summary: kinds.joined(separator: ", "))
        }
    }

    static func chainsContainingVerse(doc: ParsedDocument, verseRef: String) -> [ChainHop] {
        let json = InterleafFFI.applyDocMutation(op: "chainsContainingVerse", doc: doc, ref: verseRef)
        guard let data = json.data(using: .utf8),
              let hops = try? decoder.decode([ChainHop].self, from: data)
        else {
            return []
        }
        return hops
    }

    private static func shortTouchDate(_ iso: String) -> String {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        guard parts.count == 3, parts[1] >= 1, parts[1] <= 12 else { return iso }
        return "\(months[parts[1] - 1]) \(parts[2]), \(parts[0])"
    }
}
