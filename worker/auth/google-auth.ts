/**
 * Sign in with Google (OIDC Authorization Code + PKCE S256 + RS256 JWKS verification)
 * donated from route.bible to Interleaf.
 */
import {
  CORS_HEADERS,
  ROUTE_BIBLE_FIRST_PARTY_ORIGINS,
  b64uEncode,
  cookieWriteOriginError,
  isRouteBibleAccountHost,
  newSecret,
  newUserId,
  readCookie,
  sha256B64u,
  sha256Hex,
} from "./clients";
import {
  GOOGLE_OIDC_PROVIDER,
  resolveOrCreateOidcUser,
  verifyOidcIdToken,
  type VerifiedOidcClaims,
} from "./oidc";
import type { AuthEnv, D1DatabaseLike } from "./types";

export const GOOGLE_AUTH_PER_IP_MAX = 30;
export const GOOGLE_OAUTH_TTL_MS = 10 * 60_000;
const GOOGLE_STATE_COOKIE = "selah_gstate";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const LINKED_ELSEWHERE = "already linked to another account";

export interface GoogleAuthDeps {
  bumpRateLimit: (
    db: D1DatabaseLike,
    bucket: string,
    max: number,
    windowMs: number,
    nowMs: number,
  ) => Promise<{ ok: boolean; count: number }>;
  clientIp: (request: Request) => string;
  verifyBearerOrCookie: (
    env: AuthEnv,
    request: Request,
  ) => Promise<{
    parsed: { raw: string; userId: string; secret: string };
    scopes: string[];
    library: { id: string; name: string };
  } | null>;
  issueSession: (
    env: AuthEnv,
    request: Request,
    user: { id: string; email: string | null; name: string },
  ) => Promise<{
    token: string;
    user: { id: string; email: string | null; name: string };
    cookies: string[];
  }>;
  authIpWindowMs: number;
}

export function googleOAuthConfigured(env: Partial<AuthEnv>): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function googleIdTokenConfigured(env: Partial<AuthEnv>): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim());
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extra,
    },
  });
}

function isLocalHttpUrl(u: URL): boolean {
  return (
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "local")
  );
}

function stateCookieHeader(value: string, reqUrl: URL, maxAge: number): string {
  const secure = isLocalHttpUrl(reqUrl) ? "" : "; Secure";
  return `${GOOGLE_STATE_COOKIE}=${value}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function sanitizeGoogleReturnTo(
  raw: string | null | undefined,
  reqUrl: URL,
): string {
  const fallback = isRouteBibleAccountHost(reqUrl.hostname)
    ? "https://route.bible/account"
    : `${reqUrl.origin}/`;
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return `${reqUrl.origin}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return fallback;
    if (parsed.origin === reqUrl.origin) return parsed.href;
    if (parsed.protocol === "https:" && ROUTE_BIBLE_FIRST_PARTY_ORIGINS.has(parsed.origin)) {
      return parsed.href;
    }
    if (isLocalHttpUrl(reqUrl) && isLocalHttpUrl(parsed)) {
      return parsed.href;
    }
  } catch {
    // Fall back safely.
  }
  return fallback;
}

function appendQuery(targetUrl: string, params: Record<string, string>): string {
  try {
    const u = new URL(targetUrl);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.href;
  } catch {
    return targetUrl;
  }
}

function redirectWithCookies(location: string, cookies: string[] = []): Response {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
  });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}

async function verifyGoogleIdToken(
  idToken: string,
  env: AuthEnv,
  nowMs: number,
  expectedNonce?: string,
) {
  return verifyOidcIdToken({
    provider: GOOGLE_OIDC_PROVIDER,
    idToken,
    clientId: env.GOOGLE_CLIENT_ID,
    nowMs,
    expectedNonce,
    fetchJwks: env.fetchJwks,
  });
}

async function resolveOrCreateGoogleUser(
  env: AuthEnv,
  claims: VerifiedOidcClaims,
  nowMs: number,
  options: { linkUserId?: string | null; fallbackName?: string | null },
) {
  return resolveOrCreateOidcUser({
    db: env.DB,
    provider: GOOGLE_OIDC_PROVIDER,
    claims,
    nowMs,
    linkUserId: options.linkUserId,
    fallbackName: options.fallbackName,
    newUserId,
    linkedElsewhereError: LINKED_ELSEWHERE,
  });
}

export async function handleGoogleIdTokenAuth(
  request: Request,
  env: AuthEnv,
  nowMs: number,
  deps: GoogleAuthDeps,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const session = await deps.verifyBearerOrCookie(env, request);
  if (session) {
    const csrf = cookieWriteOriginError(request);
    if (csrf) return json({ error: csrf }, 403);
  }
  const ipLimit = await deps.bumpRateLimit(
    env.DB,
    `google_auth_ip:${deps.clientIp(request)}`,
    GOOGLE_AUTH_PER_IP_MAX,
    deps.authIpWindowMs,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many Google sign-in attempts" }, 429);

  const idToken =
    typeof body.id_token === "string"
      ? body.id_token
      : typeof body.idToken === "string"
        ? body.idToken
        : "";
  const verified = await verifyGoogleIdToken(idToken, env, nowMs);
  if ("error" in verified) return json({ error: verified.error }, verified.status);

  const nameOverride =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : null;
  const resolved = await resolveOrCreateGoogleUser(env, verified.claims, nowMs, {
    linkUserId: session?.parsed.userId ?? null,
    fallbackName: nameOverride,
  });
  if ("error" in resolved) return json({ error: resolved.error }, resolved.status);

  const issued = await deps.issueSession(env, request, resolved.user);
  const headers = new Headers({
    ...CORS_HEADERS,
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  for (const cookie of issued.cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify({ token: issued.token, user: issued.user }), {
    status: 200,
    headers,
  });
}

export async function handleGoogleOAuthStart(
  request: Request,
  env: AuthEnv,
  nowMs: number,
  deps: GoogleAuthDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const returnTo = sanitizeGoogleReturnTo(
    url.searchParams.get("return_to") ?? url.searchParams.get("next"),
    url,
  );
  const mode = url.searchParams.get("mode") === "link" ? "link" : "signin";

  if (!googleOAuthConfigured(env)) {
    return json({ error: "Google sign-in is not configured" }, 503);
  }
  const ipLimit = await deps.bumpRateLimit(
    env.DB,
    `google_auth_ip:${deps.clientIp(request)}`,
    GOOGLE_AUTH_PER_IP_MAX,
    deps.authIpWindowMs,
    nowMs,
  );
  if (!ipLimit.ok) {
    return redirectWithCookies(
      appendQuery(returnTo, {
        auth_error: "Too many Google sign-in attempts. Try again later.",
      }),
    );
  }

  let linkUserId: string | null = null;
  if (mode === "link") {
    const session = await deps.verifyBearerOrCookie(env, request);
    if (!session || !session.scopes.includes("*")) {
      return redirectWithCookies(
        appendQuery(returnTo, { auth_error: "Sign in before linking Google." }),
      );
    }
    linkUserId = session.parsed.userId;
  }

  const state = `g_${b64uEncode(crypto.getRandomValues(new Uint8Array(24)))}`;
  const nonce = b64uEncode(crypto.getRandomValues(new Uint8Array(24)));
  const codeVerifier = newSecret() + newSecret().slice(0, 16);
  const [codeChallenge, stateHash] = await Promise.all([
    sha256B64u(codeVerifier),
    sha256Hex(state),
  ]);

  const payloadJson = JSON.stringify({ codeVerifier, nonce, returnTo, mode });
  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at)
     VALUES (?, 'google_oauth', ?, ?, ?, 0, ?, ?)`,
  )
    .bind(state, mode, payloadJson, linkUserId, nowMs + GOOGLE_OAUTH_TTL_MS, nowMs)
    .run();

  const authUrl = new URL(GOOGLE_AUTHORIZE_URL);
  authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!.trim());
  authUrl.searchParams.set("redirect_uri", `${url.origin}/auth/google/callback`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("prompt", "select_account");

  return redirectWithCookies(authUrl.href, [stateCookieHeader(stateHash, url, 600)]);
}

export async function handleGoogleOAuthCallback(
  request: Request,
  env: AuthEnv,
  nowMs: number,
  deps: GoogleAuthDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const clearStateCookie = stateCookieHeader("", url, 0);
  const fallbackReturn = sanitizeGoogleReturnTo(null, url);

  if (!googleOAuthConfigured(env)) {
    return json({ error: "Google sign-in is not configured" }, 503);
  }

  const state = (url.searchParams.get("state") ?? "").trim();
  const code = (url.searchParams.get("code") ?? "").trim();
  const oauthError = (url.searchParams.get("error") ?? "").trim();
  const cookieStateHash = readCookie(request.headers.get("cookie"), GOOGLE_STATE_COOKIE);

  if (!state || !cookieStateHash || (await sha256Hex(state)) !== cookieStateHash) {
    return redirectWithCookies(
      appendQuery(fallbackReturn, { auth_error: "Google sign-in expired. Please try again." }),
      [clearStateCookie],
    );
  }

  const challenge = await env.DB.prepare(
    "DELETE FROM auth_challenges WHERE id = ? AND kind = 'google_oauth' RETURNING secret_hash, user_id, expires_at",
  )
    .bind(state)
    .first<{ secret_hash: string; user_id: string | null; expires_at: number }>();

  if (!challenge || challenge.expires_at <= nowMs) {
    return redirectWithCookies(
      appendQuery(fallbackReturn, { auth_error: "Google sign-in expired. Please try again." }),
      [clearStateCookie],
    );
  }

  let stored: {
    codeVerifier: string;
    nonce: string;
    returnTo: string;
    mode: "signin" | "link";
  };
  try {
    stored = JSON.parse(challenge.secret_hash) as typeof stored;
  } catch {
    return redirectWithCookies(
      appendQuery(fallbackReturn, { auth_error: "Google sign-in failed. Please try again." }),
      [clearStateCookie],
    );
  }

  const returnTo = sanitizeGoogleReturnTo(stored.returnTo, url);

  if (oauthError === "access_denied") {
    return redirectWithCookies(returnTo, [clearStateCookie]);
  }
  if (oauthError || !code) {
    return redirectWithCookies(
      appendQuery(returnTo, { auth_error: "Couldn't sign in with Google." }),
      [clearStateCookie],
    );
  }

  let linkUserId: string | null = null;
  if (stored.mode === "link") {
    const session = await deps.verifyBearerOrCookie(env, request);
    if (!session || !challenge.user_id || session.parsed.userId !== challenge.user_id) {
      return redirectWithCookies(
        appendQuery(returnTo, {
          auth_error: "Session changed while linking Google. Try again.",
        }),
        [clearStateCookie],
      );
    }
    linkUserId = challenge.user_id;
  }

  const tokenFetcher = env.fetchGoogleToken ?? env.fetchJwks ?? fetch;
  let idToken = "";
  try {
    const tokenRes = await tokenFetcher(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!.trim(),
        client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
        redirect_uri: `${url.origin}/auth/google/callback`,
        grant_type: "authorization_code",
        code_verifier: stored.codeVerifier,
      }).toString(),
    });
    const tokenJson = (await tokenRes.json().catch(() => null)) as { id_token?: string } | null;
    if (!tokenRes.ok || !tokenJson?.id_token) {
      return redirectWithCookies(
        appendQuery(returnTo, { auth_error: "Couldn't complete Google sign-in." }),
        [clearStateCookie],
      );
    }
    idToken = tokenJson.id_token;
  } catch {
    return redirectWithCookies(
      appendQuery(returnTo, { auth_error: "Couldn't reach Google. Please try again." }),
      [clearStateCookie],
    );
  }

  const verified = await verifyGoogleIdToken(idToken, env, nowMs, stored.nonce);
  if ("error" in verified) {
    return redirectWithCookies(appendQuery(returnTo, { auth_error: verified.error }), [
      clearStateCookie,
    ]);
  }

  const resolved = await resolveOrCreateGoogleUser(env, verified.claims, nowMs, { linkUserId });
  if ("error" in resolved) {
    const msg =
      resolved.status === 409
        ? "That Google account is already linked to another account."
        : resolved.error;
    return redirectWithCookies(appendQuery(returnTo, { auth_error: msg }), [clearStateCookie]);
  }

  if (linkUserId) {
    return redirectWithCookies(appendQuery(returnTo, { linked: "google" }), [clearStateCookie]);
  }

  const issued = await deps.issueSession(env, request, resolved.user);
  return redirectWithCookies(returnTo, [clearStateCookie, ...issued.cookies]);
}
