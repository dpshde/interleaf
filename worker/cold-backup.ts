/**
 * Automatic GitHub Cold-Storage Backup engine for `UserLeafDO.alarm()`.
 *
 * - Encrypts the user's GitHub OAuth / fine-grained token at rest in SQLite (`leaf_meta`)
 *   using AES-256-GCM derived from `env.BACKUP_ENCRYPTION_KEY`.
 * - Debounces backups via Cloudflare Durable Object Alarms (`5m` idle, `30m` max wait) so
 *   every edit from `route.bible`, `/schedule`, Interleaf web, or iOS is backed up to Git
 *   automatically — even after every browser tab closes — with zero commit spam.
 * - Uses Rust WASM 3-way semantic merge (`mergeLeafForSyncWasm`) + canonical formatting
 *   (`canonicalizeDocumentWasm`) so external Git/CLI/Obsidian edits are never clobbered.
 */

import { b64uDecode, b64uEncode, sha256Bytes } from "./auth/clients";
import {
  canonicalizeDocumentWasm,
  formatDocumentWasm,
  mergeLeafForSyncWasm,
  parseDocumentWasm,
} from "./wasm";

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";

export const COLD_BACKUP_DEBOUNCE_MS = 5 * 60_000;
export const COLD_BACKUP_MAX_WAIT_MS = 30 * 60_000;
const RETRY_BACKOFFS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

export const COLD_BACKUP_META_KEY = "cold_backup_v1";

export interface ColdBackupEnv {
  BACKUP_ENCRYPTION_KEY?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

export interface StoredColdBackupRecord {
  owner: string;
  repo: string;
  branch: string;
  path: string;
  login: string | null;
  encryptedToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: number | null;
  dirty: boolean;
  dirtySince: number | null;
  lastRevBackedUp: number;
  lastBackedUpAt: number | null;
  lastCommitSha: string | null;
  lastRemoteSha: string | null;
  lastBackedUpSource: string | null;
  nextBackupAt: number | null;
  lastError: string | null;
  retryCount: number;
}

export interface ColdBackupStatus {
  configured: boolean;
  connected: boolean;
  owner: string | null;
  repo: string | null;
  branch: string;
  path: string;
  login: string | null;
  dirty: boolean;
  lastBackedUpAt: number | null;
  lastCommitSha: string | null;
  nextBackupAt: number | null;
  lastError: string | null;
}

export interface ColdBackupConnectInput {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  login?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: number | null;
  initialMode?: "merge" | "pull" | "push";
}

export interface ColdBackupRunResult {
  ok: boolean;
  action: "backed_up" | "merged" | "pulled" | "unchanged" | "skipped" | "error";
  status: ColdBackupStatus;
  mergedSource?: string;
  commitSha?: string | null;
  error?: string;
}

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

function encodeUtf8Base64(text: string): string {
  const bytes = textEnc.encode(text);
  const CHUNK = 0x8000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let part = "";
    for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j]!);
    bin += part;
  }
  return btoa(bin);
}

function decodeUtf8Base64(b64: string): string {
  const cleaned = b64.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return textDec.decode(bytes);
}

async function importBackupAesKey(secret: string): Promise<CryptoKey> {
  const raw = await sha256Bytes(secret);
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptBackupSecret(plaintext: string, keySecret: string): Promise<string> {
  const key = await importBackupAesKey(keySecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    textEnc.encode(plaintext) as BufferSource,
  );
  return `v1.${b64uEncode(iv)}.${b64uEncode(new Uint8Array(ct))}`;
}

export async function decryptBackupSecret(ciphertext: string, keySecret: string): Promise<string> {
  const parts = ciphertext.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted backup token format.");
  }
  const key = await importBackupAesKey(keySecret);
  const iv = b64uDecode(parts[1]!);
  const data = b64uDecode(parts[2]!);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    data as BufferSource,
  );
  return textDec.decode(plain);
}

export function sanitizeRepoSegment(raw: string): string | null {
  const s = raw.trim();
  return /^[a-zA-Z0-9_.-]{1,100}$/.test(s) ? s : null;
}

export function sanitizeRepoPath(raw: string | undefined): string {
  const cleaned = (raw ?? "study.leaf")
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
  if (!cleaned || cleaned.includes("..")) return "study.leaf";
  return cleaned.slice(0, 200);
}

export function sanitizeBranch(raw: string | undefined): string {
  const s = (raw ?? "main").trim();
  if (!s || s.includes("..") || /\s/.test(s)) return "main";
  return s.slice(0, 120);
}

export function parseStoredColdBackup(raw: string | null): StoredColdBackupRecord | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw) as Partial<StoredColdBackupRecord>;
    if (
      typeof obj.owner !== "string" ||
      typeof obj.repo !== "string" ||
      typeof obj.encryptedToken !== "string"
    ) {
      return null;
    }
    return {
      owner: obj.owner,
      repo: obj.repo,
      branch: sanitizeBranch(obj.branch),
      path: sanitizeRepoPath(obj.path),
      login: typeof obj.login === "string" ? obj.login : null,
      encryptedToken: obj.encryptedToken,
      encryptedRefreshToken:
        typeof obj.encryptedRefreshToken === "string" ? obj.encryptedRefreshToken : null,
      tokenExpiresAt: typeof obj.tokenExpiresAt === "number" ? obj.tokenExpiresAt : null,
      dirty: Boolean(obj.dirty),
      dirtySince: typeof obj.dirtySince === "number" ? obj.dirtySince : null,
      lastRevBackedUp: Number(obj.lastRevBackedUp ?? 0) || 0,
      lastBackedUpAt: typeof obj.lastBackedUpAt === "number" ? obj.lastBackedUpAt : null,
      lastCommitSha: typeof obj.lastCommitSha === "string" ? obj.lastCommitSha : null,
      lastRemoteSha: typeof obj.lastRemoteSha === "string" ? obj.lastRemoteSha : null,
      lastBackedUpSource: typeof obj.lastBackedUpSource === "string" ? obj.lastBackedUpSource : null,
      nextBackupAt: typeof obj.nextBackupAt === "number" ? obj.nextBackupAt : null,
      lastError: typeof obj.lastError === "string" ? obj.lastError : null,
      retryCount: Number(obj.retryCount ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

export function toPublicColdBackupStatus(
  rec: StoredColdBackupRecord | null,
  encryptionConfigured: boolean,
): ColdBackupStatus {
  if (!rec) {
    return {
      configured: encryptionConfigured,
      connected: false,
      owner: null,
      repo: null,
      branch: "main",
      path: "study.leaf",
      login: null,
      dirty: false,
      lastBackedUpAt: null,
      lastCommitSha: null,
      nextBackupAt: null,
      lastError: null,
    };
  }
  return {
    configured: encryptionConfigured,
    connected: true,
    owner: rec.owner,
    repo: rec.repo,
    branch: rec.branch,
    path: rec.path,
    login: rec.login,
    dirty: rec.dirty,
    lastBackedUpAt: rec.lastBackedUpAt,
    lastCommitSha: rec.lastCommitSha,
    nextBackupAt: rec.nextBackupAt,
    lastError: rec.lastError,
  };
}

export function computeNextBackupTime(
  nowMs: number,
  dirtySinceMs: number,
  debounceMs = COLD_BACKUP_DEBOUNCE_MS,
  maxWaitMs = COLD_BACKUP_MAX_WAIT_MS,
): number {
  return Math.min(nowMs + debounceMs, dirtySinceMs + maxWaitMs);
}

function encodePathSegments(filePath: string): string {
  return filePath
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function githubHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": "Interleaf-ColdBackup",
    ...extra,
  };
}

function formatCommitSummary(leafSource: string, path: string): string {
  const parsed = parseDocumentWasm(leafSource);
  let marks = 0;
  let notes = 0;
  let reads = 0;
  let xrefs = 0;
  for (const a of parsed.artifacts) {
    if (a.kind === "mark") marks++;
    else if (a.kind === "note") notes++;
    else if (a.kind === "read") reads++;
    else if (a.kind === "xref" && !a.id.startsWith("chain:")) xrefs++;
  }
  const parts: string[] = [];
  if (marks > 0) parts.push(`${marks} ${marks === 1 ? "mark" : "marks"}`);
  if (notes > 0) parts.push(`${notes} ${notes === 1 ? "note" : "notes"}`);
  if (reads > 0) parts.push(`${reads} read`);
  if (xrefs > 0) parts.push(`${xrefs} ${xrefs === 1 ? "xref" : "xrefs"}`);
  const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  return `Auto-backup ${path}${detail}`;
}

async function fetchRemoteFile(
  rec: StoredColdBackupRecord,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ status: "ok"; content: string; sha: string } | { status: "missing" } | { status: "error"; httpStatus: number; message: string }> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(rec.owner)}/${encodeURIComponent(rec.repo)}/contents/${encodePathSegments(rec.path)}?ref=${encodeURIComponent(rec.branch)}`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (res.status === 404) return { status: "missing" };
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { status: "error", httpStatus: res.status, message: extractGitHubErr(res.status, txt) };
  }
  const data = (await res.json()) as {
    sha?: string;
    content?: string;
    encoding?: string;
  };
  const sha = typeof data.sha === "string" ? data.sha : "";
  if (typeof data.content === "string" && data.encoding === "base64") {
    return { status: "ok", content: decodeUtf8Base64(data.content), sha };
  }
  // Files > 1 MB omit inline base64 content; fetch raw Git blob by SHA
  if (sha) {
    const blobUrl = `${GITHUB_API}/repos/${encodeURIComponent(rec.owner)}/${encodeURIComponent(rec.repo)}/git/blobs/${encodeURIComponent(sha)}`;
    const blobRes = await fetchImpl(blobUrl, { headers: githubHeaders(token) });
    if (!blobRes.ok) {
      const txt = await blobRes.text().catch(() => "");
      return { status: "error", httpStatus: blobRes.status, message: extractGitHubErr(blobRes.status, txt) };
    }
    const blob = (await blobRes.json()) as { content?: string; encoding?: string };
    if (typeof blob.content === "string" && blob.encoding === "base64") {
      return { status: "ok", content: decodeUtf8Base64(blob.content), sha };
    }
  }
  return { status: "error", httpStatus: 500, message: "GitHub returned an unreadable file payload." };
}

async function putRemoteFile(
  rec: StoredColdBackupRecord,
  token: string,
  content: string,
  message: string,
  sha: string | null,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; commitSha: string | null; fileSha: string | null } | { ok: false; httpStatus: number; message: string }> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(rec.owner)}/${encodeURIComponent(rec.repo)}/contents/${encodePathSegments(rec.path)}`;
  const body: Record<string, unknown> = {
    message,
    content: encodeUtf8Base64(content),
    branch: rec.branch,
  };
  if (sha) body.sha = sha;
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: githubHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false, httpStatus: res.status, message: extractGitHubErr(res.status, txt) };
  }
  const data = (await res.json().catch(() => ({}))) as {
    commit?: { sha?: string };
    content?: { sha?: string };
  };
  return {
    ok: true,
    commitSha: data.commit?.sha ?? null,
    fileSha: data.content?.sha ?? null,
  };
}

function extractGitHubErr(status: number, bodyText: string): string {
  let msg = "";
  try {
    const parsed = JSON.parse(bodyText) as { message?: string };
    if (parsed.message) msg = parsed.message;
  } catch {
    // Non-JSON response
  }
  if (status === 401) {
    return "GitHub authorization expired or revoked. Reconnect cold backup.";
  }
  if (status === 403) {
    return msg.toLowerCase().includes("rate limit")
      ? "GitHub API rate limit reached; will retry automatically."
      : "GitHub denied write access to this repository (needs Contents: Read & Write).";
  }
  if (status === 404) {
    return "GitHub repository or branch not found. Verify repository access.";
  }
  return msg ? `GitHub error (${status}): ${msg}` : `GitHub request failed (${status}).`;
}

async function ensureFreshGitHubToken(
  rec: StoredColdBackupRecord,
  env: ColdBackupEnv,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<{ token: string; updatedRecord: StoredColdBackupRecord }> {
  const encKey = env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!encKey) throw new Error("Server backup encryption key is not configured.");

  const accessToken = await decryptBackupSecret(rec.encryptedToken, encKey);
  const needsRefresh =
    rec.encryptedRefreshToken !== null &&
    rec.tokenExpiresAt !== null &&
    nowMs + 5 * 60_000 >= rec.tokenExpiresAt &&
    Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);

  if (!needsRefresh) {
    return { token: accessToken, updatedRecord: rec };
  }

  const refreshToken = await decryptBackupSecret(rec.encryptedRefreshToken!, encKey);
  const form = new URLSearchParams();
  form.set("client_id", env.GITHUB_CLIENT_ID!);
  form.set("client_secret", env.GITHUB_CLIENT_SECRET!);
  form.set("grant_type", "refresh_token");
  form.set("refresh_token", refreshToken);

  const res = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Interleaf-ColdBackup",
    },
    body: form.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!res.ok || !data.access_token) {
    // Fall back to existing token if not strictly expired yet
    if (rec.tokenExpiresAt && nowMs < rec.tokenExpiresAt) {
      return { token: accessToken, updatedRecord: rec };
    }
    throw new Error("GitHub token expired and refresh failed. Reconnect cold backup.");
  }

  const nextEncAccess = await encryptBackupSecret(data.access_token, encKey);
  const nextEncRefresh = data.refresh_token
    ? await encryptBackupSecret(data.refresh_token, encKey)
    : rec.encryptedRefreshToken;
  const nextExpiresAt =
    typeof data.expires_in === "number" ? nowMs + data.expires_in * 1000 : rec.tokenExpiresAt;

  return {
    token: data.access_token,
    updatedRecord: {
      ...rec,
      encryptedToken: nextEncAccess,
      encryptedRefreshToken: nextEncRefresh,
      tokenExpiresAt: nextExpiresAt,
    },
  };
}

function normLeaf(s: string): string {
  return s.replace(/\r\n/g, "\n").trim();
}

function hasLeafArtifacts(s: string): boolean {
  const d = parseDocumentWasm(s);
  return d.artifacts.length > 0 || d.chains.length > 0 || d.rules.length > 0;
}

/**
 * Executes a single automatic cold-backup or pull cycle against GitHub.
 * Handles 3-way semantic merge, canonical formatting, 409 conflict retry,
 * and exponential backoff scheduling on transient failures.
 */
export async function executeColdBackupSync(input: {
  record: StoredColdBackupRecord;
  localSource: string;
  currentRev: number;
  mode: "backup" | "pull" | "connect_merge" | "connect_pull" | "connect_push";
  env: ColdBackupEnv;
  nowMs: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  record: StoredColdBackupRecord;
  result: ColdBackupRunResult;
  retryAfterMs?: number;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const encConfigured = Boolean(input.env.BACKUP_ENCRYPTION_KEY?.trim());
  let rec = { ...input.record };

  const fail = (message: string, transient: boolean): { record: StoredColdBackupRecord; result: ColdBackupRunResult; retryAfterMs?: number } => {
    const nextRetryCount = transient ? rec.retryCount + 1 : rec.retryCount;
    const retryAfterMs =
      transient && nextRetryCount <= RETRY_BACKOFFS_MS.length
        ? RETRY_BACKOFFS_MS[nextRetryCount - 1]
        : undefined;
    const nextRec: StoredColdBackupRecord = {
      ...rec,
      lastError: message,
      retryCount: nextRetryCount,
      nextBackupAt: retryAfterMs ? input.nowMs + retryAfterMs : null,
    };
    return {
      record: nextRec,
      retryAfterMs,
      result: {
        ok: false,
        action: "error",
        status: toPublicColdBackupStatus(nextRec, encConfigured),
        error: message,
      },
    };
  };

  let token: string;
  try {
    const refreshed = await ensureFreshGitHubToken(rec, input.env, input.nowMs, fetchImpl);
    token = refreshed.token;
    rec = refreshed.updatedRecord;
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Could not unlock backup credentials.", false);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let remote: Awaited<ReturnType<typeof fetchRemoteFile>>;
    try {
      remote = await fetchRemoteFile(rec, token, fetchImpl);
    } catch {
      return fail("Network error reaching GitHub; will retry automatically.", true);
    }

    if (remote.status === "error") {
      const transient = remote.httpStatus >= 500 || remote.httpStatus === 429;
      return fail(remote.message, transient);
    }

    // Pure pull mode: pull & merge remote into local `.leaf` without pushing unless needed
    if (input.mode === "pull" || input.mode === "connect_pull") {
      if (remote.status === "missing") {
        const cleanRec: StoredColdBackupRecord = {
          ...rec,
          lastError: null,
          retryCount: 0,
        };
        return {
          record: cleanRec,
          result: {
            ok: true,
            action: "unchanged",
            status: toPublicColdBackupStatus(cleanRec, encConfigured),
          },
        };
      }
      const nextLocal =
        input.mode === "connect_pull"
          ? formatDocumentWasm(remote.content)
          : formatDocumentWasm(
              mergeLeafForSyncWasm(input.localSource, remote.content, rec.lastBackedUpSource).merged,
            );
      const changedLocal = normLeaf(nextLocal) !== normLeaf(input.localSource);
      const cleanRec: StoredColdBackupRecord = {
        ...rec,
        lastRemoteSha: remote.sha,
        lastBackedUpSource: nextLocal,
        lastBackedUpAt: input.nowMs,
        lastError: null,
        retryCount: 0,
        dirty: false,
        dirtySince: null,
        nextBackupAt: null,
        lastRevBackedUp: input.currentRev,
      };
      return {
        record: cleanRec,
        result: {
          ok: true,
          action: changedLocal ? "pulled" : "unchanged",
          status: toPublicColdBackupStatus(cleanRec, encConfigured),
          mergedSource: changedLocal ? nextLocal : undefined,
        },
      };
    }

    // Backup / connect_merge / connect_push:
    let targetSource = input.localSource;
    let mergedFromRemote = false;

    if (remote.status === "ok") {
      const remoteChanged =
        rec.lastRemoteSha !== remote.sha && normLeaf(remote.content) !== normLeaf(input.localSource);
      if (input.mode === "connect_merge" || (input.mode === "backup" && remoteChanged)) {
        // If local is empty header and remote has study content, adopt remote cleanly;
        // otherwise run lossless Rust WASM 3-way (or 2-way union) semantic merge!
        if (!hasLeafArtifacts(input.localSource) && hasLeafArtifacts(remote.content)) {
          targetSource = formatDocumentWasm(remote.content);
          mergedFromRemote = true;
        } else {
          const base = input.mode === "connect_merge" ? null : rec.lastBackedUpSource;
          const m = mergeLeafForSyncWasm(input.localSource, remote.content, base);
          targetSource = formatDocumentWasm(m.merged);
          mergedFromRemote = normLeaf(targetSource) !== normLeaf(input.localSource);
        }
      }
    }

    const canonical = canonicalizeDocumentWasm(targetSource);

    // If remote already has the exact canonical content, zero commit needed!
    if (remote.status === "ok" && normLeaf(remote.content) === normLeaf(canonical)) {
      const cleanRec: StoredColdBackupRecord = {
        ...rec,
        dirty: false,
        dirtySince: null,
        nextBackupAt: null,
        lastRevBackedUp: input.currentRev,
        lastBackedUpAt: input.nowMs,
        lastRemoteSha: remote.sha,
        lastBackedUpSource: canonical,
        lastError: null,
        retryCount: 0,
      };
      return {
        record: cleanRec,
        result: {
          ok: true,
          action: mergedFromRemote ? "merged" : "unchanged",
          status: toPublicColdBackupStatus(cleanRec, encConfigured),
          mergedSource: mergedFromRemote ? canonical : undefined,
        },
      };
    }

    const commitMessage = formatCommitSummary(canonical, rec.path);
    let putRes: Awaited<ReturnType<typeof putRemoteFile>>;
    try {
      putRes = await putRemoteFile(
        rec,
        token,
        canonical,
        commitMessage,
        remote.status === "ok" ? remote.sha : null,
        fetchImpl,
      );
    } catch {
      return fail("Network error committing backup to GitHub; will retry automatically.", true);
    }

    if (!putRes.ok) {
      // Concurrent push on GitHub -> re-fetch & merge once cleanly!
      if (putRes.httpStatus === 409 && attempt === 0) {
        continue;
      }
      const transient = putRes.httpStatus >= 500 || putRes.httpStatus === 429 || putRes.httpStatus === 409;
      return fail(putRes.message, transient);
    }

    const cleanRec: StoredColdBackupRecord = {
      ...rec,
      dirty: false,
      dirtySince: null,
      nextBackupAt: null,
      lastRevBackedUp: input.currentRev,
      lastBackedUpAt: input.nowMs,
      lastCommitSha: putRes.commitSha ?? rec.lastCommitSha,
      lastRemoteSha: putRes.fileSha ?? (remote.status === "ok" ? remote.sha : null),
      lastBackedUpSource: canonical,
      lastError: null,
      retryCount: 0,
    };

    return {
      record: cleanRec,
      result: {
        ok: true,
        action: mergedFromRemote ? "merged" : "backed_up",
        status: toPublicColdBackupStatus(cleanRec, encConfigured),
        mergedSource: mergedFromRemote ? canonical : undefined,
        commitSha: putRes.commitSha,
      },
    };
  }

  return fail("GitHub backup conflicted repeatedly; will retry automatically.", true);
}
