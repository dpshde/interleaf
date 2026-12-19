/**
 * Client for Interleaf's Open `.leaf` Library hosted compressed (Brotli-11 / Gzip-9)
 * on Cloudflare R2 and served at `/library/catalog.json` & `/library/<path>.leaf`.
 *
 * Browsers transparently decode `Content-Encoding: br` in native C++, so every
 * fetched pack arrives directly as clean, validated UTF-8 `.leaf` plain text.
 */

import { getBooksCatalog } from "./wasm-bridge";

export type LibraryCategory =
  | "study-notes"
  | "commentaries"
  | "church-fathers"
  | "creeds"
  | "xrefs";

export interface LibraryBookShard {
  readonly path: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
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
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly gzBytes: number;
  readonly path?: string;
  readonly sha256?: string;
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
    readonly rawBytes: number;
    readonly brBytes: number;
    readonly gzBytes: number;
  };
  readonly packs: readonly LibraryPack[];
}

export const LIBRARY_CATEGORIES: readonly { readonly id: "all" | LibraryCategory; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "study-notes", label: "Study Notes" },
  { id: "commentaries", label: "Commentaries" },
  { id: "church-fathers", label: "Church Fathers" },
  { id: "creeds", label: "Creeds" },
  { id: "xrefs", label: "Cross-Refs" },
];

export const DEFAULT_LIBRARY_ORIGIN = "https://interleaf.bible";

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
  const origin = cachedCatalogOrigin || libraryBaseOrigin();
  const suffix = download ? "?download=1" : "";
  return `${origin}/library/${relPath.replace(/^\/+/, "")}${suffix}`;
}

export function formatLibraryBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatLibraryCounts(notes: number, xrefs: number, chains: number): string {
  const parts: string[] = [];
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
    rawBytes: shard.rawBytes,
    brBytes: shard.brBytes,
    isFull: false,
  };
}

export function getCachedLibraryCatalog(): LibraryCatalog | null {
  return cachedCatalog;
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

    let lastErr: unknown = new Error("Open .leaf library unavailable.");
    for (const origin of origins) {
      try {
        const res = await fetch(`${origin}/library/catalog.json`, {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) {
          lastErr = new Error(`Library catalog returned HTTP ${res.status}`);
          continue;
        }
        const data = (await res.json()) as LibraryCatalog;
        if (!data || !Array.isArray(data.packs)) {
          lastErr = new Error("Malformed library catalog payload.");
          continue;
        }
        cachedCatalog = data;
        cachedCatalogOrigin = origin;
        return data;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  })();

  inflightCatalog = task;
  try {
    return await task;
  } finally {
    inflightCatalog = null;
  }
}

export async function fetchLibraryLeafSource(relPath: string): Promise<string> {
  const url = resolveLibraryUrl(relPath, false);
  const res = await fetch(url, { headers: { Accept: "text/plain" } });
  if (!res.ok) {
    throw new Error(`Could not download ${relPath} (HTTP ${res.status}).`);
  }
  return await res.text();
}
