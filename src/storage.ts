import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import type { StudyCommitInput } from "./core/git-bundle";
import { parseDocument } from "./core/parser";
import {
  buildGitHubConnectUrl,
  computeLayersSignature,
  consumeOAuthState,
  createOAuthState,
  exchangeGitHubOAuthCode,
  fetchGitHubOAuthConfig,
  fetchRemoteCommitLog,
  fetchRemoteFileAtRef,
  type GitHubOAuthServerConfig,
  type GitHubRemoteCommit,
  type GitHubRepoOption,
  type GitHubSyncConfig,
  type GitHubTokenBundle,
  listAccessibleGitHubRepos,
  makeBlankLeafSource,
  normalizeRepoFilePath,
  normalizeRepoSlug,
  pullRemoteLayers,
  pullRemoteLeaf,
  pushRemoteStudyAndLayers,
  type RemoteLayerFile,
  sanitizeLayerFilename,
  verifyGitHubToken,
} from "./core/github-sync";
import {
  buildAccountLeafUrl,
  exchangeAccountOAuthCode,
  liveAccountClient,
  loadSavedAccountGrant,
  startAccountOAuthSignIn,
  type AccountEvent,
  type AccountGrant,
  type AccountLeafStats,
  type AccountSyncStatus,
  type ColdBackupStatus,
} from "./core/account-sync";
import { exportToCsv, exportToHtml, exportToJson, exportToMarkdown } from "./core/exporters";
import {
  loadCachedRemoteSnapshot,
  loadIdbVault,
  saveCachedRemoteSnapshot,
  saveIdbGitHubConfig,
  saveIdbObsidianFolder,
  saveIdbWorkspace,
} from "./core/idb-store";
import {
  pickLocalObsidianFolder,
  supportsLocalFolderSync,
  syncLocalObsidianFolder,
  type ObsidianFolderConfig,
  type ObsidianFolderHandleLike,
  type ObsidianSyncOutcome,
} from "./core/obsidian-sync";
import { mergeLeafForSync } from "./core/sync-merge";
import { hasSemanticLeafChanges, resolveCommitMessage } from "./core/workspace";
import {
  demoStudyProvider,
  loadBookBsb,
  loadBookKjv,
  loadFullBsbCorpus,
  loadKjvTranslation,
  loadRouteBibleSuggestions,
  loadStrongsLexicon,
} from "./demo-provider";
import { buildShareUrl, sliceLeafByQuery } from "./core/share";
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
export type SavedOrderMode = "recent" | "canonical" | "chronological";
export type SavedMarginNotes = "markers" | "preview";

export function normalizeSavedOrderMode(raw: string | undefined | null): SavedOrderMode {
  switch (raw) {
    case "canonical":
      return "canonical";
    case "chronological":
    case "date-added":
      return "chronological";
    case "recent":
    case "date-modified":
    default:
      return "recent";
  }
}

export interface SavedWorkspace {
  readonly source: string;
  readonly layers?: readonly SavedOverlayLayer[];
  readonly commits?: readonly SavedCommit[];
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly marginNotes?: SavedMarginNotes;
  readonly theme: "paper" | "ink";
  readonly font?: SavedReadingFont;
  readonly orderMode?: SavedOrderMode;
  readonly authorId?: string;
  readonly keybindings?: Readonly<Record<string, string>>;
  readonly omniHistory?: readonly string[];
}

export interface GitHubConnectionView {
  readonly login: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly lastSyncedAt: number | null;
  readonly autoSync: boolean;
  readonly remoteExists: boolean;
  readonly syncedSource: string | null;
  readonly syncedLayersSig: string;
}

function toConnectionView(cfg: GitHubSyncConfig): GitHubConnectionView {
  return {
    login: cfg.login,
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch,
    path: cfg.path,
    lastSyncedAt: cfg.lastSyncedAt,
    autoSync: Boolean(cfg.autoSync),
    remoteExists: cfg.remoteSha !== null,
    syncedSource: cfg.baseSource,
    syncedLayersSig: cfg.syncedLayersSig ?? "",
  };
}

// Active GitHub sync config, linked Obsidian folder handle, hydrated account grant & pending OAuth session (held in memory + IndexedDB)
let activeGitHubConfig: GitHubSyncConfig | null = null;
let activeObsidianHandle: ObsidianFolderHandleLike | null = null;
let activeObsidianConfig: ObsidianFolderConfig | null = null;
let activeAccountGrant: AccountGrant | null = null;
let pendingRemoteContent: string | null = null;
let pendingRemoteLayers: readonly SavedOverlayLayer[] | null = null;

export interface ObsidianFolderView {
  readonly folderName: string;
  readonly lastSyncedAt: number | null;
}

export {
  buildAccountLeafUrl,
  supportsLocalFolderSync,
  type AccountEvent,
  type AccountGrant,
  type AccountLeafStats,
  type AccountSyncStatus,
  type ColdBackupStatus,
  type ObsidianSyncOutcome,
};

let fileDropBridgeInstalled = false;

/**
 * Installs a single whole-window drag-and-drop bridge so any reader can drop
 * a Logos, YouVersion, route.bible, Obsidian/Markdown, CSV, TSK, or `.leaf` file
 * anywhere on the page and start reading locally in seconds.
 */
export function ensureFileDropBridge(): void {
  if (fileDropBridgeInstalled || typeof window === "undefined" || typeof document === "undefined") return;
  fileDropBridgeInstalled = true;
  let dragDepth = 0;

  const hasFiles = (ev: DragEvent): boolean =>
    Boolean(ev.dataTransfer && Array.from(ev.dataTransfer.types ?? []).includes("Files"));

  window.addEventListener("dragenter", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    dragDepth++;
    if (dragDepth === 1) {
      document.dispatchEvent(new CustomEvent("interleaf:drop-hover", { detail: true }));
    }
  });

  window.addEventListener("dragover", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
  });

  window.addEventListener("dragleave", (ev) => {
    if (dragDepth <= 0) return;
    ev.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      document.dispatchEvent(new CustomEvent("interleaf:drop-hover", { detail: false }));
    }
  });

  window.addEventListener("drop", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    dragDepth = 0;
    document.dispatchEvent(new CustomEvent("interleaf:drop-hover", { detail: false }));
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    void file.text().then(
      (content) => {
        document.dispatchEvent(
          new CustomEvent("interleaf:drop-file", { detail: { filename: file.name, content } }),
        );
      },
      () => {
        // Ignore unreadable dropped files
      },
    );
  });

  // Auto-parse clipboard pastes (⌘V / Ctrl+V) outside editable fields when they look like Bible study exports
  window.addEventListener("paste", (ev) => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.isContentEditable)
    ) {
      return;
    }
    const html = ev.clipboardData?.getData("text/html")?.trim() ?? "";
    const text = ev.clipboardData?.getData("text/plain")?.trim() ?? "";
    const payload = text || html;
    if (!payload || payload.length < 6) return;
    const looksLikeStudy =
      /^@[1-3]?[A-Z]{2,3}\.\d+/m.test(payload) ||
      /\b(?:[1-3]\s+)?[A-Za-z]{2,15}\s+\d{1,3}:\d{1,3}\b/.test(payload) ||
      /\b[1-3]?[A-Z]{2,3}\.\d{1,3}\.\d{1,3}\b/.test(payload) ||
      /^\s*[\[{]/.test(payload) ||
      /^Reference,|^Highlight,|^From Verse\t/i.test(payload);
    if (!looksLikeStudy) return;
    ev.preventDefault();
    const useHtml = Boolean(html && !text.includes("@") && !/^\s*[\[{]/.test(text) && /ref\.ly\/|logosres:|<blockquote|<h[1-6]/i.test(html));
    document.dispatchEvent(
      new CustomEvent("interleaf:drop-file", {
        detail: {
          filename: useHtml ? "pasted-study.html" : "pasted-study.txt",
          content: useHtml ? html : text,
        },
      }),
    );
  });
}

function remoteLayersToSaved(remote: readonly RemoteLayerFile[]): SavedOverlayLayer[] {
  return remote.map((r) => ({
    id: `layer:${sanitizeLayerFilename(r.name)}`,
    name: sanitizeLayerFilename(r.name),
    source: r.source,
    enabled: true,
  }));
}

function mergeOverlayLayers(
  local: readonly SavedOverlayLayer[],
  remote: readonly SavedOverlayLayer[],
): SavedOverlayLayer[] {
  const byName = new Map<string, SavedOverlayLayer>();
  for (const r of remote) {
    byName.set(sanitizeLayerFilename(r.name), r);
  }
  for (const l of local) {
    byName.set(sanitizeLayerFilename(l.name), l);
  }
  return [...byName.values()];
}

function snapshotCacheKey(cfg: Pick<GitHubSyncConfig, "owner" | "repo" | "path">, ref: string): string {
  return `${cfg.owner}/${cfg.repo}@${ref}:${normalizeRepoFilePath(cfg.path)}`;
}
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
  baseWorkspace?: Partial<SavedWorkspace> | null,
): Partial<SavedWorkspace> {
  const existing = baseWorkspace ?? loadSavedWorkspace() ?? {};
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

async function flushPendingSaveAsync(): Promise<void> {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const payload = pendingSavePayload;
  if (!payload) return;
  pendingSavePayload = null;
  writeFastBootMirror(payload);
  try {
    await saveIdbWorkspace(payload);
  } catch {
    // Fast-boot mirror already holds the payload if IDB fails
  }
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
      marginNotes: Schema.Literals(["markers", "preview"]),
      theme: Schema.Literals(["paper", "ink"]),
      font: Schema.Literals(["newsreader", "literata", "sans", "mono"]),
      orderMode: Schema.Literals(["recent", "canonical", "chronological"]),
      authorId: Schema.String,
      keybindings: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      omniHistory: Schema.optional(Schema.Array(Schema.String)),
    },
  },
  (args) =>
    Effect.sync(() => {
      scheduleSave(args);
      return Component.noop;
    }),
);

export interface AccountConnectionView {
  readonly userId: string;
  readonly userName: string;
  readonly origin: string;
}

export interface VaultHydrationResult {
  readonly workspace: SavedWorkspace | null;
  readonly commits: readonly SavedCommit[];
  readonly oauthEnabled: boolean;
  readonly connection: GitHubConnectionView | null;
  readonly obsidianFolder: ObsidianFolderView | null;
  readonly account: AccountConnectionView | null;
  readonly accountJustSignedIn: boolean;
  readonly accountError: string | null;
  readonly oauthCallback: { readonly code: string; readonly installationId: number | null } | null;
  readonly oauthError: string | null;
}

export const HydrateVault = Command.make("HydrateVault", {}, () =>
  Effect.promise<VaultHydrationResult>(async () => {
    ensureFileDropBridge();
    const [idb, serverCfg] = await Promise.all([loadIdbVault(), fetchGitHubOAuthConfig()]);
    cachedOAuthServerCfg = serverCfg;

    if (idb?.github) {
      activeGitHubConfig = idb.github;
    }
    if (idb?.obsidianFolder) {
      activeObsidianHandle = idb.obsidianFolder.handle;
      activeObsidianConfig = idb.obsidianFolder.config;
    }

    // Detect OAuth callback query parameters (route.bible ?rb_auth=1 or GitHub ?code=...) and clean URL immediately
    let oauthCallback: { readonly code: string; readonly installationId: number | null } | null = null;
    let oauthError: string | null = null;
    let accountGrant: AccountGrant | null = loadSavedAccountGrant();
    let accountJustSignedIn = false;
    let accountError: string | null = null;
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const isRbAuth = params.get("rb_auth") === "1";
      const code = params.get("code");
      const state = params.get("state");
      const ghErr = params.get("error");
      const ghErrDesc = params.get("error_description");
      const instRaw = params.get("installation_id");

      if (isRbAuth && (code || ghErr)) {
        params.delete("rb_auth");
        params.delete("code");
        params.delete("state");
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
          accountError = ghErrDesc || "route.bible sign-in was cancelled.";
        } else if (code) {
          const exchanged = await exchangeAccountOAuthCode(code, state);
          if (exchanged.ok && exchanged.grant) {
            accountGrant = exchanged.grant;
            accountJustSignedIn = true;
          } else {
            accountError = exchanged.error || "Could not finish route.bible sign-in.";
          }
        }
      } else if (code || ghErr) {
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

    // Defer liveAccountClient.connect() until VaultHydrated commits the IDB workspace
    // into App.ts state — eliminates any race where a server snapshot arrives before
    // local saved/imported study content has hydrated.
    activeAccountGrant = accountGrant;

    return {
      workspace: idb?.workspace ?? null,
      commits: idb?.commits ?? [],
      oauthEnabled: serverCfg.oauthEnabled,
      connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
      obsidianFolder: activeObsidianConfig
        ? {
            folderName: activeObsidianConfig.folderName,
            lastSyncedAt: activeObsidianConfig.lastSyncedAt,
          }
        : null,
      account: accountGrant
        ? {
            userId: accountGrant.userId,
            userName: accountGrant.userName,
            origin: accountGrant.origin,
          }
        : null,
      accountJustSignedIn,
      accountError,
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
      await flushPendingSaveAsync();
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
  readonly action:
    | "connected"
    | "needs_init"
    | "needs_choice"
    | "pulled"
    | "pushed"
    | "merged"
    | "unchanged"
    | "error";
  readonly source: string | null;
  readonly layers: readonly SavedOverlayLayer[] | null;
  readonly remoteLineCount: number;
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

function countNonEmptyLines(text: string): number {
  return text.split(/\r?\n/).filter((l) => l.trim()).length;
}

async function connectAndInitialSync(
  config: GitHubSyncConfig,
  localSource: string,
  isDefaultDemo: boolean,
): Promise<GitHubSyncOutcome> {
  try {
    // Pure read-only inspect on connect — NEVER silently push sample/local data to the user's repo!
    const pull = await pullRemoteLeaf(config, { ignoreEtag: true });

    if (pull.status === "missing") {
      pendingRemoteContent = null;
      pendingRemoteLayers = null;
      activeGitHubConfig = {
        ...pull.config,
        autoSync: false,
        remoteSha: null,
        baseSource: null,
        syncedLayerNames: [],
        syncedLayersSig: "",
      };
      await saveIdbGitHubConfig(activeGitHubConfig);
      return {
        ok: true,
        offline: false,
        action: "needs_init",
        source: null,
        layers: null,
        remoteLineCount: 0,
        connection: toConnectionView(activeGitHubConfig),
        commits: [],
        error: null,
      };
    }

    if (pull.status === "pulled") {
      const sameText = localSource.replace(/\r\n/g, "\n").trim() === pull.content.replace(/\r\n/g, "\n").trim();
      const [log, layersRes] = await Promise.all([
        fetchRemoteCommitLog(pull.config).catch(() => ({
          commits: [] as GitHubRemoteCommit[],
          config: pull.config,
        })),
        pullRemoteLayers(pull.config).catch(() => ({
          layers: [] as RemoteLayerFile[],
          config: pull.config,
        })),
      ]);
      const finalCfg: GitHubSyncConfig = {
        ...log.config,
        syncedLayerNames: layersRes.config.syncedLayerNames ?? [],
        syncedLayersSig: layersRes.config.syncedLayersSig ?? "",
        autoSync: false,
      };
      activeGitHubConfig = finalCfg;
      await saveIdbGitHubConfig(activeGitHubConfig);
      if (log.commits[0]?.sha) {
        void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, log.commits[0].sha), pull.content);
      }
      const remoteLayers = remoteLayersToSaved(layersRes.layers);

      // If this device only holds the untouched demo preset (or matches remote already),
      // safely adopt remote read-only with zero writes to GitHub.
      if (isDefaultDemo || sameText) {
        pendingRemoteContent = null;
        pendingRemoteLayers = null;
        return {
          ok: true,
          offline: false,
          action: "connected",
          source: pull.content,
          layers: remoteLayers.length > 0 ? remoteLayers : null,
          remoteLineCount: countNonEmptyLines(pull.content),
          connection: toConnectionView(activeGitHubConfig),
          commits: log.commits,
          error: null,
        };
      }

      // Both local (user-edited) and remote have distinct content — pause and let the user choose!
      pendingRemoteContent = pull.content;
      pendingRemoteLayers = remoteLayers;
      return {
        ok: true,
        offline: false,
        action: "needs_choice",
        source: null,
        layers: null,
        remoteLineCount: countNonEmptyLines(pull.content),
        connection: toConnectionView(activeGitHubConfig),
        commits: log.commits,
        error: null,
      };
    }

    activeGitHubConfig = { ...pull.config, autoSync: false };
    await saveIdbGitHubConfig(activeGitHubConfig);
    return {
      ok: true,
      offline: false,
      action: "connected",
      source: null,
      layers: null,
      remoteLineCount: 0,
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
      layers: null,
      remoteLineCount: 0,
      connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
      commits: [],
      error: err instanceof Error ? err.message : "Could not connect to GitHub repository.",
    };
  }
}

export const ResolveGitHubInit = Command.make(
  "ResolveGitHubInit",
  {
    args: {
      mode: Schema.Literals(["blank", "push_current", "load_remote", "merge_push", "keep_local"]),
      localSource: Schema.String,
      layers: Schema.Array(OverlayLayerSchema),
    },
  },
  ({ mode, localSource, layers }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          offline: false,
          action: "error",
          source: null,
          layers: null,
          remoteLineCount: 0,
          connection: null,
          commits: [],
          error: "No GitHub repository is connected.",
        };
      }
      try {
        if (mode === "blank") {
          const blankSource = makeBlankLeafSource(activeGitHubConfig.login);
          const pushed = await pushRemoteStudyAndLayers(activeGitHubConfig, blankSource, [], "Initialize study.leaf");
          activeGitHubConfig = pushed.config;
          pendingRemoteContent = null;
          pendingRemoteLayers = null;
          await saveIdbGitHubConfig(activeGitHubConfig);
          if (pushed.commitSha) {
            void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, pushed.commitSha), pushed.source);
          }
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
            layers: [],
            remoteLineCount: countNonEmptyLines(pushed.source),
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        if (mode === "push_current") {
          const pushed = await pushRemoteStudyAndLayers(
            activeGitHubConfig,
            localSource,
            layers,
            "Initial study.leaf commit",
          );
          activeGitHubConfig = pushed.config;
          pendingRemoteContent = null;
          pendingRemoteLayers = null;
          await saveIdbGitHubConfig(activeGitHubConfig);
          if (pushed.commitSha) {
            void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, pushed.commitSha), pushed.source);
          }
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
            layers: null,
            remoteLineCount: countNonEmptyLines(pushed.source),
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        // Remaining modes operate on an existing remote `study.leaf`
        let remoteText = pendingRemoteContent;
        let remoteLayers = pendingRemoteLayers;
        if (remoteText === null) {
          const freshPull = await pullRemoteLeaf(activeGitHubConfig, { ignoreEtag: true });
          if (freshPull.status === "pulled") {
            activeGitHubConfig = freshPull.config;
            remoteText = freshPull.content;
          }
        }
        if (remoteText === null) {
          return {
            ok: false,
            offline: false,
            action: "needs_init",
            source: null,
            layers: null,
            remoteLineCount: 0,
            connection: toConnectionView(activeGitHubConfig),
            commits: [],
            error: null,
          };
        }
        if (remoteLayers === null) {
          const lr = await pullRemoteLayers(activeGitHubConfig).catch(() => ({
            layers: [] as RemoteLayerFile[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = lr.config;
          remoteLayers = remoteLayersToSaved(lr.layers);
        }

        if (mode === "load_remote") {
          activeGitHubConfig = { ...activeGitHubConfig, baseSource: remoteText };
          pendingRemoteContent = null;
          pendingRemoteLayers = null;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          return {
            ok: true,
            offline: false,
            action: "pulled",
            source: remoteText,
            layers: remoteLayers,
            remoteLineCount: countNonEmptyLines(remoteText),
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        if (mode === "keep_local") {
          activeGitHubConfig = { ...activeGitHubConfig, baseSource: remoteText };
          pendingRemoteContent = null;
          pendingRemoteLayers = null;
          await saveIdbGitHubConfig(activeGitHubConfig);
          return {
            ok: true,
            offline: false,
            action: "unchanged",
            source: null,
            layers: null,
            remoteLineCount: countNonEmptyLines(remoteText),
            connection: toConnectionView(activeGitHubConfig),
            commits: [],
            error: null,
          };
        }

        // mode === "merge_push"
        const formatFn = await getOptionalWasmFormatter();
        const merged = mergeLeafForSync(localSource, remoteText, null, formatFn);
        const mergedLayers = mergeOverlayLayers(layers, remoteLayers);
        const pushed = await pushRemoteStudyAndLayers(
          activeGitHubConfig,
          merged.merged,
          mergedLayers,
          "Merge local study.leaf with GitHub",
          { formatFn },
        );
        activeGitHubConfig = pushed.config;
        pendingRemoteContent = null;
        pendingRemoteLayers = null;
        await saveIdbGitHubConfig(activeGitHubConfig);
        if (pushed.commitSha) {
          void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, pushed.commitSha), pushed.source);
        }
        const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
          commits: [] as GitHubRemoteCommit[],
          config: activeGitHubConfig!,
        }));
        activeGitHubConfig = log.config;
        return {
          ok: true,
          offline: false,
          action: "merged",
          source: pushed.source,
          layers: mergedLayers,
          remoteLineCount: countNonEmptyLines(pushed.source),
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
          layers: null,
          remoteLineCount: 0,
          connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
          commits: [],
          error: err instanceof Error ? err.message : "Could not initialize repository.",
        };
      }
    }),
);

export const SetGitHubAutoSync = Command.make(
  "SetGitHubAutoSync",
  { args: { enabled: Schema.Boolean } },
  ({ enabled }) =>
    Effect.promise(async () => {
      if (activeGitHubConfig) {
        activeGitHubConfig = { ...activeGitHubConfig, autoSync: enabled };
        await saveIdbGitHubConfig(activeGitHubConfig);
      }
      if (!enabled && debouncePushTimer !== null) {
        clearTimeout(debouncePushTimer);
        debouncePushTimer = null;
      }
      return Component.noop;
    }),
);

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
          layers: null,
          remoteLineCount: 0,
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
          layers: null,
          remoteLineCount: 0,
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
          autoSync: false,
        };
        return await connectAndInitialSync(cfg, localSource, isDefaultDemo);
      } catch (err) {
        return {
          ok: false,
          offline: isNetworkError(err),
          action: "error",
          source: null,
          layers: null,
          remoteLineCount: 0,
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
          layers: null,
          remoteLineCount: 0,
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
          layers: null,
          remoteLineCount: 0,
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
        autoSync: false,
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
      localLayers: Schema.Array(OverlayLayerSchema),
      ignoreEtag: Schema.Boolean,
    },
  },
  ({ localSource, localLayers, ignoreEtag }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          offline: false,
          action: "unchanged",
          source: null,
          layers: null,
          remoteLineCount: 0,
          connection: null,
          commits: [],
          error: null,
        };
      }
      try {
        const prevSyncedLayersSig = activeGitHubConfig.syncedLayersSig ?? "";
        const localLayersSig = computeLayersSignature(localLayers);
        const pull = await pullRemoteLeaf(activeGitHubConfig, { ignoreEtag });

        if (pull.status === "unchanged") {
          activeGitHubConfig = pull.config;
          let pulledLayers: readonly SavedOverlayLayer[] | null = null;
          if (ignoreEtag) {
            const lr = await pullRemoteLayers(activeGitHubConfig).catch(() => ({
              layers: [] as RemoteLayerFile[],
              config: activeGitHubConfig!,
            }));
            activeGitHubConfig = lr.config;
            const remoteSig = lr.config.syncedLayersSig ?? "";
            if (remoteSig !== prevSyncedLayersSig && localLayersSig === prevSyncedLayersSig) {
              pulledLayers = remoteLayersToSaved(lr.layers);
            }
          }
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          return {
            ok: true,
            offline: false,
            action: pulledLayers !== null ? "pulled" : "unchanged",
            source: null,
            layers: pulledLayers,
            remoteLineCount: 0,
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        if (pull.status === "missing") {
          // Never silently push on pull when remote file does not exist — let user initialize explicitly
          activeGitHubConfig = {
            ...pull.config,
            remoteSha: null,
            baseSource: null,
            syncedLayerNames: [],
            syncedLayersSig: "",
          };
          await saveIdbGitHubConfig(activeGitHubConfig);
          return {
            ok: true,
            offline: false,
            action: "needs_init",
            source: null,
            layers: null,
            remoteLineCount: 0,
            connection: toConnectionView(activeGitHubConfig),
            commits: [],
            error: null,
          };
        }

        const [layersRes, formatFn] = await Promise.all([
          pullRemoteLayers(pull.config).catch(() => ({
            layers: [] as RemoteLayerFile[],
            config: pull.config,
          })),
          getOptionalWasmFormatter(),
        ]);
        const remoteLayers = remoteLayersToSaved(layersRes.layers);
        const remoteLayersSig = layersRes.config.syncedLayersSig ?? "";
        const pulledCfg: GitHubSyncConfig = {
          ...pull.config,
          accessToken: layersRes.config.accessToken,
          refreshToken: layersRes.config.refreshToken,
          expiresAt: layersRes.config.expiresAt,
          syncedLayerNames: layersRes.config.syncedLayerNames ?? [],
          syncedLayersSig: remoteLayersSig,
        };

        const localLayersDirty = localLayersSig !== prevSyncedLayersSig;
        const remoteLayersChanged = remoteLayersSig !== prevSyncedLayersSig;
        const resolvedLayers: readonly SavedOverlayLayer[] | null =
          remoteLayersChanged && !localLayersDirty
            ? remoteLayers
            : remoteLayersChanged && localLayersDirty
              ? mergeOverlayLayers(localLayers, remoteLayers)
              : null;

        const mergeRes = mergeLeafForSync(localSource, pull.content, activeGitHubConfig.baseSource, formatFn);

        if (
          (mergeRes.strategy === "fast-forward-remote" || mergeRes.strategy === "identical") &&
          !localLayersDirty
        ) {
          activeGitHubConfig = pulledCfg;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          if (log.commits[0]?.sha) {
            void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, log.commits[0].sha), pull.content);
          }
          return {
            ok: true,
            offline: false,
            action: mergeRes.changed || resolvedLayers !== null ? "pulled" : "unchanged",
            source: mergeRes.changed ? pull.content : null,
            layers: resolvedLayers,
            remoteLineCount: countNonEmptyLines(pull.content),
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        // Manual commit mode (default): never silently push during a pull!
        // Keep local edits ahead of remote as UNPUSHED (rebasing cleanly via 3-way merge if remote also moved).
        if (!activeGitHubConfig.autoSync) {
          activeGitHubConfig = pulledCfg;
          await saveIdbGitHubConfig(activeGitHubConfig);
          const log = await fetchRemoteCommitLog(activeGitHubConfig).catch(() => ({
            commits: [] as GitHubRemoteCommit[],
            config: activeGitHubConfig!,
          }));
          activeGitHubConfig = log.config;
          if (log.commits[0]?.sha) {
            void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, log.commits[0].sha), pull.content);
          }
          return {
            ok: true,
            offline: false,
            action: mergeRes.changed || resolvedLayers !== null ? "pulled" : "unchanged",
            source: mergeRes.changed ? mergeRes.merged : null,
            layers: resolvedLayers,
            remoteLineCount: countNonEmptyLines(pull.content),
            connection: toConnectionView(activeGitHubConfig),
            commits: log.commits,
            error: null,
          };
        }

        // Auto-sync enabled: push local edits + layers atomically
        const layersToPush = resolvedLayers ?? localLayers;
        const pushed = await pushRemoteStudyAndLayers(
          pulledCfg,
          mergeRes.merged,
          layersToPush,
          resolveCommitMessage(
            pull.content,
            mergeRes.merged,
            null,
            pulledCfg.path || "study.leaf",
            true,
          ),
          { formatFn },
        );
        activeGitHubConfig = pushed.config;
        await saveIdbGitHubConfig(activeGitHubConfig);
        if (pushed.commitSha) {
          void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, pushed.commitSha), pushed.source);
        }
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
          layers: resolvedLayers,
          remoteLineCount: countNonEmptyLines(pushed.source),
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
          layers: null,
          remoteLineCount: 0,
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
      layers: Schema.Array(OverlayLayerSchema),
      message: Schema.String,
    },
  },
  ({ localSource, layers, message }) =>
    Effect.promise<GitHubSyncOutcome>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          offline: false,
          action: "unchanged",
          source: null,
          layers: null,
          remoteLineCount: 0,
          connection: null,
          commits: [],
          error: null,
        };
      }
      const sameSource =
        activeGitHubConfig.baseSource !== null &&
        !hasSemanticLeafChanges(activeGitHubConfig.baseSource, localSource);
      const sameLayers = (activeGitHubConfig.syncedLayersSig ?? "") === computeLayersSignature(layers);
      if (sameSource && sameLayers) {
        return {
          ok: true,
          offline: false,
          action: "unchanged",
          source: null,
          layers: null,
          remoteLineCount: countNonEmptyLines(localSource),
          connection: toConnectionView(activeGitHubConfig),
          commits: [],
          error: null,
        };
      }
      try {
        const formatFn = await getOptionalWasmFormatter();
        const pushed = await pushRemoteStudyAndLayers(activeGitHubConfig, localSource, layers, message, {
          formatFn,
        });
        activeGitHubConfig = pushed.config;
        pendingRemoteContent = null;
        pendingRemoteLayers = null;
        await saveIdbGitHubConfig(activeGitHubConfig);
        if (pushed.commitSha) {
          void saveCachedRemoteSnapshot(snapshotCacheKey(activeGitHubConfig, pushed.commitSha), pushed.source);
        }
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
          layers: null,
          remoteLineCount: countNonEmptyLines(pushed.source),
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
          layers: null,
          remoteLineCount: 0,
          connection: activeGitHubConfig ? toConnectionView(activeGitHubConfig) : null,
          commits: [],
          error: err instanceof Error ? err.message : "Could not push commit to GitHub.",
        };
      }
    }),
);

export interface GitHubCommitDiffResult {
  readonly ok: boolean;
  readonly sha: string;
  readonly currentSource: string;
  readonly parentSource: string;
  readonly error: string | null;
}

export const FetchGitHubCommitDiff = Command.make(
  "FetchGitHubCommitDiff",
  {
    args: {
      sha: Schema.String,
      parentSha: Schema.NullOr(Schema.String),
    },
  },
  ({ sha, parentSha }) =>
    Effect.promise<GitHubCommitDiffResult>(async () => {
      if (!activeGitHubConfig) {
        return { ok: false, sha, currentSource: "", parentSource: "", error: "No GitHub repository connected." };
      }
      try {
        let cfg = activeGitHubConfig;
        const curKey = snapshotCacheKey(cfg, sha);
        let currentSource = await loadCachedRemoteSnapshot(curKey);
        if (currentSource === null) {
          const fetched = await fetchRemoteFileAtRef(cfg, sha);
          cfg = fetched.config;
          currentSource = fetched.content ?? "";
          void saveCachedRemoteSnapshot(curKey, currentSource);
        }

        let parentSource = "";
        if (parentSha) {
          const parentKey = snapshotCacheKey(cfg, parentSha);
          const cachedParent = await loadCachedRemoteSnapshot(parentKey);
          if (cachedParent !== null) {
            parentSource = cachedParent;
          } else {
            const fetchedParent = await fetchRemoteFileAtRef(cfg, parentSha);
            cfg = fetchedParent.config;
            parentSource = fetchedParent.content ?? "";
            void saveCachedRemoteSnapshot(parentKey, parentSource);
          }
        }

        if (cfg !== activeGitHubConfig) {
          activeGitHubConfig = cfg;
          await saveIdbGitHubConfig(activeGitHubConfig);
        }
        return { ok: true, sha, currentSource, parentSource, error: null };
      } catch (err) {
        return {
          ok: false,
          sha,
          currentSource: "",
          parentSource: "",
          error: err instanceof Error ? err.message : "Could not load commit diff from GitHub.",
        };
      }
    }),
);

export interface GitHubCommitRestoreResult {
  readonly ok: boolean;
  readonly sha: string;
  readonly shortSha: string;
  readonly message: string;
  readonly source: string | null;
  readonly error: string | null;
}

export const RestoreGitHubCommit = Command.make(
  "RestoreGitHubCommit",
  {
    args: {
      sha: Schema.String,
      shortSha: Schema.String,
      message: Schema.String,
    },
  },
  ({ sha, shortSha, message }) =>
    Effect.promise<GitHubCommitRestoreResult>(async () => {
      if (!activeGitHubConfig) {
        return {
          ok: false,
          sha,
          shortSha,
          message,
          source: null,
          error: "No GitHub repository connected.",
        };
      }
      try {
        let cfg = activeGitHubConfig;
        const key = snapshotCacheKey(cfg, sha);
        let content = await loadCachedRemoteSnapshot(key);
        if (content === null) {
          const fetched = await fetchRemoteFileAtRef(cfg, sha);
          cfg = fetched.config;
          content = fetched.content;
          if (content !== null) {
            void saveCachedRemoteSnapshot(key, content);
          }
        }
        if (cfg !== activeGitHubConfig) {
          activeGitHubConfig = cfg;
          await saveIdbGitHubConfig(activeGitHubConfig);
        }
        if (content === null) {
          return {
            ok: false,
            sha,
            shortSha,
            message,
            source: null,
            error: `File ${cfg.path} did not exist at commit ${shortSha}.`,
          };
        }
        return { ok: true, sha, shortSha, message, source: content, error: null };
      } catch (err) {
        return {
          ok: false,
          sha,
          shortSha,
          message,
          source: null,
          error: err instanceof Error ? err.message : "Could not load historical commit from GitHub.",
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
    pendingRemoteContent = null;
    pendingRemoteLayers = null;
    pendingOAuthSession = null;
    if (debouncePushTimer !== null) {
      clearTimeout(debouncePushTimer);
      debouncePushTimer = null;
    }
    await saveIdbGitHubConfig(null);
    return Component.noop;
  }),
);

export const LoadBookBsb = Command.make(
  "LoadBookBsb",
  { args: { book: Schema.String } },
  ({ book }) => Effect.promise(() => loadBookBsb(book)),
);

export const LoadBookKjv = Command.make(
  "LoadBookKjv",
  { args: { book: Schema.String } },
  ({ book }) => Effect.promise(() => loadBookKjv(book)),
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

export const LoadRouteBibleSuggestions = Command.make("LoadRouteBibleSuggestions", {}, () =>
  Effect.promise(() => loadRouteBibleSuggestions()),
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
  {
    args: {
      source: Schema.String,
      mode: Schema.Literals(["recent", "canonical", "chronological"]),
    },
  },
  ({ source, mode }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      const hasErrors = parseDocument(source).diagnostics.some((d) => d.severity === "error");
      return hasErrors ? tools.formatDocument(source) : tools.orderDocument(source, mode);
    }),
);

export const OrderWithWasm = Command.make(
  "OrderWithWasm",
  {
    args: {
      source: Schema.String,
      mode: Schema.Literals(["recent", "canonical", "chronological"]),
      openScript: Schema.Boolean,
    },
  },
  ({ source, mode, openScript }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      return {
        source: tools.orderDocument(source, mode),
        mode,
        openScript,
      };
    }),
);

export interface ImportWasmOutcome {
  readonly ok: boolean;
  readonly filename: string;
  readonly format: string;
  readonly leafSource: string;
  readonly tag: string;
  readonly summary: string;
  readonly warningCount: number;
  readonly warnings: readonly string[];
  readonly error: string | null;
  readonly hint: string | null;
}

function detectBinaryFileKind(filename: string, content: string): string | null {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (content.startsWith("%PDF-") || ext === "pdf") {
    return "PDF documents cannot be imported directly. Export your highlights or notes as plain text, Markdown (.md), CSV, or .leaf first.";
  }
  if (content.startsWith("SQLite format 3") || ext === "sqlite" || ext === "db" || ext === "sqlite3") {
    return "SQLite database files cannot be imported directly. Export your notes from Logos, Accordance, or Bible software as CSV, JSON, Markdown, or plain text first.";
  }
  if (content.startsWith("PK\u0003\u0004") || ext === "docx" || ext === "xlsx" || ext === "zip" || ext === "epub") {
    return `Archive or Office files (.${ext || "zip"}) cannot be imported directly. Export plain text, Markdown (.md), CSV, or .leaf instead.`;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "heic", "mp3", "mp4", "mov", "wasm"].includes(ext)) {
    return `Binary .${ext} files are not supported. Interleaf imports plain-text Bible study files.`;
  }
  const sample = content.slice(0, 4096);
  if (sample.includes("\u0000")) {
    return "This looks like a binary file rather than plain text. Export your notes as .leaf, Markdown (.md), CSV, JSON, or plain text.";
  }
  return null;
}

function importSupportHint(filename: string, format: string): string {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (ext === "csv" || ext === "tsv" || format === "csv" || format === "tsv") {
    return "For CSV/TSV files (Olive Tree, Readwise, AndBible, or spreadsheets), include a Reference, Verse, or Passage column alongside Note or Highlight columns.";
  }
  if (ext === "html" || ext === "htm" || format === "html") {
    return "For HTML files (Logos Print/Export Web Page or AndBible Study Pads), include recognizable Bible references beside your highlights or notes.";
  }
  if (ext === "json" || ext === "jsonl" || ext === "ndjson" || format === "json" || format === "route-bible") {
    return "For JSON/JSONL files, export from route.bible, YouVersion, Logos, or include objects with verse references and note/highlight fields.";
  }
  if (ext === "md" || ext === "markdown" || format === "markdown" || format === "obsidian") {
    return "For Markdown/Obsidian files, include recognizable Bible references (e.g. Romans 8:1, [[ROM.8.1]], or @ROM.8.1) beside your notes.";
  }
  if (ext === "leaf" || format === "leaf") {
    return "In .leaf files, start each block with a canonical anchor like @ROM.8.1 followed by indented mark, note, xref, or read lines.";
  }
  return "Supported formats: Interleaf (.leaf), route.bible (.leaf, .jsonl), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.";
}

export const ImportWithWasm = Command.make(
  "ImportWithWasm",
  { args: { filename: Schema.String, content: Schema.String } },
  ({ filename, content }) =>
    Effect.promise<ImportWasmOutcome>(async () => {
      const trimmed = content.trim();
      if (!trimmed) {
        return {
          ok: false,
          filename,
          format: "empty",
          leafSource: "",
          tag: "",
          summary: "Empty file",
          warningCount: 0,
          warnings: [],
          error: `"${filename}" is empty.`,
          hint: "Choose a file containing Bible highlights, notes, cross-references, or reading logs.",
        };
      }
      const binaryMsg = detectBinaryFileKind(filename, content);
      if (binaryMsg) {
        return {
          ok: false,
          filename,
          format: "unsupported",
          leafSource: "",
          tag: "",
          summary: "Unsupported binary file",
          warningCount: 0,
          warnings: [],
          error: `Could not import "${filename}".`,
          hint: binaryMsg,
        };
      }
      try {
        const tools = await ensureWasmReady();
        const imported = tools.importToLeaf(content, { filename });
        const totalArtifacts =
          imported.importedMarks +
          imported.importedNotes +
          imported.importedXrefs +
          imported.importedReads;
        const counts: string[] = [];
        if (imported.importedMarks > 0) counts.push(`${imported.importedMarks} marks`);
        if (imported.importedNotes > 0) counts.push(`${imported.importedNotes} notes`);
        if (imported.importedXrefs > 0) counts.push(`${imported.importedXrefs} xrefs`);
        if (imported.importedReads > 0) counts.push(`${imported.importedReads} reads`);

        // A valid .leaf file may contain only rules, chains, or header directives
        const hasLeafStructures =
          imported.format === "leaf" &&
          /^\s*(rule\b|chain\b|@[1-3]?[A-Z]{2,3}\.\d+)/m.test(imported.source);

        if (totalArtifacts === 0 && !hasLeafStructures) {
          const firstWarning = imported.warnings[0] ?? null;
          return {
            ok: false,
            filename,
            format: imported.format,
            leafSource: "",
            tag: "",
            summary: "0 artifacts detected",
            warningCount: imported.warnings.length,
            warnings: imported.warnings.slice(0, 3),
            error: firstWarning
              ? `No study artifacts could be imported from "${filename}" (${firstWarning}).`
              : `No recognizable Bible references, highlights, or notes were found in "${filename}" (detected as ${imported.format}).`,
            hint: importSupportHint(filename, imported.format),
          };
        }

        const summary = counts.length > 0 ? counts.join(" · ") : "Valid .leaf rules/chains";
        const defaultTag =
          imported.format === "leaf"
            ? ""
            : tools.normalizeTag(imported.format) ?? tools.tagFromFilename(filename) ?? "";
        return {
          ok: true,
          filename,
          format: imported.format,
          leafSource: imported.source,
          tag: defaultTag,
          summary,
          warningCount: imported.warnings.length,
          warnings: imported.warnings.slice(0, 3),
          error: null,
          hint: null,
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          filename,
          format: "error",
          leafSource: "",
          tag: "",
          summary: "Parse failed",
          warningCount: 0,
          warnings: [],
          error: `Could not parse "${filename}": ${reason}`,
          hint: importSupportHint(filename, "auto"),
        };
      }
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
  if (
    !last ||
    hasSemanticLeafChanges(last.source, args.currentSource) ||
    layersKey(last.layers) !== layersKey(args.currentLayers)
  ) {
    list.push({
      message: last
        ? resolveCommitMessage(last.source, args.currentSource, null, "study.leaf", true)
        : "Initial study snapshot",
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

export const ExportMarkdownFile = Command.make(
  "ExportMarkdownFile",
  {
    args: {
      filename: Schema.String,
      source: Schema.String,
      wikilinks: Schema.Boolean,
    },
  },
  ({ filename, source, wikilinks }) =>
    Effect.sync(() => {
      const md = exportToMarkdown(source, {
        wikilinks,
        includeRules: true,
        includeFrontmatter: true,
      });
      const outName = filename.endsWith(".md") ? filename : `${filename}.md`;
      downloadBlobFile(outName, md, "text/markdown;charset=utf-8");
      return Component.noop;
    }),
);

export const ExportHtmlFile = Command.make(
  "ExportHtmlFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const html = exportToHtml(source, { includeRules: true });
      const outName = filename.endsWith(".html") ? filename : `${filename}.html`;
      downloadBlobFile(outName, html, "text/html;charset=utf-8");
      return Component.noop;
    }),
);

export const ExportCsvFile = Command.make(
  "ExportCsvFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const csv = exportToCsv(source);
      const outName = filename.endsWith(".csv") ? filename : `${filename}.csv`;
      downloadBlobFile(outName, csv, "text/csv;charset=utf-8");
      return Component.noop;
    }),
);

export const ExportJsonFile = Command.make(
  "ExportJsonFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const json = exportToJson(source);
      const outName = filename.endsWith(".json") ? filename : `${filename}.json`;
      downloadBlobFile(outName, json, "application/json;charset=utf-8");
      return Component.noop;
    }),
);

export interface BuiltShareLinkOutcome {
  readonly ok: boolean;
  readonly requestSeq: number;
  readonly url: string | null;
  readonly rawBytes: number;
  readonly hashChars: number;
  readonly tooLarge: boolean;
  readonly summary: string;
  readonly leafSource: string;
  readonly error: string | null;
}

export const BuildShareLink = Command.make(
  "BuildShareLink",
  {
    args: {
      requestSeq: Schema.Number,
      source: Schema.String,
      query: Schema.String,
      titleOverride: Schema.String,
      translation: Schema.Literals(["BSB", "KJV"]),
    },
  },
  ({ requestSeq, source, query, titleOverride, translation }) =>
    Effect.promise<BuiltShareLinkOutcome>(async () => {
      try {
        await ensureWasmReady();
        const trimmedQ = query.trim();
        if (trimmedQ) {
          const needsCorpus =
            /text\s*~|verses\b|chapters\b/i.test(trimmedQ) ||
            !/^(?:artifacts|marks|notes|xrefs|reads|chains)\b/i.test(trimmedQ);
          if (needsCorpus) {
            await loadFullBsbCorpus().catch(() => false);
          }
          if (/strongs\b|\b[GH]\d{1,5}\b/i.test(trimmedQ)) {
            await loadStrongsLexicon().catch(() => false);
          }
        }
        const sliced = sliceLeafByQuery(source, trimmedQ, {
          translation,
          provider: demoStudyProvider,
          titleOverride,
        });
        if (!sliced.ok) {
          return {
            ok: false,
            requestSeq,
            url: null,
            rawBytes: 0,
            hashChars: 0,
            tooLarge: false,
            summary: "",
            leafSource: "",
            error: sliced.error ?? "No matching artifacts to share.",
          };
        }
        const origin =
          typeof window !== "undefined" ? window.location.origin : "https://interleaf.dpshade.workers.dev";
        const encoded = await buildShareUrl(sliced.leafSource, origin);
        const parts: string[] = [];
        if (sliced.bookCount > 0) parts.push(`${sliced.bookCount} ${sliced.bookCount === 1 ? "book" : "books"}`);
        if (sliced.passageCount > 0) {
          parts.push(`${sliced.passageCount} ${sliced.passageCount === 1 ? "passage" : "passages"}`);
        }
        if (sliced.artifactCount > 0) {
          parts.push(`${sliced.artifactCount} ${sliced.artifactCount === 1 ? "artifact" : "artifacts"}`);
        }
        if (sliced.chainCount > 0) parts.push(`${sliced.chainCount} ${sliced.chainCount === 1 ? "chain" : "chains"}`);
        if (sliced.ruleCount > 0) parts.push(`${sliced.ruleCount} ${sliced.ruleCount === 1 ? "rule" : "rules"}`);
        return {
          ok: true,
          requestSeq,
          url: encoded.url,
          rawBytes: encoded.rawBytes,
          hashChars: encoded.hashChars,
          tooLarge: encoded.tooLarge,
          summary: parts.join(" · ") || "Empty study",
          leafSource: sliced.leafSource,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          requestSeq,
          url: null,
          rawBytes: 0,
          hashChars: 0,
          tooLarge: false,
          summary: "",
          leafSource: "",
          error: err instanceof Error ? err.message : "Could not build share link.",
        };
      }
    }),
);

export const OpenUrlInNewTab = Command.make(
  "OpenUrlInNewTab",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      return Component.noop;
    }),
);

export const LinkObsidianFolder = Command.make(
  "LinkObsidianFolder",
  { args: { localSource: Schema.String } },
  ({ localSource }) =>
    Effect.promise<ObsidianSyncOutcome>(async () => {
      try {
        const handle = await pickLocalObsidianFolder();
        const res = await syncLocalObsidianFolder(handle, localSource, null);
        if (res.ok) {
          activeObsidianHandle = handle;
          activeObsidianConfig = {
            folderName: handle.name,
            lastSyncedAt: res.lastSyncedAt,
            baseSource: res.source ?? localSource,
          };
          await saveIdbObsidianFolder({ handle, config: activeObsidianConfig });
        }
        return res;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return {
            ok: false,
            folderName: activeObsidianConfig?.folderName ?? null,
            source: null,
            filesWritten: 0,
            bookCount: 0,
            chainCount: 0,
            importedMdCount: 0,
            lastSyncedAt: activeObsidianConfig?.lastSyncedAt ?? null,
            error: null,
          };
        }
        return {
          ok: false,
          folderName: activeObsidianConfig?.folderName ?? null,
          source: null,
          filesWritten: 0,
          bookCount: 0,
          chainCount: 0,
          importedMdCount: 0,
          lastSyncedAt: activeObsidianConfig?.lastSyncedAt ?? null,
          error: err instanceof Error ? err.message : "Could not open folder.",
        };
      }
    }),
);

export const SyncObsidianFolder = Command.make(
  "SyncObsidianFolder",
  { args: { localSource: Schema.String } },
  ({ localSource }) =>
    Effect.promise<ObsidianSyncOutcome>(async () => {
      if (!activeObsidianHandle) {
        return {
          ok: false,
          folderName: null,
          source: null,
          filesWritten: 0,
          bookCount: 0,
          chainCount: 0,
          importedMdCount: 0,
          lastSyncedAt: null,
          error: "No local folder linked yet. Choose a folder or Obsidian vault first.",
        };
      }
      const res = await syncLocalObsidianFolder(
        activeObsidianHandle,
        localSource,
        activeObsidianConfig?.baseSource ?? null,
      );
      if (res.ok) {
        activeObsidianConfig = {
          folderName: activeObsidianHandle.name,
          lastSyncedAt: res.lastSyncedAt,
          baseSource: res.source ?? localSource,
        };
        await saveIdbObsidianFolder({ handle: activeObsidianHandle, config: activeObsidianConfig });
      }
      return res;
    }),
);

export const UnlinkObsidianFolder = Command.make("UnlinkObsidianFolder", {}, () =>
  Effect.promise(async () => {
    activeObsidianHandle = null;
    activeObsidianConfig = null;
    await saveIdbObsidianFolder(null);
    return Component.noop;
  }),
);

export const StartRouteBibleSignIn = Command.make("StartRouteBibleSignIn", {}, () =>
  Effect.promise<{ readonly error: string | null }>(async () => {
    await flushPendingSaveAsync();
    return startAccountOAuthSignIn();
  }),
);

export const ConnectRouteBibleAccount = Command.make("ConnectRouteBibleAccount", {}, () =>
  Effect.sync(() => {
    const grant = activeAccountGrant ?? loadSavedAccountGrant();
    if (grant) {
      activeAccountGrant = grant;
      liveAccountClient.connect(grant, null);
    }
    return Component.noop;
  }),
);

export const SendAccountEdit = Command.make(
  "SendAccountEdit",
  { args: { source: Schema.String, forceUnion: Schema.optional(Schema.Boolean) } },
  ({ source, forceUnion }) =>
    Effect.sync(() => {
      liveAccountClient.sendEdit(source, { forceUnion: Boolean(forceUnion) });
      return Component.noop;
    }),
);

export interface ColdBackupActionOutcome {
  readonly ok: boolean;
  readonly status: ColdBackupStatus | null;
  readonly source: string | null;
  readonly error: string | null;
}

export const EnableColdBackupOAuthRepo = Command.make(
  "EnableColdBackupOAuthRepo",
  {
    args: {
      repoSlug: Schema.String,
      branch: Schema.String,
      path: Schema.String,
    },
  },
  ({ repoSlug, branch, path }) =>
    Effect.promise<ColdBackupActionOutcome>(async () => {
      if (!pendingOAuthSession) {
        return { ok: false, status: null, source: null, error: "GitHub sign-in session expired. Click Connect GitHub again." };
      }
      const slug = normalizeRepoSlug(repoSlug);
      if (!slug) {
        return { ok: false, status: null, source: null, error: "Use owner/repo format (for example, yourname/bible-study)." };
      }
      const session = pendingOAuthSession;
      const res = await liveAccountClient.configureColdBackup({
        owner: slug.owner,
        repo: slug.repo,
        branch: branch.trim() || "main",
        path: normalizeRepoFilePath(path),
        login: session.login,
        accessToken: session.tokens.accessToken,
        refreshToken: session.tokens.refreshToken,
        expiresAt: session.tokens.expiresAt,
        initialMode: "merge",
      });
      if (res.ok) {
        pendingOAuthSession = null;
        // Clear any legacy browser-side GitHub sync config so UserLeafDO.alarm() is the single engine
        activeGitHubConfig = null;
        await saveIdbGitHubConfig(null);
      }
      return {
        ok: res.ok,
        status: res.status ?? null,
        source: res.source ?? null,
        error: res.error ?? null,
      };
    }),
);

export const EnableColdBackupToken = Command.make(
  "EnableColdBackupToken",
  {
    args: {
      repoSlug: Schema.String,
      branch: Schema.String,
      path: Schema.String,
      token: Schema.String,
    },
  },
  ({ repoSlug, branch, path, token }) =>
    Effect.promise<ColdBackupActionOutcome>(async () => {
      const slug = normalizeRepoSlug(repoSlug);
      if (!slug) {
        return { ok: false, status: null, source: null, error: "Use owner/repo format (for example, yourname/bible-study)." };
      }
      const cleanToken = token.trim();
      if (!cleanToken) {
        return { ok: false, status: null, source: null, error: "Paste a fine-grained GitHub token with Contents (Read & Write)." };
      }
      let login: string | null = null;
      try {
        login = (await verifyGitHubToken(cleanToken)).login;
      } catch (err) {
        return { ok: false, status: null, source: null, error: err instanceof Error ? err.message : "Invalid GitHub token." };
      }
      const res = await liveAccountClient.configureColdBackup({
        owner: slug.owner,
        repo: slug.repo,
        branch: branch.trim() || "main",
        path: normalizeRepoFilePath(path),
        login,
        accessToken: cleanToken,
        refreshToken: null,
        expiresAt: null,
        initialMode: "merge",
      });
      if (res.ok) {
        activeGitHubConfig = null;
        await saveIdbGitHubConfig(null);
      }
      return {
        ok: res.ok,
        status: res.status ?? null,
        source: res.source ?? null,
        error: res.error ?? null,
      };
    }),
);

export const RunColdBackupAction = Command.make(
  "RunColdBackupAction",
  { args: { action: Schema.Literals(["backup", "pull"]) } },
  ({ action }) =>
    Effect.promise<ColdBackupActionOutcome>(async () => {
      const res = await liveAccountClient.runColdBackup(action);
      return {
        ok: res.ok,
        status: res.status ?? null,
        source: res.source ?? null,
        error: res.error ?? null,
      };
    }),
);

export const DisconnectColdBackup = Command.make("DisconnectColdBackup", {}, () =>
  Effect.promise<ColdBackupActionOutcome>(async () => {
    const res = await liveAccountClient.disconnectColdBackup();
    activeGitHubConfig = null;
    await saveIdbGitHubConfig(null);
    return {
      ok: res.ok,
      status: res.status ?? null,
      source: null,
      error: res.error ?? null,
    };
  }),
);

export const SignOutRouteBible = Command.make("SignOutRouteBible", {}, () =>
  Effect.promise(async () => {
    activeAccountGrant = null;
    await liveAccountClient.signOut();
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

export const AnimatePrevChapter = Command.make(
  "AnimatePrevChapter",
  { args: { chapter: Schema.String } },
  ({ chapter }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        window.requestAnimationFrame(() => {
          const el = document.querySelector<HTMLElement>(`.chapter-section[data-chapter="${chapter}"]`);
          if (el) {
            el.classList.add("is-pull-entered");
            window.setTimeout(() => el.classList.remove("is-pull-entered"), 340);
          }
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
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
          input.onchange = () => {
            const file = input.files?.[0];
            if (!file) {
              resolve(null);
              return;
            }
            file.text().then(
              (content) => resolve({ filename: file.name, content }),
              () => resolve({ filename: file.name, content: "\u0000" }),
            );
          };
          input.oncancel = () => resolve(null);
          input.click();
        }),
    ),
);
