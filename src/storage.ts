import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { extractLeafFromContainer } from "./engrave/png-meta";
import type { StudyCommitInput } from "./core/git-bundle";
import type { CompactDiffSummary } from "./core/diff";
import { parseDocument, todayIsoDate } from "./core/parser";
import { convertDraftBlocksWasm, initFullInterleafWasm } from "./core/wasm-bridge";
import {
  fetchLibraryCatalog,
  fetchLibraryLeafSource,
  findLibraryPackById,
  resolvePackSelection,
} from "./core/leaf-library";
import { fetchLiveSpaceFeed } from "./core/live-spaces";
import {
  buildGitHubConnectUrl,
  consumeOAuthState,
  createOAuthState,
  exchangeGitHubOAuthCode,
  fetchGitHubOAuthConfig,
  type GitHubOAuthServerConfig,
  type GitHubRepoOption,
  type GitHubTokenBundle,
  listAccessibleGitHubRepos,
  normalizeRepoFilePath,
  normalizeRepoSlug,
  sanitizeLayerFilename,
  verifyGitHubToken,
} from "./core/github-sync";
import {
  buildAccountLeafUrl,
  exchangeAccountOAuthCode,
  liveAccountClient,
  loadSavedAccountGrant,
  redeemConnectHandoff,
  startAccountOAuthSignIn,
  type AccountEvent,
  type AccountGrant,
  type AccountLeafStats,
  type AccountSyncStatus,
  type ApiKeyRecord,
  type ColdBackupCommit,
  type ColdBackupStatus,
  type EmailIngestEventRecord,
  type LiveShareRecord,
  type SshKeyRecord,
} from "./core/account-sync";
import {
  completeYouVersionImport,
  fetchYouVersionConfig,
  formatYouVersionImportJson,
  inspectYouVersionOAuthCallback,
  startYouVersionOAuthImport,
  stripYouVersionCallbackParams,
  summarizeYouVersionImport,
  type YouVersionServerConfig,
} from "./core/youversion-import";
import { exportToCsv, exportToHtml, exportToJson, exportToMarkdown } from "./core/exporters";
import {
  clearLegacyIdbGitHubConfig,
  loadCachedRemoteSnapshot,
  loadIdbVault,
  saveCachedRemoteSnapshot,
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
import { hasSemanticLeafChanges, resolveCommitMessage } from "./core/workspace";
import {
  demoStudyProvider,
  ensureMainThreadSearchReady,
  loadBookBsb,
  loadBookKjv,
  loadFullBsbCorpus,
  loadKjvTranslation,
  loadRouteBibleSuggestions,
  loadSearchPack,
  loadStrongsLexicon,
} from "./demo-provider";
import { buildShareUrl, sliceLeafByQuery } from "./core/share";
import { ensureStudyTools, ensureWasmReady } from "./study-tools-loader";

const STORAGE_KEY = "interleaf.workspace.v1";
const FAST_BOOT_MAX_CHARS = 1_500_000;
const FAST_BOOT_MAX_COMMITS = 3;

export interface SavedOverlayLayer {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly enabled: boolean;
  readonly editable?: boolean;
  readonly feedUrl?: string;
  readonly feedEtag?: string;
  readonly feedSyncedAt?: number;
}

export interface SavedCommit {
  readonly id: string;
  readonly message: string;
  readonly timestampSec: number;
  readonly source: string;
  readonly layers: readonly SavedOverlayLayer[];
}

export interface SavedQueryView {
  readonly id: string;
  readonly name: string;
  readonly query: string;
}

export type SavedReadingFont = "newsreader" | "literata" | "sans" | "mono";
export type SavedOrderMode = "recent" | "canonical" | "chronological";
export type SavedMarginNotes = "markers" | "preview";
export type SavedDockEdge = "bottom" | "top" | "left" | "right";
export type SavedViewMode = "reader" | "raw" | "split";
export type SavedSplitRawSide = "leading" | "trailing";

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
  readonly primaryEnabled?: boolean;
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
  readonly rawCanonicalCursor?: number;
  readonly dockEdge?: SavedDockEdge;
  readonly dockPos?: number;
  readonly viewMode?: SavedViewMode;
  readonly splitRawSide?: SavedSplitRawSide;
  readonly splitRatio?: number;
  readonly splitSyncedToReader?: boolean;
  readonly authorId?: string;
  readonly keybindings?: Readonly<Record<string, string>>;
  readonly omniHistory?: readonly string[];
  readonly savedViews?: readonly SavedQueryView[];
  readonly starredLibraryPacks?: readonly string[];
}

// Linked Obsidian folder handle, hydrated account grant & pending GitHub OAuth session
let activeObsidianHandle: ObsidianFolderHandleLike | null = null;
let activeObsidianConfig: ObsidianFolderConfig | null = null;
let activeAccountGrant: AccountGrant | null = null;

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
  type ColdBackupCommit,
  type ColdBackupStatus,
  type LiveShareRecord,
  type ObsidianSyncOutcome,
};

let fileDropBridgeInstalled = false;

async function readImportableFile(file: File): Promise<ImportedDiskFile> {
  const lower = file.name.toLowerCase();
  const isPng = file.type === "image/png" || lower.endsWith(".png");
  const isPdf = file.type === "application/pdf" || lower.endsWith(".pdf");
  const isEpub = file.type === "application/epub+zip" || lower.endsWith(".epub");
  if (isPng || isPdf || isEpub) {
    await initFullInterleafWasm();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extracted = extractLeafFromContainer(bytes);
    if (extracted.ok && extracted.leaf) {
      const fallbackName = file.name.replace(/\.(?:png|pdf|epub)$/i, ".leaf");
      return {
        filename: extracted.filename || fallbackName,
        content: extracted.leaf,
      };
    }
    return {
      filename: file.name,
      content: isEpub ? "\u0000epub" : isPdf ? "\u0000pdf" : "\u0000image",
    };
  }
  if (/\.(jpe?g|webp|heic)$/i.test(lower)) {
    return { filename: file.name, content: "\u0000image" };
  }
  if (lower.endsWith(".note") || lower.endsWith(".mark")) {
    try {
      const { parseSupernoteBinary } = await import("../capture/src/core/supernote");
      const parsed = parseSupernoteBinary(await file.arrayBuffer(), { decodeBitmaps: false });
      const lines = parsed.textElements.map((e) => e.text.trim()).filter((t) => t.length > 0);
      if (parsed.hasRecognitionText && lines.length > 0) {
        return { filename: file.name, content: lines.join("\n") };
      }
      return { filename: file.name, content: "\u0000supernote-ink" };
    } catch {
      return { filename: file.name, content: "\u0000supernote-ink" };
    }
  }
  if (lower.endsWith(".rmdoc")) {
    try {
      const { parseRemarkableRmdoc } = await import("../capture/src/core/remarkable");
      const rm = await parseRemarkableRmdoc(await file.arrayBuffer(), file.name);
      if (rm.lines.length > 0) {
        return { filename: file.name, content: rm.lines.join("\n") };
      }
      return { filename: file.name, content: "\u0000remarkable-ink" };
    } catch {
      return { filename: file.name, content: "\u0000remarkable-ink" };
    }
  }
  return { filename: file.name, content: await file.text() };
}

async function readImportableFiles(fileList: FileList | readonly File[]): Promise<ImportedDiskFile | null> {
  const files = Array.from(fileList);
  if (files.length === 0) return null;
  if (files.length === 1) {
    return readImportableFile(files[0]);
  }
  const results = await Promise.all(
    files.map((f) =>
      readImportableFile(f).catch(() => ({ filename: f.name, content: "\u0000" })),
    ),
  );
  const readable = results.filter((r) => r.content.trim().length > 0 && !r.content.startsWith("\u0000"));
  if (readable.length === 0) return results[0] ?? null;
  if (readable.length === 1) return readable[0];
  return {
    filename: `${readable.length} files`,
    content: readable.map((r) => r.content.trim()).join("\n\n"),
  };
}

/**
 * Installs a single whole-window drag-and-drop bridge so any reader can drop
 * a Logos, YouVersion, route.bible, Obsidian/Markdown, CSV, TSK, engraved Interleaf PNG, or `.leaf` file
 * anywhere on the page and start reading locally in seconds.
 */
function ensureFileDropBridge(): void {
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
    const files = ev.dataTransfer?.files;
    if (!files || files.length === 0) return;
    void readImportableFiles(files).then(
      (detail) => {
        if (detail) {
          document.dispatchEvent(new CustomEvent("interleaf:drop-file", { detail }));
        }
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

let cachedOAuthServerCfg: GitHubOAuthServerConfig = { oauthEnabled: false, clientId: null, appSlug: null };
let cachedYouVersionCfg: YouVersionServerConfig = { enabled: false, appKey: null, apiHost: "api.youversion.com" };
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
    const smallLayers = payload.layers?.filter((l) => l.source.length <= 100_000);
    const totalSmallLayerChars = (smallLayers ?? []).reduce((n, l) => n + l.source.length, 0);
    const mirrorLayers =
      smallLayers && totalSmallLayerChars <= 200_000 ? smallLayers : undefined;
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
    const mirrorCommits = payload.commits
      ? payload.commits.slice(-FAST_BOOT_MAX_COMMITS).map((c) => ({
          ...c,
          layers: c.layers.filter((l) => l.source.length <= 100_000),
        }))
      : undefined;
    const mirror: SavedWorkspace = {
      ...payload,
      layers: mirrorLayers,
      commits: mirrorCommits,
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
  editable: Schema.optional(Schema.Boolean),
  feedUrl: Schema.optional(Schema.String),
  feedEtag: Schema.optional(Schema.String),
  feedSyncedAt: Schema.optional(Schema.Number),
});

const CommitSchema = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  timestampSec: Schema.Number,
  source: Schema.String,
  layers: Schema.Array(OverlayLayerSchema),
});

const SavedQueryViewStorageSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  query: Schema.String,
});

export const SaveWorkspace = Command.make(
  "SaveWorkspace",
  {
    args: {
      source: Schema.String,
      primaryEnabled: Schema.optional(Schema.Boolean),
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
      rawCanonicalCursor: Schema.optional(Schema.Number),
      dockEdge: Schema.Literals(["bottom", "top", "left", "right"]),
      dockPos: Schema.optional(Schema.Number),
      viewMode: Schema.optional(Schema.Literals(["reader", "raw", "split"])),
      splitRawSide: Schema.optional(Schema.Literals(["leading", "trailing"])),
      splitRatio: Schema.optional(Schema.Number),
      splitSyncedToReader: Schema.optional(Schema.Boolean),
      authorId: Schema.String,
      keybindings: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      omniHistory: Schema.optional(Schema.Array(Schema.String)),
      savedViews: Schema.optional(Schema.Array(SavedQueryViewStorageSchema)),
      starredLibraryPacks: Schema.optional(Schema.Array(Schema.String)),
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

export interface YouVersionOAuthCallbackData {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly grantedPermissions: readonly string[];
}

export interface VaultHydrationResult {
  readonly workspace: SavedWorkspace | null;
  readonly commits: readonly SavedCommit[];
  readonly oauthEnabled: boolean;
  readonly obsidianFolder: ObsidianFolderView | null;
  readonly account: AccountConnectionView | null;
  readonly accountJustSignedIn: boolean;
  readonly accountError: string | null;
  readonly oauthCallback: { readonly code: string; readonly installationId: number | null } | null;
  readonly oauthError: string | null;
  readonly yvOAuthEnabled: boolean;
  readonly yvCallback: YouVersionOAuthCallbackData | null;
  readonly yvError: string | null;
}

export const HydrateVault = Command.make("HydrateVault", {}, () =>
  Effect.promise<VaultHydrationResult>(async () => {
    ensureFileDropBridge();
    const search = typeof window !== "undefined" ? window.location.search : "";
    const hasOAuthCallback =
      search.length > 1 &&
      /(?:^|[?&])(?:code|state|installation_id|granted_permissions|rb_auth|error)=/.test(search);
    const [idb, serverCfg, yvCfg] = await Promise.all([
      loadIdbVault(),
      hasOAuthCallback ? fetchGitHubOAuthConfig() : Promise.resolve(cachedOAuthServerCfg),
      hasOAuthCallback ? fetchYouVersionConfig() : Promise.resolve(cachedYouVersionCfg),
    ]);
    cachedOAuthServerCfg = serverCfg;
    cachedYouVersionCfg = yvCfg;

    if (idb?.hasLegacyGithub) {
      // Clear legacy browser-direct GitHub sync config; UserLeafDO owns automatic GitHub backup.
      void clearLegacyIdbGitHubConfig();
    }
    if (idb?.obsidianFolder) {
      activeObsidianHandle = idb.obsidianFolder.handle;
      activeObsidianConfig = idb.obsidianFolder.config;
    }

    // Detect OAuth callback query parameters (YouVersion two-hop, route.bible ?rb_auth=1, or GitHub ?code=...) and clean URL immediately
    let oauthCallback: { readonly code: string; readonly installationId: number | null } | null = null;
    let oauthError: string | null = null;
    let yvCallback: YouVersionOAuthCallbackData | null = null;
    let yvError: string | null = null;
    let accountGrant: AccountGrant | null = loadSavedAccountGrant();
    let accountJustSignedIn = false;
    let accountError: string | null = null;
    const isReaderActive = isReaderViewActive();
    const isLandingView =
      typeof window !== "undefined" &&
      window.location.pathname.replace(/\/+$/, "") === "/landing";
    if (typeof window !== "undefined" && isReaderActive && !isLandingView) {
      const yvAction = inspectYouVersionOAuthCallback(window.location.search);
      if (yvAction.kind === "hop1_redirect") {
        window.location.assign(yvAction.url);
      } else if (yvAction.kind === "error" || yvAction.kind === "ready") {
        const cleanUrl = stripYouVersionCallbackParams(
          window.location.pathname,
          window.location.search,
          window.location.hash,
        );
        try {
          window.history.replaceState(null, "", cleanUrl);
        } catch {
          // Ignore restricted history APIs
        }
        if (yvAction.kind === "error") {
          yvError = yvAction.message;
        } else {
          yvCallback = {
            code: yvAction.code,
            codeVerifier: yvAction.codeVerifier,
            redirectUri: yvAction.redirectUri,
            grantedPermissions: yvAction.grantedPermissions,
          };
        }
      } else if (
        (window.location.pathname === "/auth/handoff" || window.location.pathname === "/auth/handoff/") &&
        window.location.hash.length > 1
      ) {
        const handoffCode = window.location.hash.slice(1).trim();
        try {
          window.history.replaceState(null, "", "/");
        } catch {
          // Ignore restricted history APIs
        }
        if (handoffCode) {
          const redeemed = await redeemConnectHandoff(handoffCode);
          if (redeemed.ok && redeemed.grant) {
            accountGrant = redeemed.grant;
            accountJustSignedIn = true;
          } else {
            accountError = redeemed.error || "Sign-in link expired or already used.";
          }
        }
      } else {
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
    }

    // Defer liveAccountClient.connect() until VaultHydrated commits the IDB workspace
    // into App.ts state — eliminates any race where a server snapshot arrives before
    // local saved/imported study content has hydrated.
    activeAccountGrant = accountGrant;

    return {
      workspace: idb?.workspace ?? null,
      commits: idb?.commits ?? [],
      oauthEnabled: serverCfg.oauthEnabled,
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
      yvOAuthEnabled: yvCfg.enabled,
      yvCallback,
      yvError,
    };
  }),
);

let oauthConfigsLoaded = false;

export const LoadOAuthConfigs = Command.make("LoadOAuthConfigs", {}, () =>
  Effect.promise<{ readonly oauthEnabled: boolean; readonly yvOAuthEnabled: boolean }>(async () => {
    if (!oauthConfigsLoaded) {
      oauthConfigsLoaded = true;
      const [serverCfg, yvCfg] = await Promise.all([
        fetchGitHubOAuthConfig(),
        fetchYouVersionConfig(),
      ]);
      cachedOAuthServerCfg = serverCfg;
      cachedYouVersionCfg = yvCfg;
    }
    return {
      oauthEnabled: cachedOAuthServerCfg.oauthEnabled,
      yvOAuthEnabled: cachedYouVersionCfg.enabled,
    };
  }),
);

export const StartYouVersionOAuth = Command.make("StartYouVersionOAuth", {}, () =>
  Effect.promise<{ readonly error: string | null }>(async () => {
    await flushPendingSaveAsync();
    if (!cachedYouVersionCfg.enabled) {
      cachedYouVersionCfg = await fetchYouVersionConfig(fetch, true);
    }
    if (typeof window === "undefined") {
      return { error: "Browser window is unavailable." };
    }
    if (!cachedYouVersionCfg.enabled) {
      return {
        error: `Set YOUVERSION_APP_KEY on the server and register ${window.location.origin} at platform.youversion.com to enable live OAuth import, or import a file/paste text instead.`,
      };
    }
    const res = await startYouVersionOAuthImport({
      redirectPath: "/",
      config: cachedYouVersionCfg,
    });
    return { error: res.ok ? null : (res.error ?? "Could not start YouVersion sign-in.") };
  }),
);

export interface YouVersionCompleteResult {
  readonly ok: boolean;
  readonly filename: string;
  readonly jsonText: string | null;
  readonly error: string | null;
  readonly details: readonly string[];
  readonly warnings: readonly string[];
}

export const CompleteYouVersionImport = Command.make(
  "CompleteYouVersionImport",
  {
    args: {
      code: Schema.String,
      codeVerifier: Schema.String,
      redirectUri: Schema.String,
      grantedPermissions: Schema.Array(Schema.String),
    },
  },
  ({ code, codeVerifier, redirectUri, grantedPermissions }) =>
    Effect.promise<YouVersionCompleteResult>(async () => {
      const res = await completeYouVersionImport({
        code,
        codeVerifier,
        redirectUri,
        grantedPermissions,
      });
      if (!res.ok) {
        return {
          ok: false,
          filename: "youversion-account.json",
          jsonText: null,
          error: res.error,
          details: [],
          warnings: [],
        };
      }
      const summary = summarizeYouVersionImport(res.data);
      if (res.data.notes.length === 0 && res.data.highlights.length === 0) {
        return {
          ok: false,
          filename: "youversion-account.json",
          jsonText: null,
          error: summary.headline,
          details: summary.details,
          warnings: summary.warnings,
        };
      }
      return {
        ok: true,
        filename: "youversion.leaf",
        jsonText: formatYouVersionImportJson(res.data),
        error: null,
        details: summary.details,
        warnings: summary.warnings,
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
          error: "GitHub OAuth is not configured on this server.",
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

export function isReaderViewActive(): boolean {
  if (typeof document === "undefined") return true;
  const view = document.documentElement.dataset.ilActiveView;
  return view !== "docs" && view !== "landing";
}

function whenReaderVisible(): Promise<void> {
  if (isReaderViewActive()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onActivated = () => {
      if (!isReaderViewActive()) return;
      window.removeEventListener("interleaf:reader-activated", onActivated);
      // Yield until after the first painted Reader frame so heavy corpus/index
      // hydration never contends with the Docs/Landing -> Reader visual handoff.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    };
    window.addEventListener("interleaf:reader-activated", onActivated);
  });
}

export const LoadBookBsb = Command.make(
  "LoadBookBsb",
  { args: { book: Schema.String } },
  ({ book }) => Effect.promise(() => whenReaderVisible().then(() => loadBookBsb(book))),
);

export const LoadBookKjv = Command.make(
  "LoadBookKjv",
  { args: { book: Schema.String } },
  ({ book }) => Effect.promise(() => whenReaderVisible().then(() => loadBookKjv(book))),
);

export const LoadFullBsb = Command.make("LoadFullBsb", {}, () =>
  Effect.promise(() => whenReaderVisible().then(() => loadFullBsbCorpus())),
);

export const LoadKjv = Command.make("LoadKjv", {}, () =>
  Effect.promise(() => whenReaderVisible().then(() => loadKjvTranslation())),
);

export const LoadStudyTools = Command.make("LoadStudyTools", {}, () =>
  Effect.promise(() => whenReaderVisible().then(() => ensureStudyTools().then(() => true))),
);

export const LoadRouteBibleSuggestions = Command.make("LoadRouteBibleSuggestions", {}, () =>
  Effect.promise(() => whenReaderVisible().then(() => loadRouteBibleSuggestions())),
);

export const LoadSearchPack = Command.make("LoadSearchPack", {}, () =>
  Effect.promise(() => whenReaderVisible().then(() => loadSearchPack())),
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

export const FormatWithWasm = Command.make(
  "FormatWithWasm",
  {
    args: {
      source: Schema.String,
      mode: Schema.Literals(["recent", "canonical", "chronological"]),
      sliceText: Schema.optional(Schema.NullOr(Schema.String)),
      scope: Schema.optional(Schema.Literals(["chapter", "book", "all", "view"])),
      currentChapter: Schema.optional(Schema.String),
      viewQuery: Schema.optional(Schema.NullOr(Schema.String)),
      translation: Schema.optional(Schema.Literals(["BSB", "KJV"])),
      spliceBase: Schema.optional(Schema.NullOr(Schema.String)),
    },
  },
  ({ source, mode, sliceText, scope, currentChapter, viewQuery, translation, spliceBase }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      if (scope && scope !== "all" && sliceText !== undefined && sliceText !== null) {
        const { formatScopedScript, spliceBookScript, spliceChapterScript, spliceQueryScript } =
          await import("./core/parser");
        const res = formatScopedScript(source, sliceText, mode);
        if (!res.changed) return source;
        const base = spliceBase ?? source;
        if (scope === "view") {
          const q = (viewQuery ?? "").trim();
          return q ? spliceQueryScript(base, q, res.text, translation ?? "BSB") : source;
        }
        return scope === "book"
          ? spliceBookScript(base, currentChapter ?? "ROM.8", res.text)
          : spliceChapterScript(base, currentChapter ?? "ROM.8", res.text);
      }
      const hasErrors = parseDocument(source).diagnostics.some((d) => d.severity === "error");
      return hasErrors ? tools.formatDocument(source) : tools.orderDocument(source, mode);
    }),
);

export const ConvertDraftsWithWasm = Command.make(
  "ConvertDraftsWithWasm",
  {
    args: {
      source: Schema.String,
      activeTranslation: Schema.String,
      today: Schema.String,
      hint: Schema.optional(Schema.String),
      keepProse: Schema.optional(Schema.Boolean),
      headerSource: Schema.optional(Schema.NullOr(Schema.String)),
      targetLine: Schema.optional(Schema.NullOr(Schema.Number)),
      draftText: Schema.optional(Schema.NullOr(Schema.String)),
      anchorRef: Schema.optional(Schema.NullOr(Schema.String)),
      evidenceRefs: Schema.optional(
        Schema.Array(
          Schema.Struct({
            ref: Schema.String,
            rel: Schema.Literals(["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"]),
          }),
        ),
      ),
      humanAnchored: Schema.optional(Schema.Boolean),
      selectedArtifacts: Schema.optional(Schema.Array(Schema.Number)),
      dateOverride: Schema.optional(Schema.NullOr(Schema.String)),
    },
  },
  ({
    source,
    activeTranslation,
    today,
    hint,
    keepProse,
    headerSource,
    targetLine,
    draftText,
    anchorRef,
    evidenceRefs,
    humanAnchored,
    selectedArtifacts,
    dateOverride,
  }) =>
    Effect.promise(async () => {
      await ensureWasmReady();
      await ensureMainThreadSearchReady();
      return convertDraftBlocksWasm(source, {
        activeTranslation,
        today,
        hint: hint ?? "",
        keepProse: Boolean(keepProse),
        headerSource: headerSource ?? undefined,
        targetLine: targetLine ?? undefined,
        draftText: draftText ?? undefined,
        anchorRef: anchorRef ?? undefined,
        evidenceRefs: evidenceRefs ?? undefined,
        humanAnchored: Boolean(humanAnchored),
        selectedArtifacts: selectedArtifacts ?? undefined,
        dateOverride: dateOverride ?? undefined,
      });
    }),
);

export const EnsureConvertSearchReady = Command.make(
  "EnsureConvertSearchReady",
  {},
  () =>
    Effect.promise(async () => {
      await ensureWasmReady();
      return ensureMainThreadSearchReady();
    }),
);

export const FlashRawFormatNotice = Command.make("FlashRawFormatNotice", {}, () =>
  Effect.promise(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    return null;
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
      const { parseDocument } = await import("./core/parser");
      const hasErrors = parseDocument(source).diagnostics.some((d) => d.severity === "error");
      return {
        source: hasErrors ? source : tools.orderDocument(source, mode),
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
  readonly details?: readonly string[];
  readonly autoMountLayer?: boolean;
  readonly rawDraftText?: string;
  readonly preview?: string;
  readonly convertedBlocks?: number;
  readonly convertedArtifacts?: number;
  readonly remainingBlocks?: number;
  readonly changed?: boolean;
  readonly error: string | null;
  readonly hint: string | null;
}

/**
 * Persists a separate `.leaf` layer non-destructively into the browser's IndexedDB
 * workspace (used by `/landing` and `/graph` so opened/imported layers are immediately
 * synced to IndexedDB in MRU order and available across Reader & Graph).
 */
export async function saveSeparateLeafLayerToIdb(
  name: string,
  source: string,
  options?: { readonly solo?: boolean },
): Promise<string> {
  const cleanName = sanitizeLayerFilename(name);
  const existing = await loadIdbVault();
  const baseWs = existing?.workspace;
  const prevLayers = baseWs?.layers ?? [];
  const others = prevLayers
    .filter((l) => sanitizeLayerFilename(l.name) !== cleanName)
    .map((l) => (options?.solo ? { ...l, enabled: false } : l));
  const nextLayers: SavedOverlayLayer[] = [
    { id: `layer:${cleanName}`, name: cleanName, source, enabled: true },
    ...others,
  ];
  const nextWs: SavedWorkspace = baseWs
    ? { ...baseWs, layers: nextLayers }
    : {
        source: "",
        layers: nextLayers,
        currentChapter: "ROM.8",
        translation: "BSB",
        viewV11n: "eng",
        layout: "paragraph",
        marginNotes: "markers",
        theme: "paper",
        font: "newsreader",
        orderMode: "canonical",
        authorId: "",
        keybindings: {},
      };
  writeFastBootMirror(nextWs);
  await saveIdbWorkspace(nextWs);
  return cleanName;
}

function detectBinaryFileKind(filename: string, content: string): string | null {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (content === "\u0000supernote-ink") {
    return "This Supernote file contains raw ink without Real-Time Recognition text. Enable Real-Time Recognition on Supernote or drop it on capture.interleaf.bible for Vision OCR.";
  }
  if (content === "\u0000remarkable-ink") {
    return "This reMarkable .rmdoc contains raw vector strokes only. Export text from reMarkable first, or drop page images on capture.interleaf.bible for Vision OCR.";
  }
  if (content === "\u0000image") {
    return ext === "png"
      ? "This PNG has no embedded Interleaf .leaf metadata. Drop engraved or stamped Interleaf PNGs here, or use capture.interleaf.bible to transcribe handwritten photos."
      : `Photo .${ext} files require handwriting OCR — drop them on capture.interleaf.bible to transcribe into .leaf.`;
  }
  if (content === "\u0000epub") {
    return "This EPUB contained no recognizable Scripture citations to anchor in .leaf.";
  }
  if (content === "\u0000pdf" || content.startsWith("%PDF-") || ext === "pdf") {
    return "This PDF has no embedded Interleaf .leaf data. Drop stamped Interleaf PDFs here, or export your notes as .leaf, Markdown (.md), CSV, or plain text.";
  }
  if (content.startsWith("SQLite format 3") || ext === "sqlite" || ext === "db" || ext === "sqlite3") {
    return "SQLite database files cannot be imported directly. Export your notes from Logos, Accordance, or Bible software as CSV, JSON, Markdown, or plain text first.";
  }
  if (content.startsWith("PK\u0003\u0004") || ext === "docx" || ext === "xlsx" || ext === "zip") {
    return `Archive or Office files (.${ext || "zip"}) cannot be imported directly. Export plain text, Markdown (.md), CSV, or .leaf instead.`;
  }
  if (ext === "png") {
    return "This PNG does not contain embedded Interleaf .leaf metadata. Engraved Interleaf PNG cards can be dropped directly to import their notes.";
  }
  if (["jpg", "jpeg", "gif", "webp", "heic", "mp3", "mp4", "mov", "wasm"].includes(ext)) {
    return `Binary .${ext} files are not supported. Interleaf imports plain-text Bible study files, Supernote (.note/.mark), reMarkable (.rmdoc), and engraved Interleaf PNG cards.`;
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
  if (ext === "json" || ext === "jsonl" || ext === "ndjson" || format === "json" || format === "route-bible" || format === "bible-rs") {
    return "For JSON/JSONL files, export from route.bible, bible-rs, YouVersion, Logos, or include objects with verse references and note/highlight fields.";
  }
  if (ext === "md" || ext === "markdown" || format === "markdown" || format === "obsidian") {
    return "For Markdown/Obsidian files, include recognizable Bible references (e.g. Romans 8:1, [[ROM.8.1]], or @ROM.8.1) beside your notes.";
  }
  if (ext === "leaf" || format === "leaf") {
    return "In .leaf files, start each block with a canonical anchor like @ROM.8.1 followed by indented mark, note, xref, or read lines.";
  }
  return "Supported formats: Interleaf (.leaf), route.bible (.leaf, .jsonl), bible-rs (.json, .md), Obsidian/Markdown (.md), HTML (.html), Olive Tree/Readwise CSV, YouVersion, Logos, TSK, and JSON.";
}

export const ImportWithWasm = Command.make(
  "ImportWithWasm",
  {
    args: {
      filename: Schema.String,
      content: Schema.String,
      extraDetails: Schema.optional(Schema.Array(Schema.String)),
      extraWarnings: Schema.optional(Schema.Array(Schema.String)),
      autoMountLayer: Schema.optional(Schema.Boolean),
      preferConvertPreview: Schema.optional(Schema.Boolean),
    },
  },
  ({ filename, content, extraDetails, extraWarnings, autoMountLayer, preferConvertPreview }) =>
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

        const mergedWarnings = Array.from(
          new Set([...(extraWarnings ?? []), ...imported.warnings]),
        ).slice(0, 6);
        const mergedDetails = extraDetails ? [...extraDetails] : [];
        if (imported.skipped > 0) {
          mergedDetails.push(
            `Parser skipped ${imported.skipped} ${imported.skipped === 1 ? "entry" : "entries"} without a valid verse reference.`,
          );
        }

        if (totalArtifacts === 0 && !hasLeafStructures) {
          // Offline v6-Det draft-conversion fallback for pasted, dropped, or plain-text notes without explicit @REFs
          const lowerName = filename.toLowerCase();
          const allowDraftFallback =
            filename === "pasted-study.txt" ||
            /\d+ files$/.test(filename) ||
            /\.(txt|md|markdown|note|mark|rmdoc)$/i.test(lowerName) ||
            imported.format === "markdown" ||
            imported.format === "obsidian" ||
            imported.format === "leaf";
          if (allowDraftFallback) {
            await ensureMainThreadSearchReady();
            const hasFence = /^:::/m.test(trimmed);
            let safeColons = 3;
            for (const ln of trimmed.split(/\r?\n/)) {
              const m = /^(:+)\s*$/.exec(ln);
              if (m && m[1].length >= safeColons) safeColons = m[1].length + 1;
            }
            const delim = ":".repeat(safeColons);
            const wrapped = hasFence
              ? (/^\s*by\s+/im.test(trimmed) ? trimmed : `by human:reader\n\n${trimmed}\n`)
              : `by human:reader\n\n${delim}\n${trimmed}\n${delim}\n`;
            const converted = convertDraftBlocksWasm(wrapped, {
              activeTranslation: "BSB",
              today: todayIsoDate(),
            });
            if (preferConvertPreview) {
              return {
                ok: true,
                filename,
                format: "draft-preview",
                leafSource: converted.source,
                tag: "",
                summary:
                  converted.convertedArtifacts > 0
                    ? `${converted.convertedArtifacts} proposed (via offline convert)`
                    : "Ready to stage or add a passage hint",
                warningCount: 0,
                warnings: [],
                details: mergedDetails,
                autoMountLayer: false,
                rawDraftText: trimmed,
                preview: converted.preview || `${delim}\n${trimmed}\n${delim}`,
                convertedBlocks: converted.convertedBlocks,
                convertedArtifacts: converted.convertedArtifacts,
                remainingBlocks: converted.remainingBlocks,
                changed: converted.changed,
                hasElidedProse: converted.hasElidedProse,
                paraphraseLinks: [...converted.paraphraseLinks],
                artifacts: [...converted.artifacts],
                error: null,
                hint: null,
              };
            }
            if (converted.convertedArtifacts > 0) {
              const convWarnings = [...mergedWarnings];
              if (converted.remainingBlocks > 0) {
                convWarnings.unshift(
                  "Some lines could not be grounded to a specific verse and were kept inside a draft fence.",
                );
              }
              return {
                ok: true,
                filename,
                format: "convert",
                leafSource: converted.source,
                tag: "",
                summary: `${converted.convertedArtifacts} proposed (via offline convert)`,
                warningCount: convWarnings.length,
                warnings: convWarnings.slice(0, 6),
                details: mergedDetails,
                autoMountLayer: Boolean(autoMountLayer),
                error: null,
                hint: null,
              };
            }
          }
          const firstWarning = mergedWarnings[0] ?? null;
          return {
            ok: false,
            filename,
            format: imported.format,
            leafSource: "",
            tag: "",
            summary: "0 artifacts detected",
            warningCount: mergedWarnings.length,
            warnings: [...mergedDetails, ...mergedWarnings].slice(0, 6),
            details: mergedDetails,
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
          warningCount: mergedWarnings.length,
          warnings: mergedWarnings,
          details: mergedDetails,
          autoMountLayer: Boolean(autoMountLayer),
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

let cachedRosettaSpec: string | null = null;

async function loadRosettaSpecMarkdown(): Promise<string | null> {
  if (cachedRosettaSpec !== null) return cachedRosettaSpec;
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch("/SPEC.md", { cache: "force-cache" });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trimStart().startsWith("# Interleaf Specification")) return null;
    cachedRosettaSpec = text;
    return text;
  } catch {
    return null;
  }
}

export async function exportGitBundleFile(args: {
  readonly filename: string;
  readonly authorName: string;
  readonly commits: readonly SavedCommit[];
  readonly currentSource: string;
  readonly currentLayers: readonly SavedOverlayLayer[];
}): Promise<number> {
  const [{ buildGitBundle }, specMarkdown] = await Promise.all([
    import("./core/git-bundle"),
    loadRosettaSpecMarkdown(),
  ]);
  const cleanAuthor = args.authorName.replace(/^human:/, "").trim() || "Interleaf User";
  const authorEmail = `${cleanAuthor.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "study"}@interleaf.local`;

  const toFiles = (src: string, layers: readonly SavedOverlayLayer[]) => [
    { path: "study.leaf", content: src },
    ...(specMarkdown ? [{ path: "SPEC.md", content: specMarkdown }] : []),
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
    Effect.promise(async () => {
      await initFullInterleafWasm();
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
    Effect.promise(async () => {
      await initFullInterleafWasm();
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
    Effect.promise(async () => {
      await initFullInterleafWasm();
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
    Effect.promise(async () => {
      await initFullInterleafWasm();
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
          typeof window !== "undefined" ? window.location.origin : "https://interleaf.bible";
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
        return { ok: false, status: null, source: null, error: "GitHub sign-in session expired. Click Connect again." };
      }
      const slug = normalizeRepoSlug(repoSlug);
      if (!slug) {
        return { ok: false, status: null, source: null, error: "Invalid repository selection." };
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
      });
      if (res.ok) {
        pendingOAuthSession = null;
        await clearLegacyIdbGitHubConfig();
      }
      return {
        ok: res.ok,
        status: res.status ?? null,
        source: res.source ?? null,
        error: res.error ?? null,
      };
    }),
);

export interface ColdBackupHistoryOutcome {
  readonly ok: boolean;
  readonly commits: readonly ColdBackupCommit[];
  readonly error: string | null;
}

const memoryBackupDiffs = new Map<string, CompactDiffSummary>();
const inFlightBackupDiffs = new Set<string>();

export function getCachedBackupDiffSync(sha: string): CompactDiffSummary | null {
  return memoryBackupDiffs.get(sha) ?? null;
}

export function seedCachedBackupDiff(sha: string, diff: CompactDiffSummary): void {
  memoryBackupDiffs.set(sha, diff);
}

function clearCachedBackupDiffs(): void {
  memoryBackupDiffs.clear();
  inFlightBackupDiffs.clear();
}

async function loadOrFetchBackupDiff(
  repoKey: string,
  sha: string,
  parentSha: string | null,
): Promise<{ readonly ok: boolean; readonly sha: string; readonly diff: CompactDiffSummary | null; readonly error: string | null }> {
  const mem = memoryBackupDiffs.get(sha);
  if (mem) {
    return { ok: true, sha, diff: mem, error: null };
  }
  const cacheKey = `cbdiff:${repoKey}@${sha}`;
  const cachedRaw = await loadCachedRemoteSnapshot(cacheKey);
  if (cachedRaw !== null) {
    try {
      const parsed = JSON.parse(cachedRaw) as CompactDiffSummary;
      if (parsed && Array.isArray(parsed.hunks)) {
        memoryBackupDiffs.set(sha, parsed);
        return { ok: true, sha, diff: parsed, error: null };
      }
    } catch {
      // Ignore corrupt cache entry and re-fetch
    }
  }
  const res = await liveAccountClient.fetchColdBackupCommitDiff(sha, parentSha);
  if (res.ok && res.diff) {
    memoryBackupDiffs.set(sha, res.diff);
    void saveCachedRemoteSnapshot(cacheKey, JSON.stringify(res.diff));
    return { ok: true, sha: res.sha, diff: res.diff, error: null };
  }
  return { ok: false, sha: res.sha, diff: null, error: res.error ?? "Could not load diff." };
}

export const FetchColdBackupHistory = Command.make("FetchColdBackupHistory", {}, () =>
  Effect.promise<ColdBackupHistoryOutcome>(async () => {
    const res = await liveAccountClient.fetchColdBackupHistory(25);
    if (res.ok) {
      for (const c of res.commits) {
        if (c.diff) memoryBackupDiffs.set(c.sha, c.diff);
      }
    }
    return {
      ok: res.ok,
      commits: res.commits,
      error: res.error ?? null,
    };
  }),
);

export const PrefetchColdBackupDiffs = Command.make(
  "PrefetchColdBackupDiffs",
  {
    args: {
      repoKey: Schema.String,
      items: Schema.Array(
        Schema.Struct({
          sha: Schema.String,
          parentSha: Schema.NullOr(Schema.String),
        }),
      ),
    },
  },
  ({ repoKey, items }) =>
    Effect.promise<number>(async () => {
      let loaded = 0;
      const toFetch = items.filter((it) => !memoryBackupDiffs.has(it.sha) && !inFlightBackupDiffs.has(it.sha)).slice(0, 5);
      await Promise.all(
        toFetch.map(async (it) => {
          inFlightBackupDiffs.add(it.sha);
          try {
            const r = await loadOrFetchBackupDiff(repoKey, it.sha, it.parentSha);
            if (r.ok) loaded++;
          } finally {
            inFlightBackupDiffs.delete(it.sha);
          }
        }),
      );
      return loaded;
    }),
);

export interface ColdBackupCommitDiffOutcome {
  readonly ok: boolean;
  readonly sha: string;
  readonly error: string | null;
}

export const FetchColdBackupCommitDiff = Command.make(
  "FetchColdBackupCommitDiff",
  {
    args: {
      repoKey: Schema.String,
      sha: Schema.String,
      parentSha: Schema.NullOr(Schema.String),
    },
  },
  ({ repoKey, sha, parentSha }) =>
    Effect.promise<ColdBackupCommitDiffOutcome>(async () => {
      const res = await loadOrFetchBackupDiff(repoKey, sha, parentSha);
      return {
        ok: res.ok,
        sha: res.sha,
        error: res.error,
      };
    }),
);

export const DisconnectColdBackup = Command.make("DisconnectColdBackup", {}, () =>
  Effect.promise<ColdBackupActionOutcome>(async () => {
    const res = await liveAccountClient.disconnectColdBackup();
    pendingOAuthSession = null;
    clearCachedBackupDiffs();
    await clearLegacyIdbGitHubConfig();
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
    clearCachedBackupDiffs();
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
    Effect.promise(async () => {
      await flushPendingSaveAsync();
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

export const ScrollRawFindMatch = Command.make(
  "ScrollRawFindMatch",
  { args: { smooth: Schema.Boolean } },
  ({ smooth }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        window.requestAnimationFrame(() => {
          if (!isReaderViewActive()) return;
          const active = document.querySelector<HTMLElement>(".raw-editor-host .code-find-match.is-active");
          if (active) {
            active.scrollIntoView({ block: "center", inline: "nearest", behavior: smooth ? "smooth" : "auto" });
          }
        });
      }
      return Component.noop;
    }),
);

export const ScrollRawToBottom = Command.make(
  "ScrollRawToBottom",
  { args: { smooth: Schema.Boolean, focus: Schema.Boolean } },
  ({ smooth, focus }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        const jumpToBottom = (): boolean => {
          if (!isReaderViewActive()) return true;
          const scrollEl = document.querySelector<HTMLElement>(".raw-editor-host .code-scroll");
          const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
          if (!scrollEl && !ta) return false;
          if (ta) {
            const end = ta.value.length;
            const isCoarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
            if (focus && !isCoarsePointer) {
              ta.focus({ preventScroll: true });
              ta.setSelectionRange(end, end);
            } else if (document.activeElement === ta) {
              ta.setSelectionRange(end, end);
            }
          }
          if (scrollEl) {
            scrollEl.scrollTo({
              top: scrollEl.scrollHeight,
              behavior: smooth ? "smooth" : "auto",
            });
          }
          syncRawJumpFab();
          return true;
        };
        window.requestAnimationFrame(() => {
          if (!jumpToBottom()) {
            window.requestAnimationFrame(() => {
              jumpToBottom();
            });
          }
        });
      }
      return Component.noop;
    }),
);

export const ScrollRawToCursor = Command.make(
  "ScrollRawToCursor",
  {
    args: {
      cursor: Schema.Number,
      focus: Schema.Boolean,
      viewportRatio: Schema.optional(Schema.Number),
    },
  },
  ({ cursor, focus, viewportRatio }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        const applySelection = (ta: HTMLTextAreaElement, clamped: number) => {
          const isCoarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
          if (focus && !isCoarsePointer) {
            ta.focus({ preventScroll: true });
            ta.setSelectionRange(clamped, clamped);
          } else if (document.activeElement === ta) {
            ta.setSelectionRange(clamped, clamped);
          }
        };
        const ratio =
          typeof viewportRatio === "number" && Number.isFinite(viewportRatio)
            ? Math.max(0.1, Math.min(0.85, viewportRatio))
            : 0.35;
        const jumpToCursor = (isFallback: boolean): boolean => {
          if (!isReaderViewActive()) return true;
          const scrollEl = document.querySelector<HTMLElement>(".raw-editor-host .code-scroll");
          const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
          if (!scrollEl && !ta) return false;
          const text = ta?.value ?? "";
          const clamped = Math.max(0, Math.min(Math.floor(cursor), text.length));
          if (ta) applySelection(ta, clamped);
          if (scrollEl) {
            if (clamped <= 0) {
              scrollEl.scrollTo({ top: 0, behavior: "auto" });
            } else {
              let line = 1;
              for (let i = 0; i < clamped; i++) {
                if (text.charCodeAt(i) === 10) line++;
              }
              const target = rawCodeLineEl(line);
              if (target) {
                const scrollRect = scrollEl.getBoundingClientRect();
                const lineRect = target.getBoundingClientRect();
                const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
                const desiredTop = scrollEl.scrollTop + (lineRect.top - scrollRect.top) - scrollEl.clientHeight * ratio;
                scrollEl.scrollTo({ top: Math.max(0, Math.min(maxScroll, desiredTop)), behavior: "auto" });
              } else if (!isFallback) {
                return false;
              } else {
                scrollEl.scrollTo({ top: 0, behavior: "auto" });
              }
            }
          }
          syncRawJumpFab();
          return true;
        };
        queueMicrotask(() => {
          if (!isReaderViewActive()) return;
          const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
          if (ta) {
            const clamped = Math.max(0, Math.min(Math.floor(cursor), ta.value.length));
            applySelection(ta, clamped);
          }
        });
        window.requestAnimationFrame(() => {
          if (!jumpToCursor(false)) {
            window.requestAnimationFrame(() => {
              jumpToCursor(true);
            });
          }
        });
      }
      return Component.noop;
    }),
);

export const PreserveRawPosition = Command.make(
  "PreserveRawPosition",
  { args: { scrollTop: Schema.Number, cursor: Schema.Number, restoreSelection: Schema.Boolean } },
  ({ scrollTop, cursor, restoreSelection }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        const apply = () => {
          if (!isReaderViewActive()) return;
          const scrollEl = document.querySelector<HTMLElement>(".raw-editor-host .code-scroll");
          const ta = document.querySelector<HTMLTextAreaElement>(".raw-editor-host .code-raw-layer");
          if (ta && restoreSelection && document.activeElement === ta) {
            const clamped = Math.max(0, Math.min(cursor, ta.value.length));
            ta.setSelectionRange(clamped, clamped);
          }
          if (scrollEl) {
            const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
            scrollEl.scrollTop = Math.max(0, Math.min(scrollTop, maxScroll));
          }
        };
        queueMicrotask(apply);
        window.requestAnimationFrame(apply);
      }
      return Component.noop;
    }),
);

/** The rendered `.code-line` row for a 1-based line in the Raw editor's highlight layer. */
function rawCodeLineEl(line: number): HTMLElement | null {
  const hl = document.querySelector<HTMLElement>(".raw-editor-host .code-hl-layer");
  const el = hl?.children[Math.max(1, Math.floor(line)) - 1];
  return el instanceof HTMLElement ? el : null;
}

/**
 * Updates the adaptive Raw last-typed-ref jump FAB (`data-jump-dir="up" | "down" | "hidden"`)
 * directly on the DOM so scrolling runs at 60fps with zero Elm/VDOM re-renders.
 */
export function syncRawJumpFab(): void {
  if (typeof document === "undefined") return;
  const fab = document.querySelector<HTMLElement>(".raw-jump-fab");
  const scrollEl = document.querySelector<HTMLElement>(".raw-editor-host .code-scroll");
  if (!fab || !scrollEl) return;
  const line = Number(fab.dataset.targetLine);
  if (!Number.isFinite(line) || line < 1) {
    fab.dataset.jumpDir = "hidden";
    return;
  }
  const target = rawCodeLineEl(line);
  if (!target) {
    fab.dataset.jumpDir = "hidden";
    return;
  }
  const scrollRect = scrollEl.getBoundingClientRect();
  if (scrollRect.height <= 0) {
    fab.dataset.jumpDir = "hidden";
    return;
  }
  const lineRect = target.getBoundingClientRect();
  const hasTopBar = Boolean(scrollEl.closest(".script-body.has-top-bar"));
  const topPad = hasTopBar ? 16 : 64;
  const bottomPad = 76;
  if (lineRect.bottom < scrollRect.top + topPad) {
    fab.dataset.jumpDir = "up";
  } else if (lineRect.top > scrollRect.bottom - bottomPad) {
    fab.dataset.jumpDir = "down";
  } else {
    fab.dataset.jumpDir = "hidden";
  }
}

export const SyncRawJumpFab = Command.make(
  "SyncRawJumpFab",
  {},
  () =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        window.requestAnimationFrame(() => {
          syncRawJumpFab();
        });
      }
      return Component.noop;
    }),
);

export const AnimateSpreadFlip = Command.make(
  "AnimateSpreadFlip",
  {
    args: {
      tops: Schema.Array(Schema.Struct({ ref: Schema.String, top: Schema.Number })),
    },
  },
  ({ tops }) =>
    Effect.sync(() => {
      if (typeof window === "undefined" || typeof document === "undefined" || tops.length === 0) return;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      const prevByRef = new Map(tops.map((t) => [t.ref, t.top]));
      window.requestAnimationFrame(() => {
        const els = document.querySelectorAll<HTMLElement>(".convert-spread-passage[data-spread-ref]");
        for (const el of els) {
          const ref = el.getAttribute("data-spread-ref");
          if (!ref) continue;
          const prevTop = prevByRef.get(ref);
          if (prevTop === undefined) continue;
          for (const anim of el.getAnimations?.() ?? []) anim.cancel();
          const dy = prevTop - el.getBoundingClientRect().top;
          if (Math.abs(dy) >= 2 && typeof el.animate === "function") {
            el.animate(
              [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
              { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
            );
          }
        }
      });
    }),
);

export const ScrollRawToLine = Command.make(
  "ScrollRawToLine",
  { args: { line: Schema.Number, smooth: Schema.Boolean } },
  ({ line, smooth }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        const scrollAndFlash = (): boolean => {
          if (!isReaderViewActive()) return true;
          const target = rawCodeLineEl(line);
          if (!target) return false;
          target.scrollIntoView({ block: "center", inline: "nearest", behavior: smooth ? "smooth" : "auto" });
          target.classList.remove("is-jump-flash");
          void target.offsetWidth;
          target.classList.add("is-jump-flash");
          window.setTimeout(() => {
            target.classList.remove("is-jump-flash");
            syncRawJumpFab();
          }, 1400);
          syncRawJumpFab();
          return true;
        };
        window.requestAnimationFrame(() => {
          if (!scrollAndFlash()) {
            window.requestAnimationFrame(() => {
              scrollAndFlash();
            });
          }
        });
      }
      return Component.noop;
    }),
);

export const EnsureRawCaretVisible = Command.make(
  "EnsureRawCaretVisible",
  { args: { line: Schema.Number } },
  ({ line }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        window.requestAnimationFrame(() => {
          if (!isReaderViewActive()) return;
          const scrollEl = document.querySelector<HTMLElement>(".raw-editor-host .code-scroll");
          const target = rawCodeLineEl(line);
          if (!scrollEl || !target) return;
          const scrollRect = scrollEl.getBoundingClientRect();
          const lineRect = target.getBoundingClientRect();
          const hasTopBar = Boolean(scrollEl.closest(".script-body.has-top-bar"));
          const topPad = hasTopBar ? 20 : 76;
          const bottomPad = 88;
          if (lineRect.top < scrollRect.top + topPad) {
            scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - (scrollRect.top + topPad - lineRect.top));
          } else if (lineRect.bottom > scrollRect.bottom - bottomPad) {
            scrollEl.scrollTop += lineRect.bottom - (scrollRect.bottom - bottomPad);
          }
        });
      }
      return Component.noop;
    }),
);

export const ScrollActiveIntelliSenseItem = Command.make(
  "ScrollActiveIntelliSenseItem",
  {},
  () =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && typeof document !== "undefined" && isReaderViewActive()) {
        window.requestAnimationFrame(() => {
          if (!isReaderViewActive()) return;
          const active = document.querySelector<HTMLElement>(".intellisense-list .is-opt.is-active");
          const list = active?.closest<HTMLElement>(".intellisense-list");
          if (!active || !list) return;
          const listRect = list.getBoundingClientRect();
          const itemRect = active.getBoundingClientRect();
          const pad = 4;
          if (itemRect.top < listRect.top + pad) {
            list.scrollTop = Math.max(0, list.scrollTop - (listRect.top + pad - itemRect.top));
          } else if (itemRect.bottom > listRect.bottom - pad) {
            list.scrollTop += itemRect.bottom - (listRect.bottom - pad);
          }
        });
      }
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
          input.multiple = true;
          input.onchange = () => {
            const files = input.files;
            if (!files || files.length === 0) {
              resolve(null);
              return;
            }
            readImportableFiles(files).then(
              (result) => resolve(result),
              () => resolve({ filename: files[0]?.name ?? "file", content: "\u0000" }),
            );
          };
          input.oncancel = () => resolve(null);
          input.click();
        }),
    ),
);

export const LoadLibraryCatalog = Command.make(
  "LoadLibraryCatalog",
  { args: { force: Schema.optional(Schema.Boolean) } },
  ({ force }) =>
    Effect.promise<{ ok: boolean; error: string | null }>(async () => {
      try {
        await fetchLibraryCatalog(Boolean(force));
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not load open .leaf library.",
        };
      }
    }),
);

export const FetchLibraryLeaf = Command.make(
  "FetchLibraryLeaf",
  {
    args: {
      packId: Schema.String,
      relPath: Schema.String,
      filename: Schema.String,
      label: Schema.String,
      mode: Schema.optional(Schema.Literals(["solo", "overlay"])),
    },
  },
  ({ packId, relPath, filename, label, mode }) =>
    Effect.promise<{
      ok: boolean;
      packId: string;
      filename: string;
      label: string;
      source: string;
      mode: "solo" | "overlay";
      error: string | null;
    }>(async () => {
      const openMode = mode === "overlay" ? "overlay" : "solo";
      try {
        const source = await fetchLibraryLeafSource(relPath);
        return {
          ok: true,
          packId,
          filename,
          label,
          source,
          mode: openMode,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          packId,
          filename,
          label,
          source: "",
          mode: openMode,
          error: err instanceof Error ? err.message : `Could not download ${label}.`,
        };
      }
    }),
);

export const ResolveAndFetchLibraryPack = Command.make(
  "ResolveAndFetchLibraryPack",
  {
    args: {
      packId: Schema.String,
      book: Schema.NullOr(Schema.String),
      mode: Schema.Literals(["solo", "overlay"]),
    },
  },
  ({ packId, book, mode }) =>
    Effect.promise<{
      ok: boolean;
      packId: string;
      filename: string;
      label: string;
      source: string;
      mode: "solo" | "overlay";
      error: string | null;
    }>(async () => {
      try {
        const catalog = await fetchLibraryCatalog();
        const pack = findLibraryPackById(catalog, packId);
        if (!pack) {
          return {
            ok: false,
            packId,
            filename: `${packId}.leaf`,
            label: packId,
            source: "",
            mode,
            error: `Library pack '${packId}' not found.`,
          };
        }
        const sel = resolvePackSelection(pack, book);
        if (!sel) {
          return {
            ok: false,
            packId: pack.id,
            filename: `${pack.id}.leaf`,
            label: pack.shortTitle,
            source: "",
            mode,
            error: `Could not resolve file for '${pack.shortTitle}'.`,
          };
        }
        const source = await fetchLibraryLeafSource(sel.path);
        return {
          ok: true,
          packId: pack.id,
          filename: sel.filename,
          label: sel.label,
          source,
          mode,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          packId,
          filename: `${packId}.leaf`,
          label: packId,
          source: "",
          mode,
          error: err instanceof Error ? err.message : `Could not load library pack '${packId}'.`,
        };
      }
    }),
);

export const ListLiveShares = Command.make("ListLiveShares", {}, () =>
  Effect.promise<{
    ok: boolean;
    shares: readonly LiveShareRecord[];
    error: string | null;
  }>(async () => {
    const res = await liveAccountClient.listLiveShares();
    return { ok: res.ok, shares: res.shares, error: res.error ?? null };
  }),
);

export const CreateLiveShare = Command.make(
  "CreateLiveShare",
  {
    args: {
      scopeKind: Schema.Literals(["full", "chapter", "book", "query"]),
      scopeRef: Schema.String,
      title: Schema.String,
    },
  },
  ({ scopeKind, scopeRef, title }) =>
    Effect.promise<{
      ok: boolean;
      share: LiveShareRecord | null;
      error: string | null;
    }>(async () => {
      const res = await liveAccountClient.createLiveShare({ scopeKind, scopeRef, title });
      return { ok: res.ok, share: res.share ?? null, error: res.error ?? null };
    }),
);

export const RevokeLiveShare = Command.make(
  "RevokeLiveShare",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise<{
      ok: boolean;
      id: string;
      error: string | null;
    }>(async () => {
      const res = await liveAccountClient.revokeLiveShare(id);
      return { ok: res.ok, id, error: res.error ?? null };
    }),
);

export const ManageApiKeys = Command.make(
  "ManageApiKeys",
  {
    args: {
      action: Schema.Literals(["list", "create", "update", "revoke"]),
      name: Schema.optional(Schema.String),
      scope: Schema.optional(Schema.Literals(["propose", "read", "write"])),
      rotate: Schema.optional(Schema.Boolean),
      id: Schema.optional(Schema.String),
    },
  },
  ({ action, name, scope, rotate, id }) =>
    Effect.promise<{
      ok: boolean;
      action: "list" | "create" | "update" | "revoke";
      keys: readonly ApiKeyRecord[];
      createdKey: ApiKeyRecord | null;
      createdToken: string | null;
      revokedId: string | null;
      error: string | null;
    }>(async () => {
      if (action === "create") {
        const res = await liveAccountClient.createApiKey({
          name: name ?? "",
          scope: scope ?? "propose",
        });
        return {
          ok: res.ok,
          action,
          keys: [],
          createdKey: res.key ?? null,
          createdToken: res.token ?? null,
          revokedId: null,
          error: res.error ?? null,
        };
      }
      if (action === "update") {
        const res = await liveAccountClient.updateApiKey({
          id: id ?? "",
          ...(name !== undefined ? { name } : {}),
          ...(scope !== undefined ? { scope } : {}),
          ...(rotate ? { rotate: true } : {}),
        });
        return {
          ok: res.ok,
          action,
          keys: [],
          createdKey: res.key ?? null,
          createdToken: res.token ?? null,
          revokedId: null,
          error: res.error ?? null,
        };
      }
      if (action === "revoke") {
        const targetId = id ?? "";
        const res = await liveAccountClient.revokeApiKey(targetId);
        return {
          ok: res.ok,
          action,
          keys: [],
          createdKey: null,
          createdToken: null,
          revokedId: res.ok ? targetId : null,
          error: res.error ?? null,
        };
      }
      const res = await liveAccountClient.listApiKeys();
      return {
        ok: res.ok,
        action,
        keys: res.keys ?? [],
        createdKey: null,
        createdToken: null,
        revokedId: null,
        error: res.error ?? null,
      };
    }),
);

export const ManageEmailIngest = Command.make(
  "ManageEmailIngest",
  { args: { action: Schema.Literals(["get", "enable", "disable"]) } },
  ({ action }) =>
    Effect.promise<{
      ok: boolean;
      enabled: boolean;
      configured: boolean;
      address: string | null;
      recent: readonly EmailIngestEventRecord[];
      error: string | null;
    }>(async () => {
      const res =
        action === "enable"
          ? await liveAccountClient.enableOrRotateEmailIngest()
          : action === "disable"
            ? await liveAccountClient.disableEmailIngest()
            : await liveAccountClient.getEmailIngest();
      return {
        ok: res.ok,
        enabled: res.state?.enabled ?? false,
        configured: res.state?.configured ?? false,
        address: res.state?.address ?? null,
        recent: res.state?.recent ?? [],
        error: res.error ?? null,
      };
    }),
);

export const ManageConnectHandoff = Command.make(
  "ManageConnectHandoff",
  {
    args: {
      action: Schema.Literals(["list", "create", "revoke"]),
      fp: Schema.optional(Schema.String),
    },
  },
  ({ action, fp }) =>
    Effect.promise<{
      action: "list" | "create" | "revoke";
      ok: boolean;
      signInUrl: string | null;
      terminalCommand: string | null;
      sshHost: string | null;
      sshCommand: string | null;
      keys: readonly SshKeyRecord[] | null;
      error: string | null;
    }>(async () => {
      const res =
        action === "create"
          ? await liveAccountClient.createConnectHandoff()
          : action === "revoke" && fp
            ? await liveAccountClient.revokeSshKey(fp)
            : await liveAccountClient.listSshKeys();
      return {
        action,
        ok: res.ok,
        signInUrl: res.signInUrl ?? null,
        terminalCommand: res.terminalCommand ?? null,
        sshHost: res.sshHost ?? null,
        sshCommand: res.sshCommand ?? null,
        keys: res.keys ?? null,
        error: res.error ?? null,
      };
    }),
);

export const FetchLiveSpace = Command.make(
  "FetchLiveSpace",
  {
    args: {
      url: Schema.String,
      prevEtag: Schema.NullOr(Schema.String),
      intent: Schema.Literals(["preview", "follow", "refresh"]),
      layerId: Schema.NullOr(Schema.String),
    },
  },
  ({ url, prevEtag, intent, layerId }) =>
    Effect.promise<{
      ok: boolean;
      status: "updated" | "not_modified" | "error";
      intent: "preview" | "follow" | "refresh";
      layerId: string | null;
      feedUrl: string;
      host: string;
      etag: string | null;
      source: string;
      title: string;
      author: string;
      artifactCount: number;
      bookCount: number;
      firstChapter: string | null;
      error: string | null;
    }>(async () => {
      await ensureWasmReady();
      const res = await fetchLiveSpaceFeed(url, prevEtag);
      if (!res.ok) {
        return {
          ok: false,
          status: "error",
          intent,
          layerId,
          feedUrl: res.feedUrl,
          host: res.host,
          etag: prevEtag,
          source: "",
          title: "",
          author: "",
          artifactCount: 0,
          bookCount: 0,
          firstChapter: null,
          error: res.error,
        };
      }
      if (res.status === "not_modified") {
        return {
          ok: true,
          status: "not_modified",
          intent,
          layerId,
          feedUrl: res.feedUrl,
          host: res.host,
          etag: res.etag,
          source: "",
          title: "",
          author: "",
          artifactCount: 0,
          bookCount: 0,
          firstChapter: null,
          error: null,
        };
      }
      return {
        ok: true,
        status: "updated",
        intent,
        layerId,
        feedUrl: res.feedUrl,
        host: res.host,
        etag: res.etag,
        source: res.source,
        title: res.title,
        author: res.author,
        artifactCount: res.artifactCount,
        bookCount: res.bookCount,
        firstChapter: res.firstChapter,
        error: null,
      };
    }),
);

export const RefreshFollowedSpaces = Command.make(
  "RefreshFollowedSpaces",
  {
    args: {
      targets: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          feedUrl: Schema.String,
          feedEtag: Schema.NullOr(Schema.String),
        }),
      ),
    },
  },
  ({ targets }) =>
    Effect.promise<{
      updates: readonly {
        readonly id: string;
        readonly source: string;
        readonly etag: string | null;
        readonly syncedAt: number;
      }[];
    }>(async () => {
      if (targets.length === 0) return { updates: [] };
      await ensureWasmReady();
      const now = Math.floor(Date.now() / 1000);
      const settled = await Promise.all(
        targets.map(async (t) => {
          const res = await fetchLiveSpaceFeed(t.feedUrl, t.feedEtag);
          if (res.ok && res.status === "updated") {
            return { id: t.id, source: res.source, etag: res.etag, syncedAt: now };
          }
          return null;
        }),
      );
      return {
        updates: settled.filter((x): x is NonNullable<typeof x> => x !== null),
      };
    }),
);

export const ClearLiveLocationUrl = Command.make("ClearLiveLocationUrl", {}, () =>
  Effect.sync(() => {
    if (typeof window !== "undefined" && isReaderViewActive()) {
      try {
        const u = new URL(window.location.href);
        const changed = /^\/live\//i.test(u.pathname) || u.searchParams.has("follow");
        if (changed) {
          u.searchParams.delete("follow");
          const nextPath = /^\/live\//i.test(u.pathname) ? "/" : u.pathname;
          window.history.replaceState(null, "", `${nextPath}${u.search}${u.hash}`);
        }
      } catch {
        // Ignore restricted history APIs
      }
    }
    return Component.noop;
  }),
);
