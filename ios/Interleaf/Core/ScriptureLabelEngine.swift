import Foundation
import SwiftUI
import UIKit
import WebKit

// MARK: - Scripture Label Constants, Themes & Models

enum ScriptureLabelConstants {
    static let title = "Scripture Label"
}

enum ScriptureLabelTheme: String, CaseIterable, Identifiable, Codable, Sendable {
    case paper
    case ink
    case vermilion

    var id: String { rawValue }

    var themeId: Int {
        switch self {
        case .paper: return 0
        case .ink: return 1
        case .vermilion: return 2
        }
    }

    var label: String {
        switch self {
        case .paper: return "Paper"
        case .ink: return "Ink"
        case .vermilion: return "Vermilion"
        }
    }

    var swatchHex: UInt32 {
        switch self {
        case .paper: return 0xFAF8F1
        case .ink: return 0x1B1A18
        case .vermilion: return 0xC33D29
        }
    }
}

struct ScriptureLabelSliceResult: Equatable, Sendable {
    let ok: Bool
    let slicedLeaf: String
    let scopeLabel: String
    let matchedArtifacts: Int
    let matchedChains: Int
    let error: String?
}

struct ScriptureLabelRenderResult: Equatable, Sendable {
    let svg: String
    let svgBytes: Int
    let width: Int
    let height: Int
    let slicedLeaf: String
    let scopeLabel: String
    let embedLeaf: String
    let theme: ScriptureLabelTheme
    let embed: Bool
    let fileBase: String

    var dimensionsLabel: String {
        "\(width) × \(height)"
    }

    var sizeLabel: String {
        let kb = String(format: "%.1f", Double(svgBytes) / 1024.0)
        return "\(kb) KB"
    }

    var aspectRatio: CGFloat {
        guard width > 0, height > 0 else { return 500.0 / 700.0 }
        return CGFloat(width) / CGFloat(height)
    }
}

// MARK: - Omnibox Bare vs Scoped Command Parser (Web Parity)

enum ScriptureLabelOmniboxParser {
    private static let bareKeywords: [String] = [
        "scripture label",
        "leaf label",
        "nutrition label",
        "nutrition facts",
        "nutrition",
        "label",
        "diet",
        "coverage",
        "stats",
        "facts",
        "canon",
        "blind spots",
    ]

    /// True when the input is a bare Scripture Label trigger phrase (never a scoped QL prefix).
    nonisolated static func isBarePhrase(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        return trimmed.range(
            of: #"^(?:nutrition(?:\s+(?:label|facts))?|(?:scripture|leaf)\s+label|label)$"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    /// Parses a scoped Omnibox launch command (e.g. `label #grace`, `nutrition label ref in NT`,
    /// `scripture label date >= 2025`), returning the trimmed QL subset or `nil` for bare phrases.
    nonisolated static func parseScopedQuery(from raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isBarePhrase(trimmed) else { return nil }
        guard let re = try? NSRegularExpression(
            pattern: #"^(?:(?:scripture|nutrition|leaf)\s+label|nutrition\s+facts|nutrition|label)\s+(.+)$"#,
            options: [.caseInsensitive]
        ) else {
            return nil
        }
        let ns = trimmed as NSString
        guard let match = re.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              match.numberOfRanges >= 2,
              match.range(at: 1).location != NSNotFound
        else {
            return nil
        }
        let scopeQ = ns.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
        return scopeQ.isEmpty ? nil : scopeQ
    }

    /// Matches typed Omnibox command keywords for opening the full unfiltered Scripture Label.
    nonisolated static func matchesBareCommand(_ raw: String) -> Bool {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard lower.count >= 2 else { return false }
        if lower.count < 4 {
            return bareKeywords.contains(where: { $0.hasPrefix(lower) })
        }
        return bareKeywords.contains(where: { $0.contains(lower) || lower == $0 })
    }
}

// MARK: - Single-Source Rust FFI QL Subset Slicer (Zero Duplicated Canon/QL Math)

enum ScriptureLabelEngine {
    static let draftsUnsupportedError =
        "Scripture Label targets canonical .leaf artifacts, not unconverted drafts."

    nonisolated static func bundledWasmURL() -> URL? {
        if let url = Bundle.main.url(forResource: "scripture-label", withExtension: "wasm") {
            return url
        }
        return Bundle(for: BundleLocator.self).url(forResource: "scripture-label", withExtension: "wasm")
    }

    nonisolated static func slugifyFilename(_ raw: String) -> String {
        let folded = raw.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        var out = ""
        var prevDash = false
        for scalar in folded.unicodeScalars {
            let v = scalar.value
            let isAlnum = (v >= 97 && v <= 122) || (v >= 48 && v <= 57)
            if isAlnum {
                out.unicodeScalars.append(scalar)
                prevDash = false
            } else if !prevDash && !out.isEmpty {
                out.append("-")
                prevDash = true
            }
            if out.count >= 48 { break }
        }
        let trimmed = out.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return trimmed.isEmpty ? "scripture-label" : trimmed
    }

    /// Slices a `.leaf` document by an optional Part II QL query (or direct BCV ref / `#tag` /
    /// Strong's code) delegating 100% of parsing, reference containment, rule evaluation,
    /// query evaluation, serialization, and formatting to `InterleafFFI`.
    ///
    /// - Empty query: returns the full source untouched (`scopeLabel: ""`).
    /// - Invalid QL / `drafts` target: returns `ok == false` with the exact error message.
    /// - Valid 0-match QL: returns `ok == true` with a header-only `.leaf` (never leaks
    ///   filtered-out private notes when `embed` is enabled).
    nonisolated static func sliceLeaf(
        source: String,
        query rawQuery: String,
        verses: [VerseEntry] = [],
        translation: BibleTranslation = .bsb,
        corpusRevision: Int? = nil
    ) -> ScriptureLabelSliceResult {
        let q = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if q.isEmpty {
            return ScriptureLabelSliceResult(
                ok: true,
                slicedLeaf: source,
                scopeLabel: "",
                matchedArtifacts: -1,
                matchedChains: -1,
                error: nil
            )
        }

        let doc = InterleafFFI.parseDocument(source)

        // 1. Direct canonical Bible reference shortcut (`ROM.8`, `Romans 8`, `Psalms`)
        if let directRef = InterleafFFI.parseRef(q) {
            let scope = directRef.canonical
            let matchedArtifacts = doc.artifacts.filter { art in
                if art.kind == "xref" && art.id.hasPrefix("chain:") { return false }
                let anchor = art.ref
                return InterleafFFI.refInScope(anchor, scope: scope)
                    || InterleafFFI.refInScope(scope, scope: anchor)
            }
            let matchedChains = doc.chains.filter { chain in
                chain.refs.contains { r in
                    InterleafFFI.refInScope(r, scope: scope)
                        || InterleafFFI.refInScope(scope, scope: r)
                }
            }
            return ScriptureLabelSliceResult(
                ok: true,
                slicedLeaf: emitSlicedLeaf(doc: doc, artifacts: matchedArtifacts, chains: matchedChains),
                scopeLabel: q,
                matchedArtifacts: matchedArtifacts.count,
                matchedChains: matchedChains.count,
                error: nil
            )
        }

        // 2. Reject unconverted `drafts` target cleanly (matching Web guard)
        if q.range(of: #"^drafts\b"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return ScriptureLabelSliceResult(
                ok: false,
                slicedLeaf: "",
                scopeLabel: q,
                matchedArtifacts: 0,
                matchedChains: 0,
                error: draftsUnsupportedError
            )
        }

        // 3. Strict QL resolution (never silently downgrade invalid QL to plain text)
        let resolvedQuery: String
        if q.range(
            of: #"^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\b"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil {
            resolvedQuery = q
        } else if q.range(of: #"^#[A-Za-z][A-Za-z0-9_-]*$"#, options: .regularExpression) != nil {
            resolvedQuery = "artifacts where tag = \(q)"
        } else if q.range(of: #"^[GH]\d{1,5}$"#, options: [.regularExpression, .caseInsensitive]) != nil {
            resolvedQuery = "verses where strongs = \(q.uppercased())"
        } else {
            let lifted = InterleafFFI.liftQuery(q)
            resolvedQuery = lifted ?? "artifacts where \(q)"
        }

        // 4. Evaluate via single-source Rust C-FFI (auto-syncing corpus for Strong's/text/entity queries)
        let taggedDoc = InterleafFFI.applyTagRules(
            doc: doc,
            verses: verses,
            translation: translation,
            corpusRevision: corpusRevision
        )
        let res = InterleafFFI.evaluateQuery(
            resolvedQuery,
            doc: taggedDoc,
            verses: verses,
            activeTranslation: translation,
            includeComputedRules: !taggedDoc.rules.isEmpty,
            corpusRevision: corpusRevision
        )
        if !res.ok {
            return ScriptureLabelSliceResult(
                ok: false,
                slicedLeaf: "",
                scopeLabel: q,
                matchedArtifacts: 0,
                matchedChains: 0,
                error: res.error ?? "Invalid QL query."
            )
        }
        if res.target == "drafts" {
            return ScriptureLabelSliceResult(
                ok: false,
                slicedLeaf: "",
                scopeLabel: q,
                matchedArtifacts: 0,
                matchedChains: 0,
                error: draftsUnsupportedError
            )
        }

        var matchedArtifacts: [Artifact] = []
        var matchedChains: [ChainDef] = []

        switch res.target {
        case "chains":
            let chainNames = Set(res.items.map(\.title))
            let chainLines = Set(res.items.compactMap(\.line))
            matchedChains = doc.chains.filter { chainLines.contains($0.line) || chainNames.contains($0.name) }

        case "verses", "chapters":
            let isVerses = res.target == "verses"
            var matchedSet = Set<String>()
            var matchedScopes: [String] = []
            matchedSet.reserveCapacity(res.items.count)
            matchedScopes.reserveCapacity(res.items.count)
            for it in res.items {
                if matchedSet.insert(it.ref).inserted {
                    matchedScopes.append(it.ref)
                }
            }
            matchedArtifacts = doc.artifacts.filter { art in
                if art.kind == "xref" && art.id.hasPrefix("chain:") { return false }
                return refsOverlapMatched(
                    art.ref,
                    isVersesTarget: isVerses,
                    matchedSet: matchedSet,
                    matchedScopes: matchedScopes
                )
            }
            matchedChains = doc.chains.filter { chain in
                chain.refs.contains { r in
                    refsOverlapMatched(
                        r,
                        isVersesTarget: isVerses,
                        matchedSet: matchedSet,
                        matchedScopes: matchedScopes
                    )
                }
            }

        default:
            // artifacts | marks | notes | xrefs | reads
            var matchedMarkLines = Set<Int>()
            var matchedNoteLines = Set<Int>()
            var matchedReadAllLines = Set<Int>()
            var matchedReadKeys = Set<String>()
            var matchedXrefAllLines = Set<Int>()
            var matchedXrefKeys = Set<String>()
            var matchedChainLines = Set<Int>()
            var matchedChainNames = Set<String>()

            for it in res.items {
                switch it.kind {
                case "chain":
                    matchedChainNames.insert(it.title)
                    if let ln = it.line { matchedChainLines.insert(ln) }
                case "mark":
                    if let ln = it.line { matchedMarkLines.insert(ln) }
                case "note":
                    if let ln = it.line { matchedNoteLines.insert(ln) }
                case "read":
                    if let ln = it.line {
                        if let dt = it.date, !dt.isEmpty {
                            matchedReadKeys.insert("\(ln)|\(dt)")
                        } else {
                            matchedReadAllLines.insert(ln)
                        }
                    }
                case "xref":
                    if let ln = it.line {
                        if let to = it.toRef, !to.isEmpty {
                            matchedXrefKeys.insert("\(ln)|\(to)")
                        } else {
                            matchedXrefAllLines.insert(ln)
                        }
                    }
                default:
                    break
                }
            }

            matchedArtifacts = doc.artifacts.filter { art in
                switch art {
                case .mark(let m):
                    return matchedMarkLines.contains(m.line)
                case .note(let n):
                    return matchedNoteLines.contains(n.line)
                case .read(let r):
                    return matchedReadAllLines.contains(r.line)
                        || matchedReadKeys.contains("\(r.line)|\(r.date)")
                case .xref(let x):
                    if x.id.hasPrefix("chain:") { return false }
                    return matchedXrefAllLines.contains(x.line)
                        || matchedXrefKeys.contains("\(x.line)|\(x.to)")
                }
            }

            if !matchedChainLines.isEmpty || !matchedChainNames.isEmpty {
                matchedChains = doc.chains.filter {
                    matchedChainLines.contains($0.line) || matchedChainNames.contains($0.name)
                }
            }
        }

        return ScriptureLabelSliceResult(
            ok: true,
            slicedLeaf: emitSlicedLeaf(doc: doc, artifacts: matchedArtifacts, chains: matchedChains),
            scopeLabel: q,
            matchedArtifacts: matchedArtifacts.count,
            matchedChains: matchedChains.count,
            error: nil
        )
    }

    nonisolated private static func refsOverlapMatched(
        _ ref: String,
        isVersesTarget: Bool,
        matchedSet: Set<String>,
        matchedScopes: [String]
    ) -> Bool {
        if matchedSet.contains(ref) { return true }
        let parsed = InterleafFFI.parseRef(ref)
        if isVersesTarget {
            guard parsed?.verseStart != nil else { return false }
            for v in matchedScopes {
                if InterleafFFI.refInScope(v, scope: ref) { return true }
            }
            let expanded = InterleafFFI.expandRef(ref)
            if !expanded.isEmpty && expanded.count <= 200 {
                for v in expanded {
                    if matchedSet.contains(v) { return true }
                }
            }
            return false
        }
        guard parsed?.chapter != nil else { return false }
        for ch in matchedScopes {
            if InterleafFFI.refInScope(ref, scope: ch) { return true }
        }
        return false
    }

    nonisolated private static func emitSlicedLeaf(
        doc: ParsedDocument,
        artifacts: [Artifact],
        chains: [ChainDef]
    ) -> String {
        let cleanArtifacts = artifacts.filter { !($0.kind == "xref" && $0.id.hasPrefix("chain:")) }
        let headerBy: String = {
            if let existing = doc.header.by?.trimmingCharacters(in: .whitespacesAndNewlines),
               !existing.isEmpty {
                return existing
            }
            return "human:reader"
        }()
        let slicedDoc = ParsedDocument(
            header: DocHeader(
                title: doc.header.title,
                v11n: doc.header.v11n.isEmpty ? "eng" : doc.header.v11n,
                by: headerBy,
                date: doc.header.date
            ),
            artifacts: cleanArtifacts,
            chains: chains,
            rules: [],
            drafts: [],
            diagnostics: []
        )
        let serialized = InterleafFFI.serializeDocument(slicedDoc)
        return InterleafFFI.formatDocument(serialized)
    }
}

private final class BundleLocator {}

// MARK: - Offline Zero-Network WKWebView WASM Host & 2x Retina PNG Exporter

enum ScriptureLabelHostError: LocalizedError, Sendable {
    case missingWasmBundle
    case wasmUnavailable(String)
    case renderFailed(String)
    case pngExportFailed(String)

    var errorDescription: String? {
        switch self {
        case .missingWasmBundle:
            return "Scripture Label WASM asset is missing from the app bundle."
        case .wasmUnavailable(let msg), .renderFailed(let msg), .pngExportFailed(let msg):
            return msg
        }
    }
}

@MainActor
final class ScriptureLabelWebHost: NSObject, WKNavigationDelegate {
    let webView: WKWebView

    private var shellLoaded = false
    private var wasmInitialized = false
    private var shellWaiters: [CheckedContinuation<Void, Error>] = []

    override init() {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 500, height: 700), configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.bounces = false
        wv.scrollView.showsVerticalScrollIndicator = false
        wv.scrollView.showsHorizontalScrollIndicator = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.isUserInteractionEnabled = false
        self.webView = wv
        super.init()
        wv.navigationDelegate = self
        wv.loadHTMLString(Self.shellHTML, baseURL: Bundle.main.resourceURL)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        shellLoaded = true
        let waiters = shellWaiters
        shellWaiters.removeAll()
        for cont in waiters {
            cont.resume()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let waiters = shellWaiters
        shellWaiters.removeAll()
        for cont in waiters {
            cont.resume(throwing: error)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let waiters = shellWaiters
        shellWaiters.removeAll()
        for cont in waiters {
            cont.resume(throwing: error)
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url {
            if url.scheme == "about" || url.isFileURL {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    private func waitForShell() async throws {
        if shellLoaded { return }
        try await withCheckedThrowingContinuation { cont in
            if shellLoaded {
                cont.resume()
            } else {
                shellWaiters.append(cont)
            }
        }
    }

    private func ensureWasmReady() async throws {
        try await waitForShell()
        if wasmInitialized { return }
        guard let url = ScriptureLabelEngine.bundledWasmURL(),
              let wasmBytes = try? Data(contentsOf: url),
              !wasmBytes.isEmpty
        else {
            throw ScriptureLabelHostError.missingWasmBundle
        }
        let b64 = wasmBytes.base64EncodedString()
        let raw = try await webView.callAsyncJavaScript(
            "return await window.__ilLabel.init(wasmB64);",
            arguments: ["wasmB64": b64],
            in: nil,
            contentWorld: .page
        )
        guard let dict = raw as? [String: Any],
              let ok = dict["ok"] as? Bool
        else {
            throw ScriptureLabelHostError.wasmUnavailable("Could not initialize Scripture Label WASM runtime.")
        }
        if !ok {
            let msg = (dict["error"] as? String) ?? "WASM is unavailable in this environment."
            throw ScriptureLabelHostError.wasmUnavailable(msg)
        }
        wasmInitialized = true
    }

    func renderLabel(
        slicedLeaf: String,
        titleOverride: String,
        scopeLabel: String,
        theme: ScriptureLabelTheme,
        embed: Bool
    ) async throws -> ScriptureLabelRenderResult {
        try await ensureWasmReady()
        let raw = try await webView.callAsyncJavaScript(
            "return window.__ilLabel.renderSvg(src, title, scope, themeId, embedFlag);",
            arguments: [
                "src": slicedLeaf,
                "title": titleOverride.trimmingCharacters(in: .whitespacesAndNewlines),
                "scope": scopeLabel.trimmingCharacters(in: .whitespacesAndNewlines),
                "themeId": theme.themeId,
                "embedFlag": embed ? 1 : 0,
            ],
            in: nil,
            contentWorld: .page
        )
        guard let dict = raw as? [String: Any],
              let ok = dict["ok"] as? Bool
        else {
            throw ScriptureLabelHostError.renderFailed("Unexpected response while engraving Scripture Label.")
        }
        guard ok, let svg = dict["svg"] as? String else {
            let msg = (dict["error"] as? String) ?? "Could not engrave Scripture Label."
            throw ScriptureLabelHostError.renderFailed(msg)
        }
        let svgBytes = (dict["svgBytes"] as? NSNumber)?.intValue ?? svg.utf8.count
        let width = (dict["width"] as? NSNumber)?.intValue ?? 500
        let height = (dict["height"] as? NSNumber)?.intValue ?? 700

        let trimmedTitle = titleOverride.trimmingCharacters(in: .whitespacesAndNewlines)
        let docTitle = !trimmedTitle.isEmpty
            ? trimmedTitle
            : (InterleafFFI.parseDocument(slicedLeaf).header.title ?? "scripture-label")
        let slug = ScriptureLabelEngine.slugifyFilename(docTitle)
        let fileBase = "interleaf-\(slug)-\(theme.rawValue)"
        let embedLeaf = embed ? InterleafFFI.formatDocument(slicedLeaf) : ""

        return ScriptureLabelRenderResult(
            svg: svg,
            svgBytes: svgBytes,
            width: width,
            height: height,
            slicedLeaf: slicedLeaf,
            scopeLabel: scopeLabel,
            embedLeaf: embedLeaf,
            theme: theme,
            embed: embed,
            fileBase: fileBase
        )
    }

    func renderJSON(
        slicedLeaf: String,
        titleOverride: String = "",
        scopeLabel: String = ""
    ) async throws -> String {
        try await ensureWasmReady()
        let raw = try await webView.callAsyncJavaScript(
            "return window.__ilLabel.renderJson(src, title, scope);",
            arguments: [
                "src": slicedLeaf,
                "title": titleOverride.trimmingCharacters(in: .whitespacesAndNewlines),
                "scope": scopeLabel.trimmingCharacters(in: .whitespacesAndNewlines),
            ],
            in: nil,
            contentWorld: .page
        )
        guard let dict = raw as? [String: Any],
              let ok = dict["ok"] as? Bool,
              ok,
              let json = dict["json"] as? String
        else {
            let msg = ((raw as? [String: Any])?["error"] as? String) ?? "Could not serialize Scripture Label JSON."
            throw ScriptureLabelHostError.renderFailed(msg)
        }
        return json
    }

    /// Rasterizes the rendered SVG at exact 2x Retina (`width*2 × height*2`) inside the offline
    /// WKWebView Canvas, falling back to `takeSnapshot` if needed, and embeds ONLY `result.embedLeaf`
    /// into PNG `iTXt` when `result.embed == true`.
    func exportPng2x(for result: ScriptureLabelRenderResult) async throws -> Data {
        try await waitForShell()
        let rawPng: Data
        if let canvasPng = try? await rasterizeViaCanvas(svg: result.svg, width: result.width, height: result.height),
           PngLeafMeta.isPng(canvasPng) {
            rawPng = canvasPng
        } else {
            let snapConfig = WKSnapshotConfiguration()
            snapConfig.rect = webView.bounds
            snapConfig.snapshotWidth = NSNumber(value: max(500, result.width * 2))
            let image = try await webView.takeSnapshot(configuration: snapConfig)
            guard let data = image.pngData(), PngLeafMeta.isPng(data) else {
                throw ScriptureLabelHostError.pngExportFailed("Could not encode PNG image.")
            }
            rawPng = data
        }

        if result.embed && !result.embedLeaf.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return PngLeafMeta.embedLeaf(result.embedLeaf, in: rawPng)
        }
        return rawPng
    }

    private func rasterizeViaCanvas(svg: String, width: Int, height: Int) async throws -> Data {
        let raw = try await webView.callAsyncJavaScript(
            "return await window.__ilLabel.rasterizePng2x(svg, width, height);",
            arguments: ["svg": svg, "width": width, "height": height],
            in: nil,
            contentWorld: .page
        )
        guard let dict = raw as? [String: Any],
              let ok = dict["ok"] as? Bool,
              ok,
              let b64 = dict["pngBase64"] as? String,
              let data = Data(base64Encoded: b64)
        else {
            let msg = ((raw as? [String: Any])?["error"] as? String) ?? "Canvas PNG rasterization failed."
            throw ScriptureLabelHostError.pngExportFailed(msg)
        }
        return data
    }

    private static let shellHTML: String = """
    <!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
    <style>
      @font-face {
        font-family: "Source Sans 3";
        src: url("SourceSans3-Variable.ttf") format("truetype");
        font-weight: 200 900;
        font-style: normal;
      }
      @font-face {
        font-family: "Helix Mono";
        src: url("HelixMono-Regular.ttf") format("truetype");
        font-weight: 400;
        font-style: normal;
      }
      @font-face {
        font-family: "Helix Mono";
        src: url("HelixMono-Medium.ttf") format("truetype");
        font-weight: 500;
        font-style: normal;
      }
      @font-face {
        font-family: "Helix Mono";
        src: url("HelixMono-SemiBold.ttf") format("truetype");
        font-weight: 600;
        font-style: normal;
      }
      @font-face {
        font-family: "Helix Mono";
        src: url("HelixMono-Bold.ttf") format("truetype");
        font-weight: 700;
        font-style: normal;
      }
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        background: transparent;
        overflow: hidden;
        -webkit-user-select: none;
      }
      #stage {
        width: 100%;
        line-height: 0;
      }
      #stage svg {
        display: block;
        width: 100%;
        height: auto;
      }
    </style>
    </head>
    <body>
    <div id="stage"></div>
    <script>
    (() => {
      const enc = new TextEncoder();
      const dec = new TextDecoder("utf-8", { fatal: true });
      const MAX_OUT_CAP = 32 * 1024 * 1024;
      let ex = null;

      function base64ToBytes(b64) {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }

      function bytesToBase64(bytes) {
        let bin = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
      }

      function parseDims(svg) {
        const vb = /viewBox="0\\s+0\\s+(\\d+(?:\\.\\d+)?)\\s+(\\d+(?:\\.\\d+)?)"/.exec(svg);
        if (vb) {
          const w = Math.round(Number(vb[1]));
          const h = Math.round(Number(vb[2]));
          if (w > 0 && h > 0) return { width: w, height: h };
        }
        return { width: 500, height: 700 };
      }

      function withThreeInputs(srcBytes, titleBytes, scopeBytes, fn) {
        const srcAllocLen = Math.max(1, srcBytes.byteLength);
        const titleAllocLen = Math.max(1, titleBytes.byteLength);
        const scopeAllocLen = Math.max(1, scopeBytes.byteLength);

        const srcPtr = ex.blood_alloc(srcAllocLen, 8);
        const titlePtr = srcPtr !== 0 ? ex.blood_alloc(titleAllocLen, 8) : 0;
        const scopePtr = titlePtr !== 0 ? ex.blood_alloc(scopeAllocLen, 8) : 0;
        if (srcPtr === 0 || titlePtr === 0 || scopePtr === 0) {
          if (scopePtr !== 0) ex.blood_free(scopePtr, scopeAllocLen);
          if (titlePtr !== 0) ex.blood_free(titlePtr, titleAllocLen);
          if (srcPtr !== 0) ex.blood_free(srcPtr, srcAllocLen);
          throw new Error("Scripture Label WASM input allocation failed.");
        }
        try {
          const mem = ex.memory.buffer;
          if (srcBytes.byteLength > 0) new Uint8Array(mem, srcPtr, srcBytes.byteLength).set(srcBytes);
          if (titleBytes.byteLength > 0) new Uint8Array(mem, titlePtr, titleBytes.byteLength).set(titleBytes);
          if (scopeBytes.byteLength > 0) new Uint8Array(mem, scopePtr, scopeBytes.byteLength).set(scopeBytes);
          return fn(srcPtr, srcBytes.byteLength, titlePtr, titleBytes.byteLength, scopePtr, scopeBytes.byteLength);
        } finally {
          ex.blood_free(scopePtr, scopeAllocLen);
          ex.blood_free(titlePtr, titleAllocLen);
          ex.blood_free(srcPtr, srcAllocLen);
        }
      }

      function callGrowingOut(initialCap, invoke) {
        let outCap = Math.max(16384, initialCap);
        while (outCap <= MAX_OUT_CAP) {
          const outPtr = ex.blood_alloc(outCap, 8);
          if (outPtr === 0) throw new Error("Scripture Label WASM output allocation failed.");
          try {
            const rc = Number(invoke(outPtr, outCap));
            if (rc === -2) {
              outCap *= 2;
              continue;
            }
            if (rc < 0) throw new Error("Scripture Label WASM returned error code " + rc + ".");
            return new Uint8Array(ex.memory.buffer.slice(outPtr, outPtr + rc));
          } finally {
            ex.blood_free(outPtr, outCap);
          }
        }
        throw new Error("Scripture Label output exceeded 32 MB safety limit.");
      }

      window.__ilLabel = {
        async init(wasmB64) {
          try {
            if (ex) return { ok: true };
            if (typeof WebAssembly !== "object" || typeof WebAssembly.compile !== "function" || typeof WebAssembly.instantiate !== "function") {
              return { ok: false, error: "WASM is unavailable in this environment (for example, Lockdown Mode is enabled)." };
            }
            const raw = base64ToBytes(wasmB64);
            const mod = await WebAssembly.compile(raw.buffer);
            const imports = WebAssembly.Module.imports(mod);
            if (imports.length !== 0) {
              return { ok: false, error: "Expected 0-import Scripture Label WASM, got " + imports.length + " imports." };
            }
            const inst = await WebAssembly.instantiate(mod, {});
            const exportsObj = inst.exports;
            if (!exportsObj || !exportsObj.memory || typeof exportsObj.blood_alloc !== "function" || typeof exportsObj.blood_free !== "function" || typeof exportsObj.engrave_label_svg !== "function" || typeof exportsObj.engrave_label_json !== "function") {
              return { ok: false, error: "Scripture Label WASM binary is missing required exports." };
            }
            if (typeof exportsObj.__wasm_call_ctors === "function") {
              exportsObj.__wasm_call_ctors();
            }
            ex = exportsObj;
            return { ok: true };
          } catch (err) {
            return { ok: false, error: err && err.message ? String(err.message) : "Could not initialize Scripture Label WASM." };
          }
        },

        renderSvg(src, title, scope, themeId, embedFlag) {
          try {
            if (!ex) return { ok: false, error: "Scripture Label WASM is not initialized." };
            const srcBytes = enc.encode(String(src || ""));
            const titleBytes = enc.encode(String(title || ""));
            const scopeBytes = enc.encode(String(scope || ""));
            const initialCap = Math.max(65536, (embedFlag ? srcBytes.byteLength * 3 : 0) + 49152);
            const bytes = withThreeInputs(srcBytes, titleBytes, scopeBytes, (sp, sl, tp, tl, qp, ql) =>
              callGrowingOut(initialCap, (op, oc) =>
                ex.engrave_label_svg(sp, sl, tp, tl, qp, ql, themeId | 0, embedFlag ? 1 : 0, op, oc)
              )
            );
            const svg = dec.decode(bytes);
            const dims = parseDims(svg);
            const stage = document.getElementById("stage");
            if (stage) stage.innerHTML = svg;
            return { ok: true, svg, svgBytes: bytes.byteLength, width: dims.width, height: dims.height };
          } catch (err) {
            return { ok: false, error: err && err.message ? String(err.message) : "Could not engrave Scripture Label." };
          }
        },

        renderJson(src, title, scope) {
          try {
            if (!ex) return { ok: false, error: "Scripture Label WASM is not initialized." };
            const srcBytes = enc.encode(String(src || ""));
            const titleBytes = enc.encode(String(title || ""));
            const scopeBytes = enc.encode(String(scope || ""));
            const bytes = withThreeInputs(srcBytes, titleBytes, scopeBytes, (sp, sl, tp, tl, qp, ql) =>
              callGrowingOut(32768, (op, oc) =>
                ex.engrave_label_json(sp, sl, tp, tl, qp, ql, op, oc)
              )
            );
            return { ok: true, json: dec.decode(bytes) };
          } catch (err) {
            return { ok: false, error: err && err.message ? String(err.message) : "Could not serialize Scripture Label JSON." };
          }
        },

        async rasterizePng2x(svg, width, height) {
          try {
            const svgBytes = enc.encode(String(svg || ""));
            const dataUrl = "data:image/svg+xml;base64," + bytesToBase64(svgBytes);
            const img = await new Promise((resolve, reject) => {
              const el = new Image();
              el.decoding = "async";
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error("Could not decode SVG for PNG export."));
              el.src = dataUrl;
            });
            const scale = 2;
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(Number(width || 500) * scale));
            canvas.height = Math.max(1, Math.round(Number(height || 700) * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) return { ok: false, error: "Canvas 2D context is unavailable." };
            ctx.scale(scale, scale);
            ctx.drawImage(img, 0, 0, Number(width || 500), Number(height || 700));
            const pngUrl = canvas.toDataURL("image/png");
            const prefix = "data:image/png;base64,";
            if (!pngUrl.startsWith(prefix)) return { ok: false, error: "Could not encode PNG image." };
            return { ok: true, pngBase64: pngUrl.slice(prefix.length) };
          } catch (err) {
            return { ok: false, error: err && err.message ? String(err.message) : "Could not export PNG image." };
          }
        },
      };
    })();
    </script>
    </body>
    </html>
    """
}

struct ScriptureLabelPreviewView: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView {
        webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
