/**
 * Donated first-party Authentication (WebAuthn Passkeys ES256, Sign in with Apple RS256,
 * Sign in with Google OAuth 2.0 + PKCE, Email 6-digit OTP) and OAuth 2.1 Authorization Code + PKCE
 * for Interleaf + account.route.bible.
 *
 * Zero-hop DO routing: every issued token (`sv2.<userId>.<secret>`) embeds `userId` and is
 * hashed + stored inside that user's `UserLeafDO` SQLite table.
 */

import {
  CORS_HEADERS,
  OAUTH_CODE_TTL_MS,
  OAUTH_GRANT_TTL_SEC,
  OAUTH_REFRESH_TTL_SEC,
  SCOPES,
  SESSION_TTL_SEC,
  SIGNED_IN_HINT_COOKIE,
  b64uDecode,
  b64uEncode,
  clearSessionCookieHeaders,
  cookieWriteOriginError,
  corsHeadersFor,
  extractTokenFromRequest,
  hasBearerAuthorization,
  isAllowedWebAuthnOrigin,
  isRouteBibleAccountHost,
  makeRefreshToken,
  makeToken,
  newSecret,
  newUserId,
  parseRefreshToken,
  parseScopes,
  parseToken,
  readCookie,
  sessionCookieHeaders,
  sha256B64u,
  sha256Bytes,
  sha256Hex,
  signedInHintCookieHeader,
  timingSafeEqualStr,
  validateOAuthClient,
  webauthnRpId,
  withRequestCors,
} from "./clients";
import { EMAIL_OTP_TTL_MS, ROUTE_BIBLE_EMAIL_ICON_URL, signInCodeEmail } from "./email";
import {
  googleOAuthConfigured,
  handleGoogleIdTokenAuth,
  handleGoogleOAuthCallback,
  handleGoogleOAuthStart,
} from "./google-auth";
import { renderOAuthConsentHtml } from "./oauth-consent-html";
import { APPLE_OIDC_PROVIDER, resolveOrCreateOidcUser, verifyOidcIdToken } from "./oidc";
import type { AuthEnv, D1DatabaseLike, EmailMessage } from "./types";

export { googleOAuthConfigured };
export type { AuthEnv, D1DatabaseLike, EmailMessage };

export const EMAIL_SEND_PER_EMAIL_MAX = 5;
export const EMAIL_SEND_PER_IP_MAX = 20;
export const EMAIL_SEND_WINDOW_MS = 60 * 60_000;
export const EMAIL_VERIFY_MAX_ATTEMPTS = 5;
export const EMAIL_VERIFY_PER_EMAIL_MAX = 15;
export const EMAIL_VERIFY_WINDOW_MS = 60 * 60_000;
export const PASSKEY_REGISTER_PER_IP_MAX = 30;
export const PASSKEY_LOGIN_PER_IP_MAX = 60;
export const APPLE_AUTH_PER_IP_MAX = 30;
export const OAUTH_TOKEN_PER_IP_MAX = 60;
export const HANDOFF_CREATE_PER_USER_MAX = 20;
export const HANDOFF_REDEEM_PER_IP_MAX = 60;
export const HANDOFF_TTL_MS = 10 * 60_000;
export const SSH_SESSION_TTL_SEC = 24 * 3600;
export const SSH_MAX_KEYS_PER_USER = 16;
export const AUTH_IP_WINDOW_MS = 60 * 60_000;
export const RATE_LIMIT_PRUNE_AGE_MS = 2 * 60 * 60_000;

export async function bumpRateLimit(
  db: D1DatabaseLike,
  bucket: string,
  max: number,
  windowMs: number,
  nowMs: number,
): Promise<{ ok: boolean; count: number }> {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, window_start)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE
           WHEN excluded.window_start - rate_limits.window_start >= ? THEN 1
           WHEN rate_limits.count > ? THEN rate_limits.count
           ELSE rate_limits.count + 1
         END,
         window_start = CASE
           WHEN excluded.window_start - rate_limits.window_start >= ? THEN excluded.window_start
           ELSE rate_limits.window_start
         END
       RETURNING count`,
    )
    .bind(bucket, nowMs, windowMs, max, windowMs)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  return { ok: count <= max, count: Math.min(count, max) };
}

export async function pruneAuthDirectory(db: D1DatabaseLike, nowMs: number): Promise<void> {
  const staleRateWindow = nowMs - RATE_LIMIT_PRUNE_AGE_MS;
  await db.batch([
    db.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(nowMs),
    db.prepare("DELETE FROM oauth_codes WHERE expires_at <= ?").bind(nowMs),
    db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(staleRateWindow),
  ]);
}

export function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 128);
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff.slice(0, 128);
  return "unknown";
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

// Minimal CBOR decoder for WebAuthn attestationObject & COSE_Key (RFC 8949 subset).
export function decodeCbor(bytes: Uint8Array, offset = 0): { value: unknown; next: number } {
  if (offset >= bytes.length) throw new Error("CBOR truncated");
  const initial = bytes[offset++];
  const major = initial >> 5;
  const info = initial & 0x1f;

  let len = 0;
  if (info < 24) len = info;
  else if (info === 24) len = bytes[offset++];
  else if (info === 25) {
    len = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
  } else if (info === 26) {
    len =
      ((bytes[offset] << 24) >>> 0) +
      ((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]);
    offset += 4;
  } else {
    throw new Error("Unsupported CBOR length");
  }

  if (major === 0) return { value: len, next: offset };
  if (major === 1) return { value: -1 - len, next: offset };
  if (major === 2) return { value: bytes.slice(offset, offset + len), next: offset + len };
  if (major === 3) {
    return {
      value: new TextDecoder().decode(bytes.slice(offset, offset + len)),
      next: offset + len,
    };
  }
  if (major === 4) {
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) {
      const item = decodeCbor(bytes, offset);
      arr.push(item.value);
      offset = item.next;
    }
    return { value: arr, next: offset };
  }
  if (major === 5) {
    const map = new Map<unknown, unknown>();
    for (let i = 0; i < len; i++) {
      const k = decodeCbor(bytes, offset);
      const v = decodeCbor(bytes, k.next);
      map.set(k.value, v.value);
      offset = v.next;
    }
    return { value: map, next: offset };
  }
  if (major === 7) {
    if (info === 20) return { value: false, next: offset };
    if (info === 21) return { value: true, next: offset };
    if (info === 22) return { value: null, next: offset };
  }
  throw new Error("Unsupported CBOR major type");
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function derToP1363(sig: Uint8Array): Uint8Array {
  if (sig.length === 64 && sig[0] !== 0x30) return sig;
  if (sig[0] !== 0x30) throw new Error("Invalid ECDSA DER signature");
  let pos = 2;
  if (sig[1] & 0x80) pos = 2 + (sig[1] & 0x7f);
  const readInt = (): Uint8Array => {
    if (sig[pos++] !== 0x02) throw new Error("Expected INTEGER tag");
    const len = sig[pos++];
    let slice = sig.slice(pos, pos + len);
    pos += len;
    while (slice.length > 32 && slice[0] === 0x00) slice = slice.slice(1);
    if (slice.length > 32) throw new Error("ECDSA coordinate too long");
    const out = new Uint8Array(32);
    out.set(slice, 32 - slice.length);
    return out;
  };
  const r = readInt();
  const s = readInt();
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

async function parseAttestation(attestationB64u: string, rpId: string) {
  const attBytes = b64uDecode(attestationB64u);
  const { value } = decodeCbor(attBytes);
  if (!(value instanceof Map)) throw new Error("Invalid attestationObject");
  const authData = value.get("authData");
  if (!(authData instanceof Uint8Array) || authData.length < 55) {
    throw new Error("Invalid authData");
  }

  const rpIdHash = authData.slice(0, 32);
  const expectedRpHash = await sha256Bytes(rpId);
  if (!equalBytes(rpIdHash, expectedRpHash)) throw new Error("RP ID hash mismatch");

  const flags = authData[32];
  if ((flags & 0x01) === 0 || (flags & 0x40) === 0) throw new Error("Missing UP or AT flag");
  const signCount =
    ((authData[33] << 24) >>> 0) +
    ((authData[34] << 16) | (authData[35] << 8) | authData[36]);
  const credIdLen = (authData[53] << 8) | authData[54];
  const credIdEnd = 55 + credIdLen;
  if (authData.length <= credIdEnd) throw new Error("Truncated attestedCredentialData");
  const credentialId = b64uEncode(authData.slice(55, credIdEnd));

  const cose = decodeCbor(authData, credIdEnd).value;
  if (!(cose instanceof Map)) throw new Error("Invalid COSE_Key");
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) {
    throw new Error("Expected ES256 P-256 COSE_Key");
  }
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (!(x instanceof Uint8Array) || x.length !== 32 || !(y instanceof Uint8Array) || y.length !== 32) {
    throw new Error("Invalid P-256 coordinates");
  }
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: b64uEncode(x),
    y: b64uEncode(y),
    ext: true,
  };
  await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, true, [
    "verify",
  ]);
  return { credentialId, signCount, jwk };
}

export async function callUserLeafInternal(
  env: Pick<AuthEnv, "USER_LEAFS">,
  userId: string,
  path: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const stub = env.USER_LEAFS.get(env.USER_LEAFS.idFromName(userId));
  return stub.fetch(
    new Request(`https://user-leaf.internal${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId, ...body }),
    }),
  );
}

async function issueSession(
  env: AuthEnv,
  request: Request,
  user: { id: string; email: string | null; name: string },
): Promise<{
  token: string;
  user: { id: string; email: string | null; name: string };
  cookies: string[];
}> {
  const token = makeToken(user.id);
  const secretHash = await sha256Hex(token.secret);
  const regRes = await callUserLeafInternal(env, user.id, "/_internal/tokens", {
    name: user.name,
    secretHash,
    scopes: ["*"],
    clientId: null,
    ttlSec: SESSION_TTL_SEC,
  });
  const reg = (await regRes.json()) as { library?: { id: string; name: string } };
  const accountName = user.name?.trim() || reg.library?.name?.trim() || "Personal";
  return {
    token: token.raw,
    user: { id: user.id, email: user.email, name: accountName },
    cookies: sessionCookieHeaders(token.raw, request.url),
  };
}

async function issueSessionResponse(
  env: AuthEnv,
  request: Request,
  user: { id: string; email: string | null; name: string },
): Promise<Response> {
  const issued = await issueSession(env, request, user);
  const headers = new Headers({
    ...CORS_HEADERS,
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  for (const cookie of issued.cookies) {
    headers.append("set-cookie", cookie);
  }
  return new Response(JSON.stringify({ token: issued.token, user: issued.user }), {
    status: 200,
    headers,
  });
}

export async function verifyBearerOrCookie(env: Pick<AuthEnv, "USER_LEAFS">, request: Request) {
  const parsed = extractTokenFromRequest(request, false);
  if (!parsed) return null;
  const secretHash = await sha256Hex(parsed.secret);
  const res = await callUserLeafInternal(env, parsed.userId, "/_internal/verify", { secretHash });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    tokenId: string;
    scopes: string[];
    clientId: string | null;
    library: { id: string; name: string };
  };
  return { parsed, secretHash, ...data };
}

async function handlePasskeyRegisterOptions(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403);
  const ipLimit = await bumpRateLimit(
    env.DB,
    `passkey_reg_ip:${clientIp(request)}`,
    PASSKEY_REGISTER_PER_IP_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many passkey registration attempts" }, 429);

  let body: Record<string, unknown> = {};
  try {
    const t = await request.text();
    if (t) body = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const existing = await verifyBearerOrCookie(env, request);
  const userId = existing ? existing.parsed.userId : newUserId();
  let displayName =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : "";
  if (!displayName && existing) {
    const userRow = await env.DB.prepare("SELECT name FROM users WHERE id = ?")
      .bind(userId)
      .first<{ name: string | null }>();
    displayName = userRow?.name?.trim() || existing.library.name?.trim() || "Personal";
  }
  if (!displayName) displayName = "Personal";

  const challenge = b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challengeId = `ch_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
  const secretHash = await sha256Hex(challenge);
  const reqHost = new URL(request.url).hostname;
  const rpId = webauthnRpId(reqHost);
  const rpName = isRouteBibleAccountHost(reqHost) ? "route.bible" : "Interleaf";

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at)
     VALUES (?, 'passkey_register', ?, ?, ?, 0, ?, ?)`,
  )
    .bind(challengeId, displayName, secretHash, userId, nowMs + 5 * 60_000, nowMs)
    .run();

  const existingCreds = await env.DB.prepare("SELECT credential_id FROM passkeys WHERE user_id = ?")
    .bind(userId)
    .all<{ credential_id: string }>();
  const excludeCredentials = existingCreds.results.map((r) => ({
    id: r.credential_id,
    type: "public-key",
  }));

  const publicKey = {
    challenge,
    rp: { name: rpName, id: rpId },
    user: {
      id: b64uEncode(new TextEncoder().encode(userId)),
      name: displayName,
      displayName,
    },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    timeout: 60_000,
    attestation: "none",
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
    excludeCredentials,
  };
  return json({ challengeId, ...publicKey, publicKey });
}

async function handlePasskeyRegisterVerify(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const cred = (
    body.credential && typeof body.credential === "object" ? body.credential : body
  ) as Record<string, unknown>;
  const resp = (
    cred.response && typeof cred.response === "object" ? cred.response : {}
  ) as Record<string, unknown>;
  if (typeof resp.clientDataJSON !== "string" || typeof resp.attestationObject !== "string") {
    return json({ error: "missing clientDataJSON or attestationObject" }, 400);
  }

  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    clientData = JSON.parse(new TextDecoder().decode(b64uDecode(resp.clientDataJSON)));
  } catch {
    return json({ error: "invalid clientDataJSON" }, 400);
  }
  const reqUrl = new URL(request.url);
  if (
    clientData.type !== "webauthn.create" ||
    !isAllowedWebAuthnOrigin(clientData.origin, reqUrl) ||
    typeof clientData.challenge !== "string"
  ) {
    return json({ error: "clientData verification failed" }, 401);
  }

  const secretHash = await sha256Hex(clientData.challenge);
  const chRow = await env.DB.prepare(
    "DELETE FROM auth_challenges WHERE kind = 'passkey_register' AND secret_hash = ? RETURNING user_id, target, expires_at",
  )
    .bind(secretHash)
    .first<{ user_id: string; target: string | null; expires_at: number }>();

  if (!chRow || chRow.expires_at <= nowMs) {
    return json({ error: "challenge expired or invalid" }, 401);
  }

  let att: { credentialId: string; signCount: number; jwk: JsonWebKey };
  try {
    att = await parseAttestation(resp.attestationObject, webauthnRpId(reqUrl.hostname));
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "invalid attestation" }, 400);
  }
  if (typeof cred.id === "string" && cred.id !== att.credentialId) {
    return json({ error: "credential id mismatch" }, 400);
  }

  const existingPasskey = await env.DB.prepare(
    "SELECT user_id FROM passkeys WHERE credential_id = ?",
  )
    .bind(att.credentialId)
    .first<{ user_id: string }>();
  if (existingPasskey) {
    return json({ error: "credential already registered" }, 409);
  }

  const name =
    typeof body.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : chRow.target || "Personal";
  const userId = chRow.user_id;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (id, email, apple_sub, name, created_at) VALUES (?, NULL, NULL, ?, ?)",
  )
    .bind(userId, name, nowMs)
    .run();

  const transports = Array.isArray(resp.transports) ? JSON.stringify(resp.transports) : null;
  const passkeyName = defaultPasskeyName(request.headers.get("user-agent"));
  await env.DB.prepare(
    `INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at, name)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      att.credentialId,
      userId,
      JSON.stringify(att.jwk),
      att.signCount,
      transports,
      nowMs,
      passkeyName,
    )
    .run();

  const userRow = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; email: string | null; name: string }>();
  return issueSessionResponse(env, request, userRow ?? { id: userId, email: null, name });
}

async function handlePasskeyLoginOptions(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const ipLimit = await bumpRateLimit(
    env.DB,
    `passkey_login_ip:${clientIp(request)}`,
    PASSKEY_LOGIN_PER_IP_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many sign-in attempts" }, 429);

  const challenge = b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challengeId = `ch_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
  const secretHash = await sha256Hex(challenge);
  const rpId = webauthnRpId(new URL(request.url).hostname);

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at)
     VALUES (?, 'passkey_login', NULL, ?, NULL, 0, ?, ?)`,
  )
    .bind(challengeId, secretHash, nowMs + 5 * 60_000, nowMs)
    .run();

  const publicKey = {
    challenge,
    rpId,
    timeout: 60_000,
    userVerification: "preferred",
    allowCredentials: [],
  };
  return json({ challengeId, ...publicKey, publicKey });
}

async function handlePasskeyLoginVerify(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const cred = (
    body.credential && typeof body.credential === "object" ? body.credential : body
  ) as Record<string, unknown>;
  const resp = (
    cred.response && typeof cred.response === "object" ? cred.response : {}
  ) as Record<string, unknown>;
  if (
    typeof cred.id !== "string" ||
    typeof resp.clientDataJSON !== "string" ||
    typeof resp.authenticatorData !== "string" ||
    typeof resp.signature !== "string"
  ) {
    return json({ error: "missing passkey assertion fields" }, 400);
  }

  const clientDataBytes = b64uDecode(resp.clientDataJSON);
  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
  } catch {
    return json({ error: "invalid clientDataJSON" }, 400);
  }
  const reqUrl = new URL(request.url);
  if (
    clientData.type !== "webauthn.get" ||
    !isAllowedWebAuthnOrigin(clientData.origin, reqUrl) ||
    typeof clientData.challenge !== "string"
  ) {
    return json({ error: "clientData verification failed" }, 401);
  }

  const secretHash = await sha256Hex(clientData.challenge);
  const chRow = await env.DB.prepare(
    "DELETE FROM auth_challenges WHERE kind = 'passkey_login' AND secret_hash = ? RETURNING expires_at",
  )
    .bind(secretHash)
    .first<{ expires_at: number }>();
  if (!chRow || chRow.expires_at <= nowMs) return json({ error: "challenge expired or invalid" }, 401);

  const pkRow = await env.DB.prepare(
    "SELECT user_id, public_key, counter FROM passkeys WHERE credential_id = ?",
  )
    .bind(cred.id)
    .first<{ user_id: string; public_key: string; counter: number }>();
  if (!pkRow) return json({ error: "unknown credential" }, 401);

  const authData = b64uDecode(resp.authenticatorData);
  if (authData.length < 37) return json({ error: "invalid authenticatorData" }, 400);
  const rpHash = await sha256Bytes(webauthnRpId(reqUrl.hostname));
  if (!equalBytes(authData.slice(0, 32), rpHash) || (authData[32] & 0x01) === 0) {
    return json({ error: "authenticatorData check failed" }, 401);
  }
  const signCount =
    ((authData[33] << 24) >>> 0) +
    ((authData[34] << 16) | (authData[35] << 8) | authData[36]);
  if ((pkRow.counter > 0 || signCount > 0) && signCount <= pkRow.counter) {
    return json({ error: "credential counter replay detected" }, 401);
  }

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      JSON.parse(pkRow.public_key) as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const clientDataHash = await sha256Bytes(clientDataBytes);
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);
    const rawSig = derToP1363(b64uDecode(resp.signature));
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      rawSig as BufferSource,
      signedData as BufferSource,
    );
    if (!ok) return json({ error: "invalid signature" }, 401);
  } catch {
    return json({ error: "invalid signature" }, 401);
  }

  if (signCount > pkRow.counter) {
    await env.DB.prepare("UPDATE passkeys SET counter = ? WHERE credential_id = ?")
      .bind(signCount, cred.id)
      .run();
  }
  const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(pkRow.user_id)
    .first<{ id: string; email: string | null; name: string }>();
  if (!user) return json({ error: "user not found" }, 404);
  return issueSessionResponse(env, request, user);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emailDeliveryConfigured(env: Partial<AuthEnv>): boolean {
  return typeof env.sendEmail === "function" || Boolean(env.RESEND_API_KEY);
}

async function dispatchEmail(env: AuthEnv, msg: EmailMessage): Promise<void> {
  if (env.sendEmail) {
    await env.sendEmail(msg);
    return;
  }
  if (!env.RESEND_API_KEY) {
    throw new Error("email delivery is not configured");
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: msg.fromAddress || "route.bible <auth@route.bible>",
      to: [msg.to],
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    }),
  });
  if (!res.ok) {
    throw new Error(`email provider returned ${res.status}`);
  }
}

async function handleEmailSend(request: Request, env: AuthEnv, nowMs: number): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 254) return json({ error: "invalid email" }, 400);
  if (!emailDeliveryConfigured(env)) {
    return json({ error: "Email sign-in is not configured" }, 503);
  }

  const ip = clientIp(request);
  const emailLimit = await bumpRateLimit(
    env.DB,
    `email_send:${email}`,
    EMAIL_SEND_PER_EMAIL_MAX,
    EMAIL_SEND_WINDOW_MS,
    nowMs,
  );
  if (!emailLimit.ok) return json({ error: "too many codes for this email" }, 429);
  const ipLimit = await bumpRateLimit(
    env.DB,
    `email_send_ip:${ip}`,
    EMAIL_SEND_PER_IP_MAX,
    EMAIL_SEND_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many codes from this network" }, 429);

  const rand = crypto.getRandomValues(new Uint32Array(1))[0] % 900_000;
  const code = String(100_000 + rand);
  const secretHash = await sha256Hex(`${email}:${code}`);
  const expiresAt = nowMs + EMAIL_OTP_TTL_MS;

  const existing = await env.DB.prepare(
    "SELECT id, attempts, expires_at FROM auth_challenges WHERE kind = 'email_otp' AND target = ? ORDER BY created_at DESC LIMIT 1",
  )
    .bind(email)
    .first<{ id: string; attempts: number; expires_at: number }>();

  if (existing && existing.attempts >= EMAIL_VERIFY_MAX_ATTEMPTS) {
    return json({ error: "too many verification attempts; try again later" }, 429);
  }

  if (existing && existing.expires_at > nowMs) {
    await env.DB.prepare("UPDATE auth_challenges SET secret_hash = ?, expires_at = ? WHERE id = ?")
      .bind(secretHash, expiresAt, existing.id)
      .run();
  } else {
    if (existing) {
      await env.DB.prepare("DELETE FROM auth_challenges WHERE id = ?").bind(existing.id).run();
    }
    const id = `otp_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
    await env.DB.prepare(
      `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at)
       VALUES (?, 'email_otp', ?, ?, NULL, 0, ?, ?)`,
    )
      .bind(id, email, secretHash, expiresAt, nowMs)
      .run();
  }

  try {
    const isRouteBible = isRouteBibleAccountHost(new URL(request.url).hostname);
    const mail = isRouteBible
      ? signInCodeEmail(code, { brand: "route.bible", iconUrl: ROUTE_BIBLE_EMAIL_ICON_URL })
      : signInCodeEmail(code, { brand: "Interleaf", iconUrl: ROUTE_BIBLE_EMAIL_ICON_URL });
    await dispatchEmail(env, {
      to: email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      code,
      fromAddress: isRouteBible
        ? "route.bible <auth@route.bible>"
        : "Interleaf <auth@route.bible>",
    });
  } catch {
    return json({ error: "Failed to send sign-in email; please try again" }, 502);
  }
  return json({ sent: true });
}

async function handleEmailVerify(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
    return json({ error: "invalid email or code" }, 400);
  }

  const session = await verifyBearerOrCookie(env, request);
  if (session) {
    const csrf = cookieWriteOriginError(request);
    if (csrf) return json({ error: csrf }, 403);
  }

  const verifyLimit = await bumpRateLimit(
    env.DB,
    `email_verify:${email}`,
    EMAIL_VERIFY_PER_EMAIL_MAX,
    EMAIL_VERIFY_WINDOW_MS,
    nowMs,
  );
  if (!verifyLimit.ok) return json({ error: "too many verification attempts" }, 429);

  const row = await env.DB.prepare(
    "SELECT id, secret_hash, attempts, expires_at FROM auth_challenges WHERE kind = 'email_otp' AND target = ? ORDER BY created_at DESC LIMIT 1",
  )
    .bind(email)
    .first<{ id: string; secret_hash: string; attempts: number; expires_at: number }>();

  if (!row || row.expires_at <= nowMs || row.attempts >= EMAIL_VERIFY_MAX_ATTEMPTS) {
    return json({ error: "code expired or invalid" }, 401);
  }
  const expectedHash = await sha256Hex(`${email}:${code}`);
  if (row.secret_hash !== expectedHash) {
    await env.DB.prepare("UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ?")
      .bind(row.id)
      .run();
    return json({ error: "code invalid" }, 401);
  }
  await env.DB.prepare("DELETE FROM auth_challenges WHERE id = ?").bind(row.id).run();

  if (session) {
    const taken = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(email)
      .first<{ id: string }>();
    if (taken && taken.id !== session.parsed.userId) {
      return json({ error: LINKED_ELSEWHERE }, 409);
    }
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?")
      .bind(email, session.parsed.userId)
      .run();
    const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
      .bind(session.parsed.userId)
      .first<{ id: string; email: string | null; name: string }>();
    if (!user) return json({ error: "user not found" }, 404);
    return issueSessionResponse(env, request, user);
  }

  let user = await env.DB.prepare("SELECT id, email, name FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string; email: string | null; name: string }>();
  if (!user) {
    const id = newUserId();
    const name =
      typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : "Personal";
    await env.DB.prepare(
      "INSERT INTO users (id, email, apple_sub, name, created_at) VALUES (?, ?, NULL, ?, ?)",
    )
      .bind(id, email, name, nowMs)
      .run();
    user = { id, email, name };
  }
  return issueSessionResponse(env, request, user);
}

async function handleAppleAuth(request: Request, env: AuthEnv, nowMs: number): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const session = await verifyBearerOrCookie(env, request);
  if (session) {
    const csrf = cookieWriteOriginError(request);
    if (csrf) return json({ error: csrf }, 403);
  }
  const ipLimit = await bumpRateLimit(
    env.DB,
    `apple_auth_ip:${clientIp(request)}`,
    APPLE_AUTH_PER_IP_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many Apple sign-in attempts" }, 429);

  const idToken =
    typeof body.id_token === "string"
      ? body.id_token
      : typeof body.identityToken === "string"
        ? body.identityToken
        : "";
  const verified = await verifyOidcIdToken({
    provider: APPLE_OIDC_PROVIDER,
    idToken,
    clientId: env.APPLE_CLIENT_ID,
    nowMs,
    fetchJwks: env.fetchJwks,
  });
  if ("error" in verified) return json({ error: verified.error }, verified.status);

  const resolved = await resolveOrCreateOidcUser({
    db: env.DB,
    provider: APPLE_OIDC_PROVIDER,
    claims: verified.claims,
    nowMs,
    linkUserId: session?.parsed.userId ?? null,
    fallbackName: typeof body.name === "string" ? body.name : null,
    newUserId,
    linkedElsewhereError: LINKED_ELSEWHERE,
  });
  if ("error" in resolved) return json({ error: resolved.error }, resolved.status);
  return issueSessionResponse(env, request, resolved.user);
}

const LINKED_ELSEWHERE = "already linked to another account";
const LAST_METHOD_ERROR = "cannot remove the last sign-in method";

function parseTransports(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function credentialSuffix(id: string): string {
  const compact = id.replace(/[^A-Za-z0-9]/g, "");
  return (compact || id).slice(-8);
}

export const PASSKEY_NAME_MAX = 40;

function browserFromUserAgent(ua: string): string | null {
  if (/Edg(?:e|A|iOS)?\//i.test(ua) || /Edg\//i.test(ua)) return "Edge";
  if (/OPR\/|Opera\//i.test(ua)) return "Opera";
  if (/Chrome\/|CriOS\//i.test(ua)) return "Chrome";
  if (/Firefox\/|FxiOS\//i.test(ua)) return "Firefox";
  if (/Safari\//i.test(ua)) return "Safari";
  return null;
}

export function defaultPasskeyName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = browserFromUserAgent(ua);
  let name = "Passkey";
  if (/iPhone/i.test(ua)) name = "iPhone";
  else if (/iPad/i.test(ua)) name = "iPad";
  else if (/Macintosh|Mac OS X/i.test(ua)) name = browser ? `Mac · ${browser}` : "Mac";
  else if (/Windows/i.test(ua)) name = browser ? `Windows · ${browser}` : "Windows";
  else if (/Android/i.test(ua)) name = browser ? `Android · ${browser}` : "Android";
  else if (/CrOS/i.test(ua)) name = browser ? `Chrome OS · ${browser}` : "Chrome OS";
  else if (/Linux/i.test(ua)) name = browser ? `Linux · ${browser}` : "Linux";
  else if (browser) name = browser;
  return name.slice(0, PASSKEY_NAME_MAX);
}

export function parsePasskeyDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name.length < 1 || name.length > PASSKEY_NAME_MAX) return null;
  return name;
}

async function countSignInMethods(db: D1DatabaseLike, userId: string): Promise<number> {
  const user = await db
    .prepare("SELECT email, apple_sub, google_sub FROM users WHERE id = ?")
    .bind(userId)
    .first<{ email: string | null; apple_sub: string | null; google_sub: string | null }>();
  const passkeys = await db
    .prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?")
    .bind(userId)
    .first<{ n: number }>();
  return (
    (user?.email ? 1 : 0) +
    (user?.apple_sub ? 1 : 0) +
    (user?.google_sub ? 1 : 0) +
    (passkeys?.n ?? 0)
  );
}

type OwnerAuth =
  | { verified: NonNullable<Awaited<ReturnType<typeof verifyBearerOrCookie>>> }
  | { error: Response };

async function requireOwnerSession(env: AuthEnv, request: Request): Promise<OwnerAuth> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return { error: json({ error: csrf }, 403) };
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return { error: json({ error: "unauthorized" }, 401) };
  if (!verified.scopes.includes("*")) return { error: json({ error: "owner session required" }, 403) };
  return { verified };
}

async function methodsPayload(env: AuthEnv, userId: string) {
  const user = await env.DB.prepare("SELECT email, apple_sub, google_sub FROM users WHERE id = ?")
    .bind(userId)
    .first<{ email: string | null; apple_sub: string | null; google_sub: string | null }>();
  const passkeys = await env.DB.prepare(
    "SELECT credential_id, transports, created_at, name FROM passkeys WHERE user_id = ? ORDER BY created_at ASC",
  )
    .bind(userId)
    .all<{
      credential_id: string;
      transports: string | null;
      created_at: number;
      name: string | null;
    }>();
  return {
    email: user?.email ?? null,
    apple: Boolean(user?.apple_sub),
    appleConfigured: Boolean(env.APPLE_CLIENT_ID),
    google: Boolean(user?.google_sub),
    googleConfigured: googleOAuthConfigured(env),
    emailConfigured: emailDeliveryConfigured(env),
    passkeys: passkeys.results.map((row) => ({
      id: row.credential_id,
      suffix: credentialSuffix(row.credential_id),
      name: row.name ?? null,
      created_at: row.created_at,
      transports: parseTransports(row.transports),
    })),
  };
}

async function handleMethodsGet(request: Request, env: AuthEnv): Promise<Response> {
  const auth = await requireOwnerSession(env, request);
  if ("error" in auth) return auth.error;
  return json(await methodsPayload(env, auth.verified.parsed.userId));
}

async function handleMethodsRemove(request: Request, env: AuthEnv): Promise<Response> {
  const auth = await requireOwnerSession(env, request);
  if ("error" in auth) return auth.error;
  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const type =
    typeof body.type === "string"
      ? body.type
      : typeof body.method === "string"
        ? body.method
        : "";
  const userId = auth.verified.parsed.userId;
  if ((await countSignInMethods(env.DB, userId)) <= 1) {
    return json({ error: LAST_METHOD_ERROR }, 400);
  }

  if (type === "email") {
    const row = await env.DB.prepare("SELECT email FROM users WHERE id = ?")
      .bind(userId)
      .first<{ email: string | null }>();
    if (!row?.email) return json({ error: "email is not linked" }, 400);
    await env.DB.prepare("UPDATE users SET email = NULL WHERE id = ?").bind(userId).run();
  } else if (type === "apple") {
    const row = await env.DB.prepare("SELECT apple_sub FROM users WHERE id = ?")
      .bind(userId)
      .first<{ apple_sub: string | null }>();
    if (!row?.apple_sub) return json({ error: "Apple is not linked" }, 400);
    await env.DB.prepare("UPDATE users SET apple_sub = NULL WHERE id = ?").bind(userId).run();
  } else if (type === "google") {
    const row = await env.DB.prepare("SELECT google_sub FROM users WHERE id = ?")
      .bind(userId)
      .first<{ google_sub: string | null }>();
    if (!row?.google_sub) return json({ error: "Google is not linked" }, 400);
    await env.DB.prepare("UPDATE users SET google_sub = NULL WHERE id = ?").bind(userId).run();
  } else if (type === "passkey") {
    const id =
      typeof body.id === "string"
        ? body.id
        : typeof body.credentialId === "string"
          ? body.credentialId
          : "";
    if (!id) return json({ error: "missing passkey id" }, 400);
    const row = await env.DB.prepare(
      "SELECT credential_id FROM passkeys WHERE credential_id = ? AND user_id = ?",
    )
      .bind(id, userId)
      .first<{ credential_id: string }>();
    if (!row) return json({ error: "passkey not found" }, 404);
    await env.DB.prepare("DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?")
      .bind(id, userId)
      .run();
  } else {
    return json({ error: "unknown method type" }, 400);
  }
  return json(await methodsPayload(env, userId));
}

async function handleMethodsRename(request: Request, env: AuthEnv): Promise<Response> {
  const auth = await requireOwnerSession(env, request);
  if ("error" in auth) return auth.error;
  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const credentialId =
    typeof body.credentialId === "string"
      ? body.credentialId
      : typeof body.id === "string"
        ? body.id
        : "";
  if (!credentialId) return json({ error: "missing passkey id" }, 400);
  const name = parsePasskeyDisplayName(body.name);
  if (!name) return json({ error: "name must be 1–40 characters" }, 400);
  const userId = auth.verified.parsed.userId;
  const row = await env.DB.prepare(
    "SELECT credential_id FROM passkeys WHERE credential_id = ? AND user_id = ?",
  )
    .bind(credentialId, userId)
    .first<{ credential_id: string }>();
  if (!row) return json({ error: "passkey not found" }, 404);
  await env.DB.prepare("UPDATE passkeys SET name = ? WHERE credential_id = ? AND user_id = ?")
    .bind(name, credentialId, userId)
    .run();
  return json(await methodsPayload(env, userId));
}

const ACCOUNT_NAME_MAX = 40;
const ROUTE_BIBLE_PROFILE_TIMEOUT_MS = 1200;

function sanitizeAccountName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length < 1 || cleaned.length > ACCOUNT_NAME_MAX) return null;
  return cleaned;
}

function sanitizeProfileAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.startsWith("/u/") || trimmed.startsWith("https://")) return trimmed;
  return null;
}

async function fetchRouteBibleProfileIdentity(
  env: AuthEnv,
  request: Request,
): Promise<{ displayName: string | null; avatarUrl: string | null } | null> {
  if (!env.ROUTE_BIBLE) return null;
  const cookie = request.headers.get("cookie");
  const auth = request.headers.get("authorization");
  if (!cookie && !auth) return null;

  const headers = new Headers({ Accept: "application/json" });
  if (cookie) headers.set("cookie", cookie);
  if (auth) headers.set("authorization", auth);

  const req = new Request("https://route.bible/api/profile?lite=1", {
    method: "GET",
    headers,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race<Response | null>([
      env.ROUTE_BIBLE.fetch(req),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ROUTE_BIBLE_PROFILE_TIMEOUT_MS);
      }),
    ]);
    if (!res || !res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      profile?: { displayName?: unknown; avatarUrl?: unknown } | null;
    } | null;
    if (!data?.profile) return null;
    const displayName = sanitizeAccountName(data.profile.displayName);
    const avatarUrl = sanitizeProfileAvatarUrl(data.profile.avatarUrl);
    if (!displayName && !avatarUrl) return null;
    return { displayName, avatarUrl };
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handleMe(request: Request, env: AuthEnv): Promise<Response> {
  const parsed = extractTokenFromRequest(request, false);
  if (!parsed) return json({ error: "unauthorized" }, 401);
  const includeProfile = new URL(request.url).searchParams.get("profile") === "1";
  const [verified, row, profile] = await Promise.all([
    verifyBearerOrCookie(env, request),
    env.DB.prepare("SELECT email, name FROM users WHERE id = ?")
      .bind(parsed.userId)
      .first<{ email: string | null; name: string | null }>(),
    includeProfile ? fetchRouteBibleProfileIdentity(env, request) : Promise.resolve(null),
  ]);
  if (!verified) return json({ error: "unauthorized" }, 401);
  let accountName = row?.name?.trim() || "Personal";
  if (profile?.displayName) {
    if (profile.displayName !== row?.name) {
      await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?")
        .bind(profile.displayName, verified.parsed.userId)
        .run()
        .catch(() => {});
    }
    accountName = profile.displayName;
  }
  const extra: Record<string, string> = {};
  if (
    !hasBearerAuthorization(request) &&
    readCookie(request.headers.get("cookie"), SIGNED_IN_HINT_COOKIE) !== "1"
  ) {
    const hint = signedInHintCookieHeader(request.url, true);
    if (hint) extra["set-cookie"] = hint;
  }
  return json(
    {
      user: {
        id: verified.parsed.userId,
        email: row?.email ?? null,
        name: accountName,
        ...(includeProfile ? { avatarUrl: profile?.avatarUrl ?? null } : {}),
      },
      scopes: verified.scopes,
    },
    200,
    extra,
  );
}

async function handleMeUpdate(request: Request, env: AuthEnv): Promise<Response> {
  const auth = await requireOwnerSession(env, request);
  if ("error" in auth) return auth.error;
  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const name = sanitizeAccountName(body.name);
  if (!name) return json({ error: "name must be 1–40 characters" }, 400);
  const userId = auth.verified.parsed.userId;
  await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, userId).run();
  const row = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; email: string | null; name: string }>();
  return json({
    user: {
      id: userId,
      email: row?.email ?? null,
      name: row?.name ?? name,
    },
  });
}

async function handleLogout(request: Request, env: AuthEnv): Promise<Response> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403);
  const parsed = extractTokenFromRequest(request, false);
  if (parsed) {
    const secretHash = await sha256Hex(parsed.secret);
    await callUserLeafInternal(env, parsed.userId, "/_internal/revoke", { secretHash });
  }
  const headers = new Headers({
    ...CORS_HEADERS,
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  for (const cookie of clearSessionCookieHeaders(request.url)) {
    headers.append("set-cookie", cookie);
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}

const STATE_RE = /^[A-Za-z0-9_.:~+/=-]{1,512}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9_.~-]{43,128}$/;

function buildRedirectUrl(redirectUri: string, params: Record<string, string>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export function oauthMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES],
    client_id_metadata_document_supported: true,
  };
}

/**
 * RFC 9728 OAuth 2.0 Protected Resource Metadata (required by MCP Authorization Spec).
 */
export function oauthProtectedResourceMetadata(origin: string, resourcePath = "/mcp") {
  return {
    resource: `${origin}${resourcePath}`,
    authorization_servers: [origin],
    scopes_supported: ["leaf:read", "leaf:propose", "leaf:write"],
    bearer_methods_supported: ["header"],
    resource_documentation: "https://interleaf.bible/docs/automate/agents",
  };
}

/**
 * Stateless RFC 7591 Dynamic Client Registration for MCP & public PKCE clients.
 * Derives a deterministic `client_id` directly from validated `redirect_uris`
 * with zero D1 writes and zero unauthenticated database bloat.
 */
async function handleOAuthRegister(request: Request, nowMs: number): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "Expected JSON object body" }, 400);
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return json({ error: "invalid_client_metadata", error_description: "Expected JSON object body" }, 400);
  }
  const body = rawBody as Record<string, unknown>;
  const rawRedirects = body.redirect_uris;
  if (!Array.isArray(rawRedirects) || rawRedirects.length === 0 || rawRedirects.length > 10) {
    return json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris must be a non-empty array of up to 10 URIs" },
      400,
    );
  }
  const redirectUris = rawRedirects
    .filter((u): u is string => typeof u === "string")
    .map((u) => u.trim())
    .filter(Boolean);
  if (redirectUris.length !== rawRedirects.length) {
    return json({ error: "invalid_redirect_uri", error_description: "Every redirect_uri must be a string" }, 400);
  }

  const rawName = typeof body.client_name === "string" ? body.client_name.trim().slice(0, 80) : "";
  const slug =
    rawName
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "local";

  let derivedClientId = "";
  for (const uri of redirectUris) {
    if (uri.startsWith("cursor://anysphere.cursor-retrieval/")) {
      const candidate = "mcp:cursor";
      if (derivedClientId && derivedClientId !== candidate) {
        return json({ error: "invalid_redirect_uri", error_description: "All redirect_uris must share one origin" }, 400);
      }
      derivedClientId = candidate;
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      return json({ error: "invalid_redirect_uri", error_description: `Invalid URI: ${uri}` }, 400);
    }
    if (parsed.username || parsed.password || parsed.hash) {
      return json({ error: "invalid_redirect_uri", error_description: "Credentials or fragments are not allowed" }, 400);
    }
    let candidate = "";
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    ) {
      candidate = `mcp:${slug}`;
    } else if (parsed.protocol === "https:") {
      candidate = parsed.origin;
    } else {
      return json(
        { error: "invalid_redirect_uri", error_description: "redirect_uri must be HTTPS or RFC 8252 loopback HTTP" },
        400,
      );
    }
    if (!validateOAuthClient(candidate, uri)) {
      return json({ error: "invalid_redirect_uri", error_description: `Disallowed redirect_uri: ${uri}` }, 400);
    }
    if (derivedClientId && derivedClientId !== candidate) {
      return json({ error: "invalid_redirect_uri", error_description: "All redirect_uris must share one origin" }, 400);
    }
    derivedClientId = candidate;
  }

  return json(
    {
      client_id: derivedClientId,
      client_name: rawName || derivedClientId,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(nowMs / 1000),
    },
    201,
  );
}

async function handleAuthorizeGet(request: Request, env: AuthEnv, url: URL): Promise<Response> {
  const accept = request.headers.get("accept") ?? "";
  const wantsJson = accept.includes("application/json");
  const clientId = url.searchParams.get("client_id") ?? "";
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const responseType = url.searchParams.get("response_type") ?? "";
  const scopeRaw = url.searchParams.get("scope") ?? "read";
  const codeChallenge = url.searchParams.get("code_challenge") ?? "";
  const challengeMethod = url.searchParams.get("code_challenge_method") ?? "";
  const state = url.searchParams.get("state") ?? "";

  const client = validateOAuthClient(clientId, redirectUri);
  const scopes = parseScopes(scopeRaw);
  const brand = isRouteBibleAccountHost(url.hostname) ? "route.bible" : "Interleaf";
  const themeCookie = readCookie(request.headers.get("cookie"), "rb_theme");
  const theme = themeCookie === "light" || themeCookie === "dark" ? themeCookie : null;

  let errorCode = "";
  let errorDesc = "";
  if (!client) {
    errorCode = "invalid_client";
    errorDesc = "disallowed client_id or redirect_uri";
  } else if (responseType !== "code") {
    errorCode = "unsupported_response_type";
    errorDesc = "response_type must be code";
  } else if (!scopes) {
    errorCode = "invalid_scope";
    errorDesc = "one or more scopes are unrecognized";
  } else if (challengeMethod !== "S256" || !CHALLENGE_RE.test(codeChallenge)) {
    errorCode = "invalid_request";
    errorDesc = "PKCE S256 code_challenge required";
  } else if (!STATE_RE.test(state)) {
    errorCode = "invalid_request";
    errorDesc = "state must be 8..128 [A-Za-z0-9_.-] chars";
  }

  if (errorCode) {
    if (wantsJson) return json({ error: errorCode, error_description: errorDesc }, 400);
    return renderOAuthConsentHtml({ brand, valid: false, errorDetail: errorDesc, theme });
  }

  if (wantsJson) {
    return json({ client, client_id: clientId, redirect_uri: redirectUri, scopes, state });
  }

  let initialUser: {
    id: string;
    name?: string | null;
    email?: string | null;
    avatarUrl?: string | null;
  } | null = null;
  if (readCookie(request.headers.get("cookie"), "selah_session")) {
    try {
      const [verified, profile] = await Promise.all([
        verifyBearerOrCookie(env, request),
        fetchRouteBibleProfileIdentity(env, request),
      ]);
      if (verified && verified.scopes.includes("*")) {
        const row = await env.DB.prepare("SELECT id, name, email FROM users WHERE id = ?")
          .bind(verified.parsed.userId)
          .first<{ id: string; name: string | null; email: string | null }>();
        if (profile?.displayName && profile.displayName !== row?.name) {
          await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?")
            .bind(profile.displayName, verified.parsed.userId)
            .run()
            .catch(() => {});
        }
        initialUser = {
          id: verified.parsed.userId,
          name: profile?.displayName ?? row?.name ?? null,
          email: row?.email ?? null,
          avatarUrl: profile?.avatarUrl ?? null,
        };
      }
    } catch {
      initialUser = null;
    }
  }

  return renderOAuthConsentHtml({
    brand,
    valid: true,
    client: client!,
    clientId,
    redirectUri,
    scopes: scopes!,
    codeChallenge,
    codeChallengeMethod: challengeMethod,
    state,
    appleClientId: env.APPLE_CLIENT_ID || null,
    googleConfigured: googleOAuthConfigured(env),
    emailConfigured: emailDeliveryConfigured(env),
    theme,
    initialUser,
  });
}

async function handleAuthorizePost(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403);
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401);
  if (!verified.scopes.includes("*")) return json({ error: "owner session required" }, 403);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const clientId = String(body.client_id ?? "");
  const redirectUri = String(body.redirect_uri ?? "");
  const codeChallenge = String(body.code_challenge ?? "");
  const challengeMethod = String(body.code_challenge_method ?? "");
  const state = String(body.state ?? "");
  const approve = Boolean(body.approve);

  const client = validateOAuthClient(clientId, redirectUri);
  if (!client) return json({ error: "invalid_client" }, 403);
  const scopes = parseScopes(body.scope ?? "read");
  if (!scopes) return json({ error: "invalid_scope" }, 400);
  if (challengeMethod !== "S256" || !CHALLENGE_RE.test(codeChallenge)) {
    return json({ error: "invalid_request", error_description: "PKCE S256 required" }, 400);
  }
  if (!STATE_RE.test(state)) {
    return json({ error: "invalid_request", error_description: "invalid state" }, 400);
  }

  if (!approve) {
    return json({
      redirect_to: buildRedirectUrl(redirectUri, { error: "access_denied", state }),
    });
  }

  const code = newSecret();
  const codeHash = await sha256Hex(code);
  await env.DB.prepare(
    `INSERT INTO oauth_codes (code_hash, user_id, client_id, redirect_uri, scopes, code_challenge, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      codeHash,
      verified.parsed.userId,
      clientId,
      redirectUri,
      scopes.join(" "),
      codeChallenge,
      nowMs + OAUTH_CODE_TTL_MS,
      nowMs,
    )
    .run();

  return json({ redirect_to: buildRedirectUrl(redirectUri, { code, state }) });
}

async function parseJsonOrForm(request: Request): Promise<Record<string, string> | null> {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  const text = await request.text();
  if (!text) return {};
  if (ct.includes("application/x-www-form-urlencoded")) {
    const out: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(text)) out[k] = v;
    return out;
  }
  try {
    const obj = JSON.parse(text);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = String(v);
    return out;
  } catch {
    return null;
  }
}

async function handleOAuthToken(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const body = await parseJsonOrForm(request);
  if (!body) return json({ error: "invalid_request" }, 400);

  if (body.grant_type === "refresh_token") {
    const parsedRefresh = parseRefreshToken(body.refresh_token);
    const clientId = (body.client_id ?? "").trim();
    if (!parsedRefresh || !clientId) {
      return json({ error: "invalid_grant" }, 400);
    }
    const refreshHash = await sha256Hex(parsedRefresh.secret);
    const nextToken = makeToken(parsedRefresh.userId);
    const nextRefresh = makeRefreshToken(parsedRefresh.userId);
    const [nextSecretHash, nextRefreshHash] = await Promise.all([
      sha256Hex(nextToken.secret),
      sha256Hex(nextRefresh.secret),
    ]);
    const [rotRes, userRow] = await Promise.all([
      callUserLeafInternal(env, parsedRefresh.userId, "/_internal/refresh", {
        clientId,
        refreshHash,
        nextSecretHash,
        nextRefreshHash,
        ttlSec: OAUTH_GRANT_TTL_SEC,
        refreshTtlSec: OAUTH_REFRESH_TTL_SEC,
      }),
      env.DB.prepare("SELECT name FROM users WHERE id = ?")
        .bind(parsedRefresh.userId)
        .first<{ name: string | null }>(),
    ]);
    if (!rotRes.ok) return json({ error: "invalid_grant" }, 400);
    const rot = (await rotRes.json()) as {
      scopes: string;
      library?: { id: string; name: string };
    };
    const accountName = userRow?.name?.trim() || rot.library?.name?.trim() || "Personal";
    return json({
      access_token: nextToken.raw,
      refresh_token: nextRefresh.raw,
      token_type: "Bearer",
      expires_in: OAUTH_GRANT_TTL_SEC,
      scope: rot.scopes,
      user: { id: parsedRefresh.userId, name: accountName },
    });
  }

  if (body.grant_type !== "authorization_code") {
    return json({ error: "unsupported_grant_type" }, 400);
  }

  const ipLimit = await bumpRateLimit(
    env.DB,
    `oauth_token_ip:${clientIp(request)}`,
    OAUTH_TOKEN_PER_IP_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "temporarily_unavailable" }, 429);

  const { code = "", redirect_uri = "", client_id = "", code_verifier = "" } = body;
  if (!code || !redirect_uri || !client_id || !VERIFIER_RE.test(code_verifier)) {
    return json({ error: "invalid_request" }, 400);
  }
  const codeHash = await sha256Hex(code);
  const row = await env.DB.prepare(
    "DELETE FROM oauth_codes WHERE code_hash = ? RETURNING user_id, client_id, redirect_uri, scopes, code_challenge, expires_at",
  )
    .bind(codeHash)
    .first<{
      user_id: string;
      client_id: string;
      redirect_uri: string;
      scopes: string;
      code_challenge: string;
      expires_at: number;
    }>();

  if (
    !row ||
    row.expires_at <= nowMs ||
    row.client_id !== client_id ||
    row.redirect_uri !== redirect_uri
  ) {
    return json({ error: "invalid_grant" }, 400);
  }
  const verifierChallenge = await sha256B64u(code_verifier);
  if (verifierChallenge !== row.code_challenge) {
    return json({ error: "invalid_grant" }, 400);
  }

  const token = makeToken(row.user_id);
  const refreshToken = makeRefreshToken(row.user_id);
  const [secretHash, refreshHash] = await Promise.all([
    sha256Hex(token.secret),
    sha256Hex(refreshToken.secret),
  ]);
  const userRow = await env.DB.prepare("SELECT name FROM users WHERE id = ?")
    .bind(row.user_id)
    .first<{ name: string }>();

  const regRes = await callUserLeafInternal(env, row.user_id, "/_internal/tokens", {
    name: userRow?.name ?? "Personal",
    secretHash,
    refreshHash,
    scopes: row.scopes.split(" ").filter(Boolean),
    clientId: row.client_id,
    ttlSec: OAUTH_GRANT_TTL_SEC,
    refreshTtlSec: OAUTH_REFRESH_TTL_SEC,
  });
  const reg = (await regRes.json()) as { library?: { id: string; name: string } };
  const accountName = userRow?.name?.trim() || reg.library?.name?.trim() || "Personal";

  return json({
    access_token: token.raw,
    refresh_token: refreshToken.raw,
    token_type: "Bearer",
    expires_in: OAUTH_GRANT_TTL_SEC,
    scope: row.scopes,
    user: { id: row.user_id, name: accountName },
  });
}

async function handleOAuthRevoke(request: Request, env: AuthEnv): Promise<Response> {
  let parsedAccess = extractTokenFromRequest(request, false);
  let parsedRefresh: ReturnType<typeof parseRefreshToken> = null;
  if (!parsedAccess) {
    const body = await parseJsonOrForm(request);
    if (body?.token) {
      parsedAccess = parseToken(body.token);
      if (!parsedAccess) parsedRefresh = parseRefreshToken(body.token);
    }
  }
  if (parsedAccess) {
    const secretHash = await sha256Hex(parsedAccess.secret);
    await callUserLeafInternal(env, parsedAccess.userId, "/_internal/revoke", { secretHash });
  } else if (parsedRefresh) {
    const refreshHash = await sha256Hex(parsedRefresh.secret);
    await callUserLeafInternal(env, parsedRefresh.userId, "/_internal/revoke", { refreshHash });
  }
  return json({});
}

const SSH_FP_RE = /^SHA256:[A-Za-z0-9+/=_-]{32,64}$/;
const HANDOFF_CODE_RE = /^h1_[A-Za-z0-9_-]{16,48}$/;

function sanitizeSshKeyLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 64);
}

function isAuthorizedConnectCaller(
  verified: NonNullable<Awaited<ReturnType<typeof verifyBearerOrCookie>>>,
): boolean {
  if (verified.scopes.includes("*")) return true;
  return (
    verified.clientId === "interleaf" &&
    (verified.scopes.includes("leaf:write") || verified.scopes.includes("write"))
  );
}

function isSshGatewayAuthorized(request: Request, env: AuthEnv): boolean {
  const expected = (env.SSH_GATEWAY_SECRET ?? "").trim();
  if (!expected) return false;
  const got = (request.headers.get("x-interleaf-ssh-secret") ?? "").trim();
  if (!got) return false;
  return timingSafeEqualStr(got, expected);
}

function sshClientIdForFp(fp: string): string {
  return `ssh:${fp}`;
}

function formatSshCommand(user: string | null, rawHost: string): string {
  const host = rawHost.trim();
  const colonIdx = host.lastIndexOf(":");
  const hasPort = colonIdx > 0 && /^\d+$/.test(host.slice(colonIdx + 1)) && !host.includes("]");
  const hostOnly = hasPort ? host.slice(0, colonIdx) : host;
  const portFlag = hasPort ? `-p ${host.slice(colonIdx + 1)} ` : "";
  const target = user ? `${user}@${hostOnly}` : hostOnly;
  return `ssh ${portFlag}${target}`;
}

async function handleHandoffCreate(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403);
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401);
  if (!isAuthorizedConnectCaller(verified)) {
    return json({ error: "first-party interleaf or owner session required" }, 403);
  }
  const userId = verified.parsed.userId;
  const limit = await bumpRateLimit(
    env.DB,
    `handoff_create:${userId}`,
    HANDOFF_CREATE_PER_USER_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!limit.ok) return json({ error: "too many connect links created; try again later" }, 429);

  // Never escalate scope: owner `*` stays `*`; first-party reader stays `read leaf:write`.
  const grantedScope = verified.scopes.includes("*") ? "*" : "read leaf:write";
  const code = `h1_${b64uEncode(crypto.getRandomValues(new Uint8Array(16)))}`;
  const secretHash = await sha256Hex(code);
  const id = `ho_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
  const expiresAt = nowMs + HANDOFF_TTL_MS;

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at)
     VALUES (?, 'connect_handoff', ?, ?, ?, 0, ?, ?)`,
  )
    .bind(id, grantedScope, secretHash, userId, expiresAt, nowMs)
    .run();

  const reqOrigin = request.headers.get("origin")?.trim() || new URL(request.url).origin;
  const cleanOrigin = reqOrigin.replace(/\/+$/, "");
  const sshHost = (env.SSH_HOST ?? "").trim() || null;

  return json({
    code,
    expiresAt,
    ttlSeconds: Math.floor(HANDOFF_TTL_MS / 1000),
    signInUrl: `${cleanOrigin}/auth/handoff#${code}`,
    terminalCommand: `sh -c "$(curl -fsSL ${cleanOrigin}/sh)" -- ${code}`,
    sshHost,
    sshCommand: sshHost ? formatSshCommand(code, sshHost) : null,
  });
}

async function consumeHandoffChallenge(
  env: AuthEnv,
  code: string,
  nowMs: number,
): Promise<{ userId: string; scope: string } | null> {
  if (!HANDOFF_CODE_RE.test(code)) return null;
  const secretHash = await sha256Hex(code);
  const row = await env.DB.prepare(
    `DELETE FROM auth_challenges
     WHERE kind = 'connect_handoff' AND secret_hash = ?
     RETURNING user_id, target, expires_at`,
  )
    .bind(secretHash)
    .first<{ user_id: string | null; target: string | null; expires_at: number }>();
  if (!row || !row.user_id || row.expires_at <= nowMs) return null;
  return { userId: row.user_id, scope: row.target ?? "read leaf:write" };
}

async function handleHandoffRedeemBrowser(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  const ipLimit = await bumpRateLimit(
    env.DB,
    `handoff_redeem_ip:${clientIp(request)}`,
    HANDOFF_REDEEM_PER_IP_MAX,
    AUTH_IP_WINDOW_MS,
    nowMs,
  );
  if (!ipLimit.ok) return json({ error: "too many sign-in attempts" }, 429);

  let body: Record<string, unknown> = {};
  try {
    const t = await request.text();
    if (t) body = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const consumed = await consumeHandoffChallenge(env, code, nowMs);
  if (!consumed) {
    return json({ error: "Sign-in link is invalid, expired, or already used." }, 401);
  }

  const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(consumed.userId)
    .first<{ id: string; email: string | null; name: string }>();
  if (!user) return json({ error: "account not found" }, 404);

  const grantToken = makeToken(user.id);
  const refreshToken = makeRefreshToken(user.id);
  const grantSecretHash = await sha256Hex(grantToken.secret);
  const refreshHash = await sha256Hex(refreshToken.secret);
  const regRes = await callUserLeafInternal(env, user.id, "/_internal/tokens", {
    name: user.name,
    secretHash: grantSecretHash,
    refreshHash,
    scopes: ["read", "leaf:write"],
    clientId: "interleaf",
    ttlSec: OAUTH_GRANT_TTL_SEC,
    refreshTtlSec: OAUTH_REFRESH_TTL_SEC,
  });
  const reg = (await regRes.json()) as { library?: { id: string; name: string } };
  const accountName = user.name?.trim() || reg.library?.name?.trim() || "Personal";

  const headers = new Headers({
    ...CORS_HEADERS,
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  if (consumed.scope === "*") {
    const ownerSess = await issueSession(env, request, { ...user, name: accountName });
    for (const cookie of ownerSess.cookies) {
      headers.append("set-cookie", cookie);
    }
  }

  return new Response(
    JSON.stringify({
      access_token: grantToken.raw,
      refresh_token: refreshToken.raw,
      expires_in: OAUTH_GRANT_TTL_SEC,
      scope: "read leaf:write",
      user: { id: user.id, email: user.email, name: accountName },
    }),
    { status: 200, headers },
  );
}

async function mintSshSessionToken(
  env: AuthEnv,
  user: { id: string; name: string },
  clientId: string,
): Promise<{ token: string; expiresIn: number; userName: string }> {
  const tok = makeToken(user.id);
  const secretHash = await sha256Hex(tok.secret);
  const regRes = await callUserLeafInternal(env, user.id, "/_internal/tokens", {
    name: user.name,
    secretHash,
    scopes: ["leaf:read", "leaf:write"],
    clientId,
    ttlSec: SSH_SESSION_TTL_SEC,
  });
  const reg = (await regRes.json()) as { library?: { id: string; name: string } };
  return {
    token: tok.raw,
    expiresIn: SSH_SESSION_TTL_SEC,
    userName: user.name?.trim() || reg.library?.name?.trim() || "Personal",
  };
}

async function handleHandoffRedeemSsh(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  if (!isSshGatewayAuthorized(request, env)) {
    return json({ error: "unauthorized gateway" }, 401);
  }
  let body: Record<string, unknown> = {};
  try {
    const t = await request.text();
    if (t) body = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const fp = typeof body.pubkey_fp === "string" ? body.pubkey_fp.trim() : "";
  const label = sanitizeSshKeyLabel(body.label);

  if (fp && !SSH_FP_RE.test(fp)) {
    return json({ error: "invalid pubkey_fp" }, 400);
  }
  const consumed = await consumeHandoffChallenge(env, code, nowMs);
  if (!consumed) {
    return json({ error: "invalid or expired handoff code" }, 401);
  }

  const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(consumed.userId)
    .first<{ id: string; email: string | null; name: string }>();
  if (!user) return json({ error: "account not found" }, 404);

  let boundKey = false;
  let clientId = `ssh:ephemeral:${b64uEncode(crypto.getRandomValues(new Uint8Array(6)))}`;
  if (fp) {
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM ssh_keys WHERE user_id = ?")
      .bind(user.id)
      .first<{ n: number }>();
    const existing = await env.DB.prepare("SELECT user_id FROM ssh_keys WHERE fp = ?")
      .bind(fp)
      .first<{ user_id: string }>();
    if (existing && existing.user_id !== user.id) {
      return json({ error: "SSH key is already linked to another account" }, 409);
    }
    if (!existing && (countRow?.n ?? 0) >= SSH_MAX_KEYS_PER_USER) {
      return json({ error: "maximum linked SSH keys reached" }, 400);
    }
    await env.DB.prepare(
      `INSERT INTO ssh_keys (fp, user_id, label, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(fp) DO UPDATE SET
         label = CASE WHEN excluded.label != '' THEN excluded.label ELSE ssh_keys.label END,
         last_used_at = excluded.last_used_at`,
    )
      .bind(fp, user.id, label || "SSH key", nowMs, nowMs)
      .run();
    boundKey = true;
    clientId = sshClientIdForFp(fp);
  }

  const minted = await mintSshSessionToken(env, user, clientId);
  return json({
    token: minted.token,
    expires_in: minted.expiresIn,
    bound_key: boundKey,
    user: { id: user.id, name: minted.userName },
  });
}

async function handleSshLookup(
  request: Request,
  env: AuthEnv,
  nowMs: number,
): Promise<Response> {
  if (!isSshGatewayAuthorized(request, env)) {
    return json({ error: "unauthorized gateway" }, 401);
  }
  let body: Record<string, unknown> = {};
  try {
    const t = await request.text();
    if (t) body = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const fp = typeof body.pubkey_fp === "string" ? body.pubkey_fp.trim() : "";
  if (!SSH_FP_RE.test(fp)) return json({ error: "invalid pubkey_fp" }, 400);

  const row = await env.DB.prepare("SELECT user_id, label FROM ssh_keys WHERE fp = ?")
    .bind(fp)
    .first<{ user_id: string; label: string }>();
  if (!row) return json({ error: "unknown ssh key" }, 404);

  const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(row.user_id)
    .first<{ id: string; email: string | null; name: string }>();
  if (!user) return json({ error: "account not found" }, 404);

  await env.DB.prepare("UPDATE ssh_keys SET last_used_at = ? WHERE fp = ?")
    .bind(nowMs, fp)
    .run();
  const minted = await mintSshSessionToken(env, user, sshClientIdForFp(fp));
  return json({
    token: minted.token,
    expires_in: minted.expiresIn,
    label: row.label,
    user: { id: user.id, name: minted.userName },
  });
}

async function handleSshKeysList(request: Request, env: AuthEnv): Promise<Response> {
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401);
  if (!isAuthorizedConnectCaller(verified)) {
    return json({ error: "first-party interleaf or owner session required" }, 403);
  }
  const rows = await env.DB.prepare(
    "SELECT fp, label, created_at, last_used_at FROM ssh_keys WHERE user_id = ? ORDER BY created_at DESC",
  )
    .bind(verified.parsed.userId)
    .all<{ fp: string; label: string; created_at: number; last_used_at: number | null }>();
  return json({
    sshHost: (env.SSH_HOST ?? "").trim() || null,
    keys: (rows.results ?? []).map((r) => ({
      fp: r.fp,
      label: r.label || "SSH key",
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    })),
  });
}

async function handleSshKeyRevoke(
  request: Request,
  env: AuthEnv,
  rawFp: string,
): Promise<Response> {
  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403);
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401);
  if (!isAuthorizedConnectCaller(verified)) {
    return json({ error: "first-party interleaf or owner session required" }, 403);
  }
  let fp = "";
  try {
    fp = decodeURIComponent(rawFp).trim();
  } catch {
    return json({ error: "invalid fingerprint" }, 400);
  }
  if (!SSH_FP_RE.test(fp)) return json({ error: "invalid fingerprint" }, 400);

  await env.DB.prepare("DELETE FROM ssh_keys WHERE fp = ? AND user_id = ?")
    .bind(fp, verified.parsed.userId)
    .run();
  await callUserLeafInternal(env, verified.parsed.userId, "/_internal/revoke", {
    clientId: sshClientIdForFp(fp),
  });
  return json({ revoked: true, fp });
}

export async function handleAuthAndOAuth(
  request: Request,
  env: AuthEnv,
): Promise<Response | null> {
  const res = await dispatchAuthAndOAuth(request, env);
  return res ? withRequestCors(res, request) : null;
}

async function dispatchAuthAndOAuth(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const nowMs = env.now ? env.now() : Date.now();

  if (
    method === "OPTIONS" &&
    (path.startsWith("/auth/") ||
      path.startsWith("/oauth/") ||
      path === "/.well-known/oauth-authorization-server" ||
      path === "/.well-known/oauth-protected-resource" ||
      path === "/.well-known/oauth-protected-resource/mcp" ||
      path === "/connect")
  ) {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }
  if (
    path === "/.well-known/oauth-authorization-server" &&
    (method === "GET" || method === "HEAD")
  ) {
    return json(oauthMetadata(url.origin));
  }
  if (
    (path === "/.well-known/oauth-protected-resource" ||
      path === "/.well-known/oauth-protected-resource/mcp") &&
    (method === "GET" || method === "HEAD")
  ) {
    return json(oauthProtectedResourceMetadata(url.origin, "/mcp"));
  }
  if (path === "/oauth/register" && method === "POST") return handleOAuthRegister(request, nowMs);
  if ((path === "/oauth/authorize" || path === "/connect") && (method === "GET" || method === "HEAD")) {
    return handleAuthorizeGet(request, env, url);
  }
  if (path === "/oauth/authorize" && method === "POST") return handleAuthorizePost(request, env, nowMs);
  if (path === "/oauth/token" && method === "POST") return handleOAuthToken(request, env, nowMs);
  if (path === "/oauth/revoke" && method === "POST") return handleOAuthRevoke(request, env);

  if (path === "/auth/passkey/register/options" && method === "POST") {
    return handlePasskeyRegisterOptions(request, env, nowMs);
  }
  if (path === "/auth/passkey/register/verify" && method === "POST") {
    return handlePasskeyRegisterVerify(request, env, nowMs);
  }
  if (path === "/auth/passkey/login/options" && method === "POST") {
    return handlePasskeyLoginOptions(request, env, nowMs);
  }
  if (path === "/auth/passkey/login/verify" && method === "POST") {
    return handlePasskeyLoginVerify(request, env, nowMs);
  }
  if (path === "/auth/email/send" && method === "POST") return handleEmailSend(request, env, nowMs);
  if (path === "/auth/email/verify" && method === "POST") {
    return handleEmailVerify(request, env, nowMs);
  }
  if (path === "/auth/apple" && method === "POST") return handleAppleAuth(request, env, nowMs);
  const googleDeps = {
    bumpRateLimit,
    clientIp,
    verifyBearerOrCookie,
    issueSession,
    authIpWindowMs: AUTH_IP_WINDOW_MS,
  };
  if (path === "/auth/google" && method === "POST") {
    return handleGoogleIdTokenAuth(request, env, nowMs, googleDeps);
  }
  if (path === "/auth/google/start" && method === "GET") {
    return handleGoogleOAuthStart(request, env, nowMs, googleDeps);
  }
  if (path === "/auth/google/callback" && method === "GET") {
    return handleGoogleOAuthCallback(request, env, nowMs, googleDeps);
  }
  if (path === "/auth/me" && method === "GET") return handleMe(request, env);
  if (path === "/auth/me" && method === "PATCH") return handleMeUpdate(request, env);
  if (path === "/auth/logout" && method === "POST") return handleLogout(request, env);
  if (path === "/auth/methods" && method === "GET") return handleMethodsGet(request, env);
  if (path === "/auth/methods" && method === "DELETE") return handleMethodsRemove(request, env);
  if (path === "/auth/methods/remove" && method === "POST") {
    return handleMethodsRemove(request, env);
  }
  if (path === "/auth/methods/rename" && method === "POST") {
    return handleMethodsRename(request, env);
  }
  if (path === "/auth/handoff" && method === "POST") {
    return handleHandoffCreate(request, env, nowMs);
  }
  if (path === "/auth/handoff/redeem" && method === "POST") {
    return handleHandoffRedeemBrowser(request, env, nowMs);
  }
  if (path === "/auth/handoff/redeem-ssh" && method === "POST") {
    return handleHandoffRedeemSsh(request, env, nowMs);
  }
  if (path === "/auth/ssh/lookup" && method === "POST") {
    return handleSshLookup(request, env, nowMs);
  }
  if (path === "/auth/ssh/keys" && method === "GET") {
    return handleSshKeysList(request, env);
  }
  if (path.startsWith("/auth/ssh/keys/") && method === "DELETE") {
    return handleSshKeyRevoke(request, env, path.slice("/auth/ssh/keys/".length));
  }

  return null;
}
