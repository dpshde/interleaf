import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import type { StudyCommitInput } from "./core/git-bundle";
import {
  buildGitHubConnectUrl,
  consumeOAuthState,
  createOAuthState,
  exchangeGitHubOAuthCode,
  fetchGitHubOAuthConfig,
  fetchRemoteCommitLog,
  type GitHubOAuthServerConfig,
  type GitHubRemoteCommit,
  type GitHubRepoOption,
  type GitHubSyncConfig,
  type GitHubTokenBundle,
  listAccessibleGitHubRepos,
  normalizeRepoFilePath,
  normalizeRepoSlug,
  pullRemoteLeaf,
  pushRemoteLeaf,
  verifyGitHubToken,
} from "./core/github-sync";
import { loadIdbVault, saveIdbGitHubConfig, saveIdbWorkspace } from "./core/idb-store";
import { mergeLeafForSync } from "./core/sync-merge";
import { loadFullBsbCorpus, loadKjvTranslation } from "./demo-provider";
import { ensureFontStylesheet, ensureStudyTools, ensureWasmReady } from "./study-tools-loader";

const STORAGE_KEY = "interleaf.workspace.v1";
const FAST_BOOT_MAX_CHARS = 1_500_000;
const FAST_BOOT_MAX_COMMITS = 3;

export interface SavedOverlayLayer {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly enabled: boolean;
}

export interface SavedCommit {
  readonly id: string;
  readonly message: string;
  readonly timestampSec: number;
  readonly source: string;
  readonly layers: readonly SavedOverlayLayer[];
}

export type SavedReadingFont = "newsreader" | "literata" | "sans" | "mono";
export type SavedOrderMode = "canonical" | "chronological" | "recent" | "date-added" | "date-modified";

export interface SavedWorkspace {
  readonly source: string;
  readonly layers?: readonly SavedOverlayLayer[];
  readonly commits?: readonly SavedCommit[];
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly theme: "paper" | "ink";
  readonly font?: SavedReadingFont;
  readonly orderMode?: SavedOrderMode;
}

export interface GitHubConnectionView {
  readonly login: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly lastSyncedAt: number | null;
}

function toConnectionView(cfg: GitHubSyncConfig): GitHubConnectionView {
  return {
    login: cfg.login,
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch,
    path: cfg.path,
    lastSyncedAt: cfg.lastSyncedAt,
  };
}

// Active GitHub sync config & pending OAuth session (held in memory + IndexedDB, never in localStorage)
let activeGitHubConfig: GitHubSyncConfig | null = null;
let cachedOAuthServerCfg: GitHubOAuthServerConfig = { oauthEnabled: false, clientId: null, appSlug: null };
let pendingOAuthSession: {
  readonly tokens: GitHubTokenBundle;
  readonly login: string;
  readonly installationId: number | null;
} | null = null;

export function loadSavedWorkspace(): Partial<SavedWorkspace> | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedWorkspace>;
    if (!parsed || typeof parsed.source !== "string" || !parsed.source.trim()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeWorkspaceToStorage(payload: SavedWorkspace): void {
  writeFastBootMirror(payload);
  void saveIdbWorkspace(payload);
}

export function saveWorkspacePatch(
  patch: Partial<SavedWorkspace>,
  fallbackSource: string,
  fallbackChapter: string,
): Partial<SavedWorkspace> {
  const existing = loadSavedWorkspace() ?? {};
  const merged: SavedWorkspace = {
    source: fallbackSource,
    currentChapter: fallbackChapter,
    translation: "BSB",
    viewV11n: "eng",
    layout: "paragraph",
    theme: "paper",
    ...existing,
    ...patch,
  };
  writeWorkspaceToStorage(merged);
  return merged;
}

// Debounced persistence (IndexedDB holds full 50-year file + unlimited commits;
// localStorage holds a lightweight fast-boot mirror for 0 ms initial paint)
let pendingSavePayload: SavedWorkspace | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenerRegistered = false;

function writeFastBootMirror(payload: SavedWorkspace): void {
  try {
    if (payload.source.length > FAST_BOOT_MAX_CHARS) {
      // Large 50-year study lives in IndexedDB; store prefs only in localStorage so it never overflows
      const prefsOnly = {
        ...payload,
        source: "",
        layers: undefined,
        commits: undefined,
      };
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(prefsOnly));
      return;
    }
    const mirror: SavedWorkspace = {
      ...payload,
      commits: payload.commits ? payload.commits.slice(-FAST_BOOT_MAX_COMMITS) : undefined,
    };
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(mirror));
  } catch {
    // Ignore private browsing / storage quota errors gracefully
  }
}

function flushPendingSave(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const payload = pendingSavePayload;
  if (!payload) return;
  pendingSavePayload = null;
  writeWorkspaceToStorage(payload);
}

function scheduleSave(payload: SavedWorkspace): void {
  pendingSavePayload = payload;
  if (typeof window !== "undefined" && !flushListenerRegistered) {
    flushListenerRegistered = true;
    window.addEventListener("pagehide", flushPendingSave);
    window.addEventListener("beforeunload", flushPendingSave);
  }
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushPendingSave, 450);
}

const OverlayLayerSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
});

const CommitSchema = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  timestampSec: Schema.Number,
  source: Schema.String,
  layers: Schema.Array(OverlayLayerSchema),
});

export const SaveWorkspace = Command.make(
  "SaveWorkspace",
  {
    args: {
      source: Schema.String,
      layers: Schema.Array(OverlayLayerSchema),
      commits: Schema.Array(CommitSchema),
      currentChapter: Schema.String,
      translation: Schema.Literals(["BSB", "KJV"]),
      viewV11n: Schema.Literals(["eng", "org"]),
      layout: Schema.Literals(["paragraph", "vbv"]),
      theme: Schema.Literals(["paper", "ink"]),
      font: Schema.Literals(["newsreader", "literata", "sans", "mono"]),
      orderMode: Schema.Literals(["canonical", "chronological", "recent", "date-added", "date-modified"]),
    },
  },
  (args) =>
    Effect.sync(() => {
      scheduleSave(args);
      return Component.noop;
    }),
);

export interface VaultHydrationResult {
  readonly workspace: SavedWorkspace | null;
  readonly commits: readonly SavedCommit[];
  readonly oauthEnabled: boolean;
  readonly connection: GitHubConnectionView | null;
  readonly oauthCallback: { readonly code: string; readonly installationId: number | null } | null;
  readonly oauthError: string | null;
}

export const HydrateVault = Command.make("HydrateVault", {}, () =>
  Effect.promise<VaultHydrationResult>(async () => {
    const [idb, serverCfg] = await Promise.all([loadIdbVault(), fetchGitHubOAuthConfig()]);
    cachedOAuthServerCfg = serverCfg;

    if (idb?.github) {
      activeGitHubConfig = idb.github;
    }

    // Detect OAuth callback query parameters (?code=...&state=...&installation_id=...) and clean URL immediately
    let oauthCallback: { readonly code: string; readonly installationId: number | null } | null = null;
    let oauthError: string | null = null;
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      const state = params.get("state");
      const ghErr = params.get("error");
      const ghErrDesc = params.get("error_description");
      const instRaw = params.get("installation_id");

      if (code || ghErr) {
        // Strip OAuth params from the address bar so reloads never replay an authorization code
        params.delete("code");
        params.delete("state");
        params.delete("installation_id");
        params.delete("setup_action");
        params.delete("error");
        params.delete("error_description");
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
        try {
          window.history.replaceState(null, "", nextUrl);
        } catch {
          // Ignore restricted history APIs
        }

        if (ghErr) {
          oauthError = ghErrDesc || "GitHub sign-in was cancelled.";
        } else if (code) {
          if (state && !consumeOAuthState(state)) {
            oauthError = "GitHub sign-in state expired. Click Connect GitHub to try again.";
          } else {
            const parsedInst = instRaw && /^\d+$/.test(instRaw) ? Number(instRaw) : null;
            oauthCallback = { code, installationId: parsedInst };
          }
        }
      }
    }

    return {
      workspace: idb?.workspace ?? null,
      commits: idb?.commits ?? [],
      oauthEnabled: serverCfg.oauthEnabled,
      connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
      oauthCallback,
      oauthError,
    };
  }),
);

export const StartGitHubOAuth = Command.make(
  "StartGitHubOAuth",
  { args: { intent: Schema.Literals(["install", "signin"]) } },
  ({ intent }) =>
    Effect.promise<{ readonly error: string | null }>(async () => {
      if (!cachedOAuthServerCfg.oauthEnabled) {
        cachedOAuthServerCfg = await fetchGitHubOAuthConfig();
      }
      if (typeof window === "undefined") {
        return { error: "Browser window is unavailable." };
      }
      const state = createOAuthState();
      const connectUrl = buildGitHubConnectUrl(cachedOAuthServerCfg, window.location.origin, state, intent);
      if (!connectUrl) {
        return {
          error: "GitHub App OAuth is not configured on this server. Connect using a fine-grained GitHub token below.",
        };
      }
      window.location.href = connectUrl;
      return { error: null };
    }),
);

export interface OAuthCompleteResult {
  readonly ok: boolean;
  readonly login: string | null;
  readonly repos: readonly GitHubRepoOption[];
  readonly error: string | null;
}

export const CompleteGitHubOAuth = Command.make(
  "CompleteGitHubOAuth",
  {
    args: {
      code: Schema.String,
      installationId: Schema.NullOr(Schema.Number),
    },
  },
  ({ code, installationId }) =>
    Effect.promise<OAuthCompleteResult>(async () => {
      try {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        const tokens = await exchangeGitHubOAuthCode(code, origin);
        const user = await verifyGitHubToken(tokens.accessToken);
        const repos = await listAccessibleGitHubRepos(tokens.accessToken, installationId);
        pendingOAuthSession = {
          tokens,
          login: user.login,
          installationId,
        };
        return {
          ok: true,
          login: user.login,
          repos,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          login: null,
          repos: [],
          error: err instanceof Error ? err.message : "Could not complete GitHub sign-in.",
        };
      }
    }),
);

export interface GitHubSyncOutcome {
  readonly ok: boolean;
  readonly offline: boolean;
  readonly action: "connected" | "pulled" | "pushed" | "merged" | "unchanged" | "error";
  readonly source: string | null;
  readonly connection: GitHubConnectionView | null;
  readonly commits: readonly GitHubRemoteCommit[];
  readonly error: string | null;
}

async function getOptionalWasmFormatter(): Promise<((s: string) => string) | undefined> {
  try {
    const tools = await ensureWasmReady();
    return tools.formatDocument;
  } catch {
    return undefined;
  }
}

function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return msg.includes("failed to fetch") || msg.includes("network") || msg.includes("offline");
}

async function connectAndInitialSync(
  config: GitHubSyncConfig,
  localSource: string,
  isDefaultDemo: boolean,
): Promise<GitHubSyncOutcome> {
  try {
    const pull = await pullRemoteLeaf(config, { ignoreEtag: true });

    if (pull.status === "missing") {
      // Brand new repo or no `study.leaf` yet — seed it cleanly from current study
      const pushed = await pushRemoteLeaf(pull.config, localSource, "Initial study.leaf commit");
      activeGitHubConfig = pushed.config;
      await saveIdbGitHubConfig(activeGitHubConfig);
      const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
        commits: [] as GitHubRemoteCommit[],
        config: activeGitHubConfig!,
      }));
      activeGitHubConfig = log.config;
      return {
        ok: true,
        offline: false,
        action: "connected",
        source: pushed.source,
        connection: toConnectionView(activeGitHubConfig),
        commits: log.commits,
        error: null,
      };
    }

    if (pull.status === "pulled") {
      let nextSource = pull.content;
      let finalCfg = pull.config;
      let action: GitHubSyncOutcome["action"] = "connected";

      // If this device only holds the untouched demo preset, adopt remote cleanly without polluting the user's repo.
      // If the user already made real local edits, run a deduplicated union merge and push back!
      const sameText = localSource.replace(/\r\n/g, "\n").trim() === pull.content.replace(/\r\n/g, "\n").trim();
      if (!isDefaultDemo && !sameText) {
        const formatFn = await getOptionalWasmFormatter();
        const merged = mergeLeafForSync(localSource, pull.content, null, formatFn);
        if (merged.merged.replace(/\r\n/g, "\n").trim() !== pull.content.replace(/\r\n/g, "\n").trim()) {
          const pushed = await pushRemoteLeaf(pull.config, merged.merged, "Merge local study.leaf on connect", {
            formatFn,
          });
          nextSource = pushed.source;
          finalCfg = pushed.config;
          action = "merged";
        } else {
          nextSource = pull.content;
        }
      }

      activeGitHubConfig = finalCfg;
      await saveIdbGitHubConfig(activeGitHubConfig);
      const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
        commits: [] as GitHubRemoteCommit[],
        config: activeGitHubConfig!,
      }));
      activeGitHubConfig = log.config;
      return {
        ok: true,
        offline: false,
        action,
        source: nextSource,
        connection: toConnectionView(activeGitHubConfig),
        commits: log.commits,
        error: null,
      };
    }

    activeGitHubConfig = pull.config;
    await saveIdbGitHubConfig(activeGitHubConfig);
    return {
      ok: true,
      offline: false,
      action: "connected",
      source: null,
      connection: toConnectionView(activeGitHubConfig),
      commits: [],
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      offline: isNetworkError(err),
      action: "error",
      source: null,
      connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
      commits: [],
      error: err instanceof Error ? err.message : "Could not connect to GitHub repository.",
    };
  }
}

export const ConnectGitHubToken = Command.make(
  "ConnectGitHubToken",
  {
    args: {
      repoSlug: Schema.String,
      branch: Schema.String,
      path: Schema.String,
      token: Schema.String,
      localSource: Schema.String,
      isDefaultDemo: Schema.Boolean,
    },
  },
  ({ repoSlug, branch, path, token, localSource, isDefaultDemo }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      const slug = normalizeRepoSlug(repoSlug);
      if (!slug) {
        return {
          ok: false,
          offline: false,
          action: "error",
          source: null,
          connection: null,
          commits: [],
          error: "Enter a GitHub repository in owner/repo format (for example, yourname/bible-study).",
        };
      }
      const cleanToken = token.trim();
      if (!cleanToken) {
        return {
          ok: false,
          offline: false,
          action: "error",
          source: null,
          connection: null,
          commits: [],
          error: "Paste a fine-grained GitHub token with Contents (Read & Write) on that repository.",
        };
      }

      try {
        const user = await verifyGitHubToken(cleanToken);
        const cfg: GitHubSyncConfig = {
          mode: "token",
          login: user.login,
          owner: slug.owner,
          repo: slug.repo,
          branch: branch.trim() || "main",
          path: normalizeRepoFilePath(path),
          accessToken: cleanToken,
          refreshToken: null,
          expiresAt: null,
          installationId: null,
          remoteSha: null,
          etag: null,
          lastSyncedAt: null,
          baseSource: null,
        };
        return await connectAndInitialSync(cfg, localSource, isDefaultDemo);
      } catch (err) {
        return {
          ok: false,
          offline: isNetworkError(err),
          action: "error",
          source: null,
          connection: null,
          commits: [],
          error: err instanceof Error ? err.message : "Could not verify GitHub token.",
        };
      }
    }),
);

export const ConnectGitHubOAuthRepo = Command.make(
  "ConnectGitHubOAuthRepo",
  {
    args: {
      repoSlug: Schema.String,
      branch: Schema.String,
      path: Schema.String,
      localSource: Schema.String,
      isDefaultDemo: Schema.Boolean,
    },
  },
  ({ repoSlug, branch, path, localSource, isDefaultDemo }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!pendingOAuthSession) {
        return {
          ok: false,
          offline: false,
          action: "error",
          source: null,
          connection: null,
          commits: [],
          error: "GitHub sign-in session expired. Click Connect GitHub to sign in again.",
        };
      }
      const slug = normalizeRepoSlug(repoSlug);
      if (!slug) {
        return {
          ok: false,
          offline: false,
          action: "error",
          source: null,
          connection: null,
          commits: [],
          error: "Choose or enter a repository in owner/repo format.",
        };
      }
      const cfg: GitHubSyncConfig = {
        mode: "app",
        login: pendingOAuthSession.login,
        owner: slug.owner,
        repo: slug.repo,
        branch: branch.trim() || "main",
        path: normalizeRepoFilePath(path),
        accessToken: pendingOAuthSession.tokens.accessToken,
        refreshToken: pendingOAuthSession.tokens.refreshToken,
        expiresAt: pendingOAuthSession.tokens.expiresAt,
        installationId: pendingOAuthSession.installationId,
        remoteSha: null,
        etag: null,
        lastSyncedAt: null,
        baseSource: null,
      };
      const outcome = await connectAndInitialSync(cfg, localSource, isDefaultDemo);
      if (outcome.ok) {
        pendingOAuthSession = null;
      }
      return outcome;
    }),
);

export const PullGitHubStudy = Command.make(
  "PullGitHubStudy",
  {
    args: {
      localSource: Schema.String,
      ignoreEtag: Schema.Boolean,
    },
  },
  ({ localSource, ignoreEtag }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          offline: false,
          action: "unchanged",
          source: null,
          connection: null,
          commits: [],
          error: null,
        };
      }
      try {
        const pull = await pullRemoteLeaf(activeGitHubConfig, { ignoreEtag });
        if (pull.status === "unchanged") {
          activeGitHubConfig = pull.config;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          return {
            ok: true,
            offline: false,
            action: "unchanged",
            source: null,
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        if (pull.status === "missing") {
          // Push local study if remote file doesn't exist yet
          const pushed = await pushRemoteLeaf(pull.config, localSource, "Update study.leaf");
          activeGitHubConfig = pushed.config;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          return {
            ok: true,
            offline: false,
            action: "pushed",
            source: pushed.source,
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        const formatFn = await getOptionalWasmFormatter();
        const mergeRes = mergeLeafForSync(localSource, pull.content, activeGitHubConfig.baseSource, formatFn);

        if (mergeRes.strategy === "fast-forward-remote" || mergeRes.strategy === "identical") {
          activeGitHubConfig = pull.config;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          return {
            ok: true,
            offline: false,
            action: mergeRes.changed ? "pulled" : "unchanged",
            source: mergeRes.changed ? pull.content : null,
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        // Local has unpushed edits (either fast-forward-local or true 3-way merge) -> push cleanly!
        const pushed = await pushRemoteLeaf(
          pull.config,
          mergeRes.merged,
          mergeRes.strategy === "fast-forward-local" ? "Update study.leaf" : "Sync & merge study.leaf",
          { formatFn },
        );
        activeGitHubConfig = pushed.config;
        await saveIdbGitHubConfig(activeGitHubConfig);
        const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
          commits: [] as GitHubRemoteCommit[],
          config: activeGitHubConfig!,
        }));
        activeGitHubConfig = log.config;
        return {
          ok: true,
          offline: false,
          action: mergeRes.strategy === "fast-forward-local" ? "pushed" : "merged",
          source: pushed.source,
          connection: toConnectionView(activeGitHubConfig),
          commits: log.commits,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          offline: isNetworkError(err),
          action: "error",
          source: null,
          connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
          commits: [],
          error: err instanceof Error ? err.message : "Could not pull from GitHub.",
        };
      }
    }),
);

export const PushGitHubStudy = Command.make(
  "PushGitHubStudy",
  {
    args: {
      localSource: Schema.String,
      message: Schema.String,
    },
  },
  ({ localSource, message }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          offline: false,
          action: "unchanged",
          source: null,
          connection: null,
          commits: [],
          error: null,
        };
      }
      if (
        activeGitHubConfig.baseSource !== null &&
        activeGitHubConfig.baseSource.replace(/\r\n/g, "\n").trim() ===
          localSource.replace(/\r\n/g, "\n").trim()
      ) {
        return {
          ok: true,
          offline: false,
          action: "unchanged",
          source: null,
          connection: toConnectionView(activeGitHubConfig),
          commits: [],
          error: null,
        };
      }
      try {
        const formatFn = await getOptionalWasmFormatter();
        const pushed = await pushRemoteLeaf(activeGitHubConfig, localSource, message, { formatFn });
        activeGitHubConfig = pushed.config;
        await saveIdbGitHubConfig(activeGitHubConfig);
        const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
          commits: [] as GitHubRemoteCommit[],
          config: activeGitHubConfig!,
        }));
        activeGitHubConfig = log.config;
        return {
          ok: true,
          offline: false,
          action: pushed.status,
          source: pushed.source,
          connection: toConnectionView(activeGitHubConfig),
          commits: log.commits,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          offline: isNetworkError(err),
          action: "error",
          source: null,
          connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
          commits: [],
          error: err instanceof Error ? err.message : "Could not push commit to GitHub.",
        };
      }
    }),
);

let debouncePushTimer: ReturnType<typeof setTimeout> | null = null;
let debouncePushResolver: ((v: { readonly rev: number; readonly flush: boolean }) => void) | null = null;

export const DebounceGitHubPush = Command.make(
  "DebounceGitHubPush",
  { args: { rev: Schema.Number, delayMs: Schema.Number } },
  ({ rev, delayMs }) =>
    Effect.promise<{ readonly rev: number; readonly flush: boolean }>(
      () =>
        new Promise((resolve) => {
          if (debouncePushTimer !== null) {
            clearTimeout(debouncePushTimer);
            debouncePushTimer = null;
          }
          if (debouncePushResolver) {
            debouncePushResolver({ rev: -1, flush: false });
            debouncePushResolver = null;
          }
          debouncePushResolver = resolve;
          debouncePushTimer = setTimeout(() => {
            debouncePushTimer = null;
            const r = debouncePushResolver;
            debouncePushResolver = null;
            r?.({ rev, flush: true });
          }, delayMs);
        }),
    ),
);

export const DisconnectGitHub = Command.make("DisconnectGitHub", {}, () =>
  Effect.promise(async () => {
    activeGitHubConfig = null;
    pendingOAuthSession = null;
    if (debouncePushTimer !== null) {
      clearTimeout(debouncePushTimer);
      debouncePushTimer = null;
    }
    await saveIdbGitHubConfig(null);
    return Component.noop;
  }),
);

export const LoadFullBsb = Command.make("LoadFullBsb", {}, () =>
  Effect.promise(() => loadFullBsbCorpus()),
);

export const LoadKjv = Command.make("LoadKjv", {}, () =>
  Effect.promise(() => loadKjvTranslation()),
);

export const LoadStudyTools = Command.make("LoadStudyTools", {}, () =>
  Effect.promise(() => ensureStudyTools().then(() => true)),
);

let cachedSkillMd: string | null = null;

export const LoadSkillMd = Command.make("LoadSkillMd", {}, () =>
  Effect.promise(async () => {
    if (cachedSkillMd !== null) return cachedSkillMd;
    try {
      const resp = await fetch("/skills/interleaf/SKILL.md");
      if (resp.ok) {
        cachedSkillMd = await resp.text();
        return cachedSkillMd;
      }
    } catch {
      // Offline fallback below
    }
    return "# Interleaf Agent Skill\n\nFetch `/skills/interleaf/SKILL.md` for the full specification.";
  }),
);

export const LoadFontStyle = Command.make(
  "LoadFontStyle",
  { args: { family: Schema.Literals(["mono", "literata"]) } },
  ({ family }) =>
    Effect.sync(() => {
      ensureFontStylesheet(family);
      return Component.noop;
    }),
);

export const FormatWithWasm = Command.make(
  "FormatWithWasm",
  { args: { source: Schema.String } },
  ({ source }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      return tools.formatDocument(source);
    }),
);

export const OrderWithWasm = Command.make(
  "OrderWithWasm",
  {
    args: {
      source: Schema.String,
      mode: Schema.Literals(["canonical", "chronological", "recent", "date-added", "date-modified"]),
      commits: Schema.Array(CommitSchema),
      openScript: Schema.Boolean,
    },
  },
  ({ source, mode, commits, openScript }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      return {
        source: tools.orderDocument(source, mode, commits),
        mode,
        openScript,
      };
    }),
);

export const ImportWithWasm = Command.make(
  "ImportWithWasm",
  { args: { filename: Schema.String, content: Schema.String } },
  ({ filename, content }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      const imported = tools.importToLeaf(content, { filename });
      const counts: string[] = [];
      if (imported.importedMarks > 0) counts.push(`${imported.importedMarks} marks`);
      if (imported.importedNotes > 0) counts.push(`${imported.importedNotes} notes`);
      if (imported.importedXrefs > 0) counts.push(`${imported.importedXrefs} xrefs`);
      if (imported.importedReads > 0) counts.push(`${imported.importedReads} reads`);
      const summary = counts.length > 0 ? counts.join(" · ") : "0 artifacts detected";
      const defaultTag =
        imported.format === "leaf"
          ? ""
          : tools.normalizeTag(imported.format) ?? tools.tagFromFilename(filename) ?? "";
      return {
        filename,
        format: imported.format,
        leafSource: imported.source,
        tag: defaultTag,
        summary,
        warningCount: imported.warnings.length,
      };
    }),
);

export function downloadBlobFile(filename: string, data: string | Uint8Array, mime: string): void {
  let blobPart: BlobPart;
  if (typeof data === "string") {
    blobPart = data;
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    blobPart = copy;
  }
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportGitBundleFile(args: {
  readonly filename: string;
  readonly authorName: string;
  readonly commits: readonly SavedCommit[];
  readonly currentSource: string;
  readonly currentLayers: readonly SavedOverlayLayer[];
}): Promise<number> {
  const { buildGitBundle } = await import("./core/git-bundle");
  const cleanAuthor = args.authorName.replace(/^human:/, "").trim() || "Interleaf User";
  const authorEmail = `${cleanAuthor.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "study"}@interleaf.local`;

  const toFiles = (src: string, layers: readonly SavedOverlayLayer[]) => [
    { path: "study.leaf", content: src },
    ...layers.map((l) => ({
      path: l.name.endsWith(".leaf") ? l.name : `${l.name}.leaf`,
      content: l.source,
    })),
  ];

  const list: StudyCommitInput[] = args.commits.map((c) => ({
    message: c.message,
    timestampSec: c.timestampSec,
    authorName: cleanAuthor,
    authorEmail,
    files: toFiles(c.source, c.layers),
  }));

  const last = args.commits[args.commits.length - 1];
  const layersKey = (ls: readonly SavedOverlayLayer[]) =>
    ls.map((l) => `${l.name}:${l.source}`).join("\0");
  if (!last || last.source !== args.currentSource || layersKey(last.layers) !== layersKey(args.currentLayers)) {
    list.push({
      message: last ? "Working snapshot" : "Initial study snapshot",
      timestampSec: Math.floor(Date.now() / 1000),
      authorName: cleanAuthor,
      authorEmail,
      files: toFiles(args.currentSource, args.currentLayers),
    });
  }

  const bundle = await buildGitBundle(list, "main");
  const outName = args.filename.endsWith(".bundle") ? args.filename : `${args.filename}.bundle`;
  downloadBlobFile(outName, bundle.bytes, "application/octet-stream");
  return bundle.commitCount;
}

export const ExportLeafFile = Command.make(
  "ExportLeafFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const outName = filename.endsWith(".leaf") ? filename : `${filename}.leaf`;
      downloadBlobFile(outName, source, "text/plain;charset=utf-8");
      return Component.noop;
    }),
);

export const ExportGitBundle = Command.make(
  "ExportGitBundle",
  {
    args: {
      filename: Schema.String,
      authorName: Schema.String,
      commits: Schema.Array(CommitSchema),
      currentSource: Schema.String,
      currentLayers: Schema.Array(OverlayLayerSchema),
    },
  },
  (args) =>
    Effect.promise(async () => {
      await exportGitBundleFile(args);
      return Component.noop;
    }),
);

function fallbackCopy(text: string): void {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {
    // Ignore if browser blocks legacy copy
  }
  ta.remove();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    fallbackCopy(text);
    return true;
  } catch {
    return false;
  }
}

export const NavigateToUrl = Command.make(
  "NavigateToUrl",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      flushPendingSave();
      if (globalThis.window?.location) {
        globalThis.window.location.href = url;
      }
      return Component.noop;
    }),
);

export const CopyToClipboard = Command.make(
  "CopyToClipboard",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.sync(() => {
      void copyTextToClipboard(text);
      return Component.noop;
    }),
);

export const CopySkillFromUrl = Command.make("CopySkillFromUrl", {}, () =>
  Effect.promise(async () => {
    let text = cachedSkillMd;
    if (text === null) {
      try {
        const resp = await fetch("/skills/interleaf/SKILL.md");
        if (resp.ok) {
          text = await resp.text();
          cachedSkillMd = text;
        }
      } catch {
        // Ignore fetch errors
      }
    }
    if (text) {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    }
    return Component.noop;
  }),
);

export const CaptureSelectedPhrase = Command.make(
  "CaptureSelectedPhrase",
  {},
  () =>
    Effect.sync(() => {
      const text = globalThis.window?.getSelection?.()?.toString().trim() ?? "";
      return text.length >= 3 && text.length <= 120 ? text : null;
    }),
);

export interface ImportedDiskFile {
  readonly filename: string;
  readonly content: string;
}

export const ImportLeafFile = Command.make(
  "ImportLeafFile",
  {},
  () =>
    Effect.promise<ImportedDiskFile | null>(
      () =>
        new Promise((resolve) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept =
            ".leaf,.jsonl,.ndjson,.md,.markdown,.txt,.csv,.tsv,.json,text/plain,text/markdown,text/csv,application/json,application/x-ndjson";
          input.onchange = () => {
            const file = input.files?.[0];
            if (!file) {
              resolve(null);
              return;
            }
            file.text().then(
              (content) => resolve({ filename: file.name, content }),
              () => resolve(null),
            );
          };
          input.oncancel = () => resolve(null);
          input.click();
        }),
    ),
);
