/**
 * Shared RS256 OIDC ID-token verification, per-provider JWKS caching, and
 * D1 account resolution/linking for Apple and Google sign-in.
 */
import { b64uDecode } from "./clients";
import type { D1DatabaseLike } from "./types";

type OidcJwk = JsonWebKey & { kid?: string };

export type OidcSubColumn = "apple_sub" | "google_sub";

export interface OidcProviderSpec {
  readonly label: string;
  readonly column: OidcSubColumn;
  readonly jwksUrl: string;
  readonly issuers: readonly string[];
  readonly requireVerifiedEmail: boolean;
}

export const APPLE_OIDC_PROVIDER: OidcProviderSpec = {
  label: "Apple",
  column: "apple_sub",
  jwksUrl: "https://appleid.apple.com/auth/keys",
  issuers: ["https://appleid.apple.com"],
  requireVerifiedEmail: false,
};

export const GOOGLE_OIDC_PROVIDER: OidcProviderSpec = {
  label: "Google",
  column: "google_sub",
  jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
  requireVerifiedEmail: true,
};

export interface VerifiedOidcClaims {
  sub: string;
  email: string | null;
  verifiedEmail: string | null;
  name: string | null;
}

const JWKS_TTL_MS = 60 * 60_000;
const jwksCacheByUrl = new Map<string, { keys: OidcJwk[]; fetchedAt: number }>();

async function resolveProviderJwk(
  provider: OidcProviderSpec,
  kid: string,
  nowMs: number,
  customFetcher?: (url: string) => Promise<Response>,
): Promise<{ jwk: OidcJwk } | { error: string; status: number }> {
  const fetchFresh = async (): Promise<{ keys: OidcJwk[] } | { error: string; status: number }> => {
    const fetcher = customFetcher ?? fetch;
    const res = await fetcher(provider.jwksUrl);
    if (!res.ok) return { error: `unable to fetch ${provider.label} JWKS`, status: 502 };
    const body = (await res.json()) as { keys?: OidcJwk[] };
    const keys = Array.isArray(body.keys) ? body.keys : [];
    if (!customFetcher) {
      jwksCacheByUrl.set(provider.jwksUrl, { keys, fetchedAt: nowMs });
    }
    return { keys };
  };

  if (!customFetcher) {
    const cached = jwksCacheByUrl.get(provider.jwksUrl);
    if (cached && nowMs - cached.fetchedAt < JWKS_TTL_MS) {
      const hit = cached.keys.find((k) => k.kid === kid);
      if (hit) return { jwk: hit };
    }
  }
  const fresh = await fetchFresh();
  if ("error" in fresh) return fresh;
  const jwk = fresh.keys.find((k) => k.kid === kid);
  if (!jwk) return { error: `unknown ${provider.label} signing key`, status: 401 };
  return { jwk };
}

export async function verifyOidcIdToken(options: {
  provider: OidcProviderSpec;
  idToken: string;
  clientId: string | undefined;
  nowMs: number;
  expectedNonce?: string;
  fetchJwks?: (url: string) => Promise<Response>;
}): Promise<{ claims: VerifiedOidcClaims } | { error: string; status: number }> {
  const { provider, idToken, nowMs, expectedNonce, fetchJwks } = options;
  const clientId = options.clientId?.trim();
  if (!clientId) {
    return { error: `${provider.label} sign-in is not configured`, status: 503 };
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) return { error: "invalid id_token format", status: 400 };

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: boolean | string;
    name?: string;
    nonce?: string;
    exp?: number;
  };
  try {
    header = JSON.parse(new TextDecoder().decode(b64uDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64uDecode(parts[1])));
  } catch {
    return { error: "malformed JWT", status: 400 };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (
    header.alg !== "RS256" ||
    !header.kid ||
    !payload.iss ||
    !provider.issuers.includes(payload.iss) ||
    !payload.sub ||
    !payload.exp ||
    payload.exp <= nowSec
  ) {
    return { error: `invalid ${provider.label} token claims`, status: 401 };
  }
  if (payload.aud !== clientId) {
    return { error: `${provider.label} token audience mismatch`, status: 401 };
  }
  if (expectedNonce !== undefined && payload.nonce !== expectedNonce) {
    return { error: `${provider.label} token nonce mismatch`, status: 401 };
  }

  try {
    const resolved = await resolveProviderJwk(provider, header.kid, nowMs, fetchJwks);
    if ("error" in resolved) return resolved;
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      resolved.jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = b64uDecode(parts[2]);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      sig as BufferSource,
      signed as BufferSource,
    );
    if (!valid) return { error: `invalid ${provider.label} signature`, status: 401 };
  } catch {
    return { error: `${provider.label} signature verification failed`, status: 401 };
  }

  const rawEmail = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : null;
  const isVerified = payload.email_verified === true || payload.email_verified === "true";
  const verifiedEmail = rawEmail && isVerified ? rawEmail : null;
  const rawName =
    typeof payload.name === "string" && payload.name.trim()
      ? payload.name.trim().slice(0, 80)
      : null;

  return {
    claims: {
      sub: payload.sub,
      email: provider.requireVerifiedEmail ? verifiedEmail : rawEmail,
      verifiedEmail,
      name: rawName,
    },
  };
}

export async function resolveOrCreateOidcUser(options: {
  db: D1DatabaseLike;
  provider: OidcProviderSpec;
  claims: VerifiedOidcClaims;
  nowMs: number;
  linkUserId?: string | null;
  fallbackName?: string | null;
  newUserId: () => string;
  linkedElsewhereError: string;
}): Promise<
  { user: { id: string; email: string | null; name: string } } | { error: string; status: number }
> {
  const { db, provider, claims, nowMs, linkUserId, fallbackName, newUserId, linkedElsewhereError } =
    options;
  const col = provider.column;
  const { sub, email, verifiedEmail } = claims;

  // Linking never merges two existing accounts (each user owns its own UserLeafDO).
  if (linkUserId) {
    const bySub = await db
      .prepare(`SELECT id FROM users WHERE ${col} = ?`)
      .bind(sub)
      .first<{ id: string }>();
    if (bySub && bySub.id !== linkUserId) {
      return { error: linkedElsewhereError, status: 409 };
    }
    if (email) {
      const byEmail = await db
        .prepare("SELECT id FROM users WHERE email = ?")
        .bind(email)
        .first<{ id: string }>();
      if (byEmail && byEmail.id !== linkUserId) {
        return { error: linkedElsewhereError, status: 409 };
      }
    }
    const current = await db
      .prepare("SELECT email, name FROM users WHERE id = ?")
      .bind(linkUserId)
      .first<{ email: string | null; name: string }>();
    if (!current) return { error: "user not found", status: 404 };
    if (!current.email && email) {
      await db
        .prepare(`UPDATE users SET ${col} = ?, email = ? WHERE id = ?`)
        .bind(sub, email, linkUserId)
        .run();
    } else {
      await db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).bind(sub, linkUserId).run();
    }
    return {
      user: {
        id: linkUserId,
        email: current.email ?? email,
        name: current.name,
      },
    };
  }

  let user = await db
    .prepare(`SELECT id, email, name FROM users WHERE ${col} = ?`)
    .bind(sub)
    .first<{ id: string; email: string | null; name: string }>();

  if (!user && verifiedEmail) {
    const byEmail = await db
      .prepare("SELECT id, email, name FROM users WHERE email = ?")
      .bind(verifiedEmail)
      .first<{ id: string; email: string | null; name: string }>();
    if (byEmail) {
      await db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).bind(sub, byEmail.id).run();
      user = byEmail;
    }
  }
  if (!user) {
    const id = newUserId();
    const displayName =
      (fallbackName || claims.name || "Personal").trim().slice(0, 80) || "Personal";
    const appleSub = col === "apple_sub" ? sub : null;
    const googleSub = col === "google_sub" ? sub : null;
    await db
      .prepare(
        "INSERT INTO users (id, email, apple_sub, google_sub, name, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(id, email, appleSub, googleSub, displayName, nowMs)
      .run();
    user = { id, email, name: displayName };
  }
  return { user };
}
