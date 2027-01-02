/**
 * Connected OAuth 2.1 clients, scopes, first-party `.route.bible` cookie semantics,
 * and shared token/crypto primitives donated from route.bible to Interleaf.
 */

export interface ClientMetadata {
  id: string;
  name: string;
  icon: string | null;
  homepage: string;
}

export const SCOPES = [
  "read",
  "leaf:read",
  "leaf:propose",
  "leaf:write",
  "passages:write",
  "highlights:write",
  "notes:write",
  "srs:write",
  "schedules:write",
] as const;

export type OAuthScope = (typeof SCOPES)[number];
const SCOPE_SET = new Set<string>(SCOPES);

export const OAUTH_GRANT_TTL_SEC = 90 * 86_400; // 90 days
export const OAUTH_REFRESH_TTL_SEC = 365 * 86_400; // 365 days (rotated on use)
export const SESSION_TTL_SEC = 365 * 86_400;
export const OAUTH_CODE_TTL_MS = 5 * 60_000;

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, if-match, if-none-match, idempotency-key, x-leaf-allow-shrink, mcp-protocol-version, mcp-session-id, x-interleaf-filename, x-interleaf-format",
  "access-control-expose-headers": "etag, x-leaf-strategy, x-leaf-scopes, mcp-protocol-version, www-authenticate",
  "access-control-max-age": "86400",
};

const WEB_ORIGINS: Record<string, ClientMetadata> = {
  "https://route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://www.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://link.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://share.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://names.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://timeline.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://schedule.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://vault.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://proofs.route.bible": {
    id: "route.bible",
    name: "route.bible",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://route.bible",
  },
  "https://interleaf.bible": {
    id: "interleaf",
    name: "Interleaf",
    icon: "https://interleaf.bible/favicon.svg",
    homepage: "https://interleaf.bible",
  },
  "https://www.interleaf.bible": {
    id: "interleaf",
    name: "Interleaf",
    icon: "https://interleaf.bible/favicon.svg",
    homepage: "https://interleaf.bible",
  },
  "https://capture.interleaf.bible": {
    id: "interleaf-capture",
    name: "Interleaf Capture",
    icon: "https://interleaf.bible/favicon.svg",
    homepage: "https://capture.interleaf.bible",
  },
  "https://interleaf.dpshade.workers.dev": {
    id: "interleaf",
    name: "Interleaf",
    icon: "https://interleaf.bible/favicon.svg",
    homepage: "https://interleaf.bible",
  },
  "https://vault-highlights-route-bible.dpshade.workers.dev": {
    id: "vault-highlights-route-bible.dpshade.workers.dev",
    name: "route.bible (preview)",
    icon: "https://route.bible/favicon.svg",
    homepage: "https://vault-highlights-route-bible.dpshade.workers.dev",
  },
  "https://proofs.dpshade.workers.dev": {
    id: "proofs.dpshade.workers.dev",
    name: "Proofs",
    icon: null,
    homepage: "https://proofs.dpshade.workers.dev",
  },
  "https://proofs.selah.tools": {
    id: "proofs.selah.tools",
    name: "Proofs",
    icon: null,
    homepage: "https://proofs.selah.tools",
  },
};

const PROOFS_IDS = new Set([
  "proofs",
  "proofs-ios",
  "proofs.selah.tools",
  "proofs.dpshade.workers.dev",
  "https://proofs.selah.tools",
  "https://proofs.dpshade.workers.dev",
  "proofs://oauth/callback",
]);

const ROUTE_IDS = new Set([
  "route.bible",
  "route-bible-ios",
  "bible.route.app",
  "https://route.bible",
  "vault-highlights-route-bible.dpshade.workers.dev",
  "https://vault-highlights-route-bible.dpshade.workers.dev",
  "routebible://oauth/callback",
]);

const INTERLEAF_IDS = new Set([
  "interleaf",
  "interleaf-ios",
  "interleaf-cli",
  "interleaf-obsidian",
  "dev.dpshade.interleaf",
  "interleaf://oauth/callback",
  "obsidian://interleaf-auth",
  "interleaf.bible",
  "https://interleaf.bible",
  "www.interleaf.bible",
  "https://www.interleaf.bible",
  "interleaf.dpshade.workers.dev",
  "https://interleaf.dpshade.workers.dev",
  "interleaf-capture",
  "capture.interleaf.bible",
  "https://capture.interleaf.bible",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const ROUTE_PREVIEW_ORIGIN_RE =
  /^https:\/\/(?:[a-z0-9-]+-)?(?:route-bible|interleaf)(?:-preview)?\.dpshade\.workers\.dev$/;

function previewClient(origin: string): ClientMetadata | null {
  if (!ROUTE_PREVIEW_ORIGIN_RE.test(origin)) return null;
  const host = new URL(origin).hostname;
  const isInterleaf = host.includes("interleaf");
  return {
    id: host,
    name: isInterleaf ? "Interleaf (preview)" : "route.bible (preview)",
    icon: isInterleaf ? "https://interleaf.bible/favicon.svg" : "https://route.bible/favicon.svg",
    homepage: origin,
  };
}

export function validateOAuthClient(
  clientIdRaw: unknown,
  redirectUriRaw: unknown,
): ClientMetadata | null {
  if (typeof clientIdRaw !== "string" || typeof redirectUriRaw !== "string") return null;
  const clientId = clientIdRaw.trim();
  const redirectUri = redirectUriRaw.trim();
  if (!clientId || clientId.length > 200 || !redirectUri || redirectUri.length > 500) return null;

  if (redirectUri === "proofs://oauth/callback") {
    if (!PROOFS_IDS.has(clientId)) return null;
    return { id: clientId, name: "Proofs", icon: null, homepage: "https://proofs.selah.tools" };
  }

  if (redirectUri === "routebible://oauth/callback") {
    if (!ROUTE_IDS.has(clientId)) return null;
    return {
      id: clientId,
      name: "route.bible",
      icon: "https://route.bible/favicon.svg",
      homepage: "https://route.bible",
    };
  }

  if (redirectUri === "interleaf://oauth/callback") {
    if (!INTERLEAF_IDS.has(clientId)) return null;
    return {
      id: clientId,
      name: "Interleaf",
      icon: "https://interleaf.bible/favicon.svg",
      homepage: "https://interleaf.bible",
    };
  }

  if (redirectUri === "obsidian://interleaf-auth") {
    if (clientId !== "interleaf-obsidian") return null;
    return {
      id: clientId,
      name: "Interleaf (Obsidian)",
      icon: "https://interleaf.bible/favicon.svg",
      homepage: "https://interleaf.bible",
    };
  }

  if (redirectUri.startsWith("cursor://anysphere.cursor-retrieval/")) {
    if (!clientId.startsWith("mcp:cursor")) return null;
    return { id: clientId, name: "Cursor", icon: null, homepage: "https://cursor.com" };
  }

  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;

  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return { id: clientId, name: "Local development", icon: null, homepage: url.origin };
  }

  if (url.protocol !== "https:") return null;
  const meta = WEB_ORIGINS[url.origin] ?? previewClient(url.origin);
  if (!meta) {
    // Stateless OAuth 2.1 URL-as-client_id (IndieAuth / MCP Client ID Metadata pattern):
    // Any external HTTPS app may identify itself with an HTTPS URL matching redirect_uri's exact origin.
    if (!url.hostname.includes(".") || /^\d+(?:\.\d+){3}$/.test(url.hostname) || url.hostname.startsWith("[")) {
      return null;
    }
    let clientUrl: URL;
    try {
      clientUrl = new URL(clientId);
    } catch {
      return null;
    }
    if (
      clientUrl.protocol !== "https:" ||
      clientUrl.username ||
      clientUrl.password ||
      clientUrl.hash ||
      clientUrl.origin !== url.origin
    ) {
      return null;
    }
    return {
      id: clientId,
      name: clientUrl.hostname,
      icon: null,
      homepage: clientUrl.origin,
    };
  }

  if (url.origin.includes("route.bible") || url.origin.includes("route-bible")) {
    if (!ROUTE_IDS.has(clientId) && clientId !== url.origin && clientId !== url.hostname) return null;
    return { ...meta, id: clientId };
  }
  if (url.origin.includes("interleaf")) {
    if (!INTERLEAF_IDS.has(clientId) && clientId !== url.origin && clientId !== url.hostname) {
      return null;
    }
    return { ...meta, id: clientId };
  }
  if (url.origin.includes("proofs.")) {
    if (!PROOFS_IDS.has(clientId) && clientId !== url.origin && clientId !== url.hostname) {
      return null;
    }
    return { ...meta, id: clientId };
  }
  return clientId === url.origin || clientId === url.hostname || clientId === meta.id
    ? { ...meta, id: clientId }
    : null;
}

export function parseScopes(raw: unknown): OAuthScope[] | null {
  const parts = Array.isArray(raw)
    ? raw
    : String(raw === undefined || raw === null || raw === "" ? "read" : raw)
        .trim()
        .split(/\s+/)
        .filter(Boolean);
  if (!parts.length) return null;
  for (const s of parts) {
    if (typeof s !== "string" || !SCOPE_SET.has(s)) return null;
  }
  return [...new Set(parts as OAuthScope[])].sort();
}

const FIRST_PARTY_PAT_MANAGER_CLIENTS = new Set([
  "interleaf",
  "interleaf-ios",
  "interleaf-cli",
  "route.bible",
  "route-bible-ios",
]);

export function isFirstPartyPatManagerClient(clientId: string | null): boolean {
  return typeof clientId === "string" && FIRST_PARTY_PAT_MANAGER_CLIENTS.has(clientId);
}

export function hasReadScope(scopes: readonly string[]): boolean {
  return (
    scopes.includes("*") ||
    scopes.includes("read") ||
    scopes.includes("leaf:read") ||
    scopes.includes("leaf:propose") ||
    scopes.includes("leaf:write")
  );
}

export function hasLeafProposeScope(scopes: readonly string[]): boolean {
  return scopes.includes("*") || scopes.includes("leaf:propose") || scopes.includes("leaf:write");
}

export function hasLeafWriteScope(scopes: readonly string[]): boolean {
  return scopes.includes("*") || scopes.includes("leaf:write");
}

export function grantCoversRequestedScopes(
  grantScopes: readonly string[],
  requested: readonly OAuthScope[],
): boolean {
  if (grantScopes.includes("*")) return true;
  for (const s of requested) {
    if (s === "read" || s === "leaf:read") {
      if (!hasReadScope(grantScopes)) return false;
    } else if (s === "leaf:propose") {
      if (!hasLeafProposeScope(grantScopes)) return false;
    } else if (s === "leaf:write") {
      if (!hasLeafWriteScope(grantScopes)) return false;
    } else if (
      s === "highlights:write" ||
      s === "notes:write" ||
      s === "passages:write" ||
      s === "schedules:write"
    ) {
      if (!grantScopes.includes(s) && !hasLeafWriteScope(grantScopes)) return false;
    } else if (!grantScopes.includes(s)) {
      return false;
    }
  }
  return true;
}

export function scopeAllowsKind(scopes: readonly string[], kind: string): boolean {
  if (scopes.includes("*")) return true;
  if (kind === "passage.saved" || kind === "passage.removed") {
    return scopes.includes("passages:write") || scopes.includes("leaf:write");
  }
  if (
    kind === "highlight.set" ||
    kind === "highlight.removed" ||
    kind === "color.set" ||
    kind === "color.removed"
  ) {
    return scopes.includes("highlights:write") || scopes.includes("leaf:write");
  }
  if (kind === "note.block.set" || kind === "note.block.deleted") {
    return scopes.includes("notes:write") || scopes.includes("leaf:write");
  }
  if (kind === "srs.reviewed" || kind === "srs.card" || kind === "srs.diagnostic") {
    return scopes.includes("srs:write");
  }
  if (
    kind === "schedule.plan.set" ||
    kind === "schedule.plan.removed" ||
    kind === "schedule.prefs.set" ||
    kind === "schedule.day.set" ||
    kind === "schedule.progress.cleared"
  ) {
    return scopes.includes("schedules:write") || scopes.includes("leaf:write");
  }
  return false;
}

export const TOKEN_RE = /^sv2\.(u_[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
export const REFRESH_TOKEN_RE = /^svr2\.(u_[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
export const LIVE_SHARE_TOKEN_RE = /^lf1\.(u_[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{32,48})$/;
/** Case-insensitive RFC 4648 base32 capability token safe for RFC 5321 email local-parts (56 chars <= 64). */
export const EMAIL_INGEST_TOKEN_RE = /^in1\.([a-z2-7]{27})\.([a-z2-7]{24})$/;
const USER_ID_B64U_RE = /^u_([A-Za-z0-9_-]{22})$/;
const B64U_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64U_LOOKUP: Readonly<Record<string, number>> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < B64U_ALPHABET.length; i++) map[B64U_ALPHABET[i]!] = i;
  return map;
})();
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE32_LOOKUP: Readonly<Record<string, number>> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < BASE32_ALPHABET.length; i++) {
    const ch = BASE32_ALPHABET[i]!;
    map[ch] = i;
    map[ch.toUpperCase()] = i;
  }
  return map;
})();
export const SESSION_COOKIE = "selah_session";
/** Non-secret presence cookie set on `.route.bible` so static pages know synchronously whether to hydrate an account. */
export const SIGNED_IN_HINT_COOKIE = "rb_signed_in";

export const ROUTE_BIBLE_FIRST_PARTY_ORIGINS = new Set([
  "https://route.bible",
  "https://www.route.bible",
  "https://account.route.bible",
  "https://link.route.bible",
  "https://share.route.bible",
  "https://names.route.bible",
  "https://timeline.route.bible",
  "https://schedule.route.bible",
  "https://vault.route.bible",
  "https://proofs.route.bible",
]);

export function isRouteBibleAccountHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "account.route.bible" || h === "route.bible" || h.endsWith(".route.bible");
}

export function isLegacyVaultHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "vault.selah.tools" || h === "sync.selah.tools";
}

/** WebAuthn RP ID: `route.bible` on any `*.route.bible` host so passkeys belong to route.bible; exact host elsewhere. */
export function webauthnRpId(hostname: string): string {
  return isRouteBibleAccountHost(hostname) ? "route.bible" : hostname;
}

/**
 * WebAuthn clientData.origin check: exact request origin everywhere, plus any first-party
 * `route.bible` origin (e.g. `https://route.bible/account`) when verifying against `account.route.bible`.
 */
export function isAllowedWebAuthnOrigin(clientOrigin: string | undefined, reqUrl: URL): boolean {
  if (!clientOrigin) return false;
  if (clientOrigin === reqUrl.origin) return true;
  return (
    isRouteBibleAccountHost(reqUrl.hostname) &&
    ROUTE_BIBLE_FIRST_PARTY_ORIGINS.has(clientOrigin)
  );
}

function isCredentialedOriginAllowed(origin: string | null, reqUrl?: URL): origin is string {
  if (!origin) return false;
  if (ROUTE_BIBLE_FIRST_PARTY_ORIGINS.has(origin)) return true;
  if (reqUrl && origin === reqUrl.origin) return true;
  return false;
}

export function corsHeadersFor(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  let reqUrl: URL | undefined;
  try {
    reqUrl = new URL(request.url);
  } catch {
    reqUrl = undefined;
  }
  if (isCredentialedOriginAllowed(origin, reqUrl)) {
    return {
      ...CORS_HEADERS,
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    };
  }
  return CORS_HEADERS;
}

export function withRequestCors(response: Response, request: Request): Response {
  if (response.status === 101) return response;
  const origin = request.headers.get("origin");
  let reqUrl: URL | undefined;
  try {
    reqUrl = new URL(request.url);
  } catch {
    reqUrl = undefined;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (isCredentialedOriginAllowed(origin, reqUrl)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    const prevVary = headers.get("vary");
    if (!prevVary) headers.set("vary", "Origin");
    else if (!prevVary.toLowerCase().includes("origin")) headers.set("vary", `${prevVary}, Origin`);
  } else {
    headers.set("access-control-allow-origin", "*");
    headers.delete("access-control-allow-credentials");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export interface ParsedToken {
  raw: string;
  userId: string;
  secret: string;
}

export function parseToken(raw: string | null | undefined): ParsedToken | null {
  if (!raw) return null;
  const m = TOKEN_RE.exec(raw.trim());
  if (!m) return null;
  return { raw: m[0], userId: m[1], secret: m[2] };
}

export function parseRefreshToken(raw: string | null | undefined): ParsedToken | null {
  if (!raw) return null;
  const m = REFRESH_TOKEN_RE.exec(raw.trim());
  if (!m) return null;
  return { raw: m[0], userId: m[1], secret: m[2] };
}

export function parseLiveShareToken(raw: string | null | undefined): ParsedToken | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\.leaf$/i, "");
  const m = LIVE_SHARE_TOKEN_RE.exec(trimmed);
  if (!m) return null;
  return { raw: m[0], userId: m[1], secret: m[2] };
}

export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31]!;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

/** Bijective 22-char base64url (132 bits) -> 27-char lowercase base32 (135 bits, 3 trailing 0 bits). */
function b64u22ToBase32(b64u22: string): string | null {
  if (b64u22.length !== 22) return null;
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < 22; i++) {
    const v = B64U_LOOKUP[b64u22[i]!];
    if (v === undefined) return null;
    value = (value << 6) | v;
    bits += 6;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31]!;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

/** Inverse bijection: 27-char case-insensitive base32 -> exact 22-char base64url string. */
function base32ToB64u22(b32: string): string | null {
  if (b32.length !== 27) return null;
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < 27; i++) {
    const v = BASE32_LOOKUP[b32[i]!];
    if (v === undefined) return null;
    value = (value << 5) | v;
    bits += 5;
    while (bits >= 6) {
      bits -= 6;
      out += B64U_ALPHABET[(value >>> bits) & 63]!;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return out.length === 22 ? out : null;
}

export interface ParsedEmailIngestAddress {
  token: ParsedToken;
  tag: string | null;
  domain: string | null;
}

/**
 * Parse a case-insensitive RFC 5321 email ingest address or bare capability token:
 *   - `"Interleaf" <IN1.<27-b32>.<24-b32>+sermon@in.interleaf.bible>`
 *   - `in1.<27-b32>.<24-b32>@in.interleaf.bible`
 *   - `in1.<27-b32>.<24-b32>`
 */
export function parseEmailIngestAddress(
  raw: string | null | undefined,
): ParsedEmailIngestAddress | null {
  if (!raw) return null;
  let s = raw.trim();
  const angle = /<([^<>]+)>/.exec(s);
  if (angle) s = angle[1]!.trim();
  const atIdx = s.lastIndexOf("@");
  let local = atIdx >= 0 ? s.slice(0, atIdx) : s;
  const domain = atIdx >= 0 ? s.slice(atIdx + 1).trim().toLowerCase() || null : null;

  let tag: string | null = null;
  const plusIdx = local.indexOf("+");
  if (plusIdx >= 0) {
    const rawTag = local
      .slice(plusIdx + 1)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "");
    tag = rawTag ? `#${rawTag.slice(0, 32)}` : null;
    local = local.slice(0, plusIdx);
  }

  const normalized = local.trim().toLowerCase();
  const m = EMAIL_INGEST_TOKEN_RE.exec(normalized);
  if (!m) return null;

  const uidB64u = base32ToB64u22(m[1]!);
  if (!uidB64u) return null;
  const userId = `u_${uidB64u}`;
  if (!USER_ID_B64U_RE.test(userId)) return null;

  return {
    token: { raw: normalized, userId, secret: m[2]! },
    tag,
    domain,
  };
}

export function parseEmailIngestToken(raw: string | null | undefined): ParsedToken | null {
  return parseEmailIngestAddress(raw)?.token ?? null;
}

export function makeEmailIngestToken(
  userId: string,
  secretBytes = crypto.getRandomValues(new Uint8Array(15)),
): ParsedToken {
  const m = USER_ID_B64U_RE.exec(userId.trim());
  if (!m) {
    throw new Error(`Invalid userId for email ingest token: ${userId}`);
  }
  const uid32 = b64u22ToBase32(m[1]!);
  if (!uid32 || uid32.length !== 27) {
    throw new Error(`Failed to encode userId payload: ${userId}`);
  }
  if (secretBytes.length !== 15) {
    throw new Error(`Expected 15-byte email ingest secret, got ${secretBytes.length}`);
  }
  const sec32 = base32Encode(secretBytes);
  return { raw: `in1.${uid32}.${sec32}`, userId, secret: sec32 };
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function extractTokenFromRequest(
  request: Request,
  allowWsSubprotocol = false,
): ParsedToken | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    return m ? parseToken(m[1]) : null;
  }
  if (allowWsSubprotocol) {
    const proto = request.headers.get("sec-websocket-protocol");
    if (proto) {
      for (const item of proto.split(",").map((s) => s.trim())) {
        if (item.startsWith("token.")) {
          const parsed = parseToken(item.slice(6));
          if (parsed) return parsed;
        }
      }
    }
  }
  return parseToken(readCookie(request.headers.get("cookie"), SESSION_COOKIE));
}

export function hasBearerAuthorization(request: Request): boolean {
  return /^Bearer\s+\S+/i.test((request.headers.get("authorization") ?? "").trim());
}

export function cookieWriteOriginError(request: Request): string | null {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (hasBearerAuthorization(request)) return null;
  const cookie = request.headers.get("cookie");
  if (!cookie || !readCookie(cookie, SESSION_COOKIE)) return null;
  const origin = request.headers.get("origin");
  const reqUrl = new URL(request.url);
  if (!origin) return "csrf origin mismatch";
  if (origin === reqUrl.origin) return null;
  if (isRouteBibleAccountHost(reqUrl.hostname) && ROUTE_BIBLE_FIRST_PARTY_ORIGINS.has(origin)) {
    return null;
  }
  return "csrf origin mismatch";
}

export function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const digest = await sha256Bytes(input);
  let hex = "";
  for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, "0");
  return hex;
}

export async function sha256B64u(input: string | Uint8Array): Promise<string> {
  return b64uEncode(await sha256Bytes(input));
}

export function newUserId(): string {
  return `u_${b64uEncode(crypto.getRandomValues(new Uint8Array(16)))}`;
}

export function newSecret(): string {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export function makeToken(userId: string, secret = newSecret()): ParsedToken {
  return { raw: `sv2.${userId}.${secret}`, userId, secret };
}

export function makeRefreshToken(userId: string, secret = newSecret()): ParsedToken {
  return { raw: `svr2.${userId}.${secret}`, userId, secret };
}

export function makeLiveShareToken(
  userId: string,
  secret = b64uEncode(crypto.getRandomValues(new Uint8Array(24))),
): ParsedToken {
  return { raw: `lf1.${userId}.${secret}`, userId, secret };
}

export function sessionCookieHeader(
  token: string,
  requestUrl: string,
  maxAge = SESSION_TTL_SEC,
): string {
  const u = new URL(requestUrl);
  const isLocalHttp =
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "local");
  const secure = isLocalHttp ? "" : "; Secure";
  const domain = isRouteBibleAccountHost(u.hostname) ? "; Domain=.route.bible" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}${domain}`;
}

export function signedInHintCookieHeader(
  requestUrl: string,
  active: boolean,
  maxAge = SESSION_TTL_SEC,
): string | null {
  const u = new URL(requestUrl);
  if (!isRouteBibleAccountHost(u.hostname)) return null;
  const effectiveMaxAge = active && maxAge > 0 ? maxAge : 0;
  const hintVal = effectiveMaxAge > 0 ? "1" : "";
  return `${SIGNED_IN_HINT_COOKIE}=${hintVal}; Path=/; SameSite=Lax; Max-Age=${effectiveMaxAge}; Secure; Domain=.route.bible`;
}

export function sessionCookieHeaders(
  token: string,
  requestUrl: string,
  maxAge = SESSION_TTL_SEC,
): string[] {
  const primary = sessionCookieHeader(token, requestUrl, maxAge);
  const hint = signedInHintCookieHeader(requestUrl, Boolean(token) && maxAge > 0, maxAge);
  return hint ? [primary, hint] : [primary];
}

export function clearSessionCookieHeaders(requestUrl: string): string[] {
  return sessionCookieHeaders("", requestUrl, 0);
}

export function sanitizeDeviceLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
  return clean.length > 0 ? clean : null;
}

/**
 * Derive a compact, privacy-safe client/device label (e.g. `Safari · macOS`, `iPhone`, `CLI`)
 * from an HTTP `User-Agent` header so Connected Apps can tell sessions apart without storing raw UAs.
 */
export function parseDeviceLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.trim();
  if (!ua) return null;

  let client = "";
  if (/interleaf-cli/i.test(ua) || /^Go-http-client\//i.test(ua)) client = "CLI";
  else if (/^curl\//i.test(ua)) client = "curl";
  else if (/\bBun\//i.test(ua)) client = "Bun";
  else if (/\bNode\.?js\b|\bundici\b/i.test(ua)) client = "Node";
  else if (/\bEdg(?:A|iOS)?\//i.test(ua)) client = "Edge";
  else if (/\bFirefox\/|\bFxiOS\//i.test(ua)) client = "Firefox";
  else if (/\bCriOS\/|\bChrome\//i.test(ua)) client = "Chrome";
  else if (/\bSafari\//i.test(ua)) client = "Safari";

  let os = "";
  if (/\biPhone\b/i.test(ua)) os = "iPhone";
  else if (/\biPad\b/i.test(ua)) os = "iPad";
  else if (/\bInterleaf(?:-iOS)?\b|\bCFNetwork\/|\bDarwin\//i.test(ua)) os = "iOS";
  else if (/\bMacintosh\b|\bMac OS X\b/i.test(ua)) os = "macOS";
  else if (/\bAndroid\b/i.test(ua)) os = "Android";
  else if (/\bWindows\b/i.test(ua)) os = "Windows";
  else if (/\bLinux\b/i.test(ua)) os = "Linux";

  if (client && os) return `${client} · ${os}`;
  if (client) return client;
  if (os) return os;
  const firstToken = ua.split(/[\s/]+/)[0]?.replace(/[^A-Za-z0-9._-]/g, "") ?? "";
  return sanitizeDeviceLabel(firstToken.slice(0, 24));
}
