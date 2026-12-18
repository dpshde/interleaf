export {
  completeInlineVerseInput,
  completeQuery,
  completeScript,
  detectInlineIntent,
  type CompletionItem,
  type InlineCompleteContext,
  type InlineIntent,
  type QueryCompleteContext,
  type ScriptCompleteContext,
} from "./core/complete";
export {
  applyAllGuideFixes,
  applyGuideFix,
  applyInlineInputToSource,
  guideDocumentDiagnostics,
  guideInlineInput,
  guideQuery,
  normalizeQueryClauses,
  normalizeQueryRefClauses,
  type GuidedDiagnostic,
  type GuidedQuery,
  type GuideFix,
  type InlineHint,
  type NormalizedRefQuery,
} from "./core/guide";
export {
  buildDiffHunks,
  computeLineDiff,
  styleLeafDiffLine,
  summarizeDiff,
  summarizeDiffHunks,
  type CompactDiffSummary,
  type DiffHunk,
  type DiffInlineSpan,
  type DiffLine,
  type DiffSummary,
  type StyledDiffSegment,
} from "./core/diff";
export {
  tokenizeInlineInput,
  tokenizeJson,
  tokenizeQueryInput,
  tokenizeScript,
  tokenizeScriptLine,
  type HighlightToken,
  type JsonToken,
} from "./core/highlight";
export { importToLeaf } from "./core/importers";
export {
  exportToCsv,
  exportToHtml,
  exportToJson,
  exportToMarkdown,
  exportToObsidianVault,
} from "./core/exporters";
export {
  composeQueryParts,
  countStrongsVerses,
  evaluateQuery,
  extractQueryWhereExpr,
  liftShorthandToQuery,
  liftTargetlessQuery,
  looksLikeTargetlessQuery,
  matchStrongsForPhrase,
  parseQueryParts,
  searchStrongsLexicon,
  searchVersesDeterministic,
  searchVersesPlainText,
  warmSearchIndexes,
} from "./core/query";
export {
  applyDiagnosticFix,
  formatDocument,
} from "./core/format";
export { initInterleafWasm } from "./core/wasm-bridge";
export {
  canonicalizeDocument,
  combineDocumentsToSource,
  computeSemanticLeafDiff,
  hasSemanticLeafChanges,
  mergeDocuments,
  normalizeTag,
  orderDocument,
  prepareSemanticLeafDiffPair,
  safeCanonicalizeDocument,
  summarizeSemanticLeafDiff,
  summarizeSemanticLeafDiffHunks,
  tagFromFilename,
  type OrderMode,
} from "./core/workspace";
