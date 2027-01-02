import Foundation
import Observation
import SwiftUI

enum RawSyncStatus: Equatable, Sendable {
    case local
    case syncing
    case synced(rev: Int?)
    case dirty
    case confirmShrink(String)
    case error(String)

    var isBusy: Bool {
        if case .syncing = self { return true }
        return false
    }
}

struct RawLineJump: Equatable, Sendable {
    let id: UUID
    let line: Int
}

@MainActor
@Observable
final class RawStore {
    var source: String {
        didSet {
            guard source != oldValue else { return }
            handleSourceEdited()
        }
    }

    private(set) var doc: RawParsedDocument
    private(set) var prettyJSON: String = ""
    var currentChapter: String

    // Layout & iPhone Duo Split state (persisted cleanly)
    var viewMode: RawViewMode {
        didSet { UserDefaults.standard.set(viewMode.rawValue, forKey: Keys.viewMode) }
    }
    var compactPane: CompactPane {
        didSet { UserDefaults.standard.set(compactPane.rawValue, forKey: Keys.compactPane) }
    }
    var rawLeading: Bool {
        didSet { UserDefaults.standard.set(rawLeading, forKey: Keys.rawLeading) }
    }
    var splitRatio: Double {
        didSet { UserDefaults.standard.set(splitRatio, forKey: Keys.splitRatio) }
    }
    var theme: RawAppTheme {
        didSet { UserDefaults.standard.set(theme.rawValue, forKey: Keys.theme) }
    }
    var showAST: Bool = false {
        didSet {
            if showAST { prettyJSON = RawFFI.prettyDocumentJSON(source) }
        }
    }

    // Active sheets
    var pickerPresented: Bool = false
    var apiSheetPresented: Bool = false

    // Editor / Reader sync
    var pendingJump: RawLineJump?
    var activeDiagIndex: Int = 0
    var statusToast: String?

    // Interleaf `/v1/leaf` API-Key Sync state
    var apiOrigin: String {
        didSet { UserDefaults.standard.set(apiOrigin, forKey: Keys.apiOrigin) }
    }
    private(set) var hasAPIKey: Bool
    private(set) var syncStatus: RawSyncStatus = .local
    private(set) var etag: String?
    private(set) var lastSyncedSource: String?

    private var saveTask: Task<Void, Never>?
    private var autoPushTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var suppressSyncPush = false

    private enum Keys {
        static let viewMode = "interleaf.raw.viewMode"
        static let compactPane = "interleaf.raw.compactPane"
        static let rawLeading = "interleaf.raw.rawLeading"
        static let splitRatio = "interleaf.raw.splitRatio"
        static let theme = "interleaf.raw.theme"
        static let apiOrigin = "interleaf.raw.apiOrigin"
        static let chapter = "interleaf.raw.chapter"
        static let etag = "interleaf.raw.etag"
    }

    static let starterLeaf = """
    title "Romans 8 — Life in the Spirit"
    v11n eng
    by human:reader
    date 2026-12-15

    @ROM
      note: #intro
        Written from Corinth (~AD 57) before visiting Rome — Paul's fullest exposition of the gospel.

    @ROM.8
      read 2024-03-14, 2025-09-02
      read 2026-12-15 [plan "Church 2026"]
      note: #overview
        Turning point of Romans: bookended by 'no condemnation' (v. 1) and 'no separation' (v. 39).

    @ROM.8.1-2
      mark blue "no condemnation" #justification
      mark gold "law of the Spirit of life" #spirit [tr BSB]
      xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
      xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
      note: #justification
        - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
        - "No condemnation" (G2631 katakrima) answers the verdict of [[ROM.5.16]].

    @ROM.8.15-17
      mark underline "Abba, Father!" #adoption
      xref <-> GAL.4.6 [rel quotes, by ai:claude-sonnet-4, verified human:reader 2026-12-15]
      note: [by ai:gemini-4-neon]
        Compare the Aramaic cry of Jesus in Gethsemane and [[GAL.4.6]].

    chain "Seed of the Woman" [rel fulfills, by human:reader]
      GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

    rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
      where ref in ROM.8 and strongs = G4151
      mark gold #pneuma
    """

    init(initialSource: String? = nil) {
        let ud = UserDefaults.standard
        let diskSource = initialSource ?? Self.loadLocalDraft() ?? Self.starterLeaf
        let parsed = RawFFI.parseDocument(diskSource)

        self.source = diskSource
        self.doc = parsed
        self.viewMode = RawViewMode(rawValue: ud.string(forKey: Keys.viewMode) ?? "") ?? .split
        self.compactPane = CompactPane(rawValue: ud.string(forKey: Keys.compactPane) ?? "") ?? .reader
        self.rawLeading = ud.bool(forKey: Keys.rawLeading)
        let savedRatio = ud.double(forKey: Keys.splitRatio)
        self.splitRatio = savedRatio > 0 ? savedRatio : DuoSplitLayout.defaultRatio
        self.theme = RawAppTheme(rawValue: ud.string(forKey: Keys.theme) ?? "") ?? .paper
        let loadedETag = ud.string(forKey: Keys.etag)
        let loadedHasKey = LeafKeychain.load() != nil
        self.apiOrigin = ud.string(forKey: Keys.apiOrigin) ?? LeafAPIClient.defaultOrigin
        self.etag = loadedETag
        self.hasAPIKey = loadedHasKey
        self.syncStatus = loadedHasKey ? .synced(rev: Self.parseETagRev(loadedETag)) : .local

        if let savedCh = ud.string(forKey: Keys.chapter), OfflineBSB.shared.chapter(savedCh) != nil {
            self.currentChapter = savedCh
        } else {
            self.currentChapter = Self.firstChapter(in: parsed)
        }

        // Support deterministic UI screenshot flags in Simulator tests
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--raw-ink") { self.theme = .ink }
        if args.contains("--raw-paper") { self.theme = .paper }
        if args.contains("--raw-pane") { self.compactPane = .raw }
        if args.contains("--raw-reader") { self.compactPane = .reader }
        if args.contains("--raw-split") { self.viewMode = .split }
        if args.contains("--raw-ast") {
            self.showAST = true
            self.prettyJSON = RawFFI.prettyDocumentJSON(diskSource)
        }
        if args.contains("--raw-api-sheet") { self.apiSheetPresented = true }

        if hasAPIKey && initialSource == nil {
            Task { await pullFromInterleaf(silent: true) }
        }
    }

    // MARK: - Local Persistence

    private static var localDraftURL: URL? {
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let folder = dir.appendingPathComponent("InterleafRaw", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent("study.leaf")
    }

    private static func loadLocalDraft() -> String? {
        guard let url = localDraftURL,
              let text = try? String(contentsOf: url, encoding: .utf8),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        return text
    }

    private static func saveLocalDraft(_ text: String) {
        guard let url = localDraftURL else { return }
        try? Data(text.utf8).write(to: url, options: .atomic)
    }

    // MARK: - Editing, Parsing & Formatting

    private func handleSourceEdited() {
        doc = RawFFI.parseDocument(source)
        if showAST {
            prettyJSON = RawFFI.prettyDocumentJSON(source)
        }
        if activeDiagIndex >= doc.diagnostics.count {
            activeDiagIndex = 0
        }

        let snapshot = source
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            Self.saveLocalDraft(snapshot)
        }

        if hasAPIKey && !suppressSyncPush {
            syncStatus = .dirty
            autoPushTask?.cancel()
            autoPushTask = Task {
                try? await Task.sleep(for: .milliseconds(1200))
                guard !Task.isCancelled else { return }
                await pushToInterleaf(allowShrink: false)
            }
        }
    }

    func applyExternalSource(_ next: String) {
        suppressSyncPush = true
        source = next
        suppressSyncPush = false
        Self.saveLocalDraft(next)
    }

    func formatDocument() {
        let formatted = RawFFI.formatDocument(source)
        if formatted != source {
            source = formatted
            flashToast("Formatted")
            RawHaptics.light()
        } else {
            flashToast("Already canonical")
        }
    }

    func jumpToLine(_ line: Int, openRawIfCompact: Bool = true) {
        if openRawIfCompact {
            if viewMode == .reader {
                viewMode = .split
            }
            compactPane = .raw
        }
        pendingJump = RawLineJump(id: UUID(), line: max(1, line))
    }

    func cycleNextDiagnostic() {
        guard !doc.diagnostics.isEmpty else { return }
        let idx = activeDiagIndex % doc.diagnostics.count
        let d = doc.diagnostics[idx]
        activeDiagIndex = (idx + 1) % doc.diagnostics.count
        jumpToLine(d.line)
    }

    func selectChapter(_ chKey: String) {
        guard OfflineBSB.shared.chapter(chKey) != nil else { return }
        currentChapter = chKey
        UserDefaults.standard.set(chKey, forKey: Keys.chapter)
        showAST = false
    }

    func jumpToRef(_ rawRef: String) {
        if let chKey = OfflineBSB.shared.chapterKey(for: rawRef) {
            selectChapter(chKey)
            RawHaptics.selection()
        }
    }

    func stepChapter(_ delta: Int) {
        let next = OfflineBSB.shared.stepChapter(from: currentChapter, delta: delta)
        selectChapter(next)
        RawHaptics.selection()
    }

    func syncReaderToAnchorAtOffset(_ utf16Offset: Int) {
        let ns = source as NSString
        let clamped = max(0, min(utf16Offset, ns.length))
        let prefix = ns.substring(to: clamped)
        let lines = prefix.components(separatedBy: "\n")
        for rawLine in lines.reversed() {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("@") else { continue }
            let afterAt = trimmed.dropFirst()
            let token = afterAt.prefix { !$0.isWhitespace }
            guard !token.isEmpty else { continue }
            if let parsed = RawFFI.parseRef(String(token)), let ch = parsed.chapter {
                let key = "\(parsed.book).\(ch)"
                if key != currentChapter, OfflineBSB.shared.chapter(key) != nil {
                    currentChapter = key
                    UserDefaults.standard.set(key, forKey: Keys.chapter)
                }
            }
            return
        }
    }

    func toggleCompactPane() {
        compactPane = (compactPane == .reader) ? .raw : .reader
        RawHaptics.selection()
    }

    func cycleViewMode() {
        switch viewMode {
        case .split: viewMode = .raw
        case .raw: viewMode = .reader
        case .reader: viewMode = .split
        }
        RawHaptics.selection()
    }

    func flashToast(_ message: String) {
        statusToast = message
        toastTask?.cancel()
        toastTask = Task {
            try? await Task.sleep(for: .seconds(2.2))
            guard !Task.isCancelled else { return }
            statusToast = nil
        }
    }

    // MARK: - Interleaf `/v1/leaf` API Key Sync

    func connectAPIKey(_ rawKey: String, origin rawOrigin: String) async {
        let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let orig = rawOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        apiOrigin = orig.isEmpty ? LeafAPIClient.defaultOrigin : orig
        guard !key.isEmpty else {
            syncStatus = .error("Enter an API key.")
            return
        }
        LeafKeychain.save(key)
        hasAPIKey = true
        etag = nil
        UserDefaults.standard.removeObject(forKey: Keys.etag)
        await pullFromInterleaf(silent: false)
    }

    func disconnectAPIKey() {
        autoPushTask?.cancel()
        LeafKeychain.delete()
        hasAPIKey = false
        etag = nil
        lastSyncedSource = nil
        UserDefaults.standard.removeObject(forKey: Keys.etag)
        syncStatus = .local
        flashToast("Disconnected")
    }

    func pullFromInterleaf(silent: Bool = false) async {
        guard let key = LeafKeychain.load() else {
            hasAPIKey = false
            syncStatus = .local
            return
        }
        syncStatus = .syncing
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        do {
            let res = try await client.pullText(ifNoneMatch: etag)
            if res.modified, let remoteText = res.text {
                let isStarterLocal = (source == Self.starterLeaf && lastSyncedSource == nil)
                let finalText: String
                if isStarterLocal || lastSyncedSource == source || remoteText == source {
                    finalText = remoteText
                } else {
                    let merged = RawFFI.mergeLeafForSync(local: source, remote: remoteText, base: lastSyncedSource)
                    finalText = merged.merged
                }
                etag = res.etag
                if let e = res.etag { UserDefaults.standard.set(e, forKey: Keys.etag) }
                lastSyncedSource = remoteText
                applyExternalSource(finalText)
                if OfflineBSB.shared.chapter(currentChapter) == nil || isStarterLocal {
                    currentChapter = Self.firstChapter(in: doc)
                }
                syncStatus = .synced(rev: Self.parseETagRev(res.etag))
                if !silent { flashToast("Pulled from Interleaf") }
            } else {
                syncStatus = .synced(rev: Self.parseETagRev(res.etag))
                if !silent { flashToast("Up to date") }
            }
        } catch {
            syncStatus = .error(error.localizedDescription)
        }
    }

    func pushToInterleaf(allowShrink: Bool = false) async {
        guard let key = LeafKeychain.load() else {
            hasAPIKey = false
            syncStatus = .local
            return
        }
        syncStatus = .syncing
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        let localSnapshot = source

        do {
            var currentETag = etag
            if currentETag == nil || currentETag?.isEmpty == true {
                let head = try await client.pullText(ifNoneMatch: nil)
                currentETag = head.etag ?? "\"0\""
                if let remote = head.text, lastSyncedSource == nil {
                    lastSyncedSource = remote
                }
            }
            let res = try await client.putText(localSnapshot, ifMatch: currentETag ?? "\"0\"", allowShrink: allowShrink)
            etag = res.etag
            UserDefaults.standard.set(res.etag, forKey: Keys.etag)
            if res.merged, let mergedRemote = res.source {
                lastSyncedSource = mergedRemote
                if source == localSnapshot {
                    applyExternalSource(mergedRemote)
                }
            } else {
                lastSyncedSource = localSnapshot
            }
            syncStatus = .synced(rev: res.rev > 0 ? res.rev : Self.parseETagRev(res.etag))
            if allowShrink { flashToast("Pushed") }
        } catch LeafAPIError.preconditionFailed(let remoteETag, let remoteSource) {
            // Automatic 3-way semantic merge via single-source Rust FFI and single clean retry
            let merged = RawFFI.mergeLeafForSync(local: localSnapshot, remote: remoteSource, base: lastSyncedSource)
            let retryETag = remoteETag ?? "\"0\""
            do {
                let retryRes = try await client.putText(merged.merged, ifMatch: retryETag, allowShrink: allowShrink)
                etag = retryRes.etag
                UserDefaults.standard.set(retryRes.etag, forKey: Keys.etag)
                let finalText = (retryRes.merged ? retryRes.source : nil) ?? merged.merged
                lastSyncedSource = finalText
                applyExternalSource(finalText)
                syncStatus = .synced(rev: retryRes.rev > 0 ? retryRes.rev : Self.parseETagRev(retryRes.etag))
                flashToast("Merged & synced")
            } catch {
                syncStatus = .error(error.localizedDescription)
            }
        } catch LeafAPIError.shrinkGuardRequired(let msg) {
            syncStatus = .confirmShrink(msg)
        } catch {
            syncStatus = .error(error.localizedDescription)
        }
    }

    static func firstChapter(in doc: RawParsedDocument) -> String {
        var fallback: String?
        for art in doc.artifacts {
            if let parsed = RawFFI.parseRef(art.ref) {
                if let ch = parsed.chapter {
                    let key = "\(parsed.book).\(ch)"
                    if OfflineBSB.shared.chapter(key) != nil { return key }
                } else if fallback == nil {
                    let key = "\(parsed.book).1"
                    if OfflineBSB.shared.chapter(key) != nil { fallback = key }
                }
            }
        }
        return fallback ?? "ROM.8"
    }

    static func parseETagRev(_ etag: String?) -> Int? {
        guard var s = etag?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        if s.hasPrefix("W/") { s = String(s.dropFirst(2)) }
        s = s.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
        return Int(s)
    }
}
