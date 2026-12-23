export interface HighlightParsedRefLike {
  readonly chapter: number | null;
}

export type LeafHighlightTokenKind =
  | "plain"
  | "comment"
  | "header-kw"
  | "anchor"
  | "kw"
  | "op"
  | "ref"
  | "strongs"
  | "string"
  | "regex"
  | "tag"
  | "style-gold"
  | "style-blue"
  | "style-green"
  | "style-pink"
  | "style-purple"
  | "style-orange"
  | "style-underline"
  | "bracket"
  | "blame-ai"
  | "blame-human"
  | "blame-source"
  | "date";

export interface LeafHighlightToken {
  readonly kind: LeafHighlightTokenKind;
  readonly text: string;
}

export interface TokenizeScriptOptions {
  readonly parseRef?: ((raw: string) => HighlightParsedRefLike | null) | null;
  readonly tokenizeNoteBodyLine?: (line: string) => readonly LeafHighlightToken[];
  readonly initialNoteState?: {
    readonly inNote: boolean;
    readonly noteIndent: number;
    readonly inDraftFence?: boolean;
  };
  /**
   * Optional caller-owned per-line memo. Unchanged lines return the identical token array
   * across calls. Use one Map per `parseRef` / `tokenizeNoteBodyLine` configuration.
   */
  readonly lineCache?: Map<string, readonly LeafHighlightToken[]>;
}

export function tokenizeLeafLine(
  line: string,
  parseRefFn?: ((raw: string) => HighlightParsedRefLike | null) | null,
): readonly LeafHighlightToken[];

export function tokenizeLeafNoteBodyLine(
  line: string,
  parseRefFn?: ((raw: string) => HighlightParsedRefLike | null) | null,
): readonly LeafHighlightToken[];

export function tokenizeLeafScript(
  source: string,
  options?: TokenizeScriptOptions,
): ReadonlyArray<readonly LeafHighlightToken[]>;
