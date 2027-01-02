import { Command, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { LoadFullBsb, LoadSearchPack, LoadStudyTools, supportsLocalFolderSync } from "../storage";
import { formatShortcutCombo, resolveShortcutCombo } from "../core/shortcuts";
import { findPhraseSpan } from "../core/wasm-bridge";
import { formatActorDisplay } from "../core/actor-display";
import { accountProviderLabel, isRouteBibleHosted } from "../core/account-sync";
import {
  BOOK_BY_CODE,
  BOOKS,
  humanRefLabel,
  parseRef,
  refInScope,
  routeBibleUrl,
  splitTextWithAtRefs,
  type Translation,
} from "../core/bible";
import {
  demoStudyProvider,
  getChapterComparePair,
  isFullBsbLoaded,
  isSearchPackLoaded,
  isSuggestionsLoaded,
  LOADED_CHAPTER_SET,
  LOADED_CHAPTERS,
  STRONGS_BY_CODE,
  STRONGS_LEXICON,
  VERSE_BY_REF,
} from "../demo-provider";
import {
  type Artifact,
  type Blame,
  applyRuleToSource,
  type MarkArtifact,
  type MarkStyle,
  type ParsedDocument,
  type XrefArtifact,
} from "../core/parser";
import { searchStrongsLexicon } from "../core/query";
import {
  extractOmniHighlightSpec,
  type OmniHighlightSpec,
  splitOmniHighlight,
} from "../core/omniHighlight";
import {
  buildVerseContextHint,
  cleanStrongsGloss,
  CUSTOM_ENUM_SENTINEL,
  extractPositiveHasKinds,
  GROUP_BY_FIELDS,
  isUnverifiedAi,
  makeKwicSnippet,
  parseArrowClause,
  parseEnumClause,
  QUERY_TARGETS,
  replaceClauseInQuery,
} from "../core/omnibox-clauses";
import type { CompletionItem, GuidedQuery, HighlightToken, StudyTools } from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  type AppCmd,
  type AppDispatcher,
  type AppHandlerMap,
  type AppStep,
  type AppUpdate,
  blamePill,
  type DerivedWorkspace,
  FilterSearchRef,
  formatActor,
  getCachedScriptTokens,
  getDerivedWorkspace,
  I,
  icon,
  type IconName,
  isEditableSourceFile,
  type Model,
  Msg,
  OmniInputRef,
  OmniRowRef,
  type Panel,
  persistCmd,
  persistSourceCmds,
  pushOmniHistory,
  renderRefLink,
  SaveViewNameRef,
  smartCaretAfterInsert,
  suggestSavedViewName,
  SWATCHES,
  type ViewMode,
  withActiveActor,
} from "./def";
import { extractScopedScript, patchForTargetSource, resolveGuiWriteTarget, resolveRawLanding, snapshotCanonicalCursor } from "./script-scope";
import { collectPrimaryProposals } from "./triage-modal";
import { SCRIPTURE_LABEL_TITLE } from "../engrave/scripture-label-wasm";

interface FilterOption {
  readonly id: string;
  readonly category: string;
  readonly label: string;
  readonly detail: string;
  readonly action: Msg;
}

function buildFilterOptions(
  search: string,
  tags: readonly { tag: string; count: number }[],
  activeActor: string,
): readonly FilterOption[] {
  const q = search.trim().toLowerCase();
  const opts: FilterOption[] = [
    // Targets
    { id: "t:verses", category: "Find", label: "Verses", detail: "Search Scripture text & Strong's", action: Msg.OmniSetTarget({ target: "verses" }) },
    { id: "t:marks", category: "Find", label: "Highlights (marks)", detail: "Your static + rule highlights", action: Msg.OmniSetTarget({ target: "marks" }) },
    { id: "t:xrefs", category: "Find", label: "Cross-references", detail: "Directed & bidirectional links", action: Msg.OmniSetTarget({ target: "xrefs" }) },
    { id: "t:notes", category: "Find", label: "Margin notes", detail: "Personal, pastor & AI notes", action: Msg.OmniSetTarget({ target: "notes" }) },
    { id: "t:drafts", category: "Find", label: "Open drafts", detail: "Unanchored ::: thoughts", action: Msg.OmniSetTarget({ target: "drafts" }) },
    { id: "t:reads", category: "Find", label: "Reading history", detail: "Dates you actually read passages", action: Msg.OmniSetTarget({ target: "reads" }) },
    { id: "t:artifacts", category: "Find", label: "All artifacts", detail: "Marks, xrefs, notes, reads & drafts", action: Msg.OmniSetTarget({ target: "artifacts" }) },
    // Scopes (OT/NT + sections + all 66 books)
    { id: "s:OT", category: "Scope", label: "Old Testament", detail: "ref in OT", action: Msg.OmniToggleClause({ clause: "ref in OT", defaultTarget: "verses" }) },
    { id: "s:NT", category: "Scope", label: "New Testament", detail: "ref in NT", action: Msg.OmniToggleClause({ clause: "ref in NT", defaultTarget: "verses" }) },
    ...(["Torah", "Wisdom", "Prophets", "Gospels", "Epistles"] as const).map((sec) => ({
      id: `s:${sec}`,
      category: "Scope",
      label: sec,
      detail: `ref in ${sec}`,
      action: Msg.OmniToggleClause({ clause: `ref in ${sec}`, defaultTarget: "verses" }),
    })),
    // Blame & Provenance
    { id: "b:mine", category: "Blame", label: `Mine (${formatActorDisplay(activeActor)})`, detail: `by = ${formatActor(activeActor)}`, action: Msg.OmniToggleClause({ clause: `by = ${formatActor(activeActor)}`, defaultTarget: "artifacts" }) },
    { id: "b:ai", category: "Blame", label: "Unverified AI", detail: "by = ai:* and verified = none", action: Msg.OmniToggleClause({ clause: "by = ai:* and verified = none", defaultTarget: "artifacts" }) },
    { id: "b:verified", category: "Blame", label: "Trusted / verified", detail: "trusted = true", action: Msg.OmniToggleClause({ clause: "trusted = true", defaultTarget: "artifacts" }) },
    { id: "b:tsk", category: "Blame", label: "Treasury of Scripture Knowledge", detail: "by = source:tsk", action: Msg.OmniToggleClause({ clause: "by = source:tsk", defaultTarget: "xrefs" }) },
    // Cross-join & Reading filters
    { id: "h:read", category: "Has", label: "Has been read", detail: "has read", action: Msg.OmniToggleClause({ clause: "has read", defaultTarget: "verses" }) },
    { id: "h:unread", category: "Has", label: "Not yet read", detail: "has no read", action: Msg.OmniToggleClause({ clause: "has no read", defaultTarget: "verses" }) },
    { id: "h:note", category: "Has", label: "Has margin note", detail: "has note", action: Msg.OmniToggleClause({ clause: "has note", defaultTarget: "verses" }) },
    { id: "h:question", category: "Has", label: "Has study question", detail: "has question", action: Msg.OmniToggleClause({ clause: "has question", defaultTarget: "notes" }) },
    { id: "h:mark", category: "Has", label: "Has highlight", detail: "has mark", action: Msg.OmniToggleClause({ clause: "has mark", defaultTarget: "verses" }) },
    { id: "h:ai", category: "Has", label: "Has AI suggestion", detail: "has ai", action: Msg.OmniToggleClause({ clause: "has ai", defaultTarget: "verses" }) },
    { id: "r:2026", category: "Read", label: "Read in 2026", detail: "date = 2026-*", action: Msg.OmniToggleClause({ clause: "date = 2026-*", defaultTarget: "reads" }) },
    { id: "r:plan", category: "Read", label: 'Plan: "Church 2026"', detail: 'plan = "Church 2026"', action: Msg.OmniToggleClause({ clause: 'plan = "Church 2026"', defaultTarget: "reads" }) },
    { id: "x:ntot", category: "Xref", label: "NT → OT links", detail: "NT -> OT", action: Msg.OmniToggleClause({ clause: "NT -> OT", defaultTarget: "xrefs" }) },
    { id: "x:otnt", category: "Xref", label: "OT → NT links", detail: "OT -> NT", action: Msg.OmniToggleClause({ clause: "OT -> NT", defaultTarget: "xrefs" }) },
    { id: "x:fulfills", category: "Xref", label: "Relation: fulfills", detail: "rel = fulfills", action: Msg.OmniToggleClause({ clause: "rel = fulfills", defaultTarget: "xrefs" }) },
    { id: "x:quotes", category: "Xref", label: "Relation: quotes", detail: "rel = quotes", action: Msg.OmniToggleClause({ clause: "rel = quotes", defaultTarget: "xrefs" }) },
    // Grouping
    { id: "g:book", category: "Group", label: "Group by Book", detail: "group by book", action: Msg.OmniSetGroupBy({ groupBy: "book" }) },
    { id: "g:by", category: "Group", label: "Group by Author", detail: "group by by", action: Msg.OmniSetGroupBy({ groupBy: "by" }) },
    { id: "g:rel", category: "Group", label: "Group by Relation", detail: "group by rel", action: Msg.OmniSetGroupBy({ groupBy: "rel" }) },
    // Strong's lexicon entries — ranked & diacritic-insensitive via searchStrongsLexicon
    ...(q
      ? searchStrongsLexicon(q, demoStudyProvider, 12)
      : STRONGS_LEXICON.slice(0, 14)
    ).map((s) => {
      const english = s.gloss.split(",")[0]?.trim() || s.gloss;
      return {
        id: `st:${s.code}`,
        category: "Strong's",
        label: `${english} (${s.code})`,
        detail: `${s.translit} (${s.lemma}) — ${s.gloss}`,
        action: Msg.OmniToggleClause({ clause: `strongs = ${s.code}`, defaultTarget: "verses" }),
      };
    }),
    // All active #tags
    ...tags.map(({ tag }) => ({
      id: `tg:${tag}`,
      category: "Tag",
      label: tag,
      detail: `tag = ${tag}`,
      action: Msg.OmniToggleClause({ clause: `tag = ${tag}`, defaultTarget: "artifacts" }),
    })),
    // All 66 canonical books!
    ...BOOKS.map((b) => ({
      id: `bk:${b.code}`,
      category: "Book",
      label: b.name,
      detail: `ref in ${b.code} (${b.testament})`,
      action: Msg.OmniToggleClause({ clause: `ref in ${b.code}`, defaultTarget: "verses" }),
    })),
  ];

  if (!q) {
    // Calm curated top choices when picker opens empty; typing searches ALL 66 books & all Strong's!
    return [
      ...opts.filter((o) => o.id === "st:G5485" || o.id === "st:G4151" || o.id === "st:H2617"),
      ...opts.filter((o) => o.id === "bk:ROM" || o.id === "bk:PSA" || o.id === "s:OT" || o.id === "s:NT"),
      ...opts.filter((o) => o.id === "b:ai" || o.id === "b:mine" || o.id === "h:note" || o.id === "x:ntot"),
      ...opts.filter((o) => o.id === "g:book" || o.id === "g:by"),
    ];
  }

  return opts
    .filter(
      (o) =>
        o.category === "Strong's" ||
        o.label.toLowerCase().includes(q) ||
        o.detail.toLowerCase().includes(q) ||
        o.category.toLowerCase().includes(q),
    )
    .slice(0, 12);
}

interface OmniEntry {
  readonly id: string;
  readonly kind: "jump" | "result" | "action" | "query";
  readonly badge: string;
  readonly icon?: IconName;
  readonly ctaLabel?: string;
  readonly tone?: "ai";
  readonly section?: string;
  readonly meta?: string;
  readonly shortcut?: string;
  readonly compact?: boolean;
  readonly isVerse?: boolean;
  readonly title: string;
  readonly titleMeta?: string;
  readonly titleLemma?: string;
  readonly subtitle?: string;
  readonly contextHint?: { readonly label: string; readonly text: string; readonly isAi?: boolean };
  readonly groupKey?: string;
  readonly strongs?: readonly string[];
  readonly blame?: Blame;
  readonly sourceLine?: number;
  readonly sourceFile?: string;
  readonly previewRef?: string;
  readonly action: Msg;
}

function refsOverlap(a: string, b: string): boolean {
  return a === b || refInScope(a, b) || refInScope(b, a);
}

function collectXrefsTouchingRef(
  doc: ParsedDocument,
  targetRef: string,
  limit = 8,
): ReadonlyArray<{
  readonly xref: XrefArtifact;
  readonly isIncoming: boolean;
  readonly anchorRef: string;
  readonly otherRef: string;
}> {
  const out: Array<{
    readonly xref: XrefArtifact;
    readonly isIncoming: boolean;
    readonly anchorRef: string;
    readonly otherRef: string;
  }> = [];
  const seen = new Set<string>();
  for (const a of doc.artifacts) {
    if (a.kind !== "xref" || a.id.startsWith("chain:")) continue;
    const fromHits = refsOverlap(a.from, targetRef);
    const toHits = refsOverlap(a.to, targetRef);
    if (!fromHits && !toHits) continue;
    const isIncoming = !fromHits && toHits;
    const anchorRef = isIncoming ? a.to : a.from;
    const otherRef = isIncoming ? a.from : a.to;
    const key = `${a.from}|${a.to}|${a.bidirectional ? "b" : "d"}|${a.rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ xref: a, isIncoming, anchorRef, otherRef });
    if (out.length >= limit) break;
  }
  return out;
}

interface OmniEntriesResult {
  readonly entries: readonly OmniEntry[];
  readonly queryGuide: GuidedQuery | null;
  readonly isGrouped: boolean;
  readonly isCommandMode: boolean;
  readonly resultCount: number;
  readonly isEmpty: boolean;
}

let cachedOmniEntriesKey = "";
let cachedOmniEntriesTools: StudyTools | null = null;
let cachedOmniEntriesSource = "";
let cachedOmniEntriesLayers: Model["layers"] | null = null;
let cachedOmniEntriesKeybindings: Model["keybindings"] | null = null;
let cachedOmniEntriesVal: OmniEntriesResult | null = null;

function getCachedOmniEntries(model: Model): OmniEntriesResult {
  const tools = getStudyTools();
  const firstVis = model.visibleChapters[0] ?? "";
  const lastVis = model.visibleChapters[model.visibleChapters.length - 1] ?? "";
  const key = [
    model.omniInput,
    model.translation,
    model.primaryEnabled ? "1" : "0",
    model.dataRev,
    isSearchPackLoaded() ? "1" : "0",
    isSuggestionsLoaded() ? "1" : "0",
    demoStudyProvider.verses.length,
    demoStudyProvider.strongsLexicon.length,
    model.currentChapter,
    model.dismissedChapterStarters.includes(model.currentChapter) ? "1" : "0",
    firstVis,
    lastVis,
    model.theme,
    model.viewMode,
    model.splitRawSide,
    model.splitSyncedToReader ? "1" : "0",
    model.layout,
    model.marginNotes,
    model.font,
    model.viewV11n,
    model.accountUserId ?? "",
    model.accountUserName ?? "",
    model.coldBackupConnected ? `${model.coldBackupOwner ?? ""}/${model.coldBackupRepo ?? ""}` : "",
    model.obsFolderName ?? "",
    model.authorId,
  ].join("\u0001");
  if (
    cachedOmniEntriesVal !== null &&
    cachedOmniEntriesKey === key &&
    cachedOmniEntriesTools === tools &&
    cachedOmniEntriesSource === model.source &&
    cachedOmniEntriesLayers === model.layers &&
    cachedOmniEntriesKeybindings === model.keybindings
  ) {
    return cachedOmniEntriesVal;
  }
  const result = computeOmniEntries(model);
  cachedOmniEntriesKey = key;
  cachedOmniEntriesTools = tools;
  cachedOmniEntriesSource = model.source;
  cachedOmniEntriesLayers = model.layers;
  cachedOmniEntriesKeybindings = model.keybindings;
  cachedOmniEntriesVal = result;
  return result;
}

let cachedOmniAcKey = "";
let cachedOmniAcTools: StudyTools | null = null;
let cachedOmniAcSource = "";
let cachedOmniAcLayers: Model["layers"] | null = null;
let cachedOmniAcVal: readonly CompletionItem[] = [];

function getCachedOmniCompletions(
  value: string,
  cursor: number,
  model: Model,
  tools: StudyTools | null,
): readonly CompletionItem[] {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith(">") || !tools) return [];
  const actor = activeHumanActor(model);
  const firstVis = model.visibleChapters[0] ?? "";
  const lastVis = model.visibleChapters[model.visibleChapters.length - 1] ?? "";
  const key = `${value}\u0001${cursor}\u0001${model.translation}\u0001${model.primaryEnabled ? "1" : "0"}\u0001${firstVis}\u0001${lastVis}\u0001${demoStudyProvider.verses.length}\u0001${demoStudyProvider.strongsLexicon.length}\u0001${actor}`;
  if (
    cachedOmniAcKey === key &&
    cachedOmniAcTools === tools &&
    cachedOmniAcSource === model.source &&
    cachedOmniAcLayers === model.layers
  ) {
    return cachedOmniAcVal;
  }
  const ws = getDerivedWorkspace(
    model.source,
    model.layers,
    model.translation,
    model.primaryEnabled,
    model.visibleChapters,
  );
  cachedOmniAcVal = tools.completeQuery(value, cursor, demoStudyProvider, withActiveActor(ws.queryCompleteCtx, actor));
  cachedOmniAcKey = key;
  cachedOmniAcTools = tools;
  cachedOmniAcSource = model.source;
  cachedOmniAcLayers = model.layers;
  return cachedOmniAcVal;
}

export function buildOmniEntries(model: Model): OmniEntriesResult {
  return getCachedOmniEntries(model);
}

function computeOmniEntries(model: Model): OmniEntriesResult {
  const ws = getDerivedWorkspace(
    model.source,
    model.layers,
    model.translation,
    model.primaryEnabled,
    model.visibleChapters,
  );
  const { doc, computedMarks, allTags } = ws;
  const tools = getStudyTools();
  const raw = model.omniInput.trim();
  const lower = raw.toLowerCase();
  const entries: OmniEntry[] = [];

  const nextTr: Translation = model.translation === "BSB" ? "KJV" : "BSB";
  const trKey = formatShortcutCombo(resolveShortcutCombo("translation", model.keybindings));
  const rawKey = formatShortcutCombo(resolveShortcutCombo("raw", model.keybindings));
  const splitKey = formatShortcutCombo(resolveShortcutCombo("split", model.keybindings));
  const scriptKey = formatShortcutCombo(resolveShortcutCombo("script", model.keybindings));
  const shortcutsKey = formatShortcutCombo(resolveShortcutCombo("shortcuts", model.keybindings));
  const themeKey = formatShortcutCombo(resolveShortcutCombo("theme", model.keybindings));
  const displayKey = formatShortcutCombo(resolveShortcutCombo("display", model.keybindings));
  const chaptersKey = formatShortcutCombo(resolveShortcutCombo("chapters", model.keybindings));
  const layoutKey = formatShortcutCombo(resolveShortcutCombo("layout", model.keybindings));
  const graphKey = formatShortcutCombo(resolveShortcutCombo("graph", model.keybindings));
  const markReadKey = formatShortcutCombo(resolveShortcutCombo("mark_read", model.keybindings));
  const triageKey = formatShortcutCombo(resolveShortcutCombo("triage", model.keybindings));
  const primaryProposalCount = collectPrimaryProposals(ws.primaryDoc).length;

  const switchTrEntry: OmniEntry = {
    id: `a:${nextTr.toLowerCase()}`,
    kind: "action",
    badge: "",
    icon: "arrowsLeftRight",
    ctaLabel: "Switch",
    section: "View",
    shortcut: trKey || undefined,
    title: `Switch translation to ${nextTr}`,
    subtitle: `Currently reading ${model.translation}`,
    action: Msg.SetTranslation({ translation: nextTr }),
  };
  const toggleRawEntry: OmniEntry = {
    id: "a:raw",
    kind: "action",
    badge: "",
    icon: "code",
    ctaLabel: model.viewMode === "raw" ? "Reader" : "Raw",
    section: "View",
    shortcut: rawKey || undefined,
    title: model.viewMode === "raw" ? "Switch to Reader view" : "Switch to Raw .leaf view",
    subtitle:
      model.viewMode === "raw"
        ? "Return to rendered Scripture reading"
        : "Full-page plain-text .leaf editor",
    action: Msg.SetViewMode({ mode: model.viewMode === "raw" ? "reader" : "raw" }),
  };
  const toggleSplitEntry: OmniEntry = {
    id: "a:split",
    kind: "action",
    badge: "",
    icon: "splitHorizontal",
    ctaLabel: model.viewMode === "split" ? "Single" : "Split",
    section: "View",
    shortcut: splitKey || undefined,
    title: model.viewMode === "split" ? "Exit split view" : "Side-by-side split view",
    subtitle:
      model.viewMode === "split"
        ? "Return to single-pane reading"
        : "Read Scripture and edit Raw .leaf across one crease",
    action: Msg.ToggleSplit(),
  };
  const flipSplitEntry: OmniEntry = {
    id: "a:split-flip",
    kind: "action",
    badge: "",
    icon: "arrowsLeftRight",
    ctaLabel: "Swap",
    section: "View",
    title: model.splitRawSide === "trailing" ? "Move Raw .leaf to left" : "Move Raw .leaf to right",
    subtitle: "Flip Reader and Raw .leaf sides in split view",
    action: Msg.FlipSplitSide(),
  };
  const syncSplitEntry: OmniEntry = {
    id: "a:split-sync",
    kind: "action",
    badge: "",
    icon: model.splitSyncedToReader ? "linkBreak" : "link",
    ctaLabel: model.splitSyncedToReader ? "Unsync" : "Sync",
    section: "View",
    title: model.splitSyncedToReader ? "Browse Raw .leaf chapter independently" : "Sync Raw .leaf with Reader chapter",
    subtitle: model.splitSyncedToReader
      ? "Unlock Raw .leaf to inspect another chapter beside Scripture"
      : "Follow the active Scripture chapter in Raw .leaf",
    action: Msg.ToggleSplitSync(),
  };
  const openScriptEntry: OmniEntry = {
    id: "a:script",
    kind: "action",
    badge: "",
    icon: "sliders",
    ctaLabel: "Open",
    section: "Spaces & Sync",
    shortcut: scriptKey || undefined,
    title: "Study controls",
    subtitle: "Files, sync, history, JSON & agent skill",
    action: Msg.TogglePanel({ panel: "script" }),
  };

  // Empty state: calm Study Index (Inbox only when pending + Study counts; zero duplicated chrome)
  if (!raw) {
    const aiUnverifiedCount = doc.artifacts.filter((a) => isUnverifiedAi(a.blame)).length;
    const noteCount = doc.artifacts.filter((a) => a.kind === "note").length;
    const xrefCount = doc.artifacts.filter((a) => a.kind === "xref").length;
    const markCount = doc.artifacts.filter((a) => a.kind === "mark").length;
    const readCount = doc.artifacts.filter((a) => a.kind === "read").length;
    const openDraftCount = doc.drafts.length;

    if (primaryProposalCount > 0) {
      entries.push({
        id: "q:ai",
        kind: "action",
        badge: "",
        icon: "listChecks",
        ctaLabel: "Triage",
        tone: "ai",
        section: "Inbox",
        meta: String(primaryProposalCount),
        shortcut: triageKey || undefined,
        title: "Triage proposed AI",
        subtitle: "Review, verify, or dismiss AI suggestions one by one",
        action: Msg.OpenTriage(),
      });
    } else if (aiUnverifiedCount > 0) {
      entries.push({
        id: "q:ai",
        kind: "query",
        badge: "",
        icon: "listChecks",
        ctaLabel: "Review",
        tone: "ai",
        section: "Inbox",
        meta: String(aiUnverifiedCount),
        title: "Unverified AI suggestions",
        subtitle: "artifacts where by = ai:* and verified = none",
        action: Msg.OmniSetQuery({ query: "artifacts where by = ai:* and verified = none" }),
      });
    }

    if (openDraftCount > 0) {
      entries.push({
        id: "q:drafts",
        kind: openDraftCount === 1 ? "action" : "query",
        badge: "",
        icon: "note",
        ctaLabel: openDraftCount === 1 ? "Evidence" : "Browse",
        tone: "ai",
        section: "Inbox",
        meta: String(openDraftCount),
        title: "Open drafts",
        subtitle:
          openDraftCount === 1
            ? `${doc.drafts[0].tags.length > 0 ? `${doc.drafts[0].tags.join(" ")} — ` : ""}${doc.drafts[0].text}`
            : "Unanchored ::: thoughts waiting for Scripture evidence",
        sourceLine: doc.drafts[0]?.line,
        sourceFile: doc.drafts[0]?.sourceFile,
        action:
          openDraftCount === 1
            ? Msg.OpenDraftConvert({ line: doc.drafts[0].line })
            : Msg.OmniSetQuery({ query: "drafts" }),
      });
    }

    if (noteCount + xrefCount + markCount + readCount > 0) {
      entries.push(
        {
          id: "q:notes",
          kind: "query",
          badge: "",
          icon: "note",
          ctaLabel: "Browse",
          section: "Study",
          meta: String(noteCount),
          title: "Notes",
          subtitle: "notes",
          action: Msg.OmniSetQuery({ query: "notes" }),
        },
        {
          id: "q:nt-ot",
          kind: "query",
          badge: "",
          icon: "link",
          ctaLabel: "Browse",
          section: "Study",
          meta: String(xrefCount),
          title: "Cross-references",
          subtitle: xrefCount > 0 ? "xrefs where NT -> OT" : "xrefs",
          action: Msg.OmniSetQuery({ query: xrefCount > 0 ? "xrefs where NT -> OT" : "xrefs" }),
        },
        {
          id: "q:marks",
          kind: "query",
          badge: "",
          icon: "pencil",
          ctaLabel: "Browse",
          section: "Study",
          meta: String(markCount),
          title: "Highlights",
          subtitle: "marks",
          action: Msg.OmniSetQuery({ query: "marks" }),
        },
        {
          id: "q:reads",
          kind: "query",
          badge: "",
          icon: "check",
          ctaLabel: "Browse",
          section: "Study",
          meta: String(readCount),
          title: "Reading log",
          subtitle: "reads",
          action: Msg.OmniSetQuery({ query: "reads" }),
        },
      );
    } else {
      entries.push(
        {
          id: "q:grace",
          kind: "query",
          badge: "",
          icon: "search",
          ctaLabel: "Search",
          section: "Study",
          title: 'Trace "grace" (G5485) across Scripture',
          subtitle: "verses where strongs = G5485",
          action: Msg.OmniSetQuery({ query: "verses where strongs = G5485" }),
        },
        {
          id: "q:chesed",
          kind: "query",
          badge: "",
          icon: "link",
          ctaLabel: "Search",
          section: "Study",
          title: 'Trace "chesed" (H2617) in the OT',
          subtitle: "verses where strongs = H2617",
          action: Msg.OmniSetQuery({ query: "verses where strongs = H2617" }),
        },
      );
    }

    return {
      entries,
      queryGuide: null,
      isGrouped: false,
      isCommandMode: false,
      resultCount: 0,
      isEmpty: true,
    };
  }

  // Unified 4-section Command Catalog (`Study`, `Engrave & Share`, `View`, `Spaces & Sync`).
  // `match` applies in `>` Command Mode; `directMatch` holds unambiguous command keywords
  // for non-hijacking bottom discovery during normal search (zero common biblical-word collisions).
  const isCommandMode = raw.startsWith(">");
  const rawCmdBody = isCommandMode ? raw.slice(1).trim() : "";
  const cmdQuery = isCommandMode ? rawCmdBody.toLowerCase() : lower;
  const brainstormSeedMatch = isCommandMode
    ? /^(?:brainstorm|anchor|weigh|test|intuition)\s+(.+)$/i.exec(rawCmdBody)
    : null;
  const brainstormSeed = brainstormSeedMatch ? brainstormSeedMatch[1].trim() : "";
  const brainstormSeedPreview =
    brainstormSeed.length > 56 ? `${brainstormSeed.slice(0, 55).trimEnd()}…` : brainstormSeed;
  const labelSpecificKeywords = [
    "nutrition",
    "nutrition label",
    "nutrition facts",
    "label",
    "scripture label",
    "leaf label",
    "facts",
    "diet",
    "coverage",
    "stats",
    "canon",
    "blind spots",
  ];
  const wantsLabelTab =
    cmdQuery.length >= 2 &&
    labelSpecificKeywords.some((k) =>
      cmdQuery.length < 4 ? k.startsWith(cmdQuery) : k.includes(cmdQuery) || cmdQuery === k,
    );

  const buildCommandCatalog = (): ReadonlyArray<{
    readonly match: readonly string[];
    readonly directMatch: readonly string[];
    readonly entry: OmniEntry;
  }> => {
    const currentPair = getChapterComparePair(model.currentChapter);
    const currentChapNotes = (ws.chapterNotesByChapter.get(model.currentChapter) ?? []).filter(
      (n) => !isUnverifiedAi(n.blame),
    );
    const rbUrl = routeBibleUrl(model.currentChapter);
    return [
      // 1. Study
      {
        match: [
          "brainstorm",
          "anchor",
          "thought",
          "claim",
          "intuition",
          "weigh",
          "test",
          "draft",
          "convert",
          "berean",
          "contrast",
          "study",
        ],
        directMatch: ["brainstorm", "anchor thought", "anchor in scripture"],
        entry: {
          id: "a:brainstorm",
          kind: "action",
          badge: "",
          icon: "note",
          ctaLabel: "Anchor",
          section: "Study",
          title: brainstormSeed ? `Anchor “${brainstormSeedPreview}” in Scripture` : "Brainstorm & anchor",
          subtitle: "Weigh a thought against supporting & contrasting Scripture",
          action: Msg.OpenBrainstorm(brainstormSeed ? { initialText: brainstormSeed } : {}),
        },
      },
      {
        match: ["add note", "new note", "write note", "annotate", "comment", "study"],
        directMatch: ["add note", "new note", "write note", "annotate"],
        entry: {
          id: "a:new-note",
          kind: "action",
          badge: "",
          icon: "note",
          ctaLabel: "Write",
          section: "Study",
          title: `Add note on ${humanRefLabel(model.currentChapter)}`,
          subtitle: "Open the inline note composer on the current passage",
          action: Msg.QuickAddChapterNote(),
        },
      },
      {
        match: ["read", "mark read", "log", "check", "done", "complete", "study"],
        directMatch: ["mark read"],
        entry: {
          id: "a:mark-read",
          kind: "action",
          badge: "",
          icon: "check",
          ctaLabel: "Mark",
          section: "Study",
          shortcut: markReadKey || undefined,
          title: `Mark ${humanRefLabel(model.currentChapter)} read`,
          subtitle: "Log today's read date on the current chapter",
          action: Msg.MarkReadToday({ ref: model.currentChapter }),
        },
      },
      {
        match: ["triage", "propose", "proposed", "review", "verify", "ai", "study"],
        directMatch: ["triage", "proposed", "unverified ai"],
        entry: {
          id: "a:triage",
          kind: "action",
          badge: "",
          icon: "listChecks",
          ctaLabel: "Triage",
          tone: "ai",
          section: "Study",
          shortcut: triageKey || undefined,
          title: primaryProposalCount > 0 ? `Triage proposed AI (${primaryProposalCount})` : "Triage AI proposals",
          subtitle:
            primaryProposalCount > 0
              ? "Review, verify, or dismiss unverified AI suggestions"
              : "All AI proposals in your .leaf file are verified",
          action: Msg.OpenTriage(),
        },
      },
      ...(currentPair
        ? [
            {
              match: ["echo", "key verse", "pair", "compare", "study"],
              directMatch: ["echo", "key verse"],
              entry: {
                id: `a:pair:${currentPair.chapterKey}`,
                kind: "action" as const,
                badge: currentPair.targetRole,
                icon: "arrowsLeftRight" as const,
                ctaLabel: "Compare",
                section: "Study",
                title: `${currentPair.anchorLabel} ↔ ${currentPair.targetLabel}`,
                subtitle: `Compare ${humanRefLabel(currentPair.chapterKey)} key verse & ${currentPair.targetRole}`,
                action: Msg.OpenStarterCompare({
                  chapterRef: currentPair.chapterRef,
                  anchorRef: currentPair.anchorRef,
                  targetRef: currentPair.targetRef,
                  targetRole: currentPair.targetRole,
                  prefill: currentPair.prefill,
                }),
              },
            },
          ]
        : []),
      ...(currentChapNotes.length === 0 && model.dismissedChapterStarters.includes(model.currentChapter)
        ? [
            {
              match: ["echo", "key verse", "pair", "suggestions", "starters", "restore"],
              directMatch: ["restore starter", "starters"],
              entry: {
                id: `a:restore-starter:${model.currentChapter}`,
                kind: "action" as const,
                badge: "",
                icon: "arrowsLeftRight" as const,
                ctaLabel: "Show",
                section: "Study",
                title: `Show ${humanRefLabel(model.currentChapter)} key verse & echo`,
                subtitle: "Restore the dismissed chapter suggestions card",
                action: Msg.RestoreChapterStarter({ chapter: model.currentChapter }),
              },
            },
          ]
        : []),
      {
        match: ["graph", "xref", "xrefs", "network", "canvas", "mermaid", "map", "visual", "history", "timeline"],
        directMatch: ["graph", "graph view"],
        entry: {
          id: "a:graph-xrefs",
          kind: "action",
          badge: "",
          icon: "graph",
          ctaLabel: "Open",
          section: "Study",
          shortcut: graphKey || undefined,
          title: "Graph View",
          subtitle: "Cross-reference network & version history (/graph)",
          action: Msg.OpenGraphView({ tab: "xrefs" }),
        },
      },
      ...(rbUrl
        ? [
            {
              match: ["route", "route.bible", "rb", "open", "external", "browser"],
              directMatch: ["route.bible"],
              entry: {
                id: `a:open-rb:${model.currentChapter}`,
                kind: "action" as const,
                badge: "",
                icon: "routeBible" as const,
                ctaLabel: "route.bible",
                section: "Study",
                title: `Open ${humanRefLabel(model.currentChapter)} in route.bible`,
                subtitle: rbUrl.replace(/^https?:\/\//, ""),
                action: Msg.OpenExternalUrl({ url: rbUrl }),
              },
            },
          ]
        : []),

      // 2. Engrave & Share (ONE unified Engrave studio across Passage | Note | Chapter | Label)
      {
        match: [
          "engrave",
          "card",
          "image",
          "png",
          "svg",
          "share",
          "notes",
          "chapter",
          "passage",
          "verse",
          "sheet",
          "carousel",
          "zip",
          ...labelSpecificKeywords,
        ],
        directMatch: ["engrave", "carousel", ...labelSpecificKeywords],
        entry: wantsLabelTab
          ? {
              id: "a:engrave",
              kind: "action",
              badge: "",
              icon: "label",
              ctaLabel: "Engrave",
              section: "Engrave & Share",
              title: `Engrave ${SCRIPTURE_LABEL_TITLE}`,
              subtitle: "Canonical diet, coverage & provenance SVG or 2× PNG",
              action: Msg.OpenEngraver({ mode: "label" }),
            }
          : {
              id: "a:engrave",
              kind: "action",
              badge: "",
              icon: "export",
              ctaLabel: "Engrave",
              section: "Engrave & Share",
              title: "Engrave",
              subtitle: "Passage, note, chapter cards, or Scripture Label",
              action: Msg.OpenEngraver({ chapter: model.currentChapter }),
            },
      },
      {
        match: ["share", "link", "preview", "send", "readonly", "read-only", "url"],
        directMatch: ["share link", "readonly", "read-only"],
        entry: {
          id: "a:share-link",
          kind: "action",
          badge: "",
          icon: "arrowUpRight",
          ctaLabel: "Share",
          section: "Engrave & Share",
          title: "Share link",
          subtitle: "Read-only /s# link for full study or any query",
          action: Msg.OpenShareModal({ forceLink: true }),
        },
      },

      // 3. View
      {
        match: ["split", "dual", "duo", "side", "pane", "crease", "view"],
        directMatch: ["split", "duo", "dual pane"],
        entry: toggleSplitEntry,
      },
      ...(model.viewMode === "split"
        ? [
            {
              match: ["swap", "flip", "left", "right", "split", "side", "view"],
              directMatch: ["swap panes", "flip split"],
              entry: flipSplitEntry,
            },
            {
              match: ["sync", "unsync", "independent", "lock", "unlock", "split", "view"],
              directMatch: ["sync raw", "unsync raw"],
              entry: syncSplitEntry,
            },
          ]
        : []),
      {
        match: ["raw", "reader", "leaf", "source", "plain", "text", "view"],
        directMatch: ["raw", ".leaf"],
        entry: toggleRawEntry,
      },
      {
        match: ["kjv", "king james", "translation", "view"],
        directMatch: ["kjv", "king james"],
        entry:
          nextTr === "KJV"
            ? switchTrEntry
            : {
                id: "a:kjv",
                kind: "action",
                badge: "",
                icon: "arrowsLeftRight",
                ctaLabel: "Switch",
                section: "View",
                shortcut: trKey || undefined,
                title: "Switch translation to KJV",
                subtitle: `Currently reading ${model.translation}`,
                action: Msg.SetTranslation({ translation: "KJV" }),
              },
      },
      {
        match: ["bsb", "berean", "translation", "view"],
        directMatch: ["bsb", "berean"],
        entry:
          nextTr === "BSB"
            ? switchTrEntry
            : {
                id: "a:bsb",
                kind: "action",
                badge: "",
                icon: "arrowsLeftRight",
                ctaLabel: "Switch",
                section: "View",
                shortcut: trKey || undefined,
                title: "Switch translation to BSB",
                subtitle: `Currently reading ${model.translation}`,
                action: Msg.SetTranslation({ translation: "BSB" }),
              },
      },
      {
        match: ["dark", "light", "theme", "ink", "paper", "view"],
        directMatch: ["dark mode", "light mode", "theme", "ink theme", "paper theme"],
        entry: {
          id: "a:theme",
          kind: "action",
          badge: "",
          icon: model.theme === "paper" ? "moon" : "sun",
          ctaLabel: "Switch",
          section: "View",
          shortcut: themeKey || undefined,
          title: `Switch to ${model.theme === "paper" ? "Ink (dark)" : "Paper (light)"} theme`,
          action: Msg.ToggleTheme(),
        },
      },
      {
        match: ["vbv", "verse by verse", "paragraph", "prose", "layout", "view"],
        directMatch: ["vbv", "verse by verse", "paragraphs"],
        entry: {
          id: "a:layout",
          kind: "action",
          badge: "",
          icon: model.layout === "paragraph" ? "layout" : "prose",
          ctaLabel: "Switch",
          section: "View",
          shortcut: layoutKey || undefined,
          title: `Switch layout to ${model.layout === "paragraph" ? "Verse-by-Verse (VBV)" : "Paragraphs"}`,
          action: Msg.SetLayout({ layout: model.layout === "paragraph" ? "vbv" : "paragraph" }),
        },
      },
      {
        match: ["display", "settings", "appearance", "preferences", "aa", "options", "view"],
        directMatch: ["display", "settings", "preferences", "appearance"],
        entry: {
          id: "a:display",
          kind: "action",
          badge: "",
          icon: "sliders",
          ctaLabel: "Open",
          section: "View",
          shortcut: displayKey || undefined,
          title: "Display settings",
          subtitle: "Translation, layout, margins, typeface & theme",
          action: Msg.TogglePanel({ panel: "display" }),
        },
      },
      {
        match: ["chapter", "chapters", "book", "books", "picker", "choose", "passage", "view"],
        directMatch: ["chapter picker", "choose passage"],
        entry: {
          id: "a:chapters",
          kind: "action",
          badge: "",
          icon: "book",
          ctaLabel: "Open",
          section: "View",
          shortcut: chaptersKey || undefined,
          title: "Choose passage",
          subtitle: "Browse all 66 books & chapters",
          action: Msg.TogglePanel({ panel: "chapter" }),
        },
      },
      {
        match: ["shortcut", "shortcuts", "hotkey", "hotkeys", "keybind", "keybinding", "keys", "keyboard", "?"],
        directMatch: ["shortcut", "shortcuts", "hotkey", "hotkeys", "keybind", "keybinding"],
        entry: {
          id: "a:shortcuts",
          kind: "action",
          badge: "",
          icon: "keyboard",
          ctaLabel: "Customize",
          section: "View",
          shortcut: shortcutsKey || undefined,
          title: "Keyboard shortcuts",
          subtitle: "View & customize all built-in shortcuts",
          action: Msg.TogglePanel({ panel: "shortcuts" }),
        },
      },

      // 4. Spaces & Sync
      {
        match: ["new", "space", "create", "leaf", "layer", "notebook", "study", "file"],
        directMatch: ["new space", "spaces"],
        entry: {
          id: "a:new-space",
          kind: "action",
          badge: "",
          icon: "plus",
          ctaLabel: "New",
          section: "Spaces & Sync",
          title: "New .leaf space",
          subtitle: "Create a separate editable .leaf space you can toggle on or off anytime",
          action: Msg.OpenNewSpace(),
        },
      },
      {
        match: [
          "library",
          "commentary",
          "commentaries",
          "calvin",
          "geneva",
          "tyndale",
          "creed",
          "creeds",
          "westminster",
          "heidelberg",
          "catena",
          "aquinas",
          "patristic",
          "fathers",
          "unfoldingword",
          "keil",
          "luther",
          "quoting",
          "pack",
          "import",
        ],
        directMatch: [
          "library",
          "commentary",
          "commentaries",
          "calvin",
          "geneva",
          "tyndale",
          "westminster",
          "heidelberg",
          "catena",
          "aquinas",
          "patristic",
          "unfoldingword",
          "luther",
        ],
        entry: {
          id: "a:open-library",
          kind: "action",
          badge: "",
          icon: "book",
          ctaLabel: "Library",
          section: "Spaces & Sync",
          title: "Import from Open .leaf Library",
          subtitle: "Geneva 1599, Tyndale, Calvin, Catena Aurea, Creeds, Church Fathers & typed xrefs",
          action: Msg.OpenLibraryImport(),
        },
      },
      {
        match: ["import", "open", "load", "file", "route.bible", "selah", "vault", "jsonl", "bible-rs", "simplymybible", "youversion", "logos", "olive", "readwise", "html", "obsidian", "csv", "tsk", "markdown", "layer"],
        directMatch: ["import", "bible-rs", "logos", "readwise"],
        entry: {
          id: "a:import",
          kind: "action",
          badge: "",
          icon: "upload",
          ctaLabel: "Import",
          section: "Spaces & Sync",
          title: "Import study file",
          subtitle: "route.bible, bible-rs, .leaf, Obsidian/MD, HTML, Olive Tree/Readwise CSV, Logos, YouVersion, TSK, JSON",
          action: Msg.ImportLeaf(),
        },
      },
      {
        match: ["paste", "clipboard", "import", "youversion", "biblegateway", "esv", "accordance", "logos", "text"],
        directMatch: ["paste import", "clipboard"],
        entry: {
          id: "a:paste-import",
          kind: "action",
          badge: "",
          icon: "upload",
          ctaLabel: "Paste",
          section: "Spaces & Sync",
          title: "Paste text to import",
          subtitle: "Paste notes or highlights from YouVersion, Bible Gateway, ESV.org, Accordance, or Logos",
          action: Msg.OpenPasteImport(),
        },
      },
      ...(model.yvOAuthEnabled ||
      (typeof window !== "undefined" &&
        (window.location.hostname.toLowerCase() === "localhost" ||
          window.location.hostname === "127.0.0.1" ||
          window.location.hostname === "[::1]"))
        ? [
            {
              match: ["youversion", "oauth", "import", "bible.com", "highlights", "notes", "connect"],
              directMatch: ["youversion", "bible.com"],
              entry: {
                id: "a:import-youversion",
                kind: "action" as const,
                badge: "",
                icon: "upload" as const,
                ctaLabel: "Connect",
                section: "Spaces & Sync",
                title: "Import from YouVersion",
                subtitle: "One-time OAuth import of your YouVersion notes and chapter highlights",
                action: Msg.ImportYouVersion(),
              },
            },
          ]
        : []),
      {
        match: [
          "export",
          "export leaf",
          "download",
          "download leaf",
          "save leaf",
          "backup",
          "html",
          "print",
          "pdf",
          "markdown",
          "md",
          "obsidian",
          "csv",
          "excel",
          "anki",
          "json",
          "git",
          "bundle",
          "leaf",
        ],
        directMatch: ["export", "export leaf", "download", "backup"],
        entry: {
          id: "a:export-menu",
          kind: "action",
          badge: "",
          icon: "download",
          ctaLabel: "Choose",
          section: "Spaces & Sync",
          title: "Export study…",
          subtitle: ".leaf, HTML, Markdown, Obsidian, CSV, JSON, or Git bundle",
          action: Msg.OpenExportMenu(),
        },
      },
      ...(model.layers.length > 0
        ? [
            {
              match: ["merge", "combine", "leaf", "files", "layers", "dedupe", "tag", "youversion"],
              directMatch: ["merge"],
              entry: {
                id: "a:merge-leaf-files",
                kind: "action" as const,
                badge: "",
                icon: "gitMerge" as const,
                ctaLabel: "Merge",
                section: "Spaces & Sync",
                title: "Merge .leaf files",
                subtitle: "Combine any .leaf file into another with custom tags, dedupe, and order",
                action: Msg.OpenMergeLeafPanel({}),
              },
            },
          ]
        : []),
      {
        match: ["format", "pretty", "clean", "tidy", "canonical", "leaf"],
        directMatch: ["format"],
        entry: {
          id: "a:format",
          kind: "action",
          badge: "",
          icon: "format",
          ctaLabel: "Format",
          section: "Spaces & Sync",
          title: "Format study script",
          subtitle: "Normalize .leaf indentation, anchors & order",
          action: Msg.FormatSource(),
        },
      },
      {
        match: ["route", "account", "live", "sync", "sign", "login", "devices", "phone"],
        directMatch: ["sync", "sign in", "login", "account"],
        entry: model.accountUserId
          ? {
              id: "a:account-sync",
              kind: "action",
              badge: "",
              icon: "refresh",
              ctaLabel: "Sync",
              section: "Spaces & Sync",
              title: `${accountProviderLabel()} (${model.accountUserName || "Personal"})`,
              subtitle: isRouteBibleHosted()
                ? "Your personal .leaf file is always live across route.bible and Interleaf"
                : "Your personal .leaf file stays live across synced devices",
              action: Msg.OpenSyncPanel(),
            }
          : {
              id: "a:account-signin",
              kind: "action",
              badge: "",
              icon: "refresh",
              ctaLabel: "Sign in",
              section: "Spaces & Sync",
              title: isRouteBibleHosted() ? "Sign in with route.bible" : "Sign in to sync",
              subtitle: isRouteBibleHosted()
                ? "Sync highlights, notes, and reading schedule live automatically"
                : "Sync your personal .leaf study live across devices",
              action: Msg.AccountStartSignIn(),
            },
      },
      {
        match: ["obsidian", "folder", "vault", "sync", "local", "disk"],
        directMatch: ["obsidian", "vault"],
        entry: model.obsFolderName
          ? {
              id: "a:obsidian-sync",
              kind: "action",
              badge: "",
              icon: "refresh",
              ctaLabel: "Sync",
              section: "Spaces & Sync",
              title: `Sync Obsidian folder (${model.obsFolderName})`,
              subtitle: "Merge study.leaf + write Index.md and Books/*.md locally",
              action: Msg.ObsidianSyncNow(),
            }
          : {
              id: "a:obsidian-link",
              kind: "action",
              badge: "",
              icon: "download",
              ctaLabel: "Link",
              section: "Spaces & Sync",
              title: "Sync with Obsidian / local folder",
              subtitle: "Zero accounts — sync study.leaf and clean Books/*.md directly to a folder",
              action: supportsLocalFolderSync() ? Msg.ObsidianLinkFolder() : Msg.OpenSyncPanel(),
            },
      },
      {
        match: ["github", "backup", "git", "repo", "history"],
        directMatch: ["github"],
        entry:
          model.coldBackupConnected && model.coldBackupOwner && model.coldBackupRepo
            ? {
                id: "a:github-backup",
                kind: "action",
                badge: "",
                icon: "gitBranch",
                ctaLabel: "History",
                section: "Spaces & Sync",
                title: `GitHub backup (${model.coldBackupOwner}/${model.coldBackupRepo})`,
                subtitle: "Automatic incremental backup — open history log",
                action: Msg.OpenSyncPanel(),
              }
            : {
                id: "a:github-connect",
                kind: "action",
                badge: "",
                icon: "gitBranch",
                ctaLabel: "Backup",
                section: "Spaces & Sync",
                title: "GitHub backup",
                subtitle: "Connect a private GitHub repository for automatic incremental backup",
                action: Msg.OpenSyncPanel(),
              },
      },
      {
        match: ["controls", "files", "import", "sync", "history", "script"],
        directMatch: ["study controls"],
        entry: openScriptEntry,
      },
      {
        match: ["json", "ir", "ast", "inspect"],
        directMatch: ["view json", "inspect json"],
        entry: {
          id: "a:inspect-json",
          kind: "action",
          badge: "",
          icon: "code",
          ctaLabel: "Open",
          section: "Spaces & Sync",
          title: "View JSON",
          subtitle: "Inspect parsed study document as structured JSON",
          action: Msg.SetScriptTab({ tab: "ir" }),
        },
      },
      {
        match: ["skill", "agent", "mcp", "spec"],
        directMatch: ["agent skill", "skill.md"],
        entry: {
          id: "a:agent-skill",
          kind: "action",
          badge: "",
          icon: "fileText",
          ctaLabel: "Open",
          section: "Spaces & Sync",
          title: "Agent Skill",
          subtitle: "Install SKILL.md for local coding agents",
          action: Msg.SetScriptTab({ tab: "spec" }),
        },
      },
      {
        match: ["blank", "new", "reset", "empty", "fresh", "study"],
        directMatch: ["blank study", "new blank"],
        entry: {
          id: "a:blank",
          kind: "action",
          badge: "",
          icon: "plus",
          ctaLabel: "Create",
          section: "Spaces & Sync",
          title: "New blank study",
          subtitle: "Start a fresh empty .leaf file",
          action: Msg.StartBlankStudy(),
        },
      },
      {
        match: ["docs", "documentation", "manual", "reference", "syntax", "guide", "help"],
        directMatch: ["docs", "documentation"],
        entry: {
          id: "a:docs",
          kind: "action",
          badge: "",
          icon: "book",
          ctaLabel: "Open",
          section: "Spaces & Sync",
          title: "Documentation",
          subtitle: "Language spec, query guide, CLI & API reference (/docs)",
          action: Msg.OpenRoute({ url: "/docs" }),
        },
      },
      {
        match: ["landing", "overview", "home", "about", "intro"],
        directMatch: ["landing"],
        entry: {
          id: "a:landing",
          kind: "action",
          badge: "",
          icon: "arrowUpRight",
          ctaLabel: "Open",
          section: "Spaces & Sync",
          title: "Interleaf landing page",
          subtitle: "Interactive overview & live .leaf workbench (/landing)",
          action: Msg.OpenRoute({ url: "/landing" }),
        },
      },
    ];
  };

  // Explicit `>` Command Palette mode: 4 crisp sections, zero Scripture/Note noise
  if (isCommandMode) {
    const catalog = buildCommandCatalog();
    const cmdTokens = cmdQuery.split(/\s+/).filter(Boolean);
    const tokenMatches = (
      cmd: {
        readonly match: readonly string[];
        readonly directMatch: readonly string[];
        readonly entry: OmniEntry;
      },
      tok: string,
    ): boolean =>
      cmd.entry.title.toLowerCase().includes(tok) ||
      (cmd.entry.subtitle?.toLowerCase().includes(tok) ?? false) ||
      (cmd.entry.section?.toLowerCase().includes(tok) ?? false) ||
      cmd.match.some((k) => k.includes(tok)) ||
      cmd.directMatch.some((k) => k.includes(tok));

    for (const cmd of catalog) {
      if (!cmdQuery) {
        entries.push(cmd.entry);
      } else if (
        (brainstormSeed && cmd.entry.id === "a:brainstorm") ||
        tokenMatches(cmd, cmdQuery) ||
        (cmdTokens.length <= 1
          ? cmd.match.some((k) => cmdQuery.includes(k))
          : cmdTokens.every((tok) => tokenMatches(cmd, tok)))
      ) {
        entries.push(cmd.entry);
      }
    }
    return {
      entries,
      queryGuide: null,
      isGrouped: false,
      isCommandMode: true,
      resultCount: entries.length,
      isEmpty: false,
    };
  }

  const isAtRef = raw.startsWith("@");
  const refInput = isAtRef ? raw.slice(1).trim() : raw;
  const parsedRef = refInput ? parseRef(refInput) : null;
  if (isAtRef && !refInput) {
    for (const ch of ["ROM.8", "PSA.51", "ISA.53", "GEN.3", "JHN.1", "GAL.4"]) {
      entries.push({
        id: `atch:${ch}`,
        kind: "jump",
        badge: "",
        icon: "book",
        ctaLabel: "Go",
        title: humanRefLabel(ch),
        subtitle: VERSE_BY_REF.get(`${ch}.1`)?.text[model.translation],
        action: Msg.SelectChapter({ chapter: ch }),
      });
    }
    return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
  }

  // Direct `brainstorm <thought>` prefix command (unambiguous non-biblical verb; bare `anchor` stays Scripture search)
  const directBrainstormMatch = /^brainstorm\s+(.+)$/i.exec(raw);
  if (directBrainstormMatch) {
    const seed = directBrainstormMatch[1].trim();
    const preview = seed.length > 56 ? `${seed.slice(0, 55).trimEnd()}…` : seed;
    entries.push({
      id: "a:brainstorm-direct",
      kind: "action",
      badge: "",
      icon: "note",
      ctaLabel: "Anchor",
      section: "Study",
      title: `Anchor “${preview}” in Scripture`,
      subtitle: "Weigh a thought against supporting & contrasting Scripture",
      action: Msg.OpenBrainstorm({ initialText: seed }),
    });
    return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 1, isEmpty: false };
  }

  // Direct `engrave <ref|ql>` / `label <ql>` / `scripture label <ql>` / `nutrition [label|facts] <ql>` prefix command
  const isBareLabelPhrase =
    /^(?:nutrition(?:\s+(?:label|facts))?|(?:scripture|leaf)\s+label|label|engrave)$/i.test(raw);
  const engraveCmdMatch = !isBareLabelPhrase ? /^engrave\s+@?(.+)$/i.exec(raw) : null;
  if (engraveCmdMatch) {
    const arg = engraveCmdMatch[1].trim();
    const argRef = parseRef(arg);
    if (argRef && argRef.chapter !== null) {
      const chapKey = `${argRef.book}.${argRef.chapter}`;
      const isVerseRange = argRef.verseStart !== null;
      entries.push({
        id: `engrave:cmd:${argRef.canonical}`,
        kind: "action",
        badge: "",
        icon: "export",
        ctaLabel: "Engrave",
        section: "Engrave",
        title: `Engrave ${humanRefLabel(argRef.canonical)}`,
        subtitle: isVerseRange
          ? "Open Engrave studio on this Scripture passage"
          : "Open Engrave studio on this chapter",
        action: isVerseRange
          ? Msg.OpenEngraver({ mode: "passage", chapter: chapKey, passageRef: argRef.canonical })
          : Msg.OpenEngraver({ chapter: chapKey }),
      });
      return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
    }
    entries.push({
      id: `label:cmd:${arg}`,
      kind: "action",
      badge: "",
      icon: "label",
      ctaLabel: "Engrave",
      section: "Engrave",
      title: `${SCRIPTURE_LABEL_TITLE} for ${arg}`,
      subtitle: `Canonical diet, coverage & provenance for ${arg}`,
      action: Msg.OpenEngraver({ mode: "label", query: arg }),
    });
    return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
  }

  const labelCmdMatch = !isBareLabelPhrase
    ? /^(?:(?:scripture|nutrition|leaf)\s+label|nutrition\s+facts|nutrition|label)\s+(.+)$/i.exec(raw)
    : null;
  if (labelCmdMatch) {
    const scopeQ = labelCmdMatch[1].trim();
    entries.push({
      id: `label:cmd:${scopeQ}`,
      kind: "action",
      badge: "",
      icon: "label",
      ctaLabel: "Engrave",
      section: "Engrave",
      title: `${SCRIPTURE_LABEL_TITLE} for ${scopeQ}`,
      subtitle: `Canonical diet, coverage & provenance for ${scopeQ}`,
      action: Msg.OpenEngraver({ mode: "label", query: scopeQ }),
    });
    return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
  }

  // Direct `route <ref>` / `rb <ref>` / `route.bible <ref>` prefix command -> open any passage/chapter/book in route.bible on Enter
  const routeCmdMatch = /^(?:route(?:\.bible)?|rb)\s+@?(.+)$/i.exec(raw);
  const routeCmdRef = routeCmdMatch ? parseRef(routeCmdMatch[1].trim()) : null;
  if (routeCmdRef) {
    const rbUrl = routeBibleUrl(routeCmdRef.canonical);
    if (rbUrl) {
      const label = humanRefLabel(routeCmdRef.canonical);
      entries.push({
        id: `rb:cmd:${routeCmdRef.canonical}`,
        kind: "action",
        badge: "",
        icon: "routeBible",
        ctaLabel: "Open",
        section: "Passages",
        title: `Open ${label} in route.bible`,
        subtitle: rbUrl.replace(/^https?:\/\//, ""),
        action: Msg.OpenExternalUrl({ url: rbUrl }),
      });
      entries.push({
        id: `rb:jump:${routeCmdRef.canonical}`,
        kind: "jump",
        badge: "",
        icon: "book",
        ctaLabel: "Go",
        section: "Passages",
        compact: true,
        title: label,
        subtitle: `Open ${label} in Interleaf reader`,
        action: Msg.JumpToRef({ ref: routeCmdRef.canonical }),
      });
      return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
    }
  }

  // Instant Key Verse <-> OT/NT Echo pair lookup (`echo Gen 1`, or bare `echo` / `key verse` on current chapter)
  const isBareEchoCmd = /^(?:echo|key\s+verse)$/i.test(raw);
  if (isBareEchoCmd) {
    const currentPair = getChapterComparePair(model.currentChapter);
    if (currentPair) {
      entries.push({
        id: `a:pair:${currentPair.chapterKey}`,
        kind: "action",
        badge: currentPair.targetRole,
        icon: "arrowsLeftRight",
        ctaLabel: "Compare",
        section: "Passages",
        title: `${currentPair.anchorLabel} ↔ ${currentPair.targetLabel}`,
        subtitle: `Compare ${humanRefLabel(currentPair.chapterKey)} key verse & ${currentPair.targetRole}`,
        action: Msg.OpenStarterCompare({
          chapterRef: currentPair.chapterRef,
          anchorRef: currentPair.anchorRef,
          targetRef: currentPair.targetRef,
          targetRole: currentPair.targetRole,
          prefill: currentPair.prefill,
        }),
      });
    }
    const currentChapNotes = (ws.chapterNotesByChapter.get(model.currentChapter) ?? []).filter(
      (n) => !isUnverifiedAi(n.blame),
    );
    if (currentChapNotes.length === 0 && model.dismissedChapterStarters.includes(model.currentChapter)) {
      entries.push({
        id: `a:restore-starter:${model.currentChapter}`,
        kind: "action",
        badge: "",
        icon: "arrowsLeftRight",
        ctaLabel: "Show",
        section: "Passages",
        title: `Show ${humanRefLabel(model.currentChapter)} key verse & echo`,
        subtitle: "Restore the dismissed chapter suggestions card",
        action: Msg.RestoreChapterStarter({ chapter: model.currentChapter }),
      });
    }
    if (entries.length > 0) {
      return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
    }
  }
  const pairCmdMatch = /^(?:echo|pair|compare|key(?:\s+verse)?)\s+@?(.+)$/i.exec(raw);
  const pairCmdRef = pairCmdMatch ? parseRef(pairCmdMatch[1].trim()) : null;
  if (pairCmdRef) {
    const targetChapKey = `${pairCmdRef.book}.${pairCmdRef.chapter ?? 1}`;
    const pair = getChapterComparePair(targetChapKey);
    if (pair) {
      entries.push({
        id: `pair:cmd:${pair.chapterKey}`,
        kind: "action",
        badge: pair.targetRole,
        icon: "arrowsLeftRight",
        ctaLabel: "Compare",
        section: "Passages",
        title: `${pair.anchorLabel} ↔ ${pair.targetLabel}`,
        subtitle: `Key verse & ${pair.targetRole} for ${humanRefLabel(pair.chapterKey)}`,
        action: Msg.OpenStarterCompare({
          chapterRef: pair.chapterRef,
          anchorRef: pair.anchorRef,
          targetRef: pair.targetRef,
          targetRole: pair.targetRole,
          prefill: pair.prefill,
        }),
      });
      const firstVerse =
        pairCmdRef.verseStart !== null ? `${targetChapKey}.${pairCmdRef.verseStart}` : `${targetChapKey}.1`;
      entries.push({
        id: `pair:jump:${pairCmdRef.canonical}`,
        kind: "jump",
        badge: "",
        icon: "book",
        ctaLabel: "Go",
        section: "Passages",
        compact: true,
        title: humanRefLabel(pairCmdRef.canonical),
        subtitle:
          VERSE_BY_REF.get(firstVerse)?.text[model.translation] ??
          `Open ${humanRefLabel(pairCmdRef.canonical)} in reader`,
        action: Msg.JumpToRef({ ref: pairCmdRef.canonical }),
      });
      return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
    }
  }

  if (parsedRef) {
    if (parsedRef.chapter !== null) {
      const chapKey = `${parsedRef.book}.${parsedRef.chapter}`;
      const isLoaded = LOADED_CHAPTER_SET.has(chapKey);
      const firstVerse =
        parsedRef.verseStart !== null ? `${chapKey}.${parsedRef.verseStart}` : `${chapKey}.1`;
      const preview = VERSE_BY_REF.get(firstVerse)?.text[model.translation];
      entries.push({
        id: `bcv:${parsedRef.canonical}`,
        kind: "jump",
        badge: isLoaded ? "" : "BCV Ref",
        icon: "book",
        ctaLabel: "Go",
        section: "Passages",
        title: humanRefLabel(parsedRef.canonical),
        subtitle: preview
          ? preview
          : isLoaded
            ? `Open ${humanRefLabel(parsedRef.canonical)} in reader`
            : `Valid canonical ref (${parsedRef.canonical})`,
        action: Msg.JumpToRef({ ref: parsedRef.canonical }),
      });
      const touchingXrefs = collectXrefsTouchingRef(doc, parsedRef.canonical, 8);
      const userPairKeys = new Set<string>();
      for (const { xref: x, isIncoming, anchorRef, otherRef } of touchingXrefs) {
        userPairKeys.add(`${x.from}|${x.to}`);
        userPairKeys.add(`${x.to}|${x.from}`);
        const otherParsed = parseRef(otherRef);
        const otherFirstVerse =
          otherParsed && otherParsed.chapter !== null
            ? `${otherParsed.book}.${otherParsed.chapter}.${otherParsed.verseStart ?? 1}`
            : null;
        const otherVerseText = otherFirstVerse ? VERSE_BY_REF.get(otherFirstVerse)?.text[model.translation] : undefined;
        const relLabel = x.rel && x.rel !== "see" ? x.rel : "";
        const targetRole =
          isIncoming && !x.bidirectional
            ? relLabel
              ? `Incoming (${relLabel})`
              : "Incoming"
            : relLabel || "Cross-ref";
        const title = x.bidirectional
          ? `${humanRefLabel(anchorRef)} ↔ ${humanRefLabel(otherRef)}`
          : `${humanRefLabel(x.from)} → ${humanRefLabel(x.to)}`;
        const subtitle =
          otherVerseText ||
          (isIncoming && !x.bidirectional
            ? relLabel
              ? `Incoming (${relLabel})`
              : `Incoming from ${humanRefLabel(otherRef)}`
            : relLabel || `Compare with ${humanRefLabel(otherRef)}`);
        entries.push({
          id: `xref:${x.id}`,
          kind: "result",
          badge: isIncoming && !x.bidirectional ? "Incoming" : relLabel,
          icon: x.bidirectional ? "arrowsLeftRight" : isIncoming ? "arrowLeft" : "arrow",
          ctaLabel: "Compare",
          section: "Cross-references",
          compact: true,
          title,
          subtitle,
          blame: x.blame,
          sourceLine: x.line,
          sourceFile: x.sourceFile,
          previewRef: otherRef,
          action: Msg.OpenStarterCompare({
            chapterRef: parsedRef.canonical,
            anchorRef: parsedRef.canonical,
            targetRef: otherRef,
            targetRole,
            prefill: "",
          }),
        });
      }
      const chapPair = getChapterComparePair(chapKey);
      if (chapPair && !userPairKeys.has(`${chapPair.anchorRef}|${chapPair.targetRef}`)) {
        entries.push({
          id: `pair:ref:${chapKey}`,
          kind: "action",
          badge: chapPair.targetRole,
          icon: "arrowsLeftRight",
          ctaLabel: "Compare",
          section: "Passages",
          compact: true,
          title: `${chapPair.anchorLabel} ↔ ${chapPair.targetLabel}`,
          subtitle: `Key verse & ${chapPair.targetRole} for ${humanRefLabel(chapKey)}`,
          action: Msg.OpenStarterCompare({
            chapterRef: chapPair.chapterRef,
            anchorRef: chapPair.anchorRef,
            targetRef: chapPair.targetRef,
            targetRole: chapPair.targetRole,
            prefill: chapPair.prefill,
          }),
        });
      }
      const directRbUrl = routeBibleUrl(parsedRef.canonical);
      if (directRbUrl) {
        entries.push({
          id: `rb:ref:${parsedRef.canonical}`,
          kind: "action",
          badge: "",
          icon: "routeBible",
          ctaLabel: "route.bible",
          section: "Passages",
          compact: true,
          title: `Open ${humanRefLabel(parsedRef.canonical)} in route.bible`,
          subtitle: directRbUrl.replace(/^https?:\/\//, ""),
          action: Msg.OpenExternalUrl({ url: directRbUrl }),
        });
      }
    } else {
      const bookRbUrl = routeBibleUrl(parsedRef.canonical);
      if (bookRbUrl) {
        entries.push({
          id: `rb:book:${parsedRef.canonical}`,
          kind: "action",
          badge: "",
          icon: "routeBible",
          ctaLabel: "route.bible",
          section: "Passages",
          compact: true,
          title: `Open ${humanRefLabel(parsedRef.canonical)} in route.bible`,
          subtitle: bookRbUrl.replace(/^https?:\/\//, ""),
          action: Msg.OpenExternalUrl({ url: bookRbUrl }),
        });
      }
      const matchingChaps = LOADED_CHAPTERS.filter((c) => c.startsWith(`${parsedRef.book}.`)).slice(0, 8);
      for (const ch of matchingChaps) {
        entries.push({
          id: `bookch:${ch}`,
          kind: "jump",
          badge: "",
          icon: "book",
          ctaLabel: "Go",
          section: "Passages",
          title: humanRefLabel(ch),
          subtitle: VERSE_BY_REF.get(`${ch}.1`)?.text[model.translation],
          action: Msg.SelectChapter({ chapter: ch }),
        });
      }
    }
  } else {
    for (const ch of LOADED_CHAPTERS) {
      const book = BOOK_BY_CODE.get(ch.split(".")[0]);
      const label = humanRefLabel(ch);
      if (
        label.toLowerCase().includes(lower) ||
        ch.toLowerCase().startsWith(lower) ||
        book?.aliases.some((a) => a.startsWith(lower))
      ) {
        entries.push({
          id: `fch:${ch}`,
          kind: "jump",
          badge: "",
          icon: "book",
          ctaLabel: "Go",
          section: "Passages",
          title: label,
          subtitle: VERSE_BY_REF.get(`${ch}.1`)?.text[model.translation],
          action: Msg.SelectChapter({ chapter: ch }),
        });
        if (entries.length >= 6) break;
      }
    }
  }

  const isStructuredTarget = /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains|drafts)\b/i.test(raw);
  const liftedTargetless = !isStructuredTarget && tools ? tools.liftTargetlessQuery(raw) : null;
  const isStructured =
    isStructuredTarget ||
    Boolean(liftedTargetless) ||
    Boolean(!isStructuredTarget && tools && tools.looksLikeTargetlessQuery(raw));
  const isTag = raw.startsWith("#");
  const isStrongs = /^[GH]\d+$/i.test(raw);

  // Collect unambiguous command matches (never pushed above Scripture/Notes; zero common biblical-word collisions).
  // Multi-word aliases (e.g. "light mode", "new space", "sign in") only match once the user types into the phrase,
  // so searching single biblical words like "light", "dark", "new", or "sign" never triggers app commands.
  const collectDirectCommands = (): OmniEntry[] => {
    if (isStructured || isTag || isAtRef || isStrongs || parsedRef || lower.length < 3) return [];
    const matched: OmniEntry[] = [];
    for (const cmd of buildCommandCatalog()) {
      const hits = cmd.directMatch.some((k) =>
        k.includes(" ")
          ? lower.includes(" ") && (k.startsWith(lower) || lower === k)
          : k.startsWith(lower) || lower === k,
      );
      if (hits) {
        matched.push({ ...cmd.entry, section: "Commands" });
        if (matched.length >= 4) break;
      }
    }
    return matched;
  };

  // Instant Strong's autosuggest results by English gloss, transliteration, lemma, or code
  // so users never have to memorize Strong's numbers (e.g. typing "spirit", "agape", "love in romans").
  const seenStrongsQueries = new Set<string>();
  if (!isStructured && !isTag && !parsedRef && raw.length >= 2) {
    const inScopeM = /^(.+?)\s+in\s+(.+)$/i.exec(raw);
    const term = (inScopeM ? inScopeM[1] : raw).trim();
    const scopeRaw = inScopeM ? inScopeM[2].trim() : null;
    let scopeClause: string | null = null;
    let scopeLabel = "";
    if (scopeRaw) {
      const up = scopeRaw.toUpperCase();
      if (up === "OT" || up === "NT") {
        scopeClause = `ref in ${up}`;
        scopeLabel = up;
      } else {
        const sp = parseRef(scopeRaw);
        if (sp) {
          scopeClause = `ref in ${sp.canonical}`;
          scopeLabel = sp.canonical;
        }
      }
    }
    const strongsHits = tools ? tools.searchStrongsLexicon(term, demoStudyProvider, 4) : [];
    for (const s of strongsHits) {
      const qStr = scopeClause
        ? `verses where ${scopeClause} and strongs = ${s.code}`
        : `verses where strongs = ${s.code}`;
      seenStrongsQueries.add(qStr);
      const hitCount = tools
        ? tools.countStrongsVerses(s.code, scopeLabel || null, demoStudyProvider)
        : 0;
      const cleanedGloss = cleanStrongsGloss(s.gloss, s.translit);
      const primaryGloss = cleanedGloss.split(",")[0]?.trim() || s.translit;
      const countLabel = `${hitCount} ${hitCount === 1 ? "verse" : "verses"}`;
      const defPreview = s.definition
        ? s.definition.length > 96
          ? `${s.definition.slice(0, 95).trimEnd()}…`
          : s.definition
        : cleanedGloss !== primaryGloss
          ? cleanedGloss
          : undefined;
      entries.push({
        id: `strongs:${s.code}:${scopeLabel}`,
        kind: "query",
        badge: "",
        ctaLabel: "Search",
        section: "Strong's",
        compact: true,
        meta: countLabel,
        title: `${primaryGloss}${scopeLabel ? ` in ${scopeLabel}` : ""}`,
        titleMeta: `${s.translit} (${s.code})`,
        titleLemma: s.lemma,
        subtitle: defPreview,
        action: Msg.OmniSetQuery({ query: qStr }),
      });
    }
  }

  // Smart natural-language shorthand -> canonical declarative query lift!
  const meActor = activeHumanActor(model);
  const lifted = tools ? tools.liftShorthandToQuery(raw, demoStudyProvider, meActor) : null;
  if (lifted && !parsedRef && !seenStrongsQueries.has(lifted.query)) {
    entries.push({
      id: `lift:${lifted.query}`,
      kind: "query",
      badge: "",
      icon: "play",
      ctaLabel: "Run",
      section: "Queries",
      title: lifted.label,
      subtitle: lifted.query,
      action: Msg.OmniSetQuery({ query: lifted.query }),
    });
  }

  // Instant `#tag` suggestions when typing `#` or a partial tag (e.g. `#`, `#pn`, `#ch`)
  let hasExactTag = false;
  if (isTag) {
    const bare = lower.slice(1);
    const exact = allTags.find((t) => t.tag.toLowerCase() === lower);
    hasExactTag = Boolean(exact);
    if (!hasExactTag) {
      const seenTags = new Set<string>();
      for (const t of allTags) {
        if (bare && !t.tag.toLowerCase().includes(bare)) continue;
        seenTags.add(t.tag.toLowerCase());
        entries.push({
          id: `tag:${t.tag}`,
          kind: "query",
          badge: "",
          icon: "tag",
          ctaLabel: "Filter",
          section: "Tags",
          compact: true,
          meta: `${t.count} ${t.count === 1 ? "artifact" : "artifacts"}`,
          title: t.tag,
          action: Msg.OmniSetQuery({ query: `artifacts where tag = ${t.tag}` }),
        });
      }
      for (const topic of demoStudyProvider.canonicalTopics ?? []) {
        if (entries.length >= 8) break;
        const low = topic.toLowerCase();
        if (seenTags.has(low)) continue;
        if (bare && !low.includes(bare)) continue;
        seenTags.add(low);
        entries.push({
          id: `topic:${topic}`,
          kind: "query",
          badge: "",
          icon: "tag",
          ctaLabel: "Filter",
          section: "Topics",
          compact: true,
          meta: "topic",
          title: topic,
          action: Msg.OmniSetQuery({ query: `artifacts where tag = ${topic}` }),
        });
      }
    }
  }

  const isPlainTextSearch = !isStructured && !isTag && !isStrongs && !parsedRef && !isAtRef && raw.length > 0;
  if (isPlainTextSearch && tools) {
    // 1. Personal .leaf margin notes matching the query (parity with native iOS Omnibox)
    const noteNeedle = raw.replace(/^["']|["']$/g, "").trim().toLowerCase();
    let noteHits = 0;
    if (noteNeedle.length >= 2) {
      const noteTokens = noteNeedle.split(/\s+/).filter((w) => w.length >= 3);
      for (const art of doc.artifacts) {
        if (art.kind !== "note") continue;
        const bodyLow = art.text.toLowerCase();
        const exactSub = bodyLow.includes(noteNeedle);
        const tokenMatch =
          !exactSub && noteTokens.length >= 2 && noteTokens.every((tok) => bodyLow.includes(tok));
        if (!exactSub && !tokenMatch) continue;
        entries.push({
          id: `note:${art.id}`,
          kind: "result",
          section: "Notes",
          badge: "",
          icon: "note",
          title: humanRefLabel(art.ref),
          subtitle: art.text,
          blame: art.blame,
          sourceLine: art.line,
          sourceFile: art.sourceFile,
          action: Msg.JumpToRef({ ref: art.ref }),
        });
        if (++noteHits >= 6) break;
      }

      // 1b. Indexed ::: drafts (matching body prose or #tags identically to margin notes)
      let draftHits = 0;
      for (const d of doc.drafts) {
        const hay = `${d.tags.join(" ")} ${d.text}`.toLowerCase();
        const exactSub = hay.includes(noteNeedle);
        const tokenMatch =
          !exactSub && noteTokens.length >= 2 && noteTokens.every((tok) => hay.includes(tok));
        if (!exactSub && !tokenMatch) continue;
        const anchor = d.ownerRef ?? d.hint;
        entries.push({
          id: `draft:${d.id}`,
          kind: "result",
          section: "Drafts",
          badge: "draft",
          icon: "note",
          ctaLabel: "Evidence",
          title: anchor ? humanRefLabel(anchor) : d.tags.length > 0 ? d.tags.join(" ") : "Draft",
          subtitle: d.text,
          blame: d.blame,
          sourceLine: d.line,
          sourceFile: d.sourceFile,
          action: Msg.OpenDraftConvert({ line: d.line }),
        });
        if (++draftHits >= 6) break;
      }
      noteHits += draftHits;
    }

    // 1c. Quiet capture actions for anchoring or staging a free-text thought directly from Reader or Raw
    const canStageThought =
      raw.length >= 6 && (raw.includes("#") || raw.trim().split(/\s+/).length >= 3);
    const brainstormThoughtEntry: OmniEntry | null = canStageThought
      ? {
          id: "a:brainstorm-thought",
          kind: "action",
          section: "Capture",
          badge: "",
          icon: "note",
          ctaLabel: "Anchor",
          title: "Brainstorm & anchor in Scripture",
          subtitle: raw,
          action: Msg.OpenBrainstorm({ initialText: raw }),
        }
      : null;
    const stageEntry: OmniEntry | null = canStageThought
      ? {
          id: "a:stage-draft",
          kind: "action",
          section: "Capture",
          badge: "draft",
          icon: "note",
          ctaLabel: "Stage",
          title: "Stage as ::: draft",
          subtitle: raw,
          action: Msg.StageDraftFromOmni({ text: raw }),
        }
      : null;
    if (brainstormThoughtEntry && raw.includes("#")) {
      entries.push(brainstormThoughtEntry);
    }
    if (stageEntry && raw.includes("#")) {
      entries.push(stageEntry);
    }

    // 2. Deterministic v6-Det (SearchPackV3, 0-ML) default Scripture search via interleaf-core Rust WASM
    const det = tools.searchVersesDeterministic(raw, model.translation, demoStudyProvider, 24);
    for (const item of det.items) {
      entries.push({
        id: `res:${item.id}`,
        kind: "result",
        section: "Verses",
        isVerse: true,
        badge: "",
        title: humanRefLabel(item.ref),
        subtitle: item.snippet,
        action: Msg.JumpToRef({ ref: item.ref }),
      });
    }
    if (brainstormThoughtEntry && !raw.includes("#")) {
      entries.push(brainstormThoughtEntry);
    }
    if (stageEntry && !raw.includes("#")) {
      entries.push(stageEntry);
    }
    const directCommands = collectDirectCommands();
    if (directCommands.length > 0) {
      entries.push(...directCommands);
    }
    return {
      entries,
      queryGuide: null,
      isGrouped: false,
      isCommandMode: false,
      resultCount: Math.max(det.totalCount, noteHits + det.items.length),
      isEmpty: false,
    };
  }
  if (isPlainTextSearch && !tools) {
    const directCommands = collectDirectCommands();
    if (directCommands.length > 0) entries.push(...directCommands);
  }

  const effectiveQuery = isStructured
    ? (liftedTargetless ?? raw)
    : isTag
      ? hasExactTag
        ? `artifacts where tag = ${raw}`
        : ""
      : isStrongs
        ? `verses where strongs = ${raw.toUpperCase()}`
        : "";

  if (effectiveQuery && tools) {
    let res = tools.evaluateQuery(effectiveQuery, doc, computedMarks, model.translation, demoStudyProvider);
    if ((!res.ok || res.items.length === 0) && isStructured) {
      const fixedClause = tools.normalizeQueryClauses(effectiveQuery, demoStudyProvider, meActor);
      if (fixedClause) {
        const fixedRes = tools.evaluateQuery(fixedClause.query, doc, computedMarks, model.translation, demoStudyProvider);
        if (fixedRes.ok && (!res.ok || fixedRes.items.length > res.items.length)) {
          entries.push({
            id: `fixclause:${fixedClause.query}`,
            kind: "query",
            badge: "Fix",
            icon: "check",
            ctaLabel: "Use",
            section: "Queries",
            title: fixedClause.query,
            subtitle: `${fixedClause.summary} (${fixedRes.items.length} ${fixedRes.items.length === 1 ? "match" : "matches"})`,
            action: Msg.OmniSetQuery({ query: fixedClause.query }),
          });
          res = fixedRes;
        }
      }
    }
    if (!res.ok) {
      const tags = allTags.map((t) => t.tag);
      return {
        entries,
        queryGuide: tools.guideQuery(effectiveQuery, res.error ?? "", demoStudyProvider, { tags, activeActor: meActor }),
        isGrouped: false,
        isCommandMode: false,
        resultCount: 0,
        isEmpty: false,
      };
    }
    const singleTarget = res.target !== "artifacts";
    const positiveHasKinds = res.target === "verses" ? extractPositiveHasKinds(effectiveQuery) : [];
    const hintArtifacts = positiveHasKinds.length > 0 ? [...doc.artifacts, ...computedMarks] : [];
    const queriedStrongsCodes = new Set(
      Array.from(effectiveQuery.matchAll(/\b([GH]\d{1,5})\b/gi)).map((m) => m[1].toUpperCase()),
    );
    const hasStrongsFilter = isStrongs || queriedStrongsCodes.size > 0 || /\bstrongs\b/i.test(effectiveQuery);
    const sectionForKind = (k: string): string =>
      k === "verse"
        ? "Verses"
        : k === "note"
          ? "Notes"
          : k === "xref"
            ? "Cross-references"
            : k === "mark"
              ? "Highlights"
              : k === "read"
                ? "Read log"
                : k === "chain"
                  ? "Chains"
                  : k === "draft"
                    ? "Drafts"
                    : "Results";
    for (const item of res.items.slice(0, 24)) {
      const prettyTitle =
        item.kind === "verse" || item.kind === "note" || item.kind === "read"
          ? humanRefLabel(item.ref)
          : item.kind === "xref" && item.toRef
            ? `${humanRefLabel(item.ref)} ${item.title.includes("<->") ? "↔" : "→"} ${humanRefLabel(item.toRef)}`
            : item.kind === "mark"
              ? humanRefLabel(item.ref)
              : item.title;
      const contextHint =
        item.kind === "verse" && positiveHasKinds.length > 0
          ? buildVerseContextHint(item.ref, positiveHasKinds, hintArtifacts, doc.chains)
          : undefined;
      const matchedStrongs =
        item.kind === "verse"
          ? hasStrongsFilter
            ? (item.strongs ?? []).filter(
                (c) => queriedStrongsCodes.size === 0 || queriedStrongsCodes.has(c.toUpperCase()),
              )
            : undefined
          : item.strongs;
      entries.push({
        id: `res:${item.id}`,
        kind: "result",
        section: sectionForKind(item.kind),
        isVerse: item.kind === "verse",
        // Drop redundant VERSE/XREF badge when query already locks a single target!
        badge: singleTarget ? "" : item.kind,
        title: prettyTitle,
        subtitle: item.snippet,
        contextHint,
        groupKey: res.groupBy ? item.groupKey : undefined,
        strongs: matchedStrongs && matchedStrongs.length > 0 ? matchedStrongs : undefined,
        blame: item.blame,
        sourceLine: item.sourceLine,
        sourceFile: item.sourceFile,
        action:
          item.kind === "draft" && item.sourceLine
            ? Msg.OpenDraftConvert({ line: item.sourceLine })
            : Msg.JumpToRef({ ref: item.ref }),
      });
    }
    const zeroMatchGuide =
      res.items.length === 0 && res.hint && res.hintQuery
        ? {
            tone: "suggestion" as const,
            message: res.hint,
            chips: [{ label: res.hintQuery, query: res.hintQuery }],
          }
        : null;
    return { entries, queryGuide: zeroMatchGuide, isGrouped: res.groupBy !== null, isCommandMode: false, resultCount: res.items.length, isEmpty: false };
  }

  return { entries, queryGuide: null, isGrouped: false, isCommandMode: false, resultCount: 0, isEmpty: false };
}

function renderOmniText(
  h: Html.H<Msg>,
  text: string,
  spec: OmniHighlightSpec | null,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  if (!spec || (spec.phrases.length === 0 && spec.terms.length === 0)) {
    return [h.text(text)];
  }
  const segs = splitOmniHighlight(text, spec);
  if (segs.length === 1 && !segs[0].match) return [h.text(text)];
  return segs.map((seg, i) =>
    seg.match
      ? h.strong.key(`${keyPrefix}:m:${i}`).class("omni-match").children(seg.text)
      : h.text(seg.text),
  );
}

function renderOmniTextWithAtRefs(
  h: Html.H<Msg>,
  text: string,
  spec: OmniHighlightSpec | null,
  keyPrefix: string,
  cls = "at-ref-link",
): Array<View.Content<Msg>> {
  const segs = splitTextWithAtRefs(text);
  if (segs.length === 1 && segs[0].kind === "text") {
    return renderOmniText(h, text, spec, keyPrefix);
  }
  return segs.flatMap<View.Content<Msg>>((seg, i) =>
    seg.kind === "text"
      ? renderOmniText(h, seg.text, spec, `${keyPrefix}:t:${i}`)
      : [renderRefLink(h, `${keyPrefix}:${i}:${seg.canonical}`, seg.canonical, seg.text, cls)],
  );
}

function renderPreviewVerseSpans(
  h: Html.H<Msg>,
  text: string,
  marks: readonly MarkArtifact[],
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const spans: Array<{ start: number; end: number; style: string }> = [];
  for (const m of marks) {
    if (!m.quote) continue;
    const sp = findPhraseSpan(text, m.quote);
    if (sp) {
      spans.push({ start: sp.start, end: sp.end, style: m.style });
    }
  }
  if (spans.length === 0) return [h.text(text)];
  spans.sort((a, b) => a.start - b.start);
  const out: Array<View.Content<Msg>> = [];
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s.start < cursor) continue;
    if (s.start > cursor) out.push(h.text(text.slice(cursor, s.start)));
    out.push(
      h.mark
        .key(`${keyPrefix}:hl:${i}`)
        .class(`book-hl hl-${s.style}`)
        .children(text.slice(s.start, s.end)),
    );
    cursor = s.end;
  }
  if (cursor < text.length) out.push(h.text(text.slice(cursor)));
  return out;
}

function extractOmniLeafBlock(
  source: string,
  targetLine: number | undefined,
  tools: StudyTools | null,
  maxLines = 4,
): ReadonlyArray<{ readonly lineNo: number; readonly tokens: readonly HighlightToken[] }> {
  const allTokens = getCachedScriptTokens(source, tools);
  if (allTokens.length === 0) return [];
  const rawLines = source.split(/\r?\n/);
  if (targetLine && targetLine >= 1 && targetLine <= rawLines.length) {
    const idx = targetLine - 1;
    const fenceMatch = /^(\s*)(:{3,})/.exec(rawLines[idx]);
    if (fenceMatch) {
      const openIndent = fenceMatch[1].length;
      const fenceLen = fenceMatch[2].length;
      let anchorIdx = -1;
      if (openIndent > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          if (rawLines[i].trimStart().startsWith("@")) {
            anchorIdx = i;
            break;
          }
          if (rawLines[i].trim() === "") break;
        }
      }
      const picked: number[] = [];
      if (anchorIdx !== -1 && anchorIdx !== idx) picked.push(anchorIdx);
      picked.push(idx);
      for (let j = idx + 1; j < rawLines.length && picked.length < maxLines; j++) {
        picked.push(j);
        const closeMatch = /^(\s*)(:{3,})\s*$/.exec(rawLines[j]);
        if (closeMatch && closeMatch[1].length <= openIndent && closeMatch[2].length >= fenceLen) {
          break;
        }
      }
      return picked.map((ln) => ({ lineNo: ln + 1, tokens: allTokens[ln] ?? [] }));
    }
    let anchorIdx = -1;
    for (let i = idx; i >= 0; i--) {
      if (rawLines[i].trimStart().startsWith("@")) {
        anchorIdx = i;
        break;
      }
      if (rawLines[i].trim() === "") break;
    }
    const picked: number[] = [];
    if (anchorIdx !== -1 && anchorIdx !== idx) picked.push(anchorIdx);
    picked.push(idx);
    // Include indented continuation lines if multi-line note
    for (let j = idx + 1; j < rawLines.length && picked.length < maxLines; j++) {
      if (/^\s{4,}/.test(rawLines[j]) || /^\s+-/.test(rawLines[j])) {
        picked.push(j);
      } else {
        break;
      }
    }
    return picked.map((ln) => ({ lineNo: ln + 1, tokens: allTokens[ln] ?? [] }));
  }
  const out: Array<{ readonly lineNo: number; readonly tokens: readonly HighlightToken[] }> = [];
  for (let i = 0; i < rawLines.length && out.length < maxLines; i++) {
    if (rawLines[i].trim().length === 0) continue;
    out.push({ lineNo: i + 1, tokens: allTokens[i] ?? [] });
  }
  return out;
}

function renderOmniLeafCodeBlock(
  h: Html.H<Msg>,
  lines: ReadonlyArray<{ readonly lineNo: number; readonly tokens: readonly HighlightToken[] }>,
  keyPrefix: string,
) {
  if (lines.length === 0) return null;
  return h.pre.class("omni-preview-code").children(
    ...lines.map((line, li) =>
      h.div
        .key(`${keyPrefix}:ln:${line.lineNo}:${li}`)
        .class("omni-preview-code-line")
        .children(
          ...(line.tokens.length > 0
            ? line.tokens.map((tok, ti) =>
                tok.kind === "plain"
                  ? h.text(tok.text)
                  : h.span.key(`${keyPrefix}:t:${li}:${ti}`).class(`tok-${tok.kind}`).children(tok.text),
              )
            : [h.text(" ")]),
        ),
    ),
  );
}

function renderOmniPreviewPane(
  h: Html.H<Msg>,
  model: Model,
  omniData: ReturnType<typeof buildOmniEntries>,
  doc: ParsedDocument,
  tools: StudyTools | null,
  hasCompletions: boolean,
) {
  const active = omniData.entries[model.omniIndex] ?? omniData.entries[0] ?? null;
  const enterHint =
    active?.action._tag === "OpenDraftConvert"
      ? "Enter to convert"
      : active?.action._tag === "OpenBrainstorm"
        ? "Enter to brainstorm"
        : active?.action._tag === "StageDraftFromOmni"
          ? "Enter to stage"
          : "Enter to open";
  const foot = h.div.class("omni-preview-foot").children(
    h.span.children(enterHint),
    h.span.children("Up/Down Navigate"),
    ...(hasCompletions
      ? [h.span.children("Tab Complete")]
      : !omniData.isCommandMode
        ? [h.span.children("> Commands")]
        : []),
  );

  if (!active) {
    return h.aside.class("omni-preview-col").attr("aria-label", "Selection preview").children(
      h.div.class("omni-preview-body").children(
        h.div.class("omni-preview-head").children(
          h.span.class("omni-preview-kicker").children("Study index"),
        ),
        h.p.class("omni-preview-muted").children(
          "Type a verse reference, Strong's word, #tag, or structured query to inspect passages and .leaf notes.",
        ),
      ),
      foot,
    );
  }

  let previewTitle = "Preview";
  let previewMeta: string | null = null;
  let lexiconHead: { readonly lemma: string; readonly translit: string } | null = null;
  let codeLines: ReadonlyArray<{ readonly lineNo: number; readonly tokens: readonly HighlightToken[] }> = [];
  let verseRef: string | null = null;
  let verseText: string | null = null;
  let secondaryText: string | null = null;
  let noteText: string | null = null;
  let metaTags: readonly string[] = [];
  let previewXrefs: ReadonlyArray<{
    readonly xref: XrefArtifact;
    readonly isIncoming: boolean;
    readonly anchorRef: string;
    readonly otherRef: string;
  }> = [];
  let previewAnchorRef: string | null = null;
  let themeSpecimen: "paper" | "ink" | null = null;

  const artifactRef = (a: Artifact): string => (a.kind === "xref" ? a.from : a.ref);
  const artifactTouchesRef = (a: Artifact, target: string): boolean =>
    a.kind === "xref"
      ? refsOverlap(a.from, target) || refsOverlap(a.to, target)
      : refsOverlap(a.ref, target);
  const isVerseLevelRef = (r: string): boolean => parseRef(r)?.verseStart !== null;
  const artifactIsVerseLevel = (a: Artifact): boolean =>
    a.kind === "xref" ? isVerseLevelRef(a.from) || isVerseLevelRef(a.to) : isVerseLevelRef(a.ref);

  const firstVerseOfRef = (canonRef: string): string => {
    const parsed = parseRef(canonRef);
    if (!parsed || parsed.chapter === null) return `${model.currentChapter}.1`;
    const v = parsed.verseStart ?? 1;
    return `${parsed.book}.${parsed.chapter}.${v}`;
  };

  const sourceForFile = (fileName?: string | null): string => {
    if (fileName && fileName !== "study.leaf") {
      const layer = model.layers.find((l) => l.name === fileName);
      if (layer) return layer.source;
    }
    if (!model.primaryEnabled) {
      const firstActive = model.layers.find((l) => l.enabled);
      if (firstActive) return firstActive.source;
    }
    return model.source;
  };

  if (active.id === "q:ai") {
    const aiArts = doc.artifacts.filter((a) => isUnverifiedAi(a.blame));
    previewTitle = "Unverified AI";
    previewMeta = `${aiArts.length} ${aiArts.length === 1 ? "artifact" : "artifacts"}`;
    const sample = aiArts[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(sourceForFile(sample.sourceFile), sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Every AI-proposed artifact in this study has been verified by a human reader.";
    }
  } else if (active.id === "q:human") {
    const humanArts = doc.artifacts.filter((a) => a.blame.by.startsWith("human:"));
    previewTitle = "Personal";
    previewMeta = `${humanArts.length} ${humanArts.length === 1 ? "artifact" : "artifacts"}`;
    const sample = humanArts[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(sourceForFile(sample.sourceFile), sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Filter your own highlights, notes, cross-references, and reads.";
    }
  } else if (active.id === "q:grace" || active.id === "q:chesed") {
    const code = active.id === "q:grace" ? "G5485" : "H2617";
    const sampleRef = active.id === "q:grace" ? "LUK.1.30" : "PSA.51.1";
    const count = tools ? tools.countStrongsVerses(code, null, demoStudyProvider) : 0;
    previewTitle = code;
    previewMeta = count > 0 ? `${count} verses` : null;
    verseRef = sampleRef;
    verseText = VERSE_BY_REF.get(sampleRef)?.text[model.translation] ?? null;
    secondaryText =
      active.id === "q:grace"
        ? "Search every occurrence of Greek charis (G5485) and pin a live highlight rule."
        : "Search every occurrence of Hebrew chesed (H2617) across the Old Testament.";
  } else if (active.id === "q:notes" || active.id === "q:marks" || active.id === "q:reads") {
    const targetKind = active.id === "q:notes" ? "note" : active.id === "q:marks" ? "mark" : "read";
    const kindSingular = active.id === "q:notes" ? "note" : active.id === "q:marks" ? "highlight" : "read";
    const matching = doc.artifacts.filter((a) => a.kind === targetKind);
    previewTitle = active.title;
    previewMeta = `${matching.length} ${kindSingular}${matching.length === 1 ? "" : "s"}`;
    const sample = matching[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(sourceForFile(sample.sourceFile), sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = `Browse ${active.title.toLowerCase()} across your active .leaf study.`;
    }
  } else if (active.id === "q:nt-ot") {
    const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
    previewTitle = "Cross-references";
    previewMeta = `${xrefs.length} ${xrefs.length === 1 ? "link" : "links"}`;
    const sample = xrefs.find((a) => a.kind === "xref") ?? xrefs[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(sourceForFile(sample.sourceFile), sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Run `xrefs where NT -> OT` to list New Testament links back to Old Testament passages.";
    }
  } else if (active.id === "a:theme") {
    const nextTheme: "paper" | "ink" = model.theme === "paper" ? "ink" : "paper";
    const curVerseRef = `${model.currentChapter}.1`;
    previewTitle = nextTheme === "ink" ? "Matte Sumi Ink" : "Fold White Paper";
    themeSpecimen = nextTheme;
    verseRef = curVerseRef;
    verseText = VERSE_BY_REF.get(curVerseRef)?.text[model.translation] ?? null;
    secondaryText =
      nextTheme === "ink"
        ? "Switch the reader to Matte Sumi Ink (#1B1A18) for low-light reading."
        : "Switch the reader to warm Fold White paper (#FAF8F1) for daylight study.";
  } else if (active.id === "a:kjv" || active.id === "a:bsb") {
    const nextTr: Translation = active.id === "a:kjv" ? "KJV" : "BSB";
    const curVerseRef = `${model.currentChapter}.1`;
    previewTitle = humanRefLabel(curVerseRef);
    previewMeta = nextTr;
    verseRef = curVerseRef;
    verseText = VERSE_BY_REF.get(curVerseRef)?.text[nextTr] ?? null;
    secondaryText = `Currently reading ${model.translation}. Highlights and notes remain anchored to canonical verse coordinates across translations.`;
  } else if (
    active.id === "a:engrave" ||
    active.id.startsWith("label:cmd:") ||
    active.id.startsWith("engrave:cmd:")
  ) {
    const engraveAct = active.action._tag === "OpenEngraver" ? active.action : null;
    const scopedQ = engraveAct?.query?.trim() ?? "";
    const isLabel = engraveAct?.mode === "label";
    const directCount = doc.artifacts.filter(
      (a) => !(a.kind === "xref" && a.id.startsWith("chain:")),
    ).length;
    previewTitle = isLabel ? SCRIPTURE_LABEL_TITLE : "Engrave";
    previewMeta = scopedQ ? "Filtered" : null;
    if (scopedQ) {
      codeLines = [
        {
          lineNo: 1,
          tokens: tools
            ? tools.tokenizeQueryInput(scopedQ)
            : [{ kind: "plain", text: scopedQ }],
        },
      ];
    } else if (engraveAct?.passageRef || engraveAct?.chapter) {
      const targetRef = engraveAct.passageRef ?? engraveAct.chapter ?? model.currentChapter;
      verseRef = firstVerseOfRef(targetRef);
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    }
    secondaryText = isLabel
      ? scopedQ
        ? `Generate a scoped SVG or 2× PNG Scripture Label for ${scopedQ} without altering your study.`
        : `${directCount} artifact${directCount === 1 ? "" : "s"} in the active study — inspect canonical diet, coverage, provenance, or drop any external .leaf file.`
      : "Turn a passage, one note, a chapter's notes, or your canonical Scripture Label into shareable Washi cards.";
  } else if (active.id === "a:script") {
    const activeSrc = sourceForFile(null);
    const lineCount = activeSrc.split(/\r?\n/).length;
    previewTitle = ".leaf source";
    previewMeta = `${lineCount} lines`;
    const chapArt = doc.artifacts.find((a) => refInScope(artifactRef(a), model.currentChapter));
    codeLines = extractOmniLeafBlock(sourceForFile(chapArt?.sourceFile), chapArt?.line, tools, 5);
    secondaryText = "View or edit plain-text highlights, notes, chains, and Strong's rules side by side with Scripture.";
  } else if (active.kind === "jump") {
    const rawRef = active.id.replace(/^(ch|atch|bcv|bookch|fch):/, "");
    const vRef = firstVerseOfRef(rawRef);
    const chapArt =
      doc.artifacts.find((a) => artifactIsVerseLevel(a) && artifactTouchesRef(a, rawRef)) ??
      doc.artifacts.find((a) => artifactTouchesRef(a, rawRef));
    previewTitle = humanRefLabel(rawRef);
    previewMeta = model.translation;
    if (chapArt) {
      codeLines = extractOmniLeafBlock(sourceForFile(chapArt.sourceFile), chapArt.line, tools, 3);
    }
    previewAnchorRef = rawRef;
    previewXrefs = collectXrefsTouchingRef(doc, rawRef, 6);
    verseRef = vRef;
    verseText = VERSE_BY_REF.get(vRef)?.text[model.translation] ?? active.subtitle ?? null;
  } else if (active.isVerse) {
    const parsed = parseRef(active.title);
    const vRef = parsed ? firstVerseOfRef(parsed.canonical) : null;
    previewTitle = active.title;
    previewMeta = model.translation;
    if (vRef) {
      const art = doc.artifacts.find((a) => artifactIsVerseLevel(a) && artifactTouchesRef(a, vRef));
      if (art) codeLines = extractOmniLeafBlock(sourceForFile(art.sourceFile), art.line, tools, 3);
      previewAnchorRef = vRef;
      previewXrefs = collectXrefsTouchingRef(doc, vRef, 6);
      verseRef = vRef;
      verseText = VERSE_BY_REF.get(vRef)?.text[model.translation] ?? active.subtitle ?? null;
    } else {
      verseText = active.subtitle ?? null;
    }
    if (active.contextHint) {
      noteText = `${active.contextHint.label}: ${active.contextHint.text}`;
    }
    if (active.strongs && active.strongs.length > 0) {
      metaTags = active.strongs.slice(0, 4).map((code) => {
        const s = STRONGS_BY_CODE.get(code);
        return s ? `${code} ${s.translit}` : code;
      });
    }
  } else if (active.sourceLine) {
    const isDraftPreview =
      active.section === "Drafts" ||
      active.id === "q:drafts" ||
      active.action._tag === "OpenDraftConvert";
    previewTitle = active.section || "Source";
    previewMeta = `Line ${active.sourceLine}`;
    codeLines = extractOmniLeafBlock(
      sourceForFile(active.sourceFile),
      active.sourceLine,
      tools,
      isDraftPreview ? 10 : 4,
    );
    const parsed = active.previewRef ? parseRef(active.previewRef) : parseRef(active.title);
    if (parsed && parsed.chapter !== null) {
      verseRef = firstVerseOfRef(parsed.canonical);
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else if (active.subtitle && (!isDraftPreview || codeLines.length <= 1)) {
      noteText = active.subtitle;
    }
  } else if (active.id.startsWith("tag:")) {
    const tagLower = active.title.toLowerCase();
    const taggedArts = doc.artifacts.filter(
      (a) => (a.kind === "mark" || a.kind === "note") && a.tags.some((t) => t.toLowerCase() === tagLower),
    );
    const taggedDrafts = doc.drafts.filter((d) => d.tags.some((t) => t.toLowerCase() === tagLower));
    const totalTagged = taggedArts.length + taggedDrafts.length;
    previewTitle = active.title;
    previewMeta = `${totalTagged} ${totalTagged === 1 ? "item" : "items"}`;
    const sample = taggedArts[0];
    const sampleDraft = taggedDrafts[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(sourceForFile(sample.sourceFile), sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else if (sampleDraft) {
      codeLines = extractOmniLeafBlock(sourceForFile(sampleDraft.sourceFile), sampleDraft.line, tools, 8);
      if (codeLines.length <= 1) noteText = sampleDraft.text;
    } else {
      secondaryText = `Filter study artifacts tagged ${active.title}.`;
    }
  } else if (active.id.startsWith("strongs:")) {
    const parts = active.id.split(":");
    const code = (parts[1] ?? "").toUpperCase();
    const scopePart = parts[2] ?? "";
    const entry = STRONGS_BY_CODE.get(code);
    previewTitle = scopePart ? `${code} in ${scopePart}` : code;
    previewMeta = active.meta ?? null;
    if (entry) {
      lexiconHead = { lemma: entry.lemma, translit: entry.translit };
      noteText = entry.definition || cleanStrongsGloss(entry.gloss, entry.translit);
      const metaParts: string[] = [];
      const cg = cleanStrongsGloss(entry.gloss);
      if (cg) metaParts.push(`Rendered: ${cg}`);
      if (entry.derivation) metaParts.push(`Origin: ${entry.derivation}`);
      secondaryText = metaParts.join(" — ") || null;
    } else {
      secondaryText = active.meta ? `${active.title} — ${active.meta}` : active.title;
    }
  } else if (active.kind === "query") {
    previewTitle = active.section || "Query";
    if (active.subtitle) {
      codeLines = [
        {
          lineNo: 1,
          tokens: tools ? tools.tokenizeQueryInput(active.subtitle) : [{ kind: "plain", text: active.subtitle }],
        },
      ];
    }
    secondaryText = active.meta ? `${active.title} — ${active.meta}` : active.title;
  } else {
    previewTitle = active.section || "Action";
    secondaryText = active.subtitle || active.title;
  }

  const verseMarks: readonly MarkArtifact[] = verseRef
    ? doc.artifacts.filter(
        (a): a is MarkArtifact =>
          a.kind === "mark" && (refInScope(verseRef!, a.ref) || refInScope(a.ref, verseRef!)),
      )
    : [];

  return h.aside.class("omni-preview-col").attr("aria-label", "Selection preview").children(
    h.div.class("omni-preview-body").children(
      h.div.class("omni-preview-head").children(
        h.span.class("omni-preview-kicker").children(previewTitle),
        previewMeta ? h.span.class("omni-preview-meta").children(previewMeta) : null,
      ),
      lexiconHead
        ? h.div.class("omni-preview-lexicon").children(
            h.span.class("omni-preview-lemma").children(lexiconHead.lemma),
            h.span.class("omni-preview-translit").children(lexiconHead.translit),
          )
        : null,
      renderOmniLeafCodeBlock(h, codeLines, `opv:${active.id}`),
      verseText
        ? h.blockquote
            .class("omni-preview-verse", themeSpecimen && `is-specimen-${themeSpecimen}`)
            .children(
              verseRef ? h.span.class("omni-preview-ref").children(humanRefLabel(verseRef)) : null,
              h.p.class("omni-preview-prose").children(
                ...renderPreviewVerseSpans(h, verseText, verseMarks, `opvv:${active.id}`),
              ),
            )
        : null,
      noteText ? h.p.class("omni-preview-note").children(noteText) : null,
      previewXrefs.length > 0 && previewAnchorRef
        ? h.div.class("omni-preview-xrefs").children(
            h.div.class("omni-preview-xrefs-label").children(
              `Cross-references (${previewXrefs.length})`,
            ),
            h.div.class("omni-preview-xrefs-list").children(
              ...previewXrefs.map(({ xref: x, isIncoming, otherRef }) => {
                const relLabel = x.rel && x.rel !== "see" ? x.rel : "";
                const targetRole =
                  isIncoming && !x.bidirectional
                    ? relLabel
                      ? `Incoming (${relLabel})`
                      : "Incoming"
                    : relLabel || "Cross-ref";
                return h.button
                  .key(`opvx:${x.id}`)
                  .class("omni-preview-xref-btn", isIncoming && !x.bidirectional && "is-incoming")
                  .attr("type", "button")
                  .attr("title", `Compare ${humanRefLabel(previewAnchorRef)} with ${humanRefLabel(otherRef)}`)
                  .on(
                    "click",
                    Msg.OpenStarterCompare({
                      chapterRef: previewAnchorRef,
                      anchorRef: previewAnchorRef,
                      targetRef: otherRef,
                      targetRole,
                      prefill: "",
                    }),
                  )
                  .children(
                    icon(h, x.bidirectional ? I.arrowsLeftRight : isIncoming ? I.arrowLeft : I.arrow, 11),
                    h.span.children(humanRefLabel(otherRef)),
                    relLabel ? h.span.class("omni-preview-xref-rel").children(relLabel) : null,
                  );
              }),
            ),
          )
        : null,
      secondaryText ? h.p.class("omni-preview-muted").children(secondaryText) : null,
      metaTags.length > 0
        ? h.div.class("omni-preview-tags").children(
            ...metaTags.map((t, i) =>
              h.span.key(`opvt:${i}:${t}`).class("omni-strongs-pill").children(t),
            ),
          )
        : null,
    ),
    foot,
  );
}

function confirmOmniAction(
  $: AppUpdate,
  action: Msg,
  dispatch: AppDispatcher,
): AppStep {
  return $.combine(
    (s) => dispatch(s, action),
    (s) => {
      if (action._tag === "OmniSetQuery") return s.model;
      return s.evolve({
        ...(s.model.openPanel === "omni" ? { openPanel: "none" as Panel } : {}),
        omniInput: "",
        omniCursor: 0,
        omniIndex: 0,
        omniCompleteOpen: false,
        filterPickerOpen: false,
        filterSearch: "",
      });
    },
  );
}

export type OmniboxMsgTag = "OmniInput" | "OmniMove" | "OmniHoverAt" | "OmniConfirm" | "OmniConfirmAt" | "OmniTabComplete" | "OmniCompleteMove" | "OmniPickComplete" | "OmniSetQuery" | "OmniClearHistory" | "OmniToggleFilterPicker" | "OmniToggleCommandMode" | "OmniFilterSearch" | "OmniSetTarget" | "OmniToggleClause" | "OmniReplaceClause" | "OmniCustomClauseValue" | "OmniSetGroupBy" | "OmniPinAsRule" | "OmniToggleSaveView" | "OmniSaveViewNameInput" | "OmniSaveView" | "OmniDeleteSavedView" | "OpenSavedViewInRaw";

function resolveSaveableQuery(raw: string, tools: StudyTools | null): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^#[A-Za-z0-9_-]+$/.test(trimmed)) return `artifacts where tag = ${trimmed}`;
  if (/^[GH]\d{1,5}$/i.test(trimmed)) return `verses where strongs = ${trimmed.toUpperCase()}`;
  if (/^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains|drafts)\b/i.test(trimmed)) return trimmed;
  if (!tools) return null;
  return tools.liftTargetlessQuery(trimmed);
}

export function makeOmniboxHandlers(dispatch: AppDispatcher): AppHandlerMap<OmniboxMsgTag> {
  return {
  OmniInput: ($, { value, cursor }) => {
    const tools = getStudyTools();
    const ac = getCachedOmniCompletions(value, cursor, $.model, tools);
    return $.evolve({
      omniInput: value,
      omniCursor: cursor,
      omniIndex: 0,
      omniCompleteOpen: ac.length > 0,
      omniCompleteIndex: 0,
      omniSaveViewOpen: false,
      omniSaveViewName: "",
    });
  },
  OmniMove: ($, { delta }) => {
    const { entries } = buildOmniEntries($.model);
    if (entries.length === 0) return $.model;
    const nextIndex = ($.model.omniIndex + delta + entries.length) % entries.length;
    return $.evolve({
      omniIndex: nextIndex,
    }).run(
      HtmlCommand.scrollIntoView(OmniRowRef.at(nextIndex), () => Msg.Noop(), {
        block: "nearest",
        inline: "nearest",
      }),
    );
  },
  OmniHoverAt: ($, { index }) => ($.model.omniIndex === index ? $.model : $.evolve({ omniIndex: index })),
  OmniConfirm: ($) => {
    const { entries, queryGuide } = buildOmniEntries($.model);
    const picked = entries[$.model.omniIndex] ?? entries[0];
    if (!picked) {
      const topChip = queryGuide?.chips[0];
      if (topChip) {
        return $.evolve({
          omniInput: topChip.query,
          omniCursor: topChip.query.length,
          omniIndex: 0,
          omniCompleteOpen: false,
        }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
      }
      return $.model;
    }
    return confirmOmniAction($, picked.action, dispatch);
  },
  OmniConfirmAt: ($, { index }) => {
    const { entries } = buildOmniEntries($.model);
    const picked = entries[index];
    return picked ? confirmOmniAction($, picked.action, dispatch) : $.model;
  },
  OmniTabComplete: ($, { shift }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const qCtx = withActiveActor(
      getDerivedWorkspace($.model.source, $.model.layers, $.model.translation, $.model.primaryEnabled, $.model.visibleChapters).queryCompleteCtx,
      activeHumanActor($.model),
    );
    const items = tools.completeQuery($.model.omniInput, $.model.omniCursor, demoStudyProvider, qCtx);
    const visibleCount = Math.min(items.length, 6);
    if (visibleCount === 0) return $.model;
    if (shift) {
      return $.evolve({
        omniCompleteIndex: ($.model.omniCompleteIndex + 1) % visibleCount,
      });
    }
    const picked = items[$.model.omniCompleteIndex] ?? items[0];
    const nextVal =
      $.model.omniInput.slice(0, picked.replaceStart) +
      picked.insertText +
      $.model.omniInput.slice(picked.replaceEnd);
    const nextCur = smartCaretAfterInsert(picked.replaceStart, picked.insertText);
    const nextItems = tools.completeQuery(nextVal, nextCur, demoStudyProvider, qCtx);
    return $.evolve({
      omniInput: nextVal,
      omniCursor: nextCur,
      omniIndex: 0,
      omniCompleteOpen: nextItems.length > 0,
      omniCompleteIndex: 0,
    }).run(
      HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
      HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
    );
  },
  OmniCompleteMove: ($, { delta }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const qCtx = withActiveActor(
      getDerivedWorkspace($.model.source, $.model.layers, $.model.translation, $.model.primaryEnabled, $.model.visibleChapters).queryCompleteCtx,
      activeHumanActor($.model),
    );
    const items = tools.completeQuery($.model.omniInput, $.model.omniCursor, demoStudyProvider, qCtx);
    const visibleCount = Math.min(items.length, 6);
    if (visibleCount <= 1) return $.model;
    return $.evolve({
      omniCompleteIndex: ($.model.omniCompleteIndex + delta + visibleCount) % visibleCount,
    });
  },
  OmniPickComplete: ($, { index }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const qCtx = withActiveActor(
      getDerivedWorkspace($.model.source, $.model.layers, $.model.translation, $.model.primaryEnabled, $.model.visibleChapters).queryCompleteCtx,
      activeHumanActor($.model),
    );
    const items = tools.completeQuery($.model.omniInput, $.model.omniCursor, demoStudyProvider, qCtx);
    const picked = items[index] ?? items[0];
    if (!picked) return $.evolve({ omniCompleteOpen: false });
    const nextVal =
      $.model.omniInput.slice(0, picked.replaceStart) +
      picked.insertText +
      $.model.omniInput.slice(picked.replaceEnd);
    const nextCur = smartCaretAfterInsert(picked.replaceStart, picked.insertText);
    const nextItems = tools.completeQuery(nextVal, nextCur, demoStudyProvider, qCtx);
    return $.evolve({
      omniInput: nextVal,
      omniCursor: nextCur,
      omniIndex: 0,
      omniCompleteOpen: nextItems.length > 0,
      omniCompleteIndex: 0,
    }).run(
      HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
      HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
    );
  },
  OmniSetQuery: ($, { query }) => {
    const nextHistory = pushOmniHistory(
      $.model.openPanel === "omni" ? pushOmniHistory($.model.omniHistory, $.model.omniInput) : $.model.omniHistory,
      query,
    );
    const cmds: AppCmd[] = [
      HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
      HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: query.length, end: query.length }),
      persistCmd({ ...$.model, omniHistory: nextHistory }),
    ];
    if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
    if (!isSearchPackLoaded()) cmds.push(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())));
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    return $.evolve({
      openPanel: "omni",
      omniInput: query,
      omniCursor: query.length,
      omniIndex: 0,
      omniHistory: nextHistory,
      omniCompleteOpen: false,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(...cmds);
  },
  OmniClearHistory: ($) =>
    $.evolve({ omniHistory: [] }).run(persistCmd({ ...$.model, omniHistory: [] })),
  OmniToggleFilterPicker: ($) => {
    const nextOpen = !$.model.filterPickerOpen;
    const step = $.evolve({
      filterPickerOpen: nextOpen,
      filterSearch: "",
    });
    return nextOpen ? step.run(HtmlCommand.focus(FilterSearchRef, () => Msg.Noop())) : step;
  },
  OmniToggleCommandMode: ($) => {
    const isCmd = $.model.omniInput.trimStart().startsWith(">");
    const nextVal = isCmd ? "" : "> ";
    return $.evolve({
      omniInput: nextVal,
      omniCursor: nextVal.length,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniCompleteIndex: 0,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(
      HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
      HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: nextVal.length, end: nextVal.length }),
    );
  },
  OmniFilterSearch: ($, { value }) => $.evolve({ filterSearch: value }),
  OmniSetTarget: ($, { target }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const hadTrailingSpace = /\s+$/.test($.model.omniInput);
    const parts = tools.parseQueryParts($.model.omniInput);
    let next = tools.composeQueryParts($.model.omniInput, { kind: "setTarget", target });
    if (hadTrailingSpace && parts.clauses.length === 0 && !parts.groupBy) {
      next = `${next} `;
    }
    const ws = getDerivedWorkspace(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.primaryEnabled,
      $.model.visibleChapters,
    );
    const ac = tools.completeQuery(next, next.length, demoStudyProvider, withActiveActor(ws.queryCompleteCtx, activeHumanActor($.model)));
    return $.evolve({
      omniInput: next,
      omniCursor: next.length,
      omniIndex: 0,
      omniCompleteOpen: ac.length > 0,
      omniCompleteIndex: 0,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
  },
  OmniToggleClause: ($, { clause, defaultTarget }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const next = tools.composeQueryParts($.model.omniInput, {
      kind: "toggleClause",
      clause,
      defaultTarget: defaultTarget ?? undefined,
    });
    return $.evolve({
      omniInput: next,
      omniCursor: next.length,
      omniIndex: 0,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
  },
  OmniReplaceClause: ($, { oldClause, newClause }) => {
    const { next } = replaceClauseInQuery($.model.omniInput, oldClause, newClause);
    return $.evolve({
      omniInput: next,
      omniCursor: next.length,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniCompleteIndex: 0,
    }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
  },
  OmniCustomClauseValue: ($, { oldClause, field, op }) => {
    const tools = getStudyTools();
    const starter =
      field === "tag"
        ? `${field} ${op} #`
        : field === "plan"
          ? `${field} ${op} ""`
          : `${field} ${op} `;
    const { next, insertStart } = replaceClauseInQuery($.model.omniInput, oldClause, starter);
    const nextCur = smartCaretAfterInsert(insertStart, starter);
    const ws = getDerivedWorkspace(
      $.model.source,
      $.model.layers,
      $.model.translation,
      $.model.primaryEnabled,
      $.model.visibleChapters,
    );
    const ac = tools
      ? tools.completeQuery(next, nextCur, demoStudyProvider, withActiveActor(ws.queryCompleteCtx, activeHumanActor($.model)))
      : [];
    return $.evolve({
      omniInput: next,
      omniCursor: nextCur,
      omniIndex: 0,
      omniCompleteOpen: ac.length > 0,
      omniCompleteIndex: 0,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(
      HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
      HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
    );
  },
  OmniSetGroupBy: ($, { groupBy }) => {
    const tools = getStudyTools();
    if (!tools) return $.model;
    const next = tools.composeQueryParts($.model.omniInput, { kind: "setGroupBy", groupBy });
    return $.evolve({
      omniInput: next,
      omniCursor: next.length,
      omniIndex: 0,
      filterPickerOpen: false,
      filterSearch: "",
    }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
  },
  OmniPinAsRule: ($, { style }) => {
    const tools = getStudyTools();
    const whereExpr = tools ? tools.extractQueryWhereExpr($.model.omniInput) : null;
    if (!whereExpr) return $.model;
    const label = whereExpr.length > 36 ? `${whereExpr.slice(0, 36)}…` : whereExpr;
    const target = resolveGuiWriteTarget($.model);
    const nextSource = applyRuleToSource(target.source, label, whereExpr, style as MarkStyle, activeHumanActor($.model));
    const nextRev = $.model.syncEditRev + 1;
    const targetPatch = patchForTargetSource($.model, target, nextSource, {
      forceEnablePrimary: target.forceEnablePrimary,
    });
    const nextModel: Model = { ...$.model, ...targetPatch, syncEditRev: nextRev };
    return $.evolve({
      ...targetPatch,
      openPanel: "none",
      filterPickerOpen: false,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  OmniToggleSaveView: ($, { query }) => {
    const nextOpen = !$.model.omniSaveViewOpen;
    if (!nextOpen) {
      return $.evolve({ omniSaveViewOpen: false, omniSaveViewName: "" });
    }
    const suggested = suggestSavedViewName(query);
    return $.evolve({
      omniSaveViewOpen: true,
      omniSaveViewName: suggested,
      omniCompleteOpen: false,
    }).run(
      HtmlCommand.focus(SaveViewNameRef, () => Msg.Noop()),
      HtmlCommand.select(SaveViewNameRef, () => Msg.Noop(), { start: 0, end: suggested.length }),
    );
  },
  OmniSaveViewNameInput: ($, { value }) => $.evolve({ omniSaveViewName: value }),
  OmniSaveView: ($, { name, query, openInRaw }) => {
    const tools = getStudyTools();
    const cleanQuery = resolveSaveableQuery(query, tools) ?? query.trim();
    if (!cleanQuery) return $.evolve({ omniSaveViewOpen: false, omniSaveViewName: "" });
    const cleanName = name.trim() || suggestSavedViewName(cleanQuery);
    const existing = $.model.savedViews.find(
      (v) => v.query.trim().toLowerCase() === cleanQuery.toLowerCase(),
    );
    const savedId = existing?.id ?? `view:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`;
    const nextViews = existing
      ? $.model.savedViews.map((v) => (v.id === existing.id ? { ...v, name: cleanName, query: cleanQuery } : v))
      : [{ id: savedId, name: cleanName, query: cleanQuery }, ...$.model.savedViews];
    const nextHistory = pushOmniHistory($.model.omniHistory, cleanQuery);
    if (openInRaw) {
      const savedCanonicalCursor = snapshotCanonicalCursor($.model);
      const slice = extractScopedScript($.model.source, "view", $.model.currentChapter, cleanQuery, $.model.translation);
      const landing = resolveRawLanding({
        isEditableRaw: true,
        scope: "view",
        orderMode: $.model.orderMode,
        activeText: slice.text,
        savedCanonicalCursor,
        focus: false,
      });
      const nextModel = {
        ...$.model,
        savedViews: nextViews,
        omniHistory: nextHistory,
        rawCanonicalCursor: savedCanonicalCursor,
      };
      const cmds: AppCmd[] = [persistCmd(nextModel)];
      if (landing.scrollCmd) cmds.push(landing.scrollCmd);
      return $.evolve({
        savedViews: nextViews,
        activeViewId: savedId,
        scriptScope: "view" as const,
        viewMode: ($.model.viewMode === "split" ? "split" : "raw") as ViewMode,
        splitCompactPane: "raw" as const,
        openPanel: "none" as const,
        pillHidden: false,
        chapterEditorDraft: null,
        editorCursor: landing.cursor,
        rawCanonicalCursor: savedCanonicalCursor,
        editorCursors: [],
        omniInput: "",
        omniCursor: 0,
        omniCompleteOpen: false,
        omniSaveViewOpen: false,
        omniSaveViewName: "",
        omniHistory: nextHistory,
        filterPickerOpen: false,
        filterSearch: "",
      }).run(...cmds);
    }
    return $.evolve({
      savedViews: nextViews,
      omniSaveViewOpen: false,
      omniSaveViewName: "",
      omniHistory: nextHistory,
    }).run(persistCmd({ ...$.model, savedViews: nextViews, omniHistory: nextHistory }));
  },
  OmniDeleteSavedView: ($, { id }) => {
    const nextViews = $.model.savedViews.filter((v) => v.id !== id);
    const wasActive = $.model.scriptScope === "view" && $.model.activeViewId === id;
    const nextPatch = {
      savedViews: nextViews,
      ...(wasActive
        ? {
            scriptScope: "all" as const,
            activeViewId: null,
            chapterEditorDraft: null,
          }
        : {}),
    };
    return $.evolve(nextPatch).run(persistCmd({ ...$.model, ...nextPatch }));
  },
  OpenSavedViewInRaw: ($, { id }) => {
    const view = $.model.savedViews.find((v) => v.id === id);
    if (!view) return $.model;
    const savedCanonicalCursor = snapshotCanonicalCursor($.model);
    const slice = extractScopedScript($.model.source, "view", $.model.currentChapter, view.query, $.model.translation);
    const landing = resolveRawLanding({
      isEditableRaw: true,
      scope: "view",
      orderMode: $.model.orderMode,
      activeText: slice.text,
      savedCanonicalCursor,
      focus: false,
    });
    const step = $.evolve({
      viewMode: ($.model.viewMode === "split" ? "split" : "raw") as ViewMode,
      splitCompactPane: "raw" as const,
      scriptScope: "view" as const,
      activeViewId: view.id,
      openPanel: "none" as const,
      pillHidden: false,
      chapterEditorDraft: null,
      rawWindowStart: 0,
      editorCursor: landing.cursor,
      rawCanonicalCursor: savedCanonicalCursor,
      editorCursors: [],
      multiBatchNotice: null,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      omniSaveViewOpen: false,
      omniSaveViewName: "",
      filterPickerOpen: false,
      filterSearch: "",
    });
    return landing.scrollCmd ? step.run(landing.scrollCmd) : step;
  },
  };
}

export function renderOmniboxModal(
  h: Html.H<Msg>,
  model: Model,
  ws: DerivedWorkspace,
  tools: StudyTools | null,
) {
  if (model.openPanel !== "omni") return null;
  const { doc, allTags, allPlans } = ws;
  const omniCompletions =
    model.omniCompleteOpen && tools
      ? getCachedOmniCompletions(model.omniInput, model.omniCursor, model, tools)
      : [];
  const omniData = buildOmniEntries(model);
  const omniHighlightSpec = extractOmniHighlightSpec(model.omniInput);
  const primaryProposals = collectPrimaryProposals(ws.primaryDoc);
  const endLineByLine = new Map<number, number>();
  for (const p of primaryProposals) endLineByLine.set(p.line, p.endLine);
  const hasVisibleUnverifiedAi =
    !omniData.isEmpty && omniData.entries.some((e) => Boolean(e.blame && isUnverifiedAi(e.blame)));
  return (
      model.openPanel === "omni" && omniData
        ? h.div
            .class("omni-backdrop")
            .on("mousedown", Msg.ClosePanels())
            .children(
              h.div
                .class("omni-modal")
                .on("mousedown", Msg.Noop())
                .children(
                  h.div.class("omni-head").children(
                    icon(h, I.search, 17),
                    h.div.class("hl-input-stage omni-input-stage").children(
                      h.div
                        .class("hl-input-underlay omni-underlay")
                        .attr("aria-hidden", "true")
                        .children(
                          ...(model.omniInput
                            ? model.omniInput.trimStart().startsWith(">")
                              ? (() => {
                                  const gtIdx = model.omniInput.indexOf(">");
                                  return [
                                    ...(gtIdx > 0 ? [h.text(model.omniInput.slice(0, gtIdx))] : []),
                                    h.span.key("oq:cmd").class("tok-op").children(">"),
                                    h.text(model.omniInput.slice(gtIdx + 1)),
                                  ];
                                })()
                              : tools
                                ? tools.tokenizeQueryInput(model.omniInput).map((tok, i) =>
                                    tok.kind === "plain"
                                      ? h.text(tok.text)
                                      : h.span.key(`oq:${i}`).class(`tok-${tok.kind}`).children(tok.text),
                                  )
                                : [h.text(model.omniInput)]
                            : []),
                        ),
                      h.input
                        .ref(OmniInputRef)
                        .class("omni-input hl-input-raw")
                        .attr("type", "text")
                        .attr("spellcheck", "false")
                        .attr("autocomplete", "off")
                        .attr("placeholder", "rom8:15, 'grace', #tag, or > commands…")
                        .value(model.omniInput)
                        .on("input", ({ value, selectionStart }) =>
                          Msg.OmniInput({ value, cursor: selectionStart ?? value.length }),
                        )
                        .on(
                          "keydown",
                          ({ key, shift, ctrl, alt, meta, composing, selectionStart, selectionEnd }) => {
                            if (composing) return undefined;
                            if (key === "ArrowDown") return Msg.OmniMove({ delta: 1 });
                            if (key === "ArrowUp") return Msg.OmniMove({ delta: -1 });
                            if (
                              omniData.isEmpty &&
                              !model.filterPickerOpen &&
                              !shift &&
                              !ctrl &&
                              !alt &&
                              !meta
                            ) {
                              if (key === "ArrowRight") return Msg.OmniMove({ delta: 1 });
                              if (key === "ArrowLeft") return Msg.OmniMove({ delta: -1 });
                            }
                            if (
                              omniCompletions.length > 1 &&
                              !shift &&
                              !ctrl &&
                              !alt &&
                              !meta &&
                              selectionStart === model.omniInput.length &&
                              selectionEnd === model.omniInput.length
                            ) {
                              if (key === "ArrowRight") return Msg.OmniCompleteMove({ delta: 1 });
                              if (key === "ArrowLeft" && model.omniCompleteIndex > 0) {
                                return Msg.OmniCompleteMove({ delta: -1 });
                              }
                            }
                            if (key === "Enter") {
                              if (
                                omniCompletions.length > 0 &&
                                (model.omniCompleteIndex > 0 || omniData.entries.length === 0)
                              ) {
                                return Msg.OmniTabComplete({ shift: false });
                              }
                              return Msg.OmniConfirm();
                            }
                            if (key === "Tab") return Msg.OmniTabComplete({ shift });
                            if (key === "Escape") return Msg.ClosePanels();
                            return undefined;
                          },
                          { preventDefault: true },
                        ),
                    ),
                    h.div.class("omni-head-actions").children(
                      hasVisibleUnverifiedAi && primaryProposals.length > 0
                        ? h.button
                            .class("omni-head-btn omni-triage-btn")
                            .attr("type", "button")
                            .attr("aria-label", `Triage ${primaryProposals.length} AI proposals`)
                            .attr("title", `Triage ${primaryProposals.length} AI proposals (P)`)
                            .on("click", Msg.OpenTriage())
                            .children(icon(h, I.listChecks, 13), String(primaryProposals.length))
                        : null,
                      h.button
                        .class("omni-head-btn omni-mode-btn", omniData.isCommandMode && !model.filterPickerOpen && "is-active")
                        .attr("type", "button")
                        .attr("aria-label", "Toggle commands")
                        .attr("aria-pressed", omniData.isCommandMode && !model.filterPickerOpen ? "true" : "false")
                        .attr("title", "Commands (type >)")
                        .on("click", Msg.OmniToggleCommandMode())
                        .children(icon(h, I.chevRight, 14)),
                      h.button
                        .class("omni-head-btn omni-mode-btn", model.filterPickerOpen && "is-active")
                        .attr("type", "button")
                        .attr("aria-label", "Toggle filter builder")
                        .attr("aria-pressed", model.filterPickerOpen ? "true" : "false")
                        .attr("title", "Filter query (book, Strong's, blame, #tag, group)")
                        .on("click", Msg.OmniToggleFilterPicker())
                        .children(icon(h, I.filter, 15)),
                      h.button
                        .class("omni-head-btn omni-close-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Close search")
                        .attr("title", "Close (Esc)")
                        .on("click", Msg.ClosePanels())
                        .children(icon(h, I.close, 15)),
                    ),
                  ),

                  // Unified single-row query token bar (committed tokens + compact rule pin; inline completions only mid-clause)
                  (() => {
                    const parts = tools ? tools.parseQueryParts(model.omniInput) : null;
                    const hasTokens = Boolean(parts?.isStructured);
                    const isBareTagInput = /^#[A-Za-z0-9_-]*$/.test(model.omniInput.trim());
                    const isCompletedQuery = hasTokens && omniData.resultCount > 0 && !/\s$/.test(model.omniInput);
                    const showCompletions =
                      omniCompletions.length > 0 && !isBareTagInput && !isCompletedQuery;
                    const canPinRule =
                      Boolean(parts?.isStructured) &&
                      parts?.target === "verses" &&
                      tools !== null &&
                      tools.extractQueryWhereExpr(model.omniInput) !== null &&
                      omniData.resultCount > 0;
                    const saveableQuery = resolveSaveableQuery(model.omniInput, tools);
                    const existingSavedView = saveableQuery
                      ? (model.savedViews.find(
                          (v) => v.query.trim().toLowerCase() === saveableQuery.toLowerCase(),
                        ) ?? null)
                      : null;
                    const canSaveView = Boolean(saveableQuery && !omniData.queryGuide);
                    if (!hasTokens && !showCompletions && !canSaveView) return null;
                    return h.div.class("token-bar").children(
                      parts && hasTokens
                        ? h.select
                            .class("tok-select is-target")
                            .attr("aria-label", "Query target")
                            .attr("title", "Choose what to query")
                            .value(parts.target)
                            .on("change", ({ value }) => Msg.OmniSetTarget({ target: value }))
                            .children(
                              ...QUERY_TARGETS.map((t) =>
                                h.option.key(`qt:${t}`).attr("value", t).children(t),
                              ),
                            )
                        : null,
                      ...(parts && hasTokens
                        ? parts.clauses.map((clause, ci) => {
                            const arrowSpec = parseArrowClause(clause, LOADED_CHAPTERS);
                            if (arrowSpec) {
                              const formatArrow = (l: string, a: string, r: string) =>
                                arrowSpec.leadingOnly && l === "*" ? `${a} ${r}` : `${l} ${a} ${r}`;
                              return h.span.key(`tc:${ci}:${clause}`).class("tok-chip is-select").children(
                                !arrowSpec.leadingOnly
                                  ? h.select
                                      .class("tok-inline-select")
                                      .attr("aria-label", "Source passage scope")
                                      .value(arrowSpec.lhs)
                                      .on("change", ({ value }) =>
                                        Msg.OmniReplaceClause({
                                          oldClause: clause,
                                          newClause: formatArrow(value, arrowSpec.arrow, arrowSpec.rhs),
                                        }),
                                      )
                                      .children(
                                        ...arrowSpec.options.map((opt) =>
                                          h.option.key(`al:${opt.value}`).attr("value", opt.value).children(opt.label),
                                        ),
                                      )
                                  : null,
                                h.select
                                  .class("tok-inline-select")
                                  .attr("aria-label", "Cross-reference direction")
                                  .value(arrowSpec.arrow)
                                  .on("change", ({ value }) =>
                                    Msg.OmniReplaceClause({
                                      oldClause: clause,
                                      newClause: formatArrow(arrowSpec.lhs, value, arrowSpec.rhs),
                                    }),
                                  )
                                  .children(
                                    h.option.key("ao:dir").attr("value", "->").children("→"),
                                    h.option.key("ao:bi").attr("value", "<->").children("↔"),
                                    h.option.key("ao:undir").attr("value", "--").children("—"),
                                  ),
                                h.select
                                  .class("tok-inline-select")
                                  .attr("aria-label", "Target passage scope")
                                  .value(arrowSpec.rhs)
                                  .on("change", ({ value }) =>
                                    Msg.OmniReplaceClause({
                                      oldClause: clause,
                                      newClause: formatArrow(arrowSpec.lhs, arrowSpec.arrow, value),
                                    }),
                                  )
                                  .children(
                                    ...arrowSpec.options.map((opt) =>
                                      h.option.key(`ar:${opt.value}`).attr("value", opt.value).children(opt.label),
                                    ),
                                  ),
                                h.button
                                  .class("tok-x-btn")
                                  .attr("type", "button")
                                  .attr("title", `Remove '${clause}'`)
                                  .attr("aria-label", `Remove ${clause}`)
                                  .on("click", Msg.OmniToggleClause({ clause, defaultTarget: parts.target }))
                                  .children("×"),
                              );
                            }
                            const enumSpec = parseEnumClause(clause, { doc, allTags, allPlans, activeActor: activeHumanActor(model), provider: demoStudyProvider });
                            if (!enumSpec) {
                              return h.button
                                .key(`tc:${ci}:${clause}`)
                                .class("tok-chip")
                                .attr("type", "button")
                                .attr("title", `Remove '${clause}'`)
                                .on("click", Msg.OmniToggleClause({ clause, defaultTarget: parts.target }))
                                .children(clause, h.span.class("tok-x").children("×"));
                            }
                            return h.span.key(`tc:${ci}:${clause}`).class("tok-chip is-select").children(
                              h.span.class("tok-chip-field").children(enumSpec.prefixLabel),
                              h.select
                                .class("tok-inline-select")
                                .attr("aria-label", `${enumSpec.field} value`)
                                .value(enumSpec.value)
                                .on("change", ({ value }) =>
                                  value === CUSTOM_ENUM_SENTINEL
                                    ? Msg.OmniCustomClauseValue({
                                        oldClause: clause,
                                        field: enumSpec.field,
                                        op: enumSpec.op,
                                      })
                                    : Msg.OmniReplaceClause({
                                        oldClause: clause,
                                        newClause: `${enumSpec.prefixLabel} ${value}`,
                                      }),
                                )
                                .children(
                                  ...enumSpec.options.map((opt) =>
                                    h.option.key(`opt:${opt.value}`).attr("value", opt.value).children(opt.label),
                                  ),
                                  enumSpec.customLabel
                                    ? h.option.key("opt:custom").attr("value", CUSTOM_ENUM_SENTINEL).children(enumSpec.customLabel)
                                    : null,
                                ),
                              h.button
                                .class("tok-x-btn")
                                .attr("type", "button")
                                .attr("title", `Remove '${clause}'`)
                                .attr("aria-label", `Remove ${clause}`)
                                .on("click", Msg.OmniToggleClause({ clause, defaultTarget: parts.target }))
                                .children("×"),
                            );
                          })
                        : []),
                      parts && hasTokens && parts.groupBy
                        ? (() => {
                            const curGroup = parts.groupBy;
                            const groupOpts: string[] = [...GROUP_BY_FIELDS];
                            if (!groupOpts.includes(curGroup)) groupOpts.unshift(curGroup);
                            return h.span.class("tok-chip is-select").children(
                              h.span.class("tok-chip-field").children("group:"),
                              h.select
                                .class("tok-inline-select")
                                .attr("aria-label", "Group results by")
                                .value(curGroup)
                                .on("change", ({ value }) => Msg.OmniSetGroupBy({ groupBy: value || null }))
                                .children(
                                  ...groupOpts.map((g) => h.option.key(`gb:${g}`).attr("value", g).children(g)),
                                ),
                              h.button
                                .class("tok-x-btn")
                                .attr("type", "button")
                                .attr("title", "Remove grouping")
                                .attr("aria-label", "Remove grouping")
                                .on("click", Msg.OmniSetGroupBy({ groupBy: null }))
                                .children("×"),
                            );
                          })()
                        : null,
                      hasTokens && showCompletions
                        ? h.span.class("tok-sep").attr("aria-hidden", "true").children("›")
                        : null,
                      ...(showCompletions
                        ? omniCompletions.slice(0, 5).map((c, idx) =>
                            h.button
                              .key(`oac:${idx}:${c.label}`)
                              .class("ql-sug-pill", idx === model.omniCompleteIndex && "is-active")
                              .attr("type", "button")
                              .attr("title", c.detail)
                              .on("mousedown", Msg.OmniPickComplete({ index: idx }), { preventDefault: true })
                              .children(h.span.class("ql-sug-lbl").children(c.label)),
                          )
                        : []),
                      canPinRule
                        ? h.div
                            .class("qb-pin")
                            .attr("title", `Highlight all ${omniData.resultCount} matches as a live rule`)
                            .children(
                              h.span.class("qb-pin-lbl").children("Rule"),
                              ...SWATCHES.map((st) =>
                                h.button
                                  .key(`pin:${st}`)
                                  .class(`dot dot-sm dot-${st}`)
                                  .attr("type", "button")
                                  .attr("title", `Save query as a live '${st}' highlight rule`)
                                  .on("click", Msg.OmniPinAsRule({ style: st }))
                                  .children(st === "underline" ? "U" : ""),
                              ),
                            )
                        : null,
                      canSaveView && saveableQuery
                        ? existingSavedView
                          ? h.span.class("qb-save-group").children(
                              h.button
                                .class("qb-save-btn is-saved")
                                .attr("type", "button")
                                .attr("title", `Open '${existingSavedView.name}' as a 2-way editable Raw view`)
                                .on("click", Msg.OpenSavedViewInRaw({ id: existingSavedView.id }))
                                .children(icon(h, I.bookmarkFill, 11), "Raw"),
                              h.button
                                .class("qb-unsave-btn")
                                .attr("type", "button")
                                .attr("title", `Remove saved view '${existingSavedView.name}'`)
                                .attr("aria-label", `Remove saved view ${existingSavedView.name}`)
                                .on("click", Msg.OmniDeleteSavedView({ id: existingSavedView.id }))
                                .children("×"),
                            )
                          : model.omniSaveViewOpen
                            ? h.span.class("omni-save-form").children(
                                h.input
                                  .ref(SaveViewNameRef)
                                  .class("omni-save-input")
                                  .attr("type", "text")
                                  .attr("placeholder", "View name…")
                                  .attr("aria-label", "Saved view name")
                                  .value(model.omniSaveViewName)
                                  .on("input", ({ value }) => Msg.OmniSaveViewNameInput({ value }))
                                  .on(
                                    "keydown",
                                    ({ key }) => {
                                      if (key === "Escape") return Msg.OmniToggleSaveView({ query: saveableQuery });
                                      if (key === "Enter") {
                                        return Msg.OmniSaveView({
                                          name: model.omniSaveViewName,
                                          query: saveableQuery,
                                          openInRaw: false,
                                        });
                                      }
                                      return undefined;
                                    },
                                    { preventDefault: true },
                                  ),
                                h.button
                                  .class("qb-save-btn is-confirm")
                                  .attr("type", "button")
                                  .on(
                                    "click",
                                    Msg.OmniSaveView({
                                      name: model.omniSaveViewName,
                                      query: saveableQuery,
                                      openInRaw: false,
                                    }),
                                  )
                                  .children("Save"),
                                h.button
                                  .class("qb-save-btn is-saved")
                                  .attr("type", "button")
                                  .attr("title", "Save and open directly in Raw")
                                  .on(
                                    "click",
                                    Msg.OmniSaveView({
                                      name: model.omniSaveViewName,
                                      query: saveableQuery,
                                      openInRaw: true,
                                    }),
                                  )
                                  .children("Raw"),
                              )
                            : h.button
                                .class("qb-save-btn is-ico")
                                .attr("type", "button")
                                .attr("aria-label", "Save query as Raw view")
                                .attr("title", "Save query as a reusable Raw view")
                                .on("click", Msg.OmniToggleSaveView({ query: saveableQuery }))
                                .children(icon(h, I.bookmark, 13))
                        : null,
                      (canSaveView || (model.omniInput.trim().length > 0 && omniData.resultCount > 0)) &&
                      !omniData.isCommandMode &&
                      !omniData.queryGuide &&
                      parts?.target !== "drafts"
                        ? h.button
                            .class("qb-share-btn is-ico")
                            .attr("type", "button")
                            .attr("aria-label", `Engrave ${SCRIPTURE_LABEL_TITLE} for this query`)
                            .attr("title", `Engrave ${SCRIPTURE_LABEL_TITLE} for this query`)
                            .on(
                              "click",
                              Msg.OpenEngraver({
                                mode: "label",
                                query: saveableQuery ?? model.omniInput.trim(),
                              }),
                            )
                            .children(icon(h, I.label, 13))
                        : null,
                      model.omniInput.trim().length > 0 && !omniData.isCommandMode && omniData.resultCount > 0 && parts?.target !== "drafts"
                        ? h.button
                            .class("qb-share-btn is-ico")
                            .attr("type", "button")
                            .attr("aria-label", "Share matching study artifacts")
                            .attr("title", "Share matching study artifacts as a link")
                            .on("click", Msg.OpenShareModal({ scope: "query", query: model.omniInput.trim() }))
                            .children(icon(h, I.arrowUpRight, 13))
                        : null,
                    );
                  })(),

                  // Searchable `+ Filter` Picker (scales to all 66 books & all Strong's cleanly!)
                  model.filterPickerOpen
                    ? (() => {
                        const filterOpts = buildFilterOptions(model.filterSearch, allTags, activeHumanActor(model));
                        return h.div.class("filter-picker").children(
                          h.input
                            .ref(FilterSearchRef)
                            .class("filter-search-input")
                            .attr("type", "text")
                            .attr("placeholder", "Filter by any book, Strong's (grace, chesed, G5485), blame, #tag, or group...")
                            .value(model.filterSearch)
                            .on("input", ({ value }) => Msg.OmniFilterSearch({ value }))
                            .on(
                              "keydown",
                              ({ key }) => {
                                if (key === "Escape") return Msg.OmniToggleFilterPicker();
                                if (key === "Enter") return filterOpts[0]?.action;
                                return undefined;
                              },
                              { preventDefault: true },
                            ),
                          h.div.class("filter-opts").children(
                            ...filterOpts.map((opt) =>
                              h.button
                                .key(opt.id)
                                .class("filter-opt")
                                .attr("type", "button")
                                .on("click", opt.action)
                                .children(
                                  h.span.class("filter-cat").children(opt.category),
                                  h.span.class("filter-lbl").children(opt.label),
                                  h.span.class("filter-det").children(opt.detail),
                                ),
                            ),
                          ),
                        );
                      })()
                    : null,

                  !model.filterPickerOpen
                    ? h.div.class("omni-split").children(
                        h.div.class("omni-left-col").children(
                          omniData.isEmpty
                            ? (() => {
                                const indexed = omniData.entries.map((entry, idx) => ({ entry, idx }));
                                const inboxRows = indexed.filter(({ entry }) => entry.section === "Inbox");
                                const studyRows = indexed.filter(({ entry }) => entry.section !== "Inbox");
                                const renderIndexRows = (items: ReadonlyArray<{ readonly entry: OmniEntry; readonly idx: number }>) =>
                                  h.div.class("omni-action-list").children(
                                    ...items.map(({ entry, idx }) =>
                                      h.div
                                        .key(entry.id)
                                        .ref(OmniRowRef.at(idx))
                                        .class(
                                          "omni-action-row",
                                          idx === model.omniIndex && "is-active",
                                          entry.tone && `tone-${entry.tone}`,
                                        )
                                        .attr("role", "button")
                                        .on("pointerenter", () => Msg.OmniHoverAt({ index: idx }))
                                        .on("click", Msg.OmniConfirmAt({ index: idx }))
                                        .children(
                                          h.span.class("omni-action-lead").children(
                                            entry.icon
                                              ? h.span
                                                  .class("omni-action-ico", entry.tone && `tone-${entry.tone}`)
                                                  .children(icon(h, I[entry.icon], 15))
                                              : null,
                                            h.span.class("omni-action-title").children(entry.title),
                                            entry.badge
                                              ? h.span
                                                  .class("omni-badge", `kind-${entry.kind}`, entry.tone && `tone-${entry.tone}`)
                                                  .children(entry.badge)
                                              : null,
                                          ),
                                          entry.meta || entry.shortcut
                                            ? h.span.class("omni-cta-right").children(
                                                entry.meta
                                                  ? h.span
                                                      .class("omni-action-count", entry.tone && `tone-${entry.tone}`)
                                                      .children(entry.meta)
                                                  : null,
                                                entry.shortcut
                                                  ? h.kbd.class("omni-kbd-hint").children(entry.shortcut)
                                                  : null,
                                              )
                                            : null,
                                        ),
                                    ),
                                  );
                                return h.div.class("omni-launch").children(
                                  model.savedViews.length > 0
                                    ? h.div.class("omni-section").children(
                                        h.div.class("omni-section-head").children(
                                          h.div.class("omni-section-lbl").children("Saved views"),
                                        ),
                                        h.div.class("omni-saved-list").children(
                                          ...model.savedViews.map((v) =>
                                            h.div.key(`osv:${v.id}`).class("omni-saved-row").children(
                                              h.button
                                                .class("omni-saved-pick")
                                                .attr("type", "button")
                                                .attr("title", `Run query: ${v.query}`)
                                                .on("click", Msg.OmniSetQuery({ query: v.query }))
                                                .children(
                                                  icon(h, I.bookmarkFill, 12),
                                                  h.span.class("omni-saved-name").children(v.name),
                                                  h.code.class("omni-saved-query").children(v.query),
                                                ),
                                              h.button
                                                .class("omni-saved-raw")
                                                .attr("type", "button")
                                                .attr("title", `Open '${v.name}' in Raw editor`)
                                                .on("click", Msg.OpenSavedViewInRaw({ id: v.id }))
                                                .children("Raw"),
                                              h.button
                                                .class("omni-saved-del")
                                                .attr("type", "button")
                                                .attr("title", `Remove saved view '${v.name}'`)
                                                .attr("aria-label", `Remove saved view ${v.name}`)
                                                .on("click", Msg.OmniDeleteSavedView({ id: v.id }))
                                                .children("×"),
                                            ),
                                          ),
                                        ),
                                      )
                                    : null,
                                  model.omniHistory.length > 0
                                    ? h.div.class("omni-section").children(
                                        h.div.class("omni-section-head").children(
                                          h.div.class("omni-section-lbl").children("Recent"),
                                          h.button
                                            .class("omni-section-clear")
                                            .attr("type", "button")
                                            .attr("aria-label", "Clear recent searches")
                                            .attr("title", "Clear recent searches")
                                            .on("click", Msg.OmniClearHistory())
                                            .children(icon(h, I.trash, 13)),
                                        ),
                                        h.div.class("omni-chip-strip").children(
                                          ...model.omniHistory.slice(0, 6).map((q) =>
                                            h.button
                                              .key(`oh:${q}`)
                                              .class("pick-chip is-recent")
                                              .attr("type", "button")
                                              .attr("title", `Re-run search: ${q}`)
                                              .on("click", Msg.OmniSetQuery({ query: q }))
                                              .children(q),
                                          ),
                                        ),
                                      )
                                    : null,
                                  inboxRows.length > 0
                                    ? h.div.class("omni-section is-flush").children(
                                        h.div.class("omni-section-lbl").children("Inbox"),
                                        renderIndexRows(inboxRows),
                                      )
                                    : null,
                                  h.div.class("omni-section is-flush").children(
                                    h.div.class("omni-section-lbl").children("Study"),
                                    renderIndexRows(studyRows),
                                  ),
                                  allTags.length > 0
                                    ? h.div.class("omni-section").children(
                                        h.div.class("omni-section-lbl").children("Tags"),
                                        h.div.class("omni-chip-strip").children(
                                          ...allTags.slice(0, 6).map(({ tag }) =>
                                            h.button
                                              .key(tag)
                                              .class("pick-chip")
                                              .attr("type", "button")
                                              .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${tag}` }))
                                              .children(tag),
                                          ),
                                        ),
                                      )
                                    : null,
                                );
                              })()
                            : null,

                          omniData.queryGuide
                            ? h.div.class("omni-guide", omniData.queryGuide.tone === "typing" && "is-typing").children(
                                h.div.class("omni-guide-head").children(
                                  icon(h, I.info, 15),
                                  h.span.class("omni-guide-msg").children(omniData.queryGuide.message),
                                ),
                                omniData.queryGuide.chips.length > 0 || omniData.queryGuide.showFilterTip
                                  ? h.div.class("omni-guide-chips").children(
                                      ...omniData.queryGuide.chips.map((chip, ci) =>
                                        h.button
                                          .key(`qgc:${ci}:${chip.query}`)
                                          .class("omni-guide-chip", ci === 0 && "is-primary")
                                          .attr("type", "button")
                                          .attr("title", `Use query: ${chip.query}`)
                                          .on("click", Msg.OmniSetQuery({ query: chip.query }))
                                          .children(chip.label),
                                      ),
                                      omniData.queryGuide.showFilterTip
                                        ? h.button
                                            .key("qgc:filter")
                                            .class("omni-guide-chip is-filter")
                                            .attr("type", "button")
                                            .on("click", Msg.OmniToggleFilterPicker())
                                            .children(icon(h, I.filter, 12), "Filter")
                                        : null,
                                    )
                                  : null,
                              )
                            : null,

                          !omniData.isEmpty && (!omniData.queryGuide || omniData.entries.length > 0)
                            ? (() => {
                                const first = omniData.entries[0];
                                const hasHeroCta =
                                  !omniData.isCommandMode &&
                                  Boolean(first) &&
                                  first.kind !== "result" &&
                                  first.section !== "Commands" &&
                                  !first.id.startsWith("strongs:");
                                const hero = hasHeroCta ? first : null;
                                const listEntries = hasHeroCta ? omniData.entries.slice(1) : omniData.entries;
                                const listOffset = hasHeroCta ? 1 : 0;
                                const showList =
                                  listEntries.length > 0 ||
                                  omniData.resultCount > 0 ||
                                  (!omniData.queryGuide && omniData.entries.length === 0);
                                return h.div.class("omni-results-body").children(
                                  hero
                                    ? h.div.class("omni-hero-wrap").children(
                                        h.div
                                          .key(hero.id)
                                          .ref(OmniRowRef.at(0))
                                          .class("omni-hero", model.omniIndex === 0 && "is-active", hero.tone && `tone-${hero.tone}`)
                                          .attr("role", "button")
                                          .on("pointerenter", () => Msg.OmniHoverAt({ index: 0 }))
                                          .on("click", Msg.OmniConfirmAt({ index: 0 }))
                                          .children(
                                            h.div.class("omni-row-main").children(
                                              h.div.class("omni-row-top").children(
                                                hero.icon
                                                  ? h.span
                                                      .class("omni-action-ico", hero.tone && `tone-${hero.tone}`)
                                                      .children(icon(h, I[hero.icon], 15))
                                                  : null,
                                                hero.badge
                                                  ? h.span
                                                      .class("omni-badge", `kind-${hero.kind}`, hero.tone && `tone-${hero.tone}`)
                                                      .children(hero.badge)
                                                  : null,
                                                h.span
                                                  .class("omni-hero-title")
                                                  .children(
                                                    ...renderOmniText(
                                                      h,
                                                      hero.title,
                                                      hero.kind === "action" ? null : omniHighlightSpec,
                                                      `ot:${hero.id}`,
                                                    ),
                                                  ),
                                                hero.blame
                                                  ? blamePill(
                                                      h,
                                                      hero.blame,
                                                      hero.sourceLine,
                                                      hero.sourceLine !== undefined && isUnverifiedAi(hero.blame)
                                                        ? endLineByLine.get(hero.sourceLine)
                                                        : undefined,
                                                      hero.sourceFile,
                                                      isEditableSourceFile(model.layers, hero.sourceFile),
                                                    )
                                                  : null,
                                              ),
                                              hero.subtitle || hero.meta
                                                ? h.div
                                                    .class("omni-hero-sub", hero.kind === "query" && "is-mono")
                                                    .children(
                                                      ...(hero.subtitle
                                                        ? renderOmniTextWithAtRefs(
                                                            h,
                                                            hero.isVerse
                                                              ? makeKwicSnippet(hero.subtitle, omniHighlightSpec)
                                                              : hero.subtitle,
                                                            hero.kind === "action" ? null : omniHighlightSpec,
                                                            `osub:${hero.id}`,
                                                          )
                                                        : []),
                                                      hero.meta ? h.span.class("omni-hero-meta").children(hero.meta) : null,
                                                    )
                                                : null,
                                            ),
                                            hero.shortcut
                                              ? h.span.class("omni-hero-right").children(
                                                  h.kbd.class("omni-kbd-hint").children(hero.shortcut),
                                                )
                                              : null,
                                          ),
                                      )
                                    : null,
                                  showList
                                    ? (() => {
                                        const distinctSections = new Set(
                                          listEntries.map((e) => e.section).filter((s): s is string => Boolean(s)),
                                        );
                                        const showAutoSections =
                                          !omniData.isGrouped &&
                                          (omniData.isCommandMode || distinctSections.size > 1);
                                        const sectionCounts = new Map<string, number>();
                                        if (showAutoSections) {
                                          for (const e of listEntries) {
                                            if (!e.section) continue;
                                            sectionCounts.set(e.section, (sectionCounts.get(e.section) ?? 0) + 1);
                                          }
                                        }
                                        return h.div.class("omni-list").children(
                                          omniData.resultCount > 0 && !showAutoSections
                                            ? h.div.class("omni-res-count").children(
                                                `${omniData.resultCount} match${omniData.resultCount === 1 ? "" : "es"}`,
                                              )
                                            : null,
                                          !omniData.queryGuide && omniData.entries.length === 0
                                            ? h.div.class("omni-empty").children(
                                                omniData.isCommandMode
                                                  ? "No matching commands. Try > engrave, > theme, > export, or > sync."
                                                  : "No matches. Try 'ps 51 1', 'grace in romans', '> commands', or click Filter.",
                                              )
                                            : null,
                                          ...listEntries.flatMap((entry, i) => {
                                            const idx = i + listOffset;
                                            const prevGroup = i > 0 ? listEntries[i - 1].groupKey : undefined;
                                            const prevSection = i > 0 ? listEntries[i - 1].section : undefined;
                                            const groupHeader =
                                              omniData.isGrouped && entry.groupKey && entry.groupKey !== prevGroup
                                                ? [
                                                    h.div
                                                      .key(`og:${entry.groupKey}:${idx}`)
                                                      .class("omni-group-head")
                                                      .children(
                                                        /^(human|source|group):/i.test(entry.groupKey)
                                                          ? formatActorDisplay(entry.groupKey)
                                                          : entry.groupKey,
                                                      ),
                                                  ]
                                                : showAutoSections && entry.section && entry.section !== prevSection
                                                  ? [
                                                      h.div
                                                        .key(`os:${entry.section}:${idx}`)
                                                        .class("omni-group-head")
                                                        .children(
                                                          entry.section,
                                                          h.span.class("omni-group-count").children(
                                                            String(
                                                              entry.section === "Verses" && omniData.resultCount > (sectionCounts.get(entry.section) ?? 0)
                                                                ? omniData.resultCount
                                                                : (sectionCounts.get(entry.section) ?? 0),
                                                            ),
                                                          ),
                                                        ),
                                                    ]
                                                  : [];

                                            const snippetText =
                                              entry.subtitle && entry.isVerse
                                                ? makeKwicSnippet(entry.subtitle, omniHighlightSpec)
                                                : entry.subtitle;

                                            return [
                                              ...groupHeader,
                                              h.div
                                                .key(entry.id)
                                                .ref(OmniRowRef.at(idx))
                                                .class(
                                                  "omni-row",
                                                  entry.compact && "is-compact",
                                                  entry.isVerse && "is-verse",
                                                  idx === model.omniIndex && "is-active",
                                                )
                                                .on("pointerenter", () => Msg.OmniHoverAt({ index: idx }))
                                                .on("click", Msg.OmniConfirmAt({ index: idx }))
                                                .children(
                                                  h.div.class("omni-row-main").children(
                                                    h.div.class("omni-row-top").children(
                                                      entry.icon && entry.kind !== "result"
                                                        ? h.span
                                                            .class("omni-row-ico", entry.tone && `tone-${entry.tone}`)
                                                            .children(icon(h, I[entry.icon], 13))
                                                        : null,
                                                      entry.badge && !entry.compact
                                                        ? h.span
                                                            .class("omni-badge", `kind-${entry.kind}`, entry.tone && `tone-${entry.tone}`)
                                                            .children(entry.badge)
                                                        : null,
                                                      h.span
                                                        .class("omni-title", entry.isVerse && "is-ref")
                                                        .children(
                                                          ...renderOmniText(
                                                            h,
                                                            entry.title,
                                                            entry.kind === "action" ? null : omniHighlightSpec,
                                                            `ot:${entry.id}`,
                                                          ),
                                                        ),
                                                      entry.titleMeta
                                                        ? h.span
                                                            .class("omni-title-meta")
                                                            .children(
                                                              ...renderOmniText(
                                                                h,
                                                                entry.titleMeta,
                                                                omniHighlightSpec,
                                                                `otm:${entry.id}`,
                                                              ),
                                                            )
                                                        : null,
                                                      entry.titleLemma
                                                        ? h.span
                                                            .class("omni-title-lemma")
                                                            .children(entry.titleLemma)
                                                        : null,
                                                      entry.blame
                                                        ? blamePill(
                                                            h,
                                                            entry.blame,
                                                            entry.sourceLine,
                                                            entry.sourceLine !== undefined && isUnverifiedAi(entry.blame)
                                                              ? endLineByLine.get(entry.sourceLine)
                                                              : undefined,
                                                            entry.sourceFile,
                                                            isEditableSourceFile(model.layers, entry.sourceFile),
                                                          )
                                                        : null,
                                                    ),
                                                    snippetText && !entry.compact
                                                      ? h.div
                                                          .class("omni-sub")
                                                          .children(
                                                            ...renderOmniTextWithAtRefs(
                                                              h,
                                                              snippetText,
                                                              entry.kind === "action" ? null : omniHighlightSpec,
                                                              `osub:${entry.id}`,
                                                            ),
                                                          )
                                                      : null,
                                                    entry.contextHint
                                                      ? h.div
                                                          .class("omni-ctx-hint", entry.contextHint.isAi && "is-ai")
                                                          .children(
                                                            h.span.class("omni-ctx-lbl").children(entry.contextHint.label),
                                                            h.span.class("omni-ctx-txt").children(entry.contextHint.text),
                                                          )
                                                      : null,
                                                    entry.strongs && entry.strongs.length > 0
                                                      ? h.div.class("omni-strongs").children(
                                                          ...entry.strongs.slice(0, 3).map((code) => {
                                                            const s = STRONGS_BY_CODE.get(code);
                                                            return h.span
                                                              .key(`os:${entry.id}:${code}`)
                                                              .class("omni-strongs-pill")
                                                              .children(s ? `${code} ${s.translit}` : code);
                                                          }),
                                                        )
                                                      : null,
                                                  ),
                                                  entry.meta || entry.shortcut
                                                    ? h.span.class("omni-row-right").children(
                                                        entry.meta
                                                          ? h.span.class("omni-row-meta").children(entry.meta)
                                                          : null,
                                                        entry.shortcut
                                                          ? h.kbd.class("omni-kbd-hint").children(entry.shortcut)
                                                          : null,
                                                      )
                                                    : null,
                                                ),
                                            ];
                                          }),
                                        );
                                      })()
                                    : null,
                                );
                              })()
                            : null,
                        ),
                        renderOmniPreviewPane(h, model, omniData, doc, tools, omniCompletions.length > 0),
                      )
                    : null,
                ),
            )
        : null
  );
}
