/**
 * Client for Interleaf's Open `.leaf` Library hosted compressed (Brotli-11 / Gzip-9)
 * on Cloudflare R2 and served at `/library/catalog.json` & `/library/<path>.leaf`.
 *
 * Browsers transparently decode `Content-Encoding: br` in native C++, so every
 * fetched pack arrives directly as clean, validated UTF-8 `.leaf` plain text.
 */

import type { LeafAtlas } from "./parser";
import { parseRef } from "./bible";
import { CURATED_LENS_PACKS, CURATED_LENS_SOURCES } from "./curated-lenses.generated";
import { getBooksCatalog } from "./wasm-bridge";

export type LibraryCategory =
  | "lenses"
  | "study-notes"
  | "commentaries"
  | "church-fathers"
  | "creeds"
  | "xrefs";

export type LibraryQuality = "clean" | "minor-artifacts" | "raw-ocr";

export interface LibraryBookShard {
  readonly path: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rules?: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly gzBytes: number;
  readonly sha256: string;
}

export interface LibraryPack {
  readonly id: string;
  readonly category: LibraryCategory;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly quality?: LibraryQuality;
  readonly qualityNote?: string;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rules?: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly gzBytes: number;
  readonly path?: string;
  readonly sha256?: string;
  readonly graphPath?: string;
  readonly graphRawBytes?: number;
  readonly graphBrBytes?: number;
  readonly graphGzBytes?: number;
  readonly graphLinks?: number;
  readonly books?: Readonly<Record<string, LibraryBookShard>>;
}

export interface LibraryCatalog {
  readonly version: number;
  readonly bucket: string;
  readonly updatedAt: string;
  readonly totals: {
    readonly packs: number;
    readonly files: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly chains: number;
    readonly rules?: number;
    readonly rawBytes: number;
    readonly brBytes: number;
    readonly gzBytes: number;
  };
  readonly packs: readonly LibraryPack[];
}

export const LIBRARY_CATEGORIES: readonly { readonly id: "all" | LibraryCategory; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "lenses", label: "Study Lenses" },
  { id: "study-notes", label: "Study Notes" },
  { id: "commentaries", label: "Commentaries" },
  { id: "church-fathers", label: "Church Fathers" },
  { id: "creeds", label: "Creeds" },
  { id: "xrefs", label: "Cross-Refs" },
];

export const DEFAULT_LIBRARY_ORIGIN = "https://interleaf.bible";

export const LIBRARY_GITHUB_REPO_URL = "https://github.com/dpshde/interleaf-library";
export const LIBRARY_GITHUB_REQUESTS_URL =
  "https://github.com/dpshde/interleaf-library/issues?q=is%3Aissue+is%3Aopen+label%3Arequest+sort%3Areactions-%2B1-desc";
export const LIBRARY_GITHUB_SUBMIT_URL = "https://github.com/dpshde/interleaf-library/issues/new/choose";

export function normalizeStarredLibraryPacks(ids: readonly string[] | null | undefined): string[] {
  if (!ids || ids.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function isLibraryPackStarred(starred: readonly string[], packId: string): boolean {
  const key = packId.trim().toLowerCase();
  if (!key) return false;
  return starred.some((id) => id.trim().toLowerCase() === key);
}

export function toggleStarredLibraryPack(starred: readonly string[], packId: string): string[] {
  const key = packId.trim().toLowerCase();
  const normalized = normalizeStarredLibraryPacks(starred);
  if (!key) return normalized;
  return normalized.includes(key) ? normalized.filter((id) => id !== key) : [key, ...normalized];
}

export function sortLibraryPacksWithStarred<T extends Pick<LibraryPack, "id">>(
  packs: readonly T[],
  starred: readonly string[],
): T[] {
  if (starred.length === 0 || packs.length <= 1) return [...packs];
  const starredSet = new Set(normalizeStarredLibraryPacks(starred));
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const pack of packs) {
    if (starredSet.has(pack.id.toLowerCase())) pinned.push(pack);
    else rest.push(pack);
  }
  return [...pinned, ...rest];
}

let cachedCatalog: LibraryCatalog | null = null;
let cachedCatalogOrigin = "";
let inflightCatalog: Promise<LibraryCatalog> | null = null;

function libraryBaseOrigin(): string {
  if (typeof window === "undefined" || !window.location?.origin) {
    return DEFAULT_LIBRARY_ORIGIN;
  }
  return window.location.origin;
}

export function resolveLibraryUrl(relPath: string, download = false): string {
  const cleaned = relPath.replace(/^\/+/, "");
  if (cleaned in CURATED_LENS_SOURCES) {
    return `${libraryBaseOrigin()}/${cleaned}`;
  }
  const origin = cachedCatalogOrigin || libraryBaseOrigin();
  const suffix = download ? "?download=1" : "";
  return `${origin}/library/${cleaned}${suffix}`;
}

export function formatLibraryBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatLibraryCounts(
  notes: number,
  xrefs: number,
  chains: number,
  rules = 0,
): string {
  const parts: string[] = [];
  if (rules > 0) parts.push(`${rules.toLocaleString()} ${rules === 1 ? "rule" : "rules"}`);
  if (notes > 0) parts.push(`${notes.toLocaleString()} ${notes === 1 ? "note" : "notes"}`);
  if (xrefs > 0 && chains === 0) parts.push(`${xrefs.toLocaleString()} ${xrefs === 1 ? "xref" : "xrefs"}`);
  if (chains > 0) parts.push(`${chains.toLocaleString()} ${chains === 1 ? "chain" : "chains"}`);
  return parts.join(" · ");
}

export function formatCompactLicense(license: string): string {
  const low = license.toLowerCase();
  if (low.includes("by-sa")) return "CC BY-SA 4.0";
  if (low.includes("cc by 4.0")) return "CC BY 4.0 / PD";
  if (low.includes("public domain")) return "Public Domain";
  return license;
}

export function formatLibraryQualityLabel(quality: LibraryQuality | undefined): string {
  switch (quality) {
    case "clean":
      return "Clean";
    case "minor-artifacts":
      return "Minor artifacts";
    case "raw-ocr":
      return "OCR / Raw";
    default:
      return "";
  }
}

export function formatLibraryQualityTitle(
  quality: LibraryQuality | undefined,
  qualityNote?: string,
): string {
  const note = qualityNote?.trim();
  if (note) return note;
  switch (quality) {
    case "clean":
      return "Clean structured digital source — no known OCR or scraping artifacts.";
    case "minor-artifacts":
      return "Readable legacy or extracted text — occasional formatting or punctuation artifacts.";
    case "raw-ocr":
      return "Unproofed OCR or raw scrape — expect typos or rough verse boundaries.";
    default:
      return "";
  }
}

export function matchesLibraryPackQuery(pack: LibraryPack, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const qLabel = formatLibraryQualityLabel(pack.quality);
  return `${pack.shortTitle} ${pack.title} ${pack.author} ${pack.description} ${pack.by} ${pack.category} ${pack.quality ?? ""} ${qLabel} ${pack.qualityNote ?? ""}`
    .toLowerCase()
    .includes(q);
}

export function orderedPackBookCodes(pack: LibraryPack): string[] {
  if (!pack.books) return [];
  const available = new Set(Object.keys(pack.books));
  try {
    const catalog = getBooksCatalog();
    const ordered: string[] = [];
    for (const b of catalog) {
      if (available.has(b.code)) {
        ordered.push(b.code);
        available.delete(b.code);
      }
    }
    for (const rem of [...available].sort()) ordered.push(rem);
    return ordered;
  } catch {
    return Object.keys(pack.books).sort();
  }
}

export function bookDisplayName(bookCode: string): string {
  try {
    const found = getBooksCatalog().find((b) => b.code === bookCode);
    if (found) return found.name;
  } catch {
    // WASM may not be initialized yet
  }
  return bookCode;
}

export const FULL_PACK_BOOK_CODE = "ALL";

export function fullWorkOptionLabel(pack: LibraryPack): string {
  if (pack.kind !== "sharded" || !pack.books) return "Full work";
  const count = Object.keys(pack.books).length;
  return count > 0 ? `Full work (${count} books)` : "Full work";
}

export function pickDefaultBookForPack(pack: LibraryPack, preferredBook?: string | null): string | null {
  if (pack.kind === "sharded" && pack.path) return FULL_PACK_BOOK_CODE;
  if (!pack.books) return null;
  if (preferredBook && pack.books[preferredBook]) return preferredBook;
  for (const fallback of ["ROM", "MAT", "JHN", "GEN", "PSA", "PHM"]) {
    if (pack.books[fallback]) return fallback;
  }
  return orderedPackBookCodes(pack)[0] ?? null;
}

export function resolvePackSelection(
  pack: LibraryPack,
  bookCode?: string | null,
): {
  readonly path: string;
  readonly filename: string;
  readonly label: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rules: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly isFull: boolean;
} | null {
  const wantsFull =
    pack.kind === "single" ||
    (Boolean(pack.path) && (!bookCode || bookCode === FULL_PACK_BOOK_CODE));
  if (wantsFull && pack.path) {
    return {
      path: pack.path,
      filename: `${pack.id.replace(/_/g, "-")}.leaf`,
      label: pack.shortTitle,
      notes: pack.notes,
      xrefs: pack.xrefs,
      chains: pack.chains,
      rules: pack.rules ?? 0,
      rawBytes: pack.rawBytes,
      brBytes: pack.brBytes,
      isFull: true,
    };
  }
  const chosen =
    bookCode && pack.books?.[bookCode]
      ? bookCode
      : pickDefaultBookForPack({ ...pack, path: undefined }, bookCode);
  if (!chosen || !pack.books?.[chosen]) return null;
  const shard = pack.books[chosen];
  return {
    path: shard.path,
    filename: `${pack.id}-${chosen.toLowerCase()}.leaf`,
    label: `${pack.shortTitle} — ${bookDisplayName(chosen)}`,
    notes: shard.notes,
    xrefs: shard.xrefs,
    chains: shard.chains,
    rules: shard.rules ?? 0,
    rawBytes: shard.rawBytes,
    brBytes: shard.brBytes,
    isFull: false,
  };
}

/**
 * Merges Interleaf's built-in offline Study Lenses (`library/lenses/*.leaf`) into an
 * R2 Open `.leaf` Library catalog (or builds a standalone offline catalog when R2 is
 * unreachable), avoiding duplicate IDs if a lens is already listed upstream.
 */
export function mergeBuiltInLenses(catalog: LibraryCatalog | null): LibraryCatalog {
  const existingIds = new Set((catalog?.packs ?? []).map((p) => p.id.toLowerCase()));
  const extraLenses = CURATED_LENS_PACKS.filter((p) => !existingIds.has(p.id.toLowerCase()));
  if (!catalog) {
    return {
      version: 1,
      bucket: "interleaf-library",
      updatedAt: new Date().toISOString(),
      totals: {
        packs: extraLenses.length,
        files: extraLenses.length,
        notes: 0,
        xrefs: 0,
        chains: 0,
        rules: extraLenses.reduce((s, p) => s + (p.rules ?? 0), 0),
        rawBytes: extraLenses.reduce((s, p) => s + p.rawBytes, 0),
        brBytes: extraLenses.reduce((s, p) => s + p.brBytes, 0),
        gzBytes: extraLenses.reduce((s, p) => s + p.gzBytes, 0),
      },
      packs: extraLenses,
    };
  }
  if (extraLenses.length === 0) return catalog;
  return {
    ...catalog,
    totals: {
      ...catalog.totals,
      packs: catalog.totals.packs + extraLenses.length,
      files: catalog.totals.files + extraLenses.length,
      rules: (catalog.totals.rules ?? 0) + extraLenses.reduce((s, p) => s + (p.rules ?? 0), 0),
      rawBytes: catalog.totals.rawBytes + extraLenses.reduce((s, p) => s + p.rawBytes, 0),
      brBytes: catalog.totals.brBytes + extraLenses.reduce((s, p) => s + p.brBytes, 0),
      gzBytes: catalog.totals.gzBytes + extraLenses.reduce((s, p) => s + p.gzBytes, 0),
    },
    packs: [...extraLenses, ...catalog.packs],
  };
}

export function getCachedLibraryCatalog(): LibraryCatalog | null {
  return cachedCatalog;
}

export function setCachedLibraryCatalog(catalog: LibraryCatalog | null): void {
  cachedCatalog = catalog;
}

export async function fetchLibraryCatalog(force = false): Promise<LibraryCatalog> {
  if (!force && cachedCatalog) return cachedCatalog;
  if (!force && inflightCatalog) return inflightCatalog;

  const task = (async (): Promise<LibraryCatalog> => {
    const localOrigin = libraryBaseOrigin();
    const origins =
      localOrigin === DEFAULT_LIBRARY_ORIGIN
        ? [localOrigin]
        : [localOrigin, DEFAULT_LIBRARY_ORIGIN];

    for (const origin of origins) {
      try {
        const res = await fetch(`${origin}/library/catalog.json`, {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) {
          continue;
        }
        const data = (await res.json()) as LibraryCatalog;
        if (!data || !Array.isArray(data.packs)) {
          continue;
        }
        const merged = mergeBuiltInLenses(data);
        cachedCatalog = merged;
        cachedCatalogOrigin = origin;
        return merged;
      } catch {
        // Fall through to next origin or built-in offline lenses
      }
    }
    const offline = mergeBuiltInLenses(null);
    cachedCatalog = offline;
    return offline;
  })();

  inflightCatalog = task;
  try {
    return await task;
  } finally {
    inflightCatalog = null;
  }
}

export async function fetchLibraryLeafSource(relPath: string): Promise<string> {
  const cleaned = relPath.replace(/^\/+/, "");
  const builtIn = CURATED_LENS_SOURCES[cleaned];
  if (builtIn !== undefined) return builtIn;
  const url = resolveLibraryUrl(cleaned, false);
  const res = await fetch(url, { headers: { Accept: "text/plain" } });
  if (!res.ok) {
    throw new Error(`Could not download ${relPath} (HTTP ${res.status}).`);
  }
  return await res.text();
}

const cachedAtlases = new Map<string, LeafAtlas>();

export async function fetchLibraryAtlas(graphPath: string): Promise<LeafAtlas> {
  const existing = cachedAtlases.get(graphPath);
  if (existing) return existing;
  const localOrigin = libraryBaseOrigin();
  const primary = cachedCatalogOrigin || localOrigin;
  const origins =
    primary === DEFAULT_LIBRARY_ORIGIN ? [primary] : [primary, DEFAULT_LIBRARY_ORIGIN];
  let lastErr: unknown = new Error(`Could not load graph pack ${graphPath}`);
  for (const origin of origins) {
    try {
      const res = await fetch(`${origin}/library/${graphPath.replace(/^\/+/, "")}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        lastErr = new Error(`Graph pack returned HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as LeafAtlas;
      if (!data || data.v !== 1 || !data.books || !data.chapters) {
        lastErr = new Error("Malformed graph pack payload.");
        continue;
      }
      cachedAtlases.set(graphPath, data);
      return data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export type SpaceCategoryId = "custom" | "following" | "local" | LibraryCategory;

const SPACE_CATEGORY_ORDER: readonly { readonly id: SpaceCategoryId; readonly label: string }[] = [
  { id: "custom", label: "My Spaces" },
  { id: "following", label: "Following" },
  { id: "lenses", label: "Study Lenses" },
  { id: "local", label: "Local & Imported" },
  { id: "study-notes", label: "Study Notes" },
  { id: "commentaries", label: "Commentaries" },
  { id: "church-fathers", label: "Church Fathers" },
  { id: "creeds", label: "Creeds" },
  { id: "xrefs", label: "Cross-Refs" },
];

export const SPACE_GROUP_PREVIEW_LIMIT = 4;

export interface SpaceLayerLike {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly enabled: boolean;
  readonly editable?: boolean;
  readonly feedUrl?: string;
  readonly feedEtag?: string;
  readonly feedSyncedAt?: number;
}

export interface LoadedSpaceEntry {
  readonly id: string;
  readonly name: string;
  readonly scopeLabel: string | null;
  readonly bookCode: string | null;
  readonly isFull: boolean;
  readonly enabled: boolean;
  readonly editable: boolean;
  readonly feedUrl: string | null;
  readonly feedSyncedAt: number | null;
  readonly sourceBytes: number;
}

export interface LoadedSpaceWork {
  readonly key: string;
  readonly title: string;
  readonly category: SpaceCategoryId;
  readonly packId: string | null;
  readonly hasActive: boolean;
  readonly editable: boolean;
  readonly entries: readonly LoadedSpaceEntry[];
}

export interface LoadedSpaceGroup {
  readonly id: SpaceCategoryId;
  readonly label: string;
  readonly totalWorks: number;
  readonly hiddenCount: number;
  readonly works: readonly LoadedSpaceWork[];
}

const RESERVED_SPACE_FILENAMES = new Set(["study.leaf", "primary.leaf"]);

/**
 * Extracts a human display title from the header `title "..."` line of a `.leaf`
 * document in O(1) (scans at most the first 8 header lines).
 */
export function extractSpaceTitleFromSource(source: string): string | null {
  if (!source) return null;
  let pos = 0;
  for (let line = 0; line < 8 && pos < source.length; line++) {
    let nl = source.indexOf("\n", pos);
    if (nl < 0) nl = source.length;
    const raw = source.slice(pos, nl).trim();
    pos = nl + 1;
    if (!raw || raw.startsWith("#")) continue;
    if (raw.startsWith("@")) break;
    const match = /^title\s+"((?:\\.|[^"\\])*)"\s*$/i.exec(raw);
    if (match) {
      const unescaped = match[1].replace(/\\(["\\])/g, "$1").trim();
      return unescaped || null;
    }
  }
  return null;
}

/**
 * Derives a clean, collision-free `.leaf` filename for a user-created space so users
 * can create unlimited spaces without ever overwriting `study.leaf` or existing spaces.
 */
export function uniqueSpaceFilename(rawName: string, existingNames: readonly string[]): string {
  const taken = new Set<string>(RESERVED_SPACE_FILENAMES);
  for (const existing of existingNames) {
    taken.add(existing.trim().toLowerCase());
  }
  const stripped = rawName
    .trim()
    .replace(/\.leaf$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const baseStem = stripped && stripped !== "." && stripped !== ".." ? stripped : "space";
  const first = `${baseStem}.leaf`;
  if (!taken.has(first)) return first;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${baseStem}-${n}.leaf`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${baseStem}-${Date.now()}.leaf`;
}

export function makeCustomSpaceLeafSource(title: string, authorActor: string, todayIso: string): string {
  const cleanTitle = title.replace(/[\r\n]+/g, " ").trim() || "Untitled Space";
  const escaped = cleanTitle.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `title "${escaped}"\nv11n eng\nby ${authorActor}\ndate ${todayIso}\n\n`;
}

function formatSpaceTitle(filename: string): string {
  const stem = filename.trim().replace(/\.leaf$/i, "");
  const words = stem
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 4 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1)));
  return words.join(" ") || filename;
}

function canonicalBookIndexMap(): Map<string, { name: string; index: number }> {
  const map = new Map<string, { name: string; index: number }>();
  try {
    const catalog = getBooksCatalog();
    for (let i = 0; i < catalog.length; i++) {
      const b = catalog[i];
      map.set(b.code.toUpperCase(), { name: b.name, index: i });
    }
  } catch {
    // WASM may not be ready yet in minimal test environments
  }
  return map;
}

/**
 * Organizes loaded `.leaf` spaces into auto-grouped categories with work-level shard
 * collapsing (e.g. `john-calvin-rom.leaf` + `john-calvin-gen.leaf` -> one `John Calvin`
 * work with compact scope chips) and bounded disclosure so Spaces scale cleanly from
 * 0 to 100+ files without manual folder upkeep.
 */
export function groupLoadedSpaces(
  layers: readonly SpaceLayerLike[],
  catalog: LibraryCatalog | null,
  query = "",
  expandedGroups: ReadonlySet<string> = new Set(),
): readonly LoadedSpaceGroup[] {
  if (layers.length === 0) return [];
  const q = query.trim().toLowerCase();
  const booksMap = canonicalBookIndexMap();
  const catalogPacks = catalog?.packs ?? [];
  const seenIds = new Set(catalogPacks.map((p) => p.id.toLowerCase()));
  const packs: readonly LibraryPack[] = [
    ...CURATED_LENS_PACKS.filter((p) => !seenIds.has(p.id.toLowerCase())),
    ...catalogPacks,
  ];
  const packMatchers = packs.map((pack) => ({
    pack,
    normId: pack.id.replace(/_/g, "-").toLowerCase(),
  }));

  interface ClassifiedLayer {
    readonly layer: SpaceLayerLike;
    readonly category: SpaceCategoryId;
    readonly workKey: string;
    readonly workTitle: string;
    readonly packId: string | null;
    readonly scopeLabel: string | null;
    readonly bookCode: string | null;
    readonly isFull: boolean;
    readonly searchBlob: string;
  }

  // First pass: check offline stem-shard counts for unmatched layers so 2+ local
  // `<stem>-<book>.leaf` shards collapse under one work without mis-splitting single files.
  const unmatchedStemParts = new Map<string, { base: string; bookCode: string }>();
  const unmatchedBaseCounts = new Map<string, number>();

  const matchPack = (stem: string) => {
    for (const pm of packMatchers) {
      if (stem === pm.normId) {
        return {
          pack: pm.pack,
          bookCode: null as string | null,
          isFull: true,
        };
      }
      const prefix = `${pm.normId}-`;
      if (stem.startsWith(prefix)) {
        const tail = stem.slice(prefix.length).toUpperCase();
        if (pm.pack.books?.[tail] || booksMap.has(tail)) {
          return {
            pack: pm.pack,
            bookCode: tail,
            isFull: false,
          };
        }
      }
    }
    return null;
  };

  for (const layer of layers) {
    if (layer.editable || layer.feedUrl) continue;
    const stem = layer.name.trim().replace(/\.leaf$/i, "").toLowerCase();
    if (matchPack(stem)) continue;
    const dashIdx = stem.lastIndexOf("-");
    if (dashIdx > 0 && dashIdx < stem.length - 1) {
      const base = stem.slice(0, dashIdx);
      const tail = stem.slice(dashIdx + 1).toUpperCase();
      if (booksMap.has(tail)) {
        unmatchedStemParts.set(layer.id, { base, bookCode: tail });
        unmatchedBaseCounts.set(base, (unmatchedBaseCounts.get(base) ?? 0) + 1);
      }
    }
  }

  const classified: ClassifiedLayer[] = layers.map((layer) => {
    if (layer.editable) {
      const workTitle = extractSpaceTitleFromSource(layer.source) ?? formatSpaceTitle(layer.name);
      return {
        layer,
        category: "custom",
        workKey: `layer:${layer.id}`,
        workTitle,
        packId: null,
        scopeLabel: null,
        bookCode: null,
        isFull: true,
        searchBlob: `${workTitle} ${layer.name} my spaces custom`.toLowerCase(),
      };
    }

    if (layer.feedUrl) {
      const workTitle = extractSpaceTitleFromSource(layer.source) ?? formatSpaceTitle(layer.name);
      let feedHost = "Live";
      try {
        feedHost = new URL(layer.feedUrl).hostname.replace(/^www\./, "");
      } catch {
        feedHost = "Live";
      }
      return {
        layer,
        category: "following",
        workKey: `live:${layer.id}`,
        workTitle,
        packId: null,
        scopeLabel: feedHost,
        bookCode: null,
        isFull: true,
        searchBlob: `${workTitle} ${feedHost} ${layer.feedUrl} following live`.toLowerCase(),
      };
    }

    const stem = layer.name.trim().replace(/\.leaf$/i, "").toLowerCase();
    const packHit = matchPack(stem);
    if (packHit) {
      const scopeLabel = packHit.isFull
        ? packHit.pack.kind === "sharded"
          ? "Full work"
          : null
        : packHit.bookCode
          ? (booksMap.get(packHit.bookCode)?.name ?? packHit.bookCode)
          : null;
      const catLabel =
        SPACE_CATEGORY_ORDER.find((c) => c.id === packHit.pack.category)?.label ?? packHit.pack.category;
      return {
        layer,
        category: packHit.pack.category,
        workKey: `pack:${packHit.pack.id}`,
        workTitle: packHit.pack.shortTitle,
        packId: packHit.pack.id,
        scopeLabel,
        bookCode: packHit.bookCode,
        isFull: packHit.isFull,
        searchBlob: `${packHit.pack.shortTitle} ${packHit.pack.title} ${packHit.pack.author} ${scopeLabel ?? ""} ${layer.name} ${catLabel}`.toLowerCase(),
      };
    }

    const shardPart = unmatchedStemParts.get(layer.id);
    if (shardPart && (unmatchedBaseCounts.get(shardPart.base) ?? 0) >= 2) {
      const workTitle = formatSpaceTitle(shardPart.base);
      const scopeLabel = booksMap.get(shardPart.bookCode)?.name ?? shardPart.bookCode;
      return {
        layer,
        category: "local",
        workKey: `stem:${shardPart.base}`,
        workTitle,
        packId: null,
        scopeLabel,
        bookCode: shardPart.bookCode,
        isFull: false,
        searchBlob: `${workTitle} ${scopeLabel} ${layer.name} local imported`.toLowerCase(),
      };
    }

    const workTitle = extractSpaceTitleFromSource(layer.source) ?? formatSpaceTitle(layer.name);
    return {
      layer,
      category: "local",
      workKey: `layer:${layer.id}`,
      workTitle,
      packId: null,
      scopeLabel: null,
      bookCode: null,
      isFull: true,
      searchBlob: `${workTitle} ${layer.name} local imported`.toLowerCase(),
    };
  });

  // Aggregate entries into works preserving MRU order of first occurrence
  const worksByKey = new Map<
    string,
    {
      key: string;
      title: string;
      category: SpaceCategoryId;
      packId: string | null;
      hasActive: boolean;
      editable: boolean;
      entries: LoadedSpaceEntry[];
    }
  >();
  const workOrder: string[] = [];

  for (const item of classified) {
    if (q && !item.searchBlob.includes(q)) continue;
    const entry: LoadedSpaceEntry = {
      id: item.layer.id,
      name: item.layer.name,
      scopeLabel: item.scopeLabel,
      bookCode: item.bookCode,
      isFull: item.isFull,
      enabled: item.layer.enabled,
      editable: Boolean(item.layer.editable),
      feedUrl: item.layer.feedUrl ?? null,
      feedSyncedAt: item.layer.feedSyncedAt ?? null,
      sourceBytes: item.layer.source.length,
    };
    const existing = worksByKey.get(item.workKey);
    if (existing) {
      existing.entries.push(entry);
      if (entry.enabled) existing.hasActive = true;
      if (entry.editable) existing.editable = true;
    } else {
      worksByKey.set(item.workKey, {
        key: item.workKey,
        title: item.workTitle,
        category: item.category,
        packId: item.packId,
        hasActive: entry.enabled,
        editable: entry.editable,
        entries: [entry],
      });
      workOrder.push(item.workKey);
    }
  }

  // Sort entries within multi-shard works: Full work first, then canonical book order
  for (const work of worksByKey.values()) {
    if (work.entries.length > 1) {
      work.entries.sort((a, b) => {
        if (a.isFull !== b.isFull) return a.isFull ? -1 : 1;
        const ai = a.bookCode ? (booksMap.get(a.bookCode)?.index ?? 999) : 999;
        const bi = b.bookCode ? (booksMap.get(b.bookCode)?.index ?? 999) : 999;
        if (ai !== bi) return ai - bi;
        return a.name.localeCompare(b.name);
      });
    }
  }

  const groups: LoadedSpaceGroup[] = [];
  for (const cat of SPACE_CATEGORY_ORDER) {
    const catWorks: LoadedSpaceWork[] = [];
    for (const key of workOrder) {
      const w = worksByKey.get(key);
      if (w && w.category === cat.id) catWorks.push(w);
    }
    if (catWorks.length === 0) continue;

    let visibleWorks = catWorks;
    let hiddenCount = 0;
    if (!q && !expandedGroups.has(cat.id) && catWorks.length > SPACE_GROUP_PREVIEW_LIMIT) {
      const sliced = catWorks.slice(0, SPACE_GROUP_PREVIEW_LIMIT);
      const slicedKeys = new Set(sliced.map((w) => w.key));
      const hiddenActive = catWorks.filter((w) => w.hasActive && !slicedKeys.has(w.key));
      if (hiddenActive.length > 0) {
        // Keep all active spaces visible while preserving the bounded preview cap when possible.
        const inactiveInSlice = sliced.filter((w) => !w.hasActive);
        const activeInSlice = sliced.filter((w) => w.hasActive);
        const allActive = [...activeInSlice, ...hiddenActive];
        const remainingSlots = Math.max(0, SPACE_GROUP_PREVIEW_LIMIT - allActive.length);
        visibleWorks = [...allActive, ...inactiveInSlice.slice(0, remainingSlots)];
      } else {
        visibleWorks = sliced;
      }
      hiddenCount = catWorks.length - visibleWorks.length;
    }

    groups.push({
      id: cat.id,
      label: cat.label,
      totalWorks: catWorks.length,
      hiddenCount,
      works: visibleWorks,
    });
  }

  return groups;
}

export interface IncomingLibraryRequest {
  readonly packId: string;
  readonly book: string | null;
  readonly mode: "solo" | "overlay";
}

/**
 * Parses shareable Open `.leaf` Library deep-links (`/?library=john-calvin&ref=ROM.8`,
 * `/?library=tsk&book=ROM&mode=overlay`, or `/?library=westminster_confession_of_faith`).
 * When `book` is omitted and `ref` is present, extracts the canonical book code via `parseRef`
 * so sharded commentaries fetch only the fast single-book shard instead of a 30+ MB full work.
 */
export function parseIncomingLibraryLink(
  params: URLSearchParams | null | undefined,
): IncomingLibraryRequest | null {
  if (!params) return null;
  const rawPack = (params.get("library") ?? "").trim().toLowerCase();
  if (!rawPack || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(rawPack)) return null;

  const rawBook = (params.get("book") ?? "").trim();
  let book: string | null = null;
  if (rawBook) {
    if (rawBook.toUpperCase() === FULL_PACK_BOOK_CODE) {
      book = FULL_PACK_BOOK_CODE;
    } else {
      book = parseRef(rawBook)?.book ?? rawBook.toUpperCase();
    }
  } else {
    const rawRef = (params.get("ref") ?? "").trim();
    if (rawRef) {
      book = parseRef(rawRef)?.book ?? null;
    }
  }

  const rawMode = (params.get("mode") ?? "").trim().toLowerCase();
  const overlayFlag = (params.get("overlay") ?? "").trim().toLowerCase();
  const mode: "solo" | "overlay" =
    rawMode === "overlay" || overlayFlag === "1" || overlayFlag === "true" ? "overlay" : "solo";

  return { packId: rawPack, book, mode };
}

/** Matches a catalog pack by exact id or underscore/hyphen-normalized slug. */
export function findLibraryPackById(
  catalog: LibraryCatalog,
  packId: string,
): LibraryPack | null {
  const norm = packId.trim().toLowerCase().replace(/_/g, "-");
  if (!norm) return null;
  return (
    catalog.packs.find((p) => p.id.toLowerCase() === packId.trim().toLowerCase()) ??
    catalog.packs.find((p) => p.id.toLowerCase().replace(/_/g, "-") === norm) ??
    null
  );
}

/** Builds a clean shareable Reader URL (`/?library=...`) for a pack + optional book shard. */
export function buildLibraryReaderHref(
  packId: string,
  bookCode?: string | null,
  ref?: string | null,
): string {
  const params = new URLSearchParams();
  params.set("library", packId);
  if (bookCode && bookCode !== FULL_PACK_BOOK_CODE) {
    params.set("book", bookCode);
  }
  if (ref) {
    params.set("ref", ref);
  }
  return `/?${params.toString()}`;
}
