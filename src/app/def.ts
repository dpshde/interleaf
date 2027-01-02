import { Effect, Schema } from "effect";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  isReaderViewActive,
  LoadBookBsb,
  LoadBookKjv,
  LoadStudyTools,
  type ObsidianSyncOutcome,
  SaveWorkspace,
  SendAccountEdit,
} from "../storage";
export { isReaderViewActive };
import { formatActorDisplay } from "../core/actor-display";
import { splitNoteEmphasis, tokenizeScript } from "../core/highlight";
import { hasSemanticLeafChanges, mergeDocuments, resolveCommitMessage } from "../core/workspace";
import {
  buildVerseRange,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  readerHrefForRef,
  refInScope,
  splitTextWithAtRefs,
  type Translation,
} from "../core/bible";
import {
  demoStudyProvider,
  getProviderRevision,
  isBookBsbLoaded,
  isBookKjvLoaded,
  isChapterHydrated,
  LOADED_CHAPTER_SET,
  nextLoadedChapter,
  VERSE_BY_REF,
} from "../demo-provider";
import {
  type Blame,
  type ChainDef,
  extractAllTags,
  extractChaptersForWorkspace,
  firstChapterInSource,
  formatActor,
  type MarkArtifact,
  type MarkStyle,
  type NoteArtifact,
  type ParsedDocument,
  parseDocument,
  type ReadArtifact,
  sanitizeAuthorSlug,
  updateHumanHeaderActor,
  type XrefArtifact,
} from "../core/parser";
import { makeBlankLeafSource } from "../core/github-sync";
import { applyTagRules, evaluateRules } from "../core/query";
import { isUnverifiedAi } from "../core/omnibox-clauses";
import { matchBuiltInPreset, matchBuiltInPresetId, PRESETS } from "../core/presets";
import { isWasmReady } from "../core/wasm-bridge";
import type {
  CompletionItem,
  CompletionResult,
  HighlightToken,
  QueryCompleteContext,
  StudyTools,
} from "../study-tools-types";
import { isSearchWorkerActive } from "../core/search-client";
import { getStudyTools } from "../study-tools-loader";
import {
  DEFAULT_SPLIT_RATIO,
  detectHardwareHinge,
  resolveSplitLayout,
  type ResolvedSplitLayout,
  type SplitRawSide,
} from "./split-layout";

export { DEFAULT_SPLIT_RATIO, type ResolvedSplitLayout, type SplitRawSide };

export const Panel = Schema.Literals(["none", "spaces-sheet", "chapter", "display", "omni", "script", "shortcuts", "triage"]);
export type Panel = typeof Panel.Type;

export const SpacesTab = Schema.Literals(["spaces", "library"]);
export type SpacesTab = typeof SpacesTab.Type;

export const ImportMode = Schema.Literals(["space", "pick"]);
export type ImportMode = typeof ImportMode.Type;

export const ViewMode = Schema.Literals(["reader", "raw", "split"]);
export type ViewMode = typeof ViewMode.Type;

export const SplitRawSideSchema = Schema.Literals(["leading", "trailing"]);
export type SplitRawSideVal = typeof SplitRawSideSchema.Type;

export function resolveModelSplitLayout(
  model: Pick<
    Model,
    | "viewMode"
    | "splitRawSide"
    | "splitRatio"
    | "splitCompactPane"
    | "viewportWidth"
    | "editorFocused"
  >,
): ResolvedSplitLayout {
  const effectiveCompactFallback: "reader" | "raw" = model.editorFocused
    ? "raw"
    : model.splitCompactPane;
  return resolveSplitLayout({
    viewMode: model.viewMode,
    rawSide: model.splitRawSide,
    readerRatio: model.splitRatio,
    compactFallbackPane: effectiveCompactFallback,
    viewportWidth: model.viewportWidth,
    hinge: detectHardwareHinge(),
  });
}

export function effectiveRawChapter(
  model: Pick<Model, "viewMode" | "currentChapter" | "splitSyncedToReader" | "splitRawChapter">,
): string {
  if (model.viewMode === "split" && !model.splitSyncedToReader && model.splitRawChapter) {
    return model.splitRawChapter;
  }
  return model.currentChapter;
}

export const DockEdge = Schema.Literals(["bottom", "top", "left", "right"]);
export type DockEdge = typeof DockEdge.Type;

export function clampDockPos(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export const ScriptTab = Schema.Literals(["source", "import", "export", "history", "ir", "spec", "merge"]);
export type ScriptTab = typeof ScriptTab.Type;

export const ScriptScope = Schema.Literals(["chapter", "book", "all", "view"]);
export type ScriptScope = typeof ScriptScope.Type;

export const SavedQueryViewSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  query: Schema.String,
});
export type SavedQueryView = typeof SavedQueryViewSchema.Type;

export const ChapterEditorDraft = Schema.Struct({
  chapter: Schema.String,
  baseSource: Schema.String,
  sourceSnapshot: Schema.String,
  text: Schema.String,
});

export const ReadingFont = Schema.Literals(["newsreader", "literata", "sans", "mono"]);
export type ReadingFont = typeof ReadingFont.Type;

export const MarginNotesMode = Schema.Literals(["markers", "preview"]);
export type MarginNotesMode = typeof MarginNotesMode.Type;

export const OrderModeSchema = Schema.Literals([
  "recent",
  "canonical",
  "chronological",
]);
export type OrderModeVal = typeof OrderModeSchema.Type;

export const OverlayLayer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
  editable: Schema.optional(Schema.Boolean),
  feedUrl: Schema.optional(Schema.String),
  feedEtag: Schema.optional(Schema.String),
  feedSyncedAt: Schema.optional(Schema.Number),
});
export type OverlayLayer = typeof OverlayLayer.Type;

export const ApiKeyScopeSchema = Schema.Literals(["propose", "read", "write"]);
export type ApiKeyScopeVal = typeof ApiKeyScopeSchema.Type;

export const ApiKeyItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  clientId: Schema.String,
  kind: Schema.Literals(["api_key", "oauth"]),
  scopes: Schema.Array(Schema.String),
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
});
export type ApiKeyItem = typeof ApiKeyItem.Type;

export const StudyCommit = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  timestampSec: Schema.Number,
  source: Schema.String,
  layers: Schema.Array(OverlayLayer),
});
export type StudyCommit = typeof StudyCommit.Type;

export const ConvertParaphraseLinkSchema = Schema.Struct({
  fromRef: Schema.String,
  toRef: Schema.String,
  rel: Schema.String,
  paraphrase: Schema.String,
});

export const ConvertEvidenceCandidateSchema = Schema.Struct({
  ref: Schema.String,
  text: Schema.String,
  reason: Schema.String,
  kind: Schema.Literals(["pericope", "facet", "search", "contrast"]),
});

export const ConvertFocusedDraftSchema = Schema.Struct({
  line: Schema.Number,
  endLine: Schema.Number,
  text: Schema.String,
  tags: Schema.Array(Schema.String),
  ownerRef: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  date: Schema.optional(Schema.NullOr(Schema.String)),
});

export const ConvertEvidenceSelectionSchema = Schema.Struct({
  ref: Schema.String,
  rel: Schema.Literals(["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"]),
});

export const ConvertArtifactPreviewSchema = Schema.Struct({
  index: Schema.Number,
  kind: Schema.Literals(["mark", "note", "xref", "read"]),
  ref: Schema.String,
  preview: Schema.String,
});

export const PendingImport = Schema.Struct({
  ok: Schema.Boolean,
  filename: Schema.String,
  format: Schema.String,
  leafSource: Schema.String,
  tag: Schema.String,
  summary: Schema.String,
  warningCount: Schema.Number,
  warnings: Schema.Array(Schema.String),
  details: Schema.optional(Schema.Array(Schema.String)),
  autoMountLayer: Schema.optional(Schema.Boolean),
  rawDraftText: Schema.optional(Schema.String),
  preview: Schema.optional(Schema.String),
  convertedBlocks: Schema.optional(Schema.Number),
  convertedArtifacts: Schema.optional(Schema.Number),
  remainingBlocks: Schema.optional(Schema.Number),
  changed: Schema.optional(Schema.Boolean),
  hasElidedProse: Schema.optional(Schema.Boolean),
  paraphraseLinks: Schema.optional(Schema.Array(ConvertParaphraseLinkSchema)),
  artifacts: Schema.optional(Schema.Array(ConvertArtifactPreviewSchema)),
  error: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
});

export const PendingConvertScope = Schema.Struct({
  scope: Schema.Literals(["chapter", "book", "view"]),
  currentChapter: Schema.String,
  viewQuery: Schema.NullOr(Schema.String),
  translation: Schema.Literals(["BSB", "KJV"]),
  headerSource: Schema.String,
  spliceBase: Schema.String,
});
export type PendingConvertScope = typeof PendingConvertScope.Type;

export const PendingConvertRawEdit = Schema.Struct({
  startLine: Schema.Number,
  endLine: Schema.Number,
  activeBase: Schema.String,
  label: Schema.String,
  preservedLines: Schema.Array(Schema.String),
  preservedTags: Schema.Array(Schema.String),
  scopedTarget: Schema.NullOr(PendingConvertScope),
});
export type PendingConvertRawEdit = typeof PendingConvertRawEdit.Type;

export const PendingConvert = Schema.Struct({
  mode: Schema.Literals(["inline", "file", "brainstorm"]),
  filename: Schema.NullOr(Schema.String),
  rawSource: Schema.String,
  hint: Schema.String,
  keepProse: Schema.Boolean,
  preview: Schema.String,
  nextSource: Schema.String,
  convertedBlocks: Schema.Number,
  convertedArtifacts: Schema.Number,
  remainingBlocks: Schema.Number,
  changed: Schema.Boolean,
  hasElidedProse: Schema.Boolean,
  paraphraseLinks: Schema.Array(ConvertParaphraseLinkSchema),
  evidenceCandidates: Schema.optional(Schema.Array(ConvertEvidenceCandidateSchema)),
  focusedDraft: Schema.optional(Schema.NullOr(ConvertFocusedDraftSchema)),
  artifacts: Schema.optional(Schema.Array(ConvertArtifactPreviewSchema)),
  excludedArtifactIndices: Schema.optional(Schema.Array(Schema.Number)),
  hintOpen: Schema.optional(Schema.Boolean),
  targetLine: Schema.optional(Schema.NullOr(Schema.Number)),
  draftLines: Schema.optional(Schema.Array(Schema.Number)),
  draftIndex: Schema.optional(Schema.Number),
  stepAfterApply: Schema.optional(Schema.Boolean),
  draftText: Schema.optional(Schema.String),
  anchorRef: Schema.optional(Schema.NullOr(Schema.String)),
  evidenceRefs: Schema.optional(Schema.Array(ConvertEvidenceSelectionSchema)),
  includeChain: Schema.optional(Schema.Boolean),
  chainTitle: Schema.optional(Schema.String),
  dragIndex: Schema.optional(Schema.NullOr(Schema.Number)),
  dragOverIndex: Schema.optional(Schema.NullOr(Schema.Number)),
  showLeafPreview: Schema.optional(Schema.Boolean),
  rawEdit: Schema.optional(Schema.NullOr(PendingConvertRawEdit)),
  scopedTarget: Schema.optional(Schema.NullOr(PendingConvertScope)),
  effectiveDate: Schema.optional(Schema.NullOr(Schema.String)),
  dateOverride: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PendingConvert = typeof PendingConvert.Type;

export const LeafMergeTagModeSchema = Schema.Literals(["none", "source-tag", "custom"]);

export const LeafMergeConfigSchema = Schema.Struct({
  sourceId: Schema.String,
  targetId: Schema.String,
  tagMode: LeafMergeTagModeSchema,
  customTag: Schema.String,
  dedupe: Schema.Boolean,
  order: OrderModeSchema,
  removeSource: Schema.Boolean,
  writeAsNewFile: Schema.Boolean,
  newFileName: Schema.String,
  selectedLines: Schema.optional(Schema.NullOr(Schema.Array(Schema.Number))),
});

export const AutoImportedNoticeSchema = Schema.Struct({
  filename: Schema.String,
  summary: Schema.String,
  details: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
});

export const ImportErrorState = Schema.Struct({
  filename: Schema.String,
  format: Schema.String,
  error: Schema.String,
  hint: Schema.String,
  warnings: Schema.Array(Schema.String),
});

export const GitHubOAuthStep = Schema.Literals(["idle", "connecting", "picking_repo"]);
export type GitHubOAuthStep = typeof GitHubOAuthStep.Type;

export const GitHubRepoItem = Schema.Struct({
  fullName: Schema.String,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  isPrivate: Schema.Boolean,
});

export const ColdBackupCommitItem = Schema.Struct({
  sha: Schema.String,
  shortSha: Schema.String,
  parentSha: Schema.NullOr(Schema.String),
  message: Schema.String,
  author: Schema.String,
  timestampSec: Schema.Number,
  htmlUrl: Schema.String,
});

export const EmailIngestEventItem = Schema.Struct({
  at: Schema.Number,
  status: Schema.Literals(["ingested", "duplicate", "skipped", "unsupported", "rate_limited", "error"]),
  subject: Schema.String,
  added: Schema.Number,
  detail: Schema.NullOr(Schema.String),
});

export const SshKeyItem = Schema.Struct({
  fp: Schema.String,
  label: Schema.String,
  createdAt: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.Number),
});

export const QuickRuleMode = Schema.Literals(["strongs", "phrase"]);
export type QuickRuleMode = typeof QuickRuleMode.Type;
export const QuickRuleScope = Schema.Literals(["all", "book", "chapter"]);
export type QuickRuleScope = typeof QuickRuleScope.Type;
export const QuickRuleDraftSchema = Schema.Struct({
  mode: QuickRuleMode,
  strongsCode: Schema.NullOr(Schema.String),
  phrase: Schema.NullOr(Schema.String),
  scope: QuickRuleScope,
});
export const XrefDirectionSchema = Schema.Literals(["in", "out", "bidir"]);
export const XrefPreviewSchema = Schema.Struct({
  anchorRef: Schema.String,
  targetRef: Schema.String,
  targetRole: Schema.optional(Schema.String),
  notePrefill: Schema.optional(Schema.String),
  dir: Schema.optional(XrefDirectionSchema),
});

export const EngraveSlideView = Schema.Struct({
  index: Schema.Number,
  total: Schema.Number,
  label: Schema.String,
  url: Schema.String,
  name: Schema.String,
  widthPx: Schema.Number,
  heightPx: Schema.Number,
  logicalWidth: Schema.Number,
  logicalHeight: Schema.Number,
});
export type EngraveSlideView = typeof EngraveSlideView.Type;

export const TriageUndoEntry = Schema.Struct({
  source: Schema.String,
  action: Schema.Literals(["verified", "dismissed"]),
  refLabel: Schema.String,
});
export type TriageUndoEntry = typeof TriageUndoEntry.Type;

export const Model = Schema.Struct({
  presetId: Schema.String,
  source: Schema.String,
  // Whether personal study.leaf is visible in the current Reader page view (false when viewing a commentary solo)
  primaryEnabled: Schema.Boolean,
  // Optional separate .leaf filename requested via URL (?openLayer=...) awaiting IndexedDB vault hydration
  pendingOpenLayer: Schema.NullOr(Schema.String),
  // Optional Open .leaf Library deep-link (?library=<pack>[&book=...][&mode=overlay]) awaiting vault hydration
  pendingLibraryPack: Schema.NullOr(
    Schema.Struct({
      packId: Schema.String,
      book: Schema.NullOr(Schema.String),
      mode: Schema.Literals(["solo", "overlay"]),
    }),
  ),
  // Separate .leaf files (viewable solo or ephemerally overlaid without mutating study.leaf)
  layers: Schema.Array(OverlayLayer),
  commits: Schema.Array(StudyCommit),
  expandedCommitId: Schema.NullOr(Schema.String),
  pendingImport: Schema.NullOr(PendingImport),
  importMode: ImportMode,
  importSelectedLines: Schema.Array(Schema.Number),
  importPickKind: Schema.String,
  importPickQuery: Schema.String,
  importTargetSpaceId: Schema.String,
  importConfirmArmed: Schema.Boolean,
  mergePickQuery: Schema.String,
  mergePickKind: Schema.String,
  mergeConfirmArmed: Schema.Boolean,
  pendingConvert: Schema.NullOr(PendingConvert),
  importError: Schema.NullOr(ImportErrorState),
  pasteImportOpen: Schema.Boolean,
  pasteImportDraft: Schema.String,
  spacesTab: SpacesTab,
  spacesExpandedGroups: Schema.Array(Schema.String),
  newSpaceOpen: Schema.Boolean,
  newSpaceDraft: Schema.String,
  renamingSpaceId: Schema.NullOr(Schema.String),
  renameSpaceTitleDraft: Schema.String,
  renameSpaceFileDraft: Schema.String,
  renameSpaceFileTouched: Schema.Boolean,
  pendingDeleteSpaceId: Schema.NullOr(Schema.String),
  activeWriteSpaceId: Schema.NullOr(Schema.String),
  libraryLoading: Schema.Boolean,
  libraryReady: Schema.Boolean,
  libraryError: Schema.NullOr(Schema.String),
  libraryCategory: Schema.String,
  libraryQuery: Schema.String,
  librarySelectedBooks: Schema.Record(Schema.String, Schema.String),
  libraryDownloadingId: Schema.NullOr(Schema.String),
  starredLibraryPacks: Schema.Array(Schema.String),
  // Read-only share link modal (`Snapshot /s#v1.`)
  shareModalOpen: Schema.Boolean,
  shareScope: Schema.Literals(["full", "chapter", "book", "query"]),
  shareQuery: Schema.String,
  shareTitle: Schema.String,
  shareReqSeq: Schema.Number,
  shareBuilding: Schema.Boolean,
  shareUrl: Schema.NullOr(Schema.String),
  shareHashChars: Schema.Number,
  shareTooLarge: Schema.Boolean,
  shareSummary: Schema.String,
  sharePreviewLeaf: Schema.String,
  sharePreviewOpen: Schema.Boolean,
  shareError: Schema.NullOr(Schema.String),
  shareCopied: Schema.Boolean,
  // Unified typographic Engraver Studio (`Passage | Note | Chapter | Label`)
  engraveOpen: Schema.Boolean,
  engraveMode: Schema.Literals(["passage", "note", "chapter", "label"]),
  engraveNoteId: Schema.NullOr(Schema.String),
  engraveChapter: Schema.String,
  engravePassageRef: Schema.NullOr(Schema.String),
  engraveTheme: Schema.Literals(["vermilion", "paper", "ink"]),
  engraveShape: Schema.Literals(["fit", "portrait", "square", "story", "slide"]),
  engraveShowScripture: Schema.Boolean,
  engraveShowTags: Schema.Boolean,
  engraveShowAuthor: Schema.Boolean,
  engraveIncludeAi: Schema.Boolean,
  engraveReqSeq: Schema.Number,
  engraveRendering: Schema.Boolean,
  engraveSlides: Schema.Array(EngraveSlideView),
  engraveStats: Schema.String,
  engraveError: Schema.NullOr(Schema.String),
  engraveNotice: Schema.NullOr(Schema.String),
  // Label scope state (lazy zero-import WASM + QL subset slicing inside Engrave)
  engraveLabelEmbed: Schema.Boolean,
  engraveLabelTitle: Schema.String,
  engraveLabelQuery: Schema.String,
  engraveLabelExternalName: Schema.NullOr(Schema.String),
  engraveLabelExternalSource: Schema.NullOr(Schema.String),
  engraveLabelDropActive: Schema.Boolean,
  engraveLabelReqSeq: Schema.Number,
  engraveLabelRendering: Schema.Boolean,
  engraveLabelSvgUrl: Schema.NullOr(Schema.String),
  engraveLabelStats: Schema.String,
  engraveLabelError: Schema.NullOr(Schema.String),
  engraveLabelZoomed: Schema.Boolean,
  // Proposal Triage session state (queue is derived purely from primaryDoc)
  triageSkippedKeys: Schema.Array(Schema.String),
  triageUndoStack: Schema.Array(TriageUndoEntry),
  triageVerifiedCount: Schema.Number,
  triageDismissedCount: Schema.Number,
  triageNotice: Schema.NullOr(Schema.String),
  // Infinite scroll stream of consecutive chapters
  visibleChapters: Schema.Array(Schema.String),
  currentChapter: Schema.String,
  streamAnchorChapter: Schema.String,
  pillHidden: Schema.Boolean,
  dockEdge: DockEdge,
  dockPos: Schema.Number,
  pendingScrollRef: Schema.NullOr(Schema.String),
  arrivalSpotlightVerses: Schema.Array(Schema.String),
  openPanel: Panel,
  viewMode: ViewMode,
  lastSingleViewMode: Schema.Literals(["reader", "raw"]),
  splitCompactPane: Schema.Literals(["reader", "raw"]),
  splitRawSide: SplitRawSideSchema,
  splitRatio: Schema.Number,
  splitSyncedToReader: Schema.Boolean,
  splitRawChapter: Schema.NullOr(Schema.String),
  viewportWidth: Schema.Number,
  chapterPickerBook: Schema.NullOr(Schema.String),
  scriptTab: ScriptTab,
  scriptScope: ScriptScope,
  savedViews: Schema.Array(SavedQueryViewSchema),
  activeViewId: Schema.NullOr(Schema.String),
  chapterEditorDraft: Schema.NullOr(ChapterEditorDraft),
  // Contiguous verse range drag-selection ("ROM.8.1" -> "ROM.8.4") & native phrase selection
  selAnchor: Schema.NullOr(Schema.String),
  selFocus: Schema.NullOr(Schema.String),
  isDragging: Schema.Boolean,
  selectedPhrase: Schema.NullOr(Schema.String),
  // In-place note editing inside Selection Dock
  editingNoteStart: Schema.NullOr(Schema.Number),
  editingNoteEnd: Schema.NullOr(Schema.Number),
  editingNoteFile: Schema.NullOr(Schema.String),
  editingNoteDraft: Schema.String,
  sentArtifactKeys: Schema.Array(Schema.String),
  touchHistoryOpen: Schema.Boolean,
  passageRawOpen: Schema.Boolean,
  passageRawDraft: Schema.String,
  passageRawBase: Schema.String,
  passageRawCopied: Schema.Boolean,
  passageRawSaved: Schema.Boolean,
  strongsExpandedRef: Schema.NullOr(Schema.String),
  quickRule: Schema.NullOr(QuickRuleDraftSchema),
  xrefPreview: Schema.NullOr(XrefPreviewSchema),
  // Bear inline composer inside selection dock
  inlineDraft: Schema.String,
  inlineCursor: Schema.Number,
  inlineCompleteOpen: Schema.Boolean,
  inlineCompleteManual: Schema.Boolean,
  inlineCompleteIndex: Schema.Number,
  // ⌘K Omnibox
  omniInput: Schema.String,
  omniCursor: Schema.Number,
  omniIndex: Schema.Number,
  omniCompleteOpen: Schema.Boolean,
  omniCompleteIndex: Schema.Number,
  omniHistory: Schema.Array(Schema.String),
  omniSaveViewOpen: Schema.Boolean,
  omniSaveViewName: Schema.String,
  navBackStack: Schema.Array(
    Schema.Struct({
      chapter: Schema.String,
      ref: Schema.NullOr(Schema.String),
    }),
  ),
  navForwardStack: Schema.Array(
    Schema.Struct({
      chapter: Schema.String,
      ref: Schema.NullOr(Schema.String),
    }),
  ),
  filterPickerOpen: Schema.Boolean,
  filterSearch: Schema.String,
  // Script drawer autocomplete
  editorCursor: Schema.Number,
  rawCanonicalCursor: Schema.NullOr(Schema.Number),
  rawLastTypedRef: Schema.NullOr(Schema.String),
  rawWindowStart: Schema.Number,
  editorFocused: Schema.Boolean,
  editorCompleteOpen: Schema.Boolean,
  editorCompleteManual: Schema.Boolean,
  editorCompleteIndex: Schema.Number,
  editorCursors: Schema.Array(Schema.Struct({ anchor: Schema.Number, head: Schema.Number })),
  multiBatchDraft: Schema.String,
  multiBatchNotice: Schema.NullOr(Schema.String),
  rawRefHover: Schema.NullOr(
    Schema.Struct({
      ref: Schema.String,
      x: Schema.Number,
      y: Schema.Number,
      mod: Schema.optional(Schema.Boolean),
    }),
  ),
  rawUrlHover: Schema.NullOr(Schema.String),
  findOpen: Schema.Boolean,
  findReplaceExpanded: Schema.Boolean,
  findQuery: Schema.String,
  findReplace: Schema.String,
  findCaseSensitive: Schema.Boolean,
  findWholeWord: Schema.Boolean,
  findUseRegex: Schema.Boolean,
  findActiveIndex: Schema.Number,
  findNotice: Schema.NullOr(Schema.String),
  rawFormatNotice: Schema.NullOr(Schema.String),
  guideShowAll: Schema.Boolean,
  guideActiveIndex: Schema.Number,
  copiedItem: Schema.NullOr(Schema.Literals(["curl", "skill"])),
  // Zero-account front door & whole-window migration drop wedge
  welcomeDismissed: Schema.Boolean,
  fileDropActive: Schema.Boolean,
  // First-party route.bible account + live personal `.leaf` Durable Object (`UserLeafDO`)
  accountUserId: Schema.NullOr(Schema.String),
  accountUserName: Schema.NullOr(Schema.String),
  accountStatus: Schema.Literals(["disconnected", "connecting", "connected", "reconnecting"]),
  accountJustSignedIn: Schema.Boolean,
  accountRev: Schema.Number,
  accountMarksCount: Schema.Number,
  accountNotesCount: Schema.Number,
  accountReadsCount: Schema.Number,
  accountError: Schema.NullOr(Schema.String),
  // Automatic one-way GitHub backup managed by UserLeafDO.alarm()
  coldBackupConnected: Schema.Boolean,
  coldBackupOwner: Schema.NullOr(Schema.String),
  coldBackupRepo: Schema.NullOr(Schema.String),
  coldBackupBranch: Schema.String,
  coldBackupPath: Schema.String,
  coldBackupLastAt: Schema.NullOr(Schema.Number),
  coldBackupLastCommitSha: Schema.NullOr(Schema.String),
  coldBackupBusy: Schema.Boolean,
  coldBackupError: Schema.NullOr(Schema.String),
  coldBackupCommits: Schema.Array(ColdBackupCommitItem),
  coldBackupHistoryLoading: Schema.Boolean,
  coldBackupHistoryLoaded: Schema.Boolean,
  coldBackupDiffRev: Schema.Number,
  coldBackupLoadingDiffSha: Schema.NullOr(Schema.String),
  emailIngestLoaded: Schema.Boolean,
  emailIngestLoading: Schema.Boolean,
  emailIngestBusy: Schema.Boolean,
  emailIngestEnabled: Schema.Boolean,
  emailIngestConfigured: Schema.Boolean,
  emailIngestAddress: Schema.NullOr(Schema.String),
  emailIngestCopied: Schema.Boolean,
  emailIngestRecent: Schema.Array(EmailIngestEventItem),
  emailIngestError: Schema.NullOr(Schema.String),
  connectHandoffBusy: Schema.Boolean,
  connectHandoffSignInUrl: Schema.NullOr(Schema.String),
  connectHandoffTerminalCommand: Schema.NullOr(Schema.String),
  connectHandoffSshCommand: Schema.NullOr(Schema.String),
  connectHandoffCopied: Schema.NullOr(Schema.Literals(["terminal", "link", "ssh"])),
  connectHandoffError: Schema.NullOr(Schema.String),
  sshHost: Schema.NullOr(Schema.String),
  sshKeysLoaded: Schema.Boolean,
  sshKeys: Schema.Array(SshKeyItem),
  connectSectionOpen: Schema.Boolean,
  connectTab: Schema.Literals(["keys", "email", "terminal"]),
  apiKeysLoaded: Schema.Boolean,
  apiKeysLoading: Schema.Boolean,
  apiKeysBusy: Schema.Boolean,
  apiKeys: Schema.Array(ApiKeyItem),
  apiKeyNameDraft: Schema.String,
  apiKeyScopeDraft: ApiKeyScopeSchema,
  apiKeyCreatedToken: Schema.NullOr(Schema.String),
  apiKeyCopied: Schema.Boolean,
  apiKeysError: Schema.NullOr(Schema.String),
  exportsSectionOpen: Schema.Boolean,
  // Local-first Obsidian / folder sync (File System Access API, zero accounts)
  obsFolderName: Schema.NullOr(Schema.String),
  obsLastSyncedAt: Schema.NullOr(Schema.Number),
  obsSyncing: Schema.Boolean,
  obsError: Schema.NullOr(Schema.String),
  // GitHub OAuth repo picker state (only used while connecting backup)
  ghOAuthEnabled: Schema.Boolean,
  ghOAuthStep: GitHubOAuthStep,
  ghLogin: Schema.NullOr(Schema.String),
  ghRepos: Schema.Array(GitHubRepoItem),
  ghError: Schema.NullOr(Schema.String),
  // Stateless one-shot YouVersion OAuth import state
  yvOAuthEnabled: Schema.Boolean,
  yvImporting: Schema.Boolean,
  mergeConfig: Schema.NullOr(LeafMergeConfigSchema),
  autoImportNotice: Schema.NullOr(AutoImportedNoticeSchema),
  syncEditRev: Schema.Number,
  // Reading preferences & lazy hydration state
  translation: Schema.Literals(["BSB", "KJV"]),
  viewV11n: Schema.Literals(["eng", "org"]),
  layout: Schema.Literals(["paragraph", "vbv"]),
  marginNotes: MarginNotesMode,
  theme: Schema.Literals(["paper", "ink"]),
  font: ReadingFont,
  orderMode: OrderModeSchema,
  authorId: Schema.String,
  authorDraft: Schema.String,
  keybindings: Schema.Record(Schema.String, Schema.String),
  recordingShortcutId: Schema.NullOr(Schema.String),
  dataRev: Schema.Number,
  skillMd: Schema.NullOr(Schema.String),
  dismissedChapterStarters: Schema.Array(Schema.String),
  previewedStarter: Schema.NullOr(
    Schema.Struct({
      chapter: Schema.String,
      starterId: Schema.String,
    }),
  ),
});
export type Model = typeof Model.Type;

export const Msg = UiSchema.TaggedEnum({
  TogglePanel: { panel: Panel },
  SetViewMode: {
    mode: ViewMode,
    scope: Schema.optional(ScriptScope),
    chapter: Schema.optional(Schema.String),
  },
  ToggleSplit: {},
  SetSplitSide: { side: SplitRawSideSchema },
  FlipSplitSide: {},
  SetSplitRatio: { ratio: Schema.Number },
  ResetSplitRatio: {},
  ToggleSplitSync: {},
  SelectRawChapter: { chapter: Schema.String },
  StepRawChapter: { delta: Schema.Number },
  ViewportResized: { width: Schema.Number },
  RawEscape: { nowMs: Schema.optional(Schema.Number) },
  SetDockEdge: { edge: DockEdge, pos: Schema.optional(Schema.Number) },
  PickChapterBook: { book: Schema.NullOr(Schema.String) },
  ClosePanels: {},
  SelectChapter: {
    chapter: Schema.String,
    recordHistory: Schema.optional(Schema.Boolean),
    slide: Schema.optional(Schema.Number),
  },
  StepChapter: { delta: Schema.Number },
  JumpToRef: { ref: Schema.String },
  ClearArrivalSpotlight: {},
  NavBack: {},
  NavForward: {},
  // Infinite Scroll & Handoff
  ReaderActivated: {},
  AppendNextChapter: {},
  PrependPrevChapter: {},
  ScrollViewportChanged: {
    chapter: Schema.String,
    pillHidden: Schema.Boolean,
    edge: Schema.optional(Schema.Literals(["prev", "next"])),
  },
  // Drag-to-select multiple verses in sequence (or click chapter/book heading)
  VersePointerDown: { ref: Schema.String, shift: Schema.Boolean },
  OpenVerseDock: { ref: Schema.String },
  SelectScopeRef: { ref: Schema.String },
  StartChapterNote: { ref: Schema.String, prefill: Schema.String },
  PreviewChapterStarter: {
    chapter: Schema.String,
    starterId: Schema.String,
    ref: Schema.String,
  },
  OpenStarterCompare: {
    chapterRef: Schema.String,
    anchorRef: Schema.String,
    targetRef: Schema.String,
    targetRole: Schema.String,
    prefill: Schema.String,
  },
  DismissChapterStarter: { chapter: Schema.String },
  RestoreChapterStarter: { chapter: Schema.String },
  VersePointerEnter: { ref: Schema.String },
  DocumentPointerUp: {},
  CapturedPhrase: { phrase: Schema.NullOr(Schema.String) },
  ClearPhrase: {},
  ClearSelection: {},
  // In-place note editing
  StartEditNote: {
    startLine: Schema.Number,
    endLine: Schema.Number,
    text: Schema.String,
    sourceFile: Schema.optional(Schema.NullOr(Schema.String)),
  },
  EditNoteInput: { value: Schema.String },
  SaveEditNote: {},
  CancelEditNote: {},
  ToggleTouchHistory: {},
  TogglePassageRaw: {},
  PassageRawInput: { value: Schema.String },
  PassageRawTab: { start: Schema.Number, end: Schema.Number, outdent: Schema.Boolean },
  SavePassageRaw: {},
  ResetPassageRaw: {},
  CopyPassageRaw: { text: Schema.String },
  OpenPassageInScript: { line: Schema.NullOr(Schema.Number) },
  ToggleStrongsExpand: { ref: Schema.String },
  // Inline Bear composer for the selected verse(s)
  InlineInput: { value: Schema.String, cursor: Schema.Number },
  InlineOpenSlash: {},
  InlineCompleteTrigger: {},
  InlineCompleteMove: { delta: Schema.Number },
  InlineCompleteAccept: { index: Schema.Number },
  InlineCompleteClose: {},
  SubmitInline: {},
  QuickMark: { style: Schema.String },
  SetXrefPreviewDir: { dir: XrefDirectionSchema },
  SaveXrefDirection: {
    anchorRef: Schema.String,
    targetRef: Schema.String,
    dir: XrefDirectionSchema,
  },
  OpenXrefPreview: {
    anchorRef: Schema.String,
    targetRef: Schema.String,
    targetRole: Schema.optional(Schema.String),
  },
  CloseXrefPreview: {},
  OpenQuickRule: {
    mode: QuickRuleMode,
    strongsCode: Schema.NullOr(Schema.String),
    phrase: Schema.NullOr(Schema.String),
  },
  SetQuickRuleScope: { scope: QuickRuleScope },
  SetQuickRuleMode: { mode: QuickRuleMode },
  CloseQuickRule: {},
  ApplyQuickRule: { style: Schema.String },
  MarkReadToday: { ref: Schema.String },
  SendArtifactToLeaf: {
    artifactKey: Schema.String,
    targetId: Schema.String,
    kind: Schema.Literals(["note", "xref", "mark", "rule"]),
    ref: Schema.String,
    text: Schema.optional(Schema.String),
    ruleName: Schema.optional(Schema.String),
    whereExpr: Schema.optional(Schema.String),
    applyTags: Schema.optional(Schema.Array(Schema.String)),
    to: Schema.optional(Schema.String),
    bidirectional: Schema.optional(Schema.Boolean),
    rel: Schema.optional(Schema.String),
    style: Schema.optional(Schema.String),
    quote: Schema.optional(Schema.String),
    tr: Schema.optional(Schema.String),
    tags: Schema.optional(Schema.Array(Schema.String)),
    by: Schema.optional(Schema.String),
    date: Schema.optional(Schema.NullOr(Schema.String)),
    verifiedBy: Schema.optional(Schema.NullOr(Schema.String)),
    verifiedDate: Schema.optional(Schema.NullOr(Schema.String)),
    originFile: Schema.optional(Schema.NullOr(Schema.String)),
  },
  // ⌘K Omnibox
  OmniInput: { value: Schema.String, cursor: Schema.Number },
  OmniMove: { delta: Schema.Number },
  OmniHoverAt: { index: Schema.Number },
  OmniConfirm: {},
  OmniConfirmAt: { index: Schema.Number },
  OmniTabComplete: { shift: Schema.Boolean },
  OmniCompleteMove: { delta: Schema.Number },
  OmniSetQuery: { query: Schema.String },
  OmniClearHistory: {},
  OmniPickComplete: { index: Schema.Number },
  OmniToggleFilterPicker: {},
  OmniToggleCommandMode: {},
  OmniFilterSearch: { value: Schema.String },
  OmniSetTarget: { target: Schema.String },
  OmniToggleClause: { clause: Schema.String, defaultTarget: Schema.NullOr(Schema.String) },
  OmniReplaceClause: { oldClause: Schema.String, newClause: Schema.String },
  OmniCustomClauseValue: { oldClause: Schema.String, field: Schema.String, op: Schema.String },
  OmniSetGroupBy: { groupBy: Schema.NullOr(Schema.String) },
  OmniPinAsRule: { style: Schema.String },
  OmniToggleSaveView: { query: Schema.String },
  OmniSaveViewNameInput: { value: Schema.String },
  OmniSaveView: { name: Schema.String, query: Schema.String, openInRaw: Schema.optional(Schema.Boolean) },
  OmniDeleteSavedView: { id: Schema.String },
  OpenSavedViewInRaw: { id: Schema.String },
  // Strict blame verification, deletion & gentle syntax fixes
  VerifyLine: {
    line: Schema.Number,
    sourceFile: Schema.optional(Schema.NullOr(Schema.String)),
  },
  DeleteLines: {
    startLine: Schema.Number,
    endLine: Schema.Number,
    sourceFile: Schema.optional(Schema.NullOr(Schema.String)),
  },
  // Proposal Triage mode
  OpenTriage: {},
  CloseTriage: {},
  TriageVerifyCurrent: {},
  TriageDismissCurrent: {},
  TriageSkipCurrent: {},
  TriagePrevSkipped: {},
  TriageUndo: {},
  TriageOpenPassage: {},
  ApplyGuideFix: { line: Schema.Number, code: Schema.String, fixId: Schema.String },
  ApplyAllGuideFixes: {},
  JumpToScriptLine: { line: Schema.Number },
  StepGuideSuggestion: { delta: Schema.Number },
  ToggleGuideShowAll: {},
  // Layer 2 Script drawer
  SetScriptTab: { tab: ScriptTab },
  SetScriptScope: { scope: ScriptScope },
  SetRawWindowStart: { line: Schema.Number },
  EditorInput: { value: Schema.String, cursor: Schema.Number },
  EditorCursorMoved: { cursor: Schema.Number },
  EditorFocusChanged: { focused: Schema.Boolean },
  EditorBlur: {},
  EditorCompleteMove: { delta: Schema.Number },
  EditorCompleteAccept: { index: Schema.Number },
  EditorCompleteTrigger: {},
  EditorCompleteClose: {},
  OpenScriptFind: { withReplace: Schema.Boolean },
  CloseScriptFind: {},
  ToggleScriptFindReplace: {},
  SetScriptFindQuery: { value: Schema.String },
  SetScriptFindReplace: { value: Schema.String },
  ToggleScriptFindOption: { option: Schema.Literals(["case", "word", "regex"]) },
  StepScriptFindMatch: { delta: Schema.Number },
  ReplaceScriptFindCurrent: {},
  ReplaceScriptFindAll: {},
  ToggleMultiCursorAt: { offset: Schema.Number, prevAnchor: Schema.Number, prevHead: Schema.Number },
  ClearMultiCursors: { offset: Schema.optional(Schema.Number) },
  MultiCursorAddNext: { selStart: Schema.Number, selEnd: Schema.Number },
  MultiCursorSelectAll: { selStart: Schema.Number, selEnd: Schema.Number },
  MultiCursorAddVertical: { direction: Schema.Literals([-1, 1]), offset: Schema.Number },
  MultiCursorSplitLines: { selStart: Schema.Number, selEnd: Schema.Number },
  MultiCursorSelectFindMatches: {},
  MultiCursorSnapLineEnds: {},
  MultiCursorInsertText: { text: Schema.String },
  MultiCursorEnter: {},
  MultiCursorDelete: {
    direction: Schema.Literals(["backward", "forward"]),
    unit: Schema.Literals(["char", "word", "line"]),
  },
  MultiCursorIndent: { outdent: Schema.Boolean },
  MultiCursorMoveLines: { direction: Schema.Literals([-1, 1]) },
  MultiCursorMove: {
    key: Schema.Literals(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]),
    shift: Schema.Boolean,
    word: Schema.Boolean,
    lineBoundary: Schema.Boolean,
  },
  MultiCursorPaste: { text: Schema.String },
  MultiCursorCopy: { cut: Schema.Boolean },
  SetMultiBatchDraft: { value: Schema.String },
  ApplyMultiBatchOp: {
    action: Schema.Literals(["addTag", "removeTag", "addMark", "addXref", "stampDate"]),
    value: Schema.String,
  },
  SetRawRefHover: {
    hover: Schema.NullOr(
      Schema.Struct({
        ref: Schema.String,
        x: Schema.Number,
        y: Schema.Number,
        mod: Schema.optional(Schema.Boolean),
      }),
    ),
  },
  SetRawUrlHover: { url: Schema.NullOr(Schema.String) },
  EditorMoveLines: { direction: Schema.Literals([-1, 1]), selStart: Schema.Number, selEnd: Schema.Number },
  EditorDuplicateLines: { direction: Schema.Literals([-1, 1]), selStart: Schema.Number, selEnd: Schema.Number },
  EditorDeleteLines: { selStart: Schema.Number, selEnd: Schema.Number },
  EditorToggleComment: { selStart: Schema.Number, selEnd: Schema.Number },
  EditorInsertLine: { above: Schema.Boolean, selStart: Schema.Number, selEnd: Schema.Number },
  EditorIndent: {
    outdent: Schema.Boolean,
    forceLine: Schema.optional(Schema.Boolean),
    selStart: Schema.Number,
    selEnd: Schema.Number,
  },
  EditorNewline: { selStart: Schema.Number, selEnd: Schema.Number },
  EditorStampToday: {},
  EditorSelectAll: {},
  EditorUndo: {},
  EditorRedo: {},
  EditorOpenRefAtCursor: { offset: Schema.Number },
  FormatSource: {},
  ConvertDraftBlocks: {},
  OpenDraftConvert: { line: Schema.Number },
  OpenBrainstorm: {
    initialText: Schema.optional(Schema.String),
    anchorRef: Schema.optional(Schema.String),
  },
  OpenRawSelectionInSpread: {
    startLine: Schema.optional(Schema.Number),
    endLine: Schema.optional(Schema.Number),
  },
  ConvertSearchReady: {},
  StageDraftFromOmni: { text: Schema.String },
  ClearRawFormatNotice: {},
  ApplyOrder: { mode: OrderModeSchema },
  JumpToLastTypedRef: {},
  // Real .leaf file persistence, clean Markdown/Obsidian export & folder sync, Git bundle history
  ExportLeaf: {},
  ExportMarkdown: { wikilinks: Schema.Boolean },
  ExportHtml: {},
  ExportCsv: {},
  ExportJson: {},
  ExportGitRepo: {},
  OpenShareModal: {
    scope: Schema.optional(Schema.Literals(["full", "chapter", "book", "query"])),
    query: Schema.optional(Schema.String),
    forceLink: Schema.optional(Schema.Boolean),
  },
  CloseShareModal: {},
  SetShareScope: { scope: Schema.Literals(["full", "chapter", "book", "query"]) },
  SetShareQuery: { value: Schema.String },
  SetShareTitle: { value: Schema.String },
  ToggleSharePreview: {},
  ShareLinkBuilt: {
    ok: Schema.Boolean,
    requestSeq: Schema.Number,
    url: Schema.NullOr(Schema.String),
    rawBytes: Schema.Number,
    hashChars: Schema.Number,
    tooLarge: Schema.Boolean,
    summary: Schema.String,
    leafSource: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  CopyShareLink: {},
  OpenSharePreview: {},
  // Unified Note, Passage & Scripture Label Engraver Studio
  OpenEngraver: {
    mode: Schema.optional(Schema.Literals(["passage", "note", "chapter", "label"])),
    noteId: Schema.optional(Schema.NullOr(Schema.String)),
    chapter: Schema.optional(Schema.String),
    passageRef: Schema.optional(Schema.NullOr(Schema.String)),
    query: Schema.optional(Schema.String),
  },
  CloseEngraver: {},
  SetEngraveMode: { mode: Schema.Literals(["passage", "note", "chapter", "label"]) },
  SetEngraveNote: { noteId: Schema.String },
  SetEngraveChapter: { chapter: Schema.String },
  SetEngravePassageRef: { ref: Schema.String },
  SetEngraveTheme: { theme: Schema.Literals(["vermilion", "paper", "ink"]) },
  SetEngraveShape: { shape: Schema.Literals(["fit", "portrait", "square", "story", "slide"]) },
  ToggleEngraveFlag: {
    flag: Schema.Literals(["showScripture", "showTags", "showAuthor", "includeAi"]),
  },
  EngraveDeckRendered: {
    ok: Schema.Boolean,
    requestSeq: Schema.Number,
    slides: Schema.Array(EngraveSlideView),
    stats: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  DownloadEngrave: { slideIndex: Schema.NullOr(Schema.Number) },
  CopyEngraveImage: { slideIndex: Schema.Number },
  NativeShareEngrave: { title: Schema.String },
  EngraveNoticed: { message: Schema.String },
  ClearEngraveNotice: {},
  // Label scope inside unified Engraver Studio
  ToggleEngraveLabelEmbed: {},
  ToggleEngraveLabelZoom: {},
  SetEngraveLabelTitle: { value: Schema.String },
  SetEngraveLabelQuery: { value: Schema.String },
  PickEngraveLabelFile: {},
  SetEngraveLabelExternalFile: { filename: Schema.String, content: Schema.String },
  ClearEngraveLabelExternalFile: {},
  EngraveLabelDropHover: { active: Schema.Boolean },
  EngraveLabelRendered: {
    ok: Schema.Boolean,
    requestSeq: Schema.Number,
    url: Schema.NullOr(Schema.String),
    stats: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  DownloadEngraveLabelSvg: {},
  DownloadEngraveLabelPng: {},
  CopyEngraveLabelSvg: {},
  ObsidianLinkFolder: {},
  ObsidianSyncNow: {},
  ObsidianUnlinkFolder: {},
  ObsidianSyncDone: {
    ok: Schema.Boolean,
    folderName: Schema.NullOr(Schema.String),
    source: Schema.NullOr(Schema.String),
    filesWritten: Schema.Number,
    bookCount: Schema.Number,
    chainCount: Schema.Number,
    importedMdCount: Schema.Number,
    lastSyncedAt: Schema.NullOr(Schema.Number),
    error: Schema.NullOr(Schema.String),
  },
  ToggleExportsSection: {},
  OpenExportMenu: {},
  QuickAddChapterNote: {},
  DismissImportError: {},
  ColdBackupDisconnect: {},
  ColdBackupDone: {
    ok: Schema.Boolean,
    connected: Schema.Boolean,
    owner: Schema.NullOr(Schema.String),
    repo: Schema.NullOr(Schema.String),
    branch: Schema.NullOr(Schema.String),
    path: Schema.NullOr(Schema.String),
    dirty: Schema.Boolean,
    lastBackedUpAt: Schema.NullOr(Schema.Number),
    lastCommitSha: Schema.NullOr(Schema.String),
    nextBackupAt: Schema.NullOr(Schema.Number),
    error: Schema.NullOr(Schema.String),
  },
  ColdBackupHistoryLoaded: {
    ok: Schema.Boolean,
    commits: Schema.Array(ColdBackupCommitItem),
    error: Schema.NullOr(Schema.String),
  },
  ToggleBackupCommitDiff: { sha: Schema.String, parentSha: Schema.NullOr(Schema.String) },
  BackupCommitDiffLoaded: {
    ok: Schema.Boolean,
    sha: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  BackupDiffsPrefetched: { count: Schema.Number },
  EmailIngestAction: { action: Schema.Literals(["get", "enable", "disable"]) },
  EmailIngestUpdated: {
    ok: Schema.Boolean,
    enabled: Schema.Boolean,
    configured: Schema.Boolean,
    address: Schema.NullOr(Schema.String),
    recent: Schema.Array(EmailIngestEventItem),
    error: Schema.NullOr(Schema.String),
  },
  CopyEmailIngestAddress: {},
  ConnectHandoffAction: {
    action: Schema.Literals(["list", "create", "revoke"]),
    fp: Schema.optional(Schema.String),
  },
  ConnectHandoffUpdated: {
    action: Schema.Literals(["list", "create", "revoke"]),
    ok: Schema.Boolean,
    signInUrl: Schema.NullOr(Schema.String),
    terminalCommand: Schema.NullOr(Schema.String),
    sshHost: Schema.NullOr(Schema.String),
    sshCommand: Schema.NullOr(Schema.String),
    keys: Schema.NullOr(Schema.Array(SshKeyItem)),
    error: Schema.NullOr(Schema.String),
  },
  CopyConnectHandoff: { target: Schema.Literals(["terminal", "link", "ssh"]) },
  ToggleConnectSection: {},
  SetConnectTab: { tab: Schema.Literals(["keys", "email", "terminal"]) },
  ApiKeysLoad: {},
  ApiKeyNameInput: { value: Schema.String },
  ApiKeyScopeChange: { scope: ApiKeyScopeSchema },
  ApiKeyCreate: {},
  ApiKeyUpdate: {
    id: Schema.String,
    scope: Schema.optional(ApiKeyScopeSchema),
    rotate: Schema.optional(Schema.Boolean),
  },
  ApiKeyRevoke: { id: Schema.String },
  ApiKeysUpdated: {
    ok: Schema.Boolean,
    action: Schema.Literals(["list", "create", "update", "revoke"]),
    keys: Schema.Array(ApiKeyItem),
    createdKey: Schema.NullOr(ApiKeyItem),
    createdToken: Schema.NullOr(Schema.String),
    revokedId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  },
  ApiKeyCopyToken: {},
  ApiKeyDismissToken: {},
  DismissWelcome: {},
  FileDropHover: { active: Schema.Boolean },
  AccountStartSignIn: {},
  AccountSignInFailed: { error: Schema.String },
  AccountSignOut: {},
  AccountEventReceived: {
    type: Schema.Literals(["status", "snapshot", "sync_update", "error"]),
    status: Schema.NullOr(Schema.Literals(["connecting", "connected", "reconnecting", "disconnected"])),
    rev: Schema.NullOr(Schema.Number),
    source: Schema.NullOr(Schema.String),
    userId: Schema.NullOr(Schema.String),
    userName: Schema.NullOr(Schema.String),
    self: Schema.Boolean,
    marks: Schema.NullOr(Schema.Number),
    notes: Schema.NullOr(Schema.Number),
    reads: Schema.NullOr(Schema.Number),
    coldBackup: Schema.NullOr(
      Schema.Struct({
        configured: Schema.Boolean,
        connected: Schema.Boolean,
        owner: Schema.NullOr(Schema.String),
        repo: Schema.NullOr(Schema.String),
        branch: Schema.String,
        path: Schema.String,
        dirty: Schema.Boolean,
        lastBackedUpAt: Schema.NullOr(Schema.Number),
        lastCommitSha: Schema.NullOr(Schema.String),
        nextBackupAt: Schema.NullOr(Schema.Number),
        lastError: Schema.NullOr(Schema.String),
      }),
    ),
    error: Schema.NullOr(Schema.String),
  },
  OpenGraphView: { tab: Schema.Literals(["xrefs", "history"]) },
  OpenRoute: { url: Schema.String },
  OpenExternalUrl: { url: Schema.String },
  ToggleCommitDiff: { id: Schema.String },
  ImportLeaf: {},
  OpenPasteImport: {},
  ClosePasteImport: {},
  PasteImportInput: { value: Schema.String },
  SubmitPasteImport: {},
  OpenLibraryImport: {},
  CloseLibraryImport: {},
  OpenNewSpace: {},
  CloseNewSpace: {},
  NewSpaceInput: { value: Schema.String },
  CreateSpace: { name: Schema.optional(Schema.String) },
  SetActiveWriteSpace: { id: Schema.String },
  SetSpacesTab: { tab: SpacesTab },
  ToggleSpacesGroup: { group: Schema.String },
  LibraryCatalogLoaded: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  SetLibraryCategory: { category: Schema.String },
  SetLibraryQuery: { query: Schema.String },
  SetLibraryBook: { packId: Schema.String, book: Schema.String },
  ToggleStarLibraryPack: { packId: Schema.String },
  DownloadLibraryPack: {
    packId: Schema.String,
    relPath: Schema.String,
    filename: Schema.String,
    label: Schema.String,
    mode: Schema.optional(Schema.Literals(["solo", "overlay"])),
  },
  LibraryPackDownloaded: {
    ok: Schema.Boolean,
    packId: Schema.String,
    filename: Schema.String,
    label: Schema.String,
    source: Schema.String,
    mode: Schema.Literals(["solo", "overlay"]),
    error: Schema.NullOr(Schema.String),
  },
  LoadedLeafFile: {
    file: Schema.NullOr(Schema.Struct({ filename: Schema.String, content: Schema.String })),
  },
  SetImportTag: { tag: Schema.String },
  SetImportMode: { mode: ImportMode },
  ToggleImportLine: { line: Schema.Number },
  SetImportSelectedLines: { lines: Schema.Array(Schema.Number) },
  SetImportPickKind: { kind: Schema.String },
  SetImportPickQuery: { query: Schema.String },
  SetImportTargetSpace: { targetId: Schema.String },
  SetImportConfirmArmed: { armed: Schema.Boolean },
  CommitImportSelected: {},
  CommitImportLayer: {},
  CancelImport: {},
  ImportYouVersion: {},
  YouVersionOAuthFailed: { error: Schema.String },
  YouVersionImportCompleted: {
    ok: Schema.Boolean,
    filename: Schema.String,
    jsonText: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    details: Schema.Array(Schema.String),
    warnings: Schema.Array(Schema.String),
  },
  ViewLeafSolo: { id: Schema.String, closePanel: Schema.optional(Schema.Boolean) },
  TogglePrimaryOverlay: {},
  ToggleLayer: { id: Schema.String, closePanel: Schema.optional(Schema.Boolean) },
  RequestRemoveLayer: { id: Schema.String },
  CancelDeleteSpace: {},
  RemoveLayer: { id: Schema.String },
  StartRenameSpace: { id: Schema.String },
  RenameSpaceTitleInput: { value: Schema.String },
  RenameSpaceFileInput: { value: Schema.String },
  CancelRenameSpace: {},
  CommitRenameSpace: {
    id: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    filename: Schema.optional(Schema.String),
  },
  FoldLayerIntoPrimary: { id: Schema.String },
  ExportLayerLeaf: { id: Schema.String },
  OpenMergeLeafPanel: {
    sourceId: Schema.optional(Schema.String),
    targetId: Schema.optional(Schema.String),
  },
  UpdateMergeConfig: {
    sourceId: Schema.optional(Schema.String),
    targetId: Schema.optional(Schema.String),
    tagMode: Schema.optional(LeafMergeTagModeSchema),
    customTag: Schema.optional(Schema.String),
    dedupe: Schema.optional(Schema.Boolean),
    order: Schema.optional(OrderModeSchema),
    removeSource: Schema.optional(Schema.Boolean),
    writeAsNewFile: Schema.optional(Schema.Boolean),
    newFileName: Schema.optional(Schema.String),
    selectedLines: Schema.optional(Schema.NullOr(Schema.Array(Schema.Number))),
  },
  SetMergePickQuery: { query: Schema.String },
  SetMergePickKind: { kind: Schema.String },
  SetMergeConfirmArmed: { armed: Schema.Boolean },
  ExecuteLeafMerge: {},
  CloseMergePanel: {},
  DismissAutoImportNotice: {},
  CopySkillCurl: {},
  CopySkillMd: {},
  // Account sync, automatic GitHub backup OAuth & IndexedDB vault hydration
  OpenSyncPanel: {},
  VaultHydrated: {
    source: Schema.NullOr(Schema.String),
    primaryEnabled: Schema.optional(Schema.Boolean),
    rawCanonicalCursor: Schema.optional(Schema.NullOr(Schema.Number)),
    layers: Schema.Array(OverlayLayer),
    commits: Schema.Array(StudyCommit),
    oauthEnabled: Schema.Boolean,
    obsidianFolder: Schema.NullOr(
      Schema.Struct({
        folderName: Schema.String,
        lastSyncedAt: Schema.NullOr(Schema.Number),
      }),
    ),
    account: Schema.NullOr(
      Schema.Struct({
        userId: Schema.String,
        userName: Schema.String,
        origin: Schema.String,
      }),
    ),
    accountJustSignedIn: Schema.Boolean,
    accountError: Schema.NullOr(Schema.String),
    oauthCode: Schema.NullOr(Schema.String),
    oauthInstallationId: Schema.NullOr(Schema.Number),
    oauthError: Schema.NullOr(Schema.String),
    yvOAuthEnabled: Schema.Boolean,
    yvCallback: Schema.NullOr(
      Schema.Struct({
        code: Schema.String,
        codeVerifier: Schema.String,
        redirectUri: Schema.String,
        grantedPermissions: Schema.Array(Schema.String),
      }),
    ),
    yvError: Schema.NullOr(Schema.String),
  },
  GitHubStartOAuth: { intent: Schema.Literals(["install", "signin"]) },
  GitHubOAuthFailed: { error: Schema.String },
  GitHubOAuthCompleted: {
    ok: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    repos: Schema.Array(GitHubRepoItem),
    error: Schema.NullOr(Schema.String),
  },
  GitHubSelectBackupRepo: { fullName: Schema.String, branch: Schema.String },
  GitHubCancelPicker: {},
  OAuthConfigsLoaded: {
    oauthEnabled: Schema.Boolean,
    yvOAuthEnabled: Schema.Boolean,
  },
  StartBlankStudy: {},
  // Reading prefs & async lazy loaders
  SetTranslation: { translation: Schema.Literals(["BSB", "KJV"]) },
  SetV11n: { v11n: Schema.Literals(["eng", "org"]) },
  SetLayout: { layout: Schema.Literals(["paragraph", "vbv"]) },
  SetMarginNotes: { mode: MarginNotesMode },
  SetFont: { font: ReadingFont },
  SetTheme: { theme: Schema.Literals(["paper", "ink"]) },
  ToggleTheme: {},
  AuthorDraftInput: { value: Schema.String },
  CommitAuthor: {},
  StartRecordShortcut: { id: Schema.String },
  CancelRecordShortcut: {},
  SetShortcutBinding: { id: Schema.String, combo: Schema.String },
  ResetShortcuts: {},
  DataHydrated: {},
  SkillMdLoaded: { content: Schema.String },
  FormattedSource: { source: Schema.String },
  ConvertPreviewReady: {
    mode: Schema.Literals(["inline", "file", "brainstorm"]),
    filename: Schema.NullOr(Schema.String),
    rawSource: Schema.String,
    hint: Schema.String,
    keepProse: Schema.Boolean,
    source: Schema.String,
    preview: Schema.String,
    convertedBlocks: Schema.Number,
    convertedArtifacts: Schema.Number,
    remainingBlocks: Schema.Number,
    changed: Schema.Boolean,
    hasElidedProse: Schema.Boolean,
    paraphraseLinks: Schema.Array(ConvertParaphraseLinkSchema),
    evidenceCandidates: Schema.optional(Schema.Array(ConvertEvidenceCandidateSchema)),
    focusedDraft: Schema.optional(Schema.NullOr(ConvertFocusedDraftSchema)),
    artifacts: Schema.optional(Schema.Array(ConvertArtifactPreviewSchema)),
    excludedArtifactIndices: Schema.optional(Schema.Array(Schema.Number)),
    hintOpen: Schema.optional(Schema.Boolean),
    targetLine: Schema.optional(Schema.NullOr(Schema.Number)),
    draftLines: Schema.optional(Schema.Array(Schema.Number)),
    draftIndex: Schema.optional(Schema.Number),
    stepAfterApply: Schema.optional(Schema.Boolean),
    draftText: Schema.optional(Schema.String),
    anchorRef: Schema.optional(Schema.NullOr(Schema.String)),
    evidenceRefs: Schema.optional(Schema.Array(ConvertEvidenceSelectionSchema)),
    scopedTarget: Schema.optional(Schema.NullOr(PendingConvertScope)),
    effectiveDate: Schema.optional(Schema.NullOr(Schema.String)),
    dateOverride: Schema.optional(Schema.NullOr(Schema.String)),
  },
  StepConvertDraft: { delta: Schema.Number },
  ToggleConvertArtifact: { index: Schema.Number },
  ToggleConvertHint: {},
  SkipConvertDraft: {},
  SetConvertHint: { value: Schema.String },
  SetConvertDate: { value: Schema.String },
  SetConvertDraftText: { value: Schema.String },
  SelectConvertAnchor: { ref: Schema.String },
  PromoteConvertAnchor: { ref: Schema.String },
  ToggleConvertEvidence: {
    ref: Schema.String,
    defaultRel: Schema.optional(Schema.Literals(["see", "contrasts"])),
  },
  CycleConvertEvidenceRel: { ref: Schema.String },
  PinConvertHintRef: {},
  MoveConvertSpreadRef: { index: Schema.Number, delta: Schema.Number },
  StartConvertSpreadDrag: { index: Schema.Number },
  HoverConvertSpreadDrag: { index: Schema.Number },
  ToggleConvertChain: {},
  ToggleConvertPreview: {},
  SetConvertChainTitle: { value: Schema.String },
  ToggleConvertKeepProse: {},
  ApplyPendingConvert: {},
  StagePendingConvert: {},
  CancelPendingConvert: {},
  OrderedSource: { source: Schema.String, mode: OrderModeSchema, openScript: Schema.Boolean },
  ImportReady: { pending: PendingImport },
  Noop: {},
});
export type Msg = typeof Msg.Type;
export type AppCmd = Command.Command<Msg | Component.Noop>;
export type AppUpdate = Component.Update<Model, Msg, never, {}, {}, Msg>;
export type AppStep = Model | Component.Step<Model, Msg, never, never, {}>;
export type AppDispatcher = ($: AppUpdate, msg: Msg) => AppStep;
export type AppHandlerMap<Tags extends Msg["_tag"] = Msg["_tag"]> = {
  readonly [T in Tags]: ($: AppUpdate, msg: Extract<Msg, { readonly _tag: T }>) => AppStep;
};

export const AppDef = Html.component({
  name: "InterleafApp",
  model: Model,
  message: Msg,
});

export const InlineInputRef = Html.ref("DockInlineInput", "textarea");
export const ConvertDraftInputRef = Html.ref("ConvertDraftInput", "textarea");
export const ConvertChainTitleInputRef = Html.ref("ConvertChainTitleInput", "input");
export const PassageRawEditorRef = Html.ref("PassageRawEditor", "textarea");
export const NewSpaceInputRef = Html.ref("NewSpaceInput", "input");
export const RenameSpaceInputRef = Html.ref("RenameSpaceInput", "input");
export const OmniInputRef = Html.ref("OmniBoxInput", "input");
export const OmniRowRef = Html.ref("OmniBoxRow", "div");
export const FilterSearchRef = Html.ref("OmniFilterSearchInput", "input");
export const SaveViewNameRef = Html.ref("OmniSaveViewNameInput", "input");
export const ScriptEditorRef = Html.ref("ScriptSourceEditor", "textarea");
export const FindInputRef = Html.ref("RawFindInput", "input");
export const ReplaceInputRef = Html.ref("RawReplaceInput", "input");
export const MultiBatchInputRef = Html.ref("MultiBatchInput", "input");
export const RawTopRef = Html.ref("RawTopAnchor", "div");
export const ReaderTopRef = Html.ref("ReaderTopAnchor", "div");
export const VerseRef = Html.ref("ReaderVerse", "span");

export const SWATCHES: readonly MarkStyle[] = ["gold", "blue", "green", "pink", "underline"];

export function icon(h: Html.H<Msg>, d: string, size = 16) {
  return h.svg
    .class("ico")
    .attrs({
      viewBox: d === I.routeBible ? "16 11.5 68 68" : "0 0 256 256",
      width: String(size),
      height: String(size),
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .children(h.path.attrs({ d }));
}

export function interleafBrandIcon(h: Html.H<Msg>, size = 20, idSuffix = "brand") {
  const clipId = `il-nib-${idSuffix}`;
  return h.svg
    .class("ico")
    .attrs({
      viewBox: "0 0 100 100",
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
    })
    .children(
      h.rect.attrs({ width: "100", height: "100", rx: "22", fill: "#F8F6E7" }),
      h.g
        .attrs({ transform: "translate(-0.34 0.15) rotate(14 50 50)" })
        .children(
          h.path.attrs({
            d: "M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z",
            fill: "#1B1A18",
          }),
          h.defs.children(
            h.clipPath.attrs({ id: clipId }).children(
              h.path.attrs({
                d: "M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z",
              }),
            ),
          ),
          h.g
            .attrs({ "clip-path": `url(#${clipId})` })
            .children(
              h.polygon.attrs({ points: "15,20 50,20 50,69 15,63.5", fill: "#C33D29" }),
              h.polygon.attrs({ points: "50,20 85,20 85,63.5 50,69", fill: "#942818" }),
              h.polygon.attrs({ points: "15,63.5 50,69 85,63.5 50,92", fill: "#C9A24E" }),
              h.polyline.attrs({
                points: "20,63.5 50,69 80,63.5",
                fill: "none",
                stroke: "#F8F6E7",
                "stroke-width": "3",
              }),
              h.g
                .attrs({ transform: "translate(50 46.5) scale(0.75) translate(-50 -46.5)" })
                .children(
                  h.path.attrs({
                    d: "M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z",
                    fill: "#F8F6E7",
                  }),
                ),
              h.polygon.attrs({ points: "48.40,53.63 51.60,53.63 51.00,90 49.00,90", fill: "#F8F6E7" }),
            ),
        ),
      h.rect.attrs({
        x: "0.75",
        y: "0.75",
        width: "98.5",
        height: "98.5",
        rx: "21.25",
        fill: "none",
        stroke: "rgba(26,26,26,0.12)",
        "stroke-width": "1.5",
      }),
    );
}

export function bookOpenIcon(h: Html.H<Msg>, size = 16) {
  return h.svg
    .class("ico")
    .attrs({
      viewBox: "0 0 256 256",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "18",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs({
        d: "M128,84a28,28,0,0,0-28-28H32a8,8,0,0,0-8,8V184a8,8,0,0,0,8,8H100a28,28,0,0,1,28,28V84a28,28,0,0,1,28-28h68a8,8,0,0,1,8,8V184a8,8,0,0,1-8,8H156a28,28,0,0,0-28,28",
      }),
    );
}

export const I = {
  caret:
    "M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z",
  chevLeft:
    "M165.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L91.31,128Z",
  chevRight:
    "M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z",
  chevFirst:
    "M205.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L131.31,128Zm-80,0a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L51.31,128Z",
  chevLast:
    "M141.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L124.69,128,50.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,141.66,133.66Zm80-11.32-80-80a8,8,0,0,0-11.32,11.32L204.69,128l-74.35,74.34a8,8,0,0,0,11.32,11.32l80-80A8,8,0,0,0,221.66,122.34Z",
  search:
    "M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z",
  zoomIn:
    "M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Zm112,0a8,8,0,0,1-8,8H120v24a8,8,0,0,1-16,0V120H80a8,8,0,0,1,0-16h24V80a8,8,0,0,1,16,0v24h24A8,8,0,0,1,152,112Z",
  zoomOut:
    "M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Zm112,0a8,8,0,0,1-8,8H80a8,8,0,0,1,0-16h64A8,8,0,0,1,152,112Z",
  code:
    "M69.12,94.15,28.5,128l40.62,33.85a8,8,0,1,1-10.24,12.29l-48-40a8,8,0,0,1,0-12.29l48-40a8,8,0,0,1,10.24,12.3Zm176,27.7-48-40a8,8,0,1,0-10.24,12.3L227.5,128l-40.62,33.85a8,8,0,1,0,10.24,12.29l48-40a8,8,0,0,0,0-12.29ZM162.73,32.48a8,8,0,0,0-10.25,4.79l-64,176a8,8,0,0,0,4.79,10.26A8.14,8.14,0,0,0,96,224a8,8,0,0,0,7.52-5.27l64-176A8,8,0,0,0,162.73,32.48Z",
  close:
    "M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z",
  arrow:
    "M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z",
  arrowLeft:
    "M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z",
  arrowUp:
    "M205.66,117.66a8,8,0,0,1-11.32,0L136,59.31V216a8,8,0,0,1-16,0V59.31L61.66,117.66a8,8,0,0,1-11.32-11.32l72-72a8,8,0,0,1,11.32,0l72,72A8,8,0,0,1,205.66,117.66Z",
  arrowDown:
    "M205.66,149.66l-72,72a8,8,0,0,1-11.32,0l-72-72a8,8,0,0,1,11.32-11.32L120,196.69V40a8,8,0,0,1,16,0V196.69l58.34-58.35a8,8,0,0,1,11.32,11.32Z",
  arrowUpRight:
    "M200,64V168a8,8,0,0,1-16,0V83.31L69.66,197.66a8,8,0,0,1-11.32-11.32L172.69,72H88a8,8,0,0,1,0-16H192A8,8,0,0,1,200,64Z",
  paperPlane:
    "M227.32,28.68a16,16,0,0,0-15.66-4.08l-.15,0L19.57,82.84a16,16,0,0,0-2.49,29.8L102,154l41.3,84.87A15.86,15.86,0,0,0,157.74,248q.69,0,1.38-.06a15.88,15.88,0,0,0,14-11.51l58.2-191.94c0-.05,0-.1,0-.15A16,16,0,0,0,227.32,28.68ZM157.83,231.85l-.05.14,0-.07-40.06-82.3,48-48a8,8,0,0,0-11.31-11.31l-48,48L24.08,98.25l-.07,0,.14,0L216,40Z",
  mail:
    "M224,48H32a8,8,0,0,0-8,8V192a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A8,8,0,0,0,224,48ZM203.43,64,128,133.15,52.57,64ZM216,192H40V74.19l82.59,75.71a8,8,0,0,0,10.82,0L216,74.19V192Z",
  userPlus:
    "M256,136a8,8,0,0,1-8,8H232v16a8,8,0,0,1-16,0V144H200a8,8,0,0,1,0-16h16V112a8,8,0,0,1,16,0v16h16A8,8,0,0,1,256,136Zm-57.87,58.85a8,8,0,0,1-12.26,10.3C165.75,181.19,138.09,168,108,168s-57.75,13.19-77.87,37.15a8,8,0,0,1-12.25-10.3c14.94-17.78,33.52-30.41,54.17-37.17a68,68,0,1,1,71.9,0C164.6,164.44,183.18,177.07,198.13,194.85ZM108,152a52,52,0,1,0-52-52A52.06,52.06,0,0,0,108,152Z",
  routeBible:
    "M32.5 32.5 L45 45 L45 35 L55 35 L55 45 L67.5 32.5 L52.828 17.828 A4 4 0 0 0 47.172 17.828 ZM67.5 32.5 L55 45 L65 45 L65 55 L55 55 L67.5 67.5 L82.172 52.828 A4 4 0 0 0 82.172 47.172 ZM67.5 67.5 L55 55 L55 58 L57.111 72.247 A2.5 2.5 0 0 0 61.352 73.648 ZM32.5 67.5 L38.648 73.648 A2.5 2.5 0 0 0 42.889 72.247 L45 58 L45 55 ZM32.5 67.5 L45 55 L35 55 L35 45 L45 45 L32.5 32.5 L17.828 47.172 A4 4 0 0 0 17.828 52.828 Z",
  arrowsLeftRight:
    "M213.66,181.66l-32,32a8,8,0,0,1-11.32-11.32L188.69,184H48a8,8,0,0,1,0-16H188.69l-18.35-18.34a8,8,0,0,1,11.32-11.32l32,32A8,8,0,0,1,213.66,181.66Zm-139.32-64a8,8,0,0,0,11.32-11.32L67.31,88H208a8,8,0,0,0,0-16H67.31L85.66,53.66A8,8,0,0,0,74.34,42.34l-32,32a8,8,0,0,0,0,11.32Z",
  info:
    "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm16-40a8,8,0,0,1-8,8,16,16,0,0,1-16-16V128a8,8,0,0,1,0-16,16,16,0,0,1,16,16v40A8,8,0,0,1,144,176ZM112,84a12,12,0,1,1,12,12A12,12,0,0,1,112,84Z",
  check:
    "M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z",
  gitBranch:
    "M208,64a32,32,0,1,0-40,31v17a24,24,0,0,1-24,24H112a39.8,39.8,0,0,0-24,8V95a32,32,0,1,0-16,0v66a32,32,0,1,0,16,0V160a24,24,0,0,1,24-24h32a40,40,0,0,0,40-40V95A32,32,0,0,0,208,64ZM64,64A16,16,0,1,1,80,80,16,16,0,0,1,64,64ZM96,192a16,16,0,1,1-16-16A16,16,0,0,1,96,192ZM192,80a16,16,0,1,1,16-16A16,16,0,0,1,192,80Z",
  gitMerge:
    "M208,112a32,32,0,0,0-30.65,22.8L147.61,128a56.11,56.11,0,0,1-40.82-35.33A32,32,0,1,0,72,95v66a32,32,0,1,0,16,0V108.6a72.14,72.14,0,0,0,56.37,35l33,7.55A32,32,0,1,0,208,112ZM80,48A16,16,0,1,1,64,64,16,16,0,0,1,80,48Zm0,160a16,16,0,1,1,16-16A16,16,0,0,1,80,208Zm128-48a16,16,0,1,1,16-16A16,16,0,0,1,208,160Z",
  note:
    "M88,96a8,8,0,0,1,8-8h64a8,8,0,0,1,0,16H96A8,8,0,0,1,88,96Zm8,40h64a8,8,0,0,0,0-16H96a8,8,0,0,0,0,16Zm32,16H96a8,8,0,0,0,0,16h32a8,8,0,0,0,0-16ZM224,48V156.69A15.86,15.86,0,0,1,219.31,168L168,219.31A15.86,15.86,0,0,1,156.69,224H48a16,16,0,0,1-16-16V48A16,16,0,0,1,48,32H208A16,16,0,0,1,224,48ZM48,208H152V160a8,8,0,0,1,8-8h48V48H48Zm120-40v28.7L196.69,168Z",
  filter:
    "M227.81,66.76l-.08.09L160,139.17v55.49A16,16,0,0,1,152.87,208l-32,21.34A16,16,0,0,1,96,216V139.17L28.27,66.85l-.08-.09A16,16,0,0,1,40,40H216a16,16,0,0,1,11.84,26.76ZM216,56H40l69.84,74.5A8,8,0,0,1,112,136v80l32-21.33V136a8,8,0,0,1,2.16-5.47Z",
  pencil:
    "M227.31,73.37,182.63,28.68a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H92.69A15.86,15.86,0,0,0,104,219.31L227.31,96a16,16,0,0,0,0-22.63ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.68,147.31,64l24-24L216,84.68Z",
  trash:
    "M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z",
  download:
    "M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0Zm-101.66,5.66a8,8,0,0,0,11.32,0l40-40a8,8,0,0,0-11.32-11.32L136,124.69V32a8,8,0,0,0-16,0v92.69L93.66,98.34a8,8,0,0,0-11.32,11.32Z",
  upload:
    "M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0ZM88.34,85.66,120,54V152a8,8,0,0,0,16,0V54l31.66,31.66a8,8,0,0,0,11.32-11.32l-45-45a8,8,0,0,0-11.32,0l-45,45A8,8,0,0,0,88.34,85.66Z",
  listChecks:
    "M128,64a8,8,0,0,1,8-8h80a8,8,0,0,1,0,16H136A8,8,0,0,1,128,64Zm88,56H136a8,8,0,0,0,0,16h80a8,8,0,0,0,0-16Zm0,64H136a8,8,0,0,0,0,16h80a8,8,0,0,0,0-16ZM93.66,53.66l-32,32a8,8,0,0,1-11.32,0l-16-16a8,8,0,0,1,11.32-11.32L56,68.69,82.34,42.34a8,8,0,0,1,11.32,11.32Zm0,64-32,32a8,8,0,0,1-11.32,0l-16-16a8,8,0,0,1,11.32-11.32L56,132.69l26.34-26.35a8,8,0,0,1,11.32,11.32Zm0,64-32,32a8,8,0,0,1-11.32,0l-16-16a8,8,0,0,1,11.32-11.32L56,196.69l26.34-26.35a8,8,0,0,1,11.32,11.32Z",
  format:
    "M40,64a8,8,0,0,1,8-8H176a8,8,0,0,1,0,16H48A8,8,0,0,1,40,64Zm48,52H208a8,8,0,0,0,0-16H88a8,8,0,0,0,0,16Zm0,44h88a8,8,0,0,0,0-16H88a8,8,0,0,0,0,16ZM144,188H48a8,8,0,0,0,0,16h96a8,8,0,0,0,0-16Z",
  calendar:
    "M208,32H184V24a8,8,0,0,0-16,0v8H88V24a8,8,0,0,0-16,0v8H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32ZM72,48v8a8,8,0,0,0,16,0V48h80v8a8,8,0,0,0,16,0V48h24V80H48V48ZM208,208H48V96H208V208Zm-64-56a16,16,0,1,1-16-16A16,16,0,0,1,144,152Z",
  bookmark:
    "M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,177.57-51.77-32.35a8,8,0,0,0-8.48,0L72,209.57V48H184Z",
  bookmarkFill:
    "M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Z",
  star:
    "M239.18,97.26A16.38,16.38,0,0,0,224.92,86l-59-4.76L143.14,26.15a16.36,16.36,0,0,0-30.27,0L90.11,81.23,31.08,86a16.46,16.46,0,0,0-9.37,28.86l45,38.83L53,211.75a16.38,16.38,0,0,0,24.5,17.82L128,198.49l50.53,31.08A16.4,16.4,0,0,0,203,211.75l-13.76-58.07,45-38.83A16.43,16.43,0,0,0,239.18,97.26Zm-15.34,5.47-48.7,42a8,8,0,0,0-2.56,7.91l14.88,62.8a.37.37,0,0,1-.17.48c-.18.14-.23.11-.38,0l-54.72-33.65a8,8,0,0,0-8.38,0L69.09,215.94c-.15.09-.19.12-.38,0a.37.37,0,0,1-.17-.48l14.88-62.8a8,8,0,0,0-2.56-7.91l-48.7-42c-.12-.1-.23-.19-.13-.5s.18-.27.33-.29l63.92-5.16A8,8,0,0,0,103,91.86l24.62-59.61c.08-.17.11-.25.35-.25s.27.08.35.25L153,91.86a8,8,0,0,0,6.75,4.92l63.92,5.16c.15,0,.24,0,.33.29S224,102.63,223.84,102.73Z",
  starFill:
    "M234.29,114.85l-45,38.83L203,211.75a16.4,16.4,0,0,1-24.5,17.82L128,198.49,77.47,229.57A16.4,16.4,0,0,1,53,211.75l13.76-58.07-45-38.83A16.46,16.46,0,0,1,31.08,86l59-4.76,22.76-55.08a16.36,16.36,0,0,1,30.27,0l22.75,55.08,59,4.76a16.46,16.46,0,0,1,9.37,28.86Z",
  sun:
    "M120,40V16a8,8,0,0,1,16,0V40a8,8,0,0,1-16,0Zm72,88a64,64,0,1,1-64-64A64.07,64.07,0,0,1,192,128Zm-16,0a48,48,0,1,0-48,48A48.05,48.05,0,0,0,176,128ZM58.34,69.66A8,8,0,0,0,69.66,58.34l-16-16A8,8,0,0,0,42.34,53.66Zm0,116.68-16,16a8,8,0,0,0,11.32,11.32l16-16a8,8,0,0,0-11.32-11.32ZM192,72a8,8,0,0,0,5.66-2.34l16-16a8,8,0,0,0-11.32-11.32l-16,16A8,8,0,0,0,192,72Zm5.66,114.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32-11.32ZM48,128a8,8,0,0,0-8-8H16a8,8,0,0,0,0,16H40A8,8,0,0,0,48,128Zm80,80a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V216A8,8,0,0,0,128,208Zm112-88H216a8,8,0,0,0,0,16h24a8,8,0,0,0,0-16Z",
  moon:
    "M233.54,142.23a8,8,0,0,0-8-2,88.08,88.08,0,0,1-109.8-109.8,8,8,0,0,0-10-10,104.84,104.84,0,0,0-52.91,37A104,104,0,0,0,136,224a103.09,103.09,0,0,0,62.52-20.88,104.84,104.84,0,0,0,37-52.91A8,8,0,0,0,233.54,142.23ZM188.9,190.34A88,88,0,0,1,65.66,67.11a89,89,0,0,1,31.4-26A106,106,0,0,0,96,56,104.11,104.11,0,0,0,200,160a106,106,0,0,0,14.92-1.06A89,89,0,0,1,188.9,190.34Z",
  keyboard:
    "M224,48H32A16,16,0,0,0,16,64V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V64A16,16,0,0,0,224,48Zm0,144H32V64H224V192ZM64,128a8,8,0,0,1-8,8H48a8,8,0,0,1,0-16h8A8,8,0,0,1,64,128Zm144,0a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16H200A8,8,0,0,1,208,128Zm-32,32a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h80A8,8,0,0,1,176,160Zm32,0a8,8,0,0,1-8,8h-8a8,8,0,0,1,0-16h8A8,8,0,0,1,208,160ZM64,160a8,8,0,0,1-8,8H48a8,8,0,0,1,0-16h8A8,8,0,0,1,64,160Zm80-64a8,8,0,0,1-8,8H48a8,8,0,0,1,0-16h88A8,8,0,0,1,144,96Zm64,0a8,8,0,0,1-8,8H168a8,8,0,0,1,0-16h32A8,8,0,0,1,208,96Z",
  sliders:
    "M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z",
  book:
    "M224,48H160a40,40,0,0,0-32,16A40,40,0,0,0,96,48H32A16,16,0,0,0,16,64V192a16,16,0,0,0,16,16H96a24,24,0,0,1,24,24,8,8,0,0,0,16,0,24,24,0,0,1,24-24h64a16,16,0,0,0,16-16V64A16,16,0,0,0,224,48ZM96,192H32V64H96a24,24,0,0,1,24,24V200A39.81,39.81,0,0,0,96,192Zm128,0H160a39.81,39.81,0,0,0-24,8V88a24,24,0,0,1,24-24h64Z",
  splitHorizontal:
    "M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56h80V200H40ZM216,200H136V56h80V200Z",
  linkBreak:
    "M192,160h24a8,8,0,0,1,0,16H192a8,8,0,0,1,0-16Zm-24,24a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V192A8,8,0,0,0,168,184ZM64,96H40a8,8,0,0,1,0-16H64a8,8,0,0,1,0,16ZM88,72a8,8,0,0,0,8-8V40a8,8,0,0,0-16,0V64A8,8,0,0,0,88,72Zm51.72,114.34-28.29,28.29a40,40,0,0,1-56.56-56.57l28.28-28.28a8,8,0,1,0-11.31-11.31L43.56,146.75a56,56,0,1,0,79.19,79.2L151,197.66a8,8,0,0,0-11.31-11.32ZM212.44,43.56a56.06,56.06,0,0,0-79.19,0L105,71.84a8,8,0,1,0,11.31,11.31l28.28-28.28a40,40,0,0,1,56.57,56.56l-28.29,28.29a8,8,0,0,0,11.32,11.31l28.28-28.28A56.06,56.06,0,0,0,212.44,43.56Z",
  copy:
    "M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z",
  refresh:
    "M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z",
  history:
    "M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z",
  graph:
    "M200,152a31.84,31.84,0,0,0-19.53,6.68l-23.11-18A31.65,31.65,0,0,0,160,128c0-.74,0-1.48-.08-2.21l13.23-4.41A32,32,0,1,0,168,104c0,.74,0,1.48.08,2.21l-13.23,4.41A32,32,0,0,0,128,96a32.59,32.59,0,0,0-5.27.44L115.89,81A32,32,0,1,0,96,88a32.59,32.59,0,0,0,5.27-.44l6.84,15.4A31.92,31.92,0,0,0,96,128a31.65,31.65,0,0,0,2.64,12.7l-23.11,18A32,32,0,1,0,88,184a31.65,31.65,0,0,0-2.64-12.7l23.11-18a31.86,31.86,0,0,0,39.06,0l23.11,18A32,32,0,1,0,200,152Zm0-64a16,16,0,1,1-16,16A16,16,0,0,1,200,88ZM80,56A16,16,0,1,1,96,72,16,16,0,0,1,80,56ZM56,200a16,16,0,1,1,16-16A16,16,0,0,1,56,200Zm72-56a16,16,0,1,1,16-16A16,16,0,0,1,128,144Zm72,56a16,16,0,1,1,16-16A16,16,0,0,1,200,200Z",
  diff:
    "M208,160.8V112a40,40,0,0,0-40-40H147.31l18.35-18.34a8,8,0,0,0-11.32-11.32l-32,32a8,8,0,0,0,0,11.32l32,32a8,8,0,0,0,11.32-11.32L147.31,88H168a24,24,0,0,1,24,24v48.8a32,32,0,1,0,16,0ZM200,208a16,16,0,1,1,16-16A16,16,0,0,1,200,208Zm-66.34-29.66a8,8,0,0,1,0,11.32l-32,32a8,8,0,0,1-11.32-11.32L108.69,192H88a40,40,0,0,1-40-40V95.2a32,32,0,1,1,16,0V152a24,24,0,0,0,24,24h20.69L90.34,157.66a8,8,0,0,1,11.32-11.32ZM40,64A16,16,0,1,0,56,48,16,16,0,0,0,40,64Z",
  layout:
    "M208,136H48a16,16,0,0,0-16,16v40a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V152A16,16,0,0,0,208,136Zm0,56H48V152H208v40Zm0-144H48A16,16,0,0,0,32,64v40a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V64A16,16,0,0,0,208,48Zm0,56H48V64H208v40Z",
  prose:
    "M32,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H40A8,8,0,0,1,32,64Zm8,48H168a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16Zm176,32H40a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm-48,40H40a8,8,0,0,0,0,16H168a8,8,0,0,0,0-16Z",
  multiCursor:
    "M32,64a8,8,0,0,1,8-8H160a8,8,0,0,1,0,16H40A8,8,0,0,1,32,64Zm8,72H160a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16Zm120,48H40a8,8,0,0,0,0,16H160a8,8,0,0,0,0-16ZM208,40a8,8,0,0,0-8,8V208a8,8,0,0,0,16,0V48A8,8,0,0,0,208,40Z",
  tag:
    "M243.31,136,144,36.69A15.86,15.86,0,0,0,132.69,32H40a8,8,0,0,0-8,8v92.69A15.86,15.86,0,0,0,36.69,144L136,243.31a16,16,0,0,0,22.63,0l84.68-84.68a16,16,0,0,0,0-22.63Zm-96,96L48,132.69V48h84.69L232,147.31ZM96,84A12,12,0,1,1,84,72,12,12,0,0,1,96,84Z",
  plus:
    "M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z",
  play:
    "M232.4,114.49,88.32,26.35a16,16,0,0,0-16.2-.3A15.86,15.86,0,0,0,64,39.87V216.13A15.94,15.94,0,0,0,80,232a16.07,16.07,0,0,0,8.36-2.35L232.4,141.51a15.81,15.81,0,0,0,0-27ZM80,215.94V40l143.83,88Z",
  skipForward:
    "M208,40V216a8,8,0,0,1-16,0V145.43L72.77,221.56A15.95,15.95,0,0,1,48,208.12V47.88A15.95,15.95,0,0,1,72.77,34.44L192,110.57V40a8,8,0,0,1,16,0ZM184.88,128,64,51.28V204.72Z",
  link:
    "M165.66,90.34a8,8,0,0,1,0,11.32l-64,64a8,8,0,0,1-11.32-11.32l64-64A8,8,0,0,1,165.66,90.34ZM215.6,40.4a56,56,0,0,0-79.2,0L106.34,70.45a8,8,0,0,0,11.32,11.32l30.06-30a40,40,0,0,1,56.57,56.56l-30.07,30.06a8,8,0,0,0,11.31,11.32L215.6,119.6a56,56,0,0,0,0-79.2ZM138.34,174.22l-30.06,30.06a40,40,0,1,1-56.56-56.57l30.05-30.05a8,8,0,0,0-11.32-11.32L40.4,136.4a56,56,0,0,0,79.2,79.2l30.06-30.07a8,8,0,0,0-11.32-11.31Z",
  fileText:
    "M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z",
  key:
    "M216.57,39.43A80,80,0,0,0,83.91,120.78L28.69,176A15.86,15.86,0,0,0,24,187.31V216a16,16,0,0,0,16,16H72a8,8,0,0,0,8-8V208H96a8,8,0,0,0,8-8V184h16a8,8,0,0,0,5.66-2.34l9.56-9.57A79.73,79.73,0,0,0,160,176h.1A80,80,0,0,0,216.57,39.43ZM224,98.1c-1.09,34.09-29.75,61.86-63.89,61.9H160a63.7,63.7,0,0,1-23.65-4.51,8,8,0,0,0-8.84,1.68L116.69,168H96a8,8,0,0,0-8,8v16H72a8,8,0,0,0-8,8v16H40V187.31l58.83-58.82a8,8,0,0,0,1.68-8.84A63.72,63.72,0,0,1,96,95.92c0-34.14,27.81-62.8,61.9-63.89A64,64,0,0,1,224,98.1ZM192,76a12,12,0,1,1-12-12A12,12,0,0,1,192,76Z",
  export:
    "M216,112v96a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V112A16,16,0,0,1,56,96H80a8,8,0,0,1,0,16H56v96H200V112H176a8,8,0,0,1,0-16h24A16,16,0,0,1,216,112ZM93.66,69.66,120,43.31V136a8,8,0,0,0,16,0V43.31l26.34,26.35a8,8,0,0,0,11.32-11.32l-40-40a8,8,0,0,0-11.32,0l-40,40A8,8,0,0,0,93.66,69.66Z",
  label:
    "M200,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V40A16,16,0,0,0,200,24Zm0,192H56V40H200ZM80,76a10,10,0,0,1,10-10h76a10,10,0,0,1,0,20H90A10,10,0,0,1,80,76Zm0,40a8,8,0,0,1,8-8h80a8,8,0,0,1,0,16H88A8,8,0,0,1,80,116Zm0,32a8,8,0,0,1,8-8h56a8,8,0,0,1,0,16H88A8,8,0,0,1,80,148Zm0,32a8,8,0,0,1,8-8h72a8,8,0,0,1,0,16H88A8,8,0,0,1,80,180Z",
} as const;

export type IconName = keyof typeof I;

export const MAX_INITIAL_SPAN_CHAPTERS = 5;
export const MAX_STREAM_CHAPTERS = 10;

export function initialStreamFor(chapter: string, endChapter?: string | null): string[] {
  const out: string[] = [chapter];
  if (endChapter && endChapter !== chapter) {
    let cur: string | null = chapter;
    while (cur && cur !== endChapter && out.length < MAX_INITIAL_SPAN_CHAPTERS) {
      cur = nextLoadedChapter(cur);
      if (cur && !out.includes(cur)) out.push(cur);
    }
  }
  const last = out[out.length - 1];
  const next = last ? nextLoadedChapter(last) : null;
  if (next && !out.includes(next)) out.push(next);
  return out;
}

let programmaticScrollUntilMs = 0;
let activeScrollGen = 0;
let activeScrollTarget: { readonly chapter: string; readonly toTop: boolean; readonly untilMs: number } | null = null;

export function markProgrammaticScroll(durationMs = 200): void {
  if (typeof performance !== "undefined") {
    programmaticScrollUntilMs = Math.max(programmaticScrollUntilMs, performance.now() + durationMs);
  }
}

export function clearActiveScrollTarget(): void {
  activeScrollTarget = null;
}

export function getActiveScrollTarget(): { readonly chapter: string; readonly toTop: boolean } | null {
  if (!activeScrollTarget) return null;
  if (typeof performance !== "undefined" && performance.now() > activeScrollTarget.untilMs) {
    activeScrollTarget = null;
    return null;
  }
  return activeScrollTarget;
}

export function isProgrammaticScrollActive(): boolean {
  return typeof performance !== "undefined" && performance.now() < programmaticScrollUntilMs;
}

/**
 * Returns the dedicated scrollable Reader pane when side-by-side split view is active,
 * or `null` in single-pane Reader mode (where the document `window` scrolls).
 */
export function getReaderScrollContainer(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const page = document.querySelector<HTMLElement>(".page.is-split-mode");
  if (!page) return null;
  return page.querySelector<HTMLElement>(".reader-pane");
}

export function captureChapterViewportTop(chapter: string): number | null {
  if (typeof window === "undefined" || typeof document === "undefined" || !isReaderViewActive()) return null;
  const sec = document.querySelector<HTMLElement>(`.chapter-section[data-chapter="${chapter}"]`);
  const anchor = sec?.querySelector<HTMLElement>(".chapter-head-row") ?? sec;
  if (!anchor) return null;
  const container = getReaderScrollContainer();
  if (container) {
    return anchor.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  }
  return anchor.getBoundingClientRect().top + window.scrollY;
}

export const CHAPTER_SLIDE_DURATION_MS = 85;
let activeChapterSlideAnim: Animation | null = null;

function triggerChapterSlide(dir: number): void {
  if (typeof window === "undefined" || typeof document === "undefined" || !isReaderViewActive()) return;
  activeChapterSlideAnim?.cancel();
  activeChapterSlideAnim = null;
  if (dir === 0) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const main = document.querySelector<HTMLElement>(".book-main");
  if (!main || typeof main.animate !== "function") return;
  const fromX = dir > 0 ? 36 : -36;
  const anim = main.animate(
    [
      { transform: `translateX(${fromX}px)`, opacity: 0.35 },
      { transform: "translateX(0px)", opacity: 1 },
    ],
    {
      duration: CHAPTER_SLIDE_DURATION_MS,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "none",
    },
  );
  activeChapterSlideAnim = anim;
  anim.onfinish = () => {
    if (activeChapterSlideAnim === anim) activeChapterSlideAnim = null;
  };
  anim.oncancel = () => {
    if (activeChapterSlideAnim === anim) activeChapterSlideAnim = null;
  };
}

let activeSplitFlipAnims: Animation[] = [];
let activeSplitAnimTimer: ReturnType<typeof setTimeout> | null = null;

export function captureSplitPanePositions(): {
  readonly readerLeft: number;
  readonly rawLeft: number;
  readonly dividerLeft: number;
} | null {
  if (typeof document === "undefined") return null;
  const stage = document.querySelector<HTMLElement>(".split-stage.is-active");
  if (!stage) return null;
  const reader = stage.querySelector<HTMLElement>(".reader-pane");
  const raw = stage.querySelector<HTMLElement>(".raw-main.is-split");
  const divider = stage.querySelector<HTMLElement>(".split-divider");
  if (!reader || !raw || !divider) return null;
  return {
    readerLeft: reader.getBoundingClientRect().left,
    rawLeft: raw.getBoundingClientRect().left,
    dividerLeft: divider.getBoundingClientRect().left,
  };
}

/**
 * Pure GPU-composited FLIP animation when swapping Reader & Raw `.leaf` sides (`Left <-> Right`).
 * Animates only `transform: translate3d(...)` so zero layout reflow runs during the glide.
 */
export const AnimateSplitFlip = Command.make(
  "AnimateSplitFlip",
  {
    args: {
      readerLeft: Schema.Number,
      rawLeft: Schema.Number,
      dividerLeft: Schema.Number,
    },
  },
  ({ readerLeft, rawLeft, dividerLeft }) =>
    Effect.sync(() => {
      if (typeof window === "undefined" || typeof document === "undefined") return Component.noop;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return Component.noop;
      for (const a of activeSplitFlipAnims) a.cancel();
      activeSplitFlipAnims = [];
      window.requestAnimationFrame(() => {
        const stage = document.querySelector<HTMLElement>(".split-stage.is-active");
        if (!stage) return;
        const pairs: ReadonlyArray<readonly [HTMLElement | null, number]> = [
          [stage.querySelector<HTMLElement>(".reader-pane"), readerLeft],
          [stage.querySelector<HTMLElement>(".raw-main.is-split"), rawLeft],
          [stage.querySelector<HTMLElement>(".split-divider"), dividerLeft],
        ];
        const nextAnims: Animation[] = [];
        for (const [el, prevX] of pairs) {
          if (!el || typeof el.animate !== "function") continue;
          const dx = prevX - el.getBoundingClientRect().left;
          if (Math.abs(dx) < 2) continue;
          const anim = el.animate(
            [
              { transform: `translate3d(${dx}px, 0, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: 240,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              fill: "none",
            },
          );
          nextAnims.push(anim);
        }
        activeSplitFlipAnims = nextAnims;
      });
      return Component.noop;
    }),
);

/**
 * Enables a brief smooth flex-basis transition for discrete crease snaps (Reset 50/50, keyboard nudge)
 * without ever lagging pointer drags or OS window resizes.
 */
export const AnimateSplitCrease = Command.make("AnimateSplitCrease", {}, () =>
  Effect.sync(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return Component.noop;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return Component.noop;
    const stage = document.querySelector<HTMLElement>(".split-stage.is-active");
    if (!stage) return Component.noop;
    stage.classList.add("is-animating-split");
    if (activeSplitAnimTimer !== null) clearTimeout(activeSplitAnimTimer);
    activeSplitAnimTimer = setTimeout(() => {
      activeSplitAnimTimer = null;
      stage.classList.remove("is-animating-split");
    }, 230);
    return Component.noop;
  }),
);

/**
 * Deterministic instant scroll positioning for chapter turns and jumps, immune to keyed DOM
 * reorders, 5ms time-sliced VDOM commits, and browser `overflow-anchor` fights.
 * Re-aligns across every mutation/resize slice until layout settles (~140ms quiet) and yields
 * immediately on any user wheel, touch, pointer, or keyboard input.
 * For prev/next chapter turns (`slide: -1 | 1`), plays a crisp <=100ms (85ms) horizontal slide
 * right as the new chapter lands in view.
 */
export const ScrollToChapter = Command.make(
  "ScrollToChapter",
  {
    args: {
      chapter: Schema.String,
      firstChapter: Schema.String,
      toTop: Schema.Boolean,
      slide: Schema.optional(Schema.Number),
    },
  },
  ({ chapter, firstChapter, toTop, slide }) =>
    Effect.sync(() => {
      if (typeof window === "undefined" || typeof document === "undefined" || !isReaderViewActive()) {
        return Component.noop;
      }
      const myGen = ++activeScrollGen;
      const slideDir = slide === -1 || slide === 1 ? slide : 0;
      let didSlide = false;
      if (slideDir === 0) {
        activeChapterSlideAnim?.cancel();
        activeChapterSlideAnim = null;
      }
      if (typeof performance !== "undefined") {
        activeScrollTarget = { chapter, toTop, untilMs: performance.now() + 900 };
      }
      let observer: MutationObserver | null = null;
      let resizeObs: ResizeObserver | null = null;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;
      let cleaned = false;

      const onUserInput = () => cleanup();

      const onUserKey = (ev: KeyboardEvent) => {
        if (
          ev.key === "ArrowUp" ||
          ev.key === "ArrowDown" ||
          ev.key === "PageUp" ||
          ev.key === "PageDown" ||
          ev.key === "Home" ||
          ev.key === "End" ||
          ev.key === " "
        ) {
          cleanup();
        }
      };

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (resizeObs) {
          resizeObs.disconnect();
          resizeObs = null;
        }
        if (settleTimer !== null) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
        if (maxTimer !== null) {
          clearTimeout(maxTimer);
          maxTimer = null;
        }
        window.removeEventListener("wheel", onUserInput);
        window.removeEventListener("touchstart", onUserInput);
        window.removeEventListener("pointerdown", onUserInput);
        window.removeEventListener("keydown", onUserKey);
      };

      const isDomReady = (): boolean => {
        const firstEl = document.querySelector<HTMLElement>(".chapter-section[data-chapter]");
        if (!firstEl || firstEl.dataset.chapter !== firstChapter) return false;
        return Boolean(document.querySelector(`.chapter-section[data-chapter="${chapter}"]`));
      };

      const align = (): boolean => {
        if (cleaned || myGen !== activeScrollGen || !isReaderViewActive()) {
          cleanup();
          return true;
        }
        if (!isDomReady()) return false;
        const container = getReaderScrollContainer();
        if (toTop) {
          markProgrammaticScroll(180);
          if (container) {
            if (container.scrollTop !== 0) container.scrollTo({ top: 0, behavior: "instant" });
          } else if (window.scrollY !== 0) {
            window.scrollTo({ top: 0, behavior: "instant" });
          }
        } else {
          const sec = document.querySelector<HTMLElement>(`.chapter-section[data-chapter="${chapter}"]`);
          if (!sec) return false;
          const anchor = sec.querySelector<HTMLElement>(".chapter-scroll-anchor") ?? sec;
          const marginTop = parseFloat(window.getComputedStyle(anchor).scrollMarginTop) || 44;
          if (container) {
            const targetY = Math.max(
              0,
              Math.round(
                anchor.getBoundingClientRect().top -
                  container.getBoundingClientRect().top +
                  container.scrollTop -
                  marginTop,
              ),
            );
            markProgrammaticScroll(180);
            if (Math.abs(container.scrollTop - targetY) >= 1) {
              container.scrollTo({ top: targetY, behavior: "instant" });
            }
          } else {
            const targetY = Math.max(0, Math.round(anchor.getBoundingClientRect().top + window.scrollY - marginTop));
            markProgrammaticScroll(180);
            if (Math.abs(window.scrollY - targetY) >= 1) {
              window.scrollTo({ top: targetY, behavior: "instant" });
            }
          }
        }
        if (!didSlide && slideDir !== 0) {
          didSlide = true;
          triggerChapterSlide(slideDir);
        }
        return true;
      };

      const bumpSettle = () => {
        if (align()) {
          if (settleTimer !== null) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            align();
            cleanup();
          }, 140);
        }
      };

      // Defer input-cancel listeners by one macrotask so the originating click/keydown never cancels itself.
      setTimeout(() => {
        if (cleaned) return;
        window.addEventListener("wheel", onUserInput, { passive: true, once: true });
        window.addEventListener("touchstart", onUserInput, { passive: true, once: true });
        window.addEventListener("pointerdown", onUserInput, { passive: true, once: true });
        window.addEventListener("keydown", onUserKey, { passive: true });
      }, 0);

      const root = document.querySelector<HTMLElement>(".book-main") ?? document.body;
      if (typeof MutationObserver !== "undefined" && root) {
        observer = new MutationObserver(() => bumpSettle());
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      }
      if (typeof ResizeObserver !== "undefined" && root) {
        resizeObs = new ResizeObserver(() => bumpSettle());
        resizeObs.observe(root);
      }
      window.requestAnimationFrame(() => bumpSettle());
      maxTimer = setTimeout(() => {
        align();
        cleanup();
      }, 600);
      return Component.noop;
    }),
);

/**
 * Zero-jump scroll anchor compensation after prepending a previous chapter or hydrating
 * an already-buffered chapter above the active viewport. Tracks document-relative `docTop`
 * (`rect.top + window.scrollY`), which is 100% invariant to simultaneous user scrolling,
 * and compensates across every time-sliced DOM commit until layout stabilizes.
 */
export const RestoreScrollAnchor = Command.make(
  "RestoreScrollAnchor",
  { args: { chapter: Schema.String, prevTop: Schema.Number } },
  ({ chapter, prevTop }) =>
    Effect.sync(() => {
      if (typeof window === "undefined" || typeof document === "undefined" || !isReaderViewActive()) {
        return Component.noop;
      }
      // When scrolled past y = 0, native CSS scroll anchoring (`overflow-anchor: auto`)
      // keeps the active chapter pinned with zero CLS in Chromium/Firefox. Running manual
      // `window.scrollBy` alongside it would double-scroll; fall back only at y === 0 or
      // on engines without native scroll anchoring (e.g., WebKit).
      const initContainer = getReaderScrollContainer();
      const initScrollY = initContainer ? initContainer.scrollTop : window.scrollY;
      if (
        initScrollY > 0 &&
        typeof CSS !== "undefined" &&
        typeof CSS.supports === "function" &&
        CSS.supports("overflow-anchor", "auto")
      ) {
        return Component.noop;
      }
      const myGen = activeScrollGen;
      let lastDocTop = prevTop;
      let observer: MutationObserver | null = null;
      let resizeObs: ResizeObserver | null = null;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;
      let cleaned = false;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (resizeObs) {
          resizeObs.disconnect();
          resizeObs = null;
        }
        if (settleTimer !== null) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
        if (maxTimer !== null) {
          clearTimeout(maxTimer);
          maxTimer = null;
        }
      };

      const compensate = (): boolean => {
        if (cleaned || myGen !== activeScrollGen || !isReaderViewActive()) {
          cleanup();
          return false;
        }
        const sec = document.querySelector<HTMLElement>(`.chapter-section[data-chapter="${chapter}"]`);
        const anchor = sec?.querySelector<HTMLElement>(".chapter-head-row") ?? sec;
        if (!anchor) return false;
        const container = getReaderScrollContainer();
        const nextDocTop = container
          ? anchor.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
          : anchor.getBoundingClientRect().top + window.scrollY;
        const delta = nextDocTop - lastDocTop;
        if (Math.abs(delta) > 0.5) {
          lastDocTop = nextDocTop;
          markProgrammaticScroll(120);
          if (container) {
            container.scrollBy({ top: delta, left: 0, behavior: "instant" });
          } else {
            window.scrollBy({ top: delta, left: 0, behavior: "instant" });
          }
          return true;
        }
        return false;
      };

      const onChange = () => {
        if (compensate()) {
          if (settleTimer !== null) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            compensate();
            cleanup();
          }, 160);
        }
      };

      onChange();

      const root = document.querySelector<HTMLElement>(".book-main") ?? document.body;
      if (typeof MutationObserver !== "undefined" && root) {
        observer = new MutationObserver(() => onChange());
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      }
      if (typeof ResizeObserver !== "undefined" && root) {
        resizeObs = new ResizeObserver(() => onChange());
        resizeObs.observe(root);
      }
      maxTimer = setTimeout(() => {
        compensate();
        cleanup();
      }, 650);
      return Component.noop;
    }),
);

export function scrollToChapterCmd(
  chapter: string,
  stream: readonly string[],
  slide?: -1 | 1,
): AppCmd {
  return ScrollToChapter.make({
    chapter,
    firstChapter: stream[0] ?? chapter,
    toTop: stream[0] === chapter,
    ...(slide ? { slide } : {}),
  });
}

export function activeSelection(model: Model): { readonly canonical: string; readonly verses: readonly string[]; readonly isChapterOrBook: boolean } | null {
  if (!model.selAnchor) return null;
  const p = parseRef(model.selAnchor);
  if (p && p.verseStart === null) {
    return { canonical: p.canonical, verses: [], isChapterOrBook: true };
  }
  const range = buildVerseRange(model.selAnchor, model.selFocus ?? model.selAnchor);
  return { canonical: range.canonical, verses: range.verses, isChapterOrBook: false };
}

// ---------------------------------------------------------------------------
// Unified ⌘K Omnibox Resolver (grab-bcv jumper + chapters + queries + actions)
// ---------------------------------------------------------------------------

export const PRIMARY_FILE_NAME = "primary.leaf";

export function isPrimaryFile(sourceFile?: string | null): boolean {
  return !sourceFile || sourceFile === PRIMARY_FILE_NAME || sourceFile === "study.leaf";
}

export function isEditableSourceFile(
  layers: readonly OverlayLayer[],
  sourceFile?: string | null,
): boolean {
  if (isPrimaryFile(sourceFile)) return true;
  const target = sourceFile?.trim().toLowerCase();
  if (!target) return true;
  return layers.some((l) => Boolean(l.editable) && l.name.trim().toLowerCase() === target);
}

export interface DerivedWorkspace {
  readonly primaryDoc: ParsedDocument;
  readonly doc: ParsedDocument;
  readonly computedMarks: readonly MarkArtifact[];
  readonly allMarks: readonly MarkArtifact[];
  readonly allXrefs: readonly XrefArtifact[];
  readonly allInlineBacklinks: readonly XrefArtifact[];
  readonly allNotes: readonly NoteArtifact[];
  readonly allTags: readonly { readonly tag: string; readonly count: number }[];
  readonly allPlans: readonly string[];
  readonly marksByVerse: ReadonlyMap<string, MarkArtifact[]>;
  readonly xrefsByVerse: ReadonlyMap<string, XrefArtifact[]>;
  readonly incomingXrefsByVerse: ReadonlyMap<string, XrefArtifact[]>;
  readonly notesByVerse: ReadonlyMap<string, NoteArtifact[]>;
  readonly chainsByVerse: ReadonlyMap<string, ChainDef[]>;
  readonly readsByVerse: ReadonlyMap<string, ReadArtifact[]>;
  readonly chapterNotesByChapter: ReadonlyMap<string, NoteArtifact[]>;
  readonly bookNotesByBook: ReadonlyMap<string, NoteArtifact[]>;
  readonly errorCount: number;
  readonly queryCompleteCtx: QueryCompleteContext;
}

const LARGE_LAYER_SCOPE_THRESHOLD = 400_000;
const MAX_COMMIT_LAYER_CHARS = 120_000;

export interface SendTargetSpace {
  readonly id: string;
  readonly name: string;
}

export function spaceDisplayName(filename: string): string {
  const stem = filename.trim().replace(/\.leaf$/i, "");
  const words = stem
    .split(/[-_\s]+/)
    .filter((w) => w.length > 0)
    .map((w) => (w.length <= 4 && w === w.toUpperCase() && /[A-Z]/.test(w) ? w : w[0].toUpperCase() + w.slice(1)));
  return words.length > 0 ? words.join(" ") : filename;
}

/** Builds a `/graph` URL carrying the currently open space & chapter from Reader into Graph View. */
export function graphUrlForModel(
  model: Pick<Model, "layers" | "primaryEnabled" | "currentChapter">,
  tab: "xrefs" | "history" = "xrefs",
): string {
  const params = new URLSearchParams();
  if (tab === "history") params.set("tab", "history");
  const activeLayer = !model.primaryEnabled ? model.layers.find((l) => l.enabled) : null;
  if (activeLayer) params.set("layer", activeLayer.name);
  if (model.currentChapter) params.set("chapter", model.currentChapter);
  const qs = params.toString();
  return qs ? `/graph?${qs}` : "/graph";
}

export function sendTargetSpaces(
  layers: readonly OverlayLayer[],
  excludeSourceFile?: string | null,
): readonly SendTargetSpace[] {
  const originNorm = excludeSourceFile?.trim().toLowerCase() ?? "";
  const isOriginPrimary = !originNorm || originNorm === PRIMARY_FILE_NAME || originNorm === "study.leaf";
  if (isOriginPrimary) return [];
  const targets: SendTargetSpace[] = [{ id: "__primary__", name: "study.leaf" }];
  for (const l of layers) {
    if (l.source.length <= LARGE_LAYER_SCOPE_THRESHOLD && l.name.toLowerCase() !== originNorm) {
      targets.push({ id: l.id, name: l.name });
    }
  }
  return targets;
}

let cachedScopedLayerMap = new Map<string, string>();
let cachedScopedLayerOwner: string | null = null;

function getScopedLayerSource(
  layerSource: string,
  scopeKey: string,
  scopeChapters: readonly string[],
): string {
  const key = `${layerSource.length}:${scopeKey}:${layerSource.slice(0, 64)}`;
  if (cachedScopedLayerOwner === layerSource) {
    const hit = cachedScopedLayerMap.get(key);
    if (hit !== undefined) return hit;
  } else {
    cachedScopedLayerMap = new Map();
    cachedScopedLayerOwner = layerSource;
  }
  const sliced = extractChaptersForWorkspace(layerSource, scopeChapters);
  if (cachedScopedLayerMap.size >= 16) {
    const oldest = cachedScopedLayerMap.keys().next().value;
    if (oldest !== undefined) cachedScopedLayerMap.delete(oldest);
  }
  cachedScopedLayerMap.set(key, sliced);
  return sliced;
}

let cachedWsKey: {
  source: string;
  layers: readonly OverlayLayer[];
  translation: Translation;
  primaryEnabled: boolean;
  scopeKey: string;
  provRev: number;
} | null = null;
let cachedWsVal: DerivedWorkspace | null = null;

/**
 * Zero-copy Rust scan returning the first valid chapter (`BOOK.CHAPTER`) referenced in `source`
 * when the user's `currentBook` has no entries in `source`; returns `null` when `currentBook`
 * already has content. Runs in <1 ms even on 40+ MB full commentaries.
 */
export function findFirstChapterInSource(source: string, currentBook: string): string | null {
  const chap = firstChapterInSource(source, currentBook);
  return chap && LOADED_CHAPTER_SET.has(chap) ? chap : null;
}

export function getDerivedWorkspace(
  source: string,
  layers: readonly OverlayLayer[],
  translation: Translation,
  primaryEnabled = true,
  scopeChapters?: readonly string[],
): DerivedWorkspace {
  const provRev = getProviderRevision();
  const activeLayers = layers.filter((l) => l.enabled);
  const hasLargeActiveLayer = activeLayers.some((l) => l.source.length > LARGE_LAYER_SCOPE_THRESHOLD);
  const effectiveScopeKey =
    hasLargeActiveLayer && scopeChapters && scopeChapters.length > 0
      ? scopeChapters.join(",")
      : "";
  if (
    cachedWsVal &&
    cachedWsKey &&
    cachedWsKey.source === source &&
    cachedWsKey.layers === layers &&
    cachedWsKey.translation === translation &&
    cachedWsKey.primaryEnabled === primaryEnabled &&
    cachedWsKey.scopeKey === effectiveScopeKey &&
    cachedWsKey.provRev === provRev
  ) {
    return cachedWsVal;
  }

  const primaryDoc = parseDocument(source);
  const effectivePrimary = primaryEnabled || activeLayers.length === 0;
  let baseDoc: ParsedDocument;
  if (effectivePrimary && activeLayers.length === 0) {
    baseDoc = primaryDoc;
  } else {
    const files: Array<{ readonly name: string; readonly source: string }> = [];
    if (effectivePrimary) {
      files.push({ name: PRIMARY_FILE_NAME, source });
    }
    for (const l of activeLayers) {
      if (l.source.length > LARGE_LAYER_SCOPE_THRESHOLD && scopeChapters && scopeChapters.length > 0) {
        const sliced = getScopedLayerSource(l.source, effectiveScopeKey, scopeChapters);
        if (sliced.trim().length > 0) {
          files.push({ name: l.name, source: sliced });
        }
      } else {
        files.push({ name: l.name, source: l.source });
      }
    }
    baseDoc = files.length > 0 ? mergeDocuments(files) : {
      header: { title: null, v11n: "eng", by: null, date: null },
      artifacts: [],
      chains: [],
      rules: [],
      drafts: [],
      diagnostics: [],
    };
  }
  const doc = applyTagRules(baseDoc, translation, demoStudyProvider);
  const computedMarks = evaluateRules(doc, translation, demoStudyProvider);
  const allMarks: readonly MarkArtifact[] = [
    ...doc.artifacts.filter((a): a is MarkArtifact => a.kind === "mark"),
    ...computedMarks,
  ];
  const allXrefs = doc.artifacts.filter((a): a is XrefArtifact => a.kind === "xref");
  const allNotes = doc.artifacts.filter((a): a is NoteArtifact => a.kind === "note");
  const allTags = extractAllTags(doc, computedMarks);

  const plansSet = new Set<string>();
  const actorsSet = new Set<string>();
  const datesSet = new Set<string>();
  if (doc.header.by) actorsSet.add(doc.header.by);
  for (const a of doc.artifacts) {
    actorsSet.add(a.blame.by);
    if (a.blame.verifiedBy) actorsSet.add(a.blame.verifiedBy);
    if (a.kind === "read") {
      datesSet.add(a.date);
      if (a.plan) plansSet.add(a.plan);
    }
  }
  const allPlans = Array.from(plansSet);

  const marksByVerse = new Map<string, MarkArtifact[]>();
  for (const m of allMarks) {
    for (const vr of expandRefToVerses(m.ref)) {
      const list = marksByVerse.get(vr) ?? [];
      list.push(m);
      marksByVerse.set(vr, list);
    }
  }

  const xrefsByVerse = new Map<string, XrefArtifact[]>();
  const incomingXrefsByVerse = new Map<string, XrefArtifact[]>();
  const explicitXrefPairs = new Set<string>();
  for (const x of allXrefs) {
    explicitXrefPairs.add(`${x.from}->${x.to}`);
    if (x.bidirectional) explicitXrefPairs.add(`${x.to}->${x.from}`);
    for (const vr of expandRefToVerses(x.from)) {
      const list = xrefsByVerse.get(vr) ?? [];
      if (!list.some((item) => item.id === x.id)) list.push(x);
      xrefsByVerse.set(vr, list);
    }
    if (x.bidirectional) {
      for (const vr of expandRefToVerses(x.to)) {
        const list = xrefsByVerse.get(vr) ?? [];
        if (!list.some((item) => item.id === x.id)) list.push(x);
        xrefsByVerse.set(vr, list);
      }
    } else {
      for (const vr of expandRefToVerses(x.to)) {
        const list = incomingXrefsByVerse.get(vr) ?? [];
        if (!list.some((item) => item.id === x.id)) list.push(x);
        incomingXrefsByVerse.set(vr, list);
      }
    }
  }

  // Derive incoming backlinks from note `[[REF]]` links (single-source in `.leaf`, deduped against explicit xrefs)
  const allInlineBacklinks: XrefArtifact[] = [];
  const seenInlineBacklinkPairs = new Set<string>();
  for (const n of allNotes) {
    if (n.inlineRefs.length === 0) continue;
    const anchorParsed = parseRef(n.ref);
    const anchorIsVerse = anchorParsed !== null && anchorParsed.verseStart !== null;
    for (const target of n.inlineRefs) {
      if (!target || target === n.ref) continue;
      const targetParsed = parseRef(target);
      const targetIsVerse = targetParsed !== null && targetParsed.verseStart !== null;
      if (anchorIsVerse && targetIsVerse && refInScope(target, n.ref)) continue;
      const pairKey = `${n.ref}->${target}`;
      if (explicitXrefPairs.has(pairKey) || seenInlineBacklinkPairs.has(pairKey)) continue;
      seenInlineBacklinkPairs.add(pairKey);
      const derived: XrefArtifact = {
        id: `inline:${n.id}:${target}`,
        kind: "xref",
        line: n.line,
        endLine: n.endLine,
        from: n.ref,
        to: target,
        bidirectional: false,
        rel: "see",
        blame: n.blame,
        sourceFile: n.sourceFile,
      };
      allInlineBacklinks.push(derived);
      if (targetIsVerse) {
        for (const vr of expandRefToVerses(target)) {
          const list = incomingXrefsByVerse.get(vr) ?? [];
          if (!list.some((item) => item.id === derived.id)) list.push(derived);
          incomingXrefsByVerse.set(vr, list);
        }
      }
    }
  }

  const notesByVerse = new Map<string, NoteArtifact[]>();
  const chapterNotesByChapter = new Map<string, NoteArtifact[]>();
  const bookNotesByBook = new Map<string, NoteArtifact[]>();
  for (const n of allNotes) {
    const p = parseRef(n.ref);
    if (p && p.chapter === null) {
      const list = bookNotesByBook.get(p.book) ?? [];
      list.push(n);
      bookNotesByBook.set(p.book, list);
      continue;
    }
    if (p && p.verseStart === null && (p.endChapter ?? p.chapter) === p.chapter) {
      const chapKey = `${p.book}.${p.chapter}`;
      const list = chapterNotesByChapter.get(chapKey) ?? [];
      list.push(n);
      chapterNotesByChapter.set(chapKey, list);
      continue;
    }
    for (const vr of expandRefToVerses(n.ref)) {
      const list = notesByVerse.get(vr) ?? [];
      if (!list.some((item) => item.id === n.id)) list.push(n);
      notesByVerse.set(vr, list);
    }
  }

  const chainsByVerse = new Map<string, ChainDef[]>();
  for (const ch of doc.chains) {
    for (const ref of ch.refs) {
      for (const vr of expandRefToVerses(ref)) {
        const list = chainsByVerse.get(vr) ?? [];
        if (!list.some((item) => item.name === ch.name && item.line === ch.line)) list.push(ch);
        chainsByVerse.set(vr, list);
      }
    }
  }

  const readsByVerse = new Map<string, ReadArtifact[]>();
  for (const a of doc.artifacts) {
    if (a.kind !== "read") continue;
    const p = parseRef(a.ref);
    if (!p || p.verseStart === null) continue;
    for (const vr of expandRefToVerses(a.ref)) {
      const list = readsByVerse.get(vr) ?? [];
      if (!list.some((item) => item.id === a.id)) list.push(a);
      readsByVerse.set(vr, list);
    }
  }

  const entitiesSet = new Set<string>();
  for (const v of demoStudyProvider.verses) {
    for (const e of v.entities) {
      if (entitiesSet.size < 24) entitiesSet.add(e);
    }
    if (entitiesSet.size >= 24) break;
  }

  const queryCompleteCtx: QueryCompleteContext = {
    actors: Array.from(actorsSet),
    tags: allTags.map((t) => t.tag),
    plans: allPlans,
    dates: Array.from(datesSet).sort().reverse(),
    entities: Array.from(entitiesSet),
  };

  const errorCount = primaryDoc.diagnostics.filter((d) => d.severity === "error").length;

  cachedWsKey = { source, layers, translation, primaryEnabled, scopeKey: effectiveScopeKey, provRev };
  cachedWsVal = {
    primaryDoc,
    doc,
    computedMarks,
    allMarks,
    allXrefs,
    allInlineBacklinks,
    allNotes,
    allTags,
    allPlans,
    marksByVerse,
    xrefsByVerse,
    incomingXrefsByVerse,
    notesByVerse,
    chainsByVerse,
    readsByVerse,
    chapterNotesByChapter,
    bookNotesByBook,
    errorCount,
    queryCompleteCtx,
  };
  return cachedWsVal;
}

let cachedScriptTokSource = "";
let cachedScriptTokNoteKey = "";
let cachedScriptTokens: ReadonlyArray<readonly HighlightToken[]> = [];

export const RAW_WINDOW_LINE_SIZE = 400;
export const RAW_WINDOW_CHAR_THRESHOLD = 150_000;

export function getCachedScriptTokens(
  text: string,
  _tools: StudyTools | null,
  initialNoteState?: { readonly inNote: boolean; readonly noteIndent: number },
): ReadonlyArray<readonly HighlightToken[]> {
  const noteKey = initialNoteState?.inNote ? `1:${initialNoteState.noteIndent}` : "0";
  if (text === cachedScriptTokSource && noteKey === cachedScriptTokNoteKey) {
    return cachedScriptTokens;
  }
  cachedScriptTokSource = text;
  cachedScriptTokNoteKey = noteKey;
  cachedScriptTokens = tokenizeScript(text, initialNoteState, true);
  return cachedScriptTokens;
}

let warmSearchScheduled = false;
let warmedSearchKey = "";

function scheduleIdleTask(fn: () => void): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn, { timeout: 1000 });
  } else {
    window.setTimeout(fn, 24);
  }
}

export function scheduleWarmSearchIndexes(translation: Translation): void {
  if (warmSearchScheduled || typeof window === "undefined") return;
  const tools = getStudyTools();
  if (!tools || demoStudyProvider.verses.length === 0) return;
  const key = `${demoStudyProvider.verses.length}:${demoStudyProvider.strongsLexicon.length}:${translation}:${isSearchWorkerActive() ? 1 : 0}`;
  if (key === warmedSearchKey) return;
  warmSearchScheduled = true;
  scheduleIdleTask(() => {
    const t = getStudyTools();
    if (!t) {
      warmSearchScheduled = false;
      return;
    }
    t.warmStrongsLexiconIndex(demoStudyProvider);
    scheduleIdleTask(() => {
      warmSearchScheduled = false;
      const t2 = getStudyTools();
      if (!t2) return;
      t2.warmPlainTextIndex(demoStudyProvider, translation);
      if (!isSearchWorkerActive()) {
        scheduleIdleTask(() => {
          const t3 = getStudyTools();
          if (t3) t3.warmSearchIndexes(demoStudyProvider, translation);
        });
      }
      warmedSearchKey = `${demoStudyProvider.verses.length}:${demoStudyProvider.strongsLexicon.length}:${translation}:${isSearchWorkerActive() ? 1 : 0}`;
    });
  });
}

export function resolveLoadedChapterForRef(
  ref: string,
): { chap: string; endChap: string; vStart: string | null; vEnd: string | null } | null {
  const p = parseRef(ref.replace(/^@/, ""));
  if (!p) return null;
  if (p.chapter === null) {
    const firstChap = LOADED_CHAPTER_SET.has(`${p.book}.1`) ? `${p.book}.1` : null;
    return firstChap ? { chap: firstChap, endChap: firstChap, vStart: null, vEnd: null } : null;
  }
  const chap = `${p.book}.${p.chapter}`;
  if (!LOADED_CHAPTER_SET.has(chap)) return null;
  const rawEndChap = p.endChapter !== null ? `${p.book}.${p.endChapter}` : chap;
  const endChap = LOADED_CHAPTER_SET.has(rawEndChap) ? rawEndChap : chap;
  const vStart = p.verseStart !== null ? `${chap}.${p.verseStart}` : null;
  const vEnd =
    p.verseEnd !== null
      ? LOADED_CHAPTER_SET.has(rawEndChap)
        ? `${rawEndChap}.${p.verseEnd}`
        : vStart
      : vStart;
  return { chap, endChap, vStart, vEnd };
}

export function refLinkTitle(canon: string): string {
  const target = resolveLoadedChapterForRef(canon);
  return target
    ? `Open ${humanRefLabel(canon)} in reader`
    : `${humanRefLabel(canon)} — invalid chapter reference`;
}

export interface RefLinkOptions {
  readonly altClickOffset?: number;
  readonly hoverPreview?: boolean;
}

export function renderRefLink(
  h: Html.H<Msg>,
  key: string,
  canon: string,
  label: string,
  cls: string,
  opts?: number | RefLinkOptions,
) {
  const loaded = resolveLoadedChapterForRef(canon) !== null;
  const altClickOffset = typeof opts === "number" ? opts : opts?.altClickOffset;
  const hoverPreview = typeof opts === "object" && Boolean(opts?.hoverPreview);
  const titleText = refLinkTitle(canon);
  const el = h.a
    .key(key)
    .class(cls, !loaded && "is-unloaded")
    .attr("href", readerHrefForRef(canon))
    .attr("title", hoverPreview ? undefined : titleText)
    .attr("aria-label", titleText)
    .attr("draggable", "false")
    .on(
      "click",
      ({ meta, ctrl, shift, alt, button }) => {
        if (alt && !meta && !ctrl && !shift && button === 0 && altClickOffset !== undefined) {
          const ta =
            typeof document !== "undefined"
              ? document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer")
              : null;
          return Msg.ToggleMultiCursorAt({
            offset: altClickOffset,
            prevAnchor: ta?.selectionStart ?? altClickOffset,
            prevHead: ta?.selectionEnd ?? altClickOffset,
          });
        }
        return meta || ctrl || shift || alt || button !== 0 ? undefined : Msg.JumpToRef({ ref: canon });
      },
      { preventDefault: true },
    );
  const withHover = hoverPreview
    ? el
        .on("pointerenter", ({ x, y, pointerType }) =>
          pointerType === "touch" ? undefined : Msg.SetRawRefHover({ hover: { ref: canon, x, y } }),
        )
        .on("pointerleave", ({ pointerType }) =>
          pointerType === "touch" ? undefined : Msg.SetRawRefHover({ hover: null }),
        )
    : el;
  return withHover.children(label);
}

export type UrlSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "url"; readonly url: string };

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/g;

function trimUrlTrailingPunct(raw: string): { readonly url: string; readonly trail: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === "." || ch === "," || ch === ";" || ch === ":" || ch === "!" || ch === "?" || ch === "'" || ch === '"') {
      end--;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const open = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < end; i++) {
        if (raw[i] === open) opens++;
        else if (raw[i] === ch) closes++;
      }
      if (closes > opens) {
        end--;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trail: raw.slice(end) };
}

/**
 * Splits prose into plain text and safe `http://` / `https://` URL segments,
 * stripping trailing sentence punctuation while preserving balanced parentheses.
 */
export function splitTextWithUrls(text: string): readonly UrlSegment[] {
  if (!text.includes("http://") && !text.includes("https://")) {
    return [{ kind: "text", text }];
  }
  const out: UrlSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(HTTP_URL_RE)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const { url, trail } = trimUrlTrailingPunct(raw);
    if (url.length <= 8) continue; // ignore bare `https://`
    if (start > last) out.push({ kind: "text", text: text.slice(last, start) });
    out.push({ kind: "url", url });
    last = start + url.length;
    if (trail.length > 0 && last < start + raw.length) {
      // trailing punctuation stays in the following text segment
    }
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out.length > 0 ? out : [{ kind: "text", text }];
}

function renderTextWithUrls(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const segs = splitTextWithUrls(text);
  if (segs.length === 1 && segs[0].kind === "text") return [h.text(text)];
  return segs.map((seg, i) =>
    seg.kind === "text"
      ? h.text(seg.text)
      : h.a
          .key(`${keyPrefix}:u:${i}`)
          .class("note-url-link")
          .attr("href", seg.url)
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .on("click", Msg.Noop())
          .children(seg.url),
  );
}

export function renderTextWithAtRefs(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  cls = "at-ref-link",
  hoverPreview = false,
  linkifyUrls = false,
): Array<View.Content<Msg>> {
  const segs = splitTextWithAtRefs(text);
  if (segs.length === 1 && segs[0].kind === "text") {
    return linkifyUrls ? renderTextWithUrls(h, text, keyPrefix) : [h.text(text)];
  }
  return segs.flatMap<View.Content<Msg>>((seg, i) =>
    seg.kind === "text"
      ? linkifyUrls
        ? renderTextWithUrls(h, seg.text, `${keyPrefix}:t:${i}`)
        : [h.text(seg.text)]
      : [
          renderRefLink(
            h,
            `${keyPrefix}:${i}:${seg.canonical}`,
            seg.canonical,
            seg.text,
            cls,
            hoverPreview ? { hoverPreview: true } : undefined,
          ),
        ],
  );
}

function renderNoteRefsAndUrls(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const parts: Array<View.Content<Msg>> = [];
  let last = 0;
  for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const start = m.index ?? 0;
    if (start > last) {
      parts.push(...renderTextWithAtRefs(h, text.slice(last, start), `${keyPrefix}:${last}`, "ref-inline", false, true));
    }
    const parsed = parseRef(m[1]);
    const canon = parsed?.canonical ?? m[1];
    parts.push(renderRefLink(h, `${keyPrefix}:${start}:${canon}`, canon, humanRefLabel(canon), "ref-inline"));
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderTextWithAtRefs(h, text.slice(last), `${keyPrefix}:${last}`, "ref-inline", false, true));
  }
  return parts;
}

export function renderNoteInlineSegments(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const emph = splitNoteEmphasis(text);
  if (emph.length === 1 && emph[0].kind === "plain") {
    return renderNoteRefsAndUrls(h, text, keyPrefix);
  }
  const out: Array<View.Content<Msg>> = [];
  for (let i = 0; i < emph.length; i++) {
    const seg = emph[i];
    if (seg.kind === "marker") continue;
    const inner = renderNoteRefsAndUrls(h, seg.text, `${keyPrefix}:e:${i}`);
    if (seg.kind === "bold") {
      out.push(h.strong.key(`${keyPrefix}:b:${i}`).children(...inner));
    } else if (seg.kind === "italic") {
      out.push(h.em.key(`${keyPrefix}:i:${i}`).children(...inner));
    } else if (seg.kind === "bold-italic") {
      out.push(h.strong.key(`${keyPrefix}:bi:${i}`).children(h.em.children(...inner)));
    } else {
      out.push(...inner);
    }
  }
  return out;
}

function intelliSenseKindBadge(h: Html.H<Msg>, item: CompletionItem) {
  if (item.kind === "style" && item.styleName) {
    return h.span
      .class("is-kind-swatch", `is-style-${item.styleName}`)
      .attr("aria-hidden", "true");
  }
  const isConvert = item.label.startsWith(":::");
  const isAi = isConvert || (item.kind === "actor" && item.label.startsWith("ai:"));
  const badgeText =
    isConvert
      ? ":::"
      : item.label.startsWith("/")
      ? "/"
      : item.kind === "sigil"
        ? item.label.startsWith("@")
          ? "@"
          : item.label.startsWith("#")
            ? "#"
            : item.label.startsWith("[")
              ? "[["
              : "§"
        : item.kind === "ref"
          ? "§"
          : item.kind === "strongs"
            ? "Ω"
            : item.kind === "meta"
              ? "[]"
              : item.kind === "field"
                ? "f"
                : item.kind === "actor"
                  ? isAi
                    ? "ai"
                    : "by"
                  : item.kind === "operator"
                    ? "op"
                    : item.kind === "quote"
                      ? "“"
                      : item.kind === "value"
                        ? item.label === "today" || /^\d{4}-\d{2}-\d{2}$/.test(item.label)
                          ? "dt"
                          : "="
                        : "kw";
  return h.span
    .class("is-kind-badge", `is-kind-${item.kind}`, isAi && "is-ai")
    .attr("aria-hidden", "true")
    .children(badgeText);
}

export const INTELLISENSE_MAX_ITEMS = 8;

export function renderIntelliSensePopover(
  h: Html.H<Msg>,
  result: CompletionResult,
  activeIdx: number,
  onPick: (i: number) => Msg,
  opts: {
    readonly extraClass?: string | false;
    readonly style?: string;
    readonly maxItems?: number;
  } = {},
) {
  const items = result.items.slice(0, opts.maxItems ?? INTELLISENSE_MAX_ITEMS);
  if (items.length === 0) return null;
  const clampedActive = Math.max(0, Math.min(activeIdx, items.length - 1));
  const ctxLabel = result.label || "Syntax";
  const isSearch = Boolean(result.searchQuery);
  const box = h.div
    .class("intellisense-pop", isSearch && "is-search", opts.extraClass || false)
    .attr("role", "listbox")
    .attr("aria-label", `Syntax suggestions: ${ctxLabel}`);
  const styledBox = opts.style ? box.attr("style", opts.style) : box;
  return styledBox.children(
    h.div.class("intellisense-list").children(
      ...items.map((item, i) => {
        const isVerseRow = isSearch && item.kind === "ref";
        const humanRef = isVerseRow ? humanRefLabel(item.label) : "";
        const versePreview = isVerseRow && item.detail && item.detail !== humanRef ? item.detail : "";
        return h.button
          .key(`is:${i}:${item.label}:${item.replaceStart}`)
          .class("is-opt", isVerseRow && "is-search-opt", i === clampedActive && "is-active")
          .attr("type", "button")
          .attr("role", "option")
          .attr("aria-selected", i === clampedActive ? "true" : "false")
          .on("mousedown", onPick(i), { preventDefault: true })
          .children(
            ...(isVerseRow
              ? [
                  h.span.class("is-opt-head").children(
                    intelliSenseKindBadge(h, item),
                    h.span.class("is-label").children(item.label),
                    humanRef ? h.span.class("is-ref-human").children(humanRef) : null,
                  ),
                  versePreview ? h.span.class("is-verse-preview").children(versePreview) : null,
                ]
              : [
                  intelliSenseKindBadge(h, item),
                  h.span.class("is-label").children(item.label),
                  h.span.class("is-detail").children(item.detail),
                ]),
          );
      }),
    ),
    h.div.class("intellisense-foot").children(
      h.span.class("is-ctx").children(ctxLabel),
      h.span.class("is-keys").attr("aria-hidden", "true").children(
        h.span.children("Up/Down"),
        h.span.children("Tab/Enter"),
        h.span.children("Esc"),
      ),
    ),
  );
}

export function blamePill(
  h: Html.H<Msg>,
  blame: Blame,
  line?: number,
  endLine?: number,
  sourceFile?: string,
  canMutateLayer = false,
  hideOwnHumanActors?: readonly (string | null | undefined)[],
) {
  const fromLayer = !isPrimaryFile(sourceFile);
  const canMutate = !fromLayer || canMutateLayer;
  const effectiveLine = canMutate ? line : undefined;
  const effectiveEnd = canMutate ? endLine : undefined;
  const pending = isUnverifiedAi(blame);
  const label = formatActorDisplay(blame.by, { compactAi: true }) || blame.actorId;
  const viaCompact = blame.via ? formatActorDisplay(blame.via, { compactAi: true }) : "";
  const viaFull = blame.via ? formatActorDisplay(blame.via) : "";
  const tipBase = viaFull ? `${formatActorDisplay(blame.by)} via ${viaFull}` : formatActorDisplay(blame.by);
  const tip = blame.verifiedBy
    ? `${tipBase} — Verified by ${formatActorDisplay(blame.verifiedBy)}`
    : pending
      ? `${tipBase} (${blame.status})`
      : tipBase;
  const blameByWire = formatActor(blame.by).trim().toLowerCase();
  const isOwnHuman =
    !pending &&
    !blame.verifiedBy &&
    !fromLayer &&
    blame.actorKind === "human" &&
    Boolean(
      hideOwnHumanActors?.some(
        (actor) => typeof actor === "string" && formatActor(actor).trim().toLowerCase() === blameByWire,
      ),
    );

  return h.span.class("blame-row").children(
    fromLayer && sourceFile
      ? h.span.class("blame-pill is-layer").attr("title", `Space: ${sourceFile}`).children(sourceFile)
      : null,
    isOwnHuman
      ? null
      : h.span
          .class("blame-pill", pending ? "is-ai" : blame.verifiedBy ? "is-verified" : "is-quiet")
          .attr("title", tip)
          .children(
            h.span.children(label),
            pending && viaCompact ? h.span.class("blame-pill-sub").children(`via ${viaCompact}`) : null,
            blame.verifiedBy
              ? icon(h, I.check, 10)
              : pending
                ? h.span.class("blame-pill-sub").children("proposed")
                : null,
          ),
    pending && effectiveLine !== undefined
      ? h.button
          .class("verify-btn")
          .attr("type", "button")
          .attr("title", "Verify AI suggestion as your own")
          .on("click", Msg.VerifyLine({ line: effectiveLine, sourceFile: sourceFile ?? null }))
          .children(icon(h, I.check, 11), "Verify")
      : null,
    effectiveLine !== undefined && effectiveEnd !== undefined
      ? h.button
          .class("del-btn")
          .attr("type", "button")
          .attr("title", pending ? "Dismiss AI suggestion from script" : "Delete from script")
          .attr("aria-label", pending ? "Dismiss suggestion" : "Delete")
          .on(
            "click",
            Msg.DeleteLines({
              startLine: effectiveLine,
              endLine: effectiveEnd,
              sourceFile: sourceFile ?? null,
            }),
          )
          .children(icon(h, I.trash, 12))
      : null,
  );
}

export function smartCaretAfterInsert(replaceStart: number, insertText: string): number {
  if (insertText.endsWith('""')) return replaceStart + insertText.length - 1;
  if (insertText.endsWith("//i")) return replaceStart + insertText.length - 2;
  return replaceStart + insertText.length;
}

export const initialPreset = PRESETS[0];

export function layersSignature(layers: readonly OverlayLayer[]): string {
  return layers
    .map((l) => `${l.name}:${l.enabled ? "1" : "0"}:${l.editable ? "1" : "0"}:${l.source}`)
    .join("\0");
}

export function appendCommitIfChanged(
  commits: readonly StudyCommit[],
  message: string,
  source: string,
  layers: readonly OverlayLayer[],
): StudyCommit[] {
  // Never duplicate large read-only external .leaf files (e.g. 41 MB Calvin) into personal study commit snapshots
  const compactLayers = layers.filter((l) => l.source.length <= MAX_COMMIT_LAYER_CHARS);
  const last = commits[commits.length - 1];
  if (
    last &&
    !hasSemanticLeafChanges(last.source, source) &&
    layersSignature(last.layers) === layersSignature(compactLayers)
  ) {
    return [...commits];
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const resolvedMessage = resolveCommitMessage(
    last?.source ?? null,
    source,
    message,
    "study.leaf",
    false,
  );
  const next: StudyCommit = {
    id: `c:${nowSec}:${commits.length + 1}`,
    message: resolvedMessage || "Study snapshot",
    timestampSec: nowSec,
    source,
    layers: [...compactLayers],
  };
  return [...commits.slice(-99), next];
}

export function mapObsidianOutcome(res: ObsidianSyncOutcome): Msg {
  return Msg.ObsidianSyncDone({
    ok: res.ok,
    folderName: res.folderName,
    source: res.source,
    filesWritten: res.filesWritten,
    bookCount: res.bookCount,
    chainCount: res.chainCount,
    importedMdCount: res.importedMdCount,
    lastSyncedAt: res.lastSyncedAt,
    error: res.error,
  });
}

export function persistSourceCmds(
  prev: Model,
  next: Model,
  _nextRev: number,
  extra: readonly AppCmd[] = [],
): AppCmd[] {
  const cmds: AppCmd[] = [...extra, persistCmd(next)];
  // Semantic diff + parse only matter for live account sync; skip them entirely when signed out.
  if (!prev.accountUserId) return cmds;
  const sourceChanged = hasSemanticLeafChanges(prev.source, next.source);
  const hasSyntaxErrors =
    sourceChanged && parseDocument(next.source).diagnostics.some((d) => d.severity === "error");
  if (sourceChanged && !hasSyntaxErrors) {
    cmds.push(SendAccountEdit.make({ source: next.source }));
  }
  return cmds;
}

export { formatActor, sanitizeAuthorSlug, updateHumanHeaderActor };

function semanticDiffFnIfReady(): ((a: string, b: string) => boolean) | undefined {
  return isWasmReady() ? hasSemanticLeafChanges : undefined;
}

export function resolveHydratedPresetId(
  source: string | null | undefined,
  fallbackPresetId: string,
): string {
  if (!source || !source.trim()) return fallbackPresetId;
  return matchBuiltInPresetId(source, semanticDiffFnIfReady()) ?? "saved";
}

export function isSamplePresetState(m: {
  readonly source: string;
}): boolean {
  return matchBuiltInPreset(m.source, semanticDiffFnIfReady()) !== null;
}

export function blankStudyAuthorSlug(m: {
  readonly authorId: string;
  readonly ghLogin?: string | null;
  readonly accountUserName?: string | null;
}): string {
  return (
    sanitizeAuthorSlug(m.authorId) ||
    sanitizeAuthorSlug(m.ghLogin ?? m.accountUserName ?? "") ||
    "reader"
  );
}

export function effectivePersonalPrimarySource(m: {
  readonly presetId?: string;
  readonly source: string;
  readonly authorId: string;
  readonly ghLogin?: string | null;
  readonly accountUserName?: string | null;
}): string {
  return isSamplePresetState(m) ? makeBlankLeafSource(blankStudyAuthorSlug(m)) : m.source;
}

let cachedPrimaryHeaderSource = "";
let cachedPrimaryHeaderBy: string | null = null;

function getPrimaryHeaderBy(source: string): string | null {
  if (source !== cachedPrimaryHeaderSource) {
    cachedPrimaryHeaderSource = source;
    cachedPrimaryHeaderBy = parseDocument(source).header.by;
  }
  return cachedPrimaryHeaderBy;
}

function isPlaceholderHumanActor(actor: string | null | undefined): boolean {
  if (!actor) return true;
  const low = actor.trim().toLowerCase();
  return low === "" || low === "human:reader" || low === "human:unknown" || low === "human:you";
}

export function activeHumanActor(m: {
  readonly authorId: string;
  readonly source: string;
  readonly layers: readonly OverlayLayer[];
  readonly translation: "BSB" | "KJV";
  readonly primaryEnabled?: boolean;
  readonly presetId?: string;
  readonly ghLogin?: string | null;
  readonly accountUserName?: string | null;
}): string {
  const customSlug = sanitizeAuthorSlug(m.authorId);
  if (customSlug) return formatActor(`human:${customSlug}`);
  if (!isSamplePresetState(m)) {
    const headerBy = getPrimaryHeaderBy(m.source);
    if (
      headerBy &&
      /^human:/i.test(headerBy) &&
      !isPlaceholderHumanActor(headerBy) &&
      sanitizeAuthorSlug(headerBy).length > 0
    ) {
      return formatActor(headerBy);
    }
  }
  const acctSlug = sanitizeAuthorSlug(m.ghLogin ?? m.accountUserName ?? "");
  if (acctSlug) return formatActor(`human:${acctSlug}`);
  return "human:reader";
}

export function withActiveActor(ctx: QueryCompleteContext, activeActor: string): QueryCompleteContext {
  return { ...ctx, activeActor };
}

export function pushOmniHistory(history: readonly string[], raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.startsWith(">")) return [...history];
  const low = trimmed.toLowerCase();
  const rest = history.filter((item) => item.toLowerCase() !== low);
  return [trimmed, ...rest].slice(0, 8);
}

let lastPersistedCanonicalCursor: number | null | undefined = undefined;

export function needsCanonicalCursorPersist(cursor: number | null): boolean {
  return cursor !== null && lastPersistedCanonicalCursor !== cursor;
}

export function persistCmd(m: {
  readonly source: string;
  readonly primaryEnabled?: boolean;
  readonly layers: readonly OverlayLayer[];
  readonly commits: readonly StudyCommit[];
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly marginNotes: MarginNotesMode;
  readonly theme: "paper" | "ink";
  readonly font: ReadingFont;
  readonly orderMode: OrderModeVal;
  readonly rawCanonicalCursor?: number | null;
  readonly dockEdge: DockEdge;
  readonly dockPos?: number;
  readonly viewMode?: ViewMode;
  readonly splitRawSide?: SplitRawSideVal;
  readonly splitRatio?: number;
  readonly splitSyncedToReader?: boolean;
  readonly authorId: string;
  readonly keybindings?: Readonly<Record<string, string>>;
  readonly omniHistory?: readonly string[];
  readonly savedViews?: readonly SavedQueryView[];
  readonly starredLibraryPacks?: readonly string[];
}) {
  const persistedCanonicalCursor =
    typeof m.rawCanonicalCursor === "number" && Number.isFinite(m.rawCanonicalCursor)
      ? Math.max(0, Math.floor(m.rawCanonicalCursor))
      : undefined;
  if (persistedCanonicalCursor !== undefined) {
    lastPersistedCanonicalCursor = persistedCanonicalCursor;
  }
  return SaveWorkspace.make({
    source: m.source,
    ...(m.primaryEnabled !== undefined ? { primaryEnabled: m.primaryEnabled } : {}),
    layers: [...m.layers],
    commits: [...m.commits],
    currentChapter: m.currentChapter,
    translation: m.translation,
    viewV11n: m.viewV11n,
    layout: m.layout,
    marginNotes: m.marginNotes,
    theme: m.theme,
    font: m.font,
    orderMode: m.orderMode,
    ...(persistedCanonicalCursor !== undefined ? { rawCanonicalCursor: persistedCanonicalCursor } : {}),
    dockEdge: m.dockEdge,
    ...(m.dockPos !== undefined ? { dockPos: clampDockPos(m.dockPos) } : {}),
    ...(m.viewMode !== undefined ? { viewMode: m.viewMode } : {}),
    ...(m.splitRawSide !== undefined ? { splitRawSide: m.splitRawSide } : {}),
    ...(m.splitRatio !== undefined && Number.isFinite(m.splitRatio) ? { splitRatio: m.splitRatio } : {}),
    ...(m.splitSyncedToReader !== undefined ? { splitSyncedToReader: m.splitSyncedToReader } : {}),
    authorId: m.authorId,
    ...(m.keybindings && Object.keys(m.keybindings).length > 0 ? { keybindings: { ...m.keybindings } } : {}),
    ...(m.omniHistory && m.omniHistory.length > 0 ? { omniHistory: [...m.omniHistory] } : {}),
    ...(m.savedViews ? { savedViews: m.savedViews.map((v) => ({ id: v.id, name: v.name, query: v.query })) } : {}),
    ...(m.starredLibraryPacks ? { starredLibraryPacks: [...m.starredLibraryPacks] } : {}),
  });
}

export function suggestSavedViewName(query: string): string {
  const q = query.trim();
  if (!q) return "Saved view";
  const tagOnly = q.match(/^(?:(?:artifacts|notes|marks|xrefs|drafts)\s+where\s+)?(?:tag\s*=\s*)?(#[A-Za-z0-9_-]+)$/i);
  if (tagOnly) return tagOnly[1];
  if (/by\s*=\s*ai:\*/i.test(q) && /verified\s*=\s*none/i.test(q)) return "Unverified AI";
  const strongs = q.match(/strongs\s*=\s*([GH]\d{1,5})/i) ?? q.match(/^([GH]\d{1,5})$/i);
  if (strongs) return strongs[1].toUpperCase();
  const targetMatch = q.match(/^(notes|marks|xrefs|reads|chains|verses|chapters|artifacts|drafts)\s+where\s+(.+)$/i);
  if (targetMatch) {
    const tgt = targetMatch[1].charAt(0).toUpperCase() + targetMatch[1].slice(1).toLowerCase();
    const body = targetMatch[2].replace(/\btag\s*=\s*/gi, "").trim();
    const label = `${tgt}: ${body}`;
    return label.length <= 28 ? label : `${label.slice(0, 27)}…`;
  }
  return q.length <= 28 ? q : `${q.slice(0, 27)}…`;
}

export function extractXrefTargetRef(preview: string): string | null {
  const m = /^\s*xref\s+(?:->|<->|--)\s+([^\s\[]+)/im.exec(preview);
  return m ? m[1].trim() : null;
}

export function chaptersForPendingConvert(
  p: Pick<PendingConvert, "artifacts" | "paraphraseLinks" | "anchorRef" | "evidenceRefs">,
): string[] {
  const chaps = new Set<string>();
  const addRef = (raw: string | null | undefined) => {
    if (!raw) return;
    const verses = expandRefToVerses(raw);
    if (verses.length > 0) {
      for (const v of verses.slice(0, 12)) {
        const parts = v.split(".");
        if (parts.length >= 2) chaps.add(`${parts[0]}.${parts[1]}`);
      }
      return;
    }
    const parsed = parseRef(raw);
    if (parsed && parsed.chapter !== null) {
      chaps.add(`${parsed.book}.${parsed.chapter}`);
    }
  };
  for (const art of p.artifacts ?? []) {
    addRef(art.ref);
    if (art.kind === "xref") addRef(extractXrefTargetRef(art.preview));
  }
  for (const link of p.paraphraseLinks ?? []) {
    addRef(link.toRef);
  }
  addRef(p.anchorRef);
  for (const ev of p.evidenceRefs ?? []) {
    addRef(ev.ref);
  }
  return Array.from(chaps);
}

export function loadBooksForChapters(chapters: readonly string[], translation: Translation): AppCmd[] {
  const seen = new Set<string>();
  const cmds: AppCmd[] = [];
  let queuedKjvPack = false;
  for (const ch of chapters) {
    const book = ch.split(".")[0];
    if (!book || seen.has(book)) continue;
    seen.add(book);
    if (translation === "KJV") {
      if (!isBookKjvLoaded(book) && !queuedKjvPack) {
        queuedKjvPack = true;
        cmds.push(LoadBookKjv.make({ book }).pipe(Command.map(() => Msg.DataHydrated())));
      }
    } else {
      const needsBsb = !isChapterHydrated(ch) || !isBookBsbLoaded(book);
      if (needsBsb && (book !== "ROM" || chapters.some((c) => c.startsWith("ROM.") && c !== "ROM.8"))) {
        cmds.push(LoadBookBsb.make({ book }).pipe(Command.map(() => Msg.DataHydrated())));
      }
    }
  }
  return cmds;
}

export function currentNavOrigin(model: Model): { readonly chapter: string; readonly ref: string | null } {
  const sel = activeSelection(model);
  if (sel && !sel.isChapterOrBook) {
    const parsed = parseRef(sel.canonical);
    if (parsed && parsed.verseStart !== null) {
      return { chapter: `${parsed.book}.${parsed.chapter ?? 1}`, ref: parsed.canonical };
    }
  }
  return { chapter: model.currentChapter, ref: null };
}

export function pushNavBackStack(
  stack: ReadonlyArray<{ readonly chapter: string; readonly ref: string | null }>,
  origin: { readonly chapter: string; readonly ref: string | null },
  targetChapter: string,
  targetRef: string | null,
): Array<{ readonly chapter: string; readonly ref: string | null }> {
  const normTargetRef = targetRef === targetChapter ? null : targetRef;
  if (origin.chapter === targetChapter && origin.ref === normTargetRef) {
    return [...stack];
  }
  const last = stack[stack.length - 1];
  if (last && last.chapter === origin.chapter && last.ref === origin.ref) {
    return [...stack];
  }
  const next = [...stack, origin];
  return next.length > 40 ? next.slice(next.length - 40) : next;
}

export function resolveArrivalSpotlightVerses(ref: string | null): readonly string[] {
  if (!ref) return [];
  const cleaned = ref.replace(/^@/, "");
  const p = parseRef(cleaned);
  if (!p || p.verseStart === null) return [];
  const expanded = expandRefToVerses(p.canonical);
  return expanded.length > 0 ? expanded : [`${p.book}.${p.chapter ?? 1}.${p.verseStart}`];
}

export function buildJumpToRefTransition(
  model: Model,
  ref: string,
  savedCanonicalCursor?: number | null,
) {
  const target = resolveLoadedChapterForRef(ref);
  if (!target) return null;
  const stream = initialStreamFor(target.chap, target.endChap);
  const canScrollVerseNow = target.vStart !== null && VERSE_BY_REF.has(target.vStart);
  const spotlightVerses = target.vStart !== null ? resolveArrivalSpotlightVerses(ref) : [];
  const nextHistory =
    model.openPanel === "omni" ? pushOmniHistory(model.omniHistory, model.omniInput) : [...model.omniHistory];
  const nextBackStack = pushNavBackStack(
    model.navBackStack,
    currentNavOrigin(model),
    target.chap,
    target.vStart,
  );
  const nextCanonical = savedCanonicalCursor !== undefined ? savedCanonicalCursor : model.rawCanonicalCursor;
  const nextModel = {
    ...model,
    currentChapter: target.chap,
    omniHistory: nextHistory,
    rawCanonicalCursor: nextCanonical,
  };
  const cmds: AppCmd[] = [
    canScrollVerseNow
      ? HtmlCommand.scrollIntoView(VerseRef.at(target.vStart!), () => Msg.Noop(), { block: "center" })
      : scrollToChapterCmd(target.chap, stream),
    persistCmd(nextModel),
    ...loadBooksForChapters(stream, model.translation),
  ];
  if (target.vStart && !getStudyTools()) {
    cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
  }
  return {
    patch: {
      visibleChapters: stream,
      currentChapter: target.chap,
      streamAnchorChapter: target.chap,
      pillHidden: false,
      ...(nextCanonical !== model.rawCanonicalCursor ? { rawCanonicalCursor: nextCanonical } : {}),
      pendingScrollRef: target.vStart
        ? (!canScrollVerseNow ? target.vStart : null)
        : (!isChapterHydrated(target.chap) ? target.chap : null),
      arrivalSpotlightVerses: [...spotlightVerses],
      rawWindowStart: 0,
      chapterEditorDraft: model.currentChapter === target.chap ? model.chapterEditorDraft : null,
      openPanel: "none" as Panel,
      viewMode: (model.viewMode === "split" ? "split" : "reader") as ViewMode,
      splitCompactPane: "reader" as const,
      chapterPickerBook: null,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniHistory: nextHistory,
      navBackStack: nextBackStack,
      navForwardStack: [],
      selAnchor: target.vStart,
      selFocus: target.vEnd,
      isDragging: false,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      inlineCompleteManual: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
    },
    cmds,
  };
}

export const RAW_DOUBLE_ESC_WINDOW_MS = 500;
let lastRawEscapeAtMs: number | null = null;

export function resetRawEscape(): void {
  lastRawEscapeAtMs = null;
}

export function consumeRawEscape(nowMs = performance.now()): boolean {
  if (lastRawEscapeAtMs !== null && nowMs - lastRawEscapeAtMs <= RAW_DOUBLE_ESC_WINDOW_MS) {
    lastRawEscapeAtMs = null;
    return true;
  }
  lastRawEscapeAtMs = nowMs;
  return false;
}
