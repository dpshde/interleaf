import SwiftUI

/// Dedicated miniature offline documentation & help sheet for Interleaf iOS.
/// Covers `.leaf` syntax, Query Language, AI & MCP integration, and iOS/CLI workflows
/// in calm Uncut Washi Sheet / Paper & Ink styling with Matte Sumi Ink code blocks.
struct DocsSheetView: View {
    enum Topic: String, CaseIterable, Identifiable {
        case syntax = "Syntax"
        case queries = "Queries"
        case ai = "AI & MCP"
        case guide = "App & CLI"

        var id: String { rawValue }
    }

    @Bindable var store: ReaderStore
    var initialTopic: Topic = .syntax
    var embedded: Bool = false

    @Environment(\.dismiss) private var dismiss
    @State private var topic: Topic = .syntax
    @State private var copiedId: String? = nil

    init(store: ReaderStore, initialTopic: Topic = .syntax, embedded: Bool = false) {
        self.store = store
        self.initialTopic = initialTopic
        self.embedded = embedded
        _topic = State(initialValue: initialTopic)
    }

    var body: some View {
        let p = store.palette
        if embedded {
            contentView(palette: p)
                .navigationTitle("Docs & Help")
                .navigationBarTitleDisplayMode(.inline)
        } else {
            NavigationStack {
                contentView(palette: p)
                    .navigationTitle("Docs & Help")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") {
                                InterleafHaptics.soft()
                                store.openPanel = .none
                            }
                            .font(InterleafFonts.ui(15, weight: .semibold))
                            .foregroundStyle(p.accent)
                        }
                    }
            }
            .tint(p.accent)
            .preferredColorScheme(store.theme.colorScheme)
        }
    }

    @ViewBuilder
    private func contentView(palette p: ThemePalette) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    switch topic {
                    case .syntax:
                        syntaxSection(palette: p)
                    case .queries:
                        queriesSection(palette: p)
                    case .ai:
                        aiSection(palette: p)
                    case .guide:
                        guideSection(palette: p)
                    }

                    // Footer link to full web documentation
                    fullDocsFooter(palette: p)
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 20)
                .id("docs-top")
            }
            .onChange(of: topic) { _, _ in
                proxy.scrollTo("docs-top", anchor: .top)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            SheetBottomTabBar(
                selection: $topic,
                palette: p,
                options: Topic.allCases.map { item in
                    (item, { Text(item.rawValue) })
                }
            )
        }
        .background(p.sheetBg.ignoresSafeArea())
    }

    // MARK: - 1. Syntax

    @ViewBuilder
    private func syntaxSection(palette p: ThemePalette) -> some View {
        introCard(
            eyebrow: ".leaf format",
            title: "One plain-text file for a lifetime of study",
            body: "Every highlight, margin note, cross-reference, reading log, chain, and Strong's rule lives in readable UTF-8 text. No proprietary database—open it in any editor decades from now.",
            palette: p
        )

        sectionHeader("Complete example", palette: p)
        codeBlock(
            id: "syntax-example",
            title: "romans-8.leaf",
            code: """
            title "Romans 8 — Life in the Spirit"
            v11n eng
            by human:dylan
            date 2026-12-15

            @ROM.8
              read 2026-12-15 [plan "Church 2026"]

            @ROM.8.1-2
              mark blue "no condemnation" #justification
              xref -> ROM.5.1, JHN.3.18 [rel parallel]
              note: #justification
                - Forensic acquittal shifts ch. 7 into union with Christ.
                - Answers [[ROM.5.16]] and Strong's G2631.

            chain "Seed of the Woman" [rel fulfills]
              GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3

            rule "Spirit (G4151) in Romans 8"
              where ref in ROM.8 and strongs = G4151
              mark gold #pneuma
            """,
            palette: p,
            highlightLeaf: true
        )

        sectionHeader("Artifacts at a glance", palette: p)
        referenceCard(
            rows: [
                ("@BOOK.CH.V", "Passage anchor. Supports ranges (@ROM.8.1-4) and cross-chapter spans (@ISA.52.13-53.12)."),
                ("mark <color>", "Highlight a verse or quoted phrase: mark gold \"in Christ\" #union."),
                ("note:", "Indented note block (prose, multi-paragraph, or - outline) beneath note:. Inline [[REF]] links jump on tap."),
                ("xref -> REF", "Cross-reference link (directed -> or mutual <->) with optional [rel parallel|fulfills|quotes]."),
                ("read YYYY-MM-DD", "Log completed reading dates on a chapter or range, with optional [plan \"...\"]"),
                ("chain \"Name\"", "Ordered multi-verse study trail connected by -> arrows."),
                ("rule \"Name\"", "Declarative Strong's, text, or tag rule that marks matching verses across your Bible."),
                ("::: ... :::", "Stage rough notes or paraphrases, then tap Convert to ground offline into proposed @REF entries ([via tool:convert])."),
            ],
            palette: p
        )

        sectionHeader("Headers & provenance", palette: p)
        referenceCard(
            rows: [
                ("by human:<id>", "Required top-level actor header. Single words stay bare (human:dylan); full names with spaces quote after the colon (human:\"Dylan Shade\"). Humans render cleanly by name in the UI."),
                ("v11n eng", "Canonical 85-book Paratext eng verse bounds validated offline by the Rust core."),
                ("by source:<id>", "Named reference work, commentary, or curated export (by source:tsk, by source:calvin) — trusted by default."),
                ("by ai:<model> / tool:<id>", "Marks an artifact as AI- or tool-authored (always proposed until a human verifies it)."),
                ("via <actor>", "Records what placed or transcribed human words without changing by: via tool:capture / via ai:* stay proposed until verified; via source:* stays verified."),
                ("verified ...", "Human sign-off stamp preserving origin & mediation: [by ai:claude, verified human:dylan 2026-12-15]."),
            ],
            palette: p
        )
    }

    // MARK: - 2. Queries

    @ViewBuilder
    private func queriesSection(palette p: ThemePalette) -> some View {
        introCard(
            eyebrow: "Search & query language",
            title: "Instant local search across every verse & note",
            body: "Type a passage reference (Rom 8:1), a Strong's number (G4151), plain words, a #tag, or a structured Interleaf query in the Search sheet. Everything evaluates offline in milliseconds.",
            palette: p
        )

        sectionHeader("Tap to try in Search", palette: p)
        VStack(spacing: 8) {
            tryQueryRow(
                query: "artifacts where trusted = false",
                caption: "Audit unverified AI- or tool-authored and mediated proposals",
                palette: p
            )
            tryQueryRow(
                query: "verses where strongs = G4151 and ref in ROM.8",
                caption: "Find every occurrence of Spirit (G4151) in Romans 8",
                palette: p
            )
            tryQueryRow(
                query: "notes where tag = #justification",
                caption: "List all margin notes tagged #justification",
                palette: p
            )
            tryQueryRow(
                query: "notes where has question",
                caption: "Pull every margin note containing a study question (?)",
                palette: p
            )
            tryQueryRow(
                query: "marks where color = gold",
                caption: "Browse every gold highlight across your file",
                palette: p
            )
            tryQueryRow(
                query: "chapters where has no read and ref in NT",
                caption: "See New Testament chapters not yet logged as read",
                palette: p
            )
        }

        sectionHeader("Query grammar", palette: p)
        referenceCard(
            rows: [
                ("Targets", "verses, chapters, marks, xrefs, notes, reads, artifacts, chains, drafts"),
                ("Predicates", "ref in <scope>, tag = #name, strongs = G4151, style = blue, by = ai:*, via = tool:*, verified = none, trusted = false, text ~ \"grace\""),
                ("Presence", "has mark, has note, has draft, has question, has xref, has read, or negated with has no <kind>"),
                ("Boolean", "Combine clauses with and, or, not, and parentheses ( ... )"),
                ("Ordering", "order by ref asc | date desc and limit 25"),
                ("Saved views", "Tap Save view on any query to pin it as a 2-way editable Raw scope (stored in app prefs, never mutating .leaf)."),
            ],
            palette: p
        )
    }

    // MARK: - 3. AI & MCP

    @ViewBuilder
    private func aiSection(palette p: ThemePalette) -> some View {
        introCard(
            eyebrow: "Human–AI boundary",
            title: "Collaborate with AI without blurring authorship",
            body: "Every AI- or tool-authored artifact (by ai:<model>, by tool:<id>)—or human note transcribed via tool:capture / via ai:<model>—stays proposed until you explicitly verify it. Verifying stamps your name and date without ever erasing original authorship or mediation.",
            palette: p
        )

        // Visual provenance badge legend
        HStack(spacing: 10) {
            provenancePill(
                actor: "ai:claude",
                status: "proposed",
                verified: false,
                fg: p.ai,
                bg: p.aiSoft,
                detail: "Unreviewed AI suggestion",
                palette: p
            )
            provenancePill(
                actor: "ai:claude",
                status: "dylan",
                verified: true,
                fg: p.ok,
                bg: p.okSoft,
                detail: "Human-checked & kept",
                palette: p
            )
        }

        sectionHeader("Hosted MCP server (Claude, ChatGPT, Cursor)", palette: p)
        VStack(alignment: .leading, spacing: 10) {
            Text("Connect any Streamable HTTP MCP client using automatic OAuth 2.1 + PKCE discovery (RFC 9728) or a Bearer Personal Access Token from your route.bible account:")
                .font(InterleafFonts.ui(13.5))
                .foregroundStyle(p.inkSoft)
                .fixedSize(horizontal: false, vertical: true)

            codeBlock(
                id: "mcp-url",
                title: "Streamable HTTP MCP Endpoint",
                code: "https://account.route.bible/mcp",
                palette: p
            )

            codeBlock(
                id: "mcp-json",
                title: "MCP Client Config",
                code: """
                {
                  "mcpServers": {
                    "interleaf": {
                      "type": "http",
                      "url": "https://account.route.bible/mcp"
                    }
                  }
                }
                """,
                palette: p
            )
        }
        .padding(14)
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )

        sectionHeader("Local offline MCP & agent skill", palette: p)
        codeBlock(
            id: "local-mcp",
            title: "Local Stdio MCP (Zero Account)",
            code: "interleaf -f study.leaf mcp",
            palette: p
        )

        codeBlock(
            id: "skill-curl",
            title: "Install Global Agent Skill (SKILL.md)",
            code: StudyPresets.skillInstallCurl,
            palette: p
        )

        sectionHeader("Exposed MCP tools", palette: p)
        referenceCard(
            rows: [
                ("leaf_summary", "High-level file stats, books studied, tags, and unverified AI counts."),
                ("leaf_read", "Read a chapter or passage slice of your .leaf study."),
                ("leaf_query", "Run any Interleaf Query Language filter against your study."),
                ("leaf_validate", "Check syntax, canonical verse bounds, and blame rules (E001–E019)."),
                ("leaf_propose", "Append strictly attributed by ai:<model>, tool:<id>, source:<id>, or via tool:/ai: proposals without touching human lines."),
            ],
            palette: p
        )
    }

    // MARK: - 4. App & CLI

    @ViewBuilder
    private func guideSection(palette p: ThemePalette) -> some View {
        introCard(
            eyebrow: "iOS workflow",
            title: "Calm reading on top, plain text underneath",
            body: "Interleaf on iOS runs the exact same zero-dependency Rust engine as the Web reader and CLI. Every tap writes clean .leaf syntax directly to your file.",
            palette: p
        )

        sectionHeader("Reader gestures & controls", palette: p)
        referenceCard(
            rows: [
                ("Tap a verse", "Open the Passage sheet to highlight, write a margin note, link cross-references, or inspect Strong's lexicon."),
                ("Select a range", "Tap another verse while selecting to expand a multi-verse study range."),
                ("Chapter navigation", "Use ‹ / › beside the passage name, tap the top/bottom chapter buttons, swipe left or right, or keep scrolling smoothly in either direction."),
                ("Reader / Raw FAB", "Tap the floating circle button beside the bottom pill to flip between calm Scripture and live raw .leaf; hold it for Duo split options."),
                ("Duo split view", "Read Scripture alongside live raw .leaf side by side on iPad, Mac, and iPhone landscape, or stacked top/bottom on iPhone portrait. Drag the crease to resize, double-tap for 50/50, and flip sides anytime."),
                ("Raw scope & views", "Flip between Chapter and All in 1 tap on the Raw toolbar, or open any saved Omnibox query in Raw with live 2-way editing."),
                ("Raw Format & fixes", "Tap Format to normalize indentation and block order, or use inline syntax suggestions for 1-tap repairs."),
                ("Engraver PNGs", "Share a passage or note as a Washi PNG that embeds the raw .leaf source inside its metadata."),
            ],
            palette: p
        )

        sectionHeader("Keyboard & mouse (Mac / iPad)", palette: p)
        referenceCard(
            rows: [
                ("⌘K or /", "Open Search & Query Omnibox (↑ / ↓ to step results, Return to open, Esc to close)."),
                ("⌘E or r", "Toggle between calm Reader and full-page Raw .leaf (⇧⌘E opens full file)."),
                ("⌘\\ / ⌥⌘\\", "Toggle Duo split view, or flip Raw .leaf between sides (⌘1 focuses Reader, ⌘2 focuses Raw; ⌘N opens a second iPadOS/Mac window)."),
                ("⌘G or c", "Open the 66-book chapter picker; ⌥← / ⌥→ or [ / ] step chapters; ⌘[ / ⌘] step history."),
                ("⌘, / ⌘L / ⌘J", "Open Display settings, Spaces & Library, or Study controls (⇧⌘D toggles Paper/Ink)."),
                ("⌘F / ⌥⇧F", "Find & replace in Raw .leaf (Esc closes), or format the document cleanly."),
                ("Mouse & trackpad", "Click a verse to study, drag or Shift+Click across verses to select a range, ⌘+Click [[refs]] while editing Raw, and press ⌘↩ to save notes."),
            ],
            palette: p
        )

        sectionHeader("Sync, import & export", palette: p)
        referenceCard(
            rows: [
                ("route.bible sync", "Sign in from the brand menu or Study sheet for live multi-device sync and cold GitHub backup."),
                ("Zero lock-in", "Import from YouVersion, Logos, Obsidian, CSV, JSON, or engraved PNGs. Export .leaf, Markdown, HTML, CSV, or JSON anytime."),
                ("Offline first", "Full BSB & KJV text, Strong's lexicon, and search run locally with no network required."),
            ],
            palette: p
        )

        sectionHeader("Terminal CLI & TUI", palette: p)
        codeBlock(
            id: "cli-commands",
            title: "interleaf CLI (macOS / Linux)",
            code: """
            mise use -g github:dpshde/interleaf@latest
            interleaf study.leaf                  # interactive TUI
            interleaf check study.leaf            # validate syntax & blame
            interleaf fmt -w study.leaf           # canonical format
            interleaf query study.leaf 'marks where color = gold' --json
            """,
            palette: p
        )
    }

    // MARK: - Reusable Building Blocks

    @ViewBuilder
    private func introCard(eyebrow: String, title: String, body: String, palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(eyebrow)
                .font(InterleafFonts.ui(12, weight: .semibold))
                .foregroundStyle(p.accentInk)
            Text(title)
                .font(InterleafFonts.serif(19, weight: .semibold))
                .foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(body)
                .font(InterleafFonts.ui(14))
                .foregroundStyle(p.inkSoft)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func codeBlock(id: String, title: String, code: String, palette p: ThemePalette, highlightLeaf: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(title)
                    .font(InterleafFonts.mono(11, weight: .medium))
                    .foregroundStyle(ThemePalette.sumiMuted)
                Spacer()
                Button {
                    UIPasteboard.general.string = code
                    copiedId = id
                    InterleafHaptics.success()
                    store.showToast("Copied")
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        if copiedId == id { copiedId = nil }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copiedId == id ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 11, weight: .semibold))
                        Text(copiedId == id ? "Copied" : "Copy")
                            .font(InterleafFonts.ui(11.5, weight: .semibold))
                    }
                    .foregroundStyle(copiedId == id ? p.ok : ThemePalette.sumiInk)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.white.opacity(0.08), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Copy \(title)")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(ThemePalette.sumiSubtle)

            Rectangle()
                .fill(ThemePalette.sumiBorder)
                .frame(height: 1)

            ScrollView(.horizontal, showsIndicators: false) {
                Group {
                    if highlightLeaf {
                        Text(AttributedString(LeafHighlighter.highlightSource(code, palette: .ink, fontSize: 12, lineSpacing: 3.5)))
                    } else {
                        Text(code)
                            .font(InterleafFonts.mono(12))
                            .foregroundStyle(ThemePalette.sumiInk)
                            .lineSpacing(3.5)
                    }
                }
                .textSelection(.enabled)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(ThemePalette.sumiSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(ThemePalette.sumiBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func referenceCard(rows: [(String, String)], palette p: ThemePalette) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { idx, row in
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.0)
                        .font(InterleafFonts.mono(12.5, weight: .semibold))
                        .foregroundStyle(p.accentInk)
                    Text(row.1)
                        .font(InterleafFonts.ui(13.5))
                        .foregroundStyle(p.inkSoft)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)

                if idx < rows.count - 1 {
                    Rectangle()
                        .fill(p.border)
                        .frame(height: 1)
                        .padding(.leading, 14)
                }
            }
        }
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func tryQueryRow(query: String, caption: String, palette p: ThemePalette) -> some View {
        Button {
            InterleafHaptics.tap()
            store.omniInput = query
            store.openPanel = .omnibox
            if embedded {
                dismiss()
            }
        } label: {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(query)
                        .font(InterleafFonts.mono(12, weight: .medium))
                        .foregroundStyle(p.ink)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(caption)
                        .font(InterleafFonts.ui(12.5))
                        .foregroundStyle(p.inkSoft)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 8)
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(p.accentInk)
                    .frame(width: 30, height: 30)
                    .background(p.accentSoft, in: Circle())
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(p.cardBorder, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Run query: \(query)")
    }

    @ViewBuilder
    private func provenancePill(actor: String, status: String, verified: Bool, fg: Color, bg: Color, detail: String, palette p: ThemePalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Text(actor)
                    .font(InterleafFonts.mono(11, weight: .semibold))
                if verified {
                    Image(systemName: "checkmark")
                        .font(.system(size: 8.5, weight: .bold))
                }
                Text(status)
                    .font(InterleafFonts.mono(11, weight: .medium))
                    .opacity(0.85)
            }
            .foregroundStyle(fg)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(bg, in: Capsule())
            Text(detail)
                .font(InterleafFonts.ui(12))
                .foregroundStyle(p.inkSoft)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(p.cardBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func fullDocsFooter(palette p: ThemePalette) -> some View {
        if let docsURL = URL(string: "https://interleaf.bible/docs") {
            Link(destination: docsURL) {
                HStack(spacing: 10) {
                    Image(systemName: "book.pages")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(p.accentInk)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Full Reference & Specification")
                            .font(InterleafFonts.ui(13.5, weight: .semibold))
                            .foregroundStyle(p.ink)
                        Text("interleaf.bible/docs, SPEC.md, OpenAPI 3.1")
                            .font(InterleafFonts.mono(11))
                            .foregroundStyle(p.inkFaint)
                    }
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(p.inkFaint)
                }
                .padding(14)
                .background(p.cardBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(p.cardBorder, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func sectionHeader(_ text: String, palette p: ThemePalette) -> some View {
        Text(text)
            .font(InterleafFonts.ui(12, weight: .semibold))
            .foregroundStyle(p.inkFaint)
            .padding(.top, 2)
    }
}
