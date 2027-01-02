import Foundation
import Observation
import SwiftUI

enum ActivePanel: Equatable, Sendable {
    case none
    case spaces
    case chapter
    case display
    case controls
    case omnibox
    case docs
    case triage
}

struct TriageUndoSnapshot: Equatable, Sendable {
    enum Action: Equatable, Sendable {
        case verified
        case dismissed
    }

    let source: String
    let action: Action
    let refLabel: String
}

struct TriageProposalItem: Identifiable, Hashable, Sendable {
    enum Payload: Hashable, Sendable {
        case note(NoteArtifact)
        case mark(MarkArtifact)
        case xref(XrefArtifact)
        case read(ReadArtifact)
        case chain(ChainDef)
        case rule(RuleDef)
    }

    let key: String
    let line: Int
    let endLine: Int
    let ref: String?
    let refLabel: String
    let blame: Blame
    let payload: Payload

    var id: String { key }

    var kindLabel: String {
        switch payload {
        case .note: return "Margin note"
        case .mark(let m): return m.style == .none ? "Tag" : "Highlight · \(m.style.rawValue)"
        case .xref(let x): return "Cross-reference · \(x.rel)"
        case .read: return "Reading log"
        case .chain(let c): return "Chain · \(c.rel)"
        case .rule: return "Computed rule"
        }
    }
}

enum SpacesTab: String, CaseIterable, Identifiable, Equatable, Sendable {
    case spaces = "Spaces"
    case library = "Library"

    var id: String { rawValue }
}

enum ViewMode: String, Codable, Equatable, Sendable {
    case reader
    case raw
    case split

    var showsReader: Bool { self == .reader || self == .split }
    var showsRaw: Bool { self == .raw || self == .split }
}

enum SplitRawSide: String, CaseIterable, Codable, Equatable, Identifiable, Sendable {
    /// Raw `.leaf` on the left, Scripture Reader on the right.
    case leading
    /// Scripture Reader on the left, Raw `.leaf` on the right (default).
    case trailing

    var id: String { rawValue }

    var flipped: SplitRawSide {
        self == .leading ? .trailing : .leading
    }
}

enum SplitDisplayOption: Hashable, Sendable {
    case off
    case rawLeft
    case rawRight
}

/// Pure, testable side-by-side split-pane geometry resolver for wide/unfolded displays
/// (unfolded Apple iPhone Duo inner display, iPad, Mac, and wide landscape).
/// Narrow/folded displays (`< 600pt`) automatically show clean single-pane Reader or Raw
/// while preserving armed split state for seamless fold/unfold transitions.
enum SplitLayoutSpec {
    static let minSplitWidth: CGFloat = 600
    static let minPaneWidth: CGFloat = 260
    static let dividerWidth: CGFloat = 1
    static let defaultSplitRatio: Double = 0.5
    static let minSplitRatio: Double = 0.28
    static let maxSplitRatio: Double = 0.72
    static let centerSnapTolerance: Double = 0.015

    struct Geometry: Equatable, Sendable {
        let isSplitActive: Bool
        let effectiveSingleMode: ViewMode
        let showsReader: Bool
        let showsRaw: Bool
        let readerFrame: CGRect
        let rawFrame: CGRect
        let dividerX: CGFloat?
        let clampedReaderRatio: Double
    }

    static func supportsSplit(containerWidth: CGFloat) -> Bool {
        containerWidth >= minSplitWidth
    }

    static func clampReaderRatio(_ ratio: Double, containerWidth: CGFloat) -> Double {
        guard containerWidth > dividerWidth else { return defaultSplitRatio }
        let usable = Double(containerWidth - dividerWidth)
        let minFromWidth = Double(minPaneWidth) / usable
        let lower = min(0.5, max(minSplitRatio, minFromWidth))
        let upper = max(0.5, min(maxSplitRatio, 1.0 - minFromWidth))
        return min(upper, max(lower, ratio))
    }

    static func readerRatio(
        forDividerX x: CGFloat,
        rawSide: SplitRawSide,
        containerWidth: CGFloat,
        snapToCenter: Bool = true
    ) -> Double {
        let usable = max(1, containerWidth - dividerWidth)
        let leftFraction = Double(x) / Double(usable)
        let rawReaderFraction = rawSide == .trailing ? leftFraction : (1.0 - leftFraction)
        let clamped = clampReaderRatio(rawReaderFraction, containerWidth: containerWidth)
        if snapToCenter && abs(clamped - defaultSplitRatio) <= centerSnapTolerance {
            return defaultSplitRatio
        }
        return clamped
    }

    static func resolve(
        viewMode: ViewMode,
        rawSide: SplitRawSide,
        readerRatio: Double,
        compactFallbackPane: ViewMode,
        containerSize: CGSize
    ) -> Geometry {
        let w = max(0, containerSize.width)
        let h = max(0, containerSize.height)
        let full = CGRect(x: 0, y: 0, width: w, height: h)
        let normalizedFallback: ViewMode = compactFallbackPane == .raw ? .raw : .reader

        guard viewMode == .split, supportsSplit(containerWidth: w) else {
            let effective: ViewMode = viewMode == .split ? normalizedFallback : viewMode
            let clamped = clampReaderRatio(readerRatio, containerWidth: max(w, minSplitWidth))
            return Geometry(
                isSplitActive: false,
                effectiveSingleMode: effective,
                showsReader: effective == .reader,
                showsRaw: effective == .raw,
                readerFrame: full,
                rawFrame: full,
                dividerX: nil,
                clampedReaderRatio: clamped
            )
        }

        let clamped = clampReaderRatio(readerRatio, containerWidth: w)
        let leftRatio = rawSide == .trailing ? clamped : (1.0 - clamped)
        let usable = max(0, w - dividerWidth)
        let leftW = (usable * leftRatio).rounded()
        let rightW = max(0, usable - leftW)
        let leftFrame = CGRect(x: 0, y: 0, width: leftW, height: h)
        let rightFrame = CGRect(x: leftW + dividerWidth, y: 0, width: rightW, height: h)
        return Geometry(
            isSplitActive: true,
            effectiveSingleMode: normalizedFallback,
            showsReader: true,
            showsRaw: true,
            readerFrame: rawSide == .trailing ? leftFrame : rightFrame,
            rawFrame: rawSide == .trailing ? rightFrame : leftFrame,
            dividerX: leftW,
            clampedReaderRatio: clamped
        )
    }
}

enum ControlsTab: String, CaseIterable, Identifiable, Sendable {
    case display = "Display"
    case files = "Files"
    case history = "History"
    case skill = "Skill"

    var id: String { rawValue }
}

enum RawScope: String, CaseIterable, Sendable {
    case chapter
    case book
    case all
    case view
}

struct SavedQueryView: Identifiable, Codable, Equatable, Hashable, Sendable {
    let id: String
    var name: String
    var query: String
}

struct PassageSelection: Equatable, Sendable, Identifiable {
    var id: String { canonical }
    let anchor: String
    let focus: String
    let canonical: String
    let verses: [String]
    let isChapterOrBook: Bool
}

struct NavHistoryEntry: Equatable, Hashable, Identifiable, Sendable {
    let id: UUID
    let chapter: String
    let ref: String?

    init(chapter: String, ref: String? = nil) {
        self.id = UUID()
        self.chapter = chapter
        self.ref = ref
    }

    var targetRef: String { ref ?? chapter }
    var label: String { BibleCanon.humanRefLabel(targetRef) }
}

@MainActor
@Observable
final class ReaderStore {
    // Document & layers
    var presetId: String
    var source: String {
        didSet {
            if source != oldValue && !isHydratingPersistedState {
                if !isApplyingRemoteSync && !primaryEnabled {
                    primaryEnabled = true
                }
                if viewMode == .raw && isPrimarySolo && openPanel == .none && selection == nil && engraveRequest == nil {
                    // Separate in time: while typing in Raw solo, only parse primaryDoc for live diagnostics
                    // and defer Reader-only rule/index derivation and disk writes until returning or settling.
                    let parsed = InterleafFFI.parseDocument(source)
                    self.primaryDoc = parsed
                    self.primaryProposals = Self.collectPrimaryProposals(from: parsed)
                    self.readerWorkspaceDirty = true
                    persistStateDebouncedForRaw()
                } else if viewMode == .split && isPrimarySolo && openPanel == .none && selection == nil && engraveRequest == nil {
                    // In Split view, parse immediately for 0ms Raw diagnostics and lightly debounce Reader recompute & disk writes.
                    let parsed = InterleafFFI.parseDocument(source)
                    self.primaryDoc = parsed
                    self.primaryProposals = Self.collectPrimaryProposals(from: parsed)
                    self.readerWorkspaceDirty = true
                    scheduleSplitWorkspaceRecompute()
                    persistStateDebouncedForRaw()
                } else {
                    splitLiveRecomputeTask?.cancel()
                    splitLiveRecomputeTask = nil
                    recomputeWorkspace()
                    persistState()
                }
                let hasSyntaxErrors = primaryDoc.diagnostics.contains(where: { $0.severity == "error" })
                if !isApplyingRemoteSync && !hasSyntaxErrors && isAccountWorkspace && accountGrant != nil {
                    accountSync.sendEdit(source, forceUnion: false)
                }
            }
        }
    }
    /// Ephemeral session toggle for whether personal `study.leaf` is shown in the Reader.
    /// Persisted in `SavedPrefs` so toggled space combinations survive app relaunch.
    var primaryEnabled: Bool = true {
        didSet {
            if primaryEnabled != oldValue && !isBatchingLayerUpdate && !isHydratingPersistedState {
                recomputeWorkspace()
                persistPrefsNow()
            }
        }
    }
    var layers: [OverlayLayer] = [] {
        didSet {
            if !isBatchingLayerUpdate && !isHydratingPersistedState {
                recomputeWorkspace()
                persistState()
            }
        }
    }
    var activeWriteSpaceId: String? = nil
    var pendingCreateSpace: Bool = false
    private var isBatchingLayerUpdate = false
    @ObservationIgnored private var isHydratingPersistedState = false
    @ObservationIgnored private var readerWorkspaceDirty = false

    struct EditableSpaceTarget: Identifiable, Equatable, Sendable {
        let id: String
        let name: String
        let label: String
        let source: String
        let isPrimary: Bool
    }

    var enabledLayers: [OverlayLayer] {
        layers.filter(\.enabled)
    }

    var isPrimaryEffectivelyEnabled: Bool {
        primaryEnabled || enabledLayers.isEmpty
    }

    var isPrimarySolo: Bool {
        enabledLayers.isEmpty
    }

    /// Single `.leaf` space currently editable in Raw `</>` mode:
    /// - `study.leaf` when viewing `My notes` solo
    /// - A user-created editable `.leaf` space when viewed solo (`!primaryEnabled && enabledLayers == [L]` with `L.isEditable`)
    /// - `nil` (read-only) for solo library commentaries or multi-space overlays.
    var rawEditTarget: EditableSpaceTarget? {
        let enabled = enabledLayers
        if enabled.isEmpty {
            return EditableSpaceTarget(
                id: Self.primaryLeafID,
                name: Self.primaryFileName,
                label: "My notes",
                source: source,
                isPrimary: true
            )
        }
        if !primaryEnabled, enabled.count == 1, enabled[0].isEditable {
            let l = enabled[0]
            let title = SpaceGrouping.extractSpaceTitle(from: l.source) ?? Self.spaceDisplayName(l.name)
            return EditableSpaceTarget(
                id: l.id,
                name: l.name,
                label: title,
                source: l.source,
                isPrimary: false
            )
        }
        return nil
    }

    var isRawEditable: Bool {
        rawEditTarget != nil
    }

    var rawEditTargetId: String? {
        rawEditTarget?.id
    }

    var activeRawSource: String {
        rawEditTarget?.source ?? source
    }

    var activeRawDocument: ParsedDocument {
        guard let target = rawEditTarget else { return primaryDoc }
        return target.isPrimary ? primaryDoc : activeEditableLayerDoc
    }

    func setActiveRawSource(_ nextSource: String) {
        guard let target = rawEditTarget else { return }
        if target.isPrimary {
            if !isAccountWorkspace { presetId = "saved" }
            source = nextSource
        } else {
            updateEditableLayerSource(id: target.id, nextSource: nextSource)
        }
    }

    var enabledEditableSpaces: [EditableSpaceTarget] {
        var out: [EditableSpaceTarget] = []
        if isPrimaryEffectivelyEnabled {
            out.append(EditableSpaceTarget(
                id: Self.primaryLeafID,
                name: Self.primaryFileName,
                label: "My notes",
                source: source,
                isPrimary: true
            ))
        }
        for l in enabledLayers where l.isEditable {
            let title = SpaceGrouping.extractSpaceTitle(from: l.source) ?? Self.spaceDisplayName(l.name)
            out.append(EditableSpaceTarget(
                id: l.id,
                name: l.name,
                label: title,
                source: l.source,
                isPrimary: false
            ))
        }
        return out
    }

    /// Resolves which `.leaf` space receives new GUI annotations (marks, notes, xrefs, reads, rules).
    var guiWriteTarget: (target: EditableSpaceTarget, forceEnablePrimary: Bool) {
        let candidates = enabledEditableSpaces
        if candidates.isEmpty {
            return (
                EditableSpaceTarget(
                    id: Self.primaryLeafID,
                    name: Self.primaryFileName,
                    label: "My notes",
                    source: source,
                    isPrimary: true
                ),
                true
            )
        }
        if candidates.count == 1 {
            return (candidates[0], false)
        }
        if let preferredId = activeWriteSpaceId,
           let preferred = candidates.first(where: { $0.id == preferredId }) {
            return (preferred, false)
        }
        return (candidates[0], false)
    }

    func isEditableSourceFile(_ sourceFile: String?) -> Bool {
        guard let sf = sourceFile?.trimmingCharacters(in: .whitespacesAndNewlines), !sf.isEmpty else {
            return true
        }
        let low = sf.lowercased()
        if low == Self.primaryFileName || low == "primary.leaf" {
            return true
        }
        return layers.contains(where: { $0.isEditable && $0.name.lowercased() == low })
    }

    private func resolveArtifactEditTarget(sourceFile: String?) -> EditableSpaceTarget? {
        guard let sf = sourceFile?.trimmingCharacters(in: .whitespacesAndNewlines), !sf.isEmpty else {
            return EditableSpaceTarget(
                id: Self.primaryLeafID,
                name: Self.primaryFileName,
                label: "My notes",
                source: source,
                isPrimary: true
            )
        }
        let low = sf.lowercased()
        if low == Self.primaryFileName || low == "primary.leaf" {
            return EditableSpaceTarget(
                id: Self.primaryLeafID,
                name: Self.primaryFileName,
                label: "My notes",
                source: source,
                isPrimary: true
            )
        }
        guard let l = layers.first(where: { $0.isEditable && $0.name.lowercased() == low }) else {
            return nil
        }
        let title = SpaceGrouping.extractSpaceTitle(from: l.source) ?? Self.spaceDisplayName(l.name)
        return EditableSpaceTarget(id: l.id, name: l.name, label: title, source: l.source, isPrimary: false)
    }

    private func updateEditableLayerSource(id: String, nextSource: String) {
        guard let idx = layers.firstIndex(where: { $0.id == id && $0.isEditable }) else { return }
        if layers[idx].source == nextSource { return }
        var updated = layers[idx]
        updated.source = nextSource
        layers[idx] = updated
    }

    private func applyWrite(
        to target: EditableSpaceTarget,
        forceEnablePrimary: Bool = false,
        nextSource: String
    ) {
        if target.isPrimary {
            if !isAccountWorkspace { presetId = "saved" }
            if forceEnablePrimary && !primaryEnabled {
                primaryEnabled = true
            }
            source = nextSource
        } else {
            updateEditableLayerSource(id: target.id, nextSource: nextSource)
        }
    }

    var activeLeafFiles: [(name: String, source: String)] {
        var files: [(name: String, source: String)] = []
        if isPrimaryEffectivelyEnabled {
            files.append((Self.primaryFileName, source))
        }
        for l in enabledLayers {
            files.append((l.name, l.source))
        }
        return files
    }

    private struct ActiveRawCacheKey: Equatable {
        let workspaceRevision: Int
        let scopeKind: String
        let scopeRef: String
        let translation: BibleTranslation
        let orderMode: OrderMode
    }

    @ObservationIgnored private var cachedActiveRawKey: ActiveRawCacheKey?
    @ObservationIgnored private var cachedActiveRawSlice: InterleafFFI.ScopedSliceResponse = InterleafFFI.ScopedSliceResponse(text: "", lineMap: [], blockCount: 0)

    /// Memoized thin wrapper over single-source-of-truth Rust `composeActiveRawScript`.
    func composeActiveRawSlice(scopeKind: String?, scopeRef: String?) -> InterleafFFI.ScopedSliceResponse {
        let resolvedKind = scopeKind ?? "all"
        let resolvedRef = scopeRef ?? ""
        let key = ActiveRawCacheKey(
            workspaceRevision: workspaceRevision,
            scopeKind: resolvedKind,
            scopeRef: resolvedRef,
            translation: translation,
            orderMode: orderMode
        )
        if cachedActiveRawKey == key {
            return cachedActiveRawSlice
        }
        if resolvedKind == "query" {
            InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        }
        let slice = LeafMutations.composeActiveRawScript(
            files: activeLeafFiles,
            scopeKind: resolvedKind,
            scopeRef: resolvedRef,
            translation: translation,
            orderMode: orderMode
        )
        cachedActiveRawKey = key
        cachedActiveRawSlice = slice
        return slice
    }

    /// Memoized passage-scoped `.leaf` slice for the inline Sumi Ink toggle inside `PassageSheetView`.
    func passageRawSlice(for canonicalRef: String) -> InterleafFFI.ScopedSliceResponse {
        composeActiveRawSlice(scopeKind: "ref", scopeRef: canonicalRef)
    }

    /// Commits a frozen inline raw `.leaf` edit for `canonicalRef` into the single active editable space.
    @discardableResult
    func savePassageRawEdit(ref canonicalRef: String, editedText: String) -> Bool {
        guard let target = rawEditTarget else { return false }
        let spliced = LeafMutations.spliceRefScript(
            fullSource: target.source,
            ref: canonicalRef,
            editedText: editedText
        )
        guard spliced != target.source else { return false }
        applyWrite(to: target, nextSource: spliced)
        return true
    }

    /// Dismisses any selection/panel and opens Raw `.leaf` scoped specifically to `chapterRef`.
    func openChapterInRaw(_ chapterRef: String) {
        if viewMode == .split && !splitSyncedToReader {
            splitRawChapter = chapterRef
        } else if currentChapter != chapterRef {
            if visibleChapters.contains(chapterRef) {
                currentChapter = chapterRef
            } else {
                selectChapter(chapterRef, recordHistory: false)
            }
        }
        rawScope = .chapter
        clearSelection()
        openPanel = .none
        if viewMode != .split {
            viewMode = .raw
        }
    }

    /// Dismisses the passage sheet and opens Raw `.leaf` workspace framed on the passage's chapter/book.
    func openPassageInRaw(ref canonicalRef: String) {
        let parts = canonicalRef.split(separator: ".")
        if parts.count >= 2 {
            let chap = "\(parts[0]).\(parts[1])"
            if viewMode == .split && !splitSyncedToReader {
                splitRawChapter = chap
            } else if currentChapter != chap {
                selectChapter(chap, recordHistory: false)
            }
            if rawScope == .view {
                rawScope = .chapter
            }
        } else if !canonicalRef.isEmpty, rawScope == .chapter || rawScope == .view {
            rawScope = .book
        }
        clearSelection()
        openPanel = .none
        if viewMode != .split {
            viewMode = .raw
        }
    }
    var commits: [StudyCommit] = []

    // Reading navigation
    @ObservationIgnored private var isIncrementalStreamExtend = false
    var visibleChapters: [String] {
        didSet {
            if visibleChapters != oldValue && !isBatchingLayerUpdate && hasLargeActiveLayer {
                if isIncrementalStreamExtend {
                    scheduleLargeLayerWorkspaceRefresh()
                } else {
                    largeLayerRefreshTask?.cancel()
                    largeLayerRefreshTask = nil
                    recomputeWorkspace()
                }
            }
        }
    }
    var currentChapter: String
    var scrollToRef: String?
    var streamEpoch: Int = 0
    /// Directional slide hint for prev (`-1`) / next (`+1`) chapter turns (`0` for direct jumps).
    var chapterTurnDirection: Int = 0
    /// Canonical verse refs emphasized after jumping to a reference
    /// (surrounding verses gently dim while the landed passage stays at 100% ink/highlights;
    /// persists across scrolling/dragging and clears on tap anywhere or navigation).
    var arrivalSpotlightVerses: Set<String> = []
    @ObservationIgnored private var lastSpotlightClearedAt: CFTimeInterval = 0

    // UI state
    var openPanel: ActivePanel = .none {
        didSet {
            if openPanel != .none && oldValue != openPanel {
                clearArrivalSpotlight()
                ensureReaderWorkspaceFresh()
            }
        }
    }
    var viewMode: ViewMode = .reader {
        didSet {
            guard viewMode != oldValue else { return }
            if oldValue == .reader || oldValue == .raw {
                lastSingleViewMode = oldValue
                splitCompactPane = oldValue
            }
            if viewMode == .raw {
                clearArrivalSpotlight()
                if oldValue == .reader {
                    syncRawOrderIfClean()
                }
            } else if viewMode == .split {
                if oldValue == .reader {
                    syncRawOrderIfClean()
                }
                ensureReaderWorkspaceFresh()
            } else {
                ensureReaderWorkspaceFresh()
            }
            if !isHydratingPersistedState && (viewMode == .split || oldValue == .split) {
                persistPrefsDebounced()
            }
        }
    }
    var splitRawSide: SplitRawSide = .trailing {
        didSet {
            if !isHydratingPersistedState && splitRawSide != oldValue {
                persistPrefsDebounced()
            }
        }
    }
    var splitRatio: Double = SplitLayoutSpec.defaultSplitRatio {
        didSet {
            let clamped = min(SplitLayoutSpec.maxSplitRatio, max(SplitLayoutSpec.minSplitRatio, splitRatio))
            if clamped != splitRatio {
                splitRatio = clamped
                return
            }
            if !isHydratingPersistedState && splitRatio != oldValue {
                persistPrefsDebounced()
            }
        }
    }
    /// Single-pane fallback shown when `viewMode == .split` on folded/narrow screens (`< 600pt`).
    var splitCompactPane: ViewMode = .reader
    /// When `true` (default), Raw `.leaf` in Split view follows `currentChapter` as the Reader navigates.
    /// When `false`, Raw `.leaf` stays pinned to `splitRawChapter` (or its current full-file scroll position)
    /// while the Reader freely browses other passages.
    var splitSyncedToReader: Bool = true {
        didSet {
            if !isHydratingPersistedState && splitSyncedToReader != oldValue {
                persistPrefsDebounced()
            }
        }
    }
    /// Independent chapter scoped in Raw `.leaf` while Split view is unsynced (`splitSyncedToReader == false`).
    var splitRawChapter: String? = nil {
        didSet {
            if !isHydratingPersistedState && splitRawChapter != oldValue {
                persistPrefsDebounced()
            }
        }
    }
    private var lastSingleViewMode: ViewMode = .reader
    @ObservationIgnored private var splitLiveRecomputeTask: Task<Void, Never>?

    /// Effective chapter displayed by Raw `.leaf` (respects independent `splitRawChapter` when unsynced in Split view).
    var effectiveRawChapter: String {
        if viewMode == .split && !splitSyncedToReader,
           let pinned = splitRawChapter,
           !pinned.isEmpty {
            return pinned
        }
        return currentChapter
    }

    /// Distinct canonical chapters that already have annotations in the active Raw `.leaf` document,
    /// sorted in canonical Bible order for quick independent chapter jumping in unsynced Split view.
    var annotatedChaptersInActiveRaw: [String] {
        var seen = Set<String>()
        func addChapter(from ref: String) {
            if let parsed = BibleCanon.parseRef(ref), let ch = parsed.chapter {
                seen.insert("\(parsed.book).\(ch)")
            }
        }
        for artifact in activeRawDocument.artifacts {
            switch artifact {
            case .mark(let m): addChapter(from: m.ref)
            case .note(let n): addChapter(from: n.ref)
            case .xref(let x): addChapter(from: x.from)
            case .read(let r): addChapter(from: r.ref)
            }
        }
        for chain in activeRawDocument.chains {
            for ref in chain.refs {
                addChapter(from: ref)
            }
        }
        return seen.sorted { lhs, rhs in
            let li = BibleCanon.chapterIndex[lhs] ?? Int.max
            let ri = BibleCanon.chapterIndex[rhs] ?? Int.max
            return li != ri ? li < ri : lhs < rhs
        }
    }

    var splitDisplayOption: SplitDisplayOption {
        get {
            guard viewMode == .split else { return .off }
            return splitRawSide == .leading ? .rawLeft : .rawRight
        }
        set {
            switch newValue {
            case .off:
                if viewMode == .split {
                    viewMode = lastSingleViewMode == .raw ? .raw : .reader
                }
            case .rawLeft:
                splitRawSide = .leading
                viewMode = .split
            case .rawRight:
                splitRawSide = .trailing
                viewMode = .split
            }
        }
    }

    func toggleSplit() {
        if viewMode == .split {
            viewMode = lastSingleViewMode == .raw ? .raw : .reader
        } else {
            viewMode = .split
        }
    }

    func setSplit(side: SplitRawSide) {
        splitRawSide = side
        viewMode = .split
    }

    func flipSplitSide() {
        splitRawSide = splitRawSide.flipped
        if viewMode != .split {
            viewMode = .split
        }
    }

    func setSplitSynced(_ synced: Bool) {
        if synced {
            splitRawChapter = nil
            splitSyncedToReader = true
        } else {
            if splitRawChapter == nil || splitRawChapter?.isEmpty == true {
                splitRawChapter = currentChapter
            }
            splitSyncedToReader = false
        }
    }

    func toggleSplitSync() {
        setSplitSynced(!splitSyncedToReader)
    }

    func selectRawChapter(_ chapter: String) {
        guard !chapter.isEmpty else { return }
        splitRawChapter = chapter
        splitSyncedToReader = false
    }

    @discardableResult
    func stepRawChapter(delta: Int) -> Bool {
        let cur = effectiveRawChapter
        let target = delta > 0
            ? BibleCanon.nextChapter(after: cur)
            : BibleCanon.prevChapter(before: cur)
        guard let target else { return false }
        selectRawChapter(target)
        return true
    }

    func syncRawChapterToReaderOnce() {
        splitRawChapter = currentChapter
    }

    func resetSplitRatio() {
        splitRatio = SplitLayoutSpec.defaultSplitRatio
    }

    private func scheduleSplitWorkspaceRecompute() {
        splitLiveRecomputeTask?.cancel()
        splitLiveRecomputeTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled else { return }
            self?.ensureReaderWorkspaceFresh()
        }
    }
    var controlsTab: ControlsTab = .files
    var spacesTab: SpacesTab = .spaces
    var rawScope: RawScope = .chapter
    var savedViews: [SavedQueryView] = []
    var activeViewId: String? = nil
    var starredLibraryPacks: [String] = []
    var orderMode: OrderMode = .recent { didSet { if !isHydratingPersistedState { persistState() } } }
    var rawCanonicalCursor: Int? = nil {
        didSet {
            if !isHydratingPersistedState && rawCanonicalCursor != oldValue {
                persistPrefsDebounced()
            }
        }
    }

    enum RawLandingTarget: Equatable {
        case bottom(Int)
        case recent(Int)
        case cursor(Int)
        case top
    }

    /// Resolves the default Raw `.leaf` landing cursor & scroll target:
    /// - `recent`: just beneath the last valid artifact (above any trailing draft blocks; or bottom of file when none)
    /// - `all` + `canonical`: last saved canonical cursor placement clamped to `[0, activeText.utf16.count]`
    /// - otherwise (`chronological` or scoped non-`recent`): top of file (`0`)
    func resolveRawLanding(scope: RawScope, mode: OrderMode, activeText: String) -> RawLandingTarget {
        guard isRawEditable else { return .top }
        let safeLen = (activeText as NSString).length
        if mode == .recent {
            let anchor = LeafMutations.recentAnchor(in: activeText)
            return anchor.hasTrailingDrafts ? .recent(anchor.utf16Offset) : .bottom(anchor.utf16Offset)
        }
        if scope == .all && mode == .canonical {
            let clamped = max(0, min(rawCanonicalCursor ?? 0, safeLen))
            return clamped > 0 ? .cursor(clamped) : .top
        }
        return .top
    }

    /// Records the latest cursor placement when viewing editable Raw `.leaf` in `all` + `canonical`.
    func recordCanonicalCursorIfActive(_ utf16Offset: Int) {
        guard isRawEditable && rawScope == .all && orderMode == .canonical else { return }
        let clamped = max(0, utf16Offset)
        if rawCanonicalCursor != clamped {
            rawCanonicalCursor = clamped
        }
    }

    var activeSavedView: SavedQueryView? {
        guard let id = activeViewId else { return nil }
        return savedViews.first(where: { $0.id == id })
    }

    func isLibraryPackStarred(_ packId: String) -> Bool {
        let key = packId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !key.isEmpty else { return false }
        return starredLibraryPacks.contains { $0.lowercased() == key }
    }

    func toggleStarredLibraryPack(_ packId: String) {
        let key = packId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !key.isEmpty else { return }
        let normalized = LeafLibraryClient.normalizeStarredPackIds(starredLibraryPacks)
        if normalized.contains(key) {
            starredLibraryPacks = normalized.filter { $0 != key }
        } else {
            starredLibraryPacks = [key] + normalized
        }
        persistPrefsNow()
    }
    var chapterPickerBook: String?

    // Passage navigation stack (back/forward across wiki links, xrefs, chains, omnibox, and chapter jumps)
    var navBackStack: [NavHistoryEntry] = []
    var navForwardStack: [NavHistoryEntry] = []
    var canNavigateBack: Bool { !navBackStack.isEmpty }
    var canNavigateForward: Bool { !navForwardStack.isEmpty }
    var navBackLabel: String? { navBackStack.last?.label }

    enum DeferredSheetAction: Equatable {
        case openControls(tab: ControlsTab)
        case openOmnibox(prefill: String)
        case openEngraver(EngraveRequest)
        case openScopeSelection(ref: String, prefillNote: String?)
        case openChapterCompare(ChapterComparePair)
        case openSpaces(tab: SpacesTab)
        case openNewSpace
        case openTriage
        case openBrainstorm(initialText: String)
    }

    // Passage modal / sheet state
    var selection: PassageSelection?
    var engraveRequest: EngraveRequest?
    var pendingNotePrefill: String?
    var selectedPhrase: String?
    var quickRule: QuickRuleDraft?
    var xrefCompare: XrefCompareTarget?
    var touchHistoryOpen: Bool = false
    var dismissedChapterStarters: Set<String> = []
    var activeStarterByChapter: [String: String] = [:]
    var pendingSheetAction: DeferredSheetAction?

    var pendingOmniboxCompare: ChapterComparePair? {
        if case .openChapterCompare(let pair) = pendingSheetAction {
            return pair
        }
        return nil
    }

    var hasPresentedSheet: Bool {
        openPanel != .none || selection != nil || engraveRequest != nil || pendingConvert != nil
    }

    var pendingJumpAfterTriage: String?

    // Proposal Triage session state (queue is derived purely from primaryDoc)
    var triageSkippedKeys: [String] = []
    var triageUndoStack: [TriageUndoSnapshot] = []
    var triageVerifiedCount: Int = 0
    var triageDismissedCount: Int = 0
    var triageNotice: String?

    // Omnibox state
    var omniInput: String = ""
    var omniHistory: [String] = []
    var filterPickerOpen: Bool = false
    var filterSearch: String = ""

    // Import, convert preview & toast feedback
    var pendingImport: PendingImportState?
    var pendingConvert: PendingConvertState?
    var importError: String?
    var ocrBusyMessage: String?
    var toastMessage: String?

    // route.bible Account & Live Sync (DO primary source) + read-only GitHub backup status/log
    var accountGrant: RouteBibleGrant?
    var accountSyncStatus: RouteBibleSyncStatus = .disconnected
    var liveShares: [RouteBibleLiveShare] = []
    var liveSharesLoading = false
    var liveShareBusy = false
    var liveShareError: String? = nil
    var emailIngestStatus: RouteBibleEmailIngestStatus? = nil
    var emailIngestLoading = false
    var emailIngestBusy = false
    var emailIngestError: String? = nil
    var apiKeys: [RouteBibleApiKey] = []
    var apiKeysLoaded = false
    var apiKeysLoading = false
    var apiKeysBusy = false
    var apiKeyCreatedToken: String? = nil
    var apiKeysError: String? = nil
    var refreshingLiveLayerId: String? = nil
    var accountAuthInFlight: Bool = false
    var accountError: String?
    var accountRev: Int = 0
    var accountStats: RouteBibleLeafStats?
    var coldBackupStatus: RouteBibleColdBackupStatus?
    var coldBackupCommits: [RouteBibleBackupCommit] = []
    var coldBackupHistoryLoading: Bool = false
    var coldBackupHistoryLoaded: Bool = false
    var coldBackupDiffs: [String: RouteBibleCompactDiff] = [:]
    var coldBackupLoadingDiffShas: Set<String> = []
    var isAccountWorkspace: Bool = false { didSet { if !isHydratingPersistedState { persistState() } } }

    // Reading preferences
    var translation: BibleTranslation = .bsb { didSet { if !isHydratingPersistedState { recomputeWorkspace(); persistState() } } }
    var v11n: VersificationMode = .eng { didSet { if !isHydratingPersistedState { persistState() } } }
    var layout: ReaderLayout = .paragraph { didSet { if !isHydratingPersistedState { persistState() } } }
    var marginNotes: MarginNotesMode = .markers { didSet { if !isHydratingPersistedState { persistState() } } }
    var fontFamily: ReaderFontFamily = .serif { didSet { if !isHydratingPersistedState { persistState() } } }
    var theme: ReaderTheme = .paper { didSet { if !isHydratingPersistedState { persistState() } } }
    var authorId: String = "" { didSet { if !isHydratingPersistedState { persistState() } } }

    // Derived workspace (recomputed whenever source, layers, translation, or corpus changes)
    private(set) var primaryDoc: ParsedDocument = .empty
    private(set) var primaryProposals: [TriageProposalItem] = []
    private(set) var activeEditableLayerDoc: ParsedDocument = .empty
    private(set) var mergedDoc: ParsedDocument = .empty
    private(set) var workspaceRevision: Int = 0
    private(set) var marksByVerse: [String: [MarkArtifact]] = [:]
    private(set) var notesByVerse: [String: [NoteArtifact]] = [:]
    private(set) var xrefsByVerse: [String: [XrefArtifact]] = [:]
    private(set) var incomingXrefsByVerse: [String: [XrefArtifact]] = [:]
    private(set) var inlineBacklinks: [XrefArtifact] = []
    private(set) var chainsByVerse: [String: [ChainDef]] = [:]
    private(set) var readsByVerse: [String: [ReadArtifact]] = [:]
    private(set) var chapterNotesByChapter: [String: [NoteArtifact]] = [:]
    private(set) var readsByChapter: [String: [ReadArtifact]] = [:]
    private(set) var readBooks: Set<String> = []
    private(set) var allTags: [(tag: String, count: Int)] = []

    let corpus: BibleCorpus

    private var lastCorpusRevision: Int = -1
    private var toastDismissTask: Task<Void, Never>?
    private var prefsPersistTask: Task<Void, Never>?
    @ObservationIgnored private var rawPersistTask: Task<Void, Never>?
    @ObservationIgnored private var largeLayerRefreshTask: Task<Void, Never>?
    private let accountOAuth = RouteBibleOAuthCoordinator()
    private let accountSync = RouteBibleLiveSyncClient()
    private var isApplyingRemoteSync: Bool = false
    /// True while the user's caret/keyboard is active inside the Raw `.leaf` editor.
    /// Incoming Cloudflare live-sync frames are deferred and 3-way merged once editing pauses/ends
    /// so remote updates or background cold-backup alarms never yank cursor or scroll mid-typing.
    private(set) var isRawEditorFocused: Bool = false
    @ObservationIgnored private var pendingRemoteSyncSource: String? = nil
    @ObservationIgnored private var pendingRemoteSyncBase: String? = nil
    @ObservationIgnored private var rawEditSessionBaseSource: String? = nil
    @ObservationIgnored private var cachedFmtSource: String = ""
    @ObservationIgnored private var cachedFmtMode: OrderMode = .recent
    @ObservationIgnored private var cachedFmtPreserve: Bool = false
    @ObservationIgnored private var cachedNeedsFormat: Bool = false

    private static let prefsKey = "interleaf.ios.prefs.v1"
    private static let commitsFileName = "commits.json"
    private static let layersFileName = "layers.json"
    static let primaryFileName = "study.leaf"

    init(corpus: BibleCorpus = .shared) {
        self.corpus = corpus
        self.presetId = "personal"
        self.source = StudyPresets.makeBlankSource(authorSlug: "reader")
        self.currentChapter = "GEN.1"
        self.visibleChapters = Self.initialStream(around: "GEN.1")

        loadPersistedState()
        if commits.isEmpty {
            commits = [
                StudyCommit(
                    id: "c:init",
                    message: "Initial study snapshot",
                    timestampSec: Int(Date().timeIntervalSince1970),
                    source: source,
                    layers: layers
                )
            ]
        }
        recomputeWorkspace()
        corpus.loadFullCorpusIfNeeded()

        accountSync.onEvent = { [weak self] event in
            self?.handleAccountEvent(event)
        }
        accountSync.onBecameIdle = { [weak self] in
            self?.flushPendingRemoteSyncIfIdle()
        }
        let isPreviewLaunch = ProcessInfo.processInfo.arguments.contains("--preview-state")
        if !isPreviewLaunch, let savedGrant = RouteBibleKeychain.load() {
            self.accountGrant = savedGrant
            self.isAccountWorkspace = true
            self.presetId = "account"
            accountSync.connect(grant: savedGrant, initialBaseSource: source)
        }
    }

    var palette: ThemePalette { theme.palette }

    private static func isPlaceholderHumanActor(_ actor: String) -> Bool {
        let low = actor.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return low.isEmpty || low == "human:reader" || low == "human:unknown" || low == "human:you"
    }

    var activeHumanActor: String {
        let slug = LeafMutations.sanitizeAuthorSlug(authorId)
        if !slug.isEmpty { return LeafMutations.formatActor("human:\(slug)") }
        if let headerBy = primaryDoc.header.by,
           headerBy.lowercased().hasPrefix("human:"),
           !Self.isPlaceholderHumanActor(headerBy) {
            return LeafMutations.formatActor(headerBy)
        }
        if let acctName = accountGrant?.userName {
            let acctSlug = LeafMutations.sanitizeAuthorSlug(acctName)
            if !acctSlug.isEmpty { return LeafMutations.formatActor("human:\(acctSlug)") }
        }
        return "human:reader"
    }

    var diagnosticErrorCount: Int {
        primaryDoc.diagnostics.filter { $0.severity == "error" }.count
    }

    var skillMarkdown: String {
        if let url = Bundle.main.url(forResource: "SKILL", withExtension: "md"),
           let text = try? String(contentsOf: url, encoding: .utf8) {
            return text
        }
        return "# Interleaf Agent Skill\n\nStore highlights, margin notes, cross-references, chains, and Strong's rules in one durable plain-text .leaf file."
    }

    func syncCorpusRevisionIfNeeded() {
        if corpus.revision != lastCorpusRevision {
            recomputeWorkspace()
        }
    }

    private final class PersistGenBox: @unchecked Sendable {
        private let lock = NSLock()
        private var sourceGen: UInt64 = 0
        private var prefsGen: UInt64 = 0

        func nextSource() -> UInt64 { lock.lock(); defer { lock.unlock() }; sourceGen &+= 1; return sourceGen }
        func isLatestSource(_ g: UInt64) -> Bool { lock.lock(); defer { lock.unlock() }; return sourceGen == g }
        func nextPrefs() -> UInt64 { lock.lock(); defer { lock.unlock() }; prefsGen &+= 1; return prefsGen }
        func isLatestPrefs(_ g: UInt64) -> Bool { lock.lock(); defer { lock.unlock() }; return prefsGen == g }
    }

    private static let largeLayerScopeThreshold = 400_000
    private static let maxCommitLayerBytes = 120_000
    private static let statePersistQueue = DispatchQueue(label: "bible.interleaf.state-io", qos: .utility)
    @ObservationIgnored private let persistGen = PersistGenBox()

    private var hasLargeActiveLayer: Bool {
        layers.contains(where: { $0.enabled && $0.source.utf8.count > Self.largeLayerScopeThreshold })
    }

    @ObservationIgnored private var cachedScopedLayerSources: [String: String] = [:]
    @ObservationIgnored private var lastPersistedLayers: [OverlayLayer]? = nil

    private func scopedLayerSource(for layer: OverlayLayer, chapters: [String]) -> String {
        let key = "\(layer.id)|\(layer.source.utf8.count)|\(chapters.joined(separator: ","))"
        if let hit = cachedScopedLayerSources[key] {
            return hit
        }
        let sliced = LeafMutations.extractChaptersForWorkspace(source: layer.source, chapters: chapters)
        if cachedScopedLayerSources.count >= 16 {
            cachedScopedLayerSources.removeAll()
        }
        cachedScopedLayerSources[key] = sliced
        return sliced
    }

    // MARK: - Workspace Derivation

    func ensureReaderWorkspaceFresh() {
        if readerWorkspaceDirty {
            recomputeWorkspace()
        }
    }

    private func scheduleLargeLayerWorkspaceRefresh() {
        largeLayerRefreshTask?.cancel()
        largeLayerRefreshTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled, let self, self.hasLargeActiveLayer else { return }
            self.largeLayerRefreshTask = nil
            self.recomputeWorkspace()
        }
    }

    func recomputeWorkspace() {
        largeLayerRefreshTask?.cancel()
        largeLayerRefreshTask = nil
        readerWorkspaceDirty = false
        lastCorpusRevision = corpus.revision
        let primary = InterleafFFI.parseDocument(source)
        self.primaryDoc = primary
        self.primaryProposals = Self.collectPrimaryProposals(from: primary)

        let enabled = layers.filter(\.enabled)
        if !primaryEnabled, enabled.count == 1, enabled[0].isEditable {
            self.activeEditableLayerDoc = InterleafFFI.parseDocument(enabled[0].source)
        } else {
            self.activeEditableLayerDoc = .empty
        }
        let effectivePrimary = primaryEnabled || enabled.isEmpty
        let merged: ParsedDocument
        if effectivePrimary && enabled.isEmpty {
            merged = primary
        } else {
            var files: [(name: String, source: String)] = []
            if effectivePrimary {
                files.append((Self.primaryFileName, source))
            }
            for l in enabled {
                if l.source.utf8.count > Self.largeLayerScopeThreshold && !visibleChapters.isEmpty {
                    let sliced = scopedLayerSource(for: l, chapters: visibleChapters)
                    if !sliced.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        files.append((l.name, sliced))
                    }
                } else {
                    files.append((l.name, l.source))
                }
            }
            merged = files.isEmpty ? .empty : InterleafFFI.mergeDocuments(files)
        }
        let tagged = InterleafFFI.applyTagRules(doc: merged, verses: corpus.verses, translation: translation, corpusRevision: corpus.revision)
        self.mergedDoc = tagged

        let computed = StudyQueryEngine.evaluateRules(doc: tagged, verses: corpus.verses, translation: translation, corpusRevision: corpus.revision)

        var mMap: [String: [MarkArtifact]] = [:]
        var nMap: [String: [NoteArtifact]] = [:]
        var xMap: [String: [XrefArtifact]] = [:]
        var inXMap: [String: [XrefArtifact]] = [:]
        var explicitXrefPairs: Set<String> = []
        var allNotes: [NoteArtifact] = []
        var chapNotes: [String: [NoteArtifact]] = [:]
        var rMap: [String: [ReadArtifact]] = [:]
        var rvMap: [String: [ReadArtifact]] = [:]
        var cMap: [String: [ChainDef]] = [:]
        var tagCounts: [String: Int] = [:]

        for a in merged.artifacts {
            switch a {
            case .mark(let m):
                for t in m.tags { tagCounts[t, default: 0] += 1 }
                for vr in BibleCanon.expandRefToVerses(m.ref) {
                    mMap[vr, default: []].append(m)
                }
            case .note(let n):
                allNotes.append(n)
                for t in n.tags { tagCounts[t, default: 0] += 1 }
                if let p = BibleCanon.parseRef(n.ref), let ch = p.chapter {
                    if p.verseStart == nil {
                        chapNotes["\(p.book).\(ch)", default: []].append(n)
                    } else {
                        for vr in BibleCanon.expandRefToVerses(n.ref) {
                            nMap[vr, default: []].append(n)
                        }
                    }
                }
            case .xref(let x):
                explicitXrefPairs.insert("\(x.from)->\(x.to)")
                if x.bidirectional {
                    explicitXrefPairs.insert("\(x.to)->\(x.from)")
                }
                for vr in BibleCanon.expandRefToVerses(x.from) {
                    xMap[vr, default: []].append(x)
                }
                if x.bidirectional {
                    for vr in BibleCanon.expandRefToVerses(x.to) {
                        xMap[vr, default: []].append(x)
                    }
                } else {
                    for vr in BibleCanon.expandRefToVerses(x.to) {
                        inXMap[vr, default: []].append(x)
                    }
                }
            case .read(let r):
                if let p = BibleCanon.parseRef(r.ref), p.verseStart == nil {
                    if !r.blame.isUnverifiedAi {
                        let startCh = p.chapter ?? 1
                        let endCh: Int
                        if let ch = p.chapter {
                            endCh = p.endChapter ?? ch
                        } else {
                            endCh = BibleCanon.bookByCode[p.book]?.chapters ?? 1
                        }
                        if startCh <= endCh {
                            for ch in startCh...endCh {
                                rMap["\(p.book).\(ch)", default: []].append(r)
                            }
                        }
                    }
                } else {
                    if !r.blame.isUnverifiedAi {
                        rMap[r.ref, default: []].append(r)
                    }
                    if let p = BibleCanon.parseRef(r.ref), p.verseStart != nil {
                        for vr in BibleCanon.expandRefToVerses(r.ref) {
                            rvMap[vr, default: []].append(r)
                        }
                    }
                }
            }
        }

        // Derive incoming backlinks from note `[[REF]]` links (single-source in `.leaf`, deduped against explicit xrefs)
        var derivedInlineBacklinks: [XrefArtifact] = []
        var seenInlinePairs: Set<String> = []
        for n in allNotes where !n.inlineRefs.isEmpty {
            let anchorIsVerse = BibleCanon.parseRef(n.ref)?.verseStart != nil
            for target in n.inlineRefs {
                if target.isEmpty || target == n.ref { continue }
                let targetIsVerse = BibleCanon.parseRef(target)?.verseStart != nil
                if anchorIsVerse && targetIsVerse && BibleCanon.refInScope(target, scope: n.ref) { continue }
                let pairKey = "\(n.ref)->\(target)"
                if explicitXrefPairs.contains(pairKey) || !seenInlinePairs.insert(pairKey).inserted {
                    continue
                }
                let derived = XrefArtifact(
                    id: "inline:\(n.id):\(target)",
                    line: n.line,
                    endLine: n.endLine,
                    from: n.ref,
                    to: target,
                    bidirectional: false,
                    rel: "see",
                    blame: n.blame,
                    sourceFile: n.sourceFile
                )
                derivedInlineBacklinks.append(derived)
                if targetIsVerse {
                    for vr in BibleCanon.expandRefToVerses(target) {
                        if !(inXMap[vr]?.contains(where: { $0.id == derived.id }) ?? false) {
                            inXMap[vr, default: []].append(derived)
                        }
                    }
                }
            }
        }

        for ch in merged.chains {
            for ref in ch.refs {
                for vr in BibleCanon.expandRefToVerses(ref) {
                    if !(cMap[vr]?.contains(where: { $0.id == ch.id }) ?? false) {
                        cMap[vr, default: []].append(ch)
                    }
                }
            }
        }

        for cm in computed {
            for t in cm.tags { tagCounts[t, default: 0] += 1 }
            mMap[cm.ref, default: []].append(cm)
        }

        for draft in merged.drafts {
            for t in draft.tags { tagCounts[t, default: 0] += 1 }
        }

        var rBooks: Set<String> = []
        for chKey in rMap.keys {
            let parts = chKey.split(separator: ".")
            if parts.count == 2 {
                rBooks.insert(String(parts[0]))
            }
        }

        self.marksByVerse = mMap
        self.notesByVerse = nMap
        self.xrefsByVerse = xMap
        self.incomingXrefsByVerse = inXMap
        self.inlineBacklinks = derivedInlineBacklinks
        self.chainsByVerse = cMap
        self.readsByVerse = rvMap
        self.chapterNotesByChapter = chapNotes
        self.readsByChapter = rMap
        self.readBooks = rBooks
        self.allTags = tagCounts
            .map { (tag: $0.key, count: $0.value) }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.tag < $1.tag }
        self.workspaceRevision &+= 1
    }

    // MARK: - Navigation & Bidirectional Infinite Scroll

    static let maxStreamChapters = 10

    static func initialStream(around chapter: String) -> [String] {
        var list: [String] = []
        if let prev = BibleCanon.prevChapter(before: chapter) {
            list.append(prev)
        }
        list.append(chapter)
        if let next = BibleCanon.nextChapter(after: chapter) {
            list.append(next)
        }
        return list
    }

    var previousChapterRef: String? {
        BibleCanon.prevChapter(before: currentChapter)
    }

    var nextChapterRef: String? {
        BibleCanon.nextChapter(after: currentChapter)
    }

    private func currentNavOrigin() -> NavHistoryEntry {
        if let sel = selection,
           let parsed = BibleCanon.parseRef(sel.canonical) {
            let ch = parsed.chapter.map { "\(parsed.book).\($0)" } ?? currentChapter
            return NavHistoryEntry(chapter: ch, ref: sel.isChapterOrBook ? nil : parsed.canonical)
        }
        return NavHistoryEntry(chapter: currentChapter, ref: nil)
    }

    private func pushNavOrigin(_ origin: NavHistoryEntry, targetChapter: String, targetRef: String?) {
        let normalizedTargetRef = targetRef == targetChapter ? nil : targetRef
        if origin.chapter == targetChapter && origin.ref == normalizedTargetRef { return }
        if let last = navBackStack.last, last.chapter == origin.chapter && last.ref == origin.ref {
            navForwardStack.removeAll()
            return
        }
        navBackStack.append(origin)
        if navBackStack.count > 40 {
            navBackStack.removeFirst(navBackStack.count - 40)
        }
        navForwardStack.removeAll()
    }

    func activateArrivalSpotlight(for rawRef: String?) {
        guard let rawRef,
              let parsed = BibleCanon.parseRef(rawRef),
              parsed.verseStart != nil else {
            clearArrivalSpotlight()
            return
        }
        let verses = Set(BibleCanon.expandRefToVerses(parsed.canonical))
        guard !verses.isEmpty else {
            clearArrivalSpotlight()
            return
        }
        arrivalSpotlightVerses = verses
    }

    func clearArrivalSpotlight() {
        if !arrivalSpotlightVerses.isEmpty {
            arrivalSpotlightVerses = []
            lastSpotlightClearedAt = CACurrentMediaTime()
        }
    }

    /// Consumes a tap on the Reader page to dismiss an active Spotlight without popping open a sheet.
    func consumeSpotlightDismissTapIfNeeded() -> Bool {
        guard selection == nil else {
            clearArrivalSpotlight()
            return false
        }
        if !arrivalSpotlightVerses.isEmpty {
            clearArrivalSpotlight()
            return true
        }
        return (CACurrentMediaTime() - lastSpotlightClearedAt) < 0.08
    }

    private func applyNavEntry(_ entry: NavHistoryEntry) {
        let chapChanged = entry.chapter != currentChapter || visibleChapters.first != entry.chapter
        currentChapter = entry.chapter
        visibleChapters = Self.initialStream(around: entry.chapter)
        if chapChanged {
            streamEpoch += 1
        }
        if viewMode != .split {
            viewMode = .reader
        }
        openPanel = .none
        chapterPickerBook = nil
        selection = nil
        xrefCompare = nil
        if let ref = entry.ref, let parsed = BibleCanon.parseRef(ref), let vs = parsed.verseStart {
            scrollToRef = "\(parsed.book).\(parsed.chapter ?? 1).\(vs)"
            activateArrivalSpotlight(for: parsed.canonical)
        } else {
            scrollToRef = entry.ref
            clearArrivalSpotlight()
        }
        if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(entry.chapter) {
            corpus.loadFullCorpusIfNeeded()
        }
        persistPrefsDebounced()
    }

    @discardableResult
    func navigateBack() -> Bool {
        guard let target = navBackStack.popLast() else { return false }
        let cur = currentNavOrigin()
        if cur.chapter != target.chapter || cur.ref != target.ref {
            navForwardStack.append(cur)
            if navForwardStack.count > 40 {
                navForwardStack.removeFirst(navForwardStack.count - 40)
            }
        }
        applyNavEntry(target)
        return true
    }

    @discardableResult
    func navigateForward() -> Bool {
        guard let target = navForwardStack.popLast() else { return false }
        let cur = currentNavOrigin()
        if cur.chapter != target.chapter || cur.ref != target.ref {
            navBackStack.append(cur)
        }
        applyNavEntry(target)
        return true
    }

    func navigateBack(toIndex idx: Int) {
        guard idx >= 0 && idx < navBackStack.count else { return }
        let target = navBackStack[idx]
        let cur = currentNavOrigin()
        if cur.chapter != target.chapter || cur.ref != target.ref {
            navForwardStack.append(cur)
        }
        navBackStack.removeSubrange(idx...)
        applyNavEntry(target)
    }

    func clearNavHistory() {
        navBackStack.removeAll()
        navForwardStack.removeAll()
    }

    func selectChapter(_ chapter: String, recordHistory: Bool = false, keepTurnDirection: Bool = false) {
        if !keepTurnDirection {
            chapterTurnDirection = 0
        }
        if recordHistory {
            pushNavOrigin(currentNavOrigin(), targetChapter: chapter, targetRef: nil)
        }
        currentChapter = chapter
        visibleChapters = Self.initialStream(around: chapter)
        streamEpoch += 1
        scrollToRef = nil
        clearArrivalSpotlight()
        openPanel = .none
        chapterPickerBook = nil
        selection = nil
        if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(chapter) {
            corpus.loadFullCorpusIfNeeded()
        }
        persistPrefsDebounced()
    }

    func stepChapter(to chapter: String, direction: Int) {
        chapterTurnDirection = direction > 0 ? 1 : (direction < 0 ? -1 : 0)
        selectChapter(chapter, recordHistory: false, keepTurnDirection: true)
    }

    @discardableResult
    func goToNextChapter() -> Bool {
        guard let next = BibleCanon.nextChapter(after: currentChapter) else { return false }
        stepChapter(to: next, direction: 1)
        return true
    }

    @discardableResult
    func goToPreviousChapter() -> Bool {
        guard let prev = BibleCanon.prevChapter(before: currentChapter) else { return false }
        stepChapter(to: prev, direction: -1)
        return true
    }

    func jumpToRef(_ rawRef: String, recordHistory: Bool = true) {
        guard let parsed = BibleCanon.parseRef(rawRef) else { return }
        chapterTurnDirection = 0
        let chap = parsed.chapter.map { "\(parsed.book).\($0)" } ?? "\(parsed.book).1"
        if recordHistory {
            let targetRef = parsed.verseStart != nil ? parsed.canonical : nil
            pushNavOrigin(currentNavOrigin(), targetChapter: chap, targetRef: targetRef)
        }
        let chapChanged = chap != currentChapter || visibleChapters.first != chap
        currentChapter = chap
        visibleChapters = Self.initialStream(around: chap)
        if chapChanged {
            streamEpoch += 1
        }
        if viewMode != .split {
            viewMode = .reader
        }
        openPanel = .none
        chapterPickerBook = nil
        xrefCompare = nil
        if let vs = parsed.verseStart {
            let vStart = "\(parsed.book).\(parsed.chapter ?? 1).\(vs)"
            let vEnd = parsed.verseEnd.map { "\(parsed.book).\(parsed.endChapter ?? parsed.chapter ?? 1).\($0)" } ?? vStart
            scrollToRef = vStart
            openVerseSelection(anchor: vStart, focus: vEnd)
            activateArrivalSpotlight(for: parsed.canonical)
        } else {
            scrollToRef = nil
            selection = nil
            clearArrivalSpotlight()
        }
        if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(chap) {
            corpus.loadFullCorpusIfNeeded()
        }
        persistPrefsDebounced()
    }

    /// Opens a clicked Bible reference from the Raw `.leaf` viewer directly in the Reader.
    func openRefFromRaw(_ rawRef: String, recordHistory: Bool = true) {
        guard let parsed = BibleCanon.parseRef(rawRef) else { return }
        chapterTurnDirection = 0
        let chap = parsed.chapter.map { "\(parsed.book).\($0)" } ?? "\(parsed.book).1"
        if recordHistory {
            let targetRef = parsed.verseStart != nil ? parsed.canonical : nil
            pushNavOrigin(currentNavOrigin(), targetChapter: chap, targetRef: targetRef)
        }
        let chapChanged = chap != currentChapter || visibleChapters.first != chap
        currentChapter = chap
        visibleChapters = Self.initialStream(around: chap)
        if chapChanged {
            streamEpoch += 1
        }
        if viewMode != .split {
            viewMode = .reader
        }
        openPanel = .none
        selection = nil
        xrefCompare = nil
        if let vs = parsed.verseStart {
            scrollToRef = "\(parsed.book).\(parsed.chapter ?? 1).\(vs)"
            activateArrivalSpotlight(for: parsed.canonical)
        } else {
            scrollToRef = chap
            clearArrivalSpotlight()
        }
        if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(chap) {
            corpus.loadFullCorpusIfNeeded()
        }
        persistPrefsDebounced()
    }

    /// Opens the unified Washi Engraver sheet (`Passage | Note | Chapter | Label`).
    /// When a chapter has zero notes and no specific note/mode was requested, defaults to `Passage`.
    func openEngraver(
        chapter: String? = nil,
        noteId: String? = nil,
        passageRef: String? = nil,
        mode: EngraveMode? = nil,
        labelQuery: String? = nil
    ) {
        ensureReaderWorkspaceFresh()
        let targetChap: String
        var startV: Int? = nil
        var endV: Int? = nil

        if let passageRef, let parsed = BibleCanon.parseRef(passageRef) {
            targetChap = parsed.chapter.map { "\(parsed.book).\($0)" } ?? "\(parsed.book).1"
            startV = parsed.verseStart
            endV = parsed.verseEnd ?? parsed.verseStart
        } else {
            targetChap = chapter ?? currentChapter
        }

        let resolvedLabelQuery: String? = {
            if let labelQuery {
                return labelQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if viewMode.showsRaw && rawScope == .view, let view = activeSavedView {
                return view.query.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            return nil
        }()

        let initialMode: EngraveMode
        if let mode {
            initialMode = mode
        } else if noteId != nil {
            initialMode = .note
        } else if startV != nil {
            initialMode = .passage
        } else {
            let hasChapterNotes = !(chapterNotesByChapter[targetChap]?.filter { !$0.blame.isUnverifiedAi }.isEmpty ?? true)
            let hasVerseNotes = mergedDoc.artifacts.contains { art in
                guard case .note(let n) = art, !n.blame.isUnverifiedAi else { return false }
                guard let p = BibleCanon.parseRef(n.ref), let ch = p.chapter else { return false }
                return "\(p.book).\(ch)" == targetChap
            }
            initialMode = (hasChapterNotes || hasVerseNotes) ? .chapter : .passage
        }

        if initialMode == .label {
            if let q = resolvedLabelQuery, !q.isEmpty, !corpus.isFullCorpusLoaded {
                corpus.loadFullCorpusIfNeeded()
            }
        } else if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(targetChap) {
            corpus.loadFullCorpusIfNeeded()
        }

        let req = EngraveRequest(
            initialMode: initialMode,
            chapterKey: targetChap,
            noteId: noteId,
            passageStartVerse: startV,
            passageEndVerse: endV,
            labelQuery: resolvedLabelQuery
        )

        if selection != nil || openPanel != .none {
            pendingSheetAction = .openEngraver(req)
            openPanel = .none
            filterPickerOpen = false
            chapterPickerBook = nil
            clearSelection()
        } else {
            engraveRequest = req
        }
    }

    /// Opens the Study Controls sheet on a specific tab, cleanly deferring presentation
    /// until any other currently-presented sheet finishes dismissing.
    func openControls(tab: ControlsTab) {
        if selection != nil || engraveRequest != nil || (openPanel != .none && openPanel != .controls) {
            pendingSheetAction = .openControls(tab: tab)
            openPanel = .none
            filterPickerOpen = false
            chapterPickerBook = nil
            engraveRequest = nil
            clearSelection()
        } else {
            controlsTab = tab
            openPanel = .controls
        }
    }

    /// Opens the Omnibox prefilled with a query (e.g. `"marks"`, `"notes"`, `"xrefs"`, `"reads"`),
    /// cleanly deferring presentation until any currently-presented sheet finishes dismissing.
    func openOmnibox(prefill: String) {
        if selection != nil || engraveRequest != nil || (openPanel != .none && openPanel != .omnibox) {
            pendingSheetAction = .openOmnibox(prefill: prefill)
            openPanel = .none
            filterPickerOpen = false
            chapterPickerBook = nil
            engraveRequest = nil
            clearSelection()
        } else {
            omniInput = prefill
            filterPickerOpen = false
            openPanel = .omnibox
        }
    }

    @discardableResult
    func appendNextChapter() -> Bool {
        guard let last = visibleChapters.last,
              let next = BibleCanon.nextChapter(after: last),
              !visibleChapters.contains(next)
        else { return false }
        isIncrementalStreamExtend = true
        visibleChapters.append(next)
        isIncrementalStreamExtend = false
        return true
    }

    @discardableResult
    func prependPrevChapter() -> Bool {
        guard let first = visibleChapters.first,
              let prev = BibleCanon.prevChapter(before: first),
              !visibleChapters.contains(prev)
        else { return false }
        isIncrementalStreamExtend = true
        visibleChapters.insert(prev, at: 0)
        if visibleChapters.count > Self.maxStreamChapters,
           let curIdx = visibleChapters.firstIndex(of: currentChapter),
           curIdx <= visibleChapters.count - 4 {
            visibleChapters.removeLast()
        }
        isIncrementalStreamExtend = false
        return true
    }

    func updateVisibleCurrentChapter(_ chapter: String) {
        guard chapter != currentChapter else { return }
        currentChapter = chapter
        InterleafHaptics.soft(intensity: 0.45)
        persistPrefsDebounced()
    }

    // MARK: - Passage Selection & Study Mutations

    func openVerseSelection(anchor: String, focus: String? = nil) {
        ensureReaderWorkspaceFresh()
        let f = focus ?? anchor
        let canonical: String
        let verses: [String]
        if anchor == f && anchor.split(separator: ".").count == 3 {
            canonical = anchor
            verses = [anchor]
        } else {
            let range = BibleCanon.buildVerseRange(anchor: anchor, focus: f)
            canonical = range.canonical
            verses = range.verses
        }
        selection = PassageSelection(
            anchor: anchor,
            focus: f,
            canonical: canonical,
            verses: verses,
            isChapterOrBook: false
        )
        selectedPhrase = nil
        quickRule = nil
        xrefCompare = nil
        touchHistoryOpen = false
        openPanel = .none
    }

    func openScopeSelection(ref: String, prefillNote: String? = nil) {
        if engraveRequest != nil || openPanel != .none {
            pendingSheetAction = .openScopeSelection(ref: ref, prefillNote: prefillNote)
            openPanel = .none
            filterPickerOpen = false
            chapterPickerBook = nil
            engraveRequest = nil
            return
        }
        applyScopeSelection(ref: ref, prefillNote: prefillNote)
    }

    private func applyScopeSelection(ref: String, prefillNote: String?) {
        let parsed = BibleCanon.parseRef(ref)
        let isScope = parsed?.verseStart == nil
        pendingNotePrefill = prefillNote
        selection = PassageSelection(
            anchor: ref,
            focus: ref,
            canonical: parsed?.canonical ?? ref,
            verses: isScope ? [] : BibleCanon.expandRefToVerses(ref),
            isChapterOrBook: isScope
        )
        selectedPhrase = nil
        quickRule = nil
        xrefCompare = nil
        touchHistoryOpen = false
        openPanel = .none
    }

    func openStarterCompare(
        chapterRef: String,
        anchorRef: String,
        targetRef: String,
        targetRole: String,
        prefillNote: String
    ) {
        corpus.loadFullCorpusIfNeeded()
        let parsed = BibleCanon.parseRef(chapterRef)
        let isScope = parsed?.verseStart == nil
        pendingNotePrefill = nil
        selection = PassageSelection(
            anchor: chapterRef,
            focus: chapterRef,
            canonical: parsed?.canonical ?? chapterRef,
            verses: isScope ? [] : BibleCanon.expandRefToVerses(chapterRef),
            isChapterOrBook: isScope
        )
        selectedPhrase = nil
        quickRule = nil
        xrefCompare = XrefCompareTarget(
            anchorRef: anchorRef,
            targetRef: targetRef,
            targetRole: targetRole,
            notePrefill: prefillNote
        )
        touchHistoryOpen = false
        openPanel = .none
    }

    func openChapterComparePair(_ pair: ChapterComparePair) {
        openStarterCompare(
            chapterRef: pair.chapterRef,
            anchorRef: pair.anchorRef,
            targetRef: pair.targetRef,
            targetRole: pair.targetRole,
            prefillNote: pair.prefill
        )
    }

    func queueOmniboxComparePair(_ pair: ChapterComparePair) {
        pendingSheetAction = .openChapterCompare(pair)
    }

    func flushPendingOmniboxCompare() {
        flushPendingSheetAction()
    }

    func flushPendingSheetAction() {
        guard !hasPresentedSheet, let action = pendingSheetAction else { return }
        pendingSheetAction = nil
        switch action {
        case .openControls(let tab):
            controlsTab = tab
            openPanel = .controls
        case .openOmnibox(let prefill):
            omniInput = prefill
            filterPickerOpen = false
            openPanel = .omnibox
        case .openEngraver(let req):
            engraveRequest = req
        case .openScopeSelection(let ref, let prefillNote):
            applyScopeSelection(ref: ref, prefillNote: prefillNote)
        case .openChapterCompare(let pair):
            openChapterComparePair(pair)
        case .openSpaces(let tab):
            spacesTab = tab
            openPanel = .spaces
        case .openNewSpace:
            spacesTab = .spaces
            pendingCreateSpace = true
            openPanel = .spaces
        case .openTriage:
            beginProposalTriageSession()
        case .openBrainstorm(let initialText):
            beginBrainstorm(initialText: initialText)
        }
    }

    func flushPendingTriageJump() {
        guard let target = pendingJumpAfterTriage else { return }
        pendingJumpAfterTriage = nil
        jumpToRef(target)
    }

    // MARK: - Proposal Triage Mode (Pure Derived Queue + Bounded Session Undo)

    nonisolated static func collectPrimaryProposals(from doc: ParsedDocument) -> [TriageProposalItem] {
        var out: [TriageProposalItem] = []
        var seenKeys: [String: Int] = [:]

        func uniqueKey(_ base: String) -> String {
            let n = seenKeys[base, default: 0]
            seenKeys[base] = n + 1
            return n == 0 ? base : "\(base)#\(n)"
        }

        for art in doc.artifacts {
            guard art.blame.isUnverifiedAi else { continue }
            switch art {
            case .note(let n):
                let key = uniqueKey(["note", n.ref, n.blame.by, String(n.text.prefix(80))].joined(separator: "|"))
                out.append(TriageProposalItem(
                    key: key,
                    line: n.line,
                    endLine: n.endLine,
                    ref: n.ref,
                    refLabel: BibleCanon.humanRefLabel(n.ref),
                    blame: n.blame,
                    payload: .note(n)
                ))
            case .mark(let m):
                if m.ruleName != nil { continue }
                let key = uniqueKey(["mark", m.ref, m.style.rawValue, m.quote ?? "", m.blame.by].joined(separator: "|"))
                out.append(TriageProposalItem(
                    key: key,
                    line: m.line,
                    endLine: m.endLine,
                    ref: m.ref,
                    refLabel: BibleCanon.humanRefLabel(m.ref),
                    blame: m.blame,
                    payload: .mark(m)
                ))
            case .xref(let x):
                if x.id.hasPrefix("chain:") { continue }
                let arrow = x.bidirectional ? "<->" : "->"
                let key = uniqueKey(["xref", x.from, arrow, x.to, x.rel, x.blame.by].joined(separator: "|"))
                out.append(TriageProposalItem(
                    key: key,
                    line: x.line,
                    endLine: x.endLine,
                    ref: x.from,
                    refLabel: BibleCanon.humanRefLabel(x.from),
                    blame: x.blame,
                    payload: .xref(x)
                ))
            case .read(let r):
                let key = uniqueKey(["read", r.ref, r.date, r.plan ?? "", r.blame.by].joined(separator: "|"))
                out.append(TriageProposalItem(
                    key: key,
                    line: r.line,
                    endLine: r.endLine,
                    ref: r.ref,
                    refLabel: BibleCanon.humanRefLabel(r.ref),
                    blame: r.blame,
                    payload: .read(r)
                ))
            }
        }

        for chain in doc.chains where chain.blame.isUnverifiedAi {
            let firstRef = chain.refs.first
            let key = uniqueKey(["chain", chain.name, chain.refs.joined(separator: ","), chain.blame.by].joined(separator: "|"))
            out.append(TriageProposalItem(
                key: key,
                line: chain.line,
                endLine: chain.endLine,
                ref: firstRef,
                refLabel: chain.name.isEmpty ? (firstRef.map(BibleCanon.humanRefLabel) ?? "Chain") : chain.name,
                blame: chain.blame,
                payload: .chain(chain)
            ))
        }

        for rule in doc.rules where rule.blame.isUnverifiedAi {
            let key = uniqueKey(["rule", rule.name, rule.whereExpr, rule.blame.by].joined(separator: "|"))
            out.append(TriageProposalItem(
                key: key,
                line: rule.line,
                endLine: rule.endLine,
                ref: nil,
                refLabel: rule.name.isEmpty ? "Rule" : rule.name,
                blame: rule.blame,
                payload: .rule(rule)
            ))
        }

        out.sort { $0.line < $1.line }
        return out
    }

    nonisolated static func orderTriageQueue(
        _ items: [TriageProposalItem],
        skippedKeys: [String]
    ) -> [TriageProposalItem] {
        guard !skippedKeys.isEmpty else { return items }
        let skippedSet = Set(skippedKeys)
        var byKey: [String: TriageProposalItem] = [:]
        var unskipped: [TriageProposalItem] = []
        for item in items {
            byKey[item.key] = item
            if !skippedSet.contains(item.key) {
                unskipped.append(item)
            }
        }
        var deferred: [TriageProposalItem] = []
        for k in skippedKeys {
            if let item = byKey[k] {
                deferred.append(item)
            }
        }
        return unskipped + deferred
    }

    var orderedTriageQueue: [TriageProposalItem] {
        Self.orderTriageQueue(primaryProposals, skippedKeys: triageSkippedKeys)
    }

    var activeTriageProposal: TriageProposalItem? {
        orderedTriageQueue.first
    }

    var canTriageGoBack: Bool {
        let valid = Set(primaryProposals.map(\.key))
        return triageSkippedKeys.contains(where: { valid.contains($0) })
    }

    func openProposalTriage() {
        if openPanel == .omnibox {
            pendingSheetAction = .openTriage
            filterPickerOpen = false
            openPanel = .none
            return
        }
        beginProposalTriageSession()
    }

    private func beginProposalTriageSession() {
        resetTriageSession()
        if !corpus.isFullCorpusLoaded {
            corpus.loadFullCorpusIfNeeded()
        }
        openPanel = .triage
    }

    func resetTriageSession() {
        triageSkippedKeys = []
        triageUndoStack = []
        triageVerifiedCount = 0
        triageDismissedCount = 0
        triageNotice = nil
    }

    func closeProposalTriage() {
        if openPanel == .triage {
            openPanel = .none
        }
        resetTriageSession()
    }

    func triageVerifyCurrent() {
        guard let current = activeTriageProposal else { return }
        let prevSource = source
        let next = LeafMutations.verifyLine(in: prevSource, lineNum: current.line, verifier: activeHumanActor)
        guard next != prevSource else { return }
        presetId = "saved"
        source = next
        triageSkippedKeys.removeAll { $0 == current.key }
        triageUndoStack.append(TriageUndoSnapshot(source: prevSource, action: .verified, refLabel: current.refLabel))
        if triageUndoStack.count > 30 {
            triageUndoStack.removeFirst(triageUndoStack.count - 30)
        }
        triageVerifiedCount += 1
        triageNotice = "Verified \(current.refLabel) as \(BibleCanon.formatActorDisplay(activeHumanActor))"
        appendCommit(message: "Verify AI proposal (\(current.refLabel))")
        InterleafHaptics.success()
    }

    func triageDismissCurrent() {
        guard let current = activeTriageProposal else { return }
        let prevSource = source
        let next = LeafMutations.deleteLines(from: prevSource, startLine: current.line, endLine: current.endLine)
        guard next != prevSource else { return }
        presetId = "saved"
        source = next
        triageSkippedKeys.removeAll { $0 == current.key }
        triageUndoStack.append(TriageUndoSnapshot(source: prevSource, action: .dismissed, refLabel: current.refLabel))
        if triageUndoStack.count > 30 {
            triageUndoStack.removeFirst(triageUndoStack.count - 30)
        }
        triageDismissedCount += 1
        triageNotice = "Dismissed \(current.refLabel)"
        appendCommit(message: "Dismiss AI proposal (\(current.refLabel))")
        InterleafHaptics.warning()
    }

    func triageSkipCurrent() {
        let queue = orderedTriageQueue
        guard let current = queue.first else { return }
        guard queue.count > 1 else {
            triageNotice = "Last remaining proposal"
            InterleafHaptics.soft()
            return
        }
        triageSkippedKeys.removeAll { $0 == current.key }
        triageSkippedKeys.append(current.key)
        triageNotice = "Deferred \(current.refLabel)"
        InterleafHaptics.select()
    }

    func triagePrevSkipped() {
        let items = primaryProposals
        let validKeys = Set(items.map(\.key))
        let pruned = triageSkippedKeys.filter { validKeys.contains($0) }
        guard let restoredKey = pruned.last else {
            triageSkippedKeys = []
            return
        }
        triageSkippedKeys = Array(pruned.dropLast())
        if let restored = items.first(where: { $0.key == restoredKey }) {
            triageNotice = "Returned to \(restored.refLabel)"
        }
        InterleafHaptics.soft()
    }

    func triageUndo() {
        guard let snap = triageUndoStack.popLast() else { return }
        presetId = "saved"
        source = snap.source
        switch snap.action {
        case .verified:
            triageVerifiedCount = max(0, triageVerifiedCount - 1)
            triageNotice = "Undid verify on \(snap.refLabel)"
        case .dismissed:
            triageDismissedCount = max(0, triageDismissedCount - 1)
            triageNotice = "Undid dismiss on \(snap.refLabel)"
        }
        appendCommit(message: "Undo triage (\(snap.refLabel))")
        InterleafHaptics.soft()
    }

    func triageOpenCurrentPassage() {
        guard let current = activeTriageProposal, let ref = current.ref else {
            closeProposalTriage()
            return
        }
        pendingJumpAfterTriage = ref
        closeProposalTriage()
    }

    func restoreChapterStarter(_ chapKey: String) {
        dismissedChapterStarters.remove(chapKey)
    }

    func dismissChapterStarter(_ chapKey: String) {
        dismissedChapterStarters.insert(chapKey)
        activeStarterByChapter.removeValue(forKey: chapKey)
    }

    func toggleChapterStarter(_ chapKey: String, starterId: String) {
        if activeStarterByChapter[chapKey] == starterId {
            activeStarterByChapter.removeValue(forKey: chapKey)
        } else {
            activeStarterByChapter[chapKey] = starterId
            if !corpus.isFullCorpusLoaded {
                corpus.loadFullCorpusIfNeeded()
            }
        }
    }

    func extendSelection(by delta: Int) {
        guard let sel = selection, !sel.isChapterOrBook,
              let parsed = BibleCanon.parseRef(sel.focus),
              let ch = parsed.chapter, let v = parsed.verseStart
        else { return }
        let maxV = BibleCanon.engMaxVerse(book: parsed.book, chapter: ch) ?? 176
        let nextV = max(1, min(maxV, v + delta))
        let nextFocus = "\(parsed.book).\(ch).\(nextV)"
        let range = BibleCanon.buildVerseRange(anchor: sel.anchor, focus: nextFocus)
        selection = PassageSelection(
            anchor: sel.anchor,
            focus: nextFocus,
            canonical: range.canonical,
            verses: range.verses,
            isChapterOrBook: false
        )
        selectedPhrase = nil
    }

    func clearSelection() {
        selection = nil
        pendingNotePrefill = nil
        selectedPhrase = nil
        quickRule = nil
        xrefCompare = nil
        touchHistoryOpen = false
    }

    func toggleMark(style: MarkStyle) {
        guard let sel = selection else { return }
        let write = guiWriteTarget
        let nextSource: String
        if let phrase = selectedPhrase {
            nextSource = LeafMutations.applyGuiPhraseMark(
                source: write.target.source,
                ref: sel.canonical,
                style: style,
                phrase: phrase,
                actor: activeHumanActor,
                translation: translation
            )
            selectedPhrase = nil
        } else {
            nextSource = LeafMutations.applyGuiMark(
                source: write.target.source,
                ref: sel.canonical,
                style: style,
                actor: activeHumanActor
            )
        }
        applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: nextSource)
        InterleafHaptics.medium()
    }

    func submitInlineComposer(_ draft: String) {
        guard let sel = selection else { return }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let write = guiWriteTarget
        let nextSource = LeafMutations.applyInlineInput(
            source: write.target.source,
            ref: sel.canonical,
            rawInput: trimmed,
            actor: activeHumanActor
        )
        applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: nextSource)
        InterleafHaptics.success()
    }

    func updateNote(startLine: Int, endLine: Int, text: String, sourceFile: String? = nil) {
        guard let target = resolveArtifactEditTarget(sourceFile: sourceFile) else { return }
        let nextSource = LeafMutations.updateNoteLines(source: target.source, startLine: startLine, endLine: endLine, nextText: text)
        applyWrite(to: target, nextSource: nextSource)
        InterleafHaptics.success()
    }

    func deleteLines(startLine: Int, endLine: Int, sourceFile: String? = nil) {
        guard let target = resolveArtifactEditTarget(sourceFile: sourceFile) else { return }
        let nextSource = LeafMutations.deleteLines(from: target.source, startLine: startLine, endLine: endLine)
        applyWrite(to: target, nextSource: nextSource)
        InterleafHaptics.warning()
    }

    func verifyLine(_ line: Int, sourceFile: String? = nil) {
        guard let target = resolveArtifactEditTarget(sourceFile: sourceFile) else { return }
        let next = LeafMutations.verifyLine(in: target.source, lineNum: line, verifier: activeHumanActor)
        applyWrite(to: target, nextSource: next)
        if target.isPrimary {
            appendCommit(message: "Verify AI proposal (line \(line))")
        }
        InterleafHaptics.success()
        showToast("Verified by \(BibleCanon.formatActorDisplay(activeHumanActor))")
    }

    func setXrefDirection(anchorRef: String, targetRef: String, direction: String) {
        let write = guiWriteTarget
        let next = LeafMutations.setGuiXrefDirection(
            source: write.target.source,
            anchorRef: anchorRef,
            targetRef: targetRef,
            direction: direction,
            actor: activeHumanActor
        )
        guard next != write.target.source else { return }
        applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: next)
        InterleafHaptics.success()
        let label = BibleCanon.humanRefLabel(targetRef)
        showToast(
            direction == "bidir"
                ? "Linked both ways with \(label)"
                : "Updated link with \(label)"
        )
    }

    func markReadToday(ref: String) {
        let write = guiWriteTarget
        let next = LeafMutations.applyGuiRead(source: write.target.source, ref: ref, actor: activeHumanActor)
        if next != write.target.source {
            applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: next)
            InterleafHaptics.success()
            showToast("Logged \(BibleCanon.humanRefLabel(ref)) read")
        } else {
            InterleafHaptics.soft()
        }
    }

    struct SendTargetSpace: Identifiable, Equatable {
        let id: String
        let name: String
    }

    static func spaceDisplayName(_ filename: String) -> String {
        let stem = filename
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.leaf$"#, with: "", options: [.regularExpression, .caseInsensitive])
        let words = stem
            .split(whereSeparator: { $0 == "-" || $0 == "_" || $0.isWhitespace })
            .map { part -> String in
                let s = String(part)
                if s.count <= 4 && s == s.uppercased() && s.rangeOfCharacter(from: .letters) != nil {
                    return s
                }
                return s.prefix(1).uppercased() + s.dropFirst()
            }
        let joined = words.joined(separator: " ")
        return joined.isEmpty ? filename : joined
    }

    var activeExternalSpace: OverlayLayer? {
        guard !isPrimarySolo else { return nil }
        return layers.first(where: \.enabled)
    }

    /// Eligible `.leaf` destination spaces for "Send to XYZ.leaf" — shown strictly on external
    /// artifacts so personal `study.leaf` notes stay completely uncluttered.
    func sendTargets(excludingSourceFile sourceFile: String?) -> [SendTargetSpace] {
        let originNorm = sourceFile?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isOriginPrimary = originNorm == nil || originNorm == Self.primaryFileName || originNorm == "primary.leaf"
        guard !isOriginPrimary else { return [] }
        var targets: [SendTargetSpace] = [
            SendTargetSpace(id: Self.primaryLeafID, name: Self.primaryFileName)
        ]
        for layer in layers where layer.source.utf8.count <= Self.largeLayerScopeThreshold {
            if layer.name.lowercased() != originNorm {
                targets.append(SendTargetSpace(id: layer.id, name: layer.name))
            }
        }
        return targets
    }

    @discardableResult
    private func commitSentArtifact(
        toTargetId targetId: String,
        originFile: String?,
        kind: String,
        apply: (String) -> LeafMutations.SendArtifactResponse
    ) -> Bool {
        if targetId == Self.primaryLeafID {
            let res = apply(source)
            guard res.added else {
                InterleafHaptics.soft()
                showToast("Already in \(Self.primaryFileName)")
                return false
            }
            presetId = "saved"
            source = res.source
            let originSuffix = originFile.map { " from \($0)" } ?? ""
            appendCommit(message: "Sent \(kind)\(originSuffix)")
            InterleafHaptics.success()
            showToast("Sent to \(Self.primaryFileName)")
            return true
        }
        guard let idx = layers.firstIndex(where: { $0.id == targetId }) else { return false }
        let targetName = layers[idx].name
        let res = apply(layers[idx].source)
        guard res.added else {
            InterleafHaptics.soft()
            showToast("Already in \(targetName)")
            return false
        }
        let prev = layers[idx]
        layers[idx] = prev.withSource(res.source)
        persistState()
        recomputeWorkspace()
        InterleafHaptics.success()
        showToast("Sent to \(targetName)")
        return true
    }

    @discardableResult
    func sendNote(_ note: NoteArtifact, toTargetId targetId: String) -> Bool {
        commitSentArtifact(toTargetId: targetId, originFile: note.sourceFile, kind: "note") { targetSrc in
            LeafMutations.sendArtifactToLeaf(
                targetSource: targetSrc,
                kind: "note",
                ref: note.ref,
                text: note.text,
                tags: note.tags,
                by: note.blame.by,
                date: note.blame.date,
                verifiedBy: note.blame.verifiedBy,
                verifiedDate: note.blame.verifiedDate,
                originFile: note.sourceFile
            )
        }
    }

    @discardableResult
    func sendXref(_ xref: XrefArtifact, toTargetId targetId: String) -> Bool {
        commitSentArtifact(toTargetId: targetId, originFile: xref.sourceFile, kind: "xref") { targetSrc in
            LeafMutations.sendArtifactToLeaf(
                targetSource: targetSrc,
                kind: "xref",
                ref: xref.from,
                to: xref.to,
                bidirectional: xref.bidirectional,
                rel: xref.rel,
                by: xref.blame.by,
                date: xref.blame.date,
                verifiedBy: xref.blame.verifiedBy,
                verifiedDate: xref.blame.verifiedDate,
                originFile: xref.sourceFile
            )
        }
    }

    @discardableResult
    func sendMark(_ mark: MarkArtifact, toTargetId targetId: String) -> Bool {
        commitSentArtifact(toTargetId: targetId, originFile: mark.sourceFile, kind: "mark") { targetSrc in
            LeafMutations.sendArtifactToLeaf(
                targetSource: targetSrc,
                kind: "mark",
                ref: mark.ref,
                style: mark.style.rawValue,
                quote: mark.quote,
                tr: mark.tr,
                tags: mark.tags,
                by: mark.blame.by,
                date: mark.blame.date,
                verifiedBy: mark.blame.verifiedBy,
                verifiedDate: mark.blame.verifiedDate,
                originFile: mark.sourceFile
            )
        }
    }

    @discardableResult
    func sendRule(_ rule: RuleDef, originFile: String?, toTargetId targetId: String) -> Bool {
        let srcFile = originFile ?? rule.sourceFile
        return commitSentArtifact(toTargetId: targetId, originFile: srcFile, kind: "rule") { targetSrc in
            LeafMutations.sendArtifactToLeaf(
                targetSource: targetSrc,
                kind: "rule",
                ref: "",
                ruleName: rule.name,
                whereExpr: rule.whereExpr,
                applyTags: rule.applyTags,
                style: rule.style?.rawValue,
                tags: rule.tags,
                by: rule.blame.by,
                date: rule.blame.date,
                verifiedBy: rule.blame.verifiedBy,
                verifiedDate: rule.blame.verifiedDate,
                originFile: srcFile
            )
        }
    }

    func applyQuickRule(style: MarkStyle) {
        guard let sel = selection, let draft = quickRule,
              let info = StudyQueryEngine.describeQuickRule(draft, anchorRef: sel.canonical, translation: translation, corpus: corpus, doc: mergedDoc)
        else { return }
        let write = guiWriteTarget
        let nextSource = LeafMutations.applyRule(
            source: write.target.source,
            ruleName: info.name,
            whereExpr: info.whereExpr,
            style: style,
            actor: activeHumanActor,
            tags: info.tags
        )
        applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: nextSource)
        InterleafHaptics.detent()
        showToast("Rule saved · \(info.matchCount) verses")
    }

    func pinOmniboxQueryAsRule(whereExpr: String, style: MarkStyle) {
        let label = whereExpr.count > 36 ? String(whereExpr.prefix(36)) + "…" : whereExpr
        let write = guiWriteTarget
        let nextSource = LeafMutations.applyRule(
            source: write.target.source,
            ruleName: label,
            whereExpr: whereExpr,
            style: style,
            actor: activeHumanActor
        )
        applyWrite(to: write.target, forceEnablePrimary: write.forceEnablePrimary, nextSource: nextSource)
        openPanel = .none
        InterleafHaptics.detent()
        showToast("Pinned live rule")
    }

    func commitAuthor(_ raw: String) {
        let slug = LeafMutations.sanitizeAuthorSlug(raw)
        authorId = slug
        if !slug.isEmpty {
            presetId = "saved"
            source = LeafMutations.updateHumanHeaderActor(in: source, actor: "human:\(slug)")
            InterleafHaptics.success()
        }
    }

    // MARK: - Formatting, Ordering, Presets & Snapshots

    nonisolated static func hasEmptyRefBlock(_ source: String) -> Bool {
        var openRef = false
        var hasBody = false
        for raw in source.components(separatedBy: .newlines) {
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
            let isTopLevel = !(raw.hasPrefix(" ") || raw.hasPrefix("\t"))
            if isTopLevel {
                if openRef && (trimmed.hasPrefix("- ") || trimmed.hasPrefix("-\t")) && !trimmed.dropFirst().trimmingCharacters(in: .whitespaces).isEmpty {
                    hasBody = true
                    continue
                }
                if openRef && !hasBody { return true }
                openRef = trimmed.hasPrefix("@")
                hasBody = false
            } else if openRef {
                hasBody = true
            }
        }
        return openRef && !hasBody
    }

    func syncRawOrderIfClean() {
        guard let target = rawEditTarget else { return }
        let doc = target.isPrimary ? primaryDoc : activeEditableLayerDoc
        guard doc.diagnostics.isEmpty && !Self.hasEmptyRefBlock(target.source) else { return }
        let ordered = InterleafFFI.orderDocument(target.source, mode: orderMode)
        if !ordered.isEmpty && ordered != target.source {
            applyWrite(to: target, nextSource: ordered)
        }
    }

    nonisolated static func computeNeedsCanonicalFormat(source src: String, mode: OrderMode, preserveLines: Bool) -> Bool {
        let norm: (String) -> String = {
            $0.replacingOccurrences(of: "\r\n", with: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let trimmed = norm(src)
        if trimmed.isEmpty { return false }
        let target = preserveLines
            ? InterleafFFI.formatDocument(src)
            : InterleafFFI.orderDocument(src, mode: mode)
        return !target.isEmpty && norm(target) != trimmed
    }

    var needsCanonicalFormat: Bool {
        guard let target = rawEditTarget else { return false }
        let src = target.source
        let mode = orderMode
        let doc = target.isPrimary ? primaryDoc : activeEditableLayerDoc
        let preserveLines = doc.diagnostics.contains(where: { $0.severity == "error" }) || Self.hasEmptyRefBlock(src)
        if src == cachedFmtSource && mode == cachedFmtMode && preserveLines == cachedFmtPreserve {
            return cachedNeedsFormat
        }
        let dirty = Self.computeNeedsCanonicalFormat(source: src, mode: mode, preserveLines: preserveLines)
        cachedFmtSource = src
        cachedFmtMode = mode
        cachedFmtPreserve = preserveLines
        cachedNeedsFormat = dirty
        return dirty
    }

    nonisolated static func hasConvertDrafts(in sliceText: String) -> Bool {
        guard sliceText.contains(":::") else { return false }
        return InterleafFFI.parseDocument(sliceText).diagnostics.contains(where: { $0.code == "W007" })
    }

    private func activeRawScopeDescriptor() -> (kind: String, ref: String, label: String)? {
        guard viewMode.showsRaw else { return nil }
        let rawChapter = effectiveRawChapter
        switch rawScope {
        case .all:
            return nil
        case .chapter:
            return ("chapter", rawChapter, BibleCanon.humanRefLabel(rawChapter))
        case .book:
            let bookCode = String(rawChapter.split(separator: ".").first ?? "")
            let bookName = BibleCanon.bookByCode[bookCode]?.name ?? (bookCode.isEmpty ? "Book" : bookCode)
            return ("book", rawChapter, bookName)
        case .view:
            guard let view = activeSavedView else { return nil }
            let q = view.query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !q.isEmpty else { return nil }
            return ("query", q, view.name.isEmpty ? "current view" : view.name)
        }
    }

    private func resolveScopedSpliceBase(
        fullSource: String,
        scopeKind: String,
        scopeRef: String,
        activeSlice: String,
        baseSource: String?
    ) -> String {
        let extracted = LeafMutations.extractScopedScriptSlice(
            source: fullSource,
            scopeKind: scopeKind,
            scopeRef: scopeRef,
            translation: translation
        ).text
        if activeSlice != extracted, let baseSource, !baseSource.isEmpty {
            return baseSource
        }
        return fullSource
    }

    @discardableResult
    func formatSource(activeSlice: String? = nil, baseSource: String? = nil) -> Bool {
        guard let target = rawEditTarget else {
            InterleafHaptics.soft()
            showToast("Read-only view — focus My notes or a single custom space to format")
            return false
        }
        let targetSource = target.source
        let targetDoc = target.isPrimary ? primaryDoc : activeEditableLayerDoc
        if let scope = activeRawScopeDescriptor() {
            if scope.kind == "query" {
                InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
            }
            let sliceText = activeSlice ?? LeafMutations.extractScopedScriptSlice(
                source: targetSource,
                scopeKind: scope.kind,
                scopeRef: scope.ref,
                translation: translation
            ).text
            let res = LeafMutations.formatScopedScript(
                fullSource: targetSource,
                sliceText: sliceText,
                mode: orderMode
            )
            if res.changed {
                let spliceBase = resolveScopedSpliceBase(
                    fullSource: targetSource,
                    scopeKind: scope.kind,
                    scopeRef: scope.ref,
                    activeSlice: sliceText,
                    baseSource: baseSource
                )
                let spliced = LeafMutations.spliceScopedScript(
                    fullSource: spliceBase,
                    scopeKind: scope.kind,
                    scopeRef: scope.ref,
                    editedText: res.text,
                    translation: translation
                )
                if !spliced.isEmpty && spliced != targetSource {
                    applyWrite(to: target, nextSource: spliced)
                    InterleafHaptics.success()
                    showToast(
                        res.preserveLines
                            ? "Formatted \(scope.label) (indentation & syntax)"
                            : "Formatted \(scope.label) (indentation & order)"
                    )
                    return true
                }
            }
            InterleafHaptics.soft()
            showToast("\(scope.label) already formatted")
            return false
        }
        let preserveLines = targetDoc.diagnostics.contains(where: { $0.severity == "error" }) || Self.hasEmptyRefBlock(targetSource)
        let formatted = preserveLines
            ? InterleafFFI.formatDocument(targetSource)
            : InterleafFFI.orderDocument(targetSource, mode: orderMode)
        if !formatted.isEmpty && formatted != targetSource {
            applyWrite(to: target, nextSource: formatted)
            InterleafHaptics.success()
            showToast(preserveLines ? "Formatted indentation & syntax" : "Formatted indentation & order")
            return true
        } else {
            InterleafHaptics.soft()
            showToast("Already formatted (indentation & order)")
            return false
        }
    }

    nonisolated static func safeDraftFenceDelim(for body: String) -> String {
        var colons = 3
        for raw in body.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : String(raw)
            let count = line.prefix(while: { $0 == ":" }).count
            if count >= colons && line.dropFirst(count).trimmingCharacters(in: .whitespaces).isEmpty {
                colons = count + 1
            }
        }
        return String(repeating: ":", count: colons)
    }

    private func wrapRawDraftDoc(_ rawBody: String) -> String {
        let trimmed = rawBody.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasFence = trimmed.split(separator: "\n", omittingEmptySubsequences: false)
            .contains { $0.hasPrefix(":::") }
        if hasFence {
            let hasHeader = trimmed.range(of: #"(?im)^\s*by\s+"#, options: .regularExpression) != nil
            return hasHeader ? "\(trimmed)\n" : "by \(activeHumanActor)\n\n\(trimmed)\n"
        }
        let delim = Self.safeDraftFenceDelim(for: trimmed)
        return "by \(activeHumanActor)\n\n\(delim)\n\(trimmed)\n\(delim)\n"
    }

    /// Stages an unanchored thought from Omnibox or Reader directly into a closed `::: ... :::`
    /// block via single-source Rust `stageDraft`, preserving `#tags` cleanly on the fence header.
    @discardableResult
    func stageDraftFromOmnibox(_ rawText: String) -> Bool {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let target = rawEditTarget ?? guiWriteTarget.target
        let nextSource = InterleafFFI.stageDraft(
            source: target.source,
            text: trimmed,
            actor: activeHumanActor,
            date: LeafMutations.todayISO()
        )
        guard nextSource != target.source else { return false }
        applyWrite(to: target, nextSource: nextSource)
        InterleafHaptics.success()
        showToast("Staged in ::: draft")
        return true
    }

    /// Evaluates closed `::: ... :::` draft containers offline and opens the Convert Preview sheet
    /// so the user can inspect proposed `.leaf` syntax or gather Scripture evidence before applying.
    /// Scoped strictly to the active Raw view unless viewing the full file (`rawScope == .all`) or
    /// targeting a specific draft line from Omnibox.
    func prepareConvertDraftBlocks(activeSlice: String? = nil, baseSource: String? = nil, targetLine: Int? = nil) {
        let target = rawEditTarget ?? (targetLine != nil ? guiWriteTarget.target : nil)
        guard let target else {
            InterleafHaptics.soft()
            showToast("Read-only view — focus My notes or a single custom space to convert")
            return
        }
        corpus.loadFullCorpusIfNeeded()
        corpus.ensureLocalSearchPackLoaded()
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        let snap: String
        let scopedTarget: PendingConvertScope?
        if targetLine == nil, let scope = activeRawScopeDescriptor() {
            let sliceText = activeSlice ?? LeafMutations.extractScopedScriptSlice(
                source: target.source,
                scopeKind: scope.kind,
                scopeRef: scope.ref,
                translation: translation
            ).text
            if Self.hasConvertDrafts(in: sliceText) {
                let spliceBase = resolveScopedSpliceBase(
                    fullSource: target.source,
                    scopeKind: scope.kind,
                    scopeRef: scope.ref,
                    activeSlice: sliceText,
                    baseSource: baseSource
                )
                snap = sliceText
                scopedTarget = PendingConvertScope(
                    scopeKind: scope.kind,
                    scopeRef: scope.ref,
                    translation: translation,
                    headerSource: target.source,
                    spliceBase: spliceBase
                )
            } else {
                snap = target.source
                scopedTarget = nil
            }
        } else {
            snap = target.source
            scopedTarget = nil
        }
        let parsedSnap = InterleafFFI.parseDocument(snap)
        let draftLines = parsedSnap.drafts.map(\.line)
        let initialIndex: Int = {
            if let targetLine, let idx = draftLines.firstIndex(of: targetLine) {
                return idx
            }
            return 0
        }()
        let activeLine = draftLines.isEmpty ? targetLine : draftLines[initialIndex]
        let stepAfterApply = targetLine == nil && draftLines.count > 1

        let res = InterleafFFI.convertDraftBlocks(
            source: snap,
            activeTranslation: translation.rawValue,
            today: LeafMutations.todayISO(),
            hint: "",
            headerSource: scopedTarget?.headerSource,
            targetLine: activeLine
        )
        InterleafHaptics.tap()
        pendingConvert = PendingConvertState(
            mode: .inline,
            filename: nil,
            rawSource: snap,
            hint: "",
            keepProse: false,
            preview: res.preview,
            nextSource: res.source,
            convertedBlocks: res.convertedBlocks,
            convertedArtifacts: res.convertedArtifacts,
            remainingBlocks: res.remainingBlocks,
            changed: res.changed,
            hasElidedProse: res.hasElidedProse,
            paraphraseLinks: res.paraphraseLinks,
            evidenceCandidates: res.evidenceCandidates,
            focusedDraft: res.focusedDraft,
            artifacts: res.artifacts,
            excludedArtifactIndices: [],
            targetLine: activeLine,
            draftLines: draftLines,
            draftIndex: initialIndex,
            stepAfterApply: stepAfterApply,
            draftText: res.focusedDraft?.text ?? "",
            anchorRef: nil,
            evidenceRefs: [],
            scopedTarget: scopedTarget,
            effectiveDate: res.effectiveDate ?? res.focusedDraft?.date ?? LeafMutations.todayISO(),
            dateOverride: nil
        )
    }

    private func buildNextDraftPending(
        preservingID id: UUID,
        targetSource: String,
        preferredIdx: Int,
        allowSameIfUnmatched: Bool,
        stepAfterApply: Bool
    ) -> PendingConvertState? {
        let nextLines = InterleafFFI.parseDocument(targetSource).drafts.map(\.line)
        guard !nextLines.isEmpty else { return nil }
        guard stepAfterApply || allowSameIfUnmatched else { return nil }
        guard preferredIdx >= 0 && preferredIdx < nextLines.count else { return nil }
        let nextLine = nextLines[preferredIdx]
        let nextRes = InterleafFFI.convertDraftBlocks(
            source: targetSource,
            activeTranslation: translation.rawValue,
            today: LeafMutations.todayISO(),
            hint: "",
            targetLine: nextLine
        )
        if !stepAfterApply && allowSameIfUnmatched && !nextRes.artifacts.isEmpty {
            return nil
        }
        return PendingConvertState(
            id: id,
            mode: .inline,
            filename: nil,
            rawSource: targetSource,
            hint: "",
            keepProse: false,
            preview: nextRes.preview,
            nextSource: nextRes.source,
            convertedBlocks: nextRes.convertedBlocks,
            convertedArtifacts: nextRes.convertedArtifacts,
            remainingBlocks: nextRes.remainingBlocks,
            changed: nextRes.changed,
            hasElidedProse: nextRes.hasElidedProse,
            paraphraseLinks: nextRes.paraphraseLinks,
            evidenceCandidates: nextRes.evidenceCandidates,
            focusedDraft: nextRes.focusedDraft,
            artifacts: nextRes.artifacts,
            excludedArtifactIndices: [],
            targetLine: nextLine,
            draftLines: nextLines,
            draftIndex: preferredIdx,
            stepAfterApply: stepAfterApply && nextLines.count > 1,
            draftText: nextRes.focusedDraft?.text ?? "",
            anchorRef: nil,
            evidenceRefs: [],
            scopedTarget: nil,
            effectiveDate: nextRes.effectiveDate ?? nextRes.focusedDraft?.date ?? LeafMutations.todayISO(),
            dateOverride: nil
        )
    }

    func stepPendingConvertDraft(delta: Int) {
        guard var pending = pendingConvert, pending.draftLines.count > 1 else { return }
        InterleafHaptics.select()
        let count = pending.draftLines.count
        let nextIdx = ((pending.draftIndex + delta) % count + count) % count
        let nextLine = pending.draftLines[nextIdx]
        pending.draftIndex = nextIdx
        pending.targetLine = nextLine
        pending.excludedArtifactIndices = []
        pending.dateOverride = nil
        pendingConvert = pending
        recomputePendingConvert(
            hint: "",
            keepProse: false,
            draftText: "",
            anchorRef: nil,
            evidenceRefs: [],
            syncDraftTextFromFocused: true
        )
    }

    func togglePendingConvertArtifact(_ index: Int) {
        guard var pending = pendingConvert, pending.anchorRef == nil, pending.artifacts.count > 1 else { return }
        InterleafHaptics.select()
        var nextExcluded = pending.excludedArtifactIndices
        if let pos = nextExcluded.firstIndex(of: index) {
            nextExcluded.remove(at: pos)
        } else {
            nextExcluded.append(index)
            nextExcluded.sort()
        }
        let selectedIndices = pending.artifacts.map(\.index).filter { !nextExcluded.contains($0) }
        if selectedIndices.isEmpty {
            pending.excludedArtifactIndices = nextExcluded
            pending.preview = ""
            pending.changed = false
            pending.convertedArtifacts = 0
            pendingConvert = pending
            return
        }
        corpus.loadFullCorpusIfNeeded()
        corpus.ensureLocalSearchPackLoaded()
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        let inputSource = pending.mode == .inline ? pending.rawSource : wrapRawDraftDoc(pending.rawSource)
        let selRes = InterleafFFI.convertDraftBlocks(
            source: inputSource,
            activeTranslation: translation.rawValue,
            today: pending.noteDateISO ?? LeafMutations.todayISO(),
            hint: pending.hint,
            keepProse: pending.keepProse,
            headerSource: pending.mode == .inline ? pending.scopedTarget?.headerSource : nil,
            targetLine: pending.targetLine,
            selectedArtifacts: selectedIndices,
            dateOverride: pending.dateOverride
        )
        pending.excludedArtifactIndices = nextExcluded
        pending.preview = selRes.preview
        pending.nextSource = selRes.source
        pending.convertedBlocks = selRes.convertedBlocks
        pending.convertedArtifacts = selRes.convertedArtifacts
        pending.remainingBlocks = selRes.remainingBlocks
        pending.changed = selRes.changed
        pending.hasElidedProse = selRes.hasElidedProse
        pending.paraphraseLinks = selRes.paraphraseLinks
        pendingConvert = pending
    }

    func skipPendingConvertDraft() {
        guard let pending = pendingConvert else { return }
        InterleafHaptics.select()
        if pending.draftLines.count > 1 {
            stepPendingConvertDraft(delta: 1)
            return
        }
        pendingConvert = nil
    }

    func updatePendingConvertHint(_ hint: String) {
        guard let pending = pendingConvert else { return }
        recomputePendingConvert(
            hint: hint,
            keepProse: pending.keepProse,
            draftText: pending.draftText,
            anchorRef: pending.anchorRef,
            evidenceRefs: pending.evidenceRefs
        )
    }

    func updatePendingConvertDate(_ dateISO: String?) {
        guard var pending = pendingConvert else { return }
        let cleaned = dateISO?.trimmingCharacters(in: .whitespacesAndNewlines)
        let valid = cleaned.flatMap { s in
            s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil ? s : nil
        }
        pending.dateOverride = valid
        pendingConvert = pending
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: pending.keepProse,
            draftText: pending.draftText,
            anchorRef: pending.anchorRef,
            evidenceRefs: pending.evidenceRefs
        )
    }

    func updatePendingConvertDraftText(_ text: String) {
        guard let pending = pendingConvert else { return }
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: pending.keepProse,
            draftText: text,
            anchorRef: pending.anchorRef,
            evidenceRefs: pending.evidenceRefs
        )
    }

    func selectPendingConvertAnchor(_ ref: String) {
        guard let pending = pendingConvert else { return }
        InterleafHaptics.select()
        let nextAnchor = pending.anchorRef == ref ? nil : ref
        let nextEvidence = pending.evidenceRefs.filter { $0.ref != ref }
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: pending.keepProse,
            draftText: pending.draftText,
            anchorRef: nextAnchor,
            evidenceRefs: nextEvidence
        )
    }

    func openBrainstorm(initialText: String = "") {
        if openPanel == .omnibox {
            pendingSheetAction = .openBrainstorm(initialText: initialText)
            filterPickerOpen = false
            openPanel = .none
            return
        }
        beginBrainstorm(initialText: initialText)
    }

    private func beginBrainstorm(initialText: String) {
        let seed = initialText.trimmingCharacters(in: .whitespacesAndNewlines)
        corpus.loadFullCorpusIfNeeded()
        corpus.ensureLocalSearchPackLoaded()
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        let res: CoreConvertDraftResult
        if !seed.isEmpty {
            res = InterleafFFI.convertDraftBlocks(
                source: wrapRawDraftDoc(seed),
                activeTranslation: translation.rawValue,
                today: LeafMutations.todayISO(),
                hint: "",
                keepProse: false,
                draftText: seed,
                humanAnchored: false
            )
        } else {
            res = CoreConvertDraftResult(
                source: "",
                preview: "",
                convertedBlocks: 0,
                convertedArtifacts: 0,
                remainingBlocks: 0,
                changed: false,
                hasElidedProse: false
            )
        }
        InterleafHaptics.tap()
        pendingConvert = PendingConvertState(
            mode: .brainstorm,
            filename: nil,
            rawSource: seed,
            hint: "",
            keepProse: false,
            preview: res.preview,
            nextSource: res.source,
            convertedBlocks: res.convertedBlocks,
            convertedArtifacts: res.convertedArtifacts,
            remainingBlocks: res.remainingBlocks,
            changed: res.changed,
            hasElidedProse: res.hasElidedProse,
            paraphraseLinks: res.paraphraseLinks,
            evidenceCandidates: res.evidenceCandidates,
            focusedDraft: res.focusedDraft,
            artifacts: res.artifacts,
            excludedArtifactIndices: [],
            targetLine: nil,
            draftLines: [],
            draftIndex: 0,
            stepAfterApply: false,
            draftText: seed,
            anchorRef: nil,
            evidenceRefs: [],
            scopedTarget: nil,
            effectiveDate: res.effectiveDate ?? res.focusedDraft?.date ?? LeafMutations.todayISO(),
            dateOverride: nil
        )
    }

    func togglePendingConvertEvidence(_ ref: String, defaultRel: String = "see") {
        guard let pending = pendingConvert else { return }
        InterleafHaptics.select()
        guard let curAnchor = pending.anchorRef else {
            recomputePendingConvert(
                hint: pending.hint,
                keepProse: pending.keepProse,
                draftText: pending.draftText,
                anchorRef: ref,
                evidenceRefs: pending.evidenceRefs.filter { $0.ref != ref }
            )
            return
        }
        if curAnchor == ref {
            recomputePendingConvert(
                hint: pending.hint,
                keepProse: pending.keepProse,
                draftText: pending.draftText,
                anchorRef: nil,
                evidenceRefs: pending.evidenceRefs
            )
            return
        }
        var nextEvidence = pending.evidenceRefs
        if let idx = nextEvidence.firstIndex(where: { $0.ref == ref }) {
            nextEvidence.remove(at: idx)
        } else {
            nextEvidence.append(CoreConvertEvidenceSelection(ref: ref, rel: defaultRel))
        }
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: pending.keepProse,
            draftText: pending.draftText,
            anchorRef: curAnchor,
            evidenceRefs: nextEvidence
        )
    }

    func cyclePendingConvertEvidenceRel(_ ref: String) {
        guard let pending = pendingConvert else { return }
        InterleafHaptics.select()
        let nextEvidence = pending.evidenceRefs.map { item -> CoreConvertEvidenceSelection in
            guard item.ref == ref else { return item }
            return CoreConvertEvidenceSelection(ref: item.ref, rel: item.rel == "contrasts" ? "see" : "contrasts")
        }
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: pending.keepProse,
            draftText: pending.draftText,
            anchorRef: pending.anchorRef,
            evidenceRefs: nextEvidence
        )
    }

    func togglePendingConvertKeepProse() {
        guard let pending = pendingConvert else { return }
        InterleafHaptics.select()
        recomputePendingConvert(
            hint: pending.hint,
            keepProse: !pending.keepProse,
            draftText: pending.draftText,
            anchorRef: pending.anchorRef,
            evidenceRefs: pending.evidenceRefs
        )
    }

    private func recomputePendingConvert(
        hint: String,
        keepProse: Bool,
        draftText: String,
        anchorRef: String?,
        evidenceRefs: [CoreConvertEvidenceSelection],
        syncDraftTextFromFocused: Bool = false
    ) {
        guard var pending = pendingConvert else { return }
        if pending.mode == .brainstorm {
            pending.rawSource = draftText
            if draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && hint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && anchorRef == nil
            {
                pending.hint = hint
                pending.keepProse = keepProse
                pending.draftText = draftText
                pending.anchorRef = nil
                pending.evidenceRefs = []
                pending.preview = ""
                pending.nextSource = ""
                pending.convertedBlocks = 0
                pending.convertedArtifacts = 0
                pending.remainingBlocks = 0
                pending.changed = false
                pending.hasElidedProse = false
                pending.paraphraseLinks = []
                pending.evidenceCandidates = []
                pending.focusedDraft = nil
                pending.artifacts = []
                pending.excludedArtifactIndices = []
                pendingConvert = pending
                return
            }
        }
        corpus.loadFullCorpusIfNeeded()
        corpus.ensureLocalSearchPackLoaded()
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)

        let inputSource = pending.mode == .inline ? pending.rawSource : wrapRawDraftDoc(pending.rawSource)
        let humanAnchored = anchorRef != nil
        let res = InterleafFFI.convertDraftBlocks(
            source: inputSource,
            activeTranslation: translation.rawValue,
            today: pending.noteDateISO ?? LeafMutations.todayISO(),
            hint: hint,
            keepProse: keepProse,
            headerSource: pending.mode == .inline ? pending.scopedTarget?.headerSource : nil,
            targetLine: pending.targetLine,
            draftText: syncDraftTextFromFocused ? nil : (draftText.isEmpty ? nil : draftText),
            anchorRef: anchorRef,
            evidenceRefs: evidenceRefs,
            humanAnchored: humanAnchored,
            dateOverride: pending.dateOverride
        )
        pending.hint = hint
        pending.keepProse = keepProse
        pending.draftText = syncDraftTextFromFocused ? (res.focusedDraft?.text ?? "") : draftText
        pending.anchorRef = anchorRef
        pending.evidenceRefs = evidenceRefs
        pending.preview = res.preview
        pending.nextSource = res.source
        pending.convertedBlocks = res.convertedBlocks
        pending.convertedArtifacts = res.convertedArtifacts
        pending.remainingBlocks = res.remainingBlocks
        pending.changed = res.changed
        pending.hasElidedProse = res.hasElidedProse
        pending.paraphraseLinks = res.paraphraseLinks
        pending.evidenceCandidates = res.evidenceCandidates
        pending.artifacts = res.artifacts
        pending.excludedArtifactIndices = []
        pending.effectiveDate = res.effectiveDate ?? res.focusedDraft?.date ?? pending.dateOverride ?? pending.noteDateISO ?? LeafMutations.todayISO()
        if let fd = res.focusedDraft {
            pending.focusedDraft = fd
        } else if syncDraftTextFromFocused {
            pending.focusedDraft = nil
        }
        pendingConvert = pending
    }

    @discardableResult
    func applyPendingConvert() -> Bool {
        guard let pending = pendingConvert else { return false }
        let guiWrite = guiWriteTarget
        let writeTarget = rawEditTarget ?? guiWrite.target
        let forceEnablePrimary = rawEditTarget == nil && guiWrite.forceEnablePrimary

        let targetSource: String
        if pending.mode == .inline {
            let candidateSource: String
            if pending.changed, let scoped = pending.scopedTarget {
                if scoped.scopeKind == "query" {
                    InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
                }
                candidateSource = LeafMutations.spliceScopedScript(
                    fullSource: scoped.spliceBase,
                    scopeKind: scoped.scopeKind,
                    scopeRef: scoped.scopeRef,
                    editedText: pending.nextSource,
                    translation: scoped.translation
                )
            } else {
                candidateSource = pending.nextSource
            }
            guard pending.changed, candidateSource != writeTarget.source else {
                pendingConvert = nil
                InterleafHaptics.soft()
                showToast("Could not match passage — add a hint like ::: Rom 8")
                return false
            }
            targetSource = candidateSource
        } else {
            let snippet = pending.preview.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !snippet.isEmpty else {
                pendingConvert = nil
                return false
            }
            let base = writeTarget.source.trimmingCharacters(in: .newlines)
            let hasHeader = base.range(of: #"(?im)^\s*by\s+"#, options: .regularExpression) != nil
            let mergedRaw: String
            if base.isEmpty {
                mergedRaw = "by \(activeHumanActor)\n\n\(snippet)\n"
            } else if hasHeader {
                mergedRaw = "\(base)\n\n\(snippet)\n"
            } else {
                mergedRaw = "by \(activeHumanActor)\n\n\(base)\n\n\(snippet)\n"
            }
            targetSource = InterleafFFI.formatDocument(mergedRaw)
        }

        applyWrite(to: writeTarget, forceEnablePrimary: forceEnablePrimary, nextSource: targetSource)
        if pending.mode == .inline, pending.scopedTarget == nil {
            if !pending.excludedArtifactIndices.isEmpty {
                pendingConvert = buildNextDraftPending(
                    preservingID: pending.id,
                    targetSource: targetSource,
                    preferredIdx: pending.draftIndex + 1,
                    allowSameIfUnmatched: false,
                    stepAfterApply: pending.stepAfterApply
                )
            } else {
                let nextLines = InterleafFFI.parseDocument(targetSource).drafts.map(\.line)
                let prefIdx = min(pending.draftIndex, max(nextLines.count - 1, 0))
                pendingConvert = buildNextDraftPending(
                    preservingID: pending.id,
                    targetSource: targetSource,
                    preferredIdx: prefIdx,
                    allowSameIfUnmatched: pending.remainingBlocks > 0 && pending.convertedArtifacts > 0 && pending.anchorRef == nil,
                    stepAfterApply: pending.stepAfterApply
                )
            }
        } else {
            pendingConvert = nil
        }
        InterleafHaptics.success()
        if let anchor = pending.anchorRef {
            showToast("Anchored in \(BibleCanon.humanRefLabel(anchor))")
        } else if pending.convertedArtifacts > 0 {
            let noun = pending.convertedArtifacts == 1 ? "entry" : "entries"
            if pending.remainingBlocks > 0 {
                showToast("Proposed \(pending.convertedArtifacts) \(noun) (\(pending.remainingBlocks) unmatched kept)")
            } else {
                showToast("Proposed \(pending.convertedArtifacts) \(noun) — verify in Triage")
            }
        } else {
            showToast("Removed empty draft block")
        }
        return true
    }

    @discardableResult
    func stagePendingConvertAsDraft() -> Bool {
        guard let pending = pendingConvert else { return false }
        let guiWrite = guiWriteTarget
        let writeTarget = rawEditTarget ?? guiWrite.target
        let forceEnablePrimary = rawEditTarget == nil && guiWrite.forceEnablePrimary
        let rawBody = pending.mode == .brainstorm ? pending.draftText : pending.rawSource
        let body = rawBody.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else {
            pendingConvert = nil
            return false
        }
        let hasFence = body.split(separator: "\n", omittingEmptySubsequences: false)
            .contains { $0.hasPrefix(":::") }
        let fencedBlock: String
        if hasFence {
            fencedBlock = body
        } else {
            let delim = Self.safeDraftFenceDelim(for: body)
            let hintText = pending.hint.trimmingCharacters(in: .whitespacesAndNewlines)
            let stageDate = pending.dateOverride ?? pending.effectiveDate ?? pending.noteDateISO ?? LeafMutations.todayISO()
            let hasDateBracket = hintText.range(of: #"\[[^\]]*\bdate\s+\d{4}-\d{2}-\d{2}\b[^\]]*\]"#, options: [.regularExpression, .caseInsensitive]) != nil
            var parts = [delim]
            if !hintText.isEmpty { parts.append(hintText) }
            if !stageDate.isEmpty && !hasDateBracket { parts.append("[date \(stageDate)]") }
            let openLine = parts.joined(separator: " ")
            fencedBlock = "\(openLine)\n\(body)\n\(delim)"
        }
        let base = writeTarget.source.trimmingCharacters(in: .newlines)
        let hasHeader = base.range(of: #"(?im)^\s*by\s+"#, options: .regularExpression) != nil
        let nextSource: String
        if base.isEmpty {
            nextSource = "by \(activeHumanActor)\n\n\(fencedBlock)\n"
        } else if hasHeader {
            nextSource = "\(base)\n\n\(fencedBlock)\n"
        } else {
            nextSource = "by \(activeHumanActor)\n\n\(base)\n\n\(fencedBlock)\n"
        }
        applyWrite(to: writeTarget, forceEnablePrimary: forceEnablePrimary, nextSource: nextSource)
        rawScope = .all
        pendingConvert = nil
        InterleafHaptics.success()
        showToast("Staged in ::: draft block")
        return true
    }

    @discardableResult
    func convertDraftBlocks() -> Bool {
        guard let target = rawEditTarget else {
            InterleafHaptics.soft()
            showToast("Focus My notes or a single custom space to convert drafts")
            return false
        }
        InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
        corpus.ensureLocalSearchPackLoaded()
        let res = InterleafFFI.convertDraftBlocks(
            source: target.source,
            activeTranslation: translation.rawValue,
            today: LeafMutations.todayISO()
        )
        guard res.changed, res.source != target.source else {
            InterleafHaptics.soft()
            showToast("Could not match passage — add a hint like ::: Rom 8")
            return false
        }
        applyWrite(to: target, nextSource: res.source)
        InterleafHaptics.success()
        if res.convertedArtifacts > 0 {
            let noun = res.convertedArtifacts == 1 ? "entry" : "entries"
            if res.remainingBlocks > 0 {
                showToast("Proposed \(res.convertedArtifacts) \(noun) (\(res.remainingBlocks) unmatched kept)")
            } else {
                showToast("Proposed \(res.convertedArtifacts) \(noun) — verify in Triage")
            }
        } else {
            showToast("Removed empty draft block")
        }
        return true
    }

    func applyOrder(_ mode: OrderMode) {
        orderMode = mode
        guard let target = rawEditTarget else {
            InterleafHaptics.select()
            return
        }
        let targetDoc = target.isPrimary ? primaryDoc : activeEditableLayerDoc
        let hasErrors = targetDoc.diagnostics.contains(where: { $0.severity == "error" }) || Self.hasEmptyRefBlock(target.source)
        guard !hasErrors else {
            InterleafHaptics.select()
            return
        }
        let ordered = InterleafFFI.orderDocument(target.source, mode: mode)
        if !ordered.isEmpty && ordered != target.source {
            applyWrite(to: target, nextSource: ordered)
            InterleafHaptics.select()
            showToast("Ordered: \(mode.label)")
        } else {
            InterleafHaptics.select()
        }
    }

    func applyDiagnosticFix(_ diag: Diagnostic) {
        if diag.code == "W007" {
            prepareConvertDraftBlocks()
            return
        }
        guard let target = rawEditTarget else { return }
        if diag.code == "E017", diag.message.localizedCaseInsensitiveContains("fenced draft block") {
            let srcLines = target.source.split(separator: "\n", omittingEmptySubsequences: false)
            let openLine = diag.line >= 1 && diag.line <= srcLines.count ? String(srcLines[diag.line - 1]) : ""
            let openColons = max(3, openLine.prefix(while: { $0 == ":" }).count)
            let closing = String(repeating: ":", count: openColons)
            let trimmedEnd = target.source.hasSuffix("\n") ? target.source : "\(target.source)\n"
            applyWrite(to: target, nextSource: "\(trimmedEnd)\(closing)\n")
            InterleafHaptics.success()
            showToast("Closed draft fence")
            return
        }
        let nextSource = LeafMutations.applyDiagnosticFix(source: target.source, diagnostic: diag, defaultActor: activeHumanActor)
        applyWrite(to: target, nextSource: nextSource)
        InterleafHaptics.success()
        showToast("Fixed \(diag.code)")
    }

    var isRouteBibleConnected: Bool {
        accountGrant != nil
    }

    // MARK: - route.bible OAuth & Live Sync

    func signInWithRouteBible() {
        guard !accountAuthInFlight else { return }
        accountAuthInFlight = true
        accountError = nil
        InterleafHaptics.tap()

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let grant = try await self.accountOAuth.signIn()
                self.accountGrant = grant
                self.accountAuthInFlight = false
                self.accountError = nil
                self.isAccountWorkspace = true
                self.presetId = "account"
                self.accountSync.connect(grant: grant, initialBaseSource: nil)
                InterleafHaptics.success()
                self.showToast("Signed in as \(grant.userName)")
            } catch let authErr as RouteBibleAuthError {
                self.accountAuthInFlight = false
                if case .cancelled = authErr {
                    self.accountError = nil
                } else {
                    self.accountError = authErr.localizedDescription
                    InterleafHaptics.warning()
                }
            } catch {
                self.accountAuthInFlight = false
                self.accountError = error.localizedDescription
                InterleafHaptics.warning()
            }
        }
    }

    func openAccountWorkspace() {
        guard let grant = accountGrant else { return }
        InterleafHaptics.select()
        isAccountWorkspace = true
        presetId = "account"
        accountSync.connect(grant: grant, initialBaseSource: nil)
        Task { @MainActor [weak self] in
            await self?.accountSync.fetchSnapshot()
        }
        showToast("Opened \(grant.userName)'s route.bible study")
    }

    func syncNowWithRouteBible() {
        guard accountGrant != nil else { return }
        InterleafHaptics.tap()
        if isAccountWorkspace {
            accountSync.flushPendingEdit()
        }
        Task { @MainActor [weak self] in
            await self?.accountSync.fetchSnapshot()
            self?.showToast("Synced with route.bible")
        }
    }

    func signOutOfRouteBible() {
        InterleafHaptics.warning()
        isAccountWorkspace = false
        accountGrant = nil
        accountSyncStatus = .disconnected
        accountRev = 0
        accountStats = nil
        coldBackupStatus = nil
        coldBackupCommits = []
        coldBackupHistoryLoading = false
        coldBackupHistoryLoaded = false
        coldBackupDiffs = [:]
        coldBackupLoadingDiffShas = []
        emailIngestStatus = nil
        emailIngestLoading = false
        emailIngestBusy = false
        emailIngestError = nil
        apiKeys = []
        apiKeysLoaded = false
        apiKeysLoading = false
        apiKeysBusy = false
        apiKeyCreatedToken = nil
        apiKeysError = nil
        accountError = nil
        Task { @MainActor [weak self] in
            await self?.accountSync.signOut()
        }
        showToast("Signed out of route.bible")
    }

    func flushAccountSync() {
        guard accountGrant != nil, isAccountWorkspace else { return }
        accountSync.flushPendingEdit()
    }

    func refreshAccountConnectionIfNeeded() {
        guard accountGrant != nil else { return }
        isAccountWorkspace = true
        accountSync.ensureConnectedAndFresh()
    }

    func setRawEditorFocused(_ focused: Bool) {
        guard isRawEditorFocused != focused else { return }
        isRawEditorFocused = focused
        if focused {
            rawEditSessionBaseSource = accountSync.lastSyncedBaseSource ?? source
        } else {
            accountSync.flushPendingEdit()
            flushPendingRemoteSyncIfIdle()
            if pendingRemoteSyncSource == nil {
                rawEditSessionBaseSource = nil
            }
        }
    }

    func flushPendingRemoteSyncIfIdle() {
        guard isAccountWorkspace,
              !isRawEditorFocused,
              !accountSync.hasUnsyncedLocalEdits,
              let remoteSource = pendingRemoteSyncSource else {
            return
        }
        let localHasSyntaxErrors = primaryDoc.diagnostics.contains(where: { $0.severity == "error" })
        guard !localHasSyntaxErrors else { return }

        let base = pendingRemoteSyncBase ?? rawEditSessionBaseSource ?? accountSync.lastSyncedBaseSource
        pendingRemoteSyncSource = nil
        pendingRemoteSyncBase = nil
        rawEditSessionBaseSource = nil
        applyIncomingRemoteSource(remoteSource, baseSource: base)
    }

    private func applyIncomingRemoteSource(_ remoteSource: String, baseSource: String?) {
        guard !remoteSource.isEmpty else { return }
        let localHasSyntaxErrors = primaryDoc.diagnostics.contains(where: { $0.severity == "error" })
        if localHasSyntaxErrors {
            pendingRemoteSyncSource = remoteSource
            if pendingRemoteSyncBase == nil { pendingRemoteSyncBase = baseSource ?? rawEditSessionBaseSource }
            return
        }
        if isRawEditorFocused || accountSync.hasUnsyncedLocalEdits {
            pendingRemoteSyncSource = remoteSource
            if pendingRemoteSyncBase == nil { pendingRemoteSyncBase = baseSource ?? rawEditSessionBaseSource }
            return
        }

        let resolvedSource: String
        let needsPushMerged: Bool
        if let baseSource, !baseSource.isEmpty,
           InterleafFFI.hasSemanticLeafChanges(before: baseSource, after: source) {
            let mergeRes = InterleafFFI.mergeLeafForSync(local: source, remote: remoteSource, base: baseSource)
            resolvedSource = mergeRes.merged
            needsPushMerged = InterleafFFI.hasSemanticLeafChanges(before: remoteSource, after: resolvedSource)
        } else {
            resolvedSource = remoteSource
            needsPushMerged = false
        }

        let changed = InterleafFFI.hasSemanticLeafChanges(before: source, after: resolvedSource)
        if !changed {
            if presetId != "account" {
                presetId = "account"
            }
            return
        }

        let nextText: String
        if orderMode != .canonical {
            let ordered = InterleafFFI.orderDocument(resolvedSource, mode: orderMode)
            nextText = ordered.isEmpty ? resolvedSource : ordered
        } else {
            nextText = resolvedSource
        }
        isApplyingRemoteSync = true
        presetId = "account"
        source = nextText
        isApplyingRemoteSync = false

        if needsPushMerged && accountGrant != nil {
            accountSync.sendEdit(nextText, forceUnion: false)
        }
    }

    func handleAccountEvent(_ event: RouteBibleEvent) {
        switch event {
        case .status(let status, _, let userName):
            accountSyncStatus = status
            if let userName, let current = accountGrant, userName != current.userName {
                let updated = RouteBibleGrant(
                    origin: current.origin,
                    accessToken: current.accessToken,
                    refreshToken: current.refreshToken,
                    expiresAt: current.expiresAt,
                    userId: current.userId,
                    userName: userName,
                    scopes: current.scopes
                )
                accountGrant = updated
                RouteBibleKeychain.save(updated)
            }
            if status == .connected {
                accountError = nil
            }

        case .snapshot(let rev, let remoteSource, _, let userName, let stats, let coldBackup):
            accountRev = rev
            accountStats = stats
            applyColdBackupUpdate(coldBackup)
            accountError = nil
            if let current = accountGrant, userName != current.userName {
                let updated = RouteBibleGrant(
                    origin: current.origin,
                    accessToken: current.accessToken,
                    refreshToken: current.refreshToken,
                    expiresAt: current.expiresAt,
                    userId: current.userId,
                    userName: userName,
                    scopes: current.scopes
                )
                accountGrant = updated
                RouteBibleKeychain.save(updated)
            }
            if isAccountWorkspace && !remoteSource.isEmpty {
                applyIncomingRemoteSource(remoteSource, baseSource: accountSync.lastSyncedBaseSource)
            }

        case .syncUpdate(let rev, let remoteSource, _, _, let isSelf, let leafChanged, let stats, let coldBackup):
            accountRev = rev
            if let stats { accountStats = stats }
            applyColdBackupUpdate(coldBackup)
            accountError = nil
            if isAccountWorkspace && !remoteSource.isEmpty {
                // Never overwrite local `.leaf` buffer on self-ack echo or metadata-only updates
                // (e.g., background GitHub cold-backup completion broadcasts with `leafChanged == false`).
                if isSelf || !leafChanged {
                    return
                }
                applyIncomingRemoteSource(remoteSource, baseSource: accountSync.lastSyncedBaseSource)
            }

        case .error(let message):
            accountError = message
            if RouteBibleKeychain.load() == nil {
                accountGrant = nil
                accountSyncStatus = .disconnected
                coldBackupStatus = nil
                coldBackupCommits = []
                coldBackupHistoryLoaded = false
                isAccountWorkspace = false
            }
        }
    }

    private func applyColdBackupUpdate(_ next: RouteBibleColdBackupStatus?) {
        guard let next else { return }
        let prevSha = coldBackupStatus?.lastCommitSha
        coldBackupStatus = next
        if !next.connected {
            coldBackupCommits = []
            coldBackupHistoryLoaded = false
            coldBackupHistoryLoading = false
            coldBackupDiffs = [:]
            coldBackupLoadingDiffShas = []
        } else if openPanel == .controls && controlsTab == .history && (!coldBackupHistoryLoaded || prevSha != next.lastCommitSha) {
            loadColdBackupHistory()
        }
    }

    func loadColdBackupHistory() {
        guard coldBackupStatus?.connected == true, !coldBackupHistoryLoading else { return }
        coldBackupHistoryLoading = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            let fetched = await self.accountSync.fetchColdBackupHistory()
            self.coldBackupHistoryLoading = false
            self.coldBackupHistoryLoaded = true
            if let fetched {
                self.coldBackupCommits = fetched
                for c in fetched {
                    if let d = c.diff {
                        self.coldBackupDiffs[c.sha] = d
                    }
                }
                // Prefetch top 5 uncached diffs silently so expanding is instant
                let missing = fetched.prefix(5).filter { self.coldBackupDiffs[$0.sha] == nil }
                for commit in missing {
                    self.loadColdBackupDiff(for: commit)
                }
            }
        }
    }

    func loadColdBackupDiff(for commit: RouteBibleBackupCommit) {
        guard coldBackupStatus?.connected == true,
              coldBackupDiffs[commit.sha] == nil,
              !coldBackupLoadingDiffShas.contains(commit.sha) else {
            return
        }
        coldBackupLoadingDiffShas.insert(commit.sha)
        Task { @MainActor [weak self] in
            guard let self else { return }
            let fetched = await self.accountSync.fetchColdBackupCommitDiff(
                sha: commit.sha,
                parentSha: commit.parentSha
            )
            self.coldBackupLoadingDiffShas.remove(commit.sha)
            if let fetched {
                self.coldBackupDiffs[commit.sha] = fetched
            }
        }
    }

    func startBlankStudy() {
        if isRouteBibleConnected {
            InterleafHaptics.warning()
            showToast("Sign out of route.bible to start a blank local file")
            return
        }
        let slug = LeafMutations.sanitizeAuthorSlug(authorId)
        presetId = "saved"
        layers = []
        source = StudyPresets.makeBlankSource(authorSlug: slug.isEmpty ? "reader" : slug)
        appendCommit(message: "Started blank study")
        InterleafHaptics.warning()
        showToast("Started fresh .leaf file")
    }

    @discardableResult
    func appendCommit(message: String) -> Bool {
        // Never duplicate multi-megabyte read-only commentaries (e.g. 41 MB Calvin) into personal study commit snapshots
        let compactLayers = layers.filter { $0.source.utf8.count <= Self.maxCommitLayerBytes }
        if let latest = commits.first,
           !InterleafFFI.hasSemanticLeafChanges(before: latest.source, after: source),
           latest.layers == compactLayers {
            return false
        }
        let resolved = InterleafFFI.resolveCommitMessage(
            before: commits.first?.source,
            after: source,
            explicitMessage: message,
            path: Self.primaryFileName,
            includeBody: false
        )
        let commit = StudyCommit(
            id: "c:\(Int(Date().timeIntervalSince1970)):\(UUID().uuidString.prefix(4))",
            message: resolved,
            timestampSec: Int(Date().timeIntervalSince1970),
            source: source,
            layers: compactLayers
        )
        commits.insert(commit, at: 0)
        if commits.count > 40 { commits = Array(commits.prefix(40)) }
        persistCommits()
        return true
    }

    /// Removes legacy cosmetic-only snapshots (such as pure block reorderings or tag-order swaps)
    /// and relabels legacy misleading auto-messages (such as `"Order script: Date added"`) using
    /// the single-source Rust semantic commit describer while preserving real human messages.
    static func pruneNonSubstantiveCommits(_ rawNewestFirst: [StudyCommit]) -> [StudyCommit] {
        guard !rawNewestFirst.isEmpty else { return [] }
        var keptOldestFirst: [StudyCommit] = []
        for commit in rawNewestFirst.reversed() {
            let prev = keptOldestFirst.last
            if let prev,
               !InterleafFFI.hasSemanticLeafChanges(before: prev.source, after: commit.source),
               prev.layers == commit.layers {
                continue
            }
            let resolved = InterleafFFI.resolveCommitMessage(
                before: prev?.source,
                after: commit.source,
                explicitMessage: commit.message,
                path: Self.primaryFileName,
                includeBody: false
            )
            if resolved != commit.message {
                keptOldestFirst.append(
                    StudyCommit(
                        id: commit.id,
                        message: resolved,
                        timestampSec: commit.timestampSec,
                        source: commit.source,
                        layers: commit.layers
                    )
                )
            } else {
                keptOldestFirst.append(commit)
            }
        }
        return keptOldestFirst.reversed()
    }

    // MARK: - Import & Layers

    func prepareImport(
        content: String,
        filename: String,
        preferConvertPreview: Bool = false,
        noteDateISO: String? = nil,
        fromOfflineOCR: Bool = false
    ) {
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            importError = "\"\(filename)\" is empty."
            InterleafHaptics.warning()
            return
        }
        let res = fromOfflineOCR
            ? ImportLeafResult(format: "ocr", source: "", importedMarks: 0, importedNotes: 0, importedXrefs: 0, importedReads: 0, skipped: 0, warnings: [])
            : InterleafFFI.importToLeaf(content: content, filename: filename, by: activeHumanActor)
        if res.source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // Offline v6-Det draft-conversion fallback for OCR transcripts, pasted, or plain-text notes
            let lowerName = filename.lowercased()
            let allowDraftFallback = fromOfflineOCR
                || filename == "pasted-study.txt"
                || lowerName.hasSuffix(" files")
                || lowerName.hasSuffix(".txt")
                || lowerName.hasSuffix(".md")
                || lowerName.hasSuffix(".markdown")
                || res.format == "markdown"
                || res.format == "plain"
                || res.format == "leaf"
            if allowDraftFallback {
                corpus.loadFullCorpusIfNeeded()
                InterleafFFI.ensureCorpusSynced(corpus.verses, corpusRevision: corpus.revision)
                corpus.ensureLocalSearchPackLoaded()
                let wrapped = wrapRawDraftDoc(trimmed)
                let effectiveDate = noteDateISO ?? LeafMutations.todayISO()
                let conv = InterleafFFI.convertDraftBlocks(
                    source: wrapped,
                    activeTranslation: translation.rawValue,
                    today: effectiveDate,
                    hint: ""
                )
                if preferConvertPreview || (fromOfflineOCR && conv.convertedArtifacts == 0) {
                    importError = nil
                    pendingImport = nil
                    openPanel = .none
                    if !preferConvertPreview {
                        viewMode = .raw
                    }
                    let fallbackDelim = Self.safeDraftFenceDelim(for: trimmed)
                    pendingConvert = PendingConvertState(
                        mode: .file,
                        filename: filename,
                        rawSource: trimmed,
                        hint: "",
                        keepProse: false,
                        preview: conv.preview.isEmpty ? "\(fallbackDelim)\n\(trimmed)\n\(fallbackDelim)" : conv.preview,
                        nextSource: conv.source,
                        convertedBlocks: conv.convertedBlocks,
                        convertedArtifacts: conv.convertedArtifacts,
                        remainingBlocks: conv.remainingBlocks,
                        changed: conv.changed,
                        hasElidedProse: conv.hasElidedProse,
                        paraphraseLinks: conv.paraphraseLinks,
                        artifacts: conv.artifacts,
                        excludedArtifactIndices: [],
                        noteDateISO: noteDateISO
                    )
                    InterleafHaptics.tap()
                    return
                }
                if conv.convertedArtifacts > 0 {
                    importError = nil
                    InterleafHaptics.tap()
                    var convWarnings = res.warnings
                    if conv.remainingBlocks > 0 {
                        convWarnings.insert("Some lines could not be grounded to a verse and were kept in a draft fence.", at: 0)
                    }
                    let viaLabel = fromOfflineOCR ? "offline OCR" : "offline convert"
                    let dateSuffix = noteDateISO.map { " · \($0)" } ?? ""
                    pendingImport = PendingImportState(
                        filename: filename,
                        format: fromOfflineOCR ? "ocr" : "convert",
                        leafSource: conv.source,
                        tag: fromOfflineOCR ? "#capture" : "",
                        summary: "\(conv.convertedArtifacts) proposed (via \(viaLabel)\(dateSuffix))",
                        warnings: convWarnings
                    )
                    return
                }
            }
            importError = res.warnings.first ?? "Could not detect Bible study annotations in \"\(filename)\"."
            InterleafHaptics.warning()
            if preferConvertPreview {
                controlsTab = .files
                openPanel = .controls
            }
            return
        }
        importError = nil
        InterleafHaptics.tap()
        let defaultTag = res.format != "leaf" ? "#\(res.format.lowercased())" : ""
        pendingImport = PendingImportState(
            filename: filename,
            format: res.format,
            leafSource: res.source,
            tag: defaultTag,
            summary: res.summary,
            warnings: res.warnings
        )
        if preferConvertPreview {
            controlsTab = .files
            openPanel = .controls
        }
    }

    /// Run 100% offline Apple Vision OCR on one or more photos/scanned pages, then route into draft conversion.
    func importScannedImages(_ imageDatas: [Data], filename: String, preferConvertPreview: Bool) {
        let validPages = imageDatas.filter { !$0.isEmpty }
        guard !validPages.isEmpty else { return }
        importError = nil
        ocrBusyMessage = validPages.count == 1
            ? "Reading image offline…"
            : "Reading \(validPages.count) pages offline…"
        InterleafHaptics.tap()

        Task { @MainActor in
            defer { ocrBusyMessage = nil }
            do {
                let ocr = try await OfflineVisionOCR.recognize(pages: validPages)
                if !preferConvertPreview {
                    controlsTab = .files
                    openPanel = .controls
                }
                prepareImport(
                    content: ocr.text,
                    filename: filename,
                    preferConvertPreview: preferConvertPreview,
                    noteDateISO: ocr.detectedDateISO,
                    fromOfflineOCR: true
                )
            } catch {
                importError = error.localizedDescription
                InterleafHaptics.warning()
                controlsTab = .files
                openPanel = .controls
            }
        }
    }

    func importPickedURLs(_ urls: [URL], preferConvertPreview: Bool) {
        guard !urls.isEmpty else { return }
        var texts: [(name: String, content: String)] = []
        var ocrImages: [(name: String, data: Data)] = []
        var firstError: String? = nil

        for url in urls {
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            guard let rawData = try? Data(contentsOf: url) else {
                if firstError == nil {
                    firstError = "Could not read \"\(url.lastPathComponent)\"."
                }
                continue
            }
            if PngLeafMeta.isPng(rawData) {
                if let embeddedLeaf = PngLeafMeta.extractLeaf(from: rawData) {
                    let baseName = url.deletingPathExtension().lastPathComponent
                    texts.append(("\(baseName).leaf", embeddedLeaf))
                } else {
                    // Plain PNG photo/screenshot without embedded .leaf metadata -> run offline Vision OCR!
                    ocrImages.append((url.lastPathComponent, rawData))
                }
            } else if PngLeafMeta.isPdf(rawData) || url.pathExtension.lowercased() == "pdf" {
                let extracted = PngLeafMeta.extractContainer(from: rawData)
                if extracted.ok, let embeddedLeaf = extracted.leaf {
                    let baseName = extracted.filename ?? "\(url.deletingPathExtension().lastPathComponent).leaf"
                    texts.append((baseName, embeddedLeaf))
                } else if firstError == nil {
                    firstError = "This PDF has no embedded Interleaf .leaf data."
                }
            } else if PngLeafMeta.isEpub(rawData) || url.pathExtension.lowercased() == "epub" {
                let extracted = PngLeafMeta.extractContainer(from: rawData)
                if extracted.ok, let epubLeaf = extracted.leaf {
                    let baseName = extracted.filename ?? "\(url.deletingPathExtension().lastPathComponent).leaf"
                    texts.append((baseName, epubLeaf))
                } else if firstError == nil {
                    firstError = "This EPUB contained no recognizable Scripture citations to anchor in .leaf."
                }
            } else if OfflineVisionOCR.isSupportedImageURL(url) || OfflineVisionOCR.isSupportedImageData(rawData) {
                ocrImages.append((url.lastPathComponent, rawData))
            } else if let content = String(data: rawData, encoding: .utf8),
                      !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                texts.append((url.lastPathComponent, content))
            } else if firstError == nil {
                firstError = "Could not read \"\(url.lastPathComponent)\" as UTF-8 text or an image."
            }
        }

        if texts.isEmpty && !ocrImages.isEmpty {
            let displayName = ocrImages.count == 1 ? ocrImages[0].name : "\(ocrImages.count) photos"
            importScannedImages(ocrImages.map(\.data), filename: displayName, preferConvertPreview: preferConvertPreview)
            return
        }

        guard !texts.isEmpty else {
            importError = firstError ?? "Could not read selected file."
            InterleafHaptics.warning()
            controlsTab = .files
            openPanel = .controls
            return
        }

        if texts.count == 1 {
            if !preferConvertPreview {
                controlsTab = .files
                openPanel = .controls
            }
            prepareImport(content: texts[0].content, filename: texts[0].name, preferConvertPreview: preferConvertPreview)
        } else {
            let combined = texts.map { $0.content.trimmingCharacters(in: .whitespacesAndNewlines) }.joined(separator: "\n\n")
            if !preferConvertPreview {
                controlsTab = .files
                openPanel = .controls
            }
            prepareImport(content: combined, filename: "\(texts.count) files", preferConvertPreview: preferConvertPreview)
        }
    }

    struct SelectableAnnotationItem: Identifiable, Hashable, Sendable {
        let line: Int
        let kind: String
        let refLabel: String
        let summary: String
        let detail: String
        let tags: [String]
        let by: String
        let date: String?

        var id: Int { line }

        var searchText: String {
            "\(refLabel) \(summary) \(detail) \(tags.joined(separator: " ")) \(by)".lowercased()
        }
    }

    func selectableAnnotations(in leafSource: String) -> (title: String?, by: String?, items: [SelectableAnnotationItem]) {
        let doc = InterleafFFI.parseDocument(leafSource)
        var items: [SelectableAnnotationItem] = []
        var seenLines: Set<Int> = []
        var xrefByLine: [Int: (from: String, targets: [String], bidir: Bool, rel: String, by: String, date: String?)] = [:]

        for artifact in doc.artifacts {
            switch artifact {
            case .xref(let x):
                if x.id.hasPrefix("chain:") || x.id.contains(":chain:") { continue }
                if var existing = xrefByLine[x.line] {
                    existing.targets.append(x.to)
                    xrefByLine[x.line] = existing
                } else {
                    xrefByLine[x.line] = (x.from, [x.to], x.bidirectional, x.rel, x.blame.by, x.blame.date)
                }
            case .note(let n):
                guard seenLines.insert(n.line).inserted else { continue }
                let oneLine = n.text.split(whereSeparator: \.isNewline).map(String.init).joined(separator: " ")
                let snippet = oneLine.count > 160 ? String(oneLine.prefix(159)) + "…" : oneLine
                items.append(SelectableAnnotationItem(
                    line: n.line,
                    kind: "note",
                    refLabel: InterleafFFI.humanRefLabel(n.ref),
                    summary: snippet,
                    detail: "",
                    tags: n.tags,
                    by: n.blame.by,
                    date: n.blame.date
                ))
            case .mark(let m):
                guard seenLines.insert(m.line).inserted else { continue }
                let quoteText: String
                if let q = m.quote, !q.isEmpty {
                    quoteText = "“\(q.count > 120 ? String(q.prefix(119)) + "…" : q)”"
                } else if m.style == .none {
                    quoteText = m.tags.isEmpty ? "Passage tag" : m.tags.joined(separator: " ")
                } else {
                    quoteText = "\(m.style.rawValue) highlight"
                }
                let styleLabel = m.style == .none ? "tag" : m.style.rawValue
                let detail = m.tr.map { "\(styleLabel) · \($0)" } ?? styleLabel
                items.append(SelectableAnnotationItem(
                    line: m.line,
                    kind: "mark",
                    refLabel: InterleafFFI.humanRefLabel(m.ref),
                    summary: quoteText,
                    detail: detail,
                    tags: m.tags,
                    by: m.blame.by,
                    date: m.blame.date
                ))
            case .read(let r):
                guard seenLines.insert(r.line).inserted else { continue }
                let summary = r.plan.map { "Read · \($0)" } ?? "Read"
                let detail = r.tr.map { "\(r.date) · \($0)" } ?? r.date
                items.append(SelectableAnnotationItem(
                    line: r.line,
                    kind: "read",
                    refLabel: InterleafFFI.humanRefLabel(r.ref),
                    summary: summary,
                    detail: detail,
                    tags: [],
                    by: r.blame.by,
                    date: r.date
                ))
            }
        }

        for (line, x) in xrefByLine {
            guard seenLines.insert(line).inserted else { continue }
            let arrow = x.bidir ? "↔" : "→"
            let targets = x.targets.map { InterleafFFI.humanRefLabel($0) }.joined(separator: ", ")
            items.append(SelectableAnnotationItem(
                line: line,
                kind: "xref",
                refLabel: InterleafFFI.humanRefLabel(x.from),
                summary: "\(arrow) \(targets)",
                detail: x.rel,
                tags: [],
                by: x.by,
                date: x.date
            ))
        }

        for chain in doc.chains {
            guard seenLines.insert(chain.line).inserted else { continue }
            let trail = chain.refs.map { InterleafFFI.humanRefLabel($0) }.joined(separator: " → ")
            items.append(SelectableAnnotationItem(
                line: chain.line,
                kind: "chain",
                refLabel: chain.name,
                summary: trail,
                detail: "\(chain.refs.count) passages · \(chain.rel)",
                tags: [],
                by: chain.blame.by,
                date: chain.blame.date
            ))
        }

        for rule in doc.rules {
            guard seenLines.insert(rule.line).inserted else { continue }
            let detail = ([rule.style?.rawValue].compactMap { $0 } + rule.applyTags).joined(separator: " ")
            items.append(SelectableAnnotationItem(
                line: rule.line,
                kind: "rule",
                refLabel: rule.name,
                summary: rule.whereExpr,
                detail: detail,
                tags: rule.tags,
                by: rule.blame.by,
                date: rule.blame.date
            ))
        }

        items.sort { $0.line < $1.line }
        return (doc.header.title, doc.header.by, items)
    }

    func commitImportSelected(lines: [Int], targetId: String, extraTags: [String] = []) {
        guard let pending = pendingImport, !lines.isEmpty else { return }
        let sliced = InterleafFFI.sliceSelectedArtifacts(
            source: pending.leafSource,
            lines: lines,
            extraTags: extraTags
        )
        guard !sliced.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let countWord = lines.count == 1 ? "annotation" : "annotations"

        if targetId == Self.primaryLeafID {
            let combined = InterleafFFI.combineDocuments(
                [(Self.primaryFileName, source), (pending.filename, sliced)],
                extraTags: [],
                dedupe: true
            ).source
            if isRouteBibleConnected && isAccountWorkspace {
                isApplyingRemoteSync = true
                presetId = "account"
                source = combined
                isApplyingRemoteSync = false
                accountSync.sendEdit(combined, forceUnion: true)
            } else {
                presetId = "saved"
                source = combined
            }
            pendingImport = nil
            appendCommit(message: "Imported \(lines.count) \(countWord) from \(pending.filename)")
            InterleafHaptics.success()
            showToast("Imported \(lines.count) \(countWord)")
            return
        }

        guard let idx = layers.firstIndex(where: { $0.id == targetId && $0.isEditable }) else { return }
        let targetLayer = layers[idx]
        let combined = InterleafFFI.combineDocuments(
            [(targetLayer.name, targetLayer.source), (pending.filename, sliced)],
            extraTags: [],
            dedupe: true
        ).source
        layers[idx] = targetLayer.withSource(combined).withEnabled(true)
        pendingImport = nil
        appendCommit(message: "Imported \(lines.count) \(countWord) into \(targetLayer.name)")
        InterleafHaptics.success()
        showToast("Imported \(lines.count) \(countWord)")
    }

    func commitImportMerge() {
        guard let pending = pendingImport else { return }
        let tags = parseImportTags(pending.tag)
        let tagged = tags.isEmpty
            ? pending.leafSource
            : InterleafFFI.combineDocuments([(pending.filename, pending.leafSource)], extraTags: tags, dedupe: true).source
        let combined = InterleafFFI.combineDocuments(
            [(Self.primaryFileName, source), (pending.filename, tagged)],
            extraTags: [],
            dedupe: true
        ).source
        if isRouteBibleConnected && isAccountWorkspace {
            isApplyingRemoteSync = true
            presetId = "account"
            source = combined
            isApplyingRemoteSync = false
            accountSync.sendEdit(combined, forceUnion: true)
        } else {
            presetId = "saved"
            source = combined
        }
        pendingImport = nil
        appendCommit(message: "Merged \(pending.filename) (\(pending.format))")
        InterleafHaptics.success()
        showToast("Merged \(pending.filename)")
    }

    func commitImportLayer() {
        guard let pending = pendingImport else { return }
        let tags = parseImportTags(pending.tag)
        let layerSource = tags.isEmpty
            ? pending.leafSource
            : InterleafFFI.combineDocuments([(pending.filename, pending.leafSource)], extraTags: tags, dedupe: true).source
        let name = pending.filename.hasSuffix(".leaf")
            ? pending.filename
            : "\(pending.filename.components(separatedBy: ".").first ?? pending.filename).leaf"
        layers.removeAll { $0.name == name }
        layers.insert(OverlayLayer(id: "layer:\(name)", name: name, source: layerSource, enabled: true), at: 0)
        pendingImport = nil
        appendCommit(message: "Mounted layer \(name)")
        InterleafHaptics.success()
        showToast("Mounted layer \(name)")
    }

    private func jumpToDocumentChapterIfNeeded(_ leafSource: String) {
        let currentBook = currentChapter.split(separator: ".").first.map { String($0).uppercased() } ?? ""
        guard let jumpChap = LeafMutations.firstChapterInSource(source: leafSource, currentBook: currentBook),
              jumpChap != currentChapter else { return }
        currentChapter = jumpChap
        visibleChapters = Self.initialStream(around: jumpChap)
        streamEpoch += 1
        scrollToRef = nil
        selection = nil
        if !corpus.isFullCorpusLoaded && !corpus.isChapterHydrated(jumpChap) {
            corpus.loadFullCorpusIfNeeded()
        }
    }

    /// Opens a canonical `.leaf` file fetched from Interleaf's Open `.leaf` Library.
    /// By default (`overlay: false`), opens as its own clean page view (personal notes off);
    /// pass `overlay: true` to ephemerally join it alongside the active view without mutating `study.leaf`.
    func openLibraryLeaf(filename: String, label: String, source rawSource: String, overlay: Bool = false) {
        let name = filename.hasSuffix(".leaf") ? filename : "\(filename).leaf"
        // Library packs hosted on R2 are already verified canonical & byte-for-byte idempotent.
        let normalized = rawSource.hasSuffix("\n") ? rawSource : "\(rawSource)\n"
        isBatchingLayerUpdate = true
        var nextLayers = layers.filter { $0.name != name }
        if !overlay {
            nextLayers = nextLayers.map { $0.withEnabled(false) }
            primaryEnabled = false
        }
        nextLayers.insert(OverlayLayer(id: "layer:\(name)", name: name, source: normalized, enabled: true), at: 0)
        layers = nextLayers
        if !overlay {
            jumpToDocumentChapterIfNeeded(normalized)
        }
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.success()
        showToast(overlay ? "Overlaid \(name)" : "Viewing \(name)")
    }

    /// Resolves and opens an Open `.leaf` Library pack by deep-link (`/?library=<id>&ref=<REF>`).
    func openLibraryPackById(
        packId: String,
        bookCode: String? = nil,
        ref: String? = nil,
        overlay: Bool = false
    ) async -> String? {
        if let ref, !ref.isEmpty {
            jumpToRef(ref)
        }
        do {
            let catalog = try await LeafLibraryClient.shared.loadCatalog()
            guard let pack = LeafLibraryClient.findPack(id: packId, in: catalog) else {
                return "Library pack '\(packId)' not found."
            }
            let effectiveBook = bookCode ?? (ref.flatMap { InterleafFFI.parseRef($0)?.book })
            guard let selection = pack.resolveSelection(bookCode: effectiveBook) else {
                return "Could not resolve file for \(pack.shortTitle)."
            }
            let source = try await LeafLibraryClient.shared.downloadLeaf(relPath: selection.path)
            openLibraryLeaf(
                filename: selection.filename,
                label: selection.label,
                source: source,
                overlay: overlay
            )
            if let ref, !ref.isEmpty {
                jumpToRef(ref)
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Creates a new editable user `.leaf` space (unlimited, collision-free) and opens it solo.
    @discardableResult
    func createSpace(name rawName: String) -> OverlayLayer {
        let trimmed = rawName
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let filename = SpaceGrouping.uniqueSpaceFilename(
            rawName: trimmed.isEmpty ? "Space" : trimmed,
            existingNames: layers.map(\.name)
        )
        let fallbackTitle: String = {
            if !trimmed.isEmpty {
                if trimmed.lowercased().hasSuffix(".leaf") {
                    return Self.spaceDisplayName(filename)
                }
                return trimmed
            }
            if let range = filename.range(of: #"-(\d+)\.leaf$"#, options: .regularExpression) {
                let digits = filename[range].filter(\.isNumber)
                if !digits.isEmpty { return "Space \(digits)" }
            }
            return "Space 1"
        }()
        let authorSlug: String = {
            let actor = activeHumanActor
            if actor.hasPrefix("human:") {
                return String(actor.dropFirst("human:".count))
            }
            return LeafMutations.sanitizeAuthorSlug(authorId)
        }()
        let leafSource = StudyPresets.makeSpaceSource(title: fallbackTitle, authorSlug: authorSlug)
        let newLayer = OverlayLayer(
            id: "layer:\(filename)",
            name: filename,
            source: leafSource,
            enabled: true,
            editable: true
        )
        isBatchingLayerUpdate = true
        var nextLayers = layers.map { $0.withEnabled(false) }
        nextLayers.insert(newLayer, at: 0)
        primaryEnabled = false
        activeWriteSpaceId = newLayer.id
        layers = nextLayers
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.success()
        showToast("Created \(fallbackTitle)")
        return newLayer
    }

    /// Renames a user-created or local `.leaf` space, updating its `title "..."` header via
    /// the single-source Rust core and deriving a collision-free `.leaf` filename + stable pointers.
    @discardableResult
    func renameSpace(id: String, title rawTitle: String, filename rawFilename: String? = nil) -> OverlayLayer? {
        guard let idx = layers.firstIndex(where: { $0.id == id }) else { return nil }
        let target = layers[idx]
        guard !target.isFollowing else { return nil }

        let cleanTitle = rawTitle
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanFile = (rawFilename ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let otherNames = layers.filter { $0.id != id }.map(\.name)
        let nextFilename = SpaceGrouping.uniqueSpaceFilename(
            rawName: !cleanFile.isEmpty ? cleanFile : (!cleanTitle.isEmpty ? cleanTitle : target.name),
            existingNames: otherNames
        )
        let nextTitle: String = {
            if !cleanTitle.isEmpty && !(cleanTitle.lowercased().hasSuffix(".leaf") && cleanFile.isEmpty) {
                return cleanTitle
            }
            return Self.spaceDisplayName(nextFilename)
        }()
        let nextSource = LeafMutations.updateDocumentTitle(in: target.source, title: nextTitle)
        let nextId = "layer:\(nextFilename)"
        let updated = OverlayLayer(
            id: nextId,
            name: nextFilename,
            source: nextSource,
            enabled: target.enabled,
            editable: target.editable,
            feedUrl: target.feedUrl,
            feedEtag: target.feedEtag,
            feedSyncedAt: target.feedSyncedAt
        )
        isBatchingLayerUpdate = true
        layers[idx] = updated
        if activeWriteSpaceId == id {
            activeWriteSpaceId = nextId
        }
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.success()
        showToast("Renamed to \(nextTitle)")
        return updated
    }

    /// Switches the Reader to view a single `.leaf` solo (`primaryLeafID` for personal `study.leaf`,
    /// or a loaded layer's `id` for a clean space view with personal notes turned off).
    func viewLeafSolo(id: String) {
        isBatchingLayerUpdate = true
        if id == Self.primaryLeafID {
            primaryEnabled = true
            activeWriteSpaceId = Self.primaryLeafID
            layers = layers.map { $0.withEnabled(false) }
            isBatchingLayerUpdate = false
            recomputeWorkspace()
            persistState()
            InterleafHaptics.select()
            return
        }
        guard let target = layers.first(where: { $0.id == id }) else {
            isBatchingLayerUpdate = false
            return
        }
        primaryEnabled = false
        if target.isEditable {
            activeWriteSpaceId = target.id
        }
        var reordered: [OverlayLayer] = [target.withEnabled(true)]
        for layer in layers where layer.id != id {
            reordered.append(layer.withEnabled(false))
        }
        layers = reordered
        if !target.isEditable {
            jumpToDocumentChapterIfNeeded(target.source)
        }
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.select()
    }

    /// Ephemerally toggles personal `study.leaf` notes ON/OFF alongside open `.leaf` files.
    func togglePrimaryOverlay() {
        if primaryEnabled {
            guard layers.contains(where: \.enabled) else { return }
            primaryEnabled = false
        } else {
            primaryEnabled = true
        }
        InterleafHaptics.select()
    }

    // MARK: - Live Spaces (Follow HTTPS `.leaf` URLs + Manage Hosted Live Links)

    func followLiveSpace(rawURL: String) async -> String? {
        let result = await LiveSpaceFeedClient.fetchFeed(rawURL: rawURL, prevEtag: nil)
        switch result {
        case .failure(let message):
            InterleafHaptics.warning()
            return message
        case .notModified:
            return nil
        case .updated(let feedUrl, _, let etag, let nextSource, let title, _, _):
            let identity = LiveSpaceFeedClient.deriveLayerIdentity(title: title, feedUrl: feedUrl)
            let nowSec = Int(Date().timeIntervalSince1970)
            let nextLayer = OverlayLayer(
                id: identity.id,
                name: identity.filename,
                source: nextSource,
                enabled: true,
                editable: nil,
                feedUrl: feedUrl,
                feedEtag: etag,
                feedSyncedAt: nowSec
            )
            isBatchingLayerUpdate = true
            var nextLayers = layers.filter { $0.id != identity.id && $0.feedUrl != feedUrl }
            nextLayers.insert(nextLayer, at: 0)
            layers = nextLayers
            jumpToDocumentChapterIfNeeded(nextSource)
            isBatchingLayerUpdate = false
            recomputeWorkspace()
            persistState()
            InterleafHaptics.success()
            showToast("Following \(title)")
            return nil
        }
    }

    func refreshLiveSpace(id: String) async {
        guard let idx = layers.firstIndex(where: { $0.id == id }),
              let feedUrl = layers[idx].feedUrl, !feedUrl.isEmpty else {
            return
        }
        refreshingLiveLayerId = id
        defer { refreshingLiveLayerId = nil }
        let prevEtag = layers[idx].feedEtag
        let result = await LiveSpaceFeedClient.fetchFeed(rawURL: feedUrl, prevEtag: prevEtag)
        let nowSec = Int(Date().timeIntervalSince1970)
        switch result {
        case .failure(let message):
            InterleafHaptics.warning()
            showToast(message)
        case .notModified(_, let etag):
            if let cur = layers.firstIndex(where: { $0.id == id }) {
                layers[cur] = layers[cur].withSource(layers[cur].source, etag: etag, syncedAt: nowSec)
                persistState()
            }
            InterleafHaptics.soft()
            showToast("Up to date")
        case .updated(_, _, let etag, let nextSource, let title, _, _):
            if let cur = layers.firstIndex(where: { $0.id == id }) {
                layers[cur] = layers[cur].withSource(nextSource, etag: etag, syncedAt: nowSec)
                recomputeWorkspace()
                persistState()
            }
            InterleafHaptics.success()
            showToast("Updated \(title)")
        }
    }

    func refreshFollowedLiveSpacesIfNeeded() {
        let targets = layers.compactMap { l -> (id: String, feedUrl: String, etag: String?)? in
            guard let url = l.feedUrl, !url.isEmpty else { return nil }
            return (l.id, url, l.feedEtag)
        }
        guard !targets.isEmpty else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let nowSec = Int(Date().timeIntervalSince1970)
            var changed = false
            for target in targets {
                let res = await LiveSpaceFeedClient.fetchFeed(rawURL: target.feedUrl, prevEtag: target.etag)
                if case .updated(_, _, let etag, let nextSource, _, _, _) = res,
                   let idx = self.layers.firstIndex(where: { $0.id == target.id }),
                   self.layers[idx].source != nextSource {
                    self.layers[idx] = self.layers[idx].withSource(nextSource, etag: etag, syncedAt: nowSec)
                    changed = true
                }
            }
            if changed {
                self.recomputeWorkspace()
                self.persistState()
            }
        }
    }

    func duplicateLiveSpaceToCustom(id: String) {
        guard let target = layers.first(where: { $0.id == id }) else { return }
        let title = SpaceGrouping.extractSpaceTitle(from: target.source) ?? Self.spaceDisplayName(target.name)
        let filename = SpaceGrouping.uniqueSpaceFilename(rawName: "\(title) copy", existingNames: layers.map(\.name))
        let copyLayer = OverlayLayer(
            id: "layer:\(filename)",
            name: filename,
            source: target.source,
            enabled: true,
            editable: true
        )
        isBatchingLayerUpdate = true
        var nextLayers = layers.map { $0.id == id ? $0.withEnabled(false) : $0 }
        nextLayers.insert(copyLayer, at: 0)
        activeWriteSpaceId = copyLayer.id
        layers = nextLayers
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.success()
        showToast("Duplicated to My Spaces")
    }

    func loadLiveShares() {
        guard isRouteBibleConnected else { return }
        liveSharesLoading = true
        liveShareError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.listLiveShares()
            self.liveSharesLoading = false
            if res.ok {
                self.liveShares = res.shares
            } else {
                self.liveShareError = res.error
            }
        }
    }

    func createLiveShare(scopeKind: String, scopeRef: String, title: String) {
        guard isRouteBibleConnected, !liveShareBusy else { return }
        liveShareBusy = true
        liveShareError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.createLiveShare(scopeKind: scopeKind, scopeRef: scopeRef, title: title)
            self.liveShareBusy = false
            if res.ok, let share = res.share {
                self.liveShares.removeAll { $0.id == share.id }
                self.liveShares.insert(share, at: 0)
                UIPasteboard.general.string = share.shareURLString
                InterleafHaptics.success()
                self.showToast("Live link copied")
            } else {
                InterleafHaptics.warning()
                self.liveShareError = res.error ?? "Could not create Live link."
            }
        }
    }

    func revokeLiveShare(id: String) {
        guard isRouteBibleConnected, !liveShareBusy else { return }
        liveShareBusy = true
        liveShareError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.revokeLiveShare(id: id)
            self.liveShareBusy = false
            if res.ok {
                self.liveShares.removeAll { $0.id == id }
                InterleafHaptics.soft()
                self.showToast("Revoked Live link")
            } else {
                InterleafHaptics.warning()
                self.liveShareError = res.error ?? "Could not revoke Live link."
            }
        }
    }

    func loadEmailIngest(force: Bool = false) {
        guard accountGrant != nil else { return }
        if emailIngestLoading || (!force && emailIngestStatus != nil) { return }
        emailIngestLoading = true
        emailIngestError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.manageEmailIngest(method: "GET")
            self.emailIngestLoading = false
            if res.ok, let status = res.status {
                self.emailIngestStatus = status
            } else {
                self.emailIngestError = res.error
            }
        }
    }

    func enableOrRotateEmailIngest() {
        guard accountGrant != nil, !emailIngestBusy else { return }
        let wasEnabled = emailIngestStatus?.enabled == true
        emailIngestBusy = true
        emailIngestError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.manageEmailIngest(method: "POST")
            self.emailIngestBusy = false
            if res.ok, let status = res.status {
                self.emailIngestStatus = status
                if let addr = status.address, !addr.isEmpty {
                    UIPasteboard.general.string = addr
                    InterleafHaptics.success()
                    self.showToast(wasEnabled ? "Address rotated and copied" : "Email address copied")
                } else {
                    InterleafHaptics.soft()
                }
            } else {
                InterleafHaptics.warning()
                self.emailIngestError = res.error ?? "Email-to-.leaf request failed."
            }
        }
    }

    func disableEmailIngest() {
        guard accountGrant != nil, !emailIngestBusy else { return }
        emailIngestBusy = true
        emailIngestError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.manageEmailIngest(method: "DELETE")
            self.emailIngestBusy = false
            if res.ok, let status = res.status {
                self.emailIngestStatus = status
                InterleafHaptics.soft()
                self.showToast("Disabled Email-to-.leaf")
            } else {
                InterleafHaptics.warning()
                self.emailIngestError = res.error ?? "Could not disable Email-to-.leaf."
            }
        }
    }

    func copyEmailIngestAddress() {
        guard let addr = emailIngestStatus?.address, !addr.isEmpty else { return }
        UIPasteboard.general.string = addr
        InterleafHaptics.success()
        showToast("Email address copied")
    }

    func loadApiKeys(force: Bool = false) {
        guard accountGrant != nil else { return }
        if apiKeysLoading || (!force && apiKeysLoaded) { return }
        apiKeysLoading = true
        apiKeysError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.fetchApiKeys()
            self.apiKeysLoading = false
            if res.ok {
                self.apiKeysLoaded = true
                self.apiKeys = res.keys
            } else {
                self.apiKeysError = res.error
            }
        }
    }

    func createApiKey(name: String, scope: RouteBibleApiKeyScope) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard accountGrant != nil, !apiKeysBusy, !trimmed.isEmpty else { return }
        apiKeysBusy = true
        apiKeysError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.createApiKey(name: trimmed, scope: scope)
            self.apiKeysBusy = false
            if res.ok, let key = res.key, let token = res.token {
                self.apiKeysLoaded = true
                self.apiKeys = [key] + self.apiKeys.filter { $0.id != key.id }
                self.apiKeyCreatedToken = token
                UIPasteboard.general.string = token
                InterleafHaptics.success()
                self.showToast("API key copied")
            } else {
                InterleafHaptics.warning()
                self.apiKeysError = res.error ?? "Could not create API key."
            }
        }
    }

    func updateApiKey(id: String, scope: RouteBibleApiKeyScope? = nil, rotate: Bool = false) {
        guard accountGrant != nil, !apiKeysBusy else { return }
        apiKeysBusy = true
        apiKeysError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.updateApiKey(id: id, scope: scope, rotate: rotate)
            self.apiKeysBusy = false
            if res.ok, let updated = res.key {
                self.apiKeys = self.apiKeys.map { $0.id == updated.id ? updated : $0 }
                if let token = res.token, !token.isEmpty {
                    self.apiKeyCreatedToken = token
                    UIPasteboard.general.string = token
                    InterleafHaptics.success()
                    self.showToast("Rotated API key copied")
                } else {
                    InterleafHaptics.soft()
                    self.showToast("Integration updated")
                }
            } else {
                InterleafHaptics.warning()
                self.apiKeysError = res.error ?? "Could not update integration."
            }
        }
    }

    func revokeApiKey(id: String) {
        guard accountGrant != nil, !apiKeysBusy else { return }
        apiKeysBusy = true
        apiKeysError = nil
        Task { @MainActor [weak self] in
            guard let self else { return }
            let res = await self.accountSync.revokeApiKey(id: id)
            self.apiKeysBusy = false
            if res.ok {
                self.apiKeys.removeAll { $0.id == id }
                InterleafHaptics.soft()
                self.showToast("API key revoked")
            } else {
                InterleafHaptics.warning()
                self.apiKeysError = res.error ?? "Could not revoke API key."
            }
        }
    }

    func copyCreatedApiKey() {
        guard let token = apiKeyCreatedToken, !token.isEmpty else { return }
        UIPasteboard.general.string = token
        InterleafHaptics.success()
        showToast("API key copied")
    }

    func dismissCreatedApiKey() {
        apiKeyCreatedToken = nil
    }

    func commitImportReplace() {
        if isRouteBibleConnected {
            InterleafHaptics.warning()
            showToast("Use Merge while synced with route.bible")
            return
        }
        guard let pending = pendingImport else { return }
        let tags = parseImportTags(pending.tag)
        let nextSource = tags.isEmpty
            ? pending.leafSource
            : InterleafFFI.combineDocuments([(pending.filename, pending.leafSource)], extraTags: tags, dedupe: true).source
        presetId = "saved"
        source = nextSource
        pendingImport = nil
        appendCommit(message: "Replaced with \(pending.filename)")
        InterleafHaptics.success()
        showToast("Replaced study file")
    }

    func toggleLayer(_ id: String) {
        guard let idx = layers.firstIndex(where: { $0.id == id }) else { return }
        let turningOn = !layers[idx].enabled
        let isEditable = layers[idx].isEditable
        isBatchingLayerUpdate = true
        layers[idx].enabled.toggle()
        if !primaryEnabled && !layers.contains(where: \.enabled) {
            primaryEnabled = true
        }
        if turningOn && isEditable && !primaryEnabled {
            activeWriteSpaceId = id
        }
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.select()
    }

    struct SpaceDeletionSummary: Equatable, Sendable {
        let layerId: String
        let title: String
        let filename: String
        let total: Int
        let marks: Int
        let notes: Int
        let xrefs: Int
        let reads: Int
        let chains: Int
        let rules: Int

        var breakdown: String {
            guard total > 0 else { return "0 annotations" }
            var parts: [String] = []
            if marks > 0 { parts.append("\(marks) \(marks == 1 ? "mark" : "marks")") }
            if notes > 0 { parts.append("\(notes) \(notes == 1 ? "note" : "notes")") }
            if xrefs > 0 { parts.append("\(xrefs) \(xrefs == 1 ? "cross-ref" : "cross-refs")") }
            if reads > 0 { parts.append("\(reads) \(reads == 1 ? "read" : "reads")") }
            if chains > 0 { parts.append("\(chains) \(chains == 1 ? "chain" : "chains")") }
            if rules > 0 { parts.append("\(rules) \(rules == 1 ? "rule" : "rules")") }
            let noun = total == 1 ? "annotation" : "annotations"
            return "\(total) \(noun) (\(parts.joined(separator: ", ")))"
        }

        var message: String {
            if total == 0 {
                return "This space has 0 annotations and cannot be undone."
            }
            return "\(breakdown) will be permanently deleted."
        }
    }

    /// Parses a `.leaf` space via the single-source Rust core to report exact artifact counts
    /// before permanently deleting a manually created space.
    func spaceDeletionSummary(for id: String, title: String? = nil) -> SpaceDeletionSummary? {
        guard let layer = layers.first(where: { $0.id == id }) else { return nil }
        let doc = InterleafFFI.parseDocument(layer.source)
        var marks = 0
        var notes = 0
        var xrefs = 0
        var reads = 0
        for artifact in doc.artifacts {
            switch artifact {
            case .mark: marks += 1
            case .note: notes += 1
            case .xref: xrefs += 1
            case .read: reads += 1
            }
        }
        let chains = doc.chains.count
        let rules = doc.rules.count
        let total = doc.artifacts.count + chains + rules
        let resolvedTitle = title
            ?? SpaceGrouping.extractSpaceTitle(from: layer.source)
            ?? Self.spaceDisplayName(layer.name)
        return SpaceDeletionSummary(
            layerId: layer.id,
            title: resolvedTitle,
            filename: layer.name,
            total: total,
            marks: marks,
            notes: notes,
            xrefs: xrefs,
            reads: reads,
            chains: chains,
            rules: rules
        )
    }

    func removeLayer(_ id: String) {
        isBatchingLayerUpdate = true
        layers.removeAll { $0.id == id }
        if activeWriteSpaceId == id {
            activeWriteSpaceId = nil
        }
        if !primaryEnabled && !layers.contains(where: \.enabled) {
            primaryEnabled = true
        }
        isBatchingLayerUpdate = false
        recomputeWorkspace()
        persistState()
        InterleafHaptics.warning()
    }

    static let primaryLeafID = "__primary__"

    enum LeafMergeTagMode: String, CaseIterable, Equatable, Sendable {
        case none
        case sourceTag
        case custom
    }

    struct LeafMergeConfig: Equatable, Sendable {
        var sourceId: String
        var targetId: String
        var tagMode: LeafMergeTagMode = .none
        var customTag: String = ""
        var dedupe: Bool = true
        var order: OrderMode = .canonical
        var removeSource: Bool = false
        var writeAsNewFile: Bool = false
        var newFileName: String = "merged-study.leaf"
        var selectedLines: [Int]? = nil
    }

    struct LeafMergePreview: Equatable, Sendable {
        let sourceName: String
        let targetName: String
        let outputName: String
        let appliedTags: [String]
        let combinedSource: String
        let added: Int
        let skippedDuplicates: Int
    }

    struct LeafFileDescriptor: Identifiable, Equatable, Sendable {
        let id: String
        let name: String
        let source: String
        let isPrimary: Bool
    }

    var allLeafFiles: [LeafFileDescriptor] {
        [LeafFileDescriptor(id: Self.primaryLeafID, name: Self.primaryFileName, source: source, isPrimary: true)]
            + layers.map { LeafFileDescriptor(id: $0.id, name: $0.name, source: $0.source, isPrimary: false) }
    }

    func defaultMergeConfig(sourceId: String? = nil, targetId: String? = nil) -> LeafMergeConfig {
        let fallbackSource = layers.last?.id ?? Self.primaryLeafID
        let src = sourceId ?? fallbackSource
        var dst = targetId ?? (src == Self.primaryLeafID ? fallbackSource : Self.primaryLeafID)
        if dst == src {
            dst = layers.first(where: { $0.id != src })?.id ?? Self.primaryLeafID
        }
        return LeafMergeConfig(sourceId: src, targetId: dst)
    }

    func sourceTagForFilename(_ filename: String) -> String {
        let stem = filename.replacingOccurrences(of: ".leaf", with: "")
        return parseImportTags(stem).first ?? "#import"
    }

    func previewLeafMerge(_ config: LeafMergeConfig) -> LeafMergePreview? {
        let files = allLeafFiles
        guard let src = files.first(where: { $0.id == config.sourceId }),
              let dst = files.first(where: { $0.id == config.targetId }),
              src.id != dst.id
        else { return nil }

        let appliedTags: [String]
        switch config.tagMode {
        case .none:
            appliedTags = []
        case .sourceTag:
            appliedTags = [sourceTagForFilename(src.name)]
        case .custom:
            appliedTags = parseImportTags(config.customTag)
        }

        let preparedSource: String
        if let picked = config.selectedLines {
            guard !picked.isEmpty else { return nil }
            let sliced = InterleafFFI.sliceSelectedArtifacts(
                source: src.source,
                lines: picked,
                extraTags: appliedTags
            )
            guard !sliced.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            preparedSource = sliced
        } else if appliedTags.isEmpty {
            preparedSource = src.source
        } else {
            preparedSource = InterleafFFI.combineDocuments(
                [(src.name, src.source)],
                extraTags: appliedTags,
                dedupe: config.dedupe,
                order: config.order.rawValue
            ).source
        }

        let res = InterleafFFI.combineDocuments(
            [(dst.name, dst.source), (src.name, preparedSource)],
            extraTags: [],
            dedupe: config.dedupe,
            order: config.order.rawValue
        )

        let rawNew = config.newFileName.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanNew: String = {
            let base = rawNew.isEmpty ? "merged-study.leaf" : rawNew
            return base.hasSuffix(".leaf") ? base : "\(base).leaf"
        }()

        return LeafMergePreview(
            sourceName: src.name,
            targetName: dst.name,
            outputName: config.writeAsNewFile ? cleanNew : dst.name,
            appliedTags: appliedTags,
            combinedSource: res.source,
            added: res.added,
            skippedDuplicates: res.skippedDuplicates
        )
    }

    func executeLeafMerge(_ config: LeafMergeConfig) {
        guard let preview = previewLeafMerge(config) else { return }

        if config.writeAsNewFile {
            let newName = preview.outputName
            layers.removeAll { $0.name == newName }
            layers.append(OverlayLayer(id: "layer:\(newName)", name: newName, source: preview.combinedSource, enabled: true, editable: true))
        } else if config.targetId == Self.primaryLeafID {
            if isRouteBibleConnected && isAccountWorkspace {
                isApplyingRemoteSync = true
                presetId = "account"
                source = preview.combinedSource
                isApplyingRemoteSync = false
                accountSync.sendEdit(preview.combinedSource, forceUnion: true)
            } else {
                presetId = "saved"
                source = preview.combinedSource
            }
        } else if let idx = layers.firstIndex(where: { $0.id == config.targetId }) {
            layers[idx] = layers[idx].withSource(preview.combinedSource).withEnabled(true)
        }

        if config.removeSource && config.sourceId != Self.primaryLeafID {
            layers.removeAll { $0.id == config.sourceId }
        }

        let tagNote = preview.appliedTags.isEmpty ? "no added tags" : preview.appliedTags.joined(separator: " ")
        appendCommit(message: "Merged \(preview.sourceName) into \(preview.outputName) (\(tagNote))")
        InterleafHaptics.success()
        showToast("Merged into \(preview.outputName)")
    }

    func foldLayerIntoPrimary(_ id: String) {
        executeLeafMerge(
            LeafMergeConfig(
                sourceId: id,
                targetId: Self.primaryLeafID,
                tagMode: .none,
                dedupe: true,
                order: .canonical,
                removeSource: true
            )
        )
    }

    func pushOmniHistory(_ query: String) {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !q.hasPrefix(">") else { return }
        omniHistory.removeAll { $0 == q }
        omniHistory.insert(q, at: 0)
        if omniHistory.count > 8 { omniHistory = Array(omniHistory.prefix(8)) }
        persistPrefsDebounced()
    }

    func clearOmniHistory() {
        omniHistory = []
        persistState()
    }

    nonisolated static func resolveSaveableQuery(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.hasPrefix("#"), trimmed.count > 1, !trimmed.contains(where: \.isWhitespace) {
            return "artifacts where tag = \(trimmed)"
        }
        let upper = trimmed.uppercased()
        if (upper.hasPrefix("G") || upper.hasPrefix("H")),
           upper.count >= 2, upper.count <= 6,
           upper.dropFirst().allSatisfy(\.isNumber) {
            return "verses where strongs = \(upper)"
        }
        let targets = ["verses", "chapters", "marks", "xrefs", "notes", "reads", "artifacts", "chains", "drafts"]
        if let first = trimmed.split(maxSplits: 1, whereSeparator: \.isWhitespace).first,
           targets.contains(String(first).lowercased()) {
            return trimmed
        }
        return InterleafFFI.liftQuery(trimmed)
    }

    static func suggestSavedViewName(for query: String) -> String {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return "Saved view" }
        let low = q.lowercased()
        if low.contains("by = ai:*") && low.contains("verified = none") {
            return "Unverified AI"
        }
        if let range = q.range(of: #"^(?:(?:artifacts|notes|marks|xrefs|drafts)\s+where\s+)?(?:tag\s*=\s*)?(#[A-Za-z0-9_-]+)$"#, options: [.regularExpression, .caseInsensitive]) {
            let matched = String(q[range])
            if let hashIdx = matched.lastIndex(of: "#") {
                return String(matched[hashIdx...])
            }
        }
        if let range = q.range(of: #"[GH]\d{1,5}"#, options: [.regularExpression, .caseInsensitive]),
           low.contains("strongs") || q.count <= 6 {
            return String(q[range]).uppercased()
        }
        let parts = q.components(separatedBy: " where ")
        if parts.count == 2 {
            let tgt = parts[0].trimmingCharacters(in: .whitespaces)
            let body = parts[1]
                .replacingOccurrences(of: "tag = ", with: "", options: .caseInsensitive)
                .trimmingCharacters(in: .whitespaces)
            let capped = tgt.prefix(1).uppercased() + tgt.dropFirst().lowercased()
            let label = "\(capped): \(body)"
            return label.count <= 28 ? label : "\(label.prefix(27))…"
        }
        return q.count <= 28 ? q : "\(q.prefix(27))…"
    }

    @discardableResult
    func saveQueryView(name: String, query: String) -> SavedQueryView? {
        let cleanQuery = Self.resolveSaveableQuery(query) ?? query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanQuery.isEmpty else { return nil }
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedName = cleanName.isEmpty ? Self.suggestSavedViewName(for: cleanQuery) : cleanName
        if let idx = savedViews.firstIndex(where: { $0.query.lowercased() == cleanQuery.lowercased() }) {
            savedViews[idx].name = resolvedName
            savedViews[idx].query = cleanQuery
            persistPrefsNow()
            InterleafHaptics.success()
            showToast("Saved view: \(resolvedName)")
            return savedViews[idx]
        }
        let item = SavedQueryView(id: "view:\(UUID().uuidString.prefix(8))", name: resolvedName, query: cleanQuery)
        savedViews.insert(item, at: 0)
        persistPrefsNow()
        InterleafHaptics.success()
        showToast("Saved view: \(resolvedName)")
        return item
    }

    func deleteSavedQueryView(id: String) {
        savedViews.removeAll(where: { $0.id == id })
        if rawScope == .view && activeViewId == id {
            activeViewId = nil
            rawScope = .all
        }
        persistPrefsNow()
        InterleafHaptics.soft()
    }

    func openSavedViewInRaw(id: String) {
        guard savedViews.contains(where: { $0.id == id }) else { return }
        activeViewId = id
        rawScope = .view
        openPanel = .none
        filterPickerOpen = false
        viewMode = .raw
        InterleafHaptics.medium()
    }

    func showToast(_ message: String) {
        toastDismissTask?.cancel()
        toastMessage = message
        toastDismissTask = Task {
            try? await Task.sleep(for: .seconds(2.2))
            if !Task.isCancelled {
                toastMessage = nil
            }
        }
    }

    private func parseImportTags(_ raw: String) -> [String] {
        raw.split(whereSeparator: { $0.isWhitespace || $0 == "," }).compactMap { tok in
            let cleaned = tok.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
                .lowercased()
                .replacingOccurrences(of: #"[^a-z0-9_-]+"#, with: "-", options: .regularExpression)
                .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            return cleaned.isEmpty ? nil : "#\(cleaned)"
        }
    }

    // MARK: - Local Persistence

    private var documentsDir: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    }

    private struct SavedPrefs: Codable {
        var presetId: String
        var currentChapter: String
        var translation: BibleTranslation
        var v11n: VersificationMode
        var layout: ReaderLayout
        var marginNotes: MarginNotesMode
        var fontFamily: ReaderFontFamily
        var theme: ReaderTheme
        var authorId: String
        var omniHistory: [String]
        var savedViews: [SavedQueryView]?
        var starredLibraryPacks: [String]?
        var isAccountWorkspace: Bool?
        var orderMode: OrderMode?
        var rawCanonicalCursor: Int?
        var primaryEnabled: Bool?
        var splitEnabled: Bool?
        var splitRawSide: SplitRawSide?
        var splitRatio: Double?
        var splitSyncedToReader: Bool?
        var splitRawChapter: String?
    }

    func flushPendingPersistence() {
        if rawPersistTask != nil {
            rawPersistTask?.cancel()
            rawPersistTask = nil
            persistState()
        }
        if prefsPersistTask != nil {
            prefsPersistTask?.cancel()
            prefsPersistTask = nil
            persistPrefsNow()
        }
        Self.statePersistQueue.sync {}
    }

    private func persistStateDebouncedForRaw() {
        rawPersistTask?.cancel()
        rawPersistTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self else { return }
            self.rawPersistTask = nil
            self.persistState()
        }
    }

    private func persistState() {
        rawPersistTask?.cancel()
        rawPersistTask = nil
        let leafURL = documentsDir.appendingPathComponent(Self.primaryFileName)
        let sourceSnapshot = source
        let genBox = persistGen
        let gen = genBox.nextSource()
        Self.statePersistQueue.async {
            guard genBox.isLatestSource(gen) else { return }
            try? sourceSnapshot.write(to: leafURL, atomically: true, encoding: .utf8)
        }

        if lastPersistedLayers != layers {
            lastPersistedLayers = layers
            let snapshot = layers
            let layersURL = documentsDir.appendingPathComponent(Self.layersFileName)
            Self.statePersistQueue.async {
                if let data = try? JSONEncoder().encode(snapshot) {
                    try? data.write(to: layersURL, options: .atomic)
                }
            }
        }

        persistPrefsNow()
    }

    private func persistPrefsDebounced() {
        prefsPersistTask?.cancel()
        prefsPersistTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            self?.persistPrefsNow()
        }
    }

    private func persistPrefsNow() {
        let prefs = SavedPrefs(
            presetId: presetId,
            currentChapter: currentChapter,
            translation: translation,
            v11n: v11n,
            layout: layout,
            marginNotes: marginNotes,
            fontFamily: fontFamily,
            theme: theme,
            authorId: authorId,
            omniHistory: omniHistory,
            savedViews: savedViews,
            starredLibraryPacks: starredLibraryPacks,
            isAccountWorkspace: isAccountWorkspace,
            orderMode: orderMode,
            rawCanonicalCursor: rawCanonicalCursor,
            primaryEnabled: primaryEnabled,
            splitEnabled: viewMode == .split,
            splitRawSide: splitRawSide,
            splitRatio: splitRatio,
            splitSyncedToReader: splitSyncedToReader,
            splitRawChapter: splitRawChapter
        )
        let key = Self.prefsKey
        let genBox = persistGen
        let gen = genBox.nextPrefs()
        Self.statePersistQueue.async {
            guard genBox.isLatestPrefs(gen) else { return }
            if let data = try? JSONEncoder().encode(prefs) {
                UserDefaults.standard.set(data, forKey: key)
            }
        }
    }

    private func persistCommits() {
        let url = documentsDir.appendingPathComponent(Self.commitsFileName)
        let snapshot = commits
        Self.statePersistQueue.async {
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: url, options: .atomic)
            }
        }
    }

    private func loadPersistedState() {
        isHydratingPersistedState = true
        defer { isHydratingPersistedState = false }
        Self.statePersistQueue.sync {}

        let leafURL = documentsDir.appendingPathComponent(Self.primaryFileName)
        if let savedSource = try? String(contentsOf: leafURL, encoding: .utf8), !savedSource.isEmpty {
            self.source = savedSource
        }

        let layersURL = documentsDir.appendingPathComponent(Self.layersFileName)
        if let data = try? Data(contentsOf: layersURL),
           let decoded = try? JSONDecoder().decode([OverlayLayer].self, from: data) {
            self.layers = decoded
            self.lastPersistedLayers = decoded
        }

        let commitsURL = documentsDir.appendingPathComponent(Self.commitsFileName)
        if let data = try? Data(contentsOf: commitsURL),
           let decoded = try? JSONDecoder().decode([StudyCommit].self, from: data) {
            let pruned = Self.pruneNonSubstantiveCommits(decoded)
            self.commits = pruned
            if pruned != decoded {
                persistCommits()
            }
        }

        if let data = UserDefaults.standard.data(forKey: Self.prefsKey),
           let prefs = try? JSONDecoder().decode(SavedPrefs.self, from: data) {
            self.presetId = prefs.presetId
            self.currentChapter = prefs.currentChapter
            self.visibleChapters = Self.initialStream(around: prefs.currentChapter)
            self.translation = prefs.translation
            self.v11n = prefs.v11n
            self.layout = prefs.layout
            self.marginNotes = prefs.marginNotes
            self.fontFamily = prefs.fontFamily
            self.theme = prefs.theme
            self.authorId = prefs.authorId
            self.omniHistory = prefs.omniHistory
            self.savedViews = (prefs.savedViews ?? []).filter { !$0.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            self.starredLibraryPacks = LeafLibraryClient.normalizeStarredPackIds(prefs.starredLibraryPacks ?? [])
            self.isAccountWorkspace = prefs.isAccountWorkspace ?? false
            self.orderMode = prefs.orderMode ?? .recent
            self.rawCanonicalCursor = prefs.rawCanonicalCursor.map { max(0, $0) }
            if let savedPrimaryEnabled = prefs.primaryEnabled {
                self.primaryEnabled = savedPrimaryEnabled || !self.layers.contains(where: \.enabled)
            }
            if let savedSide = prefs.splitRawSide {
                self.splitRawSide = savedSide
            }
            if let savedRatio = prefs.splitRatio {
                self.splitRatio = min(SplitLayoutSpec.maxSplitRatio, max(SplitLayoutSpec.minSplitRatio, savedRatio))
            }
            if let savedSynced = prefs.splitSyncedToReader {
                self.splitSyncedToReader = savedSynced
            }
            if let savedRawChapter = prefs.splitRawChapter, !savedRawChapter.isEmpty {
                self.splitRawChapter = savedRawChapter
            }
            if prefs.splitEnabled == true {
                self.viewMode = .split
            }

            // Migrate any legacy unedited sample study preset to a clean personal `.leaf` study
            if StudyPresets.legacySampleIds.contains(prefs.presetId) {
                let slug = LeafMutations.sanitizeAuthorSlug(prefs.authorId)
                self.presetId = "personal"
                self.source = StudyPresets.makeBlankSource(authorSlug: slug.isEmpty ? "reader" : slug)
                self.currentChapter = "GEN.1"
                self.visibleChapters = Self.initialStream(around: "GEN.1")
            }
        }
    }
}
