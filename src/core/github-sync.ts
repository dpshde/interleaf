/**
 * Browser-side GitHub OAuth connect and repository-picker helpers for Interleaf's
 * one-way GitHub cold backup (`UserLeafDO` owns encrypted tokens, refresh, and pushes).
 */

import { formatActor, sanitizeAuthorSlug } from "./parser";

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const OAUTH_STATE_KEY = "interleaf.github.oauth_state.v1";

export function sanitizeLayerFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "layer.leaf";
  const cleaned = base
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const stem = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "layer";
  return stem.endsWith(".leaf") ? stem : `${stem}.leaf`;
}

export function makeBlankLeafSource(login: string | null): string {
  const clean = sanitizeAuthorSlug(login ?? "") || "reader";
  const today = new Date().toISOString().slice(0, 10);
  return `title "Bible Study"\nv11n eng\nby ${formatActor(`human:${clean}`)}\ndate ${today}\n`;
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

export interface GitHubTokenBundle {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number | null;
}

type FetchFn = typeof fetch;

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
