import type { MarkStyle, XrefRel } from "../../../packages/interleaf/index.js";

export type SourceModality =
  | "voice"
  | "text"
  | "supernote_rtr"
  | "supernote_ink"
  | "remarkable_text"
  | "remarkable_rmdoc";

export type CapturePrecision = "verse" | "chapter";

export type ProvenanceMode = "pending" | "verified" | "human";

export type RouteKind = "note" | "xref" | "header" | "filter";

export type FilterReason =
  | "none"
  | "metadata_date_title"
  | "non_scripture_clutter"
  | "too_broad_no_unique_ref"
  | "ambiguous_no_clear_ref"
  | "illegible_noise";

export type RouteConfidence = "high" | "medium" | "low";

export interface BsbVerse {
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: string;
  readonly entities?: readonly string[];
}

export interface VerbatimSpan {
  readonly id: number;
  /** Exact untouched user prose (never emitted or edited by any LLM). */
  readonly rawText: string;
  /** Lowercase hex SHA-256 digest of rawText stamped at capture time. */
  readonly sha256: string;
  readonly sourceKind: SourceModality;
  readonly page?: number;
  /** Optional paragraph index in source text (preserves paragraph continuity across sentence splits). */
  readonly paragraph?: number;
  /** Optional bounding box [x0, y0, x1, y1] in source pixel/device space. */
  readonly bbox?: readonly [number, number, number, number];
  /** Optional 1:1 cropped ink data URL (Supernote / visual sources). */
  readonly cropDataUrl?: string;
  /** Optional confidence in [0, 1] from OCR/STT. */
  readonly confidence?: number;
  /** Canonical USFM refs deterministically detected inside rawText. */
  readonly detectedRefs: readonly string[];
}

export interface SpanRouteDecision {
  readonly kind: RouteKind;
  /** Canonical USFM ref (e.g. "ROM.8.1", "LUK.15.25-32"), or "" when filtered. */
  readonly ref: string;
  /** Cited cross-reference target when kind === "xref", otherwise "". */
  readonly to_ref: string;
  readonly rel: XrefRel;
  readonly confidence: RouteConfidence;
  readonly filter_reason: FilterReason;
}

/**
 * Span-first zero-prose routing plan returned by the AI router.
 * Keys are strictly `s0`, `s1`, ..., `s{N-1}` — ZERO prose string fields exist.
 */
export type ZeroProseSpanPlan = Readonly<Record<string, SpanRouteDecision>>;

export interface CompiledXref {
  readonly spanId: number;
  readonly toRef: string;
  readonly rel: XrefRel;
  readonly rawText: string;
  /** Resolved ISO date (`YYYY-MM-DD`) stamped on this cross-reference. */
  readonly dateIso?: string;
}

export interface CompiledMark {
  readonly style: MarkStyle;
  readonly quote: string;
  readonly tr?: string;
}

export interface CompiledBlock {
  readonly ref: string;
  readonly label: string;
  readonly noteSpans: readonly VerbatimSpan[];
  readonly xrefs: readonly CompiledXref[];
  readonly marks: readonly CompiledMark[];
  readonly confidence: RouteConfidence;
  readonly inferredAnchor: boolean;
}

export interface FilteredSpanItem {
  readonly span: VerbatimSpan;
  readonly reason: FilterReason;
}

export interface ProofAudit {
  readonly passed: boolean;
  readonly zeroProseViolations: readonly string[];
  readonly byteIdentityVerified: boolean;
  readonly spanConservationVerified: boolean;
  readonly leafCheckPassed: boolean;
  readonly fmtIdempotent: boolean;
  readonly diagnostics: readonly string[];
  readonly totalSpans: number;
  readonly keptNoteSpans: number;
  readonly keptXrefSpans: number;
  readonly headerSpans: number;
  readonly filteredSpans: number;
  readonly invalidRefsRejected: readonly string[];
}

export interface CompileOptions {
  readonly dateIso?: string;
  readonly mode: ProvenanceMode;
  readonly precision?: CapturePrecision;
  readonly chapterHint?: string | null;
  readonly humanActor?: string;
  readonly aiActor?: string;
  readonly tag?: string | null;
  readonly title?: string;
  readonly includeHeader?: boolean;
  readonly bsbVerses?: readonly BsbVerse[];
}

export interface CompiledCaptureResult {
  readonly chapter: string | null;
  readonly precision: CapturePrecision;
  /** Effective ISO document date (`YYYY-MM-DD`) used in the compiled `.leaf` header. */
  readonly dateIso: string;
  /** ISO date extracted from the note or title, or `null` when falling back to capture date. */
  readonly detectedNoteDate: string | null;
  readonly blocks: readonly CompiledBlock[];
  readonly verseBlocks: readonly CompiledBlock[];
  readonly filtered: readonly FilteredSpanItem[];
  readonly headerSpanIds: readonly number[];
  readonly leafFragment: string;
  readonly leafDocument: string;
  readonly shareText: string;
  readonly proof: ProofAudit;
  readonly fallbackUsed: boolean;
}
