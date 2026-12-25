import type { BibleProvider } from "@faith-tools/bible-sdk";
import type { BookMeta, LeafHighlightToken, ParsedDocument, ParsedRef, PhraseSpan } from "interleaf";

export const INTERLEAF_PASSAGE_TAG: "interleaf-passage";

/** Minimal Interleaf engine surface required by <interleaf-passage> (satisfied by `loadInterleaf()`). */
export interface InterleafEmbedEngine {
  parse(source: string): ParsedDocument;
  parseRef(raw: string): ParsedRef | null;
  humanRefLabel(ref: string): string;
  engMaxVerse(book: string, chapter: number): number | null;
  findPhraseSpan(text: string, quote: string): PhraseSpan | null;
  tokenizeScript?(source: string): ReadonlyArray<readonly LeafHighlightToken[]>;
  booksCatalog?(): readonly BookMeta[];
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

export interface ScriptureRefMatch {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly canonical: string;
  readonly label: string;
}

export interface FindScriptureRefsOptions {
  /** Also match bare chapter references like `Psalm 23` or `Romans 8` (default `false`). */
  readonly matchChapters?: boolean;
}

export interface AutolinkScriptureOptions {
  /** Root element to scan (defaults to `document.body`). */
  readonly root?: ParentNode;
  /** Pre-loaded `InterleafEngine` (defaults to shared `loadInterleaf()` instance). */
  readonly engine?: Pick<InterleafEmbedEngine, "parseRef" | "humanRefLabel" | "engMaxVerse"> & {
    booksCatalog(): readonly BookMeta[];
  };
  /** `@faith-tools/bible-sdk` provider (defaults to AO Lab Free Use Bible API). */
  readonly provider?: BibleProvider;
  /** Custom `ScriptureSource` adapter (overrides `provider`). */
  readonly source?: ScriptureSource;
  /** Active translation ID (defaults to `"BSB"`). */
  readonly version?: string;
  /** Popover theme (`"light"`, `"dark"`, or `"auto"`). */
  readonly theme?: "light" | "dark" | "auto";
  /** Also link bare chapter references like `Psalm 23` or `Romans 8` (default `false`). */
  readonly matchChapters?: boolean;
  /** Additional CSS selector of containers to skip when scanning text nodes. */
  readonly skipSelector?: string;
  /** Reader origin used by the popover's "Open in Interleaf" link (defaults to `"https://interleaf.bible"`). */
  readonly readerOrigin?: string;
  /** Watch for dynamically added DOM subtrees via `MutationObserver` (default `false`). */
  readonly observe?: boolean;
}

export interface AutolinkHandle {
  readonly count: number;
  readonly refs: readonly string[];
  disconnect(): void;
}

/** Finds and validates Scripture references in plain prose via Rust `booksCatalog()` + `parseRef()` (`v11n: eng`). */
export function findScriptureRefs(
  engine: Pick<InterleafEmbedEngine, "parseRef" | "humanRefLabel"> & {
    booksCatalog(): readonly BookMeta[];
  },
  text: string,
  options?: FindScriptureRefsOptions,
): readonly ScriptureRefMatch[];

/** Scans a DOM subtree for bare Bible references and attaches hover/click Uncut Washi passage cards with `.leaf` copy. */
export function autolinkScripture(options?: AutolinkScriptureOptions): Promise<AutolinkHandle>;
