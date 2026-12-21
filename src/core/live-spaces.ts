/**
 * Universal open-protocol Live Spaces client for Interleaf.
 *
 * A Live Space is any HTTPS `.leaf` URL (an Interleaf `/live/lf1.<userId>.<secret>` link,
 * a GitHub Raw / Gist `.leaf` file, Cloudflare R2/Pages, or any CORS-enabled static host)
 * mounted as a read-only overlay Space with offline caching and `ETag` conditional refresh.
 */

import { formatActorDisplay } from "./actor-display";
import { firstChapterInSource, parseDocument } from "./parser";
import { parseRef } from "./bible";

export const MAX_LIVE_SPACE_BYTES = 2 * 1024 * 1024;
const LIVE_TOKEN_PATH_RE =
  /^\/live\/(lf1\.u_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{32,48})(?:\.leaf)?\/?$/i;
const GITHUB_BLOB_RE = /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/;

export interface NormalizedLiveFeedUrl {
  readonly ok: true;
  readonly feedUrl: string;
  readonly host: string;
}

export interface InvalidLiveFeedUrl {
  readonly ok: false;
  readonly error: string;
}

/**
 * Normalizes a user-pasted or deep-linked Live Space URL into a fetchable `.leaf` HTTPS URL.
 * - Upgrades `/live/lf1.<userId>.<secret>` to `/live/lf1.<userId>.<secret>.leaf`.
 * - Rewrites `github.com/<owner>/<repo>/blob/<branch>/<path>` to `raw.githubusercontent.com`.
 * - Rejects non-HTTPS schemes (except localhost/127.0.0.1 for local dev).
 */
export function normalizeLiveFeedUrl(raw: string): NormalizedLiveFeedUrl | InvalidLiveFeedUrl {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste an HTTPS link to a .leaf Live Space." };
  }
  const withScheme =
    /^https?:\/\//i.test(trimmed)
      ? trimmed
      : /^(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(trimmed)
        ? `http://${trimmed}`
        : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: "Enter a valid HTTPS URL to a .leaf file or Live Space." };
  }

  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    return { ok: false, error: "Live Space URLs must use https://." };
  }

  // Normalize Interleaf `/live/lf1...` URLs to their canonical `.leaf` feed endpoint
  const liveMatch = LIVE_TOKEN_PATH_RE.exec(url.pathname);
  if (liveMatch) {
    return {
      ok: true,
      feedUrl: `${url.origin}/live/${liveMatch[1]}.leaf`,
      host: url.hostname,
    };
  }

  // Ergonomic rewrite for GitHub file viewer links -> raw.githubusercontent.com (CORS-enabled)
  if (url.hostname === "github.com" || url.hostname === "www.github.com") {
    const gh = GITHUB_BLOB_RE.exec(url.pathname);
    if (gh) {
      return {
        ok: true,
        feedUrl: `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}/${gh[4]}`,
        host: "raw.githubusercontent.com",
      };
    }
  }

  url.hash = "";
  return {
    ok: true,
    feedUrl: url.toString(),
    host: url.hostname,
  };
}

/** Builds the clean shareable browser/reader URL for a hosted `lf1.<userId>.<secret>` Live Space. */
export function buildLiveShareUrl(token: string, origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const cleanToken = token.trim().replace(/\.leaf$/i, "");
  return `${cleanOrigin}/live/${cleanToken}`;
}

/** Detects `/live/lf1...` path or `/?follow=<url>` query param from window.location on boot. */
export function detectIncomingLiveSpaceUrl(loc: {
  readonly pathname: string;
  readonly search: string;
  readonly origin: string;
}): { readonly feedUrl: string; readonly host: string; readonly isHostedLive: boolean } | null {
  const pathMatch = LIVE_TOKEN_PATH_RE.exec(loc.pathname);
  if (pathMatch) {
    let host = "";
    try {
      host = new URL(loc.origin).hostname;
    } catch {
      host = "";
    }
    return {
      feedUrl: `${loc.origin.replace(/\/+$/, "")}/live/${pathMatch[1]}.leaf`,
      host,
      isHostedLive: true,
    };
  }
  const params = new URLSearchParams(loc.search);
  const followRaw = params.get("follow")?.trim() ?? "";
  if (!followRaw) return null;
  const norm = normalizeLiveFeedUrl(followRaw);
  if (!norm.ok) return null;
  return {
    feedUrl: norm.feedUrl,
    host: norm.host,
    isHostedLive: LIVE_TOKEN_PATH_RE.test(new URL(norm.feedUrl).pathname),
  };
}

export function deriveLiveLayerIdentity(title: string, feedUrl: string): {
  readonly id: string;
  readonly filename: string;
} {
  // Deterministic short FNV-1a 32-bit hash of the canonical feed URL so re-following updates in place
  let h = 2166136261 >>> 0;
  for (let i = 0; i < feedUrl.length; i++) {
    h ^= feedUrl.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const hash = h.toString(36).padStart(7, "0").slice(0, 7);
  const stem =
    title
      .trim()
      .toLowerCase()
      .replace(/\.leaf$/i, "")
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "live-space";
  return {
    id: `live:${hash}`,
    filename: `${stem}-${hash}.leaf`,
  };
}

export type LiveSpaceFetchResult =
  | {
      readonly ok: true;
      readonly status: "not_modified";
      readonly feedUrl: string;
      readonly host: string;
      readonly etag: string | null;
    }
  | {
      readonly ok: true;
      readonly status: "updated";
      readonly feedUrl: string;
      readonly host: string;
      readonly etag: string | null;
      readonly source: string;
      readonly title: string;
      readonly author: string;
      readonly artifactCount: number;
      readonly bookCount: number;
      readonly firstChapter: string | null;
    }
  | {
      readonly ok: false;
      readonly status: "error";
      readonly feedUrl: string;
      readonly host: string;
      readonly error: string;
    };

export async function fetchLiveSpaceFeed(
  rawUrl: string,
  prevEtag?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<LiveSpaceFetchResult> {
  const norm = normalizeLiveFeedUrl(rawUrl);
  if (!norm.ok) {
    return { ok: false, status: "error", feedUrl: rawUrl.trim(), host: "", error: norm.error };
  }
  const headers: Record<string, string> = {
    Accept: "text/plain, text/interleaf, */*;q=0.5",
  };
  if (prevEtag && prevEtag.trim()) {
    headers["If-None-Match"] = prevEtag.trim();
  }

  let res: Response;
  try {
    res = await fetchImpl(norm.feedUrl, { method: "GET", headers, cache: "no-cache" });
  } catch (err) {
    const msg =
      err instanceof Error && err.message
        ? `Could not reach ${norm.host} (check URL and CORS headers).`
        : "Network error fetching Live Space.";
    return { ok: false, status: "error", feedUrl: norm.feedUrl, host: norm.host, error: msg };
  }

  if (res.status === 304) {
    return {
      ok: true,
      status: "not_modified",
      feedUrl: norm.feedUrl,
      host: norm.host,
      etag: res.headers.get("etag") ?? prevEtag ?? null,
    };
  }
  if (!res.ok) {
    const error =
      res.status === 404
        ? "Live Space not found or revoked."
        : `Could not load Live Space (HTTP ${res.status}).`;
    return { ok: false, status: "error", feedUrl: norm.feedUrl, host: norm.host, error };
  }

  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_LIVE_SPACE_BYTES) {
    return {
      ok: false,
      status: "error",
      feedUrl: norm.feedUrl,
      host: norm.host,
      error: "Live Space exceeds the 2 MB size limit.",
    };
  }

  const text = await res.text();
  const byteLen = new TextEncoder().encode(text).byteLength;
  if (byteLen === 0) {
    return {
      ok: false,
      status: "error",
      feedUrl: norm.feedUrl,
      host: norm.host,
      error: "Live Space URL returned an empty response.",
    };
  }
  if (byteLen > MAX_LIVE_SPACE_BYTES) {
    return {
      ok: false,
      status: "error",
      feedUrl: norm.feedUrl,
      host: norm.host,
      error: "Live Space exceeds the 2 MB size limit.",
    };
  }

  const trimmedStart = text.trimStart().slice(0, 64).toLowerCase();
  if (trimmedStart.startsWith("<!doctype") || trimmedStart.startsWith("<html")) {
    return {
      ok: false,
      status: "error",
      feedUrl: norm.feedUrl,
      host: norm.host,
      error: "That URL returned HTML instead of a plain-text .leaf file.",
    };
  }

  const parsed = parseDocument(text);
  const fatalErrors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (fatalErrors.length > 0) {
    return {
      ok: false,
      status: "error",
      feedUrl: norm.feedUrl,
      host: norm.host,
      error: `Invalid .leaf file (${fatalErrors[0].code}: ${fatalErrors[0].message}).`,
    };
  }

  const headerTitle = parsed.header.title?.trim() || "";
  const respTitleRaw = res.headers.get("x-interleaf-title");
  let respTitle = "";
  if (respTitleRaw) {
    try {
      respTitle = decodeURIComponent(respTitleRaw).trim();
    } catch {
      respTitle = respTitleRaw.trim();
    }
  }
  const urlStem = (() => {
    try {
      const seg = new URL(norm.feedUrl).pathname.split("/").filter(Boolean).pop() ?? "";
      return seg.replace(/\.leaf$/i, "");
    } catch {
      return "";
    }
  })();
  const title = headerTitle || respTitle || (urlStem && !urlStem.startsWith("lf1.") ? urlStem : "Live Space");
  const author = parsed.header.by ? formatActorDisplay(parsed.header.by) : norm.host;

  const directArtifacts = parsed.artifacts.filter(
    (a) => !(a.kind === "xref" && a.id.startsWith("chain:")),
  );
  const books = new Set<string>();
  for (const a of directArtifacts) {
    const r = a.kind === "xref" ? a.from : a.ref;
    const p = parseRef(r);
    if (p) books.add(p.book);
  }
  for (const c of parsed.chains) {
    for (const r of c.refs) {
      const p = parseRef(r);
      if (p) books.add(p.book);
    }
  }

  const normalizedSource = text.endsWith("\n") ? text : `${text}\n`;
  return {
    ok: true,
    status: "updated",
    feedUrl: norm.feedUrl,
    host: norm.host,
    etag: res.headers.get("etag") ?? null,
    source: normalizedSource,
    title,
    author,
    artifactCount: directArtifacts.length + parsed.chains.length,
    bookCount: books.size,
    firstChapter: firstChapterInSource(normalizedSource, ""),
  };
}
