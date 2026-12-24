/**
 * First-party route.bible account + live personal `.leaf` Durable Object sync client.
 *
 * Authenticates via OAuth 2.1 + PKCE (S256) against `account.route.bible` (or the
 * current origin on localhost) and opens a Hibernatable WebSocket directly to the
 * user's personal `UserLeafDO` (`/api/me/ws`), sharing the exact same SQLite Durable
 * Object and `.leaf` file with `route.bible`, `/schedule`, `/vault`, and `/account`.
 */

import type { CompactDiffSummary } from "./diff";

export type AccountSyncStatus = "disconnected" | "connecting" | "connected" | "reconnecting";

export interface AccountGrant {
  readonly origin: string;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number | null;
  readonly userId: string;
  readonly userName: string;
  readonly scopes: readonly string[];
}

export interface AccountLeafStats {
  readonly marks: number;
  readonly notes: number;
  readonly xrefs: number;
  readonly reads: number;
}

export interface ColdBackupStatus {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly owner: string | null;
  readonly repo: string | null;
  readonly branch: string;
  readonly path: string;
  readonly login: string | null;
  readonly dirty: boolean;
  readonly lastBackedUpAt: number | null;
  readonly lastCommitSha: string | null;
  readonly nextBackupAt: number | null;
  readonly lastError: string | null;
}

export interface LiveShareRecord {
  readonly id: string;
  readonly token: string;
  readonly title: string;
  readonly scopeKind: "full" | "chapter" | "book" | "query";
  readonly scopeRef: string;
  readonly createdAt: number;
}

export interface EmailIngestEventRecord {
  readonly at: number;
  readonly status: "ingested" | "duplicate" | "skipped" | "unsupported" | "rate_limited" | "error";
  readonly subject: string;
  readonly added: number;
  readonly detail: string | null;
}

export interface EmailIngestState {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly address: string | null;
  readonly recent: readonly EmailIngestEventRecord[];
}

export interface SshKeyRecord {
  readonly fp: string;
  readonly label: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export interface ConnectHandoffResult {
  readonly ok: boolean;
  readonly code?: string | null;
  readonly signInUrl?: string | null;
  readonly terminalCommand?: string | null;
  readonly sshHost?: string | null;
  readonly sshCommand?: string | null;
  readonly expiresAt?: number | null;
  readonly keys?: readonly SshKeyRecord[];
  readonly error?: string;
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

export interface AccountEvent {
  readonly type: "status" | "snapshot" | "sync_update" | "error";
  readonly status?: AccountSyncStatus;
  readonly rev?: number;
  readonly source?: string;
  readonly userId?: string;
  readonly userName?: string;
  readonly self?: boolean;
  readonly stats?: AccountLeafStats;
  readonly coldBackup?: ColdBackupStatus;
  readonly error?: string;
}

interface PendingPkce {
  readonly verifier: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly origin: string;
  readonly createdAt: number;
}

const ACCOUNT_STORAGE_KEY = "interleaf.account.v1";
const ACCOUNT_ORIGIN_KEY = "interleaf.account.origin";
const PKCE_STORAGE_KEY = "interleaf.rb_oauth.pending";
const DEFAULT_ACCOUNT_ORIGIN = "https://account.route.bible";
const FIRST_PARTY_HOST_RE =
  /^(?:(?:www\.)?interleaf\.bible|(?:[a-z0-9-]+\.)?route\.bible|(?:[a-z0-9-]+-)?interleaf(?:-preview)?\.dpshade\.workers\.dev)$/i;
const OAUTH_CLIENT_ID = "interleaf";
const OAUTH_SCOPES = "read leaf:write";
/** Threshold above which edits use HTTP POST /api/me/sync instead of a single WS frame. */
const WS_MAX_EDIT_CHARS = 512_000;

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

function readConfiguredAccountOrigin(): string | null {
  const envOrigin = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_ACCOUNT_ORIGIN ?? ""
  ).trim();
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
    return envOrigin.replace(/\/+$/, "");
  }
  return null;
}

export function isRouteBibleHosted(hostname?: string): boolean {
  const configured = readConfiguredAccountOrigin();
  if (configured) {
    try {
      const h = new URL(configured).hostname.toLowerCase();
      return h === "route.bible" || h.endsWith(".route.bible");
    } catch {
      return false;
    }
  }
  const host = (hostname ?? (typeof window !== "undefined" ? window.location.hostname : "")).toLowerCase();
  if (!host) return true;
  return FIRST_PARTY_HOST_RE.test(host);
}

export function accountProviderLabel(hostname?: string): string {
  return isRouteBibleHosted(hostname) ? "route.bible" : "Interleaf";
}

export function resolveAccountOrigin(locationOverride?: { hostname: string; origin: string }): string {
  if (!locationOverride && typeof window !== "undefined") {
    try {
      const override = window.localStorage.getItem(ACCOUNT_ORIGIN_KEY)?.trim();
      if (override && /^https?:\/\//i.test(override)) return override.replace(/\/+$/, "");
    } catch {
      // Ignore restricted storage
    }
  }
  const configured = readConfiguredAccountOrigin();
  if (configured) return configured;
  const loc = locationOverride ?? (typeof window !== "undefined" ? window.location : null);
  if (!loc) return DEFAULT_ACCOUNT_ORIGIN;
  if (FIRST_PARTY_HOST_RE.test(loc.hostname.toLowerCase())) {
    return DEFAULT_ACCOUNT_ORIGIN;
  }
  return loc.origin.replace(/\/+$/, "");
}

export function loadSavedAccountGrant(): AccountGrant | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACCOUNT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountGrant>;
    if (
      typeof parsed?.origin !== "string" ||
      typeof parsed?.accessToken !== "string" ||
      typeof parsed?.userId !== "string"
    ) {
      return null;
    }
    return {
      origin: parsed.origin.replace(/\/+$/, ""),
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : null,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : null,
      userId: parsed.userId,
      userName: typeof parsed.userName === "string" && parsed.userName.trim() ? parsed.userName.trim() : "Personal",
      scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((s): s is string => typeof s === "string") : ["read", "leaf:write"],
    };
  } catch {
    return null;
  }
}

function saveAccountGrant(grant: AccountGrant | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!grant) {
      window.localStorage.removeItem(ACCOUNT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(grant));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export async function startAccountOAuthSignIn(
  originOverride?: string,
  redirectPath = "/",
): Promise<{ readonly error: string | null }> {
  if (typeof window === "undefined") return { error: "Account sign-in requires a browser." };
  const origin = (originOverride ?? resolveAccountOrigin()).replace(/\/+$/, "");
  const verifier = randomB64u(32);
  const challenge = await sha256B64u(verifier);
  const state = `rb_${randomB64u(16)}`;
  const normalizedPath = redirectPath.startsWith("/") ? redirectPath : `/${redirectPath}`;
  const redirectUri = `${window.location.origin}${normalizedPath}?rb_auth=1`;

  const pending: PendingPkce = {
    verifier,
    state,
    redirectUri,
    origin,
    createdAt: Date.now(),
  };
  try {
    window.sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    return { error: "Session storage is unavailable for OAuth PKCE sign-in." };
  }

  const authorizeUrl = new URL("/oauth/authorize", origin);
  authorizeUrl.searchParams.set("client_id", OAUTH_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", OAUTH_SCOPES);
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("state", state);

  window.location.assign(authorizeUrl.toString());
  return { error: null };
}

export async function exchangeAccountOAuthCode(
  code: string,
  state: string | null,
): Promise<{ readonly ok: boolean; readonly grant: AccountGrant | null; readonly error: string | null }> {
  if (typeof window === "undefined") {
    return { ok: false, grant: null, error: "Account sign-in requires a browser." };
  }
  let pending: PendingPkce | null = null;
  try {
    const raw = window.sessionStorage.getItem(PKCE_STORAGE_KEY);
    window.sessionStorage.removeItem(PKCE_STORAGE_KEY);
    if (raw) pending = JSON.parse(raw) as PendingPkce;
  } catch {
    pending = null;
  }
  if (!pending || !pending.verifier || !pending.redirectUri || !pending.origin) {
    return { ok: false, grant: null, error: "route.bible sign-in session expired. Try signing in again." };
  }
  if (state && pending.state !== state) {
    return { ok: false, grant: null, error: "route.bible sign-in state mismatch. Try signing in again." };
  }

  try {
    const res = await fetch(`${pending.origin}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        client_id: OAUTH_CLIENT_ID,
        code_verifier: pending.verifier,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      user?: { id?: string; name?: string };
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token || !data.user?.id) {
      return {
        ok: false,
        grant: null,
        error: data.error_description || data.error || `Sign-in failed (${res.status}).`,
      };
    }
    const grant: AccountGrant = {
      origin: pending.origin,
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
      expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
      userId: data.user.id,
      userName: data.user.name?.trim() || "Personal",
      scopes: (data.scope ?? OAUTH_SCOPES).split(/\s+/).filter(Boolean),
    };
    saveAccountGrant(grant);
    return { ok: true, grant, error: null };
  } catch (err) {
    return {
      ok: false,
      grant: null,
      error: err instanceof Error ? err.message : "Could not reach route.bible account server.",
    };
  }
}

export async function redeemConnectHandoff(
  code: string,
  originOverride?: string,
): Promise<{ readonly ok: boolean; readonly grant: AccountGrant | null; readonly error: string | null }> {
  if (typeof window === "undefined") {
    return { ok: false, grant: null, error: "Sign-in requires a browser." };
  }
  const cleanCode = code.trim();
  if (!cleanCode) {
    return { ok: false, grant: null, error: "Missing sign-in handoff code." };
  }
  const origin = (originOverride ?? resolveAccountOrigin()).replace(/\/+$/, "");
  try {
    const res = await fetch(`${origin}/auth/handoff/redeem`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ code: cleanCode }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      user?: { id?: string; name?: string };
      error?: string;
    };
    if (!res.ok || !data.access_token || !data.user?.id) {
      return {
        ok: false,
        grant: null,
        error: data.error || `Sign-in link failed (${res.status}).`,
      };
    }
    const grant: AccountGrant = {
      origin,
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
      expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
      userId: data.user.id,
      userName: data.user.name?.trim() || "Personal",
      scopes: (data.scope ?? OAUTH_SCOPES).split(/\s+/).filter(Boolean),
    };
    saveAccountGrant(grant);
    return { ok: true, grant, error: null };
  } catch (err) {
    return {
      ok: false,
      grant: null,
      error: err instanceof Error ? err.message : "Could not reach account server.",
    };
  }
}

async function refreshAccountGrant(grant: AccountGrant): Promise<AccountGrant | null> {
  if (!grant.refreshToken) return null;
  try {
    const res = await fetch(`${grant.origin}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: grant.refreshToken,
        client_id: OAUTH_CLIENT_ID,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      user?: { id?: string; name?: string };
    };
    if (!data.access_token) return null;
    const next: AccountGrant = {
      origin: grant.origin,
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : grant.refreshToken,
      expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : grant.expiresAt,
      userId: data.user?.id || grant.userId,
      userName: data.user?.name?.trim() || grant.userName,
      scopes: data.scope ? data.scope.split(/\s+/).filter(Boolean) : grant.scopes,
    };
    saveAccountGrant(next);
    return next;
  } catch {
    return null;
  }
}

export function buildAccountLeafUrl(grant: AccountGrant): string {
  return `${grant.origin}/api/me/leaf?canonical=1`;
}

function toWsUrl(origin: string, clientId: string): string {
  const u = new URL("/api/me/ws", origin);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.searchParams.set("clientId", clientId);
  return u.toString();
}

interface ServerSnapshot {
  readonly rev?: number;
  readonly leafSource?: string;
  readonly library?: { readonly id?: string; readonly name?: string };
  readonly highlights?: readonly unknown[];
  readonly blocks?: readonly unknown[];
  readonly xrefs?: readonly unknown[];
  readonly reads?: readonly unknown[];
  readonly stats?: Partial<AccountLeafStats>;
  readonly coldBackup?: ColdBackupStatus;
}

function extractStats(snap: ServerSnapshot | undefined): AccountLeafStats | undefined {
  if (!snap) return undefined;
  if (snap.stats) {
    return {
      marks: Number(snap.stats.marks ?? 0),
      notes: Number(snap.stats.notes ?? 0),
      xrefs: Number(snap.stats.xrefs ?? 0),
      reads: Number(snap.stats.reads ?? 0),
    };
  }
  return {
    marks: Array.isArray(snap.highlights) ? snap.highlights.length : 0,
    notes: Array.isArray(snap.blocks) ? snap.blocks.length : 0,
    xrefs: Array.isArray(snap.xrefs) ? snap.xrefs.length : 0,
    reads: Array.isArray(snap.reads) ? snap.reads.length : 0,
  };
}

const EDIT_COALESCE_MS = 350;
const IN_FLIGHT_STALE_MS = 5_000;

class LiveAccountClient {
  private ws: WebSocket | null = null;
  private grant: AccountGrant | null = null;
  private clientId = `il-${Math.random().toString(36).slice(2, 10)}`;
  private baseSource: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1000;
  private opSeq = 0;
  private refreshing = false;
  private listeners = new Set<(ev: AccountEvent) => void>();
  private pendingEdit: { source: string; forceUnion: boolean } | null = null;
  private editTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightOpId: string | null = null;
  private inFlightSince = 0;
  private lastSendAt = 0;
  private lifecycleBound = false;
  private syncStatus: AccountSyncStatus = "disconnected";

  private readonly onPageHide = (): void => {
    this.flushPendingEdit(true);
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      this.flushPendingEdit(true);
    }
  };

  private bindLifecycleFlush(): void {
    if (this.lifecycleBound || typeof window === "undefined") return;
    window.addEventListener("pagehide", this.onPageHide);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.lifecycleBound = true;
  }

  private unbindLifecycleFlush(): void {
    if (!this.lifecycleBound || typeof window === "undefined") return;
    window.removeEventListener("pagehide", this.onPageHide);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.lifecycleBound = false;
  }

  private hasActiveInFlight(): boolean {
    if (this.inFlightOpId === null) return false;
    if (Date.now() - this.inFlightSince >= IN_FLIGHT_STALE_MS) {
      this.inFlightOpId = null;
      this.inFlightSince = 0;
      return false;
    }
    return true;
  }

  private clearInFlight(opId?: string): void {
    if (opId && this.inFlightOpId && this.inFlightOpId !== opId) return;
    this.inFlightOpId = null;
    this.inFlightSince = 0;
    if (this.pendingEdit && this.editTimer === null) {
      this.flushPendingEdit(false);
    }
  }

  public subscribe(fn: (ev: AccountEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(ev: AccountEvent): void {
    if (ev.type === "status" && ev.status) {
      this.syncStatus = ev.status;
    }
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        // Isolate subscriber errors
      }
    }
    if (typeof document !== "undefined" && typeof CustomEvent !== "undefined") {
      try {
        document.dispatchEvent(new CustomEvent("interleaf:account", { detail: ev }));
      } catch {
        // Ignore restricted event environments
      }
    }
  }

  public getGrant(): AccountGrant | null {
    return this.grant;
  }

  public getClientId(): string {
    return this.clientId;
  }

  public getBaseSource(): string | null {
    return this.baseSource;
  }

  public connect(grant: AccountGrant, initialBaseSource: string | null = null): void {
    if (
      this.grant &&
      this.grant.userId === grant.userId &&
      this.grant.accessToken === grant.accessToken &&
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.disconnect(false);
    this.grant = grant;
    this.baseSource = initialBaseSource;
    this.backoffMs = 1000;
    this.bindLifecycleFlush();
    this.openSocket();
    void this.refreshAccountIdentity(grant);
  }

  private currentUserName(fallback: string): string {
    return this.grant?.userName || fallback;
  }

  private async refreshAccountIdentity(active: AccountGrant): Promise<void> {
    if (typeof fetch === "undefined") return;
    try {
      const res = await fetch(`${active.origin}/auth/me?profile=1`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as {
        user?: { id?: string; name?: string | null };
      } | null;
      const nextName = typeof data?.user?.name === "string" ? data.user.name.trim() : "";
      if (!nextName || !this.grant || this.grant.userId !== active.userId) return;
      if (this.grant.userName === nextName) return;
      const updated: AccountGrant = { ...this.grant, userName: nextName };
      this.grant = updated;
      saveAccountGrant(updated);
      this.emit({
        type: "status",
        status: this.syncStatus === "disconnected" ? "connecting" : this.syncStatus,
        userId: updated.userId,
        userName: updated.userName,
      });
    } catch {
      // Non-fatal: keep cached account name
    }
  }

  private openSocket(): void {
    const active = this.grant;
    if (!active || typeof WebSocket === "undefined") return;
    const url = toWsUrl(active.origin, this.clientId);
    this.emit({ type: "status", status: "connecting", userId: active.userId, userName: active.userName });

    const ws = new WebSocket(url, ["interleaf-v1", `token.${active.accessToken}`]);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.backoffMs = 1000;
      this.emit({
        type: "status",
        status: "connected",
        userId: active.userId,
        userName: this.currentUserName(active.userName),
      });
      this.clearInFlight();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          opId?: string;
          rev?: number;
          originClientId?: string | null;
          snapshot?: ServerSnapshot;
          error?: string;
        };
        const userName = this.currentUserName(active.userName);
        if (msg.type === "snapshot" && typeof msg.snapshot?.leafSource === "string") {
          this.baseSource = msg.snapshot.leafSource;
          this.emit({
            type: "snapshot",
            rev: msg.rev ?? msg.snapshot.rev ?? 0,
            source: msg.snapshot.leafSource,
            userId: msg.snapshot.library?.id || active.userId,
            userName,
            stats: extractStats(msg.snapshot),
            coldBackup: msg.snapshot.coldBackup,
          });
        } else if (msg.type === "sync_update" && typeof msg.snapshot?.leafSource === "string") {
          this.baseSource = msg.snapshot.leafSource;
          const self = Boolean(msg.originClientId && msg.originClientId === this.clientId);
          this.emit({
            type: "sync_update",
            rev: msg.rev ?? msg.snapshot.rev ?? 0,
            source: msg.snapshot.leafSource,
            userId: msg.snapshot.library?.id || active.userId,
            userName,
            self,
            stats: extractStats(msg.snapshot),
            coldBackup: msg.snapshot.coldBackup,
          });
          if (self) this.clearInFlight(msg.opId);
        } else if (msg.type === "ack" && typeof msg.snapshot?.leafSource === "string") {
          this.baseSource = msg.snapshot.leafSource;
          this.emit({
            type: "sync_update",
            rev: msg.rev ?? msg.snapshot.rev ?? 0,
            source: msg.snapshot.leafSource,
            userId: msg.snapshot.library?.id || active.userId,
            userName,
            self: true,
            stats: extractStats(msg.snapshot),
            coldBackup: msg.snapshot.coldBackup,
          });
          this.clearInFlight(msg.opId);
        } else if (msg.type === "poke") {
          this.clearInFlight(msg.opId);
          void this.fetchSnapshot();
        } else if (msg.type === "error") {
          this.clearInFlight(msg.opId);
          this.emit({
            type: "error",
            error: msg.error || "route.bible account sync error.",
          });
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearInFlight();
      if (!this.grant || this.grant.userId !== active.userId) return;

      if (ev.code === 4001) {
        void this.tryRefreshOrDisconnect(active);
        return;
      }

      this.emit({
        type: "status",
        status: "reconnecting",
        userId: active.userId,
        userName: this.currentUserName(active.userName),
      });
      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 2, 15_000);
      this.reconnectTimer = setTimeout(() => {
        if (this.grant && this.grant.userId === active.userId) this.openSocket();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles reconnect / refresh cleanly
    };
  }

  private async tryRefreshOrDisconnect(expired: AccountGrant): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const refreshed = await refreshAccountGrant(expired);
      if (refreshed && this.grant?.userId === expired.userId) {
        this.grant = refreshed;
        this.backoffMs = 1000;
        this.openSocket();
        return;
      }
      saveAccountGrant(null);
      this.disconnect(true);
      this.emit({ type: "error", error: "route.bible session expired. Sign in again to resume live sync." });
    } finally {
      this.refreshing = false;
    }
  }

  public async fetchSnapshot(): Promise<void> {
    const active = this.grant;
    if (!active) return;
    try {
      const res = await fetch(`${active.origin}/api/me/snapshot`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      if (res.status === 401) {
        await this.tryRefreshOrDisconnect(active);
        return;
      }
      if (!res.ok) return;
      const snap = (await res.json().catch(() => null)) as ServerSnapshot | null;
      if (snap && typeof snap.leafSource === "string") {
        this.baseSource = snap.leafSource;
        this.emit({
          type: "sync_update",
          rev: snap.rev ?? 0,
          source: snap.leafSource,
          userId: snap.library?.id || active.userId,
          userName: this.currentUserName(active.userName),
          self: false,
          stats: extractStats(snap),
          coldBackup: snap.coldBackup,
        });
      }
    } catch {
      // Keep current local state; reconnect will retry
    }
  }

  public sendEdit(source: string, opts: { forceUnion?: boolean } = {}): void {
    const active = this.grant;
    if (!active) return;
    const forceUnion = Boolean(opts.forceUnion);
    if (forceUnion) {
      if (this.editTimer !== null) {
        clearTimeout(this.editTimer);
        this.editTimer = null;
      }
      this.pendingEdit = null;
      this.dispatchEdit(source, true, false);
      return;
    }

    const inFlight = this.hasActiveInFlight();
    if (
      !inFlight &&
      this.pendingEdit === null &&
      this.baseSource !== null &&
      source.replace(/\r\n/g, "\n").trim() === this.baseSource.replace(/\r\n/g, "\n").trim()
    ) {
      return;
    }

    const now = Date.now();
    // Leading-edge immediate send for discrete actions (single note, highlight, xref);
    // rapid typing bursts (Script/Raw EditorInput) and overlapping in-flight syncs coalesce cleanly.
    if (!inFlight && this.editTimer === null && now - this.lastSendAt >= EDIT_COALESCE_MS) {
      this.dispatchEdit(source, false, false);
      return;
    }

    this.pendingEdit = {
      source,
      forceUnion: Boolean(this.pendingEdit?.forceUnion),
    };
    if (this.editTimer !== null) {
      clearTimeout(this.editTimer);
    }
    this.editTimer = setTimeout(() => {
      this.editTimer = null;
      this.flushPendingEdit(false);
    }, EDIT_COALESCE_MS);
  }

  public flushPendingEdit(forceImmediate = false): void {
    if (!this.grant || !this.pendingEdit) return;
    if (!forceImmediate && this.hasActiveInFlight()) {
      if (this.editTimer === null) {
        this.editTimer = setTimeout(() => {
          this.editTimer = null;
          this.flushPendingEdit(false);
        }, EDIT_COALESCE_MS);
      }
      return;
    }
    if (this.editTimer !== null) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    const next = this.pendingEdit;
    this.pendingEdit = null;
    this.dispatchEdit(next.source, next.forceUnion, forceImmediate);
  }

  private dispatchEdit(source: string, forceUnion: boolean, keepalive: boolean): void {
    const active = this.grant;
    if (!active) return;
    if (
      !forceUnion &&
      this.baseSource !== null &&
      source.replace(/\r\n/g, "\n").trim() === this.baseSource.replace(/\r\n/g, "\n").trim()
    ) {
      return;
    }
    const now = Date.now();
    const opId = `${this.clientId}-${now}-${++this.opSeq}`;
    const baseSource = forceUnion ? null : this.baseSource;
    const framePayload = JSON.stringify({
      type: "sync",
      opId,
      source,
      baseSource,
    });
    this.lastSendAt = now;
    this.inFlightOpId = opId;
    this.inFlightSince = now;

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      framePayload.length <= WS_MAX_EDIT_CHARS
    ) {
      try {
        this.ws.send(framePayload);
        return;
      } catch {
        // Fall through cleanly to HTTP /api/me/sync
      }
    }

    // HTTP /api/me/sync fallback when socket is connecting/reconnecting or payload is large
    void fetch(`${active.origin}/api/me/sync`, {
      method: "POST",
      keepalive,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${active.accessToken}`,
      },
      body: JSON.stringify({
        opId,
        source,
        baseSource,
        clientId: this.clientId,
      }),
    })
      .then(async (res) => {
        if (res.status === 401) {
          await this.tryRefreshOrDisconnect(active);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          rev?: number;
          snapshot?: ServerSnapshot;
          error?: string;
        };
        if (data.ok && typeof data.snapshot?.leafSource === "string") {
          this.baseSource = data.snapshot.leafSource;
          this.emit({
            type: "sync_update",
            rev: data.rev ?? data.snapshot.rev ?? 0,
            source: data.snapshot.leafSource,
            userId: data.snapshot.library?.id || active.userId,
            userName: this.currentUserName(active.userName),
            self: !forceUnion,
            stats: extractStats(data.snapshot),
            coldBackup: data.snapshot.coldBackup,
          });
        } else if (data.error) {
          this.emit({ type: "error", error: data.error });
        } else if (!res.ok) {
          this.emit({ type: "error", error: `route.bible sync failed (${res.status}).` });
        }
      })
      .catch(() => {
        // IndexedDB holds the edit safely; reconnect will sync
      })
      .finally(() => {
        this.clearInFlight(opId);
      });
  }

  public async configureColdBackup(input: {
    owner: string;
    repo: string;
    branch: string;
    path: string;
    login: string | null;
    accessToken: string;
    refreshToken: string | null;
    expiresAt: number | null;
  }): Promise<{ ok: boolean; status?: ColdBackupStatus; source?: string; error?: string }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in with route.bible first to enable automatic GitHub backup." };
    try {
      const res = await fetch(`${active.origin}/api/me/backup/github`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: ColdBackupStatus;
        snapshot?: ServerSnapshot;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || `Could not enable GitHub backup (${res.status}).` };
      }
      if (typeof data.snapshot?.leafSource === "string") {
        this.emit({
          type: "sync_update",
          rev: data.snapshot.rev ?? 0,
          source: data.snapshot.leafSource,
          userId: data.snapshot.library?.id || active.userId,
          userName: this.currentUserName(active.userName),
          self: true,
          stats: extractStats(data.snapshot),
          coldBackup: data.snapshot.coldBackup ?? data.status,
        });
      }
      return {
        ok: true,
        status: data.snapshot?.coldBackup ?? data.status,
        source: data.snapshot?.leafSource,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error enabling GitHub backup.",
      };
    }
  }

  public async fetchColdBackupHistory(
    limit = 25,
  ): Promise<{ ok: boolean; commits: readonly ColdBackupCommit[]; error?: string }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, commits: [], error: "Not signed in to route.bible." };
    try {
      const res = await fetch(`${active.origin}/api/me/backup/github/history?limit=${encodeURIComponent(String(limit))}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        commits?: ColdBackupCommit[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        return {
          ok: false,
          commits: [],
          error: data.error || `Could not load backup history (${res.status}).`,
        };
      }
      return { ok: true, commits: Array.isArray(data.commits) ? data.commits : [] };
    } catch (err) {
      return {
        ok: false,
        commits: [],
        error: err instanceof Error ? err.message : "Network error loading backup history.",
      };
    }
  }

  public async fetchColdBackupCommitDiff(
    sha: string,
    parentSha: string | null,
  ): Promise<{ ok: boolean; sha: string; diff?: CompactDiffSummary; error?: string }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, sha, error: "Not signed in to route.bible." };
    try {
      const qs = new URLSearchParams({ sha });
      if (parentSha) qs.set("parent", parentSha);
      const res = await fetch(`${active.origin}/api/me/backup/github/diff?${qs.toString()}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sha?: string;
        diff?: CompactDiffSummary;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.diff) {
        return {
          ok: false,
          sha,
          error: data.error || `Could not load commit diff (${res.status}).`,
        };
      }
      return {
        ok: true,
        sha: data.sha ?? sha,
        diff: data.diff,
      };
    } catch (err) {
      return {
        ok: false,
        sha,
        error: err instanceof Error ? err.message : "Network error loading commit diff.",
      };
    }
  }

  public async listLiveShares(): Promise<{
    readonly ok: boolean;
    readonly shares: readonly LiveShareRecord[];
    readonly error?: string;
  }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, shares: [], error: "Sign in to manage Live links." };
    try {
      const res = await fetch(`${active.origin}/api/me/live-shares`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        shares?: LiveShareRecord[];
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, shares: [], error: data.error || `Could not load Live links (${res.status}).` };
      }
      return { ok: true, shares: Array.isArray(data.shares) ? data.shares : [] };
    } catch (err) {
      return {
        ok: false,
        shares: [],
        error: err instanceof Error ? err.message : "Network error loading Live links.",
      };
    }
  }

  public async createLiveShare(input: {
    readonly scopeKind: "full" | "chapter" | "book" | "query";
    readonly scopeRef: string;
    readonly title: string;
  }): Promise<{
    readonly ok: boolean;
    readonly share?: LiveShareRecord;
    readonly error?: string;
  }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to create a Live link." };
    try {
      const res = await fetch(`${active.origin}/api/me/live-shares`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as {
        share?: LiveShareRecord;
        error?: string;
      };
      if (!res.ok || !data.share) {
        return { ok: false, error: data.error || `Could not create Live link (${res.status}).` };
      }
      return { ok: true, share: data.share };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error creating Live link.",
      };
    }
  }

  public async revokeLiveShare(id: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to revoke Live links." };
    try {
      const res = await fetch(`${active.origin}/api/me/live-shares/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as { revoked?: boolean; error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `Could not revoke Live link (${res.status}).` };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error revoking Live link.",
      };
    }
  }

  private async requestEmailIngest(method: "GET" | "POST" | "DELETE"): Promise<{
    readonly ok: boolean;
    readonly state?: EmailIngestState;
    readonly error?: string;
  }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to manage Email-to-.leaf." };
    try {
      const res = await fetch(`${active.origin}/api/me/email-ingest`, {
        method,
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        enabled?: boolean;
        emailRoutingConfigured?: boolean;
        address?: string | null;
        recent?: EmailIngestEventRecord[];
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || `Email-to-.leaf request failed (${res.status}).` };
      }
      return {
        ok: true,
        state: {
          enabled: Boolean(data.enabled),
          configured: Boolean(data.emailRoutingConfigured),
          address: typeof data.address === "string" && data.address ? data.address : null,
          recent: Array.isArray(data.recent) ? data.recent : [],
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error contacting Email-to-.leaf.",
      };
    }
  }

  public getEmailIngest(): Promise<{
    readonly ok: boolean;
    readonly state?: EmailIngestState;
    readonly error?: string;
  }> {
    return this.requestEmailIngest("GET");
  }

  public enableOrRotateEmailIngest(): Promise<{
    readonly ok: boolean;
    readonly state?: EmailIngestState;
    readonly error?: string;
  }> {
    return this.requestEmailIngest("POST");
  }

  public disableEmailIngest(): Promise<{
    readonly ok: boolean;
    readonly state?: EmailIngestState;
    readonly error?: string;
  }> {
    return this.requestEmailIngest("DELETE");
  }

  public async createConnectHandoff(): Promise<ConnectHandoffResult> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to generate a Quick Connect link." };
    try {
      const res = await fetch(`${active.origin}/auth/handoff`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        signInUrl?: string;
        terminalCommand?: string;
        sshHost?: string | null;
        sshCommand?: string | null;
        expiresAt?: number;
        error?: string;
      };
      if (!res.ok || !data.code) {
        return { ok: false, error: data.error || `Could not create connect link (${res.status}).` };
      }
      const webOrigin =
        typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : active.origin;
      const signInUrl = `${webOrigin}/auth/handoff#${data.code}`;
      const terminalCommand =
        typeof data.terminalCommand === "string" && data.terminalCommand
          ? data.terminalCommand
          : `sh -c "$(curl -fsSL ${webOrigin}/sh)" -- ${data.code}`;
      const sshHost = typeof data.sshHost === "string" && data.sshHost ? data.sshHost : null;
      return {
        ok: true,
        code: data.code,
        signInUrl,
        terminalCommand,
        sshHost,
        sshCommand: typeof data.sshCommand === "string" && data.sshCommand ? data.sshCommand : sshHost ? `ssh ${data.code}@${sshHost}` : null,
        expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : null,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error creating connect link.",
      };
    }
  }

  public async listSshKeys(): Promise<ConnectHandoffResult> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to view linked SSH keys." };
    try {
      const res = await fetch(`${active.origin}/auth/ssh/keys`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        sshHost?: string | null;
        keys?: SshKeyRecord[];
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || `Could not load SSH keys (${res.status}).` };
      }
      return {
        ok: true,
        sshHost: typeof data.sshHost === "string" && data.sshHost ? data.sshHost : null,
        keys: Array.isArray(data.keys) ? data.keys : [],
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error loading SSH keys.",
      };
    }
  }

  public async revokeSshKey(fp: string): Promise<ConnectHandoffResult> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Sign in to revoke SSH keys." };
    try {
      const res = await fetch(`${active.origin}/auth/ssh/keys/${encodeURIComponent(fp)}`, {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, error: data.error || `Could not revoke SSH key (${res.status}).` };
      }
      return this.listSshKeys();
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error revoking SSH key.",
      };
    }
  }

  public async disconnectColdBackup(): Promise<{ ok: boolean; status?: ColdBackupStatus; error?: string }> {
    const active = this.grant ?? loadSavedAccountGrant();
    if (!active) return { ok: false, error: "Not signed in to route.bible." };
    try {
      const res = await fetch(`${active.origin}/api/me/backup/github`, {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${active.accessToken}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: ColdBackupStatus;
        snapshot?: ServerSnapshot;
        error?: string;
      };
      if (typeof data.snapshot?.leafSource === "string") {
        this.emit({
          type: "sync_update",
          rev: data.snapshot.rev ?? 0,
          source: data.snapshot.leafSource,
          userId: data.snapshot.library?.id || active.userId,
          userName: this.currentUserName(active.userName),
          self: true,
          stats: extractStats(data.snapshot),
          coldBackup: data.snapshot.coldBackup ?? data.status,
        });
      }
      return { ok: res.ok && Boolean(data.ok), status: data.snapshot?.coldBackup ?? data.status, error: data.error };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Failed to disconnect cold backup." };
    }
  }

  public async signOut(): Promise<void> {
    const active = this.grant;
    this.disconnect(true);
    saveAccountGrant(null);
    if (active) {
      try {
        await fetch(`${active.origin}/api/me/grants/self`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${active.accessToken}` },
        });
      } catch {
        // Best-effort server revoke
      }
    }
  }

  public disconnect(emitEvent = true): void {
    const prev = this.grant;
    this.grant = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.editTimer !== null) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    this.pendingEdit = null;
    this.inFlightOpId = null;
    this.inFlightSince = 0;
    this.lastSendAt = 0;
    this.unbindLifecycleFlush();
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, "signout");
      } catch {
        // Ignore close errors
      }
    }
    if (emitEvent && prev) {
      this.emit({ type: "status", status: "disconnected" });
    }
  }
}

export const liveAccountClient = new LiveAccountClient();
