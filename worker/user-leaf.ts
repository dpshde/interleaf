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
  grantCoversRequestedScopes,
  hasLeafProposeScope,
  hasLeafWriteScope,
  hasReadScope,
  isFirstPartyPatManagerClient,
  makeEmailIngestToken,
  makeLiveShareToken,
  makeToken,
  parseDeviceLabel,
  parseEmailIngestToken,
  parseLiveShareToken,
  parseScopes,
  sanitizeDeviceLabel,
  scopeAllowsKind,
  sha256Hex,
  timingSafeEqualStr,
  withRequestCors,
} from "./auth/clients";
import {
  applyLeafMutations,
  buildSidecarPassagesBackfillOps,
  buildSidecarScheduleReadsBackfillOps,
  createInitialUserLeaf,
  indexVerifiedHumanMarks,
  partitionLegacyV2Events,
  projectUserSnapshot,
  userActorFromName,
  type LeafMutationOp,
  type SidecarEvent,
  type UserLeafSnapshot,
} from "./user-leaf-codec";
import { matchBuiltInPreset } from "../src/core/presets";
import {
  canonicalizeDocumentWasm,
  evaluateQueryWasm,
  exportMarkdownWasm,
  formatActorWasm,
  formatDocumentWasm,
  hasSemanticLeafChangesWasm,
  importToLeafWasm,
  mergeLeafForSyncWasm,
  parseDocumentWasm,
  sliceLeafForShareWasm,
  validateProposalWasm,
  type WorkerParsedDoc,
} from "./wasm";
import {
  COLD_BACKUP_META_KEY,
  computeNextBackupTime,
  encryptBackupSecret,
  executeColdBackupPush,
  fetchColdBackupCommitDiff,
  fetchColdBackupCommitSource,
  fetchColdBackupHistory,
  parseStoredColdBackup,
  sanitizeBranch,
  sanitizeRepoPath,
  sanitizeRepoSegment,
  toPublicColdBackupStatus,
  type ColdBackupCommit,
  type ColdBackupConnectInput,
  type ColdBackupEnv,
  type ColdBackupRunResult,
  type ColdBackupStatus,
  type StoredColdBackupRecord,
} from "./cold-backup";
import type { CompactDiffSummary } from "../src/core/diff-core";
import type { DurableObjectStateLike, SqlStorageLike } from "./auth/types";

export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
export const MAX_LEAF_BYTES = 8 * 1024 * 1024;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_LIVE_SHARES_PER_USER = 50;
const MAX_COMPAT_EVENTS = 5_000;
const MAX_LEAF_REV_HISTORY = 64;
const MIN_LEAF_REV_HISTORY = 4;
const MAX_LEAF_REV_BYTES = 4 * 1024 * 1024;
/** Catastrophic-shrink guard thresholds: drop >= 20 entries AND >= 25% of existing entries. */
export const SHRINK_GUARD_MIN_DROP = 20;
export const SHRINK_GUARD_RATIO_DENOM = 4;
const PRE_SHRINK_BACKUP_SOURCE_KEY = "pre_shrink_backup_source";
const PRE_SHRINK_BACKUP_META_KEY = "pre_shrink_backup_meta";
const EMAIL_INGEST_HASH_KEY = "email_ingest_token_hash";
const EMAIL_INGEST_TOKEN_KEY = "email_ingest_token_raw";
const EMAIL_INGEST_CREATED_KEY = "email_ingest_created_at";
const EMAIL_INGEST_RECENT_KEY = "email_ingest_recent";
const SIDECAR_PASSAGES_BACKFILL_KEY = "sidecar_passages_leaf_backfill_v1";
const SIDECAR_SCHEDULE_READS_BACKFILL_KEY = "sidecar_schedule_reads_leaf_backfill_v1";
const MAX_EMAIL_INGEST_RECENT = 5;
const TOKEN_TOUCH_THROTTLE_SEC = 15 * 60;

export type EmailIngestEventStatus =
  | "ingested"
  | "duplicate"
  | "skipped"
  | "unsupported"
  | "rate_limited"
  | "error";

export interface EmailIngestEvent {
  at: number;
  status: EmailIngestEventStatus;
  subject: string;
  added: number;
  detail: string | null;
}

export interface EmailIngestStatus {
  enabled: boolean;
  token: string | null;
  createdAt: number | null;
  recent: EmailIngestEvent[];
}
/** Safe outbound WebSocket frame ceiling; larger snapshots send a compact `poke` so clients pull `/api/me/snapshot`. */
const WS_MAX_FRAME_CHARS = 768_000;

export interface PreShrinkBackup {
  rev: number;
  entryCount: number;
  nextEntryCount: number;
  savedAt: number;
  actor: string;
  reason: string;
  source: string;
}

export function isCatastrophicShrink(prevCount: number, nextCount: number): boolean {
  const dropped = prevCount - nextCount;
  return prevCount > 0 && dropped >= SHRINK_GUARD_MIN_DROP && dropped * SHRINK_GUARD_RATIO_DENOM >= prevCount;
}

function countParsedEntries(doc: WorkerParsedDoc): number {
  let count = 0;
  for (const a of doc.artifacts) {
    if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
    count++;
  }
  return count + doc.chains.length + doc.rules.length;
}

function formatLeafEtag(rev: number): string {
  return `"${rev}"`;
}

function parseEtagRev(raw: string | null): number | null {
  if (!raw) return null;
  const m = /^(?:W\/)?"?(\d+)"?$/.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function ifNoneMatchMatches(raw: string | null, rev: number): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (trimmed === "*") return true;
  for (const part of trimmed.split(",")) {
    const parsed = parseEtagRev(part);
    if (parsed !== null && parsed === rev) return true;
  }
  return false;
}

function sanitizePatName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 60);
  return cleaned.length >= 1 ? cleaned : null;
}

interface TokenAuth {
  id: string;
  scopes: string[];
  clientId: string | null;
}

interface WsMeta {
  tokenId: string;
  userId: string;
  clientId: string;
  protocol: "interleaf-v1" | "selah-v2" | "interleaf-poke-v1";
  scopes: string[];
}

function negotiateLeafAccept(acceptHeader: string | null): "json" | "markdown" | "plain" {
  const a = (acceptHeader ?? "").toLowerCase();
  const candidates: Array<{ kind: "plain" | "json" | "markdown"; idx: number }> = [];
  const idxPlain = a.indexOf("text/plain");
  const idxJson = a.indexOf("application/json");
  const idxMd = a.indexOf("text/markdown");
  if (idxPlain >= 0) candidates.push({ kind: "plain", idx: idxPlain });
  if (idxJson >= 0) candidates.push({ kind: "json", idx: idxJson });
  if (idxMd >= 0) candidates.push({ kind: "markdown", idx: idxMd });
  if (candidates.length === 0) return "plain";
  candidates.sort((x, y) => x.idx - y.idx);
  return candidates[0]!.kind;
}

function wantsPlainTextResponse(acceptHeader: string | null): boolean {
  const a = (acceptHeader ?? "").toLowerCase();
  const idxPlain = a.indexOf("text/plain");
  if (idxPlain < 0) return false;
  const idxJson = a.indexOf("application/json");
  return idxJson < 0 || idxPlain < idxJson;
}

function hasTopLevelByHeader(source: string): boolean {
  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("@") || trimmed.startsWith("chain ") || trimmed.startsWith("rule ")) return false;
    if (/^by\s+\S+/.test(trimmed)) return true;
  }
  return false;
}

export interface UserLeafEngineOptions {
  sql: SqlStorageLike;
  deleteAll?: () => void | Promise<void>;
  broadcast?: (msg: {
    rev: number;
    leafRev: number;
    leafChanged: boolean;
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
  private cachedDocSource: string | null = null;
  private cachedDoc: WorkerParsedDoc | null = null;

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
        refresh_expires_at INTEGER,
        last_used_at INTEGER,
        device_label TEXT
      );
    `);
    const tokenCols = new Set(
      this.sql
        .exec("SELECT name FROM pragma_table_info('tokens')")
        .toArray()
        .map((r) => String(r.name ?? "")),
    );
    if (!tokenCols.has("last_used_at")) {
      this.sql.exec("ALTER TABLE tokens ADD COLUMN last_used_at INTEGER");
    }
    if (!tokenCols.has("device_label")) {
      this.sql.exec("ALTER TABLE tokens ADD COLUMN device_label TEXT");
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS leaf_revs (
        rev INTEGER PRIMARY KEY,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL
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
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS cold_backup_diffs (
        sha TEXT PRIMARY KEY,
        diff_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS live_shares (
        id TEXT PRIMARY KEY,
        secret_hash TEXT UNIQUE NOT NULL,
        token TEXT NOT NULL,
        title TEXT NOT NULL,
        scope_kind TEXT NOT NULL,
        scope_ref TEXT NOT NULL,
        created_at INTEGER NOT NULL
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

  private deleteMeta(key: string): void {
    this.sql.exec("DELETE FROM leaf_meta WHERE key = ?1", key);
  }

  private getEmailIngestRecent(): EmailIngestEvent[] {
    const raw = this.getMeta(EMAIL_INGEST_RECENT_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const out: EmailIngestEvent[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const at = typeof rec.at === "number" && Number.isFinite(rec.at) ? rec.at : 0;
        const status = typeof rec.status === "string" ? rec.status : "";
        if (
          status !== "ingested" &&
          status !== "duplicate" &&
          status !== "skipped" &&
          status !== "unsupported" &&
          status !== "rate_limited" &&
          status !== "error"
        ) {
          continue;
        }
        out.push({
          at,
          status,
          subject: typeof rec.subject === "string" ? rec.subject.slice(0, 80) : "",
          added: typeof rec.added === "number" && Number.isFinite(rec.added) ? Math.max(0, Math.floor(rec.added)) : 0,
          detail: typeof rec.detail === "string" && rec.detail ? rec.detail.slice(0, 120) : null,
        });
        if (out.length >= MAX_EMAIL_INGEST_RECENT) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  private recordEmailIngestEvent(ev: {
    status: EmailIngestEventStatus;
    subject?: string | null;
    added?: number;
    detail?: string | null;
  }): void {
    const cleanText = (raw: string | null | undefined, max: number): string =>
      (raw ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    const entry: EmailIngestEvent = {
      at: Math.floor(this.now() / 1000),
      status: ev.status,
      subject: cleanText(ev.subject, 80),
      added: typeof ev.added === "number" && Number.isFinite(ev.added) ? Math.max(0, Math.floor(ev.added)) : 0,
      detail: cleanText(ev.detail, 120) || null,
    };
    const next = [entry, ...this.getEmailIngestRecent()].slice(0, MAX_EMAIL_INGEST_RECENT);
    this.setMeta(EMAIL_INGEST_RECENT_KEY, JSON.stringify(next));
  }

  private getEmailIngestStatus(): EmailIngestStatus {
    const token = this.getMeta(EMAIL_INGEST_TOKEN_KEY);
    const hash = this.getMeta(EMAIL_INGEST_HASH_KEY);
    const enabled = Boolean(token && hash);
    const createdAtRaw = Number(this.getMeta(EMAIL_INGEST_CREATED_KEY) ?? "0") || 0;
    return {
      enabled,
      token: enabled ? token : null,
      createdAt: enabled && createdAtRaw > 0 ? createdAtRaw : null,
      recent: enabled ? this.getEmailIngestRecent() : [],
    };
  }

  public currentRev(): number {
    this.ensureSchema();
    return Number(this.getMeta("rev") ?? "0") || 0;
  }

  public currentLeafRev(): number {
    this.ensureSchema();
    return Number(this.getMeta("leaf_rev") ?? "0") || 0;
  }

  private bumpRev(): number {
    const next = this.currentRev() + 1;
    this.setMeta("rev", String(next));
    this.setMeta("updated_at", String(this.now()));
    return next;
  }

  private bumpLeafRev(): number {
    const next = this.currentLeafRev() + 1;
    this.setMeta("leaf_rev", String(next));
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
    if (existing !== null) {
      const afterPassages = this.maybeBackfillSidecarPassagesToLeaf(userId, existing);
      return this.maybeBackfillSidecarScheduleReadsToLeaf(userId, afterPassages);
    }
    const libName = (name?.trim() || this.getMeta("library_name") || "Personal").slice(0, 80);
    const actor = this.getMeta("actor") || userActorFromName(libName, userId);
    const todayIso = new Date(this.now()).toISOString().slice(0, 10);
    const seed = createInitialUserLeaf(libName, actor, todayIso);
    this.setMeta("user_id", userId);
    this.setMeta("library_name", libName);
    this.setMeta("actor", actor);
    this.setMeta("source", seed);
    this.setMeta(SIDECAR_PASSAGES_BACKFILL_KEY, "1");
    this.setMeta(SIDECAR_SCHEDULE_READS_BACKFILL_KEY, "1");
    this.recordLeafRev(0, seed);
    return seed;
  }

  private applyLeafOpsResilient(
    currentSource: string,
    ops: readonly LeafMutationOp[],
    ctx: { actor: string; todayIso: string },
  ): { source: string; changed: boolean; libraryName: string } {
    if (ops.length === 0) {
      return { source: currentSource, changed: false, libraryName: this.getMeta("library_name") ?? "Personal" };
    }
    const batch = applyLeafMutations(currentSource, ops, ctx);
    if (!batch.error) {
      return { source: batch.source, changed: batch.changed, libraryName: batch.libraryName };
    }
    let source = currentSource;
    let changed = false;
    let libraryName = batch.libraryName;
    for (const op of ops) {
      const single = applyLeafMutations(source, [op], ctx);
      if (!single.error && single.changed) {
        source = single.source;
        changed = true;
        if (single.libraryName) libraryName = single.libraryName;
      }
    }
    return { source, changed, libraryName };
  }

  /**
   * One-time idempotent migration for accounts that already have live `passage.saved`
   * bookmarks stored only in `sidecar_events`, ensuring those passages appear inside
   * canonical `study.leaf` (`mark underline #saved`) without overwriting existing marks.
   */
  private maybeBackfillSidecarPassagesToLeaf(userId: string, currentSource: string): string {
    if (this.getMeta(SIDECAR_PASSAGES_BACKFILL_KEY) === "1") return currentSource;
    const hasSavedPassage =
      this.sql.exec("SELECT 1 FROM sidecar_events WHERE kind = 'passage.saved' LIMIT 1").toArray().length > 0;
    if (!hasSavedPassage) {
      this.setMeta(SIDECAR_PASSAGES_BACKFILL_KEY, "1");
      return currentSource;
    }

    const sidecarEvents = this.listSidecarEvents();
    const parsedDoc = this.getParsedDoc(currentSource);
    const ops = buildSidecarPassagesBackfillOps(sidecarEvents, parsedDoc);
    if (ops.length === 0) {
      this.setMeta(SIDECAR_PASSAGES_BACKFILL_KEY, "1");
      return currentSource;
    }

    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    const todayIso = new Date(this.now()).toISOString().slice(0, 10);
    const res = this.applyLeafOpsResilient(currentSource, ops, { actor, todayIso });
    this.setMeta(SIDECAR_PASSAGES_BACKFILL_KEY, "1");
    if (!hasSemanticLeafChangesWasm(currentSource, res.source)) {
      return currentSource;
    }

    const parsedNext = parseDocumentWasm(res.source);
    const entryCount = countParsedEntries(parsedNext);
    this.bumpRev();
    const leafRev = this.bumpLeafRev();
    this.setMeta("source", res.source);
    this.cacheParsedDoc(res.source, parsedNext);
    this.recordLeafRev(leafRev, res.source);
    this.markColdBackupDirty();
    this.sql.exec(
      "INSERT OR IGNORE INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      `backfill-passages-v1-${this.now()}`,
      actor,
      "backfill:passages",
      JSON.stringify({ opCount: ops.length, entryCount }),
      this.now(),
    );
    return res.source;
  }

  /**
   * One-time idempotent migration for accounts that already have completed custom-plan
   * schedule days stored only in `sidecar_events` (`schedule.day.set`), ensuring those
   * read passages appear inside canonical `study.leaf` (`read YYYY-MM-DD [plan "..."]`).
   */
  private maybeBackfillSidecarScheduleReadsToLeaf(userId: string, currentSource: string): string {
    if (this.getMeta(SIDECAR_SCHEDULE_READS_BACKFILL_KEY) === "1") return currentSource;
    const hasCompletedDay =
      this.sql.exec("SELECT 1 FROM sidecar_events WHERE kind = 'schedule.day.set' LIMIT 1").toArray().length > 0;
    if (!hasCompletedDay) {
      this.setMeta(SIDECAR_SCHEDULE_READS_BACKFILL_KEY, "1");
      return currentSource;
    }

    const sidecarEvents = this.listSidecarEvents();
    const parsedDoc = this.getParsedDoc(currentSource);
    const ops = buildSidecarScheduleReadsBackfillOps(sidecarEvents, parsedDoc);
    if (ops.length === 0) {
      this.setMeta(SIDECAR_SCHEDULE_READS_BACKFILL_KEY, "1");
      return currentSource;
    }

    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    const todayIso = new Date(this.now()).toISOString().slice(0, 10);
    const res = this.applyLeafOpsResilient(currentSource, ops, { actor, todayIso });
    this.setMeta(SIDECAR_SCHEDULE_READS_BACKFILL_KEY, "1");
    if (!hasSemanticLeafChangesWasm(currentSource, res.source)) {
      return currentSource;
    }

    const parsedNext = parseDocumentWasm(res.source);
    const entryCount = countParsedEntries(parsedNext);
    this.bumpRev();
    const leafRev = this.bumpLeafRev();
    this.setMeta("source", res.source);
    this.cacheParsedDoc(res.source, parsedNext);
    this.recordLeafRev(leafRev, res.source);
    this.markColdBackupDirty();
    this.sql.exec(
      "INSERT OR IGNORE INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      `backfill-schedule-reads-v1-${this.now()}`,
      actor,
      "backfill:schedule-reads",
      JSON.stringify({ opCount: ops.length, entryCount }),
      this.now(),
    );
    return res.source;
  }

  private recordLeafRev(rev: number, source: string): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO leaf_revs (rev, source, created_at) VALUES (?1, ?2, ?3)",
      rev,
      source,
      this.now(),
    );
    // Keep up to 64 recent revisions within a 4 MB byte budget (always retaining at least 4)
    // so typical files get 4x deeper 3-way merge coverage while 50-year multi-MB files stay bounded.
    const rows = this.sql
      .exec("SELECT rev, LENGTH(source) AS len FROM leaf_revs ORDER BY rev DESC")
      .toArray();
    let totalBytes = 0;
    let keepCount = 0;
    for (const row of rows) {
      const len = typeof row.len === "number" ? row.len : 0;
      if (keepCount >= MAX_LEAF_REV_HISTORY) break;
      if (keepCount >= MIN_LEAF_REV_HISTORY && totalBytes + len > MAX_LEAF_REV_BYTES) break;
      totalBytes += len;
      keepCount++;
    }
    if (keepCount < rows.length) {
      const oldestKeptRev = rows[keepCount - 1]?.rev;
      if (typeof oldestKeptRev === "number") {
        this.sql.exec("DELETE FROM leaf_revs WHERE rev < ?1", oldestKeptRev);
      }
    }
  }

  private getLeafRevSource(rev: number): string | null {
    const rows = this.sql.exec("SELECT source FROM leaf_revs WHERE rev = ?1", rev).toArray();
    if (typeof rows[0]?.source === "string") return rows[0].source;
    const pinned = this.getPreShrinkBackup();
    if (pinned && pinned.rev === rev) return pinned.source;
    return null;
  }

  /**
   * Pins one protected pre-shrink snapshot in `leaf_meta` outside the 4 MB / 4-rev
   * sliding `leaf_revs` ring buffer whenever a write drops a large fraction of the
   * archive (`>= 20` entries AND `>= 25%`), so subsequent small edits never evict it.
   */
  private maybePinPreShrinkBackup(input: {
    prevRev: number;
    prevSource: string;
    prevEntryCount: number;
    nextEntryCount: number;
    actor: string;
    reason: string;
  }): void {
    if (!isCatastrophicShrink(input.prevEntryCount, input.nextEntryCount)) return;
    // Preserve high-water-mark pre-shrink backup so cascading shrinks never erase a larger snapshot.
    const existing = this.getPreShrinkBackup();
    if (existing && existing.entryCount > input.prevEntryCount) return;
    this.setMeta(PRE_SHRINK_BACKUP_SOURCE_KEY, input.prevSource);
    this.setMeta(
      PRE_SHRINK_BACKUP_META_KEY,
      JSON.stringify({
        rev: input.prevRev,
        entryCount: input.prevEntryCount,
        nextEntryCount: input.nextEntryCount,
        savedAt: this.now(),
        actor: input.actor,
        reason: input.reason,
      }),
    );
  }

  public getPreShrinkBackup(): PreShrinkBackup | null {
    this.ensureSchema();
    const source = this.getMeta(PRE_SHRINK_BACKUP_SOURCE_KEY);
    const rawMeta = this.getMeta(PRE_SHRINK_BACKUP_META_KEY);
    if (!source || !rawMeta) return null;
    try {
      const meta = JSON.parse(rawMeta) as Partial<Omit<PreShrinkBackup, "source">>;
      return {
        rev: typeof meta.rev === "number" ? meta.rev : 0,
        entryCount: typeof meta.entryCount === "number" ? meta.entryCount : 0,
        nextEntryCount: typeof meta.nextEntryCount === "number" ? meta.nextEntryCount : 0,
        savedAt: typeof meta.savedAt === "number" ? meta.savedAt : 0,
        actor: typeof meta.actor === "string" ? meta.actor : "",
        reason: typeof meta.reason === "string" ? meta.reason : "",
        source,
      };
    } catch {
      return null;
    }
  }

  private ensureCurrentRevCached(userId: string): { rev: number; source: string } {
    const source = this.ensureInitializedLeaf(userId);
    const rev = this.currentLeafRev();
    if (this.getLeafRevSource(rev) === null) {
      this.recordLeafRev(rev, source);
    }
    return { rev, source };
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

  private getParsedDoc(source: string): WorkerParsedDoc {
    if (this.cachedDocSource === source && this.cachedDoc !== null) {
      return this.cachedDoc;
    }
    const parsed = parseDocumentWasm(source);
    this.cachedDocSource = source;
    this.cachedDoc = parsed;
    return parsed;
  }

  private cacheParsedDoc(source: string, parsed: WorkerParsedDoc): void {
    this.cachedDocSource = source;
    this.cachedDoc = parsed;
  }

  public buildSnapshot(userId: string, preParsed?: WorkerParsedDoc): UserLeafSnapshot {
    this.ensureSchema();
    const leafSource = this.ensureInitializedLeaf(userId);
    const meta = this.libraryMeta(userId);
    const actor = this.getMeta("actor") || userActorFromName(meta.name, userId);
    const sidecarEvents = this.listSidecarEvents();
    const parsedDoc = preParsed ?? this.getParsedDoc(leafSource);
    const snap = projectUserSnapshot({
      userId: meta.id || userId,
      libraryName: meta.name,
      actor,
      rev: this.currentRev(),
      leafSource,
      sidecarEvents,
      parsedDoc,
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

  private cacheColdBackupDiff(sha: string | null | undefined, diff: CompactDiffSummary | null | undefined): void {
    if (!sha || !diff) return;
    const json = JSON.stringify(diff);
    if (json.length > 64_000) return;
    this.sql.exec(
      "INSERT OR REPLACE INTO cold_backup_diffs (sha, diff_json, created_at) VALUES (?1, ?2, ?3)",
      sha,
      json,
      this.now(),
    );
    this.sql.exec(
      "DELETE FROM cold_backup_diffs WHERE sha NOT IN (SELECT sha FROM cold_backup_diffs ORDER BY created_at DESC LIMIT 50)",
    );
  }

  private getCachedColdBackupDiff(sha: string): CompactDiffSummary | null {
    const rows = this.sql
      .exec("SELECT diff_json FROM cold_backup_diffs WHERE sha = ?1", sha)
      .toArray();
    const raw = rows[0]?.diff_json;
    if (typeof raw !== "string") return null;
    try {
      return JSON.parse(raw) as CompactDiffSummary;
    } catch {
      return null;
    }
  }

  private listCachedColdBackupDiffs(): Map<string, CompactDiffSummary> {
    const map = new Map<string, CompactDiffSummary>();
    const rows = this.sql
      .exec("SELECT sha, diff_json FROM cold_backup_diffs ORDER BY created_at DESC LIMIT 50")
      .toArray();
    for (const row of rows) {
      if (typeof row.sha !== "string" || typeof row.diff_json !== "string") continue;
      try {
        map.set(row.sha, JSON.parse(row.diff_json) as CompactDiffSummary);
      } catch {
        // Ignore corrupt cache row
      }
    }
    return map;
  }

  public async configureColdBackup(
    userId: string,
    input: ColdBackupConnectInput,
  ): Promise<{ ok: boolean; status?: ColdBackupStatus; result?: ColdBackupRunResult; snapshot?: UserLeafSnapshot; error?: string }> {
    this.ensureSchema();
    const encKey = this.coldBackupEnv.BACKUP_ENCRYPTION_KEY?.trim();
    if (!encKey) {
      return { ok: false, error: "Automatic backup encryption is not configured on this server." };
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
      nextBackupAt: null,
      lastError: null,
      retryCount: 0,
    };

    const out = await executeColdBackupPush({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });

    if (!out.result.ok) {
      // Do not persist broken credentials on initial connect failure
      return { ok: false, error: out.result.error ?? "Could not connect GitHub backup." };
    }

    this.writeColdBackupRecord(out.record);
    this.cacheColdBackupDiff(out.result.commitSha, out.result.diff);
    if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);

    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({
      rev: snapshot.rev,
      leafRev: this.currentLeafRev(),
      leafChanged: false,
      actor,
      snapshot,
    });
    return { ok: true, status: snapshot.coldBackup, result: out.result, snapshot };
  }

  public async runColdBackupNow(
    userId: string,
    customMessage?: string | null,
  ): Promise<{ ok: boolean; result?: ColdBackupRunResult; snapshot?: UserLeafSnapshot; error?: string }> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec) return { ok: false, error: "GitHub backup is not connected." };
    const currentSource = this.ensureInitializedLeaf(userId);

    const out = await executeColdBackupPush({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      env: this.coldBackupEnv,
      nowMs: this.now(),
      customMessage,
      fetchImpl: this.fetchImpl,
    });

    this.writeColdBackupRecord(out.record);
    if (out.result.ok) {
      this.cacheColdBackupDiff(out.result.commitSha, out.result.diff);
    }
    if (out.retryAfterMs && this.setAlarmFn) {
      await Promise.resolve(this.setAlarmFn(this.now() + out.retryAfterMs)).catch(() => undefined);
    } else if (out.result.ok && this.deleteAlarmFn) {
      await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
    }

    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({
      rev: snapshot.rev,
      leafRev: this.currentLeafRev(),
      leafChanged: false,
      actor,
      snapshot,
    });
    return {
      ok: out.result.ok,
      result: out.result,
      snapshot,
      ...(out.result.error ? { error: out.result.error } : {}),
    };
  }

  public async getColdBackupHistory(
    limit = 25,
  ): Promise<{ ok: boolean; commits: ColdBackupCommit[]; error?: string }> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec) return { ok: true, commits: [] };

    const out = await fetchColdBackupHistory({
      record: rec,
      env: this.coldBackupEnv,
      nowMs: this.now(),
      limit,
      fetchImpl: this.fetchImpl,
    });
    if (out.record.encryptedToken !== rec.encryptedToken || out.record.tokenExpiresAt !== rec.tokenExpiresAt) {
      this.writeColdBackupRecord(out.record);
    }
    const cachedDiffs = out.ok ? this.listCachedColdBackupDiffs() : new Map<string, CompactDiffSummary>();
    const commits = out.commits.map((c) => {
      const diff = cachedDiffs.get(c.sha);
      return diff ? { ...c, diff } : c;
    });
    return {
      ok: out.ok,
      commits,
      ...(out.error ? { error: out.error } : {}),
    };
  }

  public async getColdBackupCommitDiff(
    sha: string,
    parentSha?: string | null,
  ): Promise<{ ok: boolean; sha: string; diff?: CompactDiffSummary; cached?: boolean; error?: string }> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec) return { ok: false, sha, error: "GitHub backup is not connected." };

    const cleanSha = sha.trim();
    if (!/^[0-9a-f]{7,40}$/i.test(cleanSha)) {
      return { ok: false, sha: cleanSha, error: "Invalid commit SHA." };
    }
    const cached = this.getCachedColdBackupDiff(cleanSha);
    if (cached) {
      return { ok: true, sha: cleanSha, diff: cached, cached: true };
    }

    const out = await fetchColdBackupCommitDiff({
      record: rec,
      sha: cleanSha,
      parentSha,
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });
    if (out.record.encryptedToken !== rec.encryptedToken || out.record.tokenExpiresAt !== rec.tokenExpiresAt) {
      this.writeColdBackupRecord(out.record);
    }
    if (out.ok && out.diff) {
      this.cacheColdBackupDiff(out.sha, out.diff);
    }
    return {
      ok: out.ok,
      sha: out.sha,
      ...(out.diff ? { diff: out.diff } : {}),
      ...(out.error ? { error: out.error } : {}),
    };
  }

  public async getColdBackupCommitSource(
    sha: string,
  ): Promise<{ ok: boolean; sha: string; source?: string; error?: string }> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec) return { ok: false, sha, error: "GitHub backup is not connected." };

    const cleanSha = sha.trim();
    if (!/^[0-9a-f]{7,40}$/i.test(cleanSha)) {
      return { ok: false, sha: cleanSha, error: "Invalid commit SHA." };
    }

    const out = await fetchColdBackupCommitSource({
      record: rec,
      sha: cleanSha,
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });
    if (out.record.encryptedToken !== rec.encryptedToken || out.record.tokenExpiresAt !== rec.tokenExpiresAt) {
      this.writeColdBackupRecord(out.record);
    }
    return {
      ok: out.ok,
      sha: out.sha,
      ...(out.ok ? { source: out.source } : {}),
      ...(out.error ? { error: out.error } : {}),
    };
  }

  public async restoreColdBackupCommit(
    userId: string,
    sha: string,
    originClientId?: string | null,
  ): Promise<{
    ok: boolean;
    sha: string;
    rev?: number;
    etag?: string;
    source?: string;
    snapshot?: UserLeafSnapshot;
    error?: string;
  }> {
    this.ensureSchema();
    const fetched = await this.getColdBackupCommitSource(sha);
    if (!fetched.ok || typeof fetched.source !== "string") {
      return { ok: false, sha: fetched.sha, error: fetched.error ?? "Could not load commit snapshot." };
    }
    if (!fetched.source.trim()) {
      return { ok: false, sha: fetched.sha, error: "Commit snapshot is empty." };
    }

    const currentSource = this.ensureInitializedLeaf(userId);
    const currentLeafRev = this.currentLeafRev();
    const prevDoc = this.getParsedDoc(currentSource);
    const prevEntryCount = countParsedEntries(prevDoc);

    const parsedNext = parseDocumentWasm(fetched.source);
    const hardErr = parsedNext.diagnostics.find((d) => d.severity === "error");
    if (hardErr) {
      return {
        ok: false,
        sha: fetched.sha,
        error: `Commit snapshot has .leaf syntax error on line ${hardErr.line}: ${hardErr.message}`,
      };
    }

    const entryCount = countParsedEntries(parsedNext);
    if (parsedNext.header.title?.trim()) {
      this.setMeta("library_name", parsedNext.header.title.trim().slice(0, 80));
    }
    if (parsedNext.header.by?.trim()) {
      this.setMeta("actor", parsedNext.header.by.trim());
    }

    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.maybePinPreShrinkBackup({
      prevRev: currentLeafRev,
      prevSource: currentSource,
      prevEntryCount,
      nextEntryCount: entryCount,
      actor,
      reason: "github-restore",
    });

    const nextRev = this.bumpRev();
    const nextLeafRev = this.bumpLeafRev();
    const opId = `gh-restore-${fetched.sha.slice(0, 7)}-${this.now()}`;

    this.setMeta("source", fetched.source);
    this.cacheParsedDoc(fetched.source, parsedNext);
    this.recordLeafRev(nextLeafRev, fetched.source);
    this.setMeta("last_direct_leaf_rev", String(nextRev));
    this.markColdBackupDirty();
    this.sql.exec(
      "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      opId,
      actor,
      "github-restore",
      JSON.stringify({ sha: fetched.sha, entryCount }),
      this.now(),
    );

    const snapshot = this.buildSnapshot(userId, parsedNext);
    this.broadcastFn({
      rev: nextRev,
      leafRev: nextLeafRev,
      leafChanged: true,
      actor,
      snapshot,
      originClientId: originClientId ?? null,
    });

    return {
      ok: true,
      sha: fetched.sha,
      rev: nextLeafRev,
      etag: formatLeafEtag(nextLeafRev),
      source: fetched.source,
      snapshot,
    };
  }

  public async disconnectColdBackup(userId: string): Promise<UserLeafSnapshot> {
    this.ensureSchema();
    this.writeColdBackupRecord(null);
    this.sql.exec("DELETE FROM cold_backup_diffs");
    if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({
      rev: snapshot.rev,
      leafRev: this.currentLeafRev(),
      leafChanged: false,
      actor,
      snapshot,
    });
    return snapshot;
  }

  /**
   * Cloudflare Durable Object `alarm()` handler — automatically commits any dirty
   * `.leaf` edits one-way from `UserLeafDO` to the user's configured GitHub backup repository.
   */
  public async handleAlarm(): Promise<ColdBackupRunResult | null> {
    this.ensureSchema();
    const rec = this.readColdBackupRecord();
    if (!rec || !rec.dirty) return null;
    const userId = this.getMeta("user_id") ?? "";
    const currentSource = this.ensureInitializedLeaf(userId);
    const out = await executeColdBackupPush({
      record: rec,
      localSource: currentSource,
      currentRev: this.currentRev(),
      env: this.coldBackupEnv,
      nowMs: this.now(),
      fetchImpl: this.fetchImpl,
    });

    this.writeColdBackupRecord(out.record);
    if (out.result.ok) {
      this.cacheColdBackupDiff(out.result.commitSha, out.result.diff);
    }
    if (out.retryAfterMs && this.setAlarmFn) {
      await Promise.resolve(this.setAlarmFn(this.now() + out.retryAfterMs)).catch(() => undefined);
    }
    const snapshot = this.buildSnapshot(userId);
    const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
    this.broadcastFn({
      rev: snapshot.rev,
      leafRev: this.currentLeafRev(),
      leafChanged: false,
      actor,
      snapshot,
    });
    return out.result;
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
   * enforces strict blame (`E003`/`E005`), parse validation, and catastrophic-shrink
   * protection, persists to SQLite, and broadcasts live.
   */
  public applyLeafSourceSync(input: {
    userId: string;
    opId: string;
    source: string;
    baseSource: string | null;
    kind?: string;
    originClientId?: string | null;
    allowShrink?: boolean;
  }): {
    ok: boolean;
    duplicate?: boolean;
    code?: string;
    status?: number;
    error?: string;
    previousCount?: number;
    incomingCount?: number;
    droppedCount?: number;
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

    if (!input.source.trim()) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: false,
        code: "EMPTY_SOURCE",
        status: 400,
        error: "Empty .leaf document.",
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: 0,
        snapshot: snap,
      };
    }

    if (new TextEncoder().encode(input.source).length > MAX_LEAF_BYTES) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: false,
        code: "PAYLOAD_TOO_LARGE",
        status: 413,
        error: "Payload exceeds 8 MB limit.",
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: 0,
        snapshot: snap,
      };
    }

    const parsedIncoming = parseDocumentWasm(input.source);
    const illegalAi = parsedIncoming.diagnostics.find((d) => d.code === "E003" || d.code === "E005");
    if (illegalAi) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: false,
        code: "STRICT_BLAME",
        status: 400,
        error: `Rejected by strict blame (${illegalAi.code}): ${illegalAi.message}`,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: 0,
        snapshot: snap,
      };
    }

    const syntaxError = parsedIncoming.diagnostics.find((d) => d.severity === "error");
    if (syntaxError) {
      const snap = this.buildSnapshot(input.userId);
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        status: 422,
        error: `Validation failed (${syntaxError.code}): ${syntaxError.message}`,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: 0,
        snapshot: snap,
      };
    }

    const prevDoc = this.getParsedDoc(currentSource);
    const prevEntryCount = countParsedEntries(prevDoc);

    // Server-side demo firewall: never allow an unanchored 2-way union (`baseSource === null`,
    // e.g. `forceUnion` on OAuth sign-in or a stale cached tab) to inject a built-in showcase
    // preset into a user's personal `study.leaf`.
    if (
      input.baseSource === null &&
      matchBuiltInPreset(input.source, hasSemanticLeafChangesWasm) !== null
    ) {
      const snap = this.buildSnapshot(input.userId, prevDoc);
      return {
        ok: true,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "unchanged",
        entryCount: prevEntryCount,
        snapshot: snap,
      };
    }

    const normSrc = (s: string) => s.replace(/\r\n/g, "\n").trim();
    const incomingNorm = normSrc(input.source);
    const currentNorm = normSrc(currentSource);
    const baseNorm = input.baseSource !== null ? normSrc(input.baseSource) : null;
    // On an unanchored 2-way union (`baseSource === null`), an established study (`prevEntryCount > 0`
    // or explicit non-default title) passes `currentSource` first (matching `importToUserLeaf` and
    // `appendFragment`) so the owner's `title`, `v11n`, `by`, and `date` headers are never overwritten.
    const preserveOwnerHeader =
      baseNorm === null &&
      (prevEntryCount > 0 ||
        (Boolean(prevDoc.header.title?.trim()) && prevDoc.header.title?.trim() !== "Personal"));
    const merged =
      incomingNorm === currentNorm
        ? {
            merged: currentSource,
            changed: false,
            strategy: "identical",
            stats: { keptLocal: 0, keptRemote: 0, respectedDeletions: 0 },
          }
        : baseNorm !== null && baseNorm === currentNorm
          ? {
              merged: input.source,
              changed: false,
              strategy: "fast-forward-local",
              stats: { keptLocal: 1, keptRemote: 0, respectedDeletions: 0 },
            }
          : baseNorm !== null && baseNorm === incomingNorm
            ? {
                merged: currentSource,
                changed: true,
                strategy: "fast-forward-remote",
                stats: { keptLocal: 0, keptRemote: 1, respectedDeletions: 0 },
              }
            : preserveOwnerHeader
              ? mergeLeafForSyncWasm(currentSource, input.source, null)
              : mergeLeafForSyncWasm(input.source, currentSource, input.baseSource);

    if (merged.strategy === "identical" || merged.strategy === "fast-forward-remote") {
      const snap = this.buildSnapshot(input.userId, prevDoc);
      return {
        ok: true,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "unchanged",
        entryCount: snap.highlights.length + snap.blocks.length + snap.reads.length,
        snapshot: snap,
      };
    }

    const nextSource = formatDocumentWasm(merged.merged);
    const parsedNext =
      nextSource === input.source
        ? parsedIncoming
        : nextSource === currentSource
          ? prevDoc
          : parseDocumentWasm(nextSource);

    // Ignore formatting-only syncs (tag swaps, block reordering, whitespace) from external clients
    // so they never bump rev, wake cold-backup alarms, or produce fruitless Git commits.
    if (!hasSemanticLeafChangesWasm(currentSource, nextSource)) {
      const snap = this.buildSnapshot(input.userId, prevDoc);
      return {
        ok: true,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "unchanged",
        entryCount: snap.highlights.length + snap.blocks.length + snap.reads.length,
        snapshot: snap,
      };
    }

    const prevLeafRev = this.currentLeafRev();
    const entryCount = countParsedEntries(parsedNext);
    if (isCatastrophicShrink(prevEntryCount, entryCount) && !input.allowShrink) {
      const droppedCount = prevEntryCount - entryCount;
      const pct = Math.round((droppedCount / prevEntryCount) * 100);
      const snap = this.buildSnapshot(input.userId, prevDoc);
      return {
        ok: false,
        code: "SHRINK_GUARD",
        status: 409,
        error: `Blocked catastrophic shrink: this sync would drop ${droppedCount} of ${prevEntryCount} study entries (${pct}%). Re-send with allowShrink=true if this large deletion is intentional.`,
        previousCount: prevEntryCount,
        incomingCount: entryCount,
        droppedCount,
        rev: snap.rev,
        source: snap.leafSource,
        strategy: "rejected",
        entryCount: prevEntryCount,
        snapshot: snap,
      };
    }

    if (parsedNext.header.title?.trim()) {
      this.setMeta("library_name", parsedNext.header.title.trim().slice(0, 80));
    }
    if (parsedNext.header.by?.trim()) {
      this.setMeta("actor", parsedNext.header.by.trim());
    }

    this.maybePinPreShrinkBackup({
      prevRev: prevLeafRev,
      prevSource: currentSource,
      prevEntryCount,
      nextEntryCount: entryCount,
      actor,
      reason: input.kind || "sync",
    });

    const rev = this.bumpRev();
    const leafRev = this.bumpLeafRev();
    this.setMeta("source", nextSource);
    this.cacheParsedDoc(nextSource, parsedNext);
    this.recordLeafRev(leafRev, nextSource);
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

    const snapshot = this.buildSnapshot(input.userId, parsedNext);
    this.broadcastFn({ rev, leafRev, leafChanged: true, actor, snapshot, originClientId: input.originClientId });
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
    error?: string;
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
    let changedLeaf = false;
    let changedAnything = false;

    let activeParsedDoc: WorkerParsedDoc | undefined;
    if (input.ops.length > 0) {
      const prevDoc = this.getParsedDoc(currentSource);
      const res = applyLeafMutations(currentSource, input.ops, { actor, todayIso, parsedDoc: prevDoc });
      if (res.error) {
        return {
          ok: false,
          error: res.error,
          rev,
          snapshot: this.buildSnapshot(input.userId, prevDoc),
          acceptedSidecar: 0,
        };
      }
      const parsedNext = res.source === currentSource ? prevDoc : parseDocumentWasm(res.source);
      if (res.changed) {
        const prevLeafRev = this.currentLeafRev();
        const prevEntryCount = countParsedEntries(prevDoc);
        const entryCount = countParsedEntries(parsedNext);
        this.maybePinPreShrinkBackup({
          prevRev: prevLeafRev,
          prevSource: currentSource,
          prevEntryCount,
          nextEntryCount: entryCount,
          actor,
          reason: "mutate",
        });
        this.setMeta("library_name", res.libraryName);
        rev = this.bumpRev();
        const leafRev = this.bumpLeafRev();
        this.setMeta("source", res.source);
        this.cacheParsedDoc(res.source, parsedNext);
        this.recordLeafRev(leafRev, res.source);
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
        activeParsedDoc = parsedNext;
        changedLeaf = true;
        changedAnything = true;
      } else {
        activeParsedDoc = prevDoc;
      }
    }

    let acceptedSidecar = 0;
    if (input.sidecarEvents && input.sidecarEvents.length > 0) {
      const sideRes = this.appendSidecarEventsInternal(input.sidecarEvents);
      acceptedSidecar = sideRes.accepted;
      rev = sideRes.lastRev;
      if (sideRes.accepted > 0) changedAnything = true;
    }

    const snapshot = this.buildSnapshot(input.userId, activeParsedDoc);
    if (changedAnything) {
      this.broadcastFn({
        rev: snapshot.rev,
        leafRev: this.currentLeafRev(),
        leafChanged: changedLeaf,
        actor,
        snapshot,
        originClientId: input.originClientId,
      });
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

    const existingMarks = indexVerifiedHumanMarks(this.getParsedDoc(currentSource));
    const { leafOps, sidecarEvents } = partitionLegacyV2Events(mergedEvents, {
      existingMarks,
      schedules: currentSnap.schedules,
    });
    let rev = this.currentRev();
    let changedLeaf = false;

    if (leafOps.length > 0) {
      const res = this.applyLeafOpsResilient(currentSource, leafOps, { actor, todayIso });
      if (hasSemanticLeafChangesWasm(currentSource, res.source)) {
        const parsedNext = parseDocumentWasm(res.source);
        this.setMeta("library_name", res.libraryName);
        rev = this.bumpRev();
        const leafRev = this.bumpLeafRev();
        const entryCount = countParsedEntries(parsedNext);
        this.setMeta("source", res.source);
        this.cacheParsedDoc(res.source, parsedNext);
        this.recordLeafRev(leafRev, res.source);
        this.markColdBackupDirty();
        this.sql.exec(
          "INSERT OR IGNORE INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          `v2-${fresh[0]!.id}`,
          actor,
          "v2-events",
          JSON.stringify({ opCount: leafOps.length, entryCount }),
          this.now(),
        );
        changedLeaf = true;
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
      this.broadcastFn({
        rev: snapshot.rev,
        leafRev: this.currentLeafRev(),
        leafChanged: changedLeaf,
        actor,
        snapshot,
      });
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
    //    Pass `currentSource` first so the owner's `title`/`by`/`v11n` headers are preserved.
    let rev = this.currentRev();
    let leafChanged = false;
    if (importedLeafSource.trim()) {
      const merged = mergeLeafForSyncWasm(currentSource, importedLeafSource, null);
      const nextSource = formatDocumentWasm(merged.merged);
      if (hasSemanticLeafChangesWasm(currentSource, nextSource)) {
        rev = this.bumpRev();
        const leafRev = this.bumpLeafRev();
        const entryCount = countParsedEntries(parseDocumentWasm(nextSource));
        this.setMeta("source", nextSource);
        this.recordLeafRev(leafRev, nextSource);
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
      this.broadcastFn({
        rev: snapshot.rev,
        leafRev: this.currentLeafRev(),
        leafChanged,
        actor,
        snapshot,
      });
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

  private touchTokenUsage(
    tokenId: string,
    existingLastUsedAt: number | null,
    existingDeviceLabel: string | null,
    userAgent: string | null,
    nowSec: number,
  ): void {
    const needsTime = existingLastUsedAt === null || nowSec - existingLastUsedAt >= TOKEN_TOUCH_THROTTLE_SEC;
    const derivedLabel = !existingDeviceLabel ? parseDeviceLabel(userAgent) : null;
    if (!needsTime && !derivedLabel) return;
    if (derivedLabel) {
      this.sql.exec(
        "UPDATE tokens SET last_used_at = ?1, device_label = COALESCE(device_label, ?2) WHERE id = ?3",
        needsTime ? nowSec : (existingLastUsedAt ?? nowSec),
        derivedLabel,
        tokenId,
      );
    } else {
      this.sql.exec("UPDATE tokens SET last_used_at = ?1 WHERE id = ?2", nowSec, tokenId);
    }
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
      .exec(
        "SELECT id, scopes, client_id, last_used_at, device_label FROM tokens WHERE secret_hash = ?1 AND expires_at > ?2",
        hash,
        nowSec,
      )
      .toArray()[0] as
      | { id: string; scopes: string; client_id: string | null; last_used_at: number | null; device_label: string | null }
      | undefined;
    if (!row) return null;
    const storedUser = this.getMeta("user_id");
    if (storedUser && storedUser !== parsed.userId) return null;
    this.touchTokenUsage(
      row.id,
      row.last_used_at == null ? null : Number(row.last_used_at),
      typeof row.device_label === "string" && row.device_label ? row.device_label : null,
      request.headers.get("user-agent"),
      nowSec,
    );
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
      const deviceLabel = sanitizeDeviceLabel(body.deviceLabel);
      const nowSec = Math.floor(this.now() / 1000);
      const id = `gr_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;

      this.ensureInitializedLeaf(userId, name);
      this.sql.exec(
        "DELETE FROM tokens WHERE expires_at <= ?1 AND (refresh_expires_at IS NULL OR refresh_expires_at <= ?2)",
        nowSec,
        nowSec,
      );
      this.sql.exec(
        `INSERT INTO tokens (id, secret_hash, scopes, client_id, created_at, expires_at, refresh_hash, refresh_expires_at, last_used_at, device_label)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
        id,
        secretHash,
        scopes,
        clientId,
        nowSec,
        nowSec + ttlSec,
        refreshHash,
        refreshTtlSec ? nowSec + refreshTtlSec : null,
        nowSec,
        deviceLabel,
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
      const deviceLabel = sanitizeDeviceLabel(body.deviceLabel);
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
        "UPDATE tokens SET secret_hash = ?1, expires_at = ?2, refresh_hash = ?3, refresh_expires_at = ?4, last_used_at = ?5, device_label = COALESCE(?6, device_label) WHERE id = ?7",
        nextSecretHash,
        nowSec + ttlSec,
        nextRefreshHash,
        nowSec + refreshTtlSec,
        nowSec,
        deviceLabel,
        row.id,
      );
      return jsonResp({ id: row.id, scopes: row.scopes, library: this.libraryMeta(userId) });
    }

    if (url.pathname === "/_internal/verify") {
      const secretHash = String(body.secretHash ?? "");
      const nowSec = Math.floor(this.now() / 1000);
      const row = this.sql
        .exec("SELECT id, scopes, client_id, last_used_at FROM tokens WHERE secret_hash = ?1 AND expires_at > ?2", secretHash, nowSec)
        .toArray()[0] as { id: string; scopes: string; client_id: string | null; last_used_at: number | null } | undefined;
      if (!row) return jsonResp({ error: "unauthorized" }, 401);
      this.touchTokenUsage(
        row.id,
        row.last_used_at == null ? null : Number(row.last_used_at),
        "present",
        null,
        nowSec,
      );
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
      const clientId = typeof body.clientId === "string" && body.clientId ? body.clientId : null;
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
      if (clientId) {
        for (const r of this.sql.exec("SELECT id FROM tokens WHERE client_id = ?1", clientId).toArray()) {
          if (typeof r.id === "string") ids.push(r.id);
        }
        this.sql.exec("DELETE FROM tokens WHERE client_id = ?1", clientId);
      }
      for (const id of ids) this.closeWsFn(id);
      return jsonResp({ revoked: true, count: ids.length });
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

    // Public capability-token Live Space `.leaf` feed (`GET/HEAD /live/lf1.<userId>.<secret>[.leaf]`)
    if (url.pathname.startsWith("/live/")) {
      return this.handlePublicLiveShare(request, url);
    }

    // Capability-token Email-to-.leaf ingest endpoints (`/v1/ingest/email/*`)
    if (url.pathname.startsWith("/v1/ingest/email/")) {
      return this.handleEmailIngest(request, url);
    }

    const isWs =
      url.pathname === "/api/me/ws" ||
      url.pathname === "/v2/ws" ||
      (url.pathname === "/v1/leaf" && (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket");
    const auth = await this.authenticate(request, isWs);
    if (!auth) return withRequestCors(jsonResp({ error: "unauthorized" }, 401), request);

    const res = await this.dispatchAuthenticated(request, url, auth.userId, auth.token);
    return withRequestCors(res, request);
  }

  private async handlePublicLiveShare(request: Request, url: URL): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { ...CORS_HEADERS, allow: "GET, HEAD, OPTIONS", "x-robots-tag": "noindex, nofollow" },
      });
    }
    const rawSeg = decodeURIComponent(url.pathname.slice("/live/".length));
    const parsed = parseLiveShareToken(rawSeg);
    if (!parsed) {
      return new Response("Live Space not found.", {
        status: 404,
        headers: { ...CORS_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
      });
    }
    const secretHash = await sha256Hex(parsed.secret);
    const row = this.sql
      .exec(
        "SELECT id, title, scope_kind, scope_ref, created_at FROM live_shares WHERE secret_hash = ?1",
        secretHash,
      )
      .toArray()[0] as
      | { id: string; title: string; scope_kind: string; scope_ref: string; created_at: number }
      | undefined;
    if (!row) {
      return new Response("Live Space not found or revoked.", {
        status: 404,
        headers: { ...CORS_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
      });
    }

    const { source } = this.ensureCurrentRevCached(parsed.userId);
    const scopeKind =
      row.scope_kind === "chapter" || row.scope_kind === "book" || row.scope_kind === "query"
        ? row.scope_kind
        : "full";
    const sliced = sliceLeafForShareWasm(source, {
      scopeKind,
      scopeRef: row.scope_ref,
      titleOverride: row.title,
      allowEmpty: true,
    });
    if (!sliced.ok) {
      return new Response(sliced.error ?? "Unable to render Live Space.", {
        status: 500,
        headers: { ...CORS_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
      });
    }

    // Hash the sliced `.leaf` payload rather than owner's private `leafRev` so unrelated private
    // edits never alter the public ETag and followers receive 304 Not Modified cleanly.
    const contentHash = (await sha256Hex(sliced.leafSource)).slice(0, 16);
    const etag = `"lf-${contentHash}"`;
    const safeStem =
      sliced.title
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64) || "live-space";
    const baseHeaders: Record<string, string> = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, HEAD, OPTIONS",
      "access-control-allow-headers": "if-none-match, accept",
      "access-control-expose-headers": "etag, x-interleaf-title, x-interleaf-author, x-interleaf-artifacts",
      etag,
      "cache-control": "public, max-age=60, stale-while-revalidate=300",
      "x-robots-tag": "noindex, nofollow",
      "x-interleaf-title": encodeURIComponent(sliced.title),
      "x-interleaf-author": encodeURIComponent(sliced.author),
      "x-interleaf-artifacts": String(sliced.artifactCount),
      vary: "Accept",
    };

    const inm = request.headers.get("if-none-match");
    if (
      inm &&
      inm
        .split(",")
        .some((t) => {
          const clean = t.trim();
          return clean === "*" || clean === etag || clean === `W/${etag}`;
        })
    ) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    const bytes = new TextEncoder().encode(sliced.leafSource);
    return new Response(method === "HEAD" ? null : sliced.leafSource, {
      status: 200,
      headers: {
        ...baseHeaders,
        "content-type": "text/plain; charset=utf-8",
        "content-length": String(bytes.byteLength),
        "content-disposition": `inline; filename="${safeStem}.leaf"`,
      },
    });
  }

  /**
   * Shared additive `.leaf` fragment merge used by both `PATCH /v1/leaf` and `POST /v1/ingest/email/push`.
   * Enforces idempotency, Rust WASM proposal validation (`leaf:propose`), semantic diffing, and WS broadcast.
   */
  private applyLeafFragmentPatch(opts: {
    userId: string;
    rawFragment: string;
    fullWrite: boolean;
    allowImplicitByHeader: boolean;
    idempotencyKey: string | null;
    opKind: string;
    originClientId: string | null;
    wantPlain: boolean;
  }): Response {
    const { rev: currentLeafRev, source: currentSource } = this.ensureCurrentRevCached(opts.userId);
    if (opts.idempotencyKey) {
      const dup = this.sql.exec("SELECT seq FROM leaf_ops WHERE op_id = ?1", opts.idempotencyKey).toArray();
      if (dup.length > 0) {
        if (opts.wantPlain) {
          return new Response(currentSource, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "content-type": "text/plain; charset=utf-8",
              etag: formatLeafEtag(currentLeafRev),
              "x-leaf-strategy": "duplicate",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        }
        return jsonResp(
          { ok: true, rev: currentLeafRev, changed: false, duplicate: true, added: 0, strategy: "duplicate" },
          200,
          { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "duplicate" },
        );
      }
    }

    if (!opts.rawFragment.trim()) return jsonResp({ ok: false, error: "Empty .leaf fragment." }, 400);
    if (new TextEncoder().encode(opts.rawFragment).length > MAX_LEAF_BYTES) {
      return jsonResp({ ok: false, error: "Payload exceeds 8 MB limit." }, 413);
    }

    const rawOwnerActor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), opts.userId);
    const ownerActor = formatActorWasm(rawOwnerActor) || "human:reader";
    const fragment =
      opts.allowImplicitByHeader && !hasTopLevelByHeader(opts.rawFragment)
        ? `by ${ownerActor}\n\n${opts.rawFragment}`
        : opts.rawFragment;

    let parsedFragment: WorkerParsedDoc | null = null;
    if (!opts.fullWrite) {
      const check = validateProposalWasm(fragment);
      if (!check.ok) {
        if (check.kind === "forbidden_actor") {
          return jsonResp({ ok: false, error: "insufficient_scope", detail: check.error }, 403);
        }
        return jsonResp(
          {
            ok: false,
            error: check.error ?? "Proposal validation failed.",
            diagnostics: check.diagnostics,
          },
          422,
        );
      }
    } else {
      parsedFragment = parseDocumentWasm(fragment);
      const errors = parsedFragment.diagnostics.filter((d) => d.severity === "error");
      if (errors.length > 0) {
        return jsonResp(
          {
            ok: false,
            error: `Validation failed (${errors[0]!.code}): ${errors[0]!.message}`,
            diagnostics: parsedFragment.diagnostics,
          },
          422,
        );
      }
    }

    // Pass `currentSource` first so the owner's header (`title`, `v11n`, `by`, `date`) is never overwritten.
    const merged = mergeLeafForSyncWasm(currentSource, fragment, null);
    const nextSource = formatDocumentWasm(merged.merged);
    const prevDoc = this.getParsedDoc(currentSource);
    const parsedNext = nextSource === currentSource ? prevDoc : parseDocumentWasm(nextSource);
    if (!hasSemanticLeafChangesWasm(currentSource, nextSource)) {
      if (opts.idempotencyKey) {
        this.sql.exec(
          "INSERT OR IGNORE INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          opts.idempotencyKey,
          ownerActor,
          opts.opKind,
          JSON.stringify({ strategy: "unchanged", added: 0 }),
          this.now(),
        );
      }
      if (opts.wantPlain) {
        return new Response(currentSource, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "text/plain; charset=utf-8",
            etag: formatLeafEtag(currentLeafRev),
            "x-leaf-strategy": "unchanged",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }
      return jsonResp(
        { ok: true, rev: currentLeafRev, changed: false, duplicate: false, added: 0, strategy: "unchanged" },
        200,
        { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "unchanged" },
      );
    }

    const nextRev = this.bumpRev();
    const nextLeafRev = this.bumpLeafRev();
    const entryCount = countParsedEntries(parsedNext);
    const actor = (parsedFragment ?? parseDocumentWasm(fragment)).header.by?.trim() || ownerActor;
    const opId = opts.idempotencyKey || `${opts.opKind}-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;

    this.setMeta("source", nextSource);
    this.cacheParsedDoc(nextSource, parsedNext);
    this.recordLeafRev(nextLeafRev, nextSource);
    this.setMeta("last_direct_leaf_rev", String(nextRev));
    this.markColdBackupDirty();
    this.sql.exec(
      "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      opId,
      actor,
      opts.opKind,
      JSON.stringify({ strategy: merged.strategy, added: merged.stats.keptRemote, entryCount }),
      this.now(),
    );

    const snapshot = this.buildSnapshot(opts.userId, parsedNext);
    this.broadcastFn({
      rev: nextRev,
      leafRev: nextLeafRev,
      leafChanged: true,
      actor,
      snapshot,
      originClientId: opts.originClientId,
    });
    if (opts.wantPlain) {
      return new Response(nextSource, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "text/plain; charset=utf-8",
          etag: formatLeafEtag(nextLeafRev),
          "x-leaf-strategy": merged.strategy,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }
    return jsonResp(
      {
        ok: true,
        rev: nextLeafRev,
        changed: true,
        duplicate: false,
        added: merged.stats.keptRemote,
        strategy: merged.strategy,
      },
      200,
      { etag: formatLeafEtag(nextLeafRev), "x-leaf-strategy": merged.strategy },
    );
  }

  private async handleEmailIngest(request: Request, url: URL): Promise<Response> {
    const method = request.method.toUpperCase();
    const parsed = parseEmailIngestToken(request.headers.get("x-interleaf-ingest-token"));
    if (!parsed) {
      return jsonResp({ ok: false, error: "Invalid or missing email ingest token." }, 401);
    }
    const storedHash = this.getMeta(EMAIL_INGEST_HASH_KEY);
    if (!storedHash || !timingSafeEqualStr(await sha256Hex(parsed.secret), storedHash)) {
      return jsonResp({ ok: false, error: "Invalid or revoked email ingest address." }, 401);
    }

    const subPath = url.pathname.slice("/v1/ingest/email/".length).replace(/\/+$/, "");
    if (subPath === "resolve" && method === "GET") {
      this.ensureCurrentRevCached(parsed.userId);
      const rawActor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), parsed.userId);
      return jsonResp({ ok: true, userId: parsed.userId, actor: formatActorWasm(rawActor) || "human:reader" });
    }

    if (subPath === "push" && method === "POST") {
      let subjectHeader = request.headers.get("x-interleaf-email-subject") ?? "";
      try {
        subjectHeader = decodeURIComponent(subjectHeader);
      } catch {
        // keep raw header value
      }
      const res = await this.applyLeafFragmentPatch({
        userId: parsed.userId,
        rawFragment: await request.text(),
        fullWrite: false,
        allowImplicitByHeader: true,
        idempotencyKey: request.headers.get("idempotency-key")?.trim() || null,
        opKind: "email-ingest",
        originClientId: "email-ingest",
        wantPlain: false,
      });
      try {
        const body = (await res.clone().json().catch(() => null)) as {
          ok?: boolean;
          duplicate?: boolean;
          added?: number;
          error?: string;
        } | null;
        if (res.ok && body?.ok) {
          this.recordEmailIngestEvent({
            status: body.duplicate ? "duplicate" : "ingested",
            subject: subjectHeader,
            added: body.added ?? 0,
            detail: null,
          });
        } else if (!res.ok) {
          this.recordEmailIngestEvent({
            status: "error",
            subject: subjectHeader,
            added: 0,
            detail: body?.error ?? `Push rejected (${res.status}).`,
          });
        }
      } catch {
        // never fail ingest push on activity logging
      }
      return res;
    }

    if (subPath === "event" && method === "POST") {
      const payload = (await request.json().catch(() => null)) as {
        status?: unknown;
        subject?: unknown;
        detail?: unknown;
      } | null;
      const rawStatus = typeof payload?.status === "string" ? payload.status : "";
      if (
        rawStatus !== "skipped" &&
        rawStatus !== "unsupported" &&
        rawStatus !== "rate_limited" &&
        rawStatus !== "error"
      ) {
        return jsonResp({ ok: false, error: "Invalid email ingest event status." }, 400);
      }
      this.recordEmailIngestEvent({
        status: rawStatus,
        subject: typeof payload?.subject === "string" ? payload.subject : "",
        added: 0,
        detail: typeof payload?.detail === "string" ? payload.detail : null,
      });
      return jsonResp({ ok: true });
    }

    return jsonResp({ ok: false, error: "not found" }, 404);
  }

  private async handleV1Leaf(
    request: Request,
    url: URL,
    userId: string,
    token: TokenAuth,
  ): Promise<Response> {
    const method = request.method.toUpperCase();

    if (method === "GET" && (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      if (!this.acceptWsFn) return jsonResp({ error: "websocket upgrade unsupported" }, 426);
      const clientId = url.searchParams.get("clientId") || `c_${b64uEncode(crypto.getRandomValues(new Uint8Array(6)))}`;
      const snap = this.buildSnapshot(userId);
      return this.acceptWsFn(
        request,
        { tokenId: token.id, userId, clientId, protocol: "interleaf-poke-v1", scopes: token.scopes },
        snap,
      );
    }

    if (method === "GET" || method === "HEAD") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const { rev: leafRev, source } = this.ensureCurrentRevCached(userId);
      const etag = formatLeafEtag(leafRev);
      const scopesHdr = token.scopes.join(" ");
      if (ifNoneMatchMatches(request.headers.get("if-none-match"), leafRev)) {
        return new Response(null, {
          status: 304,
          headers: {
            ...CORS_HEADERS,
            etag,
            "x-leaf-scopes": scopesHdr,
            vary: "Accept",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }

      if (url.searchParams.has("q")) {
        const q = (url.searchParams.get("q") ?? "").trim();
        if (!q) return jsonResp({ ok: false, error: "Query parameter 'q' cannot be empty." }, 400, { etag, vary: "Accept" });
        const result = evaluateQueryWasm(source, q) as { ok?: boolean; error?: string };
        const status = result.ok === false ? 400 : 200;
        if (method === "HEAD") {
          return new Response(null, {
            status,
            headers: {
              ...CORS_HEADERS,
              "content-type": "application/json; charset=utf-8",
              etag,
              vary: "Accept",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        }
        return jsonResp(result, status, { etag, vary: "Accept" });
      }

      const formatKind = negotiateLeafAccept(request.headers.get("accept"));
      if (formatKind === "json") {
        const parsed = this.getParsedDoc(source);
        const bodyText = JSON.stringify({ rev: leafRev, ...parsed });
        const byteLen = new TextEncoder().encode(bodyText).length;
        return new Response(method === "HEAD" ? null : bodyText, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "application/json; charset=utf-8",
            "content-length": String(byteLen),
            etag,
            "x-leaf-scopes": scopesHdr,
            vary: "Accept",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }

      if (formatKind === "markdown") {
        const wikilinks = url.searchParams.get("wikilinks") === "1";
        const md = exportMarkdownWasm(source, wikilinks);
        const byteLen = new TextEncoder().encode(md).length;
        return new Response(method === "HEAD" ? null : md, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "text/markdown; charset=utf-8",
            "content-length": String(byteLen),
            etag,
            "x-leaf-scopes": scopesHdr,
            vary: "Accept",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }

      const wantCanonical = url.searchParams.get("canonical") === "1";
      const text = wantCanonical ? canonicalizeDocumentWasm(source) : source;
      const byteLen = new TextEncoder().encode(text).length;
      return new Response(method === "HEAD" ? null : text, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "text/plain; charset=utf-8",
          "content-length": String(byteLen),
          etag,
          "x-leaf-scopes": scopesHdr,
          vary: "Accept",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }

    if (method === "PATCH") {
      const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
      const isJsonOps = contentType.includes("application/json");
      const wantPlain = wantsPlainTextResponse(request.headers.get("accept"));
      const idempotencyKey = request.headers.get("idempotency-key")?.trim() || null;

      if (isJsonOps) {
        const rawBody = await request.text();
        if (new TextEncoder().encode(rawBody).length > MAX_LEAF_BYTES) {
          return jsonResp({ ok: false, error: "Payload exceeds 8 MB limit." }, 413);
        }
        let body: { ops?: unknown } | null = null;
        try {
          body = JSON.parse(rawBody) as { ops?: unknown };
        } catch {
          return jsonResp({ ok: false, error: "Request body must be valid JSON." }, 400);
        }
        if (!body || !Array.isArray(body.ops) || body.ops.length === 0) {
          return jsonResp({ ok: false, error: "JSON PATCH /v1/leaf requires a non-empty 'ops' array." }, 400);
        }
        const ops = body.ops as LeafMutationOp[];
        for (const op of ops) {
          if (!op || typeof op !== "object" || typeof op.op !== "string") {
            return jsonResp({ ok: false, error: "Each item in 'ops' must be an object with a string 'op' field." }, 422);
          }
          if (!opAllowedByScopes(token.scopes, op)) {
            return jsonResp(
              {
                ok: false,
                error: "insufficient_scope",
                detail: `Token lacks write scope for structured op '${op.op}'. Use Content-Type: text/plain for leaf:propose fragments.`,
              },
              403,
            );
          }
        }

        const { rev: currentLeafRev, source: currentSource } = this.ensureCurrentRevCached(userId);
        if (idempotencyKey) {
          const dup = this.sql.exec("SELECT seq FROM leaf_ops WHERE op_id = ?1", idempotencyKey).toArray();
          if (dup.length > 0) {
            if (wantPlain) {
              return new Response(currentSource, {
                status: 200,
                headers: {
                  ...CORS_HEADERS,
                  "content-type": "text/plain; charset=utf-8",
                  etag: formatLeafEtag(currentLeafRev),
                  "x-leaf-strategy": "duplicate",
                  "cache-control": "no-store",
                  "referrer-policy": "no-referrer",
                },
              });
            }
            return jsonResp(
              { ok: true, rev: currentLeafRev, changed: false, duplicate: true, added: 0, strategy: "duplicate" },
              200,
              { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "duplicate" },
            );
          }
        }

        const ifMatch = request.headers.get("if-match")?.trim() || null;
        if (ifMatch && ifMatch !== "*") {
          const expectedRev = parseEtagRev(ifMatch);
          if (expectedRev === null || expectedRev !== currentLeafRev) {
            if (wantPlain) {
              return new Response(currentSource, {
                status: 412,
                headers: {
                  ...CORS_HEADERS,
                  "content-type": "text/plain; charset=utf-8",
                  etag: formatLeafEtag(currentLeafRev),
                  "cache-control": "no-store",
                  "referrer-policy": "no-referrer",
                },
              });
            }
            return jsonResp(
              {
                ok: false,
                code: "STALE_ETAG",
                error: "Remote .leaf file changed since your last read. Refresh and retry.",
                rev: currentLeafRev,
              },
              412,
              { etag: formatLeafEtag(currentLeafRev) },
            );
          }
        }

        const ownerActor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
        const todayIso = new Date(this.now()).toISOString().slice(0, 10);
        const prevDoc = this.getParsedDoc(currentSource);
        const res = applyLeafMutations(currentSource, ops, {
          actor: ownerActor,
          todayIso,
          parsedDoc: prevDoc,
        });
        if (res.error) {
          return jsonResp({ ok: false, error: res.error }, 422);
        }
        if (!res.changed) {
          if (wantPlain) {
            return new Response(currentSource, {
              status: 200,
              headers: {
                ...CORS_HEADERS,
                "content-type": "text/plain; charset=utf-8",
                etag: formatLeafEtag(currentLeafRev),
                "x-leaf-strategy": "unchanged",
                "cache-control": "no-store",
                "referrer-policy": "no-referrer",
              },
            });
          }
          return jsonResp(
            { ok: true, rev: currentLeafRev, changed: false, added: 0, strategy: "unchanged" },
            200,
            { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "unchanged" },
          );
        }

        const parsedNext = res.source === currentSource ? prevDoc : parseDocumentWasm(res.source);
        const nextRev = this.bumpRev();
        const nextLeafRev = this.bumpLeafRev();
        const entryCount = countParsedEntries(parsedNext);
        const opId = idempotencyKey || `v1-patch-ops-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;

        if (res.libraryName) {
          this.setMeta("library_name", res.libraryName);
        }
        this.setMeta("source", res.source);
        this.cacheParsedDoc(res.source, parsedNext);
        this.recordLeafRev(nextLeafRev, res.source);
        this.setMeta("last_direct_leaf_rev", String(nextRev));
        this.markColdBackupDirty();
        this.sql.exec(
          "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          opId,
          ownerActor,
          "v1-patch-ops",
          JSON.stringify({ strategy: "ops", opCount: ops.length, entryCount }),
          this.now(),
        );

        const snapshot = this.buildSnapshot(userId, parsedNext);
        this.broadcastFn({
          rev: nextRev,
          leafRev: nextLeafRev,
          leafChanged: true,
          actor: ownerActor,
          snapshot,
          originClientId: token.clientId,
        });
        if (wantPlain) {
          return new Response(res.source, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "content-type": "text/plain; charset=utf-8",
              etag: formatLeafEtag(nextLeafRev),
              "x-leaf-strategy": "ops",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        }
        return jsonResp(
          {
            ok: true,
            rev: nextLeafRev,
            changed: true,
            added: 0,
            applied: ops.length,
            strategy: "ops",
          },
          200,
          { etag: formatLeafEtag(nextLeafRev), "x-leaf-strategy": "ops" },
        );
      }

      if (!hasLeafProposeScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const rawFragment = await request.text();
      const fullWrite = hasLeafWriteScope(token.scopes);
      return this.applyLeafFragmentPatch({
        userId,
        rawFragment,
        fullWrite,
        allowImplicitByHeader: fullWrite,
        idempotencyKey,
        opKind: fullWrite ? "v1-patch" : "v1-propose",
        originClientId: token.clientId,
        wantPlain,
      });
    }

    if (method === "PUT") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const ifMatch = request.headers.get("if-match");
      if (!ifMatch || !ifMatch.trim()) {
        return jsonResp(
          {
            ok: false,
            error: "If-Match header with current ETag is required on PUT /v1/leaf. Fetch GET /v1/leaf first, or use PATCH /v1/leaf for additive merges.",
          },
          428,
        );
      }

      const { rev: currentLeafRev, source: currentSource } = this.ensureCurrentRevCached(userId);
      const wantPlain = wantsPlainTextResponse(request.headers.get("accept"));
      const idempotencyKey = request.headers.get("idempotency-key")?.trim() || null;
      if (idempotencyKey) {
        const dup = this.sql.exec("SELECT seq FROM leaf_ops WHERE op_id = ?1", idempotencyKey).toArray();
        if (dup.length > 0) {
          if (wantPlain) {
            return new Response(currentSource, {
              status: 200,
              headers: {
                ...CORS_HEADERS,
                "content-type": "text/plain; charset=utf-8",
                etag: formatLeafEtag(currentLeafRev),
                "x-leaf-strategy": "duplicate",
                "cache-control": "no-store",
                "referrer-policy": "no-referrer",
              },
            });
          }
          return jsonResp(
            { ok: true, rev: currentLeafRev, changed: false, duplicate: true, merged: false, strategy: "duplicate" },
            200,
            { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "duplicate" },
          );
        }
      }

      const incoming = await request.text();
      if (!incoming.trim()) return jsonResp({ ok: false, error: "Empty .leaf document." }, 400);
      if (new TextEncoder().encode(incoming).length > MAX_LEAF_BYTES) {
        return jsonResp({ ok: false, error: "Payload exceeds 8 MB limit." }, 413);
      }

      const parsedIncoming = parseDocumentWasm(incoming);
      const errors = parsedIncoming.diagnostics.filter((d) => d.severity === "error");
      if (errors.length > 0) {
        return jsonResp(
          {
            ok: false,
            error: `Validation failed (${errors[0]!.code}): ${errors[0]!.message}`,
            diagnostics: parsedIncoming.diagnostics,
          },
          422,
        );
      }

      const baseRev = parseEtagRev(ifMatch);
      const serverMerged = baseRev !== currentLeafRev;
      let nextSource: string;
      let strategy: string;
      if (!serverMerged) {
        nextSource = formatDocumentWasm(incoming);
        strategy = "fast-forward";
      } else {
        const baseSource = baseRev !== null ? this.getLeafRevSource(baseRev) : null;
        if (baseSource === null) {
          return new Response(currentSource, {
            status: 412,
            headers: {
              ...CORS_HEADERS,
              "content-type": "text/plain; charset=utf-8",
              etag: formatLeafEtag(currentLeafRev),
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        }
        const merged = mergeLeafForSyncWasm(incoming, currentSource, baseSource);
        nextSource = formatDocumentWasm(merged.merged);
        strategy = merged.strategy;
      }

      const prevDoc = this.getParsedDoc(currentSource);
      const parsedNext =
        nextSource === incoming
          ? parsedIncoming
          : nextSource === currentSource
            ? prevDoc
            : parseDocumentWasm(nextSource);

      if (!hasSemanticLeafChangesWasm(currentSource, nextSource)) {
        if (wantPlain) {
          return new Response(currentSource, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "content-type": "text/plain; charset=utf-8",
              etag: formatLeafEtag(currentLeafRev),
              "x-leaf-strategy": "unchanged",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        }
        return jsonResp(
          {
            ok: true,
            rev: currentLeafRev,
            changed: false,
            merged: serverMerged,
            strategy: "unchanged",
            ...(serverMerged ? { source: currentSource } : {}),
          },
          200,
          { etag: formatLeafEtag(currentLeafRev), "x-leaf-strategy": "unchanged" },
        );
      }

      const prevEntryCount = countParsedEntries(prevDoc);
      const entryCount = countParsedEntries(parsedNext);
      const allowShrink = /^(?:1|true|yes)$/i.test(
        (request.headers.get("x-leaf-allow-shrink") ?? "").trim(),
      );
      if (isCatastrophicShrink(prevEntryCount, entryCount) && !allowShrink) {
        const droppedCount = prevEntryCount - entryCount;
        const pct = Math.round((droppedCount / prevEntryCount) * 100);
        return jsonResp(
          {
            ok: false,
            code: "SHRINK_GUARD",
            error: `Blocked catastrophic shrink: this PUT would drop ${droppedCount} of ${prevEntryCount} study entries (${pct}%). Re-send with header 'X-Leaf-Allow-Shrink: true' (or 'leaf push --force') if this large deletion is intentional.`,
            previousCount: prevEntryCount,
            incomingCount: entryCount,
            droppedCount,
            rev: currentLeafRev,
          },
          409,
          { etag: formatLeafEtag(currentLeafRev) },
        );
      }

      if (parsedNext.header.title?.trim()) {
        this.setMeta("library_name", parsedNext.header.title.trim().slice(0, 80));
      }
      if (parsedNext.header.by?.trim()) {
        this.setMeta("actor", parsedNext.header.by.trim());
      }

      const actor = this.getMeta("actor") || userActorFromName(this.getMeta("library_name"), userId);
      this.maybePinPreShrinkBackup({
        prevRev: currentLeafRev,
        prevSource: currentSource,
        prevEntryCount,
        nextEntryCount: entryCount,
        actor,
        reason: "v1-put",
      });

      const nextRev = this.bumpRev();
      const nextLeafRev = this.bumpLeafRev();
      const opId = idempotencyKey || `v1-put-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;

      this.setMeta("source", nextSource);
      this.cacheParsedDoc(nextSource, parsedNext);
      this.recordLeafRev(nextLeafRev, nextSource);
      this.setMeta("last_direct_leaf_rev", String(nextRev));
      this.markColdBackupDirty();
      this.sql.exec(
        "INSERT INTO leaf_ops (op_id, actor, kind, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        opId,
        actor,
        "v1-put",
        JSON.stringify({ strategy, entryCount }),
        this.now(),
      );

      const snapshot = this.buildSnapshot(userId, parsedNext);
      this.broadcastFn({
        rev: nextRev,
        leafRev: nextLeafRev,
        leafChanged: true,
        actor,
        snapshot,
        originClientId: token.clientId,
      });
      if (wantPlain) {
        return new Response(nextSource, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "text/plain; charset=utf-8",
            etag: formatLeafEtag(nextLeafRev),
            "x-leaf-strategy": strategy,
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }
      return jsonResp(
        {
          ok: true,
          rev: nextLeafRev,
          changed: true,
          merged: serverMerged,
          strategy,
          ...(serverMerged ? { source: nextSource } : {}),
        },
        200,
        { etag: formatLeafEtag(nextLeafRev), "x-leaf-strategy": strategy },
      );
    }

    return jsonResp(
      { error: "method not allowed" },
      405,
      { allow: "GET, HEAD, PATCH, PUT, OPTIONS" },
    );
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

    // 0. Public minimal `.leaf` client API (`/v1/leaf`)
    if (path === "/v1/leaf") {
      return this.handleV1Leaf(request, url, userId, token);
    }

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
        allowShrink?: boolean;
      } | null;
      if (!body || typeof body.source !== "string") {
        return jsonResp({ error: "Missing 'source' string." }, 400);
      }
      const allowShrink =
        body.allowShrink === true ||
        /^(?:1|true|yes)$/i.test((request.headers.get("x-leaf-allow-shrink") ?? "").trim());
      const res = this.applyLeafSourceSync({
        userId,
        opId: typeof body.opId === "string" ? body.opId : `http-${this.now()}`,
        source: body.source,
        baseSource: typeof body.baseSource === "string" ? body.baseSource : null,
        originClientId: typeof body.clientId === "string" ? body.clientId : null,
        allowShrink,
      });
      return jsonResp(res, res.ok ? 200 : (res.status ?? 400));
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
      return jsonResp(res, res.ok ? 200 : 422);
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

    // 12. Connected OAuth grants & Personal Access Tokens (`GET/POST/DELETE /api/me/grants` and `/v2/grants`)
    if ((path === "/api/me/grants/self" || path === "/v2/grants/self") && method === "DELETE") {
      this.sql.exec("DELETE FROM tokens WHERE id = ?1", token.id);
      this.closeWsFn(token.id);
      return jsonResp({ revoked: true });
    }

    const canManageIntegrations = isOwner || isFirstPartyPatManagerClient(token.clientId);

    if ((path === "/api/me/grants" || path === "/v2/grants") && method === "POST") {
      if (!canManageIntegrations) return jsonResp({ error: "owner or first-party session required" }, 403);
      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
        scopes?: unknown;
        scope?: unknown;
        ttlDays?: unknown;
      } | null;
      if (!body) return jsonResp({ error: "body must be JSON" }, 400);
      const name = sanitizePatName(body.name);
      if (!name) return jsonResp({ error: "Missing token 'name' (1-60 characters)." }, 400);
      const scopes = parseScopes(body.scopes ?? body.scope ?? ["leaf:read"]);
      if (!scopes) return jsonResp({ error: "One or more requested scopes are invalid." }, 400);
      if (!grantCoversRequestedScopes(token.scopes, scopes)) {
        return jsonResp({ error: "Requested scopes exceed the current session." }, 403);
      }
      const rawDays = typeof body.ttlDays === "number" && Number.isFinite(body.ttlDays) ? Math.trunc(body.ttlDays) : 365;
      const ttlDays = Math.min(365, Math.max(1, rawDays));
      const ttlSec = ttlDays * 86_400;
      const nowSec = Math.floor(this.now() / 1000);
      const id = `gr_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
      const pat = makeToken(userId);
      const secretHash = await sha256Hex(pat.secret);
      const clientId = `pat:${name}`;

      this.ensureInitializedLeaf(userId);
      this.sql.exec(
        "DELETE FROM tokens WHERE expires_at <= ?1 AND (refresh_expires_at IS NULL OR refresh_expires_at <= ?2)",
        nowSec,
        nowSec,
      );
      this.sql.exec(
        `INSERT INTO tokens (id, secret_hash, scopes, client_id, created_at, expires_at, refresh_hash, refresh_expires_at, last_used_at, device_label)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, NULL, NULL)`,
        id,
        secretHash,
        scopes.join(" "),
        clientId,
        nowSec,
        nowSec + ttlSec,
      );
      return jsonResp(
        {
          id,
          token: pat.raw,
          clientId,
          kind: "api_key",
          scopes,
          createdAt: nowSec,
          expiresAt: nowSec + ttlSec,
          lastUsedAt: null,
          deviceLabel: null,
        },
        201,
      );
    }

    if ((path === "/api/me/grants" || path === "/v2/grants") && method === "GET") {
      if (!canManageIntegrations) return jsonResp({ error: "owner or first-party session required" }, 403);
      const nowSec = Math.floor(this.now() / 1000);
      const rows = this.sql
        .exec(
          "SELECT id, scopes, client_id, created_at, expires_at, last_used_at, device_label FROM tokens WHERE client_id IS NOT NULL AND expires_at > ?1 ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC",
          nowSec,
        )
        .toArray();
      return jsonResp({
        grants: rows.map((r) => {
          const cid = String(r.client_id);
          return {
            id: String(r.id),
            clientId: cid,
            kind: cid.startsWith("pat:") ? "api_key" : "oauth",
            current: String(r.id) === token.id,
            scopes: String(r.scopes).split(" ").filter(Boolean),
            createdAt: Number(r.created_at),
            expiresAt: Number(r.expires_at),
            lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
            deviceLabel: typeof r.device_label === "string" && r.device_label ? r.device_label : null,
          };
        }),
      });
    }

    if ((path.startsWith("/api/me/grants/") || path.startsWith("/v2/grants/")) && method === "PATCH") {
      if (!canManageIntegrations) return jsonResp({ error: "owner or first-party session required" }, 403);
      const prefix = path.startsWith("/api/me/grants/") ? "/api/me/grants/" : "/v2/grants/";
      const id = decodeURIComponent(path.slice(prefix.length));
      if (!id || id === token.id) {
        return jsonResp({ error: "Cannot modify the active session token." }, 400);
      }
      const existing = this.sql
        .exec(
          "SELECT id, scopes, client_id, created_at, expires_at, last_used_at, device_label FROM tokens WHERE id = ?1 AND client_id IS NOT NULL",
          id,
        )
        .toArray()[0];
      if (!existing) return jsonResp({ error: "Integration not found." }, 404);

      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
        scopes?: unknown;
        scope?: unknown;
        rotate?: unknown;
      } | null;
      if (!body) return jsonResp({ error: "body must be JSON" }, 400);

      let nextClientId = String(existing.client_id);
      const isPat = nextClientId.startsWith("pat:");
      if (body.name !== undefined) {
        if (!isPat) return jsonResp({ error: "Only API keys can be renamed." }, 400);
        const sanitized = sanitizePatName(body.name);
        if (!sanitized) return jsonResp({ error: "Invalid token 'name' (1-60 characters)." }, 400);
        nextClientId = `pat:${sanitized}`;
      }

      let nextScopes = String(existing.scopes).split(" ").filter(Boolean);
      if (body.scopes !== undefined || body.scope !== undefined) {
        const parsedScopes = parseScopes(body.scopes ?? body.scope);
        if (!parsedScopes) return jsonResp({ error: "One or more requested scopes are invalid." }, 400);
        if (!grantCoversRequestedScopes(token.scopes, parsedScopes)) {
          return jsonResp({ error: "Requested scopes exceed the current session." }, 403);
        }
        nextScopes = parsedScopes;
      }

      let rotatedToken: string | null = null;
      if (body.rotate === true) {
        if (!isPat) return jsonResp({ error: "Only API keys can be rotated." }, 400);
        const nextPat = makeToken(userId);
        const nextHash = await sha256Hex(nextPat.secret);
        rotatedToken = nextPat.raw;
        this.sql.exec(
          "UPDATE tokens SET client_id = ?1, scopes = ?2, secret_hash = ?3 WHERE id = ?4",
          nextClientId,
          nextScopes.join(" "),
          nextHash,
          id,
        );
        this.closeWsFn(id);
      } else {
        this.sql.exec(
          "UPDATE tokens SET client_id = ?1, scopes = ?2 WHERE id = ?3",
          nextClientId,
          nextScopes.join(" "),
          id,
        );
      }

      return jsonResp({
        id,
        clientId: nextClientId,
        kind: isPat ? "api_key" : "oauth",
        current: false,
        scopes: nextScopes,
        createdAt: Number(existing.created_at),
        expiresAt: Number(existing.expires_at),
        lastUsedAt: existing.last_used_at == null ? null : Number(existing.last_used_at),
        deviceLabel: typeof existing.device_label === "string" && existing.device_label ? existing.device_label : null,
        ...(rotatedToken ? { token: rotatedToken } : {}),
      });
    }

    if ((path.startsWith("/api/me/grants/") || path.startsWith("/v2/grants/")) && method === "DELETE") {
      if (!canManageIntegrations) return jsonResp({ error: "owner or first-party session required" }, 403);
      const prefix = path.startsWith("/api/me/grants/") ? "/api/me/grants/" : "/v2/grants/";
      const id = decodeURIComponent(path.slice(prefix.length));
      if (!id || (!isOwner && id === token.id)) {
        return jsonResp({ error: "Use DELETE /api/me/grants/self to sign out the active session." }, 400);
      }
      this.sql.exec("DELETE FROM tokens WHERE id = ?1 AND client_id IS NOT NULL", id);
      this.closeWsFn(id);
      return jsonResp({ revoked: true });
    }

    // 12b. Automatic one-way GitHub Backup (DO Alarm)
    if (path === "/api/me/backup/github" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      return jsonResp(this.getColdBackupStatus());
    }

    if (path === "/api/me/backup/github/history" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const rawLimit = Number(url.searchParams.get("limit") ?? "25");
      const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
      const res = await this.getColdBackupHistory(limit);
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github/diff" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const sha = url.searchParams.get("sha") ?? "";
      const parentSha = url.searchParams.get("parent");
      const res = await this.getColdBackupCommitDiff(sha, parentSha);
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github/commit" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const sha = url.searchParams.get("sha") ?? "";
      const res = await this.getColdBackupCommitSource(sha);
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github/restore" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => null)) as { sha?: unknown } | null;
      const sha = typeof body?.sha === "string" ? body.sha : "";
      const res = await this.restoreColdBackupCommit(userId, sha, token.clientId);
      return jsonResp(res, res.ok ? 200 : 400, res.etag ? { etag: res.etag } : undefined);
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
      });
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github/run" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => ({}))) as { action?: string; message?: unknown } | null;
      if (body?.action === "pull") {
        return jsonResp({ ok: false, error: "GitHub integration is backup-only; pulling from GitHub is not supported." }, 400);
      }
      const customMessage = typeof body?.message === "string" ? body.message : null;
      const res = await this.runColdBackupNow(userId, customMessage);
      return jsonResp(res, res.ok ? 200 : 400);
    }

    if (path === "/api/me/backup/github" && method === "DELETE") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const snapshot = await this.disconnectColdBackup(userId);
      return jsonResp({ ok: true, status: snapshot.coldBackup, snapshot });
    }

    // 12c. Live Space read-only links (`GET/POST/DELETE /api/me/live-shares`)
    if (path === "/api/me/live-shares" && method === "GET") {
      if (!hasReadScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const rows = this.sql
        .exec(
          "SELECT id, token, title, scope_kind, scope_ref, created_at FROM live_shares ORDER BY created_at DESC",
        )
        .toArray();
      return jsonResp({
        shares: rows.map((r) => ({
          id: String(r.id),
          token: String(r.token),
          title: String(r.title),
          scopeKind: String(r.scope_kind),
          scopeRef: String(r.scope_ref),
          createdAt: Number(r.created_at),
        })),
      });
    }

    if (path === "/api/me/live-shares" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const body = (await request.json().catch(() => null)) as {
        scopeKind?: unknown;
        scopeRef?: unknown;
        title?: unknown;
      } | null;
      if (!body) return jsonResp({ error: "body must be JSON" }, 400);

      const rawKind = typeof body.scopeKind === "string" ? body.scopeKind.trim().toLowerCase() : "full";
      if (rawKind !== "full" && rawKind !== "chapter" && rawKind !== "book" && rawKind !== "query") {
        return jsonResp({ error: "scopeKind must be one of: full, chapter, book, query." }, 400);
      }
      const scopeRef = typeof body.scopeRef === "string" ? body.scopeRef.trim().slice(0, 240) : "";
      const rawTitle =
        typeof body.title === "string"
          ? body.title
              .replace(/[\r\n\t]+/g, " ")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 120)
          : "";

      const existingCount = Number(
        (this.sql.exec("SELECT COUNT(*) AS c FROM live_shares").toArray()[0]?.c as number | undefined) ?? 0,
      );
      if (existingCount >= MAX_LIVE_SHARES_PER_USER) {
        return jsonResp(
          { error: `Maximum ${MAX_LIVE_SHARES_PER_USER} active live links reached. Revoke an unused link first.` },
          400,
        );
      }

      const { source } = this.ensureCurrentRevCached(userId);
      const sliced = sliceLeafForShareWasm(source, {
        scopeKind: rawKind,
        scopeRef,
        titleOverride: rawTitle || null,
        allowEmpty: true,
      });
      if (!sliced.ok) {
        return jsonResp({ error: sliced.error ?? "Invalid scope for live link." }, 400);
      }

      const id = `ls_${b64uEncode(crypto.getRandomValues(new Uint8Array(9)))}`;
      const liveTok = makeLiveShareToken(userId);
      const secretHash = await sha256Hex(liveTok.secret);
      const createdAt = Math.floor(this.now() / 1000);
      const finalTitle = rawTitle || sliced.title;

      this.sql.exec(
        `INSERT INTO live_shares (id, secret_hash, token, title, scope_kind, scope_ref, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        id,
        secretHash,
        liveTok.raw,
        finalTitle,
        rawKind,
        scopeRef,
        createdAt,
      );

      return jsonResp(
        {
          share: {
            id,
            token: liveTok.raw,
            title: finalTitle,
            scopeKind: rawKind,
            scopeRef,
            createdAt,
          },
          stats: {
            artifactCount: sliced.artifactCount,
            chainCount: sliced.chainCount,
            ruleCount: sliced.ruleCount,
            passageCount: sliced.passageCount,
            bookCount: sliced.bookCount,
          },
        },
        201,
      );
    }

    if (path.startsWith("/api/me/live-shares/") && method === "DELETE") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      const id = decodeURIComponent(path.slice("/api/me/live-shares/".length)).trim();
      const row = this.sql
        .exec("SELECT token FROM live_shares WHERE id = ?1", id)
        .toArray()[0] as { token?: string } | undefined;
      this.sql.exec("DELETE FROM live_shares WHERE id = ?1", id);
      return jsonResp({ revoked: true, token: row?.token ?? null });
    }

    // 12d. Capability-token Email-to-.leaf ingest management (`GET/POST/DELETE /api/me/email-ingest`)
    if (path === "/api/me/email-ingest" && method === "GET") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      return jsonResp(this.getEmailIngestStatus());
    }

    if (path === "/api/me/email-ingest" && method === "POST") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      this.ensureInitializedLeaf(userId);
      const wasEnabled = Boolean(this.getMeta(EMAIL_INGEST_HASH_KEY));
      const tok = makeEmailIngestToken(userId);
      const secretHash = await sha256Hex(tok.secret);
      const nowSec = Math.floor(this.now() / 1000);
      this.setMeta(EMAIL_INGEST_HASH_KEY, secretHash);
      this.setMeta(EMAIL_INGEST_TOKEN_KEY, tok.raw);
      this.setMeta(EMAIL_INGEST_CREATED_KEY, String(nowSec));
      return jsonResp({ ...this.getEmailIngestStatus(), rotated: wasEnabled }, wasEnabled ? 200 : 201);
    }

    if (path === "/api/me/email-ingest" && method === "DELETE") {
      if (!hasLeafWriteScope(token.scopes)) return jsonResp({ error: "insufficient_scope" }, 403);
      this.deleteMeta(EMAIL_INGEST_HASH_KEY);
      this.deleteMeta(EMAIL_INGEST_TOKEN_KEY);
      this.deleteMeta(EMAIL_INGEST_CREATED_KEY);
      this.deleteMeta(EMAIL_INGEST_RECENT_KEY);
      return jsonResp({ ok: true, ...this.getEmailIngestStatus() });
    }

    // 13. Owner account/library erasure (`DELETE /api/me/account` or `DELETE /v2/library`)
    if ((path === "/api/me/account" || path === "/v2/library") && method === "DELETE") {
      if (!isOwner) return jsonResp({ error: "owner scope required" }, 403);
      this.closeWsFn();
      if (this.deleteAlarmFn) await Promise.resolve(this.deleteAlarmFn()).catch(() => undefined);
      for (const tbl of [
        "tokens",
        "live_shares",
        "leaf_revs",
        "leaf_ops",
        "sidecar_events",
        "compat_v2_events",
        "cold_backup_diffs",
        "leaf_meta",
      ]) {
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
      broadcast: ({ rev, leafRev, leafChanged, actor, snapshot, originClientId }) => {
        const v1PokeMsg = JSON.stringify({ rev: leafRev });
        const pokeMsg = JSON.stringify({
          type: "poke",
          rev,
          seq: rev,
          leafChanged,
          originClientId: originClientId ?? null,
        });
        const rawInterleafMsg = JSON.stringify({
          type: "sync_update",
          rev,
          leafChanged,
          actor,
          snapshot,
          originClientId: originClientId ?? null,
        });
        const interleafMsg = rawInterleafMsg.length <= WS_MAX_FRAME_CHARS ? rawInterleafMsg : pokeMsg;
        for (const ws of this.ctx.getWebSockets()) {
          try {
            const att = (ws as unknown as { deserializeAttachment?: () => WsMeta | null }).deserializeAttachment?.();
            if (att?.protocol === "interleaf-poke-v1") {
              if (leafChanged) ws.send(v1PokeMsg);
            } else if (att?.protocol === "selah-v2") {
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

        if (meta.protocol === "interleaf-poke-v1") {
          server.send(JSON.stringify({ rev: this.engine.currentLeafRev() }));
        } else if (meta.protocol === "selah-v2") {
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
        if (supported.includes("interleaf-poke-v1")) {
          headers.set("sec-websocket-protocol", "interleaf-poke-v1");
        } else if (supported.includes("interleaf-v1")) {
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
    const att = (ws as unknown as { deserializeAttachment?: () => WsMeta | null }).deserializeAttachment?.();
    const isPoke = att?.protocol === "interleaf-poke-v1";
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (text === "ping") {
      const rev = isPoke ? this.engine.currentLeafRev() : this.engine.currentRev();
      ws.send(JSON.stringify(isPoke ? { type: "pong", rev } : { type: "pong", rev, seq: rev }));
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
      const rev = isPoke ? this.engine.currentLeafRev() : this.engine.currentRev();
      ws.send(JSON.stringify(isPoke ? { type: "pong", rev } : { type: "pong", rev, seq: rev }));
      return;
    }

    if (!att) {
      ws.send(JSON.stringify({ type: "error", error: "Missing WebSocket session." }));
      return;
    }

    if (isPoke) {
      ws.send(JSON.stringify({ type: "error", error: "read_only_socket" }));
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
        allowShrink: msg.allowShrink === true,
      });
      if (!res.ok) {
        ws.send(
          JSON.stringify({
            type: "error",
            opId: msg.opId,
            ...(res.code ? { code: res.code } : {}),
            error: res.error,
          }),
        );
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
