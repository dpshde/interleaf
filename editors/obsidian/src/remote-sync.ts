import { Notice, TFile, normalizePath, type App } from "obsidian";
import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import {
  DEFAULT_REMOTE_ORIGIN,
  DEFAULT_REMOTE_SYNC_CONFIG,
  OBSIDIAN_OAUTH_CLIENT_ID,
  OBSIDIAN_OAUTH_REDIRECT_URI,
  OBSIDIAN_OAUTH_SCOPES,
  buildObsidianAuthorizeUrl,
  normalizeLineEndings,
  normalizeRemoteOrigin,
  normalizeRemoteSyncConfig,
  normalizeSyncedVaultPath,
  reconcileRemoteLeafText,
  type ReconcileLeafDecision,
  type RemoteSyncConfig,
  type RemoteSyncMode,
  type RemoteSyncStateSnapshot,
  type RemoteSyncStatus,
} from "./remote-sync-core.js";

export {
  DEFAULT_REMOTE_ORIGIN,
  DEFAULT_REMOTE_SYNC_CONFIG,
  OBSIDIAN_OAUTH_CLIENT_ID,
  OBSIDIAN_OAUTH_REDIRECT_URI,
  OBSIDIAN_OAUTH_SCOPES,
  buildObsidianAuthorizeUrl,
  normalizeLineEndings,
  normalizeRemoteOrigin,
  normalizeRemoteSyncConfig,
  normalizeSyncedVaultPath,
  reconcileRemoteLeafText,
  type ReconcileLeafDecision,
  type RemoteSyncConfig,
  type RemoteSyncMode,
  type RemoteSyncStateSnapshot,
  type RemoteSyncStatus,
};

const PKCE_STORAGE_KEY = "interleaf.obsidian.pkce.v1";
const PKCE_TTL_MS = 15 * 60_000;
const EDIT_DEBOUNCE_MS = 500;
const WS_MAX_EDIT_CHARS = 512_000;

interface PendingPkce {
  readonly verifier: string;
  readonly state: string;
  readonly origin: string;
  readonly createdAt: number;
}

interface ServerSnapshot {
  readonly rev?: number;
  readonly leafSource?: string;
  readonly library?: { readonly id?: string; readonly name?: string };
}

export interface RemoteSyncHost {
  readonly app: App;
  getRemoteSyncConfig(): RemoteSyncConfig;
  updateRemoteSyncConfig(patch: Partial<RemoteSyncConfig>): Promise<void>;
  ensureEngine(): Promise<InterleafEngine>;
  ensureParentFolders(filePath: string): Promise<void>;
}

function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomB64u(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return b64uEncode(bytes);
}

async function sha256B64u(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return b64uEncode(new Uint8Array(digest));
}

function toWsUrl(origin: string, clientId: string): string {
  const u = new URL("/api/me/ws", normalizeRemoteOrigin(origin));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.searchParams.set("clientId", clientId);
  return u.toString();
}

export class RemoteSyncManager {
  private readonly host: RemoteSyncHost;
  private readonly clientId = `il-obs-${Math.random().toString(36).slice(2, 10)}`;
  private readonly listeners = new Set<(snap: RemoteSyncStateSnapshot) => void>();

  private ws: WebSocket | null = null;
  private status: RemoteSyncStatus = "disconnected";
  private lastError: string | null = null;
  private lastSyncedAt: number | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1000;
  private opSeq = 0;
  private refreshing = false;
  private destroyed = false;

  private pendingPkce: PendingPkce | null = null;
  private pendingPushSource: string | null = null;
  private lastWrittenNorm: string | null = null;
  private reconcileQueue: Promise<void> = Promise.resolve();

  constructor(host: RemoteSyncHost) {
    this.host = host;
  }

  subscribe(fn: (snap: RemoteSyncStateSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(): RemoteSyncStateSnapshot {
    const cfg = this.host.getRemoteSyncConfig();
    return {
      status: this.status,
      connected: Boolean(cfg.accessToken),
      mode: cfg.mode,
      userName: cfg.userName || (cfg.userId ? "Personal" : ""),
      rev: cfg.lastRev,
      vaultPath: cfg.vaultPath,
      origin: cfg.origin,
      lastError: this.lastError,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  private emit(): void {
    const snap = this.getState();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private setStatus(status: RemoteSyncStatus, error: string | null = null): void {
    this.status = status;
    this.lastError = error;
    this.emit();
  }

  start(): void {
    if (this.destroyed) return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode === "off") {
      this.disconnectSocket(true);
      return;
    }
    this.openSocket();
  }

  restart(): void {
    this.disconnectSocket(false);
    this.start();
  }

  destroy(): void {
    this.destroyed = true;
    this.disconnectSocket(false);
    this.listeners.clear();
  }

  private disconnectSocket(resetStatus: boolean): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pushTimer !== null) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    this.pendingPushSource = null;
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, "disconnect");
      } catch {
        // Ignore close errors
      }
    }
    if (resetStatus) {
      this.setStatus("disconnected", null);
    }
  }

  private savePendingPkce(pkce: PendingPkce | null): void {
    this.pendingPkce = pkce;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        if (pkce) {
          window.localStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pkce));
        } else {
          window.localStorage.removeItem(PKCE_STORAGE_KEY);
        }
      }
    } catch {
      // Ignore restricted storage
    }
  }

  private loadPendingPkce(): PendingPkce | null {
    if (this.pendingPkce) return this.pendingPkce;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const raw = window.localStorage.getItem(PKCE_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PendingPkce>;
        if (
          typeof parsed.verifier === "string" &&
          typeof parsed.state === "string" &&
          typeof parsed.origin === "string" &&
          typeof parsed.createdAt === "number"
        ) {
          return {
            verifier: parsed.verifier,
            state: parsed.state,
            origin: parsed.origin,
            createdAt: parsed.createdAt,
          };
        }
      }
    } catch {
      // Ignore parse failures
    }
    return null;
  }

  async startOAuthSignIn(): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    const origin = normalizeRemoteOrigin(cfg.origin);
    const verifier = randomB64u(32);
    const challenge = await sha256B64u(verifier);
    const state = `obs_${randomB64u(16)}`;
    this.savePendingPkce({ verifier, state, origin, createdAt: Date.now() });

    const authUrl = buildObsidianAuthorizeUrl(origin, challenge, state);
    if (typeof window !== "undefined") {
      window.open(authUrl);
    }
    new Notice("Finish signing in with route.bible in your browser to link Obsidian.");
  }

  async handleOAuthCallback(params: Record<string, string>): Promise<void> {
    if (params.error) {
      const msg = params.error_description || params.error;
      this.setStatus("error", msg);
      new Notice(`route.bible sign-in failed: ${msg}`);
      return;
    }

    const code = (params.code ?? "").trim();
    const state = (params.state ?? "").trim();
    const pending = this.loadPendingPkce();
    this.savePendingPkce(null);

    if (!code || !pending || Date.now() - pending.createdAt > PKCE_TTL_MS) {
      const msg = "Sign-in session expired. Try signing in again from Interleaf settings.";
      this.setStatus("error", msg);
      new Notice(msg);
      return;
    }
    if (state && pending.state !== state) {
      const msg = "Sign-in state mismatch. Try signing in again from Interleaf settings.";
      this.setStatus("error", msg);
      new Notice(msg);
      return;
    }

    this.setStatus("connecting", null);
    try {
      const res = await fetch(`${pending.origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          redirect_uri: OBSIDIAN_OAUTH_REDIRECT_URI,
          client_id: OBSIDIAN_OAUTH_CLIENT_ID,
          code_verifier: pending.verifier,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { id?: string; name?: string };
        error?: string;
        error_description?: string;
      };
      if (!res.ok || !data.access_token || !data.user?.id) {
        const msg = data.error_description || data.error || `Sign-in failed (${res.status}).`;
        this.setStatus("error", msg);
        new Notice(`route.bible sign-in failed: ${msg}`);
        return;
      }

      const prev = this.host.getRemoteSyncConfig();
      const nextMode: RemoteSyncMode = prev.mode === "off" ? "two-way" : prev.mode;
      await this.host.updateRemoteSyncConfig({
        mode: nextMode,
        origin: pending.origin,
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
        expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
        userId: data.user.id,
        userName: data.user.name?.trim() || "Personal",
        authKind: "oauth",
      });

      this.restart();
      const pulled = await this.pullNow(true);
      new Notice(
        `Connected to route.bible as ${data.user.name?.trim() || "Personal"} → ${pulled.vaultPath}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach route.bible account server.";
      this.setStatus("error", msg);
      new Notice(`route.bible sign-in failed: ${msg}`);
    }
  }

  async connectWithToken(rawToken: string): Promise<{ ok: boolean; error?: string }> {
    const token = rawToken.trim();
    if (!token) {
      return { ok: false, error: "Paste a Personal Access Token (sv2.*) first." };
    }
    const cfg = this.host.getRemoteSyncConfig();
    const origin = normalizeRemoteOrigin(cfg.origin);
    this.setStatus("connecting", null);

    try {
      const res = await fetch(`${origin}/api/me/snapshot`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      if (res.status === 401 || res.status === 403) {
        const msg = "Token rejected (expired or missing read scope).";
        this.setStatus("error", msg);
        return { ok: false, error: msg };
      }
      if (!res.ok) {
        const msg = `Could not reach sync server (HTTP ${res.status}).`;
        this.setStatus("error", msg);
        return { ok: false, error: msg };
      }
      const snap = (await res.json().catch(() => null)) as ServerSnapshot | null;
      if (!snap || typeof snap.leafSource !== "string") {
        const msg = "Sync server returned an invalid snapshot response.";
        this.setStatus("error", msg);
        return { ok: false, error: msg };
      }

      const userName = (await this.fetchProfileName(origin, token)) || snap.library?.name?.trim() || "Personal";
      const userId = snap.library?.id?.trim() || "personal";
      const nextMode: RemoteSyncMode = cfg.mode === "off" ? "two-way" : cfg.mode;

      await this.host.updateRemoteSyncConfig({
        mode: nextMode,
        origin,
        accessToken: token,
        refreshToken: "",
        expiresAt: null,
        userId,
        userName,
        authKind: "pat",
      });

      await this.enqueueReconcile(snap.leafSource, snap.rev ?? 0, false);
      this.restart();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error connecting to sync server.";
      this.setStatus("error", msg);
      return { ok: false, error: msg };
    }
  }

  private async fetchProfileName(origin: string, accessToken: string): Promise<string | null> {
    try {
      const res = await fetch(`${origin}/auth/me?profile=1`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as { user?: { name?: string | null } } | null;
      return typeof data?.user?.name === "string" && data.user.name.trim() ? data.user.name.trim() : null;
    } catch {
      return null;
    }
  }

  async signOut(): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    this.disconnectSocket(true);

    // Revoke OAuth grants on sign-out, but preserve user-managed PATs shared with CLI/other tools.
    if (cfg.accessToken && cfg.authKind === "oauth") {
      try {
        await fetch(`${normalizeRemoteOrigin(cfg.origin)}/api/me/grants/self`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${cfg.accessToken}` },
        });
      } catch {
        // Best-effort revoke
      }
    }

    await this.host.updateRemoteSyncConfig({
      mode: "off",
      accessToken: "",
      refreshToken: "",
      expiresAt: null,
      userId: "",
      userName: "",
      authKind: "",
      lastBaseSource: null,
      lastRev: 0,
    });
    this.lastSyncedAt = null;
    this.setStatus("disconnected", null);
  }

  async pullNow(silent = false): Promise<{ ok: boolean; rev: number; vaultPath: string; error?: string }> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken) {
      const msg = "Not signed in to route.bible. Open Interleaf settings to connect.";
      if (!silent) new Notice(msg);
      return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
    }

    this.setStatus("syncing", null);
    try {
      let res = await fetch(`${normalizeRemoteOrigin(cfg.origin)}/api/me/snapshot`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${cfg.accessToken}`,
        },
      });
      if (res.status === 401) {
        const refreshed = await this.tryRefreshToken();
        if (refreshed) {
          const nextCfg = this.host.getRemoteSyncConfig();
          res = await fetch(`${normalizeRemoteOrigin(nextCfg.origin)}/api/me/snapshot`, {
            method: "GET",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${nextCfg.accessToken}`,
            },
          });
        }
      }
      if (!res.ok) {
        const msg =
          res.status === 401
            ? "route.bible session expired. Sign in again from Interleaf settings."
            : `Pull failed (HTTP ${res.status}).`;
        this.setStatus("error", msg);
        if (!silent) new Notice(msg);
        return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
      }

      const snap = (await res.json().catch(() => null)) as ServerSnapshot | null;
      if (!snap || typeof snap.leafSource !== "string") {
        const msg = "Invalid snapshot response from sync server.";
        this.setStatus("error", msg);
        if (!silent) new Notice(msg);
        return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
      }

      const rev = snap.rev ?? 0;
      await this.enqueueReconcile(snap.leafSource, rev, false);
      const nextCfg = this.host.getRemoteSyncConfig();
      this.setStatus(
        this.ws && this.ws.readyState === WebSocket.OPEN ? "live" : nextCfg.mode === "off" ? "disconnected" : "live",
        null,
      );
      if (!silent) {
        new Notice(`Pulled rev #${rev} from route.bible → ${nextCfg.vaultPath}`);
      }
      return { ok: true, rev, vaultPath: nextCfg.vaultPath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach route.bible sync server.";
      this.setStatus("error", msg);
      if (!silent) new Notice(`Pull failed: ${msg}`);
      return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
    }
  }

  async syncNow(silent = false): Promise<{ ok: boolean; rev: number; vaultPath: string; error?: string }> {
    const cfg = this.host.getRemoteSyncConfig();
    if (cfg.mode !== "two-way") {
      return this.pullNow(silent);
    }
    const pulled = await this.pullNow(true);
    if (!pulled.ok) {
      if (!silent && pulled.error) new Notice(pulled.error);
      return pulled;
    }
    const after = this.host.getRemoteSyncConfig();
    const localFile = this.host.app.vault.getAbstractFileByPath(after.vaultPath);
    if (localFile instanceof TFile) {
      const localText = await this.host.app.vault.read(localFile);
      if (
        after.lastBaseSource === null ||
        normalizeLineEndings(localText) !== normalizeLineEndings(after.lastBaseSource)
      ) {
        await this.pushLocalSourceHttp(localText, after.lastBaseSource);
      }
    }
    const finalCfg = this.host.getRemoteSyncConfig();
    if (!silent) {
      new Notice(`Synced ${finalCfg.vaultPath} with route.bible (rev #${finalCfg.lastRev})`);
    }
    return { ok: true, rev: finalCfg.lastRev, vaultPath: finalCfg.vaultPath };
  }

  handleVaultFileModified(file: TFile): void {
    if (this.destroyed) return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode !== "two-way") return;
    if (normalizePath(file.path) !== normalizeSyncedVaultPath(cfg.vaultPath)) return;

    void this.host.app.vault.read(file).then((text) => {
      const curCfg = this.host.getRemoteSyncConfig();
      if (curCfg.mode !== "two-way" || !curCfg.accessToken) return;
      const norm = normalizeLineEndings(text);
      if (this.lastWrittenNorm !== null && norm === this.lastWrittenNorm) return;
      if (curCfg.lastBaseSource !== null && norm === normalizeLineEndings(curCfg.lastBaseSource)) {
        return;
      }
      this.schedulePush(text);
    });
  }

  private schedulePush(source: string): void {
    this.pendingPushSource = source;
    if (this.pushTimer !== null) {
      clearTimeout(this.pushTimer);
    }
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      const next = this.pendingPushSource;
      this.pendingPushSource = null;
      if (next !== null) {
        void this.pushLocalSource(next);
      }
    }, EDIT_DEBOUNCE_MS);
  }

  private openSocket(): void {
    if (this.destroyed || typeof WebSocket === "undefined") return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode === "off") return;

    const url = toWsUrl(cfg.origin, this.clientId);
    this.setStatus("connecting", null);

    const ws = new WebSocket(url, ["interleaf-v1", `token.${cfg.accessToken}`]);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.backoffMs = 1000;
      this.setStatus("live", null);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          rev?: number;
          originClientId?: string | null;
          snapshot?: ServerSnapshot;
          error?: string;
        };
        if (msg.type === "snapshot" && typeof msg.snapshot?.leafSource === "string") {
          void this.enqueueReconcile(
            msg.snapshot.leafSource,
            msg.rev ?? msg.snapshot.rev ?? 0,
            false,
          );
        } else if (msg.type === "sync_update" && typeof msg.snapshot?.leafSource === "string") {
          const self = Boolean(msg.originClientId && msg.originClientId === this.clientId);
          void this.enqueueReconcile(
            msg.snapshot.leafSource,
            msg.rev ?? msg.snapshot.rev ?? 0,
            self,
          );
        } else if (msg.type === "ack" && typeof msg.snapshot?.leafSource === "string") {
          void this.enqueueReconcile(
            msg.snapshot.leafSource,
            msg.rev ?? msg.snapshot.rev ?? 0,
            true,
          );
        } else if (msg.type === "poke") {
          void this.pullNow(true);
        } else if (msg.type === "error") {
          const errMsg = msg.error || "route.bible sync error.";
          this.setStatus("error", errMsg);
          new Notice(`Interleaf sync: ${errMsg}`);
        }
      } catch {
        // Ignore malformed WS frames
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const cur = this.host.getRemoteSyncConfig();
      if (this.destroyed || !cur.accessToken || cur.mode === "off") return;

      if (ev.code === 4001) {
        void this.handleUnauthorized();
        return;
      }

      this.setStatus("reconnecting", null);
      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 2, 15_000);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openSocket();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles reconnect / refresh cleanly
    };
  }

  private async handleUnauthorized(): Promise<void> {
    const refreshed = await this.tryRefreshToken();
    if (refreshed) {
      this.backoffMs = 1000;
      this.openSocket();
      return;
    }
    this.disconnectSocket(false);
    const msg = "route.bible session expired. Sign in again from Interleaf settings.";
    this.setStatus("error", msg);
    new Notice(msg);
  }

  private async tryRefreshToken(): Promise<boolean> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.refreshToken || this.refreshing) return false;
    this.refreshing = true;
    try {
      const res = await fetch(`${normalizeRemoteOrigin(cfg.origin)}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          refresh_token: cfg.refreshToken,
          client_id: OBSIDIAN_OAUTH_CLIENT_ID,
        }),
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { id?: string; name?: string };
      };
      if (!data.access_token) return false;
      await this.host.updateRemoteSyncConfig({
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : cfg.refreshToken,
        expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : cfg.expiresAt,
        userId: data.user?.id || cfg.userId,
        userName: data.user?.name?.trim() || cfg.userName,
      });
      return true;
    } catch {
      return false;
    } finally {
      this.refreshing = false;
    }
  }

  private enqueueReconcile(remoteSource: string, rev: number, fromSelf: boolean): Promise<void> {
    this.reconcileQueue = this.reconcileQueue
      .then(() => this.applyRemoteSnapshot(remoteSource, rev, fromSelf))
      .catch(() => {
        // Keep queue alive after transient errors
      });
    return this.reconcileQueue;
  }

  private async applyRemoteSnapshot(
    remoteSource: string,
    rev: number,
    fromSelf: boolean,
  ): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    const vaultPath = normalizeSyncedVaultPath(cfg.vaultPath);
    const engine = await this.host.ensureEngine();
    const existing = this.host.app.vault.getAbstractFileByPath(vaultPath);
    const localSource = existing instanceof TFile ? await this.host.app.vault.read(existing) : null;

    const decision = fromSelf
      ? {
          nextLocal: remoteSource,
          writeLocal:
            localSource === null ||
            normalizeLineEndings(localSource) !== normalizeLineEndings(remoteSource),
          pushRemote: false,
          nextBase: remoteSource,
        }
      : reconcileRemoteLeafText(engine, {
          mode: cfg.mode === "off" ? "pull" : cfg.mode,
          localSource,
          remoteSource,
          baseSource: cfg.lastBaseSource,
        });

    if (decision.writeLocal) {
      await this.writeVaultFile(vaultPath, decision.nextLocal);
    }

    await this.host.updateRemoteSyncConfig({
      lastBaseSource: decision.nextBase,
      lastRev: Math.max(rev, 0),
    });
    this.lastSyncedAt = Date.now();
    this.emit();

    if (decision.pushRemote && cfg.mode === "two-way") {
      await this.pushLocalSource(decision.nextLocal, remoteSource);
    }
  }

  private async writeVaultFile(vaultPath: string, content: string): Promise<void> {
    this.lastWrittenNorm = normalizeLineEndings(content);
    const existing = this.host.app.vault.getAbstractFileByPath(vaultPath);
    if (existing instanceof TFile) {
      await this.host.app.vault.modify(existing, content);
    } else {
      await this.host.ensureParentFolders(vaultPath);
      await this.host.app.vault.create(vaultPath, content);
    }
  }

  private async pushLocalSource(source: string, explicitBase?: string | null): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode !== "two-way") return;
    const baseSource = explicitBase !== undefined ? explicitBase : cfg.lastBaseSource;
    if (baseSource !== null && normalizeLineEndings(source) === normalizeLineEndings(baseSource)) {
      return;
    }

    const opId = `${this.clientId}-${Date.now()}-${++this.opSeq}`;
    const frame = JSON.stringify({
      type: "sync",
      opId,
      source,
      baseSource,
    });

    if (this.ws && this.ws.readyState === WebSocket.OPEN && frame.length <= WS_MAX_EDIT_CHARS) {
      try {
        this.ws.send(frame);
        return;
      } catch {
        // Fall through to HTTP /api/me/sync
      }
    }

    await this.pushLocalSourceHttp(source, baseSource, opId);
  }

  private async pushLocalSourceHttp(
    source: string,
    baseSource: string | null,
    opId = `${this.clientId}-${Date.now()}-${++this.opSeq}`,
  ): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode !== "two-way") return;

    this.setStatus("syncing", null);
    try {
      const doPost = (token: string) =>
        fetch(`${normalizeRemoteOrigin(cfg.origin)}/api/me/sync`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            opId,
            source,
            baseSource,
            clientId: this.clientId,
          }),
        });

      let res = await doPost(cfg.accessToken);
      if (res.status === 401 && (await this.tryRefreshToken())) {
        res = await doPost(this.host.getRemoteSyncConfig().accessToken);
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        rev?: number;
        snapshot?: ServerSnapshot;
        error?: string;
      };
      if (data.ok && typeof data.snapshot?.leafSource === "string") {
        await this.enqueueReconcile(
          data.snapshot.leafSource,
          data.rev ?? data.snapshot.rev ?? 0,
          true,
        );
        this.setStatus(this.ws && this.ws.readyState === WebSocket.OPEN ? "live" : "live", null);
      } else {
        const msg = data.error || `Push failed (HTTP ${res.status}).`;
        this.setStatus("error", msg);
        new Notice(`Interleaf sync: ${msg}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach sync server.";
      this.setStatus("error", msg);
    }
  }
}
