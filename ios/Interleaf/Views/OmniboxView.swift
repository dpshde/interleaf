import SwiftUI
import UIKit

/// Pure, testable index stepper for hardware-keyboard ↑/↓ navigation in Omnibox & Filter lists.
enum OmniboxKeyboardNavigator {
    static func nextIndex(current: Int, delta: Int, count: Int) -> Int {
        guard count > 0 else { return 0 }
        let clamped = max(0, min(current, count - 1))
        return ((clamped + delta) % count + count) % count
    }
}

/// Layer 1 — Old Growth Mobile Search Sheet:
/// One job — find any passage, phrase, tag, Strong's word, or study artifact — at the calculator floor.
/// Single unified syntax-highlighted wrapping search bar (filter integrated inline), zero duplicated settings/chrome,
/// inset-grouped Fold-White cards, and human-formatted Scripture citations throughout.
struct OmniboxView: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.interleafDesktopSheet) private var isDesktopSheet
    @Bindable var store: ReaderStore
    @State private var inputFocused: Bool = true
    @State private var blurToken: Int = 0
    @State private var selectedIndex: Int = 0
    @State private var selectedFilterIndex: Int = 0
    @State private var keyboardNavActive: Bool = false
    @State private var hoveredRowId: String? = nil
    @State private var saveViewAlertOpen: Bool = false
    @State private var saveViewNameDraft: String = ""
    @State private var saveViewQueryDraft: String = ""
    @State private var cachedResults = OmniResults(entries: [], totalMatches: 0, error: nil, guide: nil)
    @State private var cachedQueryParts: CoreQueryParts = .empty
    @State private var cachedCompletions: [LeafIntelliSenseItem] = []
    @State private var cachedSaveableQuery: String? = nil

    private static let queryTargets = ["verses", "marks", "xrefs", "notes", "reads", "artifacts", "chapters", "chains", "drafts"]

    private var isCommandMode: Bool {
        store.omniInput.trimmingCharacters(in: .whitespaces).hasPrefix(">")
    }

    var body: some View {
        let p = store.palette
        let results = cachedResults
        let structured: CoreQueryParts? = cachedQueryParts.isStructured ? cachedQueryParts : nil
        let saveableQuery = results.error == nil && !isCommandMode ? cachedSaveableQuery : nil
        let isCompletedQuery = structured != nil && results.totalMatches > 0 && !store.omniInput.hasSuffix(" ")
        let showCompletions = !cachedCompletions.isEmpty && !isCompletedQuery && !isCommandMode && !store.omniInput.trimmingCharacters(in: .whitespaces).hasPrefix("#")

        VStack(spacing: 0) {
            // Single elevated Fold-White search bar anchored cleanly below the native sheet grabber (compact)
            // or flush inside the floating dialog (Mac / regular iPad)
            searchBar(palette: p, isStructured: structured != nil, results: results)
                .padding(.horizontal, 16)
                .padding(.top, isDesktopSheet ? 16 : 24)
                .padding(.bottom, 10)

            // Interactive QL Token Bar (structured clauses, live completions, Pin as Rule, Save view)
            if (structured != nil || showCompletions || saveableQuery != nil), !store.filterPickerOpen {
                tokenBar(
                    structured: structured,
                    completions: showCompletions ? cachedCompletions : [],
                    saveableQuery: saveableQuery,
                    resultCount: results.totalMatches,
                    palette: p
                )
            }

            // Body: Filter Builder, Calm Study Index Launchpad, or Grouped Results
            if store.filterPickerOpen {
                filterBuilderBody(palette: p)
            } else if store.omniInput.trimmingCharacters(in: .whitespaces).isEmpty {
                emptyLaunchpad(palette: p)
            } else {
                activeResultsList(results: results, palette: p)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.sheetBg.ignoresSafeArea())
        .tint(p.accent)
        .preferredColorScheme(store.theme.colorScheme)
        .onAppear {
            store.ensureReaderWorkspaceFresh()
            store.corpus.loadSearchPackIfNeeded()
            refreshCachedResults()
        }
        .onDisappear {
            blurToken += 1
            inputFocused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .onChange(of: store.omniInput) { _, _ in
            selectedIndex = 0
            keyboardNavActive = false
            refreshCachedResults()
        }
        .onChange(of: store.filterSearch) { _, _ in
            selectedFilterIndex = 0
            keyboardNavActive = false
        }
        .onChange(of: store.filterPickerOpen) { _, _ in
            selectedFilterIndex = 0
            keyboardNavActive = false
        }
        .onChange(of: store.workspaceRevision) { _, _ in
            refreshCachedResults()
        }
        .onChange(of: store.translation) { _, _ in
            refreshCachedResults()
        }
        .onChange(of: store.corpus.revision) { _, _ in
            refreshCachedResults()
        }
        .alert("Save Query View", isPresented: $saveViewAlertOpen) {
            TextField("View name", text: $saveViewNameDraft)
            Button("Save") {
                store.saveQueryView(name: saveViewNameDraft, query: saveViewQueryDraft)
            }
            Button("Save & Open in Raw") {
                if let saved = store.saveQueryView(name: saveViewNameDraft, query: saveViewQueryDraft) {
                    DispatchQueue.main.async {
                        store.openSavedViewInRaw(id: saved.id)
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Use this saved query as a 2-way editable view on the Raw page.\n\(saveViewQueryDraft)")
        }
    }

    // MARK: - Unified Auto-Wrapping Search Bar (Inline Filter Toggle, Zero Orphan Buttons)

    @ViewBuilder
    private func searchBar(palette p: ThemePalette, isStructured: Bool, results: OmniResults) -> some View {
        let isFocused = inputFocused
        let activeText = store.filterPickerOpen ? store.filterSearch : store.omniInput
        let queryLike = !store.filterPickerOpen && (isStructured || LeafHighlighter.isStructuredQueryLike(store.omniInput))
        let unifiedText = Binding<String>(
            get: { store.filterPickerOpen ? store.filterSearch : store.omniInput },
            set: { next in
                if store.filterPickerOpen {
                    store.filterSearch = next
                } else {
                    store.omniInput = next
                }
            }
        )

        HStack(alignment: .top, spacing: 10) {
            Image(systemName: store.filterPickerOpen ? "line.3.horizontal.decrease" : (isCommandMode ? "chevron.right" : "magnifyingglass"))
                .font(.system(size: isCommandMode && !store.filterPickerOpen ? 14.5 : 16, weight: .medium))
                .foregroundStyle((isFocused || store.filterPickerOpen || isCommandMode) ? p.accent : p.inkFaint)
                .padding(.top, 2)

            ZStack(alignment: .topLeading) {
                Text(store.filterPickerOpen ? "Filter by book, Strong's, blame, #tag…" : "Search Scripture, notes, Strong's, or > commands…")
                    .font(InterleafFonts.ui(16))
                    .foregroundStyle(p.inkFaint)
                    .opacity(activeText.isEmpty ? 1 : 0)
                    .allowsHitTesting(false)
                SyntaxQueryField(
                    text: unifiedText,
                    autoFocus: true,
                    blurToken: blurToken,
                    palette: p,
                    isStructured: !isCommandMode && queryLike,
                    onFocusChange: { focused in
                        if inputFocused != focused {
                            inputFocused = focused
                        }
                    },
                    onMoveSelection: { delta in
                        keyboardNavActive = true
                        if store.filterPickerOpen {
                            let count = buildFilterChoices().count
                            selectedFilterIndex = OmniboxKeyboardNavigator.nextIndex(
                                current: selectedFilterIndex,
                                delta: delta,
                                count: count
                            )
                        } else if !results.entries.isEmpty {
                            selectedIndex = OmniboxKeyboardNavigator.nextIndex(
                                current: selectedIndex,
                                delta: delta,
                                count: results.entries.count
                            )
                        }
                    },
                    onEscape: {
                        if store.filterPickerOpen {
                            store.filterPickerOpen = false
                        } else {
                            closeOmnibox()
                        }
                    },
                    onSubmit: {
                        if store.filterPickerOpen {
                            let choices = buildFilterChoices()
                            let idx = max(0, min(selectedFilterIndex, choices.count - 1))
                            if choices.indices.contains(idx) {
                                InterleafHaptics.select()
                                applyFilterChoice(choices[idx])
                            }
                        } else if !results.entries.isEmpty {
                            let idx = max(0, min(selectedIndex, results.entries.count - 1))
                            executeEntry(results.entries[idx])
                        }
                    }
                )
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if !activeText.isEmpty {
                clearFieldButton(palette: p) {
                    if store.filterPickerOpen {
                        store.filterSearch = ""
                    } else {
                        store.omniInput = ""
                    }
                }
            }

            // Subtle hairline divider + integrated > commands & filter toggles inside the bar
            Rectangle()
                .fill(p.border.opacity(0.7))
                .frame(width: 0.75, height: 18)
                .padding(.top, 2)

            Button {
                InterleafHaptics.tap()
                withAnimation(InterleafMotion.snap) {
                    store.filterPickerOpen = false
                    if isCommandMode {
                        store.omniInput = ""
                    } else {
                        store.omniInput = "> "
                    }
                }
            } label: {
                Image(systemName: isCommandMode && !store.filterPickerOpen ? "chevron.right.circle.fill" : "chevron.right")
                    .font(.system(size: isCommandMode && !store.filterPickerOpen ? 17 : 14, weight: .semibold))
                    .foregroundStyle(isCommandMode && !store.filterPickerOpen ? p.accent : p.inkSoft)
                    .frame(width: 24, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .help(isCommandMode ? "Exit commands" : "Commands (type >)")
            .accessibilityLabel(isCommandMode ? "Exit commands" : "Browse commands")

            Button {
                InterleafHaptics.tap()
                withAnimation(InterleafMotion.snap) {
                    store.filterPickerOpen.toggle()
                }
            } label: {
                Image(systemName: store.filterPickerOpen ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
                    .font(.system(size: store.filterPickerOpen ? 18 : 15.5, weight: .medium))
                    .foregroundStyle(store.filterPickerOpen ? p.accent : p.inkSoft)
                    .frame(width: 24, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .help(store.filterPickerOpen ? "Close filters" : "Browse filters")
            .accessibilityLabel(store.filterPickerOpen ? "Close filters" : "Browse filters")

            if isDesktopSheet {
                Button {
                    InterleafHaptics.soft()
                    closeOmnibox()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(p.inkSoft)
                        .frame(width: 24, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .help("Close search (Esc)")
                .accessibilityLabel("Close search")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 15, style: .continuous)
                .fill(p.cardBg)
                .shadow(color: p.cardShadow, radius: 7, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 15, style: .continuous)
                .stroke(isFocused ? p.accent.opacity(0.45) : p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func clearFieldButton(palette p: ThemePalette, action: @escaping () -> Void) -> some View {
        Button {
            InterleafHaptics.soft()
            action()
        } label: {
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 16))
                .foregroundStyle(p.inkFaint.opacity(0.8))
                .padding(.top, 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear")
    }

    // MARK: - Unified Query Token Bar (Single-Source Rust `parse_query_parts` + `complete_leaf`)

    private func resolveQueryParts(_ input: String) -> CoreQueryParts {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .empty }
        let parsed = InterleafFFI.parseQueryParts(trimmed)
        if parsed.isStructured {
            return parsed
        }
        // Keep the target pill visible mid-typing (e.g. `verses where `)
        let first = trimmed.split(maxSplits: 1, whereSeparator: \.isWhitespace).first.map { String($0).lowercased() } ?? ""
        if Self.queryTargets.contains(first) {
            return CoreQueryParts(
                ok: false,
                isStructured: true,
                target: first,
                whereExpr: "",
                clauses: [],
                groupBy: nil,
                orderBy: nil,
                limit: nil
            )
        }
        return .empty
    }

    private func rebuildQuery(
        target: String,
        clauses: [String],
        groupBy: String?,
        orderBy: CoreQueryOrderBy?,
        limit: Int?
    ) -> String {
        var out = target
        if !clauses.isEmpty {
            out += " where \(clauses.joined(separator: " and "))"
        }
        if let groupBy, !groupBy.isEmpty {
            out += " group by \(groupBy)"
        }
        if let orderBy {
            out += " order by \(orderBy.field)\(orderBy.direction == "desc" ? " desc" : "")"
        }
        if let limit {
            out += " limit \(limit)"
        }
        return out
    }

    private func applyCompletion(_ item: LeafIntelliSenseItem) {
        let ns = store.omniInput as NSString
        let safeStart = max(0, min(item.replaceStart, ns.length))
        let safeEnd = max(safeStart, min(item.replaceEnd, ns.length))
        let next = ns.replacingCharacters(in: NSRange(location: safeStart, length: safeEnd - safeStart), with: item.insertText)
        store.omniInput = next
    }

    @ViewBuilder
    private func tokenBar(
        structured: CoreQueryParts?,
        completions: [LeafIntelliSenseItem],
        saveableQuery: String?,
        resultCount: Int,
        palette p: ThemePalette
    ) -> some View {
        let existingSavedView = saveableQuery.flatMap { q in
            store.savedViews.first(where: { $0.query.lowercased() == q.lowercased() })
        }

        HStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let structured {
                        Menu {
                            ForEach(Self.queryTargets, id: \.self) { t in
                                Button(t) {
                                    InterleafHaptics.select()
                                    store.omniInput = rebuildQuery(
                                        target: t,
                                        clauses: structured.clauses,
                                        groupBy: structured.groupBy,
                                        orderBy: structured.orderBy,
                                        limit: structured.limit
                                    )
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(structured.target)
                                    .font(InterleafFonts.mono(12, weight: .semibold))
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 9, weight: .bold))
                            }
                            .foregroundStyle(p.accentInk)
                            .padding(.horizontal, 10)
                            .frame(height: 28)
                            .background(p.accentSoft, in: Capsule())
                        }

                        ForEach(structured.clauses, id: \.self) { clause in
                            Button {
                                InterleafHaptics.soft()
                                removeClause(clause, from: structured)
                            } label: {
                                HStack(spacing: 4) {
                                    Text(Self.formatReadableText(clause))
                                        .font(InterleafFonts.mono(11.5, weight: .medium))
                                        .foregroundStyle(p.inkSoft)
                                    Image(systemName: "xmark")
                                        .font(.system(size: 8.5, weight: .bold))
                                        .foregroundStyle(p.inkFaint)
                                }
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .background(p.cardBg, in: Capsule())
                                .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }

                        if let gb = structured.groupBy, !gb.isEmpty {
                            Button {
                                InterleafHaptics.soft()
                                store.omniInput = rebuildQuery(
                                    target: structured.target,
                                    clauses: structured.clauses,
                                    groupBy: nil,
                                    orderBy: structured.orderBy,
                                    limit: structured.limit
                                )
                            } label: {
                                HStack(spacing: 4) {
                                    Text("group: \(gb)")
                                        .font(InterleafFonts.mono(11.5, weight: .medium))
                                        .foregroundStyle(p.inkSoft)
                                    Image(systemName: "xmark")
                                        .font(.system(size: 8.5, weight: .bold))
                                        .foregroundStyle(p.inkFaint)
                                }
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .background(p.cardBg, in: Capsule())
                                .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    // Live Rust IntelliSense completion pills while composing a query
                    if !completions.isEmpty {
                        if structured != nil {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                        }
                        ForEach(Array(completions.prefix(5))) { item in
                            Button {
                                InterleafHaptics.select()
                                applyCompletion(item)
                            } label: {
                                Text(item.label)
                                    .font(InterleafFonts.mono(11.5, weight: .medium))
                                    .foregroundStyle(p.accentInk)
                                    .padding(.horizontal, 10)
                                    .frame(height: 28)
                                    .background(p.subtle, in: Capsule())
                                    .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .help(item.detail)
                        }
                    }

                    // Pin as Rule swatches for `verses where ...`
                    if let structured, structured.target == "verses", !structured.whereExpr.isEmpty, resultCount > 0 {
                        let whereExpr = structured.whereExpr
                        HStack(spacing: 6) {
                            Image(systemName: "highlighter")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                            ForEach(MarkStyle.quickSwatches, id: \.self) { st in
                                Button {
                                    store.pinOmniboxQueryAsRule(whereExpr: whereExpr, style: st)
                                } label: {
                                    ZStack {
                                        Circle()
                                            .fill(p.swatchFill(for: st))
                                            .frame(width: 22, height: 22)
                                            .overlay(Circle().stroke(p.cardBorder, lineWidth: 1))
                                        if st == .underline {
                                            Image(systemName: "underline")
                                                .font(.system(size: 9.5, weight: .semibold))
                                                .foregroundStyle(p.inkSoft)
                                        }
                                    }
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Pin rule \(st.rawValue)")
                            }
                        }
                        .padding(.leading, 4)
                    }
                }
                .padding(.leading, 16)
                .padding(.trailing, 4)
            }

            // Pinned trailing actions: Label engrave + Save view, always visible without scrolling
            if let q = saveableQuery {
                HStack(spacing: 6) {
                    if !q.lowercased().hasPrefix("drafts") {
                        Button {
                            InterleafHaptics.tap()
                            openEngraveFromOmnibox(mode: .label, labelQuery: q)
                        } label: {
                            Image(systemName: "chart.bar.doc.horizontal")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(p.ink)
                                .frame(width: 30, height: 28)
                                .background(p.cardBg, in: Capsule())
                                .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help("Engrave \(ScriptureLabelConstants.title) for this query")
                        .accessibilityLabel("Engrave \(ScriptureLabelConstants.title) for this query")
                    }

                    if let saved = existingSavedView {
                        HStack(spacing: 4) {
                            Button {
                                store.openSavedViewInRaw(id: saved.id)
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "bookmark.fill")
                                        .font(.system(size: 10.5, weight: .semibold))
                                    Text("Raw")
                                        .font(InterleafFonts.ui(12, weight: .semibold))
                                }
                                .foregroundStyle(p.accentInk)
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .background(p.accentSoft, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Open in Raw")

                            Button {
                                store.deleteSavedQueryView(id: saved.id)
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(p.inkFaint)
                                    .frame(width: 26, height: 28)
                                    .background(p.cardBg, in: Capsule())
                                    .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove saved view \(saved.name)")
                        }
                    } else {
                        Button {
                            InterleafHaptics.tap()
                            saveViewQueryDraft = q
                            saveViewNameDraft = ReaderStore.suggestSavedViewName(for: q)
                            saveViewAlertOpen = true
                        } label: {
                            Image(systemName: "bookmark")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(p.ink)
                                .frame(width: 30, height: 28)
                                .background(p.cardBg, in: Capsule())
                                .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help("Save query as Raw view")
                        .accessibilityLabel("Save query as Raw view")
                    }
                }
                .padding(.trailing, 16)
            }
        }
        .padding(.bottom, 10)
    }

    private func removeClause(_ clause: String, from structured: CoreQueryParts) {
        let remaining = structured.clauses.filter { $0 != clause }
        store.omniInput = rebuildQuery(
            target: structured.target,
            clauses: remaining,
            groupBy: structured.groupBy,
            orderBy: structured.orderBy,
            limit: structured.limit
        )
    }

    // MARK: - Searchable Filter Builder

    private struct FilterChoice: Identifiable {
        let id: String
        let category: String
        let label: String
        let detail: String
        let defaultTarget: String
        let clause: String?
        let groupBy: String?
        let query: String

        init(
            id: String,
            category: String,
            label: String,
            detail: String,
            defaultTarget: String,
            clause: String? = nil,
            groupBy: String? = nil
        ) {
            self.id = id
            self.category = category
            self.label = label
            self.detail = detail
            self.defaultTarget = defaultTarget
            self.clause = clause
            self.groupBy = groupBy
            if let groupBy {
                self.query = "\(defaultTarget) group by \(groupBy)"
            } else if let clause {
                self.query = "\(defaultTarget) where \(clause)"
            } else {
                self.query = defaultTarget
            }
        }
    }

    private func applyFilterChoice(_ choice: FilterChoice) {
        let parts = InterleafFFI.parseQueryParts(store.omniInput)
        if let groupBy = choice.groupBy {
            if parts.isStructured {
                let nextGroup = parts.groupBy?.lowercased() == groupBy.lowercased() ? nil : groupBy
                store.omniInput = rebuildQuery(
                    target: parts.target,
                    clauses: parts.clauses,
                    groupBy: nextGroup,
                    orderBy: parts.orderBy,
                    limit: parts.limit
                )
            } else {
                store.omniInput = choice.query
            }
        } else if let clause = choice.clause {
            if parts.isStructured {
                var clauses = parts.clauses
                if let idx = clauses.firstIndex(where: { $0.lowercased() == clause.lowercased() }) {
                    clauses.remove(at: idx)
                } else {
                    clauses.append(clause)
                }
                store.omniInput = rebuildQuery(
                    target: parts.target,
                    clauses: clauses,
                    groupBy: parts.groupBy,
                    orderBy: parts.orderBy,
                    limit: parts.limit
                )
            } else {
                store.omniInput = choice.query
            }
        } else {
            store.omniInput = choice.query
        }
        store.filterPickerOpen = false
        store.filterSearch = ""
    }

    @ViewBuilder
    private func filterBuilderBody(palette p: ThemePalette) -> some View {
        let choices = buildFilterChoices()
        let safeIdx = choices.isEmpty ? 0 : max(0, min(selectedFilterIndex, choices.count - 1))

        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Filters")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(p.inkFaint)
                        .padding(.leading, 4)

                    LazyVStack(spacing: 0) {
                        ForEach(Array(choices.enumerated()), id: \.element.id) { idx, opt in
                            let isActive = (isDesktopSheet || keyboardNavActive) && idx == safeIdx
                            let isHovered = hoveredRowId == "flt:\(opt.id)"
                            Button {
                                InterleafHaptics.select()
                                applyFilterChoice(opt)
                            } label: {
                                HStack(spacing: 10) {
                                    Text(opt.category)
                                        .font(InterleafFonts.ui(11, weight: .semibold))
                                        .foregroundStyle(isActive ? p.accentInk : p.inkFaint)
                                        .frame(width: 56, alignment: .leading)
                                    Text(opt.label)
                                        .font(InterleafFonts.ui(14.5, weight: .medium))
                                        .foregroundStyle(p.ink)
                                        .lineLimit(1)
                                    Spacer(minLength: 6)
                                    Text(opt.detail)
                                        .font(InterleafFonts.mono(11))
                                        .foregroundStyle(p.inkFaint)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 14)
                                .frame(minHeight: 46)
                                .background(
                                    isActive
                                        ? p.accentSoft
                                        : (isHovered ? p.hover.opacity(0.6) : Color.clear)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .id(opt.id)
                            .onHover { hovering in
                                let key = "flt:\(opt.id)"
                                if hovering {
                                    hoveredRowId = key
                                } else if hoveredRowId == key {
                                    hoveredRowId = nil
                                }
                            }

                            if idx + 1 < choices.count {
                                Rectangle()
                                    .fill(p.border.opacity(0.6))
                                    .frame(height: 0.5)
                                    .padding(.leading, 14)
                            }
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: selectedFilterIndex) { _, next in
                guard keyboardNavActive, choices.indices.contains(next) else { return }
                withAnimation(InterleafMotion.snap) {
                    proxy.scrollTo(choices[next].id, anchor: .center)
                }
            }
        }
    }

    private func buildFilterChoices() -> [FilterChoice] {
        let q = store.filterSearch.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let me = store.activeHumanActor
        var all: [FilterChoice] = [
            FilterChoice(id: "st:G5485", category: "Strong's", label: "grace (G5485)", detail: "charis (χάρις)", defaultTarget: "verses", clause: "strongs = G5485"),
            FilterChoice(id: "st:G4151", category: "Strong's", label: "Spirit (G4151)", detail: "pneuma (πνεῦμα)", defaultTarget: "verses", clause: "strongs = G4151"),
            FilterChoice(id: "st:H2617", category: "Strong's", label: "loving devotion (H2617)", detail: "chesed (חֶסֶד)", defaultTarget: "verses", clause: "strongs = H2617"),
            FilterChoice(id: "b:ai", category: "Author", label: "Unverified AI", detail: "ai:* (proposed)", defaultTarget: "artifacts", clause: "by = ai:* and verified = none"),
            FilterChoice(id: "b:mine", category: "Author", label: "Mine (\(BibleCanon.formatActorDisplay(me)))", detail: BibleCanon.formatActorDisplay(me), defaultTarget: "artifacts", clause: "by = \(LeafMutations.formatActor(me))"),
            FilterChoice(id: "b:tsk", category: "Author", label: "Treasury of Scripture Knowledge", detail: "TSK", defaultTarget: "xrefs", clause: "by = source:tsk"),
            FilterChoice(id: "x:ntot", category: "Xref", label: "NT → OT links", detail: "NT → OT", defaultTarget: "xrefs", clause: "NT -> OT"),
            FilterChoice(id: "x:otnt", category: "Xref", label: "OT → NT links", detail: "OT → NT", defaultTarget: "xrefs", clause: "OT -> NT"),
            FilterChoice(id: "h:note", category: "Has", label: "Has note", detail: "notes", defaultTarget: "verses", clause: "has note"),
            FilterChoice(id: "h:question", category: "Has", label: "Has study question", detail: "notes with ?", defaultTarget: "notes", clause: "has question"),
            FilterChoice(id: "h:mark", category: "Has", label: "Has highlight", detail: "marks", defaultTarget: "verses", clause: "has mark"),
            FilterChoice(id: "h:unread", category: "Has", label: "Unread chapters", detail: "has no read", defaultTarget: "chapters", clause: "has no read"),
            FilterChoice(id: "g:book", category: "Group", label: "Group by Book", detail: "group by book", defaultTarget: "artifacts", groupBy: "book"),
            FilterChoice(id: "g:by", category: "Group", label: "Group by Author", detail: "group by by", defaultTarget: "artifacts", groupBy: "by"),
            FilterChoice(id: "r:all", category: "Read", label: "Reading log", detail: "reads", defaultTarget: "reads"),
        ]
        for item in store.allTags.prefix(10) {
            all.append(FilterChoice(
                id: "tag:\(item.tag)",
                category: "Tag",
                label: item.tag,
                detail: "\(item.count)",
                defaultTarget: "artifacts",
                clause: "tag = \(item.tag)"
            ))
        }
        for bk in BibleCanon.books {
            all.append(FilterChoice(
                id: "bk:\(bk.code)",
                category: bk.testament.rawValue,
                label: bk.name,
                detail: bk.code,
                defaultTarget: "verses",
                clause: "ref in \(bk.code)"
            ))
        }
        if q.isEmpty {
            return Array(all.prefix(24))
        }
        var out = all.filter {
            $0.label.lowercased().contains(q) ||
            $0.detail.lowercased().contains(q) ||
            $0.category.lowercased().contains(q) ||
            $0.query.lowercased().contains(q)
        }
        if out.count < 8 {
            for s in store.corpus.searchStrongsLexicon(q, limit: 6) {
                let id = "st:\(s.code)"
                if !out.contains(where: { $0.id == id }) {
                    out.insert(FilterChoice(
                        id: id,
                        category: "Strong's",
                        label: "\(s.gloss) (\(s.code))",
                        detail: "\(s.translit) (\(s.lemma))",
                        defaultTarget: "verses",
                        clause: "strongs = \(s.code)"
                    ), at: 0)
                }
            }
        }
        return Array(out.prefix(24))
    }

    // MARK: - Calm, Zero-Duplication Study Index Launchpad

    private struct StudyIndexRow: Identifiable {
        let id: String
        let icon: String
        let title: String
        let detail: String?
        let count: Int
        let tint: Color
        let emphasizeCount: Bool
        let query: String
        let opensTriage: Bool
    }

    @ViewBuilder
    private func emptyLaunchpad(palette p: ThemePalette) -> some View {
        let artifacts = store.mergedDoc.artifacts
        let primaryProposalCount = store.primaryProposals.count
        let aiUnverified = artifacts.filter { $0.blame.isUnverifiedAi }.count
        let noteCount = artifacts.filter { $0.kind == "note" }.count
        let draftCount = store.mergedDoc.drafts.count
        let markCount = artifacts.filter { $0.kind == "mark" }.count
        let xrefCount = artifacts.filter { $0.kind == "xref" }.count
        let readCount = artifacts.filter { $0.kind == "read" }.count

        let rows: [StudyIndexRow] = {
            var list: [StudyIndexRow] = []
            if primaryProposalCount > 0 {
                list.append(StudyIndexRow(
                    id: "ai",
                    icon: "checklist",
                    title: "Triage proposed AI",
                    detail: "Review, verify, or dismiss",
                    count: primaryProposalCount,
                    tint: p.ai,
                    emphasizeCount: true,
                    query: "artifacts where by = ai:* and verified = none",
                    opensTriage: true
                ))
            } else if aiUnverified > 0 {
                list.append(StudyIndexRow(
                    id: "ai",
                    icon: "checklist",
                    title: "Unverified AI",
                    detail: "Needs your review",
                    count: aiUnverified,
                    tint: p.ai,
                    emphasizeCount: true,
                    query: "artifacts where by = ai:* and verified = none",
                    opensTriage: false
                ))
            }
            if draftCount > 0 {
                let firstDraft = store.mergedDoc.drafts.first
                let draftDetail: String? = firstDraft.map { d in
                    let prefix = d.tags.isEmpty ? "" : "\(d.tags.joined(separator: " ")) — "
                    return "\(prefix)\(d.text)"
                }
                list.append(StudyIndexRow(
                    id: "drafts",
                    icon: "doc.text",
                    title: "Open drafts",
                    detail: draftDetail,
                    count: draftCount,
                    tint: p.ai,
                    emphasizeCount: true,
                    query: "drafts",
                    opensTriage: false
                ))
            }
            list.append(StudyIndexRow(
                id: "notes",
                icon: "text.quote",
                title: "Notes",
                detail: nil,
                count: noteCount,
                tint: p.accent,
                emphasizeCount: false,
                query: "notes",
                opensTriage: false
            ))
            list.append(StudyIndexRow(
                id: "xrefs",
                icon: "link",
                title: "Cross-references",
                detail: xrefCount > 0 ? "NT → OT & parallels" : nil,
                count: xrefCount,
                tint: p.inkSoft,
                emphasizeCount: false,
                query: xrefCount > 0 ? "xrefs where NT -> OT" : "xrefs",
                opensTriage: false
            ))
            list.append(StudyIndexRow(
                id: "marks",
                icon: "highlighter",
                title: "Highlights",
                detail: nil,
                count: markCount,
                tint: p.inkSoft,
                emphasizeCount: false,
                query: "marks",
                opensTriage: false
            ))
            list.append(StudyIndexRow(
                id: "reads",
                icon: "checkmark.circle",
                title: "Reading log",
                detail: nil,
                count: readCount,
                tint: p.ok,
                emphasizeCount: false,
                query: "reads",
                opensTriage: false
            ))
            return list
        }()

        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                // Saved Query Views (open directly as 2-way editable Raw views or run in search)
                if !store.savedViews.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Saved views")
                            .font(InterleafFonts.ui(12, weight: .semibold))
                            .foregroundStyle(p.inkFaint)
                            .padding(.horizontal, 4)

                        VStack(spacing: 0) {
                            ForEach(Array(store.savedViews.enumerated()), id: \.element.id) { idx, view in
                                HStack(spacing: 10) {
                                    Button {
                                        InterleafHaptics.select()
                                        store.omniInput = view.query
                                    } label: {
                                        HStack(spacing: 10) {
                                            Image(systemName: "bookmark.fill")
                                                .font(.system(size: 13, weight: .medium))
                                                .foregroundStyle(p.accent)
                                                .frame(width: 22)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(view.name)
                                                    .font(InterleafFonts.ui(14.5, weight: .semibold))
                                                    .foregroundStyle(p.ink)
                                                    .lineLimit(1)
                                                Text(Self.formatReadableText(view.query))
                                                    .font(InterleafFonts.mono(11.5))
                                                    .foregroundStyle(p.inkFaint)
                                                    .lineLimit(1)
                                            }
                                            Spacer(minLength: 4)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    Button {
                                        store.openSavedViewInRaw(id: view.id)
                                    } label: {
                                        Text("Raw")
                                            .font(InterleafFonts.ui(12, weight: .semibold))
                                            .foregroundStyle(p.accentInk)
                                            .padding(.horizontal, 10)
                                            .frame(height: 28)
                                            .background(p.accentSoft, in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Open \(view.name) in Raw")
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .contextMenu {
                                    Button {
                                        store.openSavedViewInRaw(id: view.id)
                                    } label: {
                                        Label("Open in Raw", systemImage: "chevron.left.forwardslash.chevron.right")
                                    }
                                    if !view.query.lowercased().hasPrefix("drafts") {
                                        Button {
                                            openEngraveFromOmnibox(mode: .label, labelQuery: view.query)
                                        } label: {
                                            Label("Engrave \(ScriptureLabelConstants.title)", systemImage: "chart.bar.doc.horizontal")
                                        }
                                    }
                                    Button(role: .destructive) {
                                        store.deleteSavedQueryView(id: view.id)
                                    } label: {
                                        Label("Remove saved view", systemImage: "trash")
                                    }
                                }

                                if idx + 1 < store.savedViews.count {
                                    Rectangle()
                                        .fill(p.border.opacity(0.6))
                                        .frame(height: 0.5)
                                        .padding(.leading, 46)
                                }
                            }
                        }
                        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.cardBorder, lineWidth: 1))
                    }
                }

                // Recent searches (shown only when user has history)
                if !store.omniHistory.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("Recent")
                                .font(InterleafFonts.ui(12, weight: .semibold))
                                .foregroundStyle(p.inkFaint)
                            Spacer()
                            Button {
                                InterleafHaptics.soft()
                                store.clearOmniHistory()
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 12))
                                    .foregroundStyle(p.inkFaint)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear recent searches")
                        }
                        .padding(.horizontal, 4)

                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 7) {
                                ForEach(store.omniHistory.prefix(6), id: \.self) { q in
                                    Button {
                                        InterleafHaptics.select()
                                        store.omniInput = q
                                    } label: {
                                        Text(Self.formatReadableText(q))
                                            .font(InterleafFonts.mono(12))
                                            .foregroundStyle(p.inkSoft)
                                            .lineLimit(1)
                                            .padding(.horizontal, 11)
                                            .padding(.vertical, 6)
                                            .background(p.subtle, in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }

                // Primary Section: Single Inset-Grouped Study Index Card
                VStack(alignment: .leading, spacing: 8) {
                    Text("Study")
                        .font(InterleafFonts.ui(12, weight: .semibold))
                        .foregroundStyle(p.inkFaint)
                        .padding(.leading, 4)

                    VStack(spacing: 0) {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { idx, row in
                            Button {
                                InterleafHaptics.tap()
                                if row.opensTriage {
                                    store.openProposalTriage()
                                } else if row.id == "drafts", store.mergedDoc.drafts.count == 1, let first = store.mergedDoc.drafts.first {
                                    closeOmnibox()
                                    store.prepareConvertDraftBlocks(targetLine: first.line)
                                } else {
                                    store.omniInput = row.query
                                }
                            } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: row.icon)
                                        .font(.system(size: 15, weight: .medium))
                                        .foregroundStyle(row.tint)
                                        .frame(width: 22)

                                    VStack(alignment: .leading, spacing: 1.5) {
                                        Text(row.title)
                                            .font(InterleafFonts.ui(15.5, weight: .medium))
                                            .foregroundStyle(p.ink)
                                        if let detail = row.detail {
                                            Text(detail)
                                                .font(InterleafFonts.ui(12.5))
                                                .foregroundStyle(p.inkFaint)
                                        }
                                    }

                                    Spacer()

                                    if row.emphasizeCount {
                                        Text("\(row.count)")
                                            .font(InterleafFonts.mono(12, weight: .semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(row.tint)
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 2.5)
                                            .background(p.aiSoft, in: Capsule())
                                    } else {
                                        Text("\(row.count)")
                                            .font(InterleafFonts.mono(13, weight: .medium))
                                            .monospacedDigit()
                                            .foregroundStyle(p.inkFaint)
                                    }

                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 11.5, weight: .semibold))
                                        .foregroundStyle(p.inkFaint.opacity(0.65))
                                }
                                .padding(.horizontal, 15)
                                .frame(minHeight: 50)
                                .background(hoveredRowId == "study:\(row.id)" ? p.hover.opacity(0.6) : Color.clear)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .onHover { hovering in
                                let key = "study:\(row.id)"
                                if hovering { hoveredRowId = key } else if hoveredRowId == key { hoveredRowId = nil }
                            }

                            if idx + 1 < rows.count {
                                Rectangle()
                                    .fill(p.border.opacity(0.6))
                                    .frame(height: 0.5)
                                    .padding(.leading, 49)
                            }
                        }
                    }
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(p.cardBg)
                            .shadow(color: p.cardShadow, radius: 5, y: 2)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(p.cardBorder, lineWidth: 1)
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 28)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: - Active Search & QL Results (Unified Inset-Grouped Sections)

    private struct OmniEntry: Identifiable {
        let id: String
        let section: String
        let icon: String
        let title: String
        let subtitle: String?
        let isSerifSubtitle: Bool
        let blame: Blame?
        let line: Int?
        let action: OmniAction
    }

    private enum OmniAction {
        case jump(String)
        case query(String)
        case comparePair(ChapterComparePair)
        case restoreChapterStarter(String)
        case toggleTheme
        case setTranslation(BibleTranslation)
        case toggleLayout
        case toggleRaw
        case toggleDuo
        case flipDuoSide
        case format
        case markRead
        case routeBibleAuth
        case openLibrary
        case openNewSpace
        case openExportControls
        case openURL(URL)
        case openTriage
        case openEngraver(chapter: String?, passageRef: String?, mode: EngraveMode?, labelQuery: String?)
        case openDraftConvert(Int)
        case stageDraft(String)
    }

    private struct OmniResults {
        let entries: [OmniEntry]
        let totalMatches: Int
        let error: String?
        let guide: CoreQueryGuideResult?

        init(entries: [OmniEntry], totalMatches: Int, error: String?, guide: CoreQueryGuideResult? = nil) {
            self.entries = entries
            self.totalMatches = totalMatches
            self.error = error
            self.guide = guide
        }
    }

    private struct ResultSectionGroup: Identifiable {
        let title: String
        let entries: [OmniEntry]
        var id: String { title }
    }

    private func groupBySection(_ entries: [OmniEntry]) -> [ResultSectionGroup] {
        var order: [String] = []
        var buckets: [String: [OmniEntry]] = [:]
        for entry in entries {
            if buckets[entry.section] == nil {
                order.append(entry.section)
            }
            buckets[entry.section, default: []].append(entry)
        }
        return order.map { title in
            ResultSectionGroup(title: title, entries: buckets[title] ?? [])
        }
    }

    @ViewBuilder
    private func activeResultsList(results: OmniResults, palette p: ThemePalette) -> some View {
        let groups = groupBySection(results.entries)
        let primaryProposals = store.primaryProposals
        let endLineByLine = Dictionary(uniqueKeysWithValues: primaryProposals.map { ($0.line, $0.endLine) })
        let hasUnverifiedResults = results.entries.contains(where: { $0.blame?.isUnverifiedAi == true })
        let safeSelectedIdx = results.entries.isEmpty
            ? 0
            : max(0, min(selectedIndex, results.entries.count - 1))
        let activeEntryId: String? = (isDesktopSheet || keyboardNavActive) && results.entries.indices.contains(safeSelectedIdx)
            ? results.entries[safeSelectedIdx].id
            : nil

        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if hasUnverifiedResults && !primaryProposals.isEmpty {
                        Button {
                            InterleafHaptics.tap()
                            store.openProposalTriage()
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "checklist")
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundStyle(p.ai)
                                Text("Triage \(primaryProposals.count)")
                                    .font(InterleafFonts.ui(14, weight: .semibold))
                                    .foregroundStyle(p.ai)
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(p.ai.opacity(0.7))
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(p.aiSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(p.ai.opacity(0.28), lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }

                    if let guide = results.guide {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(alignment: .top, spacing: 8) {
                                Image(systemName: "info.circle")
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(p.guide)
                                    .padding(.top, 1)
                                Text(guide.message)
                                    .font(InterleafFonts.ui(13.5))
                                    .foregroundStyle(p.inkSoft)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if !guide.chips.isEmpty || guide.showFilterTip {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 6) {
                                        ForEach(guide.chips) { chip in
                                            Button {
                                                InterleafHaptics.select()
                                                store.omniInput = chip.query
                                            } label: {
                                                Text(Self.formatReadableText(chip.label))
                                                    .font(InterleafFonts.mono(12, weight: .medium))
                                                    .foregroundStyle(p.ink)
                                                    .padding(.horizontal, 10)
                                                    .frame(height: 28)
                                                    .background(p.cardBg, in: Capsule())
                                                    .overlay(Capsule().stroke(p.cardBorder, lineWidth: 1))
                                            }
                                            .buttonStyle(.plain)
                                        }
                                        if guide.showFilterTip {
                                            Button {
                                                InterleafHaptics.tap()
                                                withAnimation(InterleafMotion.snap) {
                                                    store.filterPickerOpen = true
                                                }
                                            } label: {
                                                HStack(spacing: 4) {
                                                    Image(systemName: "line.3.horizontal.decrease")
                                                        .font(.system(size: 10.5, weight: .semibold))
                                                    Text("Filters")
                                                        .font(InterleafFonts.ui(12, weight: .semibold))
                                                }
                                                .foregroundStyle(p.accentInk)
                                                .padding(.horizontal, 10)
                                                .frame(height: 28)
                                                .background(p.accentSoft, in: Capsule())
                                            }
                                            .buttonStyle(.plain)
                                        }
                                    }
                                }
                            }
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(p.guideSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    } else if let err = results.error {
                        HStack(spacing: 8) {
                            Image(systemName: "info.circle")
                                .foregroundStyle(p.guide)
                            Text(err)
                                .font(InterleafFonts.ui(13.5))
                                .foregroundStyle(p.inkSoft)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(p.guideSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }

                    if results.entries.isEmpty && results.error == nil && results.guide == nil {
                        VStack(spacing: 6) {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 22))
                                .foregroundStyle(p.inkFaint.opacity(0.6))
                            Text("No matches")
                                .font(InterleafFonts.ui(15, weight: .semibold))
                                .foregroundStyle(p.inkSoft)
                            Text("Try Romans 8:15, grace, #justification, or G5485")
                                .font(InterleafFonts.ui(13))
                                .foregroundStyle(p.inkFaint)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 44)
                    }

                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text(group.title)
                                    .font(InterleafFonts.ui(12, weight: .semibold))
                                    .foregroundStyle(p.inkFaint)
                                Spacer()
                                if groups.count == 1 && results.totalMatches > 0 {
                                    Text("\(results.totalMatches)")
                                        .font(InterleafFonts.mono(11, weight: .semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(p.inkFaint)
                                }
                            }
                            .padding(.horizontal, 4)

                            VStack(spacing: 0) {
                                ForEach(Array(group.entries.enumerated()), id: \.element.id) { idx, entry in
                                    resultRow(entry, isActive: entry.id == activeEntryId, endLineByLine: endLineByLine, palette: p)
                                        .id(entry.id)
                                    if idx + 1 < group.entries.count {
                                        Rectangle()
                                            .fill(p.border.opacity(0.6))
                                            .frame(height: 0.5)
                                            .padding(.leading, 46)
                                    }
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .background(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .fill(p.cardBg)
                                    .shadow(color: p.cardShadow, radius: 5, y: 2)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .stroke(p.cardBorder, lineWidth: 1)
                            )
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 30)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: selectedIndex) { _, next in
                guard keyboardNavActive, results.entries.indices.contains(next) else { return }
                withAnimation(InterleafMotion.snap) {
                    proxy.scrollTo(results.entries[next].id, anchor: .center)
                }
            }
        }
    }

    @ViewBuilder
    private func resultRow(_ entry: OmniEntry, isActive: Bool, endLineByLine: [Int: Int], palette p: ThemePalette) -> some View {
        let isHovered = hoveredRowId == "res:\(entry.id)"
        let rowBg: Color = isActive
            ? (entry.blame?.isUnverifiedAi == true ? p.aiSoft : p.accentSoft)
            : (isHovered ? p.hover.opacity(0.6) : Color.clear)
        HStack(alignment: .top, spacing: 11) {
            Button {
                executeEntry(entry)
            } label: {
                HStack(alignment: .top, spacing: 11) {
                    Group {
                        if entry.icon == "route.bible" {
                            RouteBibleIcon(size: 15)
                        } else {
                            Image(systemName: entry.icon)
                                .font(.system(size: 14, weight: .medium))
                        }
                    }
                    .foregroundStyle(entry.blame?.isUnverifiedAi == true ? p.ai : p.accent)
                    .frame(width: 20)
                    .padding(.top, 2)

                    VStack(alignment: .leading, spacing: 4) {
                        Text(entry.title)
                            .font(InterleafFonts.ui(15, weight: .semibold))
                            .foregroundStyle(p.ink)

                        if let sub = entry.subtitle, !sub.isEmpty {
                            Text(highlightedResultText(sub, query: store.omniInput, isSerif: entry.isSerifSubtitle, palette: p))
                                .lineSpacing(3)
                                .lineLimit(2)
                        }

                        if let b = entry.blame {
                            if b.isUnverifiedAi {
                                HStack(spacing: 5) {
                                    Text(BibleCanon.formatActorDisplay(b.by, compactAi: true))
                                        .font(InterleafFonts.mono(10.5, weight: .semibold))
                                    Text("proposed")
                                        .font(InterleafFonts.mono(10.5, weight: .medium))
                                        .opacity(0.85)
                                }
                                .foregroundStyle(p.ai)
                            } else if b.isVerifiedAi {
                                HStack(spacing: 4) {
                                    Text(BibleCanon.formatActorDisplay(b.by, compactAi: true))
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 8.5, weight: .bold))
                                    Text(BibleCanon.formatActorDisplay(b.verifiedBy))
                                }
                                .font(InterleafFonts.mono(10.5, weight: .medium))
                                .foregroundStyle(p.ok)
                            } else {
                                Text(BibleCanon.formatActorDisplay(b.by))
                                    .font(InterleafFonts.mono(10.5, weight: .medium))
                                    .foregroundStyle(p.inkFaint)
                            }
                        }
                    }
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if let b = entry.blame, b.isUnverifiedAi, let ln = entry.line {
                HStack(spacing: 6) {
                    if let endLn = endLineByLine[ln] {
                        Button {
                            store.deleteLines(startLine: ln, endLine: endLn)
                        } label: {
                            Image(systemName: "trash")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(p.inkFaint)
                                .frame(width: 30, height: 32)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Dismiss AI suggestion")
                    }

                    Button {
                        store.verifyLine(ln)
                    } label: {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 22))
                            .foregroundStyle(p.ok)
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Verify AI suggestion")
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(rowBg)
        .onHover { hovering in
            let key = "res:\(entry.id)"
            if hovering {
                hoveredRowId = key
                if let idx = cachedResults.entries.firstIndex(where: { $0.id == entry.id }) {
                    selectedIndex = idx
                }
            } else if hoveredRowId == key {
                hoveredRowId = nil
            }
        }
    }

    // MARK: - Query Evaluation & Human Formatting

    private func refreshCachedResults() {
        let input = store.omniInput
        cachedQueryParts = resolveQueryParts(input)
        let res = computeResults()
        cachedResults = res
        cachedCompletions = computeQueryCompletions(for: input)
        cachedSaveableQuery = (res.error == nil && res.guide == nil) ? ReaderStore.resolveSaveableQuery(input) : nil
    }

    private func strongsHints(for query: String) -> [[String: String]] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let lower = trimmed.lowercased()
        let term: String
        if let range = lower.range(of: #"\bstrongs\s*(?:=|!=|\s)\s*"?([^\s"()]+)"#, options: .regularExpression) {
            let sub = String(trimmed[range])
            term = sub.split(whereSeparator: { $0.isWhitespace || $0 == "=" || $0 == "!" || $0 == "\"" }).last.map(String.init) ?? ""
        } else if lower.range(of: #"\bstrongs\s*(?:=|!=)\s*$"#, options: .regularExpression) != nil {
            term = ""
        } else if let inRange = lower.range(of: " in ", options: .backwards) {
            term = String(trimmed[..<inRange.lowerBound]).trimmingCharacters(in: .whitespaces)
        } else {
            term = trimmed
        }
        let hits = store.corpus.searchStrongsLexicon(term, limit: 4)
        return hits.map { ["code": $0.code, "translit": $0.translit, "gloss": $0.gloss] }
    }

    private func computeQueryCompletions(for input: String) -> [LeafIntelliSenseItem] {
        let trimmed = input.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, !trimmed.hasPrefix("#"), !trimmed.hasPrefix(">") else { return [] }
        let strongsPayload: [[String: Any]] = input.lowercased().contains("strongs")
            ? strongsHints(for: input).map { h in
                let code = h["code"] ?? ""
                let entry = store.corpus.strongs(code)
                return [
                    "code": code,
                    "lemma": entry?.lemma ?? "",
                    "translit": h["translit"] ?? "",
                    "gloss": h["gloss"] ?? "",
                ]
            }
            : []
        let tagsPayload: [[String: Any]] = store.allTags.prefix(20).map { ["tag": $0.tag, "count": $0.count] }
        var loadedChapters: [String] = [store.currentChapter]
        for ch in store.corpus.versesByChapter.keys where ch != store.currentChapter {
            loadedChapters.append(ch)
            if loadedChapters.count >= 12 { break }
        }
        let provider: [String: Any] = [
            "activeTranslation": store.translation.rawValue,
            "loadedChapters": loadedChapters,
            "tags": tagsPayload,
            "strongs": strongsPayload,
        ]
        return InterleafFFI.completeLeaf(
            mode: "query",
            text: input,
            cursor: input.utf16.count,
            manual: false,
            activeActor: store.activeHumanActor,
            source: store.source,
            provider: provider
        ).items
    }

    private func formatGroupHeader(_ groupKey: String) -> String {
        if groupKey.hasPrefix("human:") || groupKey.hasPrefix("source:") || groupKey.hasPrefix("group:") {
            return BibleCanon.formatActorDisplay(groupKey)
        }
        return groupKey
    }

    private func mapQueryItems(_ coreRes: CoreQueryResult) -> [OmniEntry] {
        let grouped = coreRes.groupBy != nil
        return coreRes.items.prefix(60).map { item -> OmniEntry in
            let blame: Blame? = item.blame.map { b in
                let kind: ActorKind = b.by.hasPrefix("ai:") ? .ai : (b.by.hasPrefix("source:") ? .source : (b.by.hasPrefix("rule:") ? .rule : .human))
                return Blame(
                    by: b.by,
                    actorKind: kind,
                    actorId: BibleCanon.formatActorDisplay(b.by),
                    status: b.status == "proposed" ? .proposed : .verified,
                    verifiedBy: b.verifiedBy,
                    verifiedDate: nil,
                    date: item.date
                )
            }
            let icon: String
            switch item.kind {
            case "mark": icon = "highlighter"
            case "xref": icon = "arrow.right"
            case "note": icon = "text.quote"
            case "draft": icon = "doc.text"
            case "read": icon = "checkmark.circle"
            default: icon = "book"
            }

            // Format human-readable titles (never raw ASCII `ROM.8.1-2 -> ISA.53.5`)
            let formattedTitle: String
            if item.kind == "xref", let toRef = item.toRef, !toRef.isEmpty {
                let arrow = item.title.contains("<->") ? "↔" : "→"
                formattedTitle = "\(BibleCanon.humanRefLabel(item.ref)) \(arrow) \(BibleCanon.humanRefLabel(toRef))"
            } else if !item.ref.isEmpty {
                formattedTitle = BibleCanon.humanRefLabel(item.ref)
            } else {
                formattedTitle = Self.formatReadableText(item.title)
            }

            // Format clean subtitle (expanding `[[GAL.4.6]]` and cleaning raw `rel ...`)
            let cleanedSnippet: String?
            let rawSnip = item.snippet.trimmingCharacters(in: .whitespacesAndNewlines)
            if item.kind == "xref", rawSnip.hasPrefix("rel ") {
                cleanedSnippet = String(rawSnip.dropFirst(4)).capitalized
            } else {
                cleanedSnippet = rawSnip.isEmpty ? nil : Self.formatReadableText(rawSnip)
            }

            let sectionTitle = grouped ? formatGroupHeader(item.groupKey) : (item.kind == "draft" ? "Drafts" : coreRes.target.capitalized)
            let entryAction: OmniAction = {
                if item.kind == "draft", let ln = item.line {
                    return .openDraftConvert(ln)
                }
                return .jump(item.ref)
            }()
            return OmniEntry(
                id: "q:\(item.id)",
                section: sectionTitle,
                icon: icon,
                title: formattedTitle,
                subtitle: cleanedSnippet,
                isSerifSubtitle: item.kind == "note" || item.kind == "verse" || item.kind == "draft",
                blame: blame,
                line: item.line,
                action: entryAction
            )
        }
    }

    private struct CommandCatalogEntry {
        let match: [String]
        let directMatch: [String]
        let entry: OmniEntry
    }

    private func buildCommandCatalog(query cmdQuery: String) -> [CommandCatalogEntry] {
        let wantsLabel = ScriptureLabelOmniboxParser.matchesBareCommand(cmdQuery)
        let proposalCount = store.primaryProposals.count
        let nextSideLabel = store.duoRawSide == .trailing ? "left" : "right"
        var list: [CommandCatalogEntry] = []

        // 1. Study
        list.append(CommandCatalogEntry(
            match: ["mark read", "read", "done", "complete", "log", "study"],
            directMatch: ["mark read"],
            entry: OmniEntry(
                id: "act:mark-read",
                section: "Study",
                icon: "checkmark.circle",
                title: "Mark \(BibleCanon.humanRefLabel(store.currentChapter)) read",
                subtitle: "Log today's read date on the current chapter",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .markRead
            )
        ))
        list.append(CommandCatalogEntry(
            match: ["triage", "proposed", "review", "unverified", "ai", "study"],
            directMatch: ["triage", "proposed", "unverified ai"],
            entry: OmniEntry(
                id: "act:triage",
                section: "Study",
                icon: "checklist",
                title: proposalCount > 0 ? "Triage proposed AI (\(proposalCount))" : "Triage AI proposals",
                subtitle: proposalCount > 0
                    ? "Swipe or tap to verify, dismiss, or skip proposals"
                    : "All AI proposals in your .leaf file are verified",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .openTriage
            )
        ))
        if let pair = store.corpus.chapterComparePair(for: store.currentChapter) {
            list.append(CommandCatalogEntry(
                match: ["echo", "key verse", "pair", "compare", "study"],
                directMatch: ["echo", "key verse"],
                entry: OmniEntry(
                    id: "act:pair:\(pair.chapterKey)",
                    section: "Study",
                    icon: "arrow.left.arrow.right",
                    title: "\(pair.anchorLabel) ↔ \(pair.targetLabel)",
                    subtitle: "Compare \(BibleCanon.humanRefLabel(pair.chapterKey)) key verse & \(pair.targetRole)",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .comparePair(pair)
                )
            ))
        }
        let currentChapNotes = (store.chapterNotesByChapter[store.currentChapter] ?? []).filter { !$0.blame.isUnverifiedAi }
        if currentChapNotes.isEmpty && store.dismissedChapterStarters.contains(store.currentChapter) {
            list.append(CommandCatalogEntry(
                match: ["echo", "key verse", "pair", "suggestions", "starters", "restore"],
                directMatch: ["restore starter", "starters"],
                entry: OmniEntry(
                    id: "act:restore-starter:\(store.currentChapter)",
                    section: "Study",
                    icon: "arrow.left.arrow.right",
                    title: "Show \(BibleCanon.humanRefLabel(store.currentChapter)) key verse & echo",
                    subtitle: "Restore the dismissed chapter suggestions card",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .restoreChapterStarter(store.currentChapter)
                )
            ))
        }
        if let rbURL = BibleCanon.routeBibleURL(for: store.currentChapter) {
            list.append(CommandCatalogEntry(
                match: ["route", "route.bible", "rb", "open", "browser", "study"],
                directMatch: ["route.bible"],
                entry: OmniEntry(
                    id: "act:rb-open:\(store.currentChapter)",
                    section: "Study",
                    icon: "route.bible",
                    title: "Open \(BibleCanon.humanRefLabel(store.currentChapter)) in route.bible",
                    subtitle: rbURL.absoluteString.replacingOccurrences(of: "https://", with: ""),
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openURL(rbURL)
                )
            ))
        }

        // 2. Engrave & Share (ONE unified Engrave studio across Passage | Note | Chapter | Label)
        list.append(CommandCatalogEntry(
            match: [
                "engrave", "card", "image", "png", "svg", "share", "notes", "chapter", "passage", "verse",
                "nutrition", "nutrition label", "nutrition facts", "label", "scripture label", "leaf label",
                "diet", "coverage", "stats", "facts", "canon", "blind spots",
            ],
            directMatch: [
                "engrave", "nutrition", "nutrition label", "nutrition facts", "label",
                "scripture label", "leaf label", "diet", "coverage", "stats", "facts", "canon", "blind spots",
            ],
            entry: wantsLabel
                ? OmniEntry(
                    id: "act:engrave",
                    section: "Engrave & Share",
                    icon: "chart.bar.doc.horizontal",
                    title: "Engrave \(ScriptureLabelConstants.title)",
                    subtitle: "Canonical diet, coverage & provenance SVG or 2× PNG",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openEngraver(chapter: nil, passageRef: nil, mode: .label, labelQuery: nil)
                )
                : OmniEntry(
                    id: "act:engrave",
                    section: "Engrave & Share",
                    icon: "square.and.arrow.up",
                    title: "Engrave",
                    subtitle: "Passage, note, chapter cards, or Scripture Label",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openEngraver(chapter: store.currentChapter, passageRef: nil, mode: nil, labelQuery: nil)
                )
        ))

        // 3. View
        list.append(CommandCatalogEntry(
            match: ["raw", "leaf", "source", "code", "view"],
            directMatch: ["raw", ".leaf"],
            entry: OmniEntry(id: "act:raw", section: "View", icon: "chevron.left.forwardslash.chevron.right", title: "Toggle Raw .leaf editor", subtitle: nil, isSerifSubtitle: false, blame: nil, line: nil, action: .toggleRaw)
        ))
        list.append(CommandCatalogEntry(
            match: ["duo", "split", "side", "pane", "raw", "view"],
            directMatch: ["duo", "split view"],
            entry: OmniEntry(
                id: "act:duo",
                section: "View",
                icon: "rectangle.split.2x1",
                title: store.viewMode == .duo ? "Exit Duo split view" : "Open Duo split view",
                subtitle: "Reader + Raw .leaf side by side",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .toggleDuo
            )
        ))
        list.append(CommandCatalogEntry(
            match: ["duo", "flip", "swap", "left", "right", "side", "view"],
            directMatch: ["flip duo", "swap duo"],
            entry: OmniEntry(
                id: "act:duo-flip",
                section: "View",
                icon: "arrow.left.arrow.right",
                title: "Move Raw .leaf to \(nextSideLabel) (Duo)",
                subtitle: nil,
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .flipDuoSide
            )
        ))
        list.append(CommandCatalogEntry(
            match: ["kjv", "king james", "translation", "view"],
            directMatch: ["kjv", "king james"],
            entry: OmniEntry(id: "act:kjv", section: "View", icon: "arrow.left.arrow.right", title: "Switch translation to KJV", subtitle: nil, isSerifSubtitle: false, blame: nil, line: nil, action: .setTranslation(.kjv))
        ))
        list.append(CommandCatalogEntry(
            match: ["bsb", "berean", "translation", "view"],
            directMatch: ["bsb", "berean"],
            entry: OmniEntry(id: "act:bsb", section: "View", icon: "arrow.left.arrow.right", title: "Switch translation to BSB", subtitle: nil, isSerifSubtitle: false, blame: nil, line: nil, action: .setTranslation(.bsb))
        ))
        list.append(CommandCatalogEntry(
            match: ["dark", "light", "theme", "ink", "paper", "view"],
            directMatch: ["dark mode", "light mode", "theme", "ink theme", "paper theme"],
            entry: OmniEntry(id: "act:theme", section: "View", icon: store.theme == .paper ? "moon" : "sun.max", title: "Switch to \(store.theme == .paper ? "Ink" : "Paper") theme", subtitle: nil, isSerifSubtitle: false, blame: nil, line: nil, action: .toggleTheme)
        ))
        list.append(CommandCatalogEntry(
            match: ["vbv", "verses", "prose", "paragraph", "layout", "view"],
            directMatch: ["vbv", "verse by verse", "paragraphs"],
            entry: OmniEntry(id: "act:layout", section: "View", icon: "list.bullet", title: "Toggle Prose / Verse-by-Verse layout", subtitle: nil, isSerifSubtitle: false, blame: nil, line: nil, action: .toggleLayout)
        ))

        // 4. Spaces & Sync
        list.append(CommandCatalogEntry(
            match: ["new", "space", "create", "leaf", "layer", "notebook", "study", "file"],
            directMatch: ["new space", "spaces"],
            entry: OmniEntry(
                id: "act:new-space",
                section: "Spaces & Sync",
                icon: "plus.square.on.square",
                title: "New .leaf space",
                subtitle: "Create a separate editable .leaf space you can toggle on or off anytime",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .openNewSpace
            )
        ))
        list.append(CommandCatalogEntry(
            match: ["library", "commentary", "commentaries", "calvin", "geneva", "tyndale", "creed", "creeds", "westminster", "heidelberg", "catena", "aquinas", "patristic", "fathers", "unfoldingword", "luther", "quoting", "import"],
            directMatch: ["library", "commentary", "commentaries", "calvin", "geneva", "tyndale", "westminster", "heidelberg", "catena", "aquinas", "patristic", "unfoldingword", "luther"],
            entry: OmniEntry(
                id: "act:open-library",
                section: "Spaces & Sync",
                icon: "books.vertical",
                title: "Open .leaf Library",
                subtitle: "Mount Geneva 1599, Tyndale, Calvin, Catena Aurea, Creeds & Church Fathers",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .openLibrary
            )
        ))
        list.append(CommandCatalogEntry(
            match: [
                "export", "export leaf", "download", "download leaf", "save leaf", "backup",
                "html", "print", "pdf", "markdown", "md", "obsidian", "csv", "excel", "anki", "json", "leaf",
            ],
            directMatch: ["export", "export leaf", "download", "backup"],
            entry: OmniEntry(
                id: "act:export",
                section: "Spaces & Sync",
                icon: "square.and.arrow.up",
                title: "Export study…",
                subtitle: ".leaf, HTML, Markdown, Obsidian, CSV, or JSON",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .openExportControls
            )
        ))
        list.append(CommandCatalogEntry(
            match: ["format", "clean", "tidy", "leaf"],
            directMatch: ["format"],
            entry: OmniEntry(id: "act:fmt", section: "Spaces & Sync", icon: "text.alignleft", title: "Format .leaf study file", subtitle: "Normalize .leaf indentation, anchors & order", isSerifSubtitle: false, blame: nil, line: nil, action: .format)
        ))
        list.append(CommandCatalogEntry(
            match: ["route.bible", "sign in", "login", "account", "sync"],
            directMatch: ["sign in", "login", "account", "sync"],
            entry: OmniEntry(
                id: "act:rb-auth",
                section: "Spaces & Sync",
                icon: store.accountGrant == nil ? "person.crop.circle.badge.plus" : "arrow.triangle.2.circlepath",
                title: store.accountGrant == nil ? "Sign in with route.bible" : "Sync with route.bible",
                subtitle: store.accountGrant.map { "Signed in as \($0.userName)" } ?? "Live sync your personal .leaf study",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .routeBibleAuth
            )
        ))

        return list
    }

    private func computeResults() -> OmniResults {
        let raw = store.omniInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return OmniResults(entries: [], totalMatches: 0, error: nil, guide: nil) }
        let lower = raw.lowercased()
        let meActor = store.activeHumanActor
        let tagList = store.allTags.map(\.tag)

        // 0. Explicit `>` Command Palette mode: 4 crisp sections, zero Scripture/Note collisions
        if raw.hasPrefix(">") {
            let cmdQuery = String(raw.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let cmdTokens = cmdQuery.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            let catalog = buildCommandCatalog(query: cmdQuery)
            func tokenMatches(_ item: CommandCatalogEntry, _ tok: String) -> Bool {
                item.entry.title.lowercased().contains(tok)
                    || (item.entry.subtitle?.lowercased().contains(tok) ?? false)
                    || item.entry.section.lowercased().contains(tok)
                    || item.match.contains(where: { $0.contains(tok) })
                    || item.directMatch.contains(where: { $0.contains(tok) })
            }
            let matched: [OmniEntry] = catalog.compactMap { item in
                if cmdQuery.isEmpty { return item.entry }
                let hit = tokenMatches(item, cmdQuery)
                    || (cmdTokens.count <= 1
                        ? item.match.contains(where: { cmdQuery.contains($0) })
                        : cmdTokens.allSatisfy { tokenMatches(item, $0) })
                return hit ? item.entry : nil
            }
            return OmniResults(entries: matched, totalMatches: matched.count, error: nil, guide: nil)
        }

        // 0b. Direct `engrave <ref|ql>` / `label <ql>` / `nutrition [label|facts] <ql>` prefix launch
        if let engraveRange = raw.range(of: #"^engrave\s+@?"#, options: [.regularExpression, .caseInsensitive]) {
            let arg = String(raw[engraveRange.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !arg.isEmpty {
                if let parsed = BibleCanon.parseRef(arg), let chap = parsed.chapter {
                    let chapKey = "\(parsed.book).\(chap)"
                    let isVerse = parsed.verseStart != nil
                    let entry = OmniEntry(
                        id: "engrave:cmd:\(parsed.canonical)",
                        section: "Engrave",
                        icon: "square.and.arrow.up",
                        title: "Engrave \(BibleCanon.humanRefLabel(parsed.canonical))",
                        subtitle: isVerse ? "Open Engrave on this Scripture passage" : "Open Engrave on this chapter",
                        isSerifSubtitle: false,
                        blame: nil,
                        line: nil,
                        action: .openEngraver(
                            chapter: chapKey,
                            passageRef: isVerse ? parsed.canonical : nil,
                            mode: isVerse ? .passage : nil,
                            labelQuery: nil
                        )
                    )
                    return OmniResults(entries: [entry], totalMatches: 1, error: nil)
                }
                let entry = OmniEntry(
                    id: "label:cmd:\(arg)",
                    section: "Engrave",
                    icon: "chart.bar.doc.horizontal",
                    title: "\(ScriptureLabelConstants.title) for \(arg)",
                    subtitle: "Canonical diet, coverage & provenance for \(arg)",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openEngraver(chapter: nil, passageRef: nil, mode: .label, labelQuery: arg)
                )
                return OmniResults(entries: [entry], totalMatches: 1, error: nil)
            }
        }
        if let scopedLabelQ = ScriptureLabelOmniboxParser.parseScopedQuery(from: raw) {
            let entry = OmniEntry(
                id: "label:cmd:\(scopedLabelQ)",
                section: "Engrave",
                icon: "chart.bar.doc.horizontal",
                title: "\(ScriptureLabelConstants.title) for \(scopedLabelQ)",
                subtitle: "Canonical diet, coverage & provenance for \(scopedLabelQ)",
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .openEngraver(chapter: nil, passageRef: nil, mode: .label, labelQuery: scopedLabelQ)
            )
            return OmniResults(entries: [entry], totalMatches: 1, error: nil)
        }

        // 1. Structured or targetless Part II QL query (`verses where ...`, `artifacts where ...`, `NT -> OT`, `ref in ...`, etc.)
        let firstWord = lower.split(maxSplits: 1, whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        let isExplicitTarget = Self.queryTargets.contains(firstWord)
        let liftedTargetless = isExplicitTarget ? nil : InterleafFFI.liftQuery(raw)
        let isStructuredInput = isExplicitTarget || liftedTargetless != nil || LeafHighlighter.isStructuredQueryLike(raw)
        if isStructuredInput {
            let queryText = liftedTargetless ?? raw
            InterleafFFI.ensureCorpusSynced(store.corpus.verses, corpusRevision: store.corpus.revision)
            let files = store.activeLeafFiles
            var coreRes = InterleafFFI.evaluateQuery(
                queryText,
                files: files,
                activeTranslation: store.translation,
                includeComputedRules: true
            )
            var prefixEntries: [OmniEntry] = []
            if !coreRes.ok || coreRes.items.isEmpty {
                let guide = InterleafFFI.guideQuery(
                    queryText,
                    error: coreRes.error,
                    activeActor: meActor,
                    tags: tagList,
                    strongs: strongsHints(for: queryText)
                )
                if let norm = guide.normalized {
                    let fixedRes = InterleafFFI.evaluateQuery(
                        norm.query,
                        files: files,
                        activeTranslation: store.translation,
                        includeComputedRules: true
                    )
                    if fixedRes.ok && (!coreRes.ok || fixedRes.items.count > coreRes.items.count) {
                        prefixEntries.append(OmniEntry(
                            id: "fix:\(norm.query)",
                            section: "Queries",
                            icon: "checkmark",
                            title: Self.formatReadableText(norm.query),
                            subtitle: "\(norm.summary) (\(fixedRes.total) match\(fixedRes.total == 1 ? "" : "es"))",
                            isSerifSubtitle: false,
                            blame: nil,
                            line: nil,
                            action: .query(norm.query)
                        ))
                        coreRes = fixedRes
                    }
                }
                if !coreRes.ok {
                    return OmniResults(entries: prefixEntries, totalMatches: 0, error: coreRes.error, guide: guide)
                }
            }
            let zeroMatchGuide: CoreQueryGuideResult? = {
                guard coreRes.items.isEmpty, let hint = coreRes.hint, let hq = coreRes.hintQuery else { return nil }
                return CoreQueryGuideResult(
                    tone: "suggestion",
                    message: hint,
                    chips: [CoreQueryGuideChip(label: hq, query: hq)],
                    showFilterTip: false,
                    normalized: nil,
                    lifted: nil
                )
            }()
            let mapped = prefixEntries + mapQueryItems(coreRes)
            return OmniResults(entries: mapped, totalMatches: coreRes.total, error: nil, guide: zeroMatchGuide)
        }

        var entries: [OmniEntry] = []

        // 1b. Instant Key Verse <-> OT/NT Echo pair lookup (`echo Rom 8`, or bare `echo` / `key verse` on current chapter)
        if lower == "echo" || lower == "key verse" {
            if let pair = store.corpus.chapterComparePair(for: store.currentChapter) {
                entries.append(OmniEntry(
                    id: "act:pair:\(pair.chapterKey)",
                    section: "Passages",
                    icon: "arrow.left.arrow.right",
                    title: "\(pair.anchorLabel) ↔ \(pair.targetLabel)",
                    subtitle: "Compare \(BibleCanon.humanRefLabel(pair.chapterKey)) key verse & \(pair.targetRole)",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .comparePair(pair)
                ))
            }
            let currentChapNotes = (store.chapterNotesByChapter[store.currentChapter] ?? []).filter { !$0.blame.isUnverifiedAi }
            if currentChapNotes.isEmpty && store.dismissedChapterStarters.contains(store.currentChapter) {
                entries.append(OmniEntry(
                    id: "act:restore-starter:\(store.currentChapter)",
                    section: "Passages",
                    icon: "arrow.left.arrow.right",
                    title: "Show \(BibleCanon.humanRefLabel(store.currentChapter)) key verse & echo",
                    subtitle: "Restore the dismissed chapter suggestions card",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .restoreChapterStarter(store.currentChapter)
                ))
            }
            if !entries.isEmpty {
                return OmniResults(entries: entries, totalMatches: entries.count, error: nil)
            }
        }
        if let pairParsed = BibleCorpus.parsePairCommandRef(raw) {
            let targetChapKey = "\(pairParsed.book).\(pairParsed.chapter ?? 1)"
            if let pair = store.corpus.chapterComparePair(for: targetChapKey) {
                let firstVerse = pairParsed.verseStart != nil
                    ? "\(targetChapKey).\(pairParsed.verseStart!)"
                    : "\(targetChapKey).1"
                let preview = store.corpus.verse(firstVerse)?.text(for: store.translation)
                entries.append(OmniEntry(
                    id: "pair:cmd:\(pair.chapterKey)",
                    section: "Passages",
                    icon: "arrow.left.arrow.right",
                    title: "\(pair.anchorLabel) ↔ \(pair.targetLabel)",
                    subtitle: "Key verse & \(pair.targetRole) for \(BibleCanon.humanRefLabel(pair.chapterKey))",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .comparePair(pair)
                ))
                entries.append(OmniEntry(
                    id: "pair:jump:\(pairParsed.canonical)",
                    section: "Passages",
                    icon: "book",
                    title: BibleCanon.humanRefLabel(pairParsed.canonical),
                    subtitle: preview ?? "Open \(BibleCanon.humanRefLabel(pairParsed.canonical)) in reader",
                    isSerifSubtitle: true,
                    blame: nil,
                    line: nil,
                    action: .jump(pairParsed.canonical)
                ))
                return OmniResults(entries: entries, totalMatches: entries.count, error: nil)
            }
        }

        // 1c. Direct `route <ref>` / `rb <ref>` / `route.bible <ref>` -> open any passage/chapter/book in route.bible
        if let routeRange = raw.range(of: #"^(?:route(?:\.bible)?|rb)\s+@?"#, options: [.regularExpression, .caseInsensitive]) {
            let candidate = String(raw[routeRange.upperBound...]).trimmingCharacters(in: .whitespaces)
            if let parsed = BibleCanon.parseRef(candidate),
               let rbURL = BibleCanon.routeBibleURL(for: parsed.canonical) {
                let label = BibleCanon.humanRefLabel(parsed.canonical)
                entries.append(OmniEntry(
                    id: "rb:cmd:\(parsed.canonical)",
                    section: "Passages",
                    icon: "route.bible",
                    title: "Open \(label) in route.bible",
                    subtitle: rbURL.absoluteString.replacingOccurrences(of: "https://", with: ""),
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openURL(rbURL)
                ))
                entries.append(OmniEntry(
                    id: "rb:jump:\(parsed.canonical)",
                    section: "Passages",
                    icon: "book",
                    title: label,
                    subtitle: "Open \(label) in Interleaf reader",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .jump(parsed.canonical)
                ))
                return OmniResults(entries: entries, totalMatches: entries.count, error: nil)
            }
        }

        // 2. Direct BCV reference jump (`rom8:15`, `ps 51 1`, `isa 53`, `@ROM.8.1`)
        let refCandidate = raw.hasPrefix("@") ? String(raw.dropFirst()).trimmingCharacters(in: .whitespaces) : raw
        let parsedDirectRef = BibleCanon.parseRef(refCandidate)
        if let parsed = parsedDirectRef {
            let firstVerse = parsed.chapter != nil
                ? "\(parsed.book).\(parsed.chapter!).\(parsed.verseStart ?? 1)"
                : "\(parsed.book).1.1"
            let preview = store.corpus.verse(firstVerse)?.text(for: store.translation)
            entries.append(OmniEntry(
                id: "bcv:\(parsed.canonical)",
                section: "Passages",
                icon: "book",
                title: BibleCanon.humanRefLabel(parsed.canonical),
                subtitle: preview ?? "Open \(BibleCanon.humanRefLabel(parsed.canonical)) in reader",
                isSerifSubtitle: true,
                blame: nil,
                line: nil,
                action: .jump(parsed.canonical)
            ))
            var userPairKeys = Set<String>()
            var xrefHits = 0
            for art in store.mergedDoc.artifacts {
                guard case .xref(let x) = art, !x.id.hasPrefix("chain:") else { continue }
                let fromHits = x.from == parsed.canonical || BibleCanon.refInScope(x.from, scope: parsed.canonical) || BibleCanon.refInScope(parsed.canonical, scope: x.from)
                let toHits = x.to == parsed.canonical || BibleCanon.refInScope(x.to, scope: parsed.canonical) || BibleCanon.refInScope(parsed.canonical, scope: x.to)
                guard fromHits || toHits else { continue }
                let dedupeKey = "\(x.from)|\(x.to)|\(x.bidirectional ? "b" : "d")|\(x.rel)"
                guard !userPairKeys.contains(dedupeKey) else { continue }
                userPairKeys.insert(dedupeKey)
                userPairKeys.insert("pair:\(x.from)|\(x.to)")
                userPairKeys.insert("pair:\(x.to)|\(x.from)")
                let isIncoming = !fromHits && toHits
                let anchorRef = isIncoming ? x.to : x.from
                let otherRef = isIncoming ? x.from : x.to
                let relLabel = x.rel != "see" ? x.rel : ""
                let targetRole: String
                if isIncoming && !x.bidirectional {
                    targetRole = relLabel.isEmpty ? "Incoming" : "Incoming (\(relLabel))"
                } else {
                    targetRole = relLabel.isEmpty ? "Cross-ref" : relLabel
                }
                let title = x.bidirectional
                    ? "\(BibleCanon.humanRefLabel(anchorRef)) ↔ \(BibleCanon.humanRefLabel(otherRef))"
                    : "\(BibleCanon.humanRefLabel(x.from)) → \(BibleCanon.humanRefLabel(x.to))"
                let otherParsed = BibleCanon.parseRef(otherRef)
                let otherFirstVerse = otherParsed.flatMap { p in
                    p.chapter.map { "\(p.book).\($0).\(p.verseStart ?? 1)" }
                }
                let otherText = otherFirstVerse.flatMap { store.corpus.verse($0)?.text(for: store.translation) }
                let subtitleText: String = {
                    if let otherText { return otherText }
                    if isIncoming && !x.bidirectional {
                        return relLabel.isEmpty ? "Incoming from \(BibleCanon.humanRefLabel(otherRef))" : "Incoming (\(relLabel))"
                    }
                    return relLabel.isEmpty ? "Compare with \(BibleCanon.humanRefLabel(otherRef))" : relLabel
                }()
                let chapKey = parsed.chapter != nil ? "\(parsed.book).\(parsed.chapter!)" : "\(parsed.book).1"
                let comparePair = ChapterComparePair(
                    chapterKey: chapKey,
                    chapterRef: parsed.canonical,
                    anchorRef: parsed.canonical,
                    targetRef: otherRef,
                    anchorLabel: BibleCanon.humanRefLabel(parsed.canonical),
                    targetLabel: BibleCanon.humanRefLabel(otherRef),
                    targetRole: targetRole,
                    prefill: ""
                )
                entries.append(OmniEntry(
                    id: "xref:\(x.id)",
                    section: "Cross-references",
                    icon: x.bidirectional ? "arrow.left.arrow.right" : (isIncoming ? "arrow.left" : "arrow.right"),
                    title: title,
                    subtitle: subtitleText,
                    isSerifSubtitle: false,
                    blame: x.blame,
                    line: x.line,
                    action: .comparePair(comparePair)
                ))
                xrefHits += 1
                if xrefHits >= 8 { break }
            }
            if let ch = parsed.chapter,
               let pair = store.corpus.chapterComparePair(for: "\(parsed.book).\(ch)"),
               !userPairKeys.contains("pair:\(pair.anchorRef)|\(pair.targetRef)") {
                entries.append(OmniEntry(
                    id: "pair:ref:\(pair.chapterKey)",
                    section: "Passages",
                    icon: "arrow.left.arrow.right",
                    title: "\(pair.anchorLabel) ↔ \(pair.targetLabel)",
                    subtitle: "Key verse & \(pair.targetRole) for \(BibleCanon.humanRefLabel(pair.chapterKey))",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .comparePair(pair)
                ))
            }
            if let rbURL = BibleCanon.routeBibleURL(for: parsed.canonical) {
                entries.append(OmniEntry(
                    id: "rb:ref:\(parsed.canonical)",
                    section: "Passages",
                    icon: "route.bible",
                    title: "Open \(BibleCanon.humanRefLabel(parsed.canonical)) in route.bible",
                    subtitle: rbURL.absoluteString.replacingOccurrences(of: "https://", with: ""),
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .openURL(rbURL)
                ))
            }
        }

        // 2a. Instant Bible book prefix matches when typing 1+ letters (`r` -> Romans, Ruth, Revelation)
        // Eliminates the jarring "No matches" flash on single-letter typing.
        if parsedDirectRef == nil && !raw.hasPrefix("#") && !raw.hasPrefix("@") && !lower.contains(" ") {
            let bookHits = BibleCanon.protestantBooks.filter { bk in
                bk.name.lowercased().hasPrefix(lower) || bk.code.lowercased().hasPrefix(lower)
            }
            for bk in bookHits.prefix(4) {
                let firstRef = "\(bk.code).1"
                let preview = store.corpus.verse("\(bk.code).1.1")?.text(for: store.translation)
                entries.append(OmniEntry(
                    id: "bk:\(bk.code)",
                    section: "Passages",
                    icon: "book",
                    title: bk.name,
                    subtitle: preview ?? "\(bk.chapters) \(bk.chapters == 1 ? "chapter" : "chapters")",
                    isSerifSubtitle: preview != nil,
                    blame: nil,
                    line: nil,
                    action: .jump(firstRef)
                ))
            }
        }

        // 3. Matching #tag suggestions (appear once typing `#...` or 2+ chars matching a tag name)
        if raw.hasPrefix("#") || raw.count >= 2 {
            let tagQuery = raw.hasPrefix("#") ? String(lower.dropFirst()) : lower
            let matchingTags = store.allTags.filter { item in
                if raw == "#" { return true }
                let bare = item.tag.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "#"))
                return bare.contains(tagQuery)
            }
            for item in matchingTags.prefix(raw.hasPrefix("#") ? 8 : 4) {
                entries.append(OmniEntry(
                    id: "tag:\(item.tag)",
                    section: "Tags",
                    icon: "tag",
                    title: item.tag,
                    subtitle: "\(item.count) tagged item\(item.count == 1 ? "" : "s")",
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .query("artifacts where tag = \(item.tag)")
                ))
            }
        }

        // 4. Full-text Scripture & Notes search (v6-Det Rust core for unquoted queries; exact literal when quoted)
        let _ = store.corpus.revision
        let isStrongsCodeQuery = raw.range(of: #"^[GHgh]\d{1,5}$"#, options: .regularExpression) != nil
        let isQuoted =
            raw.count >= 3 &&
            ((raw.hasPrefix("\"") && raw.hasSuffix("\"")) || (raw.hasPrefix("'") && raw.hasSuffix("'")))
        let cleanedText = raw.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        var verseMatchTotal = 0

        // When explicitly typing a Strong's code (`G5485`, `H2617`), surface Strong's right at the top.
        let appendStrongsEntries: (Int) -> Void = { limit in
            guard raw.count >= 2, !raw.hasPrefix("#") else { return }
            let strongsHits = store.corpus.searchStrongsLexicon(raw, limit: limit)
            for s in strongsHits {
                let subtitle: String = {
                    if let def = s.definition, !def.isEmpty {
                        return def
                    }
                    return StudyQueryEngine.cleanStrongsGloss(s.gloss, fallback: s.translit)
                }()
                entries.append(OmniEntry(
                    id: "str:\(s.code)",
                    section: "Strong's",
                    icon: "character.book.closed",
                    title: "\(s.lemma) — \(s.translit) (\(s.code))",
                    subtitle: subtitle,
                    isSerifSubtitle: false,
                    blame: nil,
                    line: nil,
                    action: .query("verses where strongs = \(s.code)")
                ))
            }
        }

        if isStrongsCodeQuery {
            appendStrongsEntries(4)
        }

        if cleanedText.count >= 2 && !raw.hasPrefix("#") && !raw.hasPrefix("@") && !isStrongsCodeQuery {
            let matchingNotes = store.mergedDoc.artifacts.compactMap { a -> NoteArtifact? in
                guard case .note(let n) = a, n.text.localizedCaseInsensitiveContains(cleanedText) else { return nil }
                return n
            }
            for n in matchingNotes.prefix(6) {
                entries.append(OmniEntry(
                    id: "note:\(n.id)",
                    section: "Notes",
                    icon: "text.quote",
                    title: BibleCanon.humanRefLabel(n.ref),
                    subtitle: Self.formatReadableText(n.text),
                    isSerifSubtitle: true,
                    blame: n.blame,
                    line: n.line,
                    action: .jump(n.ref)
                ))
            }

            // 1b. Indexed ::: drafts (matching body prose or #tags identically to margin notes)
            let draftNeedle = cleanedText.lowercased()
            let draftTokens = draftNeedle
                .split(whereSeparator: \.isWhitespace)
                .map(String.init)
                .filter { $0.count >= 3 }
            var matchedDrafts: [DraftDef] = []
            for d in store.mergedDoc.drafts {
                let hay = "\(d.tags.joined(separator: " ")) \(d.text)".lowercased()
                let exactSub = hay.contains(draftNeedle)
                let tokenMatch = !exactSub && draftTokens.count >= 2 && draftTokens.allSatisfy { hay.contains($0) }
                if exactSub || tokenMatch {
                    matchedDrafts.append(d)
                    if matchedDrafts.count >= 6 { break }
                }
            }
            for d in matchedDrafts {
                let anchor = d.ownerRef ?? d.hint
                let draftTitle = anchor.map { BibleCanon.humanRefLabel($0) }
                    ?? (d.tags.isEmpty ? "Draft" : d.tags.joined(separator: " "))
                entries.append(OmniEntry(
                    id: "draft:\(d.id)",
                    section: "Drafts",
                    icon: "doc.text",
                    title: draftTitle,
                    subtitle: Self.formatReadableText(d.text),
                    isSerifSubtitle: true,
                    blame: d.blame,
                    line: d.line,
                    action: .openDraftConvert(d.line)
                ))
            }

            // 1c. Quiet capture action for staging a free-text thought directly into ::: from Reader
            let wordParts = raw.split(whereSeparator: \.isWhitespace)
            let canStageDraft = raw.count >= 6 && (raw.contains("#") || wordParts.count >= 3)
            let stageEntry: OmniEntry? = canStageDraft ? OmniEntry(
                id: "act:stage-draft",
                section: "Capture",
                icon: "doc.text",
                title: "Stage as ::: draft",
                subtitle: raw,
                isSerifSubtitle: false,
                blame: nil,
                line: nil,
                action: .stageDraft(raw)
            ) : nil
            if let stageEntry, raw.contains("#") {
                entries.append(stageEntry)
            }

            if !isQuoted {
                let det = InterleafFFI.searchScripture(
                    query: raw,
                    verses: store.corpus.verses,
                    activeTranslation: store.translation,
                    limit: 25,
                    corpusRevision: store.corpus.revision
                )
                if det.ok && !det.results.isEmpty {
                    verseMatchTotal = det.results.count
                    for hit in det.results {
                        entries.append(OmniEntry(
                            id: "ft:\(hit.ref)",
                            section: "Verses",
                            icon: "book",
                            title: BibleCanon.humanRefLabel(hit.ref),
                            subtitle: hit.text,
                            isSerifSubtitle: true,
                            blame: nil,
                            line: nil,
                            action: .jump(hit.ref)
                        ))
                    }
                }
            }

            // Skip full 31k-verse Swift fallback when v6-Det search pack is already loaded for unquoted queries;
            // for explicit quoted phrases (or cold fallback), use literal case-insensitive match capped at 30 hits.
            let shouldRunLiteralScan = isQuoted || (!InterleafFFI.isSearchPackLoaded && cleanedText.count >= 3)
            if verseMatchTotal == 0 && shouldRunLiteralScan {
                var matchedVerses: [VerseEntry] = []
                matchedVerses.reserveCapacity(30)
                for v in store.corpus.verses {
                    if v.text(for: store.translation).range(of: cleanedText, options: [.caseInsensitive, .literal]) != nil {
                        matchedVerses.append(v)
                        if matchedVerses.count >= 30 { break }
                    }
                }
                verseMatchTotal = matchedVerses.count
                for v in matchedVerses {
                    entries.append(OmniEntry(
                        id: "ft:\(v.ref)",
                        section: "Verses",
                        icon: "book",
                        title: BibleCanon.humanRefLabel(v.ref),
                        subtitle: v.text(for: store.translation),
                        isSerifSubtitle: true,
                        blame: nil,
                        line: nil,
                        action: .jump(v.ref)
                    ))
                }
            }

            if let stageEntry, !raw.contains("#") {
                entries.append(stageEntry)
            }
        }

        // 4b. Single-source Rust natural-language shorthand lift (`unread in ROM`, `my notes`,
        // `study questions`, `backlinks Isa 53`, `grace in romans`)
        if parsedDirectRef == nil && !raw.hasPrefix("#") && !raw.hasPrefix("@") && raw.count >= 3 {
            let guideLift = InterleafFFI.guideQuery(
                raw,
                activeActor: meActor,
                tags: tagList,
                strongs: strongsHints(for: raw)
            )
            if let lifted = guideLift.lifted {
                let alreadyListed = entries.contains(where: {
                    if case .query(let q) = $0.action {
                        return q.lowercased() == lifted.query.lowercased()
                    }
                    return false
                })
                if !alreadyListed {
                    entries.insert(OmniEntry(
                        id: "lift:\(lifted.query)",
                        section: "Queries",
                        icon: "play.fill",
                        title: lifted.label,
                        subtitle: Self.formatReadableText(lifted.query),
                        isSerifSubtitle: false,
                        blame: nil,
                        line: nil,
                        action: .query(lifted.query)
                    ), at: 0)
                }
            }
        }

        // For plain English words (e.g. `grace`), show top 2 Strong's below Verses so they never bury Scripture hits.
        if !isStrongsCodeQuery {
            appendStrongsEntries(verseMatchTotal > 0 ? 2 : 4)
        }

        // 5. Unambiguous fallback commands below data hits (zero common biblical-word hijacking; type `>` for full Command Palette)
        if parsedDirectRef == nil && !raw.hasPrefix("#") && !raw.hasPrefix("@") && lower.count >= 3 {
            var directCount = 0
            for item in buildCommandCatalog(query: lower) {
                let hits = item.directMatch.contains { k in
                    if k.contains(" ") {
                        return lower.contains(" ") && (k.hasPrefix(lower) || lower == k)
                    }
                    return k.hasPrefix(lower) || lower == k
                }
                if hits {
                    entries.append(OmniEntry(
                        id: item.entry.id,
                        section: "Commands",
                        icon: item.entry.icon,
                        title: item.entry.title,
                        subtitle: item.entry.subtitle,
                        isSerifSubtitle: false,
                        blame: nil,
                        line: nil,
                        action: item.entry.action
                    ))
                    directCount += 1
                    if directCount >= 4 { break }
                }
            }
        }

        return OmniResults(entries: entries, totalMatches: max(entries.count, verseMatchTotal), error: nil)
    }

    private func openEngraveFromOmnibox(
        chapter: String? = nil,
        passageRef: String? = nil,
        mode: EngraveMode? = nil,
        labelQuery: String? = nil
    ) {
        blurToken += 1
        inputFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        store.pushOmniHistory(store.omniInput)
        store.openEngraver(
            chapter: chapter,
            noteId: nil,
            passageRef: passageRef,
            mode: mode,
            labelQuery: labelQuery
        )
    }

    private func executeEntry(_ entry: OmniEntry) {
        InterleafHaptics.tap()
        switch entry.action {
        case .jump(let ref):
            store.pushOmniHistory(store.omniInput)
            store.jumpToRef(ref)
        case .query(let q):
            store.omniInput = q
        case .comparePair(let pair):
            store.queueOmniboxComparePair(pair)
            closeOmnibox()
        case .restoreChapterStarter(let chapKey):
            store.restoreChapterStarter(chapKey)
            closeOmnibox()
        case .toggleTheme:
            store.theme = store.theme == .paper ? .ink : .paper
            closeOmnibox()
        case .setTranslation(let tr):
            store.translation = tr
            closeOmnibox()
        case .toggleLayout:
            store.layout = store.layout == .paragraph ? .vbv : .paragraph
            closeOmnibox()
        case .toggleRaw:
            store.viewMode = store.viewMode == .raw ? .reader : .raw
            closeOmnibox()
        case .toggleDuo:
            if let onToggleDuo = InterleafCommandHub.shared.onToggleDuo {
                onToggleDuo()
            } else {
                store.toggleDuo()
            }
            closeOmnibox()
        case .flipDuoSide:
            if let onFlipDuoSide = InterleafCommandHub.shared.onFlipDuoSide {
                onFlipDuoSide()
            } else {
                store.flipDuoSide()
            }
            closeOmnibox()
        case .format:
            store.formatSource()
            closeOmnibox()
        case .markRead:
            store.markReadToday(ref: store.currentChapter)
            closeOmnibox()
        case .routeBibleAuth:
            closeOmnibox()
            if store.accountGrant == nil {
                store.signInWithRouteBible()
            } else {
                store.syncNowWithRouteBible()
            }
        case .openLibrary:
            store.pendingSheetAction = .openSpaces(tab: .library)
            closeOmnibox()
        case .openNewSpace:
            store.pendingSheetAction = .openNewSpace
            closeOmnibox()
        case .openExportControls:
            store.pendingSheetAction = .openControls(tab: .files)
            closeOmnibox()
        case .openURL(let url):
            closeOmnibox()
            openURL(url)
        case .openTriage:
            store.openProposalTriage()
        case .openEngraver(let chapter, let passageRef, let mode, let labelQuery):
            openEngraveFromOmnibox(chapter: chapter, passageRef: passageRef, mode: mode, labelQuery: labelQuery)
        case .openDraftConvert(let line):
            closeOmnibox()
            store.prepareConvertDraftBlocks(targetLine: line)
        case .stageDraft(let text):
            _ = store.stageDraftFromOmnibox(text)
            store.omniInput = ""
            closeOmnibox()
        }
    }

    private func closeOmnibox() {
        blurToken += 1
        inputFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        store.pushOmniHistory(store.omniInput)
        store.filterPickerOpen = false
        store.openPanel = .none
    }

    /// Formats `[[REF]]` inline links and ASCII `->`/`<->` arrows cleanly for human reading UI (brand/visual.md).
    private static func formatReadableText(_ raw: String) -> String {
        var out = raw
            .replacingOccurrences(of: "<->", with: "↔")
            .replacingOccurrences(of: "->", with: "→")
        let ns = out as NSString
        guard let re = try? NSRegularExpression(pattern: #"\[\[([^\]]+)\]\]"#) else { return out }
        for m in re.matches(in: out, range: NSRange(location: 0, length: ns.length)).reversed() {
            let inner = ns.substring(with: m.range(at: 1))
            if let r = Range(m.range, in: out) {
                out.replaceSubrange(r, with: BibleCanon.humanRefLabel(inner))
            }
        }
        return out
    }

    /// Bolds matching query keywords inside result snippets (matching `src/core/omniHighlight.ts`).
    private func highlightedResultText(_ text: String, query: String, isSerif: Bool, palette p: ThemePalette) -> AttributedString {
        var attr = AttributedString(text)
        attr.font = isSerif ? InterleafFonts.serif(15) : InterleafFonts.ui(13.5)
        attr.foregroundColor = p.inkSoft

        let terms = Self.extractHighlightTerms(from: query)
        guard !terms.isEmpty else { return attr }

        let boldFont = isSerif ? InterleafFonts.serif(15, weight: .semibold) : InterleafFonts.ui(13.5, weight: .bold)
        let lowerText = text.lowercased()
        for term in terms {
            var searchStart = lowerText.startIndex
            while let range = lowerText.range(of: term, range: searchStart..<lowerText.endIndex) {
                if let attrStart = AttributedString.Index(range.lowerBound, within: attr),
                   let attrEnd = AttributedString.Index(range.upperBound, within: attr) {
                    attr[attrStart..<attrEnd].font = boldFont
                    attr[attrStart..<attrEnd].foregroundColor = p.ink
                }
                searchStart = range.upperBound
            }
        }
        return attr
    }

    private static func extractHighlightTerms(from rawQuery: String) -> [String] {
        let trimmed = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        if LeafHighlighter.isStructuredQueryLike(trimmed) {
            var out: [String] = []
            let ns = trimmed as NSString
            if let re = try? NSRegularExpression(pattern: #""([^"]{2,})""#) {
                for m in re.matches(in: trimmed, range: NSRange(location: 0, length: ns.length)) {
                    let s = ns.substring(with: m.range(at: 1)).lowercased().trimmingCharacters(in: .whitespaces)
                    if s.count >= 2 && !out.contains(s) { out.append(s) }
                }
            }
            return out
        }
        let stop: Set<String> = ["a", "an", "the", "in", "of", "to", "by", "at", "on", "or", "is", "it", "as", "be", "and", "for"]
        let rawTokens = trimmed
            .trimmingCharacters(in: CharacterSet(charactersIn: "\"'#"))
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map { $0.lowercased() }
            .filter { $0.count >= 2 }
        let filtered = rawTokens.count > 1 ? rawTokens.filter { !stop.contains($0) } : rawTokens
        return Array(NSOrderedSet(array: filtered.isEmpty ? rawTokens : filtered)) as? [String] ?? []
    }
}

private final class FocusableQueryTextView: UITextView, AutoFocusableTextView {
    var autoFocusOnAttach: Bool = false
    var onMoveSelection: ((Int) -> Void)?
    var onEscape: (() -> Void)?
    private var didFocusOnAttach: Bool = false

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = []
        let down = UIKeyCommand(input: UIKeyCommand.inputDownArrow, modifierFlags: [], action: #selector(cmdMoveDown))
        down.wantsPriorityOverSystemBehavior = true
        cmds.append(down)
        let up = UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: [], action: #selector(cmdMoveUp))
        up.wantsPriorityOverSystemBehavior = true
        cmds.append(up)
        let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(cmdEscape))
        esc.wantsPriorityOverSystemBehavior = true
        cmds.append(esc)
        if let base = super.keyCommands {
            cmds.append(contentsOf: base)
        }
        return cmds
    }

    @objc private func cmdMoveDown() { onMoveSelection?(1) }
    @objc private func cmdMoveUp() { onMoveSelection?(-1) }
    @objc private func cmdEscape() { onEscape?() }

    func focusIfAutoFocusEnabled() {
        guard window != nil, autoFocusOnAttach, !isFirstResponder else { return }
        attemptFocus(remainingRetries: 4)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil, autoFocusOnAttach, !didFocusOnAttach else { return }
        didFocusOnAttach = true
        attemptFocus(remainingRetries: 4)
    }

    private func attemptFocus(remainingRetries: Int) {
        guard window != nil, autoFocusOnAttach else { return }
        if isFirstResponder { return }
        if becomeFirstResponder() { return }
        guard remainingRetries > 0 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { [weak self] in
            self?.attemptFocus(remainingRetries: remainingRetries - 1)
        }
    }
}

/// Self-sizing, multi-line wrapping `UITextView` with live Interleaf QL syntax highlighting
/// matching `src/core/highlight.ts` `tokenizeQueryInput`.
/// Focus control is strictly unidirectional (`autoFocus` on attach + explicit `blurToken` on dismiss)
/// so SwiftUI re-renders during typing can never call `resignFirstResponder()`.
private struct SyntaxQueryField: UIViewRepresentable {
    @Binding var text: String
    let autoFocus: Bool
    let blurToken: Int
    let palette: ThemePalette
    let isStructured: Bool
    let onFocusChange: (Bool) -> Void
    let onMoveSelection: (Int) -> Void
    let onEscape: () -> Void
    let onSubmit: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> FocusableQueryTextView {
        // TextKit 1 (`usingTextLayoutManager: false`) + disabled Writing Tools / inline prediction
        // avoids a ~420ms warm / ~2.3s cold TextKit 2 focus stall on in-place `textStorage` syntax highlighting.
        let tv = FocusableQueryTextView(usingTextLayoutManager: false)
        tv.delegate = context.coordinator
        tv.onMoveSelection = { [weak coord = context.coordinator] delta in
            coord?.parent.onMoveSelection(delta)
        }
        tv.onEscape = { [weak coord = context.coordinator] in
            coord?.parent.onEscape()
        }
        tv.backgroundColor = .clear
        tv.tintColor = palette.uiAccent
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.textContainer.lineBreakMode = .byWordWrapping
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.spellCheckingType = .no
        tv.inlinePredictionType = .no
        if #available(iOS 18.0, *) {
            tv.writingToolsBehavior = .none
        }
        tv.inputAssistantItem.leadingBarButtonGroups = []
        tv.inputAssistantItem.trailingBarButtonGroups = []
        tv.returnKeyType = .search
        tv.enablesReturnKeyAutomatically = false
        tv.isScrollEnabled = false
        tv.autoFocusOnAttach = autoFocus
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.setContentHuggingPriority(.defaultLow, for: .horizontal)
        applyHighlight(to: tv, coordinator: context.coordinator, force: true)
        return tv
    }

    func updateUIView(_ uiView: FocusableQueryTextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        uiView.tintColor = palette.uiAccent
        uiView.autoFocusOnAttach = autoFocus
        applyHighlight(to: uiView, coordinator: coordinator, force: false)

        // Only ever resign first responder when the caller explicitly increments `blurToken`
        // (dismissing Omnibox or switching to Filter picker). Never resign during typing.
        if blurToken != coordinator.lastBlurToken {
            coordinator.lastBlurToken = blurToken
            if uiView.isFirstResponder {
                uiView.resignFirstResponder()
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: FocusableQueryTextView, context: Context) -> CGSize? {
        let targetWidth = proposal.width ?? uiView.bounds.width
        guard targetWidth > 0 else { return nil }
        let measured = uiView.sizeThatFits(CGSize(width: targetWidth, height: .greatestFiniteMagnitude))
        let minHeight: CGFloat = 22
        let maxHeight: CGFloat = 92
        let clamped = min(max(measured.height, minHeight), maxHeight)
        context.coordinator.lastMeasuredHeight = clamped
        let needsScroll = measured.height > maxHeight + 1
        if uiView.isScrollEnabled != needsScroll {
            uiView.isScrollEnabled = needsScroll
        }
        return CGSize(width: targetWidth, height: clamped)
    }

    private func applyHighlight(to tv: UITextView, coordinator: Coordinator, force: Bool) {
        if tv.markedTextRange != nil { return }
        let needsUpdate = force
            || coordinator.lastRenderedText != text
            || coordinator.lastIsDark != palette.isDark
            || coordinator.lastIsStructured != isStructured
        guard needsUpdate else { return }

        coordinator.isApplyingHighlight = true
        let textReplaced = tv.text != text
        if textReplaced {
            tv.text = text
            let endPos = (text as NSString).length
            tv.selectedRange = NSRange(location: endPos, length: 0)
        }
        LeafHighlighter.applyQueryHighlightingInPlace(to: tv.textStorage, palette: palette, isStructured: isStructured)

        let fontSize: CGFloat = isStructured ? 14.5 : 16
        tv.typingAttributes = [
            .font: isStructured
                ? InterleafFonts.uiMonoFont(fontSize, weight: .regular)
                : InterleafFonts.uiSansFont(fontSize, weight: .regular),
            .foregroundColor: palette.uiInk,
        ]
        coordinator.lastRenderedText = text
        coordinator.lastIsDark = palette.isDark
        coordinator.lastIsStructured = isStructured
        coordinator.isApplyingHighlight = false
        if force || textReplaced || coordinator.heightChanged(for: tv) {
            tv.invalidateIntrinsicContentSize()
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: SyntaxQueryField
        var isApplyingHighlight = false
        var lastRenderedText: String = ""
        var lastIsDark: Bool = false
        var lastIsStructured: Bool = false
        var lastBlurToken: Int
        var lastMeasuredHeight: CGFloat = 22

        init(_ parent: SyntaxQueryField) {
            self.parent = parent
            self.lastBlurToken = parent.blurToken
        }

        func heightChanged(for tv: UITextView) -> Bool {
            let w = tv.bounds.width
            guard w > 0 else { return false }
            let measured = tv.sizeThatFits(CGSize(width: w, height: .greatestFiniteMagnitude)).height
            let clamped = min(max(measured, 22), 92)
            return abs(clamped - lastMeasuredHeight) > 1.0
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            let cb = parent.onFocusChange
            DispatchQueue.main.async { cb(true) }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            let cb = parent.onFocusChange
            DispatchQueue.main.async { cb(false) }
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            if text == "\n" {
                parent.onSubmit()
                return false
            }
            return true
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isApplyingHighlight else { return }
            let newText = textView.text ?? ""
            lastRenderedText = newText
            parent.text = newText

            guard textView.markedTextRange == nil else { return }
            let structured = LeafHighlighter.isStructuredQueryLike(newText)
            isApplyingHighlight = true
            LeafHighlighter.applyQueryHighlightingInPlace(
                to: textView.textStorage,
                palette: parent.palette,
                isStructured: structured
            )
            let fontSize: CGFloat = structured ? 14.5 : 16
            textView.typingAttributes = [
                .font: structured
                    ? InterleafFonts.uiMonoFont(fontSize, weight: .regular)
                    : InterleafFonts.uiSansFont(fontSize, weight: .regular),
                .foregroundColor: parent.palette.uiInk,
            ]
            lastIsDark = parent.palette.isDark
            lastIsStructured = structured
            isApplyingHighlight = false
            if heightChanged(for: textView) {
                textView.invalidateIntrinsicContentSize()
            }
        }
    }
}
