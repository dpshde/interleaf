/**
 * Zero-dependency, browser-direct GitHub Sync client for Interleaf.
 *
 * - Talks directly to `https://api.github.com` over browser CORS (zero server database,
 *   zero user files passing through Interleaf's Cloudflare Worker).
 * - Uses conditional `If-None-Match` (ETag) so unchanged polls cost 0 GitHub rate limit.
 * - Falls back to `/git/blobs/{sha}` automatically for 50-year `.leaf` files > 1 MB.
 * - Resolves multi-device `409 Conflict` pushes automatically via 3-way semantic `.leaf` merge.
 * - Supports both Single-Repo GitHub App OAuth (with automatic token refresh) and
 *   zero-server Fine-Grained Personal Access Tokens.
 */

import { mergeLeafForSync } from "./sync-merge";
import { canonicalizeDocument } from "./workspace";

function normLeafText(s: string): string {
  return s.replace(/\r\n/g, "\n").trim();
}

function safeCanonicalizeLeaf(source: string): string {
  try {
    return canonicalizeDocument(source);
  } catch {
    return source;
  }
}

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const OAUTH_STATE_KEY = "interleaf.github.oauth_state.v1";

export type GitHubAuthMode = "app" | "token";

export interface GitHubSyncConfig {
  readonly mode: GitHubAuthMode;
  readonly login: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number | null;
  readonly installationId: number | null;
  readonly remoteSha: string | null;
  readonly etag: string | null;
  readonly lastSyncedAt: number | null;
  readonly baseSource: string | null;
  readonly autoSync?: boolean;
  readonly syncedLayerNames?: readonly string[];
  readonly syncedLayersSig?: string | null;
}

export interface RemoteLayerFile {
  readonly name: string;
  readonly source: string;
}

export function sanitizeLayerFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "layer.leaf";
  const cleaned = base
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const stem = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "layer";
  return stem.endsWith(".leaf") ? stem : `${stem}.leaf`;
}

export function computeLayersSignature(layers: readonly { readonly name: string; readonly source: string }[]): string {
  if (layers.length === 0) return "";
  const deduped = new Map<string, string>();
  for (const l of layers) {
    deduped.set(sanitizeLayerFilename(l.name), l.source.replace(/\r\n/g, "\n").trim());
  }
  return [...deduped.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, src]) => `${name}\x1f${src}`)
    .join("\x1e");
}

export function makeBlankLeafSource(login: string | null): string {
  const clean = (login ?? "reader").replace(/[^a-zA-Z0-9._-]+/g, "").toLowerCase() || "reader";
  const today = new Date().toISOString().slice(0, 10);
  return `title "Bible Study"\nv11n eng\nby human:${clean}\ndate ${today}\n`;
}

export interface GitHubOAuthServerConfig {
  readonly oauthEnabled: boolean;
  readonly clientId: string | null;
  readonly appSlug: string | null;
}

export interface GitHubRepoOption {
  readonly fullName: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly isPrivate: boolean;
}

export interface GitHubRemoteCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly parentSha: string | null;
  readonly message: string;
  readonly author: string;
  readonly timestampSec: number;
  readonly htmlUrl: string;
}

export interface GitHubTokenBundle {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number | null;
}

export type GitHubPullResult =
  | { readonly status: "unchanged"; readonly config: GitHubSyncConfig }
  | { readonly status: "missing"; readonly config: GitHubSyncConfig }
  | {
      readonly status: "pulled";
      readonly content: string;
      readonly config: GitHubSyncConfig;
    };

export type GitHubPushResult =
  | {
      readonly status: "pushed";
      readonly source: string;
      readonly commitSha: string | null;
      readonly config: GitHubSyncConfig;
    }
  | {
      readonly status: "merged";
      readonly source: string;
      readonly commitSha: string | null;
      readonly config: GitHubSyncConfig;
    }
  | {
      readonly status: "unchanged";
      readonly source: string;
      readonly commitSha: null;
      readonly config: GitHubSyncConfig;
    };

type FetchFn = typeof fetch;

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder();

/**
 * Chunk-safe UTF-8 -> Base64 encoder that handles Greek/Hebrew Unicode and
 * multi-megabyte `.leaf` files without call-stack overflow.
 */
export function encodeUtf8Base64(text: string): string {
  const bytes = utf8Enc.encode(text);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let part = "";
    for (let j = 0; j < slice.length; j++) {
      part += String.fromCharCode(slice[j]);
    }
    binary += part;
  }
  return btoa(binary);
}

/**
 * UTF-8 Base64 decoder tolerant of GitHub's line-wrapped base64 payloads.
 */
export function decodeUtf8Base64(b64: string): string {
  const cleaned = b64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return utf8Dec.decode(bytes);
}

export function normalizeRepoSlug(raw: string): { owner: string; repo: string } | null {
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/^git@github\.com:/i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo };
}

export function normalizeRepoFilePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
  return cleaned || "study.leaf";
}

function encodePathSegments(filePath: string): string {
  return normalizeRepoFilePath(filePath)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function githubHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    ...extra,
  };
}

function formatGitHubError(status: number, bodyText: string, context: string): string {
  let apiMsg = "";
  try {
    const parsed = JSON.parse(bodyText) as { message?: string };
    if (parsed.message) apiMsg = parsed.message;
  } catch {
    // Non-JSON response
  }
  if (status === 401) {
    return "GitHub authorization expired or was revoked. Reconnect your repository to resume sync.";
  }
  if (status === 403) {
    if (apiMsg.toLowerCase().includes("rate limit")) {
      return "GitHub API rate limit reached. Local edits are safe and will sync again shortly.";
    }
    return "GitHub denied write access to this repository. Ensure the app or token grants Contents (Read & Write).";
  }
  if (status === 404) {
    const detail = apiMsg && apiMsg.toLowerCase() !== "not found" ? ` (${apiMsg})` : "";
    return `GitHub returned 404 during ${context}${detail}. Check the repository name or grant Interleaf access to it on GitHub.`;
  }
  return apiMsg ? `GitHub sync error (${status}): ${apiMsg}` : `GitHub sync failed (${status}) during ${context}.`;
}

export function createOAuthState(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  try {
    globalThis.sessionStorage?.setItem(OAUTH_STATE_KEY, state);
  } catch {
    // Ignore storage errors
  }
  return state;
}

export function consumeOAuthState(receivedState: string | null): boolean {
  if (!receivedState) return false;
  try {
    const expected = globalThis.sessionStorage?.getItem(OAUTH_STATE_KEY);
    globalThis.sessionStorage?.removeItem(OAUTH_STATE_KEY);
    return Boolean(expected && expected === receivedState);
  } catch {
    return true;
  }
}

export function buildGitHubConnectUrl(
  serverCfg: GitHubOAuthServerConfig,
  origin: string,
  state: string,
  intent: "install" | "signin" = "install",
): string | null {
  if (!serverCfg.oauthEnabled) return null;
  if (intent === "install" && serverCfg.appSlug) {
    return `https://github.com/apps/${encodeURIComponent(serverCfg.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;
  }
  if (serverCfg.clientId) {
    const redirectUri = `${origin}/`;
    return `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(serverCfg.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
  }
  return null;
}

export async function fetchGitHubOAuthConfig(fetchImpl: FetchFn = fetch): Promise<GitHubOAuthServerConfig> {
  try {
    const res = await fetchImpl("/api/github/config", { headers: { Accept: "application/json" } });
    if (!res.ok) return { oauthEnabled: false, clientId: null, appSlug: null };
    const data = (await res.json()) as Partial<GitHubOAuthServerConfig>;
    return {
      oauthEnabled: Boolean(data.oauthEnabled),
      clientId: typeof data.clientId === "string" ? data.clientId : null,
      appSlug: typeof data.appSlug === "string" ? data.appSlug : null,
    };
  } catch {
    return { oauthEnabled: false, clientId: null, appSlug: null };
  }
}

export async function exchangeGitHubOAuthCode(
  code: string,
  origin: string,
  fetchImpl: FetchFn = fetch,
): Promise<GitHubTokenBundle> {
  const res = await fetchImpl("/api/github/oauth/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code, redirectUri: `${origin}/` }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    accessToken?: string;
    refreshToken?: string | null;
    expiresAt?: number | null;
    error?: string;
  };
  if (!res.ok || !data.accessToken) {
    throw new Error(data.error || "Could not complete GitHub sign-in. Try connecting again.");
  }
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? null,
    expiresAt: data.expiresAt ?? null,
  };
}

export async function refreshGitHubOAuthToken(
  refreshToken: string,
  fetchImpl: FetchFn = fetch,
): Promise<GitHubTokenBundle> {
  const res = await fetchImpl("/api/github/oauth/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    accessToken?: string;
    refreshToken?: string | null;
    expiresAt?: number | null;
    error?: string;
  };
  if (!res.ok || !data.accessToken) {
    throw new Error(data.error || "GitHub session expired. Reconnect your repository to resume sync.");
  }
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? refreshToken,
    expiresAt: data.expiresAt ?? null,
  };
}

async function ensureFreshConfig(config: GitHubSyncConfig, fetchImpl: FetchFn): Promise<GitHubSyncConfig> {
  if (
    config.mode === "app" &&
    config.refreshToken &&
    config.expiresAt !== null &&
    config.expiresAt - Date.now() < 60_000
  ) {
    const fresh = await refreshGitHubOAuthToken(config.refreshToken, fetchImpl);
    return {
      ...config,
      accessToken: fresh.accessToken,
      refreshToken: fresh.refreshToken,
      expiresAt: fresh.expiresAt,
    };
  }
  return config;
}

async function fetchWithAutoRefresh(
  config: GitHubSyncConfig,
  url: string,
  init: RequestInit,
  fetchImpl: FetchFn,
): Promise<{ response: Response; config: GitHubSyncConfig }> {
  let active = await ensureFreshConfig(config, fetchImpl);
  const run = (tok: string) =>
    fetchImpl(url, {
      ...init,
      headers: {
        ...githubHeaders(tok),
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${tok}`,
      },
    });

  let response = await run(active.accessToken);
  if (response.status === 401 && active.mode === "app" && active.refreshToken) {
    const fresh = await refreshGitHubOAuthToken(active.refreshToken, fetchImpl);
    active = {
      ...active,
      accessToken: fresh.accessToken,
      refreshToken: fresh.refreshToken,
      expiresAt: fresh.expiresAt,
    };
    response = await run(active.accessToken);
  }
  return { response, config: active };
}

export async function verifyGitHubToken(
  token: string,
  fetchImpl: FetchFn = fetch,
): Promise<{ login: string; name: string | null }> {
  const res = await fetchImpl(`${GITHUB_API}/user`, {
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw new Error(formatGitHubError(res.status, await res.text(), "account verification"));
  }
  const data = (await res.json()) as { login?: string; name?: string | null };
  if (!data.login) {
    throw new Error("GitHub did not return an account login for this token.");
  }
  return { login: data.login, name: data.name ?? null };
}

function sortStudyReposFirst(repos: GitHubRepoOption[]): GitHubRepoOption[] {
  const score = (r: GitHubRepoOption) => {
    const n = r.name.toLowerCase();
    if (n === "bible-study" || n === "interleaf" || n === "study") return 3;
    if (n.includes("bible") || n.includes("interleaf") || n.includes("leaf") || n.includes("study")) return 2;
    return r.isPrivate ? 1 : 0;
  };
  return [...repos].sort((a, b) => score(b) - score(a) || a.fullName.localeCompare(b.fullName));
}

function mapRawRepo(r: {
  full_name?: string;
  name?: string;
  owner?: { login?: string };
  default_branch?: string;
  private?: boolean;
}): GitHubRepoOption | null {
  const owner = r.owner?.login;
  const name = r.name;
  if (!owner || !name) return null;
  return {
    fullName: r.full_name || `${owner}/${name}`,
    owner,
    name,
    defaultBranch: r.default_branch || "main",
    isPrivate: Boolean(r.private),
  };
}

export async function listAccessibleGitHubRepos(
  token: string,
  installationId: number | null = null,
  fetchImpl: FetchFn = fetch,
): Promise<GitHubRepoOption[]> {
  const collected = new Map<string, GitHubRepoOption>();

  // 1. Prefer GitHub App installation repositories (strictly scoped to selected single repo!)
  if (installationId !== null) {
    const res = await fetchImpl(
      `${GITHUB_API}/user/installations/${installationId}/repositories?per_page=50`,
      { headers: githubHeaders(token) },
    );
    if (res.ok) {
      const data = (await res.json()) as { repositories?: Parameters<typeof mapRawRepo>[0][] };
      for (const raw of data.repositories ?? []) {
        const mapped = mapRawRepo(raw);
        if (mapped) collected.set(mapped.fullName, mapped);
      }
    }
  } else {
    const instRes = await fetchImpl(`${GITHUB_API}/user/installations?per_page=20`, {
      headers: githubHeaders(token),
    });
    if (instRes.ok) {
      const instData = (await instRes.json()) as { installations?: Array<{ id?: number }> };
      for (const inst of instData.installations ?? []) {
        if (typeof inst.id !== "number") continue;
        const rRes = await fetchImpl(
          `${GITHUB_API}/user/installations/${inst.id}/repositories?per_page=50`,
          { headers: githubHeaders(token) },
        );
        if (rRes.ok) {
          const rData = (await rRes.json()) as { repositories?: Parameters<typeof mapRawRepo>[0][] };
          for (const raw of rData.repositories ?? []) {
            const mapped = mapRawRepo(raw);
            if (mapped) collected.set(mapped.fullName, mapped);
          }
        }
      }
    }
  }

  // 2. Fallback for fine-grained PAT or OAuth user repos
  if (collected.size === 0) {
    const res = await fetchImpl(
      `${GITHUB_API}/user/repos?affiliation=owner,collaborator&sort=updated&per_page=30`,
      { headers: githubHeaders(token) },
    );
    if (res.ok) {
      const list = (await res.json()) as Parameters<typeof mapRawRepo>[0][];
      for (const raw of list) {
        const mapped = mapRawRepo(raw);
        if (mapped) collected.set(mapped.fullName, mapped);
      }
    }
  }

  return sortStudyReposFirst([...collected.values()]);
}

export async function pullRemoteLeaf(
  config: GitHubSyncConfig,
  opts: { ignoreEtag?: boolean; fetchImpl?: FetchFn } = {},
): Promise<GitHubPullResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const encodedPath = encodePathSegments(config.path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(config.branch)}`;
  const extraHeaders: Record<string, string> = {};
  if (!opts.ignoreEtag && config.etag) {
    extraHeaders["If-None-Match"] = config.etag;
  }

  const { response, config: active } = await fetchWithAutoRefresh(
    config,
    url,
    { method: "GET", headers: extraHeaders },
    fetchImpl,
  );

  if (response.status === 304) {
    return {
      status: "unchanged",
      config: { ...active, lastSyncedAt: Date.now() },
    };
  }

  if (response.status === 404) {
    // Distinguish "repo exists, just no study.leaf yet" from "repo typo or no permission"
    const repoUrl = `${GITHUB_API}/repos/${encodeURIComponent(active.owner)}/${encodeURIComponent(active.repo)}`;
    const repoCheck = await fetchWithAutoRefresh(active, repoUrl, { method: "GET" }, fetchImpl);
    if (repoCheck.response.status === 404) {
      throw new Error(
        `Interleaf cannot access ${active.owner}/${active.repo}. Check the repository name or grant Interleaf access on GitHub.`,
      );
    }
    if (repoCheck.response.ok) {
      const repoInfo = (await repoCheck.response.json().catch(() => ({}))) as {
        default_branch?: string;
        permissions?: { push?: boolean };
      };
      if (repoInfo.permissions && repoInfo.permissions.push === false) {
        throw new Error(
          `Read-only access to ${active.owner}/${active.repo}. Grant Contents (Read & Write) permission on GitHub.`,
        );
      }
      const nextBranch = repoInfo.default_branch || repoCheck.config.branch;
      return {
        status: "missing",
        config: { ...repoCheck.config, branch: nextBranch, remoteSha: null, etag: null },
      };
    }
    return {
      status: "missing",
      config: { ...repoCheck.config, remoteSha: null, etag: null },
    };
  }

  if (!response.ok) {
    throw new Error(formatGitHubError(response.status, await response.text(), "pull"));
  }

  const etag = response.headers.get("etag") ?? active.etag;
  const data = (await response.json()) as {
    sha?: string;
    content?: string;
    encoding?: string;
    size?: number;
  };
  const sha = data.sha ?? null;

  let content: string;
  if (typeof data.content === "string" && data.content.length > 0 && data.encoding === "base64") {
    content = decodeUtf8Base64(data.content);
  } else if (sha) {
    // GitHub Contents API omits inline `content` for files > 1 MB (common for 50-year studies).
    // Fall back transparently to the Git Blobs API (supports up to 100 MB).
    const blobUrl = `${GITHUB_API}/repos/${encodeURIComponent(active.owner)}/${encodeURIComponent(active.repo)}/git/blobs/${encodeURIComponent(sha)}`;
    const blobResult = await fetchWithAutoRefresh(
      active,
      blobUrl,
      { method: "GET", headers: { Accept: "application/vnd.github.raw+json" } },
      fetchImpl,
    );
    if (!blobResult.response.ok) {
      throw new Error(
        formatGitHubError(blobResult.response.status, await blobResult.response.text(), "large file pull"),
      );
    }
    content = await blobResult.response.text();
  } else {
    content = "";
  }

  return {
    status: "pulled",
    content,
    config: {
      ...active,
      remoteSha: sha,
      etag,
      lastSyncedAt: Date.now(),
      baseSource: content,
    },
  };
}

export async function pushRemoteLeaf(
  config: GitHubSyncConfig,
  localSource: string,
  commitMessage: string,
  opts: { formatFn?: (source: string) => string; fetchImpl?: FetchFn } = {},
): Promise<GitHubPushResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const canonicalSource = safeCanonicalizeLeaf(localSource);
  if (
    config.remoteSha &&
    config.baseSource !== null &&
    normLeafText(safeCanonicalizeLeaf(config.baseSource)) === normLeafText(canonicalSource)
  ) {
    return {
      status: "unchanged",
      source: config.baseSource,
      commitSha: null,
      config,
    };
  }
  const encodedPath = encodePathSegments(config.path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodedPath}`;

  const putOnce = async (
    cfg: GitHubSyncConfig,
    sourceToWrite: string,
    msg: string,
    includeBranch = true,
  ): Promise<{ response: Response; config: GitHubSyncConfig }> => {
    const body: Record<string, string> = {
      message: msg.trim() || "Update study.leaf",
      content: encodeUtf8Base64(sourceToWrite),
    };
    if (includeBranch && cfg.branch) {
      body.branch = cfg.branch;
    }
    if (cfg.remoteSha) {
      body.sha = cfg.remoteSha;
    }
    return fetchWithAutoRefresh(
      cfg,
      url,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      fetchImpl,
    );
  };

  let { response, config: active } = await putOnce(config, canonicalSource, commitMessage, true);

  // Brand-new empty GitHub repos (0 commits, no README) reject `branch: "main"` with 404 ("Branch main not found").
  // Retrying without `branch` initializes the default branch and creates the first commit cleanly.
  if (response.status === 404 && !active.remoteSha) {
    const emptyRetry = await putOnce(active, canonicalSource, commitMessage, false);
    if (emptyRetry.response.ok) {
      response = emptyRetry.response;
      active = emptyRetry.config;
    } else {
      throw new Error(formatGitHubError(emptyRetry.response.status, await emptyRetry.response.text(), "push"));
    }
  }

  // Optimistic concurrency conflict (another device or AI agent committed to this file).
  // Automatically fetch latest remote, run 3-way semantic `.leaf` merge, and retry once!
  if (response.status === 409 || response.status === 422) {
    const errText = await response.text();
    const isShaConflict =
      response.status === 409 ||
      errText.toLowerCase().includes("sha") ||
      errText.toLowerCase().includes("does not match") ||
      errText.toLowerCase().includes("wasn't supplied");

    if (!isShaConflict) {
      throw new Error(formatGitHubError(response.status, errText, "push"));
    }

    const latest = await pullRemoteLeaf(active, { ignoreEtag: true, fetchImpl });
    if (latest.status === "pulled") {
      const mergedRes = mergeLeafForSync(canonicalSource, latest.content, active.baseSource, opts.formatFn);
      const mergedCanonical = safeCanonicalizeLeaf(mergedRes.merged);
      if (
        normLeafText(mergedCanonical) === normLeafText(latest.content) ||
        normLeafText(mergedCanonical) === normLeafText(safeCanonicalizeLeaf(latest.content))
      ) {
        return {
          status: "merged",
          source: latest.content,
          commitSha: null,
          config: latest.config,
        };
      }
      const retry = await putOnce(
        latest.config,
        mergedCanonical,
        commitMessage.trim() ? `${commitMessage.trim()} (merged)` : "Sync & merge study.leaf",
      );
      if (!retry.response.ok) {
        throw new Error(formatGitHubError(retry.response.status, await retry.response.text(), "merged push"));
      }
      const retryData = (await retry.response.json()) as {
        content?: { sha?: string };
        commit?: { sha?: string };
      };
      const newSha = retryData.content?.sha ?? latest.config.remoteSha;
      return {
        status: "merged",
        source: mergedCanonical,
        commitSha: retryData.commit?.sha ?? null,
        config: {
          ...retry.config,
          remoteSha: newSha,
          etag: null,
          lastSyncedAt: Date.now(),
          baseSource: mergedCanonical,
        },
      };
    }

    // Remote file disappeared — retry clean creation without stale SHA
    const createRetry = await putOnce({ ...latest.config, remoteSha: null }, canonicalSource, commitMessage);
    if (!createRetry.response.ok) {
      throw new Error(
        formatGitHubError(createRetry.response.status, await createRetry.response.text(), "push"),
      );
    }
    response = createRetry.response;
    active = createRetry.config;
  } else if (!response.ok) {
    throw new Error(formatGitHubError(response.status, await response.text(), "push"));
  }

  const data = (await response.json()) as {
    content?: { sha?: string };
    commit?: { sha?: string };
  };
  const nextSha = data.content?.sha ?? active.remoteSha;
  return {
    status: "pushed",
    source: canonicalSource,
    commitSha: data.commit?.sha ?? null,
    config: {
      ...active,
      remoteSha: nextSha,
      etag: null,
      lastSyncedAt: Date.now(),
      baseSource: canonicalSource,
    },
  };
}

export async function fetchRemoteCommitLog(
  config: GitHubSyncConfig,
  fetchImpl: FetchFn = fetch,
): Promise<{ commits: GitHubRemoteCommit[]; config: GitHubSyncConfig }> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/commits?path=${encodeURIComponent(normalizeRepoFilePath(config.path))}&sha=${encodeURIComponent(config.branch)}&per_page=15`;
  const { response, config: active } = await fetchWithAutoRefresh(config, url, { method: "GET" }, fetchImpl);
  if (response.status === 404 || response.status === 409) {
    return { commits: [], config: active };
  }
  if (!response.ok) {
    throw new Error(formatGitHubError(response.status, await response.text(), "commit log"));
  }
  const rawList = (await response.json()) as Array<{
    sha?: string;
    html_url?: string;
    parents?: Array<{ sha?: string }>;
    commit?: {
      message?: string;
      author?: { name?: string; date?: string };
    };
  }>;
  const commits: GitHubRemoteCommit[] = [];
  for (const item of rawList) {
    if (!item.sha) continue;
    const iso = item.commit?.author?.date;
    const ts = iso ? Math.floor(Date.parse(iso) / 1000) : Math.floor(Date.now() / 1000);
    commits.push({
      sha: item.sha,
      shortSha: item.sha.slice(0, 7),
      parentSha: item.parents?.[0]?.sha ?? null,
      message: (item.commit?.message ?? "Commit").split("\n")[0],
      author: item.commit?.author?.name ?? active.login,
      timestampSec: Number.isFinite(ts) ? ts : Math.floor(Date.now() / 1000),
      htmlUrl: item.html_url ?? `https://github.com/${active.owner}/${active.repo}/commit/${item.sha}`,
    });
  }
  return { commits, config: active };
}

/**
 * Fetches the exact `.leaf` file content at any historical Git commit SHA or branch ref,
 * supporting files > 1 MB transparently via the Git Blobs API.
 */
export async function fetchRemoteFileAtRef(
  config: GitHubSyncConfig,
  ref: string,
  opts: { path?: string; fetchImpl?: FetchFn } = {},
): Promise<{ content: string | null; sha: string | null; config: GitHubSyncConfig }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const targetPath = encodePathSegments(opts.path ?? config.path);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${targetPath}?ref=${encodeURIComponent(ref)}`;
  const { response, config: active } = await fetchWithAutoRefresh(config, url, { method: "GET" }, fetchImpl);

  if (response.status === 404) {
    return { content: null, sha: null, config: active };
  }
  if (!response.ok) {
    throw new Error(formatGitHubError(response.status, await response.text(), "historical file fetch"));
  }
  const data = (await response.json()) as {
    sha?: string;
    content?: string;
    encoding?: string;
  };
  const sha = data.sha ?? null;
  if (typeof data.content === "string" && data.content.length > 0 && data.encoding === "base64") {
    return { content: decodeUtf8Base64(data.content), sha, config: active };
  }
  if (sha) {
    const blobUrl = `${GITHUB_API}/repos/${encodeURIComponent(active.owner)}/${encodeURIComponent(active.repo)}/git/blobs/${encodeURIComponent(sha)}`;
    const blobRes = await fetchWithAutoRefresh(
      active,
      blobUrl,
      { method: "GET", headers: { Accept: "application/vnd.github.raw+json" } },
      fetchImpl,
    );
    if (!blobRes.response.ok) {
      throw new Error(formatGitHubError(blobRes.response.status, await blobRes.response.text(), "blob fetch"));
    }
    return { content: await blobRes.response.text(), sha, config: blobRes.config };
  }
  return { content: "", sha, config: active };
}

/**
 * Pulls any mounted overlay `.leaf` files stored under `layers/*.leaf` in the user's repository.
 * Returns an empty list on `404` so single-file repos pay zero extra requests.
 */
export async function pullRemoteLayers(
  config: GitHubSyncConfig,
  fetchImpl: FetchFn = fetch,
): Promise<{ layers: RemoteLayerFile[]; config: GitHubSyncConfig }> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/layers?ref=${encodeURIComponent(config.branch)}`;
  const { response, config: active } = await fetchWithAutoRefresh(config, url, { method: "GET" }, fetchImpl);
  if (response.status === 404) {
    return { layers: [], config: { ...active, syncedLayerNames: [], syncedLayersSig: "" } };
  }
  if (!response.ok) {
    return { layers: [], config: active };
  }
  const entries = (await response.json()) as Array<{
    type?: string;
    name?: string;
    path?: string;
    sha?: string;
  }>;
  if (!Array.isArray(entries)) {
    return { layers: [], config: active };
  }
  const leafFiles = entries.filter((e) => e.type === "file" && e.name && e.name.endsWith(".leaf"));
  let curCfg = active;
  const layers: RemoteLayerFile[] = [];
  for (const entry of leafFiles) {
    const fetched = await fetchRemoteFileAtRef(curCfg, curCfg.branch, {
      path: entry.path ?? `layers/${entry.name!}`,
      fetchImpl,
    });
    curCfg = fetched.config;
    if (fetched.content !== null) {
      layers.push({ name: entry.name!, source: fetched.content });
    }
  }
  return {
    layers,
    config: {
      ...curCfg,
      syncedLayerNames: layers.map((l) => l.name),
      syncedLayersSig: computeLayersSignature(layers),
    },
  };
}

/**
 * Atomically commits `study.leaf` plus any mounted `layers/*.leaf` overlay files in a single Git commit.
 *
 * - Single-file fast path (`layers.length === 0` and no previously synced layers): uses `pushRemoteLeaf`
 *   directly (1 API call, handles 0-commit empty repos seamlessly).
 * - Multi-file atomic path: uses GitHub Git Data Trees API (`/git/trees` + `/git/commits` + `/git/refs`)
 *   under the exact same `Contents: Read & Write` permission so primary + layers stay atomically consistent.
 */
export async function pushRemoteStudyAndLayers(
  config: GitHubSyncConfig,
  localSource: string,
  layers: readonly RemoteLayerFile[],
  commitMessage: string,
  opts: { formatFn?: (source: string) => string; fetchImpl?: FetchFn } = {},
): Promise<GitHubPushResult> {
  const prevSyncedLayers = config.syncedLayerNames ?? [];
  if (layers.length === 0 && prevSyncedLayers.length === 0) {
    const single = await pushRemoteLeaf(config, localSource, commitMessage, opts);
    return {
      ...single,
      config: { ...single.config, syncedLayerNames: [], syncedLayersSig: "" },
    };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  let active = config;

  // Ensure the repo has an initialized default branch before using Git Data API
  if (!active.remoteSha) {
    const seeded = await pushRemoteLeaf(active, localSource, commitMessage, opts);
    active = seeded.config;
    if (layers.length === 0) {
      return { ...seeded, config: { ...active, syncedLayerNames: [], syncedLayersSig: "" } };
    }
  }

  const repoBase = `${GITHUB_API}/repos/${encodeURIComponent(active.owner)}/${encodeURIComponent(active.repo)}`;
  const primaryPath = normalizeRepoFilePath(active.path);
  const desiredByName = new Map<string, string>();
  for (const l of layers) {
    desiredByName.set(sanitizeLayerFilename(l.name), l.source);
  }
  const desiredLayers = [...desiredByName.entries()].map(([name, source]) => ({ name, source }));
  const desiredNameSet = new Set(desiredLayers.map((l) => l.name));
  const desiredSig = computeLayersSignature(desiredLayers);
  const canonicalPrimary = safeCanonicalizeLeaf(localSource);
  if (
    active.remoteSha &&
    active.baseSource !== null &&
    normLeafText(safeCanonicalizeLeaf(active.baseSource)) === normLeafText(canonicalPrimary) &&
    (active.syncedLayersSig ?? "") === desiredSig
  ) {
    return {
      status: "unchanged",
      source: active.baseSource,
      commitSha: null,
      config: active,
    };
  }

  const commitTreeOnce = async (
    cfg: GitHubSyncConfig,
    srcToWrite: string,
    msg: string,
  ): Promise<{ ok: boolean; conflict: boolean; commitSha: string | null; primarySha: string | null; config: GitHubSyncConfig; errMsg?: string }> => {
    // 1. Read current branch head ref
    const refRes = await fetchWithAutoRefresh(
      cfg,
      `${repoBase}/git/ref/heads/${encodeURIComponent(cfg.branch)}`,
      { method: "GET" },
      fetchImpl,
    );
    if (!refRes.response.ok) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: refRes.config,
        errMsg: formatGitHubError(refRes.response.status, await refRes.response.text(), "branch ref lookup"),
      };
    }
    const refData = (await refRes.response.json()) as { object?: { sha?: string } };
    const headCommitSha = refData.object?.sha;
    if (!headCommitSha) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: refRes.config,
        errMsg: "Could not read branch HEAD commit SHA from GitHub.",
      };
    }

    // 2. Read base tree SHA from HEAD commit
    const commitRes = await fetchWithAutoRefresh(
      refRes.config,
      `${repoBase}/git/commits/${encodeURIComponent(headCommitSha)}`,
      { method: "GET" },
      fetchImpl,
    );
    if (!commitRes.response.ok) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: commitRes.config,
        errMsg: formatGitHubError(commitRes.response.status, await commitRes.response.text(), "commit lookup"),
      };
    }
    const commitData = (await commitRes.response.json()) as { tree?: { sha?: string } };
    const baseTreeSha = commitData.tree?.sha;
    if (!baseTreeSha) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: commitRes.config,
        errMsg: "Could not read Git tree SHA from HEAD commit.",
      };
    }

    // 3. Build atomic tree patch (primary study.leaf + desired layers/*.leaf + deletions for removed layers)
    const treeEntries: Array<{
      path: string;
      mode: "100644";
      type: "blob";
      content?: string;
      sha?: string | null;
    }> = [
      { path: primaryPath, mode: "100644", type: "blob", content: safeCanonicalizeLeaf(srcToWrite) },
      ...desiredLayers.map((l) => ({
        path: `layers/${l.name}`,
        mode: "100644" as const,
        type: "blob" as const,
        content: l.source,
      })),
    ];

    const candidateRemovals = prevSyncedLayers
      .map((oldName) => sanitizeLayerFilename(oldName))
      .filter((cleanOld) => !desiredNameSet.has(cleanOld));

    let curCfgForTree = commitRes.config;
    if (candidateRemovals.length > 0) {
      // Only emit `sha: null` deletions for paths that actually exist in `layers/` on GitHub
      // (GitHub's Git Trees API rejects `sha: null` for already-deleted paths with 422).
      const layersListRes = await fetchWithAutoRefresh(
        curCfgForTree,
        `${repoBase}/contents/layers?ref=${encodeURIComponent(curCfgForTree.branch)}`,
        { method: "GET" },
        fetchImpl,
      );
      curCfgForTree = layersListRes.config;
      const existingRemoteNames = new Set<string>();
      if (layersListRes.response.ok) {
        const remoteList = (await layersListRes.response.json().catch(() => [])) as Array<{
          type?: string;
          name?: string;
        }>;
        if (Array.isArray(remoteList)) {
          for (const item of remoteList) {
            if (item.type === "file" && item.name) existingRemoteNames.add(item.name);
          }
        }
      }
      for (const cleanOld of new Set(candidateRemovals)) {
        if (existingRemoteNames.size === 0 && layersListRes.response.status === 404) continue;
        if (existingRemoteNames.size === 0 || existingRemoteNames.has(cleanOld)) {
          treeEntries.push({
            path: `layers/${cleanOld}`,
            mode: "100644",
            type: "blob",
            sha: null,
          });
        }
      }
    }

    const treeRes = await fetchWithAutoRefresh(
      curCfgForTree,
      `${repoBase}/git/trees`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
      },
      fetchImpl,
    );
    if (!treeRes.response.ok) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: treeRes.config,
        errMsg: formatGitHubError(treeRes.response.status, await treeRes.response.text(), "tree creation"),
      };
    }
    const treeData = (await treeRes.response.json()) as {
      sha?: string;
      tree?: Array<{ path?: string; sha?: string }>;
    };
    const newTreeSha = treeData.sha;
    const primarySha = treeData.tree?.find((t) => t.path === primaryPath)?.sha ?? cfg.remoteSha;
    if (!newTreeSha) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: treeRes.config,
        errMsg: "GitHub did not return a new tree SHA.",
      };
    }

    // 4. Create single atomic commit
    const newCommitRes = await fetchWithAutoRefresh(
      treeRes.config,
      `${repoBase}/git/commits`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg.trim() || "Update study.leaf and overlay layers",
          tree: newTreeSha,
          parents: [headCommitSha],
        }),
      },
      fetchImpl,
    );
    if (!newCommitRes.response.ok) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: newCommitRes.config,
        errMsg: formatGitHubError(newCommitRes.response.status, await newCommitRes.response.text(), "commit creation"),
      };
    }
    const newCommitData = (await newCommitRes.response.json()) as { sha?: string };
    const newCommitSha = newCommitData.sha ?? null;
    if (!newCommitSha) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: newCommitRes.config,
        errMsg: "GitHub did not return a commit SHA.",
      };
    }

    // 5. Fast-forward branch ref (`force: false` preserves optimistic concurrency!)
    const patchRefRes = await fetchWithAutoRefresh(
      newCommitRes.config,
      `${repoBase}/git/refs/heads/${encodeURIComponent(cfg.branch)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha: newCommitSha, force: false }),
      },
      fetchImpl,
    );
    if (patchRefRes.response.status === 422 || patchRefRes.response.status === 409) {
      return {
        ok: false,
        conflict: true,
        commitSha: null,
        primarySha: null,
        config: patchRefRes.config,
      };
    }
    if (!patchRefRes.response.ok) {
      return {
        ok: false,
        conflict: false,
        commitSha: null,
        primarySha: null,
        config: patchRefRes.config,
        errMsg: formatGitHubError(patchRefRes.response.status, await patchRefRes.response.text(), "branch update"),
      };
    }
    return {
      ok: true,
      conflict: false,
      commitSha: newCommitSha,
      primarySha,
      config: patchRefRes.config,
    };
  };

  const first = await commitTreeOnce(active, localSource, commitMessage);
  if (first.ok) {
    return {
      status: "pushed",
      source: localSource,
      commitSha: first.commitSha,
      config: {
        ...first.config,
        remoteSha: first.primarySha,
        etag: null,
        lastSyncedAt: Date.now(),
        baseSource: localSource,
        syncedLayerNames: desiredLayers.map((l) => l.name),
        syncedLayersSig: desiredSig,
      },
    };
  }
  if (!first.conflict) {
    throw new Error(first.errMsg || "Could not commit study and layers to GitHub.");
  }

  // Concurrent branch advance -> pull latest primary, run 3-way semantic merge, retry atomic tree commit once
  const latest = await pullRemoteLeaf(first.config, { ignoreEtag: true, fetchImpl });
  const mergedSrc =
    latest.status === "pulled"
      ? mergeLeafForSync(localSource, latest.content, active.baseSource, opts.formatFn).merged
      : localSource;
  const retry = await commitTreeOnce(
    latest.config,
    mergedSrc,
    commitMessage.trim() ? `${commitMessage.trim()} (merged)` : "Sync & merge study.leaf",
  );
  if (!retry.ok) {
    throw new Error(retry.errMsg || "Could not complete merged push to GitHub.");
  }
  return {
    status: "merged",
    source: mergedSrc,
    commitSha: retry.commitSha,
    config: {
      ...retry.config,
      remoteSha: retry.primarySha,
      etag: null,
      lastSyncedAt: Date.now(),
      baseSource: mergedSrc,
      syncedLayerNames: desiredLayers.map((l) => l.name),
      syncedLayersSig: desiredSig,
    },
  };
}
