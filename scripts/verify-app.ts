import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Effect } from "effect";
import { View } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";
import { App, resolveDockPos, resolveNearestDockEdge } from "../src/App";
import { collectPrimaryProposals, orderTriageQueue } from "../src/app/triage-modal";
import {
  collectLinkedNotesForPair,
  collectPassageTags,
  strongsAnchorWordForSelection,
  summarizeNoteSnippet,
  xrefLinkNotePrefill,
} from "../src/app/passage-modal";
import { formatNoteVerseBadge, groupChapterBlocksIntoSections } from "../src/app/reader-inline";
import {
  computeEditorIntelliSense,
  computeScriptDrawerState,
  lineStartOffset,
  mapCursorAcrossFormat,
  resolveRawRefPreview,
} from "../src/app/script-drawer";
import { buildOmniEntries } from "../src/app/omnibox";
import { rawEditorHistory } from "../src/app/script-find-mc";
import {
  chainUrlAtTextOffset,
  CodeRowCache,
  refAtTextOffset,
  renderCodeHighlightLayer,
  urlAtTextOffset,
} from "../src/app/script-overlay";
import { routeBibleChainUrl } from "../src/core/bible";
import {
  activeHumanActor,
  CHAPTER_SLIDE_DURATION_MS,
  chaptersForPendingConvert,
  effectiveRawChapter,
  getDerivedWorkspace,
  graphUrlForModel,
  isReaderViewActive,
  resolveModelSplitLayout,
  splitTextWithUrls,
} from "../src/app/def";
import {
  clampSplitRatio,
  resolveSplitLayout,
  splitRatioForDividerX,
  supportsSplit,
} from "../src/app/split-layout";
import { PRESETS } from "../src/core/presets";
import { checkScrollPosition } from "../src/app/gestures";
import {
  formatLibraryQualityLabel,
  formatLibraryQualityTitle,
  matchesLibraryPackQuery,
  setCachedLibraryCatalog,
  sortLibraryPacksWithStarred,
} from "../src/core/leaf-library";
import { listSelectableAnnotations } from "../src/core/leaf-merge";
import {
  buildLibraryReaderHref,
  findLibraryPackById,
  formatLibraryCounts,
  FULL_PACK_BOOK_CODE,
  fullWorkOptionLabel,
  groupLoadedSpaces,
  LIBRARY_CATEGORIES,
  mergeBuiltInLenses,
  parseIncomingLibraryLink,
  pickDefaultBookForPack,
  resolvePackSelection,
  type LibraryCatalog,
  type LibraryPack,
} from "../src/core/leaf-library";
import { CURATED_LENS_PACKS, CURATED_LENS_SOURCES } from "../src/core/curated-lenses.generated";
import { applyAllGuideFixes, applyGuideFix, applyInlineInputToSource, guideDocumentDiagnostics } from "../src/core/guide";
import { ensureStudyTools } from "../src/study-tools-loader";
import { summarizeDiffHunks } from "../src/core/diff";
import { findAllMatches, replaceAllMatches, replaceMatchAt } from "../src/core/find-replace";
import { pickStaleSearchResult, type LastScopeSearchResult } from "../src/core/search-client";
import type { WasmSearchResponse } from "../src/core/wasm-bridge";
import {
  addCursorVertical,
  addNextOccurrence,
  applyDeleteLines,
  applyDuplicateLines,
  applyInsertLine,
  applyMoveLines,
  applyMultiDelete,
  applyMultiEnter,
  applyMultiIndent,
  applyMultiInsert,
  applyMultiMoveLines,
  applyToggleLineComment,
  buildLineCursorMap,
  copyMultiCursorText,
  EditorHistory,
  moveMultiCursors,
  selectAllOccurrences,
  splitSelectionIntoLineEnds,
  toggleCursorAtOffset,
} from "../src/core/multi-cursor";
import { formatDocument } from "../src/core/format";
import { routeBibleUrl } from "../src/core/bible";
import { splitNoteEmphasis, tokenizeNoteBodyLine, tokenizeScript } from "../src/core/highlight";
import { tokenizeNoteInline } from "../src/engrave/layout";
import { decodeIlpackRaw } from "../src/core/ilpack";
import { seedCachedBackupDiff } from "../src/storage";
import {
  buildScopeSelectOptions,
  buildVerseContextHint,
  cleanStrongsGloss,
  describeQuickRule,
  extractPositiveHasKinds,
  isUnverifiedAi,
  makeKwicSnippet,
  parseArrowClause,
  parseEnumClause,
  replaceClauseInQuery,
  translitToTag,
} from "../src/core/omnibox-clauses";
import { extractOmniHighlightSpec } from "../src/core/omniHighlight";
import { parseDocument, stampStatementLineDateInSource, todayIsoDate } from "../src/core/parser";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { demoStudyProvider, LOADED_CHAPTERS } from "../src/demo-provider";

let assertions = 0;

function assert(cond: unknown, msg: string): void {
  assertions++;
  if (!cond) throw new Error(`APP CHECK FAIL: ${msg}`);
}

await initInterleafWasm();

// ---------------------------------------------------------------------------
// 1. Pure omnibox clause & rule helpers (`src/core/omnibox-clauses.ts`)
// ---------------------------------------------------------------------------

const scopes = buildScopeSelectOptions(["ROM.8", "PSA.51"], ["GEN.1"]);
assert(scopes[0]?.value === "GEN.1", "extra scope should be prepended");
assert(scopes.some((s) => s.value === "OT"), "scopes should include OT");
assert(scopes.some((s) => s.value === "ROM"), "scopes should include loaded book ROM");

const arrow1 = parseArrowClause("nt -> ot", LOADED_CHAPTERS);
assert(arrow1 !== null && arrow1.lhs === "NT" && arrow1.arrow === "->" && arrow1.rhs === "OT" && !arrow1.leadingOnly, "parseArrowClause canonicalizes NT -> OT");

const arrowLead = parseArrowClause("<-> ISA.53", LOADED_CHAPTERS);
assert(arrowLead !== null && arrowLead.leadingOnly && arrowLead.lhs === "*" && arrowLead.arrow === "<->" && arrowLead.rhs === "ISA.53", "parseArrowClause supports leading-only arrows");

assert(parseArrowClause("not an arrow", LOADED_CHAPTERS) === null, "parseArrowClause rejects non-arrows");

const sampleLeaf = `title "Clause Test"
v11n eng
by human:dylan
date 2026-12-17

@ROM.8.1
  mark gold #grace
  note "No condemnation in Christ" #assurance
  xref -> ISA.53.5 [rel fulfills, by ai:claude-sonnet-4]
  read 2026-12-17 [plan "Church 2026"]

chain "Grace Thread" [rel fulfills]
  ROM.8.1 -> ISA.53.5
`;
const doc = parseDocument(sampleLeaf);
const enumCtx = {
  doc,
  allTags: [
    { tag: "#grace", count: 1 },
    { tag: "#assurance", count: 1 },
  ],
  allPlans: ["Church 2026"],
  activeActor: "human:dylan",
  provider: demoStudyProvider,
};

const hasNote = parseEnumClause("has note", enumCtx);
assert(hasNote?.field === "has" && hasNote.prefixLabel === "has" && hasNote.value === "note", "parseEnumClause parses `has note`");

const hasQuestion = parseEnumClause("has question", enumCtx);
assert(hasQuestion?.field === "has" && hasQuestion.prefixLabel === "has" && hasQuestion.value === "question", "parseEnumClause parses `has question`");

const hasNoRead = parseEnumClause("has no read", enumCtx);
assert(hasNoRead?.field === "has" && hasNoRead.prefixLabel === "has no" && hasNoRead.op === "no" && hasNoRead.value === "read", "parseEnumClause parses `has no read`");

const notHasAi = parseEnumClause("not has ai", enumCtx);
assert(notHasAi?.prefixLabel === "not has" && notHasAi.value === "ai", "parseEnumClause parses `not has ai`");

const styleClause = parseEnumClause("style = gold", enumCtx);
assert(styleClause?.field === "style" && styleClause.value === "gold" && styleClause.options.some((o) => o.value === "blue"), "parseEnumClause parses style");

const byClause = parseEnumClause("by = ai:claude-sonnet-4", enumCtx);
assert(byClause?.field === "by" && byClause.options.some((o) => o.value === "ai:claude-sonnet-4"), "parseEnumClause includes document actors");

const strongsClause = parseEnumClause("strongs = G5485", enumCtx);
assert(strongsClause?.field === "strongs" && strongsClause.value === "G5485", "parseEnumClause parses Strong's");

assert(parseEnumClause("style = gold and tag = #grace", enumCtx) === null, "parseEnumClause rejects compound clauses");

const replaced = replaceClauseInQuery("verses where ref in OT and has note", "ref in ot", "ref in NT");
assert(replaced.next === "verses where ref in NT and has note" && replaced.insertStart === 13, "replaceClauseInQuery replaces case-insensitively");

const posHas = extractPositiveHasKinds("verses where has note and has no read and not has ai and has (mark, xref)");
assert(posHas.join(",") === "note,mark,xref", `expected positive has kinds note,mark,xref, got ${posHas.join(",")}`);

const noteHint = buildVerseContextHint("ROM.8.1", ["note"], doc.artifacts, doc.chains);
assert(noteHint?.label === "note" && noteHint.text.includes("No condemnation"), "buildVerseContextHint returns note hint");

const qDoc = parseDocument(`by human:dylan\n@ROM.8.1\n  note:\n    - Forensic acquittal.\n    - Why does Paul open ch. 8 with a courtroom verdict?\n`);
const qHint = buildVerseContextHint("ROM.8.1", ["question"], qDoc.artifacts, qDoc.chains);
assert(qHint?.label === "question" && qHint.text === "Why does Paul open ch. 8 with a courtroom verdict?", `buildVerseContextHint returns question line hint, got ${JSON.stringify(qHint)}`);

const aiHint = buildVerseContextHint("ROM.8.1", ["unverified"], doc.artifacts, doc.chains);
assert(aiHint?.isAi === true && aiHint.label === "proposed xref", `expected proposed xref AI hint, got ${JSON.stringify(aiHint)}`);

const chainHint = buildVerseContextHint("ROM.8.1", ["chain"], doc.artifacts, doc.chains);
assert(chainHint?.label === "chain" && chainHint.text === "Grace Thread", "buildVerseContextHint returns chain hint");

assert(isUnverifiedAi({ by: "ai:claude", actorKind: "ai", status: "proposed", verifiedBy: null }), "unverified AI detected");
assert(!isUnverifiedAi({ by: "ai:claude", actorKind: "ai", status: "verified", verifiedBy: "human:dylan" }), "verified AI is not unverified");
assert(translitToTag("cháris") === "#charis", "translitToTag strips diacritics");
assert(cleanStrongsGloss("vvv, grace, favor", "fallback") === "grace, favor", "cleanStrongsGloss drops filler tokens");

const longVerse =
  "Therefore there is now no condemnation for those who are in Christ Jesus, because through Christ Jesus the law of the Spirit who gives life has set you free from the law of sin and death.";
const kwic = makeKwicSnippet(longVerse, extractOmniHighlightSpec("law of sin"), 80);
assert(kwic.startsWith("…") && kwic.toLowerCase().includes("law of sin"), `makeKwicSnippet should center around match, got: ${kwic}`);

const strongsRule = describeQuickRule(
  { mode: "strongs", strongsCode: "G5485", phrase: null, scope: "book" },
  "ROM.8.1",
  "BSB",
  demoStudyProvider,
);
assert(
  strongsRule !== null &&
    strongsRule.where === "ref in ROM and strongs = G5485" &&
    strongsRule.bookCode === "ROM" &&
    typeof strongsRule.definitionText === "string" &&
    strongsRule.definitionText.toLowerCase().includes("graciousness") &&
    typeof strongsRule.derivationText === "string" &&
    strongsRule.derivationText.includes("G5463") &&
    strongsRule.rootLinks.some((r) => r.code === "G5463"),
  `unexpected Strong's quick rule: ${JSON.stringify(strongsRule)}`,
);

const phraseRule = describeQuickRule(
  { mode: "phrase", strongsCode: null, phrase: "condemnation", scope: "chapter" },
  "ROM.8.1",
  "BSB",
  demoStudyProvider,
);
assert(
  phraseRule !== null && phraseRule.where === 'ref in ROM.8 and text contains "condemnation"' && phraseRule.matchCount >= 1,
  `unexpected phrase quick rule: ${JSON.stringify(phraseRule)}`,
);

// ---------------------------------------------------------------------------
// 2. Headless `App` state-transition characterization tests
// ---------------------------------------------------------------------------

const booted = App.init({});
assert(booted.model.currentChapter === "ROM.8" && booted.model.openPanel === "none", "App.init boots at ROM.8 with panels closed");

type AppModel = typeof booted.model;
const step = (model: AppModel, msg: Parameters<typeof App.update>[1]) => App.update(model, msg, {});

// Open Omnibox, type a chapter query ("Psalm 51"), confirm via OmniConfirm:
// verifies $.combine clears omniInput + closes panel + resets isDragging/inlineDraft + records omniHistory
let m: AppModel = { ...booted.model, isDragging: true, inlineDraft: "stale draft" };
m = step(m, { _tag: "TogglePanel", panel: "omni" }).model;
assert(m.openPanel === "omni", "TogglePanel opens omnibox");
m = step(m, { _tag: "OmniInput", value: "Psalm 51", cursor: 8 }).model;
const afterJump = step(m, { _tag: "OmniConfirm" });
assert(afterJump.model.openPanel === "none", "OmniConfirm on chapter closes omnibox");
assert(afterJump.model.currentChapter === "PSA.51", `OmniConfirm should jump to PSA.51, got ${afterJump.model.currentChapter}`);
assert(afterJump.model.omniInput === "", "OmniConfirm clears omniInput");
assert(afterJump.model.isDragging === false && afterJump.model.inlineDraft === "", "SelectChapter via OmniConfirm resets drag & inline draft");
assert(afterJump.model.omniHistory.includes("Psalm 51"), "OmniConfirm records history");
assert(
  afterJump.model.navBackStack.length === 1 && afterJump.model.navBackStack[0].chapter === "ROM.8",
  "Jumping to Psalm 51 pushes origin ROM.8 onto navBackStack",
);

// Wiki-link / ref jump from ROM.8.1 -> ISA.53.5 -> NavBack returns cleanly to origin ROM.8.1
let navM = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
navM = step(navM, { _tag: "JumpToRef", ref: "ISA.53.5" }).model;
assert(navM.currentChapter === "ISA.53" && navM.navBackStack.length === 1, "JumpToRef pushes origin");
assert(navM.navBackStack[0].ref === "ROM.8.1", "Origin preserves specific verse ref ROM.8.1");
assert(
  navM.arrivalSpotlightVerses.length === 1 && navM.arrivalSpotlightVerses[0] === "ISA.53.5",
  "JumpToRef activates arrival spotlight on landed verse",
);
// Scrolling does not clear Spotlight; only tap/click (`ClearArrivalSpotlight`) or navigation does
navM = step(navM, { _tag: "ScrollViewportChanged", chapter: "ISA.53", pillHidden: true }).model;
assert(navM.arrivalSpotlightVerses.length === 1, "Scrolling must not dismiss active spotlight");
navM = step(navM, { _tag: "ClearArrivalSpotlight" }).model;
assert(navM.arrivalSpotlightVerses.length === 0, "ClearArrivalSpotlight dismisses spotlight on tap/click");

// Range ref jump spotlights every verse in range; chapter-only jump does not dim
let rangeSpot = step(booted.model, { _tag: "JumpToRef", ref: "ROM.8.1-2" }).model;
assert(
  rangeSpot.arrivalSpotlightVerses.join(",") === "ROM.8.1,ROM.8.2",
  `Range jump should spotlight all verses in range, got ${rangeSpot.arrivalSpotlightVerses.join(",")}`,
);
rangeSpot = step(rangeSpot, { _tag: "ClearSelection" }).model;
assert(rangeSpot.arrivalSpotlightVerses.length === 0, "User selection clear immediately cancels spotlight");
const chapOnlyJump = step(booted.model, { _tag: "JumpToRef", ref: "ROM.8" }).model;
assert(chapOnlyJump.arrivalSpotlightVerses.length === 0, "Chapter-only jump must not activate spotlight");

navM = step(navM, { _tag: "NavBack" }).model;
assert(navM.currentChapter === "ROM.8" && navM.navBackStack.length === 0 && navM.navForwardStack.length === 1, "NavBack restores origin and records forward entry");
assert(
  navM.arrivalSpotlightVerses.length === 1 && navM.arrivalSpotlightVerses[0] === "ROM.8.1",
  "NavBack to specific verse activates arrival spotlight on origin verse",
);
navM = step(navM, { _tag: "NavForward" }).model;
assert(navM.currentChapter === "ISA.53" && navM.navBackStack.length === 1, "NavForward replays jump");
assert(
  navM.arrivalSpotlightVerses.length === 1 && navM.arrivalSpotlightVerses[0] === "ISA.53.5",
  "NavForward to specific verse activates arrival spotlight",
);

// OmniConfirmAt executes top entry cleanly (opens Triage when proposals exist, or runs query/action)
m = step(afterJump.model, { _tag: "TogglePanel", panel: "omni" }).model;
const afterSetQ = step(m, { _tag: "OmniConfirmAt", index: 0 });
assert(
  afterSetQ.model.openPanel === "omni" ||
    afterSetQ.model.openPanel === "none" ||
    afterSetQ.model.openPanel === "triage",
  "OmniConfirmAt executes top entry cleanly",
);

// OpenPasteImport from Omnibox opens script/source with pasteImportOpen: true
m = step(afterJump.model, { _tag: "TogglePanel", panel: "omni" }).model;
m = step(m, { _tag: "OmniInput", value: "paste", cursor: 5 }).model;
const pasteRes = step(m, { _tag: "OpenPasteImport" });
assert(
  pasteRes.model.openPanel === "script" && pasteRes.model.scriptTab === "source" && pasteRes.model.pasteImportOpen,
  "OpenPasteImport opens script source with paste composer open",
);

// Selection -> QuickMark -> StartBlankStudy -> OpenShareModal / CloseShareModal
m = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
assert(m.selAnchor === "ROM.8.1" && m.selFocus === "ROM.8.1", "OpenVerseDock selects verse");
const marked = step(m, { _tag: "QuickMark", style: "gold" });
assert(marked.model.source.includes("mark gold"), "QuickMark appends mark to source");
assert(marked.commands.length >= 1, "QuickMark emits persistence command");

const blanked = step(marked.model, { _tag: "StartBlankStudy" });
assert(blanked.model.presetId === "saved" && blanked.model.layers.length === 0, "StartBlankStudy creates blank study");

// Sharing with zero notes automatically assumes the user wants to engrave a verse/passage (default Vermilion)
const blankShare = step(blanked.model, { _tag: "OpenShareModal", scope: "chapter" });
assert(
  blankShare.model.engraveOpen &&
    !blankShare.model.shareModalOpen &&
    blankShare.model.engraveMode === "passage" &&
    blankShare.model.engraveTheme === "vermilion",
  "OpenShareModal with zero notes opens Engraver in passage mode on Vermilion",
);
const changedPassage = step(blankShare.model, { _tag: "SetEngravePassageRef", ref: "ROM.8.1-2" }).model;
assert(
  changedPassage.engraveMode === "passage" && changedPassage.engravePassageRef === "ROM.8.1-2",
  "SetEngravePassageRef updates passage selection",
);
const startedNotes = step(changedPassage, { _tag: "StartChapterNote", ref: changedPassage.currentChapter, prefill: "" }).model;
assert(
  !startedNotes.engraveOpen && startedNotes.selAnchor === changedPassage.currentChapter,
  "StartChapterNote from Engraver CTA closes Engraver and opens chapter note composer",
);

// Explicit Read-only link tab (forceLink) or sharing with notes opens the Read-only link modal
const shared = step(blanked.model, { _tag: "OpenShareModal", scope: "chapter", forceLink: true });
assert(shared.model.shareModalOpen && shared.model.shareScope === "chapter" && shared.model.shareBuilding, "OpenShareModal(forceLink) opens & starts build");
assert(
  shared.model.shareQuery === `artifacts where ref in ${blanked.model.currentChapter}`,
  "OpenShareModal preloads shareQuery with the current chapter query",
);
const sharedQueryTab = step(shared.model, { _tag: "SetShareScope", scope: "query" });
assert(
  sharedQueryTab.model.shareScope === "query" &&
    sharedQueryTab.model.shareQuery === `artifacts where ref in ${blanked.model.currentChapter}`,
  "Switching to Query tab keeps the preloaded chapter query",
);
const closedShare = step(shared.model, { _tag: "CloseShareModal" });
assert(!closedShare.model.shareModalOpen, "CloseShareModal closes modal");

// Inline Note Engraver Studio transitions (default Vermilion, chapter <-> note <-> passage, theme, shape)
let eng = step(booted.model, { _tag: "OpenEngraver", mode: "chapter", chapter: "ROM.8" }).model;
assert(
  eng.engraveOpen && eng.engraveMode === "chapter" && eng.engraveChapter === "ROM.8" && eng.engraveTheme === "vermilion",
  "OpenEngraver opens chapter notes studio defaulting to Vermilion",
);
eng = step(eng, { _tag: "SetEngraveTheme", theme: "paper" }).model;
assert(eng.engraveTheme === "paper", "SetEngraveTheme switches to Paper");
eng = step(eng, { _tag: "SetEngraveShape", shape: "fit" }).model;
assert(eng.engraveShape === "fit", "SetEngraveShape switches to Fit study sheet");
eng = step(eng, { _tag: "SetEngraveMode", mode: "passage" }).model;
assert(eng.engraveMode === "passage", "SetEngraveMode switches to Passage");
eng = step(eng, { _tag: "SetEngraveMode", mode: "note" }).model;
assert(eng.engraveMode === "note", "SetEngraveMode switches to One note");
eng = step(eng, { _tag: "ToggleEngraveFlag", flag: "showTags" }).model;
assert(eng.engraveShowTags === false, "ToggleEngraveFlag toggles content option");
const closedEng = step(eng, { _tag: "CloseEngraver" }).model;
assert(!closedEng.engraveOpen, "CloseEngraver closes studio modal");

// Full-page Reader / Raw mode & Book -> Chapter picker transitions
let rawModel = step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model;
assert(rawModel.viewMode === "raw" && rawModel.openPanel === "none", "SetViewMode(raw) switches main canvas to raw .leaf");
const rawAllModel = step(booted.model, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model;
assert(
  rawAllModel.viewMode === "raw" && rawAllModel.scriptScope === "all" && rawAllModel.openPanel === "none",
  "SetViewMode(raw, scope: all) opens full-file unscoped Raw view immediately",
);
rawModel = step(rawModel, { _tag: "SelectChapter", chapter: "JHN.3" }).model;
assert(rawModel.viewMode === "raw" && rawModel.currentChapter === "JHN.3", "SelectChapter preserves Raw view mode");
const controlsOverRaw = step(rawModel, { _tag: "TogglePanel", panel: "script" }).model;
assert(controlsOverRaw.openPanel === "script" && controlsOverRaw.viewMode === "raw", "Opening Study Controls keeps Raw mode active underneath");
const backToRaw = step(controlsOverRaw, { _tag: "SetViewMode", mode: "raw" }).model;
assert(backToRaw.viewMode === "raw" && backToRaw.openPanel === "none", "SetViewMode(raw) closes Controls popover");
const directAll = step(backToRaw, { _tag: "SetScriptScope", scope: "all" }).model;
assert(
  directAll.scriptScope === "all" && directAll.openPanel === "none",
  "SetScriptScope(all) switches to All in one tap",
);
const directChapter = step(directAll, { _tag: "SetScriptScope", scope: "chapter" }).model;
assert(
  directChapter.scriptScope === "chapter" && directChapter.openPanel === "none",
  "SetScriptScope(chapter) switches back to Chapter in one tap",
);
const bookScoped = step(directChapter, { _tag: "SetScriptScope", scope: "book" }).model;
assert(
  bookScoped.scriptScope === "book" && bookScoped.openPanel === "none",
  "SetScriptScope(book) keeps book scope engine support intact",
);
const bookEdited = step(bookScoped, {
  _tag: "EditorInput",
  value: '@ROM\n  note "Book-level study note"\n',
  cursor: 34,
}).model;
assert(
  bookEdited.source.includes("Book-level study note") && bookEdited.source.includes("@PSA.51.1"),
  "Editing inside book scope splices cleanly without disturbing other books",
);
const orderedRecentStep = step(backToRaw, { _tag: "ApplyOrder", mode: "recent" });
const orderedRecent = orderedRecentStep.model;
assert(
  orderedRecent.orderMode === "recent" && orderedRecent.openPanel === "none",
  "ApplyOrder(recent) updates orderMode immediately",
);
assert(
  orderedRecent.scriptScope === "all",
  "ApplyOrder auto-switches from empty chapter scope to All so sort change is immediately visible",
);
assert(
  orderedRecent.editorCursor === orderedRecent.source.length && orderedRecent.source.endsWith("\n"),
  "ApplyOrder(recent) jumps cursor to the next line at the bottom of the file",
);
const orderedChrono = step(orderedRecent, { _tag: "ApplyOrder", mode: "chronological" }).model;
assert(
  orderedChrono.orderMode === "chronological" &&
    orderedChrono.source !== orderedRecent.source &&
    orderedChrono.editorCursor === 0,
  "ApplyOrder synchronously reorders source between recent and chronological and resets cursor to top for oldest",
);
const formattedKeptOrder = step(orderedChrono, { _tag: "FormatSource" }).model;
assert(
  formattedKeptOrder.orderMode === "chronological" &&
    formattedKeptOrder.source === orderedChrono.source &&
    formattedKeptOrder.rawFormatNotice === "Already formatted (indentation & order)",
  "FormatSource formats cleanly while preserving active orderMode and surfaces Already formatted notice",
);
const cleanRawWs = getDerivedWorkspace(
  formattedKeptOrder.source,
  formattedKeptOrder.layers,
  formattedKeptOrder.translation,
  formattedKeptOrder.primaryEnabled,
  formattedKeptOrder.visibleChapters,
);
assert(
  !computeScriptDrawerState(formattedKeptOrder, cleanRawWs, "2026-12-19", null).needsCanonicalFormat,
  "Formatted raw script reports needsCanonicalFormat=false (collapsed disabled icon)",
);
const messySrc = "by human:dylan\n@rom.8.1\n    mark gold\n";
const messyGoldOffset = messySrc.indexOf("gold");
const messyForFormat = { ...orderedChrono, source: messySrc, editorCursor: messyGoldOffset };
const messyRawWs = getDerivedWorkspace(
  messyForFormat.source,
  messyForFormat.layers,
  messyForFormat.translation,
  messyForFormat.primaryEnabled,
  messyForFormat.visibleChapters,
);
assert(
  computeScriptDrawerState(messyForFormat, messyRawWs, "2026-12-19", null).needsCanonicalFormat,
  "Messy raw script reports needsCanonicalFormat=true (expanded tinted Format button)",
);
const formattedDirty = step(messyForFormat, { _tag: "FormatSource" }).model;
assert(
  formattedDirty.source.includes("@ROM.8.1\n  mark gold") &&
    formattedDirty.rawFormatNotice === "Formatted indentation & order",
  "FormatSource normalizes messy indentation/anchors and surfaces Formatted notice",
);
assert(
  formattedDirty.editorCursor === formattedDirty.source.indexOf("gold") &&
    formattedDirty.editorCursor > 0 &&
    formattedDirty.editorCursor < formattedDirty.source.length,
  "FormatSource preserves cursor position on the edited token instead of jumping to top or bottom",
);
assert(
  mapCursorAcrossFormat("by human:dylan\n@rom.8.1\n    mark gold\n", messyGoldOffset, "by human:dylan\n\n@ROM.8.1\n  mark gold\n") ===
    "by human:dylan\n\n@ROM.8.1\n  mark gold\n".indexOf("gold"),
  "mapCursorAcrossFormat tracks line shifts and indentation deltas accurately",
);
const postFormatWs = getDerivedWorkspace(
  formattedDirty.source,
  formattedDirty.layers,
  formattedDirty.translation,
  formattedDirty.primaryEnabled,
  formattedDirty.visibleChapters,
);
assert(
  !computeScriptDrawerState(formattedDirty, postFormatWs, "2026-12-19", null).needsCanonicalFormat,
  "Post-FormatSource raw script clears needsCanonicalFormat back to false",
);
const emptyRefDraft = {
  ...formattedDirty,
  source: `${formattedDirty.source.trimEnd()}\n\n@ROM.8.2\n`,
};
const emptyRefWs = getDerivedWorkspace(
  emptyRefDraft.source,
  emptyRefDraft.layers,
  emptyRefDraft.translation,
  emptyRefDraft.primaryEnabled,
  emptyRefDraft.visibleChapters,
);
assert(
  !computeScriptDrawerState(emptyRefDraft, emptyRefWs, "2026-12-19", null).needsCanonicalFormat,
  "Empty in-progress @REF block preserves lines and does not spuriously mark needsCanonicalFormat=true",
);
const clearedFmtNotice = step(formattedDirty, { _tag: "ClearRawFormatNotice" }).model;
assert(clearedFmtNotice.rawFormatNotice === null, "ClearRawFormatNotice dismisses the format notice");
const orderedCanon = step(formattedKeptOrder, { _tag: "ApplyOrder", mode: "canonical" }).model;
assert(
  orderedCanon.orderMode === "canonical" &&
    orderedCanon.source.indexOf("@PSA.51.1") < orderedCanon.source.indexOf("@ROM.8"),
  "ApplyOrder(canonical) sorts in Bible order",
);
const backToReader = step(backToRaw, { _tag: "SetViewMode", mode: "reader" }).model;
assert(backToReader.viewMode === "reader" && backToReader.openPanel === "none", "SetViewMode(reader) returns to Reader and closes order popover");

// Web IntelliSense: auto-trigger vs prose silence, manual Ctrl+Space, arrow nav, accept & chaining
const loadedTools = await ensureStudyTools();
const noteProse = "@DEU.26.7-9\n  note: #route-bible [date 2026-09-01]\n    - God understands our sufferings, ";
const noteProseIs = computeEditorIntelliSense(
  noteProse,
  noteProse.length,
  "BSB",
  { currentChapter: "DEU.26", tags: [], plans: [], activeActor: "human:dylan" },
  "all",
  "2026-12-18",
  loadedTools,
  false,
);
assert(noteProseIs.items.length === 0, "IntelliSense stays silent on commas inside multi-line note: prose");

const noteInProse = "@DEU.26.7-9\n  note:\n    -- This likely manifests in ";
const noteInProseIs = computeEditorIntelliSense(
  noteInProse,
  noteInProse.length,
  "BSB",
  { currentChapter: "DEU.26", tags: [], plans: [], activeActor: "human:dylan" },
  "all",
  "2026-12-18",
  loadedTools,
  false,
);
assert(noteInProseIs.items.length === 0, "IntelliSense stays silent on the word 'in' inside multi-line note: prose");

const noteWl = "@DEU.26.7-9\n  note:\n    - See [[ROM";
const noteWlIs = computeEditorIntelliSense(
  noteWl,
  noteWl.length,
  "BSB",
  { currentChapter: "DEU.26", tags: [], plans: [], activeActor: "human:dylan" },
  "all",
  "2026-12-18",
  loadedTools,
  false,
);
assert(noteWlIs.items.some((i) => i.label.startsWith("ROM")), "IntelliSense triggers inline [[REF]] inside multi-line note: prose");

let isModel = step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model;
isModel = step(isModel, { _tag: "SetScriptScope", scope: "all" }).model;
isModel = step(isModel, { _tag: "EditorInput", value: "", cursor: 0 }).model;
assert(!isModel.editorCompleteOpen, "IntelliSense stays closed on empty column-0 line");

isModel = step(isModel, { _tag: "EditorCompleteTrigger" }).model;
assert(isModel.editorCompleteOpen && isModel.editorCompleteManual, "Ctrl+Space manually opens IntelliSense on blank line");

isModel = step(isModel, { _tag: "EditorCompleteMove", delta: 1 }).model;
assert(isModel.editorCompleteIndex === 1, "ArrowDown advances IntelliSense selection");

isModel = step(isModel, { _tag: "EditorCompleteClose" }).model;
assert(!isModel.editorCompleteOpen && !isModel.editorCompleteManual, "Escape closes IntelliSense");

isModel = step(isModel, { _tag: "EditorInput", value: "Haggai 1", cursor: 8 }).model;
assert(
  isModel.editorCompleteOpen && !isModel.editorCompleteManual,
  "Typing bare grab-bcv `Haggai 1` at col 0 auto-opens IntelliSense",
);
isModel = step(isModel, { _tag: "EditorCompleteAccept", index: 0 }).model;
assert(
  isModel.source === "@HAG.1\n  " && isModel.editorCompleteOpen,
  "Accepting grab-bcv rec swaps `Haggai 1` inline to `@HAG.1\\n  ` and chains into statement IntelliSense",
);

// Pressing Enter after typing `@ROM.8.1` while anchor IntelliSense IS open accepts `ROM.8.1\n  ` AND chains straight into statement IntelliSense in one Enter
isModel = step(isModel, { _tag: "EditorInput", value: "@ROM.8.1", cursor: 8 }).model;
assert(
  isModel.editorCompleteOpen,
  "Typing `@ROM.8.1` opens anchor IntelliSense with exact `ROM.8.1` ranked first",
);
isModel = step(isModel, { _tag: "EditorCompleteAccept", index: 0 }).model;
assert(
  isModel.source === "@ROM.8.1\n  " &&
    isModel.editorCursor === 11 &&
    isModel.editorCompleteOpen &&
    JSON.stringify(App.view(isModel, {})).includes("Inside @ROM.8.1"),
  "Pressing Enter while `@ROM.8.1` IntelliSense is open inserts `@ROM.8.1\\n  ` and immediately shows Inside @ROM.8.1 statement recommendations",
);

// Pressing Enter after typing `@ROM.8.39` (exact single match -> popup suppressed) OR `@HAG.1.1` with popup closed smart-indents 2 spaces AND opens statement IntelliSense immediately
isModel = step(isModel, { _tag: "EditorInput", value: "@ROM.8.39", cursor: 9 }).model;
assert(!isModel.editorCompleteOpen, "Exact single-match `@ROM.8.39` suppresses redundant anchor popup");
isModel = step(isModel, { _tag: "EditorNewline", selStart: 9, selEnd: 9 }).model;
assert(
  isModel.source === "@ROM.8.39\n  " &&
    isModel.editorCursor === 12 &&
    isModel.editorCompleteOpen &&
    JSON.stringify(App.view(isModel, {})).includes("Inside @ROM.8.39"),
  "Pressing Enter after `@ROM.8.39` smart-indents and opens Inside @ROM.8.39 statement recommendations",
);

// Pressing Enter after typing `@HAG.1.1` smart-indents 2 spaces AND opens statement IntelliSense immediately
isModel = step(isModel, { _tag: "EditorInput", value: "@HAG.1.1", cursor: 8 }).model;
isModel = step(isModel, { _tag: "EditorNewline", selStart: 8, selEnd: 8 }).model;
assert(
  isModel.source === "@HAG.1.1\n  " &&
    isModel.editorCursor === 11 &&
    isModel.editorCompleteOpen &&
    JSON.stringify(App.view(isModel, {})).includes("Inside @HAG.1.1"),
  "Pressing Enter after an empty @REF smart-indents and opens Inside @REF IntelliSense recommendations",
);

// Even at column 0 directly beneath an empty `@HAG.1.1\n|` (e.g. after backspacing or clicking), IntelliSense opens & auto-indents
isModel = step(isModel, { _tag: "EditorInput", value: "@HAG.1.1\n", cursor: 9 }).model;
assert(
  isModel.editorCompleteOpen && JSON.stringify(App.view(isModel, {})).includes("Inside @HAG.1.1"),
  "Empty column-0 line directly beneath @REF auto-opens statement IntelliSense",
);
isModel = step(isModel, { _tag: "EditorCursorMoved", cursor: 4 }).model;
assert(!isModel.editorCompleteOpen, "Moving cursor onto @REF header line closes body IntelliSense");
isModel = step(isModel, { _tag: "EditorCursorMoved", cursor: 9 }).model;
assert(
  isModel.editorCompleteOpen,
  "Moving cursor onto the empty line beneath an empty @REF opens statement IntelliSense",
);
isModel = step(isModel, { _tag: "EditorCompleteAccept", index: 0 }).model;
assert(
  isModel.source === "@HAG.1.1\n  mark " && isModel.editorCompleteOpen,
  "Accepting statement IntelliSense on col-0 empty @REF auto-indents `  mark ` and chains to highlight styles",
);

// Outdenting from `note:` body (`    |`) via Shift+Tab -> `  |` opens sibling statement IntelliSense,
// while Enter inside `note:` prose stays quiet and Enter after `  mark gold` opens sibling statements!
const afterNoteProse = "@HAG.1\n  note: [date 2026-12-21]\n    Testing";
isModel = step(isModel, { _tag: "EditorInput", value: afterNoteProse, cursor: afterNoteProse.length }).model;
isModel = step(isModel, { _tag: "EditorNewline", selStart: afterNoteProse.length, selEnd: afterNoteProse.length }).model;
assert(
  isModel.source === `${afterNoteProse}\n    ` && !isModel.editorCompleteOpen,
  "Pressing Enter after note body line keeps 4-space indent and stays quiet for prose",
);
isModel = step(isModel, {
  _tag: "EditorIndent",
  outdent: true,
  selStart: isModel.editorCursor,
  selEnd: isModel.editorCursor,
}).model;
assert(
  isModel.source === `${afterNoteProse}\n  ` &&
    isModel.editorCompleteOpen &&
    JSON.stringify(App.view(isModel, {})).includes("Inside @HAG.1"),
  "Pressing Shift+Tab out of note: body to 2-space indent immediately opens Inside @HAG.1 statement IntelliSense",
);
const afterMarkStmt = "@HAG.1\n  mark gold [date 2026-12-21]";
isModel = step(isModel, { _tag: "EditorInput", value: afterMarkStmt, cursor: afterMarkStmt.length }).model;
isModel = step(isModel, { _tag: "EditorNewline", selStart: afterMarkStmt.length, selEnd: afterMarkStmt.length }).model;
assert(
  isModel.source === `${afterMarkStmt}\n  ` &&
    isModel.editorCompleteOpen &&
    JSON.stringify(App.view(isModel, {})).includes("Inside @HAG.1"),
  "Pressing Enter after a statement line inside @REF opens sibling statement IntelliSense",
);

isModel = step(isModel, { _tag: "EditorInput", value: "@ROM.8.1\n  ma", cursor: 13 }).model;
assert(isModel.editorCompleteOpen && !isModel.editorCompleteManual, "Typing `ma` inside @REF block auto-opens IntelliSense");

isModel = step(isModel, { _tag: "EditorCompleteAccept", index: 0 }).model;
assert(
  isModel.source.includes("@ROM.8.1\n  mark ") && isModel.editorCompleteOpen,
  "Accepting `mark` inserts `mark ` and chains directly into highlight style IntelliSense",
);

isModel = step(isModel, { _tag: "EditorFocusChanged", focused: false }).model;
assert(!isModel.editorCompleteOpen, "Blurring Raw editor closes IntelliSense");

const blurredStep = step({ ...isModel, editorFocused: true }, { _tag: "EditorBlur" });
assert(
  !blurredStep.model.editorFocused && !blurredStep.model.editorCompleteOpen && blurredStep.commands.length === 1,
  "Pressing Escape in focused Raw script blurs textarea so R toggles back to Reader",
);

// Double-Esc from RAW opens Reader (single Esc blurs and arms; second Esc within 500ms opens Reader)
const escBase = step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model;
const esc1 = step({ ...escBase, editorFocused: true }, { _tag: "RawEscape", nowMs: 1000 });
assert(
  esc1.model.viewMode === "raw" && !esc1.model.editorFocused && esc1.commands.length === 1,
  "First Esc in focused Raw blurs textarea and stays in Raw",
);
const esc2 = step(esc1.model, { _tag: "RawEscape", nowMs: 1300 });
assert(
  esc2.model.viewMode === "reader" && !esc2.model.editorFocused,
  "Second Esc within 500ms in Raw switches back to Reader",
);
const escSlow1 = step(escBase, { _tag: "RawEscape", nowMs: 2000 });
const escSlow2 = step(escSlow1.model, { _tag: "RawEscape", nowMs: 2600 });
assert(
  escSlow2.model.viewMode === "raw",
  "Second Esc after >500ms stays in Raw",
);
const escReset1 = step(escBase, { _tag: "RawEscape", nowMs: 4000 });
assert(escReset1.model.viewMode === "raw", "Fresh Esc after >500ms stays in Raw");
const escResetMid = step(escReset1.model, { _tag: "EditorCompleteClose" }).model;
const escReset2 = step(escResetMid, { _tag: "RawEscape", nowMs: 4200 });
assert(
  escReset2.model.viewMode === "raw",
  "Dismissing IntelliSense resets the Raw double-Esc timer",
);
const escFind1 = step(escBase, { _tag: "RawEscape", nowMs: 6000 });
const escFindMid = step(escFind1.model, { _tag: "CloseScriptFind" }).model;
const escFind2 = step(escFindMid, { _tag: "RawEscape", nowMs: 6200 });
assert(
  escFind2.model.viewMode === "raw",
  "Closing Raw Find resets the Raw double-Esc timer",
);
const escInput1 = step(escBase, { _tag: "RawEscape", nowMs: 8000 });
const escInputMid = step(escInput1.model, { _tag: "EditorInput", value: escBase.source, cursor: 0 }).model;
const escInput2 = step(escInputMid, { _tag: "RawEscape", nowMs: 8200 });
assert(
  escInput2.model.viewMode === "raw",
  "Typing in Raw resets the Raw double-Esc timer",
);
const escInput3 = step(escInput2.model, { _tag: "RawEscape", nowMs: 8400 });
assert(
  escInput3.model.viewMode === "reader",
  "Two consecutive Esc presses after reset switch from Raw to Reader",
);

// Notes `/` inline composer IntelliSense: slash palette, chained /mark -> style -> phrase, /link -> [[|]], prose silence
let notesModel = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
notesModel = step(notesModel, { _tag: "InlineOpenSlash" }).model;
assert(notesModel.inlineDraft === "/" && notesModel.inlineCompleteOpen, "InlineOpenSlash opens `/` IntelliSense");
notesModel = step(notesModel, { _tag: "InlineCompleteAccept", index: 0 }).model;
assert(
  notesModel.inlineDraft === "mark " && notesModel.inlineCompleteOpen,
  "Accepting `/mark` inserts `mark ` and chains directly into highlight style IntelliSense",
);
notesModel = step(notesModel, { _tag: "InlineCompleteAccept", index: 0 }).model;
assert(
  notesModel.inlineDraft === "mark gold " && notesModel.inlineCompleteOpen,
  "Accepting `gold` chains into verse phrase IntelliSense",
);
notesModel = step(notesModel, {
  _tag: "InlineInput",
  value: "God understands our sufferings, in different ways",
  cursor: 49,
}).model;
assert(!notesModel.inlineCompleteOpen, "Plain prose in Notes composer never auto-triggers IntelliSense");
notesModel = step(notesModel, { _tag: "InlineCompleteTrigger" }).model;
assert(
  notesModel.inlineCompleteOpen && notesModel.inlineCompleteManual,
  "Ctrl+Space in Notes composer opens manual inline IntelliSense",
);
notesModel = step(notesModel, { _tag: "InlineInput", value: "/li", cursor: 3 }).model;
notesModel = step(notesModel, { _tag: "InlineCompleteAccept", index: 0 }).model;
assert(
  notesModel.inlineDraft === "[[]] " && notesModel.inlineCursor === 2 && notesModel.inlineCompleteOpen,
  "Accepting `/link` places caret inside [[|]] and chains into passage ref IntelliSense",
);
notesModel = step(notesModel, { _tag: "InlineInput", value: "Echoes Mat 6:33", cursor: 15 }).model;
assert(notesModel.inlineCompleteOpen, "Typing grab-bcv ref in Notes prose auto-opens inline swap IntelliSense");
notesModel = step(notesModel, { _tag: "InlineCompleteAccept", index: 0 }).model;
assert(
  notesModel.inlineDraft === "Echoes [[MAT.6.33]] ",
  "Accepting grab-bcv rec in Notes prose swaps `Mat 6:33` inline to `[[MAT.6.33]] `",
);
notesModel = step(notesModel, { _tag: "InlineInput", value: "Echoes Rom 8:1", cursor: 14 }).model;
assert(notesModel.inlineCompleteOpen, "Typing Rom 8:1 in Notes prose opens link + Quote expansion IntelliSense");
notesModel = step(notesModel, { _tag: "InlineCompleteAccept", index: 1 }).model;
assert(
  notesModel.inlineDraft.startsWith("Echoes “") && notesModel.inlineDraft.includes("no condemnation") && notesModel.inlineDraft.endsWith("([[ROM.8.1]]) "),
  `Accepting Quote expansion inserts full Scripture quote inline (got: ${notesModel.inlineDraft})`,
);

let chapPick = step(backToReader, { _tag: "TogglePanel", panel: "chapter" }).model;
assert(chapPick.openPanel === "chapter" && chapPick.chapterPickerBook === null, "Chapter picker opens at Book grid");
chapPick = step(chapPick, { _tag: "PickChapterBook", book: "ROM" }).model;
assert(chapPick.chapterPickerBook === "ROM", "PickChapterBook switches to book's chapter grid");
chapPick = step(chapPick, { _tag: "SelectChapter", chapter: "ROM.8" }).model;
assert(chapPick.openPanel === "none" && chapPick.chapterPickerBook === null && chapPick.currentChapter === "ROM.8", "Selecting a chapter closes picker and resets book selection");

// Script drawer & Sync/History slice transitions
let sModel = step(booted.model, { _tag: "TogglePanel", panel: "script" }).model;
assert(sModel.openPanel === "script", "TogglePanel opens script drawer");
sModel = step(sModel, { _tag: "SetScriptTab", tab: "history" }).model;
assert(sModel.scriptTab === "history" && sModel.openPanel === "script", "SetScriptTab switches to history");
sModel = step(sModel, { _tag: "ClosePanels" }).model;
assert(sModel.openPanel === "none", "ClosePanels returns to Reader");
sModel = step(sModel, { _tag: "SetScriptTab", tab: "source" }).model;
assert(sModel.openPanel === "script" && sModel.scriptTab === "source", "SetScriptTab(source) opens raw source directly from Reader");
sModel = step(sModel, { _tag: "SetScriptTab", tab: "history" }).model;
sModel = step(sModel, { _tag: "ToggleExportsSection" }).model;
assert(sModel.exportsSectionOpen === true, "ToggleExportsSection opens Local folder section");
const pickedRepoStep = step(
  { ...sModel, accountUserId: "u_test", ghOAuthStep: "picking_repo" },
  { _tag: "GitHubSelectBackupRepo", fullName: "dpshde/bible-study", branch: "main" },
);
assert(pickedRepoStep.model.coldBackupBusy === true && pickedRepoStep.model.ghOAuthStep === "connecting", "GitHubSelectBackupRepo immediately starts automatic backup setup");
const cancelledPicker = step(
  { ...sModel, ghOAuthStep: "picking_repo" },
  { _tag: "GitHubCancelPicker" },
).model;
assert(cancelledPicker.ghOAuthStep === "idle", "GitHubCancelPicker closes repo picker");
const backupWithHistory = {
  ...sModel,
  accountUserId: "u_test",
  coldBackupConnected: true,
  coldBackupOwner: "dpshde",
  coldBackupRepo: "bible-study",
  coldBackupCommits: [
    {
      sha: "abcdef1234567",
      shortSha: "abcdef1",
      parentSha: "0123456789abc",
      message: "Mark Rom 8:28 (gold)",
      author: "dpshde",
      timestampSec: 1797400000,
      htmlUrl: "https://github.com/dpshde/bible-study/commit/abcdef1234567",
    },
  ],
};
const expandedBackup = step(backupWithHistory, {
  _tag: "ToggleBackupCommitDiff",
  sha: "abcdef1234567",
  parentSha: "0123456789abc",
}).model;
assert(
  expandedBackup.expandedCommitId === "bk:abcdef1234567" && expandedBackup.coldBackupLoadingDiffSha === "abcdef1234567",
  "ToggleBackupCommitDiff expands backup entry and begins loading inline diff",
);
const loadedBackupDiff = step(expandedBackup, {
  _tag: "BackupCommitDiffLoaded",
  ok: true,
  sha: "abcdef1234567",
  error: null,
}).model;
seedCachedBackupDiff(
  "abcdef1234567",
  summarizeDiffHunks("by human:dylan\n", "by human:dylan\n\n@ROM.8.28\n  mark gold\n", 2, 120),
);
assert(
  loadedBackupDiff.coldBackupLoadingDiffSha === null && loadedBackupDiff.coldBackupDiffRev > expandedBackup.coldBackupDiffRev,
  "BackupCommitDiffLoaded clears loading state and bumps diff revision",
);
const instantExpand = step(backupWithHistory, {
  _tag: "ToggleBackupCommitDiff",
  sha: "abcdef1234567",
  parentSha: "0123456789abc",
}).model;
assert(
  instantExpand.expandedCommitId === "bk:abcdef1234567" && instantExpand.coldBackupLoadingDiffSha === null,
  "Cached backup diff expands synchronously without loading spinner",
);
// Warm collapsed + expanded History diff render (avoids first-call JIT noise), then assert median latency.
// Single-threaded synchronous render: min(wall, cpu) measures real execution cost without false-failing
// when parallel CI tasks preempt the process on shared vCPUs (matching scripts/verify-convert.ts).
App.view(backupWithHistory, {});
let renderedBackupDiff = App.view(instantExpand, {});
const diffRenderSamples: number[] = [];
for (let i = 0; i < 5; i++) {
  const tDiffStart = performance.now();
  const cpu0 = process.cpuUsage();
  renderedBackupDiff = App.view(instantExpand, {});
  const cpuDelta = process.cpuUsage(cpu0);
  const wallMs = performance.now() - tDiffStart;
  const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
  diffRenderSamples.push(Math.min(wallMs, cpuMs));
}
diffRenderSamples.sort((a, b) => a - b);
const tDiffMs = diffRenderSamples[Math.floor(diffRenderSamples.length / 2)]!;
const diffBudgetMs = process.env.CI ? 25 : 10;
assert(
  renderedBackupDiff !== null && tDiffMs < diffBudgetMs,
  `App.view renders expanded inline backup commit diff in < ${diffBudgetMs}ms median (got ${tDiffMs.toFixed(2)}ms)`,
);

// Raw .leaf editor auto-stamps [date YYYY-MM-DD] on newline while respecting hand-stamped dates and manual date deletions
{
  const rawBase = "by human:dylan\n\n@ROM.8.28\n  note \"Fresh thought\"";
  const rawStartModel = {
    ...booted.model,
    viewMode: "raw" as const,
    scriptScope: "all" as const,
    source: rawBase,
    chapterEditorDraft: null,
  };
  const withNewline = `${rawBase}\n`;
  const afterEnter = step(rawStartModel, {
    _tag: "EditorInput",
    value: withNewline,
    cursor: withNewline.length,
  }).model;
  assert(
    /note "Fresh thought" \[date \d{4}-\d{2}-\d{2}\]\n$/.test(afterEnter.source),
    `Raw EditorInput auto-stamps [date YYYY-MM-DD] on newline (got: ${JSON.stringify(afterEnter.source)})`,
  );
  assert(
    afterEnter.editorCursor === afterEnter.source.length,
    "Raw EditorInput advances cursor cleanly onto the new line after stamping date",
  );

  // Hand-stamped date is preserved untouched on Enter
  const handBase = "by human:dylan\n\n@ROM.8.28\n  note \"Old memory\" [date 2023-05-01]";
  const handModel = { ...rawStartModel, source: handBase };
  const afterHandEnter = step(handModel, {
    _tag: "EditorInput",
    value: `${handBase}\n`,
    cursor: handBase.length + 1,
  }).model;
  assert(
    afterHandEnter.source === `${handBase}\n`,
    "Raw EditorInput preserves hand-stamped [date 2023-05-01] untouched on newline",
  );

  // User override: deleting the auto-stamped date keeps the line undated even on subsequent Enter
  const stripped = "by human:dylan\n\n@ROM.8.28\n  note \"Fresh thought\"\n";
  const afterDelete = step(afterEnter, {
    _tag: "EditorInput",
    value: stripped,
    cursor: stripped.length - 1,
  }).model;
  assert(afterDelete.source === stripped, "User can delete auto-stamped date cleanly");
  const afterReEnter = step(afterDelete, {
    _tag: "EditorInput",
    value: `${stripped.slice(0, -1)}\n\n`,
    cursor: stripped.length,
  }).model;
  assert(
    !/\[date /.test(afterReEnter.source),
    "Editor remembers explicit date removal and does not re-stamp on subsequent Enter",
  );
}

// Headless SSR render sanity check of initial Reader view + all 4 view slices via App.view
const ssr = await Effect.runPromise(HtmlServer.renderToHtml(App, {}));
assert(ssr.failures.length === 0, `SSR render had failures: ${JSON.stringify(ssr.failures)}`);
assert(ssr.html.includes('class="page') && ssr.html.includes("Romans 8"), "SSR HTML renders Reader page and Romans 8");
assert(ssr.html.includes("float-pill") && ssr.html.includes("raw-fab"), "SSR HTML includes floating actions pill and quiet Reader/Raw FAB");
assert(
  ssr.html.includes("pill-capture-btn") &&
    ssr.html.includes("pill-search-btn") &&
    ssr.html.includes("pill-controls-btn") &&
    !ssr.html.includes("pill-aa-btn") &&
    !ssr.html.includes("pill-split-btn") &&
    !ssr.html.includes("pill-drag-grip"),
  "Consolidated floating pill keeps Quick note + Search + Controls + Raw FAB and omits redundant Aa/Split/Drag-grip chrome",
);

// Exercise every slice view function headless without throwing
const rawOpenModel = step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model;
const rawAllRenderModel = step(rawOpenModel, { _tag: "SetScriptScope", scope: "all" }).model;
const rawSavedViewModel = {
  ...rawOpenModel,
  scriptScope: "view" as const,
  savedViews: [
    { id: "v1", name: "Grace", query: "notes where tag = #grace" },
    { id: "v2", name: "Spirit", query: "verses where strongs = G4151" },
  ],
  activeViewId: "v1",
};
const omniOpenModel = step(booted.model, { _tag: "TogglePanel", panel: "omni" }).model;
const passageOpenModel = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
const scriptSourceModel = step(booted.model, { _tag: "TogglePanel", panel: "script" }).model;
const scriptExportModel = step(scriptSourceModel, { _tag: "SetScriptTab", tab: "export" }).model;
const scriptHistoryModel = step(scriptSourceModel, { _tag: "SetScriptTab", tab: "history" }).model;
const scriptIrModel = step(scriptSourceModel, { _tag: "SetScriptTab", tab: "ir" }).model;
const scriptSpecModel = step(scriptSourceModel, { _tag: "SetScriptTab", tab: "spec" }).model;
for (const [label, vm] of [
  ["raw-mode", rawOpenModel],
  ["raw-all-scope", rawAllRenderModel],
  ["raw-saved-view", rawSavedViewModel],
  ["omnibox", omniOpenModel],
  ["passage-modal", passageOpenModel],
  ["script-source", scriptSourceModel],
  ["script-export", scriptExportModel],
  ["script-history", scriptHistoryModel],
  ["script-ir", scriptIrModel],
  ["script-spec", scriptSpecModel],
  ["share-modal", shared.model],
  ["engrave-modal", eng],
] as const) {
  const node = App.view(vm, {});
  assert(node !== null && node !== undefined, `App.view failed for ${label}`);
}

// Verify lossless TypeScript ILPK v1 decoder against Brotli-11 web corpus pack when present
const webIlpackBr = path.join(process.cwd(), "public/data/corpus-web.ilpack.br");
if (fs.existsSync(webIlpackBr)) {
  const rawBytes = zlib.brotliDecompressSync(fs.readFileSync(webIlpackBr));
  const decoded = decodeIlpackRaw(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength));
  assert(decoded.isFull === true, "ILPK web pack must have full flag set");
  assert(decoded.verses.length === 31086, `ILPK verse count mismatch (${decoded.verses.length})`);
  assert(decoded.lexicon.length === 13282, `ILPK lexicon count mismatch (${decoded.lexicon.length})`);
  let totalAlign = 0;
  for (const pairs of Object.values(decoded.strongsWords)) totalAlign += pairs.length;
  assert(totalAlign === 263853, `ILPK Strong's alignment count mismatch (${totalAlign})`);
  const gen1 = decoded.verses.find((v) => v.ref === "GEN.1.1");
  const rev22 = decoded.verses.find((v) => v.ref === "REV.22.21");
  assert(
    gen1 && gen1.text.BSB.includes("In the beginning") && gen1.text.KJV.includes("In the beginning"),
    "ILPK GEN.1.1 BSB/KJV mismatch",
  );
  assert(
    rev22 && rev22.text.BSB.length > 10 && rev22.text.KJV.length > 10,
    "ILPK REV.22.21 BSB/KJV mismatch",
  );
  assert(
    decoded.complements["GEN.1"] && decoded.keyVerses["GEN.1"] && Object.keys(decoded.chapterHeadings).length > 1000,
    "ILPK route.bible echoes, keyVerses, or chapterHeadings missing",
  );
  assert(
    Object.keys(decoded.xrefs).length > 25_000 &&
      (decoded.xrefs["MAT.6.25"] ?? []).some(([to]) => to === "PHP.4.6"),
    `ILPK must include full-Bible TSK xrefs (got ${Object.keys(decoded.xrefs).length} verses)`,
  );
  const lazyDecoded = decodeIlpackRaw(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength), {
    lazyStrongsWords: true,
    lazyXrefs: true,
  });
  const lazyMat625 = lazyDecoded.resolveXrefs?.("MAT.6.25") ?? [];
  assert(
    lazyMat625.length === (decoded.xrefs["MAT.6.25"] ?? []).length &&
      lazyMat625.some(([to]) => to === "PHP.4.6"),
    "ILPK lazyXrefs resolver must match eager decoded xrefs losslessly",
  );
}

// Before hydrating the full Bible corpus, ConvertPreviewReady for an unhydrated book (1SA.18.5-11)
// must queue LoadBookBsb("1SA") so the Scripture preview text hydrates automatically on Web.
{
  const { convertDraftBlocksWasm: convPre } = await import("../src/core/wasm-bridge");
  const preSrc = "by human:dylan\n\n::: 1 sam 18:5-11\nSaul envied David\n:::\n";
  const preLine = parseDocument(preSrc).drafts[0]!.line;
  const preRes = convPre(preSrc, {
    activeTranslation: "BSB",
    today: todayIsoDate(),
    targetLine: preLine,
  });
  const preOut = step(
    { ...booted.model, source: preSrc, layers: [], viewMode: "raw" as const, scriptScope: "all" as const },
    {
      _tag: "ConvertPreviewReady",
      mode: "inline",
      filename: null,
      rawSource: preSrc,
      hint: "",
      keepProse: false,
      targetLine: preLine,
      draftLines: [preLine],
      draftIndex: 0,
      stepAfterApply: false,
      excludedArtifactIndices: [],
      hintOpen: false,
      draftText: preRes.focusedDraft?.text ?? "",
      anchorRef: null,
      evidenceRefs: [],
      scopedTarget: null,
      ...preRes,
    },
  );
  const preCmdJson = JSON.stringify(preOut.commands);
  assert(
    preCmdJson.includes("LoadBookBsb") && preCmdJson.includes('"1SA"'),
    `Unhydrated ConvertPreviewReady (1SA.18.5-11) must dispatch LoadBookBsb("1SA") (got: ${preCmdJson})`,
  );
}

// Verify empty-chapter starters only emit Key verse first and Echo second
const demoMod = await import("../src/demo-provider");
await demoMod.hydrateDemoProviderFromDisk();
const haggaiStarters = demoMod.getChapterNoteStarters("HAG.1");
assert(haggaiStarters.length === 2, `Expected 2 starters (Key verse + Echo), got ${haggaiStarters.length}`);
assert(
  haggaiStarters[0]?.kind === "key" && haggaiStarters[1]?.kind === "echo",
  `Expected [key, echo] order for HAG.1, got [${haggaiStarters.map((s) => s.kind).join(", ")}]`,
);

// Verify bottom pill scroll-hide & reveal transitions (downward scroll hides, scroll-up / chapter snap / panel open reveals)
assert(booted.model.pillHidden === false, "Bottom pill starts visible");
const scrolledDown = step(booted.model, {
  _tag: "ScrollViewportChanged",
  chapter: "ROM.8",
  elevated: true,
  showTitle: true,
  pillHidden: true,
}).model;
assert(scrolledDown.pillHidden === true, "Downward scroll hides bottom pill");
const nextChapSnap = step(scrolledDown, {
  _tag: "ScrollViewportChanged",
  chapter: "ROM.9",
  elevated: true,
  showTitle: false,
  pillHidden: false,
}).model;
assert(nextChapSnap.pillHidden === false && nextChapSnap.currentChapter === "ROM.9", "Crossing into next chapter reveals bottom pill");
const panelReveals = step(scrolledDown, { _tag: "TogglePanel", panel: "display" }).model;
assert(panelReveals.pillHidden === false, "Opening a panel reveals bottom pill");
const selectChapReveals = step(scrolledDown, { _tag: "SelectChapter", chapter: "GEN.1" }).model;
assert(selectChapReveals.pillHidden === false, "Selecting a chapter reveals bottom pill");
assert(
  selectChapReveals.visibleChapters.length === 2 &&
    selectChapReveals.visibleChapters[0] === "GEN.1" &&
    selectChapReveals.visibleChapters[1] === "GEN.2",
  "GEN.1 initial stream pre-buffers next chapter without a nonexistent prev chapter",
);

// Verify normal Prev/Next chapter stepping (StepChapter) & zero-CLS initial chapter stream
const rom8Base = step(booted.model, { _tag: "SelectChapter", chapter: "ROM.8" }).model;
assert(
  rom8Base.visibleChapters.length === 2 &&
    rom8Base.visibleChapters[0] === "ROM.8" &&
    rom8Base.visibleChapters[1] === "ROM.9" &&
    rom8Base.streamAnchorChapter === "ROM.8",
  "ROM.8 initial stream starts at ROM.8 (zero unhydrated prev chapter above viewport) and pre-buffers ROM.9",
);
const backDepthBeforeStep = rom8Base.navBackStack.length;
const chapSteppedNextRes = step({ ...rom8Base, pillHidden: true }, { _tag: "StepChapter", delta: 1 });
const chapSteppedNext = chapSteppedNextRes.model;
assert(
  CHAPTER_SLIDE_DURATION_MS > 0 && CHAPTER_SLIDE_DURATION_MS <= 100,
  `Chapter slide animation must stay <=100ms (got ${CHAPTER_SLIDE_DURATION_MS}ms)`,
);
assert(
  JSON.stringify(chapSteppedNextRes.commands).includes('"slide":1'),
  "StepChapter(+1) emits directional forward slide (+1) on ScrollToChapter",
);
assert(
  chapSteppedNext.currentChapter === "ROM.9" &&
    chapSteppedNext.streamAnchorChapter === "ROM.9" &&
    chapSteppedNext.visibleChapters.length === 2 &&
    chapSteppedNext.visibleChapters[0] === "ROM.9" &&
    chapSteppedNext.visibleChapters[1] === "ROM.10" &&
    chapSteppedNext.pillHidden === false &&
    chapSteppedNext.navBackStack.length === backDepthBeforeStep,
  "StepChapter(+1) turns directly to ROM.9, reveals pill, and does not spam navBackStack",
);
const chapSteppedPrevRes = step(chapSteppedNext, { _tag: "StepChapter", delta: -1 });
const chapSteppedPrev = chapSteppedPrevRes.model;
assert(
  JSON.stringify(chapSteppedPrevRes.commands).includes('"slide":-1'),
  "StepChapter(-1) emits directional backward slide (-1) on ScrollToChapter",
);
assert(
  !JSON.stringify(step(rom8Base, { _tag: "SelectChapter", chapter: "GEN.1" }).commands).includes('"slide":'),
  "Direct chapter picker SelectChapter omits directional slide",
);
assert(
  JSON.stringify(step(rom8Base, { _tag: "SelectChapter", chapter: "ROM.9", recordHistory: false, slide: 1 }).commands).includes('"slide":1'),
  "Footer Next SelectChapter emits forward slide (+1)",
);
assert(
  chapSteppedPrev.currentChapter === "ROM.8" &&
    chapSteppedPrev.visibleChapters.length === 2 &&
    chapSteppedPrev.visibleChapters[0] === "ROM.8" &&
    chapSteppedPrev.visibleChapters[1] === "ROM.9",
  "StepChapter(-1) turns cleanly back to ROM.8",
);
const clampedGen1 = step(selectChapReveals, { _tag: "StepChapter", delta: -1 }).model;
assert(clampedGen1.currentChapter === "GEN.1", "StepChapter(-1) clamps cleanly at GEN.1");
const rev22Base = step(booted.model, { _tag: "SelectChapter", chapter: "REV.22", recordHistory: false }).model;
assert(
  rev22Base.currentChapter === "REV.22" &&
    rev22Base.visibleChapters.length === 1 &&
    rev22Base.visibleChapters[0] === "REV.22",
  "REV.22 initial stream starts cleanly at REV.22 without a nonexistent next chapter",
);
assert(
  step(rev22Base, { _tag: "StepChapter", delta: 1 }).model.currentChapter === "REV.22",
  "StepChapter(+1) clamps cleanly at REV.22",
);
const rawStepped = step(
  step(rom8Base, { _tag: "SetViewMode", mode: "raw" }).model,
  { _tag: "StepChapter", delta: 1 },
).model;
assert(
  rawStepped.viewMode === "raw" && rawStepped.currentChapter === "ROM.9",
  "StepChapter preserves Raw view mode when stepping chapters",
);
const prepended = step(rom8Base, { _tag: "PrependPrevChapter" }).model;
assert(
  prepended.visibleChapters[0] === "ROM.7" &&
    prepended.visibleChapters[1] === "ROM.8" &&
    prepended.currentChapter === "ROM.8",
  "PrependPrevChapter silently prepends ROM.7 above ROM.8 without hijacking currentChapter",
);
const appended = step(prepended, { _tag: "AppendNextChapter" }).model;
assert(
  appended.visibleChapters[appended.visibleChapters.length - 1] === "ROM.10" &&
    appended.currentChapter === "ROM.8",
  "AppendNextChapter silently appends ROM.10 below ROM.9 without hijacking currentChapter",
);
const activatedReader = step({ ...rom8Base, pillHidden: true }, { _tag: "ReaderActivated" });
assert(
  activatedReader.model.pillHidden === false &&
    JSON.stringify(activatedReader.commands).includes('"chapter":"ROM.8"') &&
    JSON.stringify(activatedReader.commands).includes('"firstChapter":"ROM.8"') &&
    JSON.stringify(activatedReader.commands).includes('"toTop":true'),
  "ReaderActivated reveals the dock and aligns scroll to currentChapter on handoff from /docs or /landing",
);
const activatedRaw = step(
  { ...step(rom8Base, { _tag: "SetViewMode", mode: "raw" }).model, pillHidden: true },
  { _tag: "ReaderActivated" },
);
assert(
  activatedRaw.model.pillHidden === false && activatedRaw.commands.length === 0,
  "ReaderActivated skips chapter scroll alignment when Reader is in Raw mode",
);
{
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const fakeDataset: { ilActiveView?: string } = {};
  (globalThis as { document?: unknown }).document = {
    documentElement: { dataset: fakeDataset, scrollHeight: 2400 },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  (globalThis as { window?: unknown }).window = { scrollY: 10, innerHeight: 900 };
  try {
    assert(isReaderViewActive() === true, "isReaderViewActive defaults to true when ilActiveView is unset");
    fakeDataset.ilActiveView = "docs";
    assert(isReaderViewActive() === false, "isReaderViewActive is false while concealed behind /docs");
    assert(
      checkScrollPosition("ROM.8", ["ROM.7", "ROM.8", "ROM.9"], false, false) === undefined,
      "checkScrollPosition stays completely inert while concealed behind /docs",
    );
    fakeDataset.ilActiveView = "landing";
    assert(isReaderViewActive() === false, "isReaderViewActive is false while concealed behind /landing");
    assert(
      checkScrollPosition("ROM.8", ["ROM.7", "ROM.8", "ROM.9"], false, false) === undefined,
      "checkScrollPosition stays completely inert while concealed behind /landing",
    );
    fakeDataset.ilActiveView = "reader";
    assert(isReaderViewActive() === true, "isReaderViewActive is true once handed off to Reader");
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  }
}
assert(
  ssr.html.includes("pill-step-prev") &&
    ssr.html.includes("pill-step-next") &&
    ssr.html.includes("chapter-foot-nav") &&
    ssr.html.includes("chapter-foot-btn is-prev") &&
    ssr.html.includes("chapter-foot-btn is-next") &&
    !ssr.html.includes("chapter-edge-bar") &&
    !ssr.html.includes("chapter-prev-btn") &&
    !ssr.html.includes("prev-chapter-wrap") &&
    !ssr.html.includes("prev-chap-inline-btn"),
  "Reader renders pill prev/next chevrons and per-chapter footer nav without top-of-chapter prev chrome",
);

// Verify draggable 4-edge + continuous X/Y dock placement & SetDockEdge state transitions
assert(resolveNearestDockEdge(720, 860, 1440, 900) === "bottom", "Bottom-center resolves to bottom edge");
assert(resolveNearestDockEdge(720, 36, 1440, 900) === "top", "Top-center resolves to top edge");
assert(resolveNearestDockEdge(40, 450, 1440, 900) === "left", "Left-middle resolves to left edge");
assert(resolveNearestDockEdge(1400, 450, 1440, 900) === "right", "Right-middle resolves to right edge");
assert(resolveDockPos("bottom", 720, 860, 1440, 900, 340) === 0.5, "Center drop snaps gently to exact 0.5");
assert(resolveDockPos("bottom", 10, 860, 1440, 900, 340) === 0, "Far-left drop clamps cleanly to 0");
assert(resolveDockPos("bottom", 1430, 860, 1440, 900, 340) === 1, "Far-right drop clamps cleanly to 1");
const customXPos = resolveDockPos("bottom", 380, 860, 1440, 900, 340);
assert(customXPos > 0.15 && customXPos < 0.22, `Arbitrary X resolves continuously along bottom edge (got ${customXPos})`);
const customYPos = resolveDockPos("right", 1400, 260, 1440, 900, 316);
assert(customYPos > 0.14 && customYPos < 0.2, `Arbitrary Y resolves continuously along right edge (got ${customYPos})`);
assert(booted.model.dockEdge === "bottom" && booted.model.dockPos === 0.5, "Dock starts centered on bottom edge");
const dockedLeft = step(scrolledDown, { _tag: "SetDockEdge", edge: "left", pos: 0.22 }).model;
assert(
  dockedLeft.dockEdge === "left" && dockedLeft.dockPos === 0.22 && dockedLeft.pillHidden === false,
  "Docking to left edge at arbitrary Y updates dockEdge, dockPos, and reveals pill",
);
const dockedTop = step(dockedLeft, { _tag: "SetDockEdge", edge: "top", pos: 0.81 }).model;
assert(dockedTop.dockEdge === "top" && dockedTop.dockPos === 0.81, "Docking to top edge at arbitrary X updates dockEdge and dockPos");
assert(App.view(dockedLeft, {}) !== null, "App.view renders vertical left-docked pill cleanly");
assert(App.view(dockedTop, {}) !== null, "App.view renders top-docked pill cleanly");

// Verify VS Code-style full-script Find & Replace with Regex (author rename, capture groups, literal $, invalid regex, zero-length guard)
const authorDoc = [
  'title "Romans"',
  "v11n eng",
  "by human:reader",
  "",
  "@ROM.8.1",
  "  mark gold [by human:reader, date 2026-12-18]",
  '  note "Verified" [by ai:gemini, verified human:reader 2026-12-18]',
  '  note "Keep human:reader_archive untouched"',
].join("\n");
const wholeWordFind = findAllMatches(authorDoc, {
  query: "human:reader",
  caseSensitive: true,
  wholeWord: true,
  useRegex: false,
});
assert(wholeWordFind.error === null && wholeWordFind.matches.length === 3, `Expected 3 whole-word matches for human:reader, got ${wholeWordFind.matches.length}`);
const renamedAll = replaceAllMatches(authorDoc, "human:dylan", {
  query: "human:reader",
  caseSensitive: true,
  wholeWord: true,
  useRegex: false,
});
assert(
  renamedAll.error === null &&
    renamedAll.count === 3 &&
    renamedAll.text.includes("by human:dylan") &&
    renamedAll.text.includes("verified human:dylan 2026-12-18") &&
    renamedAll.text.includes("human:reader_archive"),
  "Whole-word author rename must replace exact occurrences and preserve human:reader_archive",
);
const regexCapture = replaceAllMatches(renamedAll.text, "by $1:$2_v2", {
  query: "by (human|ai):([a-z]+)",
  caseSensitive: true,
  wholeWord: false,
  useRegex: true,
});
assert(
  regexCapture.error === null &&
    regexCapture.count === 3 &&
    regexCapture.text.includes("by human:dylan_v2") &&
    regexCapture.text.includes("by ai:gemini_v2"),
  "Regex capture group replacement ($1/$2) must work cleanly",
);
const literalDollar = replaceAllMatches('note "price"', "$100", {
  query: "price",
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
});
assert(literalDollar.text === 'note "$100"', "Non-regex replace must preserve literal $ characters");
const singleReplace = replaceMatchAt(
  authorDoc,
  wholeWordFind.matches[0],
  "human:dylan",
  { query: "human:reader", caseSensitive: true, wholeWord: true, useRegex: false },
);
assert(
  singleReplace.error === null && singleReplace.text.includes("by human:dylan\n") && singleReplace.text.includes("[by human:reader"),
  "Single match replace must update only the active match",
);
const invalidRegex = findAllMatches(authorDoc, {
  query: "(unclosed",
  caseSensitive: false,
  wholeWord: false,
  useRegex: true,
});
assert(invalidRegex.error !== null && invalidRegex.matches.length === 0, "Invalid regex must return error without throwing");
const zeroLenRegex = findAllMatches("abc\ndef", {
  query: "^",
  caseSensitive: false,
  wholeWord: false,
  useRegex: true,
});
assert(zeroLenRegex.error === null && zeroLenRegex.matches.length === 2, "Zero-length ^ regex must match each line without hanging");

// Verify full App.update Find/Replace flow switches to full-script scope and replaces author across the document
const rawForFind = step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model;
const openedFind = step(rawForFind, { _tag: "OpenScriptFind", withReplace: true }).model;
assert(
  openedFind.findOpen === true && openedFind.findReplaceExpanded === true && openedFind.scriptScope === "all",
  "OpenScriptFind must open replace bar and switch to full-script scope",
);
const withFindQuery = step(openedFind, { _tag: "SetScriptFindQuery", value: "human:dylan" }).model;
const withReplaceVal = step(withFindQuery, { _tag: "SetScriptFindReplace", value: "human:paul" }).model;
const replacedInApp = step(withReplaceVal, { _tag: "ReplaceScriptFindAll" }).model;
assert(
  replacedInApp.source.includes("human:paul") && !replacedInApp.source.includes("human:dylan") && Boolean(replacedInApp.findNotice),
  "ReplaceScriptFindAll must rename author across entire .leaf script and report notice",
);
assert(App.view(withReplaceVal, {}) !== null, "App.view renders Raw Find & Replace widget cleanly");

// Verify passage tags (marks, phrase marks, notes, and rule auto-tags) are collected & rendered inside study-modal-body
const tagDoc = parseDocument(`title "Tag Visibility"
v11n eng
by human:dylan

@ROM.8.15
  mark underline "Abba, Father!" #adoption
  mark gold #Spirit [date 2026-12-18]
  note "Cry of the adopted child." #assurance #spirit
`);
const tagMarks = tagDoc.artifacts.filter((a) => a.kind === "mark");
const tagNotes = tagDoc.artifacts.filter((a) => a.kind === "note");
const fakeRuleMark = {
  ...tagMarks[0],
  id: "rule:pneuma",
  ruleName: "Spirit (G4151)",
  tags: ["#pneuma", "#spirit"],
};
const collectedTags = collectPassageTags(tagMarks, tagNotes, [fakeRuleMark]);
assert(
  collectedTags.map((t) => t.tag).join(",") === "#adoption,#Spirit,#assurance,#pneuma",
  `collectPassageTags should deduplicate case-insensitively and put explicit tags before auto tags (got ${collectedTags.map((t) => t.tag).join(",")})`,
);
assert(
  collectedTags.find((t) => t.tag === "#adoption")?.isAuto === false &&
    collectedTags.find((t) => t.tag === "#adoption")?.fromMark === true &&
    collectedTags.find((t) => t.tag === "#Spirit")?.isAuto === false &&
    collectedTags.find((t) => t.tag === "#Spirit")?.fromMark === true &&
    collectedTags.find((t) => t.tag === "#Spirit")?.fromNote === true &&
    collectedTags.find((t) => t.tag === "#pneuma")?.isAuto === true,
  "collectPassageTags must track mark/note/rule sources and preserve explicit priority over rule auto-tags",
);

const rom815Open = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.15" }).model;
const rom815ViewJson = JSON.stringify(App.view(rom815Open, {}));
assert(
  rom815ViewJson.includes("study-modal-body") &&
    rom815ViewJson.includes("dock-passage-tags") &&
    rom815ViewJson.includes("#adoption"),
  "Opening ROM.8.15 must display mark-only tag #adoption inside study-modal-body",
);
const markOnlySource = `${booted.model.source.trimEnd()}\n\n@ROM.8.5\n  mark gold #covenant #route-bible\n`;
const rom85Open = step({ ...booted.model, source: markOnlySource }, { _tag: "OpenVerseDock", ref: "ROM.8.5" }).model;
const rom85ViewJson = JSON.stringify(App.view(rom85Open, {}));
assert(
  rom85ViewJson.includes("dock-passage-tags") &&
    rom85ViewJson.includes("#covenant") &&
    rom85ViewJson.includes("#route-bible"),
  "Opening a verse with only a tagged mark (no note) must display #covenant and #route-bible inside study-modal-body",
);

// Verify note: prose highlighting never mis-colors English words ("and", "And", quotes) while preserving [[REF]]/@REF links
const noteProseSample = [
  "@HAG.1.11-13",
  "  note: [date 2026-12-18]",
  '    What happens between 11 and 13 that switches the Lords tone from warning and correction to saying "I am with you"? And echoes [[MAT.6.33]] and @EZR.5.1?',
  "  mark pink #motivation [date 2026-12-18]",
].join("\n");
const noteTokLines = tokenizeScript(noteProseSample);
assert(
  noteTokLines[1].some((t) => t.kind === "kw" && t.text === "note:") &&
    noteTokLines[1].some((t) => t.kind === "date" && t.text === "2026-12-18"),
  "note: header line keeps normal syntax highlighting",
);
assert(
  !noteTokLines[2].some((t) => t.kind === "op" || t.kind === "string" || t.kind === "kw") &&
    noteTokLines[2].some((t) => t.kind === "ref" && t.text === "MAT.6.33") &&
    noteTokLines[2].some((t) => t.kind === "anchor" && t.text === "@EZR.5.1"),
  "note: prose body must not highlight 'and'/'And'/quotes as syntax while preserving [[REF]] and @REF links",
);
assert(
  noteTokLines[3].some((t) => t.kind === "kw" && t.text === "mark") &&
    noteTokLines[3].some((t) => t.kind === "style-pink" && t.text === "pink"),
  "statement following note: block resumes normal syntax highlighting",
);

// Raw editor incremental rendering: per-line token memo keeps unchanged lines identical by reference
// (same tokens as a cold tokenize), and CodeRowCache reuses unchanged row nodes across keystrokes.
{
  const memoBase = `${noteProseSample}\n\n:::\nrough draft\n:::\n@ROM.8.1\n  mark gold #grace\n`;
  const memoEdited = memoBase.replace("mark gold #grace", "mark gold #grace #hope");
  const memoA = tokenizeScript(memoBase, undefined, true);
  const memoB = tokenizeScript(memoEdited, undefined, true);
  assert(
    JSON.stringify(memoB) === JSON.stringify(tokenizeScript(memoEdited)),
    "memoized tokenizeScript must produce identical tokens to a cold tokenize",
  );
  const editedIdx = memoEdited.split("\n").findIndex((l) => l.includes("#hope"));
  assert(
    memoA.every((row, i) => (i === editedIdx ? row !== memoB[i] : row === memoB[i])),
    "memoized tokenizeScript must return the identical token array for every unchanged line",
  );
  const rowCache = new CodeRowCache();
  const hh = Object.assign(Object.create(Html.tags), { text: View.text }) as Parameters<typeof renderCodeHighlightLayer>[0];
  const rowsOf = (toks: typeof memoA) =>
    View.toNode(renderCodeHighlightLayer(hh, toks, "", null, null, null, null, rowCache)) as View.Element<unknown>;
  const first = rowsOf(memoA).children;
  const second = rowsOf(memoB).children;
  assert(
    first.length === second.length &&
      first.every((node, i) => (i === editedIdx ? node !== second[i] : node === second[i])),
    "CodeRowCache must reuse every unchanged row node and rebuild only the edited row",
  );
  const inserted = tokenizeScript(memoEdited.replace("@ROM.8.1\n", "@ROM.8.1\n  read 2026-12-23\n"), undefined, true);
  const third = rowsOf(inserted).children;
  const keyOf = (n: unknown) => (n as { elementKey?: string }).elementKey;
  assert(
    keyOf(third[third.length - 1]) === keyOf(second[second.length - 1]) && third[third.length - 1] === second[second.length - 1],
    "Inserting a line keeps stable keys and nodes for unchanged trailing rows",
  );
}

// Verify WASM typo auto-conversion + canonical note: rewrite end-to-end
const typoFormatted = formatDocument(
  'By Human:dylan\n@HAG.1.2\n  Note "Push off calling?" #calling\n  hl yellow\n  -> MAT.6.33\n',
);
assert(
  typoFormatted.includes("by human:dylan") &&
    typoFormatted.includes("  note: #calling\n    Push off calling?") &&
    typoFormatted.includes("  mark gold\n") &&
    typoFormatted.includes("  xref -> MAT.6.33\n") &&
    !typoFormatted.includes('note "'),
  `WASM formatDocument must auto-convert common typos and rewrite note "..." into note: (got:\n${typoFormatted})`,
);

// Verify legacy quoted note with inner double quotes parses cleanly & formats without E018 spam
const innerQuotesSrc =
  'by human:dylan\n@MAT.6.33\n  note ""God\'s kingdom is His sovereign rule" - Frank Stagg" #route-bible [date 2026-10-12]\n';
const innerQuotesDoc = parseDocument(innerQuotesSrc);
assert(
  innerQuotesDoc.diagnostics.length === 0,
  `Legacy quoted note with inner double quotes must parse cleanly (got ${innerQuotesDoc.diagnostics.length} diagnostics)`,
);
const innerQuotesFmt = formatDocument(innerQuotesSrc);
assert(
  innerQuotesFmt.includes('  note: #route-bible [date 2026-10-12]\n    "God\'s kingdom is His sovereign rule" - Frank Stagg'),
  `formatDocument must preserve inner quotes when rewriting to note: (got:\n${innerQuotesFmt})`,
);

// Verify multiple E018 tokens on a single line collapse to one calm suggestion card
const noisyE018Src = 'by human:dylan\n@ROM.8.1\n  mark gold "grace" stray_one stray_two stray_three\n';
const noisyE018Guided = guideDocumentDiagnostics(noisyE018Src, parseDocument(noisyE018Src).diagnostics);
assert(
  noisyE018Guided.length === 1 && noisyE018Guided[0].line === 3 && noisyE018Guided[0].fixes.length === 1,
  `Multiple E018 stray tokens on one line must collapse into a single suggestion (got ${noisyE018Guided.length})`,
);

// Verify lineStartOffset, clickable JumpToScriptLine (including scope switch), and 1-at-a-time syntax suggestion pager
await ensureStudyTools();
const multiIssueSrc = [
  "by human:dylan",
  "",
  "@GEN.1.1",
  "  read 2026-99-99",
  "",
  "@ROM.8.1",
  "  mark magenta #grace",
  "  read 2026-88-88",
].join("\n");
assert(
  lineStartOffset(multiIssueSrc, 1) === 0 &&
    multiIssueSrc.slice(lineStartOffset(multiIssueSrc, 4)).startsWith("  read 2026-99-99") &&
    multiIssueSrc.slice(lineStartOffset(multiIssueSrc, 7)).startsWith("  mark magenta #grace"),
  "lineStartOffset must map 1-based line numbers to exact UTF-16 character offsets",
);
const rawWithIssues = {
  ...step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model,
  source: multiIssueSrc,
  scriptScope: "all" as const,
  chapterEditorDraft: null,
  editorFocused: false,
};
assert(
  rawWithIssues.guideShowAll === false && rawWithIssues.guideActiveIndex === 0,
  "Syntax suggestions must default to calm 1-at-a-time mode at index 0",
);
const singleTrayJson = JSON.stringify(App.view(rawWithIssues, {}));
assert(
  singleTrayJson.includes("guide-pager") &&
    singleTrayJson.includes("1 / 3") &&
    singleTrayJson.includes("Show all") &&
    singleTrayJson.includes("Jump to line 4") &&
    !singleTrayJson.includes("Jump to line 7"),
  "1-at-a-time guide tray must render pager (1 / 3), Show all toggle, and only the active suggestion's jump button",
);
const steppedNext = step(rawWithIssues, { _tag: "StepGuideSuggestion", delta: 1 }).model;
assert(steppedNext.guideActiveIndex === 1, "StepGuideSuggestion(+1) advances to suggestion 2");
const steppedPrevWrap = step(rawWithIssues, { _tag: "StepGuideSuggestion", delta: -1 }).model;
assert(steppedPrevWrap.guideActiveIndex === 2, "StepGuideSuggestion(-1) wraps cleanly from first to last suggestion");
const toggledAll = step(rawWithIssues, { _tag: "ToggleGuideShowAll" }).model;
assert(toggledAll.guideShowAll === true, "ToggleGuideShowAll expands to full list");
const allTrayJson = JSON.stringify(App.view(toggledAll, {}));
assert(
  allTrayJson.includes("One by one") &&
    allTrayJson.includes("Jump to line 4") &&
    allTrayJson.includes("Jump to line 7") &&
    allTrayJson.includes("Jump to line 8"),
  "Show all guide tray must display all suggestions with clickable line jump buttons and One by one toggle",
);
const scopedForJump = { ...rawWithIssues, currentChapter: "ROM.8", scriptScope: "chapter" as const };
const jumpedCrossScope = step(scopedForJump, { _tag: "JumpToScriptLine", line: 4 });
assert(
  jumpedCrossScope.model.scriptScope === "all" &&
    jumpedCrossScope.model.editorCursor === lineStartOffset(multiIssueSrc, 4) &&
    jumpedCrossScope.model.editorFocused === false,
  "JumpToScriptLine outside active chapter scope must switch to full file, set caret offset, and keep suggestion visible",
);

// Verify pure multi-cursor engine (`src/core/multi-cursor.ts`)
const mcSample = [
  "by human:dylan",
  "",
  "@MAT.6.33",
  "  note: #route-bible [date 2026-10-12]",
  "    Seek first the kingdom.",
  "",
  "@ROM.8.15",
  '  mark underline "Abba, Father!" [date 2026-12-01]',
  "  note:",
  "    Cry of the adopted child.",
  "",
  "@HAG.1.4",
  "  read 2026-12-18",
].join("\n");

const note1Pos = mcSample.indexOf("note: #route-bible");
const note2Pos = mcSample.indexOf("note:\n");
const toggled2 = toggleCursorAtOffset(mcSample, [], note2Pos, note1Pos, note1Pos);
assert(toggled2.length === 2 && toggled2[0].head === note1Pos && toggled2[1].head === note2Pos, "Alt+Click adds second cursor");
const toggledBack = toggleCursorAtOffset(mcSample, toggled2, note2Pos, note1Pos, note1Pos);
assert(toggledBack.length === 1 && toggledBack[0].head === note1Pos, "Alt+Click on existing cursor toggles it off");

const cmdD1 = addNextOccurrence(mcSample, [], note1Pos + 1, note1Pos + 1);
assert(cmdD1 !== null && cmdD1.cursors.length === 1 && mcSample.slice(cmdD1.cursors[0].anchor, cmdD1.cursors[0].head) === "note:", "First Cmd+D selects token under cursor");
const cmdD2 = addNextOccurrence(mcSample, cmdD1!.cursors, 0, 0);
assert(cmdD2 !== null && cmdD2.cursors.length === 2, "Second Cmd+D adds next occurrence");
const allOcc = selectAllOccurrences(mcSample, [], note1Pos + 1, note1Pos + 1);
assert(allOcc.length === 2, "Cmd+Shift+L selects all occurrences of 'note:'");

const vert2 = addCursorVertical(mcSample, [], lineStartOffset(mcSample, 4) + 2, 1);
assert(vert2.length === 2, "Alt+Cmd+Down adds cursor on line below");
const splitLines = splitSelectionIntoLineEnds(mcSample, lineStartOffset(mcSample, 8), lineStartOffset(mcSample, 10) + 5);
assert(splitLines.length === 3, "Alt+Shift+I splits multi-line selection into 3 line-end cursors");

const insRes = applyMultiInsert(mcSample, cmdD2!.cursors, "note: #kingdom");
assert(
  insRes.text.includes("  note: #kingdom #route-bible") && insRes.text.includes("  note: #kingdom\n    Cry"),
  "applyMultiInsert replaces every cursor selection simultaneously without drift",
);
const delRes = applyMultiDelete(insRes.text, insRes.cursors, "backward", "word");
assert(!delRes.text.includes("#kingdom") || !delRes.text.includes("kingdom"), "applyMultiDelete deletes word backward at every cursor");
const entRes = applyMultiEnter("  a\n  b", [{ anchor: 3, head: 3 }, { anchor: 7, head: 7 }]);
assert(entRes.text === "  a\n  \n  b\n  ", `applyMultiEnter preserves per-line indentation (got ${JSON.stringify(entRes.text)})`);
const indRes = applyMultiIndent("  a\n  b", [{ anchor: 2, head: 2 }, { anchor: 6, head: 6 }], true);
assert(indRes.text === "a\nb", "applyMultiIndent outdents every touched line");
const movedRight = moveMultiCursors("abc\ndef", [{ anchor: 0, head: 0 }, { anchor: 4, head: 4 }], "ArrowRight", { shift: true, word: false, lineBoundary: false });
assert(copyMultiCursorText("abc\ndef", movedRight) === "a\nd", "moveMultiCursors with Shift + copyMultiCursorText captures all selections");
const overlayMap = buildLineCursorMap(mcSample, cmdD2!.cursors);
assert(overlayMap.get(4)?.selections.length === 1 && overlayMap.get(9)?.carets.length === 1, "buildLineCursorMap maps multi-cursor selections and carets to exact lines");

// Verify full App.update multi-cursor + Rust WASM batch operations (tag, untag, mark, xref, stampDate, Find->SelectAll)
const rawForMc = {
  ...step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model,
  source: mcSample,
  scriptScope: "all" as const,
  chapterEditorDraft: null,
  editorCursor: lineStartOffset(mcSample, 5) + 4, // inside MAT.6.33 note prose!
};
// Alt+Click on ROM.8.15 mark line (line 8) and ROM.8.15 note prose (line 10)
const mc2 = step(rawForMc, {
  _tag: "ToggleMultiCursorAt",
  offset: lineStartOffset(mcSample, 8) + 2,
  prevAnchor: rawForMc.editorCursor,
  prevHead: rawForMc.editorCursor,
}).model;
const mc3 = step(mc2, {
  _tag: "ToggleMultiCursorAt",
  offset: lineStartOffset(mcSample, 10) + 4,
  prevAnchor: mc2.editorCursor,
  prevHead: mc2.editorCursor,
}).model;
assert(mc3.editorCursors.length === 3, "Three disparate cursors placed across notes & marks");
const mcViewJson = JSON.stringify(App.view(mc3, {}));
assert(
  mcViewJson.includes("raw-mc-bar") &&
    mcViewJson.includes("3 cursors") &&
    mcViewJson.includes("code-mc-caret") &&
    mcViewJson.includes("has-multi-cursor"),
  "Raw editor view renders Multi-Cursor Batch Bar, cursor count, and blinking multi-carets",
);
// Apply `#kingdom` tag across disparate note prose + mark line + second note prose in one Rust batch op
const mcTagged = step(mc3, { _tag: "ApplyMultiBatchOp", action: "addTag", value: "#kingdom" }).model;
assert(
  mcTagged.source.includes("  note: #route-bible #kingdom [date 2026-10-12]") &&
    mcTagged.source.includes('  mark underline "Abba, Father!" #kingdom [date 2026-12-01]') &&
    mcTagged.source.includes("  note: #kingdom\n    Cry of the adopted child.") &&
    parseDocument(mcTagged.source).diagnostics.length === 0 &&
    mcTagged.editorCursors.length === 3,
  `ApplyMultiBatchOp(addTag) must tag all 3 disparate targets cleanly and keep cursors alive (got:\n${mcTagged.source})`,
);
// Chain batch `addMark` gold across the targeted passages and verify clean parse
const mcMarked = step(mcTagged, { _tag: "ApplyMultiBatchOp", action: "addMark", value: "gold" }).model;
assert(
  mcMarked.source.includes("mark gold [date ") && parseDocument(mcMarked.source).diagnostics.length === 0,
  "ApplyMultiBatchOp(addMark) applies mark across all targeted @REF blocks cleanly",
);
// Chain batch `addXref` across targeted passages
const mcXref = step(mcMarked, { _tag: "ApplyMultiBatchOp", action: "addXref", value: "Romans 8:28" }).model;
assert(
  mcXref.source.includes("xref -> ROM.8.28") && parseDocument(mcXref.source).diagnostics.length === 0,
  "ApplyMultiBatchOp(addXref) links all targeted @REF blocks to ROM.8.28 cleanly",
);
// Verify Find -> Select all matches spawns multi-cursors directly from Find widget
const findForMc = step(
  step({ ...rawForMc, editorCursors: [] }, { _tag: "OpenScriptFind", withReplace: false }).model,
  { _tag: "SetScriptFindQuery", value: "note:" },
).model;
const fromFindMc = step(findForMc, { _tag: "MultiCursorSelectFindMatches" }).model;
assert(
  fromFindMc.editorCursors.length === 2,
  `MultiCursorSelectFindMatches must spawn cursors on all Find matches (got ${fromFindMc.editorCursors.length})`,
);
// Verify 1:1 multi-line paste across 2 cursors
const pastedMc = step(fromFindMc, { _tag: "MultiCursorPaste", text: "note: #first\nnote: #second" }).model;
assert(
  pastedMc.source.includes("  note: #first #route-bible") && pastedMc.source.includes("  note: #second\n    Cry"),
  "MultiCursorPaste with matching line count pastes line i at cursor i",
);
// Verify Esc clears multi-cursors cleanly
const clearedMc = step(pastedMc, { _tag: "ClearMultiCursors" }).model;
assert(clearedMc.editorCursors.length === 0, "ClearMultiCursors returns cleanly to single-cursor mode");

// Verify minimal Raw .leaf @ref hover Scripture glance card
const rom81Preview = resolveRawRefPreview("ROM.8.1", "BSB");
assert(
  rom81Preview !== null &&
    rom81Preview.label === "Romans 8:1" &&
    rom81Preview.verses.length === 1 &&
    rom81Preview.verses[0].text.toLowerCase().includes("condemnation"),
  "resolveRawRefPreview resolves hydrated verse text offline",
);
const rom8ChapPreview = resolveRawRefPreview("ROM.8", "BSB");
assert(
  rom8ChapPreview !== null && rom8ChapPreview.verses.length === 4 && rom8ChapPreview.remaining > 0,
  "resolveRawRefPreview caps chapter glance to 4 verses with remaining count",
);
const hovered = step(clearedMc, {
  _tag: "SetRawRefHover",
  hover: { ref: "ROM.8.1", x: 120, y: 200 },
}).model;
const hoverJson = JSON.stringify(App.view(hovered, {}));
assert(
  hoverJson.includes("raw-ref-hover-card") &&
    hoverJson.includes("Romans 8:1") &&
    hoverJson.toLowerCase().includes("condemnation"),
  "Raw workspace renders read-only Scripture glance card on @ref hover",
);
const hoverCleared = step(hovered, { _tag: "SetRawRefHover", hover: null }).model;
assert(hoverCleared.rawRefHover === null, "SetRawRefHover(null) dismisses hover card cleanly");

// Verify EditorCompleteMove & InlineCompleteMove emit ScrollActiveIntelliSenseItem and respect visible item cap
const rawForIsScroll = {
  ...step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model,
  source: "by human:dylan\n\n@ROM.8.1\n  ",
  scriptScope: "all" as const,
  chapterEditorDraft: null,
  editorCursor: "by human:dylan\n\n@ROM.8.1\n  ".length,
  editorFocused: true,
  editorCompleteOpen: true,
  editorCompleteManual: true,
  editorCompleteIndex: 0,
};
const movedIs = step(rawForIsScroll, { _tag: "EditorCompleteMove", delta: 1 });
assert(
  movedIs.model.editorCompleteIndex === 1 && movedIs.commands.length > 0,
  "EditorCompleteMove advances active item and schedules ScrollActiveIntelliSenseItem",
);

// ---------------------------------------------------------------------------
// 9. Chapter Key Verse <-> Echo Compare Pair, Dismiss/Restore & Omnibox Instant Fetch
// ---------------------------------------------------------------------------
const rom8Pair = demoMod.getChapterComparePair("ROM.8");
assert(
  rom8Pair !== null &&
    rom8Pair.anchorRef === "ROM.8.28" &&
    rom8Pair.targetRef === "GEN.50.20" &&
    rom8Pair.targetRole === "OT echo",
  `getChapterComparePair(ROM.8) must pair ROM.8.28 with GEN.50.20 (got ${JSON.stringify(rom8Pair)})`,
);
const gen1Pair = demoMod.getChapterComparePair("GEN.1");
assert(
  gen1Pair !== null &&
    gen1Pair.anchorRef === "GEN.1.1" &&
    gen1Pair.targetRef === "JHN.1.1" &&
    gen1Pair.targetRole === "NT echo",
  `getChapterComparePair(GEN.1) must pair GEN.1.1 with JHN.1.1 (got ${JSON.stringify(gen1Pair)})`,
);

// Dismissing a chapter starter shows a quiet reopen button; restoring brings the starter card back
const cleanReaderForStarter = {
  ...booted.model,
  source: "by human:dylan\n",
  currentChapter: "ROM.8",
  visibleChapters: ["ROM.8"],
  dismissedChapterStarters: [] as string[],
};
const dismissedStarter = step(cleanReaderForStarter, { _tag: "DismissChapterStarter", chapter: "ROM.8" }).model;
assert(
  dismissedStarter.dismissedChapterStarters.includes("ROM.8"),
  "DismissChapterStarter must record the dismissed chapter",
);
const dismissedViewJson = JSON.stringify(App.view(dismissedStarter, {}));
assert(
  dismissedViewJson.includes("Show key verse and echo for Romans 8") &&
    !dismissedViewJson.includes("No chapter notes yet"),
  "Dismissed chapter header must render quiet Echo reopen control while hiding the starter card",
);
const restoredStarter = step(dismissedStarter, { _tag: "RestoreChapterStarter", chapter: "ROM.8" }).model;
assert(
  !restoredStarter.dismissedChapterStarters.includes("ROM.8"),
  "RestoreChapterStarter must clear the chapter from dismissedChapterStarters",
);
const restoredViewJson = JSON.stringify(App.view(restoredStarter, {}));
assert(
  restoredViewJson.includes("No chapter notes yet"),
  "Restoring chapter starter must render the starter card again",
);

// Omnibox prefix command `echo Gen 1` while reading ROM.8 opens Genesis 1:1 <-> John 1:1 immediately on Enter
const omniOpen = step(dismissedStarter, { _tag: "TogglePanel", panel: "omni" }).model;
const omniEchoGen1 = step(omniOpen, { _tag: "OmniInput", value: "echo Gen 1", cursor: 10 }).model;
const omniEchoGen1Confirmed = step(omniEchoGen1, { _tag: "OmniConfirm" }).model;
assert(
  omniEchoGen1Confirmed.openPanel === "none" &&
    omniEchoGen1Confirmed.xrefPreview?.anchorRef === "GEN.1.1" &&
    omniEchoGen1Confirmed.xrefPreview?.targetRef === "JHN.1.1" &&
    omniEchoGen1Confirmed.xrefPreview?.targetRole === "NT echo",
  `Omnibox 'echo Gen 1' + Enter must open Genesis 1:1 <-> John 1:1 Compare directly (got ${JSON.stringify(omniEchoGen1Confirmed.xrefPreview)})`,
);

// Omnibox direct chapter ref `Gen 1` keeps Jump at index 0 and offers Compare pair at index 1
const omniDirectGen1 = step(omniOpen, { _tag: "OmniInput", value: "Gen 1", cursor: 5 }).model;
const omniDirectGen1Pair = step(omniDirectGen1, { _tag: "OmniConfirmAt", index: 1 }).model;
assert(
  omniDirectGen1Pair.xrefPreview?.anchorRef === "GEN.1.1" &&
    omniDirectGen1Pair.xrefPreview?.targetRef === "JHN.1.1",
  `Omnibox 'Gen 1' row 1 must open Genesis 1:1 <-> John 1:1 Compare (got ${JSON.stringify(omniDirectGen1Pair.xrefPreview)})`,
);

// Omnibox `echo` on current chapter (even after dismissing starter card) opens ROM.8.28 <-> GEN.50.20 at index 0 and offers restore at index 1
const omniCurrentEcho = step(omniOpen, { _tag: "OmniInput", value: "echo", cursor: 4 }).model;
const omniCurrentEchoConfirmed = step(omniCurrentEcho, { _tag: "OmniConfirm" }).model;
assert(
  omniCurrentEchoConfirmed.openPanel === "none" &&
    omniCurrentEchoConfirmed.xrefPreview?.anchorRef === "ROM.8.28" &&
    omniCurrentEchoConfirmed.xrefPreview?.targetRef === "GEN.50.20" &&
    omniCurrentEchoConfirmed.xrefPreview?.targetRole === "OT echo",
  `Omnibox 'echo' + Enter on ROM.8 must open ROM.8.28 <-> GEN.50.20 Compare (got ${JSON.stringify(omniCurrentEchoConfirmed.xrefPreview)})`,
);
const omniRestoreFromDismissed = step(omniCurrentEcho, { _tag: "OmniConfirmAt", index: 1 }).model;
assert(
  omniRestoreFromDismissed.openPanel === "none" &&
    !omniRestoreFromDismissed.dismissedChapterStarters.includes("ROM.8"),
  "Omnibox 'echo' secondary action when starter is dismissed must restore the chapter starter card and close Omnibox",
);

// Verify cross-reference link-note projection, snippet formatting, range-preserving StartChapterNote, and Compare/Xref rendering
const xrefLinkSrc = [
  'title "Xref Link Notes"',
  "v11n eng",
  "by human:dylan",
  "",
  "@ROM.8.1-2",
  "  xref -> ISA.53.5 [rel fulfills]",
  "  note:",
  "    - Forensic acquittal answers [[ISA.53.5]] where the Servant bears the penalty.",
  '  note "Unrelated reflection on peace."',
  "",
  "@ISA.53.5",
  '  note "Paul applies this directly in [[ROM.8.1]]."',
].join("\n");
const xrefLinkDoc = parseDocument(xrefLinkSrc);
const xrefLinkNotes = xrefLinkDoc.artifacts.filter((a) => a.kind === "note");
const pairedRomIsa = collectLinkedNotesForPair(xrefLinkNotes, "ROM.8.1", "ISA.53.5");
assert(
  pairedRomIsa.length === 2 &&
    pairedRomIsa[0].direction === "anchor" &&
    pairedRomIsa[1].direction === "target",
  `Expected 1 anchor + 1 target linked note between ROM.8.1 and ISA.53.5 (got ${pairedRomIsa.length})`,
);
assert(
  collectLinkedNotesForPair(xrefLinkNotes, "ROM.8.1", "JHN.3.16").length === 0,
  "Unlinked target must return 0 linked notes",
);
assert(
  xrefLinkNotePrefill("ISA.53.5") === "[[ISA.53.5]] ",
  "xrefLinkNotePrefill must format canonical inline link with trailing space",
);
assert(
  summarizeNoteSnippet("  - Answers [[ISA.53.5]] directly.\n  - Second line.") ===
    "Answers Isaiah 53:5 directly.",
  "summarizeNoteSnippet must strip bullet prefix and humanize [[REF]] links",
);

// Open passage modal on ROM.8.1-2 -> renders xref row with note action & 1-line linked-note preview
const xrefModelBase = { ...booted.model, source: xrefLinkSrc };
const xrefModalOpen = step(
  step(xrefModelBase, { _tag: "VersePointerDown", ref: "ROM.8.1", shift: false }).model,
  { _tag: "VersePointerDown", ref: "ROM.8.2", shift: true },
).model;
const xrefModalClosedDrag = step(xrefModalOpen, { _tag: "DocumentPointerUp" }).model;
const xrefModalJson = JSON.stringify(App.view(xrefModalClosedDrag, {}));
assert(
  xrefModalJson.includes("xref-note-btn") &&
    xrefModalJson.includes("xref-note-preview") &&
    xrefModalJson.includes("Forensic acquittal answers Isaiah 53:5"),
  "Xref row in passage modal must render note action button and 1-line linked-note preview",
);

// Open Compare on ROM.8.1-2 -> ISA.53.5 -> surfaces linked notes, 3-way direction toggle (out selected), and settled Linked button
const compareOpen = step(xrefModalClosedDrag, {
  _tag: "OpenXrefPreview",
  anchorRef: "ROM.8.1-2",
  targetRef: "ISA.53.5",
  targetRole: "fulfills",
}).model;
const compareJson = JSON.stringify(App.view(compareOpen, {}));
assert(
  compareJson.includes("xc-link-notes") &&
    compareJson.includes("Notes on this link (2)") &&
    compareJson.includes("From Isaiah 53:5") &&
    compareJson.includes("Add note") &&
    compareJson.includes("xc-dir-seg") &&
    compareJson.includes("is-settled") &&
    compareJson.includes('"Linked"'),
  "Compare view on existing outgoing xref must show 3-way direction toggle and settled Linked button",
);

// Toggling the 3-way direction control to bidirectional activates Update, and saving upgrades in-place & settles back to Linked
const toggledBidir = step(compareOpen, { _tag: "SetXrefPreviewDir", dir: "bidir" }).model;
const toggledBidirJson = JSON.stringify(App.view(toggledBidir, {}));
assert(
  toggledBidirJson.includes('"Update"') && !toggledBidirJson.includes("is-settled"),
  "Selecting a different direction in the 3-way toggle must switch commit button to Update",
);
const upgradedInCompare = step(toggledBidir, {
  _tag: "SaveXrefDirection",
  anchorRef: "ROM.8.1-2",
  targetRef: "ISA.53.5",
  dir: "bidir",
}).model;
assert(
  upgradedInCompare.xrefPreview !== null &&
    upgradedInCompare.xrefPreview.dir === undefined &&
    upgradedInCompare.source.includes("xref <-> ISA.53.5 [rel fulfills]"),
  "SaveXrefDirection(bidir) must upgrade one-way xref in-place and keep Compare open",
);
const upgradedCompareJson = JSON.stringify(App.view(upgradedInCompare, {}));
assert(
  upgradedCompareJson.includes("Linked (fulfills)") &&
    upgradedCompareJson.includes("is-settled") &&
    !upgradedCompareJson.includes('"Update"'),
  "After saving bidirectional direction, commit button must settle to Linked",
);

// Toggling back to incoming flips the xref cleanly to @ISA.53.5 -> ROM.8.1-2
const flippedIn = step(
  step(upgradedInCompare, { _tag: "SetXrefPreviewDir", dir: "in" }).model,
  {
    _tag: "SaveXrefDirection",
    anchorRef: "ROM.8.1-2",
    targetRef: "ISA.53.5",
    dir: "in",
  },
).model;
assert(
  flippedIn.source.includes("@ISA.53.5") &&
    flippedIn.source.includes("xref -> ROM.8.1-2 [rel fulfills]") &&
    !flippedIn.source.includes("xref <-> ISA.53.5"),
  "SaveXrefDirection(in) must flip link direction to target block while preserving metadata",
);

// Opening Compare on an unlinked pair shows enabled Link button (not settled)
const unlinkedCompare = step(xrefModalClosedDrag, {
  _tag: "OpenXrefPreview",
  anchorRef: "ROM.8.1-2",
  targetRef: "JHN.3.16",
}).model;
const unlinkedCompareJson = JSON.stringify(App.view(unlinkedCompare, {}));
assert(
  unlinkedCompareJson.includes("xc-dir-seg") &&
    unlinkedCompareJson.includes('"Link"') &&
    !unlinkedCompareJson.includes("is-settled"),
  "Unlinked Compare view must show 3-way direction toggle with enabled Link button",
);

// StartChapterNote from Compare preserves the full verse range ROM.8.1-2 and prefills [[ISA.53.5]]
const startedFromCompare = step(compareOpen, {
  _tag: "StartChapterNote",
  ref: "ROM.8.1-2",
  prefill: xrefLinkNotePrefill("ISA.53.5"),
}).model;
assert(
  startedFromCompare.xrefPreview === null &&
    startedFromCompare.selAnchor === "ROM.8.1" &&
    startedFromCompare.selFocus === "ROM.8.2" &&
    startedFromCompare.inlineDraft === "[[ISA.53.5]] ",
  `StartChapterNote must preserve multi-verse selection range and prefill [[ISA.53.5]] (got anchor=${startedFromCompare.selAnchor}, focus=${startedFromCompare.selFocus}, draft=${startedFromCompare.inlineDraft})`,
);

// StartEditNote from Compare closes xrefPreview cleanly
const editFromCompare = step(compareOpen, {
  _tag: "StartEditNote",
  startLine: 7,
  endLine: 8,
  text: "- Forensic acquittal answers [[ISA.53.5]]",
}).model;
assert(
  editFromCompare.xrefPreview === null && editFromCompare.editingNoteStart === 7,
  "StartEditNote from Compare must close xrefPreview and enter inline note editing",
);
const editNoteViewJson = JSON.stringify(App.view(editFromCompare, {}));
assert(
  !editNoteViewJson.includes("⌘") &&
    !editNoteViewJson.includes("↵") &&
    !editNoteViewJson.includes("↑↓") &&
    editNoteViewJson.includes("Enter") &&
    editNoteViewJson.includes('"Esc"'),
  "Note editor shortcut hint must use plain readable key labels without ⌘↵ or ↑↓ glyphs",
);

// Word-anchored Strong's chips: collapsed behind a calm Original language disclosure by default,
// expanding to all chips with zero silent truncation (e.g. Jonah 3:10 has all 9 incl. H5162),
// and placeholder "vvv" spans are stripped.
const jonah310 = step(step(booted.model, { _tag: "SelectChapter", chapter: "JON.3" }).model, {
  _tag: "OpenVerseDock",
  ref: "JON.3.10",
}).model;
const jonah310CollapsedHtml = JSON.stringify(App.view(jonah310, {}));
assert(
  jonah310CollapsedHtml.includes(`"ds:more"`) &&
    jonah310CollapsedHtml.includes("Original language") &&
    !jonah310CollapsedHtml.includes("Original language (9)") &&
    !jonah310CollapsedHtml.includes(`"ds:H430"`),
  "Single-verse dock must collapse Strong's chips behind the quiet Original language disclosure without count noise",
);
const jonah310Expanded = step(jonah310, { _tag: "ToggleStrongsExpand", ref: "JON.3.10" }).model;
const jonah310Html = JSON.stringify(App.view(jonah310Expanded, {}));
for (const code of ["H430", "H7200", "H4639", "H7725", "H7451", "H1870", "H5162", "H1696", "H6213"]) {
  assert(
    jonah310Html.includes(`"ds:${code}"`),
    `Jonah 3:10 expanded Strong's list must include ${code} without silent truncation`,
  );
}
assert(
  strongsAnchorWordForSelection("H5162", ["JON.3.10"], "BSB") === "relented",
  `Jonah 3:10 H5162 BSB anchor must be 'relented' (got ${strongsAnchorWordForSelection("H5162", ["JON.3.10"], "BSB")})`,
);
assert(
  strongsAnchorWordForSelection("H7451", ["JON.3.10"], "BSB") === "evil / disaster",
  `Jonah 3:10 H7451 BSB anchor must surface wordplay 'evil / disaster' (got ${strongsAnchorWordForSelection("H7451", ["JON.3.10"], "BSB")})`,
);
assert(
  strongsAnchorWordForSelection("H430", ["JON.3.10"], "BSB") === "God",
  `Jonah 3:10 H430 BSB anchor must strip leading conjunction & pronoun to 'God' (got ${strongsAnchorWordForSelection("H430", ["JON.3.10"], "BSB")})`,
);
assert(
  strongsAnchorWordForSelection("H4639", ["JON.3.10"], "KJV") === "works" &&
    strongsAnchorWordForSelection("H1696", ["JON.3.10"], "KJV") === "said" &&
    strongsAnchorWordForSelection("H6213", ["JON.3.10"], "KJV") === "do",
  "Jonah 3:10 KJV anchors must match KJV verse wording",
);
assert(
  strongsAnchorWordForSelection("H5971", ["EST.8.9"], "BSB") === "every people",
  `Esther 8:9 H5971 anchor must skip BSB 'vvv' placeholder (got ${strongsAnchorWordForSelection("H5971", ["EST.8.9"], "BSB")})`,
);
// Multi-verse selection with >12 Strong's codes collapses to 12 + explicit +N more toggle, then expands on ToggleStrongsExpand
const multiJonah = step(jonah310, { _tag: "VersePointerDown", ref: "JON.3.8", shift: true }).model;
const multiCollapsedHtml = JSON.stringify(App.view(multiJonah, {}));
assert(
  multiCollapsedHtml.includes(`"ds:more"`) && !multiCollapsedHtml.includes("3 verses"),
  "Multi-verse selection must render Original language disclosure without redundant verse count badge",
);
const multiExpanded = step(multiJonah, { _tag: "ToggleStrongsExpand", ref: "JON.3.8-10" }).model;
const multiExpandedHtml = JSON.stringify(App.view(multiExpanded, {}));
assert(
  multiExpandedHtml.includes(`"strongs-disclosure-btn is-open"`) && multiExpandedHtml.includes(`"ds:H6213"`),
  "ToggleStrongsExpand must reveal all remaining Strong's chips and keep stable Original language disclosure label",
);

// Study Controls & Omnibox YouVersion OAuth discovery + state transitions
const yvHydrated = step(booted.model, {
  _tag: "VaultHydrated",
  source: null,
  layers: [],
  commits: [],
  oauthEnabled: false,
  obsidianFolder: null,
  account: null,
  accountJustSignedIn: false,
  accountError: null,
  oauthCode: null,
  oauthInstallationId: null,
  oauthError: null,
  yvOAuthEnabled: true,
  yvCallback: null,
  yvError: null,
}).model;
const yvControlsOpen = step(step(yvHydrated, { _tag: "TogglePanel", panel: "script" }).model, {
  _tag: "SetScriptTab",
  tab: "import",
}).model;
const yvControlsHtml = JSON.stringify(App.view(yvControlsOpen, {}));
assert(
  yvControlsHtml.includes('"YouVersion"') &&
    yvControlsHtml.includes('"From file"') &&
    yvControlsHtml.includes('"Paste text"'),
  "Study Controls Import subview must surface YouVersion alongside From file and Paste text when enabled",
);
const yvOmniOpen = step(step(yvHydrated, { _tag: "TogglePanel", panel: "omni" }).model, {
  _tag: "OmniInput",
  value: "youversion",
}).model;
const yvOmniHtml = JSON.stringify(App.view(yvOmniOpen, {}));
assert(
  yvOmniHtml.includes("Import from YouVersion"),
  "Omnibox must surface Import from YouVersion when enabled",
);
const yvBusyState = step(yvHydrated, { _tag: "ImportYouVersion" }).model;
assert(
  yvBusyState.yvImporting === true && yvBusyState.openPanel === "script",
  "ImportYouVersion must open Study Controls in importing state",
);
const yvErrState = step(yvBusyState, { _tag: "YouVersionOAuthFailed", error: "Cancelled by user." }).model;
assert(
  yvErrState.yvImporting === false &&
    yvErrState.importError?.format === "youversion-oauth" &&
    yvErrState.importError?.error === "Cancelled by user.",
  "YouVersionOAuthFailed must clear importing state and surface calm error in Study Controls",
);
const yvPendingPreview = step(yvHydrated, {
  _tag: "ImportReady",
  pending: {
    ok: true,
    filename: "youversion-account.json",
    format: "youversion",
    leafSource: "v11n eng\n\n@JHN.3.16\n  mark green [tr NIV]\n  note \"Gospel anchor\"",
    tag: "#youversion",
    summary: "1 marks · 1 notes",
    warningCount: 0,
    warnings: [],
    details: [
      "Notes API: 1 note fetched across 1 page.",
      "Highlights API: 1 highlight found across 1 noted chapter.",
      "Access token discarded immediately after fetch.",
    ],
    error: null,
    hint: null,
  },
}).model;
const yvPendingHtml = JSON.stringify(App.view(yvPendingPreview, {}));
assert(
  yvPendingHtml.includes("Notes API: 1 note fetched") &&
    yvPendingHtml.includes("@JHN.3.16") &&
    yvPendingHtml.includes("Open as space") &&
    yvPendingHtml.includes("Pick annotations") &&
    !yvPendingHtml.includes("Merge into primary"),
  "Full-screen Import Review displays YouVersion fetch details, parsed .leaf preview, safe Open as space, and Pick annotations without 1-click Merge into primary",
);

// Auto-import separate .leaf file (YouVersion OAuth flow) + arbitrary .leaf <-> .leaf merge with custom config
await ensureStudyTools();
const autoImported = step(yvHydrated, {
  _tag: "ImportReady",
  pending: {
    ok: true,
    filename: "youversion.leaf",
    format: "youversion",
    leafSource: "v11n eng\n\n@JHN.3.16\n  mark green [tr NIV]\n  note \"Gospel anchor\"",
    tag: "#youversion",
    summary: "1 marks · 1 notes",
    warningCount: 0,
    warnings: [],
    details: ["Notes API: 1 note fetched across 1 page."],
    autoMountLayer: true,
    error: null,
    hint: null,
  },
}).model;
assert(
  autoImported.layers.some((l) => l.name === "youversion.leaf" && l.enabled) &&
    autoImported.scriptTab === "merge" &&
    autoImported.mergeConfig?.sourceId === "layer:youversion.leaf" &&
    autoImported.mergeConfig?.targetId === "__primary__" &&
    autoImported.mergeConfig?.tagMode === "none",
  "Auto-mounted YouVersion import must save as separate youversion.leaf and open Merge panel defaulting to no added tags",
);
const mergePanelHtml = JSON.stringify(App.view(autoImported, {}));
assert(
  mergePanelHtml.includes("Saved as youversion.leaf") &&
    mergePanelHtml.includes("No tags") &&
    mergePanelHtml.includes("#youversion") &&
    mergePanelHtml.includes("Keep separate"),
  "Merge panel must display auto-saved banner, No tags / #youversion / Custom tag choices, and Keep separate",
);

// Add a second separate .leaf file and merge youversion.leaf -> logos.leaf with custom tag while keeping source
const withSecondLeaf = step(autoImported, {
  _tag: "ImportReady",
  pending: {
    ok: true,
    filename: "logos.leaf",
    format: "logos",
    leafSource: "v11n eng\n\n@PSA.23.1\n  mark gold\n  note \"Shepherd psalm\"",
    tag: "",
    summary: "1 marks · 1 notes",
    warningCount: 0,
    warnings: [],
    autoMountLayer: true,
    error: null,
    hint: null,
  },
}).model;
const configuredCrossLeaf = step(withSecondLeaf, {
  _tag: "UpdateMergeConfig",
  sourceId: "layer:youversion.leaf",
  targetId: "layer:logos.leaf",
  tagMode: "custom",
  customTag: "#from-yv",
  removeSource: false,
  writeAsNewFile: false,
}).model;
const mergedCrossLeaf = step(configuredCrossLeaf, { _tag: "ExecuteLeafMerge" }).model;
const updatedLogos = mergedCrossLeaf.layers.find((l) => l.name === "logos.leaf");
const keptYv = mergedCrossLeaf.layers.find((l) => l.name === "youversion.leaf");
assert(
  Boolean(updatedLogos && updatedLogos.source.includes("@JHN.3.16") && updatedLogos.source.includes("#from-yv") && updatedLogos.source.includes("@PSA.23.1")),
  "Merging separate .leaf into another separate .leaf must preserve target artifacts and apply custom tag to source only",
);
assert(
  Boolean(keptYv && !keptYv.source.includes("#from-yv")),
  "Keeping separate source file must leave youversion.leaf untouched",
);

// Merge with No tags into a brand-new separate .leaf file
const configuredNewFile = step(
  step(mergedCrossLeaf, { _tag: "OpenMergeLeafPanel", sourceId: "layer:youversion.leaf", targetId: "__primary__" }).model,
  {
    _tag: "UpdateMergeConfig",
    tagMode: "none",
    writeAsNewFile: true,
    newFileName: "combined-study.leaf",
  },
).model;
const createdNewFile = step(configuredNewFile, { _tag: "ExecuteLeafMerge" }).model;
const combinedLayer = createdNewFile.layers.find((l) => l.name === "combined-study.leaf");
assert(
  Boolean(combinedLayer && combinedLayer.source.includes("@JHN.3.16") && !combinedLayer.source.includes("#youversion")),
  "Merging with tagMode=none and writeAsNewFile=true must create a new separate .leaf with no added import tag",
);

// Full-screen Washi sheet graduation (no .slip-popover.is-wide) + intentional selective annotation import
{
  const rootControls = step(booted.model, { _tag: "TogglePanel", panel: "script" }).model;
  const rootControlsHtml = JSON.stringify(App.view(rootControls, {}));
  assert(
    rootControlsHtml.includes("slip-popover") &&
      rootControlsHtml.includes("ctrl-pop-tabs") &&
      rootControlsHtml.includes('"File"') &&
      rootControlsHtml.includes('"Sync & History"') &&
      rootControlsHtml.includes('"Import"') &&
      rootControlsHtml.includes('"Export"') &&
      rootControlsHtml.includes('"Share link"') &&
      !rootControlsHtml.includes('"/s#"') &&
      !rootControlsHtml.includes('"Inspect"') &&
      !rootControlsHtml.includes('"Landing"') &&
      !rootControlsHtml.includes("Quick capture") &&
      !rootControlsHtml.includes("is-wide") &&
      !rootControlsHtml.includes("washi-sheet"),
    "Root File menu renders as clean uniform slip-popover with unified Display|File tabs and without /s#, Inspect, or Landing clutter",
  );
  const exportSub = step(rootControls, { _tag: "SetScriptTab", tab: "export" }).model;
  const exportSubHtml = JSON.stringify(App.view(exportSub, {}));
  assert(
    exportSubHtml.includes("slip-popover") &&
      exportSubHtml.includes('"Interleaf study"') &&
      exportSubHtml.includes('"View JSON"') &&
      exportSubHtml.includes('"Agent Skill"'),
    "Export drill-in lists export formats alongside View JSON and Agent Skill",
  );
  const displayControls = step(booted.model, { _tag: "TogglePanel", panel: "display" }).model;
  const displayControlsHtml = JSON.stringify(App.view(displayControls, {}));
  assert(
    displayControlsHtml.includes("display-popover") &&
      displayControlsHtml.includes("ctrl-pop-tabs") &&
      displayControlsHtml.includes('"File"') &&
      !displayControlsHtml.includes("disp-sync-row"),
    "Display popover renders unified Display|File tabs without duplicate Sync shortcut row",
  );
  const historyWashi = step(rootControls, { _tag: "SetScriptTab", tab: "history" }).model;
  const historyWashiHtml = JSON.stringify(App.view(historyWashi, {}));
  assert(
    historyWashiHtml.includes("washi-sheet") &&
      !historyWashiHtml.includes("slip-popover") &&
      !historyWashiHtml.includes("float-dock") &&
      !historyWashiHtml.includes('"ESC"'),
    "Sync & History graduates to full-screen Washi sheet, hides float-dock, and omits redundant ESC button beside ×",
  );

  const foreignLeaf = [
    'title "Harvous notes"',
    "v11n eng",
    'by human:"Derek Castelli"',
    "date 2026-12-21",
    "",
    "@GEN.1.1-2",
    "  mark gold",
    "  note: #creation [date 2026-06-20]",
    "    In the beginning God created the heavens and the earth.",
    "  read 2026-06-20",
    "",
    "@ROM.8.1",
    '  note "Foreign note that should stay unselected."',
    "",
  ].join("\n");

  const importBase = {
    ...booted.model,
    source: 'title "My Study"\nv11n eng\nby human:"Dylan Shade"\n\n@PSA.23.1\n  note "My existing personal note."\n',
    layers: [],
    openPanel: "none" as const,
  };
  const pendingReview = step(importBase, {
    _tag: "ImportReady",
    pending: {
      ok: true,
      filename: "harvous-notes-2026-12-21.leaf",
      format: "leaf",
      leafSource: foreignLeaf,
      tag: "",
      summary: "1 mark · 2 notes · 1 read",
      warningCount: 0,
      warnings: [],
      details: [],
      autoMountLayer: false,
      error: null,
      hint: null,
    },
  }).model;
  const reviewHtml = JSON.stringify(App.view(pendingReview, {}));
  assert(
    pendingReview.importMode === "space" &&
      pendingReview.importSelectedLines.length === 0 &&
      reviewHtml.includes("washi-sheet") &&
      reviewHtml.includes("Open as space") &&
      reviewHtml.includes("Pick annotations") &&
      !reviewHtml.includes("Merge into primary") &&
      !reviewHtml.includes("CommitImportReplace") &&
      !reviewHtml.includes("is-wide"),
    "Import review opens in full-screen Washi sheet defaulting to safe Open as space with zero 1-click Merge/Replace footguns",
  );

  // Switch to Pick annotations: zero pre-selected, select 1 specific note, arm 2-step confirmation, confirm import
  const pickMode = step(pendingReview, { _tag: "SetImportMode", mode: "pick" }).model;
  const selectable = listSelectableAnnotations(foreignLeaf);
  const genNote = selectable.items.find((it) => it.kind === "note" && it.refRaw === "GEN.1.1-2");
  assert(Boolean(genNote && selectable.items.length === 4), "listSelectableAnnotations extracts all 4 annotations cleanly");
  const pickedOne = step(pickMode, { _tag: "ToggleImportLine", line: genNote!.line }).model;
  const pickedHtml = JSON.stringify(App.view(pickedOne, {}));
  assert(
    pickedOne.importSelectedLines.length === 1 &&
      pickedHtml.includes("Attribution preserved") &&
      pickedHtml.includes("Import 1 annotation…") &&
      !pickedHtml.includes("confirm-gate"),
    "Selecting 1 annotation shows attribution notice and requires arming confirmation before mutating study.leaf",
  );
  const armed = step(pickedOne, { _tag: "SetImportConfirmArmed", armed: true }).model;
  const armedHtml = JSON.stringify(App.view(armed, {}));
  assert(
    armedHtml.includes("confirm-gate") &&
      armedHtml.includes("Add 1 annotation from harvous-notes-2026-12-21.leaf into primary.leaf?") &&
      armedHtml.includes("Confirm import"),
    "Arming confirmation renders explicit 2-step alertdialog naming count, source file, and target file",
  );
  const committedSelected = step(armed, { _tag: "CommitImportSelected" }).model;
  assert(
    committedSelected.pendingImport === null &&
      committedSelected.openPanel === "none" &&
      committedSelected.source.includes("My existing personal note.") &&
      committedSelected.source.includes("In the beginning God created") &&
      committedSelected.source.includes("Derek Castelli") &&
      !committedSelected.source.includes("Foreign note that should stay unselected.") &&
      !committedSelected.source.includes("mark gold") &&
      !committedSelected.source.includes("read 2026-06-20"),
    "CommitImportSelected imports strictly the selected annotation into study.leaf while preserving author provenance and leaving unselected annotations out",
  );

  // Safe default: Open as space leaves study.leaf untouched and closes sheet
  const openedAsSpace = step(pendingReview, { _tag: "CommitImportLayer" }).model;
  assert(
    openedAsSpace.openPanel === "none" &&
      openedAsSpace.source === importBase.source &&
      openedAsSpace.layers.some((l) => l.name === "harvous-notes-2026-12-21.leaf" && l.enabled),
    "CommitImportLayer opens the file as a separate space without touching study.leaf",
  );

  // Selective merge inside Merge tab slices strictly selectedLines and requires 2-step confirmation in UI
  const mergeOpened = step(openedAsSpace, {
    _tag: "OpenMergeLeafPanel",
    sourceId: "layer:harvous-notes-2026-12-21.leaf",
    targetId: "__primary__",
  }).model;
  const mergePicked = step(mergeOpened, {
    _tag: "UpdateMergeConfig",
    selectedLines: [genNote!.line],
  }).model;
  const mergePickedHtml = JSON.stringify(App.view(mergePicked, {}));
  assert(
    mergePickedHtml.includes("washi-sheet") &&
      mergePickedHtml.includes("Different author") &&
      mergePickedHtml.includes("Merge into primary.leaf…") &&
      !mergePickedHtml.includes("Confirm merge"),
    "Merge tab runs in full-screen Washi sheet with author-mismatch notice and gated in-place merge button",
  );
  const mergeArmed = step(mergePicked, { _tag: "SetMergeConfirmArmed", armed: true }).model;
  assert(
    JSON.stringify(App.view(mergeArmed, {})).includes("Confirm merge"),
    "Arming in-place merge exposes Confirm merge gate",
  );
  const mergeDone = step(mergeArmed, { _tag: "ExecuteLeafMerge" }).model;
  assert(
    mergeDone.openPanel === "none" &&
      mergeDone.source.includes("In the beginning God created") &&
      !mergeDone.source.includes("Foreign note that should stay unselected."),
    "Selective ExecuteLeafMerge merges strictly the chosen declaration lines",
  );
}

// Open any chapter, verse, range, or book in route.bible (helper, Chapter header, Passage modal, Omnibox)
assert(
  routeBibleUrl("ROM.8") === "https://route.bible/rom.8" &&
    routeBibleUrl("ROM.8.1") === "https://route.bible/rom.8.1" &&
    routeBibleUrl("ROM.8.1-2") === "https://route.bible/rom.8.1-2" &&
    routeBibleUrl("ISA.52.13-53.12") === "https://route.bible/isa.52.13-isa.53.12" &&
    routeBibleUrl("ROM") === "https://route.bible/rom.1",
  "routeBibleUrl must format chapters, verses, ranges, cross-chapter ranges, and books canonically",
);
const readerWithRbHtml = JSON.stringify(App.view(booted.model, {}));
assert(
  readerWithRbHtml.includes("https://route.bible/rom.8") &&
    readerWithRbHtml.includes("Open Romans 8 in route.bible"),
  "Chapter header must expose a direct route.bible link for the chapter",
);
const passageRbModel = step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
const passageRbHtml = JSON.stringify(App.view(passageRbModel, {}));
assert(
  passageRbHtml.includes("https://route.bible/rom.8.1") &&
    passageRbHtml.includes("Open Romans 8:1 in route.bible"),
  "Passage modal must expose a direct route.bible link for the selected passage",
);
const omniRouteOpen = step(step(booted.model, { _tag: "TogglePanel", panel: "omni" }).model, {
  _tag: "OmniInput",
  value: "route Hab 1",
  cursor: 11,
});
const omniRouteHtml = JSON.stringify(App.view(omniRouteOpen.model, {}));
assert(
  omniRouteHtml.includes("Open Habakkuk 1 in route.bible") && omniRouteHtml.includes("route.bible/hab.1"),
  "Omnibox `route <ref>` command must surface opening any chapter or passage in route.bible",
);
const omniRouteConfirmed = step(omniRouteOpen.model, { _tag: "OmniConfirm" });
assert(
  omniRouteConfirmed.model.openPanel === "none" && omniRouteConfirmed.commands.length === 1,
  "Confirming `route <ref>` in Omnibox closes Omnibox and emits OpenUrlInNewTab",
);

// Shorthand bare bullet lines (`- ...`) under @REF auto-parse cleanly and format to canonical `note:`
const bareBulletSrc =
  "by human:dylan\n\n@HAB.1\n- https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n";
const bareBulletDoc = parseDocument(bareBulletSrc);
assert(
  bareBulletDoc.diagnostics.length === 0 &&
    bareBulletDoc.artifacts.length === 1 &&
    bareBulletDoc.artifacts[0].kind === "note" &&
    bareBulletDoc.artifacts[0].ref === "HAB.1",
  "Bare `- ` bullet line under @REF must auto-parse as a valid note artifact with 0 diagnostics",
);
const bareBulletFormatted = formatDocument(bareBulletSrc);
assert(
  bareBulletFormatted.includes("@HAB.1\n  note:\n    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n"),
  "formatDocument must convert bare `- ` bullet lines into canonical `note:` syntax",
);
const bareBulletTokens = tokenizeScript(bareBulletSrc);
assert(
  bareBulletTokens[3].every((t) => t.kind !== "keyword"),
  "Bare `- ` bullet line must highlight as calm note prose rather than statement keywords",
);
const hagLineTokens = tokenizeScript("@HAG 1 5\n");
assert(
  hagLineTokens[0].length === 1 && hagLineTokens[0][0].kind === "anchor" && hagLineTokens[0][0].text === "@HAG 1 5",
  "Full-line `@HAG 1 5` must highlight as one anchor token",
);
const hagEnterConverted = step(
  {
    ...step(booted.model, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model,
    source: "by human:dylan\n\n@HAG 1 5",
    scriptScope: "all" as const,
    chapterEditorDraft: null,
  },
  {
    _tag: "EditorInput",
    value: "by human:dylan\n\n@HAG 1 5\n",
    cursor: "by human:dylan\n\n@HAG 1 5\n".length,
  },
).model;
assert(
  hagEnterConverted.source.includes("@HAG.1.5\n"),
  "Pressing Enter after `@HAG 1 5` must auto-convert the full line to `@HAG.1.5`",
);

// Raw Tab / Shift+Tab indents & outdents by 2 spaces without losing focus
const tabBase = {
  ...step(booted.model, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model,
  source: "by human:dylan\n\n@HAG.1.5\nnote:\n",
  scriptScope: "all" as const,
  chapterEditorDraft: null,
};
const lineStartOfNote = tabBase.source.indexOf("note:");
const afterTab = step(tabBase, {
  _tag: "EditorIndent",
  outdent: false,
  selStart: lineStartOfNote,
  selEnd: lineStartOfNote,
}).model;
assert(
  afterTab.source.includes("@HAG.1.5\n  note:\n") && afterTab.editorCursor === lineStartOfNote + 2 && afterTab.editorFocused,
  "Tab at start of line in Raw editor must indent by 2 spaces and keep focus inside editor",
);
const afterShiftTab = step(afterTab, {
  _tag: "EditorIndent",
  outdent: true,
  selStart: lineStartOfNote + 2,
  selEnd: lineStartOfNote + 2,
}).model;
assert(
  afterShiftTab.source.includes("@HAG.1.5\nnote:\n") && afterShiftTab.editorCursor === lineStartOfNote,
  "Shift+Tab in Raw editor must outdent by 2 spaces",
);

// Swapping Raw -> Reader -> Raw (and receiving cloud sync_update) must NEVER wipe invalid syntax or empty @REF/note: blocks
const brokenRawSrc = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  broken unclosed \"quote\n\n@HAG.1.5\n";
const brokenInRaw = {
  ...tabBase,
  source: brokenRawSrc,
  accountUserId: "u_test",
};
const swappedToReader = step(brokenInRaw, { _tag: "SetViewMode", mode: "reader" }).model;
assert(swappedToReader.source === brokenRawSrc, "Swapping Raw -> Reader must preserve invalid syntax verbatim");
const syncedWhileInReader = step(swappedToReader, {
  _tag: "AccountEventReceived",
  type: "sync_update",
  source: "by human:dylan\n\n@ROM.8.1\n  mark gold\n",
  rev: 99,
  self: false,
}).model;
assert(
  syncedWhileInReader.source === brokenRawSrc,
  "Incoming cloud sync_update while in Reader must not wipe local invalid syntax",
);
const swappedBackToRaw = step(syncedWhileInReader, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model;
assert(
  swappedBackToRaw.source === brokenRawSrc,
  "Swapping Reader -> Raw must preserve invalid syntax and unfinished @REF blocks untouched",
);

// Option+Up / Option+Down move current line(s) up and down (single caret, repeated hold, selection, multi-cursor)
{
  const linesSrc = "line0\nline1\nline2\nline3";
  // Single caret on line2 col 2 (offset 14) -> repeated move up to top, then pin at top
  const up1 = applyMultiMoveLines(linesSrc, [{ anchor: 14, head: 14 }], -1);
  assert(up1.text === "line0\nline2\nline1\nline3", "Option+Up moves current line up one row");
  assert(up1.cursors[0]?.head === 8, `Option+Up keeps exact column on moved line (got ${up1.cursors[0]?.head})`);
  const up2 = applyMultiMoveLines(up1.text, up1.cursors, -1);
  assert(up2.text === "line2\nline0\nline1\nline3", "Holding Option+Up continues moving line to top");
  assert(up2.cursors[0]?.head === 2, "Repeated Option+Up preserves column at line 0");
  const upPin = applyMultiMoveLines(up2.text, up2.cursors, -1);
  assert(upPin.text === up2.text && upPin.cursors[0]?.head === 2, "Option+Up at line 0 is a clean no-op");

  // Repeated move down to bottom, then pin at bottom
  const dn1 = applyMultiMoveLines(up2.text, up2.cursors, 1);
  assert(dn1.text === "line0\nline2\nline1\nline3" && dn1.cursors[0]?.head === 8, "Option+Down moves line down one row");
  const dn2 = applyMultiMoveLines(dn1.text, dn1.cursors, 1);
  const dn3 = applyMultiMoveLines(dn2.text, dn2.cursors, 1);
  assert(dn3.text === "line0\nline1\nline3\nline2", "Holding Option+Down moves line to bottom");
  assert(dn3.cursors[0]?.head === 20, "Repeated Option+Down preserves column at last line");
  const dnPin = applyMultiMoveLines(dn3.text, dn3.cursors, 1);
  assert(dnPin.text === dn3.text && dnPin.cursors[0]?.head === 20, "Option+Down at last line is a clean no-op");

  // Multi-line selection (including trailing-newline col 0 boundary: selects "line1\n" only)
  const trailingNl = applyMultiMoveLines(linesSrc, [{ anchor: 6, head: 12 }], 1);
  assert(
    trailingNl.text === "line0\nline2\nline1\nline3" &&
      trailingNl.cursors[0]?.anchor === 12 &&
      trailingNl.cursors[0]?.head === 18,
    "Selection ending at col 0 of next line moves only the selected line",
  );

  // Two-line block selection moves together
  const blockUp = applyMultiMoveLines(linesSrc, [{ anchor: 7, head: 16 }], -1);
  assert(
    blockUp.text === "line1\nline2\nline0\nline3" &&
      blockUp.cursors[0]?.anchor === 1 &&
      blockUp.cursors[0]?.head === 10,
    "Multi-line selection moves together preserving exact selection range",
  );

  // Multi-cursor: two non-adjacent cursors both move up cleanly
  const mcUp = applyMultiMoveLines(
    "L0\nL1\nL2\nL3\nL4",
    [
      { anchor: 4, head: 4 },
      { anchor: 10, head: 10 },
    ],
    -1,
  );
  assert(mcUp.text === "L1\nL0\nL3\nL2\nL4", "Multi-cursor Option+Up moves all cursor lines up cleanly");

  // End-to-end App Msg.EditorMoveLines dispatch
  const moveStart = step(
    { ...swappedBackToRaw, source: "by human:dylan\n\n@ROM.8.1\n  mark gold\n  note: first\n", viewMode: "raw" },
    { _tag: "EditorMoveLines", direction: -1, selStart: 40, selEnd: 40 },
  ).model;
  assert(
    moveStart.source === "by human:dylan\n\n@ROM.8.1\n  note: first\n  mark gold\n",
    "EditorMoveLines message moves active line up in Raw source",
  );
  const moveBackDown = step(moveStart, {
    _tag: "EditorMoveLines",
    direction: 1,
    selStart: moveStart.editorCursor,
    selEnd: moveStart.editorCursor,
  }).model;
  assert(
    moveBackDown.source === "by human:dylan\n\n@ROM.8.1\n  mark gold\n  note: first\n",
    "EditorMoveLines message moves active line back down in Raw source",
  );
}

// Syntax fixes auto-stamp [date YYYY-MM-DD] on newly repaired statements (without double-stamping existing dates)
{
  const fixSrc = "by human:dylan\n\n@HAG.1.5\n  mark chartreuse\n  Plain margin thought\n  EZR.5.1\n";
  const guided = guideDocumentDiagnostics(fixSrc, parseDocument(fixSrc).diagnostics, {
    currentChapter: "HAG.1",
    todayIso: "2026-12-18",
    activeActor: "human:dylan",
  });
  const markFix = guided.find((g) => g.line === 4)?.fixes[0];
  assert(Boolean(markFix), "Syntax suggestion exists for invalid highlight color 'chartreuse'");
  const fixedOne = applyGuideFix(fixSrc, markFix!, undefined, "2026-12-18");
  assert(
    fixedOne.includes("  mark gold [date 2026-12-18]"),
    `Single syntax fix must auto-stamp [date 2026-12-18] (got:\n${fixedOne})`,
  );
  const fixedAll = applyAllGuideFixes(fixSrc, guided, undefined, "2026-12-18");
  assert(
    fixedAll.includes("  mark gold [date 2026-12-18]") &&
      fixedAll.includes("  note: [date 2026-12-18]\n    Plain margin thought") &&
      fixedAll.includes("  xref -> EZR.5.1 [date 2026-12-18]"),
    `applyAllGuideFixes must auto-stamp dates on mark, note, and xref syntax fixes (got:\n${fixedAll})`,
  );
  const alreadyDatedSrc = "by human:dylan\n\n@HAG.1.5\n  mark chartreuse [date 2025-02-03]\n";
  const datedGuided = guideDocumentDiagnostics(alreadyDatedSrc, parseDocument(alreadyDatedSrc).diagnostics, {
    currentChapter: "HAG.1",
    todayIso: "2026-12-18",
  });
  const fixedDated = applyGuideFix(alreadyDatedSrc, datedGuided[0].fixes[0], undefined, "2026-12-18");
  assert(
    fixedDated.includes("  mark gold [date 2025-02-03]") && !fixedDated.includes("2026-12-18"),
    "Syntax fix must preserve existing date without double-stamping",
  );
}

// Omnibox UI shows xrefs pointed TO a passage (both incoming -> and mutual <->) in results and preview pane
{
  const xrefOmniSrc = [
    "by human:dylan",
    "",
    "@EZR.5.1",
    "  xref -> HAG.1.5 [rel parallel, date 2026-12-18]",
    "",
    "@MAT.6.33",
    "  xref <-> HAG.1.5 [date 2026-12-18]",
    "",
    "@HAG.1",
    "  note: [date 2026-12-18]",
    "    - Temple work paused",
    "",
  ].join("\n");
  const omniModel = {
    ...swappedBackToRaw,
    source: xrefOmniSrc,
    viewMode: "reader" as const,
    openPanel: "omni" as const,
    omniInput: "haggai 1 5",
    omniCursor: 10,
    omniIndex: 0,
  };
  const omniData = buildOmniEntries(omniModel);
  const hasIncomingEntry = omniData.entries.some(
    (e) => e.id.startsWith("xref:") && e.title.includes("Ezra 5:1") && e.title.includes("Haggai 1:5"),
  );
  const hasBidirEntry = omniData.entries.some(
    (e) => e.id.startsWith("xref:") && e.title.includes("Haggai 1:5") && e.title.includes("Matthew 6:33"),
  );
  assert(hasIncomingEntry, "Omnibox direct ref lookup lists incoming one-way xref pointed TO Haggai 1:5");
  assert(hasBidirEntry, "Omnibox direct ref lookup lists bidirectional xref pointed TO Haggai 1:5");

  const omniHtml = JSON.stringify(App.view(omniModel, {}));
  assert(
    omniHtml.includes("omni-preview-xrefs") &&
      omniHtml.includes("Ezra 5:1") &&
      omniHtml.includes("Matthew 6:33"),
    "Omnibox Preview pane renders cross-references pointed TO Haggai 1:5 alongside chapter notes",
  );
}

// Notes support multi-bullet and nested sub-bullet thoughts in Reader margin/chapter notes and saving
{
  const bulletNoteSrc = [
    "by human:dylan",
    "",
    "@ROM.8",
    "  note: [date 2026-12-18]",
    "    - First thought about Romans 8",
    "      - Nested sub-thought",
    "    - Second thought in same note",
    "",
    "@ROM.8.1",
    "  note: [date 2026-12-18]",
    "    - No condemnation",
    "    * In Christ Jesus",
    "",
  ].join("\n");
  const readerHtml = JSON.stringify(
    App.view(
      {
        ...swappedBackToRaw,
        source: bulletNoteSrc,
        currentChapter: "ROM.8",
        visibleChapters: ["ROM.8"],
        viewMode: "reader" as const,
        openPanel: "none" as const,
        marginNotes: "preview" as const,
      },
      {},
    ),
  );
  assert(
    readerHtml.includes("note-bullet lvl-1") &&
      readerHtml.includes("note-bullet lvl-2") &&
      readerHtml.includes("First thought about Romans 8") &&
      readerHtml.includes("Nested sub-thought") &&
      readerHtml.includes("Second thought in same note") &&
      readerHtml.includes("In Christ Jesus"),
    "Web Reader renders structured multi-level bullet points inside chapter and verse margin notes",
  );
}

// Natural-language date auto-conversion in explicit date slots on Enter (via WASM Rust core)
{
  const natRaw = "by human:dylan\n\n@HAG.1.5\n  read yesterday\n  mark gold [date Dec 14]\n";
  const r1 = stampStatementLineDateInSource(natRaw, 4, "2026-12-18");
  assert(r1.includes("  read 2026-12-17\n"), `WASM converts 'read yesterday' -> 'read 2026-12-17' (got:\n${r1})`);
  const r2 = stampStatementLineDateInSource(r1, 5, "2026-12-18");
  assert(r2.includes("  mark gold [date 2026-12-14]\n"), `WASM converts '[date Dec 14]' -> '[date 2026-12-14]' (got:\n${r2})`);
  const ambigRaw = "by human:dylan\n\n@HAG.1.5\n  read 04/05/2026\n";
  assert(
    stampStatementLineDateInSource(ambigRaw, 4, "2026-12-18") === ambigRaw,
    "Ambiguous numeric slash date 04/05/2026 is not silently auto-converted",
  );
}

// ---------------------------------------------------------------------------
// 11. VS Code Raw .leaf line/cursor transforms, Undo/Redo, Find handoff & @ref F12
// ---------------------------------------------------------------------------
{
  const linesDoc = ["@ROM.8.1", "  mark gold #grace", '  note "No condemnation"', "@ROM.8.28", "  mark blue"].join("\n");

  // Opt+Down / Opt+Up moves line cleanly & keeps caret column
  const mvDown = applyMoveLines(linesDoc, [{ anchor: lineStartOffset(linesDoc, 2) + 4, head: lineStartOffset(linesDoc, 2) + 4 }], 1);
  assert(
    mvDown.text.split("\n")[1] === '  note "No condemnation"' &&
      mvDown.text.split("\n")[2] === "  mark gold #grace" &&
      mvDown.text.slice(mvDown.cursors[0].head, mvDown.cursors[0].head + 2) === "rk",
    "applyMoveLines(+1) swaps line down and preserves exact caret column",
  );
  const mvBackUp = applyMoveLines(mvDown.text, mvDown.cursors, -1);
  assert(mvBackUp.text === linesDoc, "applyMoveLines(-1) moves line back up cleanly");
  const mvTopNoop = applyMoveLines(linesDoc, [{ anchor: 0, head: 0 }], -1);
  assert(mvTopNoop.text === linesDoc, "applyMoveLines(-1) at line 1 is a clean no-op");

  // Multi-line selection ending at col 0 of next line (full line + "\n") moves ONLY the selected block
  const selLine2Full = { anchor: lineStartOffset(linesDoc, 2), head: lineStartOffset(linesDoc, 3) };
  const mvFullLine = applyMoveLines(linesDoc, [selLine2Full], 1);
  assert(
    mvFullLine.text.split("\n")[2] === "  mark gold #grace" &&
      mvFullLine.text.slice(mvFullLine.cursors[0].anchor, mvFullLine.cursors[0].head) === "  mark gold #grace\n",
    "applyMoveLines preserves full-line trailing-newline selection without pulling the next line",
  );

  // Shift+Opt+Down / Up duplicates line & lands selection on the new copy (Down) or upper copy (Up)
  const dupDown = applyDuplicateLines(linesDoc, [{ anchor: lineStartOffset(linesDoc, 2) + 2, head: lineStartOffset(linesDoc, 2) + 6 }], 1);
  assert(
    dupDown.text.split("\n")[1] === "  mark gold #grace" &&
      dupDown.text.split("\n")[2] === "  mark gold #grace" &&
      dupDown.cursors[0].anchor === lineStartOffset(dupDown.text, 3) + 2,
    "applyDuplicateLines(+1) clones line below and shifts selection onto lower copy",
  );
  const dupUp = applyDuplicateLines(linesDoc, [{ anchor: lineStartOffset(linesDoc, 2) + 2, head: lineStartOffset(linesDoc, 2) + 6 }], -1);
  assert(
    dupUp.text.split("\n").length === 6 && dupUp.cursors[0].anchor === lineStartOffset(dupUp.text, 2) + 2,
    "applyDuplicateLines(-1) clones line above and keeps selection on upper copy",
  );

  // Cmd+Shift+K deletes touched line(s)
  const delLine = applyDeleteLines(linesDoc, [{ anchor: lineStartOffset(linesDoc, 2) + 5, head: lineStartOffset(linesDoc, 2) + 5 }]);
  assert(
    !delLine.text.includes("mark gold") && delLine.text.split("\n").length === 4,
    "applyDeleteLines removes active line cleanly",
  );

  // Cmd+/ toggles `# ` comment (respecting `.leaf` `#tag` vs `# comment` space rule)
  const cmtBlock = applyToggleLineComment(linesDoc, [{ anchor: 0, head: lineStartOffset(linesDoc, 2) + 8 }]);
  assert(
    cmtBlock.text.startsWith("# @ROM.8.1\n#   mark gold #grace\n"),
    `applyToggleLineComment comments mixed-indent block at minIndent (got ${JSON.stringify(cmtBlock.text)})`,
  );
  const uncmtBlock = applyToggleLineComment(cmtBlock.text, cmtBlock.cursors);
  assert(uncmtBlock.text === linesDoc, "applyToggleLineComment round-trips cleanly back to original");
  const tagLine = "  #grace";
  const cmtTagLine = applyToggleLineComment(tagLine, [{ anchor: 2, head: 2 }]);
  assert(cmtTagLine.text === "  # #grace", "applyToggleLineComment never treats a bare #tag as a comment");

  // Cmd+Enter / Cmd+Shift+Enter opens indented line below / above without splitting mid-line
  const insBelow = applyInsertLine(linesDoc, [{ anchor: lineStartOffset(linesDoc, 3) + 10, head: lineStartOffset(linesDoc, 3) + 10 }], false);
  assert(
    insBelow.text.split("\n")[2] === '  note "No condemnation"' &&
      insBelow.text.split("\n")[3] === "  " &&
      insBelow.cursors[0].head === lineStartOffset(insBelow.text, 4) + 2,
    "applyInsertLine(below) opens an indented line below without splitting current line",
  );
  const insAbove = applyInsertLine(linesDoc, [{ anchor: lineStartOffset(linesDoc, 3) + 10, head: lineStartOffset(linesDoc, 3) + 10 }], true);
  assert(
    insAbove.text.split("\n")[2] === "  " && insAbove.text.split("\n")[3] === '  note "No condemnation"',
    "applyInsertLine(above) opens an indented line above",
  );

  // Cmd+] / Cmd+[ forceLine indent & outdent from mid-line
  const fInd = applyMultiIndent("  mark gold", [{ anchor: 5, head: 5 }], false, true);
  assert(fInd.text === "    mark gold" && fInd.cursors[0].head === 7, "applyMultiIndent(forceLine) indents whole line from mid-line");
  const fOut = applyMultiIndent(fInd.text, fInd.cursors, true, true);
  assert(fOut.text === "  mark gold" && fOut.cursors[0].head === 5, "applyMultiIndent(outdent) restores indentation and caret");

  // Multi-cursor Cmd+Up / Cmd+Down jumps to BOF / EOF
  const bofMove = moveMultiCursors("a\nb\nc", [{ anchor: 2, head: 2 }, { anchor: 4, head: 4 }], "ArrowUp", {
    shift: false,
    word: false,
    lineBoundary: true,
  });
  assert(bofMove.length === 1 && bofMove[0].head === 0, "Cmd+Up in multi-cursor mode jumps cleanly to BOF");
  const eofMove = moveMultiCursors("a\nb\nc", [{ anchor: 0, head: 0 }, { anchor: 2, head: 2 }], "ArrowDown", {
    shift: false,
    word: false,
    lineBoundary: true,
  });
  assert(eofMove.length === 1 && eofMove[0].head === 5, "Cmd+Down in multi-cursor mode jumps cleanly to EOF");

  // refAtTextOffset resolves @REF, [[REF]], and bare refs while ignoring prose
  assert(refAtTextOffset("@ROM.8.28\n  xref -> ISA.53.5\n  note \"See [[MAT.6.33]]\"", 3) === "ROM.8.28", "refAtTextOffset resolves @REF");
  assert(refAtTextOffset("@ROM.8.28\n  xref -> ISA.53.5\n  note \"See [[MAT.6.33]]\"", 22) === "ISA.53.5", "refAtTextOffset resolves bare xref ref");
  assert(refAtTextOffset("@ROM.8.28\n  xref -> ISA.53.5\n  note \"See [[MAT.6.33]]\"", 45) === "MAT.6.33", "refAtTextOffset resolves [[REF]]");
  assert(refAtTextOffset("  mark gold #grace", 4) === null, "refAtTextOffset returns null on non-ref tokens");

  // Pure EditorHistory coalescing + divergence guard
  const hist = new EditorHistory();
  hist.record({
    beforeSource: "a",
    afterSource: "ab",
    beforeActiveText: "a",
    afterActiveText: "ab",
    scopeKey: "all",
    beforeCursors: [{ anchor: 1, head: 1 }],
    afterCursors: [{ anchor: 2, head: 2 }],
    timestampMs: 1000,
    kind: "insert",
  });
  hist.record({
    beforeSource: "ab",
    afterSource: "abc",
    beforeActiveText: "ab",
    afterActiveText: "abc",
    scopeKey: "all",
    beforeCursors: [{ anchor: 2, head: 2 }],
    afterCursors: [{ anchor: 3, head: 3 }],
    timestampMs: 1200,
    kind: "insert",
  });
  const u1 = hist.undo("abc", "abc");
  assert(u1?.beforeSource === "a", "EditorHistory coalesces rapid single-char typing into one undo step");
  const r1 = hist.redo("a", "a");
  assert(r1?.afterSource === "abc", "EditorHistory redo restores coalesced edit");
  assert(hist.undo("externally-changed", "externally-changed") === null, "EditorHistory refuses to overwrite externally diverged source");

  // Full App.update integration: line moves, Enter auto-date + indent, Cmd+Z / Cmd+Shift+Z, Cmd+A, F12, Find Esc/Cmd+G, non-blocking ref spans
  rawEditorHistory.clear();
  const rawShortBase = {
    ...step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model,
    source: "by human:dylan\n\n@ROM.8.1\n  mark gold\n  note \"Grace\"\n\n@ROM.8.28\n  mark blue\n",
    scriptScope: "all" as const,
    chapterEditorDraft: null,
    editorFocused: true,
    editorCursors: [],
  };
  // Highlight layer renders non-blocking data-raw-ref spans instead of hijacking <a> links
  const rawStageJson = JSON.stringify(App.view(rawShortBase, {}));
  assert(
    rawStageJson.includes('"data-raw-ref":"ROM.8.1"') && !rawStageJson.includes('"href":"/?ref=ROM.8.1"'),
    "Raw highlight layer must render non-blocking data-raw-ref spans so plain clicks place the caret on @REF",
  );
  // Move line down -> Undo -> Redo
  const line4Pos = lineStartOffset(rawShortBase.source, 4) + 2;
  const movedInApp = step(rawShortBase, { _tag: "EditorMoveLines", direction: 1, selStart: line4Pos, selEnd: line4Pos }).model;
  assert(
    movedInApp.source.split("\n")[3] === '  note "Grace"' && movedInApp.source.split("\n")[4] === "  mark gold",
    "EditorMoveLines swaps lines inside App state",
  );
  const undoneMove = step(movedInApp, { _tag: "EditorUndo" }).model;
  assert(undoneMove.source === rawShortBase.source, "EditorUndo reverts programmatic EditorMoveLines cleanly");
  const redoneMove = step(undoneMove, { _tag: "EditorRedo" }).model;
  assert(redoneMove.source === movedInApp.source, "EditorRedo replays EditorMoveLines cleanly");

  // Scoped chapter EditorInsertLine (whitespace-only trailing line) -> EditorUndo works cleanly
  const chapRaw = {
    ...rawShortBase,
    currentChapter: "ROM.8",
    scriptScope: "chapter" as const,
    chapterEditorDraft: null,
  };
  const chapIns = step(chapRaw, { _tag: "EditorInsertLine", above: false, selStart: 12, selEnd: 12 }).model;
  assert(
    Boolean(chapIns.chapterEditorDraft && chapIns.chapterEditorDraft.text.includes("\n  \n")),
    "EditorInsertLine in chapter scope keeps newly opened indented line in chapterEditorDraft",
  );
  const chapUndo = step(chapIns, { _tag: "EditorUndo" }).model;
  assert(
    Boolean(chapUndo.chapterEditorDraft && !chapUndo.chapterEditorDraft.text.includes("\n  \n")),
    "EditorUndo in chapter scope restores pre-edit chapterEditorDraft cleanly",
  );

  // EditorNewline preserves auto-date stamping AND 2-space block indentation
  const nlSrc = 'by human:dylan\n\n@ROM.8.28\n  note "Auto indent test"';
  const nlModel = { ...rawShortBase, source: nlSrc };
  const afterNl = step(nlModel, { _tag: "EditorNewline", selStart: nlSrc.length, selEnd: nlSrc.length }).model;
  assert(
    /note "Auto indent test" \[date \d{4}-\d{2}-\d{2}\]\n  $/.test(afterNl.source) &&
      afterNl.editorCursor === afterNl.source.length,
    `EditorNewline must stamp date and inherit 2-space indent (got ${JSON.stringify(afterNl.source)})`,
  );

  // Cmd+Enter below (EditorInsertLine above: false) stamps undated statement lines cleanly,
  // while Cmd+Shift+Enter (above: true) leaves the current line unstamped
  const insBelowSrc = "by human:dylan\n\n@1PE.4.7-9\n  mark gold #passage-memory";
  const insBelowModel = { ...rawShortBase, source: insBelowSrc, editorCursor: insBelowSrc.length - 4 };
  const afterInsBelow = step(insBelowModel, {
    _tag: "EditorInsertLine",
    above: false,
    selStart: insBelowSrc.length - 4,
    selEnd: insBelowSrc.length - 4,
  }).model;
  assert(
    /  mark gold #passage-memory \[date \d{4}-\d{2}-\d{2}\]\n  $/.test(afterInsBelow.source),
    `EditorInsertLine(above: false) must stamp undated statement line before opening line below (got ${JSON.stringify(afterInsBelow.source)})`,
  );
  const afterInsAbove = step(insBelowModel, {
    _tag: "EditorInsertLine",
    above: true,
    selStart: insBelowSrc.length - 4,
    selEnd: insBelowSrc.length - 4,
  }).model;
  assert(
    !afterInsAbove.source.includes("[date "),
    "EditorInsertLine(above: true) must not auto-stamp the line below",
  );

  // One-tap Stamp Today button (canStampToday + EditorStampToday + Undo) across mark, note body, and @REF
  const stampSrc =
    "by human:dylan\n\n@1PE.4.7-9\n  mark gold #passage-memory\n  xref -> COL.3.12 [date 2026-12-26]\n  note: #compassion\n    Compassion follows prayer.\n";
  const markCursor = stampSrc.indexOf("#passage-memory") + 3;
  const stampModel = { ...rawShortBase, source: stampSrc, editorCursor: markCursor };
  const stampWs = getDerivedWorkspace(
    stampModel.source,
    stampModel.layers,
    stampModel.translation,
    stampModel.primaryEnabled,
  );
  const stampStateBefore = computeScriptDrawerState(stampModel, stampWs, "2026-12-26", null);
  assert(stampStateBefore.canStampToday === true, "canStampToday must be true when caret is on undated mark");
  const stampPillBeforeJson = JSON.stringify(App.view(stampModel, {}));
  assert(
    stampPillBeforeJson.includes("raw-stamp-btn is-ready"),
    "Raw top pill must render enabled raw-stamp-btn when caret sits on an undated statement",
  );
  const afterStampMark = step(stampModel, { _tag: "EditorStampToday" }).model;
  assert(
    /  mark gold #passage-memory \[date \d{4}-\d{2}-\d{2}\]/.test(afterStampMark.source),
    `EditorStampToday must stamp today's date onto undated mark (got ${JSON.stringify(afterStampMark.source)})`,
  );
  const stampStateAfter = computeScriptDrawerState(
    afterStampMark,
    getDerivedWorkspace(
      afterStampMark.source,
      afterStampMark.layers,
      afterStampMark.translation,
      afterStampMark.primaryEnabled,
    ),
    "2026-12-26",
    null,
  );
  assert(
    stampStateAfter.canStampToday === false,
    "canStampToday must turn false once the active mark line has a date",
  );
  const undoneStamp = step(afterStampMark, { _tag: "EditorUndo" }).model;
  assert(undoneStamp.source === stampSrc, "EditorUndo must revert EditorStampToday cleanly");

  // EditorStampToday on a note prose line stamps its enclosing note: header
  const proseCursor = stampSrc.indexOf("Compassion follows");
  const proseModel = { ...rawShortBase, source: stampSrc, editorCursor: proseCursor };
  const afterStampProse = step(proseModel, { _tag: "EditorStampToday" }).model;
  assert(
    /  note: #compassion \[date \d{4}-\d{2}-\d{2}\]/.test(afterStampProse.source),
    `EditorStampToday on note body prose must stamp its note: header (got ${JSON.stringify(afterStampProse.source)})`,
  );

  // Scoped Chapter view must NOT light up canStampToday when the document already sets header `date`
  const hdrDatedSrc =
    "title \"Study\"\nv11n eng\nby human:dylan\ndate 2026-12-20\n\n@ROM.8.1\n  mark gold \"no condemnation\" [by human:dylanshade]\n";
  const hdrDatedModel = {
    ...rawShortBase,
    source: hdrDatedSrc,
    currentChapter: "ROM.8",
    scriptScope: "chapter" as const,
    editorCursor: 20,
  };
  const hdrDatedWs = getDerivedWorkspace(
    hdrDatedModel.source,
    hdrDatedModel.layers,
    hdrDatedModel.translation,
    hdrDatedModel.primaryEnabled,
  );
  const hdrDatedState = computeScriptDrawerState(hdrDatedModel, hdrDatedWs, "2027-01-01", null);
  assert(
    hdrDatedState.canStampToday === false,
    "canStampToday must be false in Chapter scope when document header.date already dates statements",
  );

  // `read <date> #tag` parses cleanly with 0 errors and preserves tags through inline composer
  const readTagSrc = "by human:dylan\n\n@ROM.8\n  read 2027-01-01 #mens-bstudy\n";
  const readTagDoc = parseDocument(readTagSrc);
  assert(
    readTagDoc.diagnostics.length === 0 &&
      readTagDoc.artifacts.length === 1 &&
      readTagDoc.artifacts[0]?.kind === "read" &&
      readTagDoc.artifacts[0].tags.length === 1 &&
      readTagDoc.artifacts[0].tags[0] === "#mens-bstudy",
    `read <date> #tag must parse cleanly with tags attached (got ${JSON.stringify(readTagDoc)})`,
  );
  const inlineReadTagged = applyInlineInputToSource(
    "by human:dylan\n",
    "HAG.2",
    "read 2027-01-01 #mens-bstudy",
    "human:dylan",
  );
  assert(
    inlineReadTagged.includes("  read 2027-01-01 #mens-bstudy"),
    `applyInlineInputToSource must preserve #tags on read statements (got ${inlineReadTagged})`,
  );

  // E011 guidance on `mark <date> #tag` preserves the date into `[date ...]` (styleless mark) and offers `read`
  const markDatedBadSrc = "by human:dylan\n\n@HEB.12\n  mark 2026-10-24 #favorite\n";
  const markDatedBadDoc = parseDocument(markDatedBadSrc);
  const markDatedGuided = guideDocumentDiagnostics(markDatedBadSrc, markDatedBadDoc.diagnostics, {
    todayIso: "2027-01-01",
  });
  const markDatedE011 = markDatedGuided.find((g) => g.code === "E011");
  assert(
    Boolean(markDatedE011) &&
      markDatedE011!.fixes.some((f) => f.replacement[0]?.trim() === "mark #favorite [date 2026-10-24]") &&
      markDatedE011!.fixes.some((f) => f.replacement[0]?.trim() === "read 2026-10-24 #favorite"),
    `E011 guidance for mark <date> #tag must preserve date into [date ...] and offer read (got ${JSON.stringify(markDatedE011)})`,
  );
  const markDatedGoodDoc = parseDocument("by human:dylan\n\n@HEB.12\n  mark #favorite [date 2026-10-24]\n");
  assert(
    markDatedGoodDoc.diagnostics.length === 0 &&
      markDatedGoodDoc.artifacts.length === 1 &&
      markDatedGoodDoc.artifacts[0]?.kind === "mark" &&
      markDatedGoodDoc.artifacts[0].style === "none" &&
      markDatedGoodDoc.artifacts[0].tags[0] === "#favorite",
    `mark #favorite [date 2026-10-24] must parse cleanly as styleless mark (got ${JSON.stringify(markDatedGoodDoc)})`,
  );

  // Spaced human actor header (`by human:"dylan shade"`) must NOT stamp redundant `[by human:"dylan shade"]` on notes/marks
  const spacedHeaderSrc = 'title "Personal"\nv11n eng\nby human:"dylan shade"\n';
  const spacedModalModel = step(
    {
      ...booted.model,
      source: spacedHeaderSrc,
      authorId: "dylan shade",
      currentChapter: "ROM.8",
    },
    { _tag: "OpenVerseDock", ref: "ROM.8.1" },
  ).model;
  const spacedNoteModel = step(
    step(spacedModalModel, { _tag: "InlineInput", value: "Future promise today.", cursor: 21 }).model,
    { _tag: "SubmitInline" },
  ).model;
  assert(
    spacedNoteModel.source.includes("Future promise today.") &&
      !spacedNoteModel.source.includes('[by human:"dylan shade"'),
    `Submitting a note under matching spaced header must not emit redundant [by ...] (got ${JSON.stringify(spacedNoteModel.source)})`,
  );
  const spacedModalJson = JSON.stringify(App.view(spacedNoteModel, {}));
  assert(
    !spacedModalJson.includes('"dylan shade"'),
    "Passage Modal must hide redundant self-author label for matching spaced human actor",
  );

  // EditorSelectAll clears active multi-cursors cleanly
  const mcBeforeSelectAll = step(rawShortBase, {
    _tag: "ToggleMultiCursorAt",
    offset: lineStartOffset(rawShortBase.source, 5),
    prevAnchor: lineStartOffset(rawShortBase.source, 4),
    prevHead: lineStartOffset(rawShortBase.source, 4),
  }).model;
  assert(mcBeforeSelectAll.editorCursors.length === 2, "Setup: 2 cursors active");
  const afterSelAll = step(mcBeforeSelectAll, { _tag: "EditorSelectAll" }).model;
  assert(
    afterSelAll.editorCursors.length === 0 && afterSelAll.editorCursor === rawShortBase.source.length,
    "EditorSelectAll clears multi-cursors and selects full active text",
  );

  // F12 EditorOpenRefAtCursor jumps to Reader at the ref under caret
  const refOffset = rawShortBase.source.indexOf("@ROM.8.28") + 3;
  const f12Jumped = step(rawShortBase, { _tag: "EditorOpenRefAtCursor", offset: refOffset }).model;
  assert(
    f12Jumped.viewMode === "reader" && f12Jumped.currentChapter === "ROM.8",
    "EditorOpenRefAtCursor (F12) opens the ref under caret in Reader",
  );

  // CloseScriptFind selects active Find match in editor, and StepScriptFindMatch (Cmd+G) steps while Find is closed
  const findSetup = step(
    step(rawShortBase, { _tag: "OpenScriptFind", withReplace: false }).model,
    { _tag: "SetScriptFindQuery", value: "mark" },
  ).model;
  const closedKeepMatch = step(findSetup, { _tag: "CloseScriptFind" }).model;
  const firstMarkEnd = rawShortBase.source.indexOf("mark") + 4;
  assert(
    !closedKeepMatch.findOpen && closedKeepMatch.editorCursor === firstMarkEnd,
    `CloseScriptFind must keep active match selected in editor (expected cursor ${firstMarkEnd}, got ${closedKeepMatch.editorCursor})`,
  );
  const steppedClosed = step(closedKeepMatch, { _tag: "StepScriptFindMatch", delta: 1 }).model;
  const secondMarkEnd = rawShortBase.source.indexOf("mark", firstMarkEnd) + 4;
  assert(
    !steppedClosed.findOpen && steppedClosed.editorCursor === secondMarkEnd,
    `StepScriptFindMatch (Cmd+G) when Find is closed must jump & select next match (expected ${secondMarkEnd}, got ${steppedClosed.editorCursor})`,
  );

  // Clickable http(s):// URLs inside note: prose (Web RAW data-raw-url + F12 + Reader <a> new tab)
  const urlSegs = splitTextWithUrls("See (https://en.wikipedia.org/wiki/Grace_(Christianity)) and https://example.com/a.");
  assert(
    urlSegs.filter((s) => s.kind === "url").map((s) => s.url).join("|") ===
      "https://en.wikipedia.org/wiki/Grace_(Christianity)|https://example.com/a",
    `splitTextWithUrls must keep balanced parens and strip trailing sentence punctuation (got ${JSON.stringify(urlSegs)})`,
  );
  assert(
    splitTextWithUrls("javascript:alert(1) data:text/html,hi").every((s) => s.kind === "text"),
    "splitTextWithUrls must reject non-http(s) schemes",
  );
  const urlNoteSrc = [
    "by human:dylan",
    "",
    "@ROM.8.1",
    "  note: [date 2026-12-18]",
    "    See https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways for context.",
    "",
  ].join("\n");
  const urlPos = urlNoteSrc.indexOf("https://") + 10;
  assert(
    urlAtTextOffset(urlNoteSrc, urlPos) === "https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways",
    "urlAtTextOffset resolves full https URL including fragment at caret",
  );
  const rawUrlModel = { ...rawShortBase, source: urlNoteSrc, currentChapter: "ROM.8", visibleChapters: ["ROM.8"] };
  const rawUrlJson = JSON.stringify(App.view(rawUrlModel, {}));
  assert(
    rawUrlJson.includes('"data-raw-url":"https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways"'),
    "Raw highlight layer renders non-blocking data-raw-url spans for https URLs",
  );
  const f12UrlStep = step(rawUrlModel, { _tag: "EditorOpenRefAtCursor", offset: urlPos });
  assert(
    f12UrlStep.commands.length === 1,
    "EditorOpenRefAtCursor (F12) on an https URL emits OpenUrlInNewTab command",
  );
  const readerUrlJson = JSON.stringify(
    App.view({ ...rawUrlModel, viewMode: "reader" as const, marginNotes: "preview" as const }, {}),
  );
  assert(
    readerUrlJson.includes("note-url-link") &&
      readerUrlJson.includes('"target":"_blank"') &&
      readerUrlJson.includes("https://www.desiringgod.org/articles/from-this-day-onward#:~:text=In%20what%20ways"),
    "Reader margin/inline notes render clickable https URLs opening in a new tab",
  );

  // Dedicated Spaces sheet & Open .leaf Library state transitions
  const openLibStep = step(rawUrlModel, { _tag: "OpenLibraryImport" });
  assert(
    openLibStep.model.openPanel === "spaces-sheet" &&
      openLibStep.model.spacesTab === "library" &&
      openLibStep.model.pasteImportOpen === false,
    "OpenLibraryImport opens the dedicated Spaces sheet directly on the Library tab",
  );
  const catLibStep = step(openLibStep.model, { _tag: "SetLibraryCategory", category: "creeds" });
  const qLibStep = step(catLibStep.model, { _tag: "SetLibraryQuery", query: "westminster" });
  const bkLibStep = step(qLibStep.model, { _tag: "SetLibraryBook", packId: "geneva", book: "JHN" });
  assert(
    bkLibStep.model.libraryCategory === "creeds" &&
      bkLibStep.model.libraryQuery === "westminster" &&
      bkLibStep.model.librarySelectedBooks.geneva === "JHN",
    "Library category, query, and per-pack book selection update cleanly",
  );
  const closeLibStep = step(bkLibStep.model, { _tag: "CloseLibraryImport" });
  assert(closeLibStep.model.openPanel === "none", "CloseLibraryImport closes the unified Spaces sheet cleanly");

  // Full .leaf selection defaults to complete full work while preserving per-book subsections
  const sampleShardedPack: LibraryPack = {
    id: "geneva",
    category: "study-notes",
    title: "Geneva Bible Notes (1599)",
    shortTitle: "Geneva 1599",
    author: "Geneva Reformers",
    by: "source:geneva",
    description: "Historic Reformation notes.",
    license: "Public Domain",
    licenseUrl: null,
    upstreamUrl: "https://bible.helloao.org/api/c/geneva/complete.simple.json",
    kind: "sharded",
    notes: 540,
    xrefs: 0,
    chains: 0,
    rawBytes: 119264,
    brBytes: 31310,
    gzBytes: 37280,
    path: "helloao/geneva.leaf",
    sha256: "full1",
    books: {
      GEN: { path: "helloao/geneva/GEN.leaf", notes: 40, xrefs: 0, chains: 0, rawBytes: 5264, brBytes: 1310, gzBytes: 2280, sha256: "g1" },
      ROM: { path: "helloao/geneva/ROM.leaf", notes: 500, xrefs: 0, chains: 0, rawBytes: 114000, brBytes: 30000, gzBytes: 35000, sha256: "r1" },
    },
  };
  assert(
    pickDefaultBookForPack(sampleShardedPack, "ROM") === FULL_PACK_BOOK_CODE &&
      fullWorkOptionLabel(sampleShardedPack) === "Full work (2 books)",
    "Sharded library packs with full .leaf default to FULL_PACK_BOOK_CODE with book count label",
  );
  const fullPackSel = resolvePackSelection(sampleShardedPack, FULL_PACK_BOOK_CODE);
  const bookPackSel = resolvePackSelection(sampleShardedPack, "ROM");
  assert(
    Boolean(fullPackSel && fullPackSel.isFull && fullPackSel.path === "helloao/geneva.leaf" && fullPackSel.filename === "geneva.leaf"),
    "resolvePackSelection(ALL) resolves the complete whole-work .leaf path and filename",
  );
  assert(
    Boolean(bookPackSel && !bookPackSel.isFull && bookPackSel.path === "helloao/geneva/ROM.leaf" && bookPackSel.filename === "geneva-rom.leaf"),
    "resolvePackSelection(ROM) resolves the per-book subsection .leaf shard cleanly",
  );

  // Separate page view (solo .leaf, personal notes off) + ephemeral joined overlay
  const personalStudySrc = [
    'title "Personal Study"',
    "v11n eng",
    "by human:dylan",
    "",
    "@ROM.8.1",
    "  note:",
    "    My personal study reflection.",
    "",
  ].join("\n");
  const genevaRomSrc = [
    'title "Geneva 1599 — Romans"',
    "v11n eng",
    "by source:geneva",
    "",
    "@ROM.8.1",
    "  note:",
    "    Geneva note on no condemnation.",
    "",
  ].join("\n");
  const catenaMatSrc = [
    'title "Catena Aurea — Matthew"',
    "v11n eng",
    "by source:catena",
    "",
    "@MAT.5.3",
    "  note:",
    "    Chrysostom on the poor in spirit.",
    "",
  ].join("\n");

  const soloBase = {
    ...App.init({}).model,
    source: personalStudySrc,
    primaryEnabled: true,
    layers: [],
    currentChapter: "ROM.8",
    visibleChapters: ["ROM.8", "ROM.9"],
    viewMode: "reader" as const,
    openPanel: "spaces-sheet" as const,
    spacesTab: "library" as const,
  };
  const openedSolo = step(soloBase, {
    _tag: "LibraryPackDownloaded",
    ok: true,
    packId: "geneva",
    filename: "geneva-rom.leaf",
    label: "Geneva 1599 — Romans",
    source: genevaRomSrc,
    mode: "solo",
    error: null,
  }).model;
  assert(
    !openedSolo.primaryEnabled &&
      openedSolo.openPanel === "none" &&
      openedSolo.source === personalStudySrc &&
      openedSolo.currentChapter === "ROM.8" &&
      openedSolo.layers.length === 1 &&
      openedSolo.layers[0].enabled,
    "Opening a library .leaf solo hides personal notes, closes Spaces sheet without opening Merge, and never mutates study.leaf",
  );
  const soloWs = getDerivedWorkspace(
    openedSolo.source,
    openedSolo.layers,
    openedSolo.translation,
    openedSolo.primaryEnabled,
  );
  assert(
    soloWs.allNotes.length === 1 &&
      soloWs.allNotes[0].text.includes("Geneva note") &&
      soloWs.allNotes[0].sourceFile === "geneva-rom.leaf" &&
      !soloWs.allNotes.some((n) => n.text.includes("My personal study reflection")),
    "Solo separate .leaf view excludes personal study.leaf notes and tags commentary artifacts with sourceFile",
  );
  const soloReaderJson = JSON.stringify(App.view(openedSolo, {}));
  assert(
    !soloReaderJson.includes("leaf-switcher-bar") &&
      !soloReaderJson.includes("migration-ribbon") &&
      !soloReaderJson.includes("No chapter notes yet") &&
      soloReaderJson.includes("is-alt-space"),
    "Reader renders zero top switcher chrome or personal chapter starter during solo external space view, marking the Interleaf pill icon subtly instead",
  );

  // Tapping the Interleaf icon opens the full-screen Washi Spaces & Library ledger directly in 1 click (no 2-hop popover)
  const spacesOpenModel = step(openedSolo, { _tag: "TogglePanel", panel: "spaces-sheet" }).model;
  const spacesSheetJson = JSON.stringify(App.view(spacesOpenModel, {}));
  assert(
    spacesOpenModel.openPanel === "spaces-sheet" &&
      spacesOpenModel.spacesTab === "spaces" &&
      spacesSheetJson.includes("spaces-sheet") &&
      spacesSheetJson.includes("spaces-topbar") &&
      spacesSheetJson.includes("spaces-search-input") &&
      spacesSheetJson.includes("My notes") &&
      spacesSheetJson.includes("study.leaf") &&
      spacesSheetJson.includes("Download study.leaf") &&
      spacesSheetJson.includes("Geneva 1599 — Romans") &&
      spacesSheetJson.includes("geneva-rom.leaf") &&
      spacesSheetJson.includes("Library") &&
      spacesSheetJson.includes("Local & Imported") &&
      !spacesSheetJson.includes("spaces-quick-picker") &&
      !spacesSheetJson.includes("float-dock"),
    "Interleaf pill icon opens the full-screen Washi Spaces ledger directly in 1 click with no 2-hop quick picker and hides float-dock",
  );
  const libraryTabModel = step(spacesOpenModel, { _tag: "SetSpacesTab", tab: "library" }).model;
  const libraryTabJson = JSON.stringify(App.view(libraryTabModel, {}));
  assert(
    libraryTabModel.spacesTab === "library" &&
      libraryTabJson.includes("spaces-cat-bar") &&
      !libraryTabJson.includes("Brotli-11"),
    "Library tab renders single-row text category bar without verbose Brotli-11 summary chrome",
  );
  const spacesClosedModel = step(spacesOpenModel, { _tag: "TogglePanel", panel: "spaces-sheet" }).model;
  assert(
    spacesClosedModel.openPanel === "none",
    "Toggling spaces-sheet while open closes back to the Reader cleanly",
  );

  // Auto-grouping collapses sharded works cleanly and preserves bounded preview limits
  const sampleCatalog: LibraryCatalog = {
    version: 1,
    bucket: "interleaf-library",
    updatedAt: "2026-12-19T00:00:00Z",
    totals: { packs: 1, files: 3, notes: 540, xrefs: 0, chains: 0, rawBytes: 120000, brBytes: 31000, gzBytes: 37000 },
    packs: [sampleShardedPack],
  };
  const localStubSrc = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n";
  const manyLayers = [
    { id: "layer:geneva-rom.leaf", name: "geneva-rom.leaf", source: genevaRomSrc, enabled: false },
    { id: "layer:geneva-gen.leaf", name: "geneva-gen.leaf", source: genevaRomSrc, enabled: false },
    { id: "layer:geneva.leaf", name: "geneva.leaf", source: genevaRomSrc, enabled: false },
    { id: "layer:alpha.leaf", name: "alpha.leaf", source: localStubSrc, enabled: false },
    { id: "layer:beta.leaf", name: "beta.leaf", source: localStubSrc, enabled: false },
    { id: "layer:gamma.leaf", name: "gamma.leaf", source: localStubSrc, enabled: false },
    { id: "layer:delta.leaf", name: "delta.leaf", source: localStubSrc, enabled: false },
    { id: "layer:epsilon.leaf", name: "epsilon.leaf", source: localStubSrc, enabled: true },
  ];
  const groupedPreview = groupLoadedSpaces(manyLayers, sampleCatalog, "", new Set());
  const localGrp = groupedPreview.find((g) => g.id === "local");
  const studyGrp = groupedPreview.find((g) => g.id === "study-notes");
  assert(
    Boolean(
      studyGrp &&
        studyGrp.works.length === 1 &&
        studyGrp.works[0].title === "Geneva 1599" &&
        studyGrp.works[0].entries.length === 3 &&
        studyGrp.works[0].entries[0].scopeLabel === "Full work" &&
        studyGrp.works[0].entries[1].scopeLabel === "Genesis" &&
        studyGrp.works[0].entries[2].scopeLabel === "Romans",
    ),
    "groupLoadedSpaces collapses sharded pack files into one work with Full work + canonical book order",
  );
  assert(
    Boolean(
      localGrp &&
        localGrp.totalWorks === 5 &&
        localGrp.works.length === 4 &&
        localGrp.hiddenCount === 1 &&
        localGrp.works.some((w) => w.title === "Epsilon" && w.hasActive),
    ),
    "groupLoadedSpaces bounds categories > 4 works while keeping the active space visible",
  );
  const groupedExpanded = groupLoadedSpaces(manyLayers, sampleCatalog, "", new Set(["local"]));
  const localExpanded = groupedExpanded.find((g) => g.id === "local");
  assert(
    Boolean(localExpanded && localExpanded.works.length === 5 && localExpanded.hiddenCount === 0),
    "Expanding a bounded Spaces category reveals all hidden works",
  );
  const groupedFiltered = groupLoadedSpaces(manyLayers, sampleCatalog, "romans", new Set());
  assert(
    groupedFiltered.length === 1 &&
      groupedFiltered[0].works.length === 1 &&
      groupedFiltered[0].works[0].entries.length === 1 &&
      groupedFiltered[0].works[0].entries[0].name === "geneva-rom.leaf",
    "Searching Spaces filters works and book shards accurately",
  );
  // MRU reordering on ViewLeafSolo moves selected space to index 0
  const mruModel = step({ ...spacesOpenModel, layers: manyLayers }, {
    _tag: "ViewLeafSolo",
    id: "layer:gamma.leaf",
    closePanel: true,
  }).model;
  assert(
    mruModel.layers[0]?.id === "layer:gamma.leaf" && mruModel.layers[0]?.enabled === true && mruModel.openPanel === "none",
    "ViewLeafSolo promotes selected space to MRU index 0 and closes the Spaces sheet",
  );

  // Personal notes never sprout Send to buttons even when small external spaces are loaded
  const personalVerseDock = {
    ...openedSolo,
    primaryEnabled: true,
    layers: openedSolo.layers.map((l) => ({ ...l, enabled: false })),
    selAnchor: "ROM.8.1",
    selFocus: "ROM.8.1",
  };
  const personalDockJson = JSON.stringify(App.view(personalVerseDock, {}));
  assert(
    personalDockJson.includes("My personal study reflection.") && !personalDockJson.includes("Send to"),
    "Personal study.leaf notes stay uncluttered and never show Send to buttons",
  );

  // Tapping a verse with an external note offers "Send to study.leaf" preserving author, source & tags
  const soloVerseDock = { ...openedSolo, selAnchor: "ROM.8.1", selFocus: "ROM.8.1" };
  const soloDockJson = JSON.stringify(App.view(soloVerseDock, {}));
  assert(
    soloDockJson.includes("Send to study.leaf") && soloDockJson.includes("Geneva note on no condemnation."),
    "Passage Dock on an external space shows Send to study.leaf for external commentary notes",
  );
  const sentToStudy = step(soloVerseDock, {
    _tag: "SendArtifactToLeaf",
    artifactKey: `note:${soloWs.allNotes[0].id}`,
    targetId: "__primary__",
    kind: "note",
    ref: soloWs.allNotes[0].ref,
    text: soloWs.allNotes[0].text,
    tags: ["#reformed"],
    by: soloWs.allNotes[0].blame.by,
    date: soloWs.allNotes[0].blame.date ?? null,
    verifiedBy: soloWs.allNotes[0].blame.verifiedBy ?? null,
    verifiedDate: soloWs.allNotes[0].blame.verifiedDate ?? null,
    originFile: soloWs.allNotes[0].sourceFile ?? null,
  }).model;
  assert(
    !sentToStudy.primaryEnabled &&
      sentToStudy.source.includes("Geneva note on no condemnation.") &&
      sentToStudy.source.includes("by source:geneva") &&
      sentToStudy.source.includes("#geneva-rom") &&
      sentToStudy.source.includes("#reformed") &&
      parseDocument(sentToStudy.source).diagnostics.length === 0,
    "SendArtifactToLeaf copies note into study.leaf with exact author/source, tags, zero diagnostics, and keeps active space intact",
  );
  const sentDockJson = JSON.stringify(App.view(sentToStudy, {}));
  assert(
    sentDockJson.includes("Sent to study.leaf"),
    "After sending an artifact, Passage Dock reflects Sent to study.leaf feedback",
  );

  // Clicking Raw (</>) while viewing a solo commentary opens THAT commentary's .leaf (read-only, NOT study.leaf, zero top switcher bar)
  const soloRawModel = { ...openedSolo, viewMode: "raw" as const, scriptScope: "chapter" as const };
  const soloRawJson = JSON.stringify(App.view(soloRawModel, {}));
  assert(
    !soloRawJson.includes("leaf-switcher-bar") &&
      soloRawJson.includes("Geneva note on no condemnation.") &&
      !soloRawJson.includes("My personal study reflection.") &&
      soloRawJson.includes('"readonly":"true"'),
    "Raw view with a solo commentary open renders that commentary's .leaf read-only (not study.leaf) with zero extra switcher bar",
  );
  const blockedRawEdit = step(soloRawModel, {
    _tag: "EditorInput",
    value: "@ROM.8.1\n  note:\n    Overwrite attempt",
    cursor: 10,
  }).model;
  assert(
    blockedRawEdit.source === personalStudySrc,
    "Read-only Raw view must ignore EditorInput and never mutate personal study.leaf",
  );

  // Ephemeral joined overlay (toggling personal notes ON alongside commentary from Spaces menu)
  const overlaidWithPersonal = step(openedSolo, { _tag: "TogglePrimaryOverlay" }).model;
  assert(
    overlaidWithPersonal.primaryEnabled &&
      overlaidWithPersonal.source === personalStudySrc &&
      overlaidWithPersonal.layers[0].enabled,
    "TogglePrimaryOverlay joins personal notes ephemerally without mutating study.leaf",
  );
  const overlayWs = getDerivedWorkspace(
    overlaidWithPersonal.source,
    overlaidWithPersonal.layers,
    overlaidWithPersonal.translation,
    overlaidWithPersonal.primaryEnabled,
  );
  assert(
    overlayWs.allNotes.some((n) => n.text.includes("My personal study reflection")) &&
      overlayWs.allNotes.some((n) => n.text.includes("Geneva note")),
    "Ephemeral overlay workspace merges personal notes and commentary notes together",
  );
  const overlayReaderJson = JSON.stringify(App.view(overlaidWithPersonal, {}));
  assert(
    !overlayReaderJson.includes("leaf-switcher-bar") && overlayReaderJson.includes("is-alt-space"),
    "Reader renders zero top switcher bar even when overlaid, keeping Spaces exclusively on the Interleaf pill icon",
  );

  // Clicking Raw (</>) with multiple .leaf files toggled ON renders ONE merged .leaf file with preserved blame
  const mergedRawModel = { ...overlaidWithPersonal, viewMode: "raw" as const, scriptScope: "chapter" as const };
  const mergedRawJson = JSON.stringify(App.view(mergedRawModel, {}));
  assert(
    mergedRawJson.includes("My personal study reflection.") &&
      mergedRawJson.includes("Geneva note on no condemnation.") &&
      mergedRawJson.includes("source:geneva") &&
      mergedRawModel.source === personalStudySrc,
    "Raw view with multiple .leaf files toggled on renders one ephemeral merged .leaf preserving source:geneva blame",
  );

  // Opening a book-specific commentary solo while reading Romans jumps to its first chapter (MAT.5)
  const openedMatSolo = step(overlaidWithPersonal, {
    _tag: "LibraryPackDownloaded",
    ok: true,
    packId: "catena",
    filename: "catena-mat.leaf",
    label: "Catena Aurea — Matthew",
    source: catenaMatSrc,
    mode: "solo",
    error: null,
  }).model;
  assert(
    !openedMatSolo.primaryEnabled &&
      openedMatSolo.currentChapter === "MAT.5" &&
      openedMatSolo.layers.filter((l) => l.enabled).map((l) => l.name).join(",") === "catena-mat.leaf",
    "Opening a book-specific commentary solo disables prior layers and jumps to its first chapter",
  );

  // Guard: disabling the last enabled layer while personal notes are off returns cleanly to study.leaf
  const afterDisableLast = step(openedMatSolo, {
    _tag: "ToggleLayer",
    id: "layer:catena-mat.leaf",
  }).model;
  assert(
    afterDisableLast.primaryEnabled && afterDisableLast.layers.every((l) => !l.enabled),
    "Disabling the last active layer while personal notes are off falls back cleanly to personal study.leaf",
  );

  // Returning to solo personal notes via ViewLeafSolo(__primary__) clears overlays and restores editable Raw
  const backToPersonal = step(overlaidWithPersonal, {
    _tag: "ViewLeafSolo",
    id: "__primary__",
  }).model;
  assert(
    backToPersonal.primaryEnabled && backToPersonal.layers.every((l) => !l.enabled),
    "ViewLeafSolo(__primary__) returns cleanly to solo personal study.leaf",
  );
  const backPersonalReaderJson = JSON.stringify(App.view(backToPersonal, {}));
  assert(
    !backPersonalReaderJson.includes("leaf-switcher-bar") && !backPersonalReaderJson.includes("is-alt-space"),
    "Returning to personal study.leaf solo renders pure Reader with zero switcher bar and standard Interleaf icon",
  );
  const backPersonalRawJson = JSON.stringify(
    App.view({ ...backToPersonal, viewMode: "raw" as const, scriptScope: "chapter" as const }, {}),
  );
  assert(
    backPersonalRawJson.includes("My personal study reflection.") &&
      !backPersonalRawJson.includes("Geneva note on no condemnation.") &&
      !backPersonalRawJson.includes('"readonly":"true"'),
    "Switching back to My notes solo restores editable study.leaf in Raw",
  );
  const noLayersJson = JSON.stringify(App.view({ ...backToPersonal, layers: [] }, {}));
  assert(
    !noLayersJson.includes("leaf-switcher-bar"),
    "When no extra .leaf files are loaded, Reader renders zero extra switcher chrome",
  );

  // Unlimited user-created .leaf spaces + independent ON/OFF toggling + full Reader & Raw editing
  {
    const basePersonal = {
      ...App.init({}).model,
      source: personalStudySrc,
      primaryEnabled: true,
      layers: [],
      currentChapter: "ROM.8",
      visibleChapters: ["ROM.8", "ROM.9"],
      viewMode: "reader" as const,
      openPanel: "none" as const,
    };

    // Open inline New Space creator inside Spaces sheet
    const newOpen = step(basePersonal, { _tag: "OpenNewSpace" }).model;
    assert(
      newOpen.openPanel === "spaces-sheet" &&
        newOpen.spacesTab === "spaces" &&
        newOpen.newSpaceOpen === true,
      "OpenNewSpace opens the Spaces sheet with the inline New Space input active",
    );
    const newOpenJson = JSON.stringify(App.view(newOpen, {}));
    assert(
      newOpenJson.includes("spaces-new-form") && newOpenJson.includes('role":"switch"'),
      "Spaces sheet renders inline New Space form and ON/OFF toggle switches",
    );

    // Create multiple custom spaces (including duplicates, punctuation, reserved name, and blank fallback)
    const typedDraft = step(newOpen, { _tag: "NewSpaceInput", value: "Sermon Prep" }).model;
    const afterSermon = step(typedDraft, { _tag: "CreateSpace" }).model;
    assert(
      afterSermon.layers.length === 1 &&
        afterSermon.layers[0].name === "sermon-prep.leaf" &&
        afterSermon.layers[0].editable === true &&
        afterSermon.layers[0].enabled === true &&
        afterSermon.primaryEnabled === false &&
        afterSermon.openPanel === "none" &&
        afterSermon.source === personalStudySrc &&
        parseDocument(afterSermon.layers[0].source).diagnostics.length === 0,
      "CreateSpace creates a valid editable .leaf space, opens it solo, and leaves study.leaf untouched",
    );

    // Duplicate name, reserved name ("study"), punctuation ("Paul's Letters"), and >5 spaces
    let multiSpaces = step(afterSermon, { _tag: "CreateSpace", name: "Sermon Prep" }).model;
    multiSpaces = step(multiSpaces, { _tag: "CreateSpace", name: "study" }).model;
    multiSpaces = step(multiSpaces, { _tag: "CreateSpace", name: "Paul's Letters" }).model;
    multiSpaces = step(multiSpaces, { _tag: "CreateSpace", name: "" }).model;
    multiSpaces = step(multiSpaces, { _tag: "CreateSpace", name: "Geneva" }).model;
    assert(
      multiSpaces.layers.length === 6 &&
        new Set(multiSpaces.layers.map((l) => l.name)).size === 6 &&
        !multiSpaces.layers.some((l) => l.name === "study.leaf") &&
        multiSpaces.layers.every((l) => l.editable === true && parseDocument(l.source).diagnostics.length === 0),
      "Users can create unlimited collision-free custom .leaf spaces with valid headers",
    );

    // Custom space named "Geneva" stays in My Spaces (custom), never hijacked by Open Library pack grouping
    const customGroups = groupLoadedSpaces(multiSpaces.layers, sampleCatalog, "", new Set());
    const mySpacesGrp = customGroups.find((g) => g.id === "custom");
    assert(
      Boolean(
        mySpacesGrp &&
          mySpacesGrp.label === "My Spaces" &&
          mySpacesGrp.totalWorks === 6 &&
          customGroups.every((g) => g.id !== "study-notes") &&
          mySpacesGrp.works.some((w) => w.title === "Geneva" && w.hasActive),
      ),
      "Custom spaces group under My Spaces with exact header titles and never collide with Open Library packs",
    );

    // Independent ON/OFF toggling: turn Sermon Prep + Paul's Letters + My notes all ON together
    const sermonId = "layer:sermon-prep.leaf";
    const paulsId = "layer:paul-s-letters.leaf";
    let toggled = step(multiSpaces, { _tag: "ViewLeafSolo", id: sermonId, closePanel: true }).model;
    assert(
      !toggled.primaryEnabled &&
        toggled.layers.filter((l) => l.enabled).map((l) => l.id).join(",") === sermonId,
      "ViewLeafSolo focuses custom space solo without jumping chapters",
    );

    // Highlight & note inside custom space solo writes to sermon-prep.leaf, NOT study.leaf!
    toggled = step(toggled, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
    toggled = step(toggled, { _tag: "QuickMark", style: "gold" }).model;
    toggled = step(toggled, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
    toggled = step(toggled, { _tag: "InlineInput", value: "Sermon intro point #sunday", cursor: 26 }).model;
    toggled = step(toggled, { _tag: "SubmitInline" }).model;
    const sermonLayerAfterWrite = toggled.layers.find((l) => l.id === sermonId)!;
    assert(
      !toggled.primaryEnabled &&
        toggled.source === personalStudySrc &&
        sermonLayerAfterWrite.source.includes("mark gold") &&
        sermonLayerAfterWrite.source.includes("Sermon intro point") &&
        sermonLayerAfterWrite.source.includes("#sunday") &&
        parseDocument(sermonLayerAfterWrite.source).diagnostics.length === 0,
      "Highlights and notes written while in a custom space solo write directly into that space's .leaf without mutating study.leaf",
    );

    // Space Rename CRUD: update title + auto-derived .leaf filename, then custom .leaf filename, preserving annotations & activeWriteSpaceId
    let ren = step(toggled, { _tag: "StartRenameSpace", id: sermonId }).model;
    assert(
      ren.renamingSpaceId === sermonId &&
        ren.renameSpaceTitleDraft === "Sermon Prep" &&
        ren.renameSpaceFileDraft === "sermon-prep.leaf",
      "StartRenameSpace pre-fills title and current .leaf filename",
    );
    ren = step(ren, { _tag: "RenameSpaceTitleInput", value: "Fall Romans Series" }).model;
    assert(
      ren.renameSpaceFileDraft === "fall-romans-series.leaf",
      "Editing space title auto-derives collision-free .leaf filename until filename is manually edited",
    );
    ren = step(ren, { _tag: "CommitRenameSpace" }).model;
    const renamedId = "layer:fall-romans-series.leaf";
    const renamedLayer = ren.layers.find((l) => l.id === renamedId);
    assert(
      Boolean(
        renamedLayer &&
          renamedLayer.name === "fall-romans-series.leaf" &&
          ren.renamingSpaceId === null &&
          ren.activeWriteSpaceId === renamedId &&
          parseDocument(renamedLayer.source).header.title === "Fall Romans Series" &&
          renamedLayer.source.includes("Sermon intro point") &&
          parseDocument(renamedLayer.source).diagnostics.length === 0,
      ),
      "CommitRenameSpace updates title header via Rust core, filename, id, and activeWriteSpaceId while preserving annotations",
    );
    // Custom explicit .leaf filename rename + reserved filename guard ("study.leaf" -> "study-2.leaf")
    ren = step(ren, { _tag: "StartRenameSpace", id: renamedId }).model;
    ren = step(ren, { _tag: "RenameSpaceFileInput", value: "romans_ch8" }).model;
    ren = step(ren, { _tag: "CommitRenameSpace" }).model;
    const customFileLayer = ren.layers.find((l) => l.id === "layer:romans_ch8.leaf");
    assert(
      Boolean(
        customFileLayer &&
          customFileLayer.name === "romans_ch8.leaf" &&
          parseDocument(customFileLayer.source).header.title === "Fall Romans Series",
      ),
      "CommitRenameSpace supports independent custom .leaf filename while keeping display title",
    );
    // CancelRenameSpace leaves layer untouched
    const beforeCancel = ren.layers;
    ren = step(ren, { _tag: "StartRenameSpace", id: "layer:romans_ch8.leaf" }).model;
    ren = step(ren, { _tag: "CancelRenameSpace" }).model;
    assert(ren.renamingSpaceId === null && ren.layers === beforeCancel, "CancelRenameSpace aborts rename cleanly");

    // Edit and delete note inside custom space via Passage Dock
    const sermonWs = getDerivedWorkspace(toggled.source, toggled.layers, toggled.translation, toggled.primaryEnabled);
    const sermonNote = sermonWs.allNotes.find((n) => n.text.includes("Sermon intro point"))!;
    assert(Boolean(sermonNote && sermonNote.sourceFile === "sermon-prep.leaf"), "Custom space note appears in derived workspace");
    let editedCustom = step(toggled, {
      _tag: "StartEditNote",
      startLine: sermonNote.line,
      endLine: sermonNote.endLine,
      text: sermonNote.text,
      sourceFile: sermonNote.sourceFile ?? null,
    }).model;
    editedCustom = step(editedCustom, { _tag: "EditNoteInput", value: "Updated sermon outline" }).model;
    editedCustom = step(editedCustom, { _tag: "SaveEditNote" }).model;
    assert(
      editedCustom.source === personalStudySrc &&
        editedCustom.layers.find((l) => l.id === sermonId)!.source.includes("Updated sermon outline") &&
        !editedCustom.primaryEnabled,
      "Editing an existing note in a custom space updates that custom .leaf in place",
    );

    // Raw </> mode on a custom space solo is EDITABLE (not read-only) and edits sermon-prep.leaf directly!
    const customRaw = step(editedCustom, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model;
    const customRawJson = JSON.stringify(App.view(customRaw, {}));
    assert(
      customRawJson.includes("Updated sermon outline") &&
        !customRawJson.includes("My personal study reflection.") &&
        !customRawJson.includes('"readonly":"true"'),
      "Raw </> view on a solo custom space is editable and shows only that space's .leaf",
    );
    const customRawTyped = step(customRaw, {
      _tag: "EditorInput",
      value: `${customRaw.layers.find((l) => l.id === sermonId)!.source.trimEnd()}\n\n@ROM.8.2\n  note:\n    Typed directly in Raw.\n`,
      cursor: 120,
    }).model;
    assert(
      customRawTyped.source === personalStudySrc &&
        customRawTyped.layers.find((l) => l.id === sermonId)!.source.includes("Typed directly in Raw."),
      "Typing in Raw </> while viewing a solo custom space edits that space and never mutates study.leaf",
    );

    // Toggle Paul's Letters ON and My notes ON simultaneously — all 3 active & merged!
    let multiActive = step({ ...customRawTyped, viewMode: "reader" as const }, { _tag: "ToggleLayer", id: paulsId }).model;
    multiActive = step(multiActive, { _tag: "TogglePrimaryOverlay" }).model;
    assert(
      multiActive.primaryEnabled === true &&
        multiActive.layers.filter((l) => l.enabled).length === 2,
      "Users can toggle My notes and multiple custom .leaf spaces ON simultaneously",
    );
    // Switching destination space while 2+ editable spaces are active directs new notes to chosen space
    multiActive = step(multiActive, { _tag: "SetActiveWriteSpace", id: paulsId }).model;
    multiActive = step(multiActive, { _tag: "OpenVerseDock", ref: "ROM.8.1" }).model;
    const multiDockJson = JSON.stringify(App.view(multiActive, {}));
    assert(
      multiDockJson.includes("dock-space-select") && multiDockJson.includes("Paul's Letters"),
      "Passage Dock renders destination space selector when 2+ editable spaces are active",
    );
    multiActive = step(multiActive, { _tag: "InlineInput", value: "Theme for Paul's Letters", cursor: 24 }).model;
    multiActive = step(multiActive, { _tag: "SubmitInline" }).model;
    assert(
      multiActive.source === personalStudySrc &&
        multiActive.layers.find((l) => l.id === paulsId)!.source.includes("Theme for Paul's Letters"),
      "New notes route cleanly to the selected active editable space when multiple spaces are toggled ON",
    );

    // Toggle My notes OFF, then toggle Paul's Letters OFF, then toggle Sermon Prep OFF -> falls back to My notes
    let windingDown = step(multiActive, { _tag: "TogglePrimaryOverlay" }).model;
    assert(!windingDown.primaryEnabled && windingDown.layers.filter((l) => l.enabled).length === 2, "My notes toggles OFF cleanly");
    windingDown = step(windingDown, { _tag: "ToggleLayer", id: paulsId }).model;
    assert(!windingDown.primaryEnabled && windingDown.layers.filter((l) => l.enabled).map((l) => l.id).join(",") === sermonId, "Toggling one custom space OFF leaves the other active");
    windingDown = step(windingDown, { _tag: "ToggleLayer", id: sermonId }).model;
    assert(windingDown.primaryEnabled && windingDown.layers.every((l) => !l.enabled), "Toggling the last active custom space OFF falls back cleanly to My notes");

    // Full-screen Spaces sheet keeps itself open when toggling any space row or switch
    const multiNoSel = step(multiActive, { _tag: "ClearSelection" }).model;
    const sheetOpenModel = step(multiNoSel, { _tag: "TogglePanel", panel: "spaces-sheet" }).model;
    const sheetSpacesJson = JSON.stringify(App.view(sheetOpenModel, {}));
    assert(
      sheetOpenModel.openPanel === "spaces-sheet" &&
        sheetSpacesJson.includes('role":"switch"') &&
        !sheetSpacesJson.includes("ViewLeafSolo"),
      "Full-screen Spaces ledger exposes ON/OFF toggle switches in place without ViewLeafSolo closePanel clicks",
    );
    const afterSheetToggleLayer = step(sheetOpenModel, { _tag: "ToggleLayer", id: paulsId }).model;
    const afterSheetTogglePrimary = step(afterSheetToggleLayer, { _tag: "TogglePrimaryOverlay" }).model;
    assert(
      afterSheetToggleLayer.openPanel === "spaces-sheet" &&
        afterSheetTogglePrimary.openPanel === "spaces-sheet",
      "Toggling spaces in the Spaces ledger keeps the sheet open",
    );

    // Deleting a manually created editable space requires confirmation with exact artifact counts
    const reqDeleteCustom = step(sheetOpenModel, { _tag: "RequestRemoveLayer", id: sermonId }).model;
    assert(
      reqDeleteCustom.pendingDeleteSpaceId === sermonId &&
        reqDeleteCustom.layers.some((l) => l.id === sermonId),
      "RequestRemoveLayer on a manually created space stages confirmation instead of deleting immediately",
    );
    const confirmDeleteJson = JSON.stringify(App.view(reqDeleteCustom, {}));
    assert(
      confirmDeleteJson.includes("space-delete-confirm") &&
        confirmDeleteJson.includes("3 annotations (1 mark, 2 notes) will be permanently deleted."),
      "Deletion confirmation states the exact count and breakdown of annotations to be permanently deleted",
    );
    const cancelledDelete = step(reqDeleteCustom, { _tag: "CancelDeleteSpace" }).model;
    assert(
      cancelledDelete.pendingDeleteSpaceId === null &&
        cancelledDelete.layers.some((l) => l.id === sermonId),
      "Cancelling space deletion preserves the custom space untouched",
    );
    // Empty custom space also requires confirmation explicitly reporting 0 annotations
    const emptyCustomId = "layer:sermon-prep-2.leaf";
    const expandedSheet = step(sheetOpenModel, { _tag: "ToggleSpacesGroup", group: "custom" }).model;
    const reqDeleteEmpty = step(expandedSheet, { _tag: "RequestRemoveLayer", id: emptyCustomId }).model;
    const confirmEmptyJson = JSON.stringify(App.view(reqDeleteEmpty, {}));
    assert(
      reqDeleteEmpty.pendingDeleteSpaceId === emptyCustomId &&
        confirmEmptyJson.includes("0 annotations"),
      "Deleting an empty manually created space also requires confirmation stating 0 annotations",
    );
    const confirmedDelete = step(reqDeleteCustom, { _tag: "RemoveLayer", id: sermonId }).model;
    assert(
      confirmedDelete.pendingDeleteSpaceId === null &&
        !confirmedDelete.layers.some((l) => l.id === sermonId),
      "Confirming deletion permanently removes the custom space",
    );
    // Read-only imported/library spaces remove immediately without nagging confirmation
    const withReadOnlyPack = {
      ...sheetOpenModel,
      layers: [
        ...sheetOpenModel.layers,
        { id: "layer:geneva-rom.leaf", name: "geneva-rom.leaf", source: 'title "Geneva"\n@ROM.8.1\n  note:\n    x\n', enabled: false },
      ],
    };
    const removedReadOnly = step(withReadOnlyPack, { _tag: "RequestRemoveLayer", id: "layer:geneva-rom.leaf" }).model;
    assert(
      removedReadOnly.pendingDeleteSpaceId === null &&
        !removedReadOnly.layers.some((l) => l.id === "layer:geneva-rom.leaf"),
      "RequestRemoveLayer removes read-only library/imported spaces immediately",
    );
  }

  // Large .leaf optimization: scoped workspace + 400-line windowed syntax highlighting + Find jump
  {
    const longProse = "Calvin expounds on the free mercy of God in Christ with thorough clarity and pastoral comfort. ".repeat(40);
    const bigBlocks: string[] = [
      'title "Calvin Stress Test"',
      "v11n eng",
      "by source:calvin",
      "",
      "@GEN.1.1",
      "  note:",
      `    In the beginning God created heaven and earth. ${longProse}`,
      "",
    ];
    for (let i = 1; i <= 115; i++) {
      const v = ((i - 1) % 38) + 1;
      bigBlocks.push(`@ROM.8.${v}`);
      bigBlocks.push("  note:");
      bigBlocks.push(`    Entry ${i}: ${longProse}`);
      bigBlocks.push(`    Cross-check [[ISA.53.5]] and @ROM.8.28.`);
      bigBlocks.push("");
    }
    bigBlocks.push("@REV.22.21");
    bigBlocks.push("  note:");
    bigBlocks.push("    Final benediction needle-calvin-window-target.");
    bigBlocks.push("");
    const bigSource = bigBlocks.join("\n");
    assert(bigSource.length > 410_000, "Stress-test .leaf exceeds large-layer threshold (>400 KB)");

    const scopedWs = getDerivedWorkspace(
      personalStudySrc,
      [{ id: "layer:calvin.leaf", name: "calvin.leaf", source: bigSource, enabled: true }],
      "BSB",
      false,
      ["ROM.8"],
    );
    assert(
      scopedWs.allNotes.length === 115 &&
        scopedWs.allNotes.every((n) => n.ref.startsWith("ROM.8.")),
      "Large active layer (>400 KB) scopes workspace indexing to visibleChapters instead of parsing all books",
    );

    const bigRawModel = {
      ...soloBase,
      primaryEnabled: false,
      layers: [{ id: "layer:calvin.leaf", name: "calvin.leaf", source: bigSource, enabled: true }],
      viewMode: "raw" as const,
      scriptScope: "all" as const,
      rawWindowStart: 0,
    };
    const bigRawJson = JSON.stringify(App.view(bigRawModel, {}));
    assert(
      bigRawJson.includes("code-window-view") &&
        bigRawJson.includes("raw-window-pager") &&
        bigRawJson.includes("Lines 1–400 of") &&
        bigRawJson.includes("tok-anchor") &&
        bigRawJson.includes("tok-kw") &&
        bigRawJson.includes("tok-blame-source") &&
        !bigRawJson.includes("is-plain-large"),
      "Large read-only .leaf renders 400-line windowed viewer with full syntax highlighting and pager (no plain-text blackout)",
    );

    const pagedModel = step(bigRawModel, { _tag: "SetRawWindowStart", line: 400 }).model;
    const pagedJson = JSON.stringify(App.view(pagedModel, {}));
    assert(
      pagedModel.rawWindowStart === 400 &&
        pagedJson.includes("Lines 401–") &&
        pagedJson.includes("tok-anchor"),
      "SetRawWindowStart advances to the next 400-line syntax-highlighted window cleanly",
    );

    const findOpened = step(bigRawModel, { _tag: "OpenScriptFind", withReplace: false }).model;
    const findHit = step(findOpened, {
      _tag: "SetScriptFindQuery",
      value: "needle-calvin-window-target",
    }).model;
    const findHitJson = JSON.stringify(App.view(findHit, {}));
    assert(
      findHit.rawWindowStart >= 400 &&
        findHitJson.includes("needle-calvin-window-target") &&
        findHitJson.includes("code-find-match"),
      "Find in large windowed .leaf automatically jumps rawWindowStart to the match's window and highlights it",
    );
  }

  // VaultHydrated with pendingOpenLayer (Landing Open in Reader handoff) boots into solo view
  const hydratedSolo = step(
    { ...soloBase, pendingOpenLayer: "geneva-rom.leaf" },
    {
      _tag: "VaultHydrated",
      source: personalStudySrc,
      layers: [{ id: "layer:geneva-rom.leaf", name: "geneva-rom.leaf", source: genevaRomSrc, enabled: true }],
      commits: [],
      oauthEnabled: false,
      obsidianFolder: null,
      account: null,
      accountJustSignedIn: false,
      accountError: null,
      oauthCode: null,
      oauthInstallationId: null,
      oauthError: null,
      yvOAuthEnabled: false,
      yvCallback: null,
      yvError: null,
    },
  ).model;
  assert(
    !hydratedSolo.primaryEnabled &&
      hydratedSolo.pendingOpenLayer === null &&
      hydratedSolo.layers.length === 1 &&
      hydratedSolo.layers[0].enabled,
    "VaultHydrated honors pendingOpenLayer from Landing handoff by opening the layer solo",
  );
}

// Saved Query Views as 2-way editable Raw views (stored in workspace prefs, never mutating .leaf)
{
  const viewSrc = [
    'title "Study"',
    "v11n eng",
    "by human:dylan",
    "",
    "@GEN.1.1",
    "  note: #grace",
    "    Grace at creation.",
    "",
    "@PSA.23.1",
    "  mark blue #shepherd",
    "",
    "@ROM.8.1",
    "  mark gold #justification",
    "  note: #grace",
    "    No condemnation.",
    "",
  ].join("\n");
  const baseViewModel = {
    ...App.init({}).model,
    source: viewSrc,
    savedViews: [],
    activeViewId: null,
    viewMode: "reader" as const,
    openPanel: "omni" as const,
    omniInput: "notes where tag = #grace",
  };
  const savedStep = step(baseViewModel, {
    _tag: "OmniSaveView",
    name: "Grace notes",
    query: "notes where tag = #grace",
    openInRaw: true,
  });
  const savedM = savedStep.model;
  assert(
    savedM.source === viewSrc &&
      savedM.savedViews.length === 1 &&
      savedM.savedViews[0].name === "Grace notes" &&
      savedM.viewMode === "raw" &&
      savedM.scriptScope === "view" &&
      savedM.activeViewId === savedM.savedViews[0].id,
    "OmniSaveView(openInRaw: true) saves query view without mutating .leaf and activates it in Raw",
  );
  const rawViewHtml = JSON.stringify(App.view(savedM, {}));
  assert(
    rawViewHtml.includes("Grace notes") &&
      rawViewHtml.includes("notes where tag = #grace") &&
      rawViewHtml.includes("2 blocks"),
    "Raw view renders saved view label, query banner, and matched block count",
  );
  // 2-way edit inside the saved query view splices back cleanly without dropping @PSA.23.1
  const editedSlice = [
    "@GEN.1.1",
    "  note: #grace",
    "    Grace at creation.",
    "",
    "@ROM.8.1",
    "  mark gold #justification",
    "  note: #grace",
    "    Zero condemnation in Christ.",
  ].join("\n");
  const editedM = step(savedM, { _tag: "EditorInput", value: editedSlice, cursor: editedSlice.length }).model;
  assert(
    editedM.source.includes("@PSA.23.1") &&
      editedM.source.includes("Zero condemnation in Christ.") &&
      !editedM.source.includes("No condemnation."),
    "2-way editing inside a saved query Raw view updates matching blocks while preserving untouched passages",
  );
  // Deleting an active saved view gracefully falls back to All scope
  const deletedM = step(editedM, { _tag: "OmniDeleteSavedView", id: savedM.savedViews[0].id }).model;
  assert(
    deletedM.savedViews.length === 0 && deletedM.scriptScope === "all" && deletedM.activeViewId === null,
    "Deleting an active saved query view falls back cleanly to All scope",
  );
}

// Verify Reader -> Graph View URL handoff carries active imported library space & chapter
{
  const urlPrimary = graphUrlForModel(
    { layers: [{ id: "layer:quotingpassages.leaf", name: "quotingpassages.leaf", source: "", enabled: false }], primaryEnabled: true, currentChapter: "ROM.8" },
    "xrefs",
  );
  assert(urlPrimary === "/graph?chapter=ROM.8", `Primary space Graph URL should carry chapter only (got ${urlPrimary})`);

  const urlLibrary = graphUrlForModel(
    { layers: [{ id: "layer:quotingpassages.leaf", name: "quotingpassages.leaf", source: "", enabled: true }], primaryEnabled: false, currentChapter: "ROM.8" },
    "xrefs",
  );
  assert(
    urlLibrary === "/graph?layer=quotingpassages.leaf&chapter=ROM.8",
    `Active library space Graph URL must carry layer and chapter (got ${urlLibrary})`,
  );

  const urlHistory = graphUrlForModel(
    { layers: [{ id: "layer:westminster-confession-of-faith.leaf", name: "westminster-confession-of-faith.leaf", source: "", enabled: true }], primaryEnabled: false, currentChapter: "GEN.1" },
    "history",
  );
  assert(
    urlHistory === "/graph?tab=history&layer=westminster-confession-of-faith.leaf&chapter=GEN.1",
    `History Graph URL must preserve tab, layer, and chapter (got ${urlHistory})`,
  );

  // OpenExportMenu from Omnibox lands directly on scriptTab === "export"
  const exportRes = step({ ...App.init({}).model, openPanel: "omni" }, { _tag: "OpenExportMenu" });
  assert(
    exportRes.model.openPanel === "script" && exportRes.model.scriptTab === "export",
    `OpenExportMenu must open the script popover directly on the export tab (got ${exportRes.model.openPanel}/${exportRes.model.scriptTab})`,
  );
}

// Verify client-side note bold/italic emphasis in Raw (asterisks visible) & Rendered/Engraver views
{
  const cases = [
    "Plain text with no asterisks.",
    "Check *katakrima* and **no condemnation** and ***Abba, Father!*** here.",
    "**Bold with *nested italic* inside** and **bold *tail***.",
    "See **[[ROM.8.1]]** and *@GAL.4.6* today.",
    "Math 2 * 3 * 4 and 5*x*2 and * bullet and *unclosed stay plain.",
    "URL https://example.com/a*b*c stays plain.",
  ];
  for (const s of cases) {
    const parts = splitNoteEmphasis(s);
    assert(
      parts.map((p) => p.text).join("") === s,
      `splitNoteEmphasis must preserve exact 1:1 characters for: ${s}`,
    );
    const rawToks = tokenizeNoteBodyLine(s);
    assert(
      rawToks.map((t) => t.text).join("") === s,
      `tokenizeNoteBodyLine must preserve exact 1:1 characters for: ${s}`,
    );
  }

  const rawToks = tokenizeNoteBodyLine("    - **Key:** *katakrima* (***verdict***) in **[[ROM.8.1]]**");
  assert(
    rawToks.some((t) => t.kind === "md-marker" && t.text === "**") &&
      rawToks.some((t) => t.kind === "md-bold" && t.text === "Key:") &&
      rawToks.some((t) => t.kind === "md-marker" && t.text === "*") &&
      rawToks.some((t) => t.kind === "md-italic" && t.text === "katakrima") &&
      rawToks.some((t) => t.kind === "md-marker" && t.text === "***") &&
      rawToks.some((t) => t.kind === "md-bold-italic" && t.text === "verdict") &&
      rawToks.some((t) => t.kind === "ref" && t.text === "ROM.8.1"),
    `Raw note line must keep asterisks visible as md-marker while styling bold/italic/refs: ${JSON.stringify(rawToks)}`,
  );

  // Math, asterisk bullets, and URLs with `*` must NOT trigger emphasis
  assert(
    tokenizeNoteBodyLine("  2 * 3 * 4 and 5*x*2 and * bullet and https://example.com/a*b*c").every(
      (t) => t.kind === "plain",
    ),
    "Math, spaced asterisk bullets, and URLs with `*` must stay plain in Raw note bodies",
  );

  // Nested bold + italic
  const nested = splitNoteEmphasis("**bold *italic* end**");
  assert(
    nested.some((p) => p.kind === "bold" && p.text === "bold ") &&
      nested.some((p) => p.kind === "bold-italic" && p.text === "italic") &&
      nested.some((p) => p.kind === "bold" && p.text === " end"),
    `Nested bold+italic failed: ${JSON.stringify(nested)}`,
  );

  // Engraver inline runs strip `*` markers and carry bold/italic flags
  const engRuns = tokenizeNoteInline("**Key:** *katakrima* in [[ROM.8.1]]");
  assert(
    !engRuns.some((r) => r.text.includes("*")) &&
      engRuns.some((r) => r.text === "Key:" && r.bold === true) &&
      engRuns.some((r) => r.text === "katakrima" && r.italic === true) &&
      engRuns.some((r) => r.kind === "ref" && r.text === "Romans 8:1"),
    `Engraver tokenizeNoteInline must strip markers and set bold/italic: ${JSON.stringify(engRuns)}`,
  );
}

// Proposal Triage Mode: pure queue derivation, skip/prev, verify, dismiss, undo, open passage & completion
{
  const triageSeedSource = [
    "by human:dylan",
    "",
    "@ROM.8.1",
    '  mark blue "no condemnation" [by ai:claude-sonnet-4]',
    "  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]",
    "  note: #justification [by ai:claude-sonnet-4]",
    "    Forensic acquittal in Christ.",
    "",
    'chain "Gospel Spine" [rel fulfills, by ai:gemini-4-neon]',
    "  GEN.3.15 -> ISA.53.5 -> ROM.8.3",
    "",
  ].join("\n");

  const seeded = { ...booted.model, source: triageSeedSource, authorId: "dylan" };
  const initialItems = collectPrimaryProposals(parseDocument(triageSeedSource));
  assert(
    initialItems.length === 4 &&
      initialItems[0]!.kind === "mark" &&
      initialItems[1]!.kind === "xref" &&
      initialItems[2]!.kind === "note" &&
      initialItems[3]!.kind === "chain",
    "collectPrimaryProposals collects mark, xref, note, and chain once (excluding synthetic chain xrefs)",
  );

  // Omnibox surfaces Triage action when primary unverified proposals exist
  const omniWithProposals = step(seeded, { _tag: "TogglePanel", panel: "omni" }).model;
  const omniWithProposalsHtml = JSON.stringify(App.view(omniWithProposals, {}));
  assert(
    omniWithProposalsHtml.includes("Triage proposed AI") &&
      omniWithProposalsHtml.includes("omni-action-count") &&
      omniWithProposalsHtml.includes('"4"'),
    "Omnibox launchpad surfaces Triage proposed AI with live primary proposal count badge",
  );

  // Open Triage mode
  let tm = step(seeded, { _tag: "OpenTriage" }).model;
  assert(
    tm.openPanel === "triage" &&
      tm.triageVerifiedCount === 0 &&
      tm.triageDismissedCount === 0 &&
      tm.triageUndoStack.length === 0,
    "OpenTriage opens triage panel with clean session counters",
  );
  const triageHtml = JSON.stringify(App.view(tm, {}));
  assert(
    triageHtml.includes("1 / 4") &&
      triageHtml.includes("ai:claude") &&
      triageHtml.includes("triage-raw-pane") &&
      !triageHtml.includes("PROPOSED TRIAGE") &&
      !triageHtml.includes("RAW .LEAF"),
    "Triage modal stays quiet: compact 1 / 4 counter, ai:claude pill, and silent Matte Sumi Ink raw .leaf strip",
  );

  // Skip first item (mark) -> xref surfaces, Prev restores mark to front
  tm = step(tm, { _tag: "TriageSkipCurrent" }).model;
  const afterSkipQueue = orderTriageQueue(collectPrimaryProposals(parseDocument(tm.source)), tm.triageSkippedKeys);
  assert(
    afterSkipQueue[0]!.kind === "xref" && afterSkipQueue[afterSkipQueue.length - 1]!.kind === "mark",
    "TriageSkipCurrent rotates active proposal to end of queue",
  );
  tm = step(tm, { _tag: "TriagePrevSkipped" }).model;
  const afterPrevQueue = orderTriageQueue(collectPrimaryProposals(parseDocument(tm.source)), tm.triageSkippedKeys);
  assert(afterPrevQueue[0]!.kind === "mark", "TriagePrevSkipped restores previously skipped proposal to front");

  // Verify active item (mark) -> preserves original by ai:* and stamps verified human:dylan
  tm = step(tm, { _tag: "TriageVerifyCurrent" }).model;
  assert(
    tm.triageVerifiedCount === 1 &&
      tm.triageUndoStack.length === 1 &&
      tm.source.includes("by ai:claude-sonnet-4, verified human:dylan") &&
      collectPrimaryProposals(parseDocument(tm.source)).length === 3,
    "TriageVerifyCurrent stamps human verification while preserving original AI attribution",
  );

  // Dismiss next active item (xref) -> removes xref line cleanly
  tm = step(tm, { _tag: "TriageDismissCurrent" }).model;
  assert(
    tm.triageDismissedCount === 1 &&
      tm.triageUndoStack.length === 2 &&
      !tm.source.includes("ISA.53.5 [rel fulfills") &&
      collectPrimaryProposals(parseDocument(tm.source)).length === 2,
    "TriageDismissCurrent removes dismissed proposal lines and records undo snapshot",
  );

  // Undo dismiss -> restores xref line and decrements dismissed count
  tm = step(tm, { _tag: "TriageUndo" }).model;
  assert(
    tm.triageDismissedCount === 0 &&
      tm.triageVerifiedCount === 1 &&
      tm.source.includes("ISA.53.5 [rel fulfills") &&
      collectPrimaryProposals(parseDocument(tm.source)).length === 3,
    "TriageUndo restores exact previous .leaf source and decrements tally",
  );

  // Open passage from triage jumps to ROM.8.1 and closes triage cleanly
  const jumpedFromTriage = step(tm, { _tag: "TriageOpenPassage" }).model;
  assert(
    jumpedFromTriage.openPanel === "none" &&
      jumpedFromTriage.currentChapter === "ROM.8" &&
      jumpedFromTriage.selAnchor === "ROM.8.1",
    "TriageOpenPassage jumps directly to active proposal's verse and closes triage",
  );

  // Verify remaining 3 items -> reaches calm All caught up completion view
  let finish = tm;
  finish = step(finish, { _tag: "TriageVerifyCurrent" }).model;
  finish = step(finish, { _tag: "TriageDismissCurrent" }).model;
  finish = step(finish, { _tag: "TriageVerifyCurrent" }).model;
  assert(
    collectPrimaryProposals(parseDocument(finish.source)).length === 0 &&
      finish.triageVerifiedCount === 3 &&
      finish.triageDismissedCount === 1,
    "Completing all proposals leaves zero unverified items with accurate session counts",
  );
  const doneHtml = JSON.stringify(App.view(finish, {}));
  assert(
    doneHtml.includes("All reviewed") && doneHtml.includes("triage-done-tally"),
    "Triage completion state renders quiet All reviewed view with icon tally",
  );

  const closed = step(finish, { _tag: "CloseTriage" }).model;
  assert(
    closed.openPanel === "none" && closed.triageUndoStack.length === 0 && closed.triageVerifiedCount === 0,
    "CloseTriage closes modal and clears in-session undo stack",
  );
}

// ---------------------------------------------------------------------------
// Spaced & named human author commit, heirloom preservation & Omnibox query
// ---------------------------------------------------------------------------
{
  const grandpaSrc = 'title "Family Study"\nv11n eng\nby human:"Grandpa Joe"\n\n@ROM.8.1\n  mark gold\n';
  let am: AppModel = { ...booted.model, source: grandpaSrc, presetId: "saved", authorId: "", authorDraft: "" };
  am = step(am, { _tag: "AuthorDraftInput", value: "  Dylan   Shade  " }).model;
  am = step(am, { _tag: "CommitAuthor" }).model;
  assert(am.authorId === "Dylan Shade" && am.authorDraft === "Dylan Shade", `CommitAuthor must preserve spaced name (got ${am.authorId})`);
  assert(am.source.includes('by human:"Dylan Shade"'), `CommitAuthor must write quoted header actor:\n${am.source}`);
  assert(
    am.source.includes('[by human:"Grandpa Joe"]'),
    `CommitAuthor must stamp heirloom provenance via Rust WASM:\n${am.source}`,
  );
  const parsedAm = parseDocument(am.source);
  assert(parsedAm.diagnostics.length === 0 && parsedAm.header.by === "human:Dylan Shade", "Spaced author commit produces clean valid .leaf");
  assert(
    parsedAm.artifacts[0]?.blame.by === "human:Grandpa Joe",
    "Inherited entry stays attributed to Grandpa Joe",
  );
}

// ---------------------------------------------------------------------------
// Scoped Format & Convert strictly target the active Raw view (not full file)
// ---------------------------------------------------------------------------
{
  const multiChapSrc = `title "Scoped Test"
v11n eng
by human:dylan
date 2026-12-18

@GEN.1.1
  mark   gold   #z #a
  :::
  Untouched Genesis draft
  :::

@HAG.1.14
  mark gold [by human:dylan, date 2026-12-18]
@HAG.1.1
  mark   blue   #b #a

@ROM.8.1
  mark gold
`;
  const baseScoped: AppModel = {
    ...booted.model,
    source: multiChapSrc,
    presetId: "saved",
    layers: [],
    primaryEnabled: true,
    viewMode: "raw",
    orderMode: "canonical",
    scriptScope: "chapter",
    currentChapter: "ROM.8",
    chapterEditorDraft: null,
  };

  // 1. Clean chapter (ROM.8) stays quiet — neither Format nor Convert lights up despite messy GEN.1.1 & HAG.1
  const romWs = getDerivedWorkspace(baseScoped.source, baseScoped.layers, baseScoped.translation, true, ["ROM.8"]);
  const romState = computeScriptDrawerState(baseScoped, romWs, "2026-12-21", null);
  assert(!romState.needsCanonicalFormat, "Clean chapter ROM.8 must not light up Format button");
  assert(!romState.hasConvertDrafts, "Clean chapter ROM.8 must not light up Convert button for GEN.1.1 draft");

  // 2. Messy chapter (HAG.1) lights up Format (not Convert), formats/orders ONLY HAG.1, leaves GEN.1.1 untouched byte-for-byte
  const hagModel: AppModel = { ...baseScoped, currentChapter: "HAG.1" };
  const hagWs = getDerivedWorkspace(hagModel.source, hagModel.layers, hagModel.translation, true, ["HAG.1"]);
  const hagBefore = computeScriptDrawerState(hagModel, hagWs, "2026-12-21", null);
  assert(hagBefore.needsCanonicalFormat, "Messy chapter HAG.1 must light up Format button");
  assert(!hagBefore.hasConvertDrafts, "HAG.1 has no drafts so Convert must stay off");

  const afterHagFmt = step(hagModel, { _tag: "FormatSource" }).model;
  assert(
    afterHagFmt.source.includes("@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::"),
    `Scoped Format in HAG.1 must leave GEN.1.1 messy spacing & draft untouched:\n${afterHagFmt.source}`,
  );
  assert(
    afterHagFmt.source.includes("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold"),
    `Scoped Format in HAG.1 must format & canonically order HAG.1:\n${afterHagFmt.source}`,
  );
  const hagWsAfter = getDerivedWorkspace(afterHagFmt.source, afterHagFmt.layers, afterHagFmt.translation, true, ["HAG.1"]);
  const hagAfterState = computeScriptDrawerState(afterHagFmt, hagWsAfter, "2026-12-21", null);
  assert(!hagAfterState.needsCanonicalFormat, "Formatted HAG.1 must report clean immediately after Format");

  // 3. Scoped Convert converts ONLY the active chapter's draft, leaving GEN.1.1's draft untouched
  const bothDraftsSrc = `by human:dylan

@GEN.1.1
  :::
  Untouched Genesis draft
  :::

@HAG.1.14
  mark gold
  :::
  Sermon takeaway on stirred spirits
  :::
`;
  const hagDraftModel: AppModel = {
    ...baseScoped,
    source: bothDraftsSrc,
    scriptScope: "chapter",
    currentChapter: "HAG.1",
  };
  const hdWs = getDerivedWorkspace(hagDraftModel.source, [], hagDraftModel.translation, true, ["HAG.1"]);
  const hdState = computeScriptDrawerState(hagDraftModel, hdWs, "2026-12-21", null);
  assert(hdState.hasConvertDrafts, "HAG.1 with indented ::: draft must light up Convert");

  const convertToday = todayIsoDate();
  const { convertDraftBlocksWasm } = await import("../src/core/wasm-bridge");
  const convRes = convertDraftBlocksWasm(hdState.activeEditorText, {
    activeTranslation: "BSB",
    today: convertToday,
    hint: "",
    keepProse: false,
    headerSource: hagDraftModel.source,
  });
  assert(convRes.changed && !convRes.preview.includes("Untouched Genesis draft"), "Scoped Convert preview must exclude GEN.1.1 draft");

  let cm = step(hagDraftModel, {
    _tag: "ConvertPreviewReady",
    mode: "inline",
    filename: null,
    rawSource: hdState.activeEditorText,
    hint: "",
    keepProse: false,
    scopedTarget: {
      scope: "chapter",
      currentChapter: "HAG.1",
      viewQuery: null,
      translation: "BSB",
      headerSource: hagDraftModel.source,
      spliceBase: hagDraftModel.source,
    },
    ...convRes,
  }).model;
  // Live hint update preserves scoped target and never pulls in GEN.1.1
  cm = step(cm, { _tag: "SetConvertHint", value: "#sermon" }).model;
  assert(
    cm.pendingConvert !== null &&
      cm.pendingConvert.preview.includes("#sermon") &&
      !cm.pendingConvert.preview.includes("Untouched Genesis draft"),
    "Live SetConvertHint must stay scoped to HAG.1",
  );
  cm = step(cm, { _tag: "ApplyPendingConvert" }).model;
  assert(
    cm.source.includes("@GEN.1.1\n  :::\n  Untouched Genesis draft\n  :::"),
    `Applying scoped Convert in HAG.1 must leave GEN.1.1 draft untouched:\n${cm.source}`,
  );
  assert(
    cm.source.includes(`@HAG.1.14\n  mark gold\n  note: #sermon [via tool:convert, date ${convertToday}]\n    Sermon takeaway on stirred spirits`),
    `Applying scoped Convert in HAG.1 must convert HAG.1.14 draft in place:\n${cm.source}`,
  );

  // 4. Switching to All scope detects remaining GEN.1.1 draft and formats full file
  const allModel: AppModel = { ...cm, scriptScope: "all" };
  const allWs = getDerivedWorkspace(allModel.source, [], allModel.translation, true, ["HAG.1"]);
  const allState = computeScriptDrawerState(allModel, allWs, "2026-12-21", null);
  assert(allState.hasConvertDrafts, "All scope must detect remaining GEN.1.1 draft");

  // 5. Omnibox StageDraftFromOmni -> indexed drafts + tags -> OpenDraftConvert -> multi-witness Evidence Workbench
  let dm = step(baseScoped, {
    _tag: "StageDraftFromOmni",
    text: "Compassion exclusively follows prayer for them #compassion #prayer",
  }).model;
  assert(
    /::: #compassion #prayer \[date \d{4}-\d{2}-\d{2}\]\nCompassion exclusively follows prayer for them\n:::/.test(
      dm.source,
    ),
    `StageDraftFromOmni must append dated canonical ::: block:\n${dm.source}`,
  );
  const dmWs = getDerivedWorkspace(dm.source, [], dm.translation, true, ["ROM.8"]);
  const stagedDraft = dmWs.doc.drafts.find((d) => d.tags.includes("#compassion"));
  assert(Boolean(stagedDraft), "ParsedDocument must index staged ::: draft");
  assert(
    dmWs.allTags.some((t) => t.tag === "#compassion") && dmWs.allTags.some((t) => t.tag === "#prayer"),
    "extractAllTags must index tags from ::: drafts",
  );
  const draftLine = stagedDraft!.line;
  const allDraftLines = dmWs.doc.drafts.map((d) => d.line);
  const firstLine = allDraftLines[0];
  const openFirstRes = convertDraftBlocksWasm(dm.source, {
    activeTranslation: "BSB",
    today: convertToday,
    targetLine: firstLine,
  });
  dm = step(dm, {
    _tag: "ConvertPreviewReady",
    mode: "inline",
    filename: null,
    rawSource: dm.source,
    hint: "",
    keepProse: false,
    targetLine: firstLine,
    draftLines: allDraftLines,
    draftIndex: 0,
    stepAfterApply: true,
    draftText: openFirstRes.focusedDraft?.text ?? "",
    anchorRef: null,
    evidenceRefs: [],
    scopedTarget: null,
    ...openFirstRes,
  }).model;
  assert(
    dm.pendingConvert?.draftLines?.length === 2 && dm.pendingConvert?.targetLine === firstLine,
    "Multi-draft Convert must showcase one draft at a time (1 / 2)",
  );
  // Step to draft 2 / 2 (#compassion #prayer) without touching draft 1 (GEN.1.1)
  dm = step(dm, { _tag: "StepConvertDraft", delta: 1 }).model;
  assert(
    dm.pendingConvert?.targetLine === draftLine && dm.pendingConvert?.draftIndex === 1,
    "StepConvertDraft must advance cleanly to draft 2 / 2",
  );
  dm = step(dm, { _tag: "SelectConvertAnchor", ref: "MAT.5.44" }).model;
  dm = step(dm, { _tag: "ToggleConvertEvidence", ref: "JON.4.2" }).model;
  dm = step(dm, { _tag: "ToggleConvertEvidence", ref: "MAT.9.36-38" }).model;
  dm = step(dm, { _tag: "CycleConvertEvidenceRel", ref: "MAT.9.36-38" }).model;
  dm = step(dm, { _tag: "ApplyPendingConvert" }).model;
  assert(
    dm.pendingConvert !== null && dm.pendingConvert.draftLines?.length === 1,
    "Applying 1 of 2 drafts must leave the other draft untouched and advance to remaining 1 / 1",
  );
  assert(
    dm.source.includes("Untouched Genesis draft") &&
      dm.source.includes("@MAT.5.44") &&
      dm.source.includes("note: #compassion #prayer") &&
      dm.source.includes("xref -> JON.4.2") &&
      dm.source.includes("xref -> MAT.9.36-38 [rel contrasts"),
    `Multi-witness Evidence Workbench Apply must convert only the active draft into Part I .leaf:\n${dm.source}`,
  );

  // Multi-artifact ::: draft renders atomic checklist (all 3 checked, no nested pager, hint collapsed)
  // Unchecking #2 excludes it live and Apply commits #1 & #3 atomically while keeping #2 in :::
  let am: AppModel = {
    ...baseScoped,
    source:
      "by human:dylan\n\n::: #sermon\nRom 8:1 - No condemnation in Christ\ncf. Gal 2:16\nProverbs 16:9 - God establishes our steps\n:::\n",
    layers: [],
    viewMode: "raw" as const,
    scriptScope: "all" as const,
  };
  const sermonLine = parseDocument(am.source).drafts[0]!.line;
  const sermonRes = convertDraftBlocksWasm(am.source, {
    activeTranslation: "BSB",
    today: todayIsoDate(),
    targetLine: sermonLine,
  });
  const sermonStep = step(am, {
    _tag: "ConvertPreviewReady",
    mode: "inline",
    filename: null,
    rawSource: am.source,
    hint: "",
    keepProse: false,
    targetLine: sermonLine,
    draftLines: [sermonLine],
    draftIndex: 0,
    stepAfterApply: false,
    excludedArtifactIndices: [],
    hintOpen: false,
    draftText: sermonRes.focusedDraft?.text ?? "",
    anchorRef: null,
    evidenceRefs: [],
    scopedTarget: null,
    ...sermonRes,
  });
  am = sermonStep.model;
  const convModalJson = JSON.stringify(App.view(am, {}));
  assert(
    am.pendingConvert?.artifacts?.length === 3 &&
      (am.pendingConvert?.excludedArtifactIndices?.length ?? 0) === 0 &&
      convModalJson.includes("convert-checklist") &&
      convModalJson.includes("convert-check-verse") &&
      convModalJson.includes("convert-preview-pane") &&
      convModalJson.includes("Apply 3") &&
      !convModalJson.includes("convert-hint-bar") &&
      !convModalJson.includes('"Cancel"'),
    "Multi-artifact ::: draft must render checklist with verse preview rows, Apply 3, hidden Hint bar, and zero Cancel button",
  );
  const sermonChaps = chaptersForPendingConvert(am.pendingConvert!);
  assert(
    sermonChaps.includes("ROM.8") && sermonChaps.includes("GAL.2") && sermonChaps.includes("PRO.16"),
    `chaptersForPendingConvert must include note anchor and xref target chapters (got: ${sermonChaps.join(", ")})`,
  );
  assert(
    convModalJson.includes("no condemnation for those who are in Christ Jesus") &&
      convModalJson.includes("not justified by works of the law") &&
      convModalJson.includes("heart plans his course"),
    "Multi-artifact checklist must display original Scripture text for ROM.8.1, xref target GAL.2.16, and PRO.16.9",
  );
  assert(
    convModalJson.includes("Romans 8:1 → Galatians 2:16"),
    "Multi-artifact checklist must display xref direction (Romans 8:1 → Galatians 2:16)",
  );

  // Single-attachment ::: draft renders original Scripture text pane above the Matte Sumi Ink .leaf preview,
  // including multi-verse ranges like 1SA.18.5-11 in full (7 verses)
  const singleSamSource = "by human:dylan\n\n::: 1 sam 18:5-11\nSaul envied David\n:::\n";
  const singleSamLine = parseDocument(singleSamSource).drafts[0]!.line;
  const singleSamRes = convertDraftBlocksWasm(singleSamSource, {
    activeTranslation: "BSB",
    today: todayIsoDate(),
    targetLine: singleSamLine,
  });
  const singleSamModel = step(
    { ...baseScoped, source: singleSamSource, layers: [], viewMode: "raw" as const, scriptScope: "all" as const },
    {
      _tag: "ConvertPreviewReady",
      mode: "inline",
      filename: null,
      rawSource: singleSamSource,
      hint: "",
      keepProse: false,
      targetLine: singleSamLine,
      draftLines: [singleSamLine],
      draftIndex: 0,
      stepAfterApply: false,
      excludedArtifactIndices: [],
      hintOpen: false,
      draftText: singleSamRes.focusedDraft?.text ?? "",
      anchorRef: null,
      evidenceRefs: [],
      scopedTarget: null,
      ...singleSamRes,
    },
  ).model;
  const singleSamJson = JSON.stringify(App.view(singleSamModel, {}));
  assert(
    singleSamJson.includes("convert-scripture-pane") &&
      singleSamJson.includes("1 Samuel 18:5–11") &&
      singleSamJson.includes("kept a jealous eye on David") &&
      !singleSamJson.includes("convert-scripture-more") &&
      singleSamJson.indexOf("convert-scripture-pane") < singleSamJson.indexOf("convert-preview-pane"),
    "Single-attachment Convert (1SA.18.5-11) must display all 7 original verses above the Matte Sumi Ink .leaf preview",
  );
  // Toggling Hint reveals the optional hint bar on demand
  am = step(am, { _tag: "ToggleConvertHint" }).model;
  assert(
    am.pendingConvert?.hintOpen === true &&
      JSON.stringify(App.view(am, {})).includes("convert-hint-bar"),
    "ToggleConvertHint reveals the optional passage/tag hint bar on demand",
  );
  // Unchecking artifact #2 (cf. Gal 2:16) updates preview live without mutating source until Apply
  am = step(am, { _tag: "ToggleConvertArtifact", index: 1 }).model;
  assert(
    am.pendingConvert?.excludedArtifactIndices?.includes(1) &&
      !am.source.includes("@ROM.8.1") &&
      JSON.stringify(App.view(am, {})).includes("Apply 2"),
    "Unchecking #2 updates button to Apply 2 without mutating study.leaf prematurely",
  );
  // Single atomic Apply commits #1 and #3 while preserving excluded #2 with context in :::
  am = step(am, { _tag: "ApplyPendingConvert" }).model;
  assert(
    am.pendingConvert === null &&
      am.source.includes("@ROM.8.1") &&
      am.source.includes("@PRO.16.9") &&
      am.source.includes("::: #sermon\nROM.8.1\ncf. Gal 2:16\n:::"),
    `Atomic checklist Apply must emit #1 and #3 while preserving unchecked #2 with context:\n${am.source}`,
  );

  // Omnibox UI regression checks for `drafts` query: target select has `drafts`, full ::: preview block renders, Share hidden
  const omniDraftSrc =
    "by human:dylan\n\n:::1 sam 18-21\nSauls quick transition from loving and admiring David to envying him.\n:::\n\n::: #Compassion #prayer\nCompassion exclusively follows prayer for them.\n- Prayer is an act of submission\n- Complaining about someone is a sign you aren't praying for them.\n:::\n";
  const omniModel: AppModel = {
    ...baseScoped,
    source: omniDraftSrc,
    layers: [],
    openPanel: "omni",
    omniInput: "drafts",
    omniCursor: 6,
    omniIndex: 0,
  };
  await ensureStudyTools();
  const omniTree0 = JSON.stringify(App.view(omniModel, {}));
  assert(
    omniTree0.includes('"qt:drafts"') && omniTree0.includes('"tok-anchor"'),
    "Omnibox drafts query must populate `drafts` in target <select> and highlight target keyword",
  );
  assert(
    omniTree0.includes("Sauls quick transition from loving and admiring David to envying him.") &&
      omniTree0.includes("Enter to convert") &&
      !omniTree0.includes("qb-share-btn"),
    "Passage-hinted draft preview must render the full draft block (not hide user prose), show Enter to convert, and hide Share",
  );
  const omniTree1 = JSON.stringify(App.view({ ...omniModel, omniIndex: 1 }, {}));
  assert(
    omniTree1.includes("- Prayer is an act of submission") &&
      omniTree1.includes("- Complaining about someone is a sign you aren") &&
      !omniTree1.includes("omni-preview-note"),
    "Unanchored multi-bullet draft preview must render full ::: block with preserved lines and without duplicated flat note text",
  );
}

// ---------------------------------------------------------------------------
// Open .leaf Library deep-link parsing & URL builder
// ---------------------------------------------------------------------------
{
  const reqRef = parseIncomingLibraryLink(new URLSearchParams("library=john-calvin&ref=ROM.8.1"));
  assert(
    reqRef !== null && reqRef.packId === "john-calvin" && reqRef.book === "ROM" && reqRef.mode === "solo",
    "parseIncomingLibraryLink infers canonical book shard from ref",
  );
  const reqOverlay = parseIncomingLibraryLink(new URLSearchParams("library=TSK&book=all&mode=overlay"));
  assert(
    reqOverlay !== null &&
      reqOverlay.packId === "tsk" &&
      reqOverlay.book === FULL_PACK_BOOK_CODE &&
      reqOverlay.mode === "overlay",
    "parseIncomingLibraryLink supports explicit book=ALL and overlay mode",
  );
  assert(
    parseIncomingLibraryLink(new URLSearchParams("library=../bad")) === null,
    "parseIncomingLibraryLink rejects malformed pack slugs",
  );
  assert(
    buildLibraryReaderHref("john-calvin", "ROM", "ROM.8") === "/?library=john-calvin&book=ROM&ref=ROM.8",
    "buildLibraryReaderHref emits clean shareable deep-link",
  );
  assert(
    buildLibraryReaderHref("john-calvin", FULL_PACK_BOOK_CODE) === "/?library=john-calvin",
    "buildLibraryReaderHref omits redundant book=ALL",
  );
  const mockCat: LibraryCatalog = {
    version: 1,
    bucket: "interleaf-library",
    updatedAt: "2026-12-21T00:00:00Z",
    totals: { packs: 1, files: 1, notes: 10, xrefs: 0, chains: 0, rawBytes: 100, brBytes: 50, gzBytes: 60 },
    packs: [
      {
        id: "westminster_confession_of_faith",
        category: "creeds",
        title: "Westminster Confession",
        shortTitle: "Westminster Confession",
        author: "Westminster Assembly",
        by: "source:wcf",
        description: "Confession",
        license: "Public Domain",
        licenseUrl: null,
        upstreamUrl: "https://example.com",
        kind: "single",
        notes: 10,
        xrefs: 0,
        chains: 0,
        rawBytes: 100,
        brBytes: 50,
        gzBytes: 60,
        path: "creeds/westminster_confession_of_faith.leaf",
      },
    ],
  };
  assert(
    findLibraryPackById(mockCat, "westminster-confession-of-faith")?.id === "westminster_confession_of_faith",
    "findLibraryPackById matches underscore/hyphen normalized slugs",
  );
}

// ---------------------------------------------------------------------------
// Spaces & Library UI .leaf downloads (primary notes, custom spaces, external spaces, multi-shard)
// ---------------------------------------------------------------------------
{
  let sp = step(booted.model, { _tag: "CreateSpace", name: "Sermon Prep" }).model;
  const customSpace = sp.layers.find((l) => l.name === "sermon-prep.leaf");
  assert(customSpace !== undefined && customSpace.editable === true, "CreateSpace adds editable custom .leaf space");

  const extSingle = {
    id: "layer:calvin-romans.leaf",
    name: "calvin-romans.leaf",
    source: 'title "Calvin on Romans"\n\n@ROM.8.1\n  note "No condemnation."\n',
    enabled: false,
    feedUrl: "https://example.com/calvin-romans.leaf",
  };
  const shardRom = {
    id: "layer:matthew-henry-rom.leaf",
    name: "matthew-henry-rom.leaf",
    source: 'title "Matthew Henry"\n\n@ROM.8.1\n  note "Romans note"\n',
    enabled: false,
  };
  const shardGen = {
    id: "layer:matthew-henry-gen.leaf",
    name: "matthew-henry-gen.leaf",
    source: 'title "Matthew Henry"\n\n@GEN.1.1\n  note "Genesis note"\n',
    enabled: false,
  };
  sp = {
    ...sp,
    layers: [...sp.layers, extSingle, shardRom, shardGen],
    openPanel: "spaces-sheet",
    spacesTab: "spaces",
  };

  const spacesViewJson = JSON.stringify(App.view(sp, {}));
  assert(
    spacesViewJson.includes("Download study.leaf"),
    "Spaces & Library sheet renders Download button for primary notes (study.leaf)",
  );
  assert(
    spacesViewJson.includes("Download sermon-prep.leaf"),
    "Spaces & Library sheet renders Download button for custom .leaf space",
  );
  assert(
    spacesViewJson.includes("Download calvin-romans.leaf"),
    "Spaces & Library sheet renders Download button for followed/external .leaf space",
  );
  assert(
    spacesViewJson.includes("Download matthew-henry-rom.leaf") &&
      spacesViewJson.includes("Download matthew-henry-gen.leaf"),
    "Spaces & Library sheet renders Download button for multi-shard .leaf files",
  );

  // Also verify primary notes download stays enabled when primary is solo (no layers enabled)
  const primarySolo = { ...booted.model, openPanel: "spaces-sheet" as const, spacesTab: "spaces" as const, layers: [] };
  const soloViewJson = JSON.stringify(App.view(primarySolo, {}));
  assert(
    soloViewJson.includes("Download study.leaf"),
    "Primary notes Download button renders even when My notes is the only active space",
  );

  // Verify ExportLeaf and ExportLayerLeaf emit ExportLeafFile commands with the right source & filename
  const exportPrimary = step(sp, { _tag: "ExportLeaf" });
  const primaryCmds = JSON.stringify(exportPrimary.commands);
  assert(
    primaryCmds.includes("ExportLeafFile") && primaryCmds.includes("interleaf-study.leaf"),
    "ExportLeaf emits ExportLeafFile for primary notes",
  );

  const exportCustom = step(sp, { _tag: "ExportLayerLeaf", id: customSpace!.id });
  const customCmds = JSON.stringify(exportCustom.commands);
  assert(
    customCmds.includes("ExportLeafFile") && customCmds.includes("sermon-prep.leaf"),
    "ExportLayerLeaf emits ExportLeafFile for custom .leaf space",
  );

  const exportExt = step(sp, { _tag: "ExportLayerLeaf", id: extSingle.id });
  const extCmds = JSON.stringify(exportExt.commands);
  assert(
    extCmds.includes("ExportLeafFile") && extCmds.includes("calvin-romans.leaf"),
    "ExportLayerLeaf emits ExportLeafFile for external/followed .leaf space",
  );
}

// USFM section grouping for Prose-mode margin notes + verse-labeled multi-verse Passage Modal
{
  const romSections = groupChapterBlocksIntoSections("ROM.8", demoMod.layoutForChapter("ROM.8"));
  assert(
    romSections.length >= 4 &&
      romSections[0]?.heading === "Walking by the Spirit" &&
      romSections[0]?.canonicalRef === "ROM.8.1-11" &&
      romSections[0]?.paragraphs.length === 3 &&
      romSections[1]?.heading === "Heirs with Christ" &&
      romSections[1]?.canonicalRef === "ROM.8.12-17",
    `Romans 8 must partition cleanly into USFM sections (got ${romSections.map((s) => `${s.heading}:${s.canonicalRef}`).join(", ")})`,
  );

  // Leading paragraphs before any heading stay grouped in an implicit section
  const leadingSections = groupChapterBlocksIntoSections("GEN.4", [
    { kind: "para", poetry: false, verses: ["GEN.4.1", "GEN.4.2", "GEN.4.3"] },
    { kind: "heading", text: "The Descendants of Adam" },
    { kind: "para", poetry: false, verses: ["GEN.4.4", "GEN.4.5"] },
  ]);
  assert(
    leadingSections.length === 2 &&
      leadingSections[0]?.heading === null &&
      leadingSections[0]?.canonicalRef === "GEN.4.1-3" &&
      leadingSections[1]?.heading === "The Descendants of Adam" &&
      leadingSections[1]?.canonicalRef === "GEN.4.4-5",
    "Paragraphs before the first heading form an implicit leading section so no notes are orphaned",
  );

  assert(
    formatNoteVerseBadge("ROM.8.8", "eng") === "v. 8" &&
      formatNoteVerseBadge("ROM.8.1-4", "eng") === "vv. 1–4" &&
      formatNoteVerseBadge("ISA.52.13-53.12", "eng") === "Isaiah 52:13–53:12" &&
      formatNoteVerseBadge("PSA.51.1", "org") === "v. 3",
    "formatNoteVerseBadge formats single verses, ranges, cross-chapter refs, and v11n shifts",
  );

  const multiNoteSecSrc = [
    "by human:dylan",
    "",
    "@ROM.8.1",
    '  note "First note in Walking by the Spirit"',
    "",
    "@ROM.8.4",
    '  note "Second note in paragraph 1"',
    "",
    "@ROM.8.9",
    '  note "Third note in paragraph 3"',
    "",
    "@ROM.8.10",
    '  note "Fourth note on v. 10"',
    '  note "Fifth note on v. 10"',
    '  note "Sixth note on v. 10"',
    "",
    "@ROM.8.15",
    '  note "Single note in Heirs with Christ"',
    "",
  ].join("\n");

  const secMarkersModel = {
    ...booted.model,
    source: multiNoteSecSrc,
    layers: [],
    currentChapter: "ROM.8",
    visibleChapters: ["ROM.8"],
    viewMode: "reader" as const,
    layout: "paragraph" as const,
    marginNotes: "markers" as const,
    openPanel: "none" as const,
    selAnchor: null,
    selFocus: null,
  };
  const secMarkersJson = JSON.stringify(App.view(secMarkersModel, {}));
  assert(
    secMarkersJson.includes("Open 6 notes in Walking by the Spirit") &&
      secMarkersJson.includes("Open note in Heirs with Christ") &&
      secMarkersJson.includes('"sn-count"') &&
      !secMarkersJson.includes('"sn-num"') &&
      (secMarkersJson.match(/wide-margin is-section-margin/g)?.length ?? 0) === 2,
    "Prose Markers mode groups notes into 1 margin cue per USFM section with total count and zero verse numbers",
  );

  const secPreviewJson = JSON.stringify(
    App.view({ ...secMarkersModel, marginNotes: "preview" as const }, {}),
  );
  assert(
    secPreviewJson.includes("has-open-sidenote") &&
      secPreviewJson.includes('"sn-num"') &&
      secPreviewJson.includes("v. 1") &&
      secPreviewJson.includes("v. 10") &&
      secPreviewJson.includes("Sixth note on v. 10"),
    "Prose Preview mode expands grouped section notes with per-verse labels and grid-safe non-overlapping layout",
  );

  // Clicking a section margin cue opens the Passage Modal for the full section range with verse badges
  const openSecModal = step(secMarkersModel, { _tag: "OpenVerseDock", ref: "ROM.8.1-11" }).model;
  assert(
    openSecModal.selAnchor === "ROM.8.1" && openSecModal.selFocus === "ROM.8.11",
    "OpenVerseDock expands a USFM section range ref to selAnchor..selFocus",
  );
  const secModalJson = JSON.stringify(App.view(openSecModal, {}));
  assert(
    secModalJson.includes("Romans 8:1–11") &&
      !secModalJson.includes("Notes (6)") &&
      !secModalJson.includes("11 verses") &&
      secModalJson.includes("has-verse-refs") &&
      secModalJson.includes("dock-note-ref") &&
      secModalJson.includes('"v. 1"') &&
      secModalJson.includes('"v. 4"') &&
      secModalJson.includes('"v. 9"') &&
      secModalJson.includes('"v. 10"') &&
      secModalJson.includes("Sixth note on v. 10"),
    "Opening a USFM section range in Passage Modal lists all section notes labeled by verse without redundant count headers",
  );

  // Focusing a single verse omits redundant verse badges when all notes match that verse
  const focusSingleModal = step(openSecModal, { _tag: "OpenVerseDock", ref: "ROM.8.10" }).model;
  const singleModalJson = JSON.stringify(App.view(focusSingleModal, {}));
  assert(
    focusSingleModal.selAnchor === "ROM.8.10" &&
      focusSingleModal.selFocus === "ROM.8.10" &&
      !singleModalJson.includes("dock-note-ref"),
    "Focusing a single verse omits redundant verse badges when every note matches that verse",
  );

  // VBV mode keeps per-verse margin cues without verse numbers
  const vbvJson = JSON.stringify(
    App.view({ ...secMarkersModel, layout: "vbv" as const }, {}),
  );
  assert(
    (vbvJson.match(/wide-margin is-vbv-margin/g)?.length ?? 0) === 5 &&
      !vbvJson.includes('"sn-num"'),
    "VBV mode keeps per-verse margin cues without verse numbers",
  );
}

// Raw IntelliSense Scripture search fallback (`[[...` and `xref -> ...`) + Reader incoming `[[REF]]` backlinks
{
  const rawBase = step(
    step(booted.model, { _tag: "SetViewMode", mode: "raw" }).model,
    { _tag: "SetScriptScope", scope: "all" },
  ).model;
  const noteSearchSrc = "v11n eng\nby human:dylan\n\n@ROM.8.28\n  note:\n    Grounded in [[no condemnation";
  const noteSearchStep = step(rawBase, {
    _tag: "EditorInput",
    value: noteSearchSrc,
    cursor: noteSearchSrc.length,
  });
  assert(
    noteSearchStep.model.editorCompleteOpen,
    "Typing remembered words inside `[[...` opens Raw Scripture search IntelliSense",
  );
  const noteSearchPopJson = JSON.stringify(App.view(noteSearchStep.model, {}));
  assert(
    noteSearchPopJson.includes("is-search") &&
      noteSearchPopJson.includes("is-verse-preview") &&
      noteSearchPopJson.includes("Romans 8:1") &&
      noteSearchPopJson.includes("no condemnation for those who are in Christ Jesus"),
    "Raw Scripture search IntelliSense renders wider two-line serif verse preview",
  );
  const noteAccepted = step(noteSearchStep.model, { _tag: "EditorCompleteAccept", index: 0 }).model;
  assert(
    noteAccepted.source.includes("Grounded in [[ROM.8.1]] ") && !noteAccepted.source.includes("xref ->"),
    `Accepting [[... search inserts single-source [[ROM.8.1]] with no duplicate xref (got: ${noteAccepted.source})`,
  );

  // Column-0 `[[...` right after a closed `:::` draft block and inside an open `:::` draft block
  // must both open Raw Scripture search instead of `[...]` metadata completion.
  const col0AfterDraftSrc = "v11n eng\nby human:dylan\n\n:::\nSaul envied David.\n:::\n\n[[no condemnation ";
  const col0AfterDraftStep = step(rawBase, {
    _tag: "EditorInput",
    value: col0AfterDraftSrc,
    cursor: col0AfterDraftSrc.length,
  });
  const col0AfterDraftJson = JSON.stringify(App.view(col0AfterDraftStep.model, {}));
  assert(
    col0AfterDraftStep.model.editorCompleteOpen &&
      col0AfterDraftJson.includes("Search passage") &&
      col0AfterDraftJson.includes("Romans 8:1") &&
      !col0AfterDraftJson.includes("Add metadata field"),
    "Column-0 [[... after ::: must trigger Raw Scripture search instead of Metadata [...]",
  );
  const col0Accepted = step(col0AfterDraftStep.model, { _tag: "EditorCompleteAccept", index: 0 }).model;
  assert(
    col0Accepted.source.endsWith("\n\n[[ROM.8.1]] "),
    `Accepting col-0 [[... search inserts [[ROM.8.1]] cleanly (got: ${col0Accepted.source})`,
  );

  const insideDraftWlSrc = "v11n eng\nby human:dylan\n\n:::\nRemember [[no condemnation";
  const insideDraftWlStep = step(rawBase, {
    _tag: "EditorInput",
    value: insideDraftWlSrc,
    cursor: insideDraftWlSrc.length,
  });
  const insideDraftAccepted = step(insideDraftWlStep.model, { _tag: "EditorCompleteAccept", index: 0 }).model;
  assert(
    insideDraftWlStep.model.editorCompleteOpen &&
      insideDraftAccepted.source.includes("Remember [[ROM.8.1]] "),
    `Typing [[... inside ::: draft block triggers Raw Scripture search (got: ${insideDraftAccepted.source})`,
  );

  const xrefSearchSrc = "v11n eng\nby human:dylan\n\n@ROM.8.28\n  xref -> no condemnation for those";
  const xrefSearchStep = step(rawBase, {
    _tag: "EditorInput",
    value: xrefSearchSrc,
    cursor: xrefSearchSrc.length,
  });
  assert(
    xrefSearchStep.model.editorCompleteOpen,
    "Typing multi-word Scripture search after `xref -> ` opens IntelliSense",
  );
  const xrefAccepted = step(xrefSearchStep.model, { _tag: "EditorCompleteAccept", index: 0 }).model;
  assert(
    xrefAccepted.source.includes("  xref -> ROM.8.1"),
    `Accepting xref -> search inserts ROM.8.1 cleanly (got: ${xrefAccepted.source})`,
  );

  // Reader incoming `[[REF]]` backlinks: verse-level + chapter-level + explicit-xref dedupe + self-link skip
  const backlinkLeaf = [
    "v11n eng",
    "by human:dylan",
    "",
    "@ROM.8.28",
    "  note:",
    "    All things work together because of [[ROM.8.1]] and [[ROM.8.28]] and [[ROM.8]].",
    "",
    "@ROM.8.2",
    "  xref -> ROM.8.1",
    "  note:",
    "    Already has explicit xref to [[ROM.8.1]].",
    "",
  ].join("\n");
  const ws = getDerivedWorkspace(backlinkLeaf, [], "BSB", true, ["ROM.8"]);
  const rom81Incoming = ws.incomingXrefsByVerse.get("ROM.8.1") ?? [];
  assert(
    rom81Incoming.some((x) => x.id.startsWith("inline:") && x.from === "ROM.8.28" && x.to === "ROM.8.1"),
    "Incoming `[[REF]]` note links derive into incomingXrefsByVerse on the target verse",
  );
  assert(
    !rom81Incoming.some((x) => x.id.startsWith("inline:") && x.from === "ROM.8.2"),
    "Inline backlink is deduplicated when an explicit xref already connects the same pair",
  );
  assert(
    !(ws.incomingXrefsByVerse.get("ROM.8.28") ?? []).some((x) => x.id.startsWith("inline:") && x.from === "ROM.8.28"),
    "Self-referential [[REF]] inside its own passage block does not create a self-backlink",
  );
  assert(
    ws.allInlineBacklinks.some((x) => x.from === "ROM.8.28" && x.to === "ROM.8") &&
      !(ws.incomingXrefsByVerse.get("ROM.8.3") ?? []).some((x) => x.to === "ROM.8"),
    "Chapter-level [[ROM.8]] stays in allInlineBacklinks without flooding every verse dot in the chapter",
  );

  // Passage Modal on ROM.8.1 renders the incoming note backlink with `(note)` + snippet and no delete button
  const readerBacklinkModel = step(
    { ...booted.model, source: backlinkLeaf, viewMode: "reader" as const, currentChapter: "ROM.8", visibleChapters: ["ROM.8"] },
    { _tag: "OpenVerseDock", ref: "ROM.8.1" },
  ).model;
  const backlinkModalJson = JSON.stringify(App.view(readerBacklinkModel, {}));
  assert(
    backlinkModalJson.includes("Romans 8:28 (note)") &&
      backlinkModalJson.includes("All things work together"),
    "Passage Modal on target verse renders incoming [[REF]] note backlink with note snippet",
  );

  // Inline raw .leaf toggle in `.xc-modal.is-study`: editable on Matte Sumi Ink, frozen until Save
  // so accidental ref edits never vanish the block mid-typing, with live validation, Reset, and Save
  const rom28Opened = step(
    { ...booted.model, source: backlinkLeaf, viewMode: "reader" as const, currentChapter: "ROM.8", visibleChapters: ["ROM.8"] },
    { _tag: "OpenVerseDock", ref: "ROM.8.28" },
  ).model;
  const rom28StudyJson = JSON.stringify(App.view(rom28Opened, {}));
  assert(
    rom28StudyJson.includes("study-raw-toggle") && !rom28StudyJson.includes("study-raw-pane"),
    "Annotated passage modal shows </> toggle without opening raw pane by default",
  );
  const rom28RawModel = step(rom28Opened, { _tag: "TogglePassageRaw" }).model;
  const rom28RawJson = JSON.stringify(App.view(rom28RawModel, {}));
  assert(
    rom28RawModel.passageRawOpen &&
      rom28RawJson.includes("study-raw-editor") &&
      rom28RawJson.includes("@ROM.8.28") &&
      rom28RawJson.includes("All things work together") &&
      !rom28RawJson.includes("Already has explicit xref") &&
      !rom28RawJson.includes("study-raw-foot"),
    "TogglePassageRaw renders clean editable Sumi Ink scoped to passage with zero footer chrome before edits",
  );
  // Accidental ref edit stays frozen in draft without mutating source or losing the block
  const rom28MovedDraft = step(rom28RawModel, {
    _tag: "PassageRawInput",
    value: rom28RawModel.passageRawDraft.replace("@ROM.8.28", "@ROM.9.1"),
  }).model;
  const rom28MovedJson = JSON.stringify(App.view(rom28MovedDraft, {}));
  assert(
    rom28MovedDraft.source === backlinkLeaf &&
      rom28MovedDraft.passageRawOpen &&
      rom28MovedJson.includes("Moves block to Romans 9:1") &&
      rom28MovedJson.includes("study-raw-save"),
    "Accidental ref edit stays frozen in draft, leaves source untouched, and warns before Save",
  );
  // Reset restores original snapshot cleanly
  const rom28Reset = step(rom28MovedDraft, { _tag: "ResetPassageRaw" }).model;
  assert(
    rom28Reset.passageRawDraft === rom28Reset.passageRawBase &&
      !JSON.stringify(App.view(rom28Reset, {})).includes("study-raw-save"),
    "ResetPassageRaw discards unsaved edits back to frozen baseline",
  );
  // Explicit Save splices edits cleanly into source and stays in sync
  const rom28Edited = step(rom28Reset, {
    _tag: "PassageRawInput",
    value: `${rom28Reset.passageRawDraft}\n  mark gold #providence`,
  }).model;
  const rom28Saved = step(rom28Edited, { _tag: "SavePassageRaw" }).model;
  assert(
    rom28Saved.source.includes("mark gold #providence") &&
      rom28Saved.source.includes("Already has explicit xref") &&
      rom28Saved.passageRawSaved === true &&
      rom28Saved.passageRawDraft === rom28Saved.passageRawBase,
    "SavePassageRaw splices inline edits into source while preserving neighboring blocks",
  );
  const rom28Copied = step(rom28Saved, { _tag: "CopyPassageRaw", text: rom28Saved.passageRawDraft }).model;
  assert(rom28Copied.passageRawCopied === true, "CopyPassageRaw marks passageRawCopied");
  const rom28Jumped = step(rom28Copied, { _tag: "OpenPassageInScript", line: 5 }).model;
  assert(
    rom28Jumped.viewMode === "raw" &&
      rom28Jumped.selAnchor === null &&
      rom28Jumped.passageRawOpen === false &&
      rom28Jumped.editorCursor > 0,
    "OpenPassageInScript closes modal, enters Raw view, and lands cursor at the block's line",
  );
  // Unannotated verse is editable when in an editable space (seeds `@REF\n  `)
  const emptyVerseModel = step(
    { ...booted.model, source: backlinkLeaf, viewMode: "reader" as const, currentChapter: "ROM.8", visibleChapters: ["ROM.8"] },
    { _tag: "OpenVerseDock", ref: "ROM.8.10" },
  ).model;
  const emptyVerseRaw = step(emptyVerseModel, { _tag: "TogglePassageRaw" }).model;
  assert(
    emptyVerseRaw.passageRawOpen && emptyVerseRaw.passageRawDraft === "@ROM.8.10\n  ",
    "Unannotated passage in an editable space seeds a ready `@REF` stub when toggling inline raw",
  );

  // Chapter header `</>` button opens that exact chapter scoped in Raw `.leaf`
  const readerHtmlJson = JSON.stringify(
    App.view(
      { ...booted.model, source: backlinkLeaf, viewMode: "reader" as const, currentChapter: "ROM.8", visibleChapters: ["ROM.8", "ROM.9"] },
      {},
    ),
  );
  assert(
    readerHtmlJson.includes("Open Romans 8 in raw .leaf") &&
      readerHtmlJson.includes("Open Romans 9 in raw .leaf"),
    "chapter-head-actions renders a </> button for each visible chapter",
  );
  const openRom9Raw = step(
    { ...booted.model, source: backlinkLeaf, viewMode: "reader" as const, scriptScope: "all" as const, currentChapter: "ROM.8", visibleChapters: ["ROM.8", "ROM.9"] },
    { _tag: "SetViewMode", mode: "raw", scope: "chapter", chapter: "ROM.9" },
  ).model;
  assert(
    openRom9Raw.viewMode === "raw" &&
      openRom9Raw.scriptScope === "chapter" &&
      openRom9Raw.currentChapter === "ROM.9",
    "Chapter header </> button opens that specific chapter scoped in Raw .leaf",
  );

  // Opening Raw `.leaf` in ALL defaults to bottom for Recent or last saved cursor for Canonical
  const canonOrderLeaf =
    'by human:dylan\n\n@GEN.1.1\n  note: [date 2026-01-01]\n    In the beginning.\n\n@ROM.8.1\n  note: [date 2026-03-01]\n    No condemnation.\n\n@REV.22.21\n  note: [date 2026-02-01]\n    Grace of the Lord Jesus.\n';
  const rawAllBase = {
    ...booted.model,
    source: canonOrderLeaf,
    viewMode: "reader" as const,
    scriptScope: "all" as const,
    orderMode: "recent" as const,
    rawCanonicalCursor: null,
  };
  const openedRecentAll = step(rawAllBase, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model;
  assert(
    openedRecentAll.orderMode === "recent" &&
      openedRecentAll.scriptScope === "all" &&
      openedRecentAll.editorCursor === openedRecentAll.source.length,
    "Opening Raw in ALL when Recent was last selected jumps to the bottom of the recent page",
  );
  // Switch to Canonical (no prior canonical cursor -> top 0), then place cursor inside @ROM.8.1
  const switchedToCanon = step(openedRecentAll, { _tag: "ApplyOrder", mode: "canonical" }).model;
  assert(
    switchedToCanon.orderMode === "canonical" && switchedToCanon.editorCursor === 0,
    "First switch to Canonical in ALL starts at top (0) when no canonical cursor was saved yet",
  );
  const rom8Offset = switchedToCanon.source.indexOf("No condemnation.");
  assert(rom8Offset > 0, "Canonical source contains @ROM.8.1 note offset");
  const movedInCanon = step(switchedToCanon, { _tag: "EditorCursorMoved", cursor: rom8Offset }).model;
  assert(
    movedInCanon.editorCursor === rom8Offset && movedInCanon.rawCanonicalCursor === rom8Offset,
    "Moving cursor in ALL + Canonical records rawCanonicalCursor",
  );
  // Leaving Raw to Reader and reopening Raw in ALL restores the exact canonical cursor placement
  const closedCanonToReader = step(movedInCanon, { _tag: "SetViewMode", mode: "reader" }).model;
  assert(
    closedCanonToReader.viewMode === "reader" && closedCanonToReader.rawCanonicalCursor === rom8Offset,
    "Closing Raw preserves last canonical cursor placement",
  );
  const reopenedCanonAll = step(closedCanonToReader, { _tag: "SetViewMode", mode: "raw", scope: "all" }).model;
  assert(
    reopenedCanonAll.viewMode === "raw" &&
      reopenedCanonAll.scriptScope === "all" &&
      reopenedCanonAll.editorCursor === rom8Offset,
    "Reopening Raw in ALL when Canonical was last selected jumps to last canonical cursor placement",
  );
  // Switching scope ALL -> Chapter -> ALL restores the canonical cursor placement without overwriting it
  const scopedToChap = step(reopenedCanonAll, { _tag: "SetScriptScope", scope: "chapter" }).model;
  assert(
    scopedToChap.scriptScope === "chapter" && scopedToChap.rawCanonicalCursor === rom8Offset,
    "Switching away from ALL preserves last canonical cursor placement",
  );
  const movedInChap = step(scopedToChap, { _tag: "EditorCursorMoved", cursor: 5 }).model;
  assert(
    movedInChap.rawCanonicalCursor === rom8Offset,
    "Cursor movement inside Chapter scope does not overwrite ALL canonical cursor placement",
  );
  const backToCanonAll = step(movedInChap, { _tag: "SetScriptScope", scope: "all" }).model;
  assert(
    backToCanonAll.scriptScope === "all" && backToCanonAll.editorCursor === rom8Offset,
    "Switching scope back to ALL in Canonical restores last canonical cursor placement",
  );
  // Switching Canonical -> Recent -> Canonical jumps to bottom in Recent and restores canonical cursor in Canonical
  const canonToRecent = step(backToCanonAll, { _tag: "ApplyOrder", mode: "recent" }).model;
  assert(
    canonToRecent.orderMode === "recent" &&
      canonToRecent.editorCursor === canonToRecent.source.length &&
      canonToRecent.rawCanonicalCursor === rom8Offset,
    "Switching to Recent jumps to bottom without losing saved canonical cursor placement",
  );
  const recentCursorMove = step(canonToRecent, { _tag: "EditorCursorMoved", cursor: 12 }).model;
  assert(
    recentCursorMove.rawCanonicalCursor === rom8Offset,
    "Cursor movement in Recent order does not overwrite canonical cursor placement",
  );
  const backToCanonOrder = step(recentCursorMove, { _tag: "ApplyOrder", mode: "canonical" }).model;
  assert(
    backToCanonOrder.orderMode === "canonical" && backToCanonOrder.editorCursor === rom8Offset,
    "Switching from Recent back to Canonical restores last canonical cursor placement",
  );
  // Shrunk document safely clamps saved canonical cursor to active text length
  const shortSource = "by human:dylan\n\n@GEN.1.1\n  mark gold\n";
  const clampedCanonReopen = step(
    {
      ...closedCanonToReader,
      source: shortSource,
      rawCanonicalCursor: 99_999,
    },
    { _tag: "SetViewMode", mode: "raw", scope: "all" },
  ).model;
  assert(
    clampedCanonReopen.editorCursor === clampedCanonReopen.source.length &&
      clampedCanonReopen.editorCursor > 0,
    "Saved canonical cursor beyond document length clamps safely to end of document",
  );

  // Recent landing with trailing drafts places cursor just beneath the last valid artifact (above drafts)
  const leafWithTrailingDrafts =
    'by human:dylan\n\n@GEN.1.1\n  note: [date 2026-01-01]\n    In the beginning.\n\n@ROM.8.1\n  note: [date 2026-03-01]\n    No condemnation.\n\n:::\nRough sermon draft\n:::\n\n:::\nSecond trailing draft\n:::\n';
  const openedRecentWithDrafts = step(
    {
      ...booted.model,
      source: leafWithTrailingDrafts,
      viewMode: "reader" as const,
      scriptScope: "all" as const,
      orderMode: "recent" as const,
      rawCanonicalCursor: null,
    },
    { _tag: "SetViewMode", mode: "raw", scope: "all" },
  ).model;
  const expectedRecentPrefix =
    'by human:dylan\n\n@GEN.1.1\n  note: [date 2026-01-01]\n    In the beginning.\n\n@ROM.8.1\n  note: [date 2026-03-01]\n    No condemnation.\n';
  assert(
    openedRecentWithDrafts.editorCursor === expectedRecentPrefix.length &&
      openedRecentWithDrafts.source.slice(openedRecentWithDrafts.editorCursor).startsWith("\n:::\nRough sermon draft"),
    "Opening Raw in Recent with trailing drafts lands just beneath the last valid artifact and above trailing drafts",
  );
  // Switching Canonical -> Recent when trailing drafts exist also lands just beneath the last valid artifact
  const canonWithDrafts = step(openedRecentWithDrafts, { _tag: "ApplyOrder", mode: "canonical" }).model;
  const backToRecentWithDrafts = step(canonWithDrafts, { _tag: "ApplyOrder", mode: "recent" }).model;
  assert(
    backToRecentWithDrafts.editorCursor < backToRecentWithDrafts.source.indexOf(":::") &&
      backToRecentWithDrafts.source.slice(0, backToRecentWithDrafts.editorCursor).endsWith("No condemnation.\n"),
    "ApplyOrder(recent) lands just beneath the last valid artifact and keeps drafts beneath",
  );

  // Worker stale-while-revalidate keeps inline Scripture search pinned between consecutive keystrokes
  const mkSearchRes = (ref: string): WasmSearchResponse => ({
    ok: true,
    packLoaded: true,
    bareBook: false,
    bookHint: null,
    chapterHint: null,
    snapped: [],
    results: [{ idx: 1, ref, book: ref.split(".")[0], chapter: 5, verse: 28, text: "Verse text", score: 50, pop: 1 }],
  });
  const scope = "BSB\x006\x000";
  const resLust = mkSearchRes("MAT.5.28");
  const resLusti = mkSearchRes("COL.3.5");
  const fakeCache = new Map<string, WasmSearchResponse>([
    [`${scope}\x00lust`, resLust],
    [`${scope}\x00lusti`, resLusti],
  ]);
  const fakeLast = new Map<string, LastScopeSearchResult>([
    [scope, { query: "lusti", res: resLusti, atMs: 10_000 }],
  ]);
  assert(
    pickStaleSearchResult(fakeCache, fakeLast, scope, "lustin", 10_200) === resLusti,
    "Typing forward (`lustin`) holds the longest cached prefix (`lusti`) while Worker runs",
  );
  assert(
    pickStaleSearchResult(fakeCache, fakeLast, scope, "lus", 10_200) === resLusti,
    "Backspacing (`lus`) holds related last scope result while Worker runs",
  );
  assert(
    pickStaleSearchResult(fakeCache, fakeLast, scope, "shepherd", 11_000) === resLusti,
    "Retyping a new search within 4s holds popover pinned until Worker replies",
  );
  assert(
    pickStaleSearchResult(fakeCache, fakeLast, scope, "shepherd", 25_000) === null,
    "Unrelated search after >4s does not flash stale results from an earlier session",
  );

  // Curated Study Lenses: offline built-in catalog, Spaces grouping, jump-to-chapter, and Send rule to My Notes
  assert(
    LIBRARY_CATEGORIES.some((c) => c.id === "lenses" && c.label === "Study Lenses") &&
      CURATED_LENS_PACKS.length === 6,
    `Expected 6 built-in Study Lenses under "lenses" category (got ${CURATED_LENS_PACKS.length})`,
  );
  const offlineCatalog = mergeBuiltInLenses(null);
  assert(
    offlineCatalog.packs.length === CURATED_LENS_PACKS.length &&
      offlineCatalog.totals.rules === 18 &&
      formatLibraryCounts(0, 0, 0, 3) === "3 rules",
    "Offline built-in Study Lenses catalog aggregates packs, rules count, and formats rule counts cleanly",
  );
  const romansLensPack = CURATED_LENS_PACKS.find((p) => p.id === "romans-spirit-flesh")!;
  const romansLensSrc = CURATED_LENS_SOURCES[romansLensPack.path!]!;
  const isaiahLensPack = CURATED_LENS_PACKS.find((p) => p.id === "isaiah-servant-comfort")!;
  const isaiahLensSrc = CURATED_LENS_SOURCES[isaiahLensPack.path!]!;
  assert(
    parseDocument(romansLensSrc).diagnostics.length === 0 &&
      parseDocument(isaiahLensSrc).diagnostics.length === 0,
    "Built-in Study Lens .leaf sources parse cleanly with zero diagnostics",
  );
  const lensGroups = groupLoadedSpaces(
    [{ id: "layer:romans-spirit-flesh.leaf", name: "romans-spirit-flesh.leaf", source: romansLensSrc, enabled: true }],
    null,
  );
  assert(
    lensGroups.length === 1 &&
      lensGroups[0]!.id === "lenses" &&
      lensGroups[0]!.label === "Study Lenses" &&
      lensGroups[0]!.works[0]!.title === "Romans: Spirit, Flesh & Grace",
    "Loaded Curated Study Lens automatically groups under Study Lenses even without R2 catalog",
  );
  // Opening Isaiah 40-66 lens from Genesis jumps straight to ISA.40 via single-source Rust firstChapterInSource
  const baseLensModel = {
    ...App.init({}).model,
    currentChapter: "GEN.1",
    streamAnchorChapter: "GEN.1",
    visibleChapters: ["GEN.1", "GEN.2", "GEN.3"],
    source: "title \"My Study\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n",
  };
  const openedIsaiahLens = step(baseLensModel, {
    _tag: "LibraryPackDownloaded",
    ok: true,
    packId: isaiahLensPack.id,
    filename: "isaiah-servant-comfort.leaf",
    label: isaiahLensPack.shortTitle,
    source: isaiahLensSrc,
    mode: "solo",
    error: null,
  }).model;
  assert(
    openedIsaiahLens.currentChapter === "ISA.40" &&
      !openedIsaiahLens.primaryEnabled &&
      openedIsaiahLens.layers.some((l) => l.name === "isaiah-servant-comfort.leaf" && l.enabled),
    `Opening Isaiah 40-66 Study Lens from GEN.1 must jump to ISA.40 (got ${openedIsaiahLens.currentChapter})`,
  );
  // Opening Romans lens while reading ROM.8 stays in ROM.8, evaluates rule marks, and lets user Send rule to My Notes
  const openedRomansLens = step(
    { ...baseLensModel, currentChapter: "ROM.8", streamAnchorChapter: "ROM.8", visibleChapters: ["ROM.8"] },
    {
      _tag: "LibraryPackDownloaded",
      ok: true,
      packId: romansLensPack.id,
      filename: "romans-spirit-flesh.leaf",
      label: romansLensPack.shortTitle,
      source: romansLensSrc,
      mode: "solo",
      error: null,
    },
  ).model;
  assert(
    openedRomansLens.currentChapter === "ROM.8",
    `Opening Romans Study Lens while reading ROM.8 must stay in ROM.8 (got ${openedRomansLens.currentChapter})`,
  );
  const romLensDock = step(openedRomansLens, { _tag: "OpenVerseDock", ref: "ROM.8.4" }).model;
  const romLensDockJson = JSON.stringify(App.view(romLensDock, {}));
  assert(
    romLensDockJson.includes("Spirit (G4151)") &&
      romLensDockJson.includes("Flesh (G4561)") &&
      romLensDockJson.includes("Send to study.leaf"),
    "Passage Modal on a verse matched by a Curated Study Lens shows matched rules with Send to study.leaf",
  );
  const sentRuleModel = step(romLensDock, {
    _tag: "SendArtifactToLeaf",
    artifactKey: "rule:romans-spirit-flesh.leaf:6:Spirit (G4151)",
    targetId: "__primary__",
    kind: "rule",
    ref: "",
    ruleName: "Spirit (G4151)",
    whereExpr: "ref in ROM and strongs = G4151",
    style: "blue",
    tags: ["#spirit"],
    applyTags: [],
    by: "source:interleaf",
    date: null,
    verifiedBy: null,
    verifiedDate: null,
    originFile: "romans-spirit-flesh.leaf",
  }).model;
  const sentRuleDoc = parseDocument(sentRuleModel.source);
  assert(
    sentRuleDoc.diagnostics.length === 0 &&
      sentRuleDoc.rules.length === 1 &&
      sentRuleDoc.rules[0]!.name === "Spirit (G4151)" &&
      sentRuleDoc.rules[0]!.blame.by === "source:interleaf" &&
      sentRuleModel.primaryEnabled === false,
    "Sending a curated rule copies it cleanly into study.leaf with source:interleaf provenance while keeping current space view",
  );
  const dupSentRuleModel = step(sentRuleModel, {
    _tag: "SendArtifactToLeaf",
    artifactKey: "rule:romans-spirit-flesh.leaf:6:Spirit (G4151)",
    targetId: "__primary__",
    kind: "rule",
    ref: "",
    ruleName: "Spirit (G4151)",
    whereExpr: "ref in ROM and strongs = G4151",
    style: "blue",
    tags: ["#spirit"],
    applyTags: [],
    by: "source:interleaf",
    date: null,
    verifiedBy: null,
    verifiedDate: null,
    originFile: "romans-spirit-flesh.leaf",
  }).model;
  assert(
    dupSentRuleModel.source === sentRuleModel.source,
    "Sending the same curated rule a second time is idempotent",
  );

  // Personal Library starring + GitHub canonical library links
  const lastLensId = CURATED_LENS_PACKS[CURATED_LENS_PACKS.length - 1]!.id;
  const libOpen = step(baseLensModel, { _tag: "SetSpacesTab", tab: "library" }).model;
  const starred1 = step(libOpen, { _tag: "ToggleStarLibraryPack", packId: lastLensId }).model;
  assert(
    starred1.starredLibraryPacks.length === 1 && starred1.starredLibraryPacks[0] === lastLensId,
    "ToggleStarLibraryPack adds a pack id to starredLibraryPacks",
  );
  const sortedLenses = sortLibraryPacksWithStarred(CURATED_LENS_PACKS, starred1.starredLibraryPacks);
  assert(
    sortedLenses[0]!.id === lastLensId && sortedLenses.length === CURATED_LENS_PACKS.length,
    "sortLibraryPacksWithStarred floats starred packs to the top while preserving count",
  );
  const libOpenPanel = { ...starred1, openPanel: "spaces-sheet" as const };
  const libViewJson = JSON.stringify(App.view(libOpenPanel, {}));
  assert(
    libViewJson.includes("dpshde/interleaf-library") &&
      libViewJson.includes("label%3Arequest") &&
      libViewJson.includes("issues/new/choose"),
    "Library tab renders canonical GitHub repo, request-voting, and submit footer links",
  );
  const unstarred1 = step(starred1, { _tag: "ToggleStarLibraryPack", packId: lastLensId }).model;
  assert(
    unstarred1.starredLibraryPacks.length === 0,
    "ToggleStarLibraryPack toggles back off cleanly",
  );

  // Library dataset quality markers
  assert(
    CURATED_LENS_PACKS.every((p) => p.quality === "clean"),
    "All curated Study Lenses declare quality='clean'",
  );
  assert(
    formatLibraryQualityLabel("clean") === "Clean" &&
      formatLibraryQualityLabel("minor-artifacts") === "Minor artifacts" &&
      formatLibraryQualityLabel("raw-ocr") === "OCR / Raw" &&
      formatLibraryQualityLabel(undefined) === "",
    "formatLibraryQualityLabel maps all 3 quality tiers cleanly",
  );
  assert(
    formatLibraryQualityTitle("minor-artifacts", "Legacy SWORD text") === "Legacy SWORD text" &&
      formatLibraryQualityTitle("clean").includes("no known OCR"),
    "formatLibraryQualityTitle prefers explicit qualityNote with calm defaults",
  );
  const legacyPack: LibraryPack = {
    ...CURATED_LENS_PACKS[0]!,
    id: "legacy-test",
    quality: "minor-artifacts",
    qualityNote: "Legacy SWORD plaintext; occasional Masoretic offsets.",
  };
  const ocrPack: LibraryPack = {
    ...CURATED_LENS_PACKS[0]!,
    id: "ocr-test",
    quality: "raw-ocr",
    qualityNote: "Unproofed OCR scan; expect typos.",
  };
  assert(
    matchesLibraryPackQuery(legacyPack, "minor artifacts") &&
      matchesLibraryPackQuery(legacyPack, "masoretic") &&
      !matchesLibraryPackQuery(legacyPack, "raw-ocr"),
    "matchesLibraryPackQuery matches quality labels and qualityNote",
  );
  setCachedLibraryCatalog({
    version: 1,
    bucket: "interleaf-library",
    updatedAt: "2026-12-25T00:00:00Z",
    totals: {
      packs: 3,
      files: 3,
      notes: 0,
      xrefs: 0,
      chains: 0,
      rules: 9,
      rawBytes: 1200,
      brBytes: 1200,
      gzBytes: 1200,
    },
    packs: [CURATED_LENS_PACKS[0]!, legacyPack, ocrPack],
  });
  const qualityViewJson = JSON.stringify(App.view({ ...libOpenPanel, libraryReady: true, libraryLoading: false }, {}));
  setCachedLibraryCatalog(null);
  assert(
    qualityViewJson.includes("library-quality-badge") &&
      qualityViewJson.includes("Clean") &&
      qualityViewJson.includes("Minor artifacts") &&
      qualityViewJson.includes("OCR / Raw") &&
      qualityViewJson.includes("Legacy SWORD plaintext; occasional Masoretic offsets.") &&
      qualityViewJson.includes("Unproofed OCR scan; expect typos."),
    "Library tab renders all 3 quality marker badges and non-clean quality notes",
  );
}

// ---------------------------------------------------------------------------
// Unified 4-Scope Engrave (`Passage | Note | Chapter | Label`) & Calm Omnibox
// ---------------------------------------------------------------------------
{
  // 1. Empty Omnibox renders calm Study Index (zero settings/export grab-bag)
  const omniEmpty = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: "" });
  assert(
    omniEmpty.isEmpty &&
      !omniEmpty.isCommandMode &&
      omniEmpty.entries.some((e) => e.id === "q:notes" && e.section === "Study") &&
      omniEmpty.entries.some((e) => e.id === "q:marks" && e.section === "Study") &&
      omniEmpty.entries.some((e) => e.id === "q:reads" && e.section === "Study") &&
      !omniEmpty.entries.some((e) => e.id === "a:kjv" || e.id === "a:bsb" || e.id === "a:script" || e.id === "a:engrave"),
    "Omnibox empty state renders calm Study Index without duplicated settings or permanent Engrave/Label rows",
  );

  // 2. `>` Command Mode separates all commands into 4 crisp groups with ONE unified Engrave entry
  const cmdPalette = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: ">" });
  const cmdSections = [...new Set(cmdPalette.entries.map((e) => e.section))];
  const engraveShareEntries = cmdPalette.entries.filter((e) => e.section === "Engrave & Share");
  assert(
    cmdPalette.isCommandMode &&
      cmdSections.includes("Study") &&
      cmdSections.includes("Engrave & Share") &&
      cmdSections.includes("View") &&
      cmdSections.includes("Spaces & Sync") &&
      engraveShareEntries.length === 2 &&
      engraveShareEntries[0].id === "a:engrave" &&
      engraveShareEntries[1].id === "a:share-link" &&
      cmdPalette.entries.some((e) => e.id === "a:export-menu" && e.section === "Spaces & Sync") &&
      !cmdPalette.entries.some((e) => e.id === "a:export"),
    "Omnibox `>` Command Mode groups Engrave & Share to exactly 2 items (Engrave + Share link) and places Export study… in Spaces & Sync",
  );

  // `>share` returns only the 2 share actions; `>export` returns only the 1 Export study… action
  const shareCmd = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: ">share" });
  assert(
    shareCmd.isCommandMode &&
      shareCmd.entries.length === 2 &&
      shareCmd.entries[0].id === "a:engrave" &&
      shareCmd.entries[1].id === "a:share-link",
    "Omnibox `>share` returns only Engrave and Share link (no duplicate or unrelated exports)",
  );
  const exportCmd = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: ">export" });
  assert(
    exportCmd.isCommandMode &&
      exportCmd.entries.length === 1 &&
      exportCmd.entries[0].id === "a:export-menu" &&
      exportCmd.entries[0].section === "Spaces & Sync",
    "Omnibox `>export` returns only Export study… under Spaces & Sync",
  );
  const exportLeafCmd = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: ">export leaf" });
  assert(
    exportLeafCmd.isCommandMode &&
      exportLeafCmd.entries.length === 1 &&
      exportLeafCmd.entries[0].id === "a:export-menu",
    "Omnibox `>export leaf` routes cleanly to Export study…",
  );
  const explicitShareBlank = step(
    { ...blanked.model, openPanel: "omni", omniInput: ">share link" },
    { _tag: "OmniConfirm" },
  ).model;
  assert(
    explicitShareBlank.shareModalOpen && !explicitShareBlank.engraveOpen,
    "Confirming `>share link` opens the Share link modal even when a study has zero notes",
  );

  // OmniToggleCommandMode toggles `> ` / `` cleanly and never pollutes omniHistory
  const toggledCmd = step({ ...booted.model, openPanel: "omni", omniInput: "" }, { _tag: "OmniToggleCommandMode" }).model;
  assert(toggledCmd.omniInput === "> " && !toggledCmd.filterPickerOpen, "OmniToggleCommandMode enters `> ` mode");
  const toggledBack = step(toggledCmd, { _tag: "OmniToggleCommandMode" }).model;
  assert(toggledBack.omniInput === "", "OmniToggleCommandMode exits back to empty Study Index");
  const afterCmdJump = step(
    { ...booted.model, openPanel: "omni", omniInput: "> theme", omniHistory: [] },
    { _tag: "OmniConfirm" },
  ).model;
  assert(afterCmdJump.omniHistory.length === 0, "Command Palette inputs (`> ...`) never pollute recent search history");

  // 3. Common biblical words never get hijacked by app commands in default search mode
  for (const bibleWord of ["light", "dark", "clean", "new", "read", "sign"]) {
    const res = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: bibleWord });
    assert(
      !res.entries.some((e) => e.id === "a:theme" || e.id === "a:format" || e.id === "a:blank" || e.id === "a:mark-read" || e.id === "a:new-space" || e.id === "a:account-signin"),
      `Searching biblical word '${bibleWord}' must never hijack results with settings/format/blank/account commands`,
    );
  }

  // 4. Unambiguous Engrave & Label keywords route to unified `a:engrave` (Label tab for label keywords)
  const engraveBare = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: "engrave" });
  assert(
    engraveBare.entries.some(
      (e) =>
        e.id === "a:engrave" &&
        e.section === "Commands" &&
        e.action._tag === "OpenEngraver" &&
        e.action.mode === undefined,
    ),
    "Omnibox keyword 'engrave' surfaces unified Engrave command",
  );

  for (const kw of [
    "nutrition",
    "nutrition label",
    "nutrition facts",
    "label",
    "scripture label",
    "leaf label",
    "diet",
    "coverage",
    "stats",
    "facts",
    "canon",
  ]) {
    const res = buildOmniEntries({ ...booted.model, openPanel: "omni", omniInput: kw });
    assert(
      res.entries.some(
        (e) =>
          e.id === "a:engrave" &&
          e.action._tag === "OpenEngraver" &&
          e.action.mode === "label" &&
          e.action.query === undefined,
      ),
      `Omnibox keyword '${kw}' must surface unified Engrave command pre-selected to Label tab`,
    );
    assert(
      !res.entries.some((e) => e.id.startsWith("label:cmd:")),
      `Bare phrase '${kw}' must NOT be captured as a scoped QL command`,
    );
  }

  // 5. Prefix shorthands: `engrave <ref|ql>` / `label <ql>` / `nutrition [label|facts] <ql>`
  const engraveRefPrefix = buildOmniEntries({
    ...booted.model,
    openPanel: "omni",
    omniInput: "engrave rom 8:1-2",
  });
  assert(
    engraveRefPrefix.entries.length === 1 &&
      engraveRefPrefix.entries[0].id === "engrave:cmd:ROM.8.1-2" &&
      engraveRefPrefix.entries[0].action._tag === "OpenEngraver" &&
      engraveRefPrefix.entries[0].action.mode === "passage" &&
      engraveRefPrefix.entries[0].action.passageRef === "ROM.8.1-2",
    "Omnibox `engrave <verse ref>` prefix launches Engrave straight to Passage mode",
  );

  const prefixRes = buildOmniEntries({
    ...booted.model,
    openPanel: "omni",
    omniInput: "label #justification",
  });
  assert(
    prefixRes.entries.length === 1 &&
      prefixRes.entries[0].id === "label:cmd:#justification" &&
      prefixRes.entries[0].action._tag === "OpenEngraver" &&
      prefixRes.entries[0].action.mode === "label" &&
      prefixRes.entries[0].action.query === "#justification",
    "Omnibox `label <ql>` prefix opens unified Engrave on Label tab pre-scoped to QL",
  );

  const nutLabelPrefixRes = buildOmniEntries({
    ...booted.model,
    openPanel: "omni",
    omniInput: "nutrition label #grace",
  });
  assert(
    nutLabelPrefixRes.entries.length === 1 &&
      nutLabelPrefixRes.entries[0].id === "label:cmd:#grace" &&
      nutLabelPrefixRes.entries[0].action._tag === "OpenEngraver" &&
      nutLabelPrefixRes.entries[0].action.mode === "label" &&
      nutLabelPrefixRes.entries[0].action.query === "#grace",
    "Omnibox `nutrition label #grace` prefix emits scoped `label:cmd:#grace` command",
  );

  const nutPrefixRes = buildOmniEntries({
    ...booted.model,
    openPanel: "omni",
    omniInput: "nutrition ref in OT",
  });
  assert(
    nutPrefixRes.entries[0]?.action._tag === "OpenEngraver" &&
      nutPrefixRes.entries[0].action.mode === "label" &&
      nutPrefixRes.entries[0].action.query === "ref in OT",
    "Omnibox `nutrition <ql>` prefix opens unified Engrave on Label tab pre-scoped to QL",
  );

  // Active QL query keeps pure query results while exposing compact Label icon on token bar
  const qlOmniModel: AppModel = {
    ...booted.model,
    openPanel: "omni",
    omniInput: "notes where tag = #justification",
  };
  const qlOmni = buildOmniEntries(qlOmniModel);
  assert(
    !qlOmni.entries.some((e) => e.id === "a:nutrition-query"),
    "Active QL query results stay pure without injected action rows",
  );
  const qlOmniView = JSON.stringify(App.view(qlOmniModel, {}));
  assert(
    qlOmniView.includes("Engrave Scripture Label for this query"),
    "Active QL token bar exposes compact Engrave Label icon button",
  );

  // 6. Confirming `label #justification` opens unified Engrave on Label tab (Embed OFF, QL pre-filled)
  let nModel = step(
    { ...booted.model, openPanel: "omni", omniInput: "label #justification" },
    { _tag: "OmniConfirm" },
  ).model;
  assert(
    nModel.engraveOpen &&
      nModel.openPanel === "none" &&
      nModel.engraveMode === "label" &&
      nModel.omniInput === "" &&
      nModel.engraveLabelEmbed === false &&
      nModel.engraveLabelQuery === "#justification" &&
      nModel.engraveLabelRendering === true,
    "Confirming `label #justification` opens unified Engrave on Label tab with Embed OFF and QL pre-filled",
  );

  // Shared Theme across all 4 Engrave tabs, Embed, Title, QL updates, and external `.leaf` isolation
  const originalSource = nModel.source;
  nModel = step(nModel, { _tag: "SetEngraveTheme", theme: "paper" }).model;
  assert(nModel.engraveTheme === "paper", "SetEngraveTheme switches unified Engrave theme to Paper");
  nModel = step(nModel, { _tag: "ToggleEngraveLabelEmbed" }).model;
  assert(nModel.engraveLabelEmbed === true, "ToggleEngraveLabelEmbed flips opt-in Embed .leaf");
  nModel = step(nModel, { _tag: "SetEngraveLabelTitle", value: "Custom Study" }).model;
  assert(nModel.engraveLabelTitle === "Custom Study", "SetEngraveLabelTitle stores override");
  nModel = step(nModel, { _tag: "SetEngraveLabelQuery", value: "ref in NT" }).model;
  assert(nModel.engraveLabelQuery === "ref in NT", "SetEngraveLabelQuery updates QL filter");
  nModel = step(nModel, {
    _tag: "SetEngraveLabelExternalFile",
    filename: "friend.leaf",
    content: 'title "Friend Study"\nby human:clara\n@JHN.1.1\n  mark gold\n',
  }).model;
  assert(
    nModel.engraveLabelExternalName === "friend.leaf" &&
      nModel.engraveLabelExternalSource?.includes("@JHN.1.1") &&
      nModel.source === originalSource,
    "Loading external .leaf into Engrave Label must NEVER mutate model.source",
  );

  const modalViewJson = JSON.stringify(App.view(nModel, {}));
  const engraveBackdropIdx = modalViewJson.lastIndexOf("engrave-backdrop");
  const engraveModalSlice =
    engraveBackdropIdx >= 0 ? modalViewJson.slice(engraveBackdropIdx) : "";
  assert(
    engraveModalSlice.includes("Passage") &&
      engraveModalSlice.includes("Note") &&
      engraveModalSlice.includes("Chapter") &&
      engraveModalSlice.includes("Label") &&
      engraveModalSlice.includes("friend.leaf") &&
      engraveModalSlice.includes("Active study") &&
      engraveModalSlice.includes("Open file") &&
      engraveModalSlice.includes("Filter") &&
      engraveModalSlice.includes("Download SVG") &&
      engraveModalSlice.includes("Embed .leaf") &&
      engraveModalSlice.includes("engrave-switch-row") &&
      engraveModalSlice.includes("space-switch") &&
      engraveModalSlice.includes('"role":"switch"') &&
      engraveModalSlice.includes('"aria-checked":"true"') &&
      !engraveModalSlice.includes("SVG · 2× PNG") &&
      !/blood/i.test(engraveModalSlice),
    "Unified Engrave modal renders all 4 scope tabs, real switch for Embed .leaf, literal labels, and zero legacy copy",
  );

  // Note/Chapter Include booleans also render as role="switch" rows without middot footer copy
  const switchedToNote = step(nModel, { _tag: "SetEngraveMode", mode: "note" }).model;
  const noteModalSlice = (() => {
    const j = JSON.stringify(App.view(switchedToNote, {}));
    const idx = j.lastIndexOf("engrave-backdrop");
    return idx >= 0 ? j.slice(idx) : "";
  })();
  assert(
    noteModalSlice.includes("engrave-switch-list") &&
      noteModalSlice.includes('"role":"switch"') &&
      !noteModalSlice.includes("PNG · .leaf embedded"),
    "Engrave Note/Chapter include options render as role=switch rows without redundant PNG · .leaf footer copy",
  );

  // UI craft guards: zero sparkles icons across Web & iOS app views, zero uppercase CSS eyebrows in app stylesheets
  const appSrcFiles = fs
    .readdirSync(path.resolve("src/app"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.resolve("src/app", f));
  const iosViewFiles = fs
    .readdirSync(path.resolve("ios/Interleaf/Views"))
    .filter((f) => f.endsWith(".swift"))
    .map((f) => path.resolve("ios/Interleaf/Views", f));
  for (const file of [...appSrcFiles, ...iosViewFiles]) {
    const src = fs.readFileSync(file, "utf8");
    assert(
      !/\bI\.sparkles\b|icon:\s*"sparkles"|systemName:\s*"(?:sparkles|wand\.and\.stars)"|sparkles:\s*"M/.test(src),
      `UI craft guard: banned sparkles/wand icon found in ${path.relative(process.cwd(), file)}`,
    );
  }
  for (const cssRel of ["src/styles.css", "src/styles-panels.css", "src/engrave/engraver.css"]) {
    const cssSrc = fs.readFileSync(path.resolve(cssRel), "utf8");
    assert(
      !/text-transform:\s*uppercase/i.test(cssSrc),
      `UI craft guard: ALL CAPS text-transform found in ${cssRel}`,
    );
  }

  // Switching smoothly between Label <-> Passage inside the same modal keeps shared theme
  const switchedToPassage = step(nModel, { _tag: "SetEngraveMode", mode: "passage" }).model;
  assert(
    switchedToPassage.engraveOpen &&
      switchedToPassage.engraveMode === "passage" &&
      switchedToPassage.engraveTheme === "paper",
    "SetEngraveMode switches from Label to Passage inside one unified studio preserving theme",
  );
  const switchedBackToLabel = step(switchedToPassage, { _tag: "SetEngraveMode", mode: "label" }).model;
  assert(
    switchedBackToLabel.engraveOpen &&
      switchedBackToLabel.engraveMode === "label" &&
      switchedBackToLabel.engraveLabelRendering === true,
    "SetEngraveMode switches back to Label and triggers render",
  );

  // Export guard: stale/invalid-QL or in-flight renders disable exports and refuse export commands
  const readyLabelModel = step(nModel, {
    _tag: "EngraveLabelRendered",
    ok: true,
    requestSeq: nModel.engraveLabelReqSeq,
    url: "blob:nutrition-ready",
    stats: "500 × 818\n10.2 KB",
    error: null,
  }).model;
  assert(
    readyLabelModel.engraveLabelZoomed === false &&
      JSON.stringify(App.view(readyLabelModel, {})).includes("is-label-fit"),
    "Engrave Label preview defaults to zoomed-out full-label fit",
  );
  const zoomedLabelModel = step(readyLabelModel, { _tag: "ToggleEngraveLabelZoom" }).model;
  assert(
    zoomedLabelModel.engraveLabelZoomed === true &&
      JSON.stringify(App.view(zoomedLabelModel, {})).includes("is-label-zoomed"),
    "ToggleEngraveLabelZoom switches Label preview to 1:1 zoomed inspection",
  );
  assert(
    step(readyLabelModel, { _tag: "DownloadEngraveLabelSvg" }).commands.length === 1 &&
      step(readyLabelModel, { _tag: "DownloadEngraveLabelPng" }).commands.length === 1 &&
      step(readyLabelModel, { _tag: "CopyEngraveLabelSvg" }).commands.length === 1,
    "Clean rendered Engrave Label enables SVG, PNG, and Copy export commands",
  );

  const erroredLabelModel = step(readyLabelModel, {
    _tag: "SetEngraveLabelQuery",
    value: "artifacts where ???",
  }).model;
  const erroredDoneModel = step(erroredLabelModel, {
    _tag: "EngraveLabelRendered",
    ok: false,
    requestSeq: erroredLabelModel.engraveLabelReqSeq,
    url: null,
    stats: "",
    error: "Invalid QL syntax",
  }).model;
  assert(
    erroredDoneModel.engraveLabelSvgUrl === "blob:nutrition-ready" &&
      erroredDoneModel.engraveLabelError === "Invalid QL syntax" &&
      step(erroredDoneModel, { _tag: "DownloadEngraveLabelSvg" }).commands.length === 0 &&
      step(erroredDoneModel, { _tag: "DownloadEngraveLabelPng" }).commands.length === 0 &&
      step(erroredDoneModel, { _tag: "CopyEngraveLabelSvg" }).commands.length === 0,
    "QL validation error blocks SVG/PNG/Copy export commands so stale/unfiltered .leaf cannot leak",
  );
  const erroredViewJson = JSON.stringify(App.view(erroredDoneModel, {}));
  const erroredModalSlice = erroredViewJson.slice(erroredViewJson.lastIndexOf("engrave-backdrop"));
  assert(
    (erroredModalSlice.match(/"disabled":"true"/g)?.length ?? 0) === 3,
    "QL validation error disables all 3 export buttons (SVG, PNG, Copy) in rendered UI",
  );

  nModel = step(nModel, { _tag: "ClearEngraveLabelExternalFile" }).model;
  assert(
    nModel.engraveLabelExternalName === null && nModel.engraveLabelExternalSource === null,
    "ClearEngraveLabelExternalFile returns to active study",
  );

  // Saved View default when opening Engrave Label from Raw view scope
  const savedViewModel: AppModel = {
    ...booted.model,
    viewMode: "raw",
    scriptScope: "view",
    savedViews: [{ id: "sv1", name: "Grace", query: "artifacts where tag = #justification" }],
    activeViewId: "sv1",
  };
  const fromSavedView = step(savedViewModel, { _tag: "OpenEngraver", mode: "label" }).model;
  assert(
    fromSavedView.engraveOpen &&
      fromSavedView.engraveMode === "label" &&
      fromSavedView.engraveLabelQuery === "artifacts where tag = #justification",
    "Opening Engrave Label from active Saved Query View pre-fills its QL query",
  );

  const closedN = step(nModel, { _tag: "CloseEngraver" }).model;
  assert(
    !closedN.engraveOpen && !closedN.engraveLabelDropActive && closedN.engraveLabelSvgUrl === null,
    "CloseEngraver closes unified studio and clears label preview cleanly",
  );
}

// ---------------------------------------------------------------------------
// Sample preset & human-actor isolation across hydration, OAuth sign-in, and merge
// ---------------------------------------------------------------------------
{
  const personalCloud = [
    'title "Personal"',
    "v11n eng",
    'by human:"dylan shade"',
    "date 2026-12-20",
    "",
    "@HAG.1.6",
    "  note: [date 2026-12-18]",
    "    It doesn't matter how hard you work, when you're working against the LORD",
    "",
  ].join("\n");

  // 1. Hydrating persisted `romans8-mixed` after OAuth redirect (`accountJustSignedIn: true`)
  //    must recognize the built-in sample preset and NEVER union-push it into the user's cloud study.
  const hydratedAfterOAuth = step(booted.model, {
    _tag: "VaultHydrated",
    source: PRESETS[0]!.source,
    layers: [],
    commits: [],
    oauthEnabled: false,
    obsidianFolder: null,
    account: { userId: "u_dylan", userName: "Dylan Shade", origin: "https://account.route.bible" },
    accountJustSignedIn: true,
    accountError: null,
    oauthCode: null,
    oauthInstallationId: null,
    oauthError: null,
    yvOAuthEnabled: false,
    yvCallback: null,
    yvError: null,
  }).model;
  assert(
    hydratedAfterOAuth.presetId === "romans8-mixed",
    `VaultHydrated must keep built-in presetId instead of "saved", got ${hydratedAfterOAuth.presetId}`,
  );

  const afterCloudSnapshot = step(hydratedAfterOAuth, {
    _tag: "AccountEventReceived",
    type: "snapshot",
    rev: 12,
    source: personalCloud,
    userId: "u_dylan",
    userName: "Dylan Shade",
    self: false,
  });
  assert(
    !afterCloudSnapshot.commands.some((c) => JSON.stringify(c).includes("SendAccountEdit")),
    "Signing in from an untouched sample preset must emit zero SendAccountEdit commands",
  );
  assert(
    afterCloudSnapshot.model.source.includes('title "Personal"') &&
      afterCloudSnapshot.model.source.includes('by human:"dylan shade"') &&
      !afterCloudSnapshot.model.source.includes("Romans 8 — Life in the Spirit"),
    "Cloud personal study must cleanly replace the sample preset without merging demo content",
  );

  // 2. If a signed-out visitor added a real highlight on top of the sample preset and then signed in,
  //    3-way stripping against the sample base must keep ONLY their new highlight + cloud study.
  const markedOnSample = step(
    step(booted.model, { _tag: "OpenVerseDock", ref: "ROM.8.31" }).model,
    { _tag: "QuickMark", style: "gold" },
  ).model;
  const signedInWithSampleEdit = step(
    { ...markedOnSample, accountJustSignedIn: true },
    {
      _tag: "AccountEventReceived",
      type: "snapshot",
      rev: 12,
      source: personalCloud,
      userId: "u_dylan",
      userName: "Dylan Shade",
      self: false,
    },
  );
  assert(
    signedInWithSampleEdit.model.source.includes('title "Personal"') &&
      signedInWithSampleEdit.model.source.includes('by human:"dylan shade"') &&
      signedInWithSampleEdit.model.source.includes("@ROM.8.31") &&
      !signedInWithSampleEdit.model.source.includes("Romans 8 — Life in the Spirit") &&
      !signedInWithSampleEdit.model.source.includes("Seed of the Woman") &&
      !signedInWithSampleEdit.model.source.includes('[by human:"dylan shade"'),
    `Signing in after editing on top of sample must strip all untouched sample entries & keep Personal header:\n${signedInWithSampleEdit.model.source}`,
  );

  // 3. `activeHumanActor` must respect the document's existing non-placeholder `by` header
  //    over OAuth display-name casing (`"Dylan Shade"` vs `'human:"dylan shade"'`).
  assert(
    activeHumanActor({ ...afterCloudSnapshot.model, authorId: "", accountUserName: "Dylan Shade" }) ===
      'human:"dylan shade"',
    "activeHumanActor must preserve existing file header.by over Title-Case OAuth userName",
  );
  const blankModel = step(booted.model, { _tag: "StartBlankStudy" }).model;
  assert(
    activeHumanActor({ ...blankModel, authorId: "", accountUserName: "Dylan Shade" }) ===
      'human:"Dylan Shade"',
    "activeHumanActor on placeholder blank study falls back to quoted OAuth userName",
  );

  // 4. Merging an imported layer into `study.leaf` while viewing the sample preset starts from a clean blank study
  const importedLayerSrc = 'title "Imported"\nv11n eng\nby human:"dylan shade"\n\n@ROM.8.38\n  mark blue\n';
  const withLayerOnSample = step(
    {
      ...booted.model,
      layers: [{ id: "layer:yv.leaf", name: "yv.leaf", source: importedLayerSrc, enabled: true, editable: false }],
    },
    { _tag: "OpenMergeLeafPanel", sourceId: "layer:yv.leaf", targetId: "__primary__" },
  ).model;
  const mergedFromSample = step(withLayerOnSample, { _tag: "ExecuteLeafMerge" }).model;
  assert(
    mergedFromSample.source.includes("@ROM.8.38") &&
      !mergedFromSample.source.includes("Romans 8 — Life in the Spirit") &&
      !mergedFromSample.source.includes("Seed of the Woman"),
    `Merging imported file into study.leaf from sample view must replace sample instead of merging into it:\n${mergedFromSample.source}`,
  );
}

// ---------------------------------------------------------------------------
// Omnibox `> Brainstorm & anchor` command + deterministic contrasting Scripture witnesses
// ---------------------------------------------------------------------------
{
  const {
    ensureWasmCorpusSynced,
    loadWasmSearchPackBytes,
  } = await import("../src/core/wasm-bridge");

  const baseBrainstormModel: AppModel = {
    ...booted.model,
    source: "by human:dylan\n\n@ROM.8.1\n  mark gold #grace\n",
    layers: [
      {
        id: "layer:geneva",
        name: "geneva.leaf",
        source: "by source:geneva\n\n@ROM.8.1\n  note \"Geneva note\"\n",
        enabled: true,
        editable: false,
      },
    ],
    primaryEnabled: true,
    viewMode: "reader",
    openPanel: "omni",
  };

  // 1. `>` Command Palette exposes `Brainstorm & anchor` in Study
  const cmdAll = buildOmniEntries({ ...baseBrainstormModel, omniInput: ">" });
  assert(
    cmdAll.entries.some((e) => e.id === "a:brainstorm" && e.section === "Study" && e.title === "Brainstorm & anchor"),
    "Command palette (`>`) must expose `Brainstorm & anchor` in Study",
  );

  // 2. Inline command seed (`> anchor <thought>`) passes thought straight into OpenBrainstorm
  const cmdSeeded = buildOmniEntries({
    ...baseBrainstormModel,
    omniInput: "> anchor Compassion exclusively follows prayer",
  });
  const seededEntry = cmdSeeded.entries.find((e) => e.id === "a:brainstorm");
  assert(
    seededEntry !== undefined &&
      seededEntry.action._tag === "OpenBrainstorm" &&
      seededEntry.action.initialText === "Compassion exclusively follows prayer",
    "`> anchor <thought>` must resolve OpenBrainstorm with initialText preserved",
  );

  // 3. Direct `brainstorm <thought>` prefix works without `>`, while Bible word `anchor` never hijacks search
  const directBs = buildOmniEntries({
    ...baseBrainstormModel,
    omniInput: "brainstorm We are saved by faith alone.",
  });
  assert(
    directBs.entries.length === 1 &&
      directBs.entries[0]!.action._tag === "OpenBrainstorm" &&
      directBs.entries[0]!.action.initialText === "We are saved by faith alone.",
    "`brainstorm <thought>` must route directly to OpenBrainstorm",
  );
  const bibleAnchorQuery = buildOmniEntries({
    ...baseBrainstormModel,
    omniInput: "anchor for the soul",
  });
  assert(
    !bibleAnchorQuery.entries.some((e) => e.id === "a:brainstorm-direct"),
    "Bible phrase `anchor for the soul` must NOT hijack Scripture search into direct brainstorm command",
  );

  // 4. Freeform 3+ word thought in Omnibox surfaces BOTH Brainstorm & anchor and Stage as ::: draft in Capture
  const freeThought = buildOmniEntries({
    ...baseBrainstormModel,
    omniInput: "Compassion exclusively follows prayer",
  });
  assert(
    freeThought.entries.some((e) => e.id === "a:brainstorm-thought" && e.section === "Capture") &&
      freeThought.entries.some((e) => e.id === "a:stage-draft" && e.section === "Capture"),
    "Freeform thought in Omnibox must offer both Brainstorm & anchor and Stage as ::: draft in Capture",
  );

  // 5. Load real full corpus + search pack to verify deterministic supporting + contrasting witnesses end-to-end
  const webIlpackPath = path.join(process.cwd(), "public/data/corpus-web.ilpack.br");
  const searchPackPath = path.join(process.cwd(), "src/data/search-pack.json.br");
  if (fs.existsSync(webIlpackPath) && fs.existsSync(searchPackPath)) {
    const rawPack = zlib.brotliDecompressSync(fs.readFileSync(webIlpackPath));
    const decoded = decodeIlpackRaw(new Uint8Array(rawPack.buffer, rawPack.byteOffset, rawPack.byteLength));
    ensureWasmCorpusSynced(decoded.verses);
    const searchRaw = zlib.brotliDecompressSync(fs.readFileSync(searchPackPath));
    const spRes = loadWasmSearchPackBytes(new Uint8Array(searchRaw.buffer, searchRaw.byteOffset, searchRaw.byteLength));
    assert(spRes.ok, "SearchPackV3 must load into WASM for contrast witness verification");

    let bm = step(baseBrainstormModel, {
      _tag: "OpenBrainstorm",
      initialText: "Compassion exclusively follows prayer",
    }).model;
    assert(
      bm.openPanel === "none" &&
        bm.pendingConvert?.mode === "brainstorm" &&
        bm.pendingConvert?.draftText === "Compassion exclusively follows prayer",
      "OpenBrainstorm must close Omnibox and open brainstorm workbench pre-seeded",
    );
    const candidates = bm.pendingConvert?.evidenceCandidates ?? [];
    const contrastCand = candidates.find((c) => c.kind === "contrast");
    const supportCand = candidates.find((c) => c.kind !== "contrast");
    assert(
      Boolean(contrastCand) && Boolean(supportCand),
      `Brainstorm must surface both supporting and contrasting witnesses (got: ${candidates.map((c) => `${c.kind}:${c.ref}:${c.reason}`).join(", ")})`,
    );

    // Select an anchor, verify rendered UI distinguishes contrast candidate & defaults its button to `+ contrasts`
    bm = step(bm, { _tag: "SelectConvertAnchor", ref: supportCand!.ref }).model;
    const modalJson = JSON.stringify(App.view(bm, {}));
    assert(
      modalJson.includes("Quick capture") &&
        modalJson.includes("convert-spread-desk") &&
        modalJson.includes("is-contrast") &&
        modalJson.includes("is-contrast-suggest") &&
        modalJson.includes("+ contrasts") &&
        modalJson.includes("Draft"),
      "Quick capture modal must render title, Study spread desk, contrast highlight, + contrasts button, and Draft",
    );

    // Single tap on contrast candidate with defaultRel="contrasts" adds [rel contrasts] directly
    bm = step(bm, {
      _tag: "ToggleConvertEvidence",
      ref: contrastCand!.ref,
      defaultRel: "contrasts",
    }).model;
    assert(
      bm.pendingConvert?.evidenceRefs?.some((e) => e.ref === contrastCand!.ref && e.rel === "contrasts"),
      "ToggleConvertEvidence with defaultRel=contrasts must attach rel=contrasts immediately",
    );

    // Apply from Reader view WITH an active commentary overlay still writes cleanly into study.leaf
    bm = step(bm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      bm.pendingConvert === null &&
        bm.source.includes(`@${supportCand!.ref}`) &&
        bm.source.includes(`xref -> ${contrastCand!.ref} [rel contrasts`) &&
        bm.source.includes("Compassion exclusively follows prayer"),
      `Brainstorm Apply with overlay active must persist anchored note & contrasts xref into study.leaf:\n${bm.source}`,
    );

    // Quick capture Study Spread: pin refs via Enter (PinConvertHintRef), promote anchor, cycle rel, and save + Chain
    let sm = step(baseBrainstormModel, { _tag: "OpenBrainstorm", anchorRef: "ROM.8.1" }).model;
    assert(
      sm.pendingConvert?.anchorRef === "ROM.8.1",
      "OpenBrainstorm with anchorRef must pre-pin the passage in Study spread",
    );
    sm = step(sm, { _tag: "SetConvertHint", value: "Isa 53:5" }).model;
    sm = step(sm, { _tag: "PinConvertHintRef" }).model;
    assert(
      sm.pendingConvert?.hint === "" &&
        sm.pendingConvert?.evidenceRefs?.some((e) => e.ref === "ISA.53.5"),
      "PinConvertHintRef must parse canonical ref, pin it to Study spread, and clear search input",
    );
    sm = step(sm, { _tag: "PromoteConvertAnchor", ref: "ISA.53.5" }).model;
    assert(
      sm.pendingConvert?.anchorRef === "ISA.53.5" &&
        sm.pendingConvert?.evidenceRefs?.some((e) => e.ref === "ROM.8.1"),
      "PromoteConvertAnchor must swap anchor cleanly without dropping prior anchor",
    );
    sm = step(sm, { _tag: "MoveConvertSpreadRef", index: 1, delta: -1 }).model;
    assert(
      sm.pendingConvert?.anchorRef === "ROM.8.1" &&
        sm.pendingConvert?.evidenceRefs?.[0]?.ref === "ISA.53.5",
      "MoveConvertSpreadRef must reorder pinned spread/chain steps cleanly",
    );
    sm = step(sm, { _tag: "StartConvertSpreadDrag", index: 0 }).model;
    sm = step(sm, { _tag: "HoverConvertSpreadDrag", index: 1 }).model;
    assert(
      sm.pendingConvert?.dragIndex === 0 &&
        sm.pendingConvert?.dragOverIndex === 1 &&
        sm.pendingConvert?.anchorRef === "ROM.8.1",
      "HoverConvertSpreadDrag must mark drop target without mutating order mid-drag",
    );
    sm = step(sm, { _tag: "DocumentPointerUp" }).model;
    assert(
      sm.pendingConvert?.dragIndex === null &&
        sm.pendingConvert?.dragOverIndex === null &&
        sm.pendingConvert?.anchorRef === "ISA.53.5" &&
        sm.pendingConvert?.evidenceRefs?.[0]?.ref === "ROM.8.1",
      "DocumentPointerUp must commit reorder once on release and clear drag state",
    );
    // Restore ROM.8.1 -> ISA.53.5 order via MoveConvertSpreadRef for chain check below
    sm = step(sm, { _tag: "MoveConvertSpreadRef", index: 1, delta: -1 }).model;
    sm = step(sm, { _tag: "ToggleConvertChain" }).model;
    sm = step(sm, { _tag: "SetConvertChainTitle", value: "No Condemnation Thread" }).model;
    sm = step(sm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      sm.pendingConvert === null &&
        sm.source.includes('chain "No Condemnation Thread"') &&
        sm.source.includes("ROM.8.1 -> ISA.53.5") &&
        !sm.source.includes("xref -> ISA.53.5"),
      `Pure zero-note chain from Quick capture must emit ONLY the canonical chain without redundant xrefs:\n${sm.source}`,
    );

    // Zero-note xrefs: pinning 2 passages without Chain and without notes still previews & applies canonical xrefs
    let xm = step(baseBrainstormModel, { _tag: "OpenBrainstorm", anchorRef: "PSA.3" }).model;
    xm = step(xm, { _tag: "SetConvertHint", value: "Rom 1" }).model;
    xm = step(xm, { _tag: "PinConvertHintRef" }).model;
    assert(
      (xm.pendingConvert?.preview ?? "").includes("@PSA.3") &&
        (xm.pendingConvert?.preview ?? "").includes("xref -> ROM.1"),
      `Zero-note pinned passages must preview canonical xref .leaf syntax before Apply (got: ${xm.pendingConvert?.preview})`,
    );
    xm = step(xm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      xm.pendingConvert === null && xm.source.includes("@PSA.3") && xm.source.includes("xref -> ROM.1"),
      `Zero-note pinned passages must apply cleanly:\n${xm.source}`,
    );

    // Open an existing Raw .leaf `chain` into Visual Spread, reorder, rename, and update in-place without duplication
    const rawChainDoc = [
      "by human:dylan",
      "",
      'chain "Seed of the Woman"',
      "  GEN.3.15 -> ISA.53.5 -> GAL.4.4",
      "",
      "@ROM.8.1-2",
      '  mark blue "no condemnation" #justification',
      "  xref -> ROM.5.1 [rel parallel]",
      "  note: #justification",
      "    Forensic acquittal shifts Paul out of ch. 7.",
      "",
    ].join("\n");
    let rm: AppModel = {
      ...baseBrainstormModel,
      source: rawChainDoc,
      layers: [],
      viewMode: "raw" as const,
      scriptScope: "all" as const,
    };
    rm = step(rm, { _tag: "OpenRawSelectionInSpread", startLine: 3, endLine: 4 }).model;
    assert(
      rm.pendingConvert?.includeChain === true &&
        rm.pendingConvert?.chainTitle === "Seed of the Woman" &&
        rm.pendingConvert?.anchorRef === "GEN.3.15" &&
        rm.pendingConvert?.evidenceRefs?.length === 2 &&
        rm.pendingConvert?.rawEdit !== null,
      "OpenRawSelectionInSpread on a chain block must populate visual spread for in-place editing",
    );
    rm = step(rm, { _tag: "MoveConvertSpreadRef", index: 2, delta: -2 }).model;
    rm = step(rm, { _tag: "SetConvertChainTitle", value: "Fulness of Time" }).model;
    rm = step(rm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      rm.pendingConvert === null &&
        rm.source.includes('chain "Fulness of Time"') &&
        rm.source.includes("GAL.4.4 -> GEN.3.15 -> ISA.53.5") &&
        !rm.source.includes('chain "Seed of the Woman"') &&
        rm.source.includes('mark blue "no condemnation"'),
      `Editing a Raw .leaf chain in visual spread must update in-place without duplicating or disturbing neighbors:\n${rm.source}`,
    );

    // Open an existing `@ROM.8.1-2` block (mark + xref + note #tag) into Visual Spread, edit note, preserve mark losslessly
    rm = step(rm, { _tag: "OpenRawSelectionInSpread", startLine: 6, endLine: 10 }).model;
    assert(
      rm.pendingConvert?.anchorRef === "ROM.8.1-2" &&
        rm.pendingConvert?.evidenceRefs?.some((e) => e.ref === "ROM.5.1" && e.rel === "parallel") &&
        (rm.pendingConvert?.draftText ?? "").includes("Forensic acquittal") &&
        rm.pendingConvert?.rawEdit?.preservedLines.some((l) => l.includes('mark blue "no condemnation"')),
      "OpenRawSelectionInSpread on @REF block must extract note/xrefs while preserving non-spread marks",
    );
    rm = step(rm, { _tag: "SetConvertDraftText", value: "Updated forensic acquittal note." }).model;
    rm = step(rm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      rm.pendingConvert === null &&
        rm.source.includes('mark blue "no condemnation" #justification') &&
        rm.source.includes("xref -> ROM.5.1 [rel parallel") &&
        rm.source.includes("note: #justification") &&
        rm.source.includes("Updated forensic acquittal note.") &&
        !rm.source.includes("Forensic acquittal shifts Paul out of ch. 7.") &&
        (rm.source.match(/^@ROM\.8\.1-2$/gm)?.length ?? 0) === 1,
      `Editing @REF block in visual spread must consolidate into ONE @ROM.8.1-2 block while preserving mark and #tags:\n${rm.source}`,
    );

    // Semantic merge on new Quick Capture: merges into existing @REF block (deduping xrefs) & merges existing chains without duplicates
    let mm: AppModel = {
      ...baseBrainstormModel,
      source: [
        'title "Merge Check"',
        "v11n eng",
        "by human:dylan",
        "",
        "# Keep hand order & comment",
        "@ROM.8.1",
        '  mark gold "no condemnation"',
        "  xref -> ROM.5.1 [rel parallel]",
        "",
        "@GEN.1.1",
        "  note:",
        "    In the beginning.",
        "",
        'chain "Seed of the Woman"',
        "  GEN.3.15 -> ISA.53.5",
        "",
      ].join("\n"),
      layers: [],
      viewMode: "reader" as const,
    };
    mm = step(mm, { _tag: "OpenBrainstorm", anchorRef: "ROM.8.1" }).model;
    mm = step(mm, { _tag: "SetConvertDraftText", value: "No condemnation in Christ." }).model;
    mm = step(mm, { _tag: "SetConvertHint", value: "Rom 5:1" }).model;
    mm = step(mm, { _tag: "PinConvertHintRef" }).model;
    mm = step(mm, { _tag: "CycleConvertEvidenceRel", ref: "ROM.5.1" }).model; // contrasts
    mm = step(mm, { _tag: "CycleConvertEvidenceRel", ref: "ROM.5.1" }).model; // parallel (matches existing)
    mm = step(mm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      (mm.source.match(/^@ROM\.8\.1$/gm)?.length ?? 0) === 1 &&
        (mm.source.match(/xref -> ROM\.5\.1/g)?.length ?? 0) === 1 &&
        mm.source.includes("# Keep hand order & comment") &&
        mm.source.indexOf("@ROM.8.1") < mm.source.indexOf("@GEN.1.1") &&
        mm.source.includes("No condemnation in Christ."),
      `Quick capture onto existing @ROM.8.1 must merge into existing block, dedupe xref, and preserve comments/order:\n${mm.source}`,
    );

    // Quick capture targeting existing chain name merges hops cleanly into the single existing chain
    mm = step(mm, { _tag: "OpenBrainstorm", anchorRef: "ISA.53.5" }).model;
    mm = step(mm, { _tag: "SetConvertHint", value: "Gal 4:4" }).model;
    mm = step(mm, { _tag: "PinConvertHintRef" }).model;
    mm = step(mm, { _tag: "ToggleConvertChain" }).model;
    mm = step(mm, { _tag: "SetConvertChainTitle", value: "Seed of the Woman" }).model;
    mm = step(mm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      (mm.source.match(/^chain "Seed of the Woman"/gm)?.length ?? 0) === 1 &&
        mm.source.includes("GEN.3.15 -> ISA.53.5 -> GAL.4.4"),
      `Quick capture targeting existing chain name must merge hops into ONE chain without duplicates:\n${mm.source}`,
    );

    // Draft button stages pinned xrefs and/or chains (even with zero prose) into ::: and round-trips back into Visual Spread
    let dmDraft: AppModel = {
      ...baseBrainstormModel,
      source: "by human:dylan\n",
      layers: [],
      viewMode: "raw" as const,
      scriptScope: "all" as const,
    };
    dmDraft = step(dmDraft, { _tag: "OpenBrainstorm", anchorRef: "PSA.3" }).model;
    dmDraft = step(dmDraft, { _tag: "SetConvertHint", value: "Rom 10" }).model;
    dmDraft = step(dmDraft, { _tag: "PinConvertHintRef" }).model;
    dmDraft = step(dmDraft, { _tag: "ToggleConvertChain" }).model;
    dmDraft = step(dmDraft, { _tag: "SetConvertChainTitle", value: "Trust Draft" }).model;
    dmDraft = step(dmDraft, { _tag: "StagePendingConvert" }).model;
    assert(
      dmDraft.pendingConvert === null &&
        dmDraft.source.includes("::: [date ") &&
        dmDraft.source.includes('chain "Trust Draft"') &&
        dmDraft.source.includes("PSA.3 -> ROM.10"),
      `Draft must stage zero-note chains inside ::: draft fence:\n${dmDraft.source}`,
    );
    // Reopening that ::: draft in Visual Spread restores chain & replaces ::: in place on Update
    const draftOpenLine = dmDraft.source.split("\n").findIndex((l) => l.startsWith(":::")) + 1;
    dmDraft = step(dmDraft, { _tag: "OpenRawSelectionInSpread", startLine: draftOpenLine, endLine: draftOpenLine }).model;
    assert(
      dmDraft.pendingConvert?.includeChain === true &&
        dmDraft.pendingConvert?.chainTitle === "Trust Draft" &&
        dmDraft.pendingConvert?.anchorRef === "PSA.3" &&
        dmDraft.pendingConvert?.evidenceRefs?.[0]?.ref === "ROM.10",
      "OpenRawSelectionInSpread on staged ::: chain draft must reopen directly into Visual Spread",
    );
    dmDraft = step(dmDraft, { _tag: "ApplyPendingConvert" }).model;
    assert(
      dmDraft.pendingConvert === null &&
        !dmDraft.source.includes(":::") &&
        dmDraft.source.includes('chain "Trust Draft"') &&
        dmDraft.source.includes("PSA.3 -> ROM.10"),
      `Updating staged ::: chain draft from Visual Spread must promote cleanly in-place:\n${dmDraft.source}`,
    );

    // Round-trip via Convert AND Visual Spread when study.leaf ALREADY has @PSA.3 and chain "Trust":
    // promoting the ::: draft must semantically merge with zero duplicate @REF or chain blocks.
    const overlapDraftDoc = [
      "by human:dylan",
      "",
      "@PSA.3",
      "  mark gold",
      "",
      'chain "Trust"',
      "  GEN.3.15 -> PSA.3",
      "",
      "::: [date 2026-12-31]",
      "@PSA.3",
      "  xref -> ROM.10 [rel fulfills, date 2026-12-31]",
      "",
      'chain "Trust"',
      "  PSA.3 -> ROM.10",
      ":::",
      "",
    ].join("\n");
    const convOverlapLine = overlapDraftDoc.split("\n").findIndex((l) => l.startsWith(":::")) + 1;
    let cm: AppModel = {
      ...baseBrainstormModel,
      source: overlapDraftDoc,
      layers: [],
      viewMode: "raw" as const,
      scriptScope: "all" as const,
    };
    const { convertDraftBlocksWasm: convDraftOverlap } = await import("../src/core/wasm-bridge");
    const convOverlapRes = convDraftOverlap(overlapDraftDoc, {
      activeTranslation: "BSB",
      today: "2026-12-31",
      targetLine: convOverlapLine,
    });
    cm = step(cm, {
      _tag: "ConvertPreviewReady",
      mode: "inline",
      filename: null,
      rawSource: overlapDraftDoc,
      hint: "",
      keepProse: false,
      targetLine: convOverlapLine,
      draftLines: [convOverlapLine],
      draftIndex: 0,
      stepAfterApply: false,
      excludedArtifactIndices: [],
      draftText: "",
      anchorRef: null,
      evidenceRefs: [],
      scopedTarget: null,
      dateOverride: null,
      ...convOverlapRes,
    }).model;
    cm = step(cm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      !cm.source.includes(":::") &&
        (cm.source.match(/^@PSA\.3$/gm)?.length ?? 0) === 1 &&
        cm.source.includes("mark gold") &&
        cm.source.includes("xref -> ROM.10 [rel fulfills") &&
        (cm.source.match(/^chain "Trust"/gm)?.length ?? 0) === 1 &&
        cm.source.includes("GEN.3.15 -> PSA.3 -> ROM.10"),
      `Convert Apply on ::: spread draft overlapping existing @REF/chain must merge cleanly with zero duplicates:\n${cm.source}`,
    );

    // Same overlap case promoted through Visual Spread (OpenRawSelectionInSpread)
    let vm: AppModel = {
      ...baseBrainstormModel,
      source: overlapDraftDoc,
      layers: [],
      viewMode: "raw" as const,
      scriptScope: "all" as const,
    };
    vm = step(vm, { _tag: "OpenRawSelectionInSpread", startLine: convOverlapLine, endLine: convOverlapLine }).model;
    vm = step(vm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      !vm.source.includes(":::") &&
        (vm.source.match(/^@PSA\.3$/gm)?.length ?? 0) === 1 &&
        vm.source.includes("mark gold") &&
        (vm.source.match(/^chain "Trust"/gm)?.length ?? 0) === 1 &&
        vm.source.includes("GEN.3.15 -> PSA.3 -> ROM.10"),
      `Visual Spread Apply on ::: draft overlapping existing @REF/chain must merge cleanly with zero duplicates:\n${vm.source}`,
    );

    // Tension-pair discovery: "We are saved by faith alone." surfaces James 2 tension witness
    let tm = step(baseBrainstormModel, { _tag: "OpenBrainstorm" }).model;
    assert(
      tm.pendingConvert?.mode === "brainstorm" && tm.pendingConvert?.draftText === "",
      "Blank OpenBrainstorm must open empty workbench cleanly",
    );
    tm = step(tm, { _tag: "SetConvertDraftText", value: "We are saved by faith alone." }).model;
    const tensionCand = (tm.pendingConvert?.evidenceCandidates ?? []).find(
      (c) => c.kind === "contrast" && c.reason.startsWith("Tension"),
    );
    assert(
      Boolean(tensionCand) && tensionCand!.ref === "JAS.2.26",
      `Faith-alone claim must surface JAS.2.26 curated biblical tension contrast (got: ${(tm.pendingConvert?.evidenceCandidates ?? []).map((c) => `${c.kind}:${c.ref}:${c.reason}`).join(", ")})`,
    );

    // Stage in ::: from Brainstorm mode parks the live draft text cleanly into study.leaf with creation date
    tm = step(tm, { _tag: "StagePendingConvert" }).model;
    assert(
      tm.pendingConvert === null &&
        /::: \[date \d{4}-\d{2}-\d{2}\]\nWe are saved by faith alone\.\n:::/.test(tm.source),
      `StagePendingConvert from Brainstorm must park live draftText in dated ::: fence:\n${tm.source}`,
    );

    // Dated ::: draft inherits its original creation date in Convert modal, and SetConvertDate overrides it live
    const datedDraftSrc =
      "by human:dylan\n\n::: John15 Pastor Jared Stamey #abide [date 2026-12-20]\n- Dwell in Him, as He is the vine.\n:::\n";
    let dm = {
      ...baseBrainstormModel,
      source: datedDraftSrc,
      layers: [],
      pendingConvert: null,
    };
    const { convertDraftBlocksWasm } = await import("../src/core/wasm-bridge");
    const openConvRes = convertDraftBlocksWasm(datedDraftSrc, {
      activeTranslation: "BSB",
      today: "2026-12-29",
      targetLine: 3,
    });
    assert(
      openConvRes.effectiveDate === "2026-12-20" &&
        openConvRes.preview.includes("date 2026-12-20") &&
        !openConvRes.preview.includes("date 2026-12-29"),
      `Convert must inherit original draft creation date 2026-12-20:\n${openConvRes.preview}`,
    );
    dm = step(dm, {
      _tag: "ConvertPreviewReady",
      mode: "inline",
      filename: null,
      rawSource: datedDraftSrc,
      hint: "",
      keepProse: false,
      targetLine: 3,
      draftLines: [3],
      draftIndex: 0,
      stepAfterApply: false,
      excludedArtifactIndices: [],
      hintOpen: false,
      draftText: openConvRes.focusedDraft?.text ?? "",
      anchorRef: null,
      evidenceRefs: [],
      scopedTarget: null,
      dateOverride: null,
      ...openConvRes,
    }).model;
    assert(dm.pendingConvert?.effectiveDate === "2026-12-20", "PendingConvert must carry draft creation date");
    dm = step(dm, { _tag: "SetConvertDate", value: "2026-12-18" }).model;
    assert(
      dm.pendingConvert?.dateOverride === "2026-12-18" &&
        dm.pendingConvert?.preview.includes("date 2026-12-18") &&
        !dm.pendingConvert?.preview.includes("date 2026-12-20"),
      `SetConvertDate must update live preview date to 2026-12-18:\n${dm.pendingConvert?.preview}`,
    );
    dm = step(dm, { _tag: "ApplyPendingConvert" }).model;
    assert(
      dm.pendingConvert === null && dm.source.includes("date 2026-12-18") && !dm.source.includes("date 2026-12-20"),
      `ApplyPendingConvert must persist overridden date 2026-12-18:\n${dm.source}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Side-by-side Dual-Pane Split View (iPhone Duo / Foldable / iPad / Desktop)
// ---------------------------------------------------------------------------
{
  // 1. Pure SplitLayout geometry parity with iOS SplitLayoutSpec
  assert(!supportsSplit(390) && !supportsSplit(599), "Folded widths (< 600px) must stay single-pane");
  assert(supportsSplit(600) && supportsSplit(844) && supportsSplit(1440), "Unfolded Duo & wide widths (>= 600px) must support split");

  assert(
    Math.abs(clampSplitRatio(0.1, 1000) - 0.28) < 1e-6 &&
      Math.abs(clampSplitRatio(0.95, 1000) - 0.72) < 1e-6,
    "clampSplitRatio must enforce [0.28, 0.72] bounds on desktop widths",
  );
  // On 600px width, 260px min pane forces ~0.434..0.566
  const narrowMin = clampSplitRatio(0.28, 600);
  assert(narrowMin > 0.42 && narrowMin < 0.45, `600px min pane clamp expected ~0.434, got ${narrowMin}`);

  // Center snap & side flip math
  assert(
    splitRatioForDividerX(503, "trailing", 1000, true) === 0.5,
    "Divider near center (within 1.5%) must snap to 0.5",
  );
  assert(
    Math.abs(splitRatioForDividerX(350, "trailing", 1000, true) - 0.3504) < 0.01,
    "Trailing raw side: divider at 35% gives ~35% reader ratio",
  );
  assert(
    Math.abs(splitRatioForDividerX(350, "leading", 1000, true) - 0.6496) < 0.01,
    "Leading raw side: divider at 35% gives ~65% reader ratio",
  );

  // Hardware hinge alignment (W3C Viewport Segments)
  const hinged = resolveSplitLayout({
    viewMode: "split",
    rawSide: "trailing",
    readerRatio: 0.5,
    compactFallbackPane: "reader",
    viewportWidth: 844,
    hinge: { leftPaneRatio: 0.492, hingeGapPx: 12 },
  });
  assert(
    hinged.isSplitActive &&
      hinged.snappedToHardwareHinge &&
      hinged.dividerWidthPx === 12 &&
      Math.abs(hinged.leftFraction - 0.492) < 1e-6,
    "Default 50/50 split must snap onto physical hardware hinge when segments exist",
  );
  const draggedOffHinge = resolveSplitLayout({
    viewMode: "split",
    rawSide: "trailing",
    readerRatio: 0.64,
    compactFallbackPane: "reader",
    viewportWidth: 844,
    hinge: { leftPaneRatio: 0.492, hingeGapPx: 12 },
  });
  assert(
    draggedOffHinge.isSplitActive &&
      !draggedOffHinge.snappedToHardwareHinge &&
      draggedOffHinge.dividerWidthPx === 1 &&
      Math.abs(draggedOffHinge.leftFraction - 0.64) < 1e-6,
    "Dragging off center must release hardware hinge snap cleanly",
  );

  // 2. Headless App split state transitions, fold/unfold, independent Raw chapter, & rendering
  const splitInit = App.init({}).model;
  let sm = step(splitInit, { _tag: "ViewportResized", width: 844 }).model;
  assert(sm.viewportWidth === 844, "ViewportResized updates viewportWidth");

  // Omnibox offers >split before entering split
  const preOmni = buildOmniEntries({ ...sm, openPanel: "omni", omniInput: ">split" });
  assert(
    preOmni.entries.some((e) => e.id === "a:split" && e.title === "Side-by-side split view"),
    "Omnibox >split must surface Side-by-side split view command",
  );

  // Enter split mode
  sm = step(sm, { _tag: "ToggleSplit" }).model;
  assert(
    sm.viewMode === "split" &&
      sm.splitRawSide === "trailing" &&
      sm.splitSyncedToReader === true &&
      resolveModelSplitLayout(sm).isSplitActive,
    "ToggleSplit must activate side-by-side split view on unfolded Duo width (844px)",
  );

  const splitHtml = JSON.stringify(App.view(sm, {}));
  assert(
    splitHtml.includes("is-split-mode") &&
      splitHtml.includes("split-stage") &&
      splitHtml.includes("reader-pane") &&
      splitHtml.includes("split-divider") &&
      splitHtml.includes("is-split-embedded"),
    "Split view DOM must render split-stage, reader-pane, split-divider, and embedded Raw toolbar",
  );

  // Flip side (trailing -> leading)
  sm = step(sm, { _tag: "FlipSplitSide" }).model;
  assert(sm.splitRawSide === "leading", "FlipSplitSide must move Raw .leaf to leading side");
  assert(
    JSON.stringify(App.view(sm, {})).includes("is-split-raw-left"),
    "Leading raw side must apply is-split-raw-left class",
  );

  // Resize + reset
  sm = step(sm, { _tag: "SetSplitRatio", ratio: 0.62 }).model;
  assert(Math.abs(sm.splitRatio - 0.62) < 1e-4, "SetSplitRatio stores clamped ratio");
  sm = step(sm, { _tag: "ResetSplitRatio" }).model;
  assert(sm.splitRatio === 0.5, "ResetSplitRatio restores 50/50 crease");

  // Unsynced independent Raw chapter vs synced Reader chapter
  sm = step(sm, { _tag: "SetScriptScope", scope: "chapter" }).model;
  sm = step(sm, { _tag: "SelectChapter", chapter: "ROM.8" }).model;
  assert(
    sm.viewMode === "split" && sm.currentChapter === "ROM.8" && effectiveRawChapter(sm) === "ROM.8",
    "SelectChapter must keep split active and keep synced Raw chapter aligned to ROM.8",
  );
  sm = step(sm, { _tag: "ToggleSplitSync" }).model;
  assert(!sm.splitSyncedToReader && sm.splitRawChapter === "ROM.8", "ToggleSplitSync unlocks Raw chapter");
  sm = step(sm, { _tag: "StepRawChapter", delta: 1 }).model;
  assert(
    sm.currentChapter === "ROM.8" && effectiveRawChapter(sm) === "ROM.9",
    `StepRawChapter must advance Raw independently to ROM.9 while Reader stays on ROM.8 (got ${effectiveRawChapter(sm)})`,
  );
  sm = step(sm, { _tag: "SelectChapter", chapter: "PSA.51" }).model;
  assert(
    sm.viewMode === "split" && sm.currentChapter === "PSA.51" && effectiveRawChapter(sm) === "ROM.9",
    "Navigating Reader while unsynced must keep independent Raw chapter parked on ROM.9",
  );
  sm = step(sm, { _tag: "ToggleSplitSync" }).model;
  assert(
    sm.splitSyncedToReader && effectiveRawChapter(sm) === "PSA.51",
    "Re-enabling sync must snap Raw chapter back to Reader chapter (PSA.51)",
  );

  // JumpToRef preserves split mode
  sm = step(sm, { _tag: "JumpToRef", ref: "ROM.8.1" }).model;
  assert(sm.viewMode === "split" && sm.currentChapter === "ROM.8", "JumpToRef must preserve split mode");

  // Escape in split blurs editor without closing split
  sm = step(sm, { _tag: "EditorFocusChanged", focused: true }).model;
  sm = step(sm, { _tag: "RawEscape", nowMs: 1000 }).model;
  sm = step(sm, { _tag: "RawEscape", nowMs: 1100 }).model;
  assert(sm.viewMode === "split" && !sm.editorFocused, "Escape in split mode blurs editor without exiting split");

  // Fold to outer cover screen (390px) -> clean single-pane fallback preserving armed split state
  sm = step(sm, { _tag: "ViewportResized", width: 390 }).model;
  const foldedLayout = resolveModelSplitLayout(sm);
  assert(
    sm.viewMode === "split" && !foldedLayout.isSplitActive && !foldedLayout.canSplit,
    "Folding to 390px must fall back to single-pane while keeping split armed",
  );
  // Tapping Raw FAB while folded flips compact pane without discarding armed split
  sm = step(sm, { _tag: "SetViewMode", mode: foldedLayout.showsRaw ? "reader" : "raw" }).model;
  assert(
    sm.viewMode === "split" && resolveModelSplitLayout(sm).showsRaw !== foldedLayout.showsRaw,
    "Compact FAB toggle while folded must flip compact pane while preserving armed split",
  );
  // Unfold back to 844px -> side-by-side split resumes automatically
  sm = step(sm, { _tag: "ViewportResized", width: 844 }).model;
  assert(resolveModelSplitLayout(sm).isSplitActive, "Unfolding back to 844px must restore side-by-side split automatically");

  // Omnibox inside split exposes Swap and Unsync commands
  const inSplitOmni = buildOmniEntries({ ...sm, openPanel: "omni", omniInput: ">swap" });
  assert(
    inSplitOmni.entries.some((e) => e.id === "a:split-flip"),
    "Omnibox in split mode must expose Swap panes command",
  );

  // ToggleSplit exits cleanly back to single-pane Reader
  sm = step(sm, { _tag: "ToggleSplit" }).model;
  assert(sm.viewMode === "reader", "ToggleSplit from split returns cleanly to single-pane Reader");

  // 3. Verify Landing unfolded-Duo dual-leaf spread breakpoint & Viewport Segments CSS
  const landingCss = fs.readFileSync(path.join(process.cwd(), "src/landing/landing.css"), "utf8");
  assert(
    landingCss.includes("@media (min-width: 761px) and (max-width: 1120px)") &&
      landingCss.includes("@media (horizontal-viewport-segments: 2)") &&
      landingCss.includes("env(viewport-segment-width 0 0"),
    "landing.css must include unfolded-Duo 761px–1120px 2-column hero spread and W3C Viewport Segments rules",
  );

  // 4. Verify inline 3-way Raw order segment (↓ Recent / ↑ Oldest / 📖 Canonical) in Split View & full Raw
  const splitForOrder: Model = {
    ...splitInit,
    viewportWidth: 1280,
    viewMode: "split",
    scriptScope: "all",
    orderMode: "canonical",
    source:
      "by human:dylan\n\n@GEN.1.1\n  mark gold [date 2026-01-10]\n\n@ROM.8.1\n  mark blue [date 2026-02-20]\n\n@PSA.23.1\n  mark green [date 2026-01-05]\n",
  };
  const splitOrderHtml = JSON.stringify(App.view(splitForOrder, {}));
  assert(
    splitOrderHtml.includes("raw-order-seg") &&
      splitOrderHtml.includes("ord:recent") &&
      splitOrderHtml.includes("ord:chronological") &&
      splitOrderHtml.includes("ord:canonical") &&
      !splitOrderHtml.includes("raw-sub-pill"),
    "Split View renders inline 3-way order segment (Recent / Oldest / Canonical) with zero popover chrome",
  );
  const splitOldest = step(splitForOrder, { _tag: "ApplyOrder", mode: "chronological" }).model;
  assert(
    splitOldest.viewMode === "split" &&
      splitOldest.openPanel === "none" &&
      splitOldest.orderMode === "chronological" &&
      splitOldest.source.indexOf("@PSA.23.1") < splitOldest.source.indexOf("@GEN.1.1") &&
      splitOldest.source.indexOf("@GEN.1.1") < splitOldest.source.indexOf("@ROM.8.1") &&
      splitOldest.editorCursor === 0,
    "Split View ApplyOrder(chronological) directly switches to Oldest and resets cursor to 0 without leaving split",
  );
  const splitRecent = step(splitOldest, { _tag: "ApplyOrder", mode: "recent" }).model;
  assert(
    splitRecent.viewMode === "split" &&
      splitRecent.openPanel === "none" &&
      splitRecent.orderMode === "recent" &&
      splitRecent.source.lastIndexOf("@ROM.8.1") > splitRecent.source.lastIndexOf("@GEN.1.1") &&
      splitRecent.editorCursor === splitRecent.source.length,
    "Split View ApplyOrder(recent) switches to Recent in 1 click and lands at bottom of file",
  );
  const splitCanon = step(splitRecent, { _tag: "ApplyOrder", mode: "canonical" }).model;
  assert(
    splitCanon.viewMode === "split" &&
      splitCanon.openPanel === "none" &&
      splitCanon.orderMode === "canonical" &&
      splitCanon.source.indexOf("@GEN.1.1") < splitCanon.source.indexOf("@PSA.23.1") &&
      splitCanon.source.indexOf("@PSA.23.1") < splitCanon.source.indexOf("@ROM.8.1"),
    "Split View ApplyOrder(canonical) restores Genesis -> Psalms -> Romans order in 1 click",
  );

  // Guard: ApplyOrder with empty @REF block or syntax error preserves lines, cursor, and surfaces calm notice
  const emptyRefBase = { ...splitCanon, source: `${splitCanon.source}\n@JHN.3.16\n`, editorCursor: 42 };
  const emptyRefOrder = step(emptyRefBase, { _tag: "ApplyOrder", mode: "recent" }).model;
  assert(
    emptyRefOrder.orderMode === "recent" &&
      emptyRefOrder.source.includes("@JHN.3.16") &&
      emptyRefOrder.editorCursor === 42 &&
      typeof emptyRefOrder.rawFormatNotice === "string" &&
      emptyRefOrder.rawFormatNotice.includes("empty @REF"),
    "ApplyOrder with empty @REF block preserves lines, cursor, and explains why reordering paused",
  );
  const syntaxErrOrder = step(
    { ...splitCanon, source: "by human:dylan\n\n@ROM.8.1\n  unknownstmt foo\n", editorCursor: 27 },
    { _tag: "ApplyOrder", mode: "recent" },
  ).model;
  assert(
    syntaxErrOrder.orderMode === "recent" &&
      syntaxErrOrder.source.includes("unknownstmt foo") &&
      syntaxErrOrder.editorCursor === 27 &&
      typeof syntaxErrOrder.rawFormatNotice === "string" &&
      syntaxErrOrder.rawFormatNotice.includes("syntax error"),
    "ApplyOrder with syntax error preserves lines, cursor, and explains why reordering paused",
  );
  // Re-clicking active order mode on an already-sorted doc preserves cursor without scrolling
  const sameModeReselect = step(
    { ...splitCanon, editorCursor: 35 },
    { _tag: "ApplyOrder", mode: "canonical" },
  );
  assert(
    sameModeReselect.model.openPanel === "none" && sameModeReselect.model.editorCursor === 35,
    "Re-clicking active sort mode preserves cursor and scroll",
  );

  // Keyed DOM stability invariant: .popover-backdrop renders AFTER keyed .split-stage and editor hosts stay keyed
  const drawerSrc = fs.readFileSync(path.join(process.cwd(), "src/app/script-drawer.ts"), "utf8");
  const appSrc = fs.readFileSync(path.join(process.cwd(), "src/App.ts"), "utf8");
  assert(
    drawerSrc.includes('key("raw:editor-host")') &&
      drawerSrc.includes('key("raw:editor-wrap")') &&
      appSrc.includes('key("page:split-stage")') &&
      appSrc.includes('key("page:popover-backdrop")') &&
      appSrc.indexOf('key("page:split-stage")') < appSrc.indexOf('key("page:popover-backdrop")'),
    "Keyed editor hosts and trailing popover-backdrop prevent opening popovers from remounting .code-scroll",
  );

  // 5. Verify adaptive last-typed-ref jump FAB tracks edits across sort order switches
  const typedSrc = `${splitCanon.source}\n@PSA.58.1\n  note: [date 2026-08-27]\n    What is a Miktam?\n`;
  const afterTyping = step(
    { ...splitCanon, scriptScope: "all" },
    { _tag: "EditorInput", value: typedSrc, cursor: typedSrc.indexOf("Miktam") + 6 },
  ).model;
  assert(
    afterTyping.rawLastTypedRef === "PSA.58.1",
    "EditorInput inside @PSA.58.1 records rawLastTypedRef=PSA.58.1",
  );
  const typedHtml = JSON.stringify(App.view(afterTyping, {}));
  assert(
    typedHtml.includes("raw-jump-fab") && typedHtml.includes("Psalms 58:1"),
    "Raw workspace renders adaptive jump FAB labeled with human ref (Psalms 58:1)",
  );
  // Switch sort order (Canonical -> Oldest): @PSA.58.1 moves to a new line, and JumpToLastTypedRef jumps to it
  const afterResort = step(afterTyping, { _tag: "ApplyOrder", mode: "chronological" }).model;
  assert(
    afterResort.rawLastTypedRef === "PSA.58.1" && afterResort.editorCursor === 0,
    "ApplyOrder preserves rawLastTypedRef even when order mode changes",
  );
  const jumpedBack = step(afterResort, { _tag: "JumpToLastTypedRef" }).model;
  assert(
    jumpedBack.editorCursor > afterResort.source.indexOf("@PSA.58.1") &&
      jumpedBack.source.slice(0, jumpedBack.editorCursor).endsWith("What is a Miktam?"),
    "JumpToLastTypedRef moves cursor straight to the end of @PSA.58.1 block after resorting",
  );
}

// Chains in RAW: canonical route.bible multi-passage chain URL + click-to-open badge + F12 navigation
{
  const seedUrl = routeBibleChainUrl({
    name: "Seed of the Woman",
    rel: "fulfills",
    refs: ["GEN.3.15", "ISA.53.5", "GAL.4.4", "ROM.8.3", "REV.12.9"],
  });
  assert(
    seedUrl === "https://route.bible/gen.3.15,isa.53.5,gal.4.4,rom.8.3,rev.12.9?read&chain=Seed+of+the+Woman&rel=fulfills",
    `Expected exact route.bible chain URL, got ${seedUrl}`,
  );
  const seeUrl = routeBibleChainUrl({
    name: "Covenant Promise",
    rel: "see",
    refs: ["GEN.12.1-3", "GAL.3.8"],
  });
  assert(
    seeUrl === "https://route.bible/gen.12.1-3,gal.3.8?read&chain=Covenant+Promise",
    `Default rel=see should omit rel param, got ${seeUrl}`,
  );
  const chainLeaf = [
    'title "Chain Test"',
    "v11n eng",
    "by human:dylan",
    "",
    'chain "Seed of the Woman" [rel fulfills]',
    "  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9",
    "",
  ].join("\n");
  const titleOffset = chainLeaf.indexOf("Seed of the Woman") + 4;
  assert(
    chainUrlAtTextOffset(chainLeaf, titleOffset) === seedUrl,
    "chainUrlAtTextOffset resolves canonical route.bible chain URL on chain header line",
  );
  assert(
    chainUrlAtTextOffset(chainLeaf, chainLeaf.indexOf("GEN.3.15")) === null,
    "chainUrlAtTextOffset does not hijack individual ref lines below chain header",
  );
  const rawChainModel = step(
    { ...booted.model, source: chainLeaf, scriptScope: "all" as const },
    { _tag: "SetViewMode", mode: "raw" },
  ).model;
  const rawChainHtml = JSON.stringify(App.view(rawChainModel, {}));
  assert(
    rawChainHtml.includes("raw-chain-launch") &&
      rawChainHtml.includes("tok-chain-link") &&
      rawChainHtml.includes(seedUrl!),
    "RAW editor renders direct click-to-open route.bible anchor and tok-chain-link on chain header",
  );
  const f12OnChain = step(rawChainModel, { _tag: "EditorOpenRefAtCursor", offset: titleOffset });
  assert(
    JSON.stringify(f12OnChain.commands).includes(seedUrl!),
    "F12 on a chain header line opens the canonical route.bible chain URL",
  );
}

console.log(`PASS verify-app (${assertions} assertions)`);
