/**
 * Stateless one-shot YouVersion Platform OAuth 2.0 + PKCE (S256) import client.
 *
 * Implements YouVersion's two-hop callback flow (matching `@youversion/platform-core`):
 *   1. Redirect to `https://<apiHost>/auth/authorize` with PKCE `S256`,
 *      OAuth scopes (`openid profile read_notes write_notes`), and
 *      `requested_permissions=highlights` (kept strictly separate from `scope`).
 *   2. Hop 1 callback arrives with `?state=...` (and optional `granted_permissions`)
 *      without `code`: verify `state`, stash granted permissions, and perform a
 *      top-level redirect to `https://<apiHost>/auth/callback?<params>`.
 *   3. Hop 2 callback arrives with `?code=...&state=...`: clear PKCE state,
 *      call `POST /api/youversion/import` (which exchanges the code, pages notes +
 *      chapter highlights, resolves Bible abbreviations, and immediately discards
 *      the token), and feed the resulting JSON into Rust WASM (`interleaf-import`).
 */

import type {
  YouVersionImportResponse,
  YouVersionWireHighlight,
  YouVersionWireNote,
} from "../../worker/youversion";

export type { YouVersionImportResponse, YouVersionWireHighlight, YouVersionWireNote };

export interface YouVersionServerConfig {
  readonly enabled: boolean;
  readonly appKey: string | null;
  readonly apiHost: string;
}

export interface PendingYouVersionPkce {
  readonly codeVerifier: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly returnPath: string;
  readonly apiHost: string;
  readonly grantedPermissions: readonly string[];
  readonly createdAt: number;
}

export type YouVersionCallbackAction =
  | { readonly kind: "none" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "hop1_redirect"; readonly url: string }
  | {
      readonly kind: "ready";
      readonly code: string;
      readonly codeVerifier: string;
      readonly redirectUri: string;
      readonly grantedPermissions: readonly string[];
    };

export type YouVersionFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const YOUVERSION_PKCE_STORAGE_KEY = "interleaf.yv_oauth.pending";
const DEFAULT_API_HOST = "api.youversion.com";
const PKCE_TTL_MS = 15 * 60 * 1000;
const OAUTH_SCOPES = ["openid", "profile", "read_notes", "write_notes"] as const;
const REQUESTED_PERMISSIONS = ["highlights"] as const;

let cachedConfig: YouVersionServerConfig | null = null;

function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomB64u(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return b64uEncode(bytes);
}

async function sha256B64u(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return b64uEncode(new Uint8Array(digest));
}

function getBrowserPkceStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    // Prefer localStorage (matches @youversion/platform-core) so iOS Safari cross-site
    // hops never lose short-lived PKCE state; cleared immediately on callback or 15m TTL.
    const probe = "__il_yv_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  }
}

/**
 * Parses `granted_permissions`, `granted_permissions[]`, and `granted_permissions[0]`
 * callback parameters into a deduplicated, order-preserving list.
 */
export function parseGrantedPermissions(params: URLSearchParams): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  params.forEach((value, key) => {
    if (key !== "granted_permissions" && !/^granted_permissions\[(?:\d+)?\]$/.test(key)) {
      return;
    }
    for (const part of value.split(/[\s,]+/)) {
      const clean = part.trim().toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  });
  return out;
}

export function normalizeRedirectUri(raw: string): string {
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export function buildYouVersionAuthorizeUrl(params: {
  readonly appKey: string;
  readonly apiHost: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly scopes?: readonly string[];
  readonly permissions?: readonly string[];
}): string {
  const url = new URL(`https://${params.apiHost}/auth/authorize`);
  const scopes = Array.from(new Set(["openid", ...(params.scopes ?? OAUTH_SCOPES)])).sort();
  const permissions = Array.from(new Set(params.permissions ?? REQUESTED_PERMISSIONS)).sort();
  const qp = new URLSearchParams({
    response_type: "code",
    client_id: params.appKey,
    redirect_uri: normalizeRedirectUri(params.redirectUri),
    nonce: params.nonce,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
    scope: scopes.join(" "),
  });
  if (permissions.length > 0) {
    qp.set("requested_permissions", permissions.join(","));
  }
  url.search = qp.toString();
  return url.toString();
}

export function buildYouVersionServerCallbackUrl(apiHost: string, search: string): string {
  const incoming = new URLSearchParams(search);
  const url = new URL(`https://${apiHost}/auth/callback`);
  incoming.forEach((value, key) => {
    url.searchParams.append(key, value);
  });
  return url.toString();
}

export async function fetchYouVersionConfig(
  fetchImpl: YouVersionFetch = fetch,
  forceRefresh = false,
): Promise<YouVersionServerConfig> {
  if (cachedConfig && !forceRefresh) return cachedConfig;
  try {
    const res = await fetchImpl("/api/youversion/config", {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      cachedConfig = { enabled: false, appKey: null, apiHost: DEFAULT_API_HOST };
      return cachedConfig;
    }
    const data = (await res.json()) as {
      enabled?: unknown;
      appKey?: unknown;
      apiHost?: unknown;
    };
    const appKey = typeof data.appKey === "string" && data.appKey.trim() ? data.appKey.trim() : null;
    const apiHost =
      typeof data.apiHost === "string" && data.apiHost.trim() ? data.apiHost.trim() : DEFAULT_API_HOST;
    cachedConfig = {
      enabled: Boolean(data.enabled && appKey),
      appKey,
      apiHost,
    };
    return cachedConfig;
  } catch {
    return { enabled: false, appKey: null, apiHost: DEFAULT_API_HOST };
  }
}

export function clearCachedYouVersionConfig(): void {
  cachedConfig = null;
}

export function readPendingYouVersionPkce(
  storage: StorageLike | null = getBrowserPkceStorage(),
  nowMs = Date.now(),
): PendingYouVersionPkce | null {
  if (!storage) return null;
  const raw = storage.getItem(YOUVERSION_PKCE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingYouVersionPkce>;
    if (
      typeof parsed.codeVerifier !== "string" ||
      typeof parsed.state !== "string" ||
      typeof parsed.redirectUri !== "string" ||
      typeof parsed.apiHost !== "string" ||
      typeof parsed.createdAt !== "number"
    ) {
      storage.removeItem(YOUVERSION_PKCE_STORAGE_KEY);
      return null;
    }
    if (nowMs - parsed.createdAt > PKCE_TTL_MS) {
      storage.removeItem(YOUVERSION_PKCE_STORAGE_KEY);
      return null;
    }
    const grantedPermissions = Array.isArray(parsed.grantedPermissions)
      ? parsed.grantedPermissions.filter((p): p is string => typeof p === "string")
      : [];
    return {
      codeVerifier: parsed.codeVerifier,
      state: parsed.state,
      redirectUri: parsed.redirectUri,
      returnPath: typeof parsed.returnPath === "string" && parsed.returnPath.startsWith("/") ? parsed.returnPath : "/",
      apiHost: parsed.apiHost,
      grantedPermissions,
      createdAt: parsed.createdAt,
    };
  } catch {
    storage.removeItem(YOUVERSION_PKCE_STORAGE_KEY);
    return null;
  }
}

export async function startYouVersionOAuthImport(options?: {
  readonly redirectPath?: string;
  readonly returnPath?: string;
  readonly config?: YouVersionServerConfig;
  readonly storage?: StorageLike | null;
  readonly navigate?: (url: string) => void;
}): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cfg = options?.config ?? (await fetchYouVersionConfig());
  if (!cfg.enabled || !cfg.appKey) {
    return {
      ok: false,
      error:
        "YouVersion OAuth requires YOUVERSION_APP_KEY on the server. Paste or upload a YouVersion export in the box below instead.",
    };
  }
  const storage = options?.storage !== undefined ? options.storage : getBrowserPkceStorage();
  if (!storage) {
    return {
      ok: false,
      error: "Session storage is unavailable in this browser. Paste or upload a YouVersion export instead.",
    };
  }

  // Always use the origin root (`https://interleaf.bible`) by default as `redirect_uri`
  // so YouVersion's single primary registered callback URL works for both Landing and Reader.
  const redirectPath = options?.redirectPath ?? "/";
  const returnPath = options?.returnPath ?? "/";
  const redirectUri = normalizeRedirectUri(`${window.location.origin}${redirectPath}`);
  const codeVerifier = randomB64u(32);
  const codeChallenge = await sha256B64u(codeVerifier);
  const state = randomB64u(24);
  const nonce = randomB64u(24);

  const pending: PendingYouVersionPkce = {
    codeVerifier,
    state,
    redirectUri,
    returnPath,
    apiHost: cfg.apiHost,
    grantedPermissions: [],
    createdAt: Date.now(),
  };

  try {
    storage.setItem(YOUVERSION_PKCE_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    return {
      ok: false,
      error: "Could not save temporary OAuth state in session storage. Paste or upload a YouVersion export instead.",
    };
  }

  const authorizeUrl = buildYouVersionAuthorizeUrl({
    appKey: cfg.appKey,
    apiHost: cfg.apiHost,
    redirectUri,
    state,
    nonce,
    codeChallenge,
  });

  if (options?.navigate) {
    options.navigate(authorizeUrl);
  } else {
    window.location.assign(authorizeUrl);
  }
  return { ok: true };
}

/**
 * Inspects URL query parameters for a pending YouVersion two-hop OAuth callback.
 * Strictly ignores `rb_auth=1` and any callback whose `state` does not match
 * this browser's pending YouVersion PKCE attempt.
 */
export function inspectYouVersionOAuthCallback(
  search: string,
  storage: StorageLike | null = getBrowserPkceStorage(),
  nowMs = Date.now(),
): YouVersionCallbackAction {
  const params = new URLSearchParams(search);
  if (params.get("rb_auth") === "1") return { kind: "none" };
  const state = params.get("state");
  if (!state) return { kind: "none" };

  const pending = readPendingYouVersionPkce(storage, nowMs);
  if (!pending || pending.state !== state) return { kind: "none" };

  const err = params.get("error");
  if (err) {
    storage?.removeItem(YOUVERSION_PKCE_STORAGE_KEY);
    const desc = params.get("error_description")?.trim();
    return {
      kind: "error",
      message: desc ? `YouVersion sign-in cancelled: ${desc}` : "YouVersion sign-in was cancelled.",
    };
  }

  const incomingGrants = parseGrantedPermissions(params);
  const mergedGrants = Array.from(new Set([...pending.grantedPermissions, ...incomingGrants]));
  const code = params.get("code")?.trim();

  // Hop 1: YouVersion returns ?state=... (+ optional granted_permissions) without code.
  // Replay those exact query params to https://<apiHost>/auth/callback via top-level navigation.
  if (!code) {
    if (storage) {
      const updated: PendingYouVersionPkce = {
        ...pending,
        grantedPermissions: mergedGrants,
      };
      try {
        storage.setItem(YOUVERSION_PKCE_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Non-fatal: token scope still conveys granted permissions
      }
    }
    return {
      kind: "hop1_redirect",
      url: buildYouVersionServerCallbackUrl(pending.apiHost, search),
    };
  }

  // Hop 2: authorization code arrived — clear temporary PKCE state immediately
  storage?.removeItem(YOUVERSION_PKCE_STORAGE_KEY);
  return {
    kind: "ready",
    code,
    codeVerifier: pending.codeVerifier,
    redirectUri: pending.redirectUri,
    grantedPermissions: mergedGrants,
  };
}

/**
 * Synchronous pre-boot handoff called in `src/main.ts` before WASM or Reader boots:
 *   - On Hop 1 (`?state=...` without `code`/`error`), immediately navigates to
 *     `https://<apiHost>/auth/callback?...` without paying Reader boot cost.
 *   - On Hop 2 (`?code=...&state=...`) or error when the flow started from `/landing`,
 *     rewrites the URL from `/` to `/landing?...#portability` so Landing mounts directly
 *     and completes the import in `#portability`.
 *
 * Returns `true` when navigation has started and normal app boot should abort.
 */
export function handleEarlyYouVersionHandoff(options?: {
  readonly pathname?: string;
  readonly search?: string;
  readonly storage?: StorageLike | null;
  readonly navigate?: (url: string) => void;
  readonly replaceUrl?: (url: string) => void;
  readonly nowMs?: number;
}): boolean {
  const pathname = (options?.pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/"))
    .replace(/\/+$/, "") || "/";
  const search = options?.search ?? (typeof window !== "undefined" ? window.location.search : "");
  if (!search) return false;

  const params = new URLSearchParams(search);
  if (params.get("rb_auth") === "1") return false;
  const state = params.get("state");
  if (!state) return false;

  const storage = options?.storage !== undefined ? options.storage : getBrowserPkceStorage();
  const pending = readPendingYouVersionPkce(storage, options?.nowMs ?? Date.now());
  if (!pending || pending.state !== state) return false;

  const hasCode = Boolean(params.get("code")?.trim());
  const hasError = Boolean(params.get("error"));

  if (!hasCode && !hasError) {
    const hop1 = inspectYouVersionOAuthCallback(search, storage, options?.nowMs ?? Date.now());
    if (hop1.kind === "hop1_redirect") {
      if (options?.navigate) options.navigate(hop1.url);
      else if (typeof window !== "undefined") window.location.assign(hop1.url);
      return true;
    }
    return false;
  }

  if (pending.returnPath === "/landing" && pathname !== "/landing") {
    const targetUrl = `/landing${search}#portability`;
    if (options?.replaceUrl) {
      options.replaceUrl(targetUrl);
    } else if (typeof window !== "undefined") {
      try {
        window.history.replaceState(null, "", targetUrl);
      } catch {
        // Ignore restricted history APIs
      }
    }
  }
  return false;
}

export function stripYouVersionCallbackParams(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  const keysToDelete: string[] = [];
  params.forEach((_val, key) => {
    if (
      key === "code" ||
      key === "state" ||
      key === "error" ||
      key === "error_description" ||
      key === "granted_permissions" ||
      /^granted_permissions\[(?:\d+)?\]$/.test(key)
    ) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) params.delete(key);
  const nextSearch = params.toString();
  return `${pathname}${nextSearch ? `?${nextSearch}` : ""}${hash}`;
}

export async function completeYouVersionImport(
  input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly grantedPermissions: readonly string[];
  },
  fetchImpl: YouVersionFetch = fetch,
): Promise<
  | { readonly ok: true; readonly data: YouVersionImportResponse }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const res = await fetchImpl("/api/youversion/import", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
    const body = (await res.json().catch(() => null)) as
      | (YouVersionImportResponse & { error?: string })
      | { error?: string }
      | null;
    if (!res.ok || !body || !("notes" in body) || !Array.isArray(body.notes)) {
      return {
        ok: false,
        error:
          (body && typeof body.error === "string" && body.error) ||
          `YouVersion import failed (HTTP ${res.status}).`,
      };
    }
    return { ok: true, data: body };
  } catch {
    return {
      ok: false,
      error: "Could not reach Interleaf to finish importing from YouVersion. Check your connection and retry.",
    };
  }
}

/**
 * Formats the imported YouVersion Platform response into clean JSON for the
 * `#portability` converter textarea (parsed locally by Rust WASM `interleaf-import`).
 */
export function formatYouVersionImportJson(data: YouVersionImportResponse): string {
  const compact: Record<string, unknown> = {
    source: data.source,
    notes: data.notes,
  };
  if (data.highlights.length > 0) {
    compact.highlights = data.highlights;
  }
  return JSON.stringify(compact, null, 2);
}

export interface YouVersionImportSummary {
  readonly headline: string;
  readonly details: readonly string[];
  readonly warnings: readonly string[];
}

export function summarizeYouVersionImport(data: YouVersionImportResponse): YouVersionImportSummary {
  const who = data.user.name ? ` for ${data.user.name}` : "";
  const noteWord = data.stats.notes === 1 ? "note" : "notes";
  const hlWord = data.stats.highlights === 1 ? "highlight" : "highlights";
  const pageWord = data.stats.pages === 1 ? "page" : "pages";
  const chapWord = data.stats.chaptersChecked === 1 ? "chapter" : "chapters";

  const headline =
    data.stats.notes > 0 || data.stats.highlights > 0
      ? `Found ${data.stats.notes} ${noteWord} and ${data.stats.highlights} ${hlWord} in YouVersion${who}`
      : `Connected to YouVersion${who} — 0 notes returned`;

  const details: string[] = [
    `Notes API: ${data.stats.notes} ${noteWord} fetched across ${data.stats.pages} ${pageWord}${data.stats.notesWithoutPassage > 0 ? ` (${data.stats.notesWithoutPassage} without a verse reference)` : ""}.`,
    data.stats.highlightsGranted
      ? data.stats.chaptersChecked > 0
        ? `Highlights API: ${data.stats.highlights} ${hlWord} found across ${data.stats.chaptersChecked} noted ${chapWord}.`
        : "Highlights API: permission granted, 0 noted chapters to inspect."
      : "Highlights API: highlights permission was not granted on the YouVersion consent screen.",
  ];
  if (data.stats.translations && data.stats.translations.length > 0) {
    details.push(`Translations resolved: ${data.stats.translations.join(", ")}.`);
  }
  details.push("Access token discarded immediately after fetch.");

  return {
    headline,
    details,
    warnings: [...data.warnings],
  };
}
