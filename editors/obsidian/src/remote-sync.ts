import {
  Notice,
  TFile,
  normalizePath,
  requestUrl,
  type App,
  type RequestUrlResponse,
} from "obsidian";
import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import {
  OBSIDIAN_OAUTH_CLIENT_ID,
  OBSIDIAN_OAUTH_REDIRECT_URI,
  buildObsidianAuthorizeUrl,
  normalizeLineEndings,
  normalizeRemoteOrigin,
  normalizeSyncedVaultPath,
  parseEtagRev,
  reconcileRemoteLeafText,
  type ReconcileLeafDecision,
  type RemoteSyncConfig,
  type RemoteSyncMode,
  type RemoteSyncStateSnapshot,
  type SyncPhase,
} from "./remote-sync-core.js";

const PKCE_STORAGE_KEY = "interleaf.obsidian.pkce.v1";
const PKCE_TTL_MS = 15 * 60_000;
const EDIT_DEBOUNCE_MS = 650;

interface PendingPkce {
  readonly verifier: string;
  readonly state: string;
  readonly origin: string;
  readonly createdAt: number;
}

export interface RemoteSyncHost {
  readonly app: App;
  getPluginDir(): string;
  getRemoteSyncConfig(): RemoteSyncConfig;
  updateRemoteSyncConfig(patch: Partial<RemoteSyncConfig>): Promise<void>;
  ensureEngine(): Promise<InterleafEngine>;
  ensureParentFolders(filePath: string): Promise<void>;
}

interface SyncRuntime {
  phase: SyncPhase;
  lastError: string | null;
  lastSyncedAt: number | null;
  ws: WebSocket | null;
  backoffMs: number;
  reconnectTimer: number | null;
  pushTimer: number | null;
  pendingPush: string | null;
  pendingPokeRev: number;
  lastWrittenNorm: string | null;
  baseCache: string | null | undefined;
  pendingPkce: PendingPkce | null;
  refreshing: boolean;
  destroyed: boolean;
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

function toPokeWsUrl(origin: string, clientId: string): string {
  const u = new URL("/v1/leaf", normalizeRemoteOrigin(origin));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.searchParams.set("clientId", clientId);
  return u.toString();
}

function getHeader(headers: Record<string, string>, name: string): string | null {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

function parseJsonBody<T>(res: RequestUrlResponse): T {
  try {
    return (res.text ? JSON.parse(res.text) : {}) as T;
  } catch {
    return {} as T;
  }
}

function isOkStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

/**
 * Explicit phase-driven client for Interleaf `UserLeafDO`:
 * - Pull: `GET /v1/leaf` (`Accept: text/plain`, `If-None-Match` → `304`)
 * - Live wakeups: `wss://<origin>/v1/leaf` (`interleaf-poke-v1`, 11-byte `{"rev": N}` pokes)
 * - Push: `PUT /v1/leaf` (`If-Match` + `Idempotency-Key`, fast-forward never calls `vault.modify`)
 */
export class RemoteSyncManager {
  private readonly host: RemoteSyncHost;
  private readonly clientId = `il-obs-${Math.random().toString(36).slice(2, 10)}`;
  private readonly listeners = new Set<(snap: RemoteSyncStateSnapshot) => void>();
  private opSeq = 0;
  private queue: Promise<void> = Promise.resolve();

  private readonly rt: SyncRuntime = {
    phase: "disconnected",
    lastError: null,
    lastSyncedAt: null,
    ws: null,
    backoffMs: 1000,
    reconnectTimer: null,
    pushTimer: null,
    pendingPush: null,
    pendingPokeRev: 0,
    lastWrittenNorm: null,
    baseCache: undefined,
    pendingPkce: null,
    refreshing: false,
    destroyed: false,
  };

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
      phase: this.rt.phase,
      connected: Boolean(cfg.accessToken),
      mode: cfg.mode,
      userName: cfg.userName || (cfg.userId ? "Personal" : ""),
      rev: cfg.lastRev,
      vaultPath: cfg.vaultPath,
      origin: cfg.origin,
      lastError: this.rt.lastError,
      lastSyncedAt: this.rt.lastSyncedAt,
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

  private transition(phase: SyncPhase, error: string | null = null): void {
    if (this.rt.phase === phase && this.rt.lastError === error) return;
    this.rt.phase = phase;
    this.rt.lastError = error;
    this.emit();
  }

  private restoreIdlePhase(): void {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode === "off") this.transition("disconnected");
    else this.transition("live");
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private baseCachePath(): string {
    return normalizePath(`${this.host.getPluginDir()}/sync-base.leaf`);
  }

  private async readBase(): Promise<string | null> {
    if (this.rt.baseCache !== undefined) return this.rt.baseCache;
    try {
      const p = this.baseCachePath();
      if (await this.host.app.vault.adapter.exists(p)) {
        const txt = await this.host.app.vault.adapter.read(p);
        this.rt.baseCache = txt;
        return txt;
      }
    } catch {
      // Ignore missing cache
    }
    this.rt.baseCache = null;
    return null;
  }

  private async writeBase(source: string | null): Promise<void> {
    this.rt.baseCache = source;
    try {
      await this.host.app.vault.adapter.write(this.baseCachePath(), source ?? "");
    } catch {
      // Non-fatal: in-memory cache still tracks this session
    }
  }

  async clearBaseSource(): Promise<void> {
    await this.writeBase(null);
  }

  start(): void {
    if (this.rt.destroyed) return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode === "off") {
      this.closeSocket(true);
      return;
    }
    this.openPokeSocket();
  }

  restart(): void {
    this.closeSocket(false);
    this.start();
  }

  destroy(): void {
    this.rt.destroyed = true;
    this.closeSocket(false);
    this.listeners.clear();
  }

  private closeSocket(resetPhase: boolean): void {
    if (this.rt.reconnectTimer !== null) {
      window.clearTimeout(this.rt.reconnectTimer);
      this.rt.reconnectTimer = null;
    }
    if (this.rt.pushTimer !== null) {
      window.clearTimeout(this.rt.pushTimer);
      this.rt.pushTimer = null;
    }
    this.rt.pendingPush = null;
    if (this.rt.ws) {
      const sock = this.rt.ws;
      this.rt.ws = null;
      try {
        sock.close(1000, "disconnect");
      } catch {
        // Ignore close errors
      }
    }
    if (resetPhase) this.transition("disconnected");
  }

  private savePkce(pkce: PendingPkce | null): void {
    this.rt.pendingPkce = pkce;
    try {
      this.host.app.saveLocalStorage?.(PKCE_STORAGE_KEY, pkce);
    } catch {
      // Ignore restricted storage
    }
  }

  private loadPkce(): PendingPkce | null {
    if (this.rt.pendingPkce) return this.rt.pendingPkce;
    try {
      const raw = this.host.app.loadLocalStorage?.(PKCE_STORAGE_KEY);
      const p = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<PendingPkce> | null;
      if (
        p &&
        typeof p.verifier === "string" &&
        typeof p.state === "string" &&
        typeof p.origin === "string" &&
        typeof p.createdAt === "number"
      ) {
        return { verifier: p.verifier, state: p.state, origin: p.origin, createdAt: p.createdAt };
      }
    } catch {
      // Ignore parse error
    }
    return null;
  }

  async startOAuthSignIn(): Promise<void> {
    const origin = normalizeRemoteOrigin(this.host.getRemoteSyncConfig().origin);
    const verifier = randomB64u(32);
    const challenge = await sha256B64u(verifier);
    const state = `obs_${randomB64u(16)}`;
    this.savePkce({ verifier, state, origin, createdAt: Date.now() });
    if (typeof window !== "undefined") {
      window.open(buildObsidianAuthorizeUrl(origin, challenge, state), "_blank", "noopener,noreferrer");
    }
    new Notice("Finish signing in with route.bible in your browser to link Obsidian.");
  }

  async handleOAuthCallback(params: Record<string, string>): Promise<void> {
    if (params.error) {
      const msg = params.error_description || params.error;
      this.transition("error", msg);
      new Notice(`route.bible sign-in failed: ${msg}`);
      return;
    }

    const code = (params.code ?? "").trim();
    const state = (params.state ?? "").trim();
    const pending = this.loadPkce();
    this.savePkce(null);
    if (!code || !pending || Date.now() - pending.createdAt > PKCE_TTL_MS || (state && pending.state !== state)) {
      const msg = "Sign-in session expired or mismatched. Try signing in again from Interleaf settings.";
      this.transition("error", msg);
      new Notice(msg);
      return;
    }

    this.transition("connecting");
    try {
      const res = await requestUrl({
        url: `${pending.origin}/oauth/token`,
        method: "POST",
        contentType: "application/json",
        headers: { Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          redirect_uri: OBSIDIAN_OAUTH_REDIRECT_URI,
          client_id: OBSIDIAN_OAUTH_CLIENT_ID,
          code_verifier: pending.verifier,
        }),
        throw: false,
      });
      const data = parseJsonBody<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { id?: string; name?: string };
        error?: string;
        error_description?: string;
      }>(res);
      if (!isOkStatus(res.status) || !data.access_token || !data.user?.id) {
        const msg = data.error_description || data.error || `Sign-in failed (${res.status}).`;
        this.transition("error", msg);
        new Notice(`route.bible sign-in failed: ${msg}`);
        return;
      }

      const prev = this.host.getRemoteSyncConfig();
      await this.host.updateRemoteSyncConfig({
        mode: prev.mode === "off" ? "two-way" : prev.mode,
        origin: pending.origin,
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
        expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
        userId: data.user.id,
        userName: data.user.name?.trim() || "Personal",
        authKind: "oauth",
        lastRev: 0,
      });
      await this.writeBase(null);

      const pulled = await this.pullNow(true);
      this.restart();
      new Notice(`Connected to route.bible as ${data.user.name?.trim() || "Personal"} → ${pulled.vaultPath}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach route.bible account server.";
      this.transition("error", msg);
      new Notice(`route.bible sign-in failed: ${msg}`);
    }
  }

  async connectWithToken(rawToken: string): Promise<{ ok: boolean; error?: string }> {
    const token = rawToken.trim();
    if (!token) return { ok: false, error: "Paste a Personal Access Token (sv2.*) first." };
    const cfg = this.host.getRemoteSyncConfig();
    const origin = normalizeRemoteOrigin(cfg.origin);
    this.transition("connecting");

    try {
      const res = await requestUrl({
        url: `${origin}/v1/leaf`,
        method: "GET",
        headers: {
          Accept: "text/plain",
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
        },
        throw: false,
      });
      if (res.status === 401 || res.status === 403) {
        const msg = "Token rejected (expired or missing read scope).";
        this.transition("error", msg);
        return { ok: false, error: msg };
      }
      if (!isOkStatus(res.status)) {
        const msg = `Could not reach sync server (HTTP ${res.status}).`;
        this.transition("error", msg);
        return { ok: false, error: msg };
      }
      const remoteSource = res.text;
      const rev = parseEtagRev(getHeader(res.headers, "etag"));
      const profile = await this.fetchProfile(origin, token);

      await this.host.updateRemoteSyncConfig({
        mode: cfg.mode === "off" ? "two-way" : cfg.mode,
        origin,
        accessToken: token,
        refreshToken: "",
        expiresAt: null,
        userId: profile?.id || "personal",
        userName: profile?.name || "Personal",
        authKind: "pat",
        lastRev: 0,
      });
      await this.writeBase(null);
      await this.enqueue(() => this.reconcileAndMaybePush(remoteSource, rev));
      this.restart();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error connecting to sync server.";
      this.transition("error", msg);
      return { ok: false, error: msg };
    }
  }

  private async fetchProfile(
    origin: string,
    token: string,
  ): Promise<{ id: string; name: string } | null> {
    try {
      const res = await requestUrl({
        url: `${origin}/auth/me?profile=1`,
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
        },
        throw: false,
      });
      if (!isOkStatus(res.status)) return null;
      const data = parseJsonBody<{ user?: { id?: string; name?: string | null } }>(res);
      const id = data?.user?.id?.trim() || "";
      const name = data?.user?.name?.trim() || "";
      return id || name ? { id: id || "personal", name: name || "Personal" } : null;
    } catch {
      return null;
    }
  }

  async signOut(): Promise<void> {
    const cfg = this.host.getRemoteSyncConfig();
    this.closeSocket(true);
    if (cfg.accessToken && cfg.authKind === "oauth") {
      try {
        await requestUrl({
          url: `${normalizeRemoteOrigin(cfg.origin)}/api/me/grants/self`,
          method: "DELETE",
          headers: { Authorization: `Bearer ${cfg.accessToken}` },
          throw: false,
        });
      } catch {
        // Best-effort revoke
      }
    }
    await this.writeBase(null);
    await this.host.updateRemoteSyncConfig({
      mode: "off",
      accessToken: "",
      refreshToken: "",
      expiresAt: null,
      userId: "",
      userName: "",
      authKind: "",
      lastRev: 0,
    });
    this.rt.lastSyncedAt = null;
    this.transition("disconnected");
  }

  private async authedRequest(
    path: string,
    opts: { method: string; headers?: Record<string, string>; contentType?: string; body?: string },
  ): Promise<RequestUrlResponse> {
    const run = (token: string) =>
      requestUrl({
        url: `${normalizeRemoteOrigin(this.host.getRemoteSyncConfig().origin)}${path}`,
        method: opts.method,
        contentType: opts.contentType,
        body: opts.body,
        headers: { ...(opts.headers ?? {}), Authorization: `Bearer ${token}` },
        throw: false,
      });
    const res = await run(this.host.getRemoteSyncConfig().accessToken);
    if (res.status === 401 && (await this.tryRefreshToken())) {
      return run(this.host.getRemoteSyncConfig().accessToken);
    }
    return res;
  }

  async pullNow(
    silent = false,
    useIfNoneMatch = false,
  ): Promise<{ ok: boolean; rev: number; vaultPath: string; error?: string }> {
    return this.enqueue(() => this.pullInternal(silent, useIfNoneMatch));
  }

  private async pullInternal(
    silent: boolean,
    useIfNoneMatch: boolean,
  ): Promise<{ ok: boolean; rev: number; vaultPath: string; error?: string }> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken) {
      const msg = "Not signed in to route.bible. Open Interleaf settings to connect.";
      if (!silent) new Notice(msg);
      return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
    }

    this.transition("pulling");
    try {
      const headers: Record<string, string> = {
        Accept: "text/plain",
        "Cache-Control": "no-cache",
      };
      if (useIfNoneMatch && cfg.lastRev > 0) headers["If-None-Match"] = `"${cfg.lastRev}"`;
      const res = await this.authedRequest("/v1/leaf", { method: "GET", headers });

      if (res.status === 304) {
        this.rt.lastSyncedAt = Date.now();
        this.restoreIdlePhase();
        return { ok: true, rev: cfg.lastRev, vaultPath: cfg.vaultPath };
      }
      if (!isOkStatus(res.status)) {
        const msg =
          res.status === 401
            ? "route.bible session expired. Sign in again from Interleaf settings."
            : `Pull failed (HTTP ${res.status}).`;
        this.transition("error", msg);
        if (!silent) new Notice(msg);
        return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
      }

      const remoteSource = res.text;
      const pushedOk = await this.reconcileAndMaybePush(
        remoteSource,
        parseEtagRev(getHeader(res.headers, "etag")),
      );
      if (!pushedOk) {
        return {
          ok: false,
          rev: this.host.getRemoteSyncConfig().lastRev,
          vaultPath: cfg.vaultPath,
          error: this.rt.lastError ?? "Push failed.",
        };
      }
      this.restoreIdlePhase();
      const next = this.host.getRemoteSyncConfig();
      if (!silent) new Notice(`Pulled rev #${next.lastRev} from route.bible → ${next.vaultPath}`);
      return { ok: true, rev: next.lastRev, vaultPath: next.vaultPath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach route.bible sync server.";
      this.transition("error", msg);
      if (!silent) new Notice(`Pull failed: ${msg}`);
      return { ok: false, rev: cfg.lastRev, vaultPath: cfg.vaultPath, error: msg };
    }
  }

  async syncNow(
    silent = false,
  ): Promise<{ ok: boolean; rev: number; vaultPath: string; error?: string }> {
    return this.enqueue(async () => {
      if (this.host.getRemoteSyncConfig().mode !== "two-way") {
        return this.pullInternal(silent, false);
      }
      const pulled = await this.pullInternal(true, false);
      if (!pulled.ok) {
        if (!silent && pulled.error) new Notice(pulled.error);
        return pulled;
      }
      const cfg = this.host.getRemoteSyncConfig();
      const file = this.host.app.vault.getAbstractFileByPath(normalizeSyncedVaultPath(cfg.vaultPath));
      if (file instanceof TFile) {
        const local = await this.host.app.vault.read(file);
        const base = await this.readBase();
        if (base === null || normalizeLineEndings(local) !== normalizeLineEndings(base)) {
          const pushed = await this.pushInternal(local, base);
          if (!pushed) {
            return {
              ok: false,
              rev: this.host.getRemoteSyncConfig().lastRev,
              vaultPath: cfg.vaultPath,
              error: this.rt.lastError ?? "Push failed.",
            };
          }
        }
      }
      this.restoreIdlePhase();
      const final = this.host.getRemoteSyncConfig();
      if (!silent) new Notice(`Synced ${final.vaultPath} with route.bible (rev #${final.lastRev})`);
      return { ok: true, rev: final.lastRev, vaultPath: final.vaultPath };
    });
  }

  handleVaultFileModified(file: TFile): void {
    if (this.rt.destroyed) return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode !== "two-way") return;
    if (normalizePath(file.path) !== normalizeSyncedVaultPath(cfg.vaultPath)) return;

    void this.host.app.vault.read(file).then(async (text) => {
      const cur = this.host.getRemoteSyncConfig();
      if (cur.mode !== "two-way" || !cur.accessToken) return;
      const norm = normalizeLineEndings(text);
      if (this.rt.lastWrittenNorm !== null && norm === this.rt.lastWrittenNorm) return;
      const base = await this.readBase();
      if (base !== null && norm === normalizeLineEndings(base)) return;
      this.rt.pendingPush = text;
      if (this.rt.pushTimer !== null) window.clearTimeout(this.rt.pushTimer);
      this.rt.pushTimer = window.setTimeout(() => {
        this.rt.pushTimer = null;
        const next = this.rt.pendingPush;
        this.rt.pendingPush = null;
        if (next !== null) {
          void this.enqueue(async () => {
            await this.pushInternal(next, await this.readBase());
          });
        }
      }, EDIT_DEBOUNCE_MS);
    });
  }

  private openPokeSocket(): void {
    if (this.rt.destroyed || typeof WebSocket === "undefined") return;
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode === "off") return;

    this.transition("connecting");
    const ws = new WebSocket(toPokeWsUrl(cfg.origin, this.clientId), [
      "interleaf-poke-v1",
      `token.${cfg.accessToken}`,
    ]);
    this.rt.ws = ws;

    ws.onopen = () => {
      if (this.rt.ws !== ws) return;
      this.rt.backoffMs = 1000;
      this.transition("live");
    };

    ws.onmessage = (event) => {
      if (this.rt.ws !== ws) return;
      try {
        const msg = JSON.parse(String(event.data)) as { type?: string; rev?: number };
        if (msg.type === "pong") return;
        const rev = typeof msg.rev === "number" ? msg.rev : 0;
        if (this.rt.phase === "pushing") {
          if (rev > this.rt.pendingPokeRev) this.rt.pendingPokeRev = rev;
          return;
        }
        if (rev === 0 || rev > this.host.getRemoteSyncConfig().lastRev) {
          void this.pullNow(true, true);
        }
      } catch {
        // Ignore malformed poke frames
      }
    };

    ws.onclose = (ev) => {
      if (this.rt.ws !== ws) return;
      this.rt.ws = null;
      const cur = this.host.getRemoteSyncConfig();
      if (this.rt.destroyed || !cur.accessToken || cur.mode === "off") return;
      if (ev.code === 4001) {
        void this.handleUnauthorized();
        return;
      }
      this.transition("reconnecting");
      const delay = this.rt.backoffMs;
      this.rt.backoffMs = Math.min(this.rt.backoffMs * 2, 15_000);
      this.rt.reconnectTimer = window.setTimeout(() => {
        this.rt.reconnectTimer = null;
        this.openPokeSocket();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles reconnect / refresh
    };
  }

  private async handleUnauthorized(): Promise<void> {
    if (await this.tryRefreshToken()) {
      this.rt.backoffMs = 1000;
      this.openPokeSocket();
      return;
    }
    this.closeSocket(false);
    const msg = "route.bible session expired. Sign in again from Interleaf settings.";
    this.transition("error", msg);
    new Notice(msg);
  }

  private async tryRefreshToken(): Promise<boolean> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.refreshToken || this.rt.refreshing) return false;
    this.rt.refreshing = true;
    try {
      const res = await requestUrl({
        url: `${normalizeRemoteOrigin(cfg.origin)}/oauth/token`,
        method: "POST",
        contentType: "application/json",
        headers: { Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          refresh_token: cfg.refreshToken,
          client_id: OBSIDIAN_OAUTH_CLIENT_ID,
        }),
        throw: false,
      });
      if (!isOkStatus(res.status)) return false;
      const data = parseJsonBody<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { id?: string; name?: string };
      }>(res);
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
      this.rt.refreshing = false;
    }
  }

  private async reconcileAndMaybePush(remoteSource: string, rev: number): Promise<boolean> {
    const cfg = this.host.getRemoteSyncConfig();
    const vaultPath = normalizeSyncedVaultPath(cfg.vaultPath);
    const existing = this.host.app.vault.getAbstractFileByPath(vaultPath);
    const localSource = existing instanceof TFile ? await this.host.app.vault.read(existing) : null;
    const baseSource = await this.readBase();

    const mode: RemoteSyncMode = cfg.mode === "off" ? "pull" : cfg.mode;
    const localNorm = localSource !== null ? normalizeLineEndings(localSource) : "";
    const remoteNorm = normalizeLineEndings(remoteSource);
    const needsMerge =
      mode === "two-way" &&
      localSource !== null &&
      localNorm.length > 0 &&
      localNorm !== remoteNorm &&
      (baseSource === null || localNorm !== normalizeLineEndings(baseSource));

    const decision: ReconcileLeafDecision = needsMerge
      ? reconcileRemoteLeafText(await this.host.ensureEngine(), {
          mode,
          localSource,
          remoteSource,
          baseSource,
        })
      : {
          nextLocal: remoteSource,
          writeLocal: localSource === null || localNorm !== remoteNorm,
          pushRemote: false,
          nextBase: remoteSource,
        };

    if (decision.writeLocal) await this.writeVaultFile(vaultPath, decision.nextLocal);
    await this.writeBase(decision.nextBase);
    await this.host.updateRemoteSyncConfig({ lastRev: Math.max(rev, 0) });
    this.rt.lastSyncedAt = Date.now();
    this.emit();

    if (decision.pushRemote && cfg.mode === "two-way") {
      return this.pushInternal(decision.nextLocal, remoteSource);
    }
    return true;
  }

  private async writeVaultFile(vaultPath: string, content: string): Promise<void> {
    this.rt.lastWrittenNorm = normalizeLineEndings(content);
    const existing = this.host.app.vault.getAbstractFileByPath(vaultPath);
    if (existing instanceof TFile) {
      await this.host.app.vault.modify(existing, content);
    } else {
      await this.host.ensureParentFolders(vaultPath);
      await this.host.app.vault.create(vaultPath, content);
    }
  }

  private async pushInternal(
    source: string,
    baseSource: string | null,
    allowRetry412 = true,
  ): Promise<boolean> {
    const cfg = this.host.getRemoteSyncConfig();
    if (!cfg.accessToken || cfg.mode !== "two-way" || !source.trim()) return true;
    if (baseSource !== null && normalizeLineEndings(source) === normalizeLineEndings(baseSource)) {
      return true;
    }
    if (cfg.lastRev <= 0) {
      const pulled = await this.pullInternal(true, false);
      if (!pulled.ok) return false;
    }

    const active = this.host.getRemoteSyncConfig();
    const opId = `${this.clientId}-${Date.now()}-${++this.opSeq}`;
    this.rt.pendingPokeRev = 0;
    this.transition("pushing");
    let pullAfter = false;
    let ok = false;

    try {
      const res = await this.authedRequest("/v1/leaf", {
        method: "PUT",
        contentType: "text/plain; charset=utf-8",
        headers: {
          Accept: "application/json",
          "If-Match": `"${Math.max(0, active.lastRev)}"`,
          "Idempotency-Key": opId,
        },
        body: source,
      });

      // Mid-typing syntax error during auto-save: stay quiet until the next valid edit.
      if (res.status === 422) {
        this.restoreIdlePhase();
        return true;
      }

      if (res.status === 412 && allowRetry412) {
        const remoteBody = res.text;
        const remoteRev = parseEtagRev(getHeader(res.headers, "etag"));
        const engine = await this.host.ensureEngine();
        const merged = engine.mergeForSync(source, remoteBody, baseSource).merged;
        await this.writeBase(remoteBody);
        await this.host.updateRemoteSyncConfig({ lastRev: Math.max(remoteRev, 0) });
        if (normalizeLineEndings(merged) !== normalizeLineEndings(source)) {
          await this.writeVaultFile(normalizeSyncedVaultPath(active.vaultPath), merged);
        }
        return this.pushInternal(merged, remoteBody, false);
      }

      const data = parseJsonBody<{
        ok?: boolean;
        rev?: number;
        merged?: boolean;
        source?: string;
        error?: string;
      }>(res);
      if (isOkStatus(res.status) && data.ok) {
        const nextRev =
          typeof data.rev === "number"
            ? data.rev
            : parseEtagRev(getHeader(res.headers, "etag")) || active.lastRev;

        if (data.merged && typeof data.source === "string") {
          const vaultPath = normalizeSyncedVaultPath(active.vaultPath);
          const existing = this.host.app.vault.getAbstractFileByPath(vaultPath);
          const curLocal = existing instanceof TFile ? await this.host.app.vault.read(existing) : null;
          if (curLocal === null || normalizeLineEndings(curLocal) !== normalizeLineEndings(data.source)) {
            await this.writeVaultFile(vaultPath, data.source);
          }
          await this.writeBase(data.source);
        } else {
          await this.writeBase(source);
        }

        await this.host.updateRemoteSyncConfig({ lastRev: Math.max(nextRev, 0) });
        this.rt.lastSyncedAt = Date.now();
        pullAfter = this.rt.pendingPokeRev > nextRev;
        this.restoreIdlePhase();
        ok = true;
      } else {
        const msg = data.error || `Push failed (HTTP ${res.status}).`;
        this.transition("error", msg);
        new Notice(`Interleaf sync: ${msg}`);
      }
    } catch (err) {
      this.transition("error", err instanceof Error ? err.message : "Could not reach sync server.");
    } finally {
      this.rt.pendingPokeRev = 0;
    }

    if (pullAfter) await this.pullInternal(true, true);
    return ok;
  }
}
