// TypeScript declarations for internal shared BSB Declarative Shadow DOM helpers (build-docs + landing-ssr + landing-page).
import type { FetchedPassage, InterleafEmbedEngine } from "../packages/interleaf-embed/core.js";

export type SeededBsbChapterMap = Readonly<Record<string, Readonly<Record<string, string>>>>;

export function lookupSeededBsbPassage(
  engine: Pick<InterleafEmbedEngine, "parseRef" | "engMaxVerse">,
  chapterMap: SeededBsbChapterMap,
  canonRef: string,
  versionId?: string,
): FetchedPassage | undefined;

export function renderInterleafPassageDeclarativeShadowHtml(
  engine: InterleafEmbedEngine,
  chapterMap: SeededBsbChapterMap,
  rawLeaf: string,
  options?: {
    readonly editable?: boolean;
    readonly expand?: string | null;
    readonly version?: string;
  },
): string;

export const QUERY_SAMPLE_LEAF: string;

export function formatQueryBadge(blame: unknown): { readonly text: string; readonly cls: string };
export function summarizeQueryResultItem(item: unknown): string;
export function renderQueryResultsSsr(
  engine: { query(source: string, query: string): unknown },
  leafSource: string,
  queryExpr: string,
): { readonly countText: string; readonly rowsHtml: string };
