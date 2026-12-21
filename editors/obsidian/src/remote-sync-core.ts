import type { InterleafEngine } from "../../../packages/interleaf/index.js";

export type RemoteSyncMode = "off" | "pull" | "two-way";
export type RemoteSyncStatus =
  | "disconnected"
  | "connecting"
  | "live"
  | "syncing"
  | "reconnecting"
  | "error";

export interface RemoteSyncConfig {
  mode: RemoteSyncMode;
  origin: string;
  vaultPath: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
  userId: string;
  userName: string;
  authKind: "oauth" | "pat" | "";
  lastBaseSource: string | null;
  lastRev: number;
}

export interface RemoteSyncStateSnapshot {
  readonly status: RemoteSyncStatus;
  readonly connected: boolean;
  readonly mode: RemoteSyncMode;
  readonly userName: string;
  readonly rev: number;
  readonly vaultPath: string;
  readonly origin: string;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
}

export interface ReconcileLeafDecision {
  readonly nextLocal: string;
  readonly writeLocal: boolean;
  readonly pushRemote: boolean;
  readonly nextBase: string;
}

export const DEFAULT_REMOTE_ORIGIN = "https://account.route.bible";
export const OBSIDIAN_OAUTH_CLIENT_ID = "interleaf-obsidian";
export const OBSIDIAN_OAUTH_REDIRECT_URI = "obsidian://interleaf-auth";
export const OBSIDIAN_OAUTH_SCOPES = "read leaf:write";

export const DEFAULT_REMOTE_SYNC_CONFIG: RemoteSyncConfig = {
  mode: "off",
  origin: DEFAULT_REMOTE_ORIGIN,
  vaultPath: "study.leaf",
  accessToken: "",
  refreshToken: "",
  expiresAt: null,
  userId: "",
  userName: "",
  authKind: "",
  lastBaseSource: null,
  lastRev: 0,
};

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export function normalizeRemoteOrigin(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_REMOTE_ORIGIN;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function normalizeSyncedVaultPath(raw: string | null | undefined): string {
  const trimmed = (raw ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "study.leaf";
  return trimmed.toLowerCase().endsWith(".leaf") ? trimmed : `${trimmed}.leaf`;
}

export function normalizeRemoteSyncConfig(raw: unknown): RemoteSyncConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_REMOTE_SYNC_CONFIG };
  }
  const rec = raw as Record<string, unknown>;
  const mode: RemoteSyncMode =
    rec.mode === "pull" || rec.mode === "two-way" || rec.mode === "off" ? rec.mode : "off";
  const authKind = rec.authKind === "oauth" || rec.authKind === "pat" ? rec.authKind : "";
  return {
    mode,
    origin: normalizeRemoteOrigin(typeof rec.origin === "string" ? rec.origin : DEFAULT_REMOTE_ORIGIN),
    vaultPath: normalizeSyncedVaultPath(
      typeof rec.vaultPath === "string" ? rec.vaultPath : DEFAULT_REMOTE_SYNC_CONFIG.vaultPath,
    ),
    accessToken: typeof rec.accessToken === "string" ? rec.accessToken.trim() : "",
    refreshToken: typeof rec.refreshToken === "string" ? rec.refreshToken.trim() : "",
    expiresAt: typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null,
    userId: typeof rec.userId === "string" ? rec.userId.trim() : "",
    userName: typeof rec.userName === "string" ? rec.userName.trim() : "",
    authKind,
    lastBaseSource: typeof rec.lastBaseSource === "string" ? rec.lastBaseSource : null,
    lastRev: typeof rec.lastRev === "number" && Number.isFinite(rec.lastRev) ? rec.lastRev : 0,
  };
}

export function buildObsidianAuthorizeUrl(
  origin: string,
  challenge: string,
  state: string,
): string {
  const u = new URL("/oauth/authorize", normalizeRemoteOrigin(origin));
  u.searchParams.set("client_id", OBSIDIAN_OAUTH_CLIENT_ID);
  u.searchParams.set("redirect_uri", OBSIDIAN_OAUTH_REDIRECT_URI);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", OBSIDIAN_OAUTH_SCOPES);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", state);
  return u.toString();
}

/**
 * Pure reconciliation step backed by single-source Rust WASM (`engine.mergeForSync`).
 * - In `"pull"` mode, remote DO state wins cleanly (read-only mirror).
 * - In `"two-way"` mode, local vault edits and remote DO updates are 3-way merged against
 *   `lastBaseSource` so neither side silently loses annotations, and `pushRemote` is set
 *   whenever the merged document contains local edits not yet present on the server.
 */
export function reconcileRemoteLeafText(
  engine: InterleafEngine,
  params: {
    readonly mode: RemoteSyncMode;
    readonly localSource: string | null;
    readonly remoteSource: string;
    readonly baseSource: string | null;
  },
): ReconcileLeafDecision {
  const { mode, localSource, remoteSource, baseSource } = params;
  const remoteNorm = normalizeLineEndings(remoteSource);

  if (localSource === null || normalizeLineEndings(localSource).length === 0) {
    return {
      nextLocal: remoteSource,
      writeLocal: localSource === null || normalizeLineEndings(localSource) !== remoteNorm,
      pushRemote: false,
      nextBase: remoteSource,
    };
  }

  const localNorm = normalizeLineEndings(localSource);
  if (mode === "pull") {
    return {
      nextLocal: remoteSource,
      writeLocal: localNorm !== remoteNorm,
      pushRemote: false,
      nextBase: remoteSource,
    };
  }

  if (localNorm === remoteNorm) {
    return {
      nextLocal: localSource,
      writeLocal: false,
      pushRemote: false,
      nextBase: remoteSource,
    };
  }

  // If local matches the previous synced base untouched, fast-forward directly to remote.
  if (baseSource !== null && localNorm === normalizeLineEndings(baseSource)) {
    return {
      nextLocal: remoteSource,
      writeLocal: true,
      pushRemote: false,
      nextBase: remoteSource,
    };
  }

  const mergedRes = engine.mergeForSync(localSource, remoteSource, baseSource);
  const mergedText = mergedRes.merged;
  const mergedNorm = normalizeLineEndings(mergedText);

  return {
    nextLocal: mergedText,
    writeLocal: mergedNorm !== localNorm,
    pushRemote: mergedNorm !== remoteNorm,
    nextBase: remoteSource,
  };
}
