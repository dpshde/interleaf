/**
 * Automatic one-way GitHub Backup engine for `UserLeafDO.alarm()`.
 *
 * - `UserLeafDO` remains the sole primary source of truth for sync across devices.
 * - GitHub integration is exclusively backup-only (DO -> GitHub): edits are never
 *   pulled or merged back from GitHub into `UserLeafDO`.
 * - Encrypts the user's GitHub OAuth token at rest in SQLite (`leaf_meta`)
 *   using AES-256-GCM derived from `env.BACKUP_ENCRYPTION_KEY`.
 * - Debounces incremental commits via Cloudflare Durable Object Alarms (`5m` idle,
 *   `30m` max wait) so edits from Interleaf web, iOS, `route.bible`, CLI, or MCP
 *   are committed automatically with clean semantic commit messages and zero spam.
 */

import { b64uDecode, b64uEncode, sha256Bytes } from "./auth/clients";
import {
  canonicalizeDocumentWasm,
  describeLeafCommitWasm,
  hasSemanticLeafChangesWasm,
} from "./wasm";
import { summarizeDiffHunks, type CompactDiffSummary } from "../src/core/diff-core";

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
}

export interface ColdBackupCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly parentSha: string | null;
  readonly message: string;
  readonly author: string;
  readonly timestampSec: number;
  readonly htmlUrl: string;
  readonly diff?: CompactDiffSummary | null;
}

export interface ColdBackupRunResult {
  ok: boolean;
  action: "backed_up" | "unchanged" | "skipped" | "error";
  status: ColdBackupStatus;
  commitSha?: string | null;
  diff?: CompactDiffSummary | null;
  error?: string;
}

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export function encodeUtf8Base64(text: string): string {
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

export function decodeUtf8Base64(b64: string): string {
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

async function fetchRemoteFile(
  rec: StoredColdBackupRecord,
  token: string,
  fetchImpl: typeof fetch,
  refOverride?: string,
): Promise<{ status: "ok"; content: string; sha: string } | { status: "missing" } | { status: "error"; httpStatus: number; message: string }> {
  const ref = refOverride ?? rec.branch;
  const url = `${GITHUB_API}/repos/${encodeURIComponent(rec.owner)}/${encodeURIComponent(rec.repo)}/contents/${encodePathSegments(rec.path)}?ref=${encodeURIComponent(ref)}`;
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
  const sendPut = async (includeBranch: boolean) => {
    const body: Record<string, unknown> = {
      message,
      content: encodeUtf8Base64(content),
    };
    if (includeBranch && rec.branch) body.branch = rec.branch;
    if (sha) body.sha = sha;
    return fetchImpl(url, {
      method: "PUT",
      headers: githubHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
  };
  let res = await sendPut(true);
  // Brand-new 0-commit GitHub repos reject `branch: "main"` with 404; retry once without `branch`.
  if (res.status === 404 && !sha) {
    res = await sendPut(false);
  }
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

/**
 * Executes a single automatic one-way backup commit from `UserLeafDO` to GitHub.
 *
 * - Never pulls or merges remote GitHub edits back into `UserLeafDO`.
 * - Fetches remote file metadata/content solely to obtain the current blob SHA
 *   required by GitHub's Contents API, skip semantically identical commits, and
 *   generate an accurate incremental semantic commit message.
 * - Retries once on 409 SHA mismatch and schedules exponential backoff on transient errors.
 */
export async function executeColdBackupPush(input: {
  record: StoredColdBackupRecord;
  localSource: string;
  currentRev: number;
  env: ColdBackupEnv;
  nowMs: number;
  customMessage?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{
  record: StoredColdBackupRecord;
  result: ColdBackupRunResult;
  retryAfterMs?: number;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const encConfigured = Boolean(input.env.BACKUP_ENCRYPTION_KEY?.trim());
  let rec = { ...input.record };

  const fail = (
    message: string,
    transient: boolean,
  ): { record: StoredColdBackupRecord; result: ColdBackupRunResult; retryAfterMs?: number } => {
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

  const canonical = canonicalizeDocumentWasm(input.localSource);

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

    const commitInfo = describeLeafCommitWasm(
      remote.status === "ok" ? remote.content : null,
      canonical,
      rec.path,
    );

    // If the backed-up file on GitHub is already semantically identical, skip committing
    // so Git history stays clean without formatting-only churn.
    if (
      remote.status === "ok" &&
      (!hasSemanticLeafChangesWasm(remote.content, canonical) || !commitInfo.hasChanges)
    ) {
      const cleanRec: StoredColdBackupRecord = {
        ...rec,
        dirty: false,
        dirtySince: null,
        nextBackupAt: null,
        lastRevBackedUp: input.currentRev,
        lastBackedUpAt: input.nowMs,
        lastRemoteSha: remote.sha,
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

    const commitMessage = input.customMessage?.trim()
      ? input.customMessage.trim().slice(0, 200)
      : commitInfo.message;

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
      // Stale remote blob SHA -> re-fetch latest SHA once and re-commit DO's authoritative source.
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
      lastError: null,
      retryCount: 0,
    };

    const prevSourceForDiff =
      remote.status === "ok" ? canonicalizeDocumentWasm(remote.content) : "";
    const diff = summarizeDiffHunks(prevSourceForDiff, canonical, 2, 120);

    return {
      record: cleanRec,
      result: {
        ok: true,
        action: "backed_up",
        status: toPublicColdBackupStatus(cleanRec, encConfigured),
        commitSha: putRes.commitSha,
        diff,
      },
    };
  }

  return fail("GitHub backup conflicted repeatedly; will retry automatically.", true);
}

/**
 * Fetches the read-only commit history log for the backed-up `.leaf` file on GitHub.
 */
export async function fetchColdBackupHistory(input: {
  record: StoredColdBackupRecord;
  env: ColdBackupEnv;
  nowMs: number;
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  commits: ColdBackupCommit[];
  record: StoredColdBackupRecord;
  error?: string;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let rec = { ...input.record };
  let token: string;
  try {
    const refreshed = await ensureFreshGitHubToken(rec, input.env, input.nowMs, fetchImpl);
    token = refreshed.token;
    rec = refreshed.updatedRecord;
  } catch (err) {
    return {
      ok: false,
      commits: [],
      record: rec,
      error: err instanceof Error ? err.message : "Could not unlock backup credentials.",
    };
  }

  const perPage = Math.max(1, Math.min(50, input.limit ?? 25));
  const url = `${GITHUB_API}/repos/${encodeURIComponent(rec.owner)}/${encodeURIComponent(rec.repo)}/commits?path=${encodeURIComponent(rec.path)}&sha=${encodeURIComponent(rec.branch)}&per_page=${perPage}`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: githubHeaders(token) });
  } catch {
    return { ok: false, commits: [], record: rec, error: "Network error reading GitHub backup history." };
  }

  if (res.status === 404 || res.status === 409) {
    return { ok: true, commits: [], record: rec };
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false, commits: [], record: rec, error: extractGitHubErr(res.status, txt) };
  }

  const rawList = (await res.json().catch(() => [])) as Array<{
    sha?: string;
    html_url?: string;
    parents?: Array<{ sha?: string }>;
    commit?: {
      message?: string;
      author?: { name?: string; date?: string };
    };
  }>;

  const commits: ColdBackupCommit[] = [];
  for (const item of rawList) {
    if (!item.sha) continue;
    const iso = item.commit?.author?.date;
    const ts = iso ? Math.floor(Date.parse(iso) / 1000) : Math.floor(input.nowMs / 1000);
    commits.push({
      sha: item.sha,
      shortSha: item.sha.slice(0, 7),
      parentSha: item.parents?.[0]?.sha ?? null,
      message: (item.commit?.message ?? "Backup commit").split("\n")[0] ?? "Backup commit",
      author: item.commit?.author?.name ?? rec.login ?? "Interleaf",
      timestampSec: Number.isFinite(ts) ? ts : Math.floor(input.nowMs / 1000),
      htmlUrl: item.html_url ?? `https://github.com/${rec.owner}/${rec.repo}/commit/${item.sha}`,
    });
  }

  return { ok: true, commits, record: rec };
}

const VALID_GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * Fetches read-only before/after `.leaf` snapshots for a single historical backup commit
 * so clients can render inline diffs when expanding a history log entry.
 */
export async function fetchColdBackupCommitDiff(input: {
  record: StoredColdBackupRecord;
  sha: string;
  parentSha?: string | null;
  env: ColdBackupEnv;
  nowMs: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  sha: string;
  diff?: CompactDiffSummary;
  currentSource: string;
  parentSource: string;
  record: StoredColdBackupRecord;
  error?: string;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let rec = { ...input.record };
  const cleanSha = input.sha.trim();
  const cleanParent = input.parentSha?.trim() || null;
  if (!VALID_GIT_SHA_RE.test(cleanSha)) {
    return { ok: false, sha: cleanSha, currentSource: "", parentSource: "", record: rec, error: "Invalid commit SHA." };
  }
  if (cleanParent && !VALID_GIT_SHA_RE.test(cleanParent)) {
    return { ok: false, sha: cleanSha, currentSource: "", parentSource: "", record: rec, error: "Invalid parent commit SHA." };
  }

  let token: string;
  try {
    const refreshed = await ensureFreshGitHubToken(rec, input.env, input.nowMs, fetchImpl);
    token = refreshed.token;
    rec = refreshed.updatedRecord;
  } catch (err) {
    return {
      ok: false,
      sha: cleanSha,
      currentSource: "",
      parentSource: "",
      record: rec,
      error: err instanceof Error ? err.message : "Could not unlock backup credentials.",
    };
  }

  try {
    const [curRes, parentRes] = await Promise.all([
      fetchRemoteFile(rec, token, fetchImpl, cleanSha),
      cleanParent ? fetchRemoteFile(rec, token, fetchImpl, cleanParent) : Promise.resolve({ status: "missing" as const }),
    ]);
    if (curRes.status === "error") {
      return { ok: false, sha: cleanSha, currentSource: "", parentSource: "", record: rec, error: curRes.message };
    }
    if (parentRes.status === "error") {
      return { ok: false, sha: cleanSha, currentSource: "", parentSource: "", record: rec, error: parentRes.message };
    }
    const currentSource = curRes.status === "ok" ? curRes.content : "";
    const parentSource = parentRes.status === "ok" ? parentRes.content : "";
    const curCanon = currentSource ? canonicalizeDocumentWasm(currentSource) : "";
    const parentCanon = parentSource ? canonicalizeDocumentWasm(parentSource) : "";
    const diff = summarizeDiffHunks(parentCanon, curCanon, 2, 120);
    return {
      ok: true,
      sha: cleanSha,
      diff,
      currentSource,
      parentSource,
      record: rec,
    };
  } catch {
    return {
      ok: false,
      sha: cleanSha,
      currentSource: "",
      parentSource: "",
      record: rec,
      error: "Network error loading commit diff from GitHub.",
    };
  }
}

/**
 * Fetches the full `.leaf` source text of a single historical backup commit by SHA
 * so clients can inspect or explicitly restore from any commit.
 */
export async function fetchColdBackupCommitSource(input: {
  record: StoredColdBackupRecord;
  sha: string;
  env: ColdBackupEnv;
  nowMs: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  sha: string;
  source: string;
  record: StoredColdBackupRecord;
  error?: string;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let rec = { ...input.record };
  const cleanSha = input.sha.trim();
  if (!VALID_GIT_SHA_RE.test(cleanSha)) {
    return { ok: false, sha: cleanSha, source: "", record: rec, error: "Invalid commit SHA." };
  }

  let token: string;
  try {
    const refreshed = await ensureFreshGitHubToken(rec, input.env, input.nowMs, fetchImpl);
    token = refreshed.token;
    rec = refreshed.updatedRecord;
  } catch (err) {
    return {
      ok: false,
      sha: cleanSha,
      source: "",
      record: rec,
      error: err instanceof Error ? err.message : "Could not unlock backup credentials.",
    };
  }

  try {
    const res = await fetchRemoteFile(rec, token, fetchImpl, cleanSha);
    if (res.status === "error") {
      return { ok: false, sha: cleanSha, source: "", record: rec, error: res.message };
    }
    if (res.status === "missing") {
      return { ok: false, sha: cleanSha, source: "", record: rec, error: "Backup file not found at that commit." };
    }
    return { ok: true, sha: cleanSha, source: res.content, record: rec };
  } catch {
    return {
      ok: false,
      sha: cleanSha,
      source: "",
      record: rec,
      error: "Network error loading commit snapshot from GitHub.",
    };
  }
}
