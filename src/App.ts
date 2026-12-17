import { Effect, Queue, Schema, Stream } from "effect";
import { Command, type Component, Subscription, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand, HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
import {
  type AccountEvent,
  AnimatePrevChapter,
  BuildShareLink,
  CaptureSelectedPhrase,
  CompleteGitHubOAuth,
  ConnectGitHubOAuthRepo,
  ConnectGitHubToken,
  ConnectRouteBibleAccount,
  CopySkillFromUrl,
  CopyToClipboard,
  DebounceGitHubPush,
  DisconnectColdBackup,
  DisconnectGitHub,
  EnableColdBackupOAuthRepo,
  EnableColdBackupToken,
  ExportCsvFile,
  ExportGitBundle,
  ExportHtmlFile,
  ExportJsonFile,
  ExportLeafFile,
  ExportMarkdownFile,
  FetchGitHubCommitDiff,
  FormatWithWasm,
  type GitHubSyncOutcome,
  HydrateVault,
  ImportLeafFile,
  ImportWithWasm,
  LinkObsidianFolder,
  LoadBookBsb,
  LoadBookKjv,
  LoadFontStyle,
  LoadFullBsb,
  LoadKjv,
  LoadSkillMd,
  LoadStudyTools,
  loadSavedWorkspace,
  NavigateToUrl,
  type ObsidianSyncOutcome,
  OpenUrlInNewTab,
  OrderWithWasm,
  PullGitHubStudy,
  PushGitHubStudy,
  ResolveGitHubInit,
  RestoreGitHubCommit,
  RunColdBackupAction,
  SaveWorkspace,
  SendAccountEdit,
  SetGitHubAutoSync,
  SignOutRouteBible,
  StartGitHubOAuth,
  StartRouteBibleSignIn,
  supportsLocalFolderSync,
  SyncObsidianFolder,
  UnlinkObsidianFolder,
} from "./storage";
import {
  applyShortcutOverride,
  eventToShortcutCombo,
  formatShortcutCombo,
  parseShortcutCombo,
  resolveShortcutCombo,
  SHORTCUT_CATEGORIES,
  SHORTCUT_COMMANDS,
  type ShortcutId,
} from "./core/shortcuts";
import { formatActorDisplay } from "./core/actor-display";
import { computeLayersSignature, makeBlankLeafSource, sanitizeLayerFilename } from "./core/github-sync";
import { defaultShareTitle, type ShareScopeKind } from "./core/share";
import { hasSemanticLeafChanges } from "./core/workspace";
import {
  BOOK_BY_CODE,
  BOOKS,
  buildVerseRange,
  chapterDisplayTitle,
  displayVerseNumber,
  expandRefToVerses,
  extractProseRefs,
  humanRefLabel,
  parseRef,
  readerHrefForRef,
  refInScope,
  splitTextWithAtRefs,
  type Translation,
  type VerseEntry,
} from "./core/bible";
import {
  demoStudyProvider,
  getProviderRevision,
  isBookBsbLoaded,
  isBookKjvLoaded,
  isBookStrongsLoaded,
  isChapterHydrated,
  isFullBsbLoaded,
  isKjvLoaded,
  layoutForChapter,
  LOADED_CHAPTER_SET,
  LOADED_CHAPTERS,
  nextLoadedChapter,
  prevLoadedChapter,
  STRONGS_BY_CODE,
  STRONGS_LEXICON,
  VERSE_BY_REF,
} from "./demo-provider";
import {
  applyGuiMarkToSource,
  applyGuiPhraseMarkToSource,
  applyGuiReadToSource,
  applyGuiXrefToSource,
  applyRuleToSource,
  type Artifact,
  type Blame,
  type ChainDef,
  chainsContainingVerse,
  deleteLinesFromSource,
  extractAllTags,
  extractChapterScript,
  MARK_STYLES,
  type MarkArtifact,
  type MarkStyle,
  type NoteArtifact,
  type ParsedDocument,
  parseDocument,
  passageTouchHistory,
  type ReadArtifact,
  spliceChapterScript,
  updateNoteLinesInSource,
  verifyLineInSource,
  XREF_RELS,
  type XrefArtifact,
} from "./core/parser";
import { applyTagRules, evaluateRules, matchStrongsForPhrase, searchStrongsLexicon } from "./core/query";
import {
  extractOmniHighlightSpec,
  type OmniHighlightSpec,
  splitOmniHighlight,
} from "./core/omniHighlight";
import { PRESETS } from "./core/presets";
import type {
  CompletionItem,
  GuidedDiagnostic,
  GuidedQuery,
  HighlightToken,
  QueryCompleteContext,
  ScriptCompleteContext,
  StudyTools,
} from "./study-tools-types";
import { getStudyTools } from "./study-tools-loader";

const SKILL_INSTALL_CURL =
  "mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md";

const Panel = Schema.Literals(["none", "chapter", "display", "omni", "script", "shortcuts"]);
type Panel = typeof Panel.Type;

const ScriptTab = Schema.Literals(["source", "history", "ir", "spec"]);
type ScriptTab = typeof ScriptTab.Type;

const ScriptScope = Schema.Literals(["chapter", "all"]);
type ScriptScope = typeof ScriptScope.Type;

const ChapterEditorDraft = Schema.Struct({
  chapter: Schema.String,
  sourceSnapshot: Schema.String,
  text: Schema.String,
});

const ReadingFont = Schema.Literals(["newsreader", "literata", "sans", "mono"]);
type ReadingFont = typeof ReadingFont.Type;

const MarginNotesMode = Schema.Literals(["markers", "preview"]);
type MarginNotesMode = typeof MarginNotesMode.Type;

const OrderModeSchema = Schema.Literals([
  "canonical",
  "chronological",
  "recent",
  "date-added",
  "date-modified",
]);
type OrderModeVal = typeof OrderModeSchema.Type;

const OverlayLayer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
});
type OverlayLayer = typeof OverlayLayer.Type;

const StudyCommit = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  timestampSec: Schema.Number,
  source: Schema.String,
  layers: Schema.Array(OverlayLayer),
});
type StudyCommit = typeof StudyCommit.Type;

const PendingImport = Schema.Struct({
  ok: Schema.Boolean,
  filename: Schema.String,
  format: Schema.String,
  leafSource: Schema.String,
  tag: Schema.String,
  summary: Schema.String,
  warningCount: Schema.Number,
  warnings: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
});

const ImportErrorState = Schema.Struct({
  filename: Schema.String,
  format: Schema.String,
  error: Schema.String,
  hint: Schema.String,
  warnings: Schema.Array(Schema.String),
});

const GitHubSyncStatus = Schema.Literals([
  "disconnected",
  "connecting",
  "picking_repo",
  "needs_init",
  "needs_choice",
  "syncing",
  "synced",
  "pending",
  "offline",
  "error",
]);
type GitHubSyncStatus = typeof GitHubSyncStatus.Type;

const GitHubRepoItem = Schema.Struct({
  fullName: Schema.String,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  isPrivate: Schema.Boolean,
});

const GitHubRemoteCommitItem = Schema.Struct({
  sha: Schema.String,
  shortSha: Schema.String,
  parentSha: Schema.NullOr(Schema.String),
  message: Schema.String,
  author: Schema.String,
  timestampSec: Schema.Number,
  htmlUrl: Schema.String,
});

const GitHubLoadedDiff = Schema.Struct({
  sha: Schema.String,
  currentSource: Schema.String,
  parentSource: Schema.String,
});

const GitHubConnectionInfo = Schema.Struct({
  login: Schema.String,
  owner: Schema.String,
  repo: Schema.String,
  branch: Schema.String,
  path: Schema.String,
  lastSyncedAt: Schema.NullOr(Schema.Number),
  autoSync: Schema.Boolean,
  remoteExists: Schema.Boolean,
  syncedSource: Schema.NullOr(Schema.String),
  syncedLayersSig: Schema.String,
});

const QuickRuleMode = Schema.Literals(["strongs", "phrase"]);
type QuickRuleMode = typeof QuickRuleMode.Type;
const QuickRuleScope = Schema.Literals(["all", "book", "chapter"]);
type QuickRuleScope = typeof QuickRuleScope.Type;
const QuickRuleDraftSchema = Schema.Struct({
  mode: QuickRuleMode,
  strongsCode: Schema.NullOr(Schema.String),
  phrase: Schema.NullOr(Schema.String),
  scope: QuickRuleScope,
});
type QuickRuleDraft = typeof QuickRuleDraftSchema.Type;
const XrefPreviewSchema = Schema.Struct({
  anchorRef: Schema.String,
  targetRef: Schema.String,
});

const Model = Schema.Struct({
  presetId: Schema.String,
  source: Schema.String,
  // Optional read-only overlay layers (empty by default so single-file + tags stays zero-clutter)
  layers: Schema.Array(OverlayLayer),
  commits: Schema.Array(StudyCommit),
  commitDraft: Schema.String,
  expandedCommitId: Schema.NullOr(Schema.String),
  pendingImport: Schema.NullOr(PendingImport),
  importError: Schema.NullOr(ImportErrorState),
  pasteImportOpen: Schema.Boolean,
  pasteImportDraft: Schema.String,
  exportMenuOpen: Schema.Boolean,
  // Read-only zero-server share link modal (`/s#v1.<payload>`)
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
  // Infinite scroll stream of consecutive chapters
  visibleChapters: Schema.Array(Schema.String),
  currentChapter: Schema.String,
  navElevated: Schema.Boolean,
  navShowTitle: Schema.Boolean,
  pendingScrollRef: Schema.NullOr(Schema.String),
  openPanel: Panel,
  scriptTab: ScriptTab,
  scriptScope: ScriptScope,
  chapterEditorDraft: Schema.NullOr(ChapterEditorDraft),
  // Contiguous verse range drag-selection ("ROM.8.1" -> "ROM.8.4") & native phrase selection
  selAnchor: Schema.NullOr(Schema.String),
  selFocus: Schema.NullOr(Schema.String),
  isDragging: Schema.Boolean,
  selectedPhrase: Schema.NullOr(Schema.String),
  // In-place note editing inside Selection Dock
  editingNoteStart: Schema.NullOr(Schema.Number),
  editingNoteEnd: Schema.NullOr(Schema.Number),
  editingNoteDraft: Schema.String,
  touchHistoryOpen: Schema.Boolean,
  quickRule: Schema.NullOr(QuickRuleDraftSchema),
  xrefPreview: Schema.NullOr(XrefPreviewSchema),
  // Bear inline composer inside selection dock
  inlineDraft: Schema.String,
  inlineCursor: Schema.Number,
  inlineCompleteOpen: Schema.Boolean,
  inlineCompleteIndex: Schema.Number,
  // ⌘K Omnibox
  omniInput: Schema.String,
  omniCursor: Schema.Number,
  omniIndex: Schema.Number,
  omniCompleteOpen: Schema.Boolean,
  omniCompleteIndex: Schema.Number,
  omniHistory: Schema.Array(Schema.String),
  filterPickerOpen: Schema.Boolean,
  filterSearch: Schema.String,
  // Script drawer autocomplete
  editorCursor: Schema.Number,
  editorCompleteOpen: Schema.Boolean,
  editorCompleteIndex: Schema.Number,
  copiedItem: Schema.NullOr(Schema.Literals(["curl", "skill", "clone"])),
  // Zero-account front door & whole-window migration drop wedge
  welcomeDismissed: Schema.Boolean,
  fileDropActive: Schema.Boolean,
  // First-party route.bible account + live personal `.leaf` Durable Object (`UserLeafDO`)
  accountUserId: Schema.NullOr(Schema.String),
  accountUserName: Schema.NullOr(Schema.String),
  accountOrigin: Schema.NullOr(Schema.String),
  accountStatus: Schema.Literals(["disconnected", "connecting", "connected", "reconnecting"]),
  accountJustSignedIn: Schema.Boolean,
  accountRev: Schema.Number,
  accountMarksCount: Schema.Number,
  accountNotesCount: Schema.Number,
  accountReadsCount: Schema.Number,
  accountError: Schema.NullOr(Schema.String),
  // Automatic GitHub cold-storage backup managed by UserLeafDO.alarm()
  coldBackupConfigured: Schema.Boolean,
  coldBackupConnected: Schema.Boolean,
  coldBackupOwner: Schema.NullOr(Schema.String),
  coldBackupRepo: Schema.NullOr(Schema.String),
  coldBackupBranch: Schema.String,
  coldBackupPath: Schema.String,
  coldBackupDirty: Schema.Boolean,
  coldBackupLastAt: Schema.NullOr(Schema.Number),
  coldBackupNextAt: Schema.NullOr(Schema.Number),
  coldBackupBusy: Schema.Boolean,
  coldBackupError: Schema.NullOr(Schema.String),
  exportsSectionOpen: Schema.Boolean,
  // Local-first Obsidian / folder sync (File System Access API, zero accounts)
  obsFolderName: Schema.NullOr(Schema.String),
  obsLastSyncedAt: Schema.NullOr(Schema.Number),
  obsSyncing: Schema.Boolean,
  obsStatusNote: Schema.NullOr(Schema.String),
  obsError: Schema.NullOr(Schema.String),
  // Optional Single-Repo GitHub Sync (quiet opt-in; collapsed by default)
  ghSectionOpen: Schema.Boolean,
  ghOAuthEnabled: Schema.Boolean,
  ghStatus: GitHubSyncStatus,
  ghLogin: Schema.NullOr(Schema.String),
  ghOwner: Schema.NullOr(Schema.String),
  ghRepo: Schema.NullOr(Schema.String),
  ghBranch: Schema.String,
  ghPath: Schema.String,
  ghLastSyncedAt: Schema.NullOr(Schema.Number),
  ghAutoSync: Schema.Boolean,
  ghRemoteExists: Schema.Boolean,
  ghSyncedSource: Schema.NullOr(Schema.String),
  ghSyncedLayersSig: Schema.String,
  ghRemoteLineCount: Schema.Number,
  ghError: Schema.NullOr(Schema.String),
  ghRepos: Schema.Array(GitHubRepoItem),
  ghRemoteCommits: Schema.Array(GitHubRemoteCommitItem),
  ghLoadedDiff: Schema.NullOr(GitHubLoadedDiff),
  ghLoadingDiffSha: Schema.NullOr(Schema.String),
  ghRestoringSha: Schema.NullOr(Schema.String),
  ghTokenFormOpen: Schema.Boolean,
  ghRepoDraft: Schema.String,
  ghBranchDraft: Schema.String,
  ghPathDraft: Schema.String,
  ghTokenDraft: Schema.String,
  syncEditRev: Schema.Number,
  // Reading preferences & lazy hydration state
  translation: Schema.Literals(["BSB", "KJV"]),
  viewV11n: Schema.Literals(["eng", "org"]),
  layout: Schema.Literals(["paragraph", "vbv"]),
  marginNotes: MarginNotesMode,
  toggledMarginRefs: Schema.Array(Schema.String),
  theme: Schema.Literals(["paper", "ink"]),
  font: ReadingFont,
  orderMode: OrderModeSchema,
  authorId: Schema.String,
  authorDraft: Schema.String,
  keybindings: Schema.Record(Schema.String, Schema.String),
  recordingShortcutId: Schema.NullOr(Schema.String),
  dataRev: Schema.Number,
  skillMd: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Msg = UiSchema.TaggedEnum({
  TogglePanel: { panel: Panel },
  ClosePanels: {},
  SelectChapter: { chapter: Schema.String },
  SelectPreset: { id: Schema.String },
  JumpToRef: { ref: Schema.String },
  // Infinite Scroll
  AppendNextChapter: {},
  PrependPrevChapter: {},
  ChapterEnteredView: { chapter: Schema.String },
  ScrollViewportChanged: {
    chapter: Schema.String,
    elevated: Schema.Boolean,
    showTitle: Schema.Boolean,
  },
  // Drag-to-select multiple verses in sequence (or click chapter/book heading)
  VersePointerDown: { ref: Schema.String, shift: Schema.Boolean },
  OpenVerseDock: { ref: Schema.String },
  SelectScopeRef: { ref: Schema.String },
  VersePointerEnter: { ref: Schema.String },
  DocumentPointerUp: {},
  CapturedPhrase: { phrase: Schema.NullOr(Schema.String) },
  ClearPhrase: {},
  ClearSelection: {},
  // In-place note editing
  StartEditNote: { startLine: Schema.Number, endLine: Schema.Number, text: Schema.String },
  EditNoteInput: { value: Schema.String },
  SaveEditNote: {},
  CancelEditNote: {},
  ToggleTouchHistory: {},
  // Inline Bear composer for the selected verse(s)
  InlineInput: { value: Schema.String, cursor: Schema.Number },
  InlineOpenSlash: {},
  InlineCompleteMove: { delta: Schema.Number },
  InlineCompleteAccept: { index: Schema.Number },
  InlineCompleteClose: {},
  SubmitInline: {},
  QuickMark: { style: Schema.String },
  QuickAddXref: {
    anchorRef: Schema.String,
    targetRef: Schema.String,
    bidirectional: Schema.Boolean,
  },
  OpenXrefPreview: { anchorRef: Schema.String, targetRef: Schema.String },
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
  OmniFilterSearch: { value: Schema.String },
  OmniSetTarget: { target: Schema.String },
  OmniToggleClause: { clause: Schema.String, defaultTarget: Schema.NullOr(Schema.String) },
  OmniReplaceClause: { oldClause: Schema.String, newClause: Schema.String },
  OmniCustomClauseValue: { oldClause: Schema.String, field: Schema.String, op: Schema.String },
  OmniSetGroupBy: { groupBy: Schema.NullOr(Schema.String) },
  OmniPinAsRule: { style: Schema.String },
  // Strict blame verification, deletion & gentle syntax fixes
  VerifyLine: { line: Schema.Number },
  DeleteLines: { startLine: Schema.Number, endLine: Schema.Number },
  ApplyFix: { line: Schema.Number, code: Schema.String },
  ApplyGuideFix: { line: Schema.Number, code: Schema.String, fixId: Schema.String },
  ApplyAllGuideFixes: {},
  // Layer 2 Script drawer
  SetScriptTab: { tab: ScriptTab },
  SetScriptScope: { scope: ScriptScope },
  EditorInput: { value: Schema.String, cursor: Schema.Number },
  EditorCursorMoved: { cursor: Schema.Number },
  EditorCompleteMove: { delta: Schema.Number },
  EditorCompleteAccept: { index: Schema.Number },
  EditorCompleteClose: {},
  FormatSource: {},
  ApplyOrder: { mode: OrderModeSchema },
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
  ToggleGitHubSection: {},
  ToggleExportsSection: {},
  ToggleExportMenu: {},
  OpenExportMenu: {},
  CloseExportMenu: {},
  QuickAddChapterNote: {},
  DismissImportError: {},
  ColdBackupAction: { action: Schema.Literals(["backup", "pull"]) },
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
    nextBackupAt: Schema.NullOr(Schema.Number),
    error: Schema.NullOr(Schema.String),
  },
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
        nextBackupAt: Schema.NullOr(Schema.Number),
        lastError: Schema.NullOr(Schema.String),
      }),
    ),
    error: Schema.NullOr(Schema.String),
  },
  OpenGraphView: { tab: Schema.Literals(["xrefs", "history"]) },
  CommitDraftInput: { value: Schema.String },
  ToggleCommitDiff: { id: Schema.String },
  SaveCommitSnapshot: {},
  RestoreCommit: { id: Schema.String },
  ImportLeaf: {},
  OpenPasteImport: {},
  ClosePasteImport: {},
  PasteImportInput: { value: Schema.String },
  SubmitPasteImport: {},
  LoadedLeafFile: {
    file: Schema.NullOr(Schema.Struct({ filename: Schema.String, content: Schema.String })),
  },
  SetImportTag: { tag: Schema.String },
  CommitImportMerge: {},
  CommitImportLayer: {},
  CommitImportReplace: {},
  CancelImport: {},
  ToggleLayer: { id: Schema.String },
  RemoveLayer: { id: Schema.String },
  FoldLayerIntoPrimary: { id: Schema.String },
  CopySkillCurl: {},
  CopySkillMd: {},
  // Single-Repo GitHub Sync & IndexedDB vault hydration
  OpenSyncPanel: {},
  VaultHydrated: {
    source: Schema.NullOr(Schema.String),
    layers: Schema.Array(OverlayLayer),
    commits: Schema.Array(StudyCommit),
    oauthEnabled: Schema.Boolean,
    connection: Schema.NullOr(GitHubConnectionInfo),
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
  },
  GitHubStartOAuth: { intent: Schema.Literals(["install", "signin"]) },
  GitHubOAuthFailed: { error: Schema.String },
  GitHubOAuthCompleted: {
    ok: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    repos: Schema.Array(GitHubRepoItem),
    error: Schema.NullOr(Schema.String),
  },
  GitHubToggleTokenForm: {},
  GitHubRepoDraftInput: { value: Schema.String },
  GitHubBranchDraftInput: { value: Schema.String },
  GitHubPathDraftInput: { value: Schema.String },
  GitHubTokenDraftInput: { value: Schema.String },
  GitHubPickRepo: { fullName: Schema.String, branch: Schema.String },
  GitHubConnectSubmit: {},
  GitHubResolveInit: {
    mode: Schema.Literals(["blank", "push_current", "load_remote", "merge_push", "keep_local"]),
  },
  GitHubToggleAutoSync: {},
  StartBlankStudy: {},
  GitHubSyncNow: {},
  GitHubBackgroundPull: {},
  GitHubPushDebounceFired: { rev: Schema.Number, flush: Schema.Boolean },
  GitHubSyncDone: {
    ok: Schema.Boolean,
    offline: Schema.Boolean,
    action: Schema.Literals([
      "connected",
      "needs_init",
      "needs_choice",
      "pulled",
      "pushed",
      "merged",
      "unchanged",
      "error",
    ]),
    source: Schema.NullOr(Schema.String),
    layers: Schema.NullOr(Schema.Array(OverlayLayer)),
    remoteLineCount: Schema.Number,
    connection: Schema.NullOr(GitHubConnectionInfo),
    commits: Schema.Array(GitHubRemoteCommitItem),
    error: Schema.NullOr(Schema.String),
  },
  ToggleRemoteCommitDiff: { sha: Schema.String, parentSha: Schema.NullOr(Schema.String) },
  RemoteCommitDiffLoaded: {
    ok: Schema.Boolean,
    sha: Schema.String,
    currentSource: Schema.String,
    parentSource: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  RestoreRemoteCommit: { sha: Schema.String, shortSha: Schema.String, message: Schema.String },
  RemoteCommitRestored: {
    ok: Schema.Boolean,
    sha: Schema.String,
    shortSha: Schema.String,
    message: Schema.String,
    source: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  },
  GitHubCopyClone: {},
  GitHubDisconnect: {},
  // Reading prefs & async lazy loaders
  SetTranslation: { translation: Schema.Literals(["BSB", "KJV"]) },
  SetV11n: { v11n: Schema.Literals(["eng", "org"]) },
  SetLayout: { layout: Schema.Literals(["paragraph", "vbv"]) },
  SetMarginNotes: { mode: MarginNotesMode },
  ToggleMarginNote: { ref: Schema.String },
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
  OrderedSource: { source: Schema.String, mode: OrderModeSchema, openScript: Schema.Boolean },
  ImportReady: { pending: PendingImport },
  Noop: {},
});
type Msg = typeof Msg.Type;
type AppCmd = Command.Command<Msg | Component.Noop>;

const InlineInputRef = Html.ref("DockInlineInput", "input");
const OmniInputRef = Html.ref("OmniBoxInput", "input");
const OmniRowRef = Html.ref("OmniBoxRow", "div");
const FilterSearchRef = Html.ref("OmniFilterSearchInput", "input");
const ScriptEditorRef = Html.ref("ScriptSourceEditor", "textarea");
const ReaderTopRef = Html.ref("ReaderTopAnchor", "div");
const VerseRef = Html.ref("ReaderVerse", "span");

const QUERY_TARGETS = ["verses", "marks", "xrefs", "notes", "reads", "artifacts", "chapters", "chains"] as const;
const GROUP_BY_FIELDS = ["book", "by", "rel", "tag", "style", "date"] as const;
const QUERY_HAS_VALUES = ["note", "mark", "xref", "read", "ai", "unverified", "backlink", "chain", "any"] as const;
const QUERY_STATUS_VALUES = ["proposed", "accepted", "verified", "rejected"] as const;
const QUERY_SCOPE_VALUES = ["OT", "NT", "DC", "Torah", "Wisdom", "Prophets", "Gospels", "Epistles"] as const;
const CUSTOM_ENUM_SENTINEL = "__interleaf_custom__";

interface EnumClauseSpec {
  readonly field: string;
  readonly op: string;
  readonly prefixLabel: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly customLabel: string | null;
}

interface ArrowClauseSpec {
  readonly lhs: string;
  readonly arrow: "->" | "<->" | "--";
  readonly rhs: string;
  readonly leadingOnly: boolean;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

function buildScopeSelectOptions(extraValues: readonly string[] = []): Array<{ value: string; label: string }> {
  const scopes = new Set<string>(["OT", "NT", "*", ...QUERY_SCOPE_VALUES]);
  for (const ch of LOADED_CHAPTERS) scopes.add(ch.split(".")[0]);
  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const v of scopes) {
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ value: v, label: v === "*" ? "* (any)" : v });
  }
  for (const cur of extraValues) {
    if (!cur) continue;
    const key = cur.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      options.unshift({ value: cur, label: cur === "*" ? "* (any)" : cur });
    }
  }
  return options;
}

function parseArrowClause(clause: string): ArrowClauseSpec | null {
  const trimmed = clause.trim();
  const leadM = /^(<->|->|--)\s*(\*|[A-Za-z0-9.:-]+)$/.exec(trimmed);
  if (leadM) {
    const arrow = leadM[1] as "->" | "<->" | "--";
    const rhs = leadM[2];
    const options = buildScopeSelectOptions([rhs]);
    const rhsMatched = options.find((o) => o.value.toLowerCase() === rhs.toLowerCase())?.value ?? rhs;
    return { lhs: "*", arrow, rhs: rhsMatched, leadingOnly: true, options };
  }
  const m = /^(\*|[A-Za-z0-9.:-]+)\s*(<->|->|--)\s*(\*|[A-Za-z0-9.:-]+)$/.exec(trimmed);
  if (!m) return null;
  const lhs = m[1];
  const arrow = m[2] as "->" | "<->" | "--";
  const rhs = m[3];
  const options = buildScopeSelectOptions([lhs, rhs]);
  const lhsMatched = options.find((o) => o.value.toLowerCase() === lhs.toLowerCase())?.value ?? lhs;
  const rhsMatched = options.find((o) => o.value.toLowerCase() === rhs.toLowerCase())?.value ?? rhs;
  return { lhs: lhsMatched, arrow, rhs: rhsMatched, leadingOnly: false, options };
}

function parseEnumClause(
  clause: string,
  ctx: {
    readonly doc: ParsedDocument;
    readonly allTags: readonly { readonly tag: string; readonly count: number }[];
    readonly allPlans: readonly string[];
    readonly activeActor: string;
  },
): EnumClauseSpec | null {
  const trimmed = clause.trim();
  // Canonical `has` prefix predicates (`has note`, `has no read`, `not has read`) + legacy `has =`/`!=`
  const hasM = /^(not\s+has|has(?:\s+no|\s*=|\s*!=)?)\s+([a-z]+)$/i.exec(trimmed);
  if (hasM) {
    const lead = hasM[1].replace(/\s+/g, " ").toLowerCase();
    const value = hasM[2].trim();
    const prefixLabel =
      lead === "not has" ? "not has" : lead === "has no" || lead === "has !=" ? "has no" : "has";
    const op = prefixLabel === "has no" ? "no" : "";
    const options: Array<{ value: string; label: string }> = QUERY_HAS_VALUES.map((v) => ({ value: v, label: v }));
    const matched = options.find((o) => o.value.toLowerCase() === value.toLowerCase());
    if (!matched) options.unshift({ value, label: value });
    return {
      field: "has",
      op,
      prefixLabel,
      value: matched ? matched.value : value,
      options,
      customLabel: null,
    };
  }

  const m = /^([a-z_]+)\s+(=|!=|in)\s+(.+)$/i.exec(trimmed);
  if (!m) return null;
  const field = m[1].toLowerCase();
  const op = m[2].toLowerCase();
  const value = m[3].trim();
  if (!value || /\s+(?:and|or)\s+/i.test(value) || value.includes("(") || value.includes(")")) {
    return null;
  }

  let rawOptions: Array<{ value: string; label: string }> | null = null;
  let customLabel: string | null = null;

  if (field === "style" && op !== "in") {
    rawOptions = MARK_STYLES.map((s) => ({ value: s, label: s }));
  } else if (field === "status" && op !== "in") {
    rawOptions = QUERY_STATUS_VALUES.map((v) => ({ value: v, label: v }));
  } else if (field === "trusted" && op !== "in") {
    rawOptions = [
      { value: "true", label: "true" },
      { value: "false", label: "false" },
    ];
  } else if (field === "rel" && op !== "in") {
    rawOptions = XREF_RELS.map((r) => ({ value: r, label: r }));
    customLabel = "+ New relation…";
  } else if (field === "tag" && op !== "in") {
    rawOptions = ctx.allTags.map((t) => ({ value: t.tag, label: t.tag }));
    customLabel = "+ New tag…";
  } else if (field === "by" && op !== "in") {
    const actors = new Set<string>([ctx.activeActor, "ai:*", "source:tsk"]);
    for (const a of ctx.doc.artifacts) actors.add(a.blame.by);
    rawOptions = Array.from(actors).map((v) => ({ value: v, label: formatActorDisplay(v) }));
    customLabel = "+ Custom author…";
  } else if (field === "verified" && op !== "in") {
    const verifiers = new Set<string>(["none", ctx.activeActor, "human:*"]);
    for (const a of ctx.doc.artifacts) {
      if (a.blame.verifiedBy) verifiers.add(a.blame.verifiedBy);
    }
    rawOptions = Array.from(verifiers).map((v) => ({
      value: v,
      label: v === "none" ? "unverified" : formatActorDisplay(v),
    }));
    customLabel = "+ Custom verifier…";
  } else if (field === "plan" && op !== "in") {
    const plans = new Set<string>(["Church 2026", ...ctx.allPlans]);
    rawOptions = Array.from(plans).map((p) => {
      const quoted = p.startsWith('"') && p.endsWith('"') ? p : `"${p}"`;
      return { value: quoted, label: p.replace(/^"|"$/g, "") };
    });
    customLabel = "+ New plan…";
  } else if ((field === "ref" || field === "from" || field === "to") && op === "in") {
    const scopes = new Set<string>(QUERY_SCOPE_VALUES);
    for (const ch of LOADED_CHAPTERS) scopes.add(ch.split(".")[0]);
    rawOptions = Array.from(scopes).map((v) => ({ value: v, label: v }));
    customLabel = "+ Custom scope…";
  } else if (field === "strongs" && op !== "in") {
    rawOptions = STRONGS_LEXICON.slice(0, 60).map((s) => ({
      value: s.code,
      label: `${s.code} · ${s.translit}`,
    }));
    const activeEntry = STRONGS_BY_CODE.get(value.toUpperCase());
    if (activeEntry && !rawOptions.some((o) => o.value.toUpperCase() === activeEntry.code)) {
      rawOptions.unshift({
        value: activeEntry.code,
        label: `${activeEntry.code} · ${activeEntry.translit}`,
      });
    }
    customLabel = "+ Custom Strong's…";
  }

  if (!rawOptions) return null;

  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const opt of rawOptions) {
    const key = opt.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(opt);
  }
  const currentKey = value.toLowerCase();
  const matched = options.find((o) => o.value.toLowerCase() === currentKey);
  if (!matched) {
    const cleanLabel =
      field === "by" || field === "verified"
        ? value === "none"
          ? "unverified"
          : formatActorDisplay(value)
        : value.replace(/^"|"$/g, "");
    options.unshift({ value, label: cleanLabel });
  }
  return {
    field,
    op,
    prefixLabel: `${field} ${op}`,
    value: matched ? matched.value : value,
    options,
    customLabel,
  };
}

function replaceClauseInQuery(
  rawQuery: string,
  oldClause: string,
  replacement: string,
): { readonly next: string; readonly insertStart: number } {
  const exactIdx = rawQuery.indexOf(oldClause);
  const idx = exactIdx !== -1 ? exactIdx : rawQuery.toLowerCase().indexOf(oldClause.toLowerCase());
  if (idx === -1) {
    return { next: rawQuery, insertStart: rawQuery.length };
  }
  return {
    next: rawQuery.slice(0, idx) + replacement + rawQuery.slice(idx + oldClause.length),
    insertStart: idx,
  };
}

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
    { id: "t:reads", category: "Find", label: "Reading history", detail: "Dates you actually read passages", action: Msg.OmniSetTarget({ target: "reads" }) },
    { id: "t:artifacts", category: "Find", label: "All artifacts", detail: "Marks, xrefs, notes & reads", action: Msg.OmniSetTarget({ target: "artifacts" }) },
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
    { id: "b:mine", category: "Blame", label: `Mine (${formatActorDisplay(activeActor)})`, detail: `by = ${activeActor}`, action: Msg.OmniToggleClause({ clause: `by = ${activeActor}`, defaultTarget: "artifacts" }) },
    { id: "b:ai", category: "Blame", label: "Unverified AI", detail: "by = ai:* and verified = none", action: Msg.OmniToggleClause({ clause: "by = ai:* and verified = none", defaultTarget: "artifacts" }) },
    { id: "b:verified", category: "Blame", label: "Trusted / verified", detail: "trusted = true", action: Msg.OmniToggleClause({ clause: "trusted = true", defaultTarget: "artifacts" }) },
    { id: "b:tsk", category: "Blame", label: "Treasury of Scripture Knowledge", detail: "by = source:tsk", action: Msg.OmniToggleClause({ clause: "by = source:tsk", defaultTarget: "xrefs" }) },
    // Cross-join & Reading filters
    { id: "h:read", category: "Has", label: "Has been read", detail: "has read", action: Msg.OmniToggleClause({ clause: "has read", defaultTarget: "verses" }) },
    { id: "h:unread", category: "Has", label: "Not yet read", detail: "has no read", action: Msg.OmniToggleClause({ clause: "has no read", defaultTarget: "verses" }) },
    { id: "h:note", category: "Has", label: "Has margin note", detail: "has note", action: Msg.OmniToggleClause({ clause: "has note", defaultTarget: "verses" }) },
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
        label: `${english} · ${s.code}`,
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

const SWATCHES: readonly MarkStyle[] = ["gold", "blue", "green", "pink", "underline"];

const CHAPTERS_BY_BOOK: ReadonlyArray<{
  readonly code: string;
  readonly name: string;
  readonly chapters: readonly { readonly ref: string; readonly num: number }[];
}> = (() => {
  const map = new Map<string, Array<{ ref: string; num: number }>>();
  for (const ch of LOADED_CHAPTERS) {
    const [code, numStr] = ch.split(".");
    const list = map.get(code) ?? [];
    list.push({ ref: ch, num: Number(numStr) });
    map.set(code, list);
  }
  return Array.from(map.entries()).map(([code, chapters]) => ({
    code,
    name: BOOK_BY_CODE.get(code)?.name ?? code,
    chapters,
  }));
})();

let lastScrollAppendCheckMs = 0;
let lastScrollCheckMs = 0;

/**
 * Pull-to-load previous chapter gesture (mobile pull-to-refresh + desktop top-edge wheel overscroll).
 * Animates `.prev-chapter-wrap` and `.book-main` via CSS variables at 60fps without VDOM churn,
 * and emits `Msg.PrependPrevChapter()` once released past threshold.
 */
const pullPrevChapterStream: Stream.Stream<Msg> = Stream.callback<Msg>(
  Effect.fnUntraced(function* (queue) {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const PULL_READY_PX = 40;
    const PULL_MAX_PX = 68;
    const WHEEL_TRIGGER_PX = 150;
    const COOLDOWN_MS = 750;

    let touchActive = false;
    let pulling = false;
    let ready = false;
    let startY = 0;
    let startX = 0;
    let wheelAccum = 0;
    let wheelTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTriggerMs = 0;

    const isInsideOverlayOrScrollable = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          ".omni-backdrop, .omni-modal, .script-drawer, .popover-card, .passage-modal-backdrop, .passage-modal, .selection-dock, .share-backdrop, .share-modal, input, textarea, select",
        ),
      );
    };

    const setPullVisual = (pullPx: number, state: "idle" | "pulling" | "ready", dragging: boolean) => {
      const wrap = document.querySelector<HTMLElement>(".prev-chapter-wrap");
      const main = document.querySelector<HTMLElement>(".book-main");
      if (wrap) {
        wrap.dataset.pullState = state;
        wrap.style.setProperty("--pull-y", `${pullPx.toFixed(1)}px`);
      }
      if (main) {
        main.classList.toggle("is-pulling", dragging);
        main.style.setProperty("--reader-pull", `${(pullPx * 0.45).toFixed(1)}px`);
      }
    };

    const resetVisual = () => {
      pulling = false;
      ready = false;
      setPullVisual(0, "idle", false);
    };

    const triggerPrev = () => {
      const now = performance.now();
      if (now - lastTriggerMs < COOLDOWN_MS) return;
      lastTriggerMs = now;
      Queue.offerUnsafe(queue, Msg.PrependPrevChapter());
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (window.scrollY > 2) return;
      if (isInsideOverlayOrScrollable(e.target)) return;
      touchActive = true;
      pulling = false;
      ready = false;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!touchActive || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (!pulling) {
        if (dy <= 4 || dx > dy || window.scrollY > 2) {
          if (dy < -4 || dx > 12) touchActive = false;
          return;
        }
        if (dy > 8) pulling = true;
        else return;
      }
      if (dy <= 0) {
        setPullVisual(0, "idle", true);
        ready = false;
        return;
      }
      if (e.cancelable) e.preventDefault();
      const pull = Math.min(PULL_MAX_PX, Math.pow(dy, 0.84) * 1.45);
      const nextReady = pull >= PULL_READY_PX;
      if (nextReady && !ready && typeof navigator !== "undefined" && "vibrate" in navigator) {
        try {
          navigator.vibrate(10);
        } catch {
          // Ignore unsupported haptic calls
        }
      }
      ready = nextReady;
      setPullVisual(pull, ready ? "ready" : "pulling", true);
    };

    const onTouchEnd = () => {
      if (!touchActive) return;
      const shouldFire = pulling && ready;
      touchActive = false;
      resetVisual();
      if (shouldFire) triggerPrev();
    };

    const onTouchCancel = () => {
      if (!touchActive) return;
      touchActive = false;
      resetVisual();
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (window.scrollY > 1 || e.deltaY >= 0) {
        if (wheelAccum > 0) {
          wheelAccum = 0;
          if (wheelTimer !== null) {
            clearTimeout(wheelTimer);
            wheelTimer = null;
          }
          resetVisual();
        }
        return;
      }
      if (isInsideOverlayOrScrollable(e.target)) return;
      const now = performance.now();
      if (now - lastTriggerMs < COOLDOWN_MS) return;

      wheelAccum = Math.min(WHEEL_TRIGGER_PX * 1.2, wheelAccum + Math.min(48, -e.deltaY));
      const ratio = Math.min(1, wheelAccum / WHEEL_TRIGGER_PX);
      const pull = ratio * PULL_READY_PX;
      setPullVisual(pull, ratio >= 1 ? "ready" : "pulling", false);

      if (wheelTimer !== null) clearTimeout(wheelTimer);
      if (wheelAccum >= WHEEL_TRIGGER_PX) {
        wheelAccum = 0;
        resetVisual();
        triggerPrev();
        return;
      }
      wheelTimer = setTimeout(() => {
        wheelAccum = 0;
        wheelTimer = null;
        resetVisual();
      }, 240);
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        window.addEventListener("touchstart", onTouchStart, { passive: true });
        window.addEventListener("touchmove", onTouchMove, { passive: false });
        window.addEventListener("touchend", onTouchEnd, { passive: true });
        window.addEventListener("touchcancel", onTouchCancel, { passive: true });
        window.addEventListener("wheel", onWheel, { passive: true });
      }),
      () =>
        Effect.sync(() => {
          window.removeEventListener("touchstart", onTouchStart);
          window.removeEventListener("touchmove", onTouchMove);
          window.removeEventListener("touchend", onTouchEnd);
          window.removeEventListener("touchcancel", onTouchCancel);
          window.removeEventListener("wheel", onWheel);
          if (wheelTimer !== null) clearTimeout(wheelTimer);
          resetVisual();
        }),
    );
  }),
);
function checkScrollPosition(
  currentChapter: string,
  navElevated: boolean,
  navShowTitle: boolean,
): Msg | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;

  const elevated = window.scrollY > 6;
  const sections = document.querySelectorAll<HTMLElement>(".chapter-section[data-chapter]");
  let active = currentChapter;
  let activeSectionEl: HTMLElement | null = null;
  for (const el of sections) {
    const rect = el.getBoundingClientRect();
    if (rect.top <= window.innerHeight * 0.25 && rect.bottom > 60) {
      active = el.dataset.chapter ?? active;
      activeSectionEl = el;
    } else if (!activeSectionEl && el.dataset.chapter === active) {
      activeSectionEl = el;
    }
  }
  if (!activeSectionEl) {
    for (const el of sections) {
      if (el.dataset.chapter === active) {
        activeSectionEl = el;
        break;
      }
    }
  }

  const navEl = document.querySelector<HTMLElement>(".top-nav");
  const navBottom = navEl ? navEl.getBoundingClientRect().bottom : 56;
  const activeHeading = activeSectionEl?.querySelector<HTMLElement>(".chapter-heading");
  const showTitle = activeHeading
    ? (() => {
        const hRect = activeHeading.getBoundingClientRect();
        return hRect.bottom <= navBottom + 4 || hRect.top >= window.innerHeight;
      })()
    : elevated;

  if (active !== currentChapter || elevated !== navElevated || showTitle !== navShowTitle) {
    return Msg.ScrollViewportChanged({ chapter: active, elevated, showTitle });
  }

  const now = performance.now();
  if (now - lastScrollAppendCheckMs < 120) return undefined;
  lastScrollAppendCheckMs = now;

  const remaining = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
  if (remaining < 600) {
    return Msg.AppendNextChapter();
  }
  return undefined;
}

function icon(h: Html.H<Msg>, d: string, size = 16) {
  return h.svg
    .class("ico")
    .attrs({
      viewBox: "0 0 256 256",
      width: String(size),
      height: String(size),
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .children(h.path.attrs({ d }));
}

function interleafBrandIcon(h: Html.H<Msg>, size = 18) {
  return h.svg
    .class("ico")
    .attrs({
      viewBox: "0 0 32 32",
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
    })
    .children(
      h.rect.attrs({
        x: "4.5",
        y: "4.5",
        width: "23",
        height: "23",
        stroke: "currentColor",
        "stroke-width": "1.9",
      }),
      h.line.attrs({
        x1: "16",
        y1: "4.5",
        x2: "16",
        y2: "27.5",
        stroke: "currentColor",
        "stroke-width": "1.35",
        opacity: "0.78",
      }),
      h.line.attrs({
        x1: "4.5",
        y1: "16",
        x2: "27.5",
        y2: "16",
        stroke: "currentColor",
        "stroke-width": "1.35",
        opacity: "0.78",
      }),
      h.line.attrs({
        x1: "4.5",
        y1: "4.5",
        x2: "27.5",
        y2: "27.5",
        stroke: "currentColor",
        "stroke-width": "1.2",
        opacity: "0.62",
      }),
      h.line.attrs({
        x1: "27.5",
        y1: "4.5",
        x2: "4.5",
        y2: "27.5",
        stroke: "currentColor",
        "stroke-width": "1.2",
        opacity: "0.62",
      }),
    );
}

function bookOpenIcon(h: Html.H<Msg>, size = 16) {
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

const I = {
  caret:
    "M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z",
  caretUp:
    "M213.66,165.66a8,8,0,0,1-11.32,0L128,91.31,53.66,165.66a8,8,0,0,1-11.32-11.32l80-80a8,8,0,0,1,11.32,0l80,80A8,8,0,0,1,213.66,165.66Z",
  search:
    "M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z",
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
  sparkles:
    "M197.58,129.06l-51.61-19-19-51.65a15.92,15.92,0,0,0-29.88,0L78.07,110l-51.65,19a15.92,15.92,0,0,0,0,29.88L78,178l19,51.62a15.92,15.92,0,0,0,29.88,0l19-51.61,51.65-19a15.92,15.92,0,0,0,0-29.88ZM140.39,163a15.87,15.87,0,0,0-9.43,9.43l-19,51.46L93,172.39A15.87,15.87,0,0,0,83.61,163h0L32.15,144l51.46-19A15.87,15.87,0,0,0,93,115.61l19-51.46,19,51.46a15.87,15.87,0,0,0,9.43,9.43l51.46,19ZM144,40a8,8,0,0,1,8-8h16V16a8,8,0,0,1,16,0V32h16a8,8,0,0,1,0,16H184V64a8,8,0,0,1-16,0V48H152A8,8,0,0,1,144,40ZM248,88a8,8,0,0,1-8,8h-8v8a8,8,0,0,1-16,0V96h-8a8,8,0,0,1,0-16h8V72a8,8,0,0,1,16,0v8h8A8,8,0,0,1,248,88Z",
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
  copy:
    "M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z",
  refresh:
    "M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z",
  history:
    "M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z",
  graph:
    "M200,152a31.84,31.84,0,0,0-19.53,6.68l-23.11-18A31.65,31.65,0,0,0,160,128c0-.74,0-1.48-.08-2.21l13.23-4.41A32,32,0,1,0,168,104c0,.74,0,1.48.08,2.21l-13.23,4.41A32,32,0,0,0,128,96a32.59,32.59,0,0,0-5.27.44L115.89,81A32,32,0,1,0,96,88a32.59,32.59,0,0,0,5.27-.44l6.84,15.4A31.92,31.92,0,0,0,96,128a31.65,31.65,0,0,0,2.64,12.7l-23.11,18A32,32,0,1,0,88,184a31.65,31.65,0,0,0-2.64-12.7l23.11-18a31.86,31.86,0,0,0,39.06,0l23.11,18A32,32,0,1,0,200,152Zm0-64a16,16,0,1,1-16,16A16,16,0,0,1,200,88ZM80,56A16,16,0,1,1,96,72,16,16,0,0,1,80,56ZM56,200a16,16,0,1,1,16-16A16,16,0,0,1,56,200Zm72-56a16,16,0,1,1,16-16A16,16,0,0,1,128,144Zm72,56a16,16,0,1,1,16-16A16,16,0,0,1,200,200Z",
  sortAsc:
    "M128,128a8,8,0,0,1-8,8H48a8,8,0,0,1,0-16h72A8,8,0,0,1,128,128ZM48,72H184a8,8,0,0,0,0-16H48a8,8,0,0,0,0,16Zm56,112H48a8,8,0,0,0,0,16h56a8,8,0,0,0,0-16Zm125.66-21.66a8,8,0,0,0-11.32,0L192,188.69V112a8,8,0,0,0-16,0v76.69l-26.34-26.35a8,8,0,0,0-11.32,11.32l40,40a8,8,0,0,0,11.32,0l40-40A8,8,0,0,0,229.66,162.34Z",
  diff:
    "M208,160.8V112a40,40,0,0,0-40-40H147.31l18.35-18.34a8,8,0,0,0-11.32-11.32l-32,32a8,8,0,0,0,0,11.32l32,32a8,8,0,0,0,11.32-11.32L147.31,88H168a24,24,0,0,1,24,24v48.8a32,32,0,1,0,16,0ZM200,208a16,16,0,1,1,16-16A16,16,0,0,1,200,208Zm-66.34-29.66a8,8,0,0,1,0,11.32l-32,32a8,8,0,0,1-11.32-11.32L108.69,192H88a40,40,0,0,1-40-40V95.2a32,32,0,1,1,16,0V152a24,24,0,0,0,24,24h20.69L90.34,157.66a8,8,0,0,1,11.32-11.32ZM40,64A16,16,0,1,0,56,48,16,16,0,0,0,40,64Z",
  layout:
    "M208,136H48a16,16,0,0,0-16,16v40a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V152A16,16,0,0,0,208,136Zm0,56H48V152H208v40Zm0-144H48A16,16,0,0,0,32,64v40a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V64A16,16,0,0,0,208,48Zm0,56H48V64H208v40Z",
  prose:
    "M32,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H40A8,8,0,0,1,32,64Zm8,48H168a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16Zm176,32H40a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm-48,40H40a8,8,0,0,0,0,16H168a8,8,0,0,0,0-16Z",
  tag:
    "M243.31,136,144,36.69A15.86,15.86,0,0,0,132.69,32H40a8,8,0,0,0-8,8v92.69A15.86,15.86,0,0,0,36.69,144L136,243.31a16,16,0,0,0,22.63,0l84.68-84.68a16,16,0,0,0,0-22.63Zm-96,96L48,132.69V48h84.69L232,147.31ZM96,84A12,12,0,1,1,84,72,12,12,0,0,1,96,84Z",
  plus:
    "M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z",
  play:
    "M232.4,114.49,88.32,26.35a16,16,0,0,0-16.2-.3A15.86,15.86,0,0,0,64,39.87V216.13A15.94,15.94,0,0,0,80,232a16.07,16.07,0,0,0,8.36-2.35L232.4,141.51a15.81,15.81,0,0,0,0-27ZM80,215.94V40l143.83,88Z",
  hash:
    "M216,152H168.18l11.2-48H224a8,8,0,0,0,0-16H183.11l10.68-45.82a8,8,0,1,0-15.58-3.64L166.69,88H118.18l10.68-45.82a8,8,0,1,0-15.58-3.64L101.76,88H48a8,8,0,0,0,0,16H98l-11.2,48H32a8,8,0,0,0,0,16H83.11L72.43,213.82a8,8,0,0,0,6,9.61,7.8,7.8,0,0,0,1.81.21,8,8,0,0,0,7.78-6.18L99.54,168h48.51l-10.68,45.82a8,8,0,0,0,6,9.61,7.8,7.8,0,0,0,1.81.21,8,8,0,0,0,7.78-6.18L164.45,168H216a8,8,0,0,0,0-16Zm-64.22,0H103.27l11.2-48H163Z",
  textAa:
    "M143.52,188.78l-56-136a8,8,0,0,0-14.8,0l-56,136a8,8,0,1,0,14.8,6.08L45.93,160h68.38l14.41,34.86a8,8,0,0,0,14.8-6.08ZM52.52,144,80.12,77l27.6,67ZM240,120v72a8,8,0,0,1-16,0v-5.73A40.12,40.12,0,0,1,196,198c-22.06,0-40-15.25-40-34s17.94-34,40-34a41.91,41.91,0,0,1,28,10.52V120c0-11-12.56-20-28-20a33.22,33.22,0,0,0-22.49,8.46,8,8,0,1,1-11-11.6A49.36,49.36,0,0,1,196,84C220.26,84,240,100.15,240,120Zm-16,44c0-9.93-12.56-18-28-18s-28,8.07-28,18,12.56,18,28,18S224,173.93,224,164Z",
  link:
    "M165.66,90.34a8,8,0,0,1,0,11.32l-64,64a8,8,0,0,1-11.32-11.32l64-64A8,8,0,0,1,165.66,90.34ZM215.6,40.4a56,56,0,0,0-79.2,0L106.34,70.45a8,8,0,0,0,11.32,11.32l30.06-30a40,40,0,0,1,56.57,56.56l-30.07,30.06a8,8,0,0,0,11.31,11.32L215.6,119.6a56,56,0,0,0,0-79.2ZM138.34,174.22l-30.06,30.06a40,40,0,1,1-56.56-56.57l30.05-30.05a8,8,0,0,0-11.32-11.32L40.4,136.4a56,56,0,0,0,79.2,79.2l30.06-30.07a8,8,0,0,0-11.32-11.31Z",
  fileText:
    "M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z",
} as const;

type IconName = keyof typeof I;

const STRONGS_WORD_PATTERNS: Readonly<Record<string, RegExp>> = {
  G5485: /\bgrace\b/gi,
  G4102: /\b(?:faith|faithful|believe|believes|believed|believeth)\b/gi,
  G4151: /\bspirit\b/gi,
  G26: /\b(?:love|loved|loveth)\b/gi,
  G1343: /\b(?:righteous|righteousness|justified|justifies)\b/gi,
  G2631: /\bcondemnation\b/gi,
  G3056: /\bword\b/gi,
  G5206: /\b(?:adoption|sonship)\b/gi,
  G5: /\babba\b/gi,
  H2617: /\b(?:loving devotion|lovingkindness|mercy|steadfast love|unfailing love)\b/gi,
  H2233: /\b(?:offspring|seed)\b/gi,
  H7307: /\bspirit\b/gi,
  H5771: /\b(?:iniquity|iniquities)\b/gi,
  H7965: /\bpeace\b/gi,
};

function isUnverifiedAi(b: Blame): boolean {
  return (b.actorKind === "ai" || b.status === "proposed") && !b.verifiedBy;
}

const MAX_INITIAL_SPAN_CHAPTERS = 5;

function initialStreamFor(chapter: string, endChapter?: string | null): string[] {
  const out = [chapter];
  if (!endChapter || endChapter === chapter) return out;
  let cur: string | null = chapter;
  while (cur && cur !== endChapter && out.length < MAX_INITIAL_SPAN_CHAPTERS) {
    cur = nextLoadedChapter(cur);
    if (cur) out.push(cur);
  }
  return out;
}

function parseUrlTranslationParam(params: URLSearchParams): Translation | null {
  const raw = (params.get("v") ?? params.get("tr") ?? "").trim().toUpperCase();
  if (raw === "BSB" || raw === "KJV") return raw;
  return null;
}

function activeSelection(model: Model): { readonly canonical: string; readonly verses: readonly string[]; readonly isChapterOrBook: boolean } | null {
  if (!model.selAnchor) return null;
  const p = parseRef(model.selAnchor);
  if (p && p.verseStart === null) {
    return { canonical: p.canonical, verses: [], isChapterOrBook: true };
  }
  const range = buildVerseRange(model.selAnchor, model.selFocus ?? model.selAnchor);
  return { canonical: range.canonical, verses: range.verses, isChapterOrBook: false };
}

function translitToTag(translit: string): string {
  const slug = translit
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return slug ? `#${slug}` : "";
}

function describeQuickRule(
  draft: QuickRuleDraft,
  selCanonical: string,
  translation: Translation,
): {
  readonly name: string;
  readonly where: string;
  readonly tags: readonly string[];
  readonly matchCount: number;
  readonly bookCode: string | null;
  readonly bookLabel: string | null;
  readonly chapterRef: string | null;
  readonly chapterLabel: string | null;
  readonly labelText: string;
  readonly glossText: string | null;
} | null {
  const parsed = parseRef(selCanonical);
  const bookCode = parsed?.book ?? null;
  const bookLabel = bookCode ? BOOK_BY_CODE.get(bookCode)?.name ?? bookCode : null;
  const chapterRef = parsed && parsed.chapter !== null ? `${parsed.book}.${parsed.chapter}` : null;
  const chapterLabel = chapterRef ? humanRefLabel(chapterRef) : null;

  const scopeClause =
    draft.scope === "chapter" && chapterRef
      ? `ref in ${chapterRef}`
      : draft.scope === "book" && bookCode
        ? `ref in ${bookCode}`
        : "";
  const scopeSuffix =
    draft.scope === "chapter" && chapterLabel
      ? ` in ${chapterLabel}`
      : draft.scope === "book" && bookLabel
        ? ` in ${bookLabel}`
        : "";

  const matchesScope = (v: VerseEntry): boolean => {
    if (draft.scope === "chapter" && parsed && parsed.chapter !== null) {
      return v.book === parsed.book && v.chapter === parsed.chapter;
    }
    if (draft.scope === "book" && bookCode) {
      return v.book === bookCode;
    }
    return true;
  };

  if (draft.mode === "strongs" && draft.strongsCode) {
    const code = draft.strongsCode.toUpperCase();
    const entry = STRONGS_BY_CODE.get(code);
    const primaryGloss = entry ? entry.gloss.split(",")[0]?.trim() ?? entry.gloss : code;
    const capGloss = primaryGloss.charAt(0).toUpperCase() + primaryGloss.slice(1);
    const coreClause = `strongs = ${code}`;
    const where = scopeClause ? `${scopeClause} and ${coreClause}` : coreClause;
    const tag = entry ? translitToTag(entry.translit) : "";
    const matchCount = demoStudyProvider.verses.filter(
      (v) => matchesScope(v) && v.strongs.includes(code),
    ).length;
    return {
      name: `${capGloss} (${code})${scopeSuffix}`,
      where,
      tags: tag ? [tag] : [],
      matchCount,
      bookCode,
      bookLabel,
      chapterRef,
      chapterLabel,
      labelText: entry ? `${code} ${entry.lemma} (${entry.translit})` : code,
      glossText: entry?.gloss ?? null,
    };
  }

  if (draft.phrase) {
    const clean = draft.phrase.trim().replace(/"/g, "'");
    if (!clean) return null;
    const coreClause = `text ~ "${clean}"`;
    const where = scopeClause ? `${scopeClause} and ${coreClause}` : coreClause;
    const needle = clean.toLowerCase();
    const matchCount = demoStudyProvider.verses.filter(
      (v) => matchesScope(v) && (v.text[translation] ?? "").toLowerCase().includes(needle),
    ).length;
    return {
      name: `"${clean}"${scopeSuffix}`,
      where,
      tags: [],
      matchCount,
      bookCode,
      bookLabel,
      chapterRef,
      chapterLabel,
      labelText: `“${clean}”`,
      glossText: null,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Unified ⌘K Omnibox Resolver (grab-bcv jumper + chapters + queries + actions)
// ---------------------------------------------------------------------------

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
  readonly subtitle?: string;
  readonly contextHint?: { readonly label: string; readonly text: string; readonly isAi?: boolean };
  readonly groupKey?: string;
  readonly strongs?: readonly string[];
  readonly blame?: Blame;
  readonly sourceLine?: number;
  readonly sourceFile?: string;
  readonly action: Msg;
}

function extractPositiveHasKinds(query: string): readonly string[] {
  const out: string[] = [];
  const re = /(?:^|\b(?:where|and|or)\s+|\(\s*)(not\s+)?has\s+(?:(no|!=|not\s+in)\s+|(?:=|in)\s+)?(?:\(([^)]+)\)|([a-z]+))/gi;
  for (const m of query.matchAll(re)) {
    if (m[1] || m[2]) continue; // skip negated `not has`, `has no`, `has !=`, `has not in`
    const vals = m[3] ? m[3].split(",").map((s) => s.trim().toLowerCase()) : [m[4].toLowerCase()];
    for (const v of vals) {
      if (v && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

function buildVerseContextHint(
  verseRef: string,
  hasKinds: readonly string[],
  artifacts: readonly Artifact[],
  chains: readonly ChainDef[],
): { readonly label: string; readonly text: string; readonly isAi?: boolean } | undefined {
  if (hasKinds.length === 0) return undefined;
  const overlaps = (a: string, b: string) => refInScope(a, b) || refInScope(b, a);
  for (const want of hasKinds) {
    if (want === "note") {
      const n = artifacts.find((a) => a.kind === "note" && overlaps(verseRef, a.ref));
      if (n && n.kind === "note") {
        const firstLine = n.text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? n.text.trim();
        const isAi = isUnverifiedAi(n.blame);
        return { label: isAi ? "proposed note" : "note", text: firstLine, isAi };
      }
    } else if (want === "mark" || want === "highlight") {
      const mk = artifacts.find((a) => a.kind === "mark" && overlaps(verseRef, a.ref));
      if (mk && mk.kind === "mark") {
        const isAi = isUnverifiedAi(mk.blame);
        return {
          label: isAi ? "proposed mark" : "mark",
          text: mk.quote ? `${mk.style} · "${mk.quote}"` : mk.style,
          isAi,
        };
      }
    } else if (want === "xref") {
      const xr = artifacts.find(
        (a) =>
          a.kind === "xref" &&
          (overlaps(verseRef, a.from) || (a.bidirectional && overlaps(verseRef, a.to))),
      );
      if (xr && xr.kind === "xref") {
        const isAi = isUnverifiedAi(xr.blame);
        const targetRef = overlaps(verseRef, xr.from) ? xr.to : xr.from;
        return {
          label: isAi ? "proposed xref" : "xref",
          text: `${xr.bidirectional ? "↔" : "→"} ${humanRefLabel(targetRef)} · ${xr.rel}`,
          isAi,
        };
      }
    } else if (want === "read") {
      const reads = artifacts.filter((a) => a.kind === "read" && overlaps(verseRef, a.ref));
      const latest = reads.sort((a, b) => (b.kind === "read" ? b.date : "").localeCompare(a.kind === "read" ? a.date : ""))[0];
      if (latest && latest.kind === "read") {
        return {
          label: "read",
          text: latest.plan ? `${latest.date} · ${latest.plan}` : latest.date,
        };
      }
    } else if (want === "ai" || want === "unverified") {
      const a = artifacts.find((art) => {
        const touches =
          art.kind === "xref"
            ? overlaps(verseRef, art.from) || (art.bidirectional && overlaps(verseRef, art.to))
            : overlaps(verseRef, art.ref);
        if (!touches || art.blame.actorKind !== "ai") return false;
        return want === "unverified" ? !art.blame.verifiedBy : true;
      });
      if (a) {
        const isAi = isUnverifiedAi(a.blame);
        const summary =
          a.kind === "note"
            ? a.text.split(/\r?\n/)[0]?.trim() ?? a.text
            : a.kind === "xref"
              ? `${a.bidirectional ? "↔" : "→"} ${humanRefLabel(a.to)} (${a.rel})`
              : a.kind === "mark"
                ? a.quote ? `${a.style} · "${a.quote}"` : a.style
                : a.date;
        return { label: isAi ? `proposed ${a.kind}` : a.kind, text: summary, isAi };
      }
    } else if (want === "chain") {
      const ch = chains.find((c) => c.refs.some((r) => overlaps(verseRef, r)));
      if (ch) return { label: "chain", text: ch.name };
    }
  }
  return undefined;
}

function cleanStrongsGloss(gloss: string, fallback = ""): string {
  const parts = gloss
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !/^v{2,}$/i.test(p));
  return parts.length > 0 ? parts.join(", ") : fallback;
}

function makeKwicSnippet(text: string, spec: OmniHighlightSpec | null, maxChars = 116): string {
  if (!spec || text.length <= maxChars) return text;
  const lower = text.toLowerCase();
  let matchIdx = -1;
  for (const p of spec.phrases) {
    const idx = lower.indexOf(p.toLowerCase());
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) matchIdx = idx;
  }
  if (matchIdx === -1) {
    for (const t of spec.terms) {
      const idx = lower.indexOf(t.toLowerCase());
      if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) matchIdx = idx;
    }
  }
  if (matchIdx === -1 || matchIdx <= 42) return text;
  let start = Math.max(0, matchIdx - 34);
  if (start > 0) {
    const nextSpace = text.indexOf(" ", start);
    if (nextSpace !== -1 && nextSpace < matchIdx - 4) start = nextSpace + 1;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start)}`;
}

const PRIMARY_FILE_NAME = "primary.leaf";

function isPrimaryFile(sourceFile?: string): boolean {
  return !sourceFile || sourceFile === PRIMARY_FILE_NAME;
}

interface DerivedWorkspace {
  readonly primaryDoc: ParsedDocument;
  readonly doc: ParsedDocument;
  readonly computedMarks: readonly MarkArtifact[];
  readonly allMarks: readonly MarkArtifact[];
  readonly allXrefs: readonly XrefArtifact[];
  readonly allNotes: readonly NoteArtifact[];
  readonly allTags: readonly { readonly tag: string; readonly count: number }[];
  readonly allPlans: readonly string[];
  readonly marksByVerse: ReadonlyMap<string, MarkArtifact[]>;
  readonly xrefsByVerse: ReadonlyMap<string, XrefArtifact[]>;
  readonly incomingXrefsByVerse: ReadonlyMap<string, XrefArtifact[]>;
  readonly notesByVerse: ReadonlyMap<string, NoteArtifact[]>;
  readonly chapterNotesByChapter: ReadonlyMap<string, NoteArtifact[]>;
  readonly bookNotesByBook: ReadonlyMap<string, NoteArtifact[]>;
  readonly errorCount: number;
  readonly queryCompleteCtx: QueryCompleteContext;
}

let cachedWsKey: {
  source: string;
  layers: readonly OverlayLayer[];
  translation: Translation;
  provRev: number;
  hasTools: boolean;
} | null = null;
let cachedWsVal: DerivedWorkspace | null = null;

function getDerivedWorkspace(
  source: string,
  layers: readonly OverlayLayer[],
  translation: Translation,
): DerivedWorkspace {
  const provRev = getProviderRevision();
  const tools = getStudyTools();
  const hasTools = tools !== null;
  if (
    cachedWsVal &&
    cachedWsKey &&
    cachedWsKey.source === source &&
    cachedWsKey.layers === layers &&
    cachedWsKey.translation === translation &&
    cachedWsKey.provRev === provRev &&
    cachedWsKey.hasTools === hasTools
  ) {
    return cachedWsVal;
  }

  const primaryDoc = parseDocument(source);
  const activeLayers = layers.filter((l) => l.enabled);
  const baseDoc =
    activeLayers.length > 0 && tools
      ? tools.mergeDocuments([
          { name: PRIMARY_FILE_NAME, source },
          ...activeLayers.map((l) => ({ name: l.name, source: l.source })),
        ])
      : primaryDoc;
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
  if (primaryDoc.header.by) actorsSet.add(primaryDoc.header.by);
  for (const a of primaryDoc.artifacts) {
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
  for (const x of allXrefs) {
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

  cachedWsKey = { source, layers, translation, provRev, hasTools };
  cachedWsVal = {
    primaryDoc,
    doc,
    computedMarks,
    allMarks,
    allXrefs,
    allNotes,
    allTags,
    allPlans,
    marksByVerse,
    xrefsByVerse,
    incomingXrefsByVerse,
    notesByVerse,
    chapterNotesByChapter,
    bookNotesByBook,
    errorCount,
    queryCompleteCtx,
  };
  return cachedWsVal;
}

let cachedScriptTokSource = "";
let cachedScriptTokTools: StudyTools | null = null;
let cachedScriptTokens: ReadonlyArray<readonly HighlightToken[]> = [];

function getCachedScriptTokens(text: string, tools: StudyTools | null): ReadonlyArray<readonly HighlightToken[]> {
  if (text === cachedScriptTokSource && tools === cachedScriptTokTools) {
    return cachedScriptTokens;
  }
  cachedScriptTokSource = text;
  cachedScriptTokTools = tools;
  cachedScriptTokens = tools
    ? tools.tokenizeScript(text)
    : text.split(/\r?\n/).map((line) => (line ? [{ kind: "plain" as const, text: line }] : []));
  return cachedScriptTokens;
}

let cachedGuideKey = "";
let cachedGuideVal: readonly GuidedDiagnostic[] = [];

function getCachedGuidedDiagnostics(
  source: string,
  primaryDoc: ParsedDocument,
  activeLine: number | undefined,
  currentChapter: string,
  todayIso: string,
  activeActor: string,
  tools: StudyTools | null,
): readonly GuidedDiagnostic[] {
  if (!tools || primaryDoc.diagnostics.length === 0) return [];
  const key = `${source.length}:${activeLine ?? -1}:${currentChapter}:${todayIso}:${activeActor}:${primaryDoc.diagnostics.length}:${source}`;
  if (key === cachedGuideKey) return cachedGuideVal;
  cachedGuideKey = key;
  cachedGuideVal = tools.guideDocumentDiagnostics(source, primaryDoc.diagnostics, {
    activeLine,
    currentChapter,
    todayIso,
    activeActor,
  });
  return cachedGuideVal;
}

interface OmniEntriesResult {
  readonly entries: readonly OmniEntry[];
  readonly queryGuide: GuidedQuery | null;
  readonly isGrouped: boolean;
  readonly resultCount: number;
  readonly isEmpty: boolean;
}

let cachedOmniEntriesKey = "";
let cachedOmniEntriesTools: StudyTools | null = null;
let cachedOmniEntriesSource = "";
let cachedOmniEntriesLayers: Model["layers"] | null = null;
let cachedOmniEntriesKeybindings: Model["keybindings"] | null = null;
let cachedOmniEntriesVal: OmniEntriesResult | null = null;

let warmSearchScheduled = false;
function scheduleWarmSearchIndexes(translation: Translation): void {
  if (warmSearchScheduled || typeof window === "undefined") return;
  const tools = getStudyTools();
  if (!tools || demoStudyProvider.verses.length === 0) return;
  warmSearchScheduled = true;
  const run = () => {
    warmSearchScheduled = false;
    const t = getStudyTools();
    if (t) t.warmSearchIndexes(demoStudyProvider, translation);
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 250 });
  } else {
    window.setTimeout(run, 16);
  }
}

function getCachedOmniEntries(model: Model): OmniEntriesResult {
  const tools = getStudyTools();
  const firstVis = model.visibleChapters[0] ?? "";
  const lastVis = model.visibleChapters[model.visibleChapters.length - 1] ?? "";
  const key = [
    model.omniInput,
    model.translation,
    model.dataRev,
    demoStudyProvider.verses.length,
    demoStudyProvider.strongsLexicon.length,
    model.currentChapter,
    firstVis,
    lastVis,
    model.theme,
    model.layout,
    model.marginNotes,
    model.font,
    model.viewV11n,
    model.accountUserId ?? "",
    model.accountUserName ?? "",
    model.ghOwner,
    model.ghRepo,
    model.ghPath,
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
  if (!value.trim() || !tools) return [];
  const actor = activeHumanActor(model);
  const key = `${value}\u0001${cursor}\u0001${model.translation}\u0001${demoStudyProvider.verses.length}\u0001${demoStudyProvider.strongsLexicon.length}\u0001${actor}`;
  if (
    cachedOmniAcKey === key &&
    cachedOmniAcTools === tools &&
    cachedOmniAcSource === model.source &&
    cachedOmniAcLayers === model.layers
  ) {
    return cachedOmniAcVal;
  }
  const ws = getDerivedWorkspace(model.source, model.layers, model.translation);
  cachedOmniAcVal = tools.completeQuery(value, cursor, demoStudyProvider, withActiveActor(ws.queryCompleteCtx, actor));
  cachedOmniAcKey = key;
  cachedOmniAcTools = tools;
  cachedOmniAcSource = model.source;
  cachedOmniAcLayers = model.layers;
  return cachedOmniAcVal;
}

function buildOmniEntries(model: Model): OmniEntriesResult {
  return getCachedOmniEntries(model);
}

function computeOmniEntries(model: Model): OmniEntriesResult {
  const ws = getDerivedWorkspace(model.source, model.layers, model.translation);
  const { doc, computedMarks, allTags } = ws;
  const tools = getStudyTools();
  const raw = model.omniInput.trim();
  const lower = raw.toLowerCase();
  const entries: OmniEntry[] = [];

  const nextTr: Translation = model.translation === "BSB" ? "KJV" : "BSB";
  const trKey = formatShortcutCombo(resolveShortcutCombo("translation", model.keybindings));
  const scriptKey = formatShortcutCombo(resolveShortcutCombo("script", model.keybindings));
  const shortcutsKey = formatShortcutCombo(resolveShortcutCombo("shortcuts", model.keybindings));
  const themeKey = formatShortcutCombo(resolveShortcutCombo("theme", model.keybindings));
  const displayKey = formatShortcutCombo(resolveShortcutCombo("display", model.keybindings));
  const chaptersKey = formatShortcutCombo(resolveShortcutCombo("chapters", model.keybindings));
  const layoutKey = formatShortcutCombo(resolveShortcutCombo("layout", model.keybindings));
  const graphKey = formatShortcutCombo(resolveShortcutCombo("graph", model.keybindings));
  const markReadKey = formatShortcutCombo(resolveShortcutCombo("mark_read", model.keybindings));
  const prevChapKey = formatShortcutCombo(resolveShortcutCombo("prev_chapter", model.keybindings));
  const nextChapKey = formatShortcutCombo(resolveShortcutCombo("next_chapter", model.keybindings));
  const firstVisible = model.visibleChapters[0];
  const lastVisible = model.visibleChapters[model.visibleChapters.length - 1];
  const prevChap = firstVisible ? prevLoadedChapter(firstVisible) : null;
  const nextChap = lastVisible ? nextLoadedChapter(lastVisible) : null;

  const switchTrEntry: OmniEntry = {
    id: `a:${nextTr.toLowerCase()}`,
    kind: "action",
    badge: "",
    icon: "arrowsLeftRight",
    ctaLabel: "Switch",
    section: "Actions",
    shortcut: trKey || undefined,
    title: `Switch translation to ${nextTr}`,
    subtitle: `Currently reading ${model.translation}`,
    action: Msg.SetTranslation({ translation: nextTr }),
  };
  const openScriptEntry: OmniEntry = {
    id: "a:script",
    kind: "action",
    badge: "",
    icon: "code",
    ctaLabel: "Open",
    section: "Actions",
    shortcut: scriptKey || undefined,
    title: "Study script",
    subtitle: "Plain-text .leaf notes, rules & history",
    action: Msg.TogglePanel({ panel: "script" }),
  };

  if (!raw) {
    const aiUnverifiedCount = doc.artifacts.filter((a) => isUnverifiedAi(a.blame)).length;
    const humanArtCount = doc.artifacts.filter((a) => a.blame.by.startsWith("human:")).length;
    const xrefCount = doc.artifacts.filter((a) => a.kind === "xref").length;

    const firstTutorialEntry: OmniEntry =
      aiUnverifiedCount > 0
        ? {
            id: "q:ai",
            kind: "query",
            badge: "",
            icon: "sparkles",
            ctaLabel: "Review",
            tone: "ai",
            title: "Unverified AI suggestions",
            subtitle: "artifacts where by = ai:* and verified = none",
            action: Msg.OmniSetQuery({ query: "artifacts where by = ai:* and verified = none" }),
          }
        : humanArtCount > 0
          ? {
              id: "q:human",
              kind: "query",
              badge: "",
              icon: "note",
              ctaLabel: "Browse",
              title: "My notes & highlights",
              subtitle: "artifacts where by = human:*",
              action: Msg.OmniSetQuery({ query: "artifacts where by = human:*" }),
            }
          : {
              id: "q:grace",
              kind: "query",
              badge: "",
              icon: "sparkles",
              ctaLabel: "Search",
              title: 'Trace "grace" (G5485) across Scripture',
              subtitle: "verses where strongs = G5485",
              action: Msg.OmniSetQuery({ query: "verses where strongs = G5485" }),
            };

    const secondTutorialEntry: OmniEntry =
      xrefCount > 0
        ? {
            id: "q:nt-ot",
            kind: "query",
            badge: "",
            icon: "link",
            ctaLabel: "Search",
            title: "Cross-references: NT → OT",
            subtitle: "xrefs where NT -> OT",
            action: Msg.OmniSetQuery({ query: "xrefs where NT -> OT" }),
          }
        : {
            id: "q:chesed",
            kind: "query",
            badge: "",
            icon: "link",
            ctaLabel: "Search",
            title: 'Trace "chesed" (H2617) in the OT',
            subtitle: "verses where strongs = H2617",
            action: Msg.OmniSetQuery({ query: "verses where strongs = H2617" }),
          };

    entries.push(
      firstTutorialEntry,
      secondTutorialEntry,
      switchTrEntry,
      openScriptEntry,
    );
    const featured = ["ROM.8", "PSA.51", "ISA.53", "GEN.3", "JHN.1", "GAL.4"];
    for (const ch of featured) {
      entries.push({
        id: `ch:${ch}`,
        kind: "jump",
        badge: "Passage",
        icon: "book",
        ctaLabel: "Go",
        title: humanRefLabel(ch),
        action: Msg.SelectChapter({ chapter: ch }),
      });
    }
    return { entries, queryGuide: null, isGrouped: false, resultCount: 0, isEmpty: true };
  }

  const isAtRef = raw.startsWith("@");
  const refInput = isAtRef ? raw.slice(1).trim() : raw;
  const parsedRef = refInput ? parseRef(refInput) : null;
  if (isAtRef && !refInput) {
    for (const ch of ["ROM.8", "PSA.51", "ISA.53", "GEN.3", "JHN.1", "GAL.4"]) {
      entries.push({
        id: `atch:${ch}`,
        kind: "jump",
        badge: "Go to",
        icon: "book",
        ctaLabel: "Go",
        title: humanRefLabel(ch),
        subtitle: VERSE_BY_REF.get(`${ch}.1`)?.text[model.translation],
        action: Msg.SelectChapter({ chapter: ch }),
      });
    }
    return { entries, queryGuide: null, isGrouped: false, resultCount: 0, isEmpty: false };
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
    } else {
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

  const actions: Array<{ match: string[]; entry: OmniEntry }> = [
    {
      match: ["kjv", "king james", "translation"],
      entry:
        nextTr === "KJV"
          ? switchTrEntry
          : {
              id: "a:kjv",
              kind: "action",
              badge: "",
              icon: "arrowsLeftRight",
              ctaLabel: "Switch",
              section: "Actions",
              shortcut: trKey || undefined,
              title: "Switch translation to KJV",
              subtitle: `Currently reading ${model.translation}`,
              action: Msg.SetTranslation({ translation: "KJV" }),
            },
    },
    {
      match: ["bsb", "berean", "translation"],
      entry:
        nextTr === "BSB"
          ? switchTrEntry
          : {
              id: "a:bsb",
              kind: "action",
              badge: "",
              icon: "arrowsLeftRight",
              ctaLabel: "Switch",
              section: "Actions",
              shortcut: trKey || undefined,
              title: "Switch translation to BSB",
              subtitle: `Currently reading ${model.translation}`,
              action: Msg.SetTranslation({ translation: "BSB" }),
            },
    },
    {
      match: ["display", "settings", "appearance", "preferences", "aa", "options"],
      entry: {
        id: "a:display",
        kind: "action",
        badge: "",
        icon: "sliders",
        ctaLabel: "Open",
        section: "Actions",
        shortcut: displayKey || undefined,
        title: "Display settings",
        subtitle: "Translation, layout, margins, typeface & theme",
        action: Msg.TogglePanel({ panel: "display" }),
      },
    },
    {
      match: ["chapter", "chapters", "book", "books", "picker", "choose", "passage"],
      entry: {
        id: "a:chapters",
        kind: "action",
        badge: "",
        icon: "book",
        ctaLabel: "Open",
        section: "Actions",
        shortcut: chaptersKey || undefined,
        title: "Choose passage",
        subtitle: "Browse all 66 books & chapters",
        action: Msg.TogglePanel({ panel: "chapter" }),
      },
    },
    {
      match: ["vbv", "verse by verse", "paragraph", "prose", "layout"],
      entry: {
        id: "a:layout",
        kind: "action",
        badge: "",
        icon: model.layout === "paragraph" ? "layout" : "prose",
        ctaLabel: "Switch",
        section: "Actions",
        shortcut: layoutKey || undefined,
        title: `Switch layout to ${model.layout === "paragraph" ? "Verse-by-Verse (VBV)" : "Paragraphs"}`,
        action: Msg.SetLayout({ layout: model.layout === "paragraph" ? "vbv" : "paragraph" }),
      },
    },
    {
      match: ["dark", "light", "theme", "ink", "paper"],
      entry: {
        id: "a:theme",
        kind: "action",
        badge: "",
        icon: model.theme === "paper" ? "moon" : "sun",
        ctaLabel: "Switch",
        section: "Actions",
        shortcut: themeKey || undefined,
        title: `Switch to ${model.theme === "paper" ? "Ink (dark)" : "Paper (light)"} theme`,
        action: Msg.ToggleTheme(),
      },
    },
    {
      match: ["shortcut", "shortcuts", "hotkey", "hotkeys", "keybind", "keybinding", "keys", "keyboard", "?"],
      entry: {
        id: "a:shortcuts",
        kind: "action",
        badge: "",
        icon: "keyboard",
        ctaLabel: "Customize",
        section: "Actions",
        shortcut: shortcutsKey || undefined,
        title: "Keyboard shortcuts",
        subtitle: "View & customize all built-in shortcuts",
        action: Msg.TogglePanel({ panel: "shortcuts" }),
      },
    },
    {
      match: ["add note", "new note", "write note", "annotate", "comment"],
      entry: {
        id: "a:new-note",
        kind: "action",
        badge: "",
        icon: "note",
        ctaLabel: "Write",
        section: "Actions",
        title: `Add note on ${humanRefLabel(model.currentChapter)}`,
        subtitle: "Open the inline note composer on the current passage",
        action: Msg.QuickAddChapterNote(),
      },
    },
    {
      match: ["read", "mark read", "log", "check", "done", "complete"],
      entry: {
        id: "a:mark-read",
        kind: "action",
        badge: "",
        icon: "check",
        ctaLabel: "Mark",
        section: "Actions",
        shortcut: markReadKey || undefined,
        title: `Mark ${humanRefLabel(model.currentChapter)} read`,
        subtitle: "Log today's read date on the current chapter",
        action: Msg.MarkReadToday({ ref: model.currentChapter }),
      },
    },
    {
      match: ["format", "pretty", "clean", "tidy", "canonical", "leaf"],
      entry: {
        id: "a:format",
        kind: "action",
        badge: "",
        icon: "sparkles",
        ctaLabel: "Format",
        section: "Actions",
        title: "Format study script",
        subtitle: "Normalize .leaf indentation, anchors & spacing",
        action: Msg.FormatSource(),
      },
    },
    {
      match: ["route", "account", "live", "sync", "sign", "login", "devices", "phone"],
      entry: model.accountUserId
        ? {
            id: "a:account-sync",
            kind: "action",
            badge: "Live",
            icon: "refresh",
            ctaLabel: "Sync",
            section: "Actions",
            title: `route.bible · ${model.accountUserName || "Personal"} (Live)`,
            subtitle: "Your personal .leaf file is always live across route.bible and Interleaf",
            action: Msg.OpenSyncPanel(),
          }
        : {
            id: "a:account-signin",
            kind: "action",
            badge: "Live",
            icon: "refresh",
            ctaLabel: "Sign in",
            section: "Actions",
            title: "Sign in with route.bible",
            subtitle: "Sync highlights, notes, and reading schedule live automatically",
            action: Msg.AccountStartSignIn(),
          },
    },
    {
      match: ["blank", "new", "reset", "empty", "fresh", "study"],
      entry: {
        id: "a:blank",
        kind: "action",
        badge: "",
        icon: "plus",
        ctaLabel: "Create",
        section: "Actions",
        title: "New blank study",
        subtitle: "Start a fresh empty .leaf file",
        action: Msg.StartBlankStudy(),
      },
    },
    {
      match: ["share", "link", "preview", "send", "readonly", "read-only", "url", "export"],
      entry: {
        id: "a:share-link",
        kind: "action",
        badge: "",
        icon: "arrowUpRight",
        ctaLabel: "Share",
        section: "Actions",
        title: "Share read-only link",
        subtitle: "Preview full study or any query subsection with pretty/raw toggle — zero accounts",
        action: Msg.OpenShareModal({}),
      },
    },
    {
      match: ["export", "download", "backup", "html", "print", "pdf", "markdown", "md", "obsidian", "csv", "excel", "anki", "json", "git", "bundle"],
      entry: {
        id: "a:export-menu",
        kind: "action",
        badge: "",
        icon: "download",
        ctaLabel: "Choose",
        section: "Actions",
        title: "Export study…",
        subtitle: "Choose .leaf, printable HTML, Markdown, Obsidian, CSV, JSON, or Git bundle",
        action: Msg.OpenExportMenu(),
      },
    },
    {
      match: ["export", "download", "save", "leaf", "backup"],
      entry: {
        id: "a:export",
        kind: "action",
        badge: "",
        icon: "download",
        ctaLabel: "Export",
        section: "Actions",
        title: "Export study file (.leaf)",
        subtitle: "Download your canonical plain-text .leaf archive directly",
        action: Msg.ExportLeaf(),
      },
    },
    {
      match: ["obsidian", "folder", "vault", "sync", "local", "disk"],
      entry: model.obsFolderName
        ? {
            id: "a:obsidian-sync",
            kind: "action",
            badge: "",
            icon: "refresh",
            ctaLabel: "Sync",
            section: "Actions",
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
            section: "Actions",
            title: "Sync with Obsidian / local folder",
            subtitle: "Zero accounts — sync study.leaf and clean Books/*.md directly to a folder",
            action: supportsLocalFolderSync() ? Msg.ObsidianLinkFolder() : Msg.OpenSyncPanel(),
          },
    },
    {
      match: ["github", "sync", "cloud", "repo", "remote", "devices"],
      entry:
        model.ghOwner && model.ghRepo
          ? {
              id: "a:github-sync",
              kind: "action",
              badge: "",
              icon: "refresh",
              ctaLabel: "Sync",
              section: "Actions",
              title: `Sync with GitHub (${model.ghOwner}/${model.ghRepo})`,
              subtitle: `Pull & merge ${model.ghPath} now`,
              action: Msg.GitHubSyncNow(),
            }
          : {
              id: "a:github-connect",
              kind: "action",
              badge: "",
              icon: "gitBranch",
              ctaLabel: "Connect",
              section: "Actions",
              title: "Connect GitHub repository",
              subtitle: "Optional browser-direct sync with your private Git repo with automatic merge",
              action: Msg.OpenSyncPanel(),
            },
    },
    {
      match: ["import", "open", "load", "file", "route.bible", "selah", "vault", "jsonl", "youversion", "logos", "olive", "readwise", "html", "obsidian", "csv", "tsk", "markdown", "layer"],
      entry: {
        id: "a:import",
        kind: "action",
        badge: "",
        icon: "upload",
        ctaLabel: "Import",
        section: "Actions",
        title: "Import study file",
        subtitle: "route.bible, .leaf, Obsidian/MD, HTML, Olive Tree/Readwise CSV, Logos, YouVersion, TSK, JSON",
        action: Msg.ImportLeaf(),
      },
    },
    {
      match: ["paste", "clipboard", "import", "youversion", "biblegateway", "esv", "accordance", "logos", "text"],
      entry: {
        id: "a:paste-import",
        kind: "action",
        badge: "",
        icon: "upload",
        ctaLabel: "Paste",
        section: "Actions",
        title: "Paste text to import",
        subtitle: "Paste notes or highlights from YouVersion, Bible Gateway, ESV.org, Accordance, or Logos",
        action: Msg.OpenPasteImport(),
      },
    },
    {
      match: ["graph", "xref", "xrefs", "network", "canvas", "mermaid", "map", "visual", "history", "timeline"],
      entry: {
        id: "a:graph-xrefs",
        kind: "action",
        badge: "",
        icon: "graph",
        ctaLabel: "Open",
        section: "Actions",
        shortcut: graphKey || undefined,
        title: "Graph View",
        subtitle: "Cross-reference network & version history (/graph)",
        action: Msg.OpenGraphView({ tab: "xrefs" }),
      },
    },
    {
      match: ["script", "source", "code", "agent", "spec"],
      entry: openScriptEntry,
    },
  ];
  const isStructured = /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains)\b/i.test(raw);
  const isTag = raw.startsWith("#");
  const isStrongs = /^[GH]\d+$/i.test(raw);

  // Never match app commands when the user is querying #tags, @refs, Strong's codes, BCV refs, or structured QL
  if (!isStructured && !isTag && !isAtRef && !isStrongs && !parsedRef) {
    let actionHits = 0;
    const maxActionHits = lower.length <= 1 ? 4 : 8;
    for (const a of actions) {
      if (a.match.some((k) => k.includes(lower) || lower.includes(k))) {
        entries.push(a.entry);
        if (++actionHits >= maxActionHits) break;
      }
    }
  }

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
      entries.push({
        id: `strongs:${s.code}:${scopeLabel}`,
        kind: "query",
        badge: "Strong's",
        icon: "search",
        ctaLabel: "Search",
        section: "Strong's",
        compact: true,
        meta: countLabel,
        title: `${primaryGloss} · ${s.code} (${s.translit} — ${s.lemma})${scopeLabel ? ` in ${scopeLabel}` : ""}`,
        subtitle: cleanedGloss !== primaryGloss ? cleanedGloss : undefined,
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
      badge: "Query",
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
    const fast = tools.searchVersesPlainText(raw, model.translation, demoStudyProvider, 24);
    for (const item of fast.items) {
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
    return { entries, queryGuide: null, isGrouped: false, resultCount: fast.totalCount, isEmpty: false };
  }

  const effectiveQuery = isStructured
    ? raw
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
            icon: "sparkles",
            ctaLabel: "Use",
            section: "Queries",
            title: fixedClause.query,
            subtitle: `${fixedClause.summary} · ${fixedRes.items.length} ${fixedRes.items.length === 1 ? "match" : "matches"}`,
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
                  : "Results";
    for (const item of res.items.slice(0, 24)) {
      const prettyTitle =
        item.kind === "verse" || item.kind === "note" || item.kind === "read"
          ? humanRefLabel(item.ref)
          : item.kind === "xref" && item.toRef
            ? `${humanRefLabel(item.ref)} → ${humanRefLabel(item.toRef)}`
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
        action: Msg.JumpToRef({ ref: item.ref }),
      });
    }
    return { entries, queryGuide: null, isGrouped: res.groupBy !== null, resultCount: res.items.length, isEmpty: false };
  }

  return { entries, queryGuide: null, isGrouped: false, resultCount: 0, isEmpty: false };
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
  readonly style: MarkStyle;
  readonly title?: string;
}

function quoteMatchesAnyVerseInRange(mark: MarkArtifact, translation: Translation): boolean {
  if (!mark.quote) return true;
  const q = mark.quote.toLowerCase();
  return expandRefToVerses(mark.ref).some((vr) =>
    (VERSE_BY_REF.get(vr)?.text[translation] ?? "").toLowerCase().includes(q),
  );
}

/**
 * Renders pure flowing inline text with real paper-book highlighting (`box-decoration-break: clone`),
 * NEVER full-width verse boxes.
 */
function renderInlineVerseText(
  h: Html.H<Msg>,
  verse: VerseEntry,
  translation: Translation,
  staticMarks: readonly MarkArtifact[],
  ruleMarks: readonly MarkArtifact[],
) {
  const fullText = verse.text[translation];
  const wholeVerseMark = staticMarks.find((m) => m.quote === null);
  const spans: TextSpan[] = [];
  let translationFallbackMark: MarkArtifact | null = null;

  for (const m of staticMarks) {
    if (!m.quote) continue;
    const idx = fullText.toLowerCase().indexOf(m.quote.toLowerCase());
    if (idx !== -1) {
      spans.push({ start: idx, end: idx + m.quote.length, style: m.style });
    } else if (!quoteMatchesAnyVerseInRange(m, translation)) {
      // Genuine cross-translation mismatch (e.g. BSB "loving devotion" viewed in KJV)
      translationFallbackMark = m;
    }
  }

  // Strong's & text rules highlight only the aligned word(s) inline
  const alignedWords = demoStudyProvider.strongsWordsForVerse?.(verse.ref) ?? [];
  const lowerFull = fullText.toLowerCase();
  const pushSpan = (start: number, end: number, style: MarkStyle, title?: string) => {
    if (start < 0 || end <= start) return;
    if (!spans.some((sp) => start < sp.end && end > sp.start)) {
      spans.push({ start, end, style, title });
    }
  };

  for (const rm of ruleMarks) {
    if (rm.quote) {
      const qLower = rm.quote.toLowerCase();
      let from = 0;
      while (from < lowerFull.length) {
        const idx = lowerFull.indexOf(qLower, from);
        if (idx === -1) break;
        pushSpan(idx, idx + rm.quote.length, rm.style, rm.ruleName);
        from = idx + rm.quote.length;
      }
      continue;
    }

    for (const code of rm.matchedStrongs ?? []) {
      const s = STRONGS_BY_CODE.get(code);
      const tip = s ? `${code} ${s.lemma} (${s.translit}) — ${rm.ruleName}` : rm.ruleName;
      let hitAny = false;

      if (alignedWords.length > 0) {
        for (const [wordSpan, wCode] of alignedWords) {
          if (wCode !== code) continue;
          const wLower = wordSpan.toLowerCase();
          const escaped = wLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`\\b${escaped}\\b`, "gi");
          for (const m of fullText.matchAll(re)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
            hitAny = true;
          }
          if (!hitAny) {
            const idx = lowerFull.indexOf(wLower);
            if (idx !== -1) {
              pushSpan(idx, idx + wordSpan.length, rm.style, tip);
              hitAny = true;
            }
          }
        }
      }

      if (!hitAny) {
        const fallbackRe =
          STRONGS_WORD_PATTERNS[code] ??
          (s
            ? new RegExp(
                `\\b(?:${s.gloss
                  .split(/[,;/]+/)
                  .map((g) => g.trim())
                  .filter((g) => g.length >= 3)
                  .map((g) => g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                  .join("|")})\\b`,
                "gi",
              )
            : null);
        if (fallbackRe) {
          for (const m of fullText.matchAll(fallbackRe)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
          }
        }
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);
  const cleanSpans: TextSpan[] = [];
  for (const sp of spans) {
    const prev = cleanSpans[cleanSpans.length - 1];
    if (!prev || sp.start >= prev.end) cleanSpans.push(sp);
  }

  const children: Array<View.Content<Msg>> = [];
  let cursor = 0;
  for (const sp of cleanSpans) {
    if (sp.start > cursor) children.push(h.text(fullText.slice(cursor, sp.start)));
    children.push(
      h.mark
        .key(`hl:${verse.ref}:${sp.start}`)
        .class(`book-hl hl-${sp.style}`)
        .attr("title", sp.title)
        .children(fullText.slice(sp.start, sp.end)),
    );
    cursor = sp.end;
  }
  if (cursor < fullText.length) children.push(h.text(fullText.slice(cursor)));

  const wrapMark = wholeVerseMark ?? translationFallbackMark;
  if (wrapMark) {
    return h.span
      .class(`book-hl hl-${wrapMark.style}`)
      .attr(
        "title",
        translationFallbackMark
          ? translationFallbackMark.tr
            ? `Anchored in ${translationFallbackMark.tr}: "${translationFallbackMark.quote}"`
            : `Phrase: "${translationFallbackMark.quote}"`
          : undefined,
      )
      .children(...children);
  }
  return h.span.children(...children);
}

function resolveLoadedChapterForRef(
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

function refLinkTitle(canon: string): string {
  const target = resolveLoadedChapterForRef(canon);
  return target
    ? `Open ${humanRefLabel(canon)} in reader`
    : `${humanRefLabel(canon)} — invalid chapter reference`;
}

function renderRefLink(
  h: Html.H<Msg>,
  key: string,
  canon: string,
  label: string,
  cls: string,
) {
  const loaded = resolveLoadedChapterForRef(canon) !== null;
  return h.a
    .key(key)
    .class(cls, !loaded && "is-unloaded")
    .attr("href", readerHrefForRef(canon))
    .attr("title", refLinkTitle(canon))
    .attr("draggable", "false")
    .on(
      "click",
      ({ meta, ctrl, shift, alt, button }) =>
        meta || ctrl || shift || alt || button !== 0 ? undefined : Msg.JumpToRef({ ref: canon }),
      { preventDefault: true },
    )
    .children(label);
}

function renderScriptStringToken(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  if (!text.includes("[[") && !text.includes("@")) return [h.text(text)];
  const parts: Array<View.Content<Msg>> = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    if (start > last) {
      parts.push(...renderTextWithAtRefs(h, text.slice(last, start), `${keyPrefix}:a:${last}`, "tok-anchor-link"));
    }
    const inner = m[1];
    const parsed = parseRef(inner);
    if (parsed) {
      parts.push(
        h.text("[["),
        renderRefLink(h, `${keyPrefix}:w:${start}`, parsed.canonical, inner, "tok-ref-link"),
        h.text("]]"),
      );
    } else {
      parts.push(h.text(m[0]));
    }
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderTextWithAtRefs(h, text.slice(last), `${keyPrefix}:a:${last}`, "tok-anchor-link"));
  }
  return parts;
}

function renderTextWithAtRefs(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  cls = "at-ref-link",
): Array<View.Content<Msg>> {
  const segs = splitTextWithAtRefs(text);
  if (segs.length === 1 && segs[0].kind === "text") return [h.text(text)];
  return segs.map((seg, i) =>
    seg.kind === "text"
      ? h.text(seg.text)
      : renderRefLink(h, `${keyPrefix}:${i}:${seg.canonical}`, seg.canonical, seg.text, cls),
  );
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
  const quotes = marks
    .filter((m): m is MarkArtifact & { readonly quote: string } => Boolean(m.quote && m.quote.trim().length > 0))
    .map((m) => ({ quote: m.quote.trim(), style: m.style }));
  if (quotes.length === 0) return [h.text(text)];
  const lower = text.toLowerCase();
  const spans: Array<{ start: number; end: number; style: string }> = [];
  for (const q of quotes) {
    const idx = lower.indexOf(q.quote.toLowerCase());
    if (idx !== -1) {
      spans.push({ start: idx, end: idx + q.quote.length, style: q.style });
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
) {
  const active = omniData.entries[model.omniIndex] ?? omniData.entries[0] ?? null;
  const foot = h.div.class("omni-preview-foot").children(
    h.span.children("Enter to open"),
    h.span.class("omni-preview-sep").children("·"),
    h.span.children("↑↓ Navigate"),
    h.span.class("omni-preview-sep").children("·"),
    h.span.children("Tab Filter"),
  );

  if (!active) {
    return h.aside.class("omni-preview-col").attr("aria-label", "Selection preview").children(
      h.div.class("omni-preview-body").children(
        h.div.class("omni-preview-kicker").children("STUDY INDEX"),
        h.p.class("omni-preview-muted").children(
          "Type a verse reference, Strong's word, #tag, or structured query to inspect passages and .leaf notes.",
        ),
      ),
      foot,
    );
  }

  let kicker = "PREVIEW";
  let codeLines: ReadonlyArray<{ readonly lineNo: number; readonly tokens: readonly HighlightToken[] }> = [];
  let verseRef: string | null = null;
  let verseText: string | null = null;
  let secondaryText: string | null = null;
  let noteText: string | null = null;
  let metaTags: readonly string[] = [];
  let themeSpecimen: "paper" | "ink" | null = null;

  const artifactRef = (a: Artifact): string => (a.kind === "xref" ? a.from : a.ref);
  const isVerseLevelRef = (r: string): boolean => parseRef(r)?.verseStart !== null;

  const firstVerseOfRef = (canonRef: string): string => {
    const parsed = parseRef(canonRef);
    if (!parsed || parsed.chapter === null) return `${model.currentChapter}.1`;
    const v = parsed.verseStart ?? 1;
    return `${parsed.book}.${parsed.chapter}.${v}`;
  };

  if (active.id === "q:ai") {
    const aiArts = doc.artifacts.filter((a) => isUnverifiedAi(a.blame));
    kicker = `PREVIEW · ${aiArts.length} UNVERIFIED AI ARTIFACT${aiArts.length === 1 ? "" : "S"}`;
    const sample = aiArts[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(model.source, sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Every AI-proposed artifact in this study has been verified by a human reader.";
    }
  } else if (active.id === "q:human") {
    const humanArts = doc.artifacts.filter((a) => a.blame.by.startsWith("human:"));
    kicker = `PREVIEW · ${humanArts.length} PERSONAL ARTIFACT${humanArts.length === 1 ? "" : "S"}`;
    const sample = humanArts[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(model.source, sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Filter your own highlights, notes, cross-references, and reads.";
    }
  } else if (active.id === "q:grace" || active.id === "q:chesed") {
    const code = active.id === "q:grace" ? "G5485" : "H2617";
    const sampleRef = active.id === "q:grace" ? "LUK.1.30" : "PSA.51.1";
    const count = tools ? tools.countStrongsVerses(code, null, demoStudyProvider) : 0;
    kicker = count > 0 ? `PREVIEW · ${code} · ${count} VERSES` : `PREVIEW · ${code}`;
    verseRef = sampleRef;
    verseText = VERSE_BY_REF.get(sampleRef)?.text[model.translation] ?? null;
    secondaryText =
      active.id === "q:grace"
        ? "Search every occurrence of Greek charis (G5485) and pin a live highlight rule."
        : "Search every occurrence of Hebrew chesed (H2617) across the Old Testament.";
  } else if (active.id === "q:nt-ot") {
    const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
    kicker = `PREVIEW · ${xrefs.length} CROSS-REFERENCE${xrefs.length === 1 ? "" : "S"}`;
    const sample = xrefs.find((a) => a.kind === "xref") ?? xrefs[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(model.source, sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = "Run `xrefs where NT -> OT` to list New Testament links back to Old Testament passages.";
    }
  } else if (active.id === "a:theme") {
    const nextTheme: "paper" | "ink" = model.theme === "paper" ? "ink" : "paper";
    const curVerseRef = `${model.currentChapter}.1`;
    kicker = `PREVIEW · ${nextTheme === "ink" ? "MATTE SUMI INK" : "FOLD WHITE PAPER"}`;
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
    kicker = `PREVIEW · ${nextTr} · ${humanRefLabel(curVerseRef).toUpperCase()}`;
    verseRef = curVerseRef;
    verseText = VERSE_BY_REF.get(curVerseRef)?.text[nextTr] ?? null;
    secondaryText = `Currently reading ${model.translation}. Highlights and notes remain anchored to canonical verse coordinates across translations.`;
  } else if (active.id === "a:script") {
    const lineCount = model.source.split(/\r?\n/).length;
    kicker = `PREVIEW · ${lineCount} LINES · .LEAF`;
    const chapArt = doc.artifacts.find((a) => refInScope(artifactRef(a), model.currentChapter));
    codeLines = extractOmniLeafBlock(model.source, chapArt?.line, tools, 5);
    secondaryText = "Edit plain-text highlights, notes, chains, and Strong's rules side by side with Scripture.";
  } else if (active.kind === "jump") {
    const rawRef = active.id.replace(/^(ch|atch|bcv|bookch):/, "");
    const vRef = firstVerseOfRef(rawRef);
    const chapArt = doc.artifacts.find((a) => refInScope(artifactRef(a), rawRef) || refInScope(rawRef, artifactRef(a)));
    kicker = `PREVIEW · ${humanRefLabel(rawRef).toUpperCase()} · ${model.translation}`;
    if (chapArt) {
      codeLines = extractOmniLeafBlock(model.source, chapArt.line, tools, 3);
    }
    verseRef = vRef;
    verseText = VERSE_BY_REF.get(vRef)?.text[model.translation] ?? active.subtitle ?? null;
  } else if (active.isVerse) {
    const parsed = parseRef(active.title);
    const vRef = parsed ? firstVerseOfRef(parsed.canonical) : null;
    kicker = `PREVIEW · ${active.title.toUpperCase()} · ${model.translation}`;
    if (vRef) {
      const art = doc.artifacts.find((a) => {
        const ar = artifactRef(a);
        return isVerseLevelRef(ar) && (refInScope(vRef, ar) || refInScope(ar, vRef));
      });
      if (art) codeLines = extractOmniLeafBlock(model.source, art.line, tools, 3);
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
    kicker = `PREVIEW · LINE ${active.sourceLine}${active.section ? ` · ${active.section.toUpperCase()}` : ""}`;
    codeLines = extractOmniLeafBlock(model.source, active.sourceLine, tools, 4);
    const parsed = parseRef(active.title);
    if (parsed && parsed.chapter !== null) {
      verseRef = firstVerseOfRef(parsed.canonical);
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else if (active.subtitle) {
      noteText = active.subtitle;
    }
  } else if (active.id.startsWith("tag:")) {
    const tagLower = active.title.toLowerCase();
    const tagged = doc.artifacts.filter(
      (a) => (a.kind === "mark" || a.kind === "note") && a.tags.some((t) => t.toLowerCase() === tagLower),
    );
    kicker = `PREVIEW · ${active.title.toUpperCase()} · ${tagged.length} ARTIFACT${tagged.length === 1 ? "" : "S"}`;
    const sample = tagged[0];
    if (sample) {
      codeLines = extractOmniLeafBlock(model.source, sample.line, tools, 3);
      verseRef = firstVerseOfRef(artifactRef(sample));
      verseText = VERSE_BY_REF.get(verseRef)?.text[model.translation] ?? null;
    } else {
      secondaryText = `Filter study artifacts tagged ${active.title}.`;
    }
  } else if (active.kind === "query") {
    kicker = active.section ? `PREVIEW · ${active.section.toUpperCase()}` : "PREVIEW · QUERY";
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
    kicker = active.section ? `PREVIEW · ${active.section.toUpperCase()}` : "PREVIEW · ACTION";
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
      h.div.class("omni-preview-kicker").children(kicker),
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

function renderNoteInlineSegments(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const parts: Array<View.Content<Msg>> = [];
  let last = 0;
  for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const start = m.index ?? 0;
    if (start > last) {
      parts.push(...renderTextWithAtRefs(h, text.slice(last, start), `${keyPrefix}:${last}`, "ref-inline"));
    }
    const parsed = parseRef(m[1]);
    const canon = parsed?.canonical ?? m[1];
    parts.push(renderRefLink(h, `${keyPrefix}:${start}:${canon}`, canon, humanRefLabel(canon), "ref-inline"));
    last = start + m[0].length;
  }
  if (last < text.length) {
    parts.push(...renderTextWithAtRefs(h, text.slice(last), `${keyPrefix}:${last}`, "ref-inline"));
  }
  return parts;
}

function renderNoteRichLines(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const out: Array<View.Content<Msg>> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) continue;
    const multiDash = line.match(/^\s*(-{1,3})\s+(.*)$/);
    if (multiDash) {
      const leadingSpaces = line.length - line.trimStart().length;
      const dashCount = multiDash[1].length;
      const level = Math.min(3, dashCount > 1 ? dashCount : Math.floor(leadingSpaces / 2) + 1);
      const marker = level === 1 ? "•" : level === 2 ? "◦" : "▪";
      out.push(
        h.div.key(`${keyPrefix}:b:${i}`).class(`note-bullet lvl-${level}`).children(
          h.span.class("note-bullet-dot").attr("aria-hidden", "true").children(marker),
          h.span.class("note-bullet-text").children(...renderNoteInlineSegments(h, multiDash[2], `${keyPrefix}:l:${i}`)),
        ),
      );
    } else {
      out.push(
        h.p.key(`${keyPrefix}:p:${i}`).class("note-para").children(...renderNoteInlineSegments(h, line, `${keyPrefix}:l:${i}`)),
      );
    }
  }
  return out;
}

function renderInlineNote(
  h: Html.H<Msg>,
  text: string,
  tags: readonly string[],
  computedTags?: readonly string[],
) {
  const parts = renderNoteInlineSegments(h, text, "ir");
  const computedSet = new Set((computedTags ?? []).map((t) => t.toLowerCase()));
  return h.span.class("note-text").children(
    ...parts,
    ...tags.map((t) => {
      const isAuto = computedSet.has(t.toLowerCase());
      return h.button
        .key(`tg:${t}`)
        .class("tag-inline", isAuto && "is-auto")
        .attr("type", "button")
        .attr("title", isAuto ? `Auto-tagged by rule · click to query ${t}` : `Click to query ${t}`)
        .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
        .children(t);
    }),
  );
}

function renderAcList(
  h: Html.H<Msg>,
  items: readonly CompletionItem[],
  activeIdx: number,
  onPick: (i: number) => Msg,
  extra = "",
) {
  if (items.length === 0) return null;
  return h.div.class("ac-list", extra).attr("role", "listbox").children(
    ...items.slice(0, 6).map((item, i) =>
      h.button
        .key(`ac:${i}:${item.label}`)
        .class("ac-opt", i === activeIdx && "is-active")
        .attr("type", "button")
        .on("mousedown", onPick(i), { preventDefault: true })
        .children(
          h.span.class("ac-main").children(item.label),
          h.span.class("ac-sub").children(item.detail),
        ),
    ),
  );
}

function blamePill(h: Html.H<Msg>, blame: Blame, line?: number, endLine?: number, sourceFile?: string) {
  const fromLayer = !isPrimaryFile(sourceFile);
  const effectiveLine = fromLayer ? undefined : line;
  const effectiveEnd = fromLayer ? undefined : endLine;
  const pending = isUnverifiedAi(blame);
  const label = formatActorDisplay(blame.by, { compactAi: true }) || blame.actorId;
  const tip = blame.verifiedBy
    ? `${formatActorDisplay(blame.by)} · Verified by ${formatActorDisplay(blame.verifiedBy)}`
    : blame.actorKind === "ai"
      ? `${formatActorDisplay(blame.by)} (${blame.status})`
      : formatActorDisplay(blame.by);

  return h.span.class("blame-row").children(
    fromLayer && sourceFile
      ? h.span.class("blame-pill is-layer").attr("title", `Overlay layer: ${sourceFile}`).children(sourceFile)
      : null,
    h.span
      .class("blame-pill", pending ? "is-ai" : blame.verifiedBy ? "is-verified" : "is-quiet")
      .attr("title", tip)
      .children(label, blame.verifiedBy ? " ✓" : pending ? " · proposed" : ""),
    pending && effectiveLine !== undefined
      ? h.button
          .class("verify-btn")
          .attr("type", "button")
          .attr("title", "Verify AI suggestion as your own")
          .on("click", Msg.VerifyLine({ line: effectiveLine }))
          .children(icon(h, I.check, 11), "Verify")
      : null,
    effectiveLine !== undefined && effectiveEnd !== undefined
      ? h.button
          .class("del-btn")
          .attr("type", "button")
          .attr("title", pending ? "Dismiss AI suggestion from script" : "Delete from script")
          .attr("aria-label", pending ? "Dismiss suggestion" : "Delete")
          .on("click", Msg.DeleteLines({ startLine: effectiveLine, endLine: effectiveEnd }))
          .children(icon(h, I.trash, 12))
      : null,
  );
}

function smartCaretAfterInsert(replaceStart: number, insertText: string): number {
  if (insertText.endsWith('""')) return replaceStart + insertText.length - 1;
  if (insertText.endsWith("//i")) return replaceStart + insertText.length - 2;
  return replaceStart + insertText.length;
}

function shortTouchDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!y || !m || !d || m < 1 || m > 12) return iso;
  return `${months[m - 1]} ${d}, ${y}`;
}

function summarizeTouchDates(
  touches: readonly { readonly date: string; readonly kind: string; readonly plan?: string | null }[],
): readonly { readonly date: string; readonly label: string; readonly summary: string }[] {
  const byDate = new Map<string, string[]>();
  for (const t of touches) {
    const list = byDate.get(t.date) ?? [];
    const tag = t.plan ? `read (${t.plan})` : t.kind;
    if (!list.includes(tag)) list.push(tag);
    byDate.set(t.date, list);
  }
  return Array.from(byDate.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, kinds]) => ({
      date,
      label: shortTouchDate(date),
      summary: kinds.join(", "),
    }));
}

const initialPreset = PRESETS[0];

function layersSignature(layers: readonly OverlayLayer[]): string {
  return layers.map((l) => `${l.name}:${l.enabled ? "1" : "0"}:${l.source}`).join("\0");
}

function appendCommitIfChanged(
  commits: readonly StudyCommit[],
  message: string,
  source: string,
  layers: readonly OverlayLayer[],
): StudyCommit[] {
  const last = commits[commits.length - 1];
  if (
    last &&
    !hasSemanticLeafChanges(last.source, source) &&
    layersSignature(last.layers) === layersSignature(layers)
  ) {
    return [...commits];
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const next: StudyCommit = {
    id: `c:${nowSec}:${commits.length + 1}`,
    message: message.trim() || "Study snapshot",
    timestampSec: nowSec,
    source,
    layers: [...layers],
  };
  return [...commits.slice(-99), next];
}

function formatCommitTime(timestampSec: number): string {
  try {
    return new Date(timestampSec * 1000).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return String(timestampSec);
  }
}

let lastBackgroundPullAt = 0;

function isGitHubConnected(m: { readonly ghOwner: string | null; readonly ghRepo: string | null }): boolean {
  return m.ghOwner !== null && m.ghRepo !== null;
}

function formatSyncTimeAgo(tsMs: number | null): string {
  if (!tsMs) return "just now";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 15) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function mapSyncOutcome(res: GitHubSyncOutcome): Msg {
  return Msg.GitHubSyncDone({
    ok: res.ok,
    offline: res.offline,
    action: res.action,
    source: res.source,
    layers: res.layers ? [...res.layers] : null,
    remoteLineCount: res.remoteLineCount,
    connection: res.connection,
    commits: [...res.commits],
    error: res.error,
  });
}

function mapObsidianOutcome(res: ObsidianSyncOutcome): Msg {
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

function persistSourceCmds(
  prev: Model,
  next: Model,
  nextRev: number,
  extra: readonly AppCmd[] = [],
): AppCmd[] {
  const cmds: AppCmd[] = [...extra, persistCmd(next)];
  const sourceChanged = hasSemanticLeafChanges(prev.source, next.source);
  const changed =
    sourceChanged ||
    computeLayersSignature(next.layers) !== computeLayersSignature(prev.layers);
  if (prev.accountUserId && sourceChanged) {
    cmds.push(SendAccountEdit.make({ source: next.source }));
  }
  if (
    prev.ghAutoSync &&
    isGitHubConnected(prev) &&
    prev.ghStatus !== "needs_init" &&
    prev.ghStatus !== "needs_choice" &&
    changed
  ) {
    cmds.push(
      DebounceGitHubPush.make({ rev: nextRev, delayMs: 2500 }).pipe(
        Command.map((res) => Msg.GitHubPushDebounceFired(res)),
      ),
    );
  }
  return cmds;
}

function nextSyncStatusAfterEdit(
  prev: Model,
  nextSource: string,
  nextLayers?: readonly OverlayLayer[],
): GitHubSyncStatus {
  const layersChanged =
    nextLayers !== undefined && computeLayersSignature(nextLayers) !== computeLayersSignature(prev.layers);
  if (!isGitHubConnected(prev) || (!hasSemanticLeafChanges(prev.source, nextSource) && !layersChanged)) {
    return prev.ghStatus;
  }
  if (prev.ghStatus === "needs_init" || prev.ghStatus === "needs_choice") return prev.ghStatus;
  return prev.ghStatus === "offline" ? "offline" : "pending";
}

function renderLeafDiffBox(
  h: Html.H<Msg>,
  tools: StudyTools | null,
  diffData: ReturnType<StudyTools["summarizeDiff"]>,
  keyPrefix: string,
  emptyText: string,
) {
  return h.div.class("leaf-diff-box").children(
    ...(diffData.hunks.length === 0
      ? [h.div.class("leaf-diff-empty").children(emptyText)]
      : diffData.hunks.flatMap((hunk, hi) => [
          h.div.key(`${keyPrefix}h:${hi}`).class("leaf-diff-hunk").children(hunk.header),
          ...hunk.lines.map((dl, li) => {
            const segs = tools ? tools.styleLeafDiffLine(dl) : [];
            return h.div
              .key(`${keyPrefix}l:${hi}:${li}`)
              .class(
                "leaf-diff-row",
                dl.kind === "add" ? "is-add" : dl.kind === "del" ? "is-del" : "is-ctx",
              )
              .children(
                h.span.class("leaf-diff-num").children(dl.oldLine !== null ? String(dl.oldLine) : ""),
                h.span.class("leaf-diff-num").children(dl.newLine !== null ? String(dl.newLine) : ""),
                h.span.class("leaf-diff-sign").children(dl.kind === "add" ? "+" : dl.kind === "del" ? "−" : " "),
                h.span.class("leaf-diff-code").children(
                  ...(segs.length > 0
                    ? segs.map((seg, si) => {
                        if (seg.tokenKind === "anchor" && seg.text.startsWith("@")) {
                          const parsedAnchor = parseRef(seg.text.slice(1));
                          if (parsedAnchor) {
                            return renderRefLink(
                              h,
                              `${keyPrefix}s:${si}`,
                              parsedAnchor.canonical,
                              seg.text,
                              `tok-anchor tok-anchor-link${seg.changed ? " leaf-diff-inline" : ""}`,
                            );
                          }
                        }
                        if (seg.tokenKind === "ref") {
                          const parsedRef = parseRef(seg.text);
                          if (parsedRef) {
                            return renderRefLink(
                              h,
                              `${keyPrefix}s:${si}`,
                              parsedRef.canonical,
                              seg.text,
                              `tok-ref tok-ref-link${seg.changed ? " leaf-diff-inline" : ""}`,
                            );
                          }
                        }
                        return h.span
                          .key(`${keyPrefix}s:${si}`)
                          .class(
                            seg.tokenKind !== "plain" ? `tok-${seg.tokenKind}` : "",
                            seg.changed && "leaf-diff-inline",
                          )
                          .children(seg.text);
                      })
                    : [h.text(" ")]),
                ),
              );
          }),
        ])),
  );
}

function sanitizeAuthorSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^human:/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
}

const PRESET_IDS = new Set(PRESETS.map((p) => p.id));

function blankStudyAuthorSlug(m: {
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

function activeHumanActor(m: {
  readonly authorId: string;
  readonly source: string;
  readonly layers: readonly OverlayLayer[];
  readonly translation: "BSB" | "KJV";
  readonly presetId?: string;
  readonly ghLogin?: string | null;
  readonly accountUserName?: string | null;
}): string {
  const customSlug = sanitizeAuthorSlug(m.authorId);
  if (customSlug) return `human:${customSlug}`;
  const acctSlug = sanitizeAuthorSlug(m.ghLogin ?? m.accountUserName ?? "");
  if (acctSlug) return `human:${acctSlug}`;
  const isSamplePreset = Boolean(m.presetId && PRESET_IDS.has(m.presetId));
  if (!isSamplePreset) {
    const headerBy = getDerivedWorkspace(m.source, m.layers, m.translation).primaryDoc.header.by;
    if (headerBy && /^human:[A-Za-z0-9._-]+$/i.test(headerBy)) return headerBy;
  }
  return "human:reader";
}

function updateHumanHeaderActor(source: string, nextActor: string): string {
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*@|^\s*chain\s+|^\s*rule\s+/i.test(line)) break;
    const m = /^by\s+(human:[A-Za-z0-9._-]+)(\s*(?:#.*)?)$/i.exec(line);
    if (m) {
      if (m[1] === nextActor) return source;
      lines[i] = `by ${nextActor}${m[2]}`;
      return lines.join("\n");
    }
  }
  return source;
}

function withActiveActor(ctx: QueryCompleteContext, activeActor: string): QueryCompleteContext {
  return { ...ctx, activeActor };
}

function pushOmniHistory(history: readonly string[], raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return [...history];
  const low = trimmed.toLowerCase();
  const rest = history.filter((item) => item.toLowerCase() !== low);
  return [trimmed, ...rest].slice(0, 8);
}

function persistCmd(m: {
  readonly source: string;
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
  readonly authorId: string;
  readonly keybindings?: Readonly<Record<string, string>>;
  readonly omniHistory?: readonly string[];
}) {
  return SaveWorkspace.make({
    source: m.source,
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
    authorId: m.authorId,
    ...(m.keybindings && Object.keys(m.keybindings).length > 0 ? { keybindings: { ...m.keybindings } } : {}),
    ...(m.omniHistory && m.omniHistory.length > 0 ? { omniHistory: [...m.omniHistory] } : {}),
  });
}

function fallbackNormalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return null;
  return /^[a-z]/.test(cleaned) ? `#${cleaned}` : `#t-${cleaned}`;
}

function parseImportTags(raw: string): string[] {
  const norm = getStudyTools()?.normalizeTag ?? fallbackNormalizeTag;
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const t = norm(part);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function applyImportTags(p: { readonly filename: string; readonly leafSource: string; readonly tag: string }): string {
  const tools = getStudyTools();
  const extraTags = parseImportTags(p.tag);
  return extraTags.length > 0 && tools
    ? tools.combineDocumentsToSource([{ name: p.filename, source: p.leafSource }], {
        extraTags,
        dedupe: true,
      }).source
    : p.leafSource;
}

function buildScriptCompleteContext(
  source: string,
  layers: readonly OverlayLayer[],
  translation: Translation,
  currentChapter: string,
  activeActor: string,
): ScriptCompleteContext {
  const ws = getDerivedWorkspace(source, layers, translation);
  return { currentChapter, tags: ws.allTags, plans: ws.allPlans, activeActor };
}

function getActiveEditorText(model: Model, precomputedSlice?: string): string {
  if (model.scriptScope === "all") return model.source;
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === model.currentChapter &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    return model.chapterEditorDraft.text;
  }
  return precomputedSlice ?? extractChapterScript(model.source, model.currentChapter).text;
}

function resolveChapterSliceLineMap(
  model: Model,
  chapterSlice: { readonly lineMap: readonly (number | null)[] } | null,
): readonly (number | null)[] | null {
  if (model.scriptScope !== "chapter") return null;
  if (
    model.chapterEditorDraft &&
    model.chapterEditorDraft.chapter === model.currentChapter &&
    model.chapterEditorDraft.sourceSnapshot === model.source
  ) {
    const draftLines = model.chapterEditorDraft.text.replace(/\r\n/g, "\n").split("\n");
    let firstNonEmpty = 0;
    while (firstNonEmpty < draftLines.length && draftLines[firstNonEmpty].trim() === "") firstNonEmpty++;
    let lastNonEmpty = draftLines.length - 1;
    while (lastNonEmpty >= firstNonEmpty && draftLines[lastNonEmpty].trim() === "") lastNonEmpty--;
    const trimmedLines = draftLines.slice(firstNonEmpty, lastNonEmpty + 1);
    if (trimmedLines.length > 0) {
      const fullLines = model.source.replace(/\r\n/g, "\n").split("\n");
      for (let i = 0; i <= fullLines.length - trimmedLines.length; i++) {
        let match = true;
        for (let j = 0; j < trimmedLines.length; j++) {
          if (fullLines[i + j] !== trimmedLines[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          return draftLines.map((_, idx) =>
            idx >= firstNonEmpty && idx <= lastNonEmpty ? i + (idx - firstNonEmpty) + 1 : null,
          );
        }
      }
    }
  }
  return chapterSlice?.lineMap ?? null;
}

function loadBooksForChapters(chapters: readonly string[], translation: Translation): AppCmd[] {
  const seen = new Set<string>();
  const cmds: AppCmd[] = [];
  for (const ch of chapters) {
    const book = ch.split(".")[0];
    if (!book || seen.has(book)) continue;
    seen.add(book);
    if (translation === "KJV") {
      if (!isBookKjvLoaded(book)) {
        cmds.push(LoadBookKjv.make({ book }).pipe(Command.map(() => Msg.DataHydrated())));
      }
    } else if (!isChapterHydrated(ch) || !isBookBsbLoaded(book) || !isBookStrongsLoaded(book)) {
      if (book !== "ROM" || chapters.some((c) => c.startsWith("ROM.") && c !== "ROM.8")) {
        cmds.push(LoadBookBsb.make({ book }).pipe(Command.map(() => Msg.DataHydrated())));
      }
    }
  }
  return cmds;
}

function buildJumpToRefTransition(model: Model, ref: string) {
  const target = resolveLoadedChapterForRef(ref);
  if (!target) return null;
  const stream = initialStreamFor(target.chap, target.endChap);
  const canScrollVerseNow = target.vStart !== null && VERSE_BY_REF.has(target.vStart);
  const nextHistory =
    model.openPanel === "omni" ? pushOmniHistory(model.omniHistory, model.omniInput) : [...model.omniHistory];
  const nextModel = { ...model, currentChapter: target.chap, omniHistory: nextHistory };
  const cmds: AppCmd[] = [
    canScrollVerseNow
      ? HtmlCommand.scrollIntoView(VerseRef.at(target.vStart!), () => Msg.Noop(), { block: "center" })
      : HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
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
      navElevated: false,
      navShowTitle: false,
      pendingScrollRef: target.vStart && !canScrollVerseNow ? target.vStart : null,
      chapterEditorDraft: model.currentChapter === target.chap ? model.chapterEditorDraft : null,
      openPanel: "none" as Panel,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniHistory: nextHistory,
      selAnchor: target.vStart,
      selFocus: target.vEnd,
      isDragging: false,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      editorCompleteOpen: false,
    },
    cmds,
  };
}

export const App = Html.component({
  name: "InterleafApp",
  model: Model,
  message: Msg,
}).make({
  init: ($) => {
    const saved = loadSavedWorkspace();
    const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const urlRefParam = urlParams?.get("ref") ?? null;
    const urlTarget = urlRefParam ? resolveLoadedChapterForRef(urlRefParam) : null;
    const urlTranslation = urlParams ? parseUrlTranslationParam(urlParams) : null;
    const startChapter =
      urlTarget?.chap ??
      (saved?.currentChapter && LOADED_CHAPTER_SET.has(saved.currentChapter)
        ? saved.currentChapter
        : initialPreset.chapter);
    const startEndChapter = urlTarget?.endChap ?? startChapter;
    const startSource = saved?.source ?? initialPreset.source;
    const startLayers = saved?.layers ? [...saved.layers] : [];
    const startTranslation = urlTranslation ?? saved?.translation ?? "BSB";
    const startFont = saved?.font ?? "newsreader";
    const startCommits =
      saved?.commits && saved.commits.length > 0
        ? [...saved.commits]
        : [
            {
              id: "c:init",
              message: "Initial study snapshot",
              timestampSec: Math.floor(Date.now() / 1000),
              source: startSource,
              layers: startLayers,
            },
          ];

    const initialModel: Model = {
      presetId: saved ? "saved" : initialPreset.id,
      source: startSource,
      layers: startLayers,
      commits: startCommits,
      commitDraft: "",
      expandedCommitId: null,
      pendingImport: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      exportMenuOpen: false,
      shareModalOpen: false,
      shareScope: "full",
      shareQuery: "",
      shareTitle: "",
      shareReqSeq: 0,
      shareBuilding: false,
      shareUrl: null,
      shareHashChars: 0,
      shareTooLarge: false,
      shareSummary: "",
      sharePreviewLeaf: "",
      sharePreviewOpen: false,
      shareError: null,
      shareCopied: false,
      visibleChapters: initialStreamFor(startChapter, startEndChapter),
      currentChapter: startChapter,
      navElevated: false,
      navShowTitle: false,
      pendingScrollRef: urlTarget?.vStart && !VERSE_BY_REF.has(urlTarget.vStart) ? urlTarget.vStart : null,
      openPanel: "none",
      scriptTab: "source",
      scriptScope: "chapter",
      chapterEditorDraft: null,
      selAnchor: urlTarget?.vStart ?? null,
      selFocus: urlTarget?.vEnd ?? null,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteDraft: "",
      touchHistoryOpen: false,
      quickRule: null,
      xrefPreview: null,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      inlineCompleteIndex: 0,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniCompleteIndex: 0,
      omniHistory: saved?.omniHistory ? [...saved.omniHistory].slice(0, 8) : [],
      filterPickerOpen: false,
      filterSearch: "",
      editorCursor: startSource.length,
      editorCompleteOpen: false,
      editorCompleteIndex: 0,
      copiedItem: null,
      welcomeDismissed: false,
      fileDropActive: false,
      accountUserId: null,
      accountUserName: null,
      accountOrigin: null,
      accountStatus: "disconnected",
      accountJustSignedIn: false,
      accountRev: 0,
      accountMarksCount: 0,
      accountNotesCount: 0,
      accountReadsCount: 0,
      accountError: null,
      coldBackupConfigured: false,
      coldBackupConnected: false,
      coldBackupOwner: null,
      coldBackupRepo: null,
      coldBackupBranch: "main",
      coldBackupPath: "study.leaf",
      coldBackupDirty: false,
      coldBackupLastAt: null,
      coldBackupNextAt: null,
      coldBackupBusy: false,
      coldBackupError: null,
      exportsSectionOpen: false,
      obsFolderName: null,
      obsLastSyncedAt: null,
      obsSyncing: false,
      obsStatusNote: null,
      obsError: null,
      ghSectionOpen: false,
      ghOAuthEnabled: false,
      ghStatus: "disconnected",
      ghLogin: null,
      ghOwner: null,
      ghRepo: null,
      ghBranch: "main",
      ghPath: "study.leaf",
      ghLastSyncedAt: null,
      ghAutoSync: false,
      ghRemoteExists: false,
      ghSyncedSource: null,
      ghSyncedLayersSig: "",
      ghRemoteLineCount: 0,
      ghError: null,
      ghRepos: [],
      ghRemoteCommits: [],
      ghLoadedDiff: null,
      ghLoadingDiffSha: null,
      ghRestoringSha: null,
      ghTokenFormOpen: false,
      ghRepoDraft: "",
      ghBranchDraft: "main",
      ghPathDraft: "study.leaf",
      ghTokenDraft: "",
      syncEditRev: 0,
      translation: startTranslation,
      viewV11n: saved?.viewV11n ?? "eng",
      layout: saved?.layout ?? "paragraph",
      marginNotes: saved?.marginNotes ?? "markers",
      toggledMarginRefs: [],
      theme: saved?.theme ?? "paper",
      font: startFont,
      orderMode: saved?.orderMode ?? "canonical",
      authorId: saved?.authorId ?? "",
      authorDraft: saved?.authorId ?? "",
      keybindings: saved?.keybindings ? { ...saved.keybindings } : {},
      recordingShortcutId: null,
      dataRev: 0,
      skillMd: null,
    };

    const cmds: AppCmd[] = [
      HydrateVault.make().pipe(
        Command.map((res) =>
          Msg.VaultHydrated({
            source: res.workspace?.source ?? null,
            layers: res.workspace?.layers ? [...res.workspace.layers] : [],
            commits: res.commits.length > 0 ? [...res.commits] : [],
            oauthEnabled: res.oauthEnabled,
            connection: res.connection,
            obsidianFolder: res.obsidianFolder,
            account: res.account,
            accountJustSignedIn: res.accountJustSignedIn,
            accountError: res.accountError,
            oauthCode: res.oauthCallback?.code ?? null,
            oauthInstallationId: res.oauthCallback?.installationId ?? null,
            oauthError: res.oauthError,
          }),
        ),
      ),
    ];
    if (urlTarget?.vStart && VERSE_BY_REF.has(urlTarget.vStart)) {
      cmds.push(HtmlCommand.scrollIntoView(VerseRef.at(urlTarget.vStart), () => Msg.Noop(), { block: "center" }));
    }
    cmds.push(...loadBooksForChapters(initialModel.visibleChapters, startTranslation));
    if (startLayers.length > 0 || urlTarget?.vStart) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (startFont === "literata" || startFont === "mono") {
      cmds.push(LoadFontStyle.make({ family: startFont }));
    }

    return cmds.length > 0 ? $.set(initialModel).run(...cmds) : $.set(initialModel);
  },

  subscriptions: ({ model }) => {
    const shortcutMessageFor = (id: ShortcutId): Msg => {
      switch (id) {
        case "omnibox":
        case "omnibox_slash":
          return Msg.TogglePanel({ panel: "omni" });
        case "chapters":
          return Msg.TogglePanel({ panel: "chapter" });
        case "prev_chapter":
          return Msg.PrependPrevChapter();
        case "next_chapter":
          return Msg.AppendNextChapter();
        case "graph":
          return Msg.OpenGraphView({ tab: "xrefs" });
        case "script":
          return Msg.TogglePanel({ panel: "script" });
        case "display":
          return Msg.TogglePanel({ panel: "display" });
        case "shortcuts":
          return Msg.TogglePanel({ panel: "shortcuts" });
        case "translation":
          return Msg.SetTranslation({ translation: model.translation === "BSB" ? "KJV" : "BSB" });
        case "theme":
          return Msg.ToggleTheme();
        case "layout":
          return Msg.SetLayout({ layout: model.layout === "paragraph" ? "vbv" : "paragraph" });
        case "mark_read":
          return Msg.MarkReadToday({ ref: model.currentChapter });
      }
    };

    const userShortcuts: Array<HtmlKeyboard.Shortcut<Msg>> = [];
    for (const cmd of SHORTCUT_COMMANDS) {
      const combo = resolveShortcutCombo(cmd.id, model.keybindings);
      const parsed = parseShortcutCombo(combo);
      if (!parsed) continue;
      const isLetter = /^[a-z]$/i.test(parsed.key);
      userShortcuts.push({
        key: parsed.key,
        mod: parsed.mod || undefined,
        alt: parsed.alt || undefined,
        shift: isLetter ? parsed.shift : parsed.shift ? true : undefined,
        whileTyping: cmd.whileTyping || parsed.mod || undefined,
        whileModal: cmd.whileModal || parsed.mod || undefined,
        message: shortcutMessageFor(cmd.id),
      });
    }

    const recId = model.recordingShortcutId;
    return [
      recId !== null
        ? HtmlSubscription.onDocument(
            "keydown",
            (ev) => {
              if (ev.key === "Escape") return Msg.CancelRecordShortcut();
              if (ev.key === "Backspace" || ev.key === "Delete") {
                return Msg.SetShortcutBinding({ id: recId, combo: "" });
              }
              const combo = eventToShortcutCombo(ev);
              return combo ? Msg.SetShortcutBinding({ id: recId, combo }) : undefined;
            },
            { preventDefault: true },
          )
        : HtmlSubscription.onDocument(
            "keydown",
            HtmlKeyboard.shortcuts([
              ...userShortcuts,
              {
                key: "Escape",
                whileTyping: model.xrefPreview !== null || model.shareModalOpen,
                whileModal: true,
                message:
                  model.shareModalOpen
                    ? Msg.CloseShareModal()
                    : model.exportMenuOpen
                      ? Msg.CloseExportMenu()
                      : model.xrefPreview !== null
                        ? Msg.CloseXrefPreview()
                        : model.openPanel !== "none"
                          ? Msg.ClosePanels()
                          : Msg.ClearSelection(),
              },
              ...(model.openPanel === "omni"
                ? [
                    {
                      key: "Enter",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniConfirm(),
                    },
                    {
                      key: "ArrowDown",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniMove({ delta: 1 }),
                    },
                    {
                      key: "ArrowUp",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniMove({ delta: -1 }),
                    },
                    ...(!model.omniInput.trim() && !model.filterPickerOpen
                      ? [
                          {
                            key: "ArrowRight",
                            whileTyping: false,
                            whileModal: true,
                            message: Msg.OmniMove({ delta: 1 }),
                          },
                          {
                            key: "ArrowLeft",
                            whileTyping: false,
                            whileModal: true,
                            message: Msg.OmniMove({ delta: -1 }),
                          },
                        ]
                      : []),
                  ]
                : []),
            ]),
            { preventDefault: true },
          ),
      HtmlSubscription.onDocument("pointerup", () => Msg.DocumentPointerUp()),
      HtmlSubscription.onDocument("pointercancel", () => Msg.DocumentPointerUp()),
      HtmlSubscription.onWindow("scroll", () =>
        checkScrollPosition(model.currentChapter, model.navElevated, model.navShowTitle),
      ),
      HtmlSubscription.onCustomEvent("interleaf:drop-hover", ({ detail }) =>
        typeof detail === "boolean" ? Msg.FileDropHover({ active: detail }) : undefined,
      ),
      HtmlSubscription.onCustomEvent("interleaf:drop-file", ({ detail }) => {
        if (
          detail &&
          typeof detail === "object" &&
          typeof (detail as { filename?: unknown }).filename === "string" &&
          typeof (detail as { content?: unknown }).content === "string"
        ) {
          const d = detail as { filename: string; content: string };
          return Msg.LoadedLeafFile({ file: { filename: d.filename, content: d.content } });
        }
        return undefined;
      }),
      HtmlSubscription.onCustomEvent("interleaf:account", ({ detail }) => {
        if (!detail || typeof detail !== "object") return undefined;
        const ev = detail as AccountEvent;
        if (!ev.type) return undefined;
        return Msg.AccountEventReceived({
          type: ev.type,
          status: ev.status ?? null,
          rev: ev.rev ?? null,
          source: ev.source ?? null,
          userId: ev.userId ?? null,
          userName: ev.userName ?? null,
          self: Boolean(ev.self),
          marks: ev.stats?.marks ?? null,
          notes: ev.stats?.notes ?? null,
          reads: ev.stats?.reads ?? null,
          coldBackup: ev.coldBackup
            ? {
                configured: ev.coldBackup.configured,
                connected: ev.coldBackup.connected,
                owner: ev.coldBackup.owner,
                repo: ev.coldBackup.repo,
                branch: ev.coldBackup.branch,
                path: ev.coldBackup.path,
                dirty: ev.coldBackup.dirty,
                lastBackedUpAt: ev.coldBackup.lastBackedUpAt,
                nextBackupAt: ev.coldBackup.nextBackupAt,
                lastError: ev.coldBackup.lastError,
              }
            : null,
          error: ev.error ?? null,
        });
      }),
      ...(model.openPanel === "none" &&
      model.selAnchor === null &&
      model.xrefPreview === null &&
      model.visibleChapters[0] &&
      prevLoadedChapter(model.visibleChapters[0])
        ? [Subscription.make("pull-prev-chapter", pullPrevChapterStream)]
        : []),
      ...(isGitHubConnected(model)
        ? [
            HtmlSubscription.onWindow("focus", () => Msg.GitHubBackgroundPull()),
            HtmlSubscription.onVisibility((visible) =>
              visible
                ? Msg.GitHubBackgroundPull()
                : model.ghAutoSync && model.ghStatus === "pending"
                  ? Msg.GitHubSyncNow()
                  : undefined,
            ),
          ]
        : []),
    ];
  },

  update: ($, msg) => {
    const confirmOmniAction = (a: Msg) => {
      const clearOmni = {
        openPanel: "none" as Panel,
        omniInput: "",
        omniCursor: 0,
        omniIndex: 0,
        omniCompleteOpen: false,
      };
      if (a._tag === "SelectChapter") {
        const stream = initialStreamFor(a.chapter);
        const nextHistory = pushOmniHistory($.model.omniHistory, $.model.omniInput);
        const cmds: AppCmd[] = [
          HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
          persistCmd({ ...$.model, currentChapter: a.chapter, omniHistory: nextHistory }),
          ...loadBooksForChapters(stream, $.model.translation),
        ];
        return $.evolve({
          ...clearOmni,
          visibleChapters: stream,
          currentChapter: a.chapter,
          navElevated: false,
          navShowTitle: false,
          pendingScrollRef: null,
          omniHistory: nextHistory,
          selAnchor: null,
          selFocus: null,
        }).run(...cmds);
      }
      if (a._tag === "JumpToRef") {
        const res = buildJumpToRefTransition($.model, a.ref);
        if (!res) return $.model;
        return $.evolve(res.patch).run(...res.cmds);
      }
      if (a._tag === "OmniSetQuery") {
        const nextHistory = pushOmniHistory(pushOmniHistory($.model.omniHistory, $.model.omniInput), a.query);
        const cmds: AppCmd[] = [
          HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
          HtmlCommand.select(OmniInputRef, () => Msg.Noop(), { start: a.query.length, end: a.query.length }),
          persistCmd({ ...$.model, omniHistory: nextHistory }),
        ];
        if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
        if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        return $.evolve({
          openPanel: "omni",
          omniInput: a.query,
          omniCursor: a.query.length,
          omniIndex: 0,
          omniHistory: nextHistory,
          omniCompleteOpen: false,
          filterPickerOpen: false,
          filterSearch: "",
        }).run(...cmds);
      }
      if (a._tag === "SetTranslation") {
        const cmds: AppCmd[] = [
          persistCmd({ ...$.model, translation: a.translation }),
          ...(a.translation === "KJV" ? loadBooksForChapters($.model.visibleChapters, "KJV") : []),
        ];
        return $.evolve({ ...clearOmni, translation: a.translation }).run(...cmds);
      }
      if (a._tag === "SetV11n") {
        return $.evolve({ ...clearOmni, viewV11n: a.v11n }).run(persistCmd({ ...$.model, viewV11n: a.v11n }));
      }
      if (a._tag === "SetLayout") {
        return $.evolve({ ...clearOmni, layout: a.layout }).run(persistCmd({ ...$.model, layout: a.layout }));
      }
      if (a._tag === "SetMarginNotes") {
        return $.evolve({ ...clearOmni, marginNotes: a.mode, toggledMarginRefs: [] }).run(
          persistCmd({ ...$.model, marginNotes: a.mode }),
        );
      }
      if (a._tag === "SetFont") {
        const cmds: AppCmd[] = [persistCmd({ ...$.model, font: a.font })];
        if (a.font === "literata" || a.font === "mono") cmds.push(LoadFontStyle.make({ family: a.font }));
        return $.evolve({ ...clearOmni, font: a.font }).run(...cmds);
      }
      if (a._tag === "ApplyOrder") {
        return $.evolve({
          omniInput: "",
          omniCursor: 0,
          omniIndex: 0,
          omniCompleteOpen: false,
        }).run(
          OrderWithWasm.make({
            source: $.model.source,
            mode: a.mode,
            commits: [...$.model.commits],
            openScript: true,
          }).pipe(Command.map((res) => Msg.OrderedSource(res))),
        );
      }
      if (a._tag === "FormatSource") {
        return $.evolve(clearOmni).run(
          FormatWithWasm.make({ source: $.model.source }).pipe(
            Command.map((source) => Msg.FormattedSource({ source })),
          ),
        );
      }
      if (a._tag === "MarkReadToday") {
        const today = new Date().toISOString().slice(0, 10);
        const nextSource = applyGuiReadToSource($.model.source, a.ref, today, null, activeHumanActor($.model));
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          ...clearOmni,
          source: nextSource,
          presetId: "saved",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      }
      if (a._tag === "PrependPrevChapter") {
        const first = $.model.visibleChapters[0];
        const prev = first ? prevLoadedChapter(first) : null;
        if (!prev || $.model.visibleChapters.includes(prev)) return $.evolve(clearOmni);
        const step = $.evolve({
          ...clearOmni,
          visibleChapters: [prev, ...$.model.visibleChapters],
          currentChapter: prev,
        });
        const cmds = loadBooksForChapters([prev], $.model.translation);
        return cmds.length > 0 ? step.run(...cmds) : step;
      }
      if (a._tag === "AppendNextChapter") {
        const last = $.model.visibleChapters[$.model.visibleChapters.length - 1];
        const next = last ? nextLoadedChapter(last) : null;
        if (!next || $.model.visibleChapters.includes(next)) return $.evolve(clearOmni);
        const step = $.evolve({
          ...clearOmni,
          visibleChapters: [...$.model.visibleChapters, next],
        });
        const cmds = loadBooksForChapters([next], $.model.translation);
        return cmds.length > 0 ? step.run(...cmds) : step;
      }
      if (a._tag === "StartBlankStudy") {
        const blank = makeBlankLeafSource(blankStudyAuthorSlug($.model));
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: blank, layers: [], presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          ...clearOmni,
          source: blank,
          layers: [],
          presetId: "saved",
          chapterEditorDraft: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, blank, []),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      }
      if (a._tag === "OpenExportMenu") {
        return $.evolve({
          ...clearOmni,
          openPanel: "script",
          scriptTab: "source",
          exportMenuOpen: true,
        });
      }
      if (a._tag === "QuickAddChapterNote") {
        const firstVerse = `${$.model.currentChapter}.1`;
        return $.evolve({
          ...clearOmni,
          selAnchor: firstVerse,
          selFocus: firstVerse,
          isDragging: false,
          selectedPhrase: null,
          editingNoteStart: null,
          editingNoteEnd: null,
          inlineDraft: "",
          inlineCursor: 0,
          inlineCompleteOpen: false,
        }).run(HtmlCommand.focus(InlineInputRef, () => Msg.Noop()));
      }
      if (a._tag === "ToggleTheme") {
        const nextTheme = $.model.theme === "paper" ? "ink" : "paper";
        if (typeof document !== "undefined") {
          document.documentElement.classList.toggle("theme-ink", nextTheme === "ink");
        }
        return $.evolve({ ...clearOmni, theme: nextTheme }).run(persistCmd({ ...$.model, theme: nextTheme }));
      }
      if (a._tag === "AccountStartSignIn") {
        return $.evolve({
          ...clearOmni,
          accountStatus: "connecting",
          accountError: null,
        }).run(
          StartRouteBibleSignIn.make().pipe(
            Command.map((res) => (res.error ? Msg.AccountSignInFailed({ error: res.error }) : Msg.Noop())),
          ),
        );
      }
      if (a._tag === "ExportLeaf") {
        return $.evolve(clearOmni).run(
          ExportLeafFile.make({ filename: "interleaf-study.leaf", source: $.model.source }),
        );
      }
      if (a._tag === "ExportMarkdown") {
        return $.evolve(clearOmni).run(
          ExportMarkdownFile.make({
            filename: a.wikilinks ? "interleaf-obsidian.md" : "interleaf-study.md",
            source: $.model.source,
            wikilinks: a.wikilinks,
          }),
        );
      }
      if (a._tag === "ExportHtml") {
        return $.evolve(clearOmni).run(
          ExportHtmlFile.make({ filename: "interleaf-study.html", source: $.model.source }),
        );
      }
      if (a._tag === "ExportCsv") {
        return $.evolve(clearOmni).run(
          ExportCsvFile.make({ filename: "interleaf-study.csv", source: $.model.source }),
        );
      }
      if (a._tag === "ExportJson") {
        return $.evolve(clearOmni).run(
          ExportJsonFile.make({ filename: "interleaf-study.json", source: $.model.source }),
        );
      }
      if (a._tag === "OpenShareModal") {
        const scope: ShareScopeKind = a.scope ?? "full";
        const effectiveQ =
          scope === "query"
            ? (a.query ?? "")
            : scope === "chapter"
              ? $.model.currentChapter
              : scope === "book"
                ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
                : "";
        const docTitle = parseDocument($.model.source).header.title;
        const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
        const nextSeq = $.model.shareReqSeq + 1;
        return $.evolve({
          ...clearOmni,
          exportMenuOpen: false,
          shareModalOpen: true,
          shareScope: scope,
          shareQuery: a.query ?? "",
          shareTitle: nextTitle,
          shareReqSeq: nextSeq,
          shareBuilding: true,
          shareUrl: null,
          shareHashChars: 0,
          shareTooLarge: false,
          shareSummary: "",
          sharePreviewLeaf: "",
          sharePreviewOpen: false,
          shareError: null,
          shareCopied: false,
        }).run(
          BuildShareLink.make({
            requestSeq: nextSeq,
            source: $.model.source,
            query: effectiveQ,
            titleOverride: nextTitle,
            translation: $.model.translation,
          }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
        );
      }
      if (a._tag === "ObsidianLinkFolder") {
        return $.evolve({
          ...clearOmni,
          openPanel: "script",
          scriptTab: "history",
          obsSyncing: true,
          obsError: null,
        }).run(
          LinkObsidianFolder.make({ localSource: $.model.source }).pipe(
            Command.map(mapObsidianOutcome),
          ),
        );
      }
      if (a._tag === "ObsidianSyncNow") {
        return $.evolve({
          ...clearOmni,
          openPanel: "script",
          scriptTab: "history",
          obsSyncing: true,
          obsError: null,
        }).run(
          SyncObsidianFolder.make({ localSource: $.model.source }).pipe(
            Command.map(mapObsidianOutcome),
          ),
        );
      }
      if (a._tag === "ExportGitRepo") {
        const author = activeHumanActor($.model);
        return $.evolve(clearOmni).run(
          ExportGitBundle.make({
            filename: "interleaf-study.bundle",
            authorName: author,
            commits: [...$.model.commits],
            currentSource: $.model.source,
            currentLayers: [...$.model.layers],
          }),
        );
      }
      if (a._tag === "OpenGraphView") {
        const url = a.tab === "history" ? "/graph?tab=history" : "/graph";
        return $.evolve(clearOmni).run(persistCmd($.model), NavigateToUrl.make({ url }));
      }
      if (a._tag === "ImportLeaf") {
        return $.evolve(clearOmni).run(
          ImportLeafFile.make().pipe(Command.map((file) => Msg.LoadedLeafFile({ file }))),
        );
      }
      if (a._tag === "OpenPasteImport") {
        return $.evolve({
          ...clearOmni,
          openPanel: "script",
          scriptTab: "source",
          pasteImportOpen: true,
          importError: null,
          pendingImport: null,
          exportMenuOpen: false,
        });
      }
      if (a._tag === "OpenSyncPanel") {
        const cmds: AppCmd[] = [];
        if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        const step = $.evolve({
          ...clearOmni,
          openPanel: "script",
          scriptTab: "history",
          ghError: null,
        });
        return cmds.length > 0 ? step.run(...cmds) : step;
      }
      if (a._tag === "GitHubSyncNow") {
        const base = $.evolve(clearOmni);
        if (!isGitHubConnected($.model)) return base;
        if ($.model.ghAutoSync && $.model.ghStatus === "pending") {
          return $.evolve({ ...clearOmni, ghStatus: "syncing", ghError: null }).run(
            PushGitHubStudy.make({
              localSource: $.model.source,
              layers: [...$.model.layers],
              message: "Sync study.leaf",
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        lastBackgroundPullAt = Date.now();
        return $.evolve({ ...clearOmni, ghStatus: "syncing", ghError: null }).run(
          PullGitHubStudy.make({
            localSource: $.model.source,
            localLayers: [...$.model.layers],
            ignoreEtag: true,
          }).pipe(Command.map(mapSyncOutcome)),
        );
      }
      if (a._tag === "TogglePanel") {
        const cmds: AppCmd[] = [];
        if (a.panel === "script") {
          if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
          if ($.model.scriptTab === "spec" && $.model.skillMd === null) {
            cmds.push(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))));
          }
        }
        const step = $.evolve({ ...clearOmni, openPanel: a.panel });
        return cmds.length > 0 ? step.run(...cmds) : step;
      }
      return $.model;
    };

    return Msg.match(msg, {
      TogglePanel: ({ panel }) => {
        const next: Panel = $.model.openPanel === panel ? "none" : panel;
        const step = $.evolve({
          openPanel: next,
          recordingShortcutId: null,
          omniIndex: 0,
          omniCompleteOpen: false,
          filterPickerOpen: false,
          filterSearch: "",
        });
        const cmds: AppCmd[] = [];
        if (next === "omni") {
          if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
          if ($.model.translation === "KJV" && !isKjvLoaded()) {
            cmds.push(LoadKjv.make().pipe(Command.map(() => Msg.DataHydrated())));
          }
          if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
          scheduleWarmSearchIndexes($.model.translation);
          cmds.push(
            HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
            HtmlCommand.select(OmniInputRef, () => Msg.Noop()),
          );
        }
        if (next === "script") {
          if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
          if ($.model.scriptTab === "spec" && $.model.skillMd === null) {
            cmds.push(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))));
          }
        }
        return cmds.length > 0 ? step.run(...cmds) : step;
      },

      ClosePanels: () => {
        const nextHistory =
          $.model.openPanel === "omni"
            ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
            : [...$.model.omniHistory];
        const historyChanged =
          nextHistory.length !== $.model.omniHistory.length ||
          nextHistory.some((h, i) => h !== $.model.omniHistory[i]);
        const step = $.evolve({
          openPanel: "none",
          recordingShortcutId: null,
          omniHistory: nextHistory,
          selAnchor: $.model.openPanel === "none" ? null : $.model.selAnchor,
          selFocus: $.model.openPanel === "none" ? null : $.model.selFocus,
          isDragging: false,
          omniCompleteOpen: false,
          filterPickerOpen: false,
          filterSearch: "",
          editorCompleteOpen: false,
          exportMenuOpen: false,
        });
        return historyChanged ? step.run(persistCmd({ ...$.model, omniHistory: nextHistory })) : step;
      },

      SelectChapter: ({ chapter }) => {
        const stream = initialStreamFor(chapter);
        const nextHistory =
          $.model.openPanel === "omni"
            ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
            : [...$.model.omniHistory];
        const next = { ...$.model, currentChapter: chapter, omniHistory: nextHistory };
        const cmds: AppCmd[] = [
          HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
          persistCmd(next),
          ...loadBooksForChapters(stream, $.model.translation),
        ];
        return $.evolve({
          visibleChapters: stream,
          currentChapter: chapter,
          navElevated: false,
          navShowTitle: false,
          pendingScrollRef: null,
          omniHistory: nextHistory,
          openPanel: "none",
          selAnchor: null,
          selFocus: null,
          isDragging: false,
          inlineDraft: "",
        }).run(...cmds);
      },

      SelectPreset: ({ id }) => {
        const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0];
        const hasErr = parseDocument(p.source).diagnostics.some((d) => d.severity === "error");
        const stream = initialStreamFor(p.chapter);
        const next = { ...$.model, source: p.source, currentChapter: p.chapter };
        const cmds: AppCmd[] = [
          HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
          persistCmd(next),
          ...loadBooksForChapters(stream, $.model.translation),
        ];
        if (hasErr && !getStudyTools()) {
          cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        }
        return $.evolve({
          presetId: p.id,
          source: p.source,
          visibleChapters: stream,
          currentChapter: p.chapter,
          navElevated: false,
          navShowTitle: false,
          pendingScrollRef: null,
          selAnchor: null,
          selFocus: null,
          isDragging: false,
          openPanel: hasErr ? "script" : "none",
          scriptTab: "source",
        }).run(...cmds);
      },

      JumpToRef: ({ ref }) => {
        const res = buildJumpToRefTransition($.model, ref);
        if (!res) return $.model;
        return $.evolve(res.patch).run(...res.cmds);
      },

      // Infinite scroll: seamlessly append next chapter or prepend previous chapter
      AppendNextChapter: () => {
        const last = $.model.visibleChapters[$.model.visibleChapters.length - 1];
        if (!last) return $.model;
        const next = nextLoadedChapter(last);
        if (!next || $.model.visibleChapters.includes(next)) return $.model;
        const step = $.evolve({
          visibleChapters: [...$.model.visibleChapters, next],
        });
        const cmds = loadBooksForChapters([next], $.model.translation);
        return cmds.length > 0 ? step.run(...cmds) : step;
      },

      PrependPrevChapter: () => {
        const first = $.model.visibleChapters[0];
        if (!first) return $.model;
        const prev = prevLoadedChapter(first);
        if (!prev || $.model.visibleChapters.includes(prev)) return $.model;
        const step = $.evolve({
          visibleChapters: [prev, ...$.model.visibleChapters],
          currentChapter: prev,
        });
        const cmds: AppCmd[] = [
          ...loadBooksForChapters([prev], $.model.translation),
          AnimatePrevChapter.make({ chapter: prev }),
        ];
        return step.run(...cmds);
      },

      ChapterEnteredView: ({ chapter }) =>
        $.model.currentChapter === chapter ? $.model : $.evolve({ currentChapter: chapter }),

      ScrollViewportChanged: ({ chapter, elevated, showTitle }) =>
        $.model.currentChapter === chapter &&
        $.model.navElevated === elevated &&
        $.model.navShowTitle === showTitle
          ? $.model
          : $.evolve({
              currentChapter: chapter,
              navElevated: elevated,
              navShowTitle: showTitle,
            }),

      // Effortless drag-to-select multiple verses in sequence (plus Shift+Click!)
      VersePointerDown: ({ ref, shift }) => {
        const step =
          shift && $.model.selAnchor
            ? $.evolve({
                selFocus: ref,
                isDragging: false,
                selectedPhrase: null,
                editingNoteStart: null,
                quickRule: null,
                xrefPreview: null,
                openPanel: "none",
              })
            : $.evolve({
                selAnchor: ref,
                selFocus: ref,
                isDragging: true,
                selectedPhrase: null,
                editingNoteStart: null,
                quickRule: null,
                xrefPreview: null,
                openPanel: "none",
                inlineDraft: "",
                inlineCursor: 0,
                inlineCompleteOpen: false,
              });
        return !getStudyTools()
          ? step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())))
          : step;
      },

      OpenVerseDock: ({ ref }) => {
        const step = $.evolve({
          selAnchor: ref,
          selFocus: ref,
          isDragging: false,
          selectedPhrase: null,
          editingNoteStart: null,
          quickRule: null,
          xrefPreview: null,
          openPanel: "none",
          inlineDraft: "",
          inlineCursor: 0,
          inlineCompleteOpen: false,
        });
        return !getStudyTools()
          ? step.run(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())))
          : step;
      },

      SelectScopeRef: ({ ref }) => {
        const cmds: AppCmd[] = [HtmlCommand.focus(InlineInputRef, () => Msg.Noop())];
        if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        return $.evolve({
          selAnchor: $.model.selAnchor === ref ? null : ref,
          selFocus: $.model.selAnchor === ref ? null : ref,
          isDragging: false,
          selectedPhrase: null,
          editingNoteStart: null,
          quickRule: null,
          xrefPreview: null,
          openPanel: "none",
          inlineDraft: "",
          inlineCursor: 0,
          inlineCompleteOpen: false,
        }).run(...cmds);
      },

      VersePointerEnter: ({ ref }) => {
        if (!$.model.isDragging || !$.model.selAnchor) return $.model;
        const aChap = $.model.selAnchor.split(".").slice(0, 2).join(".");
        const rChap = ref.split(".").slice(0, 2).join(".");
        if (aChap !== rChap) return $.model;
        return $.evolve({ selFocus: ref, selectedPhrase: null });
      },

      DocumentPointerUp: () => {
        if (!$.model.isDragging) return $.model;
        const singleVerse = $.model.selAnchor !== null && $.model.selAnchor === $.model.selFocus;
        const step = $.evolve({ isDragging: false });
        return singleVerse
          ? step.run(CaptureSelectedPhrase.make().pipe(Command.map((phrase) => Msg.CapturedPhrase({ phrase }))))
          : step;
      },

      CapturedPhrase: ({ phrase }) => {
        if (!phrase || !$.model.selAnchor || $.model.selAnchor !== $.model.selFocus) {
          return $.evolve({ selectedPhrase: null });
        }
        const verseText = VERSE_BY_REF.get($.model.selAnchor)?.text[$.model.translation] ?? "";
        const validSub = verseText.toLowerCase().includes(phrase.toLowerCase()) && phrase.length < verseText.length;
        return $.evolve({ selectedPhrase: validSub ? phrase : null });
      },

      ClearPhrase: () => $.evolve({ selectedPhrase: null, quickRule: null }),

      ClearSelection: () =>
        $.evolve({
          selAnchor: null,
          selFocus: null,
          isDragging: false,
          selectedPhrase: null,
          editingNoteStart: null,
          editingNoteEnd: null,
          editingNoteDraft: "",
          touchHistoryOpen: false,
          quickRule: null,
          xrefPreview: null,
          inlineDraft: "",
          inlineCompleteOpen: false,
        }),

      ToggleTouchHistory: () => $.evolve({ touchHistoryOpen: !$.model.touchHistoryOpen }),

      StartEditNote: ({ startLine, endLine, text }) =>
        $.evolve({
          editingNoteStart: startLine,
          editingNoteEnd: endLine,
          editingNoteDraft: text,
        }),

      EditNoteInput: ({ value }) => $.evolve({ editingNoteDraft: value }),

      SaveEditNote: () => {
        if ($.model.editingNoteStart === null || $.model.editingNoteEnd === null) return $.model;
        const nextSource = updateNoteLinesInSource(
          $.model.source,
          $.model.editingNoteStart,
          $.model.editingNoteEnd,
          $.model.editingNoteDraft,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          editingNoteStart: null,
          editingNoteEnd: null,
          editingNoteDraft: "",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      CancelEditNote: () =>
        $.evolve({ editingNoteStart: null, editingNoteEnd: null, editingNoteDraft: "" }),

      InlineInput: ({ value, cursor }) => {
        const sel = activeSelection($.model);
        const tools = getStudyTools();
        const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
        const ctx = { tags: ws.allTags, chains: ws.doc.chains.map((c) => c.name), plans: ws.allPlans };
        const items =
          sel && tools
            ? tools.completeInlineVerseInput(value, cursor, sel.canonical, $.model.translation, demoStudyProvider, ctx)
            : [];
        return $.evolve({
          inlineDraft: value,
          inlineCursor: cursor,
          inlineCompleteOpen: items.length > 0 && value.trim().length > 0,
          inlineCompleteIndex: 0,
        });
      },

      InlineOpenSlash: () =>
        $.evolve({
          inlineDraft: "/",
          inlineCursor: 1,
          inlineCompleteOpen: true,
          inlineCompleteIndex: 0,
        }).run(
          HtmlCommand.focus(InlineInputRef, () => Msg.Noop()),
          HtmlCommand.select(InlineInputRef, () => Msg.Noop(), { start: 1, end: 1 }),
        ),

      InlineCompleteMove: ({ delta }) => {
        const sel = activeSelection($.model);
        const tools = getStudyTools();
        if (!sel || !tools) return $.model;
        const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
        const ctx = { tags: ws.allTags, chains: ws.doc.chains.map((c) => c.name), plans: ws.allPlans };
        const items = tools.completeInlineVerseInput(
          $.model.inlineDraft,
          $.model.inlineCursor,
          sel.canonical,
          $.model.translation,
          demoStudyProvider,
          ctx,
        );
        if (items.length === 0) return $.model;
        return $.evolve({
          inlineCompleteIndex: ($.model.inlineCompleteIndex + delta + items.length) % items.length,
        });
      },

      InlineCompleteAccept: ({ index }) => {
        const sel = activeSelection($.model);
        const tools = getStudyTools();
        if (!sel || !tools) return $.model;
        const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
        const ctx = { tags: ws.allTags, chains: ws.doc.chains.map((c) => c.name), plans: ws.allPlans };
        const items = tools.completeInlineVerseInput(
          $.model.inlineDraft,
          $.model.inlineCursor,
          sel.canonical,
          $.model.translation,
          demoStudyProvider,
          ctx,
        );
        const picked = items[index] ?? items[0];
        if (!picked) return $.evolve({ inlineCompleteOpen: false });
        const nextVal =
          $.model.inlineDraft.slice(0, picked.replaceStart) +
          picked.insertText +
          $.model.inlineDraft.slice(picked.replaceEnd);
        const nextCur = picked.replaceStart + picked.insertText.length;
        const nextItems = tools.completeInlineVerseInput(
          nextVal,
          nextCur,
          sel.canonical,
          $.model.translation,
          demoStudyProvider,
          ctx,
        );
        const keepOpen =
          nextItems.length > 0 &&
          (picked.insertText.endsWith(" ") ||
            picked.insertText.endsWith('"') ||
            picked.insertText.endsWith("#") ||
            picked.insertText.endsWith("["));
        return $.evolve({
          inlineDraft: nextVal,
          inlineCursor: nextCur,
          inlineCompleteOpen: keepOpen,
          inlineCompleteIndex: 0,
        }).run(
          HtmlCommand.focus(InlineInputRef, () => Msg.Noop()),
          HtmlCommand.select(InlineInputRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
        );
      },

      InlineCompleteClose: () => $.evolve({ inlineCompleteOpen: false }),

      SubmitInline: () => {
        const sel = activeSelection($.model);
        const draft = $.model.inlineDraft.trim();
        if (!sel || !draft) return $.model;
        const tools = getStudyTools();
        const me = activeHumanActor($.model);
        const nextSource = tools
          ? tools.applyInlineInputToSource($.model.source, sel.canonical, draft, me)
          : `${$.model.source.trimEnd()}\n\n@${sel.canonical}\n  note "${draft.replace(/"/g, "'")}"\n`;
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          inlineDraft: "",
          inlineCursor: 0,
          inlineCompleteOpen: false,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      QuickMark: ({ style }) => {
        const sel = activeSelection($.model);
        if (!sel) return $.model;
        const me = activeHumanActor($.model);
        const nextSource = $.model.selectedPhrase
          ? applyGuiPhraseMarkToSource(
              $.model.source,
              sel.canonical,
              style as MarkStyle,
              $.model.selectedPhrase,
              me,
              $.model.translation,
            )
          : applyGuiMarkToSource($.model.source, sel.canonical, style as MarkStyle, me);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          selAnchor: null,
          selFocus: null,
          selectedPhrase: null,
          quickRule: null,
          xrefPreview: null,
          isDragging: false,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      QuickAddXref: ({ anchorRef, targetRef, bidirectional }) => {
        const me = activeHumanActor($.model);
        const nextSource = applyGuiXrefToSource(
          $.model.source,
          anchorRef,
          targetRef,
          me,
          bidirectional,
        );
        if (nextSource === $.model.source) return $.model;
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          xrefPreview: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      OpenXrefPreview: ({ anchorRef, targetRef }) => {
        const cur = $.model.xrefPreview;
        const isSame = cur !== null && cur.anchorRef === anchorRef && cur.targetRef === targetRef;
        if (isSame) return $.evolve({ xrefPreview: null });
        const step = $.evolve({
          xrefPreview: { anchorRef, targetRef },
          quickRule: null,
        });
        const chapters: string[] = [];
        for (const ref of [anchorRef, targetRef]) {
          const p = parseRef(ref);
          if (p) chapters.push(`${p.book}.${p.chapter ?? 1}`);
        }
        const cmds = loadBooksForChapters(chapters, $.model.translation);
        return cmds.length > 0 ? step.run(...cmds) : step;
      },

      CloseXrefPreview: () => $.evolve({ xrefPreview: null }),

      OpenQuickRule: ({ mode, strongsCode, phrase }) => {
        const cur = $.model.quickRule;
        const isSame =
          cur !== null &&
          cur.mode === mode &&
          cur.strongsCode === strongsCode &&
          cur.phrase === phrase;
        const step = $.evolve({
          quickRule: isSame
            ? null
            : {
                mode,
                strongsCode,
                phrase,
                scope: cur?.scope ?? "all",
              },
          xrefPreview: isSame ? $.model.xrefPreview : null,
        });
        return !isSame && !isFullBsbLoaded()
          ? step.run(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())))
          : step;
      },

      SetQuickRuleScope: ({ scope }) =>
        $.model.quickRule
          ? $.evolve({ quickRule: { ...$.model.quickRule, scope } })
          : $.model,

      SetQuickRuleMode: ({ mode }) =>
        $.model.quickRule
          ? $.evolve({ quickRule: { ...$.model.quickRule, mode } })
          : $.model,

      CloseQuickRule: () => $.evolve({ quickRule: null }),

      ApplyQuickRule: ({ style }) => {
        const sel = activeSelection($.model);
        if (!sel || !$.model.quickRule) return $.model;
        const info = describeQuickRule($.model.quickRule, sel.canonical, $.model.translation);
        if (!info) return $.model;
        const nextSource = applyRuleToSource(
          $.model.source,
          info.name,
          info.where,
          style as MarkStyle,
          activeHumanActor($.model),
          info.tags,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      MarkReadToday: ({ ref }) => {
        const today = new Date().toISOString().slice(0, 10);
        const nextSource = applyGuiReadToSource($.model.source, ref, today, null, activeHumanActor($.model));
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      // ⌘K Omnibox handlers
      OmniInput: ({ value, cursor }) => {
        const tools = getStudyTools();
        const ac = getCachedOmniCompletions(value, cursor, $.model, tools);
        return $.evolve({
          omniInput: value,
          omniCursor: cursor,
          omniIndex: 0,
          omniCompleteOpen: ac.length > 0,
          omniCompleteIndex: 0,
        });
      },

      OmniMove: ({ delta }) => {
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

      OmniHoverAt: ({ index }) => ($.model.omniIndex === index ? $.model : $.evolve({ omniIndex: index })),

      OmniConfirm: () => {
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
        return confirmOmniAction(picked.action);
      },

      OmniConfirmAt: ({ index }) => {
        const { entries } = buildOmniEntries($.model);
        const picked = entries[index];
        return picked ? confirmOmniAction(picked.action) : $.model;
      },

      OmniTabComplete: ({ shift }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const qCtx = withActiveActor(
          getDerivedWorkspace($.model.source, $.model.layers, $.model.translation).queryCompleteCtx,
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

      OmniCompleteMove: ({ delta }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const qCtx = withActiveActor(
          getDerivedWorkspace($.model.source, $.model.layers, $.model.translation).queryCompleteCtx,
          activeHumanActor($.model),
        );
        const items = tools.completeQuery($.model.omniInput, $.model.omniCursor, demoStudyProvider, qCtx);
        const visibleCount = Math.min(items.length, 6);
        if (visibleCount <= 1) return $.model;
        return $.evolve({
          omniCompleteIndex: ($.model.omniCompleteIndex + delta + visibleCount) % visibleCount,
        });
      },

      OmniPickComplete: ({ index }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const qCtx = withActiveActor(
          getDerivedWorkspace($.model.source, $.model.layers, $.model.translation).queryCompleteCtx,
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

      OmniSetQuery: ({ query }) => {
        const nextHistory = pushOmniHistory(
          $.model.openPanel === "omni" ? pushOmniHistory($.model.omniHistory, $.model.omniInput) : $.model.omniHistory,
          query,
        );
        const cmds: AppCmd[] = [
          HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
          persistCmd({ ...$.model, omniHistory: nextHistory }),
        ];
        if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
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

      OmniClearHistory: () =>
        $.evolve({ omniHistory: [] }).run(persistCmd({ ...$.model, omniHistory: [] })),

      OmniToggleFilterPicker: () => {
        const nextOpen = !$.model.filterPickerOpen;
        const step = $.evolve({
          filterPickerOpen: nextOpen,
          filterSearch: "",
        });
        return nextOpen ? step.run(HtmlCommand.focus(FilterSearchRef, () => Msg.Noop())) : step;
      },

      OmniFilterSearch: ({ value }) => $.evolve({ filterSearch: value }),

      OmniSetTarget: ({ target }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const hadTrailingSpace = /\s+$/.test($.model.omniInput);
        const parts = tools.parseQueryParts($.model.omniInput);
        let next = tools.composeQueryParts($.model.omniInput, { kind: "setTarget", target });
        if (hadTrailingSpace && parts.clauses.length === 0 && !parts.groupBy) {
          next = `${next} `;
        }
        const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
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

      OmniToggleClause: ({ clause, defaultTarget }) => {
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

      OmniReplaceClause: ({ oldClause, newClause }) => {
        const { next } = replaceClauseInQuery($.model.omniInput, oldClause, newClause);
        return $.evolve({
          omniInput: next,
          omniCursor: next.length,
          omniIndex: 0,
          omniCompleteOpen: false,
          omniCompleteIndex: 0,
        }).run(HtmlCommand.focus(OmniInputRef, () => Msg.Noop()));
      },

      OmniCustomClauseValue: ({ oldClause, field, op }) => {
        const tools = getStudyTools();
        const starter =
          field === "tag"
            ? `${field} ${op} #`
            : field === "plan"
              ? `${field} ${op} ""`
              : `${field} ${op} `;
        const { next, insertStart } = replaceClauseInQuery($.model.omniInput, oldClause, starter);
        const nextCur = smartCaretAfterInsert(insertStart, starter);
        const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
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

      OmniSetGroupBy: ({ groupBy }) => {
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

      OmniPinAsRule: ({ style }) => {
        const tools = getStudyTools();
        const whereExpr = tools ? tools.extractQueryWhereExpr($.model.omniInput) : null;
        if (!whereExpr) return $.model;
        const label = whereExpr.length > 36 ? `${whereExpr.slice(0, 36)}…` : whereExpr;
        const nextSource = applyRuleToSource($.model.source, label, whereExpr, style as MarkStyle, activeHumanActor($.model));
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          openPanel: "none",
          filterPickerOpen: false,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      VerifyLine: ({ line }) => {
        const nextSource = verifyLineInSource($.model.source, line, activeHumanActor($.model));
        const nextCommits = appendCommitIfChanged($.model.commits, `Verify AI proposal (line ${line})`, nextSource, $.model.layers);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          commits: nextCommits,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      DeleteLines: ({ startLine, endLine }) => {
        const nextSource = deleteLinesFromSource($.model.source, startLine, endLine);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      ApplyFix: ({ line, code }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const doc = parseDocument($.model.source);
        const diag = doc.diagnostics.find((d) => d.line === line && d.code === code);
        if (!diag) return $.model;
        if (diag.fixKind === "normalize-ref") {
          return $.run(FormatWithWasm.make({ source: $.model.source }).pipe(Command.map((source) => Msg.FormattedSource({ source }))));
        }
        const nextSource = tools.applyDiagnosticFix($.model.source, diag);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          chapterEditorDraft: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      ApplyGuideFix: ({ line, code, fixId }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const doc = parseDocument($.model.source);
        const guided = tools.guideDocumentDiagnostics($.model.source, doc.diagnostics, {
          currentChapter: $.model.currentChapter,
        });
        const item = guided.find((g) => g.line === line && g.code === code);
        const fix = item?.fixes.find((f) => f.id === fixId) ?? item?.fixes[0];
        if (!fix) return $.model;
        if (fix.kind === "format") {
          return $.run(FormatWithWasm.make({ source: $.model.source }).pipe(Command.map((source) => Msg.FormattedSource({ source }))));
        }
        const nextSource = tools.applyGuideFix($.model.source, fix);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          chapterEditorDraft: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      ApplyAllGuideFixes: () => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        let nextSource = $.model.source;
        for (let pass = 0; pass < 3; pass++) {
          const doc = parseDocument(nextSource);
          const guided = tools.guideDocumentDiagnostics(nextSource, doc.diagnostics, {
            currentChapter: $.model.currentChapter,
          });
          let targetGuided: readonly GuidedDiagnostic[] = guided;
          if ($.model.scriptScope === "chapter") {
            const slice = extractChapterScript(nextSource, $.model.currentChapter);
            const lineMap =
              pass === 0 ? resolveChapterSliceLineMap($.model, slice) : slice.lineMap;
            if (lineMap) {
              const visibleFullLines = new Set(lineMap.filter((n): n is number => n !== null));
              targetGuided = guided.filter((g) => visibleFullLines.has(g.line));
            }
          }
          const updated = tools.applyAllGuideFixes(nextSource, targetGuided);
          if (updated === nextSource) break;
          nextSource = updated;
        }
        if (nextSource === $.model.source) return $.model;
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          chapterEditorDraft: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },

      SetScriptTab: ({ tab }) => {
        const step = $.evolve({ scriptTab: tab, copiedItem: null, exportMenuOpen: false });
        return tab === "spec" && $.model.skillMd === null
          ? step.run(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))))
          : step;
      },

      SetScriptScope: ({ scope }) =>
        $.evolve({
          scriptScope: scope,
          chapterEditorDraft: null,
          editorCompleteOpen: false,
          editorCompleteIndex: 0,
        }),

      EditorInput: ({ value, cursor }) => {
        const tools = getStudyTools();
        const nextSource =
          $.model.scriptScope === "chapter"
            ? spliceChapterScript($.model.source, $.model.currentChapter, value)
            : value;
        const scriptCtx = buildScriptCompleteContext(
          nextSource,
          $.model.layers,
          $.model.translation,
          $.model.currentChapter,
          activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
        );
        const items = tools ? tools.completeScript(value, cursor, $.model.translation, demoStudyProvider, scriptCtx) : [];
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
        if ($.model.scriptScope === "chapter") {
          return $.evolve({
            source: nextSource,
            presetId: "saved",
            chapterEditorDraft: {
              chapter: $.model.currentChapter,
              sourceSnapshot: nextSource,
              text: value,
            },
            editorCursor: cursor,
            editorCompleteOpen: items.length > 0,
            editorCompleteIndex: 0,
            syncEditRev: nextRev,
            ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
          }).run(...persistSourceCmds($.model, nextModel, nextRev));
        }
        return $.evolve({
          source: value,
          presetId: "saved",
          chapterEditorDraft: null,
          editorCursor: cursor,
          editorCompleteOpen: items.length > 0,
          editorCompleteIndex: 0,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, value),
        }).run(...persistSourceCmds($.model, { ...$.model, source: value, presetId: "saved", syncEditRev: nextRev }, nextRev));
      },

      EditorCursorMoved: ({ cursor }) => $.evolve({ editorCursor: cursor }),

      EditorCompleteMove: ({ delta }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const activeText = getActiveEditorText($.model);
        const scriptCtx = buildScriptCompleteContext(
          $.model.source,
          $.model.layers,
          $.model.translation,
          $.model.currentChapter,
          activeHumanActor($.model),
        );
        const items = tools.completeScript(activeText, $.model.editorCursor, $.model.translation, demoStudyProvider, scriptCtx);
        if (items.length === 0) return $.model;
        return $.evolve({
          editorCompleteIndex: ($.model.editorCompleteIndex + delta + items.length) % items.length,
        });
      },

      EditorCompleteAccept: ({ index }) => {
        const tools = getStudyTools();
        if (!tools) return $.model;
        const activeText = getActiveEditorText($.model);
        const scriptCtx = buildScriptCompleteContext(
          $.model.source,
          $.model.layers,
          $.model.translation,
          $.model.currentChapter,
          activeHumanActor($.model),
        );
        const items = tools.completeScript(activeText, $.model.editorCursor, $.model.translation, demoStudyProvider, scriptCtx);
        const picked = items[index] ?? items[0];
        if (!picked) return $.evolve({ editorCompleteOpen: false });
        const nextActiveText =
          activeText.slice(0, picked.replaceStart) +
          picked.insertText +
          activeText.slice(picked.replaceEnd);
        const nextCur = smartCaretAfterInsert(picked.replaceStart, picked.insertText);
        const nextSource =
          $.model.scriptScope === "chapter"
            ? spliceChapterScript($.model.source, $.model.currentChapter, nextActiveText)
            : nextActiveText;
        const nextCtx = buildScriptCompleteContext(
          nextSource,
          $.model.layers,
          $.model.translation,
          $.model.currentChapter,
          activeHumanActor({ ...$.model, source: nextSource, presetId: "saved" }),
        );
        const nextItems = tools.completeScript(nextActiveText, nextCur, $.model.translation, demoStudyProvider, nextCtx);
        const keepOpen =
          nextItems.length > 0 &&
          (picked.insertText.endsWith(" ") ||
            picked.insertText.endsWith("#") ||
            picked.insertText.endsWith('"') ||
            picked.insertText.endsWith("["));
        const nextRev = $.model.syncEditRev + 1;
        if ($.model.scriptScope === "chapter") {
          const nextModel = { ...$.model, source: nextSource, presetId: "saved", syncEditRev: nextRev };
          return $.evolve({
            source: nextSource,
            presetId: "saved",
            chapterEditorDraft: {
              chapter: $.model.currentChapter,
              sourceSnapshot: nextSource,
              text: nextActiveText,
            },
            editorCursor: nextCur,
            editorCompleteOpen: keepOpen,
            editorCompleteIndex: 0,
            syncEditRev: nextRev,
            ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
          }).run(
            ...persistSourceCmds($.model, nextModel, nextRev, [
              HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
              HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
            ]),
          );
        }
        const nextAllModel = { ...$.model, source: nextActiveText, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextActiveText,
          presetId: "saved",
          chapterEditorDraft: null,
          editorCursor: nextCur,
          editorCompleteOpen: keepOpen,
          editorCompleteIndex: 0,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextActiveText),
        }).run(
          ...persistSourceCmds($.model, nextAllModel, nextRev, [
            HtmlCommand.focus(ScriptEditorRef, () => Msg.Noop()),
            HtmlCommand.select(ScriptEditorRef, () => Msg.Noop(), { start: nextCur, end: nextCur }),
          ]),
        );
      },

      EditorCompleteClose: () => $.evolve({ editorCompleteOpen: false }),
      FormatSource: () =>
        $.run(
          FormatWithWasm.make({ source: $.model.source }).pipe(
            Command.map((source) => Msg.FormattedSource({ source })),
          ),
        ),
      FormattedSource: ({ source: nextSource }) => {
        const nextCommits = appendCommitIfChanged($.model.commits, "Format canonically", nextSource, $.model.layers);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          chapterEditorDraft: null,
          commits: nextCommits,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      ApplyOrder: ({ mode }) =>
        $.run(
          OrderWithWasm.make({
            source: $.model.source,
            mode,
            commits: [...$.model.commits],
            openScript: false,
          }).pipe(Command.map((res) => Msg.OrderedSource(res))),
        ),
      OrderedSource: ({ source: nextSource, mode, openScript }) => {
        const nextCommits = appendCommitIfChanged($.model.commits, `Order script: ${mode}`, nextSource, $.model.layers);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, orderMode: mode, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          presetId: "saved",
          chapterEditorDraft: null,
          orderMode: mode,
          commits: nextCommits,
          openPanel: openScript ? "script" : $.model.openPanel,
          scriptTab: openScript ? "source" : $.model.scriptTab,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      ExportLeaf: () =>
        $.evolve({ exportMenuOpen: false }).run(
          ExportLeafFile.make({ filename: "interleaf-study.leaf", source: $.model.source }),
        ),
      ExportMarkdown: ({ wikilinks }) =>
        $.evolve({ exportMenuOpen: false }).run(
          ExportMarkdownFile.make({
            filename: wikilinks ? "interleaf-obsidian.md" : "interleaf-study.md",
            source: $.model.source,
            wikilinks,
          }),
        ),
      ExportHtml: () =>
        $.evolve({ exportMenuOpen: false }).run(
          ExportHtmlFile.make({ filename: "interleaf-study.html", source: $.model.source }),
        ),
      ExportCsv: () =>
        $.evolve({ exportMenuOpen: false }).run(
          ExportCsvFile.make({ filename: "interleaf-study.csv", source: $.model.source }),
        ),
      ExportJson: () =>
        $.evolve({ exportMenuOpen: false }).run(
          ExportJsonFile.make({ filename: "interleaf-study.json", source: $.model.source }),
        ),
      OpenShareModal: ({ scope: optScope, query: optQuery }) => {
        const scope: ShareScopeKind = optScope ?? "full";
        const effectiveQ =
          scope === "query"
            ? (optQuery ?? "")
            : scope === "chapter"
              ? $.model.currentChapter
              : scope === "book"
                ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
                : "";
        const docTitle = parseDocument($.model.source).header.title;
        const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
        const nextSeq = $.model.shareReqSeq + 1;
        return $.evolve({
          openPanel: "none",
          exportMenuOpen: false,
          shareModalOpen: true,
          shareScope: scope,
          shareQuery: optQuery ?? "",
          shareTitle: nextTitle,
          shareReqSeq: nextSeq,
          shareBuilding: true,
          shareUrl: null,
          shareHashChars: 0,
          shareTooLarge: false,
          shareSummary: "",
          sharePreviewLeaf: "",
          sharePreviewOpen: false,
          shareError: null,
          shareCopied: false,
        }).run(
          BuildShareLink.make({
            requestSeq: nextSeq,
            source: $.model.source,
            query: effectiveQ,
            titleOverride: nextTitle,
            translation: $.model.translation,
          }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
        );
      },
      CloseShareModal: () => $.evolve({ shareModalOpen: false, shareCopied: false }),
      SetShareScope: ({ scope }) => {
        const effectiveQ =
          scope === "query"
            ? $.model.shareQuery
            : scope === "chapter"
              ? $.model.currentChapter
              : scope === "book"
                ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
                : "";
        const docTitle = parseDocument($.model.source).header.title;
        const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
        const nextSeq = $.model.shareReqSeq + 1;
        return $.evolve({
          shareScope: scope,
          shareTitle: nextTitle,
          shareReqSeq: nextSeq,
          shareBuilding: true,
          shareError: null,
          shareCopied: false,
        }).run(
          BuildShareLink.make({
            requestSeq: nextSeq,
            source: $.model.source,
            query: effectiveQ,
            titleOverride: nextTitle,
            translation: $.model.translation,
          }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
        );
      },
      SetShareQuery: ({ value }) => {
        const nextSeq = $.model.shareReqSeq + 1;
        return $.evolve({
          shareScope: "query",
          shareQuery: value,
          shareReqSeq: nextSeq,
          shareBuilding: true,
          shareError: null,
          shareCopied: false,
        }).run(
          BuildShareLink.make({
            requestSeq: nextSeq,
            source: $.model.source,
            query: value,
            titleOverride: $.model.shareTitle,
            translation: $.model.translation,
          }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
        );
      },
      SetShareTitle: ({ value }) => {
        const scope = $.model.shareScope;
        const effectiveQ =
          scope === "query"
            ? $.model.shareQuery
            : scope === "chapter"
              ? $.model.currentChapter
              : scope === "book"
                ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
                : "";
        const nextSeq = $.model.shareReqSeq + 1;
        return $.evolve({
          shareTitle: value,
          shareReqSeq: nextSeq,
          shareBuilding: true,
          shareCopied: false,
        }).run(
          BuildShareLink.make({
            requestSeq: nextSeq,
            source: $.model.source,
            query: effectiveQ,
            titleOverride: value,
            translation: $.model.translation,
          }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
        );
      },
      ToggleSharePreview: () => $.evolve({ sharePreviewOpen: !$.model.sharePreviewOpen }),
      ShareLinkBuilt: (res) => {
        if (res.requestSeq !== $.model.shareReqSeq) return $.model;
        return $.evolve({
          shareBuilding: false,
          shareUrl: res.ok ? res.url : null,
          shareHashChars: res.hashChars,
          shareTooLarge: res.tooLarge,
          shareSummary: res.summary,
          sharePreviewLeaf: res.leafSource,
          shareError: res.ok ? null : res.error,
        });
      },
      CopyShareLink: () => {
        const url = $.model.shareUrl;
        if (!url || $.model.shareTooLarge) return $.model;
        return $.evolve({ shareCopied: true }).run(CopyToClipboard.make({ text: url }));
      },
      OpenSharePreview: () => {
        const url = $.model.shareUrl;
        if (!url || $.model.shareTooLarge) return $.model;
        return $.run(OpenUrlInNewTab.make({ url }));
      },
      ObsidianLinkFolder: () =>
        $.evolve({ obsSyncing: true, obsError: null }).run(
          LinkObsidianFolder.make({ localSource: $.model.source }).pipe(
            Command.map(mapObsidianOutcome),
          ),
        ),
      ObsidianSyncNow: () =>
        $.evolve({ obsSyncing: true, obsError: null }).run(
          SyncObsidianFolder.make({ localSource: $.model.source }).pipe(
            Command.map(mapObsidianOutcome),
          ),
        ),
      ObsidianUnlinkFolder: () =>
        $.evolve({
          obsFolderName: null,
          obsLastSyncedAt: null,
          obsSyncing: false,
          obsStatusNote: null,
          obsError: null,
        }).run(UnlinkObsidianFolder.make()),
      ObsidianSyncDone: ({ ok, folderName, source, filesWritten, bookCount, importedMdCount, lastSyncedAt, error }) => {
        if (!ok) {
          return $.evolve({
            obsSyncing: false,
            obsError: error,
          });
        }
        const nextSource = source && source.trim() ? source : $.model.source;
        const sourceChanged = nextSource !== $.model.source;
        const noteParts = [`${filesWritten} files`, `${bookCount} ${bookCount === 1 ? "book" : "books"}`];
        if (importedMdCount > 0) {
          noteParts.push(`imported ${importedMdCount} .md`);
        }
        const statusNote = `Synced ${noteParts.join(" · ")}`;
        if (sourceChanged) {
          const nextCommits = appendCommitIfChanged(
            $.model.commits,
            `Sync Obsidian folder (${folderName ?? "vault"})`,
            nextSource,
            $.model.layers,
          );
          const nextRev = $.model.syncEditRev + 1;
          const nextModel = {
            ...$.model,
            source: nextSource,
            presetId: "saved",
            commits: nextCommits,
            syncEditRev: nextRev,
          };
          return $.evolve({
            source: nextSource,
            presetId: "saved",
            chapterEditorDraft: null,
            commits: nextCommits,
            syncEditRev: nextRev,
            ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
            obsFolderName: folderName ?? $.model.obsFolderName,
            obsLastSyncedAt: lastSyncedAt ?? Date.now(),
            obsSyncing: false,
            obsStatusNote: statusNote,
            obsError: null,
          }).run(...persistSourceCmds($.model, nextModel, nextRev));
        }
        return $.evolve({
          obsFolderName: folderName ?? $.model.obsFolderName,
          obsLastSyncedAt: lastSyncedAt ?? Date.now(),
          obsSyncing: false,
          obsStatusNote: statusNote,
          obsError: null,
        });
      },
      ToggleGitHubSection: () => $.evolve({ ghSectionOpen: !$.model.ghSectionOpen, coldBackupError: null, ghError: null }),
      ToggleExportsSection: () => $.evolve({ exportsSectionOpen: !$.model.exportsSectionOpen }),
      ToggleExportMenu: () => $.evolve({ exportMenuOpen: !$.model.exportMenuOpen }),
      OpenExportMenu: () => $.evolve({ openPanel: "script", scriptTab: "source", exportMenuOpen: true }),
      CloseExportMenu: () => $.evolve({ exportMenuOpen: false }),
      QuickAddChapterNote: () => {
        const firstVerse = `${$.model.currentChapter}.1`;
        return $.evolve({
          openPanel: "none",
          selAnchor: firstVerse,
          selFocus: firstVerse,
          isDragging: false,
          selectedPhrase: null,
          editingNoteStart: null,
          editingNoteEnd: null,
          inlineDraft: "",
          inlineCursor: 0,
          inlineCompleteOpen: false,
        }).run(HtmlCommand.focus(InlineInputRef, () => Msg.Noop()));
      },
      DismissImportError: () => $.evolve({ importError: null }),
      ColdBackupAction: ({ action }) =>
        $.evolve({ coldBackupBusy: true, coldBackupError: null }).run(
          RunColdBackupAction.make({ action }).pipe(
            Command.map((res) =>
              Msg.ColdBackupDone({
                ok: res.ok,
                connected: res.status?.connected ?? $.model.coldBackupConnected,
                owner: res.status?.owner ?? $.model.coldBackupOwner,
                repo: res.status?.repo ?? $.model.coldBackupRepo,
                branch: res.status?.branch ?? $.model.coldBackupBranch,
                path: res.status?.path ?? $.model.coldBackupPath,
                dirty: res.status?.dirty ?? false,
                lastBackedUpAt: res.status?.lastBackedUpAt ?? $.model.coldBackupLastAt,
                nextBackupAt: res.status?.nextBackupAt ?? null,
                error: res.error ?? res.status?.lastError ?? null,
              }),
            ),
          ),
        ),
      ColdBackupDisconnect: () =>
        $.evolve({ coldBackupBusy: true, coldBackupError: null }).run(
          DisconnectColdBackup.make().pipe(
            Command.map((res) =>
              Msg.ColdBackupDone({
                ok: res.ok,
                connected: false,
                owner: null,
                repo: null,
                branch: "main",
                path: "study.leaf",
                dirty: false,
                lastBackedUpAt: null,
                nextBackupAt: null,
                error: res.error ?? null,
              }),
            ),
          ),
        ),
      ColdBackupDone: ({ ok, connected, owner, repo, branch, path, dirty, lastBackedUpAt, nextBackupAt, error }) =>
        $.evolve({
          coldBackupBusy: false,
          coldBackupConnected: connected,
          coldBackupOwner: owner,
          coldBackupRepo: repo,
          coldBackupBranch: branch ?? "main",
          coldBackupPath: path ?? "study.leaf",
          coldBackupDirty: dirty,
          coldBackupLastAt: lastBackedUpAt,
          coldBackupNextAt: nextBackupAt,
          coldBackupError: ok ? null : (error ?? "GitHub cold backup failed."),
          ghStatus: "disconnected",
          ghSectionOpen: !ok && !connected ? true : false,
          ghTokenFormOpen: false,
          ghTokenDraft: "",
          ghRepos: [],
          ghError: null,
        }),
      DismissWelcome: () => $.evolve({ welcomeDismissed: true }),
      FileDropHover: ({ active }) => $.evolve({ fileDropActive: active }),
      AccountStartSignIn: () =>
        $.evolve({ accountStatus: "connecting", accountError: null }).run(
          StartRouteBibleSignIn.make().pipe(
            Command.map((res) => (res.error ? Msg.AccountSignInFailed({ error: res.error }) : Msg.Noop())),
          ),
        ),
      AccountSignInFailed: ({ error }) =>
        $.evolve({ accountStatus: "disconnected", accountError: error }),
      AccountSignOut: () =>
        $.evolve({
          accountUserId: null,
          accountUserName: null,
          accountOrigin: null,
          accountStatus: "disconnected",
          accountJustSignedIn: false,
          accountRev: 0,
          accountMarksCount: 0,
          accountNotesCount: 0,
          accountReadsCount: 0,
          accountError: null,
          coldBackupConfigured: false,
          coldBackupConnected: false,
          coldBackupOwner: null,
          coldBackupRepo: null,
          coldBackupBranch: "main",
          coldBackupPath: "study.leaf",
          coldBackupDirty: false,
          coldBackupLastAt: null,
          coldBackupNextAt: null,
          coldBackupBusy: false,
          coldBackupError: null,
        }).run(SignOutRouteBible.make()),
      AccountEventReceived: ({ type, status, rev, source, userId, userName, self, marks, notes, reads, coldBackup, error }) => {
        if (type === "status" && status) {
          return $.evolve({
            accountStatus: status,
            accountUserId: status === "disconnected" ? null : (userId ?? $.model.accountUserId),
            accountUserName: status === "disconnected" ? null : (userName ?? $.model.accountUserName),
          });
        }
        if (type === "error") {
          return $.evolve({ accountError: error ?? "route.bible account sync error." });
        }
        if ((type === "snapshot" || type === "sync_update") && source && source.trim()) {
          const cbPatch = coldBackup
            ? {
                coldBackupConfigured: coldBackup.configured,
                coldBackupConnected: coldBackup.connected,
                coldBackupOwner: coldBackup.owner,
                coldBackupRepo: coldBackup.repo,
                coldBackupBranch: coldBackup.branch,
                coldBackupPath: coldBackup.path,
                coldBackupDirty: coldBackup.dirty,
                coldBackupLastAt: coldBackup.lastBackedUpAt,
                coldBackupNextAt: coldBackup.nextBackupAt,
                coldBackupError: coldBackup.lastError,
              }
            : {};
          const hasLeafContent = (src: string): boolean => {
            const parsed = parseDocument(src);
            return parsed.artifacts.length > 0 || parsed.chains.length > 0 || parsed.rules.length > 0;
          };
          const isUserStudy = !PRESETS.some((p) => p.id === $.model.presetId);
          const localHasContent = isUserStudy && hasLeafContent($.model.source);
          const serverHasContent = hasLeafContent(source);

          // 1. Never overwrite a non-empty local study with an empty cloud `.leaf` header (regardless of rev).
          // 2. On fresh OAuth sign-in, if BOTH local and cloud have content and differ, union-merge instead of wiping local!
          if (
            type === "snapshot" &&
            localHasContent &&
            (!serverHasContent || ($.model.accountJustSignedIn && hasSemanticLeafChanges(source, $.model.source)))
          ) {
            const nextModel = {
              ...$.model,
              ...cbPatch,
              presetId: "saved",
              accountUserId: userId ?? $.model.accountUserId,
              accountUserName: userName ?? $.model.accountUserName,
              accountStatus: "connected" as const,
              accountJustSignedIn: false,
              accountRev: rev ?? $.model.accountRev,
              accountMarksCount: marks ?? $.model.accountMarksCount,
              accountNotesCount: notes ?? $.model.accountNotesCount,
              accountReadsCount: reads ?? $.model.accountReadsCount,
              accountError: null,
              welcomeDismissed: true,
            };
            return $.set(nextModel).run(
              persistCmd(nextModel),
              SendAccountEdit.make({ source: $.model.source, forceUnion: true }),
            );
          }

          const changed = !self && hasSemanticLeafChanges($.model.source, source);
          const nextCommits =
            changed && localHasContent
              ? appendCommitIfChanged($.model.commits, "Auto-save before account sync", $.model.source, $.model.layers)
              : $.model.commits;
          const nextModel = changed
            ? {
                ...$.model,
                ...cbPatch,
                source,
                commits: nextCommits,
                presetId: "saved",
                chapterEditorDraft: null,
                accountUserId: userId ?? $.model.accountUserId,
                accountUserName: userName ?? $.model.accountUserName,
                accountStatus: "connected" as const,
                accountJustSignedIn: false,
                accountRev: rev ?? $.model.accountRev,
                accountMarksCount: marks ?? $.model.accountMarksCount,
                accountNotesCount: notes ?? $.model.accountNotesCount,
                accountReadsCount: reads ?? $.model.accountReadsCount,
                accountError: null,
                welcomeDismissed: true,
              }
            : {
                ...$.model,
                ...cbPatch,
                accountUserId: userId ?? $.model.accountUserId,
                accountUserName: userName ?? $.model.accountUserName,
                accountStatus: "connected" as const,
                accountJustSignedIn: false,
                accountRev: rev ?? $.model.accountRev,
                accountMarksCount: marks ?? $.model.accountMarksCount,
                accountNotesCount: notes ?? $.model.accountNotesCount,
                accountReadsCount: reads ?? $.model.accountReadsCount,
                accountError: null,
              };
          return changed ? $.set(nextModel).run(persistCmd(nextModel)) : $.set(nextModel);
        }
        return $.model;
      },
      ExportGitRepo: () => {
        const author = activeHumanActor($.model);
        return $.evolve({ exportMenuOpen: false }).run(
          ExportGitBundle.make({
            filename: "interleaf-study.bundle",
            authorName: author,
            commits: [...$.model.commits],
            currentSource: $.model.source,
            currentLayers: [...$.model.layers],
          }),
        );
      },
      OpenGraphView: ({ tab }) => {
        const url = tab === "history" ? "/graph?tab=history" : "/graph";
        return $.run(persistCmd($.model), NavigateToUrl.make({ url }));
      },
      CommitDraftInput: ({ value }) => $.evolve({ commitDraft: value }),
      ToggleCommitDiff: ({ id }) =>
        $.evolve({ expandedCommitId: $.model.expandedCommitId === id ? null : id }),
      SaveCommitSnapshot: () => {
        const msg = $.model.commitDraft.trim() || "Update study.leaf";
        const nextCommits = appendCommitIfChanged($.model.commits, msg, $.model.source, $.model.layers);
        const cmds: AppCmd[] = [persistCmd({ ...$.model, commits: nextCommits })];
        if (isGitHubConnected($.model)) {
          cmds.push(
            PushGitHubStudy.make({
              localSource: $.model.source,
              layers: [...$.model.layers],
              message: msg,
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        return $.evolve({
          commits: nextCommits,
          commitDraft: "",
          ghStatus: isGitHubConnected($.model) ? "syncing" : $.model.ghStatus,
          ghError: null,
        }).run(...cmds);
      },
      RestoreCommit: ({ id }) => {
        const target = $.model.commits.find((c) => c.id === id);
        if (!target) return $.model;
        const withBackup = appendCommitIfChanged(
          $.model.commits,
          "Auto-save before restore",
          $.model.source,
          $.model.layers,
        );
        const nextCommits = appendCommitIfChanged(
          withBackup,
          `Restore: ${target.message}`,
          target.source,
          target.layers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = {
          ...$.model,
          source: target.source,
          layers: [...target.layers],
          commits: nextCommits,
          presetId: "saved",
          syncEditRev: nextRev,
        };
        return $.evolve({
          source: target.source,
          presetId: "saved",
          layers: [...target.layers],
          commits: nextCommits,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, target.source),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      ImportLeaf: () =>
        $.evolve({ exportMenuOpen: false, pasteImportOpen: false }).run(
          ImportLeafFile.make().pipe(Command.map((file) => Msg.LoadedLeafFile({ file }))),
        ),
      OpenPasteImport: () =>
        $.evolve({
          openPanel: "script",
          scriptTab: "source",
          pasteImportOpen: !$.model.pasteImportOpen,
          exportMenuOpen: false,
          importError: null,
        }),
      ClosePasteImport: () => $.evolve({ pasteImportOpen: false, pasteImportDraft: "" }),
      PasteImportInput: ({ value }) => $.evolve({ pasteImportDraft: value }),
      SubmitPasteImport: () => {
        const raw = $.model.pasteImportDraft;
        if (!raw.trim()) {
          return $.evolve({
            importError: {
              filename: "pasted-study.txt",
              format: "empty",
              error: "Nothing to import yet.",
              hint: "Paste highlights, margin notes, HTML, CSV, or plain text with Bible references (e.g. Romans 8:1-2).",
              warnings: [],
            },
          });
        }
        return $.evolve({ pasteImportOpen: false }).run(
          ImportWithWasm.make({ filename: "pasted-study.txt", content: raw }).pipe(
            Command.map((pending) => Msg.ImportReady({ pending })),
          ),
        );
      },
      LoadedLeafFile: ({ file }) => {
        if (!file) return $.model;
        if (!file.content.trim()) {
          return $.evolve({
            pendingImport: null,
            importError: {
              filename: file.filename,
              format: "empty",
              error: `"${file.filename}" is empty.`,
              hint: "Choose a file containing Bible highlights, notes, cross-references, or reading logs.",
              warnings: [],
            },
            openPanel: "script",
            scriptTab: "source",
          });
        }
        return $.run(
          ImportWithWasm.make({ filename: file.filename, content: file.content }).pipe(
            Command.map((pending) => Msg.ImportReady({ pending })),
          ),
        );
      },
      ImportReady: ({ pending }) =>
        pending.ok
          ? $.evolve({
              pendingImport: pending,
              importError: null,
              pasteImportOpen: false,
              pasteImportDraft: "",
              openPanel: "script",
              scriptTab: "source",
              dataRev: $.model.dataRev + 1,
            })
          : $.evolve({
              pendingImport: null,
              importError: {
                filename: pending.filename,
                format: pending.format,
                error: pending.error ?? `Could not import "${pending.filename}".`,
                hint:
                  pending.hint ??
                  "Supported formats: .leaf, route.bible (.leaf, .jsonl), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.",
                warnings: [...pending.warnings],
              },
              openPanel: "script",
              scriptTab: "source",
            }),
      SetImportTag: ({ tag }) =>
        $.model.pendingImport
          ? $.evolve({ pendingImport: { ...$.model.pendingImport, tag } })
          : $.model,
      CommitImportMerge: () => {
        const p = $.model.pendingImport;
        const tools = getStudyTools();
        if (!p || !tools) return $.model;
        const importedTagged = applyImportTags(p);
        const combined = tools.combineDocumentsToSource(
          [
            { name: PRIMARY_FILE_NAME, source: $.model.source },
            { name: p.filename, source: importedTagged },
          ],
          { dedupe: true },
        ).source;
        const nextCommits = appendCommitIfChanged(
          $.model.commits,
          `Import & merge ${p.filename} (${p.format})`,
          combined,
          $.model.layers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: combined, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: combined,
          commits: nextCommits,
          presetId: "saved",
          pendingImport: null,
          importError: null,
          pasteImportOpen: false,
          pasteImportDraft: "",
          exportMenuOpen: false,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, combined),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      CommitImportLayer: () => {
        const p = $.model.pendingImport;
        if (!p) return $.model;
        const layerSource = applyImportTags(p);
        const layerName = sanitizeLayerFilename(
          p.filename.endsWith(".leaf") ? p.filename : `${p.filename.replace(/\.[^.]+$/, "")}.leaf`,
        );
        const nextLayers = [
          ...$.model.layers.filter((l) => sanitizeLayerFilename(l.name) !== layerName),
          { id: `layer:${layerName}`, name: layerName, source: layerSource, enabled: true },
        ];
        const nextCommits = appendCommitIfChanged(
          $.model.commits,
          `Mount layer ${layerName}`,
          $.model.source,
          nextLayers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, layers: nextLayers, commits: nextCommits, syncEditRev: nextRev };
        return $.evolve({
          layers: nextLayers,
          commits: nextCommits,
          pendingImport: null,
          importError: null,
          pasteImportOpen: false,
          pasteImportDraft: "",
          exportMenuOpen: false,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, $.model.source, nextLayers),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      CommitImportReplace: () => {
        const p = $.model.pendingImport;
        if (!p) return $.model;
        const nextSource = applyImportTags(p);
        const hasErr = parseDocument(nextSource).diagnostics.some((d) => d.severity === "error");
        const nextCommits = appendCommitIfChanged(
          $.model.commits,
          `Replace with ${p.filename} (${p.format})`,
          nextSource,
          $.model.layers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: nextSource, commits: nextCommits, presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: nextSource,
          commits: nextCommits,
          presetId: "saved",
          pendingImport: null,
          importError: null,
          pasteImportOpen: false,
          pasteImportDraft: "",
          exportMenuOpen: false,
          openPanel: hasErr ? "script" : "none",
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      CancelImport: () => $.evolve({ pendingImport: null }),
      ToggleLayer: ({ id }) => {
        const nextLayers = $.model.layers.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l));
        return $.evolve({ layers: nextLayers }).run(persistCmd({ ...$.model, layers: nextLayers }));
      },
      RemoveLayer: ({ id }) => {
        const nextLayers = $.model.layers.filter((l) => l.id !== id);
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, layers: nextLayers, syncEditRev: nextRev };
        return $.evolve({
          layers: nextLayers,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, $.model.source, nextLayers),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      FoldLayerIntoPrimary: ({ id }) => {
        const target = $.model.layers.find((l) => l.id === id);
        const tools = getStudyTools();
        if (!target || !tools) return $.model;
        const layerTag = tools.tagFromFilename(target.name);
        const taggedLayer = layerTag
          ? tools.combineDocumentsToSource([{ name: target.name, source: target.source }], {
              extraTags: [layerTag],
              dedupe: true,
            }).source
          : target.source;
        const combined = tools.combineDocumentsToSource(
          [
            { name: PRIMARY_FILE_NAME, source: $.model.source },
            { name: target.name, source: taggedLayer },
          ],
          { dedupe: true },
        ).source;
        const nextLayers = $.model.layers.filter((l) => l.id !== id);
        const nextCommits = appendCommitIfChanged(
          $.model.commits,
          `Fold layer ${target.name} into primary file`,
          combined,
          nextLayers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = {
          ...$.model,
          source: combined,
          layers: nextLayers,
          commits: nextCommits,
          presetId: "saved",
          syncEditRev: nextRev,
        };
        return $.evolve({
          source: combined,
          presetId: "saved",
          layers: nextLayers,
          commits: nextCommits,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, combined, nextLayers),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      CopySkillCurl: () =>
        $.evolve({ copiedItem: "curl" }).run(CopyToClipboard.make({ text: SKILL_INSTALL_CURL })),
      CopySkillMd: () =>
        $.evolve({ copiedItem: "skill" }).run(CopySkillFromUrl.make()),
      OpenSyncPanel: () => {
        const cmds: AppCmd[] = [];
        if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        const step = $.evolve({
          openPanel: "script",
          scriptTab: "history",
          ghError: null,
        });
        return cmds.length > 0 ? step.run(...cmds) : step;
      },
      VaultHydrated: ({
        source,
        layers,
        commits,
        oauthEnabled,
        connection,
        obsidianFolder,
        account,
        accountJustSignedIn,
        accountError,
        oauthCode,
        oauthInstallationId,
        oauthError,
      }) => {
        const nextSource = source && source.trim() ? source : $.model.source;
        const nextLayers = layers.length > 0 ? [...layers] : [...$.model.layers];
        const nextCommits = commits.length > $.model.commits.length ? [...commits] : [...$.model.commits];
        const obsName = obsidianFolder?.folderName ?? $.model.obsFolderName;
        const obsSyncedAt = obsidianFolder?.lastSyncedAt ?? $.model.obsLastSyncedAt;
        const cmds: AppCmd[] = [];
        if (account) {
          cmds.push(ConnectRouteBibleAccount.make());
        }
        const nextAccountStatus = account
          ? $.model.accountStatus === "connected"
            ? ("connected" as const)
            : ("connecting" as const)
          : ("disconnected" as const);

        if (oauthCode) {
          cmds.push(
            CompleteGitHubOAuth.make({ code: oauthCode, installationId: oauthInstallationId }).pipe(
              Command.map((res) =>
                Msg.GitHubOAuthCompleted({
                  ok: res.ok,
                  login: res.login,
                  repos: [...res.repos],
                  error: res.error,
                }),
              ),
            ),
          );
          return $.evolve({
            source: nextSource,
            layers: nextLayers,
            commits: nextCommits,
            presetId: source && source.trim() ? "saved" : $.model.presetId,
            obsFolderName: obsName,
            obsLastSyncedAt: obsSyncedAt,
            accountUserId: account?.userId ?? $.model.accountUserId,
            accountUserName: account?.userName ?? $.model.accountUserName,
            accountOrigin: account?.origin ?? $.model.accountOrigin,
            accountStatus: nextAccountStatus,
            accountJustSignedIn,
            accountError,
            ghSectionOpen: true,
            ghOAuthEnabled: oauthEnabled,
            ghStatus: "connecting",
            ghError: null,
            openPanel: "script",
            scriptTab: "history",
          }).run(...cmds);
        }

        if (connection) {
          lastBackgroundPullAt = Date.now();
          cmds.push(
            PullGitHubStudy.make({
              localSource: nextSource,
              localLayers: nextLayers,
              ignoreEtag: false,
            }).pipe(Command.map(mapSyncOutcome)),
          );
          return $.evolve({
            source: nextSource,
            layers: nextLayers,
            commits: nextCommits,
            presetId: source && source.trim() ? "saved" : $.model.presetId,
            obsFolderName: obsName,
            obsLastSyncedAt: obsSyncedAt,
            accountUserId: account?.userId ?? $.model.accountUserId,
            accountUserName: account?.userName ?? $.model.accountUserName,
            accountOrigin: account?.origin ?? $.model.accountOrigin,
            accountStatus: nextAccountStatus,
            accountJustSignedIn,
            accountError,
            ghSectionOpen: true,
            ghOAuthEnabled: oauthEnabled,
            ghStatus: connection.remoteExists ? "syncing" : "needs_init",
            ghLogin: connection.login,
            ghOwner: connection.owner,
            ghRepo: connection.repo,
            ghBranch: connection.branch,
            ghPath: connection.path,
            ghLastSyncedAt: connection.lastSyncedAt,
            ghAutoSync: connection.autoSync,
            ghRemoteExists: connection.remoteExists,
            ghSyncedSource: connection.syncedSource,
            ghSyncedLayersSig: connection.syncedLayersSig,
            ghError: oauthError,
          }).run(...cmds);
        }

        const fallbackStep = $.evolve({
          source: nextSource,
          layers: nextLayers,
          commits: nextCommits,
          presetId: source && source.trim() ? "saved" : $.model.presetId,
          obsFolderName: obsName,
          obsLastSyncedAt: obsSyncedAt,
          accountUserId: account?.userId ?? $.model.accountUserId,
          accountUserName: account?.userName ?? $.model.accountUserName,
          accountOrigin: account?.origin ?? $.model.accountOrigin,
          accountStatus: nextAccountStatus,
          accountJustSignedIn,
          accountError,
          ghOAuthEnabled: oauthEnabled,
          ghStatus: oauthError ? "error" : "disconnected",
          ghError: oauthError,
          ghSectionOpen: Boolean(oauthError) || $.model.ghSectionOpen,
          openPanel: oauthError ? "script" : $.model.openPanel,
          scriptTab: oauthError ? "history" : $.model.scriptTab,
        });
        return cmds.length > 0 ? fallbackStep.run(...cmds) : fallbackStep;
      },
      GitHubStartOAuth: ({ intent }) =>
        $.evolve({ ghError: null }).run(
          StartGitHubOAuth.make({ intent }).pipe(
            Command.map((res) => (res.error ? Msg.GitHubOAuthFailed({ error: res.error }) : Msg.Noop())),
          ),
        ),
      GitHubOAuthFailed: ({ error }) =>
        $.evolve({ ghStatus: "error", ghError: error, ghTokenFormOpen: true }),
      GitHubOAuthCompleted: ({ ok, login, repos, error }) => {
        if (!ok || !login) {
          return $.evolve({
            ghStatus: "error",
            ghError: error ?? "Could not complete GitHub sign-in.",
          });
        }
        // Single-repo GitHub App happy path:
        // When signed in to route.bible, hand the repo directly to UserLeafDO.alarm() automatic cold backup!
        if (repos.length === 1) {
          const single = repos[0];
          if ($.model.accountUserId) {
            return $.evolve({
              coldBackupBusy: true,
              coldBackupError: null,
              ghLogin: login,
              ghRepos: [...repos],
              ghRepoDraft: single.fullName,
              ghBranchDraft: single.defaultBranch,
              ghError: null,
            }).run(
              EnableColdBackupOAuthRepo.make({
                repoSlug: single.fullName,
                branch: single.defaultBranch,
                path: $.model.ghPathDraft || "study.leaf",
              }).pipe(
                Command.map((res) =>
                  Msg.ColdBackupDone({
                    ok: res.ok,
                    connected: res.status?.connected ?? false,
                    owner: res.status?.owner ?? null,
                    repo: res.status?.repo ?? null,
                    branch: res.status?.branch ?? single.defaultBranch,
                    path: res.status?.path ?? ($.model.ghPathDraft || "study.leaf"),
                    dirty: res.status?.dirty ?? false,
                    lastBackedUpAt: res.status?.lastBackedUpAt ?? null,
                    nextBackupAt: res.status?.nextBackupAt ?? null,
                    error: res.error,
                  }),
                ),
              ),
            );
          }
          const isDefaultDemo = PRESETS.some((p) => p.id === $.model.presetId);
          return $.evolve({
            ghStatus: "syncing",
            ghLogin: login,
            ghRepos: [...repos],
            ghRepoDraft: single.fullName,
            ghBranchDraft: single.defaultBranch,
            ghError: null,
          }).run(
            ConnectGitHubOAuthRepo.make({
              repoSlug: single.fullName,
              branch: single.defaultBranch,
              path: $.model.ghPathDraft || "study.leaf",
              localSource: $.model.source,
              isDefaultDemo,
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        const first = repos[0];
        return $.evolve({
          ghStatus: "picking_repo",
          ghLogin: login,
          ghRepos: [...repos],
          ghRepoDraft: first ? first.fullName : `${login}/bible-study`,
          ghBranchDraft: first ? first.defaultBranch : "main",
          ghError: null,
        });
      },
      GitHubToggleTokenForm: () =>
        $.evolve({ ghTokenFormOpen: !$.model.ghTokenFormOpen, ghError: null }),
      GitHubRepoDraftInput: ({ value }) => $.evolve({ ghRepoDraft: value, ghError: null }),
      GitHubBranchDraftInput: ({ value }) => $.evolve({ ghBranchDraft: value, ghError: null }),
      GitHubPathDraftInput: ({ value }) => $.evolve({ ghPathDraft: value, ghError: null }),
      GitHubTokenDraftInput: ({ value }) => $.evolve({ ghTokenDraft: value, ghError: null }),
      GitHubPickRepo: ({ fullName, branch }) =>
        $.evolve({ ghRepoDraft: fullName, ghBranchDraft: branch, ghError: null }),
      GitHubConnectSubmit: () => {
        if ($.model.accountUserId) {
          const isPicker = $.model.ghStatus === "picking_repo";
          const mapCold = (res: {
            readonly ok: boolean;
            readonly status: {
              readonly connected: boolean;
              readonly owner: string | null;
              readonly repo: string | null;
              readonly branch: string;
              readonly path: string;
              readonly dirty: boolean;
              readonly lastBackedUpAt: number | null;
              readonly nextBackupAt: number | null;
            } | null;
            readonly error: string | null;
          }) =>
            Msg.ColdBackupDone({
              ok: res.ok,
              connected: res.status?.connected ?? false,
              owner: res.status?.owner ?? null,
              repo: res.status?.repo ?? null,
              branch: res.status?.branch ?? ($.model.ghBranchDraft || "main"),
              path: res.status?.path ?? ($.model.ghPathDraft || "study.leaf"),
              dirty: res.status?.dirty ?? false,
              lastBackedUpAt: res.status?.lastBackedUpAt ?? null,
              nextBackupAt: res.status?.nextBackupAt ?? null,
              error: res.error,
            });
          return $.evolve({ coldBackupBusy: true, coldBackupError: null, ghError: null }).run(
            isPicker
              ? EnableColdBackupOAuthRepo.make({
                  repoSlug: $.model.ghRepoDraft,
                  branch: $.model.ghBranchDraft || "main",
                  path: $.model.ghPathDraft || "study.leaf",
                }).pipe(Command.map(mapCold))
              : EnableColdBackupToken.make({
                  repoSlug: $.model.ghRepoDraft,
                  branch: $.model.ghBranchDraft || "main",
                  path: $.model.ghPathDraft || "study.leaf",
                  token: $.model.ghTokenDraft,
                }).pipe(Command.map(mapCold)),
          );
        }
        const isDefaultDemo = PRESETS.some((p) => p.id === $.model.presetId);
        if ($.model.ghStatus === "picking_repo") {
          return $.evolve({ ghStatus: "syncing", ghError: null }).run(
            ConnectGitHubOAuthRepo.make({
              repoSlug: $.model.ghRepoDraft,
              branch: $.model.ghBranchDraft || "main",
              path: $.model.ghPathDraft || "study.leaf",
              localSource: $.model.source,
              isDefaultDemo,
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        return $.evolve({ ghStatus: "connecting", ghError: null }).run(
          ConnectGitHubToken.make({
            repoSlug: $.model.ghRepoDraft,
            branch: $.model.ghBranchDraft || "main",
            path: $.model.ghPathDraft || "study.leaf",
            token: $.model.ghTokenDraft,
            localSource: $.model.source,
            isDefaultDemo,
          }).pipe(Command.map(mapSyncOutcome)),
        );
      },
      GitHubResolveInit: ({ mode }) => {
        if (!isGitHubConnected($.model)) return $.model;
        return $.evolve({ ghStatus: "syncing", ghError: null }).run(
          ResolveGitHubInit.make({
            mode,
            localSource: $.model.source,
            layers: [...$.model.layers],
          }).pipe(Command.map(mapSyncOutcome)),
        );
      },
      GitHubToggleAutoSync: () => {
        const nextAuto = !$.model.ghAutoSync;
        const cmds: AppCmd[] = [SetGitHubAutoSync.make({ enabled: nextAuto })];
        if (nextAuto && isGitHubConnected($.model) && $.model.ghStatus === "pending") {
          cmds.push(
            PushGitHubStudy.make({
              localSource: $.model.source,
              layers: [...$.model.layers],
              message: "Sync study.leaf",
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        return $.evolve({
          ghAutoSync: nextAuto,
          ghStatus:
            nextAuto && isGitHubConnected($.model) && $.model.ghStatus === "pending"
              ? "syncing"
              : $.model.ghStatus,
        }).run(...cmds);
      },
      StartBlankStudy: () => {
        const blank = makeBlankLeafSource(blankStudyAuthorSlug($.model));
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = { ...$.model, source: blank, layers: [], presetId: "saved", syncEditRev: nextRev };
        return $.evolve({
          source: blank,
          layers: [],
          presetId: "saved",
          chapterEditorDraft: null,
          syncEditRev: nextRev,
          ghStatus: nextSyncStatusAfterEdit($.model, blank, []),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      GitHubSyncNow: () => {
        if (!isGitHubConnected($.model)) return $.model;
        if ($.model.ghAutoSync && $.model.ghStatus === "pending") {
          return $.evolve({ ghStatus: "syncing", ghError: null }).run(
            PushGitHubStudy.make({
              localSource: $.model.source,
              layers: [...$.model.layers],
              message: "Sync study.leaf",
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        lastBackgroundPullAt = Date.now();
        return $.evolve({ ghStatus: "syncing", ghError: null }).run(
          PullGitHubStudy.make({
            localSource: $.model.source,
            localLayers: [...$.model.layers],
            ignoreEtag: true,
          }).pipe(Command.map(mapSyncOutcome)),
        );
      },
      GitHubBackgroundPull: () => {
        if (!isGitHubConnected($.model)) return $.model;
        if (
          $.model.ghStatus === "syncing" ||
          $.model.ghStatus === "connecting" ||
          $.model.ghStatus === "needs_init" ||
          $.model.ghStatus === "needs_choice"
        ) {
          return $.model;
        }
        if ($.model.ghAutoSync && $.model.ghStatus === "pending") {
          return $.evolve({ ghStatus: "syncing", ghError: null }).run(
            PushGitHubStudy.make({
              localSource: $.model.source,
              layers: [...$.model.layers],
              message: "Sync study.leaf",
            }).pipe(Command.map(mapSyncOutcome)),
          );
        }
        const now = Date.now();
        if (now - lastBackgroundPullAt < 15_000) return $.model;
        lastBackgroundPullAt = now;
        return $.run(
          PullGitHubStudy.make({
            localSource: $.model.source,
            localLayers: [...$.model.layers],
            ignoreEtag: false,
          }).pipe(Command.map(mapSyncOutcome)),
        );
      },
      GitHubPushDebounceFired: ({ rev, flush }) => {
        if (!flush || !$.model.ghAutoSync || !isGitHubConnected($.model) || rev !== $.model.syncEditRev) {
          return $.model;
        }
        return $.evolve({ ghStatus: "syncing", ghError: null }).run(
          PushGitHubStudy.make({
            localSource: $.model.source,
            layers: [...$.model.layers],
            message: "Update study.leaf",
          }).pipe(Command.map(mapSyncOutcome)),
        );
      },
      GitHubSyncDone: ({ ok, offline, action, source, layers, remoteLineCount, connection, commits, error }) => {
        if (!ok) {
          return $.evolve({
            ghStatus: offline
              ? "offline"
              : $.model.ghStatus === "picking_repo"
                ? "picking_repo"
                : "error",
            ghError: offline ? "Offline — edits are saved locally and will sync when you reconnect." : error,
          });
        }
        const nextSource = source ?? $.model.source;
        const sourceChanged = nextSource !== $.model.source;
        const enabledByName = new Map(
          $.model.layers.map((l) => [sanitizeLayerFilename(l.name), l.enabled] as const),
        );
        const nextLayers =
          layers !== null
            ? layers.map((l) => ({
                ...l,
                enabled: enabledByName.get(sanitizeLayerFilename(l.name)) ?? l.enabled,
              }))
            : [...$.model.layers];
        const layersChanged =
          layers !== null && computeLayersSignature(nextLayers) !== computeLayersSignature($.model.layers);
        const commitMsg =
          action === "merged"
            ? "Sync & merge with GitHub"
            : action === "pulled"
              ? "Pull study.leaf from GitHub"
              : action === "connected"
                ? `Connected ${connection?.owner ?? ""}/${connection?.repo ?? ""}`
                : action === "pushed"
                  ? "Push study.leaf to GitHub"
                  : null;
        const nextCommits =
          (sourceChanged || layersChanged || action === "pushed") && commitMsg
            ? appendCommitIfChanged($.model.commits, commitMsg, nextSource, nextLayers)
            : $.model.commits;
        const nextStatus: GitHubSyncStatus =
          action === "needs_init"
            ? "needs_init"
            : action === "needs_choice"
              ? "needs_choice"
              : action === "unchanged" && $.model.ghStatus === "pending"
                ? "pending"
                : "synced";
        const nextModel = {
          ...$.model,
          source: nextSource,
          layers: nextLayers,
          commits: nextCommits,
        };
        const step = $.evolve({
          source: nextSource,
          layers: nextLayers,
          presetId:
            sourceChanged || layersChanged || action === "connected" || action === "pushed" || action === "merged"
              ? "saved"
              : $.model.presetId,
          chapterEditorDraft: sourceChanged ? null : $.model.chapterEditorDraft,
          commits: nextCommits,
          ghStatus: nextStatus,
          ghLogin: connection?.login ?? $.model.ghLogin,
          ghOwner: connection?.owner ?? $.model.ghOwner,
          ghRepo: connection?.repo ?? $.model.ghRepo,
          ghBranch: connection?.branch ?? $.model.ghBranch,
          ghPath: connection?.path ?? $.model.ghPath,
          ghLastSyncedAt: connection?.lastSyncedAt ?? $.model.ghLastSyncedAt ?? Date.now(),
          ghAutoSync: connection?.autoSync ?? $.model.ghAutoSync,
          ghRemoteExists: connection?.remoteExists ?? $.model.ghRemoteExists,
          ghSyncedSource: connection ? connection.syncedSource : $.model.ghSyncedSource,
          ghSyncedLayersSig: connection ? connection.syncedLayersSig : $.model.ghSyncedLayersSig,
          ghRemoteLineCount: remoteLineCount > 0 ? remoteLineCount : $.model.ghRemoteLineCount,
          ghError: null,
          ghTokenDraft: "",
          ghTokenFormOpen: false,
          ghRepos: [],
          ghRemoteCommits: commits.length > 0 ? [...commits] : $.model.ghRemoteCommits,
        });
        const ghCmds: AppCmd[] = [];
        if (sourceChanged || layersChanged || action === "pushed") {
          ghCmds.push(persistCmd(nextModel));
        }
        if (sourceChanged && $.model.accountUserId) {
          ghCmds.push(SendAccountEdit.make({ source: nextSource }));
        }
        return ghCmds.length > 0 ? step.run(...ghCmds) : step;
      },
      ToggleRemoteCommitDiff: ({ sha, parentSha }) => {
        const key = `gh:${sha}`;
        if ($.model.expandedCommitId === key) {
          return $.evolve({ expandedCommitId: null, ghLoadingDiffSha: null });
        }
        const cmds: AppCmd[] = [];
        if (!getStudyTools()) {
          cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
        }
        if ($.model.ghLoadedDiff?.sha === sha) {
          const step = $.evolve({ expandedCommitId: key, ghLoadingDiffSha: null });
          return cmds.length > 0 ? step.run(...cmds) : step;
        }
        cmds.push(
          FetchGitHubCommitDiff.make({ sha, parentSha }).pipe(
            Command.map((res) => Msg.RemoteCommitDiffLoaded(res)),
          ),
        );
        return $.evolve({
          expandedCommitId: key,
          ghLoadingDiffSha: sha,
          ghError: null,
        }).run(...cmds);
      },
      RemoteCommitDiffLoaded: ({ ok, sha, currentSource, parentSource, error }) => {
        const clearLoading = $.model.ghLoadingDiffSha === sha ? null : $.model.ghLoadingDiffSha;
        if (!ok) {
          return $.evolve({
            ghLoadingDiffSha: clearLoading,
            expandedCommitId: $.model.expandedCommitId === `gh:${sha}` ? null : $.model.expandedCommitId,
            ghError: error ?? "Could not load commit diff from GitHub.",
          });
        }
        return $.evolve({
          ghLoadingDiffSha: clearLoading,
          ghLoadedDiff: { sha, currentSource, parentSource },
        });
      },
      RestoreRemoteCommit: ({ sha, shortSha, message }) => {
        if (!isGitHubConnected($.model)) return $.model;
        return $.evolve({ ghRestoringSha: sha, ghError: null }).run(
          RestoreGitHubCommit.make({ sha, shortSha, message }).pipe(
            Command.map((res) => Msg.RemoteCommitRestored(res)),
          ),
        );
      },
      RemoteCommitRestored: ({ ok, sha, shortSha, message, source, error }) => {
        const clearRestoring = $.model.ghRestoringSha === sha ? null : $.model.ghRestoringSha;
        if (!ok || source === null) {
          return $.evolve({
            ghRestoringSha: clearRestoring,
            ghError: error ?? "Could not restore commit from GitHub.",
          });
        }
        const withBackup = appendCommitIfChanged(
          $.model.commits,
          "Auto-save before restore",
          $.model.source,
          $.model.layers,
        );
        const nextCommits = appendCommitIfChanged(
          withBackup,
          `Restore ${shortSha}: ${message}`,
          source,
          $.model.layers,
        );
        const nextRev = $.model.syncEditRev + 1;
        const nextModel = {
          ...$.model,
          source,
          commits: nextCommits,
          presetId: "saved",
          syncEditRev: nextRev,
        };
        return $.evolve({
          source,
          presetId: "saved",
          chapterEditorDraft: null,
          commits: nextCommits,
          syncEditRev: nextRev,
          ghRestoringSha: clearRestoring,
          ghError: null,
          ghStatus: nextSyncStatusAfterEdit($.model, source),
        }).run(...persistSourceCmds($.model, nextModel, nextRev));
      },
      GitHubCopyClone: () => {
        if (!$.model.ghOwner || !$.model.ghRepo) return $.model;
        const cmd = `git clone https://github.com/${$.model.ghOwner}/${$.model.ghRepo}.git`;
        return $.evolve({ copiedItem: "clone" }).run(CopyToClipboard.make({ text: cmd }));
      },
      GitHubDisconnect: () =>
        $.evolve({
          ghStatus: "disconnected",
          ghLogin: null,
          ghOwner: null,
          ghRepo: null,
          ghBranch: "main",
          ghPath: "study.leaf",
          ghLastSyncedAt: null,
          ghAutoSync: false,
          ghRemoteExists: false,
          ghSyncedSource: null,
          ghSyncedLayersSig: "",
          ghRemoteLineCount: 0,
          ghError: null,
          ghRepos: [],
          ghRemoteCommits: [],
          ghLoadedDiff: null,
          ghLoadingDiffSha: null,
          ghRestoringSha: null,
          ghTokenDraft: "",
        }).run(DisconnectGitHub.make()),
      SetTranslation: ({ translation }) => {
        const cmds: AppCmd[] = [
          persistCmd({ ...$.model, translation }),
          ...(translation === "KJV" ? loadBooksForChapters($.model.visibleChapters, "KJV") : []),
        ];
        return $.evolve({ translation }).run(...cmds);
      },
      SetV11n: ({ v11n }) =>
        $.evolve({ viewV11n: v11n }).run(persistCmd({ ...$.model, viewV11n: v11n })),
      SetLayout: ({ layout }) =>
        $.evolve({ layout }).run(persistCmd({ ...$.model, layout })),
      SetMarginNotes: ({ mode }) =>
        $.evolve({ marginNotes: mode, toggledMarginRefs: [] }).run(
          persistCmd({ ...$.model, marginNotes: mode }),
        ),
      ToggleMarginNote: ({ ref }) => {
        const has = $.model.toggledMarginRefs.includes(ref);
        const next = has
          ? $.model.toggledMarginRefs.filter((r) => r !== ref)
          : [...$.model.toggledMarginRefs, ref];
        return $.evolve({ toggledMarginRefs: next });
      },
      SetFont: ({ font }) => {
        const cmds: AppCmd[] = [persistCmd({ ...$.model, font })];
        if (font === "literata" || font === "mono") cmds.push(LoadFontStyle.make({ family: font }));
        return $.evolve({ font }).run(...cmds);
      },
      SetTheme: ({ theme }) => {
        if (typeof document !== "undefined") {
          document.documentElement.classList.toggle("theme-ink", theme === "ink");
        }
        return $.evolve({ theme }).run(persistCmd({ ...$.model, theme }));
      },
      ToggleTheme: () => {
        const nextTheme = $.model.theme === "paper" ? "ink" : "paper";
        if (typeof document !== "undefined") {
          document.documentElement.classList.toggle("theme-ink", nextTheme === "ink");
        }
        return $.evolve({ theme: nextTheme, openPanel: "none" }).run(
          persistCmd({ ...$.model, theme: nextTheme }),
        );
      },
      AuthorDraftInput: ({ value }) => $.evolve({ authorDraft: value }),
      CommitAuthor: () => {
        const slug = sanitizeAuthorSlug($.model.authorDraft);
        const nextSource = slug ? updateHumanHeaderActor($.model.source, `human:${slug}`) : $.model.source;
        const sourceChanged = nextSource !== $.model.source;
        const nextRev = sourceChanged ? $.model.syncEditRev + 1 : $.model.syncEditRev;
        const nextModel = {
          ...$.model,
          authorId: slug,
          authorDraft: slug,
          source: nextSource,
          presetId: sourceChanged ? "saved" : $.model.presetId,
          syncEditRev: nextRev,
        };
        return $.evolve({
          authorId: slug,
          authorDraft: slug,
          source: nextSource,
          presetId: nextModel.presetId,
          syncEditRev: nextRev,
          ghStatus: sourceChanged ? nextSyncStatusAfterEdit($.model, nextSource) : $.model.ghStatus,
        }).run(...(sourceChanged ? persistSourceCmds($.model, nextModel, nextRev) : [persistCmd(nextModel)]));
      },
      StartRecordShortcut: ({ id }) =>
        $.evolve({
          recordingShortcutId: $.model.recordingShortcutId === id ? null : id,
        }),
      CancelRecordShortcut: () => $.evolve({ recordingShortcutId: null }),
      SetShortcutBinding: ({ id, combo }) => {
        const nextBindings = applyShortcutOverride($.model.keybindings, id as ShortcutId, combo);
        return $.evolve({
          keybindings: nextBindings,
          recordingShortcutId: null,
        }).run(persistCmd({ ...$.model, keybindings: nextBindings }));
      },
      ResetShortcuts: () =>
        $.evolve({
          keybindings: {},
          recordingShortcutId: null,
        }).run(persistCmd({ ...$.model, keybindings: {} })),
      DataHydrated: () => {
        scheduleWarmSearchIndexes($.model.translation);
        const pending = $.model.pendingScrollRef;
        if (pending && VERSE_BY_REF.has(pending)) {
          return $.evolve({ dataRev: $.model.dataRev + 1, pendingScrollRef: null }).run(
            HtmlCommand.scrollIntoView(VerseRef.at(pending), () => Msg.Noop(), { block: "center" }),
          );
        }
        return $.evolve({ dataRev: $.model.dataRev + 1 });
      },
      SkillMdLoaded: ({ content }) => $.evolve({ skillMd: content }),
      Noop: () => $.model,
    });
  },

  view: (h, model) => {
    const tools = getStudyTools();
    const ws = getDerivedWorkspace(model.source, model.layers, model.translation);
    const {
      primaryDoc,
      doc,
      allXrefs,
      allNotes,
      allTags,
      allPlans,
      marksByVerse,
      xrefsByVerse,
      incomingXrefsByVerse,
      notesByVerse,
      chapterNotesByChapter,
      bookNotesByBook,
      errorCount,
      queryCompleteCtx,
    } = ws;

    const sel = activeSelection(model);
    const selectedSet = new Set(sel?.verses ?? []);
    const toggledMarginSet = new Set(model.toggledMarginRefs);
    const todayIso = new Date().toISOString().slice(0, 10);
    const readsByChapter = new Map<string, ReadArtifact[]>();
    for (const a of doc.artifacts) {
      if (a.kind !== "read") continue;
      const list = readsByChapter.get(a.ref) ?? [];
      list.push(a);
      readsByChapter.set(a.ref, list);
    }
    const selTouches = sel ? summarizeTouchDates(passageTouchHistory(doc, sel.canonical)) : [];

    // Collect deduplicated notes, xrefs, incoming backlinks, chains, and Strong's across the selected ref/range!
    const selNotes: NoteArtifact[] = [];
    const selXrefs: XrefArtifact[] = [];
    const selIncomingXrefs: XrefArtifact[] = [];
    const selStrongs = new Set<string>();
    const selRules: MarkArtifact[] = [];
    const selChains: Array<{ name: string; prev: string | null; next: string | null }> = [];
    const existingHumanMark = sel
      ? doc.artifacts.find(
          (a): a is MarkArtifact =>
            a.kind === "mark" &&
            a.ref === sel.canonical &&
            a.quote === null &&
            !a.ruleName &&
            a.blame.actorKind === "human",
        )
      : undefined;
    if (sel) {
      if (sel.isChapterOrBook) {
        for (const n of allNotes) {
          if (n.ref === sel.canonical) selNotes.push(n);
        }
        for (const x of allXrefs) {
          if (x.from === sel.canonical || (x.bidirectional && x.to === sel.canonical)) {
            selXrefs.push(x);
          } else if (!x.bidirectional && x.to === sel.canonical) {
            selIncomingXrefs.push(x);
          }
        }
      }
      for (const vr of sel.verses) {
        for (const n of notesByVerse.get(vr) ?? []) {
          if (!selNotes.some((x) => x.id === n.id)) selNotes.push(n);
        }
        for (const x of xrefsByVerse.get(vr) ?? []) {
          if (!selXrefs.some((y) => y.id === x.id)) selXrefs.push(x);
        }
        for (const x of incomingXrefsByVerse.get(vr) ?? []) {
          if (!selXrefs.some((y) => y.id === x.id) && !selIncomingXrefs.some((y) => y.id === x.id)) {
            selIncomingXrefs.push(x);
          }
        }
        for (const m of marksByVerse.get(vr) ?? []) {
          if (m.ruleName && !selRules.some((r) => r.line === m.line && r.ruleName === m.ruleName)) {
            selRules.push(m);
          }
        }
        for (const ch of chainsContainingVerse(doc, vr)) {
          if (!selChains.some((x) => x.name === ch.name)) selChains.push(ch);
        }
        for (const s of VERSE_BY_REF.get(vr)?.strongs ?? []) selStrongs.add(s);
      }
    }

    const matchedPhraseStrongs =
      sel && model.selectedPhrase
        ? matchStrongsForPhrase(
            model.selectedPhrase,
            Array.from(selStrongs),
            demoStudyProvider,
            sel.verses[0],
          )
        : null;
    const orderedSelStrongs = Array.from(selStrongs);
    if (matchedPhraseStrongs) {
      const mIdx = orderedSelStrongs.indexOf(matchedPhraseStrongs.entry.code);
      if (mIdx > 0) {
        orderedSelStrongs.splice(mIdx, 1);
        orderedSelStrongs.unshift(matchedPhraseStrongs.entry.code);
      } else if (mIdx === -1) {
        orderedSelStrongs.unshift(matchedPhraseStrongs.entry.code);
      }
    }
    const activeQuickRule = model.quickRule;
    const quickRuleInfo =
      sel && activeQuickRule
        ? describeQuickRule(activeQuickRule, sel.canonical, model.translation)
        : null;
    const existingQuickRule = quickRuleInfo
      ? doc.rules.find(
          (r) =>
            r.blame.actorKind === "human" &&
            r.whereExpr.replace(/\s+/g, " ").trim().toLowerCase() === quickRuleInfo.where.toLowerCase(),
        )
      : undefined;

    const inlineCtx = { tags: allTags, chains: doc.chains.map((c) => c.name), plans: allPlans };
    const inlineCompletions =
      model.inlineCompleteOpen && sel && tools
        ? tools.completeInlineVerseInput(
            model.inlineDraft,
            model.inlineCursor,
            sel.canonical,
            model.translation,
            demoStudyProvider,
            inlineCtx,
          )
        : [];
    const inlineIntent =
      sel && model.inlineDraft.trim() && tools ? tools.detectInlineIntent(model.inlineDraft) : null;
    const inlineHint =
      sel && inlineCompletions.length === 0 && model.inlineDraft.trim() && tools
        ? tools.guideInlineInput(model.inlineDraft, todayIso)
        : null;

    // Quiet 1-click xref recommendations for bare Scripture mentions in notes & note drafts
    const existingLinkedRefs = new Set<string>();
    for (const x of selXrefs) {
      existingLinkedRefs.add(x.from);
      existingLinkedRefs.add(x.to);
    }
    for (const x of selIncomingXrefs) {
      existingLinkedRefs.add(x.from);
      existingLinkedRefs.add(x.to);
    }
    for (const n of selNotes) {
      for (const r of n.inlineRefs) existingLinkedRefs.add(r);
    }
    const isSelfMention = (anchorRef: string, targetRef: string): boolean => {
      if (targetRef === anchorRef) return true;
      const ap = parseRef(anchorRef);
      return ap !== null && ap.verseStart !== null && refInScope(targetRef, anchorRef);
    };
    const draftSuggestedXrefs: Array<{ anchorRef: string; targetRef: string }> = [];
    const seenSuggestedTargets = new Set<string>();
    if (
      sel &&
      inlineCompletions.length === 0 &&
      !inlineHint &&
      model.inlineDraft.trim() &&
      !model.inlineDraft.trim().startsWith("/") &&
      (!inlineIntent || inlineIntent === "note")
    ) {
      for (const targetRef of extractProseRefs(model.inlineDraft)) {
        if (
          existingLinkedRefs.has(targetRef) ||
          seenSuggestedTargets.has(targetRef) ||
          isSelfMention(sel.canonical, targetRef)
        ) {
          continue;
        }
        seenSuggestedTargets.add(targetRef);
        draftSuggestedXrefs.push({ anchorRef: sel.canonical, targetRef });
        if (draftSuggestedXrefs.length >= 4) break;
      }
    }
    const noteSuggestedByNoteId = new Map<string, Array<{ anchorRef: string; targetRef: string }>>();
    if (sel) {
      for (const n of selNotes) {
        const anchorRef = n.ref;
        const recs: Array<{ anchorRef: string; targetRef: string }> = [];
        for (const targetRef of extractProseRefs(n.text)) {
          if (
            existingLinkedRefs.has(targetRef) ||
            seenSuggestedTargets.has(targetRef) ||
            isSelfMention(anchorRef, targetRef) ||
            isSelfMention(sel.canonical, targetRef)
          ) {
            continue;
          }
          seenSuggestedTargets.add(targetRef);
          recs.push({ anchorRef, targetRef });
          if (recs.length >= 6) break;
        }
        if (recs.length > 0) noteSuggestedByNoteId.set(n.id, recs);
      }
    }
    const activeXrefPreview = model.xrefPreview;
    const renderPreviewPassage = (ref: string, roleLabel: string) => {
      const allVerses = expandRefToVerses(ref);
      const maxVerses = 6;
      const slice = allVerses.slice(0, maxVerses);
      const loaded = slice
        .map((vr) => VERSE_BY_REF.get(vr))
        .filter((v): v is VerseEntry => v !== undefined);
      const truncated = allVerses.length > maxVerses;
      const p = parseRef(ref);
      const chapKey = p ? `${p.book}.${p.chapter ?? 1}` : "";
      const isLoading = loaded.length === 0 && chapKey !== "" && !isChapterHydrated(chapKey);

      const firstV = loaded[0];
      const lastV = loaded[loaded.length - 1];
      const prevCtx =
        firstV && firstV.verse > 1
          ? VERSE_BY_REF.get(`${firstV.book}.${firstV.chapter}.${firstV.verse - 1}`)
          : undefined;
      const nextCtx = lastV
        ? VERSE_BY_REF.get(`${lastV.book}.${lastV.chapter}.${lastV.verse + 1}`)
        : undefined;

      return h.article.class("xc-col").children(
        h.header.class("xc-col-head").children(
          h.span.class("xc-col-role").children(roleLabel),
          h.h3.class("xc-col-ref").children(humanRefLabel(ref)),
        ),
        h.div.class("xc-col-body").children(
          isLoading
            ? h.p.class("xc-loading").children(`Loading ${humanRefLabel(ref)}…`)
            : loaded.length > 0
              ? h.div.class("xc-prose").children(
                  prevCtx
                    ? h.p.class("xc-ctx").children(
                        h.sup.class("xc-vnum").children(String(prevCtx.verse)),
                        h.text(prevCtx.text[model.translation]),
                      )
                    : null,
                  h.p.class("xc-focus").children(
                    ...loaded.flatMap((v, idx) => [
                      ...(idx > 0 ? [h.text(" ")] : []),
                      h.sup.class("xc-vnum is-focus").children(String(v.verse)),
                      h.text(v.text[model.translation]),
                    ]),
                    ...(truncated ? [h.text(" …")] : []),
                  ),
                  nextCtx
                    ? h.p.class("xc-ctx").children(
                        h.sup.class("xc-vnum").children(String(nextCtx.verse)),
                        h.text(nextCtx.text[model.translation]),
                      )
                    : null,
                )
              : h.p.class("xc-loading").children("Verse text unavailable."),
        ),
      );
    };

    const renderXrefRecPill = (
      key: string,
      rec: { readonly anchorRef: string; readonly targetRef: string },
    ) => {
      const targetLabel = humanRefLabel(rec.targetRef);
      const isOpen =
        activeXrefPreview !== null &&
        activeXrefPreview.anchorRef === rec.anchorRef &&
        activeXrefPreview.targetRef === rec.targetRef;
      return h.button
        .key(key)
        .class("xref-rec-btn", isOpen && "is-open")
        .attr("type", "button")
        .attr("aria-expanded", isOpen ? "true" : "false")
        .attr("title", `Compare ${humanRefLabel(rec.anchorRef)} and ${targetLabel} to add cross-reference`)
        .on(
          "click",
          Msg.OpenXrefPreview({
            anchorRef: rec.anchorRef,
            targetRef: rec.targetRef,
          }),
        )
        .children(targetLabel);
    };

    const isScriptSourceOpen = model.openPanel === "script" && model.scriptTab === "source";
    const chapterSlice =
      isScriptSourceOpen && model.scriptScope === "chapter"
        ? extractChapterScript(model.source, model.currentChapter)
        : null;
    const activeEditorText = isScriptSourceOpen ? getActiveEditorText(model, chapterSlice?.text) : "";
    const chapterLineMap = isScriptSourceOpen ? resolveChapterSliceLineMap(model, chapterSlice) : null;
    const activeSliceLine = isScriptSourceOpen
      ? activeEditorText.slice(0, model.editorCursor).split("\n").length
      : undefined;
    const activeFullLine =
      activeSliceLine === undefined
        ? undefined
        : chapterLineMap !== null
          ? (chapterLineMap[activeSliceLine - 1] ?? undefined)
          : activeSliceLine;
    const meActor = activeHumanActor(model);
    const primaryGuided = isScriptSourceOpen
      ? getCachedGuidedDiagnostics(model.source, primaryDoc, activeFullLine, model.currentChapter, todayIso, meActor, tools)
      : [];
    const suggestionCount = isScriptSourceOpen
      ? primaryGuided.filter((g) => g.tone === "suggestion").length
      : errorCount;
    const editorCompletions =
      isScriptSourceOpen && model.editorCompleteOpen && tools
        ? tools.completeScript(activeEditorText, model.editorCursor, model.translation, demoStudyProvider, {
            currentChapter: model.currentChapter,
            tags: allTags,
            plans: allPlans,
            activeActor: meActor,
          })
        : [];
    const omniCompletions =
      model.openPanel === "omni" && model.omniCompleteOpen && tools
        ? getCachedOmniCompletions(model.omniInput, model.omniCursor, model, tools)
        : [];
    const omniData = model.openPanel === "omni" ? buildOmniEntries(model) : null;
    const omniHighlightSpec = model.openPanel === "omni" ? extractOmniHighlightSpec(model.omniInput) : null;

    const firstVisible = model.visibleChapters[0];
    const lastVisible = model.visibleChapters[model.visibleChapters.length - 1];
    const prevChap = firstVisible ? prevLoadedChapter(firstVisible) : null;
    const nextChap = lastVisible ? nextLoadedChapter(lastVisible) : null;
    const isMultiVerseDrag = model.isDragging && model.selAnchor !== null && model.selAnchor !== model.selFocus;

    return h.div
      .class(
        "page",
        `theme-${model.theme}`,
        `font-${model.font}`,
        model.openPanel === "script" && "is-script-open",
        isMultiVerseDrag && "is-dragging",
      )
      .children(
      h.div.ref(ReaderTopRef).class("top-anchor"),

      // =====================================================================
      // LAYER 0 — WHISPER-QUIET HEADER + FLOATING SINGLE-JOB POPOVERS
      // =====================================================================
      h.header
        .class(
          "top-nav",
          model.navElevated && "is-elevated",
          model.navShowTitle && "has-running-title",
        )
        .children(
          h.div.class("nav-left").children(
            h.a
              .class("nav-brand-link")
              .attr("href", "/landing")
              .attr("aria-label", "Interleaf overview")
              .attr("title", "Interleaf")
              .children(h.span.class("nav-brand-mark").children(interleafBrandIcon(h, 17))),
            h.button
              .class("passage-btn", model.openPanel === "chapter" && "is-open")
              .attr("type", "button")
              .attr("aria-label", `Choose book and chapter (currently ${humanRefLabel(model.currentChapter)})`)
              .attr("aria-expanded", model.openPanel === "chapter" ? "true" : "false")
              .attr(
                "title",
                (() => {
                  const k = formatShortcutCombo(resolveShortcutCombo("chapters", model.keybindings));
                  const cur = humanRefLabel(model.currentChapter);
                  return k ? `Choose book & chapter — ${cur} (${k})` : `Choose book & chapter — ${cur}`;
                })(),
              )
              .on("click", Msg.TogglePanel({ panel: "chapter" }))
              .children(
                bookOpenIcon(h, 16),
                h.span
                  .class("passage-running-wrap")
                  .attr("aria-hidden", model.navShowTitle ? "false" : "true")
                  .children(
                    h.span.class("passage-running-title").children(humanRefLabel(model.currentChapter)),
                  ),
              ),
          ),

          h.div.class("nav-right").children(
            (() => {
              const omniKey = formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) || "⌘K";
              return h.button
                .class("nav-ico-btn", model.openPanel === "omni" && "is-open")
                .attr("type", "button")
                .attr("aria-label", `Search, jump to passage, or run command (${omniKey})`)
                .attr("title", `Search & jump (${omniKey})`)
                .on("click", Msg.TogglePanel({ panel: "omni" }))
                .children(icon(h, I.search, 16));
            })(),
            h.button
              .class("nav-ico-btn nav-aa-btn", model.openPanel === "display" && "is-open")
              .attr("type", "button")
              .attr("aria-label", `Reading display settings (${model.translation})`)
              .attr("aria-expanded", model.openPanel === "display" ? "true" : "false")
              .attr(
                "title",
                (() => {
                  const k = formatShortcutCombo(resolveShortcutCombo("display", model.keybindings));
                  return k
                    ? `Display & translation (${model.translation}) (${k})`
                    : `Display & translation (${model.translation})`;
                })(),
              )
              .on("click", Msg.TogglePanel({ panel: "display" }))
              .children("Aa"),
            h.button
              .class("nav-ico-btn nav-script-btn", model.openPanel === "script" && "is-open")
              .attr("type", "button")
              .attr("aria-pressed", model.openPanel === "script" ? "true" : "false")
              .attr("aria-label", "Study script source and sync")
              .attr(
                "title",
                (() => {
                  const k = formatShortcutCombo(resolveShortcutCombo("script", model.keybindings));
                  const suffix = k ? ` (${k})` : "";
                  return suggestionCount > 0
                    ? `${suggestionCount} syntax suggestion${suggestionCount === 1 ? "" : "s"} in study script${suffix}`
                    : model.accountUserId
                      ? `route.bible · ${model.accountStatus === "connected" ? "Live" : model.accountStatus}${suffix}`
                      : isGitHubConnected(model)
                        ? `GitHub sync (${model.ghOwner}/${model.ghRepo}) · ${model.ghStatus}${suffix}`
                        : `View or edit plain-text study script & sync${suffix}`;
                })(),
              )
              .on("click", Msg.TogglePanel({ panel: "script" }))
              .children(
                icon(h, I.code, 17),
                model.openPanel !== "script" && suggestionCount > 0
                  ? h.span.class("guide-dot")
                  : model.openPanel !== "script" && model.accountUserId && model.accountStatus === "reconnecting"
                    ? h.span.class("sync-dot is-warn")
                    : model.openPanel !== "script" && isGitHubConnected(model) && (model.ghStatus === "error" || model.ghStatus === "offline")
                      ? h.span.class("sync-dot is-warn")
                      : null,
              ),
          ),

        // Compact floating Navigation Popover (Book + Chapter grid — never shoves Scripture down!)
        model.openPanel === "chapter"
          ? h.div
              .class("popover-card nav-popover")
              .attr("role", "dialog")
              .attr("aria-label", "Choose passage")
              .children(
                h.div.class("nav-pop-list").children(
                  ...CHAPTERS_BY_BOOK.map((bk) =>
                    h.div.key(`bk:${bk.code}`).class("nav-book-row").children(
                      h.span.class("nav-book-name").children(bk.name),
                      h.div.class("nav-chap-grid").children(
                        ...bk.chapters.map((ch) => {
                          const isRead = (readsByChapter.get(ch.ref)?.length ?? 0) > 0;
                          return h.button
                            .key(ch.ref)
                            .class(
                              "nav-chap-btn",
                              model.currentChapter === ch.ref && "is-active",
                              isRead && "is-read",
                            )
                            .attr("type", "button")
                            .attr("title", isRead ? `${humanRefLabel(ch.ref)} · read` : humanRefLabel(ch.ref))
                            .on("click", Msg.SelectChapter({ chapter: ch.ref }))
                            .children(String(ch.num));
                        }),
                      ),
                    ),
                  ),
                ),
                h.button
                  .class("nav-pop-foot")
                  .attr("type", "button")
                  .on("click", Msg.TogglePanel({ panel: "omni" }))
                  .children(
                    h.span.children("Jump to any verse or query"),
                    h.span.class("omni-kbd").children("⌘K"),
                  ),
              )
          : null,

        // Compact floating Display Popover (4 clean segmented rows, live preview!)
        model.openPanel === "display"
          ? h.div
              .class("popover-card display-popover")
              .attr("role", "dialog")
              .attr("aria-label", "Reading display settings")
              .children(
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Translation"),
                  h.div.class("seg-ctrl").children(
                    ...(["BSB", "KJV"] as const).map((tr) =>
                      h.button
                        .key(`tr:${tr}`)
                        .class("seg-opt", model.translation === tr && "is-active")
                        .attr("type", "button")
                        .on("click", Msg.SetTranslation({ translation: tr }))
                        .children(tr),
                    ),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Layout"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.layout === "paragraph" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "paragraph" }))
                      .children(icon(h, I.prose, 12), "Prose"),
                    h.button
                      .class("seg-opt", model.layout === "vbv" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "vbv" }))
                      .children(icon(h, I.layout, 12), "Verses"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Margins"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.marginNotes === "markers" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "markers" }))
                      .children("Markers"),
                    h.button
                      .class("seg-opt", model.marginNotes === "preview" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "preview" }))
                      .children("Preview"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Typeface"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", (model.font === "newsreader" || model.font === "literata") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "newsreader" }))
                      .children("Serif"),
                    h.button
                      .class("seg-opt", (model.font === "sans" || model.font === "mono") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "sans" }))
                      .children("Sans"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Theme"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.theme === "paper" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "paper" }))
                      .children(icon(h, I.sun, 12), "Paper"),
                    h.button
                      .class("seg-opt", model.theme === "ink" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "ink" }))
                      .children(icon(h, I.moon, 12), "Ink"),
                  ),
                ),
                model.currentChapter === "PSA.51"
                  ? h.div.class("disp-row").children(
                      h.span.class("disp-lbl").children("Numbering"),
                      h.div.class("seg-ctrl").children(
                        h.button
                          .class("seg-opt", model.viewV11n === "eng" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "eng" }))
                          .children("English"),
                        h.button
                          .class("seg-opt", model.viewV11n === "org" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "org" }))
                          .children("Hebrew +2"),
                      ),
                    )
                  : null,
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Author"),
                  h.div.class("disp-author-wrap").children(
                    h.input
                      .class("disp-author-input")
                      .attr("type", "text")
                      .attr("aria-label", "Author name")
                      .attr("spellcheck", "false")
                      .attr("autocomplete", "off")
                      .attr("placeholder", formatActorDisplay(activeHumanActor(model)))
                      .value(model.authorDraft)
                      .on("input", ({ value }) => Msg.AuthorDraftInput({ value }))
                      .on("blur", Msg.CommitAuthor())
                      .on("keydown", ({ key }) => (key === "Enter" ? Msg.CommitAuthor() : undefined)),
                  ),
                ),
                h.div.class("disp-row disp-sync-row").children(
                  h.span.class("disp-lbl").children("Sync"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .attr("title", "Live route.bible sync, local snapshots, Obsidian folder sync, and optional GitHub backup")
                    .on("click", Msg.OpenSyncPanel())
                    .children(
                      h.span.class("disp-sync-label").children(
                        model.accountUserId
                          ? model.accountStatus === "connected"
                            ? "Live"
                            : "Syncing…"
                          : model.obsFolderName
                            ? `${model.obsFolderName}/`
                            : isGitHubConnected(model)
                              ? `${model.ghRepo}`
                              : "Sign in…",
                      ),
                    ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Shortcuts"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .on("click", Msg.TogglePanel({ panel: "shortcuts" }))
                    .children(
                      icon(h, I.keyboard, 13),
                      h.span.class("disp-sync-label").children("Customize"),
                      (() => {
                        const k = formatShortcutCombo(resolveShortcutCombo("shortcuts", model.keybindings));
                        return k ? h.span.class("disp-kbd").children(k) : null;
                      })(),
                    ),
                ),
              )
          : null,
      ),

      // Transparent outside-click catcher for floating popovers (zero dimming of Scripture)
      model.openPanel === "chapter" || model.openPanel === "display"
        ? h.div.class("popover-backdrop").on("mousedown", Msg.ClosePanels())
        : null,

      // =====================================================================
      // LAYER 1 — CUSTOMIZABLE KEYBOARD SHORTCUTS MODAL (`?`)
      // =====================================================================
      model.openPanel === "shortcuts"
        ? (() => {
            const hasOverrides = Object.keys(model.keybindings).length > 0;
            return h.div
              .class("omni-backdrop")
              .on("mousedown", Msg.ClosePanels())
              .children(
                h.div
                  .class("shortcuts-modal")
                  .attr("role", "dialog")
                  .attr("aria-label", "Keyboard shortcuts")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("shortcuts-head").children(
                      h.div.class("shortcuts-head-text").children(
                        h.h2.class("shortcuts-title").children("Keyboard shortcuts"),
                        h.span.class("shortcuts-sub").children(
                          model.recordingShortcutId
                            ? "Press a new key combination · Backspace to unbind · Esc to cancel"
                            : "Click any keycap to rebind",
                        ),
                      ),
                      h.div.class("shortcuts-head-actions").children(
                        hasOverrides
                          ? h.button
                              .class("shortcuts-reset-btn")
                              .attr("type", "button")
                              .attr("title", "Reset all shortcuts to defaults")
                              .on("click", Msg.ResetShortcuts())
                              .children(icon(h, I.history, 13), "Reset")
                          : null,
                        h.button
                          .class("ico-pill")
                          .attr("type", "button")
                          .attr("aria-label", "Close shortcuts")
                          .attr("title", "Close shortcuts (Esc)")
                          .on("click", Msg.ClosePanels())
                          .children(icon(h, I.close, 15)),
                      ),
                    ),
                    h.div.class("shortcuts-body").children(
                      ...SHORTCUT_CATEGORIES.map((cat) => {
                        const cmds = SHORTCUT_COMMANDS.filter((c) => c.category === cat);
                        return h.div.key(`sc:${cat}`).class("shortcuts-group").children(
                          h.div.class("shortcuts-group-lbl").children(cat),
                          ...cmds.map((cmd) => {
                            const activeCombo = resolveShortcutCombo(cmd.id, model.keybindings);
                            const isRecording = model.recordingShortcutId === cmd.id;
                            const isCustomized = Object.prototype.hasOwnProperty.call(model.keybindings, cmd.id);
                            const formatted = formatShortcutCombo(activeCombo);
                            return h.div
                              .key(`sc:${cmd.id}`)
                              .class("shortcut-row", isRecording && "is-recording")
                              .children(
                                h.div.class("shortcut-info").children(
                                  h.span.class("shortcut-label").children(cmd.label),
                                  h.span.class("shortcut-desc").children(cmd.description),
                                ),
                                h.button
                                  .class(
                                    "shortcut-key-btn",
                                    isRecording && "is-recording",
                                    !formatted && !isRecording && "is-unbound",
                                    isCustomized && !isRecording && "is-custom",
                                  )
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    isRecording
                                      ? "Press any key to assign, Backspace to clear, Esc to cancel"
                                      : "Click to customize shortcut",
                                  )
                                  .on("click", Msg.StartRecordShortcut({ id: cmd.id }))
                                  .children(isRecording ? "Press key…" : formatted || "Unbound"),
                              );
                          }),
                        );
                      }),
                    ),
                  ),
              );
          })()
        : null,

      // =====================================================================
      // LAYER 1 — FLOATING ⌘K OMNIBOX
      // =====================================================================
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
                            ? tools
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
                        .attr("placeholder", "rom8:15, 'grace', #tag, or query…")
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
                      h.button
                        .class("omni-head-btn omni-mode-btn", model.filterPickerOpen && "is-active")
                        .attr("type", "button")
                        .attr("aria-label", "Toggle filter builder")
                        .attr("aria-pressed", model.filterPickerOpen ? "true" : "false")
                        .attr("title", "Filter query (book, Strong's, blame, #tag, group)")
                        .on("click", Msg.OmniToggleFilterPicker())
                        .children(icon(h, I.filter, 15)),
                      h.button
                        .class("omni-head-btn omni-esc")
                        .attr("type", "button")
                        .attr("aria-label", "Close search")
                        .on("click", Msg.ClosePanels())
                        .children("ESC"),
                      h.button
                        .class("omni-head-btn omni-close-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Close search")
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
                    if (!hasTokens && !showCompletions) return null;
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
                            const arrowSpec = parseArrowClause(clause);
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
                            const enumSpec = parseEnumClause(clause, { doc, allTags, allPlans, activeActor: activeHumanActor(model) });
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
                      model.omniInput.trim().length > 0 && omniData.resultCount > 0
                        ? h.button
                            .class("qb-share-btn")
                            .attr("type", "button")
                            .attr("title", "Share matching study artifacts as a read-only link")
                            .on("click", Msg.OpenShareModal({ scope: "query", query: model.omniInput.trim() }))
                            .children("Share", icon(h, I.arrowUpRight, 11))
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
                                const quickActions = indexed.filter(({ entry }) => entry.kind !== "jump");
                                const passageJumps = indexed.filter(({ entry }) => entry.kind === "jump");
                                return h.div.class("omni-launch").children(
                                  model.omniHistory.length > 0
                                    ? h.div.class("omni-section").children(
                                        h.div.class("omni-section-head").children(
                                          h.div.class("omni-section-lbl").children("Recent searches"),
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
                                  h.div.class("omni-section is-flush").children(
                                    h.div.class("omni-section-lbl").children("Quick actions"),
                                    h.div.class("omni-action-list").children(
                                      ...quickActions.map(({ entry, idx }) =>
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
                                            h.span.class("omni-cta-right").children(
                                              entry.shortcut
                                                ? h.kbd.class("omni-kbd-hint").children(entry.shortcut)
                                                : null,
                                              idx === model.omniIndex
                                                ? h.span.class("omni-cta-arrow").children(icon(h, I.arrow, 13))
                                                : null,
                                            ),
                                          ),
                                      ),
                                    ),
                                  ),
                                  h.div.class("omni-section").children(
                                    h.div.class("omni-section-lbl").children("Passages"),
                                    h.div.class("omni-jump-strip").children(
                                      ...passageJumps.map(({ entry, idx }) =>
                                        h.div
                                          .key(entry.id)
                                          .ref(OmniRowRef.at(idx))
                                          .class(
                                            "omni-jump-btn",
                                            idx === model.omniIndex && "is-active",
                                            entry.id === `ch:${model.currentChapter}` && "is-current",
                                          )
                                          .attr("role", "button")
                                          .on("pointerenter", () => Msg.OmniHoverAt({ index: idx }))
                                          .on("click", Msg.OmniConfirmAt({ index: idx }))
                                          .children(entry.title),
                                      ),
                                    ),
                                  ),
                                  h.div.class("omni-section").children(
                                    h.div.class("omni-section-lbl").children("Topics & Strong's"),
                                    h.div.class("omni-chip-strip").children(
                                      h.button
                                        .key("q:chesed")
                                        .class("pick-chip is-strongs")
                                        .attr("type", "button")
                                        .on("click", Msg.OmniSetQuery({ query: "verses where strongs = H2617" }))
                                        .children("H2617 · chesed"),
                                      ...allTags.slice(0, 6).map(({ tag }) =>
                                        h.button
                                          .key(tag)
                                          .class("pick-chip")
                                          .attr("type", "button")
                                          .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${tag}` }))
                                          .children(tag),
                                      ),
                                    ),
                                  ),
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
                                            .children("+ Filter builder")
                                        : null,
                                    )
                                  : null,
                              )
                            : null,

                          !omniData.isEmpty && (!omniData.queryGuide || omniData.entries.length > 0)
                            ? (() => {
                                const hasHeroCta = omniData.entries.length > 0 && omniData.entries[0].kind !== "result";
                                const hero = hasHeroCta ? omniData.entries[0] : null;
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
                                                hero.blame ? blamePill(h, hero.blame, hero.sourceLine, undefined, hero.sourceFile) : null,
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
                                                      hero.subtitle && hero.meta ? h.text(" · ") : null,
                                                      hero.meta ? h.text(hero.meta) : null,
                                                    )
                                                : null,
                                            ),
                                            hero.shortcut || model.omniIndex === 0
                                              ? h.span.class("omni-hero-right").children(
                                                  hero.shortcut ? h.kbd.class("omni-kbd-hint").children(hero.shortcut) : null,
                                                  model.omniIndex === 0
                                                    ? h.span.class("omni-enter").children(icon(h, I.arrow, 13))
                                                    : null,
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
                                        const showAutoSections = !omniData.isGrouped && distinctSections.size > 1;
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
                                                "No matches. Try 'ps 51 1', 'grace in romans', 'unverified ai', or click Filter.",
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
                                                      entry.blame ? blamePill(h, entry.blame, entry.sourceLine, undefined, entry.sourceFile) : null,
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
                                                  entry.meta || entry.shortcut || idx === model.omniIndex
                                                    ? h.span.class("omni-row-right").children(
                                                        entry.meta
                                                          ? h.span.class("omni-row-meta").children(entry.meta)
                                                          : null,
                                                        entry.shortcut
                                                          ? h.kbd.class("omni-kbd-hint").children(entry.shortcut)
                                                          : null,
                                                        idx === model.omniIndex
                                                          ? h.span.class("omni-enter").children(icon(h, I.arrow, 13))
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
                        renderOmniPreviewPane(h, model, omniData, doc, tools),
                      )
                    : null,
                ),
            )
        : null,

      // =====================================================================
      // LAYER 0 — REAL BOOK FLOWING PARAGRAPHS + INFINITE SCROLL
      // =====================================================================
      model.fileDropActive
        ? h.div.class("file-drop-scrim").children(
            h.div.class("file-drop-card").children(
              h.div.class("file-drop-title").children("Drop to read locally"),
              h.div.class("file-drop-sub").children(
                "Supports Logos (.html/.txt), Olive Tree (.csv), YouVersion, route.bible, Obsidian/Markdown, CSV, TSK, and .leaf — zero accounts required.",
              ),
            ),
          )
        : null,

      h.main.class("book-main").children(
        !model.welcomeDismissed &&
        !model.accountUserId &&
        !isGitHubConnected(model) &&
        PRESETS.some((p) => p.id === model.presetId)
          ? h.div.class("migration-ribbon").children(
              h.span.class("migration-ribbon-text").children(
                "Sample study · Drop a Logos, YouVersion, or Obsidian export anywhere to start locally",
              ),
              h.div.class("migration-ribbon-actions").children(
                h.button
                  .class("drop-pill is-active")
                  .attr("type", "button")
                  .on("click", Msg.AccountStartSignIn())
                  .children("Sign in with route.bible"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.ImportLeaf())
                  .children("Import study…"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.StartBlankStudy())
                  .children("Start blank"),
                h.button
                  .class("migration-dismiss-btn")
                  .attr("type", "button")
                  .attr("aria-label", "Dismiss sample study bar")
                  .on("click", Msg.DismissWelcome())
                  .children(icon(h, I.close, 13)),
              ),
            )
          : null,

        prevChap
          ? h.div
              .class("prev-chapter-wrap")
              .attr("data-pull-state", "idle")
              .children(
                h.button
                  .class("prev-chapter-btn")
                  .attr("type", "button")
                  .attr("title", `Pull down at top or click to load ${humanRefLabel(prevChap)}`)
                  .on("click", Msg.PrependPrevChapter())
                  .children(
                    h.span.class("prev-chapter-arrow").attr("aria-hidden", "true").children(icon(h, I.arrowUp, 13)),
                    h.span.class("prev-chapter-label-idle").children(humanRefLabel(prevChap)),
                    h.span.class("prev-chapter-label-ready").children(`Release for ${humanRefLabel(prevChap)}`),
                  ),
              )
          : null,

        ...model.visibleChapters.map((chapKey, chapIdx) => {
          const blocks = layoutForChapter(chapKey);
          const chapBookCode = chapKey.split(".")[0];
          const prevChapBookCode = chapIdx > 0 ? model.visibleChapters[chapIdx - 1].split(".")[0] : null;
          const isFirstChapOfBook = chapBookCode !== prevChapBookCode;
          const isNewBookBreak = chapIdx > 0 && isFirstChapOfBook;
          const chapBookNotes = bookNotesByBook.get(chapBookCode) ?? [];
          const visibleBookNotes = chapBookNotes.filter((n) => !isUnverifiedAi(n.blame));
          const chapReads = readsByChapter.get(chapKey) ?? [];
          const chapReadToday = chapReads.some((r) => r.date === todayIso);
          const chapNotes = chapterNotesByChapter.get(chapKey) ?? [];
          const visibleChapNotes = chapNotes.filter((n) => !isUnverifiedAi(n.blame));
          const hasPendingChapAi = chapNotes.some((n) => isUnverifiedAi(n.blame));

          return h.section
            .key(`sec:${chapKey}`)
            .class("chapter-section", isNewBookBreak && "is-new-book")
            .attr("data-chapter", chapKey)
            .children(
              h.div.class("chapter-head-row").children(
                h.h1
                  .class("chapter-heading", sel?.canonical === chapKey && "is-selected")
                  .attr("title", `Click to add or view chapter notes & read dates on ${humanRefLabel(chapKey)}`)
                  .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                  .children(
                    chapterDisplayTitle(chapKey, model.viewV11n),
                    hasPendingChapAi ? h.span.class("chap-ai-dot").children("·") : null,
                  ),
                h.div.class("chapter-head-actions").children(
                  isFirstChapOfBook && visibleBookNotes.length > 0
                    ? h.button
                        .class("chapter-meta-btn", sel?.canonical === chapBookCode && "is-selected")
                        .attr("type", "button")
                        .attr(
                          "title",
                          `View or edit book notes on ${BOOK_BY_CODE.get(chapBookCode)?.name ?? chapBookCode}`,
                        )
                        .on("click", Msg.SelectScopeRef({ ref: chapBookCode }))
                        .children(
                          icon(h, I.note, 12),
                          `${visibleBookNotes.length} book ${visibleBookNotes.length === 1 ? "note" : "notes"}`,
                        )
                    : null,
                  h.button
                    .class("chapter-read-btn", chapReadToday && "is-done", chapReads.length > 0 && "has-reads")
                    .attr("type", "button")
                    .attr(
                      "title",
                      chapReads.length > 0
                        ? `Dates read: ${chapReads.map((r) => (r.plan ? `${r.date} (${r.plan})` : r.date)).join(", ")}`
                        : `Log today (${todayIso}) as read for ${humanRefLabel(chapKey)}`,
                    )
                    .on("click", Msg.MarkReadToday({ ref: chapKey }))
                    .children(
                      icon(h, I.check, 12),
                      chapReadToday
                        ? chapReads.length > 1
                          ? `Read · ${chapReads.length}×`
                          : "Read"
                        : chapReads.length > 0
                          ? `Mark read · ${chapReads.length}×`
                          : "Mark read",
                    ),
                ),
              ),

              visibleChapNotes.length > 0
                ? h.div
                    .class("chapter-notes")
                    .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                    .children(
                      ...visibleChapNotes.map((cn) =>
                        h.div.key(cn.id).class("chapter-note-item").children(renderInlineNote(h, cn.text, cn.tags, cn.computedTags)),
                      ),
                    )
                : null,

              blocks.length === 0 && !isChapterHydrated(chapKey)
                ? h.p.class("chapter-loading").children(`Loading ${humanRefLabel(chapKey)}…`)
                : null,

              ...blocks.map((block, bIdx) => {
                if (block.kind === "heading") {
                  return h.h2.key(`h:${chapKey}:${bIdx}`).class("section-heading").children(block.text);
                }

                // Collect verified sidenotes for this paragraph, grouped by anchor verse
                const paraSideNotes: Array<{
                  ref: string;
                  verseLabel: string;
                  notes: NoteArtifact[];
                }> = [];
                const sideNotesByRef = new Map<
                  string,
                  { ref: string; verseLabel: string; notes: NoteArtifact[] }
                >();
                const seenNoteIds = new Set<string>();
                for (const vr of block.verses) {
                  const v = VERSE_BY_REF.get(vr);
                  if (!v) continue;
                  for (const n of notesByVerse.get(vr) ?? []) {
                    if (isUnverifiedAi(n.blame) || seenNoteIds.has(n.id)) continue;
                    // Anchor sidenote on the first verse of its range
                    if (expandRefToVerses(n.ref)[0] !== vr) continue;
                    seenNoteIds.add(n.id);
                    let group = sideNotesByRef.get(vr);
                    if (!group) {
                      group = {
                        ref: vr,
                        verseLabel: displayVerseNumber(v, model.viewV11n).label,
                        notes: [],
                      };
                      sideNotesByRef.set(vr, group);
                      paraSideNotes.push(group);
                    }
                    group.notes.push(n);
                  }
                }

                return h.div
                  .key(`p:${chapKey}:${bIdx}`)
                  .class("para-row", block.poetry && "is-poetry", model.layout === "vbv" && "is-vbv")
                  .children(
                    h.p.class("bible-para").children(
                      ...block.verses.flatMap((vr, vIdx) => {
                        const v = VERSE_BY_REF.get(vr);
                        if (!v) return [];
                        const vMarks = marksByVerse.get(vr) ?? [];
                        const staticMarks = vMarks.filter((m) => !m.ruleName);
                        const ruleMarks = vMarks.filter((m) => m.ruleName);
                        const vNotes = notesByVerse.get(vr) ?? [];
                        const vXrefs = xrefsByVerse.get(vr) ?? [];
                        const hasVerifiedMargin =
                          vNotes.some((n) => !isUnverifiedAi(n.blame)) ||
                          vXrefs.some((x) => !isUnverifiedAi(x.blame));
                        const hasPendingAi =
                          vNotes.some((n) => isUnverifiedAi(n.blame)) ||
                          vXrefs.some((x) => isUnverifiedAi(x.blame));
                        const isSelected = selectedSet.has(vr);
                        const numDisp = displayVerseNumber(v, model.viewV11n);

                        const node = h.span
                          .key(vr)
                          .ref(VerseRef.at(vr))
                          .class("v-inline", isSelected && "is-selected")
                          .on("pointerdown", ({ shift, button, pointerType }) =>
                            pointerType === "touch" || button !== 0
                              ? undefined
                              : Msg.VersePointerDown({ ref: vr, shift }),
                          )
                          .on("pointerenter", ({ pointerType }) =>
                            pointerType === "touch" ? undefined : Msg.VersePointerEnter({ ref: vr }),
                          )
                          .on("click", ({ pointerType }) => {
                            if (pointerType !== "touch") return undefined;
                            if (
                              model.selAnchor === vr &&
                              model.selFocus === vr &&
                              !model.editingNoteStart &&
                              !model.inlineDraft
                            ) {
                              return Msg.ClearSelection();
                            }
                            return Msg.OpenVerseDock({ ref: vr });
                          })
                          .children(
                            h.sup
                              .class(
                                "v-sup",
                                numDisp.shifted && "is-shifted",
                                hasVerifiedMargin && "has-note",
                                hasPendingAi && "has-ai",
                              )
                              .attr(
                                "title",
                                numDisp.note ??
                                  (hasVerifiedMargin
                                    ? `${humanRefLabel(vr)} — click to view notes & cross-references`
                                    : humanRefLabel(vr)),
                              )
                              .children(numDisp.label),
                            renderInlineVerseText(h, v, model.translation, staticMarks, ruleMarks),
                          );

                        return vIdx < block.verses.length - 1 ? [node, h.text(" ")] : [node];
                      }),
                    ),

                    // Quiet wide-margin sidenotes (desktop only, never breaks Scripture flow!)
                    paraSideNotes.length > 0
                      ? h.aside.class("wide-margin").children(
                          ...paraSideNotes.map(({ ref, verseLabel, notes }) => {
                            const isToggled = toggledMarginSet.has(ref);
                            const isPreviewMode = model.marginNotes === "preview";
                            const isExpanded = isPreviewMode && !isToggled;
                            const noteCountLabel =
                              notes.length > 1 ? `${notes.length} notes` : "note";
                              return h.div
                                .key(`sn:${ref}`)
                                .class("sidenote", isExpanded ? "is-open" : "is-collapsed")
                                .children(
                                  h.div.class("sidenote-head").children(
                                    h.button
                                      .class("sidenote-toggle")
                                      .attr("type", "button")
                                      .attr("aria-expanded", isExpanded ? "true" : "false")
                                      .attr(
                                        "aria-label",
                                        isExpanded
                                          ? `Hide margin ${noteCountLabel} on verse ${verseLabel}`
                                          : `Preview margin ${noteCountLabel} on verse ${verseLabel}`,
                                      )
                                      .attr(
                                        "title",
                                        isExpanded
                                          ? `Hide ${noteCountLabel} preview on v. ${verseLabel}`
                                          : `Preview ${noteCountLabel} on v. ${verseLabel}`,
                                      )
                                      .on("click", Msg.ToggleMarginNote({ ref }))
                                      .children(
                                        icon(h, I.note, 12),
                                        h.span.class("sn-num").children(verseLabel),
                                        notes.length > 1
                                          ? h.span.class("sn-count").children(`· ${notes.length}`)
                                          : null,
                                        isExpanded
                                          ? h.span.class("sn-hide-label").children(icon(h, I.caretUp, 11))
                                          : null,
                                      ),
                                    h.button
                                      .class("sn-open-btn")
                                      .attr("type", "button")
                                      .attr("aria-label", `Open margin ${noteCountLabel} for verse ${verseLabel}`)
                                      .attr("title", `Open full ${noteCountLabel} popup for v. ${verseLabel}`)
                                      .on("click", Msg.OpenVerseDock({ ref }))
                                      .children(icon(h, I.arrowUpRight, 12)),
                                  ),
                                isExpanded
                                  ? h.div
                                      .class("sidenote-body")
                                      .attr("role", "button")
                                      .attr("tabindex", "0")
                                      .attr("title", `Open ${noteCountLabel} on v. ${verseLabel}`)
                                      .on("click", Msg.OpenVerseDock({ ref }))
                                      .on(
                                        "keydown",
                                        ({ key }) =>
                                          key === "Enter" || key === " "
                                            ? Msg.OpenVerseDock({ ref })
                                            : undefined,
                                        { preventDefault: true },
                                      )
                                      .children(
                                        ...notes.map((note) =>
                                          h.div
                                            .key(`sn-item:${note.id}`)
                                            .class("sidenote-item")
                                              .children(
                                                renderInlineNote(
                                                  h,
                                                  note.text,
                                                  note.tags,
                                                  note.computedTags,
                                                ),
                                              ),
                                          ),
                                        )
                                    : null,
                                );
                          }),
                        )
                      : null,
                  );
              }),
            );
        }),

        // Infinite Scroll bottom sentinel (loads next chapter on scroll or click)
        nextChap
          ? h.div
              .key(`sentinel:${lastVisible}`)
              .class("scroll-sentinel")
              .children(
                h.button
                  .class("prev-chapter-btn")
                  .attr("type", "button")
                  .on("click", Msg.AppendNextChapter())
                  .children(humanRefLabel(nextChap), icon(h, I.arrowDown, 13)),
              )
          : h.div.class("scroll-end").children("End of loaded passages · Press ⌘K to jump anywhere"),
      ),

      // =====================================================================
      // LAYER 1 — UNIFIED FOCUSED PASSAGE MODAL (Study + Side-by-Side Compare)
      // =====================================================================
      sel && !model.isDragging && model.openPanel === "none"
        ? h.div
            .class("xc-backdrop")
            .on("mousedown", activeXrefPreview ? Msg.CloseXrefPreview() : Msg.ClearSelection())
            .children(
              h.div
                .class("xc-modal", activeXrefPreview ? "is-compare" : "is-study")
                .attr("role", "dialog")
                .attr("aria-modal", "true")
                .attr(
                  "aria-label",
                  activeXrefPreview
                    ? `Compare ${humanRefLabel(activeXrefPreview.anchorRef)} and ${humanRefLabel(activeXrefPreview.targetRef)}`
                    : humanRefLabel(sel.canonical),
                )
                .on("mousedown", Msg.Noop())
                .children(
                  ...(activeXrefPreview
                    ? [
                        h.div.class("xc-modal-head").children(
                          h.div.class("xc-modal-title-wrap").children(
                            h.button
                              .class("nav-ico-btn")
                              .attr("type", "button")
                              .attr("aria-label", `Back to ${humanRefLabel(sel.canonical)}`)
                              .attr("title", `Back to ${humanRefLabel(sel.canonical)}`)
                              .on("click", Msg.CloseXrefPreview())
                              .children(icon(h, I.arrowLeft, 14)),
                            h.span.class("qrs-kicker").children("Compare passages"),
                            h.span.class("xc-tr-badge").children(model.translation),
                          ),
                          h.div.class("xc-head-actions").children(
                            h.button
                              .class("xc-jump-btn")
                              .attr("type", "button")
                              .attr("title", `Open ${humanRefLabel(activeXrefPreview.targetRef)} in reader`)
                              .on("click", Msg.JumpToRef({ ref: activeXrefPreview.targetRef }))
                              .children(humanRefLabel(activeXrefPreview.targetRef), icon(h, I.arrowUpRight, 12)),
                            h.button
                              .class("ico-pill")
                              .attr("type", "button")
                              .attr("aria-label", "Close comparison")
                              .attr("title", "Close comparison (Esc)")
                              .on("click", Msg.CloseXrefPreview())
                              .children(icon(h, I.close, 15)),
                          ),
                        ),
                        h.div.class("xc-spread").children(
                          renderPreviewPassage(activeXrefPreview.anchorRef, "Reading"),
                          renderPreviewPassage(activeXrefPreview.targetRef, "Mentioned"),
                        ),
                        h.div.class("xc-modal-foot").children(
                          h.span.class("xc-foot-label").children("Add cross-reference"),
                          h.div.class("xc-actions").children(
                            h.button
                              .class("xc-dir-btn")
                              .attr("type", "button")
                              .attr(
                                "title",
                                `Add incoming link: writes xref -> ${activeXrefPreview.anchorRef} under @${activeXrefPreview.targetRef}`,
                              )
                              .on(
                                "click",
                                Msg.QuickAddXref({
                                  anchorRef: activeXrefPreview.targetRef,
                                  targetRef: activeXrefPreview.anchorRef,
                                  bidirectional: false,
                                }),
                              )
                              .children(
                                `${humanRefLabel(activeXrefPreview.targetRef)} → ${humanRefLabel(activeXrefPreview.anchorRef)}`,
                              ),
                            h.button
                              .class("xc-dir-btn")
                              .attr("type", "button")
                              .attr(
                                "title",
                                `Add outgoing link: writes xref -> ${activeXrefPreview.targetRef} under @${activeXrefPreview.anchorRef}`,
                              )
                              .on(
                                "click",
                                Msg.QuickAddXref({
                                  anchorRef: activeXrefPreview.anchorRef,
                                  targetRef: activeXrefPreview.targetRef,
                                  bidirectional: false,
                                }),
                              )
                              .children(
                                humanRefLabel(activeXrefPreview.anchorRef),
                                icon(h, I.arrow, 12),
                                humanRefLabel(activeXrefPreview.targetRef),
                              ),
                            h.button
                              .class("xc-dir-btn")
                              .attr("type", "button")
                              .attr(
                                "title",
                                `Add bidirectional link: writes xref <-> ${activeXrefPreview.targetRef} under @${activeXrefPreview.anchorRef}`,
                              )
                              .on(
                                "click",
                                Msg.QuickAddXref({
                                  anchorRef: activeXrefPreview.anchorRef,
                                  targetRef: activeXrefPreview.targetRef,
                                  bidirectional: true,
                                }),
                              )
                              .children(icon(h, I.arrowsLeftRight, 12), "Bidirectional"),
                          ),
                        ),
                      ]
                    : [
                        h.div.class("xc-modal-head study-modal-head").children(
                          h.span.class("dock-ref").children(
                            h.span.class("study-modal-ref").children(humanRefLabel(sel.canonical)),
                            ...(() => {
                              if (!sel.isChapterOrBook) return [];
                              const scopeParsed = parseRef(sel.canonical);
                              if (!scopeParsed) return [];
                              const scopeBook = scopeParsed.book;
                              const scopeBookName = BOOK_BY_CODE.get(scopeBook)?.name ?? scopeBook;
                              const scopeBookNoteCount = (bookNotesByBook.get(scopeBook) ?? []).length;
                              if (scopeParsed.chapter !== null) {
                                return [
                                  h.button
                                    .class("dock-scope-btn")
                                    .attr("type", "button")
                                    .attr("title", `Switch to book-level notes for ${scopeBookName}`)
                                    .on("click", Msg.SelectScopeRef({ ref: scopeBook }))
                                    .children(
                                      scopeBookNoteCount > 0
                                        ? `Book · ${scopeBookNoteCount}`
                                        : "Book notes",
                                    ),
                                ];
                              }
                              const curChapMatchesBook = model.currentChapter.startsWith(`${scopeBook}.`);
                              return [
                                h.span.class("dock-count").children("Book"),
                                ...(curChapMatchesBook
                                  ? [
                                      h.button
                                        .class("dock-scope-btn")
                                        .attr("type", "button")
                                        .attr("title", `Back to ${humanRefLabel(model.currentChapter)}`)
                                        .on("click", Msg.SelectScopeRef({ ref: model.currentChapter }))
                                        .children(`← ${humanRefLabel(model.currentChapter)}`),
                                    ]
                                  : []),
                              ];
                            })(),
                            sel.verses.length > 1
                              ? h.span.class("dock-count").children(`${sel.verses.length} verses`)
                              : null,
                            selTouches.length > 0 && !model.selectedPhrase
                              ? h.button
                                  .class("dock-touch-pill", model.touchHistoryOpen && "is-open")
                                  .attr("type", "button")
                                  .attr("title", `Touched on ${selTouches.length} date${selTouches.length === 1 ? "" : "s"} — tap to inspect`)
                                  .on("click", Msg.ToggleTouchHistory())
                                  .children(`${selTouches.length}×`)
                              : null,
                            model.selectedPhrase
                              ? h.button
                                  .class("dock-phrase-chip")
                                  .attr("type", "button")
                                  .attr("title", "Click a color dot to highlight this phrase, or clear to mark whole verse")
                                  .on("click", Msg.ClearPhrase())
                                  .children(
                                    `“${model.selectedPhrase.length > 34 ? `${model.selectedPhrase.slice(0, 34)}…` : model.selectedPhrase}”`,
                                    icon(h, I.close, 11),
                                  )
                              : null,
                            model.selectedPhrase
                              ? h.button
                                  .class("dock-rule-trigger", activeQuickRule !== null && "is-open")
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    matchedPhraseStrongs
                                      ? `Create a live rule highlighting all ${matchedPhraseStrongs.entry.code} (${matchedPhraseStrongs.entry.translit} — ${matchedPhraseStrongs.entry.gloss})`
                                      : `Create a live rule highlighting all occurrences of "${model.selectedPhrase}"`,
                                  )
                                  .on(
                                    "click",
                                    Msg.OpenQuickRule({
                                      mode: matchedPhraseStrongs ? "strongs" : "phrase",
                                      strongsCode: matchedPhraseStrongs ? matchedPhraseStrongs.entry.code : null,
                                      phrase: model.selectedPhrase,
                                    }),
                                  )
                                  .children(
                                    icon(h, I.sparkles, 12),
                                    matchedPhraseStrongs
                                      ? matchedPhraseStrongs.entry.code
                                      : "Rule",
                                  )
                              : null,
                          ),
                          h.div.class("xc-head-actions").children(
                            h.div.class("dock-swatches").children(
                              ...SWATCHES.map((st) =>
                                h.button
                                  .key(st)
                                  .class(`dot dot-${st}`, !model.selectedPhrase && existingHumanMark?.style === st && "is-current")
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    model.selectedPhrase
                                      ? `Highlight phrase "${model.selectedPhrase}" (${st})`
                                      : existingHumanMark?.style === st
                                        ? `Remove ${st} highlight from ${humanRefLabel(sel.canonical)}`
                                        : `Highlight ${humanRefLabel(sel.canonical)} (${st})`,
                                  )
                                  .on("click", Msg.QuickMark({ style: st }))
                                  .children(st === "underline" ? "U" : ""),
                              ),
                            ),
                            h.button
                              .class("ico-pill")
                              .attr("type", "button")
                              .attr("aria-label", "Close passage modal")
                              .attr("title", "Close passage modal (Esc)")
                              .on("click", Msg.ClearSelection())
                              .children(icon(h, I.close, 15)),
                          ),
                        ),
                        h.div.class("study-modal-body").children(
                          sel.verses.length > 0
                            ? (() => {
                                const slice = sel.verses.slice(0, 4);
                                const loaded = slice
                                  .map((vr) => VERSE_BY_REF.get(vr))
                                  .filter((v): v is VerseEntry => v !== undefined);
                                if (loaded.length === 0) return null;
                                return h.blockquote.class("study-verse-quote").children(
                                  ...loaded.flatMap((v, idx) => [
                                    ...(idx > 0 ? [h.text(" ")] : []),
                                    h.sup.class("xc-vnum is-focus").children(String(v.verse)),
                                    h.text(v.text[model.translation]),
                                  ]),
                                  ...(sel.verses.length > 4 ? [h.text(" …")] : []),
                                );
                              })()
                            : null,
                          // Passage Omnibox: calm plain-prose input + `/` slash command palette + live intent pill
                          h.div.class("dock-composer-wrap").children(
                h.form
                  .class("dock-composer")
                  .on("submit", Msg.SubmitInline())
                  .children(
                    h.div.class("hl-input-stage dock-input-stage").children(
                      h.div
                        .class("hl-input-underlay dock-underlay")
                        .attr("aria-hidden", "true")
                        .children(
                          ...(model.inlineDraft
                            ? tools
                              ? tools.tokenizeInlineInput(model.inlineDraft).map((tok, i) =>
                                  tok.kind === "plain"
                                    ? h.text(tok.text)
                                    : h.span.key(`iq:${i}`).class(`tok-${tok.kind}`).children(tok.text),
                                )
                              : [h.text(model.inlineDraft)]
                            : []),
                        ),
                      h.input
                        .ref(InlineInputRef)
                        .class("composer-field hl-input-raw")
                        .attr("type", "text")
                        .attr("spellcheck", "false")
                        .attr("autocomplete", "off")
                        .attr("placeholder", "Write a note, or type / for commands…")
                        .value(model.inlineDraft)
                        .on("input", ({ value, selectionStart }) =>
                          Msg.InlineInput({ value, cursor: selectionStart ?? value.length }),
                        )
                        .on(
                          "keydown",
                          ({ key, composing }) => {
                            if (composing) return undefined;
                            if (inlineCompletions.length > 0) {
                              if (key === "ArrowDown") return Msg.InlineCompleteMove({ delta: 1 });
                              if (key === "ArrowUp") return Msg.InlineCompleteMove({ delta: -1 });
                              if (key === "Tab" || key === "Enter") {
                                return Msg.InlineCompleteAccept({ index: model.inlineCompleteIndex });
                              }
                              if (key === "Escape") return Msg.InlineCompleteClose();
                            } else if (key === "Escape") {
                              return Msg.ClearSelection();
                            }
                            return undefined;
                          },
                          { preventDefault: true },
                        ),
                    ),
                    inlineIntent
                      ? h.span.class(`intent-pill intent-${inlineIntent}`).children(`↵ ${inlineIntent}`)
                      : h.button
                          .class("slash-btn")
                          .attr("type", "button")
                          .attr("title", "Open passage commands (/mark, /xref, /tag, /chain, /blame)")
                          .on("click", Msg.InlineOpenSlash())
                          .children("/"),
                  ),
                renderAcList(
                  h,
                  inlineCompletions,
                  model.inlineCompleteIndex,
                  (i) => Msg.InlineCompleteAccept({ index: i }),
                  "ac-up",
                ),
                inlineHint
                  ? h.div.class("dock-guide-hint").children(
                      h.span.class("dock-guide-text").children(inlineHint.text),
                      inlineHint.preview
                        ? h.code.class("dock-guide-code").children(inlineHint.preview)
                        : null,
                    )
                  : draftSuggestedXrefs.length > 0
                    ? h.div.class("xref-rec-row is-composer").children(
                        h.span.class("xref-rec-label").children("Add xref"),
                        ...draftSuggestedXrefs.map((rec) =>
                          renderXrefRecPill(`drec:${rec.targetRef}`, rec),
                        ),
                      )
                    : null,
              ),

              // Whisper-quiet inline Quick Rule Strip (1-click Strong's or phrase highlight rules!)
              activeQuickRule && quickRuleInfo
                ? h.div.class("quick-rule-strip").children(
                    h.div.class("qrs-top").children(
                      h.div.class("qrs-title-wrap").children(
                        h.span.class("qrs-kicker").children(existingQuickRule ? "Active rule" : "Rule"),
                        h.span.class("qrs-title").children(quickRuleInfo.labelText),
                        quickRuleInfo.glossText
                          ? h.span.class("qrs-gloss").children(quickRuleInfo.glossText)
                          : null,
                        h.span.class("qrs-count").children(
                          `${quickRuleInfo.matchCount} ${quickRuleInfo.matchCount === 1 ? "verse" : "verses"}`,
                        ),
                      ),
                      h.button
                        .class("qrs-close")
                        .attr("type", "button")
                        .attr("aria-label", "Close quick rule")
                        .on("click", Msg.CloseQuickRule())
                        .children(icon(h, I.close, 13)),
                    ),
                    h.div.class("qrs-controls").children(
                      activeQuickRule.strongsCode && activeQuickRule.phrase
                        ? h.div.class("qrs-seg").children(
                            h.button
                              .class("qrs-pill", activeQuickRule.mode === "strongs" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleMode({ mode: "strongs" }))
                              .children(`Strong's ${activeQuickRule.strongsCode}`),
                            h.button
                              .class("qrs-pill", activeQuickRule.mode === "phrase" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleMode({ mode: "phrase" }))
                              .children("Word"),
                          )
                        : null,
                      h.div.class("qrs-seg").children(
                        h.button
                          .class("qrs-pill", activeQuickRule.scope === "all" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetQuickRuleScope({ scope: "all" }))
                          .children("All"),
                        quickRuleInfo.bookLabel
                          ? h.button
                              .class("qrs-pill", activeQuickRule.scope === "book" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleScope({ scope: "book" }))
                              .children(quickRuleInfo.bookLabel)
                          : null,
                        quickRuleInfo.chapterLabel
                          ? h.button
                              .class("qrs-pill", activeQuickRule.scope === "chapter" && "is-active")
                              .attr("type", "button")
                              .on("click", Msg.SetQuickRuleScope({ scope: "chapter" }))
                              .children(quickRuleInfo.chapterLabel)
                          : null,
                      ),
                      h.div.class("qrs-swatches").children(
                        ...SWATCHES.map((st) =>
                          h.button
                            .key(`qr:${st}`)
                            .class(`dot dot-sm dot-${st}`, existingQuickRule?.style === st && "is-current")
                            .attr("type", "button")
                            .attr(
                              "title",
                              existingQuickRule
                                ? `Update rule highlight to ${st}`
                                : `Highlight all ${quickRuleInfo.matchCount} matching verses (${st})`,
                            )
                            .on("click", Msg.ApplyQuickRule({ style: st }))
                            .children(st === "underline" ? "U" : ""),
                        ),
                      ),
                      h.div.class("qrs-actions").children(
                        existingQuickRule
                          ? h.button
                              .class("qrs-ico-btn is-danger")
                              .attr("type", "button")
                              .attr("aria-label", "Remove rule")
                              .attr("title", "Remove this rule from your .leaf file")
                              .on(
                                "click",
                                Msg.DeleteLines({
                                  startLine: existingQuickRule.line,
                                  endLine: existingQuickRule.endLine,
                                }),
                              )
                              .children(icon(h, I.trash, 13))
                          : null,
                        h.button
                          .class("qrs-ico-btn")
                          .attr("type", "button")
                          .attr("aria-label", "Browse matching verses in Omnibox")
                          .attr("title", "Browse all matching verses in Omnibox (⌘K)")
                          .on("click", Msg.OmniSetQuery({ query: `verses where ${quickRuleInfo.where}` }))
                          .children(icon(h, I.search, 13)),
                      ),
                    ),
                  )
                : null,

              // Existing notes, cross-refs, incoming backlinks, chains, expandable touch history, AI proposals, and Strong's
              selNotes.length > 0 || selXrefs.length > 0 || selIncomingXrefs.length > 0 || selRules.length > 0 || selChains.length > 0 || (model.touchHistoryOpen && selTouches.length > 0) || orderedSelStrongs.length > 0
                ? h.div.class("dock-details").children(
                    model.touchHistoryOpen && selTouches.length > 0
                      ? h.div.class("touch-list").children(
                          ...selTouches.map((t) =>
                            h.div.key(`td:${t.date}`).class("touch-line").children(
                              h.span.class("touch-date").children(t.label),
                              h.span.class("touch-kinds").children(t.summary),
                            ),
                          ),
                        )
                      : null,
                    ...selChains.map((ch) =>
                      h.div.key(`ch:${ch.name}`).class("d-item chain-hop-row").children(
                        h.span.class("chain-hop-lbl").children(`Chain · ${ch.name}`),
                        h.span.class("chain-hop-links").children(
                          ch.prev
                            ? h.button
                                .class("qm-xref")
                                .attr("type", "button")
                                .on("click", Msg.JumpToRef({ ref: ch.prev }))
                                .children(`← ${humanRefLabel(ch.prev)}`)
                            : null,
                          ch.next
                            ? h.button
                                .class("qm-xref")
                                .attr("type", "button")
                                .on("click", Msg.JumpToRef({ ref: ch.next }))
                                .children(`${humanRefLabel(ch.next)} →`)
                            : null,
                        ),
                      ),
                    ),
                    selNotes.length > 0
                      ? h.div.class("dock-notes-section").children(
                          h.div.class("dock-section-head").children(
                            icon(h, I.note, 12),
                            selNotes.length === 1 ? "Note" : `Notes · ${selNotes.length}`,
                          ),
                          h.div.class("dock-notes-list").children(
                            ...selNotes.map((n) => {
                              const canEdit = isPrimaryFile(n.sourceFile);
                              const pendingAi = isUnverifiedAi(n.blame);
                              const computedSet = new Set((n.computedTags ?? []).map((t) => t.toLowerCase()));
                              if (model.editingNoteStart === n.line) {
                                return h.form
                                  .key(`edit:${n.id}`)
                                  .class("dock-note is-editing note-edit-form")
                                  .on("submit", Msg.SaveEditNote())
                                  .children(
                                    h.textarea
                                      .class("note-edit-area")
                                      .attr("rows", String(Math.min(6, Math.max(2, n.text.split("\n").length))))
                                      .value(model.editingNoteDraft)
                                      .on("input", ({ value }) => Msg.EditNoteInput({ value }))
                                      .on(
                                        "keydown",
                                        ({ key, meta, ctrl }) => {
                                          if (key === "Escape") return Msg.CancelEditNote();
                                          if (key === "Enter" && (meta || ctrl)) return Msg.SaveEditNote();
                                          return undefined;
                                        },
                                        { preventDefault: true },
                                      ),
                                    h.div.class("note-edit-actions").children(
                                      h.button
                                        .class("drop-pill is-active")
                                        .attr("type", "submit")
                                        .attr("title", "Save note (⌘↵)")
                                        .children(icon(h, I.check, 12), "Save"),
                                      h.button
                                        .class("ico-pill")
                                        .attr("type", "button")
                                        .attr("aria-label", "Cancel edit")
                                        .attr("title", "Cancel edit (Esc)")
                                        .on("click", Msg.CancelEditNote())
                                        .children(icon(h, I.close, 13)),
                                      h.span.class("note-edit-hint").children("⌘↵ · Esc"),
                                    ),
                                  );
                              }
                              return h.article
                                .key(n.id)
                                .class(
                                  "dock-note",
                                  canEdit && "is-editable",
                                  pendingAi && "is-ai",
                                  !pendingAi && n.blame.verifiedBy && "is-verified",
                                )
                                .children(
                                  canEdit
                                    ? h.div
                                        .class("dock-note-body is-editable")
                                        .attr("role", "button")
                                        .attr("tabindex", "0")
                                        .attr("title", "Click to edit note")
                                        .on("click", Msg.StartEditNote({ startLine: n.line, endLine: n.endLine, text: n.text }))
                                        .on(
                                          "keydown",
                                          ({ key }) =>
                                            key === "Enter" || key === " "
                                              ? Msg.StartEditNote({ startLine: n.line, endLine: n.endLine, text: n.text })
                                              : undefined,
                                          { preventDefault: true },
                                        )
                                        .children(...renderNoteRichLines(h, n.text, n.id))
                                    : h.div
                                        .class("dock-note-body")
                                        .children(...renderNoteRichLines(h, n.text, n.id)),
                                  (noteSuggestedByNoteId.get(n.id)?.length ?? 0) > 0
                                    ? h.div.class("xref-rec-row is-in-note").children(
                                        h.span.class("xref-rec-label").children("Add xref"),
                                        ...(noteSuggestedByNoteId.get(n.id) ?? []).map((rec) =>
                                          renderXrefRecPill(`nrec:${n.id}:${rec.targetRef}`, rec),
                                        ),
                                      )
                                    : null,
                                  h.div.class("dock-note-foot", n.tags.length === 0 && "no-tags").children(
                                    n.tags.length > 0
                                      ? h.div.class("dock-note-tags").children(
                                          ...n.tags.map((t) => {
                                            const isAuto = computedSet.has(t.toLowerCase());
                                            return h.button
                                              .key(`ntg:${t}`)
                                              .class("dock-note-tag", isAuto && "is-auto")
                                              .attr("type", "button")
                                              .attr(
                                                "title",
                                                isAuto ? `Auto-tagged by rule · click to query ${t}` : `Click to query ${t}`,
                                              )
                                              .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
                                              .children(t);
                                          }),
                                        )
                                      : null,
                                    h.div.class("dock-note-meta").children(
                                      canEdit
                                        ? h.button
                                            .class("dock-note-edit-btn")
                                            .attr("type", "button")
                                            .attr("aria-label", "Edit note")
                                            .attr("title", "Edit note")
                                            .on("click", Msg.StartEditNote({ startLine: n.line, endLine: n.endLine, text: n.text }))
                                            .children(icon(h, I.pencil, 12))
                                        : null,
                                      blamePill(h, n.blame, n.line, n.endLine, n.sourceFile),
                                    ),
                                  ),
                                );
                            }),
                          ),
                        )
                      : null,
                    ...selXrefs.map((x) => {
                      const target = sel.verses.some((v) => expandRefToVerses(x.from).includes(v))
                        ? x.to
                        : x.from;
                      const relSuffix = x.rel && x.rel !== "see" ? ` · ${x.rel}` : "";
                      return h.div.key(x.id).class("d-item").children(
                        h.button
                          .class("qm-xref")
                          .attr("type", "button")
                          .attr(
                            "title",
                            x.rel && x.rel !== "see"
                              ? `Open ${humanRefLabel(target)} (${x.rel})`
                              : `Open ${humanRefLabel(target)} (cross-reference)`,
                          )
                          .on("click", Msg.JumpToRef({ ref: target }))
                          .children(
                            icon(h, x.bidirectional ? I.arrowsLeftRight : I.arrow, 12),
                            `${humanRefLabel(target)}${relSuffix}`,
                          ),
                        blamePill(h, x.blame, x.line, x.endLine, x.sourceFile),
                      );
                    }),
                    ...selIncomingXrefs.map((x) => {
                      const relSuffix = x.rel && x.rel !== "see" ? ` · ${x.rel}` : "";
                      return h.div.key(`in:${x.id}`).class("d-item").children(
                        h.button
                          .class("qm-xref is-incoming")
                          .attr("type", "button")
                          .attr("title", `Incoming link from @${x.from}`)
                          .on("click", Msg.JumpToRef({ ref: x.from }))
                          .children(icon(h, I.arrowLeft, 12), `${humanRefLabel(x.from)}${relSuffix}`),
                        blamePill(h, x.blame, x.line, x.endLine, x.sourceFile),
                      );
                    }),
                    ...selRules.map((rm) =>
                      h.div.key(rm.id).class("d-item").children(
                        h.span.class("rule-label").children(
                          h.span.class(`dot dot-xs dot-${rm.style}`),
                          `Rule · ${rm.ruleName}`,
                        ),
                        blamePill(h, rm.blame, rm.line, rm.endLine, rm.sourceFile),
                      ),
                    ),
                    orderedSelStrongs.length > 0
                      ? h.div.class("verse-strongs").children(
                          ...orderedSelStrongs
                            .slice(0, 6)
                            .map((code) => {
                              const s = STRONGS_BY_CODE.get(code);
                              const isRuleOpen =
                                activeQuickRule?.mode === "strongs" &&
                                activeQuickRule.strongsCode === code;
                              const isMatched = matchedPhraseStrongs?.entry.code === code;
                              return h.button
                                .key(`ds:${code}`)
                                .class("strongs-btn", isRuleOpen && "is-active", isMatched && "is-matched")
                                .attr("type", "button")
                                .attr(
                                  "title",
                                  s
                                    ? `${s.gloss} — click to highlight all occurrences as a rule`
                                    : `${code} — click to create highlight rule`,
                                )
                                .on(
                                  "click",
                                  Msg.OpenQuickRule({
                                    mode: "strongs",
                                    strongsCode: code,
                                    phrase: isMatched ? model.selectedPhrase : null,
                                  }),
                                )
                                .children(s ? `${code} ${s.lemma} (${s.translit})` : code);
                            }),
                        )
                      : null,
                  )
                : null,
                        ),
                      ]),
                ),
            )
        : null,

      // =====================================================================
      // LAYER 2 — SLIDE-OVER SCRIPT DRAWER
      // =====================================================================
      model.openPanel === "script"
        ? h.aside.class("script-drawer").children(
            h.div.class("script-head").children(
              h.div.class("script-head-top").children(
                h.div.class("script-tabs").children(
                  ...(
                    [
                      ["source", "Script", null],
                      [
                        "history",
                        "History",
                        isGitHubConnected(model) && model.ghRemoteCommits.length > 0
                          ? model.ghRemoteCommits.length
                          : model.commits.length,
                      ],
                      ["ir", "JSON", null],
                      ["spec", "Skill", null],
                    ] as ReadonlyArray<[ScriptTab, string, number | null]>
                  ).map(([tab, label, count]) =>
                    h.button
                      .key(tab)
                      .class("tab-btn", model.scriptTab === tab && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetScriptTab({ tab }))
                      .children(
                        label,
                        count !== null ? h.span.class("tab-count").children(String(count)) : null,
                      ),
                  ),
                  h.a
                    .class("tab-btn")
                    .attr("href", "/graph")
                    .attr("style", "text-decoration:none")
                    .attr("title", "Open optional Graph View (cross-references & version history)")
                    .children("Graph", icon(h, I.arrowUpRight, 12)),
                ),
                h.div.class("script-head-actions").children(
                  h.button
                    .class("script-head-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Import study file")
                    .attr("title", "Import .leaf, route.bible, Obsidian/MD, HTML, Olive Tree/Readwise CSV, YouVersion, Logos, TSK, or JSON (or press ⌘V to paste)")
                    .on("click", Msg.ImportLeaf())
                    .children(icon(h, I.upload, 14), h.span.class("script-head-lbl").children("Import")),
                  h.div.class("export-menu-wrap").children(
                    h.button
                      .class("script-head-btn", model.exportMenuOpen && "is-active")
                      .attr("type", "button")
                      .attr("aria-haspopup", "menu")
                      .attr("aria-expanded", model.exportMenuOpen ? "true" : "false")
                      .attr("aria-label", "Export study file")
                      .attr("title", "Choose export format")
                      .on("click", Msg.ToggleExportMenu())
                      .children(
                        icon(h, I.download, 14),
                        h.span.class("script-head-lbl").children("Export"),
                        h.span.class("script-head-caret").children(icon(h, I.caret, 10)),
                      ),
                    model.exportMenuOpen
                      ? h.div
                          .class("export-menu-backdrop")
                          .on("click", Msg.CloseExportMenu())
                      : null,
                    model.exportMenuOpen
                      ? h.div.class("export-menu").attr("role", "menu").children(
                          h.div.class("export-menu-head").children("Share & export"),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.OpenShareModal({}))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Share read-only link"),
                                h.span.class("export-menu-ext").children("/s#"),
                              ),
                              h.span.class("export-menu-desc").children("Full file or query slice · pretty & raw toggle"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportLeaf())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Interleaf study"),
                                h.span.class("export-menu-ext").children(".leaf"),
                              ),
                              h.span.class("export-menu-desc").children("Canonical plain-text archive (lossless)"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportHtml())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Printable HTML"),
                                h.span.class("export-menu-ext").children(".html"),
                              ),
                              h.span.class("export-menu-desc").children("Self-contained book layout (prints to paper or PDF)"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportMarkdown({ wikilinks: false }))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Markdown"),
                                h.span.class("export-menu-ext").children(".md"),
                              ),
                              h.span.class("export-menu-desc").children("Clean notes, highlights & cross-references"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportMarkdown({ wikilinks: true }))
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Obsidian Markdown"),
                                h.span.class("export-menu-ext").children("[[md]]"),
                              ),
                              h.span.class("export-menu-desc").children("With [[wikilinks]] & YAML frontmatter"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportCsv())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Spreadsheet CSV"),
                                h.span.class("export-menu-ext").children(".csv"),
                              ),
                              h.span.class("export-menu-desc").children("For Excel, Numbers, Google Sheets & Anki"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportJson())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Structured JSON"),
                                h.span.class("export-menu-ext").children(".json"),
                              ),
                              h.span.class("export-menu-desc").children("Parsed document IR for scripts & agents"),
                            ),
                          h.button
                            .class("export-menu-item")
                            .attr("type", "button")
                            .attr("role", "menuitem")
                            .on("click", Msg.ExportGitRepo())
                            .children(
                              h.span.class("export-menu-top").children(
                                h.span.class("export-menu-name").children("Git repository"),
                                h.span.class("export-menu-ext").children(".bundle"),
                              ),
                              h.span.class("export-menu-desc").children("Full offline commit history (git clone)"),
                            ),
                        )
                      : null,
                  ),
                  h.button
                    .class("nav-ico-btn script-close-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Close script drawer")
                    .on("click", Msg.ClosePanels())
                    .children(icon(h, I.close, 16)),
                ),
              ),
              model.scriptTab === "source"
                ? h.div.class("script-actions").children(
                    h.div.class("scope-seg").attr("role", "group").attr("aria-label", "Script scope").children(
                      h.button
                        .class("scope-seg-btn", model.scriptScope === "chapter" && "is-active")
                        .attr("type", "button")
                        .attr("title", `Show only ${humanRefLabel(model.currentChapter)} blocks`)
                        .on("click", Msg.SetScriptScope({ scope: "chapter" }))
                        .children(humanRefLabel(model.currentChapter)),
                      h.button
                        .class("scope-seg-btn", model.scriptScope === "all" && "is-active")
                        .attr("type", "button")
                        .attr("title", "Show the entire .leaf file (header, all chapters, chains & rules)")
                        .on("click", Msg.SetScriptScope({ scope: "all" }))
                        .children("All"),
                    ),
                    h.select
                      .class("order-select")
                      .attr("aria-label", "Order .leaf blocks")
                      .attr("title", "Order .leaf passage blocks")
                      .value(model.orderMode)
                      .on("change", ({ value }) => Msg.ApplyOrder({ mode: value as OrderModeVal }))
                      .children(
                        h.option.attr("value", "canonical").children("Canonical"),
                        h.option.attr("value", "chronological").children("Chronological"),
                        h.option.attr("value", "recent").children("Recent"),
                        h.option.attr("value", "date-added").children("Date added"),
                        h.option.attr("value", "date-modified").children("Date modified"),
                      ),
                    h.button
                      .class("ico-pill script-fmt-btn")
                      .attr("type", "button")
                      .attr("aria-label", "Format study script")
                      .attr("title", "Format .leaf script canonically")
                      .on("click", Msg.FormatSource())
                      .children(icon(h, I.sparkles, 14)),
                  )
                : null,
            ),

            model.pasteImportOpen
              ? h.div.class("import-bar paste-import-bar").children(
                  h.div.class("import-bar-head").children(
                    h.span.class("import-bar-title").children("Paste study text"),
                    h.span.class("import-bar-meta").children("Auto-detects text, Markdown, HTML, CSV, JSON & .leaf"),
                  ),
                  h.textarea
                    .class("paste-import-input")
                    .attr("rows", "5")
                    .attr("aria-label", "Paste highlights or notes to import")
                    .attr(
                      "placeholder",
                      "Paste highlights or notes from YouVersion, Bible Gateway, ESV.org, Accordance, Logos, or Markdown…",
                    )
                    .value(model.pasteImportDraft)
                    .on("input", ({ value }) => Msg.PasteImportInput({ value })),
                  h.div.class("import-bar-controls").children(
                    h.button
                      .class("drop-pill is-active")
                      .attr("type", "button")
                      .on("click", Msg.SubmitPasteImport())
                      .children("Preview import"),
                    h.button
                      .class("drop-pill")
                      .attr("type", "button")
                      .on("click", Msg.ImportLeaf())
                      .children("Choose file…"),
                    h.button
                      .class("drop-pill")
                      .attr("type", "button")
                      .on("click", Msg.ClosePasteImport())
                      .children("Cancel"),
                  ),
                )
              : null,

            model.importError
              ? h.div.class("import-error-bar").attr("role", "alert").children(
                  h.div.class("import-bar-head").children(
                    h.span.class("import-error-title").children(
                      icon(h, I.info, 14),
                      h.span.children("Import could not be parsed"),
                    ),
                    h.span.class("import-fmt-pill is-err").children(model.importError.format),
                  ),
                  h.div.class("import-error-msg").children(model.importError.error),
                  h.div.class("import-error-hint").children(model.importError.hint),
                  (() => {
                    const extraWarnings = model.importError.warnings.filter(
                      (w) => !model.importError!.error.includes(w),
                    );
                    return extraWarnings.length > 0
                      ? h.div.class("import-error-warns").children(
                          ...extraWarnings.map((w, i) =>
                            h.div.key(`iew:${i}`).class("import-error-warn-line").children(w),
                          ),
                        )
                      : null;
                  })(),
                  h.div.class("import-error-formats").children(
                    "Supported: .leaf · route.bible (.leaf, .jsonl) · Obsidian/Markdown (.md) · HTML (.html) · Olive Tree/Readwise CSV · YouVersion · Logos · TSK · JSON",
                  ),
                  h.div.class("import-bar-controls").children(
                    h.button
                      .class("drop-pill is-active")
                      .attr("type", "button")
                      .on("click", Msg.ImportLeaf())
                      .children("Try another file"),
                    h.button
                      .class("drop-pill")
                      .attr("type", "button")
                      .on("click", Msg.OpenPasteImport())
                      .children("Paste text"),
                    h.button
                      .class("drop-pill")
                      .attr("type", "button")
                      .on("click", Msg.DismissImportError())
                      .children("Dismiss"),
                  ),
                )
              : null,

            model.pendingImport
              ? (() => {
                  const p = model.pendingImport;
                  const activeTags = parseImportTags(p.tag);
                  const formatTag =
                    p.format !== "leaf" ? (tools?.normalizeTag ?? fallbackNormalizeTag)(p.format) : null;
                  const fileTag = tools ? tools.tagFromFilename(p.filename) : fallbackNormalizeTag(p.filename.replace(/\.[^.]+$/, ""));
                  const suggestedTags: Array<{ label: string; value: string; title: string }> = [
                    { label: "No tag", value: "", title: "Omit import tag completely" },
                  ];
                  const seen = new Set<string>();
                  const pushChoice = (tag: string | null, title: string) => {
                    if (!tag || seen.has(tag)) return;
                    seen.add(tag);
                    suggestedTags.push({ label: tag, value: tag, title });
                  };
                  pushChoice(formatTag, `Tag with source format (${formatTag})`);
                  pushChoice(fileTag, `Tag from filename (${fileTag})`);
                  for (const { tag } of allTags.slice(0, 4)) {
                    pushChoice(tag, `Tag with existing study tag (${tag})`);
                  }
                  return h.div.class("import-bar").children(
                    h.div.class("import-bar-head").children(
                      h.span.class("import-bar-title").children(
                        `${p.filename} `,
                        h.span.class("import-fmt-pill").children(p.format),
                      ),
                      h.span.class("import-bar-meta").children(p.summary),
                    ),
                    h.div.class("import-tag-section").children(
                      h.div
                        .class("import-tag-presets")
                        .attr("role", "group")
                        .attr("aria-label", "Import tag options")
                        .children(
                          h.span.class("import-tag-lbl").children("Tag"),
                          ...suggestedTags.map((opt) => {
                            const isSelected =
                              opt.value === ""
                                ? activeTags.length === 0
                                : activeTags.length === 1 && activeTags[0] === opt.value;
                            return h.button
                              .key(`itp:${opt.label}`)
                              .class("import-tag-chip", isSelected && "is-active")
                              .attr("type", "button")
                              .attr("title", opt.title)
                              .on("click", Msg.SetImportTag({ tag: opt.value }))
                              .children(opt.label);
                          }),
                        ),
                      h.input
                        .class("import-tag-input")
                        .attr("type", "text")
                        .attr("aria-label", "Import tag (leave blank to omit)")
                        .attr("placeholder", "No tag — or type #custom-tag to rename/add")
                        .value(p.tag)
                        .on("input", ({ value }) => Msg.SetImportTag({ tag: value })),
                    ),
                    h.div.class("import-bar-controls").children(
                      h.button
                        .class("drop-pill is-active")
                        .attr("type", "button")
                        .attr(
                          "title",
                          activeTags.length > 0
                            ? `Merge into your .leaf file tagged ${activeTags.join(" ")}`
                            : "Merge into your .leaf file without adding a tag",
                        )
                        .on("click", Msg.CommitImportMerge())
                        .children("Merge into file"),
                      h.button
                        .class("drop-pill")
                        .attr("type", "button")
                        .attr("title", "Keep separate as a toggleable overlay layer")
                        .on("click", Msg.CommitImportLayer())
                        .children("Mount layer"),
                      h.button
                        .class("drop-pill")
                        .attr("type", "button")
                        .on("click", Msg.CommitImportReplace())
                        .children("Replace"),
                      h.button
                        .class("drop-pill")
                        .attr("type", "button")
                        .on("click", Msg.CancelImport())
                        .children("Cancel"),
                    ),
                  );
                })()
              : null,

            model.layers.length > 0
              ? h.div.class("layers-bar").children(
                  h.span.class("layers-label").children("Layers"),
                  ...model.layers.map((layer) =>
                    h.span.key(layer.id).class("layer-chip", layer.enabled && "is-active").children(
                      h.button
                        .class("layer-toggle")
                        .attr("type", "button")
                        .attr("title", layer.enabled ? "Click to hide layer" : "Click to show layer")
                        .on("click", Msg.ToggleLayer({ id: layer.id }))
                        .children(layer.name),
                      h.button
                        .class("layer-act")
                        .attr("type", "button")
                        .attr("aria-label", `Merge layer ${layer.name} into study file`)
                        .attr("title", "Merge this layer into your single .leaf file (tagged by filename)")
                        .on("click", Msg.FoldLayerIntoPrimary({ id: layer.id }))
                        .children(icon(h, I.gitMerge, 12)),
                      h.button
                        .class("layer-act")
                        .attr("type", "button")
                        .attr("aria-label", `Remove layer ${layer.name}`)
                        .attr("title", `Remove layer ${layer.name}`)
                        .on("click", Msg.RemoveLayer({ id: layer.id }))
                        .children(icon(h, I.close, 11)),
                    ),
                  ),
                )
              : null,

            model.scriptTab === "source"
              ? (() => {
                  const fullGuideLines = new Set(
                    primaryGuided.filter((g) => g.tone === "suggestion").map((g) => g.line),
                  );
                  const origToSliceLine =
                    chapterLineMap !== null
                      ? new Map(
                          chapterLineMap
                            .map((origLine, idx) => (origLine !== null ? ([origLine, idx + 1] as const) : null))
                            .filter((entry): entry is readonly [number, number] => entry !== null),
                        )
                      : null;
                  const guideLines =
                    origToSliceLine !== null
                      ? new Set(
                          Array.from(fullGuideLines)
                            .map((orig) => origToSliceLine.get(orig) ?? -1)
                            .filter((n) => n > 0),
                        )
                      : fullGuideLines;
                  const tokenLines = getCachedScriptTokens(activeEditorText, tools);
                  const visibleGuided = (
                    origToSliceLine !== null
                      ? primaryGuided.filter((g) => origToSliceLine.has(g.line))
                      : primaryGuided
                  ).filter(
                    (g) => !(editorCompletions.length > 0 && g.tone === "typing" && g.line === activeFullLine),
                  );
                  const otherCount =
                    origToSliceLine !== null
                      ? primaryGuided.filter((g) => !origToSliceLine.has(g.line)).length
                      : 0;
                  const fixableCount = visibleGuided.filter(
                    (g) => g.tone !== "typing" && g.fixes.length > 0,
                  ).length;

                  return h.div.class("script-body").children(
                    h.div.class("code-editor-wrap").children(
                      h.div.class("code-scroll").children(
                        h.div.class("code-stage").children(
                          h.pre
                            .class("code-hl-layer")
                            .children(
                              ...tokenLines.flatMap((lineToks, li) => {
                                const lineNum = li + 1;
                                const row = h.span
                                  .key(`ln:${li}`)
                                  .class("code-line", guideLines.has(lineNum) && "has-guide")
                                  .children(
                                    ...(lineToks.length > 0
                                      ? lineToks.map((tok, ti) => {
                                          if (tok.kind === "plain") return h.text(tok.text);
                                          if (tok.kind === "anchor" && tok.text.startsWith("@")) {
                                            const parsedAnchor = parseRef(tok.text.slice(1));
                                            if (parsedAnchor) {
                                              return renderRefLink(
                                                h,
                                                `t:${li}:${ti}`,
                                                parsedAnchor.canonical,
                                                tok.text,
                                                "tok-anchor tok-anchor-link",
                                              );
                                            }
                                          }
                                          if (tok.kind === "ref") {
                                            const parsedRef = parseRef(tok.text);
                                            if (parsedRef) {
                                              return renderRefLink(
                                                h,
                                                `t:${li}:${ti}`,
                                                parsedRef.canonical,
                                                tok.text,
                                                "tok-ref tok-ref-link",
                                              );
                                            }
                                          }
                                          if (tok.kind === "string" && (tok.text.includes("[[") || tok.text.includes("@"))) {
                                            return h.span
                                              .key(`t:${li}:${ti}`)
                                              .class("tok-string")
                                              .children(...renderScriptStringToken(h, tok.text, `ts:${li}:${ti}`));
                                          }
                                          return h.span.key(`t:${li}:${ti}`).class(`tok-${tok.kind}`).children(tok.text);
                                        })
                                      : [h.text("")]),
                                  );
                                return li < tokenLines.length - 1 ? [row, h.text("\n")] : [row, h.text("\n")];
                              }),
                            ),
                          h.textarea
                            .ref(ScriptEditorRef)
                            .class("code-raw-layer")
                            .attr("spellcheck", "false")
                            .attr("autocomplete", "off")
                            .attr("autocapitalize", "off")
                            .attr(
                              "placeholder",
                              model.scriptScope === "chapter"
                                ? `No annotations in ${humanRefLabel(model.currentChapter)} yet — type @${model.currentChapter}.1 or switch to All`
                                : undefined,
                            )
                            .value(activeEditorText)
                            .on("input", ({ value, selectionStart }) =>
                              Msg.EditorInput({ value, cursor: selectionStart ?? value.length }),
                            )
                            .on("selectionchange", ({ selectionStart }) =>
                              selectionStart !== null ? Msg.EditorCursorMoved({ cursor: selectionStart }) : undefined,
                            )
                            .on(
                              "keydown",
                              ({ key, composing }) => {
                                if (composing) return undefined;
                                if (editorCompletions.length > 0) {
                                  if (key === "ArrowDown") return Msg.EditorCompleteMove({ delta: 1 });
                                  if (key === "ArrowUp") return Msg.EditorCompleteMove({ delta: -1 });
                                  if (key === "Tab" || key === "Enter") {
                                    return Msg.EditorCompleteAccept({ index: model.editorCompleteIndex });
                                  }
                                  if (key === "Escape") return Msg.EditorCompleteClose();
                                }
                                return undefined;
                              },
                              { preventDefault: true },
                            ),
                        ),
                      ),
                      renderAcList(
                        h,
                        editorCompletions,
                        model.editorCompleteIndex,
                        (i) => Msg.EditorCompleteAccept({ index: i }),
                        "ac-bottom",
                      ),
                    ),
                    visibleGuided.length > 0 || otherCount > 0
                      ? h.div.class("guide-tray").children(
                          h.div.class("guide-tray-head").children(
                            h.span.class("guide-tray-title").children(
                              icon(h, I.info, 13),
                              visibleGuided.every((g) => g.tone === "typing") && otherCount === 0
                                ? "Writing guide"
                                : "Syntax suggestions",
                            ),
                            fixableCount >= 2
                              ? h.button
                                  .class("guide-fix-btn is-all")
                                  .attr("type", "button")
                                  .on("click", Msg.ApplyAllGuideFixes())
                                  .children(icon(h, I.sparkles, 12), `Fix all (${fixableCount})`)
                              : null,
                          ),
                          ...visibleGuided.map((g: GuidedDiagnostic, i) => {
                            const displayLine = origToSliceLine?.get(g.line) ?? g.line;
                            const preview = g.fixes[0]?.preview ?? g.example;
                            return h.div
                              .key(`gd:${i}:${g.line}:${g.code}`)
                              .class(
                                "guide-item",
                                g.tone === "typing" && "is-typing",
                                g.tone === "style" && "is-style",
                              )
                              .children(
                                h.div.class("guide-item-main").children(
                                  h.div.class("guide-item-top").children(
                                    h.span
                                      .class("guide-line-pill")
                                      .attr("title", `Line ${displayLine} (${g.code})`)
                                      .children(`L${displayLine}`),
                                    h.span
                                      .class("guide-msg")
                                      .children(...renderTextWithAtRefs(h, g.message, `gdm:${i}:${g.line}`)),
                                  ),
                                  preview
                                    ? h.code.class("guide-preview").children(`→ ${preview}`)
                                    : null,
                                ),
                                g.fixes.length > 0
                                  ? h.div.class("guide-actions").children(
                                      ...g.fixes.map((fix) =>
                                        h.button
                                          .key(fix.id)
                                          .class("guide-fix-btn")
                                          .attr("type", "button")
                                          .on(
                                            "click",
                                            Msg.ApplyGuideFix({ line: g.line, code: g.code, fixId: fix.id }),
                                          )
                                          .children(fix.label),
                                      ),
                                    )
                                  : null,
                              );
                          }),
                          otherCount > 0
                            ? h.div.key("gd:other").class("guide-item is-style").children(
                                h.div.class("guide-item-main").children(
                                  h.span.class("guide-msg").children(
                                    `${otherCount} suggestion${otherCount === 1 ? "" : "s"} elsewhere in this file`,
                                  ),
                                ),
                                h.div.class("guide-actions").children(
                                  h.button
                                    .class("guide-fix-btn")
                                    .attr("type", "button")
                                    .on("click", Msg.SetScriptScope({ scope: "all" }))
                                    .children(icon(h, I.fileText, 12), "Show full file"),
                                ),
                              )
                            : null,
                        )
                      : null,
                  );
                })()
              : model.scriptTab === "history"
                ? (() => {
                    const latest = model.commits[model.commits.length - 1];
                    const isDirty =
                      !latest ||
                      hasSemanticLeafChanges(latest.source, model.source) ||
                      layersSignature(latest.layers) !== layersSignature(model.layers);
                    const connected = isGitHubConnected(model);
                    const isPresetWorkspace = PRESETS.some((p) => p.id === model.presetId);
                    const localLines = model.source.split(/\r?\n/).filter((l) => l.trim()).length;
                    const needsDecision = model.ghStatus === "needs_init" || model.ghStatus === "needs_choice";
                    const sourceAheadOfGitHub =
                      connected &&
                      (!model.ghRemoteExists ||
                        model.ghSyncedSource === null ||
                        hasSemanticLeafChanges(model.ghSyncedSource, model.source));
                    const layersAheadOfGitHub =
                      connected && computeLayersSignature(model.layers) !== model.ghSyncedLayersSig;
                    const isAheadOfGitHub = sourceAheadOfGitHub || layersAheadOfGitHub;
                    const hasUnpushed = connected ? isAheadOfGitHub : isDirty;
                    const diffBaseSource = connected ? (model.ghSyncedSource ?? "") : (latest?.source ?? "");
                    const showTokenForm =
                      !model.coldBackupConnected &&
                      model.ghStatus !== "picking_repo" &&
                      model.ghStatus !== "connecting" &&
                      (!model.ghOAuthEnabled || model.ghTokenFormOpen);

                    const canFolderSync = supportsLocalFolderSync();
                    const coldRepoUrl =
                      model.coldBackupOwner && model.coldBackupRepo
                        ? `https://github.com/${model.coldBackupOwner}/${model.coldBackupRepo}/blob/${encodeURIComponent(model.coldBackupBranch)}/${model.coldBackupPath}`
                        : null;
                    const coldStatusLabel = model.coldBackupBusy
                      ? "Syncing…"
                      : model.coldBackupError
                        ? "Error"
                        : model.coldBackupDirty
                          ? "Queued"
                          : model.coldBackupLastAt
                            ? formatSyncTimeAgo(model.coldBackupLastAt)
                            : "Auto";
                    const accountStatsTitle = (() => {
                      const parts: string[] = [];
                      if (model.accountMarksCount > 0) parts.push(`${model.accountMarksCount} marks`);
                      if (model.accountNotesCount > 0) parts.push(`${model.accountNotesCount} notes`);
                      if (model.accountReadsCount > 0) parts.push(`${model.accountReadsCount} read`);
                      return parts.length > 0 ? parts.join(" · ") : "Live sync";
                    })();
                    const showColdSetup =
                      Boolean(model.accountUserId) &&
                      !model.coldBackupConnected &&
                      (model.ghSectionOpen ||
                        model.ghStatus === "connecting" ||
                        model.ghStatus === "picking_repo");

                    return h.div.class("drawer-panel-col history-col").children(
                      h.div.class("history-top").children(
                        // 1. Single primary Sync & Cold-Storage card
                        h.div.class("local-backup-card").children(
                          model.accountUserId
                            ? h.div.class("room-active-col").children(
                                h.div.class("sync-bar-head").children(
                                  h.span.class("sync-local-label").children(
                                    h.span.class(
                                      "local-status-dot",
                                      model.accountStatus !== "connected" && "is-warn",
                                    ),
                                    h.span.children(model.accountUserName || "route.bible"),
                                  ),
                                  h.span
                                    .class("sync-pill", model.accountStatus === "connected" ? "is-ok" : "is-warn")
                                    .attr("title", accountStatsTitle)
                                    .children(
                                      model.accountStatus === "connected"
                                        ? "Live"
                                        : model.accountStatus === "reconnecting"
                                          ? "Reconnecting"
                                          : "Connecting",
                                    ),
                                ),
                                h.div.class("sync-micro-row").children(
                                  h.a
                                    .class("sync-link-btn")
                                    .attr("href", "https://route.bible/schedule")
                                    .attr("target", "_blank")
                                    .attr("rel", "noreferrer")
                                    .children("Schedule ↗"),
                                  h.span.class("sync-sep").children("·"),
                                  h.a
                                    .class("sync-link-btn")
                                    .attr("href", "https://route.bible/account")
                                    .attr("target", "_blank")
                                    .attr("rel", "noreferrer")
                                    .children("Account ↗"),
                                  h.span.class("sync-sep").children("·"),
                                  h.button
                                    .class("sync-link-btn")
                                    .attr("type", "button")
                                    .on("click", Msg.AccountSignOut())
                                    .children("Sign out"),
                                ),
                                // Automatic GitHub cold backup (UserLeafDO.alarm())
                                h.div.class("cold-backup-row").children(
                                  model.coldBackupConnected
                                    ? h.div.class("room-active-col").children(
                                        h.div.class("sync-bar-head").children(
                                          h.a
                                            .class("sync-repo-link")
                                            .attr("href", coldRepoUrl ?? "#")
                                            .attr("target", "_blank")
                                            .attr("rel", "noreferrer")
                                            .attr(
                                              "title",
                                              `Automatic GitHub backup (${model.coldBackupBranch}:${model.coldBackupPath})`,
                                            )
                                            .children(
                                              icon(h, I.gitBranch, 13),
                                              `${model.coldBackupOwner}/${model.coldBackupRepo} ↗`,
                                            ),
                                          h.span
                                            .class(
                                              "sync-pill",
                                              model.coldBackupError ? "is-warn" : "is-ok",
                                            )
                                            .children(coldStatusLabel),
                                        ),
                                        h.div.class("sync-micro-row").children(
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ColdBackupAction({ action: "backup" }))
                                            .children(model.coldBackupBusy ? "Syncing…" : "Sync"),
                                          h.span.class("sync-sep").children("·"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .attr("title", "Pull & merge edits from GitHub")
                                            .on("click", Msg.ColdBackupAction({ action: "pull" }))
                                            .children("Pull"),
                                          h.span.class("sync-sep").children("·"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ColdBackupDisconnect())
                                            .children("Disconnect"),
                                        ),
                                      )
                                    : h.div.class("room-active-col").children(
                                        h.div.class("sync-bar-head").children(
                                          h.span.class("obs-meta").children("GitHub backup"),
                                          h.button
                                            .class("drop-pill")
                                            .attr("type", "button")
                                            .on("click", Msg.ToggleGitHubSection())
                                            .children(showColdSetup ? "Close" : "Enable"),
                                        ),
                                        showColdSetup
                                          ? model.ghStatus === "connecting" || model.coldBackupBusy
                                            ? h.span.class("sync-micro-hint").children("Connecting…")
                                            : model.ghStatus === "picking_repo"
                                              ? h.div.class("sync-setup").children(
                                                  model.ghRepos.length > 0
                                                    ? h.div.class("sync-repo-list").children(
                                                        ...model.ghRepos.slice(0, 8).map((r) =>
                                                          h.button
                                                            .key(`ghr:${r.fullName}`)
                                                            .class("import-tag-chip", model.ghRepoDraft === r.fullName && "is-active")
                                                            .attr("type", "button")
                                                            .on("click", Msg.GitHubPickRepo({ fullName: r.fullName, branch: r.defaultBranch }))
                                                            .children(r.fullName),
                                                        ),
                                                      )
                                                    : null,
                                                  model.ghRepos.length > 0
                                                    ? h.div.class("sync-form-grid").children(
                                                        h.input
                                                          .class("import-tag-input")
                                                          .attr("type", "text")
                                                          .attr("placeholder", "owner/repo")
                                                          .value(model.ghRepoDraft)
                                                          .on("input", ({ value }) => Msg.GitHubRepoDraftInput({ value })),
                                                        h.input
                                                          .class("import-tag-input sync-small-input")
                                                          .attr("type", "text")
                                                          .attr("placeholder", "study.leaf")
                                                          .value(model.ghPathDraft)
                                                          .on("input", ({ value }) => Msg.GitHubPathDraftInput({ value })),
                                                        h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubConnectSubmit())
                                                          .children("Enable"),
                                                      )
                                                    : h.div.class("sync-actions-row").children(
                                                        h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubStartOAuth({ intent: "install" }))
                                                          .children("Choose repo"),
                                                        h.a
                                                          .class("drop-pill")
                                                          .attr("href", "https://github.com/new?name=bible-study&visibility=private")
                                                          .attr("target", "_blank")
                                                          .attr("rel", "noreferrer")
                                                          .children("New repo ↗"),
                                                      ),
                                                )
                                              : h.div.class("sync-setup").children(
                                                  h.div.class("sync-micro-row").children(
                                                    model.ghOAuthEnabled
                                                      ? h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubStartOAuth({ intent: "signin" }))
                                                          .children("Connect GitHub")
                                                      : null,
                                                    h.a
                                                      .class("sync-link-btn")
                                                      .attr("href", "https://github.com/new?name=bible-study&visibility=private")
                                                      .attr("target", "_blank")
                                                      .attr("rel", "noreferrer")
                                                      .children("New repo ↗"),
                                                    model.ghOAuthEnabled ? h.span.class("sync-sep").children("·") : null,
                                                    model.ghOAuthEnabled
                                                      ? h.button
                                                          .class("sync-link-btn")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubToggleTokenForm())
                                                          .children(model.ghTokenFormOpen ? "Hide" : "Token")
                                                      : null,
                                                  ),
                                                  showTokenForm
                                                    ? h.div.class("sync-token-form").children(
                                                        h.div.class("sync-form-grid").children(
                                                          h.input
                                                            .class("import-tag-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "GitHub repository (owner/repo)")
                                                            .attr("placeholder", "owner/repo")
                                                            .value(model.ghRepoDraft)
                                                            .on("input", ({ value }) => Msg.GitHubRepoDraftInput({ value })),
                                                          h.input
                                                            .class("import-tag-input sync-small-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "File path in repository")
                                                            .attr("placeholder", "study.leaf")
                                                            .value(model.ghPathDraft)
                                                            .on("input", ({ value }) => Msg.GitHubPathDraftInput({ value })),
                                                          h.input
                                                            .class("import-tag-input sync-branch-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "Git branch")
                                                            .attr("placeholder", "main")
                                                            .value(model.ghBranchDraft)
                                                            .on("input", ({ value }) => Msg.GitHubBranchDraftInput({ value })),
                                                        ),
                                                        h.div.class("sync-form-grid").children(
                                                          h.input
                                                            .class("import-tag-input")
                                                            .attr("type", "password")
                                                            .attr("autocomplete", "off")
                                                            .attr("aria-label", "Fine-grained GitHub token")
                                                            .attr("placeholder", "github_pat_...")
                                                            .value(model.ghTokenDraft)
                                                            .on("input", ({ value }) => Msg.GitHubTokenDraftInput({ value }))
                                                            .on(
                                                              "keydown",
                                                              ({ key }) => (key === "Enter" ? Msg.GitHubConnectSubmit() : undefined),
                                                              { preventDefault: true },
                                                            ),
                                                          h.button
                                                            .class("drop-pill is-active")
                                                            .attr("type", "button")
                                                            .on("click", Msg.GitHubConnectSubmit())
                                                            .children("Enable"),
                                                        ),
                                                      )
                                                    : null,
                                                )
                                          : null,
                                      ),
                                  model.coldBackupError || model.ghError
                                    ? h.div.class("sync-error").children(
                                        h.span.children(model.coldBackupError ?? model.ghError ?? ""),
                                      )
                                    : null,
                                ),
                              )
                            : h.div.class("sync-bar-head").children(
                                h.span.class("sync-local-label").children(
                                  h.span.class("local-status-dot"),
                                  h.span.children("Local"),
                                ),
                                h.button
                                  .class("drop-pill is-active")
                                  .attr("type", "button")
                                  .on("click", Msg.AccountStartSignIn())
                                  .children(model.accountStatus === "connecting" ? "Connecting…" : "Sign in"),
                              ),
                          model.accountError
                            ? h.div.class("sync-error").children(h.span.children(model.accountError))
                            : null,
                        ),

                        // 2. Quiet collapsed disclosure for Folder & Snapshots (full-row clickable)
                        h.div.class("exports-disclosure-card", model.exportsSectionOpen && "is-open").children(
                          h.button
                            .class("exports-disclosure-btn")
                            .attr("type", "button")
                            .attr("aria-expanded", model.exportsSectionOpen ? "true" : "false")
                            .on("click", Msg.ToggleExportsSection())
                            .children(
                              h.span.class("exports-disclosure-lbl").children("Folder & snapshots"),
                              h.span.class("gh-disclosure-caret").children(model.exportsSectionOpen ? "▾" : "▸"),
                            ),
                          model.exportsSectionOpen
                            ? h.div.class("exports-disclosure-body").children(
                                h.div.class("obsidian-bridge-row").children(
                                  model.obsFolderName
                                    ? h.div.class("sync-bar-head").children(
                                        h.span.class("obs-folder-label").children(
                                          `${model.obsFolderName}/`,
                                          model.obsLastSyncedAt
                                            ? h.span.class("obs-meta").children(` · ${formatSyncTimeAgo(model.obsLastSyncedAt)}`)
                                            : null,
                                        ),
                                        h.div.class("obs-actions").children(
                                          h.button
                                            .class("drop-pill is-active")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianSyncNow())
                                            .children(model.obsSyncing ? "Syncing…" : "Sync"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianUnlinkFolder())
                                            .children("Unlink"),
                                        ),
                                      )
                                    : canFolderSync
                                      ? h.div.class("sync-bar-head").children(
                                          h.span.class("obs-meta").children("Local folder"),
                                          h.button
                                            .class("drop-pill")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianLinkFolder())
                                            .children(model.obsSyncing ? "Syncing…" : "Link…"),
                                        )
                                      : h.div.class("obs-meta").children("CLI: interleaf sync study.leaf ./vault"),
                                  model.obsError
                                    ? h.div.class("sync-error").children(h.span.children(model.obsError))
                                    : null,
                                ),
                                h.div.class("history-commit-row").children(
                                  h.input
                                    .class("import-tag-input history-msg-input")
                                    .attr("type", "text")
                                    .attr("value", model.commitDraft)
                                    .attr("placeholder", "Snapshot…")
                                    .on("input", ({ value }) => Msg.CommitDraftInput({ value }))
                                    .on(
                                      "keydown",
                                      ({ key }) => (key === "Enter" ? Msg.SaveCommitSnapshot() : undefined),
                                      { preventDefault: true },
                                    ),
                                  h.button
                                    .class("drop-pill")
                                    .attr("type", "button")
                                    .on("click", Msg.SaveCommitSnapshot())
                                    .children("Save"),
                                ),
                              )
                            : null,
                        ),
                      ),
                      h.div.class("history-list").children(
                        ...(hasUnpushed && !needsDecision
                          ? [
                              (() => {
                                const isExpanded = model.expandedCommitId === "working";
                                const diffData =
                                  isExpanded && tools
                                    ? tools.summarizeSemanticLeafDiff(diffBaseSource, model.source, 2)
                                    : null;
                                return h.div.key("working").class("history-item is-working").children(
                                  h.div.class("history-item-head").children(
                                    h.div.class("history-item-main").children(
                                      h.div.class("history-msg").children(
                                        connected ? "Unpushed changes" : "Working tree changes",
                                        h.span
                                          .class("import-fmt-pill")
                                          .children(connected ? "UNPUSHED" : "UNCOMMITTED"),
                                      ),
                                      h.div.class("history-meta").children(
                                        diffData
                                          ? diffData.added === 0 && diffData.removed === 0 && layersAheadOfGitHub
                                            ? `${model.layers.length} overlay layer${model.layers.length === 1 ? "" : "s"} changed · ahead of GitHub`
                                            : `+${diffData.added} / −${diffData.removed} lines vs ${connected ? (model.ghRemoteExists ? "GitHub" : "empty repo") : latest ? "HEAD" : "empty"}`
                                          : connected
                                            ? !model.ghRemoteExists
                                              ? `${localLines} lines · not on GitHub yet`
                                              : !sourceAheadOfGitHub && layersAheadOfGitHub
                                                ? "Overlay layers changed · ahead of GitHub"
                                                : `${localLines} lines · ahead of GitHub${layersAheadOfGitHub ? ` · ${model.layers.length} layers` : ""}`
                                            : `Uncommitted edits vs ${latest ? "HEAD" : "empty"}`,
                                      ),
                                    ),
                                    h.div.class("history-item-actions").children(
                                      h.button
                                        .class("ico-pill", isExpanded && "is-active")
                                        .attr("type", "button")
                                        .attr("aria-label", isExpanded ? "Hide diff" : "Show diff")
                                        .attr("title", isExpanded ? "Hide diff" : "Show working tree diff")
                                        .on("click", Msg.ToggleCommitDiff({ id: "working" }))
                                        .children(icon(h, I.diff, 14)),
                                    ),
                                  ),
                                  isExpanded && diffData
                                    ? renderLeafDiffBox(
                                        h,
                                        tools,
                                        diffData,
                                        "w",
                                        layersAheadOfGitHub
                                          ? "Overlay layer changes pending push to layers/*.leaf."
                                          : "No line changes.",
                                      )
                                    : null,
                                );
                              })(),
                            ]
                          : []),
                        ...(connected && model.ghRemoteCommits.length > 0
                          ? model.ghRemoteCommits.slice(0, 15).map((rc, idx) => {
                              const diffKey = `gh:${rc.sha}`;
                              const isHead = idx === 0 && !hasUnpushed;
                              const isExpanded = model.expandedCommitId === diffKey;
                              const isLoadingDiff = isExpanded && model.ghLoadingDiffSha === rc.sha;
                              const loadedDiff =
                                isExpanded && model.ghLoadedDiff?.sha === rc.sha ? model.ghLoadedDiff : null;
                              const diffData =
                                loadedDiff && tools
                                  ? tools.summarizeSemanticLeafDiff(loadedDiff.parentSource, loadedDiff.currentSource, 2)
                                  : null;
                              const isRestoring = model.ghRestoringSha === rc.sha;
                              return h.div.key(`rc:${rc.sha}`).class("history-item").children(
                                h.div.class("history-item-head").children(
                                  h.div.class("history-item-main").children(
                                    h.div.class("history-msg").children(
                                      rc.message,
                                      h.span.class("import-fmt-pill").children(isHead ? "HEAD" : rc.shortSha),
                                    ),
                                    h.div.class("history-meta").children(
                                      `${formatCommitTime(rc.timestampSec)} · ${rc.author}${
                                        isHead ? ` · ${rc.shortSha}` : ""
                                      }${diffData ? ` · +${diffData.added} / −${diffData.removed}` : ""}`,
                                    ),
                                  ),
                                  h.div.class("history-item-actions").children(
                                    h.button
                                      .class("ico-pill", isExpanded && "is-active")
                                      .attr("type", "button")
                                      .attr("aria-label", isExpanded ? "Hide commit diff" : "Show commit diff")
                                      .attr("title", isExpanded ? "Hide diff" : `Show diff for ${rc.shortSha}`)
                                      .on(
                                        "click",
                                        Msg.ToggleRemoteCommitDiff({ sha: rc.sha, parentSha: rc.parentSha }),
                                      )
                                      .children(icon(h, I.diff, 14)),
                                    !isHead
                                      ? h.button
                                          .class("ico-pill")
                                          .attr("type", "button")
                                          .attr("aria-label", `Restore snapshot ${rc.shortSha}`)
                                          .attr("title", isRestoring ? "Restoring…" : `Restore ${rc.shortSha}`)
                                          .on(
                                            "click",
                                            Msg.RestoreRemoteCommit({
                                              sha: rc.sha,
                                              shortSha: rc.shortSha,
                                              message: rc.message,
                                            }),
                                          )
                                          .children(icon(h, I.history, 14))
                                      : null,
                                    h.a
                                      .class("ico-pill sync-ext-link")
                                      .attr("href", rc.htmlUrl)
                                      .attr("target", "_blank")
                                      .attr("rel", "noreferrer")
                                      .attr("title", `View ${rc.shortSha} on GitHub`)
                                      .attr("aria-label", `View commit ${rc.shortSha} on GitHub`)
                                      .children(icon(h, I.arrowUpRight, 13)),
                                  ),
                                ),
                                isExpanded
                                  ? isLoadingDiff || !diffData
                                    ? h.div.class("leaf-diff-box").children(
                                        h.div.class("leaf-diff-empty").children("Loading commit diff from GitHub…"),
                                      )
                                    : renderLeafDiffBox(
                                        h,
                                        tools,
                                        diffData,
                                        `r:${rc.shortSha}:`,
                                        "No text changes in this file.",
                                      )
                                  : null,
                              );
                            })
                          : [...model.commits].reverse().map((c, idx) => {
                              const origIdx = model.commits.length - 1 - idx;
                              const prevCommit = origIdx > 0 ? model.commits[origIdx - 1] : null;
                              const lineCount = c.source.split(/\r?\n/).filter((l) => l.trim()).length;
                              const isHead = idx === 0 && !isDirty;
                              const isExpanded = model.expandedCommitId === c.id;
                              const diffData =
                                isExpanded && tools
                                  ? tools.summarizeSemanticLeafDiff(prevCommit?.source ?? "", c.source, 2)
                                  : null;
                              return h.div.key(c.id).class("history-item").children(
                                h.div.class("history-item-head").children(
                                  h.div.class("history-item-main").children(
                                    h.div.class("history-msg").children(
                                      c.message,
                                      isHead ? h.span.class("import-fmt-pill").children("HEAD") : null,
                                    ),
                                    h.div.class("history-meta").children(
                                      `${formatCommitTime(c.timestampSec)} · ${lineCount} lines${
                                        diffData ? ` · +${diffData.added} / −${diffData.removed}` : ""
                                      }${c.layers.length > 0 ? ` · ${c.layers.length} layers` : ""}`,
                                    ),
                                  ),
                                  h.div.class("history-item-actions").children(
                                    h.button
                                      .class("ico-pill", isExpanded && "is-active")
                                      .attr("type", "button")
                                      .attr("aria-label", isExpanded ? "Hide diff" : "Show diff")
                                      .attr("title", isExpanded ? "Hide diff" : "Show snapshot diff")
                                      .on("click", Msg.ToggleCommitDiff({ id: c.id }))
                                      .children(icon(h, I.diff, 14)),
                                    !isHead
                                      ? h.button
                                          .class("ico-pill")
                                          .attr("type", "button")
                                          .attr("aria-label", "Restore snapshot")
                                          .attr("title", "Restore this snapshot")
                                          .on("click", Msg.RestoreCommit({ id: c.id }))
                                          .children(icon(h, I.history, 14))
                                      : null,
                                  ),
                                ),
                                isExpanded && diffData
                                  ? renderLeafDiffBox(
                                      h,
                                      tools,
                                      diffData,
                                      `c:${c.id}:`,
                                      "No text changes from previous snapshot.",
                                    )
                                  : null,
                              );
                            })),
                      ),
                    );
                  })()
                : model.scriptTab === "ir"
                ? (() => {
                    const jsonStr = JSON.stringify(
                      { header: doc.header, artifacts: doc.artifacts, chains: doc.chains, rules: doc.rules },
                      null,
                      2,
                    );
                    const jToks = tools ? tools.tokenizeJson(jsonStr) : [{ kind: "plain" as const, text: jsonStr }];
                    return h.div.class("drawer-panel-col").children(
                      h.div.class("drawer-caption").children(
                        "Structured JSON parsed from your .leaf file — the canonical data contract consumed by apps, iOS, and MCP.",
                      ),
                      h.pre.class("script-pre json-pre").children(
                        ...jToks.map((tok, i) =>
                          tok.kind === "plain"
                            ? h.text(tok.text)
                            : h.span.key(`jt:${i}`).class(`jtok-${tok.kind}`).children(tok.text),
                        ),
                      ),
                    );
                  })()
                : h.div.class("drawer-panel-col").children(
                    h.div.class("skill-install-box").children(
                      h.div.class("skill-install-head").children(
                        h.span.class("skill-install-title").children("Install globally into ~/.agents/skills/interleaf"),
                        h.div.class("skill-install-btns").children(
                          h.a
                            .class("drop-pill")
                            .attr("href", "/docs")
                            .attr("style", "text-decoration:none")
                            .children("Docs", icon(h, I.arrowUpRight, 12)),
                          h.button
                            .class("drop-pill", model.copiedItem === "curl" && "is-active")
                            .attr("type", "button")
                            .attr("title", "Copy curl install command")
                            .on("click", Msg.CopySkillCurl())
                            .children(icon(h, model.copiedItem === "curl" ? I.check : I.copy, 12), "curl"),
                          h.button
                            .class("drop-pill", model.copiedItem === "skill" && "is-active")
                            .attr("type", "button")
                            .attr("title", "Copy SKILL.md")
                            .on("click", Msg.CopySkillMd())
                            .children(icon(h, model.copiedItem === "skill" ? I.check : I.copy, 12), "SKILL.md"),
                        ),
                      ),
                      h.pre.class("skill-curl-pre").children(SKILL_INSTALL_CURL),
                    ),
                    h.pre
                      .class("script-pre skill-md-pre")
                      .children(...renderTextWithAtRefs(h, model.skillMd ?? "Loading SKILL.md…", "skill")),
                  ),
          )
        : null,

      // =====================================================================
      // READ-ONLY SHARE LINK MODAL (`/s#v1.<payload>`)
      // =====================================================================
      model.shareModalOpen
        ? (() => {
            const chapterLabel = humanRefLabel(model.currentChapter);
            const bookCode = parseRef(model.currentChapter)?.book ?? "";
            const bookLabel = BOOK_BY_CODE.get(bookCode)?.name ?? (bookCode || "Book");
            const sizeKb =
              model.shareHashChars > 0 ? `${(model.shareHashChars / 1024).toFixed(1)} KB link` : "";
            const canCopy = Boolean(model.shareUrl && !model.shareTooLarge && !model.shareBuilding);
            const scopeItems: ReadonlyArray<{ id: ShareScopeKind; label: string }> = [
              { id: "full", label: "Full study" },
              { id: "chapter", label: chapterLabel },
              { id: "book", label: bookLabel },
              { id: "query", label: "Query" },
            ];
            return h.div
              .class("share-backdrop")
              .on("mousedown", Msg.CloseShareModal())
              .children(
                h.div
                  .class("share-modal")
                  .attr("role", "dialog")
                  .attr("aria-modal", "true")
                  .attr("aria-label", "Share read-only link")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("share-modal-head").children(
                      h.div.class("share-modal-title-group").children(
                        h.h2.class("share-modal-title").children("Share read-only link"),
                        h.p.class("share-modal-sub").children(
                          "Recipients see only the shared study with a Pretty / Raw .leaf toggle — never your query or account.",
                        ),
                      ),
                      h.button
                        .class("nav-ico-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Close share dialog")
                        .on("click", Msg.CloseShareModal())
                        .children(icon(h, I.close, 16)),
                    ),
                    h.div
                      .class("share-scope-seg")
                      .attr("role", "group")
                      .attr("aria-label", "Share scope")
                      .children(
                        ...scopeItems.map((item) =>
                          h.button
                            .key(`ss:${item.id}`)
                            .class("share-scope-btn", model.shareScope === item.id && "is-active")
                            .attr("type", "button")
                            .attr("aria-pressed", model.shareScope === item.id ? "true" : "false")
                            .on("click", Msg.SetShareScope({ scope: item.id }))
                            .children(item.label),
                        ),
                      ),
                    model.shareScope === "query"
                      ? h.div.class("share-field").children(
                          h.label.class("share-label").attr("for", "share-query-input").children("Subsection query"),
                          h.input
                            .class("share-input")
                            .attr("id", "share-query-input")
                            .attr("type", "text")
                            .attr("spellcheck", "false")
                            .attr(
                              "placeholder",
                              'Romans 8, #justification, verses where text ~ "grace", or strongs = G4151',
                            )
                            .value(model.shareQuery)
                            .on("input", ({ value }) => Msg.SetShareQuery({ value })),
                        )
                      : null,
                    h.div.class("share-field").children(
                      h.label.class("share-label").attr("for", "share-title-input").children("Preview title"),
                      h.input
                        .class("share-input")
                        .attr("id", "share-title-input")
                        .attr("type", "text")
                        .attr("placeholder", "Title shown to the reader")
                        .value(model.shareTitle)
                        .on("input", ({ value }) => Msg.SetShareTitle({ value })),
                    ),
                    model.shareError
                      ? h.div.class("share-status is-err").attr("role", "alert").children(model.shareError)
                      : model.shareTooLarge
                        ? h.div.class("share-status is-err").children(
                            h.span.children(
                              `This selection (${sizeKb}) is too large for a URL link. Narrow with a chapter, book, or query — or download Printable HTML.`,
                            ),
                            h.button
                              .class("drop-pill")
                              .attr("type", "button")
                              .on("click", Msg.ExportHtml())
                              .children("Download .html"),
                          )
                        : h.div.class("share-status").children(
                            h.span.class("share-status-meta").children(
                              model.shareBuilding
                                ? "Preparing read-only link…"
                                : `${model.shareSummary}${sizeKb ? ` · ${sizeKb}` : ""}`,
                            ),
                            model.sharePreviewLeaf
                              ? h.button
                                  .class("share-preview-toggle")
                                  .attr("type", "button")
                                  .attr("aria-expanded", model.sharePreviewOpen ? "true" : "false")
                                  .on("click", Msg.ToggleSharePreview())
                                  .children(model.sharePreviewOpen ? "Hide .leaf" : "Inspect .leaf")
                              : null,
                          ),
                    model.sharePreviewOpen && model.sharePreviewLeaf
                      ? h.pre.class("share-raw-preview").children(model.sharePreviewLeaf)
                      : null,
                    h.div.class("share-modal-actions").children(
                      h.button
                        .class("share-cta-primary")
                        .attr("type", "button")
                        .attr("disabled", canCopy ? undefined : "true")
                        .on("click", Msg.CopyShareLink())
                        .children(
                          icon(h, model.shareCopied ? I.check : I.copy, 13),
                          model.shareCopied ? "Link copied" : "Copy share link",
                        ),
                      h.button
                        .class("share-cta-secondary")
                        .attr("type", "button")
                        .attr("disabled", canCopy ? undefined : "true")
                        .on("click", Msg.OpenSharePreview())
                        .children("Open preview", icon(h, I.arrowUpRight, 13)),
                    ),
                  ),
              );
          })()
        : null,
    );
  },
});
