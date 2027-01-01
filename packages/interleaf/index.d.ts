export type Testament = "OT" | "NT" | "DC";
export type Section =
  | "Torah"
  | "History"
  | "Wisdom"
  | "Prophets"
  | "Gospels"
  | "Acts"
  | "Epistles"
  | "Apocalyptic"
  | "Deuterocanon";
export type Versification = "eng" | "org" | "lxx" | "cath";
export type ActorKind = "human" | "source" | "ai" | "group" | "rule" | "tool";
export type BlameStatus = "verified" | "proposed";
export type MarkStyle = "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline";
export type XrefRel = "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see";
export type OrderMode = "recent" | "canonical" | "chronological";

export interface BookMeta {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly testament: Testament;
  readonly section: Section;
  readonly sections: readonly string[];
  readonly chapters: number;
  readonly order: number;
  readonly catholicDc: boolean;
}

export interface ParsedRef {
  readonly book: string;
  readonly chapter: number | null;
  readonly verseStart: number | null;
  readonly endChapter: number | null;
  readonly verseEnd: number | null;
  readonly canonical: string;
}

export interface VerseRangeResult {
  readonly canonical: string;
  readonly verses: readonly string[];
}

export interface PhraseSpan {
  readonly start: number;
  readonly end: number;
}

export interface Blame {
  readonly by: string;
  readonly actorKind: ActorKind;
  readonly actorId: string;
  readonly via?: string | null;
  readonly status: BlameStatus;
  readonly verifiedBy: string | null;
  readonly verifiedDate: string | null;
  readonly date: string | null;
  readonly extraMeta?: readonly string[];
}

export interface MarkArtifact {
  readonly kind: "mark";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly style: MarkStyle;
  readonly quote: string | null;
  readonly tr: string | null;
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
  readonly ruleName?: string;
  readonly matchedStrongs?: readonly string[];
}

export interface XrefArtifact {
  readonly kind: "xref";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly from: string;
  readonly to: string;
  readonly bidirectional: boolean;
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface NoteArtifact {
  readonly kind: "note";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly text: string;
  readonly outlineLines?: readonly string[];
  readonly inlineRefs: readonly string[];
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface ReadArtifact {
  readonly kind: "read";
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ref: string;
  readonly date: string;
  readonly plan: string | null;
  readonly tr: string | null;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export type Artifact = MarkArtifact | XrefArtifact | NoteArtifact | ReadArtifact;

export interface ChainDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly refs: readonly string[];
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface RuleDef {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly whereExpr: string;
  readonly style: MarkStyle | null;
  readonly tags: readonly string[];
  readonly applyTags: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface DraftDef {
  readonly id: string;
  readonly line: number;
  readonly endLine: number;
  readonly ownerRef: string | null;
  readonly hint: string | null;
  readonly text: string;
  readonly inlineRefs: readonly string[];
  readonly tags: readonly string[];
  readonly computedTags?: readonly string[];
  readonly blame: Blame;
  readonly sourceFile?: string;
}

export interface Diagnostic {
  readonly line: number;
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  readonly sourceFile?: string;
}

export interface DocHeader {
  readonly title: string | null;
  readonly v11n: Versification;
  readonly by: string | null;
  readonly date: string | null;
}

export interface ParsedDocument {
  readonly header: DocHeader;
  readonly artifacts: readonly Artifact[];
  readonly chains: readonly ChainDef[];
  readonly rules: readonly RuleDef[];
  readonly drafts: readonly DraftDef[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface LeafSourceFile {
  readonly name: string;
  readonly source: string;
}

export interface CombineOptions {
  readonly title?: string;
  readonly by?: string;
  readonly via?: string;
  readonly date?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly dedupe?: boolean;
  readonly order?: OrderMode;
}

export interface CombineResult {
  readonly source: string;
  readonly added: number;
  readonly skippedDuplicates: number;
  readonly filesMerged: number;
}

export interface SyncMergeStats {
  readonly keptLocal: number;
  readonly keptRemote: number;
  readonly respectedDeletions: number;
}

export interface SyncMergeResult {
  readonly merged: string;
  readonly changed: boolean;
  readonly strategy: string;
  readonly stats: SyncMergeStats;
}

export interface HeaderChange {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

export interface LeafCommitCounts {
  readonly header: number;
  readonly readsAdded: number;
  readonly readsRemoved: number;
  readonly marksAdded: number;
  readonly marksUpdated: number;
  readonly marksRemoved: number;
  readonly notesAdded: number;
  readonly notesUpdated: number;
  readonly notesRemoved: number;
  readonly xrefsAdded: number;
  readonly xrefsRemoved: number;
  readonly chainsAdded: number;
  readonly chainsUpdated: number;
  readonly chainsRemoved: number;
  readonly rulesAdded: number;
  readonly rulesUpdated: number;
  readonly rulesRemoved: number;
}

export interface LeafCommitDescription {
  readonly subject: string;
  readonly body: readonly string[];
  readonly message: string;
  readonly hasChanges: boolean;
  readonly isInitial: boolean;
  readonly totalChanges: number;
  readonly headerChanges: readonly HeaderChange[];
  readonly counts: LeafCommitCounts;
}

export interface CorpusVerseInput {
  readonly ref: string;
  readonly text?: string;
  readonly bsb?: string;
  readonly kjv?: string;
  readonly strongs?: readonly string[] | string;
  readonly entities?: readonly string[] | string;
}

export interface SearchPackLoadResult {
  readonly ok: boolean;
  readonly v?: number;
  readonly n?: number;
  readonly error?: string;
}

export interface ScriptureSearchOptions {
  readonly activeTranslation?: string;
  readonly limit?: number;
  readonly ignoreBookHint?: boolean;
}

export interface ScriptureSearchHit {
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: string;
  readonly score: number;
}

export interface ScriptureSearchResponse {
  readonly ok: boolean;
  readonly packLoaded: boolean;
  readonly bareBook: boolean;
  readonly bookHint: readonly string[] | null;
  readonly chapterHint: number | null;
  readonly snapped: readonly string[];
  /** Zero-ML QPP-NQC cross-query confidence score for abstention gating. */
  readonly confidence?: number;
  readonly results: readonly ScriptureSearchHit[];
}

export interface ConvertEvidenceSelection {
  readonly ref: string;
  readonly rel: XrefRel;
}

export interface ConvertDraftOptions {
  readonly activeTranslation?: string;
  readonly today?: string;
  readonly hint?: string;
  readonly keepProse?: boolean;
  /** Optional full document source whose top header (`title`/`v11n`/`by`/`date`) is borrowed when converting a scoped slice. */
  readonly headerSource?: string;
  /** Optional 1-indexed opening line of a single `:::` block to convert while leaving other drafts untouched. */
  readonly targetLine?: number;
  /** Optional edited draft body text for the focused draft block. */
  readonly draftText?: string;
  /** Optional explicit primary `@REF` anchor chosen in the Evidence Workbench. */
  readonly anchorRef?: string;
  /** Optional supporting/contrasting cross-reference witnesses chosen in the Evidence Workbench. */
  readonly evidenceRefs?: readonly ConvertEvidenceSelection[];
  /** When true, omits `via tool:convert` because the human explicitly picked the anchor/evidence witnesses. */
  readonly humanAnchored?: boolean;
  /** Optional 0-based indices into `artifacts` to emit for the focused draft block, leaving skipped items inside `:::`. */
  readonly selectedArtifacts?: readonly number[];
  /** Optional ISO `YYYY-MM-DD` date override chosen by the user in the Convert modal (supersedes draft creation date). */
  readonly dateOverride?: string;
}

export interface ConvertParaphraseLink {
  readonly fromRef: string;
  readonly toRef: string;
  readonly rel: XrefRel;
  readonly paraphrase: string;
}

export interface ConvertEvidenceCandidate {
  readonly ref: string;
  readonly text: string;
  readonly reason: string;
  readonly kind: "pericope" | "facet" | "search";
}

export interface ConvertFocusedDraft {
  readonly line: number;
  readonly endLine: number;
  readonly text: string;
  readonly tags: readonly string[];
  readonly ownerRef: string | null;
  readonly hint: string | null;
  readonly date?: string | null;
}

export interface ConvertArtifactPreview {
  readonly index: number;
  readonly kind: "mark" | "note" | "xref" | "read";
  readonly ref: string;
  readonly preview: string;
}

export interface ConvertDraftResult {
  readonly source: string;
  readonly preview: string;
  readonly convertedBlocks: number;
  readonly convertedArtifacts: number;
  readonly remainingBlocks: number;
  readonly changed: boolean;
  readonly hasElidedProse: boolean;
  readonly paraphraseLinks: readonly ConvertParaphraseLink[];
  readonly evidenceCandidates: readonly ConvertEvidenceCandidate[];
  readonly focusedDraft: ConvertFocusedDraft | null;
  readonly effectiveDate?: string | null;
  readonly artifacts: readonly ConvertArtifactPreview[];
}

export interface ScopedFormatResult {
  readonly text: string;
  readonly changed: boolean;
  readonly preserveLines: boolean;
  readonly hasConvertDrafts: boolean;
}

export type {
  HighlightParsedRefLike,
  LeafHighlightToken,
  LeafHighlightTokenKind,
  TokenizeScriptOptions,
} from "./highlight.js";
export {
  tokenizeLeafLine,
  tokenizeLeafNoteBodyLine,
  tokenizeLeafScript,
} from "./highlight.js";
import type { LeafHighlightToken, TokenizeScriptOptions } from "./highlight.js";

export interface QueryOrderBy {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

export interface QueryParts {
  readonly ok: boolean;
  readonly isStructured: boolean;
  readonly target: string;
  readonly whereExpr: string;
  readonly clauses: readonly string[];
  readonly groupBy: string | null;
  readonly orderBy: QueryOrderBy | null;
  readonly limit: number | null;
}

export interface QueryOptions {
  readonly activeTranslation?: string;
  readonly includeComputedRules?: boolean;
}

export interface QueryResultItem {
  readonly kind: "verse" | "chapter" | "mark" | "xref" | "note" | "read" | "chain" | "draft";
  readonly id: string;
  readonly ref: string;
  readonly toRef?: string;
  readonly title: string;
  readonly snippet: string;
  readonly style?: MarkStyle;
  readonly rel?: XrefRel;
  readonly blame?: Blame;
  readonly date?: string;
  readonly strongs?: readonly string[];
  readonly groupKey: string;
  readonly sourceLine?: number;
  readonly line?: number | null;
  readonly sourceFile?: string;
  readonly file?: string;
}

export interface QueryResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly hint?: string;
  readonly hintQuery?: string;
  readonly target: string;
  readonly groupBy: string | null;
  readonly orderBy: QueryOrderBy | null;
  readonly limit: number | null;
  readonly total: number;
  readonly totalBeforeLimit?: number;
  readonly count: number;
  readonly items: readonly QueryResultItem[];
}

export interface QueryGuideChip {
  readonly label: string;
  readonly query: string;
}

export interface QueryGuideResult {
  readonly tone: "typing" | "suggestion";
  readonly message: string;
  readonly chips: readonly QueryGuideChip[];
  readonly showFilterTip: boolean;
  readonly normalized: {
    readonly query: string;
    readonly summary: string;
    readonly corrections: readonly {
      readonly field: string;
      readonly rawVal: string;
      readonly correctedClause: string;
      readonly label: string;
    }[];
  } | null;
  readonly lifted: { readonly label: string; readonly query: string } | null;
}

export type BatchLineAction = "addTag" | "removeTag" | "addMark" | "addXref" | "stampDate";

export type MutationPayload =
  | { readonly op: "insertIntoRefBlock"; readonly source: string; readonly ref: string; readonly stmt: string }
  | { readonly op: "stampStatementLineDate"; readonly source: string; readonly lineNum: number; readonly date: string }
  | {
      readonly op: "batchApplyLines";
      readonly source: string;
      readonly lines: readonly number[];
      readonly action: BatchLineAction;
      readonly value: string;
      readonly actor?: string;
      readonly date?: string | null;
    }
  | {
      readonly op: "applyGuiMark";
      readonly source: string;
      readonly ref: string;
      readonly style: MarkStyle;
      readonly actor?: string;
      readonly date?: string | null;
    }
  | {
      readonly op: "applyGuiPhraseMark";
      readonly source: string;
      readonly ref: string;
      readonly style: MarkStyle;
      readonly phrase: string;
      readonly actor?: string;
      readonly tr?: string | null;
      readonly date?: string | null;
    }
  | {
      readonly op: "applyGuiXref";
      readonly source: string;
      readonly anchorRef: string;
      readonly targetRef: string;
      readonly actor?: string;
      readonly bidirectional?: boolean;
      readonly rel?: XrefRel | null;
      readonly date?: string | null;
    }
  | {
      readonly op: "setGuiXrefDirection";
      readonly source: string;
      readonly anchorRef: string;
      readonly targetRef: string;
      readonly direction: "none" | "out" | "in" | "both";
      readonly actor?: string;
      readonly rel?: XrefRel | null;
      readonly date?: string | null;
    }
  | {
      readonly op: "applyGuiRead";
      readonly source: string;
      readonly ref: string;
      readonly date: string;
      readonly plan?: string | null;
      readonly actor?: string;
    }
  | {
      readonly op: "updateNoteLines";
      readonly source: string;
      readonly startLine: number;
      readonly endLine: number;
      readonly nextText: string;
    }
  | { readonly op: "deleteLines"; readonly source: string; readonly startLine: number; readonly endLine?: number }
  | {
      readonly op: "verifyLine";
      readonly source: string;
      readonly lineNum: number;
      readonly verifier: string;
      readonly date: string;
    }
  | {
      readonly op: "applyRule";
      readonly source: string;
      readonly ruleName: string;
      readonly whereExpr: string;
      readonly style: MarkStyle;
      readonly actor?: string;
      readonly tags?: readonly string[];
    }
  | {
      readonly op: "appendRefToChain";
      readonly source: string;
      readonly chainName: string;
      readonly ref: string;
      readonly actor?: string;
    }
  | {
      readonly op: "applyDiagnosticFix";
      readonly source: string;
      readonly code: string;
      readonly line?: number;
      readonly defaultActor?: string;
      readonly actor?: string;
      readonly date?: string | null;
    }
  | { readonly op: "updateHumanHeaderActor"; readonly source: string; readonly actor: string }
  | { readonly op: "updateDocumentTitle"; readonly source: string; readonly title: string }
  | { readonly op: "sanitizeAuthorSlug"; readonly raw: string }
  | { readonly op: "formatActor"; readonly actor: string }
  | {
      readonly op: "extractScopedScript";
      readonly source: string;
      readonly scopeKind: "chapter" | "book" | "chapters" | "query";
      readonly scopeRef: string;
      readonly activeTranslation?: string;
      readonly includeHeader?: boolean;
      readonly includeChainsAndRules?: boolean;
    }
  | { readonly op: "firstChapterInSource"; readonly source: string; readonly currentBook?: string }
  | { readonly op: "layerScopeIndex"; readonly source: string }
  | {
      readonly op: "composeActiveRawScript";
      readonly files: readonly LeafSourceFile[];
      readonly scopeKind?: "all" | "chapter" | "book" | "chapters" | "query";
      readonly scopeRef?: string;
      readonly activeTranslation?: string;
      readonly order?: OrderMode;
    }
  | {
      readonly op: "spliceScopedScript";
      readonly source: string;
      readonly scopeKind: "chapter" | "book" | "query";
      readonly scopeRef: string;
      readonly editedText: string;
      readonly activeTranslation?: string;
    }
  | {
      readonly op: "formatScopedScript";
      readonly source: string;
      readonly sliceText: string;
      readonly mode?: OrderMode;
    }
  | {
      readonly op: "recentAnchor";
      readonly source: string;
    }
  | { readonly op: "passageTouchHistory"; readonly ref: string; readonly doc?: ParsedDocument; readonly source?: string }
  | { readonly op: "chainsContainingVerse"; readonly ref: string; readonly doc?: ParsedDocument; readonly source?: string }
  | {
      readonly op: "sendArtifactToLeaf";
      readonly source: string;
      readonly kind: "note" | "mark" | "xref" | "rule";
      readonly ref: string;
      readonly text?: string | null;
      readonly ruleName?: string | null;
      readonly whereExpr?: string | null;
      readonly applyTags?: readonly string[];
      readonly to?: string | null;
      readonly bidirectional?: boolean;
      readonly rel?: XrefRel | null;
      readonly style?: MarkStyle | null;
      readonly quote?: string | null;
      readonly tr?: string | null;
      readonly tags?: readonly string[];
      readonly by?: string | null;
      readonly date?: string | null;
      readonly verifiedBy?: string | null;
      readonly verifiedDate?: string | null;
      readonly originFile?: string | null;
    }
  | {
      readonly op: "applyStructuredOps";
      readonly source: string;
      readonly actor?: string;
      readonly todayIso?: string;
      readonly ops: readonly StructuredLeafOp[];
    }
  | {
      readonly op: "sliceForShare";
      readonly source: string;
      readonly scopeKind?: "full" | "chapter" | "book" | "query";
      readonly scopeRef?: string;
      readonly titleOverride?: string | null;
      readonly allowEmpty?: boolean;
    }
  | {
      readonly op: "sliceSelectedArtifacts";
      readonly source: string;
      readonly lines: readonly number[];
      readonly extraTags?: readonly string[];
    }
  | {
      readonly op: "stageDraft";
      readonly source: string;
      readonly text: string;
      readonly tags?: readonly string[];
      readonly hint?: string | null;
      readonly actor?: string;
    };

export interface StructuredLeafNoteLine {
  readonly text: string;
  readonly depth?: number;
  readonly bullet?: boolean;
}

export type StructuredLeafOp =
  | {
      readonly op: "mark.set";
      readonly refs?: readonly string[];
      readonly ref?: string;
      readonly style: string;
      readonly quote?: string | null;
      readonly date?: string | null;
      readonly tr?: string | null;
      readonly tags?: readonly string[];
    }
  | { readonly op: "mark.remove"; readonly refs?: readonly string[]; readonly ref?: string }
  | {
      readonly op: "note.set";
      readonly ref: string;
      readonly text?: string;
      readonly lines?: readonly StructuredLeafNoteLine[];
      readonly tags?: readonly string[];
      readonly date?: string | null;
    }
  | { readonly op: "note.remove"; readonly ref: string }
  | {
      readonly op: "read.set";
      readonly refs?: readonly string[];
      readonly ref?: string;
      readonly date?: string;
      readonly plan?: string | null;
      readonly tr?: string | null;
      readonly done?: boolean;
    }
  | { readonly op: "read.clearPlan"; readonly plan: string }
  | {
      readonly op: "xref.add";
      readonly from: string;
      readonly to: string;
      readonly bidirectional?: boolean;
      readonly rel?: XrefRel;
    }
  | { readonly op: "xref.remove"; readonly from: string; readonly to: string }
  | { readonly op: "library.rename"; readonly name: string };

export interface IntelliSenseItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly kind: string;
  readonly styleName?: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly caretOffset: number;
  readonly chain: boolean;
}

export interface IntelliSenseResult {
  readonly context: string;
  readonly label: string;
  readonly items: readonly IntelliSenseItem[];
  readonly searchQuery?: string;
}

export type ImportFormat =
  | "auto"
  | "leaf"
  | "route-bible"
  | "bible-rs"
  | "markdown"
  | "obsidian"
  | "html"
  | "csv"
  | "tsv"
  | "youversion"
  | "logos"
  | "tsk"
  | "helloao"
  | "creeds"
  | "unfoldingword"
  | "patristic"
  | "thml"
  | "andcross"
  | "treatise"
  | "json";

export interface ImportOptions {
  readonly format?: ImportFormat;
  readonly filename?: string;
  readonly by?: string;
  readonly title?: string;
  readonly defaultStyle?: MarkStyle;
  readonly defaultTr?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly minVotes?: number;
}

export interface ImportResult {
  readonly format: Exclude<ImportFormat, "auto">;
  readonly source: string;
  readonly importedMarks: number;
  readonly importedNotes: number;
  readonly importedXrefs: number;
  readonly importedReads: number;
  readonly skipped: number;
  readonly warnings: readonly string[];
}

export interface ExportMarkdownOptions {
  readonly wikilinks?: boolean;
  readonly includeRules?: boolean;
  readonly includeFrontmatter?: boolean;
}

export interface ObsidianVaultFile {
  readonly path: string;
  readonly content: string;
}

export interface ObsidianVaultExport {
  readonly files: readonly ObsidianVaultFile[];
  readonly bookCount: number;
  readonly chainCount: number;
  readonly artifactCount: number;
}

export type DocumentInput = string | readonly LeafSourceFile[] | ParsedDocument;

export type WasmInput =
  | URL
  | string
  | Response
  | ArrayBuffer
  | ArrayBufferView
  | WebAssembly.Module
  | WebAssembly.Instance;

export interface ExtractPackLoadResult {
  readonly ok: boolean;
  readonly v?: number;
  readonly vocab?: number;
  readonly error?: string;
}

export interface ExtractSpanItem {
  readonly byteStart: number;
  readonly byteEnd: number;
  readonly text: string;
  readonly role: "commentary" | "paraphrase" | "ref_cue" | "date_meta" | "noise";
  readonly roleConf: number;
  readonly borderAfter: "none" | "clause" | "thought" | "topic";
  readonly continuesPrev: number;
  readonly xrefRel: XrefRel;
}

export interface ExtractSpansResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly wordCount: number;
  readonly spans: readonly ExtractSpanItem[];
}

export interface ProposalValidation {
  readonly ok: boolean;
  readonly kind: "ok" | "validation_error" | "strict_meta" | "forbidden_actor";
  readonly error: string | null;
  readonly diagnostics: readonly Diagnostic[];
}

export interface RecentAnchor {
  readonly utf16Offset: number;
  readonly line: number;
  readonly hasTrailingDrafts: boolean;
}

export interface InterleafEngine {
  parse(source: string): ParsedDocument;
  mergeDocuments(files: readonly LeafSourceFile[]): ParsedDocument;
  format(source: string): string;
  formatScoped(fullSource: string, sliceText: string, mode?: OrderMode): ScopedFormatResult;
  recentAnchor(source: string): RecentAnchor;
  canonicalize(source: string): string;
  safeCanonicalize(source: string): string;
  serialize(doc: ParsedDocument): string;
  order(source: string, mode?: OrderMode): string;
  combine(files: readonly LeafSourceFile[], options?: CombineOptions): CombineResult;
  mergeForSync(localSource: string, remoteSource: string, baseSource?: string | null): SyncMergeResult;
  hasSemanticChanges(before: string, after: string): boolean;
  prepareSemanticDiffPair(before: string, after: string): { readonly before: string; readonly after: string };
  describeCommit(before: string | null | undefined, after: string, path?: string): LeafCommitDescription;
  resolveCommitMessage(
    before: string | null | undefined,
    after: string,
    options?: { readonly message?: string | null; readonly path?: string; readonly includeBody?: boolean },
  ): string;

  booksCatalog(): readonly BookMeta[];
  engVerseCounts(): Readonly<Record<string, readonly number[]>>;
  engMaxVerse(book: string, chapter: number): number | null;
  parseRef(raw: string): ParsedRef | null;
  expandRef(ref: string): readonly string[];
  refInScope(ref: string, scope: string): boolean;
  humanRefLabel(ref: string): string;
  compareRefs(a: string, b: string): -1 | 0 | 1;
  buildVerseRange(anchor: string, focus: string): VerseRangeResult;

  validateWhere(expr: string): string | null;
  liftQuery(raw: string): string | null;
  parseQueryParts(raw: string): QueryParts;
  guideQuery(
    request:
      | string
      | {
          readonly query: string;
          readonly error?: string;
          readonly activeActor?: string;
          readonly tags?: readonly string[];
          readonly strongs?: readonly { readonly code: string; readonly translit: string; readonly gloss: string }[];
        },
  ): QueryGuideResult;
  loadCorpus(tsvOrVerses: string | readonly CorpusVerseInput[]): number;
  loadSearchPack(jsonOrBytes: string | ArrayBuffer | ArrayBufferView): SearchPackLoadResult;
  loadExtractPack(jsonOrBytes: string | ArrayBuffer | ArrayBufferView): ExtractPackLoadResult;
  extractSpans(text: string): ExtractSpansResult;
  planCapture(request: {
    readonly spans: ReadonlyArray<{
      readonly id: number;
      readonly text?: string;
      readonly rawText?: string;
      readonly detectedRefs?: readonly string[];
      readonly paragraph?: number;
      readonly isDateMeta?: boolean;
      readonly strippedHeading?: string;
    }>;
    readonly chapterHint?: string | null;
    readonly today?: string;
    readonly activeTranslation?: string;
    readonly bsbVerses?: ReadonlyArray<{
      readonly ref: string;
      readonly text: string;
      readonly entities?: readonly string[];
    }>;
  }): {
    readonly ok: boolean;
    readonly upgradedCount: number;
    readonly xrefCount: number;
    readonly plan: Record<
      string,
      {
        readonly kind: "header" | "note" | "xref" | "filter";
        readonly ref: string;
        readonly to_ref: string;
        readonly rel: XrefRel;
        readonly confidence: "high" | "medium" | "low";
        readonly filter_reason:
          | "none"
          | "metadata_date_title"
          | "non_scripture_clutter"
          | "too_broad_no_unique_ref"
          | "ambiguous_no_clear_ref"
          | "illegible_noise";
      }
    >;
  };
  searchScripture(query: string, options?: ScriptureSearchOptions): ScriptureSearchResponse;
  convertDraftBlocks(source: string, options?: ConvertDraftOptions): ConvertDraftResult;
  normalizeTag(raw: string): string | null;
  tokenizeLine(line: string): readonly LeafHighlightToken[];
  tokenizeNoteBodyLine(line: string): readonly LeafHighlightToken[];
  tokenizeScript(source: string, options?: Omit<TokenizeScriptOptions, "parseRef">): ReadonlyArray<readonly LeafHighlightToken[]>;
  query(sourceOrFilesOrDoc: DocumentInput, expr: string, options?: QueryOptions): QueryResult;
  evaluateRules(
    sourceOrFilesOrDoc: DocumentInput,
    options?: { readonly activeTranslation?: string },
  ): readonly MarkArtifact[];
  applyTagRules(
    sourceOrFilesOrDoc: DocumentInput,
    options?: { readonly activeTranslation?: string },
  ): ParsedDocument;

  applyMutation(payload: MutationPayload): string;
  completeLeaf(request: Record<string, unknown>): IntelliSenseResult;
  findPhraseSpan(text: string, quote: string): PhraseSpan | null;
  findPhraseSpans(text: string, quote: string, all?: boolean): readonly PhraseSpan[];
  validateProposal(source: string): ProposalValidation;

  detectImportFormat(content: string, filename?: string | null): Exclude<ImportFormat, "auto">;
  mapColorToStyle(raw: string | null | undefined, fallback?: MarkStyle): MarkStyle;
  normalizeDate(raw: string | null | undefined): string | null;
  normalizeExternalRef(raw: string): { readonly ref: string; readonly tr: string | null } | null;
  importToLeaf(content: string, options?: ImportOptions): ImportResult;
  exportMarkdown(source: string, options?: ExportMarkdownOptions): string;
  exportObsidian(source: string, options?: ExportMarkdownOptions): ObsidianVaultExport;
  exportHtml(source: string, options?: { readonly includeRules?: boolean }): string;
  exportCsv(source: string): string;
  exportJson(source: string): string;
  extractLeafContainer(
    bytesOrBase64: ArrayBuffer | ArrayBufferView | string,
  ): LeafContainerExtractResult;
  embedLeafContainer(
    bytesOrBase64: ArrayBuffer | ArrayBufferView | string,
    leaf: string,
    options?: { readonly filename?: string },
  ): LeafContainerEmbedResult;
  engraveScriptureLabel(
    source: string,
    options?: {
      readonly format?: "svg" | "json";
      readonly titleOverride?: string;
      readonly scopeLabel?: string;
      readonly theme?: "paper" | "ink" | "vermilion";
      readonly embed?: boolean;
    },
  ): Record<string, unknown>;
}

export type LeafContainerFormat = "png" | "pdf" | "epub";

export interface LeafContainerExtractResult {
  readonly ok: boolean;
  readonly format: LeafContainerFormat | null;
  readonly leaf: string | null;
  readonly filename: string | null;
  readonly error: string | null;
}

export interface LeafContainerEmbedResult {
  readonly ok: boolean;
  readonly format: LeafContainerFormat | null;
  readonly bytes: Uint8Array | null;
  readonly error: string | null;
}

export function createInterleafSync(
  wasmModuleOrBytes: WebAssembly.Module | WebAssembly.Instance | ArrayBuffer | ArrayBufferView,
): InterleafEngine;

export function loadInterleaf(wasmInput?: WasmInput): Promise<InterleafEngine>;
