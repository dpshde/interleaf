/**
 * Per-user SQLite Durable Object (`UserLeafDO` / `UserLeafEngine`) for Interleaf + route.bible.
 *
 * Each authenticated account (`u_...`) owns one isolated SQLite Durable Object storing:
 *   1. Their canonical, human-editable `.leaf` document (`study.leaf`) — validated,
 *      formatted, queried, and 3-way merged by the exact same `interleaf_wasm.wasm` binary.
 *   2. Zero-hop hashed session & OAuth 2.1 tokens (`tokens`).
 *   3. Thin non-`.leaf` sidecar events (`sidecar_events`) strictly for Proofs FSRS memorization,
 *      Schedule custom plan definitions/preferences, custom highlight colors, and unanchored inbox notes.
 *   4. Hibernatable WebSockets pushing instant sub-100ms updates to every connected client
 *      (`route.bible` tabs, Interleaf reader, CLI, and iOS).
 */

import {
  CORS_HEADERS,
  b64uEncode,
  corsHeadersFor,
  extractTokenFromRequest,
  hasLeafWriteScope,
  hasReadScope,
  scopeAllowsKind,
  sha256Hex,
  withRequestCors,
} from "./auth/clients";
import {
  applyLeafMutations,
  createInitialUserLeaf,
  partitionLegacyV2Events,
  projectSidecarEvents,
  projectUserSnapshot,
  userActorFromName,
  type LeafMutationOp,
  type SidecarEvent,
  type UserLeafSnapshot,
} from "./user-leaf-codec";
import { BUILT_IN_SCHEDULE_PLANS } from "./auth/profiles";
import {
  canonicalizeDocumentWasm,
  evaluateQueryWasm,
  exportMarkdownWasm,
  formatDocumentWasm,
  importToLeafWasm,
  mergeLeafForSyncWasm,
  parseDocumentWasm,
  type WorkerArtifact,
  type WorkerParsedDoc,
} from "./wasm";
import {
  COLD_BACKUP_META_KEY,
  computeNextBackupTime,
  encryptBackupSecret,
  executeColdBackupSync,
  parseStoredColdBackup,
  sanitizeBranch,
  sanitizeRepoPath,
  sanitizeRepoSegment,
  toPublicColdBackupStatus,
  type ColdBackupConnectInput,
  type ColdBackupEnv,
  type ColdBackupRunResult,
  type ColdBackupStatus,
  type StoredColdBackupRecord,
} from "./cold-backup";
import { hasSemanticLeafChanges } from "./cold-backup-diff";
import type { DurableObjectStateLike, SqlStorageLike } from "./auth/types";

interface CanonicalEntryRecord {
  entryKey: string;
  kind: string;
  ref: string;
  actor: string;
  payload: string;
}

function artifactEntryKey(a: WorkerArtifact): string | null {
  if (a.kind === "xref" && a.id.startsWith("chain:")) return null;
  if (a.kind === "mark") {
    return `mark|${a.ref}|${a.style}|${a.quote ?? ""}|${a.tr ?? ""}|${a.blame.by}`;
  }
  if (a.kind === "xref") {
    return `xref|${a.from}|${a.bidirectional ? "<->" : "->"}|${a.to}|${a.rel}|${a.blame.by}`;
  }
  if (a.kind === "note") {
    return `note|${a.ref}|${a.text.trim()}|${a.blame.by}`;
  }
  return `read|${a.ref}|${a.date}|${a.plan ?? ""}|${a.tr ?? ""}|${a.blame.by}`;
}

export function extractCanonicalEntries(doc: WorkerParsedDoc): CanonicalEntryRecord[] {
  const map = new Map<string, CanonicalEntryRecord>();
  for (const a of doc.artifacts) {
    const key = artifactEntryKey(a);
    if (!key) continue;
    const ref = a.kind === "xref" ? a.from : a.ref;
    map.set(key, {
      entryKey: key,
      kind: a.kind,
      ref,
      actor: a.blame.by,
      payload: JSON.stringify(a),
    });
  }
  for (const c of doc.chains) {
    const key = `chain|${c.name}|${c.rel}|${c.refs.join("->")}|${c.blame.by}`;
    map.set(key, {
      entryKey: key,
      kind: "chain",
      ref: c.refs[0] ?? "",
      actor: c.blame.by,
      payload: JSON.stringify(c),
    });
  }
  for (const r of doc.rules) {
    const key = `rule|${r.name}|${r.whereExpr}|${r.style ?? ""}|${r.applyTags.join(",")}|${r.blame.by}`;
    map.set(key, {
      entryKey: key,
      kind: "rule",
      ref: "",
      actor: r.blame.by,
      payload: JSON.stringify(r),
    });
  }
  return [...map.values()];
}

export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_COMPAT_EVENTS = 5_000;
/** Safe outbound WebSocket frame ceiling; larger snapshots send a compact `poke` so clients pull `/api/me/snapshot`. */
const WS_MAX_FRAME_CHARS = 768_000;

interface TokenAuth {
  id: string;
  scopes: string[];
  clientId: string | null;
}

interface WsMeta {
  tokenId: string;
  userId: string;
  clientId: string;
  protocol: "interleaf-v1" | "selah-v2";
  scopes: string[];
}

export interface UserLeafEngineOptions {
  sql: SqlStorageLike;
  deleteAll?: () => void | Promise<void>;
  broadcast?: (msg: {
    rev: number;
    actor: string;
    snapshot: UserLeafSnapshot;
    originClientId?: string | null;
  }) => void;
  acceptWebSocket?: (
    request: Request,
    meta: WsMeta,
    snapshot: UserLeafSnapshot,
  ) => Response;
  closeWebSockets?: (tag?: string) => void;
  setAlarm?: (scheduledTimeMs: number) => void | Promise<void>;
  deleteAlarm?: () => void | Promise<void>;
  coldBackupEnv?: ColdBackupEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function jsonResp(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      ...extra,
    },
  });
}

function sanitizeSidecarEvent(raw: unknown, nowMs: number): { event?: SidecarEvent; error?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "event must be an object" };
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `ev_${b64uEncode(crypto.getRandomValues(new Uint8Array(16)))}`;
  const ts = typeof obj.ts === "number" && Number.isSafeInteger(obj.ts) && obj.ts >= 0 ? obj.ts : nowMs;
  const app = typeof obj.app === "string" && obj.app.trim() ? obj.app.trim().slice(0, 64) : "route.bible";
  const kind = typeof obj.kind === "string" ? obj.kind.trim() : "";
  if (!/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(kind)) {
    return { error: "event.kind must be dot-namespaced" };
  }
  const ref = obj.ref === null || obj.ref === undefined ? null : typeof obj.ref === "string" ? obj.ref.trim() : null;
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t): t is string => typeof t === "string" && t.length <= 128).slice(0, 32)
    : [];
  const data =
    obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : {};
  return { event: { id, ts, app, kind, ref, tags, data } };
}

function opAllowedByScopes(scopes: readonly string[], op: LeafMutationOp): boolean {
  if (scopes.includes("*") || scopes.includes("leaf:write")) return true;
  switch (op.op) {
    case "mark.set":
    case "mark.remove":
      return scopes.includes("highlights:write");
    case "note.set":
    case "note.remove":
    case "xref.add":
    case "xref.remove":
      return scopes.includes("notes:write");
    case "read.set":
    case "read.clearPlan":
      return scopes.includes("schedules:write");
    case "library.rename":
      return scopes.includes("*");
  }
}

export class UserLeafEngine {
  private readonly sql: SqlStorageLike;
  private readonly deleteAllFn?: () => void | Promise<void>;
  private readonly broadcastFn: NonNullable<UserLeafEngineOptions["broadcast"]>;
  private readonly acceptWsFn?: UserLeafEngineOptions["acceptWebSocket"];
  private readonly closeWsFn: (tag?: string) => void;
  private readonly setAlarmFn?: (scheduledTimeMs: number) => void | Promise<void>;
  private readonly deleteAlarmFn?: () => void | Promise<void>;
  private readonly coldBackupEnv: ColdBackupEnv;
  private readonly fetchImpl?: typeof fetch;
  private readonly now: () => number;
  private initialized = false;

  constructor(opts: UserLeafEngineOptions) {
    this.sql = opts.sql;
    this.deleteAllFn = opts.deleteAll;
    this.broadcastFn = opts.broadcast ?? (() => {});
    this.acceptWsFn = opts.acceptWebSocket;
    this.closeWsFn = opts.closeWebSockets ?? (() => {});
    this.setAlarmFn = opts.setAlarm;
    this.deleteAlarmFn = opts.deleteAlarm;
    this.coldBackupEnv = opts.coldBackupEnv ?? {};
    this.fetchImpl = opts.fetchImpl;
    this.now = opts.now ?? (() => Date.now());
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS leaf_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS tokens (
        id TEXT PRIMARY KEY,
        secret_hash TEXT UNIQUE NOT NULL,
        scopes TEXT NOT NULL,
        client_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        refresh_hash TEXT UNIQUE,
        refresh_expires_at INTEGER
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS leaf_entries (
        entry_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        ref_str TEXT NOT NULL,
        actor TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_seq INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS leaf_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT UNIQUE NOT NULL,
        actor TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sidecar_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        ts INTEGER NOT NULL,
        app TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        tags_json TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS compat_v2_events (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        ts INTEGER NOT NULL,
        app TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        tags_json TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
    `);
    this.initialized = true;
  }

  private getMeta(key: string): string | null {
    const rows = this.sql.exec("SELECT value FROM leaf_meta WHERE key = ?1", key).toArray();
    const val = rows[0]?.value;
    return typeof val === "string" ? val : null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO leaf_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  public currentRev(): number {
    this.ensureSchema();
    return Number(this.getMeta("rev") ?? "0") || 0;
  }

  private bumpRev(): number {
    const next = this.currentRev() + 1;
    this.setMeta("rev", String(next));
    this.setMeta("updated_at", String(this.now()));
    return next;
  }

  public libraryMeta(fallbackId = ""): { id: string; name: string } {
    this.ensureSchema();
    const id = this.getMeta("user_id") ?? fallbackId;
    const name = this.getMeta("library_name") ?? "Personal";
    return { id, name };
  }

  private ensureInitializedLeaf(userId: string, name?: string): string {
    const existing = this.getMeta("source");
    if (existing !== null) return existing;
    const libName = (name?.trim() || this.getMeta("library_name") || "Personal").slice(0, 80);
    const actor = this.getMeta("actor") || userActorFromName(libName, userId);
    const todayIso = new Date(this.now()).toISOString().slice(0, 10);
    const seed = createInitialUserLeaf(libName, actor, todayIso);
    this.setMeta("user_id", userId);
    this.setMeta("library_name", libName);
    this.setMeta("actor", actor);
    this.setMeta("source", seed);
    return seed;
  }

  public getLeafSource(userId: string): string {
    this.ensureSchema();
    return this.ensureInitializedLeaf(userId);
  }

  private listSidecarEvents(): SidecarEvent[] {
    const rows = this.sql
      .exec("SELECT seq, id, ts, app, kind, ref, tags_json, data_json FROM sidecar_events ORDER BY seq ASC")
      .toArray();
    return rows.map((r) => ({
      seq: Number(r.seq ?? 0),
      id: String(r.id ?? ""),
      ts: Number(r.ts ?? 0),
      app: String(r.app ?? "route.bible"),
      kind: String(r.kind ?? ""),
      ref: typeof r.ref === "string" ? r.ref : null,
      tags: JSON.parse(String(r.tags_json ?? "[]")) as string[],
      data: JSON.parse(String(r.data_json ?? "{}")) as Record<string, unknown>,
    }));
  }

  public buildSnapshot(userId: string): UserLeafSnapshot {
    this.ensureSchema();
    const leafSource = this.ensureInitializedLeaf(userId);
    const meta = this.libraryMeta(userId);
    const actor = this.getMeta("actor") || userActorFromName(meta.name, userId);
    const sidecarEvents = this.listSidecarEvents();
    const snap = projectUserSnapshot({
      userId: meta.id || userId,
      libraryName: meta.name,
      actor,
      rev: this.currentRev(),
      leafSource,
      sidecarEvents,
    });
    return {
      ...snap,
      coldBackup: this.getColdBackupStatus(),
    };
  }

  private readColdBackupRecord(): StoredColdBackupRecord | null {
    this.ensureSchema();
    return parseStoredColdBackup(this.getMeta(COLD_BACKUP_META_KEY));
  }

  private writeColdBackupRecord(rec: StoredColdBackupRecord | null): void {
    this.ensureSchema();
    if (!rec) {
      this.sql.exec("DELETE FROM leaf_meta WHERE key = ?1", COLD_BACKUP_META_KEY);
    } else {
      this.setMeta(COLD_BACKUP_META_KEY, JSON.stringify(rec));
    }
  }

  public getColdBackupStatus(): ColdBackupStatus {
    return toPublicColdBackupStatus(
      this.readColdBackupRecord(),
      Boolean(this.coldBackupEnv.BACKUP_ENCRYPTION_KEY?.trim()),
    );
  }

  /**
   * Marks automatic GitHub cold-storage backup dirty after any `.leaf` write and
   * schedules a debounced DO `alarm()` (`5m` idle, `30m` max wait).
   */
  private markColdBackupDirty(): void {
    const rec = this.readColdBackupRecord();
    if (!rec) return;
    const nowMs = this.now();
    const dirtySince = rec.dirty && rec.dirtySince ? rec.dirtySince : nowMs;
    const nextBackupAt = computeNextBackupTime(nowMs, dirtySince);
    const updated: StoredColdBackupRecord = {
      ...rec,
      dirty: true,
      dirtySince,
      nextBackupAt,
    };
    this.writeColdBackupRecord(updated);
    if (this.setAlarmFn) {
      void Promise.resolve(this.setAlarmFn(nextBackupAt)).catch(() => {
        // Non-fatal; next write or manual trigger will reschedule
      });
    }
  }

  private applyColdBackupMergedSource(userId: string, nextSource: string, kind: string): void {
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    const rev = this.bumpRev();
    const entryCount = this.syncLeafEntriesTable(nextSource, rev);
    this.setMeta("source", nextSource);
    this.setMeta("last_direct_leaf_rev", String(rev));
    this.sql.exec(
      "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      `cold-${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
      actor,
      kind,
      JSON.stringify({ entryCount }),
      this.now(),
    );
  }

  public async configureColdBackup(
    userId: string,
    input: ColdBackupConnectInput,
  ): Promise<{ ok: boolean; status?: ColdBackupStatus; result?: ColdBackupRunResult; snapshot?: UserLeafSnapshot; error?: string }> {
    this.ensureSchema();
    const encKey = this.coldBackupEnv.BACKUP_ENCRYPTION_KEY?.trim();
    if (!encKey) {
      return { ok: false, error: "Automatic cold backup encryption is not configured on this server." };
    }
    const owner = sanitizeRepoSegment(input.owner);
    const repo = sanitizeRepoSegment(input.repo);
    if (!owner || !repo) {
      return { ok: false, error: "Invalid GitHub repository owner/name." };
    }
    const accessToken = input.accessToken.trim();
    if (!accessToken) {
      return { ok: false, error: "Missing GitHub access token." };
    }

    const encryptedToken = await encryptBackupSecret(accessToken, encKey);
    const encryptedRefreshToken = input.refreshToken?.trim()
      ? await encryptBackupSecret(input.refreshToken.trim(), encKey)
      : null;

    const currentSource = this.ensureInitializedLeaf(userId);
    const rec: StoredColdBackupRecord = {
      owner,
      repo,
      branch: sanitizeBranch(input.branch),
      path: sanitizeRepoPath(input.path),
      login: input.login?.trim() || null,
      encryptedToken,
      encryptedRefreshToken,
      tokenExpiresAt: typeof input.expiresAt === "number" ? input.expiresAt : null,
      dirty: true,
      dirtySince: this.now(),
      lastRevBackedUp: 0,
      lastBackedUpAt: null,
      lastCommitSha: null,
      lastRemoteSha: null,
      lastBackedUpSource: null,
      nextBackupAt: null,
      lastError: null,
      retryCount: 0,
    };

    const mode =
      input.initialMode === "pull"
        ? "connect_pull"
        : input.initialMode === "push"
          ? "connect_push"
          : "connect_merge";

    const out = await executeColdBackupSync({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      mode,
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });

    if (!out.result.ok) {
      // Do not persist broken credentials on initial connect failure
      return { ok: false, error: out.result.error ?? "Could not connect GitHub cold backup." };
    }

    if (out.result.mergedSource) {
      this.applyColdBackupMergedSource(userId, out.result.mergedSource, "cold-backup-connect");
      out.record.lastRevBackedUp = this.currentRev();
    }
    this.writeColdBackupRecord(out.record);
    if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);

    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    return { ok: true, status: snapshot.coldBackup, result: out.result, snapshot };
  }

  public async runColdBackupNow(
    userId: string,
    action: "backup" | "pull" = "backup",
  ): Promise<{ ok: boolean; result?: ColdBackupRunResult; snapshot?: UserLeafSnapshot; error?: string }> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec) return { ok: false, error: "GitHub cold backup is not connected." };
    const currentSource = this.ensureInitializedLeaf(userId);

    const out = await executeColdBackupSync({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      mode: action,
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });

    if (out.result.ok && out.result.mergedSource) {
      this.applyColdBackupMergedSource(userId, out.result.mergedSource, action === "pull" ? "cold-backup-pull" : "cold-backup-merge");
      out.record.lastRevBackedUp = this.currentRev();
    }
    this.writeColdBackupRecord(out.record);
    if (out.retryAfterMs && this.setAlarmFn) {
      await Promise.resolve(this.setAlarmFn(this.now() + out.retryAfterMs)).catch(() => undefined);
    } else if (out.result.ok && this.deleteAlarmFn) {
      await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
    }

    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    return {
      ok: out.result.ok,
      result: out.result,
      snapshot,
      ...(out.result.error ? { error: out.result.error } : {}),
    };
  }

  public async disconnectColdBackup(userId: string): Promise<UserLeafSnapshot> {
    this.ensureSchema();
    this.writeColdBackupRecord(null);
    if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    return snapshot;
  }

  /**
   * Cloudflare Durable Object `alarm()` handler — automatically commits any dirty
   * `.leaf` edits to the user's configured GitHub cold-storage repository.
   */
  public async handleAlarm(): Promise<ColdBackupRunResult | null> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec || !rec.dirty) return null;
    const userId = this.getMeta("user_id") ?? "";
    const currentSource = this.ensureInitializedLeaf(userId);
    const out = await executeColdBackupSync({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      mode: "backup",
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });

    if (out.result.ok && out.result.mergedSource) {
      this.applyColdBackupMergedSource(userId, out.result.mergedSource, "cold-backup-alarm-merge");
      out.record.lastRevBackedUp = this.currentRev();
    }
    this.writeColdBackupRecord(out.record);
    if (out.retryAfterMs && this.setAlarmFn) {
      await Promise.resolve(this.setAlarmFn(this.now() + out.retryAfterMs)).catch(() => undefined);
    }
    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    return out.result;
  }

  private syncLeafEntriesTable(nextSource: string, rev: number): number {
    const parsed = parseDocumentWasm(nextSource);
    const entries = extractCanonicalEntries(parsed);
    const nextMap = new Map(entries.map((e) => [e.entryKey, e]));

    const prevRows = this.sql.exec("SELECT entry_key, payload FROM leaf_entries WHERE deleted = 0").toArray();
    const prevMap = new Map<string, string>();
    for (const r of prevRows) {
      if (typeof r.entry_key === "string" && typeof r.payload === "string") {
        prevMap.set(r.entry_key, r.payload);
      }
    }

    for (const e of entries) {
      if (prevMap.get(e.entryKey) !== e.payload) {
        this.sql.exec(
          `INSERT INTO leaf_entries (entry_key, kind, ref_str, actor, payload, updated_seq, deleted)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
           ON CONFLICT(entry_key) DO UPDATE SET
             kind = excluded.kind,
             ref_str = excluded.ref_str,
             actor = excluded.actor,
             payload = excluded.payload,
             updated_seq = excluded.updated_seq,
             deleted = 0`,
          e.entryKey,
          e.kind,
          e.ref,
          e.actor,
          e.payload,
          rev,
        );
      }
    }
    for (const oldKey of prevMap.keys()) {
      if (!nextMap.has(oldKey)) {
        this.sql.exec("UPDATE leaf_entries SET deleted = 1, updated_seq = ?1 WHERE entry_key = ?2", rev, oldKey);
      }
    }
    return entries.length;
  }

  private recordCompatEvent(rev: number, ev: SidecarEvent): void {
    this.sql.exec(
      `INSERT OR IGNORE INTO compat_v2_events (seq, id, ts, app, kind, ref, tags_json, data_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      rev,
      ev.id,
      ev.ts,
      ev.app,
      ev.kind,
      ev.ref,
      JSON.stringify(ev.tags),
      JSON.stringify(ev.data),
    );
    this.sql.exec(
      "DELETE FROM compat_v2_events WHERE seq < (SELECT COALESCE(MAX(seq), 0) - ?1 FROM compat_v2_events)",
      MAX_COMPAT_EVENTS,
    );
  }

  private appendSidecarEventsInternal(events: readonly SidecarEvent[]): { accepted: number; duplicates: number; lastRev: number } {
    let accepted = 0;
    let duplicates = 0;
    let lastRev = this.currentRev();
    for (const ev of events) {
      const exists = this.sql.exec("SELECT seq FROM sidecar_events WHERE id = ?1", ev.id).toArray();
      if (exists.length > 0) {
        duplicates++;
        continue;
      }
      this.sql.exec(
        `INSERT INTO sidecar_events (id, ts, app, kind, ref, tags_json, data_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        ev.id,
        ev.ts,
        ev.app,
        ev.kind,
        ev.ref,
        JSON.stringify(ev.tags),
        JSON.stringify(ev.data),
      );
      lastRev = this.bumpRev();
      this.recordCompatEvent(lastRev, ev);
      accepted++;
    }
    return { accepted, duplicates, lastRev };
  }

  /**
   * Applies a full `.leaf` source sync via Rust WASM 3-way semantic merge,
   * enforces strict blame (`E003`/`E005`), persists to SQLite, and broadcasts live.
   */
  public applyLeafSourceSync(input: {
    userId: string;
    opId: string;
    source: string;
    baseSource: string | null;
    kind?: string;
    originClientId?: string | null;
  }): {
    ok: boolean;
    duplicate?: boolean;
    error?: string;
    rev: number;
    source: string;
    strategy: string;
    entryCount: number;
    snapshot: UserLeafSnapshot;
  } {
    this.ensureSchema();
    const currentSource = this.ensureInitializedLeaf(input.userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), input.userId);
    const opId = input.opId.trim() || `sync-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const dup = this.sql.exec("SELECT seq FROM leaf_ops WHERE op_id = ?1", opId).toArray();
    if (dup.length > 0) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: true,
        duplicate: true,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "duplicate",
        entryCount: snap.highlights.length + snap.blocks.length + snap.reads.length,
        snapshot: snap,
      };
    }

    const parsedIncoming = parseDocumentWasm(input.source);
    const illegalAi = parsedIncoming.diagnostics.find((d) => d.code === "E003" || d.code === "E005");
    if (illegalAi) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: false,
        error: `Rejected by strict blame (${illegalAi.code}): ${illegalAi.message}`,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: 0,
        snapshot: snap,
      };
    }

    const merged = mergeLeafForSyncWasm(input.source, currentSource, input.baseSource);
    const nextSource = formatDocumentWasm(merged.merged);

    // Ignore formatting-only syncs (tag swaps, block reordering, whitespace) from external clients
    // so they never bump rev, wake cold-backup alarms, or produce fruitless Git commits.
    if (!hasSemanticLeafChanges(currentSource, nextSource)) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: true,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "unchanged",
        entryCount: snap.highlights.length + snap.blocks.length + snap.reads.length,
        snapshot: snap,
      };
    }

    const parsedNext = parseDocumentWasm(nextSource);
    if (parsedNext.header.title?.trim()) {
      this.setMeta("library_name", parsedNext.header.title.trim().slice(0, 80));
    }
    if (parsedNext.header.by?.trim()) {
      this.setMeta("actor", parsedNext.header.by.trim());
    }

    const rev = this.bumpRev();
    const entryCount = this.syncLeafEntriesTable(nextSource, rev);
    this.setMeta("source", nextSource);
    this.setMeta("last_direct_leaf_rev", String(rev));
    this.markColdBackupDirty();
    this.sql.exec(
      "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      opId,
      actor,
      input.kind || "sync",
      JSON.stringify({ strategy: merged.strategy, entryCount }),
      this.now(),
    );

    const snapshot = this.buildSnapshot(input.userId);
    this.broadcastFn({ rev, actor, snapshot, originClientId: input.originClientId });
    return {
      ok: true,
      rev,
      source: nextSource,
      strategy: merged.strategy,
      entryCount,
      snapshot,
    };
  }

  /**
   * Applies structured `.leaf` mutations + optional thin sidecar events in one
   * atomic turn and pushes an instant live update over Hibernatable WebSockets.
   */
  public applyStructuredMutations(input: {
    userId: string;
    opId: string;
    ops: readonly LeafMutationOp[];
    sidecarEvents?: readonly SidecarEvent[];
    originClientId?: string | null;
  }): {
    ok: boolean;
    duplicate?: boolean;
    rev: number;
    snapshot: UserLeafSnapshot;
    acceptedSidecar: number;
  } {
    this.ensureSchema();
    const currentSource = this.ensureInitializedLeaf(input.userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), input.userId);
    const opId = input.opId.trim() || `mut-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const dup = this.sql.exec("SELECT seq FROM leaf_ops WHERE op_id = ?1", opId).toArray();
    if (dup.length > 0) {
      const snap = this.buildSnapshot(input.userId);
      return { ok: true, duplicate: true, rev: snap.rev, snapshot: snap, acceptedSidecar: 0 };
    }

    const todayIso = new Date(this.now()).toISOString().slice(0, 10);
    let rev = this.currentRev();
    let changedAnything = false;

    if (input.ops.length > 0) {
      const res = applyLeafMutations(currentSource, input.ops, { actor, todayIso });
      if (hasSemanticLeafChanges(currentSource, res.source)) {
        this.setMeta("library_name", res.libraryName);
        rev = this.bumpRev();
        const entryCount = this.syncLeafEntriesTable(res.source, rev);
        this.setMeta("source", res.source);
        this.setMeta("last_direct_leaf_rev", String(rev));
        this.markColdBackupDirty();
        this.sql.exec(
          "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          opId,
          actor,
          "mutate",
          JSON.stringify({ opCount: input.ops.length, entryCount }),
          this.now(),
        );
        changedAnything = true;
      }
    }

    let acceptedSidecar = 0;
    if (input.sidecarEvents && input.sidecarEvents.length > 0) {
      const sideRes = this.appendSidecarEventsInternal(input.sidecarEvents);
      acceptedSidecar = sideRes.accepted;
      rev = sideRes.lastRev;
      if (sideRes.accepted > 0) changedAnything = true;
    }

    const snapshot = this.buildSnapshot(input.userId);
    if (changedAnything) {
      this.broadcastFn({ rev: snapshot.rev, actor, snapshot, originClientId: input.originClientId });
    }
    return { ok: true, rev: snapshot.rev, snapshot, acceptedSidecar };
  }

  /**
   * Applies legacy `/v2/events` payloads (e.g., from current native iOS or Proofs):
   * highlights & passage notes write directly into `.leaf`, while Proofs SRS,
   * Schedule plans/prefs, colors, and inbox blocks persist in `sidecar_events`.
   */
  public applyLegacyV2Events(
    userId: string,
    events: readonly SidecarEvent[],
    opts: { broadcast?: boolean } = {},
  ): { seq: number; accepted: number; duplicates: number } {
    this.ensureSchema();
    const currentSource = this.ensureInitializedLeaf(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    const todayIso = new Date(this.now()).toISOString().slice(0, 10);

    // Filter out already-seen event IDs for exact idempotency
    const fresh: SidecarEvent[] = [];
    let duplicates = 0;
    for (const ev of events) {
      const seenCompat = this.sql.exec("SELECT seq FROM compat_v2_events WHERE id = ?1", ev.id).toArray();
      const seenSidecar = this.sql.exec("SELECT seq FROM sidecar_events WHERE id = ?1", ev.id).toArray();
      if (seenCompat.length > 0 || seenSidecar.length > 0) {
        duplicates++;
      } else {
        fresh.push(ev);
      }
    }
    if (fresh.length === 0) {
      return { seq: this.currentRev(), accepted: 0, duplicates };
    }

    // Preserve untouched sibling blocks when legacy clients send partial note.block.* patches
    const currentSnap = this.buildSnapshot(userId);
    const noteBatchByOutline = new Map<string, SidecarEvent[]>();
    const nonNoteEvents: SidecarEvent[] = [];
    for (const ev of fresh) {
      if ((ev.kind === "note.block.set" || ev.kind === "note.block.deleted") && ev.ref && ev.ref !== "inbox") {
        const outlineId =
          typeof ev.data.outlineId === "string" && ev.data.outlineId !== "inbox"
            ? ev.data.outlineId
            : ev.ref;
        const list = noteBatchByOutline.get(outlineId);
        if (list) list.push(ev);
        else noteBatchByOutline.set(outlineId, [ev]);
      } else {
        nonNoteEvents.push(ev);
      }
    }

    const mergedEvents: SidecarEvent[] = [...nonNoteEvents];
    for (const [outlineId, patchEvents] of noteBatchByOutline) {
      // Seed existing blocks for this outline as synthetic prior set events before applying patch
      const existingBlocks = currentSnap.blocks.filter((b) => b.outlineId === outlineId);
      for (const b of existingBlocks) {
        mergedEvents.push({
          id: `seed_${b.id}`,
          ts: b.updatedTs,
          app: "interleaf",
          kind: "note.block.set",
          ref: outlineId,
          tags: [],
          data: {
            id: b.id,
            outlineId: b.outlineId,
            parentId: b.parentId,
            rank: b.rank,
            text: b.text,
            apps: b.apps,
          },
        });
      }
      mergedEvents.push(...patchEvents);
    }

    const { leafOps, sidecarEvents } = partitionLegacyV2Events(mergedEvents);
    let rev = this.currentRev();

    if (leafOps.length > 0) {
      const res = applyLeafMutations(currentSource, leafOps, { actor, todayIso });
      if (hasSemanticLeafChanges(currentSource, res.source)) {
        this.setMeta("library_name", res.libraryName);
        rev = this.bumpRev();
        const entryCount = this.syncLeafEntriesTable(res.source, rev);
        this.setMeta("source", res.source);
        this.markColdBackupDirty();
        this.sql.exec(
          "INSERT OR IGNORE INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          `v2-${fresh[0]!.id}`,
          actor,
          "v2-events",
          JSON.stringify({ opCount: leafOps.length, entryCount }),
          this.now(),
        );
      }
    }

    // Record all non-sidecar fresh events in compat_v2_events for legacy incremental pulls
    const sidecarIds = new Set(sidecarEvents.map((e) => e.id));
    for (const ev of fresh) {
      if (!sidecarIds.has(ev.id)) {
        rev = this.bumpRev();
        this.recordCompatEvent(rev, ev);
      }
    }

    if (sidecarEvents.length > 0) {
      const sideRes = this.appendSidecarEventsInternal(sidecarEvents);
      rev = sideRes.lastRev;
    }

    const snapshot = this.buildSnapshot(userId);
    if (opts.broadcast !== false) {
      this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    }
    return { seq: snapshot.rev, accepted: fresh.length, duplicates };
  }

  /**
   * 1-click universal import: `.leaf`, Selah Vault v2 `.jsonl`, Margin JSON,
   * Markdown/Obsidian, YouVersion, Logos, CSV, or TSK — merges study artifacts
   * into the user's `.leaf` file via Rust WASM and preserves Proofs SRS +
   * Schedule custom plans/prefs from `.jsonl` in the thin sidecar.
   */
  public importUniversalContent(
    userId: string,
    rawText: string,
    opts: { filename?: string; format?: string } = {},
  ): {
    ok: boolean;
    format: string;
    importedMarks: number;
    importedNotes: number;
    importedXrefs: number;
    importedReads: number;
    importedSidecar: number;
    rev: number;
    warnings: readonly string[];
    snapshot: UserLeafSnapshot;
  } {
    this.ensureSchema();
    const currentSource = this.ensureInitializedLeaf(userId);
    const meta = this.libraryMeta(userId);
    const actor = this.getMeta("actor") || userActorFromName(meta.name, userId);

    const trimmed = rawText.trim();
    const isJsonlVault =
      trimmed.startsWith("{") &&
      (trimmed.includes('"selah-vault"') || opts.filename?.endsWith(".jsonl"));

    // 1. Run Rust WASM importer (handles .leaf, route-bible .jsonl, Markdown, YouVersion, Logos, CSV, TSK)
    let importedLeafSource = "";
    let format = opts.format ?? "leaf";
    let importedMarks = 0;
    let importedNotes = 0;
    let importedXrefs = 0;
    let importedReads = 0;
    let warnings: readonly string[] = [];

    if (
      opts.filename?.toLowerCase().endsWith(".leaf") ||
      (!trimmed.startsWith("{") && /^by\s+(?:human|source|ai|group):/m.test(trimmed))
    ) {
      format = "leaf";
      importedLeafSource = formatDocumentWasm(trimmed);
      const p = parseDocumentWasm(importedLeafSource);
      for (const a of p.artifacts) {
        if (a.kind === "mark") importedMarks++;
        else if (a.kind === "note") importedNotes++;
        else if (a.kind === "xref") importedXrefs++;
        else if (a.kind === "read") importedReads++;
      }
    } else {
      const imp = importToLeafWasm(trimmed, {
        format: opts.format,
        filename: opts.filename,
        by: actor,
        title: meta.name,
      });
      format = imp.format;
      importedLeafSource = imp.source;
      importedMarks = imp.importedMarks;
      importedNotes = imp.importedNotes;
      importedXrefs = imp.importedXrefs;
      importedReads = imp.importedReads;
      warnings = imp.warnings;
    }

    // 2. If Selah Vault .jsonl, ALSO preserve Proofs SRS, Schedule custom plans/prefs, colors, and inbox blocks into thin sidecar
    let importedSidecar = 0;
    if (isJsonlVault) {
      const sidecarBatch: SidecarEvent[] = [];
      for (const line of trimmed.split(/\r?\n/)) {
        const l = line.trim();
        if (!l) continue;
        try {
          const parsedLine = JSON.parse(l) as Record<string, unknown>;
          if (parsedLine["selah-vault"] !== undefined) continue;
          const kind = typeof parsedLine.kind === "string" ? parsedLine.kind : "";
          const keepInSidecar =
            kind.startsWith("srs.") ||
            kind === "passage.saved" ||
            kind === "passage.removed" ||
            kind === "schedule.plan.set" ||
            kind === "schedule.plan.removed" ||
            kind === "schedule.prefs.set" ||
            kind === "schedule.day.set" ||
            kind === "schedule.progress.cleared" ||
            kind === "color.set" ||
            kind === "color.removed" ||
            ((kind === "note.block.set" || kind === "note.block.deleted") && !parsedLine.ref);
          if (!keepInSidecar) continue;
          const sanitized = sanitizeSidecarEvent(parsedLine, this.now());
          if (sanitized.event) sidecarBatch.push(sanitized.event);
        } catch {
          // Malformed lines already reported by Rust importer warnings
        }
      }
      if (sidecarBatch.length > 0) {
        importedSidecar = this.appendSidecarEventsInternal(sidecarBatch).accepted;
      }
    }

    // 3. Semantic union merge imported `.leaf` into the user's existing `.leaf` file
    let rev = this.currentRev();
    let leafChanged = false;
    if (importedLeafSource.trim()) {
      const merged = mergeLeafForSyncWasm(importedLeafSource, currentSource, null);
      const nextSource = formatDocumentWasm(merged.merged);
      if (hasSemanticLeafChanges(currentSource, nextSource)) {
        rev = this.bumpRev();
        const entryCount = this.syncLeafEntriesTable(nextSource, rev);
        this.setMeta("source", nextSource);
        this.setMeta("last_direct_leaf_rev", String(rev));
        this.markColdBackupDirty();
        this.sql.exec(
          "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          `import-${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
          actor,
          `import:${format}`,
          JSON.stringify({ importedMarks, importedNotes, importedXrefs, importedReads, importedSidecar, entryCount }),
          this.now(),
        );
        leafChanged = true;
      }
    }

    const snapshot = this.buildSnapshot(userId);
    if (leafChanged || importedSidecar > 0) {
      this.broadcastFn({ rev: snapshot.rev, actor, snapshot });
    }
    return {
      ok: true,
      format,
      importedMarks,
      importedNotes,
      importedXrefs,
      importedReads,
      importedSidecar,
      rev: snapshot.rev,
      warnings,
      snapshot,
    };
  }

  private async authenticate(
    request: Request,
    allowWsSubprotocol = false,
  ): Promise<{ userId: string; token: TokenAuth } | null> {
    this.ensureSchema();
    const parsed = extractTokenFromRequest(request, allowWsSubprotocol);
    if (!parsed) return null;
    const hash = await sha256Hex(parsed.secret);
    const nowSec = Math.floor(this.now() / 1000);
    const row = this.sql
      .exec("SELECT id, scopes, client_id FROM tokens WHERE secret_hash = ?1 AND expires_at > ?2", hash, nowSec)
      .toArray()[0] as { id: string; scopes: string; client_id: string | null } | undefined;
    if (!row) return null;
    const storedUser = this.getMeta("user_id");
    if (storedUser && storedUser !== parsed.userId) return null;
    return {
      userId: parsed.userId,
      token: {
        id: row.id,
        scopes: row.scopes.split(" ").filter(Boolean),
        clientId: row.client_id,
      },
    };
  }

  private async handleInternal(request: Request, url: URL): Promise<Response> {
    if (request.method !== "POST") return jsonResp({ error: "method not allowed" }, 405);
    const body = (await request.json()) as Record<string, unknown>;

    if (url.pathname === "/_internal/tokens") {
      const userId = String(body.userId);
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "Personal";
      const secretHash = String(body.secretHash);
      const refreshHash = typeof body.refreshHash === "string" && body.refreshHash ? body.refreshHash : null;
      const scopes = Array.isArray(body.scopes) ? body.scopes.map(String).join(" ") : String(body.scopes ?? "*");
      const clientId = typeof body.clientId === "string" ? body.clientId : null;
      const ttlSec = Number(body.ttlSec ?? 86_400);
      const refreshTtlSec = refreshHash ? Number(body.refreshTtlSec ?? 365 * 86_400) : null;
      const nowSec = Math.floor(this.now() / 1000);
      const id = `gr_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;

      this.ensureInitializedLeaf(userId, name);
      this.sql.exec(
        "DELETE FROM tokens WHERE expires_at <= ?1 AND (refresh_expires_at IS NULL OR refresh_expires_at <= ?2)",
        nowSec,
        nowSec,
      );
      this.sql.exec(
        `INSERT INTO tokens (id, secret_hash, scopes, client_id, created_at, expires_at, refresh_hash, refresh_expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        id,
        secretHash,
        scopes,
        clientId,
        nowSec,
        nowSec + ttlSec,
        refreshHash,
        refreshTtlSec ? nowSec + refreshTtlSec : null,
      );
      return jsonResp({ id, library: this.libraryMeta(userId) });
    }

    if (url.pathname === "/_internal/refresh") {
      const userId = String(body.userId ?? "");
      const clientId = typeof body.clientId === "string" ? body.clientId : "";
      const refreshHash = String(body.refreshHash ?? "");
      const nextSecretHash = String(body.nextSecretHash ?? "");
      const nextRefreshHash = String(body.nextRefreshHash ?? "");
      const ttlSec = Number(body.ttlSec ?? 86_400);
      const refreshTtlSec = Number(body.refreshTtlSec ?? 365 * 86_400);
      const nowSec = Math.floor(this.now() / 1000);
      if (!clientId || !refreshHash || !nextSecretHash || !nextRefreshHash) {
        return jsonResp({ error: "invalid_grant" }, 400);
      }
      const row = this.sql
        .exec("SELECT id, scopes, client_id, refresh_expires_at FROM tokens WHERE refresh_hash = ?1", refreshHash)
        .toArray()[0] as
        | { id: string; scopes: string; client_id: string | null; refresh_expires_at: number | null }
        | undefined;
      if (!row || !row.client_id || row.client_id !== clientId || !row.refresh_expires_at || row.refresh_expires_at <= nowSec) {
        return jsonResp({ error: "invalid_grant" }, 401);
      }
      this.sql.exec(
        "UPDATE tokens SET secret_hash = ?1, expires_at = ?2, refresh_hash = ?3, refresh_expires_at = ?4 WHERE id = ?5",
        nextSecretHash,
        nowSec + ttlSec,
        nextRefreshHash,
        nowSec + refreshTtlSec,
        row.id,
      );
      return jsonResp({ id: row.id, scopes: row.scopes, library: this.libraryMeta(userId) });
    }

    if (url.pathname === "/_internal/verify") {
      const secretHash = String(body.secretHash ?? "");
      const nowSec = Math.floor(this.now() / 1000);
      const row = this.sql
        .exec("SELECT id, scopes, client_id FROM tokens WHERE secret_hash = ?1 AND expires_at > ?2", secretHash, nowSec)
        .toArray()[0] as { id: string; scopes: string; client_id: string | null } | undefined;
      if (!row) return jsonResp({ error: "unauthorized" }, 401);
      return jsonResp({
        tokenId: row.id,
        scopes: row.scopes.split(" ").filter(Boolean),
        clientId: row.client_id,
        library: this.libraryMeta(String(body.userId ?? "")),
      });
    }

    if (url.pathname === "/_internal/revoke") {
      const secretHash = typeof body.secretHash === "string" && body.secretHash ? body.secretHash : null;
      const refreshHash = typeof body.refreshHash === "string" && body.refreshHash ? body.refreshHash : null;
      const ids: string[] = [];
      if (secretHash) {
        for (const r of this.sql.exec("SELECT id FROM tokens WHERE secret_hash = ?1", secretHash).toArray()) {
          if (typeof r.id === "string") ids.push(r.id);
        }
        this.sql.exec("DELETE FROM tokens WHERE secret_hash = ?1", secretHash);
      }
      if (refreshHash) {
        for (const r of this.sql.exec("SELECT id FROM tokens WHERE refresh_hash = ?1", refreshHash).toArray()) {
          if (typeof r.id === "string") ids.push(r.id);
        }
        this.sql.exec("DELETE FROM tokens WHERE refresh_hash = ?1", refreshHash);
      }
      for (const id of ids) this.closeWsFn(id);
      return jsonResp({ revoked: true });
    }

    if (url.pathname === "/_internal/proofs-summary") {
      const sidecar = projectSidecarEvents(this.listSidecarEvents());
      const uniqueVerses = new Set<string>();
      for (const rawCard of sidecar.srs.cards) {
        const state = rawCard.state;
        const pausedByPassage = Boolean(rawCard.pausedByPassage);
        if (state !== "active" || pausedByPassage) continue;
        const cardKey = typeof rawCard.cardKey === "string" ? rawCard.cardKey : "";
        const ref = typeof rawCard.ref === "string" ? rawCard.ref.trim() : "";
        const reviews = Array.isArray(rawCard.reviews)
          ? (rawCard.reviews as Array<{ rating?: number; rung?: string }>)
          : [];
        const isRefCard = cardKey.endsWith("#ref");
        const mastered = reviews.some((r) => {
          const rating = Number(r.rating ?? 0);
          const rung = typeof r.rung === "string" ? r.rung : "";
          return rating >= 2 && (rung === "R3" || (isRefCard && (rung === "S4" || rung === "R2b" || rung === "R3")));
        });
        if (!mastered) continue;
        const key = ref || cardKey.replace(/#(?:ref|text|c\d+)$/, "");
        if (key) uniqueVerses.add(key);
      }

      const customById = new Map<string, { name: string; totalDays: number | null; removed: boolean }>();
      for (const p of sidecar.schedules.plans) {
        customById.set(p.id, {
          name: p.name.trim() || p.id,
          totalDays: Array.isArray(p.readings) ? p.readings.length : null,
          removed: false,
        });
      }
      for (const r of sidecar.schedules.removedPlans) {
        if (!customById.has(r.id)) {
          customById.set(r.id, { name: r.id, totalDays: null, removed: true });
        }
      }

      const activePlanId = sidecar.schedules.prefs.activePlanId ?? null;
      const hiddenBuiltIns = new Set(sidecar.schedules.prefs.hiddenBuiltInIds ?? []);
      const completedByPlan = sidecar.schedules.completedByPlan;
      const candidateIds = new Set<string>(Object.keys(completedByPlan));
      if (activePlanId) candidateIds.add(activePlanId);

      const readingPlans: Array<{
        planId: string;
        planName: string;
        totalDays: number | null;
        daysCompleted: number;
        status: "completed" | "active";
        isCurrent: boolean;
        lastCheckedDate: string | null;
      }> = [];

      for (const planId of candidateIds) {
        const builtIn = BUILT_IN_SCHEDULE_PLANS[planId];
        const custom = customById.get(planId);
        const dates = completedByPlan[planId] ?? [];
        const count = dates.length;
        const lastDate = count > 0 ? dates[count - 1]! : null;
        const isCurrent = planId === activePlanId;
        if (!builtIn && (!custom || (custom.removed && count === 0))) continue;
        if (builtIn && hiddenBuiltIns.has(planId) && count === 0) continue;

        const planName = custom?.name ?? builtIn?.name ?? planId;
        const totalDays = custom?.totalDays ?? builtIn?.totalDays ?? null;
        const isCompleted = totalDays !== null && totalDays > 0 && count >= totalDays;
        if (!isCompleted && count === 0 && !isCurrent) continue;
        if (!isCompleted && custom?.removed) continue;

        readingPlans.push({
          planId,
          planName,
          totalDays,
          daysCompleted: count,
          status: isCompleted ? "completed" : "active",
          isCurrent,
          lastCheckedDate: lastDate,
        });
      }

      readingPlans.sort(
        (a, b) =>
          Number(b.isCurrent) - Number(a.isCurrent) ||
          (b.lastCheckedDate ?? "").localeCompare(a.lastCheckedDate ?? "") ||
          b.daysCompleted - a.daysCompleted ||
          a.planName.localeCompare(b.planName),
      );

      return jsonResp({
        versesMastered: uniqueVerses.size,
        hasSrsData: sidecar.srs.cards.length > 0,
        readingPlans,
      });
    }

    return jsonResp({ error: "not found" }, 404);
  }

  public async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeadersFor(request) });
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith("/_internal/")) {
      return this.handleInternal(request, url);
    }

    const isWs = url.pathname === "/api/me/ws" || url.pathname === "/v2/ws";
    const auth = await this.authenticate(request, isWs);
    if (!auth) return withRequestCors(jsonResp({ error: "unauthorized" }, 401), request);

    const res = await this.dispatchAuthenticated(request, url, auth.userId, auth.token);
    return withRequestCors(res, request);
  }

  private async dispatchAuthenticated(
    request: Request,
    url: URL,
    userId: string,
    token: TokenAuth,
  ): Promise<Response> {
    const path = url.pathname;
    const method = request.method;
    const isOwner = token.scopes.includes("*");

    // 1. Hibernatable WebSocket (`/api/me/ws` or `/v2/ws`)
    if ((path === "/api/me/ws" || path === "/v2/ws") && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      if (!this.acceptWsFn) return jsonResp({ error: "websocket upgrade unsupported" }, 426);
      const protoHdr = request.headers.get("sec-websocket-protocol") ?? "";
      const protocol: "interleaf-v1" | "selah-v2" =
        path === "/api/me/ws" || protoHdr.includes("interleaf-v1") ? "interleaf-v1" : "selah-v2";
      const clientId = url.searchParams.get("clientId") || `c_${b64uEncode(crypto.getRandomValues(new Uint8Array(6)))}`;
      const snap = this.buildSnapshot(userId);
      return this.acceptWsFn(
        request,
        { tokenId: token.id, userId, clientId, protocol, scopes: token.scopes },
        snap,
      );
    }

    // 2. Canonical `.leaf` file download (`GET /api/me/leaf` or `GET /v2/export`)
    if ((path === "/api/me/leaf" || path === "/v2/export") && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const raw = this.getLeafSource(userId);
      const wantCanonical = url.searchParams.get("canonical") === "1" || path === "/v2/export";
      const text = wantCanonical ? canonicalizeDocumentWasm(raw) : raw;
      return new Response(text, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": 'inline; filename="route-bible.leaf"',
          "cache-control": "no-store",
        },
      });
    }

    // 3. Clean Markdown / Obsidian export (`GET /api/me/markdown`)
    if (path === "/api/me/markdown" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const wikilinks = url.searchParams.get("wikilinks") === "1";
      const md = exportMarkdownWasm(this.getLeafSource(userId), wikilinks);
      return new Response(md, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": 'inline; filename="route-bible.md"',
          "cache-control": "no-store",
        },
      });
    }

    // 4. Unified snapshot (`GET /api/me/snapshot` or `GET /v2/bootstrap`)
    if ((path === "/api/me/snapshot" || path === "/v2/bootstrap") && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      return jsonResp(this.buildSnapshot(userId));
    }

    // 5. Full `.leaf` 3-way semantic sync (`POST /api/me/sync`)
    if (path === "/api/me/sync" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => null)) as {
        opId?: string;
        source?: string;
        baseSource?: string | null;
        clientId?: string;
      } | null;
      if (!body || typeof body.source !== "string") {
        return jsonResp({ error: "Missing 'source' string." }, 400);
      }
      const res = this.applyLeafSourceSync({
        userId,
        opId: typeof body.opId === "string" ? body.opId : `http-${this.now()}`,
        source: body.source,
        baseSource: typeof body.baseSource === "string" ? body.baseSource : null,
        originClientId: typeof body.clientId === "string" ? body.clientId : null,
      });
      return jsonResp(res, res.ok ? 200 : 400);
    }

    // 6. Structured `.leaf` mutations + thin sidecar events (`POST /api/me/mutate`)
    if (path === "/api/me/mutate" && method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        opId?: string;
        ops?: LeafMutationOp[];
        sidecarEvents?: unknown[];
        clientId?: string;
      } | null;
      if (!body) return jsonResp({ error: "body must be JSON" }, 400);
      const ops = Array.isArray(body.ops) ? body.ops : [];
      for (const op of ops) {
        if (!opAllowedByScopes(token.scopes, op)) {
          return jsonResp({ error: `insufficient_scope for ${op.op}` }, 403);
        }
      }
      const sidecarEvents: SidecarEvent[] = [];
      for (const rawEv of Array.isArray(body.sidecarEvents) ? body.sidecarEvents : []) {
        const sanitized = sanitizeSidecarEvent(rawEv, this.now());
        if (!sanitized.event) return jsonResp({ error: sanitized.error ?? "invalid sidecar event" }, 400);
        if (!scopeAllowsKind(token.scopes, sanitized.event.kind)) {
          return jsonResp({ error: `insufficient_scope for ${sanitized.event.kind}` }, 403);
        }
        sidecarEvents.push(sanitized.event);
      }
      const res = this.applyStructuredMutations({
        userId,
        opId: typeof body.opId === "string" ? body.opId : `mut-${this.now()}`,
        ops,
        sidecarEvents,
        originClientId: typeof body.clientId === "string" ? body.clientId : null,
      });
      return jsonResp(res);
    }

    // 7. Universal 1-click import (`POST /api/me/import` or `POST /v2/import`)
    if ((path === "/api/me/import" || path === "/v2/import") && method === "POST") {
      if (!isOwner && !hasLeafWriteScope(token.scopes)) {
        return jsonResp({ error: "owner or leaf:write scope required" }, 403);
      }
      const text = await request.text();
      if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
        return jsonResp({ error: "import file too large" }, 413);
      }
      if (!text.trim()) return jsonResp({ error: "empty import file" }, 400);
      const filename =
        url.searchParams.get("filename") ?? request.headers.get("x-interleaf-filename") ?? undefined;
      const format =
        url.searchParams.get("format") ?? request.headers.get("x-interleaf-format") ?? undefined;
      const res = this.importUniversalContent(userId, text, { filename, format });
      const accepted =
        res.importedMarks +
        res.importedNotes +
        res.importedXrefs +
        res.importedReads +
        res.importedSidecar;
      return jsonResp({ ...res, accepted, duplicates: 0 });
    }

    // 8. Server-side Rust WASM Interleaf query (`POST /api/me/query`)
    if (path === "/api/me/query" && method === "POST") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => null)) as { query?: string } | null;
      if (!body?.query?.trim()) return jsonResp({ error: "Missing 'query' string." }, 400);
      return jsonResp(evaluateQueryWasm(this.getLeafSource(userId), body.query));
    }

    // 9. Op audit log (`GET /api/me/ops`)
    if (path === "/api/me/ops" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const since = Number(url.searchParams.get("since") ?? "0") || 0;
      const rows = this.sql
        .exec("SELECT seq, op_id, actor, kind, summary, created_at FROM leaf_ops WHERE seq > ?1 ORDER BY seq ASC LIMIT 500", since)
        .toArray();
      return jsonResp({ rev: this.currentRev(), ops: rows });
    }

    // 10. Legacy `/v2/events` transition seam (Proofs + current Native iOS)
    if (path === "/v2/events" && method === "POST") {
      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
        return jsonResp({ error: "request body too large" }, 413);
      }
      let body: { events?: unknown };
      try {
        body = JSON.parse(rawText) as { events?: unknown };
      } catch {
        return jsonResp({ error: "body must be JSON" }, 400);
      }
      if (!Array.isArray(body?.events) || body.events.length < 1 || body.events.length > 500) {
        return jsonResp({ error: "events must be an array of 1..500 items" }, 400);
      }
      const validated: SidecarEvent[] = [];
      for (const item of body.events) {
        const res = sanitizeSidecarEvent(item, this.now());
        if (!res.event) return jsonResp({ error: res.error ?? "invalid event" }, 400);
        if (!scopeAllowsKind(token.scopes, res.event.kind)) {
          return jsonResp({ error: `insufficient_scope for ${res.event.kind}` }, 403);
        }
        validated.push(res.event);
      }
      return jsonResp(this.applyLegacyV2Events(userId, validated));
    }

    if (path === "/v2/events" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const after = Math.max(0, Math.trunc(Number(url.searchParams.get("after") ?? "0") || 0));
      const limit = Math.min(1000, Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? "500") || 500)));
      // If `.leaf` was updated directly (Interleaf sync, import, or structured mutate) after the
      // caller's cursor, signal a reset (`seq: 0`) so legacy incremental clients re-bootstrap cleanly.
      const lastDirectLeafRev = Number(this.getMeta("last_direct_leaf_rev") ?? "0") || 0;
      if (after > 0 && lastDirectLeafRev > after) {
        return jsonResp({ events: [], seq: 0, more: false });
      }
      const rows = this.sql
        .exec(
          "SELECT seq, id, ts, app, kind, ref, tags_json, data_json FROM compat_v2_events WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2",
          after,
          limit + 1,
        )
        .toArray();
      const events = rows.slice(0, limit).map((r) => ({
        seq: Number(r.seq),
        id: String(r.id),
        ts: Number(r.ts),
        app: String(r.app),
        kind: String(r.kind),
        ref: typeof r.ref === "string" ? r.ref : null,
        tags: JSON.parse(String(r.tags_json ?? "[]")),
        data: JSON.parse(String(r.data_json ?? "{}")),
      }));
      return jsonResp({ events, seq: this.currentRev(), more: rows.length > limit });
    }

    // 11. Note search (`GET /v2/search`)
    if (path === "/v2/search" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? "50") || 50));
      if (!q) return jsonResp({ blocks: [] });
      const snap = this.buildSnapshot(userId);
      const matched = snap.blocks
        .filter((b) => b.text.toLowerCase().includes(q) || (b.ref ?? "").toLowerCase().includes(q))
        .slice(0, limit);
      return jsonResp({ blocks: matched });
    }

    // 12. Connected OAuth grants (`GET/DELETE /api/me/grants` and `/v2/grants`)
    if ((path === "/api/me/grants/self" || path === "/v2/grants/self") && method === "DELETE") {
      this.sql.exec("DELETE FROM tokens WHERE id = ?1", token.id);
      this.closeWsFn(token.id);
      return jsonResp({ revoked: true });
    }

    if ((path === "/api/me/grants" || path === "/v2/grants") && method === "GET") {
      if (!isOwner) return jsonResp({ error: "owner scope required" }, 403);
      const nowSec = Math.floor(this.now() / 1000);
      const rows = this.sql
        .exec(
          "SELECT id, scopes, client_id, created_at, expires_at FROM tokens WHERE client_id IS NOT NULL AND expires_at > ?1 ORDER BY created_at DESC",
          nowSec,
        )
        .toArray();
      return jsonResp({
        grants: rows.map((r) => ({
          id: String(r.id),
          clientId: String(r.client_id),
          scopes: String(r.scopes).split(" ").filter(Boolean),
          createdAt: Number(r.created_at),
          expiresAt: Number(r.expires_at),
        })),
      });
    }

    if ((path.startsWith("/api/me/grants/") || path.startsWith("/v2/grants/")) && method === "DELETE") {
      if (!isOwner) return jsonResp({ error: "owner scope required" }, 403);
      const prefix = path.startsWith("/api/me/grants/") ? "/api/me/grants/" : "/v2/grants/";
      const id = decodeURIComponent(path.slice(prefix.length));
      this.sql.exec("DELETE FROM tokens WHERE id = ?1 AND client_id IS NOT NULL", id);
      this.closeWsFn(id);
      return jsonResp({ revoked: true });
    }

    // 12b. Automatic GitHub Cold-Storage Backup (DO Alarm)
    if (path === "/api/me/backup/github" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      return jsonResp(this.getColdBackupStatus());
    }

    if (path === "/api/me/backup/github" && method === "PUT") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => null)) as Partial<ColdBackupConnectInput> | null;
      if (!body || typeof body.owner !== "string" || typeof body.repo !== "string" || typeof body.accessToken !== "string") {
        return jsonResp({ error: "Missing required fields: owner, repo, accessToken." }, 400);
      }
      const res = await this.configureColdBackup(userId, {
        owner: body.owner,
        repo: body.repo,
        branch: typeof body.branch === "string" ? body.branch : undefined,
        path: typeof body.path === "string" ? body.path : undefined,
        login: typeof body.login === "string" ? body.login : null,
        accessToken: body.accessToken,
        refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : null,
        expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : null,
        initialMode:
          body.initialMode === "pull" || body.initialMode === "push" ? body.initialMode : "merge",
      });
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github/run" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => ({}))) as { action?: string } | null;
      const action = body?.action === "pull" ? "pull" : "backup";
      const res = await this.runColdBackupNow(userId, action);
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github" && method === "DELETE") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const snapshot = await this.disconnectColdBackup(userId);
      return jsonResp({ ok: true, status: snapshot.coldBackup, snapshot });
    }

    // 13. Owner account/library erasure (`DELETE /api/me/account` or `DELETE /v2/library`)
    if ((path === "/api/me/account" || path === "/v2/library") && method === "DELETE") {
      if (!isOwner) return jsonResp({ error: "owner scope required" }, 403);
      this.closeWsFn();
      if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
      for (const tbl of ["tokens", "leaf_entries", "leaf_ops", "sidecar_events", "compat_v2_events", "leaf_meta"]) {
        this.sql.exec(`DELETE FROM ${tbl}`);
      }
      if (this.deleteAllFn) await this.deleteAllFn();
      this.initialized = false;
      return jsonResp({ deleted: true, userId });
    }

    return jsonResp({ error: "not found" }, 404);
  }
}

/**
 * Cloudflare SQLite Durable Object class exporting `UserLeafDO` with Hibernatable WebSockets.
 * Every authenticated user gets one isolated `UserLeafDO` keyed by `userId`.
 */
export class UserLeafDO {
  private readonly ctx: DurableObjectStateLike & { storage: DurableObjectStateLike["storage"] & { deleteAll?: () => Promise<void> } };
  private readonly engine: UserLeafEngine;

  constructor(
    ctx: DurableObjectStateLike & { storage: DurableObjectStateLike["storage"] & { deleteAll?: () => Promise<void> } },
    env: ColdBackupEnv = {},
  ) {
    this.ctx = ctx;
    this.engine = new UserLeafEngine({
      sql: ctx.storage.sql,
      deleteAll: () => ctx.storage.deleteAll?.(),
      setAlarm: (atMs) => ctx.storage.setAlarm?.(atMs),
      deleteAlarm: () => ctx.storage.deleteAlarm?.(),
      coldBackupEnv: {
        BACKUP_ENCRYPTION_KEY: env.BACKUP_ENCRYPTION_KEY,
        GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID,
        GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET,
      },
      broadcast: ({ rev, actor, snapshot, originClientId }) => {
        const pokeMsg = JSON.stringify({ type: "poke", rev, seq: rev });
        const rawInterleafMsg = JSON.stringify({
          type: "sync_update",
          rev,
          actor,
          snapshot,
          originClientId: originClientId ?? null,
        });
        const interleafMsg = rawInterleafMsg.length <= WS_MAX_FRAME_CHARS ? rawInterleafMsg : pokeMsg;
        for (const ws of this.ctx.getWebSockets()) {
          try {
            const att = (ws as unknown as { deserializeAttachment?: () => WsMeta | null }).deserializeAttachment?.();
            if (att?.protocol === "selah-v2") {
              ws.send(pokeMsg);
            } else {
              try {
                ws.send(interleafMsg);
              } catch {
                ws.send(pokeMsg);
              }
            }
          } catch {
            // Ignore closed sockets
          }
        }
      },
      acceptWebSocket: (request, meta, snapshot) => {
        if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
          return jsonResp({ error: "Expected WebSocket upgrade." }, 426);
        }
        const pair = new (globalThis as unknown as { WebSocketPair: new () => { 0: WebSocket; 1: WebSocket } }).WebSocketPair();
        const client = pair[0];
        const server = pair[1];
        this.ctx.acceptWebSocket(server, [meta.tokenId, meta.protocol]);
        (server as unknown as { serializeAttachment?: (v: WsMeta) => void }).serializeAttachment?.(meta);

        if (meta.protocol === "selah-v2") {
          server.send(JSON.stringify({ type: "hello", seq: snapshot.rev }));
        } else {
          const snapMsg = JSON.stringify({ type: "snapshot", rev: snapshot.rev, snapshot });
          if (snapMsg.length <= WS_MAX_FRAME_CHARS) {
            server.send(snapMsg);
          } else {
            server.send(JSON.stringify({ type: "poke", rev: snapshot.rev, seq: snapshot.rev }));
          }
        }

        const headers = new Headers();
        const proto = request.headers.get("sec-websocket-protocol") ?? "";
        const supported = proto.split(",").map((s) => s.trim());
        if (supported.includes("interleaf-v1")) {
          headers.set("sec-websocket-protocol", "interleaf-v1");
        } else if (supported.includes("selah-v2")) {
          headers.set("sec-websocket-protocol", "selah-v2");
        }
        return new Response(null, {
          status: 101,
          webSocket: client,
          headers,
        } as ResponseInit & { webSocket: WebSocket });
      },
      closeWebSockets: (tag?: string) => {
        const sockets = tag ? this.ctx.getWebSockets(tag) : this.ctx.getWebSockets();
        for (const ws of sockets) {
          try {
            ws.close(4001, "revoked");
          } catch {
            // Ignore already-closed sockets
          }
        }
      },
    });
  }

  async fetch(request: Request): Promise<Response> {
    return this.engine.fetch(request);
  }

  async alarm(): Promise<void> {
    await this.engine.handleAlarm();
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (text === "ping") {
      ws.send(JSON.stringify({ type: "pong", rev: this.engine.currentRev(), seq: this.engine.currentRev() }));
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      ws.send(JSON.stringify({ type: "error", error: "Malformed JSON message." }));
      return;
    }
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", rev: this.engine.currentRev(), seq: this.engine.currentRev() }));
      return;
    }

    const att = (ws as unknown as { deserializeAttachment?: () => WsMeta | null }).deserializeAttachment?.();
    if (!att) {
      ws.send(JSON.stringify({ type: "error", error: "Missing WebSocket session." }));
      return;
    }

    if (msg.type === "sync" && typeof msg.source === "string") {
      if (!hasLeafWriteScope(att.scopes)) {
        ws.send(JSON.stringify({ type: "error", opId: msg.opId, error: "insufficient_scope" }));
        return;
      }
      const res = this.engine.applyLeafSourceSync({
        userId: att.userId,
        opId: typeof msg.opId === "string" ? msg.opId : `ws-${Date.now()}`,
        source: msg.source,
        baseSource: typeof msg.baseSource === "string" ? msg.baseSource : null,
        originClientId: att.clientId,
      });
      if (!res.ok) {
        ws.send(JSON.stringify({ type: "error", opId: msg.opId, error: res.error }));
        return;
      }
      const ackMsg = JSON.stringify({ type: "ack", opId: msg.opId, rev: res.rev, snapshot: res.snapshot });
      if (ackMsg.length <= WS_MAX_FRAME_CHARS) {
        ws.send(ackMsg);
      } else {
        ws.send(JSON.stringify({ type: "poke", opId: msg.opId, rev: res.rev, seq: res.rev }));
      }
      return;
    }

    if (msg.type === "mutate") {
      const ops = Array.isArray(msg.ops) ? (msg.ops as LeafMutationOp[]) : [];
      for (const op of ops) {
        if (!opAllowedByScopes(att.scopes, op)) {
          ws.send(JSON.stringify({ type: "error", opId: msg.opId, error: `insufficient_scope for ${op.op}` }));
          return;
        }
      }
      const sidecarEvents: SidecarEvent[] = [];
      for (const rawEv of Array.isArray(msg.sidecarEvents) ? msg.sidecarEvents : []) {
        const sanitized = sanitizeSidecarEvent(rawEv, Date.now());
        if (!sanitized.event || !scopeAllowsKind(att.scopes, sanitized.event.kind)) {
          ws.send(JSON.stringify({ type: "error", opId: msg.opId, error: sanitized.error ?? "insufficient_scope" }));
          return;
        }
        sidecarEvents.push(sanitized.event);
      }
      const res = this.engine.applyStructuredMutations({
        userId: att.userId,
        opId: typeof msg.opId === "string" ? msg.opId : `wsmut-${Date.now()}`,
        ops,
        sidecarEvents,
        originClientId: att.clientId,
      });
      const ackMsg = JSON.stringify({ type: "ack", opId: msg.opId, rev: res.rev, snapshot: res.snapshot });
      if (ackMsg.length <= WS_MAX_FRAME_CHARS) {
        ws.send(ackMsg);
      } else {
        ws.send(JSON.stringify({ type: "poke", opId: msg.opId, rev: res.rev, seq: res.rev }));
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }
}
