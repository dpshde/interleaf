import type { BibleProvider } from "@faith-tools/bible-sdk";
import type { LeafHighlightToken, ParsedDocument, ParsedRef, PhraseSpan } from "interleaf";

export const INTERLEAF_PASSAGE_TAG: "interleaf-passage";

/** Minimal Interleaf engine surface required by <interleaf-passage> (satisfied by `loadInterleaf()`). */
export interface InterleafEmbedEngine {
  parse(source: string): ParsedDocument;
  parseRef(raw: string): ParsedRef | null;
  humanRefLabel(ref: string): string;
  engMaxVerse(book: string, chapter: number): number | null;
  findPhraseSpan(text: string, quote: string): PhraseSpan | null;
  tokenizeScript?(source: string): ReadonlyArray<readonly LeafHighlightToken[]>;
}

export interface FetchedPassage {
  readonly ref: string;
  readonly html: string;
  readonly versionAbbreviation: string;
  readonly versionTitle: string;
  readonly attributionText: string;
  readonly attributionHtml?: string;
  readonly direction: "ltr" | "rtl";
  readonly containerClass: string;
  readonly expiresAt?: number;
  readonly truncatedChapters: boolean;
}

export interface ScriptureSource {
  readonly id: string;
  readonly defaultVersionId: string;
  readonly bibleProvider: BibleProvider;
  peek?(canonRef: string, versionId?: string): FetchedPassage | undefined;
  getPassage(canonRef: string, versionId?: string): Promise<FetchedPassage>;
}

export interface DefineInterleafPassageOptions {
  /** Custom element tag name. Defaults to `"interleaf-passage"`. */
  readonly tag?: string;
  /** Pre-loaded `InterleafEngine` (from `loadInterleaf()` or host WASM bridge). */
  readonly engine?: InterleafEmbedEngine;
  /** Default `@faith-tools/bible-sdk` provider (defaults to AO Lab Free Use Bible API). */
  readonly provider?: BibleProvider;
  /** Custom 1-method `ScriptureSource` adapter (overrides `provider`). */
  readonly source?: ScriptureSource;
}

export interface InterleafLoadDetail {
  readonly blocks: number;
  readonly artifacts: number;
  readonly versionId: string;
}

export interface InterleafChangeDetail {
  readonly source: string;
  readonly document: ParsedDocument;
}

/** Splits any Interleaf reference (including cross-chapter pericopes like `ISA.52.13-53.5`) into single-chapter USFM IDs for `@faith-tools/bible-sdk`. */
export function splitRefForBibleSdk(
  engine: Pick<InterleafEmbedEngine, "parseRef" | "engMaxVerse">,
  canonOrRaw: string,
  maxChapters?: number,
): readonly string[];

/** Creates a TTL-aware, cross-chapter `ScriptureSource` adapter over any `@faith-tools/bible-sdk` `BibleProvider` (default: AO Lab). */
export function createBibleSdkSource(
  engine: Pick<InterleafEmbedEngine, "parseRef" | "engMaxVerse">,
  provider?: BibleProvider,
): ScriptureSource;

export declare class InterleafPassageElement extends HTMLElement {
  static observedAttributes: string[];
  editable: boolean;
  leafSource: string;
  engine: InterleafEmbedEngine | null;
  bibleProvider: BibleProvider;
  scriptureSource: ScriptureSource;
}

/** Configures defaults and registers `<interleaf-passage>` (idempotent). */
export function defineInterleafPassage(options?: DefineInterleafPassageOptions): void;
