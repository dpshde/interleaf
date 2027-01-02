import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Layer 0B — Full-page Raw `.leaf` Workspace (alternates cleanly with Reader via the Liquid Glass FAB),
/// with live deterministic syntax highlighting, chapter vs full-file scope, block ordering, canonical format,
/// whole-editor file drop zone, preview-before-apply Convert sheet, and live diagnostics tray with 1-tap repairs.
struct RawWorkspaceView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Bindable var store: ReaderStore
    @Binding var dockHidden: Bool
    var effectiveDockHidden: Bool? = nil
    var keyboardVisible: Bool = false
    var isSplitMode: Bool = false
    var onRequestImportFile: (() -> Void)? = nil
    var onEditorFocusChanged: ((Bool) -> Void)? = nil
    @State private var isDropTargeted: Bool = false
    @State private var editorIsFocused: Bool = false
    @State private var chapterDraft: String = ""
    @State private var chapterBaseSource: String = ""
    @State private var chapterLineMap: [Int?] = []
    @State private var sliceBlockCount: Int = 0
    @State private var lastSyncedSource: String = ""
    @State private var lastSyncedScopeKey: String = ""
    @State private var cursorUTF16: Int = 0
    @State private var editorBridge = LeafEditorBridge()
    @State private var findOpen: Bool = false
    @State private var findReplaceExpanded: Bool = false
    @State private var findQuery: String = ""
    @State private var findReplace: String = ""
    @State private var findCaseSensitive: Bool = false
    @State private var findWholeWord: Bool = false
    @State private var findUseRegex: Bool = false
    @State private var findActiveIndex: Int = 0
    @State private var findNotice: String? = nil
    @State private var activeFindField: FindField? = nil
    @State private var findQueryFocusToken: Int = 0
    @State private var findReplaceFocusToken: Int = 0
    @State private var findBlurToken: Int = 0
    @State private var guideShowAll: Bool = false
    @State private var needsFormat: Bool = false
    @State private var hasScopedConvertDrafts: Bool = false
    @State private var formatCheckTask: Task<Void, Never>? = nil
    @State private var cachedIntelliSense = LeafIntelliSenseResult(context: "idle", label: "", items: [])
    @State private var cachedCanStampToday: Bool = false
    @State private var cachedCursorRef: String? = nil
    @State private var cachedCursorURL: URL? = nil
    @State private var lastTypedRef: String? = nil
    @State private var jumpFabDirection: RawJumpDirection = .hidden
    @State private var intelliSenseTask: Task<Void, Never>? = nil
    @State private var scopedSpliceTask: Task<Void, Never>? = nil
    @State private var pendingScopedDraft: String? = nil
    @State private var cachedFindResult = ScriptFindResult(matches: [], error: nil)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var rawScopeNS
    @Namespace private var rawOrderNS

    private enum FindField: Hashable {
        case query
        case replace
    }
    @State private var guideActiveIndex: Int = 0
    @State private var jumpedDiagLine: Int? = nil

    private static let isoDayFormatter: DateFormatter = {
        let df = DateFormatter()
        df.calendar = Calendar(identifier: .gregorian)
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "yyyy-MM-dd"
        return df
    }()

    private struct FindParamsKey: Equatable {
        let open: Bool
        let query: String
        let caseSensitive: Bool
        let wholeWord: Bool
        let useRegex: Bool
    }

    private var findParamsKey: FindParamsKey {
        FindParamsKey(
            open: findOpen,
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        )
    }

    var body: some View {
        attachStoreObservers(
            attachEditorObservers(workspaceContent)
        )
    }

    @ViewBuilder
    private var workspaceContent: some View {
        let p = store.palette
        let isReadOnly = !store.isRawEditable
        let diags = isReadOnly ? [] : store.activeRawDocument.diagnostics

        VStack(spacing: 0) {
            // Top Raw Toolbar — flat Paper & Ink hairline controls matching DESIGN.md (no glossy glass on opaque bars)
            let rawChapter = store.effectiveRawChapter
            let chapterLabel = BibleCanon.humanRefLabel(rawChapter)
            let bookCode = String(rawChapter.split(separator: ".").first ?? "")
            let bookLabel = BibleCanon.bookByCode[bookCode]?.name ?? (bookCode.isEmpty ? "Book" : bookCode)
            let activeView = store.rawScope == .view ? store.activeSavedView : nil
            let scopeTrackFill = p.isDark ? Color(hex: 0x0D0D12) : p.hover.opacity(0.85)
            let scopeThumbFill = p.isDark ? Color(hex: 0x262630) : p.cardBg

            HStack(spacing: 6) {
                // 2-way Chapter / All segmented toggle (1 tap, fixed width, zero doubled borders)
                HStack(spacing: 2) {
                    ForEach([RawScope.chapter, RawScope.all], id: \.self) { scope in
                        let isSelected = store.rawScope == scope
                        Button {
                            selectScope(scope)
                        } label: {
                            Text(scope == .chapter ? "Chapter" : "All")
                                .font(InterleafFonts.ui(12.5, weight: .medium))
                                .foregroundStyle(isSelected ? p.ink : p.inkSoft)
                                .lineLimit(1)
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .background {
                                    if isSelected {
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .fill(scopeThumbFill)
                                            .shadow(
                                                color: p.isDark ? .clear : p.cardShadow,
                                                radius: 1,
                                                y: 0.5
                                            )
                                            .matchedGeometryEffect(id: "rawScopeThumb", in: rawScopeNS)
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .accessibilityLabel(scope == .chapter ? "Current chapter, \(chapterLabel)" : "All notes")
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
                .padding(2)
                .frame(height: 32)
                .background(scopeTrackFill, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .fixedSize(horizontal: true, vertical: false)

                // 3-way inline order toggle: Recent (↓) / Oldest (↑) / Canonical (📖)
                HStack(spacing: 2) {
                    ForEach([OrderMode.recent, OrderMode.chronological, OrderMode.canonical], id: \.self) { mode in
                        let isSelected = store.orderMode == mode
                        let symbolName: String = {
                            switch mode {
                            case .recent: return "arrow.down"
                            case .chronological: return "arrow.up"
                            case .canonical: return "book"
                            }
                        }()
                        let helpText: String = {
                            switch mode {
                            case .recent: return "Recent (most recent activity at bottom)"
                            case .chronological: return "Oldest (oldest first-study date at top)"
                            case .canonical: return "Canonical (Genesis to Revelation)"
                            }
                        }()
                        Button {
                            guard store.orderMode != mode else { return }
                            flushPendingScopedSplice()
                            store.recordCanonicalCursorIfActive(liveCursorUTF16)
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                store.applyOrder(mode)
                            }
                            syncChapterDraft(force: true)
                            jumpForOrderMode(mode)
                        } label: {
                            Image(systemName: symbolName)
                                .font(.system(size: mode == .canonical ? 12 : 11.5, weight: .medium))
                                .foregroundStyle(isSelected ? p.ink : p.inkSoft)
                                .frame(width: 26, height: 28)
                                .background {
                                    if isSelected {
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .fill(scopeThumbFill)
                                            .shadow(
                                                color: p.isDark ? .clear : p.cardShadow,
                                                radius: 1,
                                                y: 0.5
                                            )
                                            .matchedGeometryEffect(id: "rawOrderThumb", in: rawOrderNS)
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .help(helpText)
                        .accessibilityLabel(helpText)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
                .padding(2)
                .frame(height: 32)
                .background(scopeTrackFill, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .fixedSize(horizontal: true, vertical: false)

                if isSplitMode && !store.splitSyncedToReader && store.rawScope == .chapter {
                    unsyncedRawChapterMenu(chapterRef: rawChapter, chapterLabel: chapterLabel, palette: p)
                }

                Spacer(minLength: 6)

                // Quiet borderless utility actions: conditional Convert / Format, Find, and overflow Menu (Order, Format, Import, Docs)
                let hasConvertDrafts = !isReadOnly && (
                    store.rawScope == .all
                        ? (!store.activeRawDocument.drafts.isEmpty || diags.contains(where: { $0.code == "W007" }))
                        : (hasScopedConvertDrafts
                            || store.activeRawDocument.drafts.contains(where: { $0.ownerRef == nil && $0.hint == nil }))
                )
                let showFormatDirty = !isReadOnly && !hasConvertDrafts && needsFormat
                HStack(spacing: 4) {
                    if hasConvertDrafts || showFormatDirty {
                        formatToolbarButton(
                            hasConvertDrafts: hasConvertDrafts,
                            palette: p
                        )
                    }

                    Button {
                        InterleafHaptics.tap()
                        findOpen.toggle()
                        if findOpen {
                            flushPendingScopedSplice()
                            if !isReadOnly {
                                store.rawScope = .all
                            } else {
                                findReplaceExpanded = false
                            }
                            findNotice = nil
                            editorBridge.resignFirstResponder()
                            activeFindField = .query
                            findQueryFocusToken += 1
                            refreshFindResult()
                            if !cachedFindResult.matches.isEmpty {
                                let idx = ((findActiveIndex % cachedFindResult.matches.count) + cachedFindResult.matches.count) % cachedFindResult.matches.count
                                editorBridge.pendingScrollSelect = false
                                editorBridge.pendingScrollRange = cachedFindResult.matches[idx]
                            }
                        } else {
                            activeFindField = nil
                            findBlurToken += 1
                            cachedFindResult = ScriptFindResult(matches: [], error: nil)
                        }
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 14.5, weight: .medium))
                            .foregroundStyle(findOpen ? p.accent : p.inkSoft)
                            .frame(width: 32, height: 32)
                            .background(
                                findOpen ? p.accentSoft : Color.clear,
                                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                            )
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(RawHeaderIconButtonStyle(pressedFill: p.hover))
                    .hoverEffect(.highlight)
                    .help(findOpen ? "Close find (Esc)" : "Find and replace (⌘F)")
                    .accessibilityLabel(findOpen ? "Close find and replace" : "Find and replace in script")

                    if isSplitMode {
                        let isSynced = store.splitSyncedToReader
                        let syncLabel = isSynced
                            ? "Synced with Reader — tap to unlink Raw pane"
                            : "Unsynced from Reader — tap to sync Raw pane"
                        Button {
                            InterleafHaptics.select()
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                store.toggleSplitSync()
                            }
                        } label: {
                            Image(systemName: "link")
                                .font(.system(size: 13.5, weight: isSynced ? .semibold : .medium))
                                .foregroundStyle(isSynced ? p.accent : p.inkFaint)
                                .frame(width: 32, height: 32)
                                .background(
                                    isSynced ? p.accentSoft : Color.clear,
                                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(RawHeaderIconButtonStyle(pressedFill: p.hover))
                        .hoverEffect(.highlight)
                        .help("\(syncLabel) (⇧⌘\\)")
                        .accessibilityLabel(syncLabel)
                        .accessibilityValue(isSynced ? "Synced" : "Unsynced")

                        let flipLabel = store.splitRawSide == .trailing ? "Move Raw .leaf to left" : "Move Raw .leaf to right"
                        Button {
                            InterleafHaptics.select()
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                store.flipSplitSide()
                            }
                        } label: {
                            Image(systemName: "arrow.left.arrow.right")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 32, height: 32)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(RawHeaderIconButtonStyle(pressedFill: p.hover))
                        .hoverEffect(.highlight)
                        .help("\(flipLabel) (⌥⌘\\)")
                        .accessibilityLabel(flipLabel)
                    }

                    Menu {
                        Section("Order") {
                            ForEach(OrderMode.allCases) { mode in
                                Button {
                                    flushPendingScopedSplice()
                                    store.recordCanonicalCursorIfActive(liveCursorUTF16)
                                    store.applyOrder(mode)
                                    syncChapterDraft(force: true)
                                    jumpForOrderMode(mode)
                                } label: {
                                    if store.orderMode == mode {
                                        Label(mode.label, systemImage: "checkmark")
                                    } else {
                                        Text(mode.label)
                                    }
                                }
                            }
                        }

                        Section {
                            if !isReadOnly {
                                Button {
                                    applyFormatPreservingPosition()
                                } label: {
                                    Label(
                                        needsFormat ? "Format" : "Formatted",
                                        systemImage: "text.alignleft"
                                    )
                                }
                                .disabled(!needsFormat)

                                if let onRequestImportFile {
                                    Button {
                                        InterleafHaptics.tap()
                                        editorBridge.resignFirstResponder()
                                        onRequestImportFile()
                                    } label: {
                                        Label("Import file…", systemImage: "arrow.up.doc")
                                    }
                                }
                            }

                            Button {
                                InterleafHaptics.tap()
                                store.openPanel = .docs
                            } label: {
                                Label("Syntax & Docs", systemImage: "book.closed")
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 14.5, weight: .medium))
                            .foregroundStyle(p.inkSoft)
                            .frame(width: 32, height: 32)
                            .contentShape(Rectangle())
                    }
                    .hoverEffect(.highlight)
                    .help("Order, format, import & docs")
                    .accessibilityLabel("Raw editor options")
                }
                .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, isSplitMode ? 12 : 16)
            .padding(.vertical, 8)
            .frame(maxWidth: isSplitMode ? .infinity : (InterleafPlatform.isDesktopSheet(horizontalSizeClass: horizontalSizeClass, verticalSizeClass: verticalSizeClass) ? 760 : .infinity))
            .frame(maxWidth: .infinity)
            .background(p.bg)
            .zIndex(10)

            Rectangle().fill(p.border).frame(height: 1).zIndex(10)

            let activeText = currentActiveText()
            let findResult = findOpen ? cachedFindResult : ScriptFindResult(matches: [], error: nil)
            let safeFindIdx = findResult.matches.isEmpty
                ? 0
                : ((findActiveIndex % findResult.matches.count) + findResult.matches.count) % findResult.matches.count

            if findOpen {
                rawFindReplaceBar(
                    palette: p,
                    activeText: activeText,
                    result: findResult,
                    activeIdx: safeFindIdx
                )
                .zIndex(10)
                Rectangle().fill(p.border).frame(height: 1).zIndex(10)
            } else if let activeView {
                HStack(spacing: 8) {
                    if store.savedViews.count > 1 {
                        Menu {
                            ForEach(store.savedViews) { view in
                                Button {
                                    selectSavedView(view)
                                } label: {
                                    if store.activeViewId == view.id {
                                        Label(view.name, systemImage: "checkmark")
                                    } else {
                                        Label(view.name, systemImage: "bookmark")
                                    }
                                }
                            }
                            Divider()
                            Button(role: .destructive) {
                                store.deleteSavedQueryView(id: activeView.id)
                                syncChapterDraft(force: true)
                            } label: {
                                Label("Remove \"\(activeView.name)\"", systemImage: "trash")
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "bookmark.fill")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(p.accent)
                                Text(activeView.name)
                                    .font(InterleafFonts.ui(12, weight: .semibold))
                                    .foregroundStyle(p.ink)
                                    .lineLimit(1)
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 9, weight: .semibold))
                                    .foregroundStyle(p.inkSoft)
                            }
                            .contentShape(Rectangle())
                        }
                        .fixedSize(horizontal: true, vertical: false)
                    } else {
                        HStack(spacing: 5) {
                            Image(systemName: "bookmark.fill")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(p.accent)
                            Text(activeView.name)
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                        }
                    }
                    if activeView.name != activeView.query {
                        Text(activeView.query)
                            .font(InterleafFonts.mono(11.5))
                            .foregroundStyle(p.inkSoft)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    Spacer(minLength: 4)
                    Text("\(sliceBlockCount) \(sliceBlockCount == 1 ? "block" : "blocks")")
                        .font(InterleafFonts.ui(11.5))
                        .monospacedDigit()
                        .foregroundStyle(p.inkFaint)
                    Button("Edit") {
                        InterleafHaptics.tap()
                        store.omniInput = activeView.query
                        store.openPanel = .omnibox
                    }
                    .font(InterleafFonts.ui(11.5, weight: .semibold))
                    .foregroundStyle(p.inkSoft)
                    .buttonStyle(.plain)
                    Button("All") {
                        selectScope(.all)
                    }
                    .font(InterleafFonts.ui(11.5, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 7)
                .background(p.subtle)
                .zIndex(10)
                Rectangle().fill(p.border).frame(height: 1).zIndex(10)
            }

            let activeFullLine = resolvedActiveFullLine(in: activeText)
            let isEditing = keyboardVisible || editorIsFocused || editorBridge.isEditing
            // Only show syntax hits on finished lines (never flag the line the user is actively typing on)
            // and deduplicate repeated E018 diagnostics on the same line so one line never floods the tray.
            let visibleDiags = Self.filteredVisibleDiagnostics(
                diags,
                activeFullLine: activeFullLine,
                isEditing: isEditing,
                jumpedLine: jumpedDiagLine
            )
            let intelliSense = (!isReadOnly && isEditing && activeFindField == nil)
                ? cachedIntelliSense
                : LeafIntelliSenseResult(context: "idle", label: "", items: [])
            let todayIso = Self.isoDayFormatter.string(from: Date())
            let canStampToday = !isReadOnly && isEditing && activeFindField == nil && cachedCanStampToday
            let cursorRef: String? = isEditing ? cachedCursorRef : nil
            let cursorURL: URL? = (isEditing && cursorRef == nil) ? cachedCursorURL : nil
            let editorPlaceholder: String = {
                if isReadOnly {
                    switch store.rawScope {
                    case .chapter:
                        return "No entries in \(chapterLabel) for the active .leaf files — switch scope to All or toggle another file"
                    case .book:
                        return "No entries in \(bookLabel) for the active .leaf files — switch scope to All or toggle another file"
                    case .view:
                        return "No entries match \"\(activeView?.query ?? "")\" in the active .leaf files"
                    case .all:
                        return "Active .leaf view is empty"
                    }
                }
                switch store.rawScope {
                case .chapter:
                    return "No annotations in \(chapterLabel) yet — tap to type @\(rawChapter).1 or switch to All"
                case .book:
                    return "No annotations in \(bookLabel) yet — tap to type @\(bookCode) or switch to All"
                case .view:
                    return "No annotations match \"\(activeView?.query ?? "")\" yet — switch to All or edit the query"
                case .all:
                    return "by human:reader"
                }
            }()

            let showEditorBottomBleed = !keyboardVisible && visibleDiags.isEmpty

            let initialLanding = store.resolveRawLanding(
                scope: store.rawScope,
                mode: store.orderMode,
                activeText: activeText
            )
            let jumpTarget = lastTypedRef.flatMap { Self.refBlockLocation(in: activeText, canonicalRef: $0) }
            let jumpLabel = lastTypedRef.map { BibleCanon.humanRefLabel($0) }

            // Syntax-Highlighted `.leaf` Editor (single-tapping [[ref]], @REF, or URLs opens them
            // directly when reading or browsing; while typing with keyboard open, taps place the caret)
            ZStack(alignment: .topLeading) {
                LeafSyntaxEditor(
                    text: activeTextBinding,
                    cursorUTF16: $cursorUTF16,
                    dockHidden: $dockHidden,
                    palette: p,
                    placeholder: editorPlaceholder,
                    keyboardVisible: keyboardVisible,
                    isEditable: !isReadOnly,
                    initialLanding: initialLanding,
                    bridge: editorBridge,
                    findMatches: findOpen ? findResult.matches : [],
                    findActiveIndex: safeFindIdx,
                    jumpTargetUTF16: jumpTarget?.blockEndUTF16,
                    onJumpDirectionChange: { dir in
                        if jumpFabDirection != dir {
                            withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                                jumpFabDirection = dir
                            }
                        }
                    },
                    onOpenRef: { canonicalRef in
                        store.recordCanonicalCursorIfActive(liveCursorUTF16)
                        store.openRefFromRaw(canonicalRef)
                    },
                    onOpenFind: { withReplace in
                        store.rawScope = .all
                        findOpen = true
                        if withReplace { findReplaceExpanded = true }
                        findNotice = nil
                        editorBridge.resignFirstResponder()
                        if withReplace && !findQuery.isEmpty {
                            activeFindField = .replace
                            findReplaceFocusToken += 1
                        } else {
                            activeFindField = .query
                            findQueryFocusToken += 1
                        }
                    },
                    onStepFind: { delta in
                        guard !findQuery.isEmpty else { return }
                        let res = ScriptFindReplaceEngine.findAll(
                            in: activeText,
                            query: findQuery,
                            caseSensitive: findCaseSensitive,
                            wholeWord: findWholeWord,
                            useRegex: findUseRegex
                        )
                        stepFindMatch(delta: delta, matches: res.matches)
                    },
                    onFormat: {
                        applyFormatPreservingPosition()
                    },
                    onEscape: {
                        if findOpen {
                            closeFindBar()
                        } else {
                            editorBridge.resignFirstResponder()
                        }
                    },
                    onEditorBeginEditing: {
                        editorIsFocused = true
                        store.setRawEditorFocused(true)
                        onEditorFocusChanged?(true)
                        if activeFindField != nil {
                            activeFindField = nil
                        }
                    },
                    onEditorEndEditing: {
                        editorIsFocused = false
                        store.setRawEditorFocused(false)
                        onEditorFocusChanged?(false)
                    }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if activeText.isEmpty {
                    Text(editorPlaceholder)
                        .font(InterleafFonts.mono(14.5))
                        .lineSpacing(5.5)
                        .foregroundStyle(p.inkFaint)
                        .padding(.horizontal, 21)
                        .padding(.top, 16)
                        .frame(
                            maxWidth: isSplitMode ? .infinity : (InterleafPlatform.isDesktopSheet(horizontalSizeClass: horizontalSizeClass, verticalSizeClass: verticalSizeClass) ? 760 : .infinity),
                            alignment: .leading
                        )
                        .frame(maxWidth: .infinity)
                        .allowsHitTesting(false)
                }
            }
            .overlay(alignment: .bottom) {
                if showEditorBottomBleed {
                    BottomReadingVeil(color: p.bg, dockHidden: effectiveDockHidden ?? dockHidden)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if let target = jumpTarget, let label = jumpLabel, jumpFabDirection != .hidden {
                    let isUp = jumpFabDirection == .up
                    Button {
                        InterleafHaptics.tap()
                        cursorUTF16 = target.blockEndUTF16
                        editorBridge.scrollToCursor(target.blockEndUTF16, animated: true)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: isUp ? "arrow.up" : "arrow.down")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(p.accent)
                            Text(label)
                                .font(InterleafFonts.ui(13, weight: .medium))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                        }
                        .padding(.leading, 10)
                        .padding(.trailing, 13)
                        .frame(height: 36)
                        .background(p.cardBg.opacity(0.96), in: Capsule())
                        .overlay(
                            Capsule()
                                .stroke(p.border, lineWidth: 1)
                        )
                        .shadow(color: p.isDark ? .clear : p.cardShadow, radius: 6, y: 2)
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.lift)
                    .accessibilityLabel("Jump to \(label)")
                    .padding(.trailing, 16)
                    .padding(.bottom, showEditorBottomBleed ? 76 : 16)
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
                }
            }
            .clipped()
            .ignoresSafeArea(.container, edges: showEditorBottomBleed ? .bottom : [])
            .zIndex(0)
            .onChange(of: intelliSense.searchQuery) { _, sq in
                if sq != nil {
                    store.corpus.loadSearchPackIfNeeded()
                }
            }

            // While typing in the editor (not in Find/Replace), dock the tappable IntelliSense + Open Ref/URL + Today chips above the keyboard.
            if isEditing && activeFindField == nil && (cursorRef != nil || cursorURL != nil || canStampToday || !intelliSense.items.isEmpty) {
                ScriptKeywordLegendBar(
                    result: intelliSense,
                    palette: p,
                    edge: .bottom,
                    openRef: cursorRef,
                    onOpenRef: { canonicalRef in
                        InterleafHaptics.tap()
                        store.recordCanonicalCursorIfActive(liveCursorUTF16)
                        store.openRefFromRaw(canonicalRef)
                    },
                    openURL: cursorURL,
                    onOpenURL: { url in
                        InterleafHaptics.tap()
                        UIApplication.shared.open(url)
                    },
                    showStampToday: canStampToday,
                    onStampToday: {
                        InterleafHaptics.detent()
                        editorBridge.stampActiveLineToday(actor: store.activeHumanActor, date: todayIso)
                    },
                    onTapItem: { item in
                        InterleafHaptics.detent()
                        editorBridge.applyIntelliSenseInsert(item)
                    }
                )
            }

            // Live Diagnostics & Syntax Suggestions Tray (finished-line hits only)
            if !visibleDiags.isEmpty {
                diagnosticsTray(diags: visibleDiags, palette: p)
            }
        }
        .background(p.bg)
        .overlay {
            if isDropTargeted && store.isRawEditable {
                ZStack {
                    Color.black.opacity(0.32)
                        .ignoresSafeArea()
                    VStack(spacing: 8) {
                        Image(systemName: "arrow.down.doc")
                            .font(.system(size: 26, weight: .medium))
                            .foregroundStyle(p.ai)
                        Text("Drop into study.leaf")
                            .font(InterleafFonts.serif(18, weight: .semibold))
                            .foregroundStyle(p.ink)
                        Text("Rough notes preview for Convert. Study exports preview for Import.")
                            .font(InterleafFonts.ui(12.5))
                            .foregroundStyle(p.inkSoft)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.horizontal, 24)
                    .padding(.vertical, 20)
                    .background(p.bg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(p.borderStrong, lineWidth: 1)
                    )
                    .padding(24)
                }
                .allowsHitTesting(false)
            }
        }
        .onDrop(of: [.fileURL, .image, .plainText], isTargeted: $isDropTargeted) { providers in
            handleRawDrop(providers: providers)
        }
        .onChange(of: store.pendingConvert == nil) { _, isClosed in
            if isClosed {
                syncChapterDraft(force: true)
                scheduleFormatCheck(immediate: true)
            }
        }
    }

    private func attachEditorObservers<V: View>(_ content: V) -> some View {
        content
            .onAppear {
                syncChapterDraft(force: true)
                if store.isRawEditable {
                    jumpForOrderMode(store.orderMode)
                    if store.activeRawDocument.diagnostics.contains(where: { $0.code == "W007" }) {
                        store.corpus.loadFullCorpusIfNeeded()
                        store.corpus.loadSearchPackIfNeeded()
                    }
                }
                scheduleFormatCheck(immediate: true)
                refreshFindResult()
                scheduleIntelliSenseRefresh(immediate: true)
                InterleafCommandHub.shared.onRawOpenFind = { withReplace in
                    openFindBar(withReplace: withReplace)
                }
                InterleafCommandHub.shared.onRawCloseFind = {
                    guard findOpen else { return false }
                    closeFindBar()
                    return true
                }
                InterleafCommandHub.shared.onRawFormat = {
                    guard store.isRawEditable else { return }
                    applyFormatPreservingPosition()
                }
            }
            .onDisappear {
                store.recordCanonicalCursorIfActive(liveCursorUTF16)
                store.setRawEditorFocused(false)
                flushPendingScopedSplice()
                formatCheckTask?.cancel()
                formatCheckTask = nil
                intelliSenseTask?.cancel()
                intelliSenseTask = nil
                InterleafCommandHub.shared.onRawOpenFind = nil
                InterleafCommandHub.shared.onRawCloseFind = nil
                InterleafCommandHub.shared.onRawFormat = nil
            }
            .onChange(of: cursorUTF16) { _, newCursor in
                store.recordCanonicalCursorIfActive(newCursor)
                scheduleIntelliSenseRefresh(immediate: false)
            }
            .onChange(of: editorIsFocused) { _, focused in
                if focused {
                    scheduleIntelliSenseRefresh(immediate: true)
                } else {
                    intelliSenseTask?.cancel()
                    intelliSenseTask = nil
                    cachedIntelliSense = LeafIntelliSenseResult(context: "idle", label: "", items: [])
                    cachedCanStampToday = false
                    cachedCursorRef = nil
                    cachedCursorURL = nil
                }
            }
            .onChange(of: keyboardVisible) { _, visible in
                if visible {
                    scheduleIntelliSenseRefresh(immediate: true)
                }
            }
            .onChange(of: activeFindField) { _, field in
                if field == nil {
                    scheduleIntelliSenseRefresh(immediate: true)
                }
            }
            .onChange(of: findParamsKey) { _, _ in
                refreshFindResult()
            }
            .onChange(of: chapterDraft) { _, _ in
                if findOpen { refreshFindResult() }
                scheduleIntelliSenseRefresh(immediate: false)
            }
    }

    private func attachStoreObservers<V: View>(_ content: V) -> some View {
        content
            .onChange(of: store.effectiveRawChapter) { _, nextChapter in
                flushPendingScopedSplice()
                syncChapterDraft(force: true)
                scheduleFormatCheck(immediate: true)
                scrollAllScopeToChapterIfSynced(nextChapter)
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.splitSyncedToReader) { _, isSynced in
                flushPendingScopedSplice()
                syncChapterDraft(force: true)
                scheduleFormatCheck(immediate: true)
                if isSynced {
                    scrollAllScopeToChapterIfSynced(store.effectiveRawChapter)
                }
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.rawScope) { oldScope, newScope in
                if oldScope == .all && store.orderMode == .canonical && store.isRawEditable {
                    let loc = max(0, liveCursorUTF16)
                    if store.rawCanonicalCursor != loc {
                        store.rawCanonicalCursor = loc
                    }
                }
                flushPendingScopedSplice()
                syncChapterDraft(force: true)
                if newScope == .all && !findOpen {
                    jumpForOrderMode(store.orderMode)
                }
                scheduleFormatCheck(immediate: true)
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.activeViewId) { _, _ in
                flushPendingScopedSplice()
                syncChapterDraft(force: true)
                scheduleFormatCheck(immediate: true)
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.translation) { _, _ in
                if store.rawScope == .view {
                    flushPendingScopedSplice()
                    syncChapterDraft(force: true)
                    scheduleFormatCheck(immediate: true)
                    if findOpen { refreshFindResult() }
                }
            }
            .onChange(of: store.workspaceRevision) { _, _ in
                if !store.isRawEditable {
                    findReplaceExpanded = false
                    syncChapterDraft(force: true)
                } else if lastSyncedScopeKey.hasPrefix("composed:") || store.activeRawSource != lastSyncedSource {
                    if store.activeRawSource != editorBridge.lastLocalSource || lastSyncedScopeKey.hasPrefix("composed:") {
                        syncChapterDraft(force: true)
                    }
                }
                if store.isRawEditable && store.activeRawDocument.diagnostics.contains(where: { $0.code == "W007" }) {
                    store.corpus.loadFullCorpusIfNeeded()
                    store.corpus.loadSearchPackIfNeeded()
                }
                scheduleFormatCheck(immediate: false)
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.orderMode) { _, _ in
                if !store.isRawEditable {
                    syncChapterDraft(force: true)
                }
                scheduleFormatCheck(immediate: true)
                if findOpen { refreshFindResult() }
            }
            .onChange(of: store.source) { _, newVal in
                if store.isPrimarySolo && newVal != lastSyncedSource && newVal != editorBridge.lastLocalSource {
                    syncChapterDraft(force: true)
                }
                if store.isPrimarySolo && store.primaryDoc.diagnostics.contains(where: { $0.code == "W007" }) {
                    store.corpus.loadFullCorpusIfNeeded()
                    store.corpus.loadSearchPackIfNeeded()
                }
                scheduleFormatCheck(immediate: false)
                if findOpen { refreshFindResult() }
                scheduleIntelliSenseRefresh(immediate: false)
            }
    }

    @ViewBuilder
    private func formatToolbarButton(
        hasConvertDrafts: Bool,
        palette p: ThemePalette
    ) -> some View {
        let fgColor = p.accentInk
        let bgColor = hasConvertDrafts ? p.accentSoft : p.selTint
        let copy = formatToolbarCopy(hasConvertDrafts: hasConvertDrafts)

        Button {
            if hasConvertDrafts {
                applyConvertPreservingPosition()
            } else {
                applyFormatPreservingPosition()
            }
        } label: {
            Group {
                if hasConvertDrafts {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 12.5, weight: .semibold))
                        Text("Convert")
                            .font(InterleafFonts.ui(12.5, weight: .semibold))
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 9)
                } else {
                    LeafFormatIcon(size: 14)
                }
            }
            .foregroundStyle(fgColor)
            .frame(minWidth: 32, minHeight: 32, maxHeight: 32)
            .background(
                bgColor,
                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(RawHeaderIconButtonStyle(pressedFill: p.hover))
        .hoverEffect(.highlight)
        .help(copy.help)
        .fixedSize(horizontal: true, vertical: false)
        .animation(reduceMotion ? nil : InterleafMotion.snap, value: hasConvertDrafts)
        .accessibilityLabel(copy.a11y)
    }

    private func formatToolbarCopy(hasConvertDrafts: Bool) -> (a11y: String, help: String) {
        let label = currentScopeDisplayLabel()
        if hasConvertDrafts {
            let text = label.map { "Convert draft blocks in \($0) into proposed @REF entries" }
                ?? "Convert fenced draft blocks into proposed @REF entries"
            return (text, text)
        }
        let a11y = label.map { "Format \($0) indentation and order" }
            ?? "Format .leaf indentation and order"
        let help = label.map { "Format \($0) (⌥⇧F)" } ?? "Format .leaf document (⌥⇧F)"
        return (a11y, help)
    }

    private func currentScopeDisplayLabel() -> String? {
        let rawChapter = store.effectiveRawChapter
        switch store.rawScope {
        case .all:
            return nil
        case .chapter:
            return BibleCanon.humanRefLabel(rawChapter)
        case .book:
            let bookCode = String(rawChapter.split(separator: ".").first ?? "")
            return BibleCanon.bookByCode[bookCode]?.name ?? (bookCode.isEmpty ? "Book" : bookCode)
        case .view:
            guard let name = store.activeSavedView?.name.trimmingCharacters(in: .whitespacesAndNewlines),
                  !name.isEmpty else { return "current view" }
            return name
        }
    }

    @ViewBuilder
    private func unsyncedRawChapterMenu(
        chapterRef: String,
        chapterLabel: String,
        palette p: ThemePalette
    ) -> some View {
        let prevRef = BibleCanon.prevChapter(before: chapterRef)
        let nextRef = BibleCanon.nextChapter(after: chapterRef)
        let readerLabel = BibleCanon.humanRefLabel(store.currentChapter)
        let annotated = store.annotatedChaptersInActiveRaw

        Menu {
            if let prevRef {
                Button {
                    InterleafHaptics.soft()
                    store.selectRawChapter(prevRef)
                } label: {
                    Label("Previous (\(BibleCanon.humanRefLabel(prevRef)))", systemImage: "chevron.left")
                }
            }
            if let nextRef {
                Button {
                    InterleafHaptics.soft()
                    store.selectRawChapter(nextRef)
                } label: {
                    Label("Next (\(BibleCanon.humanRefLabel(nextRef)))", systemImage: "chevron.right")
                }
            }

            if chapterRef != store.currentChapter {
                Divider()
                Button {
                    InterleafHaptics.select()
                    store.syncRawChapterToReaderOnce()
                } label: {
                    Label("Jump to Reader (\(readerLabel))", systemImage: "arrow.left.to.line")
                }
            }

            Button {
                InterleafHaptics.select()
                withAnimation(reduceMotion ? nil : InterleafMotion.snap) {
                    store.setSplitSynced(true)
                }
            } label: {
                Label("Sync with Reader", systemImage: "link")
            }

            if !annotated.isEmpty {
                Section("Chapters in .leaf") {
                    ForEach(annotated.prefix(16), id: \.self) { chap in
                        Button {
                            InterleafHaptics.select()
                            store.selectRawChapter(chap)
                        } label: {
                            if chap == chapterRef {
                                Label(BibleCanon.humanRefLabel(chap), systemImage: "checkmark")
                            } else {
                                Text(BibleCanon.humanRefLabel(chap))
                            }
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(chapterLabel)
                    .font(InterleafFonts.ui(12, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8.5, weight: .semibold))
                    .foregroundStyle(p.inkFaint)
            }
            .padding(.horizontal, 8)
            .frame(height: 28)
            .background(p.subtle, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .hoverEffect(.highlight)
        .help("Pinned Raw chapter — independent from Reader")
        .accessibilityLabel("Raw pane pinned to \(chapterLabel), change Raw chapter")
    }

    /// Finds the 1-based line of the first `@<CHAPTER>` anchor in `.leaf` source so `All` scope
    /// can smoothly follow the Reader when Split view is synced (and stay put when unsynced).
    nonisolated static func firstChapterAnchorLine(forChapter chapterRef: String, in text: String) -> Int? {
        let target = chapterRef.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !target.isEmpty else { return nil }
        let prefix = "@\(target)"
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        for (idx, rawLine) in lines.enumerated() {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("@") else { continue }
            let upper = trimmed.uppercased()
            if upper == prefix {
                return idx + 1
            }
            if upper.hasPrefix(prefix),
               let nextChar = upper.dropFirst(prefix.count).first,
               nextChar == "." || nextChar == " " || nextChar == "\t" || nextChar == "-" || nextChar == "#" || nextChar == "\r" {
                return idx + 1
            }
        }
        return nil
    }

    private func scrollAllScopeToChapterIfSynced(_ chapterRef: String) {
        guard isSplitMode,
              store.splitSyncedToReader,
              store.rawScope == .all,
              !editorIsFocused,
              !editorBridge.isEditing,
              !findOpen else { return }
        let text = currentActiveText()
        guard let line = Self.firstChapterAnchorLine(forChapter: chapterRef, in: text) else { return }
        let range = Self.lineRange(forOneBasedLine: line, in: text)
        editorBridge.scrollToRange(range, select: false)
    }

    private func applyConvertPreservingPosition() {
        flushPendingScopedSplice()
        editorBridge.resignFirstResponder()
        if store.rawScope == .all {
            store.prepareConvertDraftBlocks()
        } else {
            store.prepareConvertDraftBlocks(activeSlice: chapterDraft, baseSource: chapterBaseSource)
        }
    }

    private func handleRawDrop(providers: [NSItemProvider]) -> Bool {
        guard store.isRawEditable, !providers.isEmpty else { return false }
        let fileProviders = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
        if !fileProviders.isEmpty {
            let group = DispatchGroup()
            var urls: [URL] = []
            let lock = NSLock()
            for provider in fileProviders {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                    defer { group.leave() }
                    let resolved: URL?
                    if let data = item as? Data {
                        resolved = URL(dataRepresentation: data, relativeTo: nil)
                    } else if let url = item as? URL {
                        resolved = url
                    } else {
                        resolved = nil
                    }
                    if let resolved {
                        lock.lock()
                        urls.append(resolved)
                        lock.unlock()
                    }
                }
            }
            group.notify(queue: .main) {
                store.importPickedURLs(urls, preferConvertPreview: true)
            }
            return true
        }
        let imageProviders = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
        if !imageProviders.isEmpty {
            final class LockedDatas: @unchecked Sendable {
                private let lock = NSLock()
                private var items: [Data] = []
                func append(_ data: Data) { lock.lock(); items.append(data); lock.unlock() }
                func snapshot() -> [Data] { lock.lock(); defer { lock.unlock() }; return items }
            }
            let group = DispatchGroup()
            let collected = LockedDatas()
            for provider in imageProviders {
                group.enter()
                provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    defer { group.leave() }
                    if let data, !data.isEmpty {
                        collected.append(data)
                    }
                }
            }
            group.notify(queue: .main) {
                let imageDatas = collected.snapshot()
                if !imageDatas.isEmpty {
                    let name = imageDatas.count == 1 ? "dropped-photo.png" : "\(imageDatas.count) photos"
                    store.importScannedImages(imageDatas, filename: name, preferConvertPreview: true)
                }
            }
            return true
        }
        if let textProvider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) }) {
            textProvider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                let text: String?
                if let str = item as? String {
                    text = str
                } else if let data = item as? Data {
                    text = String(data: data, encoding: .utf8)
                } else {
                    text = nil
                }
                if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Task { @MainActor in
                        store.prepareImport(content: text, filename: "dropped-notes.txt", preferConvertPreview: true)
                    }
                }
            }
            return true
        }
        return false
    }

    private func applyFormatPreservingPosition() {
        flushPendingScopedSplice()
        let prevText = currentActiveText()
        let didFormat = store.rawScope == .all
            ? store.formatSource()
            : store.formatSource(activeSlice: chapterDraft, baseSource: chapterBaseSource)
        if didFormat {
            syncChapterDraft(force: true)
            let nextText = currentActiveText()
            cursorUTF16 = Self.mapCursorAcrossFormat(from: prevText, cursorUTF16: cursorUTF16, to: nextText)
        }
        needsFormat = false
    }

    nonisolated static func mapCursorAcrossFormat(from prevText: String, cursorUTF16: Int, to nextText: String) -> Int {
        let prevNS = prevText as NSString
        let nextNS = nextText as NSString
        let clampedPrev = max(0, min(cursorUTF16, prevNS.length))
        if nextNS.length == 0 || clampedPrev == 0 { return 0 }
        if prevText == nextText { return clampedPrev }
        if clampedPrev == prevNS.length { return nextNS.length }

        // Fast exact UTF-16 common prefix / suffix preservation:
        // If edits occurred strictly after the cursor, keep the exact UTF-16 offset;
        // if edits occurred strictly before the cursor, shift by the exact length delta.
        let minLen = min(prevNS.length, nextNS.length)
        var commonPrefix = 0
        while commonPrefix < minLen && prevNS.character(at: commonPrefix) == nextNS.character(at: commonPrefix) {
            commonPrefix += 1
        }
        if clampedPrev <= commonPrefix {
            return clampedPrev
        }
        var commonSuffix = 0
        let maxSuffix = minLen - commonPrefix
        while commonSuffix < maxSuffix
            && prevNS.character(at: prevNS.length - 1 - commonSuffix) == nextNS.character(at: nextNS.length - 1 - commonSuffix) {
            commonSuffix += 1
        }
        let distFromEnd = prevNS.length - clampedPrev
        if distFromEnd <= commonSuffix {
            return max(0, min(nextNS.length - distFromEnd, nextNS.length))
        }

        let prevLines = prevText.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let nextLines = nextText.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)

        var lineIdx = 0
        var lineStart = 0
        for i in 0..<clampedPrev {
            if prevNS.character(at: i) == 10 {
                lineIdx += 1
                lineStart = i + 1
            }
        }
        let col = clampedPrev - lineStart

        func normalizeLine(_ line: String) -> String {
            let t = line.trimmingCharacters(in: .whitespaces)
            return t.hasPrefix("@") ? t.uppercased() : t
        }

        let prevLine = lineIdx < prevLines.count ? prevLines[lineIdx] : ""
        let prevNorm = normalizeLine(prevLine)
        let prevAbove = lineIdx > 0 ? normalizeLine(prevLines[lineIdx - 1]) : nil
        let prevBelow = lineIdx + 1 < prevLines.count ? normalizeLine(prevLines[lineIdx + 1]) : nil

        var targetLineIdx = min(lineIdx, max(0, nextLines.count - 1))
        if !prevNorm.isEmpty {
            func scoreCandidate(_ idx: Int) -> Int {
                var score = 0
                if let prevAbove, idx > 0, normalizeLine(nextLines[idx - 1]) == prevAbove { score += 2 }
                if let prevBelow, idx + 1 < nextLines.count, normalizeLine(nextLines[idx + 1]) == prevBelow { score += 2 }
                return score
            }
            var bestIdx: Int? = nil
            var bestScore = -1
            var bestDist = Int.max
            for idx in 0..<nextLines.count where normalizeLine(nextLines[idx]) == prevNorm {
                let score = scoreCandidate(idx)
                let dist = abs(idx - lineIdx)
                if score > bestScore || (score == bestScore && dist < bestDist) {
                    bestScore = score
                    bestDist = dist
                    bestIdx = idx
                }
            }
            if let bestIdx {
                targetLineIdx = bestIdx
            }
        }

        let targetLine = targetLineIdx < nextLines.count ? nextLines[targetLineIdx] : ""
        let prevIndent = prevLine.prefix(while: { $0 == " " || $0 == "\t" }).utf16.count
        let nextIndent = targetLine.prefix(while: { $0 == " " || $0 == "\t" }).utf16.count
        let targetLen = (targetLine as NSString).length
        let nextCol = prevNorm.isEmpty
            ? max(0, min(col, targetLen))
            : max(0, min(col + (nextIndent - prevIndent), targetLen))

        var offset = 0
        for i in 0..<targetLineIdx {
            offset += (nextLines[i] as NSString).length + 1
        }
        return max(0, min(offset + nextCol, nextNS.length))
    }

    private func openFindBar(withReplace: Bool) {
        flushPendingScopedSplice()
        if store.isRawEditable {
            store.rawScope = .all
        } else {
            findReplaceExpanded = false
        }
        findOpen = true
        if withReplace && store.isRawEditable {
            findReplaceExpanded = true
        }
        findNotice = nil
        editorBridge.resignFirstResponder()
        refreshFindResult()
        if withReplace && store.isRawEditable && !findQuery.isEmpty {
            activeFindField = .replace
            findReplaceFocusToken += 1
        } else {
            activeFindField = .query
            findQueryFocusToken += 1
        }
    }

    private func closeFindBar() {
        findOpen = false
        activeFindField = nil
        findBlurToken += 1
        findNotice = nil
        cachedFindResult = ScriptFindResult(matches: [], error: nil)
    }

    private func refreshFindResult() {
        guard findOpen, !findQuery.isEmpty else {
            cachedFindResult = ScriptFindResult(matches: [], error: nil)
            return
        }
        cachedFindResult = ScriptFindReplaceEngine.findAll(
            in: currentActiveText(),
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        )
    }

    private func scheduleIntelliSenseRefresh(immediate: Bool) {
        intelliSenseTask?.cancel()
        let isReadOnly = !store.isRawEditable
        let isEditing = keyboardVisible || editorIsFocused || editorBridge.isEditing
        guard isEditing else {
            cachedIntelliSense = LeafIntelliSenseResult(context: "idle", label: "", items: [])
            cachedCanStampToday = false
            cachedCursorRef = nil
            cachedCursorURL = nil
            return
        }
        let activeText = currentActiveText()
        let cursor = cursorUTF16
        let wantCompletions = !isReadOnly && activeFindField == nil
        let ns = activeText as NSString
        let clamped = max(0, min(cursor, ns.length))
        let prefix = ns.substring(to: clamped)
        let activeLineText: String = {
            if let nl = prefix.lastIndex(of: "\n") {
                return String(prefix[prefix.index(after: nl)...])
            }
            return prefix
        }()
        let isBlankActiveLine = activeLineText.trimmingCharacters(in: .whitespaces).isEmpty
        let scopeStr = store.rawScope == .view ? "all" : store.rawScope.rawValue
        let chapterSnap = store.effectiveRawChapter
        let todaySnap = Self.isoDayFormatter.string(from: Date())
        let actorSnap = store.activeHumanActor
        let sourceSnap = store.activeRawSource
        let trRaw = store.translation.rawValue
        let isSearchPackLoaded = store.corpus.isSearchPackLoaded
        let versesSnap = (wantCompletions && isSearchPackLoaded) ? store.corpus.verses : []
        let corpusRevSnap = store.corpus.revision

        var verseTexts: [String: String] = [:]
        var xrefRowsSnap: [(ref: String, source: String, votes: Int?, verseHits: Int)] = []
        var firstVerseSnap: String? = nil
        if wantCompletions {
            for ref in BibleCanon.extractProseRefs(activeLineText).prefix(4) {
                for v in BibleCanon.expandRefToVerses(ref).prefix(6) {
                    if let text = store.corpus.verse(v)?.text(for: store.translation) {
                        verseTexts[v] = text
                    }
                }
            }
            if let wlRange = activeLineText.range(of: "[[", options: .backwards) {
                let afterWl = String(activeLineText[wlRange.upperBound...])
                if !afterWl.contains("]]"), let parsed = BibleCanon.parseRef(afterWl.trimmingCharacters(in: .whitespaces)) {
                    for v in BibleCanon.expandRefToVerses(parsed.canonical).prefix(6) {
                        if let text = store.corpus.verse(v)?.text(for: store.translation) {
                            verseTexts[v] = text
                        }
                    }
                }
            }
            let activeAnchorRef: String? = {
                let lines = prefix.split(separator: "\n", omittingEmptySubsequences: false)
                for rawLine in lines.dropLast().reversed() {
                    let t = rawLine.trimmingCharacters(in: .whitespaces)
                    if t.hasPrefix("@") {
                        let head = String(t.dropFirst()).split(separator: "#", maxSplits: 1).first.map(String.init) ?? ""
                        return BibleCanon.parseRef(head.trimmingCharacters(in: .whitespaces))?.canonical
                    }
                    if t.hasPrefix("rule \"") { return nil }
                    if t.hasPrefix("chain \"") {
                        if let arrowRange = activeLineText.range(of: "->", options: .backwards) {
                            let beforeArrow = String(activeLineText[..<arrowRange.lowerBound])
                            let lastSeg = beforeArrow.components(separatedBy: "->").last?.trimmingCharacters(in: .whitespaces) ?? ""
                            return BibleCanon.parseRef(lastSeg)?.canonical
                        }
                        return nil
                    }
                }
                return nil
            }()
            let xrefPack = store.corpus.xrefIntelliSensePayload(
                anchorRef: activeAnchorRef,
                translation: store.translation,
                docSource: sourceSnap,
                existingVerseTexts: verseTexts
            )
            verseTexts = xrefPack.verseTexts
            firstVerseSnap = xrefPack.firstVerseText
            xrefRowsSnap = xrefPack.xrefs.compactMap { row in
                guard let ref = row["ref"] as? String, let src = row["source"] as? String else { return nil }
                return (ref: ref, source: src, votes: row["votes"] as? Int, verseHits: (row["verseHits"] as? Int) ?? 1)
            }
        }
        let verseTextsSnap = verseTexts
        let xrefsSnap = xrefRowsSnap
        let firstVerseTextSnap = firstVerseSnap
        let activeSliceLine = prefix.reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
        let headerDateSnap = store.activeRawDocument.header.date

        intelliSenseTask = Task {
            if !immediate && !isBlankActiveLine {
                try? await Task.sleep(for: .milliseconds(55))
                guard !Task.isCancelled else { return }
            }
            let (refHit, urlHit, compRes, stampable) = await Task.detached(priority: .userInitiated) { () -> (String?, URL?, LeafIntelliSenseResult, Bool) in
                let ref = LeafHighlighter.refAtUTF16Offset(cursor, in: activeText)
                let url = ref == nil ? LeafHighlighter.urlAtUTF16Offset(cursor, in: activeText) : nil
                guard wantCompletions else {
                    return (ref, url, LeafIntelliSenseResult(context: "idle", label: "", items: []), false)
                }
                var providerPayload: [String: Any] = ["activeTranslation": trRaw]
                if let firstVerseTextSnap {
                    providerPayload["verseText"] = firstVerseTextSnap
                }
                if !verseTextsSnap.isEmpty {
                    providerPayload["verseTexts"] = verseTextsSnap
                }
                if !xrefsSnap.isEmpty {
                    providerPayload["xrefs"] = xrefsSnap.map { row -> [String: Any] in
                        var dict: [String: Any] = ["ref": row.ref, "source": row.source]
                        if let v = row.votes { dict["votes"] = v }
                        if row.verseHits > 1 { dict["verseHits"] = row.verseHits }
                        return dict
                    }
                }
                if isSearchPackLoaded {
                    InterleafFFI.ensureCorpusSynced(versesSnap, corpusRevision: corpusRevSnap)
                }
                let res = InterleafFFI.completeLeaf(
                    mode: "script",
                    text: activeText,
                    cursor: cursor,
                    manual: isBlankActiveLine,
                    scope: scopeStr,
                    currentChapter: chapterSnap,
                    todayIso: todaySnap,
                    activeActor: actorSnap,
                    source: sourceSnap,
                    provider: providerPayload
                )
                let canStamp: Bool = {
                    guard !activeText.isEmpty,
                          !res.items.contains(where: { $0.label == "today" }) else {
                        return false
                    }
                    if let hd = headerDateSnap, !hd.isEmpty {
                        let rawLines = activeText.split(separator: "\n", omittingEmptySubsequences: false)
                        let idx = activeSliceLine - 1
                        guard idx >= 0 && idx < rawLines.count,
                              rawLines[idx].trimmingCharacters(in: .whitespaces).hasPrefix(":::") else {
                            return false
                        }
                    }
                    return LeafMutations.batchApplyLines(
                        source: activeText,
                        lines: [activeSliceLine],
                        action: "stampDate",
                        value: todaySnap,
                        actor: actorSnap,
                        date: todaySnap
                    ) != activeText
                }()
                return (ref, url, res, canStamp)
            }.value
            guard !Task.isCancelled else { return }
            cachedCursorRef = refHit
            cachedCursorURL = urlHit
            cachedIntelliSense = compRes
            cachedCanStampToday = stampable
        }
    }

    private func scheduleFormatCheck(immediate: Bool) {
        formatCheckTask?.cancel()
        guard store.isRawEditable else {
            needsFormat = false
            hasScopedConvertDrafts = false
            return
        }
        let src = store.activeRawSource
        let mode = store.orderMode
        let scopeKey = currentScopeKey()
        let isAll = store.rawScope == .all
        let activeSlice = isAll ? src : chapterDraft
        let hasErrors = store.activeRawDocument.diagnostics.contains(where: { $0.severity == "error" })
        formatCheckTask = Task {
            if !immediate {
                try? await Task.sleep(for: .milliseconds(250))
            }
            guard !Task.isCancelled else { return }
            let (dirty, hasDrafts) = await Task.detached(priority: .utility) { () -> (Bool, Bool) in
                if isAll {
                    let preserveLines = hasErrors || ReaderStore.hasEmptyRefBlock(src)
                    return (
                        ReaderStore.computeNeedsCanonicalFormat(source: src, mode: mode, preserveLines: preserveLines),
                        false
                    )
                }
                guard !activeSlice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    return (false, false)
                }
                let fmt = LeafMutations.formatScopedScript(fullSource: src, sliceText: activeSlice, mode: mode)
                return (fmt.changed, fmt.hasConvertDrafts)
            }.value
            guard !Task.isCancelled else { return }
            await MainActor.run {
                if store.activeRawSource == src
                    && store.orderMode == mode
                    && currentScopeKey() == scopeKey
                    && (isAll || chapterDraft == activeSlice)
                {
                    needsFormat = dirty
                    hasScopedConvertDrafts = hasDrafts
                }
            }
        }
    }

    private func currentActiveText() -> String {
        if !store.isRawEditable {
            let params = activeScopeParams()
            return store.composeActiveRawSlice(scopeKind: params?.kind, scopeRef: params?.ref).text
        }
        return store.rawScope == .all ? store.activeRawSource : chapterDraft
    }

    private func activeScopeParams() -> (kind: String, ref: String)? {
        let rawChapter = store.effectiveRawChapter
        switch store.rawScope {
        case .all:
            return nil
        case .chapter:
            return ("chapter", rawChapter)
        case .book:
            return ("book", rawChapter)
        case .view:
            guard let q = store.activeSavedView?.query.trimmingCharacters(in: .whitespacesAndNewlines),
                  !q.isEmpty else { return nil }
            return ("query", q)
        }
    }

    private func currentScopeKey() -> String {
        let targetId = store.rawEditTargetId ?? "__primary__"
        guard let params = activeScopeParams() else { return "\(targetId):all" }
        return "\(targetId):\(params.kind):\(params.ref):\(store.translation.rawValue)"
    }

    private var liveCursorUTF16: Int {
        editorBridge.currentCursorUTF16 ?? cursorUTF16
    }

    private func selectScope(_ scope: RawScope) {
        guard store.rawScope != scope else { return }
        store.recordCanonicalCursorIfActive(liveCursorUTF16)
        InterleafHaptics.select()
        dockHidden = false
        withAnimation(InterleafMotion.snap) {
            store.rawScope = scope
        }
        if scope != .view {
            store.activeViewId = nil
        }
        syncChapterDraft(force: true)
        updateFindOrScrollAfterScopeChange()
    }

    private func selectSavedView(_ view: SavedQueryView) {
        store.recordCanonicalCursorIfActive(liveCursorUTF16)
        InterleafHaptics.select()
        dockHidden = false
        store.activeViewId = view.id
        store.rawScope = .view
        syncChapterDraft(force: true)
        updateFindOrScrollAfterScopeChange()
    }

    private func updateFindOrScrollAfterScopeChange() {
        if findOpen && !findQuery.isEmpty {
            findActiveIndex = 0
            findNotice = nil
            let nextText = currentActiveText()
            let res = ScriptFindReplaceEngine.findAll(
                in: nextText,
                query: findQuery,
                caseSensitive: findCaseSensitive,
                wholeWord: findWholeWord,
                useRegex: findUseRegex
            )
            editorBridge.pendingScrollSelect = false
            editorBridge.pendingScrollRange = res.matches.first
        } else {
            jumpForOrderMode(store.orderMode)
        }
    }

    private func commitScopedDraft(_ draft: String, params: (kind: String, ref: String)) {
        if params.kind == "query" {
            InterleafFFI.ensureCorpusSynced(store.corpus.verses, corpusRevision: store.corpus.revision)
        }
        let base = chapterBaseSource.isEmpty
            ? LeafMutations.spliceScopedScript(
                fullSource: store.activeRawSource,
                scopeKind: params.kind,
                scopeRef: params.ref,
                editedText: "",
                translation: store.translation
            )
            : chapterBaseSource
        chapterBaseSource = base
        let spliced = LeafMutations.spliceScopedScript(
            fullSource: base,
            scopeKind: params.kind,
            scopeRef: params.ref,
            editedText: draft,
            translation: store.translation
        )
        editorBridge.lastLocalSource = spliced
        lastSyncedSource = spliced
        store.setActiveRawSource(spliced)
        let slice = LeafMutations.extractScopedScriptSlice(
            source: spliced,
            scopeKind: params.kind,
            scopeRef: params.ref,
            translation: store.translation
        )
        chapterLineMap = slice.lineMap
        sliceBlockCount = slice.blockCount
        scheduleFormatCheck(immediate: false)
    }

    private func flushPendingScopedSplice() {
        scopedSpliceTask?.cancel()
        scopedSpliceTask = nil
        guard let draft = pendingScopedDraft else { return }
        pendingScopedDraft = nil
        guard store.isRawEditable, let params = activeScopeParams() else { return }
        commitScopedDraft(draft, params: params)
    }

    private var activeTextBinding: Binding<String> {
        Binding(
            get: {
                currentActiveText()
            },
            set: { newValue in
                guard store.isRawEditable else { return }
                jumpedDiagLine = nil
                if let typedRef = Self.enclosingRefAtCursor(in: newValue, cursorUTF16: liveCursorUTF16) {
                    lastTypedRef = typedRef
                }
                guard let params = activeScopeParams() else {
                    scopedSpliceTask?.cancel()
                    scopedSpliceTask = nil
                    pendingScopedDraft = nil
                    editorBridge.lastLocalSource = newValue
                    lastSyncedSource = newValue
                    store.setActiveRawSource(newValue)
                    return
                }
                chapterDraft = newValue
                pendingScopedDraft = newValue
                scopedSpliceTask?.cancel()
                scopedSpliceTask = Task {
                    try? await Task.sleep(for: .milliseconds(140))
                    guard !Task.isCancelled else { return }
                    await MainActor.run {
                        guard pendingScopedDraft == newValue,
                              store.isRawEditable,
                              let currentParams = activeScopeParams(),
                              currentParams.kind == params.kind && currentParams.ref == params.ref
                        else { return }
                        pendingScopedDraft = nil
                        scopedSpliceTask = nil
                        commitScopedDraft(newValue, params: currentParams)
                    }
                }
            }
        )
    }

    private func syncChapterDraft(force: Bool) {
        scopedSpliceTask?.cancel()
        scopedSpliceTask = nil
        pendingScopedDraft = nil
        if !store.isRawEditable {
            let params = activeScopeParams()
            let composed = store.composeActiveRawSlice(scopeKind: params?.kind, scopeRef: params?.ref)
            chapterDraft = composed.text
            chapterLineMap = []
            sliceBlockCount = composed.blockCount
            chapterBaseSource = ""
            hasScopedConvertDrafts = false
            lastSyncedScopeKey = "composed:\(currentScopeKey()):\(store.workspaceRevision):\(store.orderMode.rawValue)"
            return
        }
        let scopeKey = currentScopeKey()
        let activeFull = store.activeRawSource
        if force || scopeKey != lastSyncedScopeKey || activeFull != lastSyncedSource {
            if let params = activeScopeParams() {
                if params.kind == "query" {
                    InterleafFFI.ensureCorpusSynced(store.corpus.verses, corpusRevision: store.corpus.revision)
                }
                let slice = LeafMutations.extractScopedScriptSlice(
                    source: activeFull,
                    scopeKind: params.kind,
                    scopeRef: params.ref,
                    translation: store.translation
                )
                chapterDraft = slice.text
                chapterLineMap = slice.lineMap
                sliceBlockCount = slice.blockCount
                chapterBaseSource = LeafMutations.spliceScopedScript(
                    fullSource: activeFull,
                    scopeKind: params.kind,
                    scopeRef: params.ref,
                    editedText: "",
                    translation: store.translation
                )
                hasScopedConvertDrafts = slice.text.contains(":::") && ReaderStore.hasConvertDrafts(in: slice.text)
            } else {
                chapterDraft = ""
                chapterLineMap = []
                sliceBlockCount = 0
                chapterBaseSource = ""
                hasScopedConvertDrafts = false
            }
            editorBridge.lastLocalSource = activeFull
            lastSyncedSource = activeFull
            lastSyncedScopeKey = scopeKey
        }
    }

    private func jumpForOrderMode(_ mode: OrderMode) {
        let text = currentActiveText()
        let landing = store.resolveRawLanding(
            scope: store.rawScope,
            mode: mode,
            activeText: text
        )
        switch landing {
        case .bottom(let end):
            cursorUTF16 = end
            editorBridge.requestScrollToBottom()
        case .recent(let loc):
            cursorUTF16 = loc
            editorBridge.requestScrollToRecent(loc)
        case .cursor(let loc):
            cursorUTF16 = loc
            editorBridge.requestScrollToCursor(loc)
        case .top:
            cursorUTF16 = 0
            editorBridge.requestScrollToTop()
        }
    }

    static func enclosingRefAtCursor(in text: String, cursorUTF16: Int) -> String? {
        guard !text.isEmpty else { return nil }
        let ns = text as NSString
        let clamped = max(0, min(cursorUTF16, ns.length))
        let lineRange = ns.lineRange(for: NSRange(location: clamped, length: 0))
        let upToEnd = ns.substring(to: min(ns.length, lineRange.location + lineRange.length))
        let lines = upToEnd.components(separatedBy: "\n")
        for rawLine in lines.reversed() {
            let clean = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
            let trimmed = clean.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
            let isTopLevel = !clean.hasPrefix(" ") && !clean.hasPrefix("\t")
            if !isTopLevel { continue }
            if trimmed.hasPrefix("@") {
                let token = String(trimmed.dropFirst().split(whereSeparator: { $0.isWhitespace }).first ?? "")
                return InterleafFFI.parseRef(token)?.canonical
            }
            let lower = trimmed.lowercased()
            if lower.hasPrefix(":::")
                || lower.hasPrefix("rule ")
                || lower.hasPrefix("chain ")
                || lower.hasPrefix("title ")
                || lower.hasPrefix("v11n ")
                || lower.hasPrefix("by ")
                || lower.hasPrefix("date ")
            {
                return nil
            }
        }
        return nil
    }

    static func refBlockLocation(in text: String, canonicalRef: String) -> (line: Int, blockEndUTF16: Int)? {
        guard !text.isEmpty, !canonicalRef.isEmpty else { return nil }
        let lines = text.components(separatedBy: "\n")
        var offset = 0
        var matchLine: Int? = nil
        var lastBodyEnd = 0
        for (idx, raw) in lines.enumerated() {
            let clean = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
            let trimmed = clean.trimmingCharacters(in: .whitespaces)
            let rawLen = (raw as NSString).length
            let cleanLen = (clean as NSString).length
            let lineEnd = offset + cleanLen
            let isTopLevel = !clean.isEmpty && !clean.hasPrefix(" ") && !clean.hasPrefix("\t")
            if matchLine != nil {
                if isTopLevel && !trimmed.hasPrefix("#") && !trimmed.hasPrefix("- ") && !trimmed.hasPrefix("-\t") {
                    break
                }
                if !trimmed.isEmpty {
                    lastBodyEnd = lineEnd
                }
            } else if isTopLevel && trimmed.hasPrefix("@") {
                let token = String(trimmed.dropFirst().split(whereSeparator: { $0.isWhitespace }).first ?? "")
                if InterleafFFI.parseRef(token)?.canonical == canonicalRef {
                    matchLine = idx + 1
                    lastBodyEnd = lineEnd
                }
            }
            offset += rawLen + 1
        }
        if let line = matchLine {
            return (line: line, blockEndUTF16: lastBodyEnd)
        }
        return nil
    }

    private func resolvedActiveFullLine(in activeText: String) -> Int? {
        let activeFull = store.activeRawSource
        return Self.resolveActiveFullLine(
            activeText: activeText,
            cursorUTF16: cursorUTF16,
            isAllScope: store.rawScope == .all,
            chapterLineMap: activeScopeParams() != nil ? chapterLineMap : [],
            chapterBaseSource: chapterBaseSource,
            fullSource: activeFull
        )
    }

    static func resolveActiveFullLine(
        activeText: String,
        cursorUTF16: Int,
        isAllScope: Bool,
        chapterLineMap: [Int?],
        chapterBaseSource: String = "",
        fullSource: String = ""
    ) -> Int? {
        let ns = activeText as NSString
        let clamped = max(0, min(cursorUTF16, ns.length))
        let prefix = ns.substring(to: clamped)
        let localLine = prefix.reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
        if isAllScope {
            return localLine
        }
        // Account for leading blank lines in chapterDraft that `splice_scoped_script` trims
        let draftLines = activeText.split(separator: "\n", omittingEmptySubsequences: false)
        let leadingBlankLines = draftLines
            .prefix(while: { $0.trimmingCharacters(in: .whitespaces).isEmpty })
            .count
        let idx = localLine - 1 - leadingBlankLines
        if idx >= 0 && idx < chapterLineMap.count, let mapped = chapterLineMap[idx] {
            return mapped
        }
        // Fallback when the actively typed line isn't yet recognized as belonging to the chapter
        // (e.g., mid-typing `@GEN.2.` or a bare keyword before `@GEN.2`): find where `spliceChapterScript`
        // placed the trimmed draft inside `fullSource`.
        guard idx >= 0, !fullSource.isEmpty else { return nil }
        let trimmedDraft = activeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedDraft.isEmpty else { return nil }
        let baseLines = chapterBaseSource.split(separator: "\n", omittingEmptySubsequences: false)
        let fullLines = fullSource.split(separator: "\n", omittingEmptySubsequences: false)
        var diffIdx = 0
        while diffIdx < baseLines.count && diffIdx < fullLines.count && baseLines[diffIdx] == fullLines[diffIdx] {
            diffIdx += 1
        }
        let firstTrimmedLine = trimmedDraft.split(separator: "\n", omittingEmptySubsequences: false).first ?? ""
        while diffIdx < fullLines.count
            && fullLines[diffIdx].trimmingCharacters(in: .whitespaces).isEmpty
            && !firstTrimmedLine.trimmingCharacters(in: .whitespaces).isEmpty {
            diffIdx += 1
        }
        let fullLine = diffIdx + 1 + idx
        return fullLine <= fullLines.count ? fullLine : nil
    }

    static func lineRange(forOneBasedLine line: Int, in text: String) -> NSRange {
        let ns = text as NSString
        let target = max(1, line)
        var curLine = 1
        var pos = 0
        while curLine < target && pos < ns.length {
            let searchRange = NSRange(location: pos, length: ns.length - pos)
            let nl = ns.range(of: "\n", options: [], range: searchRange)
            if nl.location == NSNotFound {
                return NSRange(location: ns.length, length: 0)
            }
            pos = nl.location + 1
            curLine += 1
        }
        if pos >= ns.length {
            return NSRange(location: ns.length, length: 0)
        }
        let rest = NSRange(location: pos, length: ns.length - pos)
        let nl = ns.range(of: "\n", options: [], range: rest)
        let lineLen = nl.location == NSNotFound ? (ns.length - pos) : (nl.location - pos)
        return NSRange(location: pos, length: max(0, lineLen))
    }

    nonisolated static func filteredVisibleDiagnostics(
        _ diags: [Diagnostic],
        activeFullLine: Int?,
        isEditing: Bool,
        jumpedLine: Int?
    ) -> [Diagnostic] {
        var seenE018Lines = Set<Int>()
        return diags.filter { d in
            // Closed draft blocks are signaled solely by the toolbar Convert button (not a syntax suggestion).
            if d.code == "W007" {
                return false
            }
            if isEditing, let active = activeFullLine, jumpedLine != d.line {
                if d.line == active {
                    return false
                }
                // Stay quiet while typing inside an unclosed draft fence.
                if d.code == "E017", d.message.localizedCaseInsensitiveContains("fenced draft block"), active >= d.line {
                    return false
                }
            }
            if d.code == "E018" {
                if seenE018Lines.contains(d.line) { return false }
                seenE018Lines.insert(d.line)
            }
            return true
        }
    }

    static func steppedDiagnosticIndex(current: Int, delta: Int, count: Int) -> Int {
        guard count > 1 else { return 0 }
        let clamped = max(0, min(current, count - 1))
        return ((clamped + delta) % count + count) % count
    }

    private func jumpToScriptLine(_ fullLine: Int) {
        let targetFull = max(1, fullLine)
        jumpedDiagLine = targetFull
        InterleafHaptics.tap()
        let activeFull = store.activeRawSource
        if let params = activeScopeParams() {
            let lineMap: [Int?]
            if chapterLineMap.isEmpty {
                if params.kind == "query" {
                    InterleafFFI.ensureCorpusSynced(store.corpus.verses, corpusRevision: store.corpus.revision)
                }
                lineMap = LeafMutations.extractScopedScriptSlice(
                    source: activeFull,
                    scopeKind: params.kind,
                    scopeRef: params.ref,
                    translation: store.translation
                ).lineMap
            } else {
                lineMap = chapterLineMap
            }
            if let sliceIdx = lineMap.firstIndex(of: targetFull) {
                let range = Self.lineRange(forOneBasedLine: sliceIdx + 1, in: chapterDraft)
                editorBridge.scrollToRange(range, select: true)
                return
            }
            let fullRange = Self.lineRange(forOneBasedLine: targetFull, in: activeFull)
            editorBridge.pendingScrollSelect = true
            editorBridge.pendingScrollRange = fullRange
            store.activeViewId = nil
            store.rawScope = .all
            return
        }
        let range = Self.lineRange(forOneBasedLine: targetFull, in: activeFull)
        editorBridge.scrollToRange(range, select: true)
    }

    @ViewBuilder
    private func diagnosticRow(_ d: Diagnostic, palette p: ThemePalette) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Button {
                jumpToScriptLine(d.line)
            } label: {
                Text("L\(d.line)")
                    .font(InterleafFonts.mono(11, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(d.severity == "error" ? p.accent : p.guide)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2.5)
                    .background(
                        d.severity == "error" ? p.accentSoft : p.guideSoft,
                        in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Jump to line \(d.line)")

            Text(d.message)
                .font(InterleafFonts.ui(12.5))
                .foregroundStyle(p.inkSoft)
                .fixedSize(horizontal: false, vertical: true)

            Spacer(minLength: 4)

            if let fix = d.fixLabel {
                let isConvertFix = d.code == "W007"
                Button {
                    if isConvertFix {
                        applyConvertPreservingPosition()
                    } else {
                        store.applyDiagnosticFix(d)
                        syncChapterDraft(force: true)
                    }
                } label: {
                    Image(systemName: isConvertFix ? "arrow.right" : "checkmark")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(isConvertFix ? p.ai : p.accentInk)
                        .frame(width: 32, height: 32)
                        .background(isConvertFix ? p.aiSoft : p.accentSoft, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(fix)
            }
        }
        .padding(10)
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func diagnosticsTray(diags: [Diagnostic], palette p: ThemePalette) -> some View {
        let total = diags.count
        let safeIdx = total > 0 ? max(0, min(guideActiveIndex, total - 1)) : 0
        let showOneByOne = !guideShowAll && total > 1

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "info.circle")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(p.guide)
                Text(guideShowAll && total > 1 ? "Suggestions (\(total))" : "Syntax suggestions")
                    .font(InterleafFonts.ui(12.5, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)

                Spacer(minLength: 4)

                if showOneByOne {
                    HStack(spacing: 2) {
                        Button {
                            InterleafHaptics.tap()
                            guideActiveIndex = Self.steppedDiagnosticIndex(current: safeIdx, delta: -1, count: total)
                        } label: {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(p.cardBorder, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Previous suggestion")

                        Text("\(safeIdx + 1)/\(total)")
                            .font(InterleafFonts.mono(11, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(p.inkSoft)
                            .padding(.horizontal, 4)

                        Button {
                            InterleafHaptics.tap()
                            guideActiveIndex = Self.steppedDiagnosticIndex(current: safeIdx, delta: 1, count: total)
                        } label: {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .frame(width: 26, height: 26)
                                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(p.cardBorder, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Next suggestion")
                    }
                }

                if total > 1 {
                    Button(guideShowAll ? "One" : "All") {
                        InterleafHaptics.select()
                        withAnimation(InterleafMotion.snap) {
                            guideShowAll.toggle()
                        }
                    }
                    .font(InterleafFonts.ui(11.5, weight: .semibold))
                    .foregroundStyle(p.inkSoft)
                    .padding(.horizontal, 7)
                    .frame(height: 26)
                    .background(p.hover, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .buttonStyle(.plain)
                    .accessibilityLabel(guideShowAll ? "Show one suggestion at a time" : "Show all suggestions")
                }

                if store.rawScope != .all {
                    Button("Full file") {
                        selectScope(.all)
                    }
                    .font(InterleafFonts.ui(11.5, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                    .buttonStyle(.plain)
                }
            }

            if showOneByOne {
                diagnosticRow(diags[safeIdx], palette: p)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(diags) { d in
                            diagnosticRow(d, palette: p)
                        }
                    }
                }
                .frame(maxHeight: keyboardVisible ? 120 : 205)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, keyboardVisible ? 10 : 86)
        .background(p.subtle)
        .overlay(alignment: .top) {
            Rectangle().fill(p.border).frame(height: 1)
        }
    }

    @ViewBuilder
    private func rawFindReplaceBar(
        palette p: ThemePalette,
        activeText: String,
        result: ScriptFindResult,
        activeIdx: Int
    ) -> some View {
        let count = result.matches.count
        let statusText: String = {
            if result.error != nil { return "Regex err" }
            if findQuery.isEmpty { return "" }
            if count == 0 { return "0" }
            return "\(activeIdx + 1)/\(count)"
        }()

        let canReplace = store.isRawEditable
        let showReplace = canReplace && findReplaceExpanded

        HStack(alignment: .top, spacing: 6) {
            if canReplace {
                Button {
                    InterleafHaptics.tap()
                    findReplaceExpanded.toggle()
                } label: {
                    Image(systemName: showReplace ? "chevron.down" : "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(p.inkSoft)
                        .frame(width: 28, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(showReplace ? "Hide replace" : "Show replace")
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    HStack(spacing: 4) {
                        RawFindTextField(
                            placeholder: "Find (e.g. human:reader)",
                            text: $findQuery,
                            focusToken: findQueryFocusToken,
                            blurToken: findBlurToken,
                            returnKeyType: .search,
                            palette: p,
                            accessibilityLabel: "Find in script",
                            onFocusChange: { focused in
                                if focused {
                                    activeFindField = .query
                                } else if activeFindField == .query {
                                    activeFindField = nil
                                }
                            },
                            onSubmit: {
                                stepFindMatch(delta: 1, matches: result.matches)
                            },
                            onEscape: {
                                closeFindBar()
                            }
                        )
                        .frame(maxWidth: .infinity, minHeight: 30, maxHeight: 32)
                        .onChange(of: findQuery) { _, _ in
                            findActiveIndex = 0
                            findNotice = nil
                            scrollToFirstMatchIfNeeded(in: activeText)
                        }

                        findOptionChip("Aa", isOn: findCaseSensitive, palette: p, label: "Match case") {
                            findCaseSensitive.toggle()
                            findActiveIndex = 0
                            findNotice = nil
                            scrollToFirstMatchIfNeeded(in: activeText)
                        }
                        findOptionChip("ab", isOn: findWholeWord, palette: p, label: "Whole word") {
                            findWholeWord.toggle()
                            findActiveIndex = 0
                            findNotice = nil
                            scrollToFirstMatchIfNeeded(in: activeText)
                        }
                        findOptionChip(".*", isOn: findUseRegex, palette: p, label: "Use regular expression") {
                            findUseRegex.toggle()
                            findActiveIndex = 0
                            findNotice = nil
                            scrollToFirstMatchIfNeeded(in: activeText)
                        }
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 32)
                    .background(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(p.bg)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                activeFindField = .query
                                findQueryFocusToken += 1
                            }
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(result.error != nil ? p.accent : p.borderStrong, lineWidth: 1)
                            .allowsHitTesting(false)
                    )

                    if !statusText.isEmpty {
                        Text(statusText)
                            .font(InterleafFonts.mono(11, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(result.error != nil || count == 0 ? p.accent : p.inkSoft)
                            .lineLimit(1)
                            .fixedSize()
                    }

                    Button {
                        stepFindMatch(delta: -1, matches: result.matches)
                    } label: {
                        Image(systemName: "chevron.up")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(count > 0 ? p.ink : p.inkFaint)
                            .frame(width: 28, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(count == 0)

                    Button {
                        stepFindMatch(delta: 1, matches: result.matches)
                    } label: {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(count > 0 ? p.ink : p.inkFaint)
                            .frame(width: 28, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(count == 0)
                }

                if showReplace {
                    HStack(spacing: 6) {
                        RawFindTextField(
                            placeholder: findUseRegex ? "Replace ($1, \\n)" : "Replace (e.g. human:dylan)",
                            text: $findReplace,
                            focusToken: findReplaceFocusToken,
                            blurToken: findBlurToken,
                            returnKeyType: .done,
                            palette: p,
                            accessibilityLabel: "Replacement text",
                            onFocusChange: { focused in
                                if focused {
                                    activeFindField = .replace
                                } else if activeFindField == .replace {
                                    activeFindField = nil
                                }
                            },
                            onSubmit: {
                                replaceCurrentMatch(in: activeText, matches: result.matches, activeIdx: activeIdx)
                            },
                            onEscape: {
                                closeFindBar()
                            }
                        )
                        .frame(maxWidth: .infinity, minHeight: 30, maxHeight: 32)
                        .padding(.horizontal, 8)
                        .frame(height: 32)
                        .background(
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .fill(p.bg)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    activeFindField = .replace
                                    findReplaceFocusToken += 1
                                }
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .stroke(p.borderStrong, lineWidth: 1)
                                .allowsHitTesting(false)
                        )
                        .onChange(of: findReplace) { _, _ in findNotice = nil }

                        Button {
                            replaceCurrentMatch(in: activeText, matches: result.matches, activeIdx: activeIdx)
                        } label: {
                            Text("Replace")
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .foregroundStyle(p.ink)
                                .padding(.horizontal, 10)
                                .frame(height: 32)
                                .background(p.bg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(p.borderStrong, lineWidth: 1)
                                )
                                .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(count == 0 || result.error != nil)
                        .opacity(count == 0 || result.error != nil ? 0.4 : 1)

                        Button {
                            replaceAllInActiveScope(activeText)
                        } label: {
                            Text(count > 0 ? "All (\(count))" : "All")
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .monospacedDigit()
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .foregroundStyle(p.bg)
                                .padding(.horizontal, 10)
                                .frame(height: 32)
                                .background(p.accent, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(count == 0 || result.error != nil)
                        .opacity(count == 0 || result.error != nil ? 0.4 : 1)
                    }
                }

                if let notice = findNotice {
                    Text(notice)
                        .font(InterleafFonts.ui(11.5, weight: .medium))
                        .foregroundStyle(p.ok)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: isSplitMode ? .infinity : (InterleafPlatform.isDesktopSheet(horizontalSizeClass: horizontalSizeClass, verticalSizeClass: verticalSizeClass) ? 760 : .infinity))
        .frame(maxWidth: .infinity)
        .background(p.subtle)
        .onAppear {
            if findQueryFocusToken == 0 && findReplaceFocusToken == 0 {
                activeFindField = .query
                findQueryFocusToken += 1
            }
            if !findQuery.isEmpty, !result.matches.isEmpty {
                let target = result.matches[activeIdx]
                if editorBridge.coordinator?.textView?.text != activeText {
                    editorBridge.pendingScrollSelect = false
                    editorBridge.pendingScrollRange = target
                } else {
                    DispatchQueue.main.async {
                        editorBridge.scrollToRange(target, select: false)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func findOptionChip(
        _ title: String,
        isOn: Bool,
        palette p: ThemePalette,
        label: String,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            InterleafHaptics.select()
            action()
        } label: {
            Text(title)
                .font(InterleafFonts.mono(11, weight: .semibold))
                .foregroundStyle(isOn ? p.accentInk : p.inkSoft)
                .padding(.horizontal, 5)
                .frame(minWidth: 24, minHeight: 26)
                .background(
                    isOn ? p.accentSoft : Color.clear,
                    in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                        .stroke(isOn ? p.accent.opacity(0.65) : Color.clear, lineWidth: 1)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func scrollToFirstMatchIfNeeded(in activeText: String) {
        guard findOpen, !findQuery.isEmpty else { return }
        let res = ScriptFindReplaceEngine.findAll(
            in: activeText,
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        )
        if let first = res.matches.first {
            if editorBridge.coordinator?.textView?.text != activeText {
                editorBridge.pendingScrollSelect = false
                editorBridge.pendingScrollRange = first
            } else {
                editorBridge.scrollToRange(first, select: false)
            }
        }
    }

    private func stepFindMatch(delta: Int, matches: [NSRange]) {
        guard !matches.isEmpty else { return }
        InterleafHaptics.tap()
        let next = ((findActiveIndex + delta) % matches.count + matches.count) % matches.count
        findActiveIndex = next
        editorBridge.scrollToRange(matches[next], select: false)
    }

    private func applyReplacedText(
        _ updated: String,
        findMatches: [NSRange],
        findActiveIndex nextIdx: Int,
        scrollTo targetRange: NSRange?
    ) {
        if !store.isAccountWorkspace {
            store.presetId = "saved"
        }
        editorBridge.applyProgrammaticReplacement(
            updated,
            palette: store.palette,
            findMatches: findMatches,
            findActiveIndex: nextIdx,
            scrollTo: targetRange
        )
        if store.rawScope == .all {
            store.setActiveRawSource(updated)
            syncChapterDraft(force: true)
        } else if let params = activeScopeParams() {
            scopedSpliceTask?.cancel()
            scopedSpliceTask = nil
            pendingScopedDraft = nil
            chapterDraft = updated
            commitScopedDraft(updated, params: params)
        }
        refreshFindResult()
    }

    private func replaceCurrentMatch(in activeText: String, matches: [NSRange], activeIdx: Int) {
        guard !matches.isEmpty, activeIdx < matches.count else { return }
        guard let updated = ScriptFindReplaceEngine.replaceMatch(
            in: activeText,
            at: matches[activeIdx],
            replacement: findReplace,
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        ) else { return }
        let remaining = ScriptFindReplaceEngine.findAll(
            in: updated,
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        ).matches
        let nextIdx: Int
        let scrollTarget: NSRange?
        if remaining.isEmpty {
            nextIdx = 0
            findActiveIndex = 0
            findNotice = "Replaced last match"
            scrollTarget = nil
        } else {
            nextIdx = activeIdx < remaining.count ? activeIdx : 0
            findActiveIndex = nextIdx
            scrollTarget = remaining[nextIdx]
        }
        applyReplacedText(
            updated,
            findMatches: remaining,
            findActiveIndex: nextIdx,
            scrollTo: scrollTarget
        )
        InterleafHaptics.tap()
    }

    private func replaceAllInActiveScope(_ activeText: String) {
        let res = ScriptFindReplaceEngine.replaceAll(
            in: activeText,
            query: findQuery,
            replacement: findReplace,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        )
        guard res.error == nil, res.count > 0 else { return }
        let remaining = ScriptFindReplaceEngine.findAll(
            in: res.text,
            query: findQuery,
            caseSensitive: findCaseSensitive,
            wholeWord: findWholeWord,
            useRegex: findUseRegex
        ).matches
        findActiveIndex = 0
        applyReplacedText(
            res.text,
            findMatches: remaining,
            findActiveIndex: 0,
            scrollTo: nil
        )
        let scopeSuffix: String = {
            switch store.rawScope {
            case .chapter: return " in chapter"
            case .book: return " in book"
            case .view: return " in view"
            case .all: return ""
            }
        }()
        findNotice = "Replaced \(res.count) occurrence\(res.count == 1 ? "" : "s")\(scopeSuffix)"
        InterleafHaptics.success()
    }
}

/// Direct imperative bridge from keyword rail taps into `LeafSyntaxEditor.Coordinator`,
/// avoiding synchronous `@State` mutations inside `updateUIView` and preventing trimmed chapter-splice echoes.
@MainActor
final class LeafEditorBridge {
    enum PendingEdgeScroll {
        case bottom
        case top
        case recent(Int)
        case cursor(Int)
    }

    weak var coordinator: LeafSyntaxEditor.Coordinator?
    var lastLocalSource: String = ""
    var pendingScrollRange: NSRange? = nil
    var pendingScrollSelect: Bool = false
    var pendingEdgeScroll: PendingEdgeScroll? = nil

    var currentCursorUTF16: Int? {
        coordinator?.textView?.selectedRange.location
    }

    var isEditing: Bool {
        coordinator?.textView?.isFirstResponder == true
    }

    func resignFirstResponder() {
        if let tv = coordinator?.textView, tv.isFirstResponder {
            tv.resignFirstResponder()
        }
    }

    func consumePendingScroll() -> (range: NSRange, select: Bool)? {
        guard let range = pendingScrollRange else { return nil }
        let select = pendingScrollSelect
        pendingScrollRange = nil
        pendingScrollSelect = false
        return (range, select)
    }

    /// Replaces the full buffer via `UITextInput.replace(_:withText:)` so Find/Replace edits
    /// register on UIKit's native UndoManager, preserve syntax + find highlights, and scroll cleanly.
    func applyProgrammaticReplacement(
        _ updated: String,
        palette: ThemePalette,
        findMatches: [NSRange],
        findActiveIndex: Int,
        scrollTo targetRange: NSRange?
    ) {
        pendingScrollRange = nil
        pendingScrollSelect = false
        guard let coordinator, let tv = coordinator.textView else {
            if let targetRange {
                pendingScrollRange = targetRange
                pendingScrollSelect = false
            }
            return
        }
        let savedOffset = tv.contentOffset
        let prevSel = tv.selectedRange
        coordinator.isUpdating = true
        if let fullRange = tv.textRange(from: tv.beginningOfDocument, to: tv.endOfDocument) {
            tv.replace(fullRange, withText: updated)
        } else {
            tv.text = updated
        }
        LeafHighlighter.applyHighlightingInPlace(
            to: tv.textStorage,
            range: nil,
            palette: palette,
            fontSize: 14.5
        )
        coordinator.lastFindSignature = nil
        coordinator.applyFindHighlights(
            in: tv,
            matches: findMatches,
            activeIndex: findActiveIndex,
            palette: palette
        )
        tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
        let maxLen = (tv.text as NSString).length
        tv.selectedRange = NSRange(location: min(prevSel.location, maxLen), length: 0)
        coordinator.lastSyncedText = updated
        coordinator.lastIsDark = palette.isDark
        coordinator.isUpdating = false

        if let targetRange {
            scrollToRange(targetRange, select: false, animated: true)
        } else {
            if let tlm = tv.textLayoutManager {
                tlm.ensureLayout(for: tlm.documentRange)
                tv.layoutIfNeeded()
                let usageH = tlm.usageBoundsForTextContainer.height
                let fullContentH = max(
                    tv.contentSize.height,
                    usageH + tv.textContainerInset.top + tv.textContainerInset.bottom
                )
                if fullContentH > tv.contentSize.height + 1 {
                    tv.contentSize = CGSize(width: tv.contentSize.width, height: fullContentH)
                }
                let minY = -tv.adjustedContentInset.top
                let maxY = max(minY, fullContentH + tv.adjustedContentInset.bottom - tv.bounds.height)
                let clampedY = max(minY, min(maxY, savedOffset.y))
                tv.setContentOffset(CGPoint(x: savedOffset.x, y: clampedY), animated: false)
            } else {
                tv.setContentOffset(savedOffset, animated: false)
            }
        }
    }

    func requestScrollToBottom() {
        pendingScrollRange = nil
        pendingEdgeScroll = .bottom
        DispatchQueue.main.async { [weak self] in
            self?.flushPendingEdgeScrollIfReady(animated: false)
        }
    }

    func requestScrollToTop() {
        pendingScrollRange = nil
        pendingEdgeScroll = .top
        DispatchQueue.main.async { [weak self] in
            self?.flushPendingEdgeScrollIfReady(animated: false)
        }
    }

    func requestScrollToCursor(_ utf16Offset: Int) {
        pendingScrollRange = nil
        pendingEdgeScroll = .cursor(max(0, utf16Offset))
        DispatchQueue.main.async { [weak self] in
            self?.flushPendingEdgeScrollIfReady(animated: false)
        }
    }

    func requestScrollToRecent(_ utf16Offset: Int) {
        pendingScrollRange = nil
        pendingEdgeScroll = .recent(max(0, utf16Offset))
        DispatchQueue.main.async { [weak self] in
            self?.flushPendingEdgeScrollIfReady(animated: false)
        }
    }

    func flushPendingEdgeScrollIfReady(animated: Bool = false) {
        guard let edge = pendingEdgeScroll, let tv = coordinator?.textView, tv.bounds.height > 0 else {
            return
        }
        pendingEdgeScroll = nil
        switch edge {
        case .bottom:
            scrollToBottom(animated: animated)
        case .top:
            scrollToTop(animated: animated)
        case .recent(let loc):
            scrollToCursor(loc, animated: animated, viewportFraction: 0.62)
        case .cursor(let loc):
            scrollToCursor(loc, animated: animated)
        }
    }

    func scrollToCursor(_ utf16Offset: Int, animated: Bool = false, viewportFraction: CGFloat = 0.42) {
        guard let coordinator, let tv = coordinator.textView else { return }
        let len = (tv.text as NSString).length
        let clamped = max(0, min(utf16Offset, len))
        if clamped <= 0 {
            scrollToTop(animated: animated)
            return
        }
        if clamped >= len {
            scrollToBottom(animated: animated)
            return
        }
        let safe = NSRange(location: clamped, length: 0)
        let wasUpdating = coordinator.isUpdating
        coordinator.isUpdating = true
        tv.selectedRange = safe
        coordinator.isUpdating = wasUpdating
        if coordinator.parent.cursorUTF16 != clamped {
            DispatchQueue.main.async {
                coordinator.parent.cursorUTF16 = clamped
            }
        }
        scrollToRange(safe, select: false, animated: animated, viewportFraction: viewportFraction)
    }

    func scrollToBottom(animated: Bool = false) {
        guard let coordinator, let tv = coordinator.textView else { return }
        let end = (tv.text as NSString).length
        let safe = NSRange(location: end, length: 0)

        let wasUpdating = coordinator.isUpdating
        coordinator.isUpdating = true
        tv.selectedRange = safe
        coordinator.isUpdating = wasUpdating
        if coordinator.parent.cursorUTF16 != end {
            DispatchQueue.main.async {
                coordinator.parent.cursorUTF16 = end
            }
        }

        guard tv.bounds.height > 0 else { return }
        if end > LeafHighlighter.lazyViewportThreshold {
            tv.scrollRangeToVisible(safe)
            coordinator.highlightVisibleViewportIfNeeded(in: tv)
            return
        }
        if let tlm = tv.textLayoutManager {
            tlm.ensureLayout(for: tlm.documentRange)
            tv.layoutIfNeeded()
            let usageH = tlm.usageBoundsForTextContainer.height
            let contentH = max(tv.contentSize.height, usageH + tv.textContainerInset.top + tv.textContainerInset.bottom)
            let minY = -tv.adjustedContentInset.top
            let maxY = max(minY, contentH + tv.adjustedContentInset.bottom - tv.bounds.height)
            tv.setContentOffset(CGPoint(x: tv.contentOffset.x, y: maxY), animated: animated)
            return
        }
        tv.layoutIfNeeded()
        tv.scrollRangeToVisible(safe)
        let minY = -tv.adjustedContentInset.top
        let maxY = max(minY, tv.contentSize.height + tv.adjustedContentInset.bottom - tv.bounds.height)
        tv.setContentOffset(CGPoint(x: tv.contentOffset.x, y: maxY), animated: animated)
    }

    func scrollToTop(animated: Bool = false) {
        guard let coordinator, let tv = coordinator.textView else { return }
        let wasUpdating = coordinator.isUpdating
        coordinator.isUpdating = true
        tv.selectedRange = NSRange(location: 0, length: 0)
        coordinator.isUpdating = wasUpdating
        if coordinator.parent.cursorUTF16 != 0 {
            DispatchQueue.main.async {
                coordinator.parent.cursorUTF16 = 0
            }
        }

        guard tv.bounds.height > 0 else { return }
        let minY = -tv.adjustedContentInset.top
        tv.setContentOffset(CGPoint(x: tv.contentOffset.x, y: minY), animated: animated)
    }

    func applyIntelliSenseInsert(_ item: LeafIntelliSenseItem) {
        guard let coordinator, let tv = coordinator.textView else { return }
        coordinator.applyIntelliSenseInsert(item, in: tv)
    }

    func stampActiveLineToday(actor: String, date: String) {
        guard let coordinator, let tv = coordinator.textView else { return }
        coordinator.stampActiveLineToday(actor: actor, date: date, in: tv)
    }

    func scrollToRange(
        _ range: NSRange,
        select: Bool = false,
        animated: Bool = true,
        viewportFraction: CGFloat = 0.42
    ) {
        guard let coordinator, let tv = coordinator.textView else { return }
        let len = (tv.text as NSString).length
        let clampedLoc = max(0, min(range.location, len))
        let clampedLen = max(0, min(range.length, len - clampedLoc))
        let safe = NSRange(location: clampedLoc, length: clampedLen)

        if select {
            let wasUpdating = coordinator.isUpdating
            coordinator.isUpdating = true
            tv.selectedRange = safe
            coordinator.isUpdating = wasUpdating
        }

        guard tv.bounds.height > 0 else { return }

        // Avoid full-document synchronous TextKit 2 layout on huge files (e.g. 43 MB Calvin).
        if len > 120_000 {
            tv.scrollRangeToVisible(safe)
            coordinator.highlightVisibleViewportIfNeeded(in: tv)
            return
        }

        // Lay out the entire document (not just `targetRange`) so TextKit 2 computes exact
        // cumulative Y coordinates across all wrapped paragraphs above the match and refreshes
        // `contentSize` before scrolling — preventing overshooting or clamping on long files.
        if let tlm = tv.textLayoutManager,
           let tcm = tlm.textContentManager,
           let startLoc = tcm.location(tcm.documentRange.location, offsetBy: safe.location) {
            let endLoc = tcm.location(startLoc, offsetBy: max(1, safe.length)) ?? startLoc
            let targetRange = NSTextRange(location: startLoc, end: endLoc) ?? NSTextRange(location: startLoc)
            tlm.ensureLayout(for: tlm.documentRange)
            tv.layoutIfNeeded()

            var matchRect: CGRect? = nil
            tlm.enumerateTextSegments(in: targetRange, type: .selection, options: []) { _, frame, _, _ in
                if frame.height > 0 && frame.midY.isFinite {
                    matchRect = frame
                    return false
                }
                return true
            }
            if matchRect == nil, let frag = tlm.textLayoutFragment(for: startLoc) {
                let f = frag.layoutFragmentFrame
                if f.height > 0 && f.midY.isFinite {
                    matchRect = f
                }
            }

            if let rect = matchRect {
                let usageH = tlm.usageBoundsForTextContainer.height
                let fullContentH = max(
                    tv.contentSize.height,
                    usageH + tv.textContainerInset.top + tv.textContainerInset.bottom
                )
                if fullContentH > tv.contentSize.height + 1 {
                    tv.contentSize = CGSize(width: tv.contentSize.width, height: fullContentH)
                }
                let matchMidY = rect.midY + tv.textContainerInset.top
                let minY = -tv.adjustedContentInset.top
                let maxY = max(minY, fullContentH + tv.adjustedContentInset.bottom - tv.bounds.height)
                let targetY = max(minY, min(maxY, matchMidY - tv.bounds.height * viewportFraction))
                tv.setContentOffset(CGPoint(x: tv.contentOffset.x, y: targetY), animated: animated)
                return
            }
        }
        tv.scrollRangeToVisible(safe)
    }
}

/// Code-grade `UITextField` for the Raw Find & Replace bar: disables iOS Smart Quotes, Smart Dashes,
/// Smart Insert/Delete, autocorrection, and spell-checking so `.leaf` syntax (`"..."`, `->`, `--`)
/// is searched and replaced literally, and keeps the keyboard open across Return/Search presses.
/// Focus control is strictly unidirectional (`focusToken` + explicit `blurToken` on dismiss)
/// matching `OmniboxView.SyntaxQueryField`, so SwiftUI re-renders during typing can never call `resignFirstResponder()`.
private final class LeafFindInputField: UITextField {
    private var wantsAutoFocus = false
    private var focusEpoch = 0
    var onEscape: (() -> Void)?

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = []
        let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(cmdEscape))
        esc.wantsPriorityOverSystemBehavior = true
        cmds.append(esc)
        if let base = super.keyCommands {
            cmds.append(contentsOf: base)
        }
        return cmds
    }

    @objc private func cmdEscape() {
        onEscape?()
    }

    func requestFocus(remainingRetries: Int = 6) {
        wantsAutoFocus = true
        focusEpoch += 1
        let epoch = focusEpoch
        attemptFocus(epoch: epoch, remainingRetries: remainingRetries)
    }

    func cancelPendingFocus() {
        wantsAutoFocus = false
        focusEpoch += 1
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && wantsAutoFocus && !isFirstResponder {
            attemptFocus(epoch: focusEpoch, remainingRetries: 6)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if window != nil && bounds.width > 0 && wantsAutoFocus && !isFirstResponder {
            attemptFocus(epoch: focusEpoch, remainingRetries: 5)
        }
    }

    private func attemptFocus(epoch: Int, remainingRetries: Int) {
        guard wantsAutoFocus, epoch == focusEpoch else { return }
        if isFirstResponder {
            wantsAutoFocus = false
            return
        }
        if window != nil && bounds.width > 0 && becomeFirstResponder() {
            wantsAutoFocus = false
            return
        }
        guard remainingRetries > 0 else {
            wantsAutoFocus = false
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
            self?.attemptFocus(epoch: epoch, remainingRetries: remainingRetries - 1)
        }
    }
}

private struct RawFindTextField: UIViewRepresentable {
    let placeholder: String
    @Binding var text: String
    let focusToken: Int
    let blurToken: Int
    let returnKeyType: UIReturnKeyType
    let palette: ThemePalette
    let accessibilityLabel: String
    let onFocusChange: (Bool) -> Void
    let onSubmit: () -> Void
    var onEscape: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> LeafFindInputField {
        let tf = LeafFindInputField()
        tf.onEscape = { [weak coord = context.coordinator] in
            coord?.parent.onEscape?()
        }
        tf.borderStyle = .none
        tf.backgroundColor = .clear
        tf.font = InterleafFonts.uiMonoFont(13, weight: .regular)
        tf.textColor = palette.uiInk
        tf.tintColor = palette.uiAccent
        tf.autocorrectionType = .no
        tf.autocapitalizationType = .none
        tf.spellCheckingType = .no
        tf.smartQuotesType = .no
        tf.smartDashesType = .no
        tf.smartInsertDeleteType = .no
        tf.returnKeyType = returnKeyType
        tf.clearButtonMode = .whileEditing
        tf.accessibilityLabel = accessibilityLabel
        tf.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tf.setContentHuggingPriority(.defaultLow, for: .horizontal)
        tf.text = text
        tf.attributedPlaceholder = NSAttributedString(
            string: placeholder,
            attributes: [
                .foregroundColor: palette.uiInkFaint,
                .font: InterleafFonts.uiMonoFont(13, weight: .regular),
            ]
        )
        tf.delegate = context.coordinator
        tf.addTarget(context.coordinator, action: #selector(Coordinator.textDidChange(_:)), for: .editingChanged)
        if focusToken > 0 {
            context.coordinator.lastFocusToken = focusToken
            tf.requestFocus()
        }
        return tf
    }

    func updateUIView(_ tf: LeafFindInputField, context: Context) {
        context.coordinator.parent = self
        if tf.textColor != palette.uiInk { tf.textColor = palette.uiInk }
        if tf.tintColor != palette.uiAccent { tf.tintColor = palette.uiAccent }
        if tf.returnKeyType != returnKeyType { tf.returnKeyType = returnKeyType }
        if tf.accessibilityLabel != accessibilityLabel { tf.accessibilityLabel = accessibilityLabel }
        if context.coordinator.lastPlaceholder != placeholder || context.coordinator.lastIsDark != palette.isDark {
            tf.attributedPlaceholder = NSAttributedString(
                string: placeholder,
                attributes: [
                    .foregroundColor: palette.uiInkFaint,
                    .font: InterleafFonts.uiMonoFont(13, weight: .regular),
                ]
            )
            context.coordinator.lastPlaceholder = placeholder
            context.coordinator.lastIsDark = palette.isDark
        }
        if tf.markedTextRange == nil && tf.text != text {
            tf.text = text
        }
        if blurToken != context.coordinator.lastBlurToken {
            context.coordinator.lastBlurToken = blurToken
            tf.cancelPendingFocus()
            if tf.isFirstResponder {
                tf.resignFirstResponder()
            }
        }
        if focusToken != context.coordinator.lastFocusToken {
            context.coordinator.lastFocusToken = focusToken
            tf.requestFocus()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: LeafFindInputField, context: Context) -> CGSize? {
        let targetWidth = proposal.width ?? uiView.bounds.width
        guard targetWidth > 0 else { return nil }
        return CGSize(width: targetWidth, height: 30)
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: RawFindTextField
        var lastPlaceholder: String = ""
        var lastIsDark: Bool
        var lastFocusToken: Int = 0
        var lastBlurToken: Int

        init(_ parent: RawFindTextField) {
            self.parent = parent
            self.lastPlaceholder = parent.placeholder
            self.lastIsDark = parent.palette.isDark
            self.lastBlurToken = parent.blurToken
        }

        @objc func textDidChange(_ sender: UITextField) {
            let next = sender.text ?? ""
            if parent.text != next {
                parent.text = next
            }
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            (textField as? LeafFindInputField)?.cancelPendingFocus()
            parent.onFocusChange(true)
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            (textField as? LeafFindInputField)?.cancelPendingFocus()
            parent.onFocusChange(false)
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            parent.onSubmit()
            return false
        }
    }
}

struct ScriptFindResult {
    let matches: [NSRange]
    let error: String?
}

struct ScriptReplaceAllResult {
    let text: String
    let count: Int
    let error: String?
}

/// Zero-dependency regex & plain-text Find/Replace engine matching Web's VS Code–grade Find/Replace bar.
enum ScriptFindReplaceEngine {
    static func compile(
        query: String,
        caseSensitive: Bool,
        wholeWord: Bool,
        useRegex: Bool
    ) -> Result<NSRegularExpression, Error> {
        let base = useRegex ? query : NSRegularExpression.escapedPattern(for: query)
        let pattern: String
        if wholeWord {
            if !useRegex {
                let startsWord = query.first.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false
                let endsWord = query.last.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false
                let left = startsWord ? "\\b" : "(?:^|(?<=\\s|[\\[\\](),\"']))"
                let right = endsWord ? "\\b" : "(?:$|(?=\\s|[\\[\\](),\"']))"
                pattern = "\(left)(?:\(base))\(right)"
            } else {
                pattern = "\\b(?:\(base))\\b"
            }
        } else {
            pattern = base
        }
        var opts: NSRegularExpression.Options = [.anchorsMatchLines]
        if !caseSensitive { opts.insert(.caseInsensitive) }
        return Result { try NSRegularExpression(pattern: pattern, options: opts) }
    }

    private static func expandRegexEscapes(_ raw: String) -> String {
        var out = ""
        var i = raw.startIndex
        while i < raw.endIndex {
            let ch = raw[i]
            let nextIdx = raw.index(after: i)
            if ch == "\\", nextIdx < raw.endIndex {
                let nx = raw[nextIdx]
                if nx == "n" { out.append("\n"); i = raw.index(after: nextIdx); continue }
                if nx == "t" { out.append("\t"); i = raw.index(after: nextIdx); continue }
                if nx == "r" { out.append("\r"); i = raw.index(after: nextIdx); continue }
                if nx == "\\" { out.append("\\\\"); i = raw.index(after: nextIdx); continue }
            }
            out.append(ch)
            i = nextIdx
        }
        return out
    }

    static func findAll(
        in text: String,
        query: String,
        caseSensitive: Bool,
        wholeWord: Bool,
        useRegex: Bool,
        limit: Int = 10_000
    ) -> ScriptFindResult {
        guard !query.isEmpty else { return ScriptFindResult(matches: [], error: nil) }
        switch compile(query: query, caseSensitive: caseSensitive, wholeWord: wholeWord, useRegex: useRegex) {
        case .failure(let err):
            return ScriptFindResult(matches: [], error: err.localizedDescription)
        case .success(let regex):
            let ns = text as NSString
            let full = NSRange(location: 0, length: ns.length)
            var ranges: [NSRange] = []
            regex.enumerateMatches(in: text, options: [], range: full) { match, _, stop in
                guard let m = match else { return }
                ranges.append(m.range)
                if ranges.count >= limit {
                    stop.pointee = true
                }
            }
            return ScriptFindResult(matches: ranges, error: nil)
        }
    }

    static func replaceMatch(
        in text: String,
        at range: NSRange,
        replacement: String,
        query: String,
        caseSensitive: Bool,
        wholeWord: Bool,
        useRegex: Bool
    ) -> String? {
        let ns = text as NSString
        guard range.location >= 0, range.location + range.length <= ns.length else { return nil }
        let repString: String
        if useRegex {
            guard case .success(let regex) = compile(
                query: query,
                caseSensitive: caseSensitive,
                wholeWord: wholeWord,
                useRegex: true
            ) else { return nil }
            let full = NSRange(location: 0, length: ns.length)
            var matched: NSTextCheckingResult? = nil
            regex.enumerateMatches(in: text, options: [], range: full) { m, _, stop in
                guard let m else { return }
                if m.range == range {
                    matched = m
                    stop.pointee = true
                } else if m.range.location > range.location {
                    stop.pointee = true
                }
            }
            guard let matched else { return nil }
            let tmpl = expandRegexEscapes(replacement)
            repString = regex.replacementString(for: matched, in: text, offset: 0, template: tmpl)
        } else {
            repString = replacement
        }
        return ns.replacingCharacters(in: range, with: repString)
    }

    static func replaceAll(
        in text: String,
        query: String,
        replacement: String,
        caseSensitive: Bool,
        wholeWord: Bool,
        useRegex: Bool
    ) -> ScriptReplaceAllResult {
        guard !query.isEmpty else { return ScriptReplaceAllResult(text: text, count: 0, error: nil) }
        switch compile(query: query, caseSensitive: caseSensitive, wholeWord: wholeWord, useRegex: useRegex) {
        case .failure(let err):
            return ScriptReplaceAllResult(text: text, count: 0, error: err.localizedDescription)
        case .success(let regex):
            let ns = text as NSString
            let full = NSRange(location: 0, length: ns.length)
            let matches = regex.matches(in: text, options: [], range: full)
            guard !matches.isEmpty else { return ScriptReplaceAllResult(text: text, count: 0, error: nil) }
            let tmpl = useRegex
                ? expandRegexEscapes(replacement)
                : NSRegularExpression.escapedTemplate(for: replacement)
            let updated = regex.stringByReplacingMatches(in: text, options: [], range: full, withTemplate: tmpl)
            return ScriptReplaceAllResult(text: updated, count: matches.count, error: nil)
        }
    }
}

/// Flat, tactile Uncut Washi rail cell press feedback (zero bounce, zero drop shadow).
private struct WashiRailSegmentButtonStyle: ButtonStyle {
    let pressedFill: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? pressedFill : Color.clear)
            .animation(InterleafMotion.press, value: configuration.isPressed)
    }
}

/// Quiet borderless icon button for the Raw `.leaf` Paper & Ink header bar.
private struct RawHeaderIconButtonStyle: ButtonStyle {
    let pressedFill: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                configuration.isPressed ? pressedFill : Color.clear,
                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
            )
            .animation(InterleafMotion.press, value: configuration.isPressed)
    }
}

/// Architectural Uncut Washi `.leaf` keyword rail powered by `interleaf-core` Rust FFI.
/// Uses clean UI sans (`Source Sans 3`) with Query Language inline accent highlighting
/// (`.il-ql-tok--ref`, `.il-ql-tok--human`, highlighter ink washes) inside a flush hairline rail.
private struct ScriptKeywordLegendBar: View {
    enum Edge { case top, bottom }
    let result: LeafIntelliSenseResult
    let palette: ThemePalette
    let edge: Edge
    var openRef: String? = nil
    var onOpenRef: ((String) -> Void)? = nil
    var openURL: URL? = nil
    var onOpenURL: ((URL) -> Void)? = nil
    var showStampToday: Bool = false
    var onStampToday: (() -> Void)? = nil
    let onTapItem: (LeafIntelliSenseItem) -> Void

    var body: some View {
        VStack(spacing: 0) {
            if edge == .bottom {
                Rectangle().fill(palette.border).frame(height: 1)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    if let openRef, let onOpenRef {
                        Button {
                            onOpenRef(openRef)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "book")
                                    .font(.system(size: 11.5, weight: .semibold))
                                Text(BibleCanon.humanRefLabel(openRef))
                                    .font(InterleafFonts.ui(14, weight: .semibold))
                            }
                            .foregroundStyle(palette.accentInk)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(palette.accentSoft)
                            )
                            .padding(.horizontal, 10)
                            .frame(minWidth: 48, minHeight: 46)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(WashiRailSegmentButtonStyle(pressedFill: palette.accentSoft))
                        .accessibilityLabel("Open \(BibleCanon.humanRefLabel(openRef)) in Reader")

                        if showStampToday || !result.items.isEmpty {
                            Rectangle()
                                .fill(palette.borderStrong.opacity(0.55))
                                .frame(width: 0.75, height: 18)
                        }
                    } else if let openURL, let onOpenURL {
                        let hostLabel = (openURL.host ?? "Link").replacingOccurrences(of: #"^www\."#, with: "", options: .regularExpression)
                        Button {
                            onOpenURL(openURL)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "safari")
                                    .font(.system(size: 11.5, weight: .semibold))
                                Text(hostLabel)
                                    .font(InterleafFonts.ui(14, weight: .semibold))
                            }
                            .foregroundStyle(palette.accentInk)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(palette.accentSoft)
                            )
                            .padding(.horizontal, 10)
                            .frame(minWidth: 48, minHeight: 46)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(WashiRailSegmentButtonStyle(pressedFill: palette.accentSoft))
                        .accessibilityLabel("Open \(hostLabel) in browser")

                        if showStampToday || !result.items.isEmpty {
                            Rectangle()
                                .fill(palette.borderStrong.opacity(0.55))
                                .frame(width: 0.75, height: 18)
                        }
                    }

                    if showStampToday, let onStampToday {
                        Button {
                            onStampToday()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "calendar")
                                    .font(.system(size: 11.5, weight: .semibold))
                                Text("today")
                                    .font(InterleafFonts.ui(14.5, weight: .semibold))
                            }
                            .foregroundStyle(palette.ok)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(palette.okSoft)
                            )
                            .padding(.horizontal, 10)
                            .frame(minWidth: 48, minHeight: 46)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(WashiRailSegmentButtonStyle(pressedFill: palette.okSoft))
                        .accessibilityLabel("Stamp today's date on current line")

                        if !result.items.isEmpty {
                            Rectangle()
                                .fill(palette.borderStrong.opacity(0.55))
                                .frame(width: 0.75, height: 18)
                        }
                    }

                    ForEach(Array(result.items.enumerated()), id: \.element.id) { idx, item in
                        let isToday = item.label == "today"
                        let isConvertBlock = item.label.hasPrefix(":::")
                        let isQuote = item.kind == "quote"
                        let isSearchHit = result.searchQuery != nil && item.kind == "ref"
                        let wash = tokenHighlightFill(for: item)
                        let isUnderlineStyle = item.styleName == "underline" || (item.kind == "style" && item.label == "underline")

                        if idx > 0 {
                            Rectangle()
                                .fill(palette.borderStrong.opacity(0.55))
                                .frame(width: 0.75, height: 18)
                        }

                        Button {
                            onTapItem(item)
                        } label: {
                            Group {
                                if isSearchHit && !item.detail.isEmpty {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 4) {
                                            Image(systemName: "magnifyingglass")
                                                .font(.system(size: 10, weight: .semibold))
                                            Text(BibleCanon.humanRefLabel(item.label))
                                                .font(InterleafFonts.ui(12, weight: .semibold))
                                        }
                                        .foregroundStyle(palette.accentInk)
                                        Text(item.detail)
                                            .font(InterleafFonts.serif(13.5))
                                            .foregroundStyle(palette.ink)
                                            .lineLimit(1)
                                    }
                                    .frame(maxWidth: 260, alignment: .leading)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 5)
                                } else {
                                    HStack(spacing: 4) {
                                        if isConvertBlock {
                                            Image(systemName: "arrow.right")
                                                .font(.system(size: 11.5, weight: .semibold))
                                        } else if isToday {
                                            Image(systemName: "calendar")
                                                .font(.system(size: 11.5, weight: .semibold))
                                        } else if isQuote {
                                            Image(systemName: "text.quote")
                                                .font(.system(size: 11.5, weight: .semibold))
                                        }
                                        Text(item.label)
                                            .font(InterleafFonts.ui(14.5, weight: tokenWeight(for: item)))
                                            .underline(isUnderlineStyle, color: palette.accent)
                                    }
                                    .foregroundStyle(chipTint(for: item))
                                    .padding(.horizontal, wash != nil ? 8 : 0)
                                    .padding(.vertical, wash != nil ? 3 : 0)
                                    .background {
                                        if let wash {
                                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                .fill(wash)
                                        }
                                    }
                                    .padding(.horizontal, wash != nil ? 10 : 16)
                                }
                            }
                            .frame(minWidth: 48, minHeight: 46)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(WashiRailSegmentButtonStyle(pressedFill: pressedFill(for: item)))
                        .accessibilityLabel("\(item.label), \(item.detail)")
                    }
                }
            }
            .background(palette.subtle)
            if edge == .top {
                Rectangle().fill(palette.border).frame(height: 1)
            }
        }
    }

    private func tokenWeight(for item: LeafIntelliSenseItem) -> Font.Weight {
        if item.label == "today" { return .semibold }
        switch item.kind {
        case "sigil", "ref", "keyword", "style", "value", "quote": return .semibold
        default: return .medium
        }
    }

    private func tokenHighlightFill(for item: LeafIntelliSenseItem) -> Color? {
        if item.label.hasPrefix(":::") {
            return palette.aiSoft
        }
        if item.label == "today" || item.kind == "value" {
            return palette.okSoft
        }
        if item.kind == "sigil" || item.kind == "ref" || item.kind == "quote" {
            return palette.accentSoft
        }
        if let styleName = item.styleName, let markStyle = MarkStyle(rawValue: styleName), markStyle != .underline {
            return palette.highlightColor(for: markStyle)
        }
        if item.kind == "style", let markStyle = MarkStyle(rawValue: item.label), markStyle != .underline {
            return palette.highlightColor(for: markStyle)
        }
        if item.kind == "meta" || item.kind == "field" {
            return palette.guideSoft
        }
        return nil
    }

    private func chipTint(for item: LeafIntelliSenseItem) -> Color {
        if item.label.hasPrefix(":::") { return palette.ai }
        if item.label == "today" || item.kind == "value" { return palette.ok }
        switch item.kind {
        case "sigil", "ref", "quote": return palette.accentInk
        case "style": return palette.ink
        case "meta", "field": return palette.guide
        case "operator": return palette.inkSoft
        default: return palette.ink
        }
    }

    private func pressedFill(for item: LeafIntelliSenseItem) -> Color {
        if item.label.hasPrefix(":::") { return palette.aiSoft }
        if item.label == "today" || item.kind == "value" { return palette.okSoft }
        if item.kind == "sigil" || item.kind == "ref" || item.kind == "quote" { return palette.accentSoft }
        return palette.hover
    }
}

/// Pure UTF-16 line-ledger buffer transforms for hardware-keyboard VS Code parity in iOS Raw `.leaf`
/// (zero `.leaf` grammar or canon duplication — operates strictly on lines, indentation, and `# ` comments).
enum LeafLineEditor {
    struct EditResult: Equatable {
        let text: String
        let selection: NSRange
    }

    private static func lineStarts(in text: NSString) -> [Int] {
        var starts = [0]
        let len = text.length
        for i in 0..<len where text.character(at: i) == 10 {
            starts.append(i + 1)
        }
        return starts
    }

    private static func lineEnd(in text: NSString, starts: [Int], lineIdx: Int) -> Int {
        lineIdx + 1 < starts.count ? starts[lineIdx + 1] - 1 : text.length
    }

    private static func lineCol(for offset: Int, starts: [Int]) -> (line: Int, col: Int) {
        var lo = 0
        var hi = starts.count - 1
        while lo < hi {
            let mid = (lo + hi + 1) >> 1
            if starts[mid] <= offset { lo = mid } else { hi = mid - 1 }
        }
        return (lo, offset - starts[lo])
    }

    private static func touchedSpan(starts: [Int], selection: NSRange) -> (startLine: Int, endLine: Int, exclusiveEnd: Bool) {
        let s = selection.location
        let e = selection.location + selection.length
        let startPos = lineCol(for: s, starts: starts)
        let endPos = lineCol(for: e, starts: starts)
        if selection.length > 0 && endPos.col == 0 && endPos.line > startPos.line {
            return (startPos.line, endPos.line - 1, true)
        }
        return (startPos.line, endPos.line, false)
    }

    private static func offsetFor(text: NSString, starts: [Int], line: Int, col: Int) -> Int {
        if line < 0 { return 0 }
        if line >= starts.count { return text.length }
        let maxCol = lineEnd(in: text, starts: starts, lineIdx: line) - starts[line]
        return starts[line] + max(0, min(col, maxCol))
    }

    static func leadingIndent(of line: String) -> String {
        var out = ""
        for ch in line {
            if ch == " " || ch == "\t" { out.append(ch) } else { break }
        }
        return out
    }

    static func moveLines(in raw: String, selection: NSRange, direction: Int) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        var lines = raw.components(separatedBy: "\n")
        guard lines.count > 1 else { return EditResult(text: raw, selection: sel) }
        let span = touchedSpan(starts: starts, selection: sel)
        let shift: Int
        if direction < 0 {
            guard span.startLine > 0 else { return EditResult(text: raw, selection: sel) }
            let above = lines[span.startLine - 1]
            for i in span.startLine...span.endLine { lines[i - 1] = lines[i] }
            lines[span.endLine] = above
            shift = -1
        } else {
            guard span.endLine < lines.count - 1 else { return EditResult(text: raw, selection: sel) }
            let below = lines[span.endLine + 1]
            for i in stride(from: span.endLine, through: span.startLine, by: -1) { lines[i + 1] = lines[i] }
            lines[span.startLine] = below
            shift = 1
        }
        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        let sPos = lineCol(for: sel.location, starts: starts)
        let ePos = lineCol(for: sel.location + sel.length, starts: starts)
        let nextStart = offsetFor(text: nextNS, starts: nextStarts, line: sPos.line + shift, col: sPos.col)
        let nextEnd: Int
        if span.exclusiveEnd {
            let nl = ePos.line + shift
            nextEnd = nl >= nextStarts.count ? nextNS.length : offsetFor(text: nextNS, starts: nextStarts, line: nl, col: 0)
        } else {
            nextEnd = offsetFor(text: nextNS, starts: nextStarts, line: ePos.line + shift, col: ePos.col)
        }
        return EditResult(text: next, selection: NSRange(location: nextStart, length: max(0, nextEnd - nextStart)))
    }

    static func duplicateLines(in raw: String, selection: NSRange, direction: Int) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        var lines = raw.components(separatedBy: "\n")
        let span = touchedSpan(starts: starts, selection: sel)
        let slice = Array(lines[span.startLine...span.endLine])
        lines.insert(contentsOf: slice, at: span.endLine + 1)
        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        let shift = direction > 0 ? slice.count : 0
        let sPos = lineCol(for: sel.location, starts: starts)
        let ePos = lineCol(for: sel.location + sel.length, starts: starts)
        let nextStart = offsetFor(text: nextNS, starts: nextStarts, line: sPos.line + shift, col: sPos.col)
        let nextEnd: Int
        if span.exclusiveEnd {
            let nl = ePos.line + shift
            nextEnd = nl >= nextStarts.count ? nextNS.length : offsetFor(text: nextNS, starts: nextStarts, line: nl, col: 0)
        } else {
            nextEnd = offsetFor(text: nextNS, starts: nextStarts, line: ePos.line + shift, col: ePos.col)
        }
        return EditResult(text: next, selection: NSRange(location: nextStart, length: max(0, nextEnd - nextStart)))
    }

    static func deleteLines(in raw: String, selection: NSRange) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        var lines = raw.components(separatedBy: "\n")
        let span = touchedSpan(starts: starts, selection: sel)
        let col = lineCol(for: sel.location + sel.length, starts: starts).col
        lines.removeSubrange(span.startLine...span.endLine)
        guard !lines.isEmpty else {
            return EditResult(text: "", selection: NSRange(location: 0, length: 0))
        }
        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        let targetLine = min(span.startLine, lines.count - 1)
        let pos = offsetFor(text: nextNS, starts: nextStarts, line: targetLine, col: col)
        return EditResult(text: next, selection: NSRange(location: pos, length: 0))
    }

    static func toggleComment(in raw: String, selection: NSRange) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        var lines = raw.components(separatedBy: "\n")
        let span = touchedSpan(starts: starts, selection: sel)
        let allLines = Array(span.startLine...span.endLine)
        let nonEmpty = allLines.filter { !lines[$0].trimmingCharacters(in: .whitespaces).isEmpty }
        let targets = nonEmpty.isEmpty ? allLines : nonEmpty

        func isCommented(_ line: String) -> Bool {
            let trimmed = line.drop(while: { $0 == " " || $0 == "\t" })
            guard trimmed.first == "#" else { return false }
            let after = trimmed.dropFirst()
            return after.isEmpty || after.first == " " || after.first == "\t"
        }

        let shouldUncomment = targets.allSatisfy { isCommented(lines[$0]) }
        var editCol = Array(repeating: 0, count: lines.count)
        var delta = Array(repeating: 0, count: lines.count)

        if shouldUncomment {
            for li in targets {
                let indent = leadingIndent(of: lines[li])
                let rest = String(lines[li].dropFirst(indent.count))
                if rest.hasPrefix("# ") || rest.hasPrefix("#\t") {
                    lines[li] = indent + String(rest.dropFirst(2))
                    editCol[li] = (indent as NSString).length
                    delta[li] = -2
                } else if rest.hasPrefix("#") {
                    lines[li] = indent + String(rest.dropFirst(1))
                    editCol[li] = (indent as NSString).length
                    delta[li] = -1
                }
            }
        } else {
            let minIndent = targets.map { (leadingIndent(of: lines[$0]) as NSString).length }.min() ?? 0
            for li in targets {
                let lineNS = lines[li] as NSString
                let col = min(minIndent, lineNS.length)
                lines[li] = lineNS.substring(to: col) + "# " + lineNS.substring(from: col)
                editCol[li] = col
                delta[li] = 2
            }
        }

        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        func mapPos(_ off: Int, keepLeading: Bool) -> Int {
            let p = lineCol(for: off, starts: starts)
            let d = delta[p.line]
            let ec = editCol[p.line]
            var nc = p.col
            if d > 0 {
                if p.col > ec || (p.col == ec && !keepLeading) { nc = p.col + d }
            } else if d < 0 {
                if p.col > ec { nc = max(ec, p.col + d) }
            }
            return offsetFor(text: nextNS, starts: nextStarts, line: p.line, col: nc)
        }
        let nextStart = mapPos(sel.location, keepLeading: sel.length > 0)
        let nextEnd = mapPos(sel.location + sel.length, keepLeading: false)
        return EditResult(text: next, selection: NSRange(location: nextStart, length: max(0, nextEnd - nextStart)))
    }

    static func insertLine(in raw: String, selection: NSRange, above: Bool) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        var lines = raw.components(separatedBy: "\n")
        let span = touchedSpan(starts: starts, selection: sel)
        let refLine = above ? span.startLine : span.endLine
        let indent = leadingIndent(of: lines[refLine])
        let insertIdx = above ? refLine : refLine + 1
        lines.insert(indent, at: insertIdx)
        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        let pos = offsetFor(text: nextNS, starts: nextStarts, line: insertIdx, col: (indent as NSString).length)
        return EditResult(text: next, selection: NSRange(location: pos, length: 0))
    }

    static func indentLines(in raw: String, selection: NSRange, outdent: Bool, forceLine: Bool) -> EditResult {
        let ns = raw as NSString
        let clampedLoc = max(0, min(selection.location, ns.length))
        let clampedLen = max(0, min(selection.length, ns.length - clampedLoc))
        let sel = NSRange(location: clampedLoc, length: clampedLen)
        let starts = lineStarts(in: ns)
        let sPos = lineCol(for: sel.location, starts: starts)
        let ePos = lineCol(for: sel.location + sel.length, starts: starts)
        if !outdent && !forceLine && sPos.line == ePos.line {
            let next = ns.replacingCharacters(in: sel, with: "  ")
            return EditResult(text: next, selection: NSRange(location: sel.location + 2, length: 0))
        }
        var lines = raw.components(separatedBy: "\n")
        let span = touchedSpan(starts: starts, selection: sel)
        var deltas = Array(repeating: 0, count: lines.count)
        var changed = false
        for li in span.startLine...span.endLine {
            if outdent {
                if lines[li].hasPrefix("  ") {
                    lines[li] = String(lines[li].dropFirst(2))
                    deltas[li] = -2
                    changed = true
                } else if lines[li].hasPrefix(" ") || lines[li].hasPrefix("\t") {
                    lines[li] = String(lines[li].dropFirst(1))
                    deltas[li] = -1
                    changed = true
                }
            } else {
                lines[li] = "  " + lines[li]
                deltas[li] = 2
                changed = true
            }
        }
        guard changed else { return EditResult(text: raw, selection: sel) }
        let next = lines.joined(separator: "\n")
        let nextNS = next as NSString
        let nextStarts = lineStarts(in: nextNS)
        let nextStartCol = sel.length > 0 && sPos.col == 0 ? 0 : max(0, sPos.col + deltas[sPos.line])
        let nextEndCol = max(0, ePos.col + deltas[ePos.line])
        let nextStart = offsetFor(text: nextNS, starts: nextStarts, line: sPos.line, col: nextStartCol)
        let nextEnd = offsetFor(text: nextNS, starts: nextStarts, line: ePos.line, col: nextEndCol)
        return EditResult(text: next, selection: NSRange(location: nextStart, length: max(0, nextEnd - nextStart)))
    }
}

/// Lightweight `UITextView` subclass that fires `onDidLayout` once UIKit assigns non-zero bounds
/// and supports hardware-keyboard VS Code line shortcuts with native UndoManager integration.
final class LeafTextView: UITextView {
    var onDidLayout: (() -> Void)?
    var onCommand: ((EditorKeyAction) -> Void)?

    enum EditorKeyAction {
        case moveUp
        case moveDown
        case duplicateUp
        case duplicateDown
        case deleteLine
        case toggleComment
        case insertLineBelow
        case insertLineAbove
        case indent(outdent: Bool, forceLine: Bool)
        case format
        case openFind(withReplace: Bool)
        case stepFind(delta: Int)
        case escape
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // Center Raw .leaf text along a calm 728pt reading measure on wide iPad/Mac windows
        // (1:1 with Web `.raw-editor-host .code-stage`) while keeping iPhone inset untouched at 16pt.
        let sideInset: CGFloat = bounds.width > 760 ? max(16, floor((bounds.width - 728) / 2)) : 16
        if abs(textContainerInset.left - sideInset) > 0.5 || abs(textContainerInset.right - sideInset) > 0.5 {
            var inset = textContainerInset
            inset.left = sideInset
            inset.right = sideInset
            textContainerInset = inset
        }
        onDidLayout?()
    }

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = [
            makeCommand(UIKeyCommand.inputEscape, [], #selector(cmdEscape)),
            makeCommand(UIKeyCommand.inputUpArrow, .alternate, #selector(cmdMoveUp)),
            makeCommand(UIKeyCommand.inputDownArrow, .alternate, #selector(cmdMoveDown)),
            makeCommand(UIKeyCommand.inputUpArrow, [.alternate, .shift], #selector(cmdDupUp)),
            makeCommand(UIKeyCommand.inputDownArrow, [.alternate, .shift], #selector(cmdDupDown)),
            makeCommand("k", [.command, .shift], #selector(cmdDeleteLine)),
            makeCommand("/", .command, #selector(cmdToggleComment)),
            makeCommand("\r", .command, #selector(cmdInsertBelow)),
            makeCommand("\r", [.command, .shift], #selector(cmdInsertAbove)),
            makeCommand("\t", [], #selector(cmdIndent)),
            makeCommand("\t", .shift, #selector(cmdOutdent)),
            makeCommand("]", .command, #selector(cmdForceIndent)),
            makeCommand("[", .command, #selector(cmdForceOutdent)),
            makeCommand("f", [.alternate, .shift], #selector(cmdFormat)),
            makeCommand("f", .command, #selector(cmdOpenFind)),
            makeCommand("f", [.command, .alternate], #selector(cmdOpenReplace)),
            makeCommand("g", .command, #selector(cmdFindNext)),
            makeCommand("g", [.command, .shift], #selector(cmdFindPrev)),
        ]
        if let base = super.keyCommands {
            cmds.append(contentsOf: base)
        }
        return cmds
    }

    private func makeCommand(_ input: String, _ modifiers: UIKeyModifierFlags, _ action: Selector) -> UIKeyCommand {
        let cmd = UIKeyCommand(input: input, modifierFlags: modifiers, action: action)
        cmd.wantsPriorityOverSystemBehavior = true
        return cmd
    }

    @objc private func cmdMoveUp() { onCommand?(.moveUp) }
    @objc private func cmdMoveDown() { onCommand?(.moveDown) }
    @objc private func cmdDupUp() { onCommand?(.duplicateUp) }
    @objc private func cmdDupDown() { onCommand?(.duplicateDown) }
    @objc private func cmdDeleteLine() { onCommand?(.deleteLine) }
    @objc private func cmdToggleComment() { onCommand?(.toggleComment) }
    @objc private func cmdInsertBelow() { onCommand?(.insertLineBelow) }
    @objc private func cmdInsertAbove() { onCommand?(.insertLineAbove) }
    @objc private func cmdIndent() { onCommand?(.indent(outdent: false, forceLine: false)) }
    @objc private func cmdOutdent() { onCommand?(.indent(outdent: true, forceLine: false)) }
    @objc private func cmdForceIndent() { onCommand?(.indent(outdent: false, forceLine: true)) }
    @objc private func cmdForceOutdent() { onCommand?(.indent(outdent: true, forceLine: true)) }
    @objc private func cmdFormat() { onCommand?(.format) }
    @objc private func cmdOpenFind() { onCommand?(.openFind(withReplace: false)) }
    @objc private func cmdOpenReplace() { onCommand?(.openFind(withReplace: true)) }
    @objc private func cmdFindNext() { onCommand?(.stepFind(delta: 1)) }
    @objc private func cmdFindPrev() { onCommand?(.stepFind(delta: -1)) }
    @objc private func cmdEscape() { onCommand?(.escape) }
}

/// Discrete single-tap recognizer for `[[ref]]`, `@REF`, and URL links inside a selectable `UITextView`.
/// Yields cleanly to scroll pans and long-press selection menus while preventing UIKit's private
/// `UITextInteraction` tap recognizers from swallowing link taps.
private final class LeafLinkTapGestureRecognizer: UIGestureRecognizer {
    private var startPoint: CGPoint = .zero
    private var startTime: CFTimeInterval = 0
    private(set) var lastTapPoint: CGPoint = .zero

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
        preventingGestureRecognizer is UIPanGestureRecognizer ||
        preventingGestureRecognizer is UILongPressGestureRecognizer
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard touches.count == 1, let touch = touches.first, let view else {
            state = .failed
            return
        }
        startPoint = touch.location(in: view)
        lastTapPoint = startPoint
        startTime = CACurrentMediaTime()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first, let view else {
            state = .failed
            return
        }
        let pt = touch.location(in: view)
        if hypot(pt.x - startPoint.x, pt.y - startPoint.y) > 10 {
            state = .failed
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first, let view else {
            state = .failed
            return
        }
        let pt = touch.location(in: view)
        if hypot(pt.x - startPoint.x, pt.y - startPoint.y) <= 10 && (CACurrentMediaTime() - startTime) < 0.45 {
            lastTapPoint = pt
            state = .recognized
        } else {
            state = .failed
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .cancelled
    }
}

/// Live syntax-highlighted `UITextView` for editing `.leaf` plain text in `Helix Mono`
enum RawJumpDirection: Equatable {
    case hidden
    case up
    case down
}

/// with cursor preservation and native interactive keyboard dismissal.
struct LeafSyntaxEditor: UIViewRepresentable {
    @Binding var text: String
    @Binding var cursorUTF16: Int
    @Binding var dockHidden: Bool
    let palette: ThemePalette
    let placeholder: String
    let keyboardVisible: Bool
    var isEditable: Bool = true
    var initialLanding: ReaderStore.RawLandingTarget = .top
    var bridge: LeafEditorBridge? = nil
    var findMatches: [NSRange] = []
    var findActiveIndex: Int = 0
    var jumpTargetUTF16: Int? = nil
    var onJumpDirectionChange: ((RawJumpDirection) -> Void)? = nil
    var onOpenRef: ((String) -> Void)? = nil
    var onOpenFind: ((Bool) -> Void)? = nil
    var onStepFind: ((Int) -> Void)? = nil
    var onFormat: (() -> Void)? = nil
    var onEscape: (() -> Void)? = nil
    var onEditorBeginEditing: (() -> Void)? = nil
    var onEditorEndEditing: (() -> Void)? = nil

    static func moveLines(
        in text: String,
        selectedRange: NSRange,
        direction: Int
    ) -> (text: String, selectedRange: NSRange, affectedRange: NSRange)? {
        guard direction == -1 || direction == 1 else { return nil }
        let lines = text.components(separatedBy: "\n")
        guard lines.count > 1 else { return nil }

        let totalLen = (text as NSString).length
        let selStart = max(0, min(selectedRange.location, totalLen))
        let selEnd = max(selStart, min(selectedRange.location + selectedRange.length, totalLen))

        var lineStarts: [Int] = []
        lineStarts.reserveCapacity(lines.count)
        var pos = 0
        for line in lines {
            lineStarts.append(pos)
            pos += (line as NSString).length + 1
        }

        func lineCol(for offset: Int) -> (line: Int, col: Int) {
            var lo = 0
            var hi = lineStarts.count - 1
            while lo < hi {
                let mid = (lo + hi + 1) >> 1
                if lineStarts[mid] <= offset {
                    lo = mid
                } else {
                    hi = mid - 1
                }
            }
            return (lo, offset - lineStarts[lo])
        }

        let startLC = lineCol(for: selStart)
        let endLC = lineCol(for: selEnd)
        let firstLine = startLC.line
        let lastLine = (selStart < selEnd && endLC.col == 0 && endLC.line > firstLine)
            ? endLC.line - 1
            : endLC.line

        var nextLines = lines
        let delta: Int
        let spanStart: Int
        let spanEnd: Int

        if direction < 0 {
            guard firstLine > 0 else { return nil }
            let swapLine = nextLines.remove(at: firstLine - 1)
            nextLines.insert(swapLine, at: lastLine)
            delta = -((swapLine as NSString).length + 1)
            spanStart = lineStarts[firstLine - 1]
            spanEnd = (lastLine + 1 < lineStarts.count) ? lineStarts[lastLine + 1] - 1 : totalLen
        } else {
            guard lastLine + 1 < nextLines.count else { return nil }
            let swapLine = nextLines.remove(at: lastLine + 1)
            nextLines.insert(swapLine, at: firstLine)
            delta = (swapLine as NSString).length + 1
            spanStart = lineStarts[firstLine]
            spanEnd = (lastLine + 2 < lineStarts.count) ? lineStarts[lastLine + 2] - 1 : totalLen
        }

        let nextText = nextLines.joined(separator: "\n")
        let nextLen = (nextText as NSString).length
        let nextStart = max(0, min(selStart + delta, nextLen))
        let nextEnd = max(nextStart, min(selEnd + delta, nextLen))
        return (
            text: nextText,
            selectedRange: NSRange(location: nextStart, length: nextEnd - nextStart),
            affectedRange: NSRange(location: spanStart, length: max(0, spanEnd - spanStart))
        )
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> LeafTextView {
        let tv = LeafTextView()
        tv.backgroundColor = palette.uiBg
        tv.tintColor = palette.uiAccent
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.spellCheckingType = .no
        tv.keyboardDismissMode = .interactive
        tv.alwaysBounceVertical = true
        tv.isEditable = isEditable
        tv.isSelectable = true
        tv.contentInsetAdjustmentBehavior = .never
        tv.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 148, right: 16)
        tv.verticalScrollIndicatorInsets = UIEdgeInsets(top: 0, left: 0, bottom: 96, right: 0)
        tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
        tv.text = text
        let nsLen = (text as NSString).length
        let initialLoc: Int = {
            switch initialLanding {
            case .bottom(let end): return max(0, min(end, nsLen))
            case .recent(let loc): return max(0, min(loc, nsLen))
            case .cursor(let loc): return max(0, min(loc, nsLen))
            case .top: return 0
            }
        }()
        tv.selectedRange = NSRange(location: initialLoc, length: 0)
        LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
        tv.delegate = context.coordinator
        context.coordinator.textView = tv
        context.coordinator.lastSyncedText = text
        context.coordinator.highlightedUTF16.removeAll()
        context.coordinator.highlightVisibleViewportIfNeeded(in: tv)
        bridge?.coordinator = context.coordinator
        switch initialLanding {
        case .bottom:
            bridge?.pendingEdgeScroll = .bottom
        case .recent(let loc):
            bridge?.pendingEdgeScroll = .recent(max(0, min(loc, nsLen)))
        case .cursor(let loc):
            bridge?.pendingEdgeScroll = .cursor(max(0, min(loc, nsLen)))
        case .top:
            break
        }
        tv.onDidLayout = { [weak bridge, weak coord = context.coordinator, weak tv] in
            bridge?.flushPendingEdgeScrollIfReady(animated: false)
            if let coord, let tv {
                coord.highlightVisibleViewportIfNeeded(in: tv)
            }
        }
        tv.onCommand = { [weak coord = context.coordinator, weak tv] action in
            guard let coord, let tv else { return }
            coord.handleKeyAction(action, in: tv)
        }

        let linkTap = LeafLinkTapGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleLinkTap(_:))
        )
        linkTap.cancelsTouchesInView = false
        linkTap.delaysTouchesBegan = false
        linkTap.delaysTouchesEnded = false
        linkTap.delegate = context.coordinator
        tv.addGestureRecognizer(linkTap)

        tv.addInteraction(UIPointerInteraction(delegate: context.coordinator))

        return tv
    }

    func updateUIView(_ tv: LeafTextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.textView = tv
        bridge?.coordinator = context.coordinator
        tv.onDidLayout = { [weak bridge, weak coord = context.coordinator, weak tv] in
            bridge?.flushPendingEdgeScrollIfReady(animated: false)
            if let coord, let tv {
                coord.highlightVisibleViewportIfNeeded(in: tv)
            }
        }
        tv.onCommand = { [weak coord = context.coordinator, weak tv] action in
            guard let coord, let tv else { return }
            coord.handleKeyAction(action, in: tv)
        }
        if tv.backgroundColor != palette.uiBg { tv.backgroundColor = palette.uiBg }
        if tv.tintColor != palette.uiAccent { tv.tintColor = palette.uiAccent }
        if tv.isEditable != isEditable {
            tv.isEditable = isEditable
            tv.isSelectable = true
            if !isEditable && tv.isFirstResponder {
                tv.resignFirstResponder()
            }
        }

        let sideInset: CGFloat = tv.bounds.width > 760 ? max(16, floor((tv.bounds.width - 728) / 2)) : 16
        let desiredInset = UIEdgeInsets(top: 16, left: sideInset, bottom: keyboardVisible ? 20 : 148, right: sideInset)
        if tv.textContainerInset != desiredInset {
            tv.textContainerInset = desiredInset
        }
        let desiredIndicatorInset = UIEdgeInsets(top: 0, left: 0, bottom: keyboardVisible ? 0 : 96, right: 0)
        if tv.verticalScrollIndicatorInsets != desiredIndicatorInset {
            tv.verticalScrollIndicatorInsets = desiredIndicatorInset
        }

        // Ignore echo updates triggered by our own local keystrokes (prevents cursor & scroll jumps)
        if tv.markedTextRange != nil { return }
        let themeChanged = context.coordinator.lastIsDark != palette.isDark
        let externalTextChanged = text != context.coordinator.lastSyncedText && tv.text != text

        if externalTextChanged {
            context.coordinator.isUpdating = true
            let savedOffset = tv.contentOffset
            let prevSelection = tv.selectedRange
            let prevText = tv.text ?? ""
            tv.text = text
            LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
            context.coordinator.highlightedUTF16.removeAll()
            context.coordinator.highlightVisibleViewportIfNeeded(in: tv)
            context.coordinator.lastFindSignature = nil
            context.coordinator.applyFindHighlights(in: tv, matches: findMatches, activeIndex: findActiveIndex, palette: palette)
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
            let mappedLoc = RawWorkspaceView.mapCursorAcrossFormat(
                from: prevText,
                cursorUTF16: prevSelection.location,
                to: text
            )
            tv.selectedRange = NSRange(location: mappedLoc, length: 0)
            if (text as NSString).length <= 120_000, let tlm = tv.textLayoutManager {
                tlm.ensureLayout(for: tlm.documentRange)
                tv.layoutIfNeeded()
            }
            let clampedOffset = Self.clampedContentOffset(savedOffset, in: tv)
            tv.contentOffset = clampedOffset
            context.coordinator.lastSyncedText = text
            context.coordinator.lastIsDark = palette.isDark
            context.coordinator.isUpdating = false
            if bridge?.pendingEdgeScroll != nil {
                DispatchQueue.main.async {
                    bridge?.flushPendingEdgeScrollIfReady(animated: false)
                }
            } else if let pending = bridge?.consumePendingScroll() {
                DispatchQueue.main.async {
                    bridge?.scrollToRange(pending.range, select: pending.select)
                }
            } else {
                DispatchQueue.main.async {
                    guard bridge?.pendingEdgeScroll == nil,
                          bridge?.pendingScrollRange == nil,
                          !tv.isFirstResponder,
                          !tv.isTracking, !tv.isDragging, !tv.isDecelerating else { return }
                    let target = Self.clampedContentOffset(savedOffset, in: tv)
                    if abs(tv.contentOffset.y - target.y) > 1 {
                        tv.setContentOffset(target, animated: false)
                    }
                }
            }
        } else if themeChanged {
            context.coordinator.isUpdating = true
            LeafHighlighter.applyHighlightingInPlace(to: tv.textStorage, range: nil, palette: palette, fontSize: 14.5)
            context.coordinator.highlightedUTF16.removeAll()
            context.coordinator.highlightVisibleViewportIfNeeded(in: tv)
            context.coordinator.lastFindSignature = nil
            context.coordinator.applyFindHighlights(in: tv, matches: findMatches, activeIndex: findActiveIndex, palette: palette)
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: palette, fontSize: 14.5)
            context.coordinator.lastIsDark = palette.isDark
            context.coordinator.isUpdating = false
        } else {
            context.coordinator.applyFindHighlights(in: tv, matches: findMatches, activeIndex: findActiveIndex, palette: palette)
            if bridge?.pendingEdgeScroll != nil {
                DispatchQueue.main.async {
                    bridge?.flushPendingEdgeScrollIfReady(animated: false)
                }
            } else if let pending = bridge?.consumePendingScroll() {
                DispatchQueue.main.async {
                    bridge?.scrollToRange(pending.range, select: pending.select)
                }
            }
        }
        DispatchQueue.main.async { [weak coordinator = context.coordinator, weak tv] in
            if let tv {
                coordinator?.updateJumpDirectionIfNeeded(in: tv)
            }
        }
    }

    @MainActor
    private static func clampedContentOffset(_ offset: CGPoint, in tv: UITextView) -> CGPoint {
        guard tv.bounds.height > 0 else { return offset }
        let minY = -tv.adjustedContentInset.top
        let contentH: CGFloat
        if let tlm = tv.textLayoutManager {
            let usageH = tlm.usageBoundsForTextContainer.height
            contentH = max(tv.contentSize.height, usageH + tv.textContainerInset.top + tv.textContainerInset.bottom)
        } else {
            contentH = tv.contentSize.height
        }
        let maxY = max(minY, contentH + tv.adjustedContentInset.bottom - tv.bounds.height)
        return CGPoint(x: offset.x, y: max(minY, min(offset.y, maxY)))
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate, UIPointerInteractionDelegate {
        var parent: LeafSyntaxEditor
        weak var textView: UITextView?
        var isUpdating = false
        var lastIsDark: Bool
        var lastJumpDirection: RawJumpDirection = .hidden
        var lastSyncedText: String = ""
        var lastFindSignature: FindHighlightSignature? = nil
        var highlightedUTF16 = IndexSet()
        private var dockTracker = ScrollDockTracker()

        func highlightVisibleViewportIfNeeded(in tv: UITextView) {
            guard tv.textStorage.length > LeafHighlighter.lazyViewportThreshold else { return }
            LeafHighlighter.highlightVisibleRange(
                in: tv,
                palette: parent.palette,
                fontSize: 14.5,
                highlightedUTF16: &highlightedUTF16
            )
        }

        struct FindHighlightSignature: Equatable {
            let matches: [NSRange]
            let activeIndex: Int
            let isDark: Bool
            let textLength: Int
        }

        func applyFindHighlights(in tv: UITextView, matches: [NSRange], activeIndex: Int, palette: ThemePalette) {
            var capped = matches.count > 500 ? Array(matches.prefix(500)) : matches
            var effectiveActiveIdx = activeIndex
            if activeIndex >= capped.count && activeIndex < matches.count {
                capped.append(matches[activeIndex])
                effectiveActiveIdx = capped.count - 1
            }
            let fullLen = tv.textStorage.length
            let sig = FindHighlightSignature(
                matches: capped,
                activeIndex: effectiveActiveIdx,
                isDark: palette.isDark,
                textLength: fullLen
            )
            if sig == lastFindSignature { return }
            let hadHighlights = !(lastFindSignature?.matches.isEmpty ?? true)
            lastFindSignature = sig
            guard fullLen > 0, (hadHighlights || !capped.isEmpty) else { return }

            let inactiveColor = palette.isDark
                ? UIColor(hex: 0xE2B868, alpha: 0.28)
                : UIColor(hex: 0xF0C648, alpha: 0.36)
            let activeColor = palette.isDark
                ? UIColor(hex: 0xF07867, alpha: 0.44)
                : UIColor(hex: 0xC33D29, alpha: 0.28)

            // Prefer TextKit 2 rendering attributes so Find highlights NEVER mutate `NSTextStorage`
            // or invalidate fragment layout / scroll position mid-animation on long files.
            if let tlm = tv.textLayoutManager, let tcm = tlm.textContentManager {
                let docStart = tcm.documentRange.location
                tlm.removeRenderingAttribute(.backgroundColor, for: tlm.documentRange)
                for (idx, match) in capped.enumerated() {
                    guard match.location >= 0, match.length > 0, match.location + match.length <= fullLen else { continue }
                    guard let startLoc = tcm.location(docStart, offsetBy: match.location),
                          let endLoc = tcm.location(startLoc, offsetBy: match.length),
                          let textRange = NSTextRange(location: startLoc, end: endLoc) else { continue }
                    tlm.addRenderingAttribute(
                        .backgroundColor,
                        value: idx == effectiveActiveIdx ? activeColor : inactiveColor,
                        for: textRange
                    )
                }
                tv.setNeedsDisplay()
                return
            }

            let wasUpdating = isUpdating
            isUpdating = true
            tv.textStorage.beginEditing()
            tv.textStorage.removeAttribute(.backgroundColor, range: NSRange(location: 0, length: fullLen))
            if !capped.isEmpty {
                for (idx, match) in capped.enumerated() {
                    guard match.location >= 0, match.length > 0, match.location + match.length <= fullLen else { continue }
                    tv.textStorage.addAttribute(
                        .backgroundColor,
                        value: idx == effectiveActiveIdx ? activeColor : inactiveColor,
                        range: match
                    )
                }
            }
            tv.textStorage.endEditing()
            tv.setNeedsDisplay()
            isUpdating = wasUpdating
        }
        private var userClearedDateLines: Set<String> = []
        private var pendingLinkTapTime: CFTimeInterval = 0

        enum RawLinkTarget: Equatable {
            case ref(String)
            case url(URL)
        }

        init(_ parent: LeafSyntaxEditor) {
            self.parent = parent
            self.lastIsDark = parent.palette.isDark
        }

        static func wikilinkRef(atUTF16Offset offset: Int, in text: String) -> String? {
            let ns = text as NSString
            guard ns.length > 0, offset >= 0, offset < ns.length else { return nil }
            let lineRange = ns.lineRange(for: NSRange(location: offset, length: 0))
            let line = ns.substring(with: lineRange)
            let localOffset = offset - lineRange.location
            let lineNS = line as NSString
            let searchBefore = NSRange(location: 0, length: min(lineNS.length, localOffset + 2))
            let openRange = lineNS.range(of: "[[", options: .backwards, range: searchBefore)
            guard openRange.location != NSNotFound else { return nil }
            let afterOpen = openRange.location + 2
            guard afterOpen < lineNS.length else { return nil }
            let closeRange = lineNS.range(of: "]]", options: [], range: NSRange(location: afterOpen, length: lineNS.length - afterOpen))
            guard closeRange.location != NSNotFound else { return nil }
            let spanEnd = closeRange.location + 2
            guard localOffset >= openRange.location && localOffset < spanEnd else { return nil }
            let inner = lineNS.substring(with: NSRange(location: afterOpen, length: closeRange.location - afterOpen))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return BibleCanon.parseRef(inner)?.canonical
        }

        static func linkTarget(at pointInTextView: CGPoint, in tv: UITextView) -> RawLinkTarget? {
            guard let attr = tv.attributedText, attr.length > 0 else { return nil }
            guard let pos = tv.closestPosition(to: pointInTextView) else { return nil }
            let rawOffset = tv.offset(from: tv.beginningOfDocument, to: pos)
            let clamped = min(max(0, rawOffset), attr.length - 1)
            let probeIndices = clamped > 0 ? [clamped, clamped - 1] : [clamped]
            for idx in probeIndices where idx >= 0 && idx < attr.length {
                guard let startPos = tv.position(from: tv.beginningOfDocument, offset: idx),
                      let endPos = tv.position(from: startPos, offset: 1) else { continue }
                let r1 = tv.caretRect(for: startPos)
                let r2 = tv.caretRect(for: endPos)
                let rect: CGRect
                if !r1.isNull && !r1.isInfinite && !r2.isNull && !r2.isInfinite && abs(r1.minY - r2.minY) < 4 {
                    rect = r1.union(r2)
                } else if !r1.isNull && !r1.isInfinite {
                    rect = r1
                } else {
                    continue
                }
                guard rect.insetBy(dx: -16, dy: -12).contains(pointInTextView) else { continue }
                if let ref = attr.attribute(LeafHighlighter.refLinkKey, at: idx, effectiveRange: nil) as? String {
                    return .ref(ref)
                }
                if let url = attr.attribute(LeafHighlighter.urlLinkKey, at: idx, effectiveRange: nil) as? URL {
                    return .url(url)
                }
                if let fallbackRef = wikilinkRef(atUTF16Offset: idx, in: attr.string) {
                    return .ref(fallbackRef)
                }
            }
            return nil
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let tv = textView else { return false }
            let isCmdClick = gestureRecognizer.modifierFlags.contains(.command)
            // When actively editing with keyboard open, let plain taps place the caret normally
            // (while ⌘+Click on Mac/iPad still jumps straight into [[ref]], @REF, or URL links).
            // In read-only layers (commentaries) or when browsing with keyboard closed, single-tapping
            // any [[ref]], @REF, or URL opens it immediately without popping up the keyboard.
            if !isCmdClick && tv.isEditable && (tv.isFirstResponder || parent.keyboardVisible) {
                return false
            }
            let pt = touch.location(in: tv)
            if Self.linkTarget(at: pt, in: tv) != nil {
                pendingLinkTapTime = CACurrentMediaTime()
                return true
            }
            return false
        }

        func pointerInteraction(
            _ interaction: UIPointerInteraction,
            regionFor request: UIPointerRegionRequest,
            defaultRegion: UIPointerRegion
        ) -> UIPointerRegion? {
            guard let tv = textView,
                  Self.linkTarget(at: request.location, in: tv) != nil
            else { return nil }
            let rect = CGRect(x: request.location.x - 16, y: request.location.y - 10, width: 32, height: 20)
            return UIPointerRegion(rect: rect, identifier: "leaf.link" as NSString)
        }

        func pointerInteraction(
            _ interaction: UIPointerInteraction,
            styleFor region: UIPointerRegion
        ) -> UIPointerStyle? {
            UIPointerStyle(shape: .roundedRect(region.rect, radius: 5))
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            !(otherGestureRecognizer is UIPanGestureRecognizer)
        }

        func textViewShouldBeginEditing(_ textView: UITextView) -> Bool {
            if CACurrentMediaTime() - pendingLinkTapTime < 0.35 {
                return false
            }
            return true
        }

        @objc func handleLinkTap(_ gesture: UIGestureRecognizer) {
            guard gesture.state == .ended || gesture.state == .recognized, let tv = textView else { return }
            let pt = (gesture as? LeafLinkTapGestureRecognizer)?.lastTapPoint ?? gesture.location(in: tv)
            guard let target = Self.linkTarget(at: pt, in: tv) else { return }
            pendingLinkTapTime = 0
            InterleafHaptics.tap()
            switch target {
            case .ref(let canonical):
                parent.onOpenRef?(canonical)
            case .url(let url):
                UIApplication.shared.open(url)
            }
        }

        func textView(
            _ textView: UITextView,
            editMenuForTextIn range: NSRange,
            suggestedActions: [UIMenuElement]
        ) -> UIMenu? {
            guard let ref = refInRange(range, of: textView) else {
                if let url = urlInRange(range, of: textView) {
                    let host = (url.host ?? "Link").replacingOccurrences(of: #"^www\."#, with: "", options: .regularExpression)
                    let openAction = UIAction(
                        title: "Open \(host)",
                        image: UIImage(systemName: "safari")
                    ) { _ in
                        InterleafHaptics.tap()
                        UIApplication.shared.open(url)
                    }
                    return UIMenu(children: [openAction] + suggestedActions)
                }
                return UIMenu(children: suggestedActions)
            }
            let openAction = UIAction(
                title: "Open \(BibleCanon.humanRefLabel(ref))",
                image: UIImage(systemName: "book")
            ) { [weak self] _ in
                InterleafHaptics.tap()
                self?.parent.onOpenRef?(ref)
            }
            var actions: [UIMenuElement] = [openAction]
            if let rbURL = BibleCanon.routeBibleURL(for: ref) {
                let rbAction = UIAction(
                    title: "Open in route.bible",
                    image: RouteBibleMarkShape.uiImage(pointSize: 16)
                ) { _ in
                    InterleafHaptics.tap()
                    UIApplication.shared.open(rbURL)
                }
                actions.append(rbAction)
            }
            return UIMenu(children: actions + suggestedActions)
        }

        private func urlInRange(_ range: NSRange, of tv: UITextView) -> URL? {
            guard let attr = tv.attributedText, attr.length > 0 else { return nil }
            let candidates = [range.location, max(0, range.location - 1)]
            for idx in candidates where idx >= 0 && idx < attr.length {
                if let url = attr.attribute(LeafHighlighter.urlLinkKey, at: idx, effectiveRange: nil) as? URL {
                    return url
                }
            }
            return nil
        }

        private func refInRange(_ range: NSRange, of tv: UITextView) -> String? {
            guard let attr = tv.attributedText, attr.length > 0 else { return nil }
            let candidates = [range.location, max(0, range.location - 1)]
            for idx in candidates where idx >= 0 && idx < attr.length {
                if let ref = attr.attribute(LeafHighlighter.refLinkKey, at: idx, effectiveRange: nil) as? String {
                    return ref
                }
            }
            if range.length > 0 {
                let end = min(attr.length, range.location + range.length)
                var found: String? = nil
                attr.enumerateAttribute(
                    LeafHighlighter.refLinkKey,
                    in: NSRange(location: max(0, min(range.location, end)), length: max(0, end - max(0, range.location)))
                ) { val, _, stop in
                    if let ref = val as? String {
                        found = ref
                        stop.pointee = true
                    }
                }
                return found
            }
            return nil
        }

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            pendingLinkTapTime = 0
            let y = scrollView.contentOffset.y + scrollView.adjustedContentInset.top
            dockTracker.beginDrag(at: y)
        }

        func updateJumpDirectionIfNeeded(in tv: UITextView) {
            let nextDir: RawJumpDirection
            if let targetOffset = parent.jumpTargetUTF16, tv.bounds.height > 0 {
                let len = (tv.text as NSString).length
                let clamped = max(0, min(targetOffset, len))
                if let pos = tv.position(from: tv.beginningOfDocument, offset: clamped) {
                    let caret = tv.caretRect(for: pos)
                    if !caret.isNull && !caret.isInfinite && caret.height > 0 {
                        let visTop = tv.contentOffset.y + tv.adjustedContentInset.top + 16
                        let visBot = tv.contentOffset.y + tv.bounds.height - tv.adjustedContentInset.bottom - 56
                        if caret.maxY < visTop {
                            nextDir = .up
                        } else if caret.minY > visBot {
                            nextDir = .down
                        } else {
                            nextDir = .hidden
                        }
                    } else {
                        nextDir = .hidden
                    }
                } else {
                    nextDir = .hidden
                }
            } else {
                nextDir = .hidden
            }
            if nextDir != lastJumpDirection {
                lastJumpDirection = nextDir
                parent.onJumpDirectionChange?(nextDir)
            }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            if let tv = textView {
                highlightVisibleViewportIfNeeded(in: tv)
                updateJumpDirectionIfNeeded(in: tv)
            }
            // Only suppress dock scrolling while actively editing with keyboard open.
            // In read-only layers (`isEditable == false`), selectable text can become first responder
            // with no keyboard; never let that lock the action pill hidden.
            let isActivelyEditing = parent.keyboardVisible || (textView?.isEditable == true && textView?.isFirstResponder == true)
            if isActivelyEditing {
                return
            }
            let newY = scrollView.contentOffset.y + scrollView.adjustedContentInset.top
            let maxY = max(0, scrollView.contentSize.height + scrollView.adjustedContentInset.top + scrollView.adjustedContentInset.bottom - scrollView.bounds.height)
            let panState = scrollView.panGestureRecognizer.state
            let isActivelyDragging = scrollView.isDragging || scrollView.isTracking || panState == .began || panState == .changed
            let isUserScroll = isActivelyDragging || scrollView.isDecelerating
            if let nextHidden = dockTracker.update(
                newY: newY,
                maxY: maxY,
                isUserDriven: isUserScroll,
                currentlyHidden: parent.dockHidden,
                isActivelyDragging: isActivelyDragging,
                timestamp: CACurrentMediaTime()
            ) {
                parent.dockHidden = nextHidden
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            parent.onEditorBeginEditing?()
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            parent.onEditorEndEditing?()
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isUpdating else { return }
            let loc = textView.selectedRange.location
            if parent.cursorUTF16 != loc {
                DispatchQueue.main.async { [weak self] in
                    self?.parent.cursorUTF16 = loc
                }
            }
        }

        func applyIntelliSenseInsert(_ item: LeafIntelliSenseItem, in tv: UITextView) {
            let ns = (tv.text ?? "") as NSString
            let start = max(0, min(item.replaceStart, ns.length))
            let end = max(start, min(item.replaceEnd, ns.length))
            let range = NSRange(location: start, length: end - start)
            let insertNS = item.insertText as NSString
            let updated = ns.replacingCharacters(in: range, with: item.insertText)

            let updatedNS = updated as NSString
            let caretOffset = max(0, min(item.caretOffset, updatedNS.length))

            isUpdating = true
            if !tv.isFirstResponder {
                tv.becomeFirstResponder()
            }
            let savedOffset = tv.contentOffset
            tv.textStorage.replaceCharacters(in: range, with: item.insertText)
            let highlightRange = NSRange(
                location: max(0, start - 1),
                length: min(tv.textStorage.length - max(0, start - 1), max(1, insertNS.length + 2))
            )
            LeafHighlighter.applyHighlightingInPlace(
                to: tv.textStorage,
                range: highlightRange,
                palette: parent.palette,
                fontSize: 14.5
            )
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            let clampedCaret = min(caretOffset, tv.textStorage.length)
            tv.selectedRange = NSRange(location: clampedCaret, length: 0)
            tv.contentOffset = savedOffset
            lastSyncedText = updated
            isUpdating = false

            parent.text = updated
            parent.cursorUTF16 = clampedCaret
        }

        func stampActiveLineToday(actor: String, date: String, in tv: UITextView) {
            let raw = tv.text ?? ""
            let ns = raw as NSString
            let sel = tv.selectedRange
            let clamped = max(0, min(sel.location, ns.length))
            let lineNum = ns.substring(to: clamped).reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
            let updated = LeafMutations.batchApplyLines(
                source: raw,
                lines: [lineNum],
                action: "stampDate",
                value: date,
                actor: actor,
                date: date
            )
            guard updated != raw else { return }

            let updatedLines = updated.components(separatedBy: "\n")
            let targetIdx = max(0, min(lineNum - 1, updatedLines.count - 1))
            var lineEndUTF16 = 0
            for i in 0...targetIdx {
                lineEndUTF16 += (updatedLines[i] as NSString).length
                if i < targetIdx { lineEndUTF16 += 1 }
            }

            isUpdating = true
            if !tv.isFirstResponder {
                tv.becomeFirstResponder()
            }
            let savedOffset = tv.contentOffset
            if let fullRange = tv.textRange(from: tv.beginningOfDocument, to: tv.endOfDocument) {
                tv.replace(fullRange, withText: updated)
            } else {
                tv.text = updated
            }
            LeafHighlighter.applyHighlightingInPlace(
                to: tv.textStorage,
                range: nil,
                palette: parent.palette,
                fontSize: 14.5
            )
            tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            let clampedCaret = max(0, min(lineEndUTF16, (tv.text as NSString).length))
            tv.selectedRange = NSRange(location: clampedCaret, length: 0)
            tv.contentOffset = savedOffset
            lastSyncedText = tv.text ?? updated
            isUpdating = false

            parent.text = lastSyncedText
            parent.cursorUTF16 = clampedCaret
        }

        func handleKeyAction(_ action: LeafTextView.EditorKeyAction, in tv: UITextView) {
            switch action {
            case .format:
                parent.onFormat?()
                return
            case .openFind(let withReplace):
                parent.onOpenFind?(withReplace)
                return
            case .stepFind(let delta):
                parent.onStepFind?(delta)
                return
            case .escape:
                parent.onEscape?()
                return
            default:
                break
            }
            let raw = tv.text ?? ""
            let sel = tv.selectedRange
            let res: LeafLineEditor.EditResult
            switch action {
            case .moveUp:
                res = LeafLineEditor.moveLines(in: raw, selection: sel, direction: -1)
            case .moveDown:
                res = LeafLineEditor.moveLines(in: raw, selection: sel, direction: 1)
            case .duplicateUp:
                res = LeafLineEditor.duplicateLines(in: raw, selection: sel, direction: -1)
            case .duplicateDown:
                res = LeafLineEditor.duplicateLines(in: raw, selection: sel, direction: 1)
            case .deleteLine:
                res = LeafLineEditor.deleteLines(in: raw, selection: sel)
            case .toggleComment:
                res = LeafLineEditor.toggleComment(in: raw, selection: sel)
            case .insertLineBelow:
                let ns = raw as NSString
                let endLoc = max(0, min(sel.location + sel.length, ns.length))
                let lineRange = ns.lineRange(for: NSRange(location: endLoc, length: 0))
                let lineText = ns.substring(with: lineRange).trimmingCharacters(in: .whitespacesAndNewlines)
                let lineNum = ns.substring(to: lineRange.location).reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
                var baseRaw = raw
                var baseSel = sel
                if !lineText.isEmpty && !userClearedDateLines.contains("\(lineNum):\(lineText)") {
                    let stamped = LeafMutations.stampStatementLineDate(source: raw, lineNum: lineNum)
                    if stamped != raw {
                        let delta = (stamped as NSString).length - ns.length
                        let stampedNS = stamped as NSString
                        let stampedLineEnd = max(0, min(lineRange.location + lineRange.length + delta, stampedNS.length))
                        let targetLoc = stampedLineEnd > 0 && stampedNS.character(at: stampedLineEnd - 1) == 10
                            ? stampedLineEnd - 1
                            : stampedLineEnd
                        baseRaw = stamped
                        baseSel = NSRange(location: targetLoc, length: 0)
                    }
                }
                res = LeafLineEditor.insertLine(in: baseRaw, selection: baseSel, above: false)
            case .insertLineAbove:
                res = LeafLineEditor.insertLine(in: raw, selection: sel, above: true)
            case .indent(let outdent, let forceLine):
                res = LeafLineEditor.indentLines(in: raw, selection: sel, outdent: outdent, forceLine: forceLine)
            case .format, .openFind, .stepFind, .escape:
                return
            }
            guard res.text != raw || res.selection != sel else { return }

            isUpdating = true
            let savedOffset = tv.contentOffset
            if res.text != raw {
                if let fullRange = tv.textRange(from: tv.beginningOfDocument, to: tv.endOfDocument) {
                    tv.replace(fullRange, withText: res.text)
                } else {
                    tv.text = res.text
                }
                LeafHighlighter.applyHighlightingInPlace(
                    to: tv.textStorage,
                    range: nil,
                    palette: parent.palette,
                    fontSize: 14.5
                )
                tv.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            }
            let maxLen = (tv.text as NSString).length
            let safeLoc = max(0, min(res.selection.location, maxLen))
            let safeLen = max(0, min(res.selection.length, maxLen - safeLoc))
            let safeSel = NSRange(location: safeLoc, length: safeLen)
            tv.selectedRange = safeSel
            tv.contentOffset = savedOffset
            tv.scrollRangeToVisible(safeSel)
            lastSyncedText = tv.text ?? res.text
            isUpdating = false

            parent.text = lastSyncedText
            parent.cursorUTF16 = safeLoc + safeLen
        }

        private static func lineContainsDateTag(_ line: String) -> Bool {
            line.range(of: #"\bdate\s+\d{4}-\d{2}-\d{2}\b"#, options: .regularExpression) != nil
        }

        func applyTabIndent(outdent: Bool, in textView: UITextView) {
            let raw = textView.text ?? ""
            let ns = raw as NSString
            let sel = textView.selectedRange
            let clampedLoc = max(0, min(sel.location, ns.length))
            let clampedLen = max(0, min(sel.length, ns.length - clampedLoc))
            let savedOffset = textView.contentOffset

            if !outdent && clampedLen == 0 {
                isUpdating = true
                textView.textStorage.replaceCharacters(in: NSRange(location: clampedLoc, length: 0), with: "  ")
                let updatedText = textView.text ?? ""
                let newCaret = min(clampedLoc + 2, (updatedText as NSString).length)
                let lineRange = (updatedText as NSString).lineRange(for: NSRange(location: newCaret, length: 0))
                LeafHighlighter.applyHighlightingInPlace(to: textView.textStorage, range: lineRange, palette: parent.palette, fontSize: 14.5)
                textView.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
                textView.selectedRange = NSRange(location: newCaret, length: 0)
                textView.contentOffset = savedOffset
                lastSyncedText = updatedText
                isUpdating = false
                parent.text = updatedText
                parent.cursorUTF16 = newCaret
                return
            }

            let lineRange = ns.lineRange(for: NSRange(location: clampedLoc, length: clampedLen))
            let block = ns.substring(with: lineRange)
            let lines = block.components(separatedBy: "\n")
            var firstDelta = 0
            var totalDelta = 0
            var outLines: [String] = []
            for (idx, line) in lines.enumerated() {
                if idx == lines.count - 1 && line.isEmpty && block.hasSuffix("\n") {
                    outLines.append("")
                    continue
                }
                if outdent {
                    if line.hasPrefix("  ") {
                        outLines.append(String(line.dropFirst(2)))
                        if idx == 0 { firstDelta = -2 }
                        totalDelta -= 2
                    } else if line.hasPrefix(" ") || line.hasPrefix("\t") {
                        outLines.append(String(line.dropFirst(1)))
                        if idx == 0 { firstDelta = -1 }
                        totalDelta -= 1
                    } else {
                        outLines.append(line)
                    }
                } else {
                    outLines.append("  " + line)
                    if idx == 0 { firstDelta = 2 }
                    totalDelta += 2
                }
            }
            let replaced = outLines.joined(separator: "\n")
            guard replaced != block else { return }
            isUpdating = true
            textView.textStorage.replaceCharacters(in: lineRange, with: replaced)
            let updatedText = textView.text ?? ""
            let maxLoc = (updatedText as NSString).length
            let newLoc = max(lineRange.location, min(clampedLoc + firstDelta, maxLoc))
            let newLen = clampedLen == 0 ? 0 : max(0, min(clampedLen + totalDelta - firstDelta, maxLoc - newLoc))
            let hlRange = NSRange(location: lineRange.location, length: min(maxLoc - lineRange.location, (replaced as NSString).length))
            LeafHighlighter.applyHighlightingInPlace(to: textView.textStorage, range: hlRange, palette: parent.palette, fontSize: 14.5)
            textView.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            textView.selectedRange = NSRange(location: newLoc, length: newLen)
            textView.contentOffset = savedOffset
            lastSyncedText = updatedText
            isUpdating = false
            parent.text = updatedText
            parent.cursorUTF16 = newLoc + newLen
        }

        func applyMoveLines(direction: Int, in textView: UITextView) {
            let raw = textView.text ?? ""
            guard let moved = LeafSyntaxEditor.moveLines(
                in: raw,
                selectedRange: textView.selectedRange,
                direction: direction
            ) else { return }

            let savedOffset = textView.contentOffset
            let replacement = (moved.text as NSString).substring(with: moved.affectedRange)
            isUpdating = true
            textView.textStorage.replaceCharacters(in: moved.affectedRange, with: replacement)
            LeafHighlighter.applyHighlightingInPlace(
                to: textView.textStorage,
                range: moved.affectedRange,
                palette: parent.palette,
                fontSize: 14.5
            )
            textView.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            textView.selectedRange = moved.selectedRange
            textView.contentOffset = savedOffset
            textView.scrollRangeToVisible(moved.selectedRange)
            lastSyncedText = moved.text
            isUpdating = false
            parent.text = moved.text
            parent.cursorUTF16 = moved.selectedRange.location + moved.selectedRange.length
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard !isUpdating, textView.markedTextRange == nil else { return true }
            if text == "\t" {
                handleKeyAction(.indent(outdent: false, forceLine: false), in: textView)
                return false
            }
            let raw = textView.text ?? ""
            let ns = raw as NSString

            // Track explicit user date removals so pressing Enter later never fights an override.
            if text.isEmpty && range.length > 0 && range.location + range.length <= ns.length {
                let lineRange = ns.lineRange(for: range)
                let oldLine = ns.substring(with: lineRange)
                if Self.lineContainsDateTag(oldLine) {
                    let updated = ns.replacingCharacters(in: range, with: "") as NSString
                    let clampedLoc = min(range.location, updated.length)
                    let newLineRange = updated.lineRange(for: NSRange(location: clampedLoc, length: 0))
                    let newLine = updated.substring(with: newLineRange)
                    if !Self.lineContainsDateTag(newLine) {
                        let keyTrimmed = newLine.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !keyTrimmed.isEmpty {
                            let prefixBeforeLine = updated.substring(to: newLineRange.location)
                            let clearedLineNum = prefixBeforeLine.reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
                            if userClearedDateLines.count >= 64 { userClearedDateLines.removeAll() }
                            userClearedDateLines.insert("\(clearedLineNum):\(keyTrimmed)")
                        }
                    }
                }
                return true
            }

            // Auto-close `:::` preserving 2-space `@REF` ownership indent (`  :::\n  |\n  :::`)
            // or column-0 standalone (`:::\n|\n:::`); leave 4+ space `note:` prose untouched.
            if text == ":", range.length == 0, range.location <= ns.length {
                let lineRange = ns.lineRange(for: NSRange(location: range.location, length: 0))
                let beforeCaret = ns.substring(with: NSRange(location: lineRange.location, length: range.location - lineRange.location))
                let trimmedBefore = beforeCaret.trimmingCharacters(in: .whitespaces)
                let leadingIndent = beforeCaret.count - trimmedBefore.count
                let afterCaretLen = max(0, (lineRange.location + lineRange.length) - range.location)
                let trailing = ns.substring(with: NSRange(location: range.location, length: afterCaretLen))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmedBefore == "::",
                   leadingIndent <= 2,
                   trailing.isEmpty,
                   LeafHighlighter.draftFenceLenBefore(offset: lineRange.location, in: ns) == 0
                {
                    let pad = leadingIndent > 0 ? "  " : ""
                    let replaceRange = NSRange(location: lineRange.location, length: range.location - lineRange.location)
                    let openLine = "\(pad)::: [date \(LeafMutations.todayISO())]"
                    let insertion = "\(openLine)\n\(pad)\n\(pad):::"
                    isUpdating = true
                    let savedOffset = textView.contentOffset
                    if let startPos = textView.position(from: textView.beginningOfDocument, offset: replaceRange.location),
                       let endPos = textView.position(from: startPos, offset: replaceRange.length),
                       let uiRange = textView.textRange(from: startPos, to: endPos) {
                        textView.replace(uiRange, withText: insertion)
                    } else {
                        textView.textStorage.replaceCharacters(in: replaceRange, with: insertion)
                    }
                    let updatedText = textView.text ?? ""
                    let caretOffsetInInsertion = (openLine as NSString).length + 1 + (pad as NSString).length
                    let newCaret = min(lineRange.location + caretOffsetInInsertion, (updatedText as NSString).length)
                    let hlRange = NSRange(
                        location: lineRange.location,
                        length: min((updatedText as NSString).length - lineRange.location, (insertion as NSString).length + 1)
                    )
                    LeafHighlighter.applyHighlightingInPlace(
                        to: textView.textStorage,
                        range: hlRange,
                        palette: parent.palette,
                        fontSize: 14.5
                    )
                    textView.typingAttributes = LeafHighlighter.baseSourceAttributes(
                        palette: parent.palette,
                        fontSize: 14.5
                    )
                    textView.selectedRange = NSRange(location: newCaret, length: 0)
                    textView.setContentOffset(savedOffset, animated: false)
                    lastSyncedText = updatedText
                    isUpdating = false
                    parent.text = updatedText
                    parent.cursorUTF16 = newCaret
                    return false
                }
            }

            // Auto-stamp `[date YYYY-MM-DD]` and inherit leading indentation on Return.
            guard text == "\n", range.length == 0, range.location <= ns.length else { return true }
            let lineRange = ns.lineRange(for: NSRange(location: range.location, length: 0))
            let finishedLineRange = NSRange(location: lineRange.location, length: range.location - lineRange.location)
            let finishedLine = ns.substring(with: finishedLineRange)
            let indent = LeafLineEditor.leadingIndent(of: finishedLine)
            let afterCaretLen = max(0, (lineRange.location + lineRange.length) - range.location)
            let trailing = ns.substring(with: NSRange(location: range.location, length: afterCaretLen))
                .trimmingCharacters(in: .whitespacesAndNewlines)

            let finishedTrimmed = finishedLine.trimmingCharacters(in: .whitespaces)
            let prefixBeforeCaret = ns.substring(to: range.location)
            let lineNum = prefixBeforeCaret.reduce(1) { $0 + ($1 == "\n" ? 1 : 0) }
            var stampedChunk: String? = nil
            let opensBlockIndent = trailing.isEmpty && (
                (indent.isEmpty && finishedTrimmed.hasPrefix("@") && finishedTrimmed.count > 1) ||
                (indent.isEmpty && (finishedTrimmed == "rule" || finishedTrimmed.hasPrefix("rule ")) && !finishedTrimmed.contains("->")) ||
                (indent.isEmpty && (finishedTrimmed == "chain" || finishedTrimmed.hasPrefix("chain "))) ||
                (finishedTrimmed == "note:" || finishedTrimmed.hasPrefix("note: "))
            )
            var nextIndent = opensBlockIndent ? (indent + "  ") : indent
            if trailing.isEmpty && !finishedTrimmed.isEmpty && !userClearedDateLines.contains("\(lineNum):\(finishedTrimmed)") {
                let stampedSource = LeafMutations.stampStatementLineDate(source: raw, lineNum: lineNum)
                if stampedSource != raw {
                    let origLines = raw.components(separatedBy: "\n")
                    let stampedLines = stampedSource.components(separatedBy: "\n")
                    let extraLines = max(0, stampedLines.count - origLines.count)
                    let startIdx = lineNum - 1
                    let endIdx = startIdx + extraLines
                    if startIdx >= 0, endIdx < stampedLines.count {
                        stampedChunk = stampedLines[startIdx...endIdx].joined(separator: "\n")
                        nextIndent = LeafLineEditor.leadingIndent(of: stampedLines[endIdx])
                        if opensBlockIndent {
                            nextIndent += "  "
                        }
                    }
                }
            }
            guard stampedChunk != nil || !nextIndent.isEmpty else { return true }

            let replaceRange = stampedChunk != nil ? finishedLineRange : NSRange(location: range.location, length: 0)
            let replacement = (stampedChunk ?? "") + "\n" + nextIndent
            let replacementNS = replacement as NSString

            isUpdating = true
            let savedOffset = textView.contentOffset
            if let startPos = textView.position(from: textView.beginningOfDocument, offset: replaceRange.location),
               let endPos = textView.position(from: startPos, offset: replaceRange.length),
               let uiRange = textView.textRange(from: startPos, to: endPos) {
                textView.replace(uiRange, withText: replacement)
            } else {
                textView.textStorage.replaceCharacters(in: replaceRange, with: replacement)
            }
            let updatedText = textView.text ?? ""
            let newCaret = min(replaceRange.location + replacementNS.length, (updatedText as NSString).length)
            let hlRange = NSRange(
                location: replaceRange.location,
                length: min((updatedText as NSString).length - replaceRange.location, max(1, replacementNS.length + 1))
            )
            LeafHighlighter.applyHighlightingInPlace(
                to: textView.textStorage,
                range: hlRange,
                palette: parent.palette,
                fontSize: 14.5
            )
            textView.typingAttributes = LeafHighlighter.baseSourceAttributes(palette: parent.palette, fontSize: 14.5)
            textView.selectedRange = NSRange(location: newCaret, length: 0)
            textView.contentOffset = savedOffset
            lastSyncedText = updatedText
            isUpdating = false

            parent.text = updatedText
            parent.cursorUTF16 = newCaret
            return false
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isUpdating else { return }
            let raw = textView.text ?? ""
            lastSyncedText = raw
            parent.text = raw
            let loc = textView.selectedRange.location
            if parent.cursorUTF16 != loc {
                parent.cursorUTF16 = loc
            }

            // Skip attribute pass during active IME composition
            guard textView.markedTextRange == nil else { return }

            let ns = raw as NSString
            if ns.length > 0 {
                // Incrementally re-highlight only the edited line(s) in-place on NSTextStorage
                // (never replaces attributedText -> zero scroll jump, zero cursor jump, preserves Undo!)
                let caret = min(textView.selectedRange.location, ns.length)
                let lineRange = ns.lineRange(for: NSRange(location: caret, length: 0))
                let lineText = ns.substring(with: lineRange).trimmingCharacters(in: .whitespacesAndNewlines)
                let start = max(0, caret - 1)
                let target: NSRange
                if lineText.hasPrefix(":::") {
                    let spanLen = min(ns.length - lineRange.location, 4096)
                    target = NSRange(location: lineRange.location, length: max(1, spanLen))
                } else {
                    let len = min(ns.length - start, max(1, textView.selectedRange.length + 2))
                    target = NSRange(location: start, length: len)
                }
                isUpdating = true
                LeafHighlighter.applyHighlightingInPlace(
                    to: textView.textStorage,
                    range: target,
                    palette: parent.palette,
                    fontSize: 14.5
                )
                if !parent.findMatches.isEmpty {
                    lastFindSignature = nil
                }
                textView.typingAttributes = LeafHighlighter.baseSourceAttributes(
                    palette: parent.palette,
                    fontSize: 14.5
                )
                isUpdating = false
            }
        }
    }
}

/// Preview-before-apply confirmation sheet & Berean Evidence Workbench for offline draft
/// conversion (`::: ... :::` or dropped rough notes). Presented from both Reader Omnibox and Raw.
struct ConvertPreviewSheet: View {
    @Bindable var store: ReaderStore
    let pending: PendingConvertState
    let onApplied: () -> Void
    @State private var hintDraft: String = ""
    @State private var claimDraft: String = ""
    @State private var hintOpen: Bool = false
    @FocusState private var brainstormInputFocused: Bool

    private var activePending: PendingConvertState {
        store.pendingConvert ?? pending
    }

    private var title: String {
        let cur = activePending
        if cur.mode == .brainstorm {
            return "Brainstorm & anchor"
        }
        if cur.mode == .file, let name = cur.filename, !name.isEmpty {
            return "Convert \(name)"
        }
        return "Convert draft"
    }

    private var showChecklist: Bool {
        let cur = activePending
        return cur.mode != .brainstorm && cur.anchorRef == nil && cur.artifacts.count > 1
    }

    private var includedCount: Int {
        let cur = activePending
        if showChecklist {
            let excluded = Set(cur.excludedArtifactIndices)
            return cur.artifacts.filter { !excluded.contains($0.index) }.count
        }
        return cur.convertedArtifacts
    }

    private var canApply: Bool {
        let cur = activePending
        if showChecklist {
            return includedCount > 0 && cur.changed
        }
        return cur.mode == .inline
            ? cur.changed
            : (cur.convertedArtifacts > 0 && !cur.preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    static func extractXrefTargetRef(from preview: String) -> String? {
        for rawLine in preview.components(separatedBy: .newlines) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            let parts = trimmed.split(separator: " ", omittingEmptySubsequences: true)
            if parts.count >= 3, parts[0].lowercased() == "xref" {
                let op = parts[1]
                if op == "->" || op == "<->" || op == "--" {
                    let target = String(parts[2]).trimmingCharacters(in: CharacterSet(charactersIn: "["))
                    if !target.isEmpty { return target }
                }
            }
        }
        return nil
    }

    static func extractMarkPhrase(from preview: String) -> (quote: String, style: MarkStyle)? {
        for rawLine in preview.components(separatedBy: .newlines) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard trimmed.lowercased().hasPrefix("mark ") else { continue }
            let rest = trimmed.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard let spaceIdx = rest.firstIndex(of: " ") else { continue }
            let styleRaw = String(rest[..<spaceIdx]).lowercased()
            guard let style = MarkStyle(rawValue: styleRaw) else { continue }
            let tail = rest[rest.index(after: spaceIdx)...].trimmingCharacters(in: .whitespaces)
            guard tail.hasPrefix("\"") else { continue }
            let afterOpen = tail.index(after: tail.startIndex)
            if let closeIdx = tail[afterOpen...].firstIndex(of: "\""), closeIdx > afterOpen {
                return (String(tail[afterOpen..<closeIdx]), style)
            }
        }
        return nil
    }

    static func attachmentVerseRef(for art: CoreConvertArtifactPreview) -> String {
        if art.kind == "xref", let target = extractXrefTargetRef(from: art.preview) {
            return target
        }
        return art.ref
    }

    private func buildVersePreviewText(
        ref: String,
        maxVerses: Int,
        phrase: (quote: String, style: MarkStyle)? = nil,
        palette p: ThemePalette
    ) -> (text: AttributedString?, count: Int, remainingVerses: Int) {
        let allVerses = BibleCanon.expandRefToVerses(ref)
        let slice = Array(allVerses.prefix(maxVerses))
        let entries = slice.compactMap { store.corpus.verse($0) }
        guard !entries.isEmpty else { return (nil, 0, 0) }

        var result = AttributedString()
        for (idx, entry) in entries.enumerated() {
            if idx > 0 {
                result.append(AttributedString(" "))
            }
            var numAttr = AttributedString("\(entry.verse) ")
            numAttr.font = InterleafFonts.mono(10.5, weight: .semibold)
            numAttr.foregroundColor = p.inkFaint
            result.append(numAttr)

            let body = entry.text(for: store.translation)
            var bodyAttr = AttributedString(body)
            if let phrase, !phrase.quote.isEmpty,
               let sp = InterleafFFI.findPhraseSpan(in: body, quote: phrase.quote),
               let strRange = Range(NSRange(location: sp.start, length: sp.end - sp.start), in: body),
               let range = Range(strRange, in: bodyAttr) {
                if phrase.style == .underline {
                    bodyAttr[range].underlineStyle = .single
                } else {
                    bodyAttr[range].backgroundColor = p.highlightColor(for: phrase.style)
                }
            }
            result.append(bodyAttr)
        }
        let remaining = max(0, allVerses.count - entries.count)
        if remaining > 0 {
            result.append(AttributedString(" …"))
        }
        return (result, entries.count, remaining)
    }

    private static func summarizeArtifact(_ art: CoreConvertArtifactPreview) -> String {
        let lines = art.preview
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("@") }
        guard let first = lines.first else { return "" }
        if art.kind == "note" {
            if first.lowercased().hasPrefix("note:") {
                let body = lines.count > 1 ? lines[1] : ""
                return body.hasPrefix("- ") ? String(body.dropFirst(2)) : body
            }
            if let qStart = first.firstIndex(of: "\""),
               let qEnd = first.lastIndex(of: "\""),
               qEnd > qStart {
                return String(first[first.index(after: qStart)..<qEnd])
            }
            return first
        }
        if art.kind == "xref" {
            let parts = first.split(separator: " ", omittingEmptySubsequences: true)
            if parts.count >= 3 {
                let op = parts[1]
                let arrow = op == "<->" ? "↔" : (op == "--" ? "—" : "→")
                let target = String(parts[2]).trimmingCharacters(in: CharacterSet(charactersIn: "["))
                return "\(arrow) \(BibleCanon.humanRefLabel(target))"
            }
        }
        if let bracket = first.range(of: #"\s*\[[^\]]*\]\s*$"#, options: .regularExpression) {
            return String(first[..<bracket.lowerBound]).trimmingCharacters(in: .whitespaces)
        }
        return first
    }

    private static let isoDateFormatter: DateFormatter = {
        let df = DateFormatter()
        df.calendar = Calendar(identifier: .gregorian)
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone.current
        df.dateFormat = "yyyy-MM-dd"
        return df
    }()

    private func convertDateBinding(for cur: PendingConvertState) -> Binding<Date> {
        let activeISO = cur.dateOverride ?? cur.effectiveDate ?? cur.focusedDraft?.date ?? cur.noteDateISO ?? LeafMutations.todayISO()
        let currentDate = Self.isoDateFormatter.date(from: activeISO) ?? Date()
        return Binding(
            get: { currentDate },
            set: { newDate in
                let nextISO = Self.isoDateFormatter.string(from: newDate)
                if nextISO != activeISO {
                    InterleafHaptics.select()
                    store.updatePendingConvertDate(nextISO)
                }
            }
        )
    }

    var body: some View {
        let _ = store.corpus.revision
        let p = store.palette
        let cur = activePending
        let excludedSet = Set(cur.excludedArtifactIndices)
        let previewText = cur.preview.trimmingCharacters(in: .whitespacesAndNewlines)
        let draftTotal = cur.draftLines.count
        let draftPos = min(max(cur.draftIndex + 1, 1), max(draftTotal, 1))
        let showEvidenceWorkbench = cur.mode == .brainstorm || (cur.focusedDraft != nil && (
            (cur.artifacts.isEmpty && cur.remainingBlocks > 0)
                || cur.anchorRef != nil
                || !cur.evidenceRefs.isEmpty
                || (cur.artifacts.isEmpty && !cur.hint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !cur.evidenceCandidates.isEmpty)
        ))
        let showPreviewPane = !showEvidenceWorkbench || cur.anchorRef != nil || (cur.mode == .brainstorm && cur.convertedArtifacts > 0)
        let showHintBar = !showEvidenceWorkbench && (hintOpen || !cur.hint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        let applyLabel: String = {
            if showChecklist && includedCount > 1 { return "Apply \(includedCount)" }
            if previewText.isEmpty && cur.changed { return "Remove empty draft" }
            return "Apply"
        }()

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    // 0. Quiet inline date selector (defaults to draft creation date; tappable to modify)
                    HStack(spacing: 8) {
                        Image(systemName: "calendar")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(cur.dateOverride != nil ? p.accent : p.inkFaint)
                        DatePicker(
                            "Note date",
                            selection: convertDateBinding(for: cur),
                            displayedComponents: .date
                        )
                        .labelsHidden()
                        .datePickerStyle(.compact)
                        .tint(p.accent)
                        Spacer(minLength: 0)
                        if cur.dateOverride != nil {
                            Button {
                                InterleafHaptics.soft()
                                store.updatePendingConvertDate(nil)
                            } label: {
                                Image(systemName: "arrow.counterclockwise")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(p.inkSoft)
                                    .frame(width: 28, height: 28)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Reset to draft date")
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 6)
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5)
                    }

                    // 1. Optional Hint input strip (hidden unless toggled on already-parsed drafts)
                    if showHintBar {
                        HStack(spacing: 8) {
                            TextField(
                                "Passage or #tag hint (e.g. \(BibleCanon.humanRefLabel(store.effectiveRawChapter)) #sermon)",
                                text: $hintDraft
                            )
                            .font(InterleafFonts.ui(13.5))
                            .foregroundStyle(p.ink)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(canApply ? .done : .return)
                            .padding(.horizontal, 10)
                            .frame(height: 36)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .stroke(p.borderStrong, lineWidth: 1)
                            )
                            .onChange(of: hintDraft) { _, newValue in
                                if newValue != cur.hint {
                                    store.updatePendingConvertHint(newValue)
                                }
                            }
                            .onSubmit {
                                if canApply, store.applyPendingConvert() {
                                    onApplied()
                                }
                            }

                            if !hintDraft.isEmpty {
                                Button {
                                    InterleafHaptics.soft()
                                    hintDraft = ""
                                    store.updatePendingConvertHint("")
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(p.inkFaint)
                                        .frame(width: 28, height: 28)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Clear hint")
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(p.sheetBg)

                        Rectangle().fill(p.border).frame(height: 0.5)
                    }

                    // 2. Original Scripture text preview on Paper (single-artifact converts)
                    if !showEvidenceWorkbench && !showChecklist, let art = cur.artifacts.first, cur.artifacts.count == 1 {
                        let verseRef = Self.attachmentVerseRef(for: art)
                        let phrase = art.kind == "mark" ? Self.extractMarkPhrase(from: art.preview) : nil
                        let excerpt = buildVersePreviewText(ref: verseRef, maxVerses: 12, phrase: phrase, palette: p)
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(BibleCanon.humanRefLabel(verseRef))
                                    .font(InterleafFonts.mono(11.5, weight: .semibold))
                                    .foregroundStyle(p.accentInk)
                                    .monospacedDigit()
                                Spacer(minLength: 4)
                                if excerpt.remainingVerses > 0 {
                                    Text("+\(excerpt.remainingVerses) more")
                                        .font(InterleafFonts.mono(10.5))
                                        .foregroundStyle(p.inkFaint)
                                        .monospacedDigit()
                                }
                                Text(store.translation.rawValue)
                                    .font(InterleafFonts.mono(10.5, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                            }
                            if let attr = excerpt.text {
                                Text(attr)
                                    .font(InterleafFonts.serif(15.5))
                                    .lineSpacing(4.5)
                                    .foregroundStyle(p.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                            } else {
                                Text("Loading passage text…")
                                    .font(InterleafFonts.ui(12))
                                    .foregroundStyle(p.inkFaint)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                        .background(p.bg)

                        Rectangle().fill(p.border).frame(height: 0.5)
                    }

                    // 3. Full-bleed Matte Sumi Ink .leaf preview (zero nested scroll box, zero dead void)
                    if showPreviewPane {
                        Group {
                            if previewText.isEmpty {
                                Text(showChecklist ? "No items selected — draft stays in :::" : "Empty draft block will be removed.")
                                    .font(InterleafFonts.ui(13))
                                    .foregroundStyle(ThemePalette.ink.inkSoft)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.horizontal, 18)
                                    .padding(.vertical, 14)
                            } else {
                                Text(LeafHighlighter.attributedScript(previewText, palette: .ink, fontSize: 13))
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.horizontal, 18)
                                    .padding(.vertical, 14)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(ThemePalette.ink.bg)

                        Rectangle().fill(p.border).frame(height: 0.5)
                    }

                    // 4. Multi-item clickable checklist on sheet surface with full unbroken Scripture excerpts
                    if showChecklist {
                        VStack(spacing: 0) {
                            ForEach(Array(cur.artifacts.enumerated()), id: \.element.index) { idx, art in
                                let included = !excludedSet.contains(art.index)
                                let xrefTarget = art.kind == "xref" ? Self.extractXrefTargetRef(from: art.preview) : nil
                                let verseRef = xrefTarget ?? art.ref
                                let phrase = art.kind == "mark" ? Self.extractMarkPhrase(from: art.preview) : nil
                                let excerpt = buildVersePreviewText(ref: verseRef, maxVerses: 2, phrase: phrase, palette: p)
                                let snippet = art.kind == "xref" ? "" : Self.summarizeArtifact(art)
                                let refTitle = xrefTarget.map {
                                    "\(BibleCanon.humanRefLabel(art.ref)) → \(BibleCanon.humanRefLabel($0))"
                                } ?? BibleCanon.humanRefLabel(art.ref)
                                if idx > 0 {
                                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5)
                                        .padding(.leading, 43)
                                }
                                Button {
                                    store.togglePendingConvertArtifact(art.index)
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 10) {
                                            ZStack {
                                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                    .fill(included ? p.accent : p.bg)
                                                    .frame(width: 17, height: 17)
                                                    .overlay(
                                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                            .stroke(included ? p.accent : p.borderStrong, lineWidth: 1)
                                                    )
                                                if included {
                                                    Image(systemName: "checkmark")
                                                        .font(.system(size: 10, weight: .bold))
                                                        .foregroundStyle(p.bg)
                                                }
                                            }
                                            Text(refTitle)
                                                .font(InterleafFonts.mono(12, weight: .semibold))
                                                .foregroundStyle(p.accentInk)
                                                .monospacedDigit()
                                                .lineLimit(1)
                                            Spacer(minLength: 4)
                                            Text(art.kind)
                                                .font(InterleafFonts.mono(11))
                                                .foregroundStyle(p.inkFaint)
                                        }
                                        VStack(alignment: .leading, spacing: 3) {
                                            if let attr = excerpt.text {
                                                Text(attr)
                                                    .font(InterleafFonts.serif(13.5))
                                                    .lineSpacing(3)
                                                    .foregroundStyle(p.ink)
                                                    .lineLimit(2)
                                            }
                                            if !snippet.isEmpty {
                                                Text(snippet)
                                                    .font(InterleafFonts.ui(12))
                                                    .foregroundStyle(p.inkFaint)
                                                    .lineLimit(1)
                                            }
                                        }
                                        .padding(.leading, 27)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 11)
                                    .opacity(included ? 1.0 : 0.48)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .background(p.sheetBg)
                    }

                    // 5. Unanchored draft evidence workbench (or live Brainstorm mode)
                    if showEvidenceWorkbench && (cur.focusedDraft != nil || cur.mode == .brainstorm) {
                        VStack(alignment: .leading, spacing: 12) {
                            VStack(alignment: .leading, spacing: 6) {
                                TextField(
                                    cur.mode == .brainstorm
                                        ? "Write a thought, claim, or intuition to weigh against Scripture…"
                                        : "Draft claim",
                                    text: $claimDraft,
                                    axis: .vertical
                                )
                                    .focused($brainstormInputFocused)
                                    .font(InterleafFonts.serif(14.5))
                                    .foregroundStyle(p.ink)
                                    .lineLimit(cur.mode == .brainstorm ? 2...5 : 1...4)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .stroke(p.border, lineWidth: 1)
                                    )
                                    .onAppear {
                                        if claimDraft.isEmpty {
                                            claimDraft = cur.draftText.isEmpty ? (cur.focusedDraft?.text ?? "") : cur.draftText
                                        }
                                    }
                                    .onChange(of: claimDraft) { _, newValue in
                                        if newValue != cur.draftText {
                                            store.updatePendingConvertDraftText(newValue)
                                        }
                                    }

                                if let tags = cur.focusedDraft?.tags, !tags.isEmpty {
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        HStack(spacing: 6) {
                                            ForEach(tags, id: \.self) { tag in
                                                Text(tag)
                                                    .font(InterleafFonts.mono(11))
                                                    .foregroundStyle(p.accentInk)
                                                    .padding(.horizontal, 8)
                                                    .padding(.vertical, 2.5)
                                                    .background(p.subtle, in: Capsule())
                                                    .overlay(Capsule().stroke(p.border, lineWidth: 1))
                                            }
                                        }
                                    }
                                }
                            }

                            TextField(
                                "Search Scripture or type a ref (e.g. \(BibleCanon.humanRefLabel(store.effectiveRawChapter)), pray for enemies)",
                                text: $hintDraft
                            )
                            .font(InterleafFonts.ui(14))
                            .foregroundStyle(p.ink)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(canApply ? .done : .return)
                            .padding(.horizontal, 12)
                            .frame(height: 38)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(p.border, lineWidth: 1)
                            )
                            .onChange(of: hintDraft) { _, newValue in
                                if newValue != cur.hint {
                                    store.updatePendingConvertHint(newValue)
                                }
                            }
                            .onSubmit {
                                if canApply, store.applyPendingConvert() {
                                    onApplied()
                                }
                            }

                            if cur.anchorRef != nil || !cur.evidenceRefs.isEmpty {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 6) {
                                        if let anchor = cur.anchorRef {
                                            Button {
                                                store.selectPendingConvertAnchor(anchor)
                                            } label: {
                                                HStack(spacing: 4) {
                                                    Text("@\(BibleCanon.humanRefLabel(anchor))")
                                                        .font(InterleafFonts.mono(11.5, weight: .semibold))
                                                        .monospacedDigit()
                                                    Image(systemName: "xmark")
                                                        .font(.system(size: 9, weight: .bold))
                                                }
                                                .foregroundStyle(p.bg)
                                                .padding(.horizontal, 9)
                                                .padding(.vertical, 4)
                                                .background(p.accent, in: Capsule())
                                            }
                                            .buttonStyle(.plain)
                                        }
                                        ForEach(cur.evidenceRefs) { ev in
                                            HStack(spacing: 3) {
                                                Button {
                                                    store.cyclePendingConvertEvidenceRel(ev.ref)
                                                } label: {
                                                    HStack(spacing: 4) {
                                                        Text("→ \(BibleCanon.humanRefLabel(ev.ref))")
                                                            .font(InterleafFonts.mono(11.5, weight: .medium))
                                                            .monospacedDigit()
                                                            .foregroundStyle(ev.rel == "contrasts" ? p.guide : p.ink)
                                                        if ev.rel != "see" {
                                                            Text(ev.rel)
                                                                .font(InterleafFonts.ui(10.5, weight: .medium))
                                                                .foregroundStyle(p.guide)
                                                        }
                                                    }
                                                    .padding(.leading, 9)
                                                    .padding(.vertical, 4)
                                                }
                                                .buttonStyle(.plain)
                                                Button {
                                                    store.togglePendingConvertEvidence(ev.ref)
                                                } label: {
                                                    Image(systemName: "xmark")
                                                        .font(.system(size: 9, weight: .semibold))
                                                        .foregroundStyle(p.inkFaint)
                                                        .padding(.trailing, 8)
                                                        .padding(.vertical, 4)
                                                }
                                                .buttonStyle(.plain)
                                            }
                                            .background(p.subtle, in: Capsule())
                                            .overlay(Capsule().stroke(p.border, lineWidth: 1))
                                        }
                                    }
                                }
                            }

                            if !cur.evidenceCandidates.isEmpty {
                                VStack(alignment: .leading, spacing: 0) {
                                    ForEach(Array(cur.evidenceCandidates.enumerated()), id: \.element.id) { idx, cand in
                                        let isAnchor = cur.anchorRef == cand.ref
                                        let picked = cur.evidenceRefs.first(where: { $0.ref == cand.ref })
                                        let isContrast = cand.kind == "contrast"
                                        if idx > 0 {
                                            Rectangle().fill(p.border).frame(height: 0.5)
                                        }
                                        VStack(alignment: .leading, spacing: 5) {
                                            HStack(spacing: 8) {
                                                Text(BibleCanon.humanRefLabel(cand.ref))
                                                    .font(InterleafFonts.mono(12, weight: .semibold))
                                                    .foregroundStyle(p.accentInk)
                                                    .monospacedDigit()
                                                Text(cand.reason)
                                                    .font(InterleafFonts.ui(11, weight: isContrast ? .medium : .regular))
                                                    .foregroundStyle(isContrast ? p.guide : p.inkFaint)
                                                    .lineLimit(1)
                                                Spacer(minLength: 4)
                                                Button {
                                                    store.selectPendingConvertAnchor(cand.ref)
                                                } label: {
                                                    Text("Anchor")
                                                        .font(InterleafFonts.ui(11, weight: .semibold))
                                                        .foregroundStyle(isAnchor ? p.bg : p.inkSoft)
                                                        .padding(.horizontal, 8)
                                                        .padding(.vertical, 3)
                                                        .background(isAnchor ? p.accent : p.bg, in: Capsule())
                                                        .overlay(Capsule().stroke(isAnchor ? p.accent : p.border, lineWidth: 1))
                                                }
                                                .buttonStyle(.plain)

                                                if cur.anchorRef != nil && !isAnchor {
                                                    Button {
                                                        if picked != nil {
                                                            store.cyclePendingConvertEvidenceRel(cand.ref)
                                                        } else {
                                                            store.togglePendingConvertEvidence(
                                                                cand.ref,
                                                                defaultRel: isContrast ? "contrasts" : "see"
                                                            )
                                                        }
                                                    } label: {
                                                        Text(picked?.rel ?? (isContrast ? "+ contrasts" : "+ see"))
                                                            .font(InterleafFonts.ui(11, weight: .semibold))
                                                            .foregroundStyle(
                                                                picked == nil
                                                                    ? (isContrast ? p.guide : p.inkSoft)
                                                                    : (picked?.rel == "contrasts" ? p.guide : p.ok)
                                                            )
                                                            .padding(.horizontal, 8)
                                                            .padding(.vertical, 3)
                                                            .background(
                                                                picked == nil ? p.bg : (picked?.rel == "contrasts" ? p.guideSoft : p.okSoft),
                                                                in: Capsule()
                                                            )
                                                            .overlay(
                                                                Capsule().stroke(
                                                                    picked == nil
                                                                        ? (isContrast ? p.guide.opacity(0.45) : p.border)
                                                                        : (picked?.rel == "contrasts" ? p.guide : p.ok),
                                                                    lineWidth: 1
                                                                )
                                                            )
                                                    }
                                                    .buttonStyle(.plain)
                                                }
                                            }
                                            Text(cand.text)
                                                .font(InterleafFonts.serif(13.5))
                                                .foregroundStyle(p.ink)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 9)
                                        .background((isAnchor || picked != nil) ? p.bg : (isContrast ? p.guideSoft : Color.clear))
                                    }
                                }
                                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .stroke(p.border, lineWidth: 1)
                                )
                            }
                        }
                        .padding(16)
                    }

                    // 6. Paraphrase cross-reference ties with original verse text preview
                    if !cur.paraphraseLinks.isEmpty {
                        let multiAnchors = Set(cur.paraphraseLinks.map(\.fromRef)).count > 1
                        Rectangle().fill(p.border).frame(height: 0.5)
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(cur.paraphraseLinks.enumerated()), id: \.element.id) { idx, link in
                                let excerpt = buildVersePreviewText(ref: link.toRef, maxVerses: 2, phrase: nil, palette: p)
                                if idx > 0 {
                                    Rectangle().fill(p.border.opacity(0.6)).frame(height: 0.5)
                                        .padding(.leading, 16)
                                }
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("“\(link.paraphrase)”")
                                        .font(InterleafFonts.serif(13.5).italic())
                                        .foregroundStyle(p.ink)
                                        .fixedSize(horizontal: false, vertical: true)
                                    HStack(spacing: 5) {
                                        Image(systemName: "arrow.right")
                                            .font(.system(size: 10, weight: .semibold))
                                            .foregroundStyle(p.inkSoft)
                                        Text(BibleCanon.humanRefLabel(link.toRef))
                                            .font(InterleafFonts.mono(11.5, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                            .monospacedDigit()
                                        if link.rel != "see" {
                                            Text(link.rel)
                                                .font(InterleafFonts.ui(11))
                                                .foregroundStyle(p.inkFaint)
                                        }
                                        if multiAnchors {
                                            Text("on \(BibleCanon.humanRefLabel(link.fromRef))")
                                                .font(InterleafFonts.ui(11))
                                                .foregroundStyle(p.inkFaint)
                                        }
                                    }
                                    if let attr = excerpt.text {
                                        Text(attr)
                                            .font(InterleafFonts.serif(13))
                                            .lineSpacing(3)
                                            .foregroundStyle(p.inkSoft)
                                            .lineLimit(2)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 10)
                            }
                        }
                        .background(p.sheetBg)
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("Recognized paraphrases tied to cross-references")
                    }
                }
                .padding(.bottom, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(p.sheetBg.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack(spacing: 8) {
                    if cur.mode == .file || (cur.mode == .brainstorm && !claimDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                        Button {
                            if store.stagePendingConvertAsDraft() {
                                onApplied()
                            }
                        } label: {
                            Text("Stage in :::")
                                .font(InterleafFonts.ui(13.5, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                                .padding(.horizontal, 12)
                                .frame(height: 44)
                                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .stroke(p.cardBorder, lineWidth: 1)
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }

                    if cur.hasElidedProse || cur.keepProse {
                        Button {
                            store.togglePendingConvertKeepProse()
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "text.alignleft")
                                    .font(.system(size: 12, weight: .semibold))
                                Text("Keep note")
                                    .font(InterleafFonts.ui(13.5, weight: .medium))
                            }
                            .foregroundStyle(cur.keepProse ? p.accentInk : p.inkSoft)
                            .padding(.horizontal, 12)
                            .frame(height: 44)
                            .background(
                                cur.keepProse ? p.accentSoft : p.cardBg,
                                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(cur.keepProse ? p.accent.opacity(0.45) : p.cardBorder, lineWidth: 1)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(cur.keepProse ? .isSelected : [])
                        .accessibilityLabel("Keep draft prose as note")
                    }

                    if draftTotal > 1 {
                        Button {
                            store.skipPendingConvertDraft()
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "forward.end")
                                    .font(.system(size: 12, weight: .semibold))
                                Text("Skip")
                                    .font(InterleafFonts.ui(14, weight: .semibold))
                            }
                            .foregroundStyle(p.inkSoft)
                            .padding(.horizontal, 14)
                            .frame(height: 44)
                            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }

                    Button {
                        if store.applyPendingConvert() {
                            onApplied()
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "checkmark")
                                .font(.system(size: 13.5, weight: .semibold))
                            Text(applyLabel)
                                .font(InterleafFonts.ui(14.5, weight: .semibold))
                        }
                        .foregroundStyle(canApply ? p.onAccent : p.inkFaint)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(
                            canApply ? p.accent : p.subtle,
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canApply)
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 10)
                .background(
                    Rectangle()
                        .fill(p.sheetBg.opacity(0.96))
                        .overlay(alignment: .top) {
                            Rectangle().fill(p.border.opacity(0.7)).frame(height: 0.5)
                        }
                        .ignoresSafeArea(edges: .bottom)
                )
            }
            .navigationTitle(draftTotal > 1 ? "\(title) (\(draftPos)/\(draftTotal))" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if draftTotal > 1 {
                    ToolbarItemGroup(placement: .topBarLeading) {
                        Button {
                            store.stepPendingConvertDraft(delta: -1)
                        } label: {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 13.5, weight: .semibold))
                        }
                        .accessibilityLabel("Previous draft")

                        Button {
                            store.stepPendingConvertDraft(delta: 1)
                        } label: {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 13.5, weight: .semibold))
                        }
                        .accessibilityLabel("Next draft")
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if !showEvidenceWorkbench && !cur.artifacts.isEmpty {
                        Button {
                            InterleafHaptics.soft()
                            if showHintBar && !cur.hint.isEmpty {
                                hintDraft = ""
                                store.updatePendingConvertHint("")
                            }
                            hintOpen.toggle()
                        } label: {
                            Text("Hint")
                                .font(InterleafFonts.ui(13.5, weight: showHintBar ? .semibold : .medium))
                                .foregroundStyle(showHintBar ? p.accent : p.inkSoft)
                        }
                    }

                    Button {
                        InterleafHaptics.soft()
                        store.pendingConvert = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.inkSoft)
                    }
                    .accessibilityLabel("Close convert preview")
                }
            }
        }
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .onChange(of: cur.targetLine) { _, _ in
            hintDraft = cur.hint
            claimDraft = cur.draftText.isEmpty ? (cur.focusedDraft?.text ?? "") : cur.draftText
            hintOpen = false
        }
        .onAppear {
            store.corpus.loadFullCorpusIfNeeded()
            hintDraft = cur.hint
            claimDraft = cur.draftText.isEmpty ? (cur.focusedDraft?.text ?? "") : cur.draftText
            if cur.mode == .brainstorm && claimDraft.isEmpty {
                brainstormInputFocused = true
            }
        }
    }
}
