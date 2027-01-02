import Foundation
import Observation
import SwiftUI

enum RawSyncStatus: Equatable, Sendable {
    case local
    case syncing
    case synced(rev: Int?)
    case readOnly(rev: Int?)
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

struct RawRangeJump: Equatable, Sendable {
    let id: UUID
    let range: NSRange
    let focusEditor: Bool

    init(id: UUID = UUID(), range: NSRange, focusEditor: Bool = false) {
        self.id = id
        self.range = range
        self.focusEditor = focusEditor
    }
}

enum RawQuickCaptureKind: Equatable, Sendable {
    case note
    case mark(RawMarkStyle)
    case xref
    case draft
}

@MainActor
@Observable
final class RawStore {
    // Multi-leaf library
    private let libraryRoot: URL
    private(set) var leaves: [LeafEntry] = []
    private(set) var activeLeafID: String = ""

    var activeLeaf: LeafEntry? {
        leaves.first(where: { $0.id == activeLeafID })
    }

    var isActiveReadOnly: Bool {
        activeLeaf?.isReadOnly == true
    }

    /// Full `.leaf` source of the active leaf.
    private(set) var source: String
    /// Text currently displayed in the RAW editor (`source` in `.all`, chapter slice in `.chapter`).
    private(set) var editorText: String
    /// Incremented ONLY on external buffer replacements (leaf/scope/chapter switch, Format, Order, Pull)
    /// so `RawSyntaxTextView` never replaces `NSTextStorage` characters during user typing (zero scroll jolt).
    private(set) var editorRevision: Int = 0
    /// Whether the latest `editorRevision` should reset scroll to top (true on leaf/scope switch, false on Format/Order/Stamp).
    private(set) var resetScrollOnNextRevision: Bool = false

    private(set) var doc: RawParsedDocument
    private(set) var prettyJSON: String = ""
    var currentChapter: String

    // Basic web RAW tools (Old Growth floor)
    var scriptScope: RawScriptScope {
        didSet {
            guard scriptScope != oldValue else { return }
            UserDefaults.standard.set(scriptScope.rawValue, forKey: Keys.scriptScope)
            refreshEditorSlice(resetScroll: true)
        }
    }
    var orderMode: RawOrderMode {
        didSet { UserDefaults.standard.set(orderMode.rawValue, forKey: Keys.orderMode) }
    }
    var findOpen: Bool = false {
        didSet {
            if !findOpen {
                findQuery = ""
                findMatches = []
                activeFindIndex = 0
            }
        }
    }
    var findQuery: String = "" {
        didSet { recomputeFindMatches(scrollToFirst: true) }
    }
    private(set) var findMatches: [NSRange] = []
    private(set) var activeFindIndex: Int = 0
    private(set) var lastCaretUTF16Offset: Int = 0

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
    var leavesSheetPresented: Bool = false
    var githubSheetPresented: Bool = false

    // Editor / Reader sync
    var pendingJump: RawLineJump?
    var pendingRangeJump: RawRangeJump?
    var activeDiagIndex: Int = 0
    var statusToast: String?

    // Interleaf `/v1/leaf` API-Key Sync state
    var apiOrigin: String {
        didSet { UserDefaults.standard.set(apiOrigin, forKey: Keys.apiOrigin) }
    }
    private(set) var hasAPIKey: Bool
    private(set) var remoteScopes: [String] = []
    private(set) var syncStatus: RawSyncStatus = .local
    private(set) var etag: String?
    private(set) var lastSyncedSource: String?

    // Optional GitHub Backup state (populated only when `/api/me/backup/github` reports `connected: true`)
    private(set) var githubBackup: GitHubBackupStatus?
    private(set) var githubCommits: [GitHubCommit] = []
    private(set) var githubBusy: Bool = false
    private(set) var githubError: String?

    var isGitHubEnabled: Bool {
        hasAPIKey && (githubBackup?.connected == true)
    }

    var remoteLeafIsReadOnly: Bool {
        leaves.first(where: { $0.id == LeafLibrary.remoteLeafID })?.isReadOnly == true
    }

    private var saveTask: Task<Void, Never>?
    private var autoPushTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?

    private enum Keys {
        static let viewMode = "interleaf.raw.viewMode"
        static let compactPane = "interleaf.raw.compactPane"
        static let rawLeading = "interleaf.raw.rawLeading"
        static let splitRatio = "interleaf.raw.splitRatio"
        static let theme = "interleaf.raw.theme"
        static let apiOrigin = "interleaf.raw.apiOrigin"
        static let chapter = "interleaf.raw.chapter"
        static let etag = "interleaf.raw.etag"
        static let scriptScope = "interleaf.raw.scriptScope"
        static let orderMode = "interleaf.raw.orderMode"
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

    init(initialSource: String? = nil, libraryRoot: URL? = nil) {
        let ud = UserDefaults.standard
        let root = LeafLibrary.baseDirectory(customRoot: libraryRoot)
        self.libraryRoot = root

        let manifest: LeafManifest
        let loadedSource: String
        if let initialSource {
            let entry = LeafEntry(
                id: "test-1",
                name: LeafLibrary.deriveName(from: initialSource, fallback: "study.leaf"),
                kind: .local,
                origin: nil,
                etag: nil,
                scopes: [],
                readOnly: false,
                updatedAt: Date()
            )
            LeafLibrary.saveText(initialSource, for: entry.id, in: root)
            manifest = LeafManifest(activeId: entry.id, entries: [entry])
            LeafLibrary.saveManifest(manifest, in: root)
            loadedSource = initialSource
        } else {
            manifest = LeafLibrary.loadManifest(in: root, defaultSource: Self.starterLeaf)
            loadedSource = LeafLibrary.loadText(for: manifest.activeId, in: root) ?? Self.starterLeaf
        }

        self.leaves = manifest.entries
        self.activeLeafID = manifest.activeId
        let parsed = RawFFI.parseDocument(loadedSource)

        self.source = loadedSource
        self.doc = parsed
        let initialScope = RawScriptScope(rawValue: ud.string(forKey: Keys.scriptScope) ?? "") ?? .all
        self.scriptScope = initialScope
        self.orderMode = RawOrderMode(rawValue: ud.string(forKey: Keys.orderMode) ?? "") ?? .recent
        self.viewMode = RawViewMode(rawValue: ud.string(forKey: Keys.viewMode) ?? "") ?? .split
        self.compactPane = CompactPane(rawValue: ud.string(forKey: Keys.compactPane) ?? "") ?? .reader
        self.rawLeading = ud.bool(forKey: Keys.rawLeading)
        let savedRatio = ud.double(forKey: Keys.splitRatio)
        self.splitRatio = savedRatio > 0 ? savedRatio : DuoSplitLayout.defaultRatio
        self.theme = RawAppTheme(rawValue: ud.string(forKey: Keys.theme) ?? "") ?? .paper

        let activeEntry = manifest.entries.first(where: { $0.id == manifest.activeId })
        let loadedETag = activeEntry?.etag ?? ud.string(forKey: Keys.etag)
        let loadedHasKey = (initialSource == nil) && (LeafKeychain.load() != nil)
        self.apiOrigin = activeEntry?.origin ?? ud.string(forKey: Keys.apiOrigin) ?? LeafAPIClient.defaultOrigin
        self.etag = loadedETag
        self.hasAPIKey = loadedHasKey
        self.remoteScopes = activeEntry?.scopes ?? []

        if let activeEntry, activeEntry.isRemote {
            if activeEntry.isReadOnly {
                self.syncStatus = .readOnly(rev: Self.parseETagRev(activeEntry.etag))
            } else if loadedHasKey {
                self.syncStatus = .synced(rev: Self.parseETagRev(activeEntry.etag))
            } else {
                self.syncStatus = .local
            }
        } else {
            self.syncStatus = .local
        }

        let resolvedChapter: String
        if let savedCh = ud.string(forKey: Keys.chapter), OfflineBSB.shared.chapter(savedCh) != nil {
            resolvedChapter = savedCh
        } else {
            resolvedChapter = Self.firstChapter(in: parsed)
        }
        self.currentChapter = resolvedChapter

        if initialScope == .chapter {
            self.editorText = RawFFI.extractChapterScript(source: loadedSource, chapterRef: resolvedChapter).text
        } else {
            self.editorText = loadedSource
        }

        // Deterministic launch flags for Simulator verification
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--raw-ink") { self.theme = .ink }
        if args.contains("--raw-paper") { self.theme = .paper }
        if args.contains("--raw-pane") { self.compactPane = .raw }
        if args.contains("--raw-reader") { self.compactPane = .reader }
        if args.contains("--raw-split") { self.viewMode = .split }
        if args.contains("--raw-ast") {
            self.showAST = true
            self.prettyJSON = RawFFI.prettyDocumentJSON(loadedSource)
        }
        if args.contains("--raw-api-sheet") { self.apiSheetPresented = true }
        if args.contains("--raw-leaves-sheet") { self.leavesSheetPresented = true }
        if args.contains("--raw-github-sheet") {
            self.githubBackup = GitHubBackupStatus(
                configured: true,
                connected: true,
                owner: "dpshde",
                repo: "study-bible",
                branch: "main",
                path: "study.leaf",
                login: "dpshde",
                dirty: true,
                lastBackedUpAt: Date().timeIntervalSince1970 * 1000,
                lastCommitSha: "a1b2c3d4e5f60",
                lastError: nil
            )
            self.githubCommits = [
                GitHubCommit(sha: "a1b2c3d4e5f60", shortSha: "a1b2c3d", parentSha: "9f8e7d6c5b4a0", message: "ROM.8: add justification note & gold mark", author: "dylan shade", timestampSec: Date().timeIntervalSince1970 - 900, htmlUrl: "https://github.com/dpshde/study-bible/commit/a1b2c3d4e5f60"),
                GitHubCommit(sha: "9f8e7d6c5b4a0", shortSha: "9f8e7d6", parentSha: nil, message: "Initial study.leaf backup", author: "dylan shade", timestampSec: Date().timeIntervalSince1970 - 86400, htmlUrl: "https://github.com/dpshde/study-bible/commit/9f8e7d6c5b4a0"),
            ]
            self.hasAPIKey = true
            self.githubSheetPresented = true
        }
        if args.contains("--raw-find") { self.findOpen = true }
        if args.contains("--raw-chapter-scope") {
            self.scriptScope = .chapter
            self.editorText = RawFFI.extractChapterScript(source: loadedSource, chapterRef: resolvedChapter).text
        }

        if loadedHasKey && initialSource == nil {
            Task { await pullFromInterleaf(silent: true) }
        }
    }

    // MARK: - Persistence Helpers

    private func persistManifest() {
        LeafLibrary.saveManifest(LeafManifest(activeId: activeLeafID, entries: leaves), in: libraryRoot)
    }

    private func scheduleDiskSave(leafID: String, text: String) {
        saveTask?.cancel()
        let root = libraryRoot
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            LeafLibrary.saveText(text, for: leafID, in: root)
        }
    }

    private func touchActiveEntryMetadata(newSource: String) {
        guard let idx = leaves.firstIndex(where: { $0.id == activeLeafID }) else { return }
        leaves[idx].updatedAt = Date()
        if leaves[idx].kind == .local && leaves[idx].name == "Untitled.leaf" {
            let derived = LeafLibrary.deriveName(from: newSource, fallback: "Untitled.leaf")
            if derived != "Untitled.leaf" {
                leaves[idx].name = derived
            }
        }
        persistManifest()
    }

    // MARK: - Multi-Leaf Operations

    func selectLeaf(_ id: String) {
        guard id != activeLeafID, let target = leaves.first(where: { $0.id == id }) else { return }
        saveTask?.cancel()
        LeafLibrary.saveText(source, for: activeLeafID, in: libraryRoot)
        autoPushTask?.cancel()

        activeLeafID = id
        let text = LeafLibrary.loadText(for: id, in: libraryRoot) ?? ""
        applyReplacedSource(text, resetScroll: true)
        if OfflineBSB.shared.chapter(currentChapter) == nil {
            currentChapter = Self.firstChapter(in: doc)
        }
        updateSyncStatusForActiveLeaf(target)
        persistManifest()
        RawHaptics.selection()
    }

    @discardableResult
    func duplicateActiveLeaf(named customName: String? = nil) -> LeafEntry {
        let baseName = activeLeaf?.name ?? LeafLibrary.deriveName(from: source, fallback: "study.leaf")
        let name = customName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            ? customName!.trimmingCharacters(in: .whitespacesAndNewlines)
            : LeafLibrary.uniqueCopyName(base: baseName, existing: leaves)
        let newID = "local-\(UUID().uuidString.prefix(8).lowercased())"
        let entry = LeafEntry(
            id: newID,
            name: name,
            kind: .local,
            origin: nil,
            etag: nil,
            scopes: [],
            readOnly: false,
            updatedAt: Date()
        )
        LeafLibrary.saveText(source, for: newID, in: libraryRoot)
        leaves.append(entry)
        activeLeafID = newID
        autoPushTask?.cancel()
        syncStatus = .local
        persistManifest()
        // Keep exact same editor text & scroll position while unlocking editability cleanly
        flashToast("Duplicated as \(name)")
        RawHaptics.light()
        return entry
    }

    @discardableResult
    func createLocalLeaf(name rawName: String? = nil, initialContent: String? = nil) -> LeafEntry {
        saveTask?.cancel()
        LeafLibrary.saveText(source, for: activeLeafID, in: libraryRoot)
        autoPushTask?.cancel()

        let trimmed = rawName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let name = trimmed.isEmpty ? nextUntitledName() : trimmed
        let newID = "local-\(UUID().uuidString.prefix(8).lowercased())"
        let today = Self.todayIsoDate()
        let content = initialContent ?? """
        title "\(name)"
        v11n eng
        by human:reader
        date \(today)

        @\(currentChapter)
          note:
            
        """
        let entry = LeafEntry(
            id: newID,
            name: name,
            kind: .local,
            origin: nil,
            etag: nil,
            scopes: [],
            readOnly: false,
            updatedAt: Date()
        )
        LeafLibrary.saveText(content, for: newID, in: libraryRoot)
        leaves.append(entry)
        activeLeafID = newID
        syncStatus = .local
        applyReplacedSource(content, resetScroll: true)
        persistManifest()
        flashToast("Created \(name)")
        RawHaptics.light()
        return entry
    }

    func renameLeaf(_ id: String, to rawName: String) {
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let idx = leaves.firstIndex(where: { $0.id == id }) else { return }
        leaves[idx].name = name
        leaves[idx].updatedAt = Date()
        persistManifest()
    }

    func deleteLocalLeaf(_ id: String) {
        guard let idx = leaves.firstIndex(where: { $0.id == id }),
              leaves[idx].kind == .local,
              leaves.count > 1
        else { return }
        leaves.remove(at: idx)
        LeafLibrary.deleteFile(for: id, in: libraryRoot)
        if activeLeafID == id, let fallback = leaves.first {
            activeLeafID = fallback.id
            let text = LeafLibrary.loadText(for: fallback.id, in: libraryRoot) ?? ""
            applyReplacedSource(text, resetScroll: true)
            updateSyncStatusForActiveLeaf(fallback)
        }
        persistManifest()
        RawHaptics.light()
    }

    private func nextUntitledName() -> String {
        let existing = Set(leaves.map { $0.name.lowercased() })
        if !existing.contains("untitled") { return "Untitled" }
        var n = 2
        while existing.contains("untitled \(n)") { n += 1 }
        return "Untitled \(n)"
    }

    private func updateSyncStatusForActiveLeaf(_ entry: LeafEntry) {
        guard entry.isRemote else {
            syncStatus = .local
            return
        }
        if entry.isReadOnly {
            syncStatus = .readOnly(rev: Self.parseETagRev(entry.etag))
        } else if hasAPIKey {
            syncStatus = .synced(rev: Self.parseETagRev(entry.etag))
        } else {
            syncStatus = .local
        }
    }

    // MARK: - Editing, Scoping, Ordering, Stamping & Formatting (Zero-Jolt)

    /// Called strictly from `UITextView` user typing — never bumps `editorRevision` so scroll never jolts.
    func handleUserEditorEdit(_ nextEditorText: String) {
        guard !isActiveReadOnly else {
            // Defend at store boundary: revert any programmatic write attempt on read-only leaf
            bumpEditorRevision(resetScroll: false)
            flashToast("Read-only — duplicate to edit")
            return
        }
        guard nextEditorText != editorText else { return }
        editorText = nextEditorText

        let nextFullSource: String
        if scriptScope == .chapter {
            nextFullSource = RawFFI.spliceChapterScript(source: source, chapterRef: currentChapter, editedText: nextEditorText)
        } else {
            nextFullSource = nextEditorText
        }

        commitFullSourceMutation(nextFullSource, fromUserTyping: true)
    }

    private func commitFullSourceMutation(_ nextFullSource: String, fromUserTyping: Bool) {
        source = nextFullSource
        doc = RawFFI.parseDocument(nextFullSource)
        if showAST {
            prettyJSON = RawFFI.prettyDocumentJSON(nextFullSource)
        }
        if activeDiagIndex >= doc.diagnostics.count {
            activeDiagIndex = 0
        }
        if findOpen && !findQuery.isEmpty {
            recomputeFindMatches(scrollToFirst: false)
        }

        scheduleDiskSave(leafID: activeLeafID, text: nextFullSource)
        touchActiveEntryMetadata(newSource: nextFullSource)

        if !fromUserTyping {
            refreshEditorSlice(resetScroll: false)
        }

        // Only push automatically if active leaf is a WRITABLE remote leaf with an API key
        if let active = activeLeaf, active.isRemote, !active.isReadOnly, hasAPIKey {
            syncStatus = .dirty
            autoPushTask?.cancel()
            autoPushTask = Task {
                try? await Task.sleep(for: .milliseconds(1200))
                guard !Task.isCancelled else { return }
                await pushToInterleaf(allowShrink: false)
            }
        }
    }

    private func applyReplacedSource(_ next: String, resetScroll: Bool) {
        source = next
        doc = RawFFI.parseDocument(next)
        if showAST {
            prettyJSON = RawFFI.prettyDocumentJSON(next)
        }
        if activeDiagIndex >= doc.diagnostics.count {
            activeDiagIndex = 0
        }
        LeafLibrary.saveText(next, for: activeLeafID, in: libraryRoot)
        refreshEditorSlice(resetScroll: resetScroll)
    }

    private func refreshEditorSlice(resetScroll: Bool) {
        if scriptScope == .chapter {
            editorText = RawFFI.extractChapterScript(source: source, chapterRef: currentChapter).text
        } else {
            editorText = source
        }
        bumpEditorRevision(resetScroll: resetScroll)
        if findOpen && !findQuery.isEmpty {
            recomputeFindMatches(scrollToFirst: false)
        }
    }

    private func bumpEditorRevision(resetScroll: Bool) {
        resetScrollOnNextRevision = resetScroll
        editorRevision &+= 1
    }

    func formatDocument() {
        guard !isActiveReadOnly else {
            flashToast("Read-only — duplicate to format")
            return
        }
        let formatted = RawFFI.formatDocument(source)
        if formatted != source {
            commitFullSourceMutation(formatted, fromUserTyping: false)
            flashToast("Formatted")
            RawHaptics.light()
        } else {
            flashToast("Already canonical")
        }
    }

    func applyOrder(_ mode: RawOrderMode) {
        orderMode = mode
        guard !isActiveReadOnly else {
            flashToast("Read-only — duplicate to reorder")
            return
        }
        let ordered = RawFFI.orderDocument(source, mode: mode)
        if ordered != source {
            commitFullSourceMutation(ordered, fromUserTyping: false)
            flashToast("Ordered: \(mode.label)")
            RawHaptics.light()
        } else {
            flashToast("Already \(mode.label.lowercased())")
        }
    }

    func stampTodayAtCaret() {
        guard !isActiveReadOnly else {
            flashToast("Read-only — duplicate to edit")
            return
        }
        let lineNum = lineNumber(atUTF16Offset: lastCaretUTF16Offset, in: editorText)
        let today = Self.todayIsoDate()
        if scriptScope == .chapter {
            let stampedSlice = RawFFI.stampStatementLineDate(source: editorText, lineNum: lineNum, date: today)
            if stampedSlice != editorText {
                let spliced = RawFFI.spliceChapterScript(source: source, chapterRef: currentChapter, editedText: stampedSlice)
                commitFullSourceMutation(spliced, fromUserTyping: false)
                flashToast("Stamped \(today)")
                RawHaptics.light()
            } else {
                flashToast("Line already dated")
            }
        } else {
            let stamped = RawFFI.stampStatementLineDate(source: source, lineNum: lineNum, date: today)
            if stamped != source {
                commitFullSourceMutation(stamped, fromUserTyping: false)
                flashToast("Stamped \(today)")
                RawHaptics.light()
            } else {
                flashToast("Line already dated")
            }
        }
    }

    // MARK: - Find in RAW

    func toggleFind() {
        findOpen.toggle()
        if findOpen {
            if viewMode == .reader { viewMode = .split }
            compactPane = .raw
        }
        RawHaptics.selection()
    }

    func recomputeFindMatches(scrollToFirst: Bool) {
        let q = findQuery.trimmingCharacters(in: .newlines)
        guard !q.isEmpty else {
            findMatches = []
            activeFindIndex = 0
            return
        }
        let ns = editorText as NSString
        var matches: [NSRange] = []
        var searchStart = 0
        while searchStart < ns.length && matches.count < 500 {
            let r = ns.range(
                of: q,
                options: [.caseInsensitive],
                range: NSRange(location: searchStart, length: ns.length - searchStart)
            )
            if r.location == NSNotFound || r.length == 0 { break }
            matches.append(r)
            searchStart = NSMaxRange(r)
        }
        findMatches = matches
        if matches.isEmpty {
            activeFindIndex = 0
        } else {
            activeFindIndex = min(activeFindIndex, matches.count - 1)
            if scrollToFirst {
                pendingRangeJump = RawRangeJump(id: UUID(), range: matches[activeFindIndex])
            }
        }
    }

    func stepFindMatch(_ delta: Int) {
        guard !findMatches.isEmpty else { return }
        let count = findMatches.count
        activeFindIndex = ((activeFindIndex + delta) % count + count) % count
        pendingRangeJump = RawRangeJump(id: UUID(), range: findMatches[activeFindIndex])
        RawHaptics.selection()
    }

    // MARK: - Navigation & Sync

    func jumpToLine(_ line: Int, openRawIfCompact: Bool = true) {
        if openRawIfCompact {
            if viewMode == .reader { viewMode = .split }
            compactPane = .raw
        }
        if scriptScope == .chapter {
            let slice = RawFFI.extractChapterScript(source: source, chapterRef: currentChapter)
            if let sliceIdx = slice.lineMap.firstIndex(where: { $0 == line }) {
                pendingJump = RawLineJump(id: UUID(), line: sliceIdx + 1)
                return
            }
            scriptScope = .all
        }
        pendingJump = RawLineJump(id: UUID(), line: max(1, line))
    }

    /// Scroll-links RAW to the tapped Reader verse (or nearest block in its chapter).
    /// In split view, scrolls RAW silently without stealing focus; in compact mode, opens RAW if an anchor exists.
    func scrollRawToVerse(_ verseRef: String, isSplitActive: Bool) {
        let targetLine = bestLineInDocument(forVerse: verseRef)
        if let line = targetLine {
            jumpToLine(line, openRawIfCompact: !isSplitActive)
            RawHaptics.selection()
        } else if isSplitActive {
            flashToast("Hold \(RawFFI.humanRefLabel(verseRef)) to add")
        } else {
            flashToast("Hold \(RawFFI.humanRefLabel(verseRef)) to capture")
        }
    }

    func bestLineInDocument(forVerse verseRef: String) -> Int? {
        // 1. Exact verse or range touching this verse
        for art in doc.artifacts {
            let r = art.ref
            if r == verseRef { return art.line }
            if let parsed = RawFFI.parseRef(r), parsed.isVerseOrRange, RawFFI.refInScope(verseRef, scope: r) {
                return art.line
            }
        }
        // 2. Fallback to chapter block if present
        if let chKey = OfflineBSB.shared.chapterKey(for: verseRef) {
            for art in doc.artifacts where art.ref == chKey {
                return art.line
            }
            for art in doc.artifacts where art.ref.hasPrefix(chKey + ".") {
                return art.line
            }
        }
        return nil
    }

    /// Instant quick-capture from holding any verse in Reader: inserts a canonical `.leaf` block/statement
    /// for `verseRef`, scrolls RAW to it, and places the cursor ready to type immediately.
    func startQuickCapture(_ kind: RawQuickCaptureKind, verseRef: String) {
        guard !isActiveReadOnly else {
            flashToast("Read-only — duplicate to edit")
            return
        }
        let today = Self.todayIsoDate()
        let (snippet, cursorOffsetInSnippet): (String, Int) = {
            switch kind {
            case .note:
                let s = "  note: [date \(today)]\n    "
                return (s, (s as NSString).length)
            case .mark(let style):
                let name = (style == .none) ? "gold" : style.rawValue
                let prefix = "  mark \(name) \""
                let s = "\(prefix)\" [date \(today)]"
                return (s, (prefix as NSString).length)
            case .xref:
                let prefix = "  xref -> "
                let s = "\(prefix)[date \(today)]"
                return (s, (prefix as NSString).length)
            case .draft:
                let prefix = "  :::\n    "
                let s = "\(prefix)\n  :::"
                return (s, (prefix as NSString).length)
            }
        }()

        // Work directly in the currently displayed buffer (`editorText`) and splice cleanly if chapter-scoped
        let base = editorText
        let anchorHeader = "@\(verseRef)"
        let nextEditorText: String
        let caretUTF16: Int

        if let insertPos = Self.endOfBlockOffset(forAnchor: anchorHeader, in: base) {
            let ns = base as NSString
            let prefix = ns.substring(to: insertPos)
            let suffix = ns.substring(from: insertPos)
            let needsLeadingNewline = !prefix.isEmpty && !prefix.hasSuffix("\n")
            let lead = needsLeadingNewline ? "\n" : ""
            let trail = suffix.isEmpty || suffix.hasPrefix("\n") ? "" : "\n"
            nextEditorText = prefix + lead + snippet + trail + suffix
            caretUTF16 = (prefix as NSString).length + (lead as NSString).length + cursorOffsetInSnippet
        } else {
            let trimmedTail = base.trimmingCharacters(in: .whitespacesAndNewlines)
            let sep = trimmedTail.isEmpty ? "" : "\n\n"
            let blockHeader = "\(anchorHeader)\n"
            nextEditorText = trimmedTail + sep + blockHeader + snippet + "\n"
            caretUTF16 = (trimmedTail as NSString).length + (sep as NSString).length + (blockHeader as NSString).length + cursorOffsetInSnippet
        }

        let nextFullSource: String
        if scriptScope == .chapter {
            nextFullSource = RawFFI.spliceChapterScript(source: source, chapterRef: currentChapter, editedText: nextEditorText)
        } else {
            nextFullSource = nextEditorText
        }

        // Ensure RAW pane is visible
        if viewMode == .reader { viewMode = .split }
        compactPane = .raw

        commitFullSourceMutation(nextFullSource, fromUserTyping: false)
        // Re-locate exact caret in the freshly updated `editorText`
        let safeCaret = min(caretUTF16, (editorText as NSString).length)
        pendingRangeJump = RawRangeJump(id: UUID(), range: NSRange(location: safeCaret, length: 0), focusEditor: true)
        RawHaptics.light()
    }

    private static func endOfBlockOffset(forAnchor anchor: String, in text: String) -> Int? {
        let ns = text as NSString
        var offset = 0
        var insideTarget = false
        var lastContentEnd: Int?

        while offset < ns.length {
            let lineRange = ns.lineRange(for: NSRange(location: offset, length: 0))
            let line = ns.substring(with: lineRange)
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if !insideTarget {
                if trimmed == anchor || trimmed.hasPrefix(anchor + " ") {
                    insideTarget = true
                    lastContentEnd = NSMaxRange(lineRange)
                }
            } else {
                if trimmed.hasPrefix("@") || trimmed.hasPrefix("chain ") || trimmed.hasPrefix("rule ") {
                    return lastContentEnd
                }
                if !trimmed.isEmpty {
                    lastContentEnd = NSMaxRange(lineRange)
                }
            }
            if lineRange.length == 0 { break }
            offset = NSMaxRange(lineRange)
        }
        return insideTarget ? lastContentEnd : nil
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
        let changed = (currentChapter != chKey)
        currentChapter = chKey
        UserDefaults.standard.set(chKey, forKey: Keys.chapter)
        showAST = false
        if changed && scriptScope == .chapter {
            refreshEditorSlice(resetScroll: true)
        }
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

    func handleCaretMoved(utf16Offset: Int) {
        lastCaretUTF16Offset = utf16Offset
        guard scriptScope == .all else { return }
        let ns = editorText as NSString
        let clamped = max(0, min(utf16Offset, ns.length))
        let prefix = ns.substring(to: clamped)
        let lines = prefix.components(separatedBy: "\n")
        for rawLine in lines.reversed() {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("@") else { continue }
            let token = trimmed.dropFirst().prefix { !$0.isWhitespace }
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

    // MARK: - Interleaf `/v1/leaf` API Key Sync (With Strict Read-Only Enforcement)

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
        await pullFromInterleaf(silent: false, activateRemote: true)
    }

    func disconnectAPIKey() {
        autoPushTask?.cancel()
        LeafKeychain.delete()
        hasAPIKey = false
        etag = nil
        lastSyncedSource = nil
        remoteScopes = []
        githubBackup = nil
        githubCommits = []
        githubError = nil
        githubSheetPresented = false
        UserDefaults.standard.removeObject(forKey: Keys.etag)
        // Convert remote entry into a disconnected local snapshot only if user had no other leaves,
        // otherwise remove the remote entry and switch to a local leaf.
        if let rIdx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID }) {
            if leaves.count > 1 {
                leaves.remove(at: rIdx)
                LeafLibrary.deleteFile(for: LeafLibrary.remoteLeafID, in: libraryRoot)
                if activeLeafID == LeafLibrary.remoteLeafID, let first = leaves.first {
                    activeLeafID = first.id
                    let text = LeafLibrary.loadText(for: first.id, in: libraryRoot) ?? Self.starterLeaf
                    applyReplacedSource(text, resetScroll: true)
                }
            } else {
                leaves[rIdx].kind = .local
                leaves[rIdx].readOnly = false
                leaves[rIdx].etag = nil
                leaves[rIdx].scopes = []
            }
            persistManifest()
        }
        syncStatus = .local
        flashToast("Disconnected")
    }

    /// Configures a remote leaf entry directly (used by live sync and deterministic unit tests).
    func applyRemotePullResult(
        text: String?,
        etag newETag: String?,
        scopes: [String]?,
        origin: String,
        activateRemote: Bool
    ) {
        let detectedReadOnly: Bool = {
            if let scopes {
                return !LeafPullResponse.scopesAllowWrite(scopes)
            }
            return leaves.first(where: { $0.id == LeafLibrary.remoteLeafID })?.readOnly ?? false
        }()
        if let scopes { remoteScopes = scopes }

        let existingIdx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID })
        let prevRemoteText = existingIdx != nil ? LeafLibrary.loadText(for: LeafLibrary.remoteLeafID, in: libraryRoot) : nil

        let finalRemoteText: String
        if let remoteText = text {
            if detectedReadOnly || prevRemoteText == nil || prevRemoteText == lastSyncedSource || prevRemoteText == remoteText {
                finalRemoteText = remoteText
            } else {
                let merged = RawFFI.mergeLeafForSync(local: prevRemoteText ?? remoteText, remote: remoteText, base: lastSyncedSource)
                finalRemoteText = merged.merged
            }
            lastSyncedSource = remoteText
        } else {
            finalRemoteText = prevRemoteText ?? source
        }

        let name = LeafLibrary.deriveName(from: finalRemoteText, fallback: "Interleaf")
        let entry = LeafEntry(
            id: LeafLibrary.remoteLeafID,
            name: name,
            kind: .remote,
            origin: origin,
            etag: newETag,
            scopes: scopes ?? remoteScopes,
            readOnly: detectedReadOnly,
            updatedAt: Date()
        )
        LeafLibrary.saveText(finalRemoteText, for: entry.id, in: libraryRoot)
        if let idx = existingIdx {
            leaves[idx] = entry
        } else {
            leaves.insert(entry, at: 0)
        }

        etag = newETag
        if let e = newETag { UserDefaults.standard.set(e, forKey: Keys.etag) }

        if activateRemote || activeLeafID == LeafLibrary.remoteLeafID {
            activeLeafID = entry.id
            applyReplacedSource(finalRemoteText, resetScroll: existingIdx == nil)
            if existingIdx == nil || OfflineBSB.shared.chapter(currentChapter) == nil {
                currentChapter = Self.firstChapter(in: doc)
            }
            let rev = Self.parseETagRev(newETag)
            syncStatus = detectedReadOnly ? .readOnly(rev: rev) : .synced(rev: rev)
        }
        persistManifest()
    }

    func pullFromInterleaf(silent: Bool = false, activateRemote: Bool = false) async {
        guard let key = LeafKeychain.load() else {
            hasAPIKey = false
            syncStatus = .local
            return
        }
        syncStatus = .syncing
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        do {
            let existingETag = leaves.first(where: { $0.id == LeafLibrary.remoteLeafID })?.etag
            let res = try await client.pullText(ifNoneMatch: activateRemote ? nil : existingETag)
            applyRemotePullResult(
                text: res.modified ? res.text : nil,
                etag: res.etag,
                scopes: res.scopes,
                origin: apiOrigin,
                activateRemote: activateRemote
            )
            if !silent {
                if let remote = leaves.first(where: { $0.id == LeafLibrary.remoteLeafID }), remote.isReadOnly {
                    flashToast("Connected (Read-only)")
                } else {
                    flashToast(res.modified ? "Synced" : "Up to date")
                }
            }
            await refreshGitHubStatus()
        } catch {
            syncStatus = .error(error.localizedDescription)
        }
    }

    // MARK: - GitHub Backup (Only Active When Connected on Interleaf Account)

    func applyGitHubStatus(_ status: GitHubBackupStatus?, hasKeyOverride: Bool? = nil) {
        if let hasKeyOverride { hasAPIKey = hasKeyOverride }
        githubBackup = status
        if status?.connected != true {
            githubCommits = []
        }
    }

    func refreshGitHubStatus() async {
        guard let key = LeafKeychain.load() else {
            githubBackup = nil
            githubCommits = []
            return
        }
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        let status = await client.fetchGitHubStatus()
        githubBackup = status
        if status?.connected != true {
            githubCommits = []
        }
    }

    func loadGitHubHistory() async {
        guard let key = LeafKeychain.load() else { return }
        githubBusy = true
        githubError = nil
        defer { githubBusy = false }
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        if let status = await client.fetchGitHubStatus() {
            githubBackup = status
        }
        guard githubBackup?.connected == true else {
            githubCommits = []
            return
        }
        do {
            githubCommits = try await client.fetchGitHubHistory(limit: 30)
        } catch {
            githubError = error.localizedDescription
        }
    }

    func pushGitHubCommit(message: String? = nil) async {
        guard isGitHubEnabled else {
            flashToast("GitHub backup not enabled")
            return
        }
        guard !remoteLeafIsReadOnly else {
            flashToast("Read-only key cannot push commits")
            return
        }
        guard let key = LeafKeychain.load() else { return }
        githubBusy = true
        githubError = nil
        defer { githubBusy = false }

        // Flush any dirty edits on the remote leaf to Interleaf first so GitHub receives the latest text.
        if activeLeaf?.isRemote == true && syncStatus == .dirty {
            await pushToInterleaf(allowShrink: false)
            if case .error(let msg) = syncStatus {
                githubError = msg
                return
            }
            if case .confirmShrink(let msg) = syncStatus {
                githubError = msg
                return
            }
        }

        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        do {
            let res = try await client.pushGitHubCommit(message: message)
            if let st = res.status { githubBackup = st }
            if res.action == "unchanged" {
                flashToast("GitHub already up to date")
            } else {
                let short = res.commitSha.map { String($0.prefix(7)) } ?? ""
                flashToast(short.isEmpty ? "Pushed to GitHub" : "Committed \(short)")
            }
            githubCommits = (try? await client.fetchGitHubHistory(limit: 30)) ?? githubCommits
            RawHaptics.light()
        } catch {
            githubError = error.localizedDescription
        }
    }

    func restoreGitHubCommit(_ commit: GitHubCommit) async {
        guard isGitHubEnabled else { return }
        guard let key = LeafKeychain.load() else { return }
        githubBusy = true
        githubError = nil
        defer { githubBusy = false }

        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        do {
            if remoteLeafIsReadOnly {
                let snap = try await client.fetchGitHubCommitSource(sha: commit.sha)
                applyRestoredLocalSnapshot(snap, shortSha: commit.shortSha)
                flashToast("Restored \(commit.shortSha) as local copy")
            } else {
                let res = try await client.restoreGitHubCommit(sha: commit.sha)
                applyRestoredRemoteResult(source: res.source, etag: res.etag, rev: res.rev)
                flashToast("Restored \(commit.shortSha)")
                if let status = await client.fetchGitHubStatus() {
                    githubBackup = status
                }
            }
            RawHaptics.light()
        } catch {
            githubError = error.localizedDescription
        }
    }

    func applyRestoredRemoteResult(source restoredSource: String, etag newETag: String, rev: Int) {
        autoPushTask?.cancel()
        lastSyncedSource = restoredSource
        etag = newETag
        UserDefaults.standard.set(newETag, forKey: Keys.etag)
        if let idx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID }) {
            leaves[idx].etag = newETag
            leaves[idx].name = LeafLibrary.deriveName(from: restoredSource, fallback: leaves[idx].name)
            leaves[idx].updatedAt = Date()
            LeafLibrary.saveText(restoredSource, for: leaves[idx].id, in: libraryRoot)
            activeLeafID = leaves[idx].id
            persistManifest()
        }
        applyReplacedSource(restoredSource, resetScroll: true)
        syncStatus = .synced(rev: rev > 0 ? rev : Self.parseETagRev(newETag))
    }

    func applyRestoredLocalSnapshot(_ restoredSource: String, shortSha: String) {
        let baseName = LeafLibrary.deriveName(from: restoredSource, fallback: "Study")
        let entry = LeafEntry(
            id: "local-\(UUID().uuidString.prefix(8).lowercased())",
            name: "\(baseName) @ \(shortSha)",
            kind: .local,
            origin: nil,
            etag: nil,
            scopes: [],
            readOnly: false,
            updatedAt: Date()
        )
        LeafLibrary.saveText(restoredSource, for: entry.id, in: libraryRoot)
        leaves.append(entry)
        activeLeafID = entry.id
        persistManifest()
        applyReplacedSource(restoredSource, resetScroll: true)
        syncStatus = .local
    }

    func pushToInterleaf(allowShrink: Bool = false) async {
        guard let active = activeLeaf, active.isRemote else {
            flashToast("Local leaf — not linked to API")
            return
        }
        guard !active.isReadOnly else {
            syncStatus = .readOnly(rev: Self.parseETagRev(active.etag))
            flashToast("Read-only key — duplicate leaf to edit")
            return
        }
        guard let key = LeafKeychain.load() else {
            hasAPIKey = false
            syncStatus = .local
            return
        }
        syncStatus = .syncing
        let client = LeafAPIClient(origin: apiOrigin, apiKey: key)
        let localSnapshot = source

        do {
            var currentETag = active.etag ?? etag
            if currentETag == nil || currentETag?.isEmpty == true {
                let head = try await client.pullText(ifNoneMatch: nil)
                if head.canWrite == false {
                    markRemoteReadOnly(scopes: head.scopes ?? ["leaf:read"], etag: head.etag)
                    flashToast("Read-only key — duplicate leaf to edit")
                    return
                }
                currentETag = head.etag ?? "\"0\""
                if let remote = head.text, lastSyncedSource == nil {
                    lastSyncedSource = remote
                }
            }
            let res = try await client.putText(localSnapshot, ifMatch: currentETag ?? "\"0\"", allowShrink: allowShrink)
            etag = res.etag
            UserDefaults.standard.set(res.etag, forKey: Keys.etag)
            if let idx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID }) {
                leaves[idx].etag = res.etag
                leaves[idx].updatedAt = Date()
                persistManifest()
            }
            if res.merged, let mergedRemote = res.source {
                lastSyncedSource = mergedRemote
                if source == localSnapshot && mergedRemote != source && activeLeafID == LeafLibrary.remoteLeafID {
                    applyReplacedSource(mergedRemote, resetScroll: false)
                }
            } else {
                lastSyncedSource = localSnapshot
            }
            syncStatus = .synced(rev: res.rev > 0 ? res.rev : Self.parseETagRev(res.etag))
            if allowShrink { flashToast("Pushed") }
        } catch LeafAPIError.readOnlyScope {
            markRemoteReadOnly(scopes: ["leaf:read"], etag: active.etag)
            flashToast("Read-only key — duplicate leaf to edit")
        } catch LeafAPIError.preconditionFailed(let remoteETag, let remoteSource) {
            let merged = RawFFI.mergeLeafForSync(local: localSnapshot, remote: remoteSource, base: lastSyncedSource)
            let retryETag = remoteETag ?? "\"0\""
            do {
                let retryRes = try await client.putText(merged.merged, ifMatch: retryETag, allowShrink: allowShrink)
                etag = retryRes.etag
                UserDefaults.standard.set(retryRes.etag, forKey: Keys.etag)
                if let idx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID }) {
                    leaves[idx].etag = retryRes.etag
                    persistManifest()
                }
                let finalText = (retryRes.merged ? retryRes.source : nil) ?? merged.merged
                lastSyncedSource = finalText
                if activeLeafID == LeafLibrary.remoteLeafID {
                    applyReplacedSource(finalText, resetScroll: false)
                }
                syncStatus = .synced(rev: retryRes.rev > 0 ? retryRes.rev : Self.parseETagRev(retryRes.etag))
                flashToast("Merged & synced")
            } catch LeafAPIError.readOnlyScope {
                markRemoteReadOnly(scopes: ["leaf:read"], etag: remoteETag)
                flashToast("Read-only key — duplicate leaf to edit")
            } catch {
                syncStatus = .error(error.localizedDescription)
            }
        } catch LeafAPIError.shrinkGuardRequired(let msg) {
            syncStatus = .confirmShrink(msg)
        } catch {
            syncStatus = .error(error.localizedDescription)
        }
    }

    private func markRemoteReadOnly(scopes: [String], etag newETag: String?) {
        autoPushTask?.cancel()
        remoteScopes = scopes
        if let idx = leaves.firstIndex(where: { $0.id == LeafLibrary.remoteLeafID }) {
            leaves[idx].readOnly = true
            leaves[idx].scopes = scopes
            if let newETag { leaves[idx].etag = newETag }
            persistManifest()
        }
        syncStatus = .readOnly(rev: Self.parseETagRev(newETag ?? etag))
    }

    // MARK: - Utilities

    private func lineNumber(atUTF16Offset offset: Int, in text: String) -> Int {
        let ns = text as NSString
        let clamped = max(0, min(offset, ns.length))
        var line = 1
        for i in 0..<clamped {
            if ns.character(at: i) == 10 { line += 1 }
        }
        return line
    }

    static func todayIsoDate() -> String {
        let fmt = DateFormatter()
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "yyyy-MM-dd"
        return fmt.string(from: Date())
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
