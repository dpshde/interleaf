const SERVICE_VAULT_ORIGIN = "https://account.route.bible";
const TOKEN_COOKIE = "ic_token";
const PKCE_COOKIE = "ic_pkce";

export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface CaptureEnv {
  ASSETS?: Fetcher;
  AI?: Ai;
  VAULT?: Fetcher;
  AI_LIMITER?: RateLimiterBinding;
  OCR_LIMITER?: RateLimiterBinding;
  AUTH_LIMITER?: RateLimiterBinding;
  /** Optional custom inbound Email Routing domain (e.g. `in.interleaf.bible`), set via `INTERLEAF_CAPTURE_EMAIL_DOMAIN`. */
  EMAIL_INGEST_DOMAIN?: string;
}

export type AuthResult =
  | { readonly ok: true; readonly signedIn: boolean; readonly actor: string; readonly rateKey: string }
  | { readonly ok: false; readonly status: number; readonly error: string };

function parseCookies(header: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomBase64Url(numBytes = 32): string {
  const buf = new Uint8Array(numBytes);
  crypto.getRandomValues(buf);
  return base64Url(buf);
}

async function pkceS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function buildVaultAuthHeaders(request: Request, extra: Record<string, string> = {}): Headers {
  const headers = new Headers(extra);
  const cookies = parseCookies(request.headers.get("cookie"));
  const icToken = cookies.get(TOKEN_COOKIE);
  const rawAuth = request.headers.get("authorization");

  if (rawAuth) {
    headers.set("authorization", rawAuth);
  } else if (icToken) {
    headers.set("authorization", `Bearer ${icToken}`);
  } else {
    const rawCookie = request.headers.get("cookie");
    if (rawCookie) headers.set("cookie", rawCookie);
  }
  return headers;
}

function hasAnyAuthCredential(request: Request): boolean {
  if (request.headers.get("authorization")) return true;
  const cookies = parseCookies(request.headers.get("cookie"));
  return cookies.has(TOKEN_COOKIE) || Boolean(request.headers.get("cookie"));
}

async function shortHash(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest).subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function clientIpKey(request: Request): string {
  const ip =
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  return `ip:${ip}`;
}

/**
 * CSRF protection for cookie-authenticated POST endpoints.
 * Rejects cross-origin `Origin` headers and `Sec-Fetch-Site: cross-site` requests.
 * Explicit `Authorization: Bearer ...` API callers are exempt from browser cookie CSRF checks.
 */
export function checkSameOriginPost(request: Request): string | null {
  if (request.headers.get("authorization")) return null;
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) {
    return "Cross-origin requests are not allowed.";
  }
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    return "Cross-site requests are not allowed.";
  }
  return null;
}

export async function enforceRateLimit(
  limiter: RateLimiterBinding | undefined,
  key: string,
): Promise<boolean> {
  if (!limiter) return true;
  try {
    const res = await limiter.limit({ key });
    return Boolean(res?.success);
  } catch {
    // Fail open only on transient limiter binding errors so legitimate study isn't broken
    return true;
  }
}

/**
 * Start stateless OAuth 2.1 + PKCE sign-in against Interleaf (`https://account.route.bible`).
 * Uses URL-as-client_id (`https://capture.interleaf.bible`) supported natively by Interleaf.
 */
export async function handleOAuthLogin(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const origin = url.origin;
  const redirectUri = `${origin}/auth/callback`;
  const state = randomBase64Url(16);
  const verifier = randomBase64Url(32);
  const challenge = await pkceS256(verifier);

  const authUrl = new URL(`${SERVICE_VAULT_ORIGIN}/oauth/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", origin);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "leaf:read leaf:write");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  const secure = url.protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl.toString(),
      "set-cookie": `${PKCE_COOKIE}=${state}.${verifier}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`,
      "cache-control": "no-store",
    },
  });
}

/**
 * Exchange OAuth authorization code + PKCE verifier for a scoped `sv2.*` Bearer token
 * via `env.VAULT` and store it in an `HttpOnly; Secure; SameSite=Lax` cookie.
 */
export async function handleOAuthCallback(request: Request, env: CaptureEnv): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code")?.trim() ?? "";
  const stateParam = url.searchParams.get("state")?.trim() ?? "";
  const errParam = url.searchParams.get("error")?.trim();
  const secure = url.protocol === "https:" ? "; Secure" : "";

  if (errParam || !code || !stateParam) {
    return new Response(null, {
      status: 302,
      headers: {
        location: `/?auth_error=${encodeURIComponent(errParam || "missing_code")}`,
        "set-cookie": `${PKCE_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
        "cache-control": "no-store",
      },
    });
  }

  const cookies = parseCookies(request.headers.get("cookie"));
  const pkceRaw = cookies.get(PKCE_COOKIE) ?? "";
  const dot = pkceRaw.indexOf(".");
  const savedState = dot > 0 ? pkceRaw.slice(0, dot) : "";
  const verifier = dot > 0 ? pkceRaw.slice(dot + 1) : "";

  if (!savedState || !verifier || savedState !== stateParam) {
    return new Response(null, {
      status: 302,
      headers: {
        location: "/?auth_error=state_mismatch",
        "set-cookie": `${PKCE_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
        "cache-control": "no-store",
      },
    });
  }

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: url.origin,
    redirect_uri: `${url.origin}/auth/callback`,
    code_verifier: verifier,
  });

  const tokenReq = new Request(`${SERVICE_VAULT_ORIGIN}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form.toString(),
  });

  const tokenRes = env.VAULT ? await env.VAULT.fetch(tokenReq) : await fetch(tokenReq);
  const tokenJson = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  } | null;

  if (!tokenRes.ok || !tokenJson?.access_token) {
    return new Response(null, {
      status: 302,
      headers: {
        location: `/?auth_error=${encodeURIComponent(tokenJson?.error || "token_exchange_failed")}`,
        "set-cookie": `${PKCE_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
        "cache-control": "no-store",
      },
    });
  }

  const maxAge =
    typeof tokenJson.expires_in === "number" && tokenJson.expires_in > 60
      ? Math.min(tokenJson.expires_in, 60 * 60 * 24 * 30)
      : 60 * 60 * 24 * 14;

  const headers = new Headers({
    location: "/",
    "cache-control": "no-store",
  });
  headers.append(
    "set-cookie",
    `${TOKEN_COOKIE}=${tokenJson.access_token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  );
  headers.append(
    "set-cookie",
    `${PKCE_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
  );
  return new Response(null, { status: 302, headers });
}

export function handleOAuthLogout(request: Request): Response {
  const url = new URL(request.url);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 302,
    headers: {
      location: "/",
      "set-cookie": `${TOKEN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      "cache-control": "no-store",
    },
  });
}

/**
 * Resolve the caller's Interleaf actor via the `env.VAULT` service binding
 * (`ic_token` HttpOnly cookie, `Authorization: Bearer sv2.*`, or first-party cookie).
 */
export async function resolveVaultAuth(
  request: Request,
  env: CaptureEnv,
  options: { requireAuth: boolean },
): Promise<AuthResult> {
  const ipKey = clientIpKey(request);
  if (!env.VAULT) {
    return { ok: true, signedIn: false, actor: "human:reader", rateKey: ipKey };
  }

  if (!hasAnyAuthCredential(request)) {
    if (options.requireAuth) {
      return {
        ok: false,
        status: 401,
        error: "Sign in with Interleaf to run AI transcription and routing.",
      };
    }
    return { ok: true, signedIn: false, actor: "human:reader", rateKey: ipKey };
  }

  const headers = buildVaultAuthHeaders(request, { accept: "application/json" });
  const rawCred =
    headers.get("authorization") || headers.get("cookie") || ipKey;
  const credKey = `u:${await shortHash(rawCred)}`;

  try {
    const res = await env.VAULT.fetch(
      new Request(`${SERVICE_VAULT_ORIGIN}/v1/leaf`, { method: "GET", headers }),
    );
    if (res.status === 401 || res.status === 403) {
      if (options.requireAuth) {
        return {
          ok: false,
          status: 401,
          error: "Your Interleaf session expired. Sign in again to continue.",
        };
      }
      return { ok: true, signedIn: false, actor: "human:reader", rateKey: ipKey };
    }
    if (!res.ok) {
      return { ok: true, signedIn: true, actor: "human:reader", rateKey: credKey };
    }
    const doc = (await res.json().catch(() => null)) as { header?: { by?: string } } | null;
    const rawActor = doc?.header?.by?.trim();
    const actor = rawActor && /^human:[A-Za-z0-9._-]+$/.test(rawActor) ? rawActor : "human:reader";
    const rateKey = actor !== "human:reader" ? `actor:${actor}` : credKey;
    return { ok: true, signedIn: true, actor, rateKey };
  } catch {
    if (options.requireAuth) {
      return {
        ok: false,
        status: 503,
        error: "Could not verify your Interleaf account. Please try again.",
      };
    }
    return { ok: true, signedIn: false, actor: "human:reader", rateKey: ipKey };
  }
}

export async function pushFragmentToVault(
  request: Request,
  env: CaptureEnv,
  leafFragment: string,
): Promise<Response> {
  if (!env.VAULT) {
    return new Response(
      JSON.stringify({ ok: false, error: "Vault service binding is not configured." }),
      { status: 503, headers: { "content-type": "application/json; charset=utf-8" } },
    );
  }
  const headers = buildVaultAuthHeaders(request, {
    "content-type": "text/plain; charset=utf-8",
    accept: "application/json",
  });

  return env.VAULT.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/v1/leaf`, {
      method: "PATCH",
      headers,
      body: leafFragment,
    }),
  );
}

/** Proxy authenticated Email-to-.leaf management calls (`/api/me/email-ingest`) over `env.VAULT`. */
export async function proxyEmailIngestManagement(
  request: Request,
  env: CaptureEnv,
  method: "GET" | "POST" | "DELETE",
): Promise<Response> {
  if (!env.VAULT) {
    return new Response(
      JSON.stringify({ ok: false, error: "Vault service binding is not configured." }),
      { status: 503, headers: { "content-type": "application/json; charset=utf-8" } },
    );
  }
  const headers = buildVaultAuthHeaders(request, {
    accept: "application/json",
  });
  return env.VAULT.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/api/me/email-ingest`, {
      method,
      headers,
    }),
  );
}
